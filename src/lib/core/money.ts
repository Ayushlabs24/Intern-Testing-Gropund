const inr = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  minimumFractionDigits: 2,
});

const compact = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  notation: 'compact',
  maximumFractionDigits: 1,
});

/** 123456 paise -> "₹1,234.56" */
export function formatINR(paise: number): string {
  return inr.format(paise / 100);
}

/** 12345600 paise -> "₹1.2L" */
export function formatINRCompact(paise: number): string {
  return compact.format(paise / 100);
}

/** Rupees (as typed by a user) to integer paise. */
export function toPaise(rupees: number): number {
  return Math.round(rupees * 100);
}

export function fromPaise(paise: number): number {
  return paise / 100;
}

export const MAX_EXPENSE_RUPEES = 10_00_000;

/** Share of `part` in `whole` as a whole-number percentage (0 when whole is 0). */
export function percentOf(part: number, whole: number): number {
  if (whole <= 0) return 0;
  return Math.round((part / whole) * 100);
}
