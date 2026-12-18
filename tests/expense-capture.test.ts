import assert from 'node:assert/strict';
import { before, describe, test } from 'node:test';
import { daysAgo, members, seedTeam } from './helpers';

const { parseReceiptText, fieldsFromExtraction } = await import('../src/lib/expenses/capture/extract');
const { verifyCapture } = await import('../src/lib/expenses/capture/verify');
const { confirmCapture } = await import('../src/lib/expenses/capture/service');
const { insertCapture } = await import('../src/lib/expenses/capture/repo');
const svc = await import('../src/lib/expenses/service');
const { HttpError } = await import('../src/lib/core/errors');

before(seedTeam);

const INVOICE = `
TAJ PALACE HOTEL
TAX INVOICE
GSTIN: 27AABCT1234A1Z5
Invoice No: INV-88421
Date: 12/12/2026
Room charges
CGST: 450.00
SGST: 450.00
Total Amount: ₹12,450.00
`;

describe('receipt extraction', () => {
  test('reads merchant, date, amount, GST, invoice and category from a bill', () => {
    const extraction = parseReceiptText(INVOICE, 'tesseract');
    assert.equal(extraction.expenseRelated, true);
    assert.match(extraction.merchant.value ?? '', /TAJ PALACE HOTEL/i);
    assert.equal(extraction.spentOn.value, '2026-12-12');
    assert.equal(extraction.amount.value, 12450);
    assert.equal(extraction.currency.value, 'INR');
    assert.equal(extraction.gstin.value, '27AABCT1234A1Z5');
    assert.equal(extraction.invoiceNumber.value, 'INV-88421');
    assert.equal(extraction.category.value, 'Lodging');
    assert.equal(extraction.taxAmount.value, 900);
  });

  test('flags a document that is not expense-related', () => {
    const extraction = parseReceiptText('Happy birthday from the team picnic photo', 'tesseract');
    assert.equal(extraction.expenseRelated, false);
    assert.equal(extraction.amount.confidence, 'missing');
  });

  test('rejects a programming exam photo as a bill', () => {
    const extraction = parseReceiptText(
      `Programming Exam
Write a C program with a global variable initialized to 10.
Critical Security Guidelines
STRICTLY BLOCKED FUNCTIONS`,
      'tesseract',
    );
    assert.equal(extraction.expenseRelated, false);
    assert.equal(extraction.merchant.value, null);
    assert.equal(extraction.category.value, null);
  });

  test('reads every field from a MakeMyTrip tax invoice, including noisy OCR', () => {
    const extraction = parseReceiptText(
      `MAKEMYTRIP (INDIA) PRIVATE LIMITED
TAX INVOICE
Booking ID
NH74167460897318
Invoice No.
MO6HL 26115425862
Date
25 Jan 2026
GSTIN
06AADCM5146R12Z
Hotel Name
Sri Sathiya Sai Residency
Service Description
Reservation service for accommodation
PAYMENT BREAKUP
Accommodation Charges 12484.5
Service Fees 594.5
Grand Total 211844.0`,
      'tesseract',
    );
    assert.equal(extraction.expenseRelated, true);
    assert.match(extraction.merchant.value ?? '', /MAKEMYTRIP/i);
    assert.equal(extraction.spentOn.value, '2026-01-25');
    assert.equal(extraction.amount.value, 11844);
    assert.equal(extraction.currency.value, 'INR');
    assert.equal(extraction.gstin.value, '06AADCM5146R1ZZ');
    assert.equal(extraction.invoiceNumber.value, 'M06HL26115425862');
    assert.equal(extraction.category.value, 'Lodging');
  });

  test('does not treat a date sitting next to GSTIN as the GSTIN', () => {
    const extraction = parseReceiptText(
      `TAX INVOICE
Invoice No. M06HL26115425862
Date GSTIN
25 Jan 2026 06AADCM5146R12Z
Hotel accommodation
Grand Total 11844.0`,
      'tesseract',
    );
    assert.equal(extraction.gstin.value, '06AADCM5146R1ZZ');
    assert.equal(extraction.invoiceNumber.value, 'M06HL26115425862');
    assert.equal(extraction.currency.value, 'INR');
  });

  test('marks missing fields so the employee can correct them', () => {
    const extraction = parseReceiptText('TAX INVOICE\nThank you', 'tesseract');
    const fields = fieldsFromExtraction(extraction);
    assert.equal(fields.amount, 0);
    assert.equal(fields.spentOn, '');
  });
});

describe('capture verification', () => {
  test('warns about policy limits and dates without treating them as duplicates', async () => {
    const extraction = parseReceiptText(INVOICE, 'tesseract');
    const verification = await verifyCapture(
      members.m3,
      {
        amount: 6000,
        currency: 'INR',
        category: 'Food',
        merchant: 'Cafe',
        description: '',
        spentOn: daysAgo(1),
      },
      extraction,
    );
    assert.ok(verification.policyProblems.some((p) => /limited/i.test(p)));
    assert.equal(verification.duplicates.length, 0);
  });

  test('warns about a possible duplicate and does not reject it', async () => {
    const spentOn = daysAgo(3);
    await svc.createExpense(members.m3, {
      amount: 840,
      currency: 'INR',
      category: 'Food',
      merchant: 'Blue Tokai',
      spentOn,
    });
    const extraction = parseReceiptText('Blue Tokai\nReceipt\nTotal ₹840.00', 'tesseract');
    const verification = await verifyCapture(
      members.m3,
      {
        amount: 840,
        currency: 'INR',
        category: 'Food',
        merchant: 'Blue Tokai',
        description: '',
        spentOn,
        invoiceNumber: '',
      },
      extraction,
    );
    assert.ok(verification.duplicates.length >= 1);
    assert.ok(verification.warnings.some((w) => /duplicate/i.test(w)));
  });
});

