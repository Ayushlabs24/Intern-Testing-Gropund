import type { Member } from '../auth/session';
import { memberBreakdown, monthlySummary } from './service';

/** Prefix spreadsheet formula triggers, including those hidden by leading controls. */
const FORMULA_PREFIX = /^[\s\p{Cc}\p{Cf}]*[=+\-@]/u;

/** Quote a text cell and neutralize content that spreadsheet apps may execute as a formula. */
export function csvTextCell(value: string): string {
  const safeValue = FORMULA_PREFIX.test(value) ? `'${value}` : value;
  return `"${safeValue.replaceAll('"', '""')}"`;
}

/** Format integer paise as a plain numeric rupee value without floating-point rounding. */
export function csvRupees(paise: number): string {
  const sign = paise < 0 ? '-' : '';
  const absolute = Math.abs(paise);
  const rupees = Math.floor(absolute / 100);
  const subRupees = String(absolute % 100).padStart(2, '0');
  return `${sign}${rupees}.${subRupees}`;
}

function row(cells: string[]): string {
  return cells.join(',');
}

/** Build the same monthly totals shown on the Reports page into two CSV sections. */
export function monthlyReportCsv(member: Member, month: string): string {
  const summary = monthlySummary(member, month);
  const rows = [
    row([csvTextCell('Spend by category')]),
    row([csvTextCell('Category'), csvTextCell('Claims'), csvTextCell('Amount (rupees)')]),
    ...summary.byCategory.map((item) => row([
      csvTextCell(item.category),
      String(item.count),
      csvRupees(item.totalPaise),
    ])),
    row([csvTextCell('Total'), '', csvRupees(summary.totalPaise)]),
  ];

  if (summary.scope === 'team') {
    const people = memberBreakdown(member, month);
    rows.push('', row([csvTextCell('Spend by person')]), row([
      csvTextCell('Person'),
      csvTextCell('Claims'),
      csvTextCell('Amount (rupees)'),
    ]));
    rows.push(...people.map((person) => row([
      csvTextCell(person.name),
      String(person.count),
      csvRupees(person.totalPaise),
    ])));
    rows.push(row([csvTextCell('Total'), '', csvRupees(summary.totalPaise)]));
  }

  // BOM helps Excel identify UTF-8 names; CRLF is the common spreadsheet CSV line ending.
  return `\uFEFF${rows.join('\r\n')}\r\n`;
}
