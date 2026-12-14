/**
 * Nightly job: writes a month-to-date snapshot per user into daily_reports.
 * Finance pulls these into their dashboard every morning.
 *
 *   npm run report
 *
 * Scheduled via ops/crontab.
 */
import { db } from '../src/lib/db';

const started = Date.now();
const now = new Date();
const reportDate = now.toISOString().slice(0, 10);
const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();

const users = db.prepare('SELECT id FROM users ORDER BY id').all() as { id: number }[];

const mtdStmt = db.prepare(`
  SELECT COUNT(*) AS count, COALESCE(SUM(amount_paise), 0) AS total
  FROM expenses
  WHERE created_at >= ? AND user_id = ?
`);
const clearStmt = db.prepare('DELETE FROM daily_reports WHERE report_date = ? AND user_id = ?');
const insertStmt = db.prepare(`
  INSERT INTO daily_reports (report_date, user_id, mtd_count, mtd_total, generated_at)
  VALUES (?, ?, ?, ?, ?)
`);

console.log(`[daily-report] start date=${reportDate} users=${users.length}`);

// Run as one unit so finance never sees a half-written report.
db.exec('BEGIN IMMEDIATE');
try {
  for (const user of users) {
    const { count, total } = mtdStmt.get(monthStart, user.id) as { count: number; total: number };
    clearStmt.run(reportDate, user.id);
    insertStmt.run(reportDate, user.id, count, total, new Date().toISOString());
  }
  db.exec('COMMIT');
} catch (err) {
  db.exec('ROLLBACK');
  throw err;
}

console.log(`[daily-report] done users=${users.length} took=${Date.now() - started}ms`);
