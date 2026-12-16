# Task 1 — Bug Fix Notes

## C-1 — Budget month used claim creation date

### 1. Reproduction

1. Create an approved or reimbursed claim with `spent_on` in one month and `created_at` in another.
2. View the matching monthly budget and report.

Expected: the claim counts in the month of its spend date, matching the report and the business rule. Before the fix, the budget used `created_at`, so the spend was attributed to the month the claim was entered. The regression test reproduces a December budget/report mismatch using a November 28 claim entered December 2.

### 2. Root cause

`src/lib/budgets/service.ts` used `strftime('%Y-%m', created_at) = @month` (the old query). Business rules in `docs/BUSINESS_RULES.md` §4 say monthly budget spend is based on spend date in the team's timezone. Reports already filter by `spent_on` in `src/lib/reports/service.ts`.

### 3. Fix

Before:

```sql
AND strftime('%Y-%m', created_at) = @month
```

After (`src/lib/budgets/service.ts:46,51`):

```sql
AND spent_on BETWEEN @first AND @last
```

```ts
const { first, last } = monthBounds(month);
return (spentStmt.get({ teamId: budget.team_id, category: budget.category, userId: budget.user_id, first, last }) as { spent: number })
  .spent;
```

`monthBounds` supplies inclusive calendar-date bounds; using the stored `spent_on` date aligns budgets with reports and the team's month definition.

### 4. Testing

`tests/budgets-reports.test.ts` has 6 regression tests. They cover the reported December mismatch, excluded draft/submitted/rejected claims, creation and approval dates differing from spend date, inclusive month edges across UTC timestamps in Asia/Kolkata, team and personal scope, and an empty month. The reported combined-branch result is 6 C-1 tests passed.

### 5. Damage assessment

Confirmed: the old calculation could put a claim in a different budget month from its spend date; this is the behavior reproduced by the regression test. No historical production records were inspected, so actual affected claims or months are unconfirmed. Budget totals and reports are calculated from claims, so corrected totals recalculate from the source data. Previously stored budget alerts or notifications could have been influenced by the wrong aggregate; review affected months if such records exist. No alert history correction is performed by this code change.

## C-2 — Monthly recurring dates overflowed and drifted

### 1. Reproduction

1. Create a monthly recurring claim starting on January 31.
2. Advance the schedule through February and March, or let the daily job miss one or more runs.

Expected: one draft per calendar month, on the original day when possible; short months use their last day, then the original day resumes when possible. For example, January 31 → February 28 → March 31. Before the fix, JavaScript `setUTCMonth` could overflow January 31 into March 3; using a clamped date as the next anchor could also drift later runs. This could leave a month without a claim and place a claim on an incorrect date.

### 2. Root cause

`src/lib/recurring/schedule.ts` previously advanced by calling `setUTCMonth` on the current date, which overflows dates that do not exist in the next month. `runsBetween` repeatedly used that result as its next anchor. `src/lib/recurring/service.ts` also used the current cursor as the schedule anchor, without restoring the day from `start_on`.

### 3. Fix

Before (`src/lib/recurring/schedule.ts`):

```ts
d.setUTCMonth(d.getUTCMonth() + 1);
return d.toISOString().slice(0, 10);
```

After (`src/lib/recurring/schedule.ts:7-20`):

```ts
function runInMonth(year: number, month: number, scheduledDay: number): string {
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(scheduledDay, lastDay))).toISOString().slice(0, 10);
}
```

`nextMonthlyRun` now accepts the scheduled day and clamps only within the target month. `runsBetween` retains the initial day as its anchor. In `src/lib/recurring/service.ts:97-101,121-122`, the job gets that day from `start_on`, normalizes a possibly drifted `next_run_on` within its month, waits if the normalized date is still in the future, and advances with the original scheduled day. The existing catch-up loop creates due drafts and advances the cursor after each successful creation.

### 4. Testing

`tests/recurring-schedule.test.ts` has 16 regression tests. They cover 28th, 29th, 30th and 31st schedules; leap and non-leap February; returning to the original day after a short month; March-to-April clamping; year boundaries; missed-run catch-up; normalizing a previously overflowed cursor; duplicate invocation; and the Asia/Kolkata midnight boundary. The reported combined-branch result is 16 C-2 tests passed.

### 5. Damage assessment

Confirmed: the old date arithmetic could overflow and drift; the tests reproduce the date calculations and cursor correction. No production recurring records or generated claims were inspected, so actual missing or misdated claims are unconfirmed.

For a missing historical date, first check whether a claim already exists for that recurring series and cycle. The job catches up from the stored `next_run_on`; it does not search old expense rows to discover missing earlier cycles. If a cycle is missing before the cursor, have the owner create a draft claim with the correct `spent_on` date, or have an operator restore an appropriate cursor after checking existing claims, then run the job. For an already generated claim on an incorrect date, do not create another claim blindly: review the original, remove and recreate it with the correct spend date if it is still a draft; if submitted, use the rejection/correction/resubmission workflow. If already approved or reimbursed, use the organization's authorized audited correction process. The fix does not rewrite existing expense dates or reconcile historical duplicates automatically.

