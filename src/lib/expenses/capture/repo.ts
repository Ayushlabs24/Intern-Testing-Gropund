import { db, nowIso } from '../../db';
import type { CaptureKind } from './types';

export interface CaptureRow {
  id: number;
  team_id: number;
  user_id: number;
  kind: CaptureKind;
  file_name: string;
  mime: string;
  stored_name: string;
  ocr_text: string;
  extraction_json: string;
  invoice_number: string | null;
  expense_id: number | null;
  created_at: string;
}

export function insertCapture(row: {
  teamId: number;
  userId: number;
  kind: CaptureKind;
  fileName: string;
  mime: string;
  storedName: string;
  ocrText: string;
  extractionJson: string;
  invoiceNumber: string | null;
}): number {
  const info = db
    .prepare(
      `INSERT INTO expense_captures
        (team_id, user_id, kind, file_name, mime, stored_name, ocr_text, extraction_json, invoice_number, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      row.teamId,
      row.userId,
      row.kind,
      row.fileName,
      row.mime,
      row.storedName,
      row.ocrText,
      row.extractionJson,
      row.invoiceNumber,
      nowIso(),
    );
  return Number(info.lastInsertRowid);
}

export function updateCaptureFile(id: number, storedName: string, extractionJson: string, ocrText: string, invoiceNumber: string | null): void {
  db.prepare(
    `UPDATE expense_captures
     SET stored_name = ?, extraction_json = ?, ocr_text = ?, invoice_number = ?
     WHERE id = ?`,
  ).run(storedName, extractionJson, ocrText, invoiceNumber, id);
}

export function getCapture(id: number): CaptureRow | undefined {
  return db.prepare('SELECT * FROM expense_captures WHERE id = ?').get(id) as CaptureRow | undefined;
}

export function getCaptureByExpense(expenseId: number): CaptureRow | undefined {
  return db.prepare('SELECT * FROM expense_captures WHERE expense_id = ?').get(expenseId) as CaptureRow | undefined;
}

export function linkCaptureToExpense(captureId: number, expenseId: number, invoiceNumber: string | null): void {
  db.prepare('UPDATE expense_captures SET expense_id = ?, invoice_number = COALESCE(?, invoice_number) WHERE id = ?').run(
    expenseId,
    invoiceNumber,
    captureId,
  );
}

export function setExpenseReceiptUrl(expenseId: number, receiptUrl: string): void {
  db.prepare('UPDATE expenses SET receipt_url = ?, updated_at = ? WHERE id = ?').run(receiptUrl, nowIso(), expenseId);
}

export function findInvoiceMatches(teamId: number, userId: number, invoiceNumber: string, excludeExpenseId?: number) {
  return db
    .prepare(
      `SELECT e.id AS expenseId, e.merchant, e.amount_paise AS amountPaise, e.spent_on AS spentOn, e.status,
              c.invoice_number AS invoiceNumber
       FROM expense_captures c
       JOIN expenses e ON e.id = c.expense_id
       WHERE c.team_id = ? AND c.user_id = ? AND c.invoice_number = ? COLLATE NOCASE
         AND e.id IS NOT NULL
         AND (? IS NULL OR e.id <> ?)`,
    )
    .all(teamId, userId, invoiceNumber, excludeExpenseId ?? null, excludeExpenseId ?? null) as {
    expenseId: number;
    merchant: string;
    amountPaise: number;
    spentOn: string;
    status: string;
    invoiceNumber: string | null;
  }[];
}