describe('confirm capture', () => {
  test('saves a draft through the existing expense lifecycle', async () => {
    const extraction = parseReceiptText(INVOICE, 'tesseract');
    const captureId = insertCapture({
      teamId: members.m4.teamId,
      userId: members.m4.userId,
      kind: 'bill',
      fileName: 'bill.png',
      mime: 'image/png',
      storedName: 'missing.png',
      ocrText: extraction.ocrText,
      extractionJson: JSON.stringify(extraction),
      invoiceNumber: extraction.invoiceNumber.value,
    });

    const expense = await confirmCapture(members.m4, {
      captureId,
      submit: false,
      fields: {
        amount: 2450,
        currency: 'INR',
        category: 'Lodging',
        merchant: 'Taj Palace Hotel',
        description: 'Client stay',
        spentOn: daysAgo(2),
        invoiceNumber: 'INV-88421',
        gstin: '27AABCT1234A1Z5',
        taxAmount: 900,
      },
    });
    assert.equal(expense.status, 'draft');
    assert.equal(expense.merchant, 'Taj Palace Hotel');
    assert.match(expense.description, /INV-88421/);
  });

  test('submits for approval using the existing submit rules', async () => {
    const extraction = parseReceiptText(INVOICE, 'tesseract');
    const captureId = insertCapture({
      teamId: members.m4.teamId,
      userId: members.m4.userId,
      kind: 'screenshot',
      fileName: 'order.png',
      mime: 'image/png',
      storedName: 'missing.png',
      ocrText: extraction.ocrText,
      extractionJson: JSON.stringify(extraction),
      invoiceNumber: 'INV-SUBMIT-1',
    });

    const expense = await confirmCapture(members.m4, {
      captureId,
      submit: true,
      fields: {
        amount: 499,
        currency: 'INR',
        category: 'Food',
        merchant: 'Cafe Madras',
        description: '',
        spentOn: daysAgo(1),
        invoiceNumber: 'INV-SUBMIT-1',
      },
    });
    assert.equal(expense.status, 'submitted');
  });

  test('blocks submission that fails existing policy and leaves a draft', async () => {
    const extraction = parseReceiptText(INVOICE, 'tesseract');
    const captureId = insertCapture({
      teamId: members.m3.teamId,
      userId: members.m3.userId,
      kind: 'bill',
      fileName: 'food.png',
      mime: 'image/png',
      storedName: 'missing.png',
      ocrText: extraction.ocrText,
      extractionJson: JSON.stringify(extraction),
      invoiceNumber: 'INV-OVER',
    });

    await assert.rejects(
      () =>
        confirmCapture(members.m3, {
          captureId,
          submit: true,
          fields: {
            amount: 9000,
            currency: 'INR',
            category: 'Food',
            merchant: 'Big Meal',
            description: '',
            spentOn: daysAgo(1),
          },
        }),
      (err: unknown) => err instanceof HttpError && err.status === 422,
    );
  });

  test('does not create a claim from a photo that is not a bill', async () => {
    const extraction = parseReceiptText('Programming Exam\nWrite a C program', 'tesseract');
    const captureId = insertCapture({
      teamId: members.m4.teamId,
      userId: members.m4.userId,
      kind: 'bill',
      fileName: 'exam.jpg',
      mime: 'image/jpeg',
      storedName: 'missing.jpg',
      ocrText: extraction.ocrText,
      extractionJson: JSON.stringify(extraction),
      invoiceNumber: null,
    });
    await assert.rejects(
      () =>
        confirmCapture(members.m4, {
          captureId,
          submit: false,
          fields: {
            amount: 100,
            currency: 'INR',
            category: 'Other',
            merchant: 'Exam',
            description: '',
            spentOn: daysAgo(1),
          },
        }),
      (err: unknown) => err instanceof HttpError && err.status === 400,
    );
  });

  test('another team cannot confirm someone else\'s capture', async () => {
    const extraction = parseReceiptText(INVOICE, 'tesseract');
    const captureId = insertCapture({
      teamId: members.m3.teamId,
      userId: members.m3.userId,
      kind: 'bill',
      fileName: 'bill.png',
      mime: 'image/png',
      storedName: 'missing.png',
      ocrText: extraction.ocrText,
      extractionJson: JSON.stringify(extraction),
      invoiceNumber: null,
    });
    await assert.rejects(
      () =>
        confirmCapture(members.outsider, {
          captureId,
          submit: false,
          fields: {
            amount: 100,
            currency: 'INR',
            category: 'Food',
            merchant: 'Cafe',
            description: '',
            spentOn: daysAgo(1),
          },
        }),
      (err: unknown) => err instanceof HttpError && err.status === 404,
    );
  });
});