## C-3 — Alert was missed at exactly 100% of budget

### 1. Reproduction

1. Set a budget and add approved spend that brings the total exactly to the limit.
2. Evaluate budget alerts.

Expected: crossing 80% or reaching 100% produces the corresponding alert, once per threshold, budget and month. Before the fix, exact 100% did not trigger the 100% alert because the comparison required the post-claim rounded percentage to be strictly greater than 100. A claim over the limit did trigger it.

### 2. Root cause

`src/lib/budgets/alerts.ts` derived rounded percentages with `percentOf` and tested `pctBefore < threshold && pctAfter > threshold`. The strict `>` excluded equality, while rounding could blur comparisons around a boundary. Amounts are stored in paise, so the threshold can be compared directly against integer spend.

### 3. Fix

Before:

```ts
const pctBefore = percentOf(before, budget.amount_paise);
const pctAfter = percentOf(after, budget.amount_paise);
const crossed = pctBefore < threshold && pctAfter > threshold;
```

After (`src/lib/budgets/alerts.ts:33-34`):

```ts
const target = budget.amount_paise * threshold;
const crossed = before * 100 < target && after * 100 >= target;
```

The integer cross-multiplication fires at equality without converting to a rounded display percentage. Existing per-month threshold deduplication remains in place.

### 4. Testing

`tests/budget-alerts.test.ts` has 13 regression tests. They cover just below, exactly at and above 80%/100%; decimal-paisa boundaries and a non-round budget; jumps across one or both thresholds; repeat evaluation and deduplication; counted versus excluded statuses; and independence by team, category, personal/team budget and month, including recipient checks. The reported combined-branch result is 13 C-3 tests passed.

### 5. Damage assessment

Confirmed: exact-threshold crossings were excluded by the old condition, as covered by the regression test. No historical alert rows or notification records were inspected, so actual missed alerts are unconfirmed. If an affected month exists, compare approved/reimbursed spend with its budget and review whether the threshold alert is absent. The evaluator deduplicates and is called after approval; historical notification delivery is not replayed automatically. Do not insert alert or notification records without verifying the source claims and following the team's audit process.

## C-4 — Top categories sorted by formatted text

### 1. Reproduction

1. Add counted claims in several categories with totals such as ₹100, ₹900 and ₹1,000.
2. Request the top-category report.

Expected: categories appear in descending numeric total. Before the fix, SQL ordered by the formatted `total` text, so lexical string order could differ from numeric order (for example, a total beginning with `9` could rank ahead of one beginning with `1`).

### 2. Root cause

`src/lib/reports/service.ts` selected `printf('%.2f', SUM(e.amount_paise) / 100.0) AS total` and then used `ORDER BY total DESC`. `total` is presentation text, not the numeric aggregate. The report rule in `docs/BUSINESS_RULES.md` §6 says top categories lists the biggest categories first.

### 3. Fix

Before:

```sql
ORDER BY total DESC
```

After (`src/lib/reports/service.ts:63`):

```sql
ORDER BY SUM(e.amount_paise) DESC, e.category ASC
```

The database ranks using the unformatted numeric sum. Category name provides a stable order for equal totals; formatted `total` remains available for display and CSV.

### 4. Testing

`tests/reports.test.ts` has 12 regression tests. They cover totals 100/900/1,000 and 2/10/100, decimal totals, aggregation before ranking, ties, empty and single-category results, included/excluded statuses, inclusive spend-date ranges, team/role scope and applying the row limit after ranking. The reported combined-branch result is 12 C-4 tests passed.

### 5. Damage assessment

Confirmed: the old query could return top categories in the wrong order; regression cases cover numeric-versus-text sorting. No historical reports or exports were inspected, so actual viewers or periods affected are unconfirmed. This is a presentation/order issue: it does not change stored claim amounts or category totals. Previously downloaded reports are not changed; regenerate them if accurate ordering is needed.

## Combined branch and verification

The four individual branches (`fix/chirag-c1` through `fix/chirag-c4`) were inspected against `upstream/main`; the combined implementation is on `fix/chirag`. The merge conflict in `src/lib/budgets/service.ts` was resolved by retaining one formatted `spentAgainst()` return while preserving `monthBounds(month)`, `first`, `last` and the `spent_on` filter. The four fixes and their regression tests remain present.

Verified final results supplied for the combined branch:

- Total tests: 85; passed: 85; failed: 0; skipped: 0; test suites: 17.
- C-1 regression tests: 6 passed.
- C-2 regression tests: 16 passed.
- C-3 regression tests: 13 passed.
- C-4 regression tests: 12 passed.
- Other existing tests: 38 passed.
- TypeScript typecheck: Passed.
- Production build: Successful; static pages generated: 32/32.

These are the supplied final combined-branch results; this document does not claim a new run of those checks.

## AI Assistance

- Conversation link(s): [Add conversation link(s)]
- Screenshot(s): [Add screenshot(s) or link(s)]
