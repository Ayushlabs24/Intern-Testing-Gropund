# Ledgerly – Day 1 Bug Fixes (A-1 to A-4)

Module scope: `src/lib/expenses/`, `src/app/expenses/`, `src/app/api/expenses/`.

No UI, CSS, schema, dependency or authentication changes were made. No code was pushed to GitHub as part of this work.

---

## Case A-1 – Unauthorized expense access

### 1. What was the issue?

A member of Acme could open a colleague's claim by changing the id in `/expenses/<id>`. The same gap let admins and owners of one team view and act on another team's claims through every per-claim API (`GET`, `PATCH`, `DELETE`, submit, approve, reject, reimburse, bulk approve).

**Reproduce (before the fix):** with seed data, `curl -b uid=3 http://localhost:3000/api/expenses/<teammate-id>` returned 200. `curl -b uid=6` against an Acme claim also returned 200 and could approve or reimburse it.

**Impact:** claim details and approval history leaked across teammates and companies. Cross-team admins could change claim status and credit wallets.

### 2. Which files were changed?

| File | Role |
|---|---|
| `src/lib/expenses/service.ts` | Fixed `loadVisible()`, the shared authorization gate |
| `tests/expense-access.test.ts` | **New** regression suite (18 tests) |
| `NOTES-KRISHNA.md` | Earlier A-1-only write-up (kept for reference) |

### 3. What was the fix?

`loadVisible()` used a wrongly grouped condition:

```ts
// before — sameTeam alone OR admin permission alone was enough
if (!isOwn && !(sameTeam || can(member, 'expense.view_team'))) throw notFound('Expense');

// after — must be same team AND (own claim OR admin/owner)
if (!sameTeam || !(isOwn || can(member, 'expense.view_team'))) throw notFound('Expense');
```

Unauthorized access returns HTTP 404, matching a missing id. Because every per-claim operation goes through `loadVisible` (or `loadOwn` → `loadVisible`), one line closed the gap for the detail page, history, edits, deletes, approvals and reimbursements.

### 4. Output

- Members see only their own claims; same-team admins/owners retain team-wide access; cross-team access is 404.
- Regression tests in `tests/expense-access.test.ts` cover own access, teammate 404, cross-team 404, admin/owner allow, and blocked mutate/approve paths.
- **Verified in the full suite run below (still passing after A-2–A-4).**

---

## Case A-2 – Incorrect reimbursement amount

### 1. What was the issue?

A manager approved ₹18,450, but the claimant was reimbursed ₹28,450. The approval audit still recorded the lower amount.

**Reproduce (before the fix):**

1. Member creates and submits a Travel claim for ₹18,450.
2. Admin approves it (audit stores `{ amount: 1845000 }` paise).
3. Member `PATCH`es the claim with `{ amount: 28450 }` — previously allowed because `isEditable` only blocked `reimbursed`.
4. Admin reimburses — wallet credited with the **mutated** `amount_paise` (₹28,450).

**Impact:** claimants could silently inflate approved claims and receive more money than the manager authorized. The reimburse API never accepted a client amount; the stolen money came from editing the row after approval.

### 2. Which files were changed?

| File | Role |
|---|---|
| `src/lib/expenses/policy.ts` | Tightened `isEditable()` to draft/rejected only |
| `src/lib/expenses/service.ts` | Hardened `reimburseExpense()` (fresh read + amount inside `tx`) |
| `tests/expense-reimburse.test.ts` | **New** regression suite |

### 3. What was the fix?

1. **Policy (matches `docs/BUSINESS_RULES.md` §2.3):** claims are editable only in `draft` or `rejected`. Submitted and approved claims cannot be patched. Corrections after submission require rejection and resubmission.
2. **Reimburse:** visibility is checked, then inside `tx()` the expense is re-loaded, the status transition is asserted, and `creditReimbursement` uses that row's `amount_paise`. The client never supplies an amount. Duplicate reimbursement still fails with 409 via `assertTransition`, and the transaction prevents a partial wallet credit without the status change.

### 4. Output

- Post-approval (and post-submit) amount edits are rejected with 409.
- Reimbursement credits exactly the stored approved amount; ledger `balance_after` matches the wallet.
- Second reimbursement fails; unauthorized reimbursement is 403/404; failed reimbursement leaves draft status and no ledger row.
- **Tests:** `tests/expense-reimburse.test.ts` — all passed in the suite run below.

