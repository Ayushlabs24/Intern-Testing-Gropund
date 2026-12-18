/**
 * Executes scheduled wallet transfers due on or before today.
 *   npm run scheduled-transfers                      # uses today's date in TEAM_TIMEZONE
 *   npm run scheduled-transfers -- --today 2027-01-31
 */
import { runDueScheduledTransfers } from '../src/lib/wallet/scheduled';

const i = process.argv.indexOf('--today');
const today = i > -1 ? process.argv[i + 1] : undefined;
if (today !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(today)) {
  console.error('--today must be YYYY-MM-DD');
  process.exit(1);
}

const result = await runDueScheduledTransfers(today);
for (const e of result.executed) console.log(`executed scheduled transfer #${e.id} (${e.amountPaise} paise)`);
for (const f of result.failed) console.log(`FAILED scheduled transfer #${f.id}: ${f.reason}`);
console.log(`[scheduled-transfers] today=${result.today} executed=${result.executed.length} failed=${result.failed.length}`);
