# Task 1: Bug Hunt — Wallet & Ledger (`NOTES-VINAY.md`)

**Branch:** `fix/vinay`  
**Module:** `src/lib/wallet/`, `src/app/wallet/`, `src/app/api/wallet/`, `src/app/api/wallets/`

---

## B-1 · Concurrent Withdrawals Bypass Balance Check

### 1. Reproduction
Send multiple `POST /api/wallet/withdraw` requests at the same instant (e.g., `for i in 1 2 3 4 5; do curl -s -b uid=4 -H 'content-type: application/json' -d '{"amount":"48549","bankAccountId":1}' http://localhost:3000/api/wallet/withdraw & done; wait`).  
In `tests/wallet-budgets.test.ts` (`B-1: concurrent withdrawals cannot overdraw the wallet`), firing 3 concurrent `wallet.withdraw()` calls for `m3`'s full balance failed before the fix with `AssertionError: 3 !== 1` (all 3 succeeded).

### 2. Root Cause
In `src/lib/wallet/service.ts` (`withdraw()`), `getWallet(member.userId)` and the `wallet.balance_paise < amount` check ran **outside** `tx(...)` and **before** `await lookupIfsc(account.ifsc)` (async file I/O). While Node.js awaited `lookupIfsc`, concurrent requests all read the same initial `balance_paise` and passed the check. Inside `tx()`, `writeEntry()` then overwrote `wallets.balance_paise` with the stale pre-`await` value `wallet.balance_paise - amount` (which was `>= 0`, so SQLite's `CHECK (balance_paise >= 0)` did not trigger).

### 3. Fix & Multi-Process Safety
- Moved `getBankAccount()` and `await lookupIfsc()` *before* `tx()`, and moved `getWallet(member.userId)` and the `balance_paise < amount` check *inside* `tx()` (`src/lib/wallet/service.ts`).
- Updated `tx()` in `src/lib/db/index.ts` to `db.transaction(fn).immediate()` and enabled `db.pragma('journal_mode = WAL')`.
- **Why this works across several server processes:** `BEGIN IMMEDIATE` acquires SQLite's `RESERVED` write lock at the start of the transaction across the OS file, not just in one Node process. A second process attempting `BEGIN IMMEDIATE` waits (up to `DB_BUSY_TIMEOUT`) until the first process commits, so it always reads the post-commit `balance_paise` and rejects with `422 Insufficient wallet balance`.

### 4. Test
Added `B-1: concurrent withdrawals cannot overdraw the wallet` in `tests/wallet-budgets.test.ts` (failed `3 !== 1` before fix; passes after fix).

### 5. Damage Assessment & Append-Only Repair SQL
**Find affected wallets** (users whose withdrawal entries drove their running sum negative, or where multiple identical-amount withdrawals occurred within seconds / `balance_after` matches a stale repeat):
```sql
-- 1) Wallets where sum of ledger entries is negative (impossible under valid invariants)
SELECT user_id,
       SUM(amount_paise) AS true_balance_paise,
       (SELECT balance_paise FROM wallets w WHERE w.user_id = l.user_id) AS stored_balance_paise
FROM ledger_entries l
GROUP BY user_id
HAVING SUM(amount_paise) < 0
    OR SUM(amount_paise) != (SELECT balance_paise FROM wallets w WHERE w.user_id = l.user_id);

-- 2) Suspicious burst withdrawals (same user & amount within 10 seconds)
SELECT a.user_id, a.id AS first_id, b.id AS dup_id, a.amount_paise, a.created_at, b.created_at
FROM ledger_entries a
JOIN ledger_entries b
  ON a.user_id = b.user_id
 AND a.kind = 'withdrawal' AND b.kind = 'withdrawal'
 AND a.id < b.id
 AND a.amount_paise = b.amount_paise
 AND (julianday(b.created_at) - julianday(a.created_at)) * 86400 <= 10;
```
**Repair without breaking append-only:** Never `DELETE` or `UPDATE` existing `ledger_entries`. First reconcile `wallets.balance_paise` with `SUM(amount_paise)` if needed, and once finance recovers/claws back duplicate payouts (or writes off unrecovered excess), insert a compensating `'adjustment'` entry into `ledger_entries` (positive if clawed back/reversed, or recording the true owed adjustment) and update `wallets.balance_paise` to match `balance_after`.

---

## B-2 · Extra Money Created Across Wallets (Self-Transfer via Email Case)

### 1. Reproduction
Send `POST /api/wallet/transfer` as `kabir@acme.in` with `toEmail: "KABIR@acme.in"` and `amount: "100"`.  
In `tests/wallet-budgets.test.ts` (`B-2: cannot transfer to yourself using different email casing`), calling `wallet.transfer(members.m3, 'MEMBER3@test.co', '100', '')` failed before the fix with `Missing expected rejection` and doubled `m3`'s balance.

### 2. Root Cause
`users.email` is defined as `COLLATE NOCASE` in `src/lib/db/schema.sql`, so `findUserByEmail('MEMBER3@test.co')` matched `member3@test.co`. However, `transfer()` in `src/lib/wallet/service.ts` checked `if (email === sender.email)` using a case-sensitive comparison, and read both `from = getWallet(sender.userId)` and `to = getWallet(recipient.id)` before `tx()`. Inside `tx()`, `writeEntry` wrote `B - amount` and immediately overwrote `balance_paise` with `B + amount` — minting `+amount` out of thin air.

### 3. Fix
- Compare `email.toLowerCase() === sender.email.toLowerCase()` before the DB lookup, and also check `recipient.id === sender.userId` after `findUserByEmail(email)` (`src/lib/wallet/service.ts`).
- Moved both `getWallet()` reads inside `tx()` (`IMMEDIATE`).

### 4. Test
Added `B-2: cannot transfer to yourself using different email casing` in `tests/wallet-budgets.test.ts` (failed before fix; passes after fix).

### 5. Damage Assessment & Append-Only Repair SQL
**Find affected wallets and self-transfers:**
```sql
-- Self-transfers where ref_type = 'user' and ref_id = user_id
SELECT id, user_id, kind, amount_paise, balance_after, created_at
FROM ledger_entries
WHERE ref_type = 'user' AND ref_id = user_id;

-- Global conservation check: sum of wallets vs net external inflows/outflows
SELECT
  (SELECT COALESCE(SUM(balance_paise), 0) FROM wallets) AS total_wallet_paise,
  (SELECT COALESCE(SUM(amount_paise), 0) FROM ledger_entries) AS total_ledger_paise,
  (SELECT COALESCE(SUM(amount_paise), 0) FROM ledger_entries WHERE kind IN ('topup', 'reimbursement', 'withdrawal', 'adjustment')) AS net_external_paise;
```
**Repair without breaking append-only:** For each fraudulent/accidental `transfer_in` where `ref_type = 'user' AND ref_id = user_id`, insert a negative `'adjustment'` entry (`-amount_paise`, `memo: 'Reversal of self-transfer #<id>'`) inside a transaction and update `wallets.balance_paise` to `current_balance - amount_paise` (clamped/handled via finance write-off if already withdrawn).

---

## B-3 · 1-Paisa Truncation (`₹19.99` → `₹19.98`)

### 1. Reproduction
`parseRupeesToPaise(19.99)` (or transferring/withdrawing `"19.99"`) returned `1998` paise instead of `1999`.

### 2. Root Cause
In `src/lib/wallet/amount.ts`, line 22 used `Math.floor(n * 100)`. In IEEE-754 floating point, `19.99 * 100 === 1998.9999999999998`, which passes the 2-decimal check on line 15 (`Math.round(n * 100) / 100 === n`) and then gets truncated to `1998` by `Math.floor`.

### 3. Fix
Replaced `Math.floor(n * 100)` with `Math.round(n * 100)` in `src/lib/wallet/amount.ts`.

### 4. Test
Added `B-3: preserves exact paise for IEEE-754 tricky decimals` in `tests/wallet-budgets.test.ts` testing `19.99`, `'1.13'`, and `'2.30'` (failed `1998 !== 1999` before fix; passes after fix).

### 5. Damage Assessment & Append-Only Repair SQL
Note: Since both `transfer_out` and `transfer_in` used the same parsed `amount` (`1998`), `transfer_out` debited `1998` and `transfer_in` credited `1998` (no ledger imbalance, just 1 paisa short of what the user typed).
```sql
-- Find transfers/withdrawals/topups with 98/99-like odd-paisa amounts if auditing against user-submitted requests
SELECT id, user_id, kind, amount_paise, memo, created_at
FROM ledger_entries
WHERE ABS(amount_paise) % 100 IN (12, 29, 98);
```
If any affected transfer/reimbursement needs the missing 1 paisa settled, users can transfer ₹0.01 or finance can record a `+1` / `-1` `'adjustment'` ledger entry pair.

---

## B-4 · Cross-Team Wallet Ledger Leak (IDOR)

### 1. Reproduction
Signed in as Sana Khan (Northwind Labs admin, `uid=7`), `GET http://localhost:3000/api/wallets/4/ledger` (Kabir Rao, Acme Studio) returned `200 OK` with Kabir's balance (`8326100`) and full ledger history.

### 2. Root Cause
`src/app/api/wallets/[userId]/ledger/route.ts` read `teamId` from `query(req, 'teamId') ?? String(me.teamId)` and checked `requireSameTeam(me, teamId)`. It never loaded the target `userId`'s actual team via `loadMember(userId)`. Additionally, requesting a nonexistent `userId` caused `getWallet(userId)` (`INSERT OR IGNORE`) to silently fail the FK constraint and return `undefined`, throwing a `500` `TypeError`.

### 3. Fix
- Added `getTeamWallet(actor, targetUserId, cursor)` in `src/lib/wallet/service.ts`, which loads `loadMember(targetUserId)`, throws `notFound('Member')` (`404`) if missing, and enforces `requireSameTeam(actor, target.teamId)` (`403`).
- Updated `src/app/api/wallets/[userId]/ledger/route.ts` to call `getTeamWallet(me, userId, query(req, 'cursor'))`.

### 4. Test
Added `B-4: admins cannot view another team member wallet or nonexistent user` in `tests/wallet-budgets.test.ts`.

### 5. Damage Assessment
Check HTTP access logs for `GET /api/wallets/*/ledger` where the authenticated `uid`'s team differs from the `:userId` path parameter's team. No ledger data is mutated by this read-only endpoint, so no SQL repair is needed.

---

## Additional Suspicious Findings Fixed

1. **`statement()` UTC vs IST boundaries (`src/lib/wallet/service.ts`, `src/lib/core/time.ts`):** `statement()` used `${first}T00:00:00.000Z` (UTC) instead of `TEAM_TIMEZONE` (`Asia/Kolkata`), misclassifying entries between `00:00–05:29 IST` on the 1st of a month. Added `monthBoundsUtcIso()` and a regression test.
2. **Non-`IMMEDIATE` transactions & missing `WAL` mode (`src/lib/db/index.ts`, `src/lib/wallet/service.ts`):** `topUp()` and `transfer()` read `getWallet()` outside `tx()`, and `tx()` used `DEFERRED` instead of `.immediate()`. Moved all balance reads inside `tx()` and enabled `WAL` mode.
3. **Non-idempotent `POST` retries (`src/lib/client/api.ts`):** `post()` retried `POST` requests up to 5 times on `>= 500` responses, risking duplicate financial mutations if a post-commit step (like `notify`) failed. Restricted `fetchWithRetry` to `GET`/`HEAD`/`OPTIONS`.
4. **Input validation `500`s (`src/app/api/wallet/{topup,transfer,withdraw}/route.ts`, `src/lib/core/cursor.ts`, `src/lib/wallet/repo.ts`):** `null` JSON bodies caused `TypeError` (`500`), and non-numeric cursors (`?cursor=W3RydWVd`) caused SQLite bind `TypeError` (`500`). Fixed both to return `400`.
5. **Wallet UI bugs (`src/app/wallet/page.tsx`):** Added `key="add-bank"` / `key="withdraw"` to prevent React from reusing the `"Account holder"` input (`"Kabir Rao"`) as Withdraw's `"Amount (₹)"` input; added `loadingMore` guard + `try/catch` to `loadMore()`; fixed `statement` `useEffect` dependency (`[month, data?.balancePaise]`).
