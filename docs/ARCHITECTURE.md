# Architecture

Ledgerly is a single Next.js 15 (App Router) application backed by one SQLite database file.

```
Browser (React client components in src/app/**/page.tsx)
   │  fetch  (src/lib/client/api.ts)
   ▼
Route handlers (src/app/api/**/route.ts)      ← thin: auth, parse input, call a service
   │
   ▼
Services (src/lib/<module>/service.ts)        ← business rules, permissions, notifications
   │
   ▼
Repositories / SQL (src/lib/<module>/repo.ts) ← prepared statements
   │
   ▼
SQLite (better-sqlite3, synchronous)          ← data/app.db
```

## Modules

| Module | Folder | Owns |
|---|---|---|
| Core | `src/lib/core` | Errors, HTTP wrapper, validation, money, dates, cursors, logging |
| Auth | `src/lib/auth` | Demo session cookie, role and permission checks |
| Teams | `src/lib/teams` | Members, invites, roles |
| **Expenses** | `src/lib/expenses` | Claims, lifecycle, policy, search, approvals |
| **Wallet** | `src/lib/wallet` | Balances, ledger, transfers, withdrawals, bank accounts |
| **Budgets** | `src/lib/budgets` | Monthly budgets, spend tracking, alerts |
| **Reports** | `src/lib/reports` | Monthly summaries, top categories, trends |
| **Recurring** | `src/lib/recurring` | Monthly recurring claims and the daily job |
| Notifications | `src/lib/notifications` | In-app notifications and (simulated) email |
| Audit | `src/lib/audit` | Append-only audit log |
| Employees | `src/lib/employees` | Owner profiles, calendars, subscriptions |
| Assistant | `src/lib/assistant` | Role-scoped RAG retrieval and Ollama answers |
| Payments | `src/lib/payments` | Priority scoring, follow-ups, responses, request history |

## Conventions

- **Money is always an integer number of paise** in the database and in services. Only the UI formats it.
- **Dates:** `spent_on` and other calendar dates are `YYYY-MM-DD` strings. Timestamps (`created_at` and similar) are ISO-8601 UTC strings. Business logic about "which month" uses the team timezone (`src/lib/core/time.ts`).
- **Errors:** services throw `HttpError` (see `core/errors.ts`). The `handle()` wrapper turns them into JSON responses.
- **Validation:** request bodies go through the small validator in `core/validate.ts`.
- **Transactions:** use `tx(() => …)` from `src/lib/db` for writes that must succeed or fail together. better-sqlite3 is synchronous, so a transaction can't contain an `await`.
- **Pagination:** cursor-based, with the cursor encoded by `core/cursor.ts`.
- **Permissions:** `auth/permissions.ts` defines which role can do what. Services must also check that the target resource belongs to the caller's team.

## Background jobs (see `ops/crontab`)

| Job | Script | Schedule |
|---|---|---|
| Daily month-to-date report for finance | `scripts/daily-report.ts` | daily |
| Create due recurring claims | `scripts/run-recurring.ts` | daily, just after midnight |

## Demo auth

There is no real login yet. The sidebar’s user switcher sets a `uid` cookie, and everything else assumes that cookie identifies the current user. Real authentication is planned as a separate project.
