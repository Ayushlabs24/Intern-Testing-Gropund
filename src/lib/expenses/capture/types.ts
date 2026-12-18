import type { Category, Currency } from '../../core/constants';

export type CaptureKind = 'bill' | 'screenshot';
export type FieldConfidence = 'high' | 'medium' | 'low' | 'missing';
export type CaptureEngine = 'openai' | 'tesseract' | 'pdf-text' | 'none';

export interface ExtractedField<T> {
  value: T | null;
  confidence: FieldConfidence;
}

export interface CaptureExtraction {
  expenseRelated: boolean;
  expenseRelatedConfidence: FieldConfidence;
  merchant: ExtractedField<string>;
  spentOn: ExtractedField<string>;
  amount: ExtractedField<number>;
  currency: ExtractedField<Currency>;
  category: ExtractedField<Category>;
  gstin: ExtractedField<string>;
  taxAmount: ExtractedField<number>;
  invoiceNumber: ExtractedField<string>;
  description: ExtractedField<string>;
  notes: string[];
  ocrText: string;
  engine: CaptureEngine;
}

export interface CaptureFields {
  amount: number;
  currency: Currency;
  category: Category;
  merchant: string;
  description: string;
  spentOn: string;
  gstin?: string;
  taxAmount?: number | null;
  invoiceNumber?: string;
}

export interface DuplicateMatch {
  expenseId: number;
  merchant: string;
  amountPaise: number;
  spentOn: string;
  status: string;
  invoiceNumber: string | null;
  reasons: string[];
}

export interface CaptureVerification {
  missing: string[];
  uncertain: string[];
  policyProblems: string[];
  duplicates: DuplicateMatch[];
  warnings: string[];
}

export interface CaptureReview {
  captureId: number;
  kind: CaptureKind;
  fileName: string;
  mime: string;
  previewUrl: string;
  extraction: CaptureExtraction;
  fields: CaptureFields;
  verification: CaptureVerification;
}
