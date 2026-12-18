import fs from 'node:fs';
import path from 'node:path';
import { badRequest } from '../../core/errors';

export const MAX_CAPTURE_BYTES = 8 * 1024 * 1024;
export const ALLOWED_MIME = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'application/pdf']);

const EXT: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'application/pdf': '.pdf',
};

export function capturesDir(): string {
  const dir = process.env.CAPTURES_PATH ?? path.join(process.cwd(), 'data', 'captures');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function assertUpload(file: { mime: string; size: number; name: string }): void {
  if (!ALLOWED_MIME.has(file.mime)) throw badRequest('Upload a photo, screenshot, or PDF of the bill');
  if (file.size <= 0) throw badRequest('The uploaded file is empty');
  if (file.size > MAX_CAPTURE_BYTES) throw badRequest('The file must be 8 MB or smaller');
  if (!file.name.trim()) throw badRequest('The uploaded file needs a name');
}

export function storeCaptureFile(idHint: string, mime: string, buffer: Buffer): string {
  const stored = `${idHint}${EXT[mime] ?? ''}`;
  const full = path.join(capturesDir(), stored);
  fs.writeFileSync(full, buffer);
  return stored;
}

export function readCaptureFile(storedName: string): { buffer: Buffer; path: string } {
  if (!/^[A-Za-z0-9._-]+$/.test(storedName)) throw badRequest('Invalid receipt file');
  const full = path.join(capturesDir(), storedName);
  if (!fs.existsSync(full)) throw badRequest('Receipt file is missing');
  return { buffer: fs.readFileSync(full), path: full };
}
