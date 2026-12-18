import type { Member } from '../../auth/session';
import { CATEGORIES, CURRENCIES } from '../../core/constants';
import { convertToPaise } from '../../fx/rates';
import { submissionProblems } from '../policy';
import { searchExpenses } from '../repo';
import { findInvoiceMatches } from './repo';
import type { CaptureExtraction, CaptureFields, CaptureVerification, DuplicateMatch } from './types';

function norm(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function similarMerchant(a: string, b: string): boolean {
  const left = norm(a);
  const right = norm(b);
  if (!left || !right) return false;
  return left === right || left.includes(right) || right.includes(left);
}

export function missingFields(fields: CaptureFields): string[] {
  const missing: string[] = [];
  if (!fields.merchant.trim()) missing.push('Merchant');
  if (!(fields.amount > 0)) missing.push('Amount');
  if (!fields.spentOn) missing.push('Date of spend');
  if (!fields.category) missing.push('Category');
  if (!fields.currency) missing.push('Currency');
  return missing;
}

export function uncertainFields(extraction: CaptureExtraction, fields: CaptureFields): string[] {
  const uncertain: string[] = [];
  const check = (label: string, confidence: string, edited: boolean) => {
    if (!edited && (confidence === 'low' || confidence === 'missing')) uncertain.push(label);
  };
  check('Merchant', extraction.merchant.confidence, fields.merchant.trim() !== (extraction.merchant.value ?? ''));
  check('Amount', extraction.amount.confidence, fields.amount !== (extraction.amount.value ?? 0));
  check('Date of spend', extraction.spentOn.confidence, fields.spentOn !== (extraction.spentOn.value ?? ''));
  check('Category', extraction.category.confidence, fields.category !== (extraction.category.value ?? 'Other'));
  check('Currency', extraction.currency.confidence, fields.currency !== (extraction.currency.value ?? 'INR'));
  return uncertain;
}

export async function verifyCapture(
  member: Member,
  fields: CaptureFields,
  extraction: CaptureExtraction,
): Promise<CaptureVerification> {
  const missing = missingFields(fields);
  const uncertain = uncertainFields(extraction, fields);
  const warnings: string[] = [];

  if (!extraction.expenseRelated) {
    warnings.push('This photo is not a bill, invoice, or receipt. Upload a bill-based photo to continue.');
  } else {
    warnings.push('Verified: this file looks like a bill, invoice, or receipt.');
  }

  let policyProblems: string[] = [];
  if (!missing.length && CURRENCIES.includes(fields.currency) && CATEGORIES.includes(fields.category)) {
    try {
      const { paise } = await convertToPaise(fields.amount, fields.currency);
      policyProblems = submissionProblems({
        amount_paise: paise,
        category: fields.category,
        spent_on: fields.spentOn,
        merchant: fields.merchant,
      });
    } catch {
      policyProblems = ['The amount could not be converted with the current exchange rates.'];
    }
  }

  const duplicates: DuplicateMatch[] = [];
  const seen = new Set<number>();

  if (fields.invoiceNumber?.trim()) {
    for (const row of findInvoiceMatches(member.teamId, member.userId, fields.invoiceNumber.trim())) {
      seen.add(row.expenseId);
      duplicates.push({ ...row, reasons: ['Same invoice number'] });
    }
  }

  if (fields.merchant.trim() && fields.spentOn && fields.amount > 0 && CURRENCIES.includes(fields.currency)) {
    const { paise } = await convertToPaise(fields.amount, fields.currency).catch(() => ({ paise: 0 }));
    const page = searchExpenses({
      teamId: member.teamId,
      userId: member.userId,
      from: fields.spentOn,
      to: fields.spentOn,
    }, 50);
    for (const expense of page.items) {
      if (seen.has(expense.id)) continue;
      const reasons: string[] = [];
      if (similarMerchant(expense.merchant, fields.merchant)) reasons.push('Same merchant');
      if (expense.spent_on === fields.spentOn) reasons.push('Same date');
      if (paise && expense.amount_paise === paise) reasons.push('Same amount');
      if (reasons.length >= 2 && reasons.includes('Same amount')) {
        seen.add(expense.id);
        duplicates.push({
          expenseId: expense.id,
          merchant: expense.merchant,
          amountPaise: expense.amount_paise,
          spentOn: expense.spent_on,
          status: expense.status,
          invoiceNumber: null,
          reasons,
        });
      }
    }
  }

  if (duplicates.length) {
    warnings.push('This looks similar to an existing claim. Review the possible duplicates before submitting.');
  }
  if (policyProblems.length) {
    warnings.push('This claim does not meet current expense policy. You can save a draft, but submission will be blocked until it is fixed.');
  }
  if (missing.length) {
    warnings.push('Some required fields are missing. Enter them before saving.');
  }

  return { missing, uncertain, policyProblems, duplicates, warnings };
}