**Identifying historical over-reimbursements (read-only):**

```sql
-- Ledger credit differs from the amount recorded at approval time
SELECT e.id, e.status,
       json_extract(a.details, '$.amount') AS approved_paise,
       l.amount_paise AS reimbursed_paise,
       l.created_at AS reimbursed_at
FROM expenses e
JOIN audit_log a
  ON a.entity = 'expense' AND a.entity_id = e.id AND a.action = 'expense.approve'
JOIN ledger_entries l
  ON l.ref_type = 'expense' AND l.ref_id = e.id AND l.kind = 'reimbursement'
WHERE l.amount_paise <> json_extract(a.details, '$.amount');

-- Amount updates that happened after an approval
SELECT u.action, u.entity_id, u.created_at AS updated_at, a.created_at AS approved_at, u.details
FROM audit_log u
JOIN audit_log a
  ON a.entity = 'expense' AND a.entity_id = u.entity_id AND a.action = 'expense.approve'
WHERE u.action = 'expense.update' AND u.created_at > a.created_at;
```

Safe repair (if rows are found): post a compensating `adjustment` ledger entry through the wallet path so each balance change still has one ledger entry, then record an audit note. **No historical rows were modified in this assessment.** Local `data/app.db` was not treated as production evidence.

---

## Case A-3 – Matching expenses disappear when filters are narrowed

### 1. What was the issue?

An admin's expense list looked correct until more filters were applied (for example status + category). The UI then showed "No expenses match these filters", even though matching claims were visible when scrolling the unfiltered list.

**Reproduce (before the fix):** create an approved Software claim, then `GET /api/expenses?status=approved&category=Software` returned `total: 0`.

**Impact:** finance and admins could not find claims they knew existed, blocking review and bulk approval.

### 2. Which files were changed?

| File | Role |
|---|---|
| `src/lib/expenses/repo.ts` | Fixed `searchExpenses()` parameter binding order |
| `tests/expense-search.test.ts` | **New** regression suite |

### 3. What was the fix?

`FILTER_SQL` is keyed `userId, status, category, from, to`, but the old `values` object was keyed `userId, category, status, from, to`. Clauses were built from `Object.entries(FILTER_SQL)` while parameters were appended with `Object.values(values)`. When both `status` and `category` were set, the SQL expected `status = ? AND category = ?` but received `(category, status)` — so no rows matched.

Fix: push each clause and its parameter in the **same loop** over `FILTER_SQL`, and align the `values` object key order with `FILTER_SQL`. Search still uses SQL `LIKE` on merchant/description (SQLite ASCII case-insensitive), cursor pagination, and existing indexes (`idx_expenses_team_status`). No full-table load into memory.

Whitespace-only `q` was already harmless: the validator trims strings and an empty `q` is skipped.

### 4. Output

- Combined filters return the correct claims.
- Partial / case-insensitive text search works.
- Empty result sets, empty/whitespace `q`, and multi-page filtered pagination (no skips or duplicates) are covered by tests.
- **Tests:** `tests/expense-search.test.ts` — all passed in the suite run below.

---

## Case A-4 – Bulk approval incorrect success reporting

### 1. What was the issue?

An admin selected three claims and clicked "Approve selected". The flash said **"Approved 0 of 3"**, but after refresh two claims were approved and the third (ineligible) was not.

**Reproduce (before the fix):** call `bulkApprove` with two `submitted` claims and one already `approved`. The HTTP response returned immediately with `approved: []`. The two eligible claims still flipped to `approved` shortly afterward.

**Impact:** admins could not trust the bulk-approve result. They might re-try, waste time, or miss real failures.

### 2. Which files were changed?

| File | Role |
|---|---|
| `src/lib/expenses/service.ts` | Fixed `bulkApprove()` to await each claim |
| `tests/expense-bulk-approve.test.ts` | **New** regression suite |

No UI change. The expenses page already builds `Approved ${res.approved.length} of ${res.requested}` from the API response; once the response is correct, the flash is correct.

### 3. What was the fix?

`ids.forEach(async (id) => { … })` scheduled async work and returned before any `await` completed, so `approved` and `failed` were still empty when the JSON response was sent.

