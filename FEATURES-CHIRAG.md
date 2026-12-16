# C-F2 — Report CSV Export

## What the export contains

The Reports page has an **Export CSV** button for its selected month. The downloaded `ledgerly-report-YYYY-MM.csv` contains:

1. **Spend by category** — category, claim count and total amount.
2. **Spend by person** — person, claim count and total amount. This section is included only for admins and owners.

Both sections include a total row. Amounts are formatted from integer paise as plain rupee numbers with two decimal places, no currency symbol and no thousands separators. The CSV uses approved and reimbursed claims by `spent_on`; submitted, draft and rejected claims are not included.

## What “opens safely” means

Names and other text are quoted and their embedded double quotes are escaped, so commas and line breaks stay inside their cell. Text beginning with `=`, `+`, `-` or `@` is prefixed with an apostrophe. The same protection applies when formula text is preceded by whitespace, tabs, control characters or Unicode format characters. This prevents Excel and Google Sheets from interpreting untrusted text as a spreadsheet formula when opening the CSV. The report’s trusted numeric amounts are left as numeric cells so spreadsheet totals continue to work.

The file is UTF-8 with a BOM for spreadsheet compatibility and uses CRLF record endings. The export includes summarized report fields only; it does not export merchant names or claim descriptions.

## Authorization and totals

The export route requires a signed-in member. It calls the existing report calculations, which scope members to their own claims and admins/owners to their team. Person-level rows are included only for team-scoped reports. Month validation uses `YYYY-MM`; the server’s default month uses `TEAM_TIMEZONE`.

Category totals and report totals come from `monthlySummary()`. Person rows use `memberBreakdown()`. Counts and amounts remain integer paise until CSV formatting, and automated tests compare the section totals against the report-service totals.

## Testing

The CSV export tests cover admin, owner and member output; anonymous and invalid-month responses; team scoping; status and spend-date filters; totals; empty months; month/year and leap-year boundaries; timestamp crossings; output headers; numeric formatting; Unicode and multiline text; and spreadsheet formula-injection attempts.

## Verification

- `npm test`: 121 passed, 0 failed, 0 skipped across 19 suites.
- `npm run typecheck`: passed.
- `npm run build`: successful; 33/33 static pages generated.
