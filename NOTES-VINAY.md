# Bug Hunt Notes - Vinay

Branch: `fix/vinay`
Module: Wallet and ledger (`src/lib/wallet/`, `src/app/wallet/`, `src/app/api/wallet/`, `src/app/api/wallets/`)

## B-1: Multiple withdrawals from the same balance

How I reproduced it:
Sent 5 `POST /api/wallet/withdraw` requests at the same time using `Promise.all` for Kabir's full balance (₹47,569.00). All 5 returned 201 and created 5 withdrawal entries in `ledger_entries` with `balance_after = 0`.
Also added a test in `tests/wallet-budgets.test.ts` that runs 3 concurrent `wallet.withdraw()` calls; before the fix it failed (`3 !== 1`).

Root cause:
In `src/lib/wallet/service.ts` (`withdraw`), `getWallet(member.userId)` and the `wallet.balance_paise < amount` check were happening outside `tx()` and before `await lookupIfsc(account.ifsc)`. Since `lookupIfsc` reads a file asynchronously, other requests entered `withdraw()` while the first one was waiting, read the exact same balance, and then inside `tx()` `writeEntry()` set `balance_paise` to `wallet.balance_paise - amount` (which was 0, so SQLite's `CHECK (balance_paise >= 0)` didn't block it).
Anyone could abuse this intentionally by firing parallel `curl` or `fetch` requests at the same time.

Fix:
- Moved `getBankAccount` and `await lookupIfsc` before `tx()`, and moved `getWallet` + the balance check inside `tx()`.
- Changed `tx()` in `src/lib/db/index.ts` to `db.transaction(fn).immediate()` and enabled `journal_mode = WAL`.
- Why it works across multiple server processes: `BEGIN IMMEDIATE` takes a write lock on the SQLite file across processes right at the start of the transaction. A second server process has to wait until the first commits, so it reads the updated balance and rejects with 422.

Damage assessment & repair SQL:
```sql
-- Check wallets where ledger sum is negative or doesn't match stored balance
SELECT user_id,
       SUM(amount_paise) AS ledger_sum,
       (SELECT balance_paise FROM wallets w WHERE w.user_id = l.user_id) AS wallet_balance
FROM ledger_entries l
GROUP BY user_id
HAVING SUM(amount_paise) < 0
    OR SUM(amount_paise) != (SELECT balance_paise FROM wallets w WHERE w.user_id = l.user_id);

-- Find duplicate withdrawals for the same user and amount within 10 seconds
SELECT a.user_id, a.id AS first_id, b.id AS dup_id, a.amount_paise, a.created_at, b.created_at
FROM ledger_entries a
JOIN ledger_entries b
  ON a.user_id = b.user_id
 AND a.kind = 'withdrawal' AND b.kind = 'withdrawal'
 AND a.id < b.id
 AND a.amount_paise = b.amount_paise
 AND (julianday(b.created_at) - julianday(a.created_at)) * 86400 <= 10;
```
To fix production without deleting or editing `ledger_entries`: keep the ledger append-only, reconcile the extra payouts with finance, and insert a compensating `'adjustment'` entry (with `wallets.balance_paise` updated to match `balance_after`).

---

## B-2: Extra money across wallets

How I reproduced it:
Signed in as Kabir (`kabir@acme.test`), sent `POST /api/wallet/transfer` with `toEmail: "KABIR@acme.test"`. Instead of rejecting it, the transfer went through and added money to his own wallet.
Added a test in `tests/wallet-budgets.test.ts` with `'MEMBER3@test.co'` which failed before the fix (`Missing expected rejection`).

Root cause:
In `src/lib/db/schema.sql`, `users.email` has `COLLATE NOCASE`, so `findUserByEmail('KABIR@acme.test')` finds Kabir. But `transfer()` in `src/lib/wallet/service.ts` checked `if (email === sender.email)` using a case-sensitive `===`. Then it read `from` and `to` balances before `tx()` (both got the same balance `B`), wrote `B - amount` first, and immediately overwrote `wallets.balance_paise` with `B + amount`.

Fix:
Changed the check to `email.toLowerCase() === sender.email.toLowerCase()`, also checked `recipient.id === sender.userId` after the DB lookup, and moved `getWallet()` for both `from` and `to` inside `tx()`.

