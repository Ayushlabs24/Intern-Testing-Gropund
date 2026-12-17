# PR #118 Code Review — Split Expenses & Settle-Up (`REVIEW-VINAY.md`)

**Reviewer:** Vinay  
**Branch reviewed:** `pr/b-split-settle` (`main...origin/pr/b-split-settle`)  
**Verdict:** **Request changes**

---

## 1. Issues Found

### Issue 1 — Any teammate can force-settle someone else's split (`settleSplit`)
- **File & Line:** `src/lib/wallet/splits.ts:96-99`
- **What's wrong:** `settleSplit` only checks `debtor.teamId !== member.teamId`, never verifying `split.user_id === member.userId`. It then passes `debtor` (the person who owes) to `transfer(debtor, ...)` instead of `member`, allowing any teammate (including the payer) to debit another member's wallet without their consent.
- **Concrete breaking request:** Payer (`uid=3`) or another teammate (`uid=5`) calls `POST /api/splits/1/settle` for a split where `user_id = 4` (Meera). It succeeds (`200 OK`) and transfers money out of Meera's wallet.
- **Suggested fix:** Enforce `if (split.user_id !== member.userId) throw forbidden('Only the debtor can settle this split');` and pass `member` to `transfer()`.

### Issue 2 — SQL Injection in `listSplits` via unvalidated `direction`
- **File & Line:** `src/lib/wallet/splits.ts:66-77`
- **What's wrong:** `const [column, direction = 'desc'] = sort.split(' ');` validates `column` against `SORTABLE`, but interpolates `direction` directly into ``ORDER BY s.${column} ${direction}`` without allowlisting `'asc'` / `'desc'`.
- **Concrete breaking request:** `GET /api/splits?sort=created_at%20desc,(SELECT%20CASE%20WHEN%201=1%20THEN%201%20ELSE%201/0%20END)` executes arbitrary SQL inside `ORDER BY` (or `GET /api/splits?sort=created_at%20invalid` throws a `500` SQLite syntax error).
- **Suggested fix:** Validate `const dir = direction.toLowerCase(); if (dir !== 'asc' && dir !== 'desc') throw unprocessable('Invalid sort direction');` (and map `column` through a static `Record<string, string>`).

### Issue 3 — Double-settle race condition & non-atomic `transfer()` + `settleStmt`
- **File & Line:** `src/lib/wallet/splits.ts:91-100`
- **What's wrong:** `settleSplit` reads `split.settled_at` outside any transaction, awaits `transfer()` (which commits its own transaction), and only *then* runs `settleStmt.run(nowIso(), splitId)`. Two concurrent `POST /api/splits/1/settle` requests (e.g. a double-click) both see `settled_at === null` and both execute `transfer()`, charging the debtor twice. Also, if `settleStmt` fails after `transfer()`, the split stays unsettled despite payment.
- **Concrete breaking request:** Send two simultaneous `POST /api/splits/1/settle` requests as the debtor; both return `200 OK` and debit the debtor's wallet twice.
- **Suggested fix:** Perform the split claim/update (`UPDATE expense_splits SET settled_at = ? WHERE id = ? AND settled_at IS NULL`) and the ledger debit/credit **atomically inside one `tx()`** (`.immediate()`), checking `changes === 1` before writing ledger entries.

### Issue 4 — `equalShares` loses or creates paise on non-divisible totals
- **File & Line:** `src/lib/wallet/splits.ts:24-27`
- **What's wrong:** `Math.round(totalPaise / count)` repeated `count` times does not sum to `totalPaise` whenever `totalPaise % count !== 0`.
- **Concrete breaking input:** `equalShares(10000, 3)` (₹100 split 3 ways) returns `[3333, 3333, 3333]` (sum `9999`, 1 paisa lost); `equalShares(2000, 3)` returns `[667, 667, 667]` (sum `2001`, 1 extra paisa charged).
- **Suggested fix:** Use `const base = Math.floor(totalPaise / count); const rem = totalPaise % count;` and add `1` paisa to the first `rem` shares so `shares.reduce((a, b) => a + b, 0) === totalPaise` always holds.

### Issue 5 — Splitting with only yourself produces an empty split (`others.length === 0`)
- **File & Line:** `src/lib/wallet/splits.ts:45-58`
- **What's wrong:** After filtering out `payer.userId`, `others` can be empty, yet `createSplit` does not reject it — it inserts 0 rows, writes an audit event, and returns `{ payerShare: amount, shares: [] }`.
- **Concrete breaking request:** `POST /api/splits` with `{ "expenseId": 1, "participantIds": [3] }` when signed in as user `3`.
- **Suggested fix:** Add `if (others.length === 0) throw unprocessable('Select at least one teammate to split with');` after filtering `payer.userId`.

### Issue 6 — Concurrent `createSplit` calls can duplicate splits for the same expense
- **File & Line:** `src/lib/wallet/splits.ts:43-54` and `src/lib/db/schema.sql:177-185`
- **What's wrong:** `existingStmt` (`SELECT COUNT(*)`) runs outside the insert transaction and `expense_splits` has no `UNIQUE(expense_id, user_id)` constraint, so two concurrent `POST /api/splits` calls for the same `expenseId` both pass the count check and insert duplicate rows.
- **Concrete breaking request:** Send two concurrent `POST /api/splits` requests with `{ "expenseId": 1, "participantIds": [4, 5] }`.
- **Suggested fix:** Add `UNIQUE (expense_id, user_id)` in `schema.sql` and run the `existingStmt` check + inserts inside a single `IMMEDIATE` transaction.

### Issue 7 — `notify()` hardcodes `shares[1]` instead of each participant's share
- **File & Line:** `src/lib/wallet/splits.ts:57-59`
- **What's wrong:** The notification loop sends `formatINR(shares[1])` to every participant instead of `formatINR(shares[i + 1])`. Once `equalShares` distributes remainder paise fairly, some participants would be notified of the wrong amount by 1 paisa.
- **Suggested fix:** Iterate with index `others.forEach(...)` / `entries()` and pass `shares[i + 1]`.

---

## 2. Top 3 Issues by Severity

1. **Unauthorized cross-user debit in `settleSplit` (Critical):** Any member on the team can call `POST /api/splits/:id/settle` to forcibly transfer money out of another teammate's wallet.
2. **SQL Injection in `listSplits` (Critical):** Unvalidated `direction` in `sort` is interpolated directly into the SQL `ORDER BY` clause, exposing the database to arbitrary SQL expressions.
3. **Non-atomic `settleSplit` double-charge race (Critical):** Checking `settled_at` outside a transaction and running `transfer()` before updating `settled_at` allows concurrent requests to charge the debtor twice.

---

## 3. Verdict

**Request changes.**  
The three critical issues (unauthorized wallet debit, SQL injection in `ORDER BY`, and double-settlement race condition) plus the paise rounding mismatch in `equalShares` make this unsafe to merge until fixed and covered by integration/concurrency tests.

---

## 4. One Thing the Author Did Well

Clean schema and API separation: `expense_splits` enforces `share_paise > 0` at the database level with an index on `(user_id, settled_at)`, route handlers stay thin with `parse(schema, ...)`, and `createSplit` properly deduplicates `participantIds`, filters out the payer, and verifies same-team membership for every participant.
