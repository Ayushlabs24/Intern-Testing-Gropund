import { CATEGORIES, CURRENCIES } from '../../core/constants';
import { log } from '../../core/logger';
import { emptyExtraction, mergeAiExtraction, parseReceiptText } from './extract';
import type { CaptureExtraction } from './types';

const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/jpg']);

function extractPdfText(buffer: Buffer): string {
  const raw = buffer.toString('latin1');
  const parts: string[] = [];
  const re = /\((?:\\.|[^\\)])*\)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(raw))) {
    const inner = match[0]
      .slice(1, -1)
      .replace(/\\n/g, '\n')
      .replace(/\\r/g, '')
      .replace(/\\t/g, ' ')
      .replace(/\\(.)/g, '$1');
    if (/[A-Za-z0-9]/.test(inner) && inner.length > 1) parts.push(inner);
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

async function preprocessReceipt(buffer: Buffer): Promise<{ full: Buffer; header: Buffer; payments: Buffer; amounts: Buffer; width: number }> {
  const sharp = (await import('sharp')).default;
  const rotated = sharp(buffer, { failOn: 'none' }).rotate();
  const meta = await rotated.metadata();
  const width = meta.width ?? 0;
  const target = width > 0 && width < 1600 ? 1600 : Math.min(Math.max(width, 1), 2000);

  const full = await sharp(buffer, { failOn: 'none' })
    .rotate()
    .resize({ width: target, kernel: 'lanczos3', withoutEnlargement: width >= 1600 })
    .grayscale()
    .normalize()
    .sharpen()
    .png()
    .toBuffer();

  const sized = await sharp(full).metadata();
  const w = sized.width ?? target;
  const h = sized.height ?? 1;
  const headerH = Math.max(1, Math.min(h, Math.floor(h * 0.5)));
  const payTop = Math.min(h - 1, Math.floor(h * 0.45));
  const payH = Math.max(1, h - payTop);

  const header = await sharp(full)
    .extract({ left: 0, top: 0, width: w, height: headerH })
    .resize({ width: Math.min(2200, Math.round(w * 1.2)), kernel: 'lanczos3' })
    .png()
    .toBuffer();
  const payments = await sharp(full)
    .extract({ left: 0, top: payTop, width: w, height: payH })
    .resize({ width: Math.min(2200, Math.round(w * 1.35)), kernel: 'lanczos3' })
    .png()
    .toBuffer();
  const amountTop = Math.min(h - 1, Math.floor(h * 0.48));
  const amountH = Math.max(1, Math.min(h - amountTop, Math.floor(h * 0.24)));
  const amountLeft = Math.min(w - 1, Math.floor(w * 0.55));
  const amounts = await sharp(full)
    .extract({ left: amountLeft, top: amountTop, width: w - amountLeft, height: amountH })
    .resize({ width: 1200, kernel: 'lanczos3' })
    .png()
    .toBuffer();

  return { full, header, payments, amounts, width };
}

async function withWorker<T>(fn: (recognize: (image: Buffer) => Promise<string>) => Promise<T>): Promise<T> {
  const { createWorker, PSM } = await import('tesseract.js');
  const worker = await createWorker('eng');
  try {
    await worker.setParameters({
      tessedit_pageseg_mode: PSM.AUTO,
      user_defined_dpi: '300',
      preserve_interword_spaces: '1',
    });
    return await fn(async (image) => {
      const result = await worker.recognize(image);
      return result.data.text ?? '';
    });
  } finally {
    await worker.terminate();
  }
}

function needsCloserRead(extraction: CaptureExtraction): boolean {
  return (
    !extraction.expenseRelated ||
    extraction.amount.confidence === 'missing' ||
    extraction.spentOn.confidence === 'missing' ||
    extraction.invoiceNumber.confidence === 'missing' ||
    extraction.gstin.confidence === 'missing' ||
    extraction.merchant.confidence === 'missing'
  );
}

async function readWithTesseract(buffer: Buffer): Promise<string> {
  const prepared = await preprocessReceipt(buffer);
  return withWorker(async (recognize) => {
    let text = await recognize(prepared.full);
    const first = parseReceiptText(text, 'tesseract');
    if (needsCloserRead(first)) {
      const header = await recognize(prepared.header);
      const payments = await recognize(prepared.payments);
      const amounts = first.amount.confidence === 'missing' ? await recognize(prepared.amounts) : '';
      text = [text, header, payments, amounts].filter(Boolean).join('\n');
    }
    return text;
  });
}

const AI_PROMPT = `You extract expense-claim data from a receipt, bill, invoice, order screenshot, or email invoice.
First decide if the image is actually a bill-based document. A programming exam, chat, notes, selfie, or unrelated screenshot is not a bill.
Return JSON only with this shape:
{
  "expenseRelated": boolean,
  "merchant": string|null,
  "spentOn": "YYYY-MM-DD"|null,
  "amount": number|null,
  "currency": "INR"|"USD"|"EUR"|"AED"|"GBP"|null,
  "category": "Food"|"Travel"|"Lodging"|"Office"|"Software"|"Utilities"|"Training"|"Other"|null,
  "gstin": string|null,
  "taxAmount": number|null,
  "invoiceNumber": string|null,
  "description": string|null,
  "notes": string[]
}
amount is the grand total paid, not the tax alone. If the image is not a bill, set expenseRelated to false and leave the other fields null. If a value is unclear, use null and explain in notes.`;

async function readWithOpenAi(buffer: Buffer, mime: string): Promise<CaptureExtraction | null> {
  const key = process.env.OPENAI_API_KEY;
  if (!key) return null;
  if (!IMAGE_TYPES.has(mime) && mime !== 'application/pdf') return null;
  if (mime === 'application/pdf') return null;

  const model = process.env.OPENAI_VISION_MODEL || 'gpt-4o-mini';
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${key}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: AI_PROMPT },
            { type: 'image_url', image_url: { url: `data:${mime};base64,${buffer.toString('base64')}` } },
          ],
        },
      ],
    }),
  });

  if (!res.ok) {
    log.warn('openai vision failed', { status: res.status });
    return null;
  }

  const body = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  const content = body.choices?.[0]?.message?.content;
  if (!content) return null;
  const parsed = JSON.parse(content) as Record<string, unknown>;
  const base = emptyExtraction('', 'openai');
  const merged = mergeAiExtraction(base, parsed);
  if (merged.currency.value && !CURRENCIES.includes(merged.currency.value)) merged.currency = { value: 'INR', confidence: 'low' };
  if (merged.category.value && !CATEGORIES.includes(merged.category.value)) merged.category = { value: null, confidence: 'missing' };
  if (!merged.notes.length && !merged.expenseRelated) {
    merged.notes.push('This photo is not a bill, invoice, or receipt. Upload a bill-based photo to continue.');
  }
  return merged;
}

export async function readDocument(buffer: Buffer, mime: string): Promise<CaptureExtraction> {
  try {
    const ai = await readWithOpenAi(buffer, mime);
    if (ai) return ai;
  } catch (err) {
    log.warn('openai vision error', { err: String(err) });
  }

  if (mime === 'application/pdf') {
    const text = extractPdfText(buffer);
    const extraction = parseReceiptText(text, text ? 'pdf-text' : 'none');
    if (!text) extraction.notes.push('This PDF could not be read automatically. Please enter the missing fields.');
    return extraction;
  }

  if (!IMAGE_TYPES.has(mime)) {
    const extraction = emptyExtraction('', 'none');
    extraction.notes.push('This file type cannot be read. Upload a photo, screenshot, or PDF.');
    return extraction;
  }

  try {
    const text = await readWithTesseract(buffer);
    return parseReceiptText(text, 'tesseract');
  } catch (err) {
    log.warn('tesseract failed', { err: String(err) });
    const extraction = emptyExtraction('', 'none');
    extraction.notes.push('The document could not be read automatically. Please enter the details yourself.');
    return extraction;
  }
}
