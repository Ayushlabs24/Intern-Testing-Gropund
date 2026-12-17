# Postmortem: INC-2291 — Users Can't Add Expenses in the Evening (`POSTMORTEM-VINAY.md`)

**Author:** Vinay  
**Severity:** P2  
**Incident Window:** Daily 20:00–21:00 IST (14:30–15:30 UTC), escalating toward month-end  

---

## 1. Root Cause(s)

1. **Nightly report cron holds a single long-running SQLite write lock (`BEGIN IMMEDIATE`):**
   - `ops/crontab:3` runs `npm run report` (`scripts/daily-report.ts`) daily at `30 14 * * *` (**14:30 UTC = 20:00 IST**).
   - `scripts/daily-report.ts:32-39` wraps a loop over **all 18,490 users** inside one `db.exec('BEGIN IMMEDIATE')` transaction.
   - Inside that lock, `mtdStmt` (`WHERE created_at >= ? AND user_id = ?`) uses `idx_expenses_created_at` (`db-stats.txt:32`, `(created_at)` only — not `(user_id, created_at)`), scanning all month-to-date rows per user (`58 ms` per user on Dec 8 in `db-stats.txt:37`).
   - Consequently, the job held the SQLite write lock for **`1,067,598 ms` (~17m47s)** on Dec 8 (`logs/report-cron.log:114`) and **`3,125,128 ms` (~52m05s)** on Nov 30 (`logs/report-cron.log:90`), explaining why the outage was ~1 hour at month-end and shorter at the start of December (`135s` on Dec 1).
2. **`DB_BUSY_TIMEOUT=5` (5 milliseconds, not 5 seconds) + `journal_mode=delete`:**
   - `prod-env.txt:6` sets `DB_BUSY_TIMEOUT=5`, which `src/lib/db/index.ts:18` passes as `timeout: 5` **ms** to `better-sqlite3`.
   - `db-stats.txt:20` shows `PRAGMA journal_mode` is `delete`. While `daily-report` holds `BEGIN IMMEDIATE`, `GET` reads succeed (until commit/spill), whereas `POST /api/expenses` requires a write lock and fails immediately in `5–9 ms` with `SQLITE_BUSY: database is locked` (`logs/app-2026-12-08.log`: **4,572** `POST` 500s vs **7** `GET` 500s between `14:30:00` and `14:47:45` UTC).
   - Additionally, `src/lib/client/api.ts:5-9` retries `POST` requests up to 5 times on `500`, amplifying each user click into multiple `SQLITE_BUSY` errors.

## 2. Immediate Mitigation (Today, Minimal Risk)
1. Set `DB_BUSY_TIMEOUT=5000` in `/srv/ledgerly/.env.production` (replaces 5 ms with 5 s).
2. Move the `npm run report` cron in `ops/crontab` from `30 14 * * *` (8:00 PM IST peak) to off-peak night hours (e.g., `0 21 * * *` UTC = 2:30 AM IST).
3. Enable `PRAGMA journal_mode = WAL;` on `data/app.db` so readers never block writers.

## 3. Permanent Fix
1. **Replace the 18,490-query loop in `scripts/daily-report.ts` with a single `GROUP BY user_id` aggregation** (`SELECT user_id, COUNT(*), COALESCE(SUM(amount_paise), 0) FROM expenses WHERE created_at >= ? GROUP BY user_id`), or add `CREATE INDEX idx_expenses_user_created ON expenses(user_id, created_at)` and read outside `BEGIN IMMEDIATE` before a fast bulk write.
2. **Set `PRAGMA journal_mode = WAL` and `tx()` `.immediate()`** in `src/lib/db/index.ts`.
3. **Stop retrying non-idempotent `POST` requests** in `src/lib/client/api.ts`.

## 4. Prevention
- Alert on `5xx` rate > 1% or any `SQLITE_BUSY` error in app logs (caught 4,579 errors on Dec 8 immediately).
- Alert when cron job duration exceeds 60s (`report-cron.log` grew linearly from 96s on Nov 1 to 3,125s on Nov 30 with no alert).
- Add a startup config check asserting `DB_BUSY_TIMEOUT >= 1000`.

## 5. The Postgres Question
**No — we do not need to migrate to Postgres right now.**  
Our traffic is modest (`~18,490` users, CPU `<25%` per `TICKET.md`), and SQLite was not overwhelmed by user traffic; it was self-inflicted by holding `BEGIN IMMEDIATE` for 18–52 minutes to run 18,490 unindexed queries, combined with `DB_BUSY_TIMEOUT=5` ms and `delete` journal mode. Fixing the report query + index + `WAL` mode keeps us well within single-VM SQLite capacity at zero migration cost or complexity.
