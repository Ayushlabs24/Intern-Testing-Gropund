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

# C-F3 — Year-over-Year Spending Comparison

## What the comparison shows

The Reports page compares the selected calendar month with the same month in the prior year. It shows category spending for both periods, the paise-based amount difference, and percentage change, plus an overall total row. Categories with spending in either period are included. Positive current spend after a zero prior-year baseline displays **new**; zero current spend after positive prior-year spend displays **-100%**. When both overall totals are zero, the total percentage displays **0%**.

## Calculation and permissions

`GET /api/reports/yoy?month=YYYY-MM` validates the month and defaults an omitted month using `TEAM_TIMEZONE`. The report service derives the previous year by calendar year and uses independent `monthBounds()` for both periods. SQL groups by the stable stored category value and sums integer `amount_paise` for approved and reimbursed claims selected by `spent_on`. Categories are sorted by current spend descending, then category name ascending. The total percentage is computed from the two overall totals, not averaged from category percentages.

The query uses the same role scope as other reports: members see their own claims, and admins and owners see their team. Team id is included in the SQL filter. A request runs one session lookup query and one aggregate report query, regardless of category count.

## Test coverage

The 16 C-F3 tests cover comparison math and zero baselines; category union and sorting; claim statuses and spend dates; team/member scopes; month validation and defaults; December and February boundaries; and the actual SQL query count.

# C-F1 — Budget Rollover

## What rollover does

Admins can turn rollover on or off per budget. A setting change takes effect at the start of the next calendar month in `TEAM_TIMEZONE`. When enabled, the prior month's underspend increases this month's limit; prior overspend reduces it, with the effective limit clamped at zero. Rollover from the prior month is not included in the next calculation, so unused rollover does not compound.

The calculation uses integer paise and approved or reimbursed claims by `spent_on`. The existing budget schema stores one base amount per budget rather than a monthly history, so the current base amount is also used when calculating the prior month's adjustment. This assumption is documented in the business rules.

The Budgets page shows base amount, rollover amount and effective limit. The 80% and 100% alert thresholds use the effective limit and retain duplicate prevention. With a zero effective limit, any positive spending triggers both alerts.

## Verification

`tests/budget-rollover.test.ts` covers defaults, enabling and disabling mid-month, underspend, overspend, zero limit, no compounding, counted claim statuses, `spent_on`, effective-limit alerts, year and February boundaries, paise precision, timezone activation, authorization, input validation and schema compatibility.

# Integrated verification

- `npm test`: 156 passed, 0 failed, 0 skipped across 21 suites.
- `npm run typecheck`: passed.
- `npm run build`: successful; 34/34 static pages generated.

# C-F4 — Better Recurring Expense Controls

## Controls and schedule rules

Recurring expenses support an optional inclusive end date, one pending skip, and a pause-until date. The end date may be set, changed, or cleared. A scheduled run on the end date is allowed; delayed jobs catch up only through that date. Existing series have no end date by default.

Skip is a single persisted flag. Repeated requests while a skip is pending do not queue more skips. The first eligible occurrence is skipped and the existing monthly schedule continues from the original `start_on` day, including after February and year changes.

Pause-until prevents earlier scheduled occurrences from being created, and the job advances over those dates without making catch-up claims. The pause-until date itself is eligible if it matches a scheduled date; otherwise the next original schedule date is eligible. A pending skip stays pending until the first eligible run after the pause. Clearing a pause prevents missed paused dates from being caught up.

The page displays up to six upcoming eligible dates. The preview shares the job's month-end schedule helpers and applies end, pause, skip and active-state rules without changing stored data.

## Data safety and authorization

The migration adds nullable `end_on` and `pause_until`, a default-off `skip_next_run` flag, and a nullable occurrence key on claims. Existing rows keep their data and receive null/default values. A partial unique SQLite index protects non-null occurrence keys without deleting or rewriting historical claims. Before creating a new occurrence, the job also adopts an existing unkeyed recurring claim for the same series and `spent_on` date.

The claim insert and schedule cursor advance run in one SQLite transaction. If advancing the schedule fails, the new claim and its event roll back together. The key is based on recurring-series ID plus the scheduled date, so separate series can still create separate claims on the same date. APIs require a signed-in user and recurring controls are scoped to the owner's current team and account.

## Verification and assumptions

The C-F4 regression tests cover inclusive and removed end dates, invalid ranges, single skips, repeated skip requests, pause and skip interaction, pause date eligibility, no paused catch-up, preview month-end and year boundaries, read-only preview, ownership checks, overlapping runs, migration of existing rows, and transaction rollback/retry. The existing C-2 schedule tests still cover leap and non-leap February and restoration of the original day after shorter months.

Assumptions: the end date is inclusive; the pause-until date itself is eligible when scheduled; repeated skip requests maintain one pending skip; manual pause/resume keeps the existing behavior, while pause-until explicitly drops dates missed during its period. Historical claims are retained, even if a user later moves an end date earlier.
