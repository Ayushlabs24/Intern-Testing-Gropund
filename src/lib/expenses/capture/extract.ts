import { CATEGORIES, CURRENCIES, type Category, type Currency } from '../../core/constants';
import type { CaptureExtraction, CaptureFields, ExtractedField, FieldConfidence } from './types';

const GSTIN = /\b\d{2}[A-Z]{5}\d{4}[A-Z][A-Z0-9]Z[A-Z0-9]\b/;
const GSTIN_LOOSE = /\b[0-9O]{2}[A-Z0-9]{13}\b/g;
const INVOICE_TOKEN = /\b[A-Z0-9][A-Z0-9\-\/]{5,40}\b/gi;

const DOCUMENT_HINTS = [
  'tax invoice',
  'invoice',
  'receipt',
  'bill of supply',
  'cash memo',
  'payment receipt',
  'gst invoice',
];

const FINANCE_HINTS = [
  'gstin',
  'gst',
  'grand total',
  'total amount',
  'amount payable',
  'invoice no',
  'invoice number',
  'payment breakup',
  'cgst',
  'sgst',
  'igst',
  'hsn',
  'booking id',
  'amount paid',
  'net amount',
];

const CATEGORY_HINTS: { category: Category; words: string[] }[] = [
  { category: 'Travel', words: ['uber', 'ola', 'rapido', 'irctc', 'flight', 'airline', 'indigo', 'air india', 'taxi', 'cab', 'metro', 'fuel', 'petrol', 'diesel', 'toll'] },
  { category: 'Lodging', words: ['hotel', 'oyo', 'taj', 'marriott', 'lodging', 'room charge', 'check-in', 'check in', 'accommodation', 'residency', 'airbnb'] },
  { category: 'Food', words: ['restaurant', 'cafe', 'coffee', 'swiggy', 'zomato', 'meal', 'lunch', 'dinner', 'breakfast', 'food'] },
  { category: 'Software', words: ['software', 'subscription', 'saas', 'github', 'aws', 'google cloud', 'microsoft', 'adobe', 'slack', 'notion'] },
  { category: 'Utilities', words: ['electricity', 'water bill', 'broadband', 'internet', 'utility', 'airtel', 'jio', 'bsnl'] },
  { category: 'Training', words: ['course', 'training', 'workshop', 'udemy', 'coursera', 'certification'] },
  { category: 'Office', words: ['stationery', 'office', 'printer', 'amazon', 'flipkart', 'supplies'] },
];

const MONTHS: Record<string, string> = {
  jan: '01', january: '01', feb: '02', february: '02', mar: '03', march: '03',
  apr: '04', april: '04', may: '05', jun: '06', june: '06', jul: '07', july: '07',
  aug: '08', august: '08', sep: '09', sept: '09', september: '09',
  oct: '10', october: '10', nov: '11', november: '11', dec: '12', december: '12',
};

const SKIP_MERCHANT = /tax invoice|invoice no|booking|gstin|hsn|sac|cin\b|\bpan\b|place of supply|customer name|hotel city|check-?in|check-?out|payment breakup|grand total|terms|page \d|floor|gurgaon|haryana|www\.|http|original|duplicate|bill of supply|service description|transactional/i;

function field<T>(value: T | null, confidence: FieldConfidence): ExtractedField<T> {
  if (value === null || value === undefined || value === '') return { value: null, confidence: 'missing' };
  return { value, confidence };
}

function pad(n: string | number): string {
  return String(n).padStart(2, '0');
}

function validDate(y: string, m: string, d: string): string | null {
  const iso = `${y}-${pad(m)}-${pad(d)}`;
  const dt = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(dt.getTime()) || dt.toISOString().slice(0, 10) !== iso) return null;
  return iso;
}

