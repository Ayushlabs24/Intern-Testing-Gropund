/**
 * Creates draft claims for recurring expenses that are due.
 *   npm run recurring                      # uses today's date in TEAM_TIMEZONE
 *   npm run recurring -- --today 2027-01-31  # pretend it's another day
 *
 * Scheduled daily via ops/crontab.
 */
import { runDueRecurring } from '../src/lib/recurring/service';

const i = process.argv.indexOf('--today');
const today = i > -1 ? process.argv[i + 1] : undefined;
if (today !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(today)) {
  console.error('--today must be YYYY-MM-DD');
  process.exit(1);
}

const result = await runDueRecurring(today);
for (const c of result.created) console.log(`created claim #${c.expenseId} for recurring #${c.recurringId} (spent_on ${c.spentOn})`);
for (const f of result.failed) console.log(`FAILED recurring #${f.recurringId}: ${f.error}`);
console.log(`[recurring] today=${result.today} created=${result.created.length} failed=${result.failed.length}`);