Damage assessment & repair SQL:
```sql
-- Find self-transfers in the ledger
SELECT id, user_id, kind, amount_paise, balance_after, created_at
FROM ledger_entries
WHERE ref_type = 'user' AND ref_id = user_id;

-- Compare total wallet balances against net external inflows/outflows
SELECT
  (SELECT COALESCE(SUM(balance_paise), 0) FROM wallets) AS total_wallets,
  (SELECT COALESCE(SUM(amount_paise), 0) FROM ledger_entries WHERE kind IN ('topup', 'reimbursement', 'withdrawal', 'adjustment')) AS net_external;
```
To fix without breaking append-only: for each self `transfer_in`, insert a negative `'adjustment'` entry (`-amount_paise`) and update `wallets.balance_paise` accordingly.

---

## B-3: ₹19.99 becoming ₹19.98

How I reproduced it:
Called `parseRupeesToPaise(19.99)` and got `1998` instead of `1999`. Added a test for `19.99`, `'1.13'`, and `'2.30'` in `tests/wallet-budgets.test.ts`.

Root cause:
In `src/lib/wallet/amount.ts`, `19.99 * 100` in JS floating point is `1998.9999999999998`. Line 22 used `Math.floor(n * 100)`, which truncated it down to `1998`.

Fix:
Changed `Math.floor(n * 100)` to `Math.round(n * 100)` in `src/lib/wallet/amount.ts`.

Damage assessment & repair SQL:
Since both debit and credit used the same parsed value (`1998`), the ledger still balances, just 1 paisa short of what the user entered.
```sql
SELECT id, user_id, kind, amount_paise, memo, created_at
FROM ledger_entries
WHERE ABS(amount_paise) % 100 IN (12, 29, 98);
```
If needed, 1 paisa differences can be settled with a `+1`/`-1` `'adjustment'` entry pair.

---

## B-4: Northwind admin seeing Acme user's wallet history

How I reproduced it:
Called `GET /api/wallets/4/ledger` using Sana Khan's cookie (`uid=7`, Northwind Labs admin) for user 4 (Acme Studio). It returned 200 OK with Kabir's balance and full ledger.

Root cause:
`src/app/api/wallets/[userId]/ledger/route.ts` took `teamId` from the query string (defaulting to the caller's own `me.teamId`) and passed that to `requireSameTeam(me, teamId)`. It never loaded the target `userId`'s team. Also, if you passed a fake `userId` like `999999`, `getWallet` ran `INSERT OR IGNORE` (ignoring the FK error) and returned `undefined`, causing a 500 error.

Fix:
Added `getTeamWallet(actor, targetUserId, cursor)` in `src/lib/wallet/service.ts` which calls `loadMember(targetUserId)`, throws 404 if not found, and checks `requireSameTeam(actor, target.teamId)`. Updated the route to call `getTeamWallet` and ignore any `teamId` query param. Added a test in `tests/wallet-budgets.test.ts`.

Damage assessment:
Read-only endpoint, so no ledger data needs repair. Access logs can be checked for `GET /api/wallets/*/ledger` across different teams.

---

## Other things I noticed in the wallet code

1. `statement()` in `src/lib/wallet/service.ts` was using UTC midnight (`T00:00:00.000Z`) instead of `TEAM_TIMEZONE` (`Asia/Kolkata`), so entries between 00:00 and 05:29 IST on the 1st of a month landed in the previous month. Fixed with `monthBoundsUtcIso()` in `src/lib/core/time.ts`.
2. `topUp()` and `transfer()` were reading `getWallet()` before `tx()`, and `tx()` was using `DEFERRED` transactions. Moved reads inside `tx()` (`.immediate()`).
3. `fetchWithRetry` in `src/lib/client/api.ts` was retrying `POST` requests up to 5 times on 5xx errors, which could repeat a transfer or withdrawal. Changed it to only retry `GET`/`HEAD`/`OPTIONS`.
4. Sending `null` as JSON body to `/api/wallet/topup`, `transfer`, or `withdraw` threw a 500 `TypeError` (`body.amount`), and passing a non-numeric cursor like `?cursor=W3RydWVd` to `GET /api/wallet` threw a 500 SQLite bind error. Fixed both to return 400.
5. On `src/app/wallet/page.tsx`, the Withdraw `Amount` input was reusing the `"Account holder"` input (`"Kabir Rao"`) when `accounts` loaded, and `loadMore` had no double-click guard. Added `key` props to the forms and a `loadingMore` flag.
