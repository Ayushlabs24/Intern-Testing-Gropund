import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Currency } from '../core/constants';

const RATES_FILE = path.join(process.cwd(), 'data', 'fx-rates.json');

interface RatesFile {
  base: 'INR';
  updatedAt: string;
  rates: Record<string, number>;
}

/**
 * Rates are read from disk on every call so that finance can update
 * data/fx-rates.json without a redeploy.
 */
export async function getRate(currency: Currency): Promise<number> {
  const file: RatesFile = JSON.parse(await readFile(RATES_FILE, 'utf8'));
  const rate = file.rates[currency];
  if (typeof rate !== 'number') throw new Error(`No FX rate for ${currency}`);
  return rate;
}

/** Converts an amount in `currency` to INR paise, returning the rate used. */
export async function convertToPaise(amount: number, currency: Currency): Promise<{ paise: number; rate: number }> {
  const rate = await getRate(currency);
  return { paise: Math.round(amount * rate * 100), rate };
}
