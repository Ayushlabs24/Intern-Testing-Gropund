'use client';

import { useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import ExpenseForm, { type ExpenseFormValues } from '@/components/ExpenseForm';
import { ErrorBox } from '@/components/ui';
import { ApiError, post } from '@/lib/client/api';
import { todayLocal } from '@/lib/client/format';
import { CATEGORIES, CURRENCIES } from '@/lib/core/constants';
import type { CaptureFields, CaptureKind, CaptureReview, FieldConfidence } from '@/lib/expenses/capture/types';
import type { Expense } from '@/lib/expenses/types';

type Step = 'choose' | 'manual' | 'upload' | 'review';

const ACCEPT = 'image/jpeg,image/png,image/webp,application/pdf';
const EXT_MIME: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  pdf: 'application/pdf',
};

function confidenceLabel(value: FieldConfidence): string {
  if (value === 'high') return 'High';
  if (value === 'medium') return 'Medium';
  if (value === 'low') return 'Low';
  return 'Missing';
}

function inferMime(file: File): string {
  if (file.type) return file.type === 'image/jpg' ? 'image/jpeg' : file.type;
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  return EXT_MIME[ext] ?? '';
}

function normalizeCaptureFile(file: File, fallbackName: string): File {
  const type = inferMime(file) || 'image/png';
  const name = file.name?.trim() || fallbackName;
  if (file.type === type && file.name === name) return file;
  return new File([file], name, { type });
}

function fileFromList(files: FileList | File[] | null | undefined): File | null {
  if (!files || files.length === 0) return null;
  return files[0] ?? null;
}

function fileFromClipboard(data: DataTransfer | null): File | null {
  if (!data) return null;
  const fromFiles = fileFromList(data.files);
  if (fromFiles) return normalizeCaptureFile(fromFiles, 'pasted-receipt.png');
  for (const item of Array.from(data.items)) {
    if (item.kind === 'file' && (item.type.startsWith('image/') || item.type === 'application/pdf')) {
      const file = item.getAsFile();
      if (file) return normalizeCaptureFile(file, item.type === 'application/pdf' ? 'pasted-receipt.pdf' : 'pasted-receipt.png');
    }
  }
  return null;
}

async function uploadReceipt(kind: CaptureKind, file: File): Promise<CaptureReview> {
  const body = new FormData();
  body.set('kind', kind);
  body.set('file', file);
  const res = await fetch('/api/expenses/capture', { method: 'POST', body });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, json?.error ?? `Request failed (${res.status})`, json?.details);
  return json as CaptureReview;
}