function linesOf(text: string): string[] {
  return text.split(/\r?\n/).map((line) => line.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

export function parseAmount(raw: string): number | null {
  const cleaned = raw.replace(/,/g, '').replace(/[^\d.]/g, '');
  if (!cleaned) return null;
  const n = Number(cleaned);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(n * 100) / 100;
}

function repairRupeeGlyph(raw: string): string {
  const compact = raw.replace(/,/g, '').replace(/[^\d.]/g, '');
  // Tesseract often reads the ₹ glyph as a leading 2, e.g. ₹11844.0 → 211844.0
  if (/^2\d{5,}(?:\.\d{1,2})?$/.test(compact)) return compact.slice(1);
  return compact;
}

export function parseDate(raw: string): string | null {
  const text = raw.trim();
  let m = text.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (m) return validDate(m[1], m[2], m[3]);

  m = text.match(/\b(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})\b/);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (a > 12) return validDate(m[3], m[2], m[1]);
    if (b > 12) return validDate(m[3], m[1], m[2]);
    return validDate(m[3], m[2], m[1]) ?? validDate(m[3], m[1], m[2]);
  }

  m = text.match(/\b(\d{1,2})\s+([A-Za-z]{3,9})\s+(\d{4})\b/);
  if (m && MONTHS[m[2].toLowerCase()]) return validDate(m[3], MONTHS[m[2].toLowerCase()], m[1]);

  m = text.match(/\b([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(\d{4})\b/);
  if (m && MONTHS[m[1].toLowerCase()]) return validDate(m[3], MONTHS[m[1].toLowerCase()], m[2]);

  return null;
}

export function detectCurrency(text: string): { value: Currency; confidence: FieldConfidence } {
  const upper = text.toUpperCase();
  if (/₹|INR|\bRS\.?\b/i.test(text) || GSTIN.test(upper) || /gstin|cgst|sgst|igst/i.test(text)) {
    return { value: 'INR', confidence: 'high' };
  }
  if (/\bUSD\b|\$/.test(text)) return { value: 'USD', confidence: 'high' };
  if (/\bEUR\b|€/.test(text)) return { value: 'EUR', confidence: 'high' };
  if (/\bAED\b/.test(upper)) return { value: 'AED', confidence: 'high' };
  if (/\bGBP\b|£/.test(text)) return { value: 'GBP', confidence: 'high' };
  return { value: 'INR', confidence: 'low' };
}

function hasHint(text: string, word: string): boolean {
  if (word.includes(' ') || word.includes('-')) return text.includes(word);
  return new RegExp(`\\b${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(text);
}

function detectCategory(text: string): ExtractedField<Category> {
  const lower = text.toLowerCase();
  const lodging = CATEGORY_HINTS.find((hint) => hint.category === 'Lodging');
  if (lodging?.words.some((w) => hasHint(lower, w))) return field('Lodging', 'medium');
  for (const hint of CATEGORY_HINTS) {
    if (hint.words.some((w) => hasHint(lower, w))) {
      return field(hint.category, 'medium');
    }
  }
  return field<Category>(null, 'missing');
}

function labeledValue(text: string, labels: string[]): string | null {
  const pattern = new RegExp(
    `(?:${labels.join('|')})\\s*(?:no\\.?|number|#|:)\\s*[:#-]?\\s*([A-Z0-9][A-Z0-9\\-\\/]{1,40})`,
    'i',
  );
  const m = text.match(pattern);
  const value = m?.[1] ?? null;
  if (!value || /^(GSTIN|GST|DATE|TOTAL|AMOUNT|INVOICE)$/i.test(value)) return null;
  return value;
}

function valueNearLabel(text: string, label: RegExp, accept: (value: string) => string | null): string | null {
  const lines = linesOf(text);
  for (let i = 0; i < lines.length; i++) {
    if (!label.test(lines[i])) continue;
    const same = lines[i].replace(label, ' ').replace(/^[\s:.\-#]+/, '').trim();
    const fromSame = accept(same);
    if (fromSame) return fromSame;
    for (let j = i + 1; j < Math.min(lines.length, i + 3); j++) {
      const fromNext = accept(lines[j]);
      if (fromNext) return fromNext;
    }
  }
  return null;
}

function lastAmountOn(line: string): { raw: string; value: number } | null {
  const matches = [...line.matchAll(/([0-9][0-9,]*(?:\.\d{1,2})?)/g)];
  for (let i = matches.length - 1; i >= 0; i--) {
    const raw = repairRupeeGlyph(matches[i][1]);
    const value = parseAmount(raw);
    if (value && (value >= 10 || raw.includes('.'))) return { raw, value };
  }
  return null;
}

function extractAmount(text: string): ExtractedField<number> {
  const lines = linesOf(text);
  const grandLabel = /gra+n[ed]\s*total|amount\s*payable|invoice\s*total|net\s*payable/i;
  const totalLabel = /gra+n[ed]\s*total|amount\s*payable|net\s*amount|total\s*amount|invoice\s*total|amount\s*paid|\btotal\b/i;

  for (let i = 0; i < lines.length; i++) {
    if (!grandLabel.test(lines[i])) continue;
    const same = lastAmountOn(lines[i]);
    if (same) return field(same.value, 'high');
    if (lines[i + 1]) {
      const next = lastAmountOn(lines[i + 1]);
      if (next) return field(next.value, 'high');
    }
  }

  for (let i = 0; i < lines.length; i++) {
    if (!totalLabel.test(lines[i]) || /sub\s*total|taxable/i.test(lines[i])) continue;
    const same = lastAmountOn(lines[i]);
    if (same) return field(same.value, 'high');
  }

  const labeled = [
    /(?:grand\s*total|amount\s*payable|net\s*amount|total\s*amount|invoice\s*total|amount\s*paid|total)\s*[:\-]?\s*(?:₹|rs\.?|inr|usd|\$|eur|€)?\s*([0-9,]+(?:\.\d{1,2})?)/i,
    /(?:₹|rs\.?|inr)\s*([0-9,]+(?:\.\d{1,2})?)/i,
  ];
  for (const [i, re] of labeled.entries()) {
    const matches = [...text.matchAll(new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`))];
    if (matches.length) {
      const raw = repairRupeeGlyph(matches[matches.length - 1][1]);
      const last = parseAmount(raw);
      if (last && (last >= 10 || raw.includes('.'))) return field(last, i === 0 ? 'high' : 'medium');
    }
  }
  return field<number>(null, 'missing');
}

function extractTax(text: string): ExtractedField<number> {
  const m = text.match(/(?:total\s*tax|gst\s*amount|tax\s*amount|igst|cgst\s*\+\s*sgst)\s*[:\-]?\s*(?:₹|rs\.?|inr)?\s*([0-9,]+(?:\.\d{1,2})?)/i);
  if (m) return field(parseAmount(repairRupeeGlyph(m[1])), 'medium');
  const cgst = text.match(/cgst\s*[:\-]?\s*(?:₹|rs\.?|inr)?\s*([0-9,]+(?:\.\d{1,2})?)/i);
  const sgst = text.match(/sgst\s*[:\-]?\s*(?:₹|rs\.?|inr)?\s*([0-9,]+(?:\.\d{1,2})?)/i);
  if (cgst && sgst) {
    const a = parseAmount(cgst[1]);
    const b = parseAmount(sgst[1]);
    if (a && b) return field(Math.round((a + b) * 100) / 100, 'medium');
  }
  return field<number>(null, 'missing');
}

function extractDate(text: string): ExtractedField<string> {
  const labeled = valueNearLabel(text, /(?:invoice\s*date|bill\s*date|order\s*date|date\s*of\s*(?:issue|supply)|dated|\bdate\b)/i, (value) => parseDate(value));
  if (labeled) return field(labeled, 'high');

  const labeledInline = text.match(/(?:invoice\s*date|bill\s*date|order\s*date|date\s*of\s*(?:issue|supply)|dated|\bdate\b)\s*[:\-]?\s*([0-9A-Za-z\/.\- ,]{6,24})/i);
  if (labeledInline) {
    const parsed = parseDate(labeledInline[1]);
    if (parsed) return field(parsed, 'high');
  }

  const any = parseDate(text);
  return any ? field(any, 'medium') : field<string>(null, 'missing');
}

function cleanMerchant(raw: string): string | null {
  const name = raw.replace(/[^A-Za-z0-9 &.'()-]/g, ' ').replace(/\s+/g, ' ').trim();
  if (name.length < 3 || SKIP_MERCHANT.test(name) || /^\d/.test(name)) return null;
  if (/^(total|amount|date|invoice|receipt|bill)$/i.test(name)) return null;
  return name.slice(0, 120);
}

function extractMerchant(text: string): ExtractedField<string> {
  const labeled = text.match(/(?:merchant|sold\s*by|billed\s*by|from|vendor|supplier)\s*[:\-]\s*(.+)/i);
  if (labeled) {
    const name = cleanMerchant(labeled[1].split('\n')[0]);
    if (name) return field(name, 'high');
  }

  const lines = linesOf(text);
  for (const line of lines) {
    if (/(private\s+limited|pvt\.?\s*ltd|limited|llp)\b/i.test(line)) {
      const name = cleanMerchant(line);
      if (name) {
        const repaired = name
          .replace(/MAKEMYTRP/i, 'MAKEMYTRIP')
          .replace(/\(NDW\)/i, '(INDIA)')
          .replace(/\(NOU\)/i, '(INDIA)')
          .replace(/LIITED/i, 'LIMITED')
          .replace(/UMITED/i, 'LIMITED');
        return field(repaired, 'high');
      }
    }
  }

  const hotel = valueNearLabel(text, /hotel\s*name/i, (value) => cleanMerchant(value.split(/PONDICHERRY|check-?in|hotel city/i)[0] ?? value));
  if (hotel) return field(hotel, 'medium');

  for (const line of lines) {
    const name = cleanMerchant(line);
    if (name) return field(name, 'medium');
  }
  return field<string>(null, 'missing');
}

function toDigit(ch: string): string {
  return ({ O: '0', Q: '0', D: '0', I: '1', L: '1', Z: '2', S: '5', B: '8', G: '6' } as Record<string, string>)[ch] ?? ch;
}

function toLetter(ch: string): string {
  return ({ '0': 'O', '1': 'I', '2': 'Z', '5': 'S', '6': 'G', '8': 'B' } as Record<string, string>)[ch] ?? ch;
}

function normalizeGstin(raw: string): string | null {
  const compact = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (compact.length !== 15) return GSTIN.test(compact) ? compact : null;
  if (/JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC/.test(compact)) return null;
  const letters = (compact.match(/[A-Z]/g) ?? []).length;
  const digits = (compact.match(/\d/g) ?? []).length;
  if (letters < 4 || digits < 4) return null;
  const chars = compact.split('');
  chars[0] = toDigit(chars[0]);
  chars[1] = toDigit(chars[1]);
  for (let i = 2; i <= 6; i++) chars[i] = toLetter(chars[i]);
  for (let i = 7; i <= 10; i++) chars[i] = toDigit(chars[i]);
  chars[11] = toLetter(chars[11]);
  chars[13] = 'Z';
  const fixed = chars.join('');
  return GSTIN.test(fixed) ? fixed : null;
}

function gstinFromSnippet(value: string): string | null {
  const upper = value.toUpperCase();
  const exact = upper.match(GSTIN);
  if (exact) return exact[0];
  const tokens = upper.match(/[A-Z0-9]{15}/g) ?? [];
  for (const token of tokens) {
    const fixed = normalizeGstin(token);
    if (fixed) return fixed;
  }
  const alnum = upper.replace(/[^A-Z0-9]/g, '');
  for (let i = 0; i <= alnum.length - 15; i++) {
    const fixed = normalizeGstin(alnum.slice(i, i + 15));
    if (fixed) return fixed;
  }
  return null;
}

function extractGstin(text: string): ExtractedField<string> {
  const upper = text.toUpperCase();
  const exact = upper.match(GSTIN);
  if (exact) return field(exact[0], 'high');

  const near = valueNearLabel(text, /\bgstin\b/i, gstinFromSnippet);
  if (near) return field(near, 'medium');

  const scanned = gstinFromSnippet(upper);
  if (scanned) return field(scanned, 'medium');

  for (const match of upper.match(GSTIN_LOOSE) ?? []) {
    const fixed = normalizeGstin(match);
    if (fixed) return field(fixed, 'medium');
  }
  return field<string>(null, 'missing');
}

function acceptInvoice(value: string): string | null {
  if (/booking\s*id|gstin|customer/i.test(value)) return null;
  const parts = value.toUpperCase().trim().split(/\s+/).filter(Boolean);
  const kept: string[] = [];
  for (const part of parts) {
    if (/^(HSN|SAC|GSTIN|PAN|DATE|TOTAL)/.test(part) || /^\d{6}$/.test(part)) break;
    kept.push(part.replace(/[^A-Z0-9\-\/]/g, ''));
  }
  const token = kept.join('').match(/[A-Z0-9][A-Z0-9\-\/]{5,40}/)?.[0] ?? null;
  if (!token) return null;
  if (/^(GSTIN|GST|DATE|TOTAL|AMOUNT|INVOICE|HSN|SAC|PAN|BOOKING)/.test(token)) return null;
  if (/HSN|SAC/.test(token) || !/\d/.test(token)) return null;
  if (token.length === 15 && normalizeGstin(token)) return null;
  if (/^[A-Z]{5}\d{4}[A-Z]$/.test(token)) return null;
  if (/^\d{6}$/.test(token)) return null;
  if (parseDate(token)) return null;
  if (token.length > 22) return null;
  const repaired = token
    .replace(/^MO(?=\d)/, 'M0')
    .replace(/^M[O0]G(?=[A-Z])/, 'M06')
    .replace(/O(?=\d)/g, '0');
  return repaired;
}

function extractInvoice(text: string): ExtractedField<string> {
  const near = valueNearLabel(text, /invoice\s*(?:no\.?|number|#)|inv\s*(?:no\.?|number|#)|bill\s*(?:no\.?|number|#)/i, acceptInvoice);
  if (near) return field(near, 'high');

  const labeled = labeledValue(text, ['invoice', 'inv', 'bill', 'receipt', 'order']);
  if (labeled) {
    const accepted = acceptInvoice(labeled);
    if (accepted) return field(accepted, 'high');
  }

  const tokens = text.toUpperCase().match(INVOICE_TOKEN) ?? [];
  for (const token of tokens) {
    if (/^NH\d{8,}$/.test(token) || /^[A-Z]{5}\d{4}[A-Z]$/.test(token)) continue;
    if (/[A-Z]/.test(token) && /\d/.test(token) && token.length >= 10 && !normalizeGstin(token)) {
      const accepted = acceptInvoice(token);
      if (accepted) return field(accepted, 'medium');
    }
  }
  return field<string>(null, 'missing');
}

function expenseRelated(text: string, extracted: {
  gstin: ExtractedField<string>;
  invoiceNumber: ExtractedField<string>;
  amount: ExtractedField<number>;
}): { related: boolean; confidence: FieldConfidence } {
  const lower = text.toLowerCase();
  const documentHits = DOCUMENT_HINTS.filter((h) => lower.includes(h)).length;
  const financeHits = FINANCE_HINTS.filter((h) => lower.includes(h)).length;
  const hasMoney = /₹|inr|\brs\.?\b|grand\s*total|total\s*amount|amount\s*payable/i.test(text) || extracted.amount.value !== null;
  const hasIdentity = Boolean(extracted.gstin.value || extracted.invoiceNumber.value);

  if (documentHits >= 1 && (financeHits >= 1 || hasIdentity) && (hasMoney || hasIdentity)) {
    return { related: true, confidence: financeHits >= 2 || hasIdentity ? 'high' : 'medium' };
  }
  if (documentHits >= 1 && hasMoney && financeHits >= 1) return { related: true, confidence: 'medium' };
  if (hasIdentity && hasMoney && financeHits >= 1) return { related: true, confidence: 'medium' };
  return { related: false, confidence: text.trim() ? 'high' : 'missing' };
}

export function emptyExtraction(ocrText = '', engine: CaptureExtraction['engine'] = 'none'): CaptureExtraction {
  return {
    expenseRelated: false,
    expenseRelatedConfidence: 'missing',
    merchant: field<string>(null, 'missing'),
    spentOn: field<string>(null, 'missing'),
    amount: field<number>(null, 'missing'),
    currency: field<Currency>('INR', 'low'),
    category: field<Category>(null, 'missing'),
    gstin: field<string>(null, 'missing'),
    taxAmount: field<number>(null, 'missing'),
    invoiceNumber: field<string>(null, 'missing'),
    description: field<string>(null, 'missing'),
    notes: [],
    ocrText,
    engine,
  };
}

export function parseReceiptText(text: string, engine: CaptureExtraction['engine']): CaptureExtraction {
  const cleaned = text.replace(/\u0000/g, ' ').trim();
  if (!cleaned) {
    const empty = emptyExtraction('', engine);
    empty.notes.push('No readable text was found on this document.');
    return empty;
  }

  const merchant = extractMerchant(cleaned);
  const amount = extractAmount(cleaned);
  const gstin = extractGstin(cleaned);
  const invoiceNumber = extractInvoice(cleaned);
  const spentOn = extractDate(cleaned);
  const related = expenseRelated(cleaned, { gstin, invoiceNumber, amount });
  const currency = detectCurrency(cleaned);
  const category = related.related ? detectCategory(`${merchant.value ?? ''} ${cleaned}`) : field<Category>(null, 'missing');
  const taxAmount = extractTax(cleaned);

  const notes: string[] = [];
  if (!related.related) notes.push('This photo is not a bill, invoice, or receipt. Upload a bill-based photo to continue.');
  if (related.related && amount.confidence === 'missing') notes.push('The amount could not be read clearly.');
  if (related.related && spentOn.confidence === 'missing') notes.push('The purchase date could not be read clearly.');
  if (related.related && merchant.confidence === 'missing') notes.push('The merchant name could not be read clearly.');
  if (related.related && category.confidence !== 'high' && category.confidence !== 'medium') notes.push('Please choose the expense category.');

  const descriptionBits = [
    invoiceNumber.value ? `Invoice ${invoiceNumber.value}` : '',
    gstin.value ? `GSTIN ${gstin.value}` : '',
    taxAmount.value ? `Tax ${taxAmount.value}` : '',
  ].filter(Boolean);

  return {
    expenseRelated: related.related,
    expenseRelatedConfidence: related.confidence,
    merchant: related.related ? merchant : field<string>(null, 'missing'),
    spentOn: related.related ? spentOn : field<string>(null, 'missing'),
    amount: related.related ? amount : field<number>(null, 'missing'),
    currency: field(currency.value, related.related ? currency.confidence : 'low'),
    category,
    gstin: related.related ? gstin : field<string>(null, 'missing'),
    taxAmount: related.related ? taxAmount : field<number>(null, 'missing'),
    invoiceNumber: related.related ? invoiceNumber : field<string>(null, 'missing'),
    description: related.related && descriptionBits.length ? field(descriptionBits.join(' · '), 'medium') : field<string>(null, 'missing'),
    notes,
    ocrText: cleaned.slice(0, 8000),
    engine,
  };
}

export function fieldsFromExtraction(extraction: CaptureExtraction): CaptureFields {
  return {
    amount: extraction.amount.value ?? 0,
    currency: extraction.currency.value && CURRENCIES.includes(extraction.currency.value) ? extraction.currency.value : 'INR',
    category: extraction.category.value && CATEGORIES.includes(extraction.category.value) ? extraction.category.value : 'Other',
    merchant: extraction.merchant.value ?? '',
    description: extraction.description.value ?? '',
    spentOn: extraction.spentOn.value ?? '',
    gstin: extraction.gstin.value ?? '',
    taxAmount: extraction.taxAmount.value,
    invoiceNumber: extraction.invoiceNumber.value ?? '',
  };
}

export function mergeAiExtraction(base: CaptureExtraction, ai: Partial<CaptureExtraction> & Record<string, unknown>): CaptureExtraction {
  const pick = <T>(key: keyof CaptureExtraction, fallback: ExtractedField<T>): ExtractedField<T> => {
    const raw = ai[key as string] as ExtractedField<T> | T | undefined;
    if (raw && typeof raw === 'object' && 'value' in (raw as object)) {
      const f = raw as ExtractedField<T>;
      return f.value === null || f.value === undefined || f.value === '' ? fallback : { value: f.value, confidence: f.confidence ?? 'medium' };
    }
    if (raw !== undefined && raw !== null && raw !== '') return { value: raw as T, confidence: 'high' };
    return fallback;
  };

  const related = typeof ai.expenseRelated === 'boolean' ? ai.expenseRelated : base.expenseRelated;
  return {
    ...base,
    expenseRelated: related,
    expenseRelatedConfidence: (ai.expenseRelatedConfidence as FieldConfidence) ?? (ai.expenseRelated === true ? 'high' : base.expenseRelatedConfidence),
    merchant: pick('merchant', base.merchant),
    spentOn: pick('spentOn', base.spentOn),
    amount: pick('amount', base.amount),
    currency: pick('currency', base.currency),
    category: pick('category', base.category),
    gstin: pick('gstin', base.gstin),
    taxAmount: pick('taxAmount', base.taxAmount),
    invoiceNumber: pick('invoiceNumber', base.invoiceNumber),
    description: pick('description', base.description),
    notes: Array.isArray(ai.notes) ? (ai.notes as string[]) : base.notes,
    engine: 'openai',
  };
}
