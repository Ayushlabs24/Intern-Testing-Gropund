import { randomUUID } from 'node:crypto';
import type { Member } from '../../auth/session';
import { CATEGORIES, CURRENCIES } from '../../core/constants';
import { badRequest, forbidden, notFound } from '../../core/errors';
import { MAX_EXPENSE_RUPEES } from '../../core/money';
import { parse, v } from '../../core/validate';
import { createExpense, submitExpense } from '../service';
import { fieldsFromExtraction } from './extract';
import { readDocument } from './ocr';
import {
  getCapture,
  getCaptureByExpense,
  insertCapture,
  linkCaptureToExpense,
  setExpenseReceiptUrl,
  updateCaptureFile,
} from './repo';
import { assertUpload, readCaptureFile, storeCaptureFile } from './storage';
import type { CaptureExtraction, CaptureFields, CaptureKind, CaptureReview } from './types';
import { verifyCapture } from './verify';

const fieldSchema = v.object({
  amount: v.number({ positive: true, max: MAX_EXPENSE_RUPEES }),
  currency: v.oneOf(CURRENCIES),
  category: v.oneOf(CATEGORIES),
  merchant: v.string({ min: 1, max: 120 }),
  description: v.string({ max: 500 }).optional(),
  spentOn: v.date(),
  gstin: v.string({ max: 20 }).optional(),
  taxAmount: v.number({ min: 0 }).optional(),
  invoiceNumber: v.string({ max: 60 }).optional(),
});

function loadOwnCapture(member: Member, id: number) {
  const capture = getCapture(id);
  if (!capture || capture.team_id !== member.teamId) throw notFound('Receipt');
  if (capture.user_id !== member.userId) throw forbidden('You can only use receipts you uploaded');
  return capture;
}

function parseExtraction(json: string): CaptureExtraction {
  return JSON.parse(json) as CaptureExtraction;
}

function descriptionWithTax(fields: CaptureFields): string {
  const extra = [
    fields.invoiceNumber ? `Invoice ${fields.invoiceNumber}` : '',
    fields.gstin ? `GSTIN ${fields.gstin}` : '',
    fields.taxAmount ? `Tax ${fields.taxAmount}` : '',
  ].filter(Boolean);
  const base = fields.description?.trim() ?? '';
  if (!extra.length) return base;
  if (extra.every((bit) => base.includes(bit))) return base;
  return [base, extra.join(' · ')].filter(Boolean).join('\n').slice(0, 500);
}

async function reviewFromCapture(member: Member, captureId: number, fields?: CaptureFields): Promise<CaptureReview> {
  const capture = loadOwnCapture(member, captureId);
  const extraction = parseExtraction(capture.extraction_json);
  const nextFields = fields ?? fieldsFromExtraction(extraction);
  return {
    captureId: capture.id,
    kind: capture.kind,
    fileName: capture.file_name,
    mime: capture.mime,
    previewUrl: `/api/expenses/capture/${capture.id}/file`,
    extraction,
    fields: nextFields,
    verification: await verifyCapture(member, nextFields, extraction),
  };
}

export async function createCapture(
  member: Member,
  input: { kind: string; fileName: string; mime: string; buffer: Buffer },
): Promise<CaptureReview> {
  const kind = input.kind === 'screenshot' ? 'screenshot' : input.kind === 'bill' ? 'bill' : null;
  if (!kind) throw badRequest('Choose a bill photo or a screenshot');
  assertUpload({ mime: input.mime, size: input.buffer.length, name: input.fileName });

  const storedName = storeCaptureFile(randomUUID(), input.mime, input.buffer);
  const extraction = await readDocument(input.buffer, input.mime);
  const id = insertCapture({
    teamId: member.teamId,
    userId: member.userId,
    kind: kind as CaptureKind,
    fileName: input.fileName.slice(0, 180),
    mime: input.mime,
    storedName,
    ocrText: extraction.ocrText,
    extractionJson: JSON.stringify(extraction),
    invoiceNumber: extraction.invoiceNumber.value,
  });

  return reviewFromCapture(member, id);
}

export async function verifyCaptureReview(member: Member, raw: unknown): Promise<CaptureReview> {
  const body = raw as { captureId?: unknown; fields?: unknown };
  const captureId = Number(body.captureId);
  if (!Number.isInteger(captureId) || captureId <= 0) throw badRequest('captureId must be a positive integer');
  loadOwnCapture(member, captureId);
  const rawFields = (body.fields ?? {}) as Record<string, unknown>;
  const fields: CaptureFields = {
    amount: Number(rawFields.amount) || 0,
    currency: CURRENCIES.includes(rawFields.currency as (typeof CURRENCIES)[number])
      ? (rawFields.currency as CaptureFields['currency'])
      : 'INR',
    category: CATEGORIES.includes(rawFields.category as (typeof CATEGORIES)[number])
      ? (rawFields.category as CaptureFields['category'])
      : 'Other',
    merchant: String(rawFields.merchant ?? ''),
    description: String(rawFields.description ?? ''),
    spentOn: String(rawFields.spentOn ?? ''),
    gstin: String(rawFields.gstin ?? ''),
    taxAmount: rawFields.taxAmount === '' || rawFields.taxAmount === undefined || rawFields.taxAmount === null
      ? null
      : Number(rawFields.taxAmount),
    invoiceNumber: String(rawFields.invoiceNumber ?? ''),
  };
  return reviewFromCapture(member, captureId, fields);
}

export async function confirmCapture(member: Member, raw: unknown) {
  const body = raw as { captureId?: unknown; fields?: unknown; submit?: unknown };
  const captureId = Number(body.captureId);
  if (!Number.isInteger(captureId) || captureId <= 0) throw badRequest('captureId must be a positive integer');
  const capture = loadOwnCapture(member, captureId);
  if (capture.expense_id) throw badRequest('This receipt has already been used to create a claim');
  const extraction = parseExtraction(capture.extraction_json);
  if (!extraction.expenseRelated) throw badRequest('Upload a bill, invoice, or receipt photo');

  const fields = parse(fieldSchema, body.fields) as CaptureFields;
  const submit = body.submit === true;
  const expense = await createExpense(member, {
    amount: fields.amount,
    currency: fields.currency,
    category: fields.category,
    merchant: fields.merchant,
    description: descriptionWithTax({ ...fields, description: fields.description ?? '' }),
    spentOn: fields.spentOn,
    submit: false,
  });

  linkCaptureToExpense(capture.id, expense.id, fields.invoiceNumber ?? null);
  setExpenseReceiptUrl(expense.id, `/api/expenses/${expense.id}/receipt`);
  updateCaptureFile(
    capture.id,
    capture.stored_name,
    capture.extraction_json,
    capture.ocr_text,
    fields.invoiceNumber ?? capture.invoice_number,
  );
  if (!submit) return expense;
  return submitExpense(member, expense.id);
}

export function getCaptureFile(member: Member, captureId: number) {
  const capture = loadOwnCapture(member, captureId);
  return { mime: capture.mime, fileName: capture.file_name, ...readCaptureFile(capture.stored_name) };
}

export function getExpenseReceipt(member: Member, expenseId: number) {
  const capture = getCaptureByExpense(expenseId);
  if (!capture || capture.team_id !== member.teamId) throw notFound('Receipt');
  const canSee = capture.user_id === member.userId || member.role === 'admin' || member.role === 'owner';
  if (!canSee) throw notFound('Receipt');
  return { mime: capture.mime, fileName: capture.file_name, ...readCaptureFile(capture.stored_name) };
}
