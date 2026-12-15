import { badRequest } from './errors';

/** Opaque, URL-safe pagination cursors. */
export function encodeCursor(parts: (string | number)[]): string {
  return Buffer.from(JSON.stringify(parts), 'utf8').toString('base64url');
}

export function decodeCursor<T extends (string | number)[]>(cursor: string, length: number): T {
  try {
    const parts = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (
      !Array.isArray(parts) ||
      parts.length !== length ||
      !parts.every((p) => typeof p === 'string' || (typeof p === 'number' && Number.isFinite(p)))
    ) {
      throw new Error('bad shape');
    }
    return parts as T;
  } catch {
    throw badRequest('Invalid cursor');
  }
}
