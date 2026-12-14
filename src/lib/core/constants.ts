export const CATEGORIES = [
  'Food',
  'Travel',
  'Lodging',
  'Office',
  'Software',
  'Utilities',
  'Training',
  'Other',
] as const;
export type Category = (typeof CATEGORIES)[number];

export const CURRENCIES = ['INR', 'USD', 'EUR', 'AED', 'GBP'] as const;
export type Currency = (typeof CURRENCIES)[number];

export const ROLES = ['member', 'admin', 'owner'] as const;
export type Role = (typeof ROLES)[number];

export const PAGE_SIZE = 20;
