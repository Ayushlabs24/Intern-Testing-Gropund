# Features Notes - Vinay

Branch: `feature/vinay` (created from `fix/vinay`)

## B-F1: Daily withdrawal limit
- Added a `wallet_limits` table in `src/lib/db/schema.sql` with a `CHECK` constraint between 0 and ₹5,00,000 (`50000000` paise). If a user has no row, it defaults to ₹50,000 (`5000000` paise).
- Used `dayBoundsUtcIso(todayIn(TEAM_TZ), TEAM_TZ)` in `src/lib/core/time.ts` so the daily total is calculated using the team's timezone (`Asia/Kolkata`) instead of UTC.
- Added `PUT /api/wallet/limit` (owner-only via `wallet.limit_set` permission + same-team check) which logs an audit entry (`wallet.limit_set`).
- Concurrency: inside `withdraw()`, `withdrawnBetween()`, `getDailyLimitPaise()`, and `getWallet()` all run inside `tx()` (`BEGIN IMMEDIATE`), so concurrent withdrawals can't sneak past the daily limit. When exceeded, it returns 422 with the remaining amount for today.
- UI: `/wallet` shows `"₹X of ₹Y withdrawn today"` under Withdraw to bank.

## B-F2: Request money from a teammate
- Added a `money_requests` table (`pending`, `paid`, `declined`, `cancelled`, `expired`) with a 7-day `expires_at` timestamp.
- `src/lib/wallet/requests.ts` blocks self-requests regardless of email casing (`toLowerCase()` + user ID check) and checks same-team membership.
- Idempotency & concurrency: `payMoneyRequest()` runs inside `tx()` (`BEGIN IMMEDIATE`), checks expiry, checks balance, and updates the row with `WHERE id = ? AND status = 'pending'` (`changes === 1`) before writing the `transfer_out` and `transfer_in` ledger entries. Double-clicking Pay only transfers once.
- Both the requester and payer get notified when a request is created, paid, or declined.
- UI & API: `/api/wallet/requests` and `/api/wallet/requests/[id]`, plus the Request money section on `/wallet` with Pay, Decline, and Cancel buttons.

## B-F3: Monthly statement download
- Updated `GET /api/wallet/statement` to accept `format=csv` and an optional `userId` query param (members can only get their own; admins/owners can get statements for members in their own team).
- `statementCsv()` in `src/lib/wallet/service.ts` formats timestamps in IST (`Asia/Kolkata`), uses IST month boundaries (`monthBoundsUtcIso`), includes opening balance, all entries, and closing balance, and quotes fields with commas, quotes, or newlines properly. Added `\uFEFF` UTF-8 BOM and `\r\n` line endings so Excel opens it cleanly.
- Added a test in `tests/wallet-features.test.ts` verifying `opening + sum(entries) === closing` exact to the paisa, CSV quoting, and permissions.
- UI: Added a `"Download statement"` button at the top of `/wallet`.

## B-F4: Scheduled transfers
- Added a `scheduled_transfers` table (`scheduled`, `executed`, `cancelled`, `failed`).
- `scheduleTransfer()` in `src/lib/wallet/scheduled.ts` only allows dates from tomorrow up to 90 days ahead in `TEAM_TIMEZONE`, same team, and not to yourself.
- Added `scripts/run-scheduled-transfers.ts` (`npm run scheduled-transfers -- --today YYYY-MM-DD`).
- Idempotency & failure handling: each due transfer runs in its own `IMMEDIATE` transaction and claims the row with `WHERE id = ? AND status = 'scheduled'`, so running the script twice on the same day never runs a transfer twice. If the sender doesn't have enough balance or the recipient left the team, it marks that transfer `failed`, sends notifications, and keeps going with the rest.
- UI & API: `/api/wallet/scheduled` and `/api/wallet/scheduled/[id]` (`DELETE` to cancel), plus the Schedule a transfer form and list on `/wallet`.

## How to test
- `npm test` (51/51 passing, including concurrency tests for B-F1 and B-F2 in `tests/wallet-features.test.ts`)
- `npm run typecheck`
- `npm run scheduled-transfers -- --today 2027-01-31`
