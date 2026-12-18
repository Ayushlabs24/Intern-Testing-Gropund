# Code Review: PR #118 (`pr/b-split-settle`) - Vinay

Branch reviewed: `main...origin/pr/b-split-settle`

## Issues found

1. Anyone in the team can settle someone else's split
   - File: `src/lib/wallet/splits.ts:96-99` (`settleSplit`)
   - What's wrong: It checks `debtor.teamId !== member.teamId` instead of `split.user_id !== member.userId`, and then passes `debtor` to `transfer(debtor, ...)` instead of `member`. That means any teammate (even the payer) can hit settle and pull money out of the debtor's wallet without them clicking pay.
   - Input that breaks it: Payer (`uid=3`) calls `POST /api/splits/1/settle` where `user_id` is `4`. It returns 200 and transfers money from user 4 to user 3.
   - Fix: Check `if (split.user_id !== member.userId) throw forbidden()` and pass `member` to `transfer()`.

2. SQL injection in `listSplits` sort direction
   - File: `src/lib/wallet/splits.ts:66-77`
   - What's wrong: `column` is checked against `SORTABLE`, but `direction` (`sort.split(' ')`) is put straight into ``ORDER BY s.${column} ${direction}`` without checking if it's `asc` or `desc`.
   - Input that breaks it: `GET /api/splits?sort=created_at%20desc,(SELECT%201/0)` or `GET /api/splits?sort=created_at%20abc` (500 SQL syntax error).
   - Fix: Only allow `asc` or `desc` (case-insensitive) and reject anything else with 422.

3. Double-settle race condition / non-atomic update
   - File: `src/lib/wallet/splits.ts:91-100`
   - What's wrong: `settleSplit` checks `if (split.settled_at)` outside a transaction, runs `await transfer(...)`, and only updates `settled_at` afterwards. If someone double-clicks Settle, both requests see `settled_at = null` and transfer the money twice. Also if `settleStmt` fails after `transfer()`, the split stays unsettled.
   - Input that breaks it: Two concurrent `POST /api/splits/1/settle` requests from the debtor both return 200 and debit twice.
   - Fix: Do the `UPDATE expense_splits SET settled_at = ? WHERE id = ? AND settled_at IS NULL` check and the wallet debit/credit inside one `IMMEDIATE` transaction.

4. `equalShares` loses or adds 1 paisa on uneven splits
   - File: `src/lib/wallet/splits.ts:24-27`
   - What's wrong: It uses `Math.round(totalPaise / count)` for every person.
   - Input that breaks it: `equalShares(10000, 3)` gives `[3333, 3333, 3333]` (sum is 9999, 1 paisa missing). `equalShares(2000, 3)` gives `[667, 667, 667]` (sum is 2001, 1 paisa extra).
   - Fix: Use `Math.floor(totalPaise / count)` and distribute the `totalPaise % count` remainder paise across the shares so the total always matches `totalPaise`.

5. Splitting with only yourself creates an empty split
   - File: `src/lib/wallet/splits.ts:45-58`
   - What's wrong: After filtering out `payer.userId`, `others` can be empty, and `createSplit` doesn't check `others.length === 0`.
   - Input that breaks it: `POST /api/splits` with `{ "expenseId": 1, "participantIds": [3] }` as user 3 inserts 0 rows and returns `shares: []`.
   - Fix: Throw 422 if `others.length === 0`.

6. Concurrent `createSplit` can create duplicate splits for the same expense
   - File: `src/lib/wallet/splits.ts:43-54` and `src/lib/db/schema.sql:177-185`
   - What's wrong: `existingStmt` runs before the transaction and `expense_splits` has no unique constraint on `(expense_id, user_id)`, so two simultaneous `POST /api/splits` calls can both pass and insert duplicate splits.
   - Input that breaks it: Two concurrent `POST /api/splits` calls for the same `expenseId`.
   - Fix: Add `UNIQUE (expense_id, user_id)` and run the check + insert inside one `IMMEDIATE` transaction.

7. Notification uses `shares[1]` for all participants
   - File: `src/lib/wallet/splits.ts:57-59`
   - What's wrong: Once `equalShares` distributes remainder paise, `shares[i + 1]` can differ from `shares[1]` by 1 paisa, so some people would get notified with the wrong amount.
   - Fix: Use `shares[i + 1]` inside the notification loop.

## Top 3 issues by severity

1. Anyone in the team can settle another member's split (Critical) — any teammate can drain another user's wallet without their permission.
2. SQL injection in `listSplits` (Critical) — the `direction` part of `sort` is not validated and goes directly into the SQL `ORDER BY` string.
3. Double-settle race condition in `settleSplit` (Critical) — checking `settled_at` outside the transaction and updating it after `transfer()` lets concurrent requests charge the debtor twice.

## Verdict

**Request changes.**
Because of the unauthorized debit in `settleSplit`, the SQL injection in `listSplits`, and the double-charge race condition, this shouldn't be merged until those are fixed and covered by tests.

## One thing the author did well

The `expense_splits` table schema and basic validation are clean (positive check on `share_paise`, index on `(user_id, settled_at)`), and `createSplit` properly removes duplicate `participantIds`, filters out the payer, and verifies that every participant belongs to the same team.