export default function SmartExpenseCapture({
  onCreated,
  onCancel,
  onSaveManual,
}: {
  onCreated: (expense: Expense) => void;
  onCancel: () => void;
  onSaveManual: (values: ExpenseFormValues) => Promise<void>;
}) {
  const [step, setStep] = useState<Step>('choose');
  const [kind, setKind] = useState<CaptureKind>('bill');
  const [review, setReview] = useState<CaptureReview | null>(null);
  const [fields, setFields] = useState<CaptureFields | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const missing = useMemo(() => new Set(review?.verification.missing ?? []), [review]);
  const uncertain = useMemo(() => new Set(review?.verification.uncertain ?? []), [review]);

  async function takeFile(file: File | null) {
    if (!file || busy) return;
    setBusy(true);
    setError(null);
    try {
      const next = await uploadReceipt(kind, normalizeCaptureFile(file, kind === 'screenshot' ? 'pasted-screenshot.png' : 'receipt-photo.png'));
      setReview(next);
      setFields(next.fields);
      setStep('review');
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
      setDragging(false);
    }
  }

  async function onFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0] ?? null;
    e.target.value = '';
    await takeFile(file);
  }

  function onDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragging(false);
    void takeFile(fileFromList(e.dataTransfer.files));
  }

  useEffect(() => {
    if (step !== 'upload') return;
    const onWindowPaste = (e: globalThis.ClipboardEvent) => {
      const file = fileFromClipboard(e.clipboardData);
      if (!file) return;
      e.preventDefault();
      void takeFile(file);
    };
    window.addEventListener('paste', onWindowPaste);
    return () => window.removeEventListener('paste', onWindowPaste);
  }, [step, kind, busy]);

  async function recheck(next: CaptureFields) {
    if (!review) return;
    setFields(next);
    try {
      const updated = await post<CaptureReview>('/api/expenses/capture/verify', { captureId: review.captureId, fields: next });
      setReview(updated);
    } catch (err) {
      setError(err);
    }
  }

  async function confirm(submit: boolean) {
    if (!review || !fields) return;
    setBusy(true);
    setError(null);
    try {
      const expense = await post<Expense>('/api/expenses/capture/confirm', {
        captureId: review.captureId,
        fields,
        submit,
      });
      onCreated(expense);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  function setField<K extends keyof CaptureFields>(key: K, value: CaptureFields[K]) {
    if (!fields) return;
    const next = { ...fields, [key]: value };
    setFields(next);
  }

  return (
    <section className="card" style={{ marginBottom: 16 }}>
      <div className="row" style={{ marginBottom: 12 }}>
        <h2 style={{ margin: 0 }}>New expense</h2>
        <span className="spacer" />
        {step !== 'choose' && (
          <button type="button" className="ghost" onClick={() => { setStep('choose'); setReview(null); setFields(null); setError(null); }}>
            Back
          </button>
        )}
      </div>

      {step === 'choose' && (
        <div className="grid grid-3">
          <button
            type="button"
            className="secondary"
            style={{ textAlign: 'left', padding: 14, height: '100%' }}
            onClick={() => { setKind('bill'); setStep('upload'); }}
          >
            <strong>Upload a bill photo</strong>
            <div className="muted small" style={{ marginTop: 6 }}>Photo or scanned copy of a physical bill.</div>
          </button>
          <button
            type="button"
            className="secondary"
            style={{ textAlign: 'left', padding: 14, height: '100%' }}
            onClick={() => { setKind('screenshot'); setStep('upload'); }}
          >
            <strong>Upload a screenshot</strong>
            <div className="muted small" style={{ marginTop: 6 }}>Online order, email invoice, or digital receipt.</div>
          </button>
          <button
            type="button"
            className="secondary"
            style={{ textAlign: 'left', padding: 14, height: '100%' }}
            onClick={() => setStep('manual')}
          >
            <strong>Enter details manually</strong>
            <div className="muted small" style={{ marginTop: 6 }}>Use the existing expense form.</div>
          </button>
        </div>
      )}

      {step === 'manual' && <ExpenseForm onSave={onSaveManual} onCancel={onCancel} />}

      {step === 'upload' && (
        <div className="stack">
          <p className="muted" style={{ margin: 0 }}>
            {kind === 'bill'
              ? 'Add a photo or scan of the bill. Ledgerly will read the merchant, date, amount, tax, and invoice number.'
              : 'Add a screenshot of the order, email invoice, or digital receipt.'}
          </p>
          <div
            tabIndex={0}
            onDragEnter={(e) => { e.preventDefault(); setDragging(true); }}
            onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
            onDragLeave={(e) => { e.preventDefault(); setDragging(false); }}
            onDrop={onDrop}
            style={{
              border: `1px dashed ${dragging ? 'var(--accent)' : 'var(--line)'}`,
              background: dragging ? 'var(--accent-soft)' : '#fafbfc',
              borderRadius: 8,
              padding: 20,
              textAlign: 'center',
            }}
          >
            <strong>Drop a photo here</strong>
            <div className="muted small" style={{ marginTop: 6 }}>
              Or paste with Ctrl+V, or choose a file to upload.
            </div>
            <div className="row" style={{ justifyContent: 'center', marginTop: 12 }}>
              <button type="button" className="secondary" disabled={busy} onClick={() => fileInput.current?.click()}>
                Upload photo
              </button>
            </div>
            <input
              ref={fileInput}
              type="file"
              accept={ACCEPT}
              onChange={onFile}
              disabled={busy}
              style={{ display: 'none' }}
            />
          </div>
          {busy && <p className="muted">Reading the document…</p>}
          <ErrorBox error={error} />
          <div className="row">
            <button type="button" className="ghost" onClick={onCancel}>Cancel</button>
          </div>
        </div>
      )}

      {step === 'review' && review && fields && (
        <div className="stack">
          {review.extraction.expenseRelated ? (
            <div className="alert success">Verified: this photo is a bill, invoice, or receipt.</div>
          ) : (
            <div className="alert error">This photo is not a bill. Upload a bill, invoice, or receipt photo to continue.</div>
          )}
          {review.verification.warnings
            .filter((w) => !/verified: this file looks like a bill/i.test(w) && !/not a bill, invoice, or receipt/i.test(w))
            .map((w) => (
            <div key={w} className="alert info">{w}</div>
          ))}
          {review.verification.policyProblems.length > 0 && (
            <div className="alert error">
              Policy checks
              <ul>
                {review.verification.policyProblems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            </div>
          )}
          {review.verification.duplicates.length > 0 && (
            <div className="alert info">
              Possible duplicate claims
              <ul>
                {review.verification.duplicates.map((d) => (
                  <li key={d.expenseId}>
                    #{d.expenseId} · {d.merchant} · {d.spentOn} · {d.reasons.join(', ')}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {review.extraction.notes.length > 0 && (
            <div className="muted small">{review.extraction.notes.join(' ')}</div>
          )}

          <div className="grid grid-2">
            <div>
              <h2>Document</h2>
              {review.mime === 'application/pdf' ? (
                <iframe title="Receipt preview" src={review.previewUrl} style={{ width: '100%', height: 360, border: '1px solid var(--line)', borderRadius: 6 }} />
              ) : (
                <img src={review.previewUrl} alt="Uploaded receipt" style={{ width: '100%', border: '1px solid var(--line)', borderRadius: 6 }} />
              )}
              <div className="muted small" style={{ marginTop: 6 }}>{review.fileName}</div>
            </div>

            <form
              className="form-grid"
              onSubmit={(e) => {
                e.preventDefault();
              }}
            >
              <label>
                Amount
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  value={fields.amount || ''}
                  onChange={(e) => setField('amount', Number(e.target.value))}
                  onBlur={() => fields && recheck(fields)}
                />
                <span className="muted small">{missing.has('Amount') ? 'Missing' : uncertain.has('Amount') ? 'Low confidence' : confidenceLabel(review.extraction.amount.confidence)}</span>
              </label>
              <label>
                Currency
                <select value={fields.currency} onChange={(e) => { const next = { ...fields, currency: e.target.value as CaptureFields['currency'] }; setFields(next); recheck(next); }}>
                  {CURRENCIES.map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
                <span className="muted small">{confidenceLabel(review.extraction.currency.confidence)}</span>
              </label>
              <label>
                Merchant
                <input
                  value={fields.merchant}
                  maxLength={120}
                  onChange={(e) => setField('merchant', e.target.value)}
                  onBlur={() => fields && recheck(fields)}
                />
                <span className="muted small">{missing.has('Merchant') ? 'Missing' : uncertain.has('Merchant') ? 'Low confidence' : confidenceLabel(review.extraction.merchant.confidence)}</span>
              </label>
              <label>
                Category
                <select value={fields.category} onChange={(e) => { const next = { ...fields, category: e.target.value as CaptureFields['category'] }; setFields(next); recheck(next); }}>
                  {CATEGORIES.map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
                <span className="muted small">{missing.has('Category') ? 'Please choose' : confidenceLabel(review.extraction.category.confidence)}</span>
              </label>
              <label>
                Date of spend
                <input
                  type="date"
                  value={fields.spentOn}
                  max={todayLocal()}
                  onChange={(e) => setField('spentOn', e.target.value)}
                  onBlur={() => fields && recheck(fields)}
                />
                <span className="muted small">{missing.has('Date of spend') ? 'Missing' : uncertain.has('Date of spend') ? 'Low confidence' : confidenceLabel(review.extraction.spentOn.confidence)}</span>
              </label>
              <label>
                Invoice number
                <input
                  value={fields.invoiceNumber ?? ''}
                  onChange={(e) => setField('invoiceNumber', e.target.value)}
                  onBlur={() => fields && recheck(fields)}
                />
                <span className="muted small">{confidenceLabel(review.extraction.invoiceNumber.confidence)}</span>
              </label>
              <label>
                GSTIN
                <input value={fields.gstin ?? ''} onChange={(e) => setField('gstin', e.target.value)} />
                <span className="muted small">{confidenceLabel(review.extraction.gstin.confidence)}</span>
              </label>
              <label>
                Tax amount
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={fields.taxAmount ?? ''}
                  onChange={(e) => setField('taxAmount', e.target.value === '' ? null : Number(e.target.value))}
                />
                <span className="muted small">{confidenceLabel(review.extraction.taxAmount.confidence)}</span>
              </label>
              <label className="full">
                Description
                <textarea maxLength={500} value={fields.description} onChange={(e) => setField('description', e.target.value)} />
              </label>
              <div className="full">
                <ErrorBox error={error} />
              </div>
              <div className="full row">
                <button type="button" className="secondary" disabled={busy || missing.size > 0 || !review.extraction.expenseRelated} onClick={() => confirm(false)}>
                  Save as Draft
                </button>
                <button type="button" disabled={busy || missing.size > 0 || !review.extraction.expenseRelated} onClick={() => confirm(true)}>
                  Submit for Approval
                </button>
                <button type="button" className="ghost" onClick={onCancel}>
                  Cancel
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {step === 'choose' && (
        <div className="row" style={{ marginTop: 12 }}>
          <button type="button" className="ghost" onClick={onCancel}>Cancel</button>
        </div>
      )}
    </section>
  );
}
