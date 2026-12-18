# Incident Postmortem: INC-2291 - Vinay

Ticket: INC-2291 (Users can't add expenses around 8-9 PM IST)

## 1. Root causes

1. The nightly report script locks the SQLite database for 17 to 52 minutes:
   - `ops/crontab` line 3 runs `npm run report` (`scripts/daily-report.ts`) every day at `30 14 * * *` (14:30 UTC = 8:00 PM IST).
   - `scripts/daily-report.ts` line 32 opens one `BEGIN IMMEDIATE` transaction and loops over all 18,490 users (`for (const user of users)`).
   - Inside that loop, `mtdStmt` (`WHERE created_at >= ? AND user_id = ?`) only has `idx_expenses_created_at` (on `created_at` alone, seen in `db-stats.txt` line 32), so it scans all month-to-date rows for every single user (58 ms per user in `db-stats.txt` line 37).
   - Because of that, the lock lasted 1,067,598 ms (~17m47s) on Dec 8 (`logs/report-cron.log` line 114) and 3,125,128 ms (~52m05s) on Nov 30 (`logs/report-cron.log` line 90). That matches why it was nearly an hour at month-end and shorter at the start of December (135s on Dec 1).

2. `DB_BUSY_TIMEOUT=5` is 5 milliseconds, not 5 seconds, and `journal_mode` is `delete`:
   - `prod-env.txt` line 6 has `DB_BUSY_TIMEOUT=5`, which `src/lib/db/index.ts` line 18 passes directly as milliseconds to `better-sqlite3`.
   - `db-stats.txt` line 20 shows `PRAGMA journal_mode` is `delete`. While `daily-report.ts` holds `BEGIN IMMEDIATE`, `GET` requests mostly still work, while `POST /api/expenses` fails immediately in 5-9 ms with `SQLITE_BUSY: database is locked` (`logs/app-2026-12-08.log` has 4,572 `POST` 500s vs 7 `GET` 500s between 14:30:00 and 14:47:45 UTC).
   - Also `src/lib/client/api.ts` retries `POST` requests up to 5 times on 500s, which turned one user click (like `uid=1470` at `14:30:01.124Z`) into multiple 500 errors.

## 2. Immediate mitigation (today)
- Change `DB_BUSY_TIMEOUT=5000` in `/srv/ledgerly/.env.production` so writes wait up to 5 seconds instead of failing in 5 ms.
- Move the `npm run report` cron in `ops/crontab` from `30 14 * * *` (8 PM IST) to late night (e.g., `0 21 * * *` UTC = 2:30 AM IST).
- Run `PRAGMA journal_mode = WAL;` on `data/app.db`.

## 3. Permanent fix
- Replace the 18,490-query loop in `scripts/daily-report.ts` with a single `GROUP BY user_id` query (`SELECT user_id, COUNT(*), COALESCE(SUM(amount_paise), 0) FROM expenses WHERE created_at >= ? GROUP BY user_id`) and add an index on `expenses(user_id, created_at)`. Do the read outside `BEGIN IMMEDIATE` and only lock briefly for the inserts.
- Enable `journal_mode = WAL` in `src/lib/db/index.ts` and stop retrying non-idempotent `POST` requests in `src/lib/client/api.ts`.

## 4. Prevention
- Add alerts on 5xx error spikes or `SQLITE_BUSY` errors in the app logs.
- Alert if `daily-report` takes more than 60 seconds (it grew from 96s on Nov 1 to 3,125s on Nov 30 without anyone noticing).
- Validate `DB_BUSY_TIMEOUT` on startup so a misconfigured small number fails loudly.

## 5. Do we need to migrate to Postgres?
No, not right now. Our load is ~18,490 users and VM CPU stays under 25%. SQLite wasn't failing from normal user traffic—it failed because one cron job held a write lock for 18-52 minutes while `DB_BUSY_TIMEOUT` was 5 ms in `delete` journal mode. Fixing the report query, adding the index, and turning on `WAL` mode solves it on the current VM.
