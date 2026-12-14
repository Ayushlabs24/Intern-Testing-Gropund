import { badRequest } from '../core/errors';

const MAX_WALLET_OPERATION_RUPEES = 5_00_000;

/**
 * Parses a rupee amount typed by a user — a number, or a string such as
 * "1,250.50" — into integer paise.
 */
export function parseRupeesToPaise(input: unknown): number {
  const n = typeof input === 'string' ? Number(input.replace(/[,\s₹]/g, '')) : input;

  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) {
    throw badRequest('Enter an amount greater than zero');
  }
  if (Math.round(n * 100) / 100 !== n) {
    throw badRequest('Amounts can have at most two decimal places');
  }
  if (n > MAX_WALLET_OPERATION_RUPEES) {
    throw badRequest(`A single wallet operation is limited to ₹${MAX_WALLET_OPERATION_RUPEES.toLocaleString('en-IN')}`);
  }

  return Math.floor(n * 100);
}
