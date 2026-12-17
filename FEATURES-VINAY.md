# Task 2: Wallet & Ledger Features (`FEATURES-VINAY.md`)

**Branch:** `feature/vinay` (created from `fix/vinay`)  
**Module:** `src/lib/wallet/`, `src/app/wallet/`, `src/app/api/wallet/`

---

## B-F1 · Daily Withdrawal Limit
- **Design:** Added `wallet_limits` table (`user_id`, `daily_limit_paise CHECK (0..50000000)`, `updated_by`, `updated_at`) defaulting to ₹50,000 (`5_000_000` paise). Added `dayBoundsUtcIso(todayIn(TEAM_TZ), TEAM_TZ)` in `src/lib/core/time.ts` so "day" uses `TEAM_TIMEZONE` (`Asia/Kolkata`).
- **Permissions & Audit:** `PUT /api/wallet/limit` enforces `wallet.limit_set` (`owner` only) + `requireSameTeam`, and writes a `wallet.limit_set` audit log entry.
- **Concurrency:** `withdraw()` reads `withdrawnBetween()` + `getDailyLimitPaise()` + `getWallet()` inside an `IMMEDIATE` transaction (`tx()`), returning `422` with the exact remaining allowance (`formatINR(remaining)`) if exceeded.
- **UI:** `/wallet` displays `"₹X of ₹Y withdrawn today"` in the Withdraw card.

## B-F2 · Request Money from a Teammate
- **Design:** Added `money_requests` table with 7-day `expires_at` and status lifecycle (`pending` → `paid` | `declined` | `cancelled` | `expired`).
- **Self-request & Team Isolation:** `createMoneyRequest()` blocks self-requests case-insensitively (`email.toLowerCase()` and `payerUser.id === requester.userId`) and enforces `requireSameTeam`.
- **Idempotency & Concurrency:** `payMoneyRequest()` runs inside `tx()` (`IMMEDIATE`), checks expiry, verifies balance, and atomically claims the row with `UPDATE money_requests SET status = 'paid' WHERE id = ? AND status = 'pending'` (`changes === 1`) before writing the `transfer_out` + `transfer_in` ledger entries. Both users are notified on create, pay, and decline.
- **UI & API:** `/api/wallet/requests` and `/api/wallet/requests/[id]` (`pay`, `decline`, `cancel`); `/wallet` renders the Request money form plus Pay/Decline/Cancel controls.

## B-F3 · Monthly Statement Download
- **Design:** `GET /api/wallet/statement?month=YYYY-MM&format=csv[&userId=...]` streams an Excel-compatible UTF-8 CSV (`\uFEFF` BOM, `\r\n` line endings, RFC-4180 quoting for commas/quotes/newlines) using IST timestamps and IST month boundaries (`monthBoundsUtcIso`).
- **Permissions:** `statementForActor()` restricts members to their own statement and allows `admin`/`owner` (`wallet.view_team`) to download statements for members of their own team only.
- **UI:** `"Download statement"` button on `/wallet` downloads the selected month's CSV.

## B-F4 · Scheduled Transfers
- **Design:** Added `scheduled_transfers` table (`scheduled` | `executed` | `cancelled` | `failed`). `scheduleTransfer()` validates `scheduledFor` is strictly between `today + 1` and `today + 90` in `TEAM_TIMEZONE`, same team, not self.
- **Daily Job & Idempotency:** Added `scripts/run-scheduled-transfers.ts` (`npm run scheduled-transfers [-- --today YYYY-MM-DD]`). Each due transfer runs in its own `IMMEDIATE` transaction, atomically claiming `status = 'scheduled'` (`changes === 1`) so running twice on the same day never double-executes. Insufficient balance or a departed recipient marks the transfer `failed`, notifies the users, and continues processing the remaining due transfers.
- **UI & API:** `/api/wallet/scheduled` and `/api/wallet/scheduled/[id]` (`DELETE` to cancel); `/wallet` lists scheduled transfers with a Cancel button.

## How to Run Tests
```bash
npm test
npm run typecheck
npm run scheduled-transfers -- --today 2027-01-31
```