Replaced with a sequential `for…of` that `await`s each `approveExpense` call, then returns `{ requested, approved, failed }` that matches the database. Each claim is still validated independently (permissions, visibility, self-approval, status transition). Partial success is preserved. The bulk audit entry now also records `approved` and `failed`.

### 4. Output

- All-eligible → `approved.length === requested`, DB all `approved`.
- All-invalid → `approved: []`, statuses unchanged.
- Mixed batch of 3 → response literally supports **"Approved 2 of 3"**, and DB matches.
- Already-approved / rejected / cross-team / unauthorized member cases report accurate per-claim failures.
- **Tests:** `tests/expense-bulk-approve.test.ts` — all passed in the suite run below.

---

## Final verification summary

### Cases resolved

| Case | Status | Root cause (one line) |
|---|---|---|
| A-1 Unauthorized access | Fixed (verified still correct) | `loadVisible` OR-grouping skipped team checks |
| A-2 Wrong reimbursement | Fixed | Post-approval edits allowed; reimburse used mutated amount |
| A-3 Search misses rows | Fixed | Filter SQL placeholders bound in the wrong order |
| A-4 Bulk approve "0 of N" | Fixed | `forEach(async)` returned before approvals finished |

### Files touched (application + tests + docs)

**Application (3):**

- `src/lib/expenses/service.ts` — A-1 (prior), A-2 reimburse, A-4 bulkApprove
- `src/lib/expenses/policy.ts` — A-2 `isEditable`
- `src/lib/expenses/repo.ts` — A-3 `searchExpenses`

**New tests (4):**

- `tests/expense-access.test.ts` (A-1, already on branch)
- `tests/expense-reimburse.test.ts` (A-2)
- `tests/expense-search.test.ts` (A-3)
- `tests/expense-bulk-approve.test.ts` (A-4)

**Docs:**

- `Krishna.md` (this file)
- `NOTES-KRISHNA.md` (A-1 only, earlier)

Unrelated local files left alone: `docs/PROJECT_OVERVIEW.md`, `package-lock.json`.

### Cross-case checks

- Member cannot open a teammate's or another team's claim (A-1 tests).
- Same-team admin can approve; member cannot; self-approve forbidden (existing + A-4 tests).
- Approved amount cannot be raised before reimbursement; duplicate reimburse blocked; wallet/ledger consistent (A-2 tests).
- Combined filters and paginated search return correct rows (A-3 tests).
- Bulk approve response matches DB for partial success (A-4 tests).
- Expense lifecycle (`draft → submitted → approved → reimbursed`, reject/resubmit) unchanged.

### Test / quality results (actually executed)

```
npm test
# tests 76
# suites 18
# pass 76
# fail 0

npm run typecheck
# (exit 0, no output)

npm run build
# Compiled successfully; Next.js routes emitted as before
```

- **Lint:** no `lint` script is defined in `package.json`, so lint was not run.
- **UI/design files changed:** none (`src/app/**/*.tsx`, `globals.css`, components untouched in this work).

### Remaining known issues / limitations (out of scope)

- Demo auth via `uid` cookie is unchanged (by design for this assessment).
- `reimburseExpense` still has no explicit "cannot reimburse your own claim" guard (approve/reject have one). Not required to reproduce A-2.
- Concurrent double-reimburse across multiple Node processes is mitigated by the status transition inside a SQLite transaction on a single writer; a dedicated `UPDATE … WHERE status = 'approved'` rowcount check was not added to keep the change minimal.
- Historical financial repair was **not** performed; only detection SQL is documented under A-2.

### Production damage assessment

| Case | Damage type | How to find | Repair |
|---|---|---|---|
| A-1 | Confidentiality + possible cross-team status/wallet writes | Request logs for 200 on others' `/api/expenses/:id`; SQL in `NOTES-KRISHNA.md` for cross-team events/ledger | Revert wrongful status; compensating wallet `adjustment` if reimbursed |
| A-2 | Over-credited wallets | SQL above comparing approve audit amount vs reimbursement ledger | Compensating `adjustment`; do not rewrite history by hand |
| A-3 | Operational only (missed search hits) | N/A — no persisted corruption | None |
| A-4 | Operational only (wrong flash text) | N/A — approvals that ran were real | None; UI now reports correctly |

**No production or local financial records were altered by this work.**
