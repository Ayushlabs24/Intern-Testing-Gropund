# Ledgerly

Team expense claims, approvals, reimbursement wallets, budgets and reports, for small Indian companies.

**Stack:** Next.js 15 (App Router) · React 19 · TypeScript · SQLite (`better-sqlite3`)

Ledgerly gives a small team one place to submit expenses, approve them, reimburse money into an in-app wallet, track budgets, and see who spent what.

---

## Solution

Small companies often run expenses through chat, spreadsheets, paper receipts, and ad-hoc bank transfers. That leaves approvals unrecorded, policy unchecked, reimbursements slow, and month-end spend hard to see.

Ledgerly replaces that with a structured lifecycle:

1. A member creates a claim (`draft`) and submits it.
2. An admin or owner reviews it: approve, or reject with a reason so it can be fixed and resubmitted.
3. An admin or owner reimburses an approved claim. The money is credited to the member's wallet.
4. The member keeps the balance, sends it to a teammate, or withdraws it to a bank account.

Around that flow, the app enforces category limits and date rules, converts foreign-currency claims to INR, watches monthly budgets, creates recurring draft claims, and records notifications plus an owner-only audit trail.

**Claim lifecycle**

```
draft → submitted → approved → reimbursed
  ▲         │           │
  └─ edit ← rejected ← reject
```

---

## Features

### Expense claims
- Create a claim with amount, currency, merchant, category, spend date, and description.
- Categories: Food, Travel, Lodging, Office, Software, Utilities, Training, Other.
- Currencies: INR, USD, EUR, AED, GBP. Foreign amounts are converted to INR when the claim is created or edited.
- Save as a draft, or save and submit in one step.
- Per-claim limits: Food ₹5,000 · Travel ₹75,000 · Lodging ₹40,000 · Office ₹50,000 · Software ₹1,00,000 · Utilities ₹15,000 · Training ₹60,000 · Other has no limit.
- Spend date cannot be in the future or more than 90 days in the past. Merchant is required.
- Claims can be edited only as drafts or after rejection. Only drafts can be deleted.
- Search and filter by person, status, category, date range, and free text, with cursor pagination.

### Approvals
- Admins and owners can approve, reject, and reimburse claims in their own team.
- Nobody can approve or reject their own claim.
- Rejection requires a note. Bulk approve returns a per-claim result.

### Wallets
- Every member has a reimbursement wallet.
- Money in: reimbursements, petty-cash advances, transfers from teammates.
- Money out: transfers to teammates and bank withdrawals.
- Every balance change writes one ledger entry. Balances cannot go negative.
- Monthly statement: opening balance, money in, money out, closing balance.
- Bank accounts use a 9–18 digit account number and an IFSC checked against a local directory.

### Budgets, reports, recurring, team
- Monthly budget per category, for the whole team or one person. Alerts at 80% and 100%.
- Reports: monthly total, top categories, trend, and per-member spend.
- Recurring expenses create a draft claim each month, with catch-up for missed runs. Series can be paused and resumed.
- Invites by email with a `/join` link. Admins can invite members. Only owners can invite admins, change roles, or remove members.
- In-app notifications with an unread badge. Owners can read the audit log through `/api/audit`.
- Owner-only Employee Management: profiles, claim history, calendars, assigned subscriptions, and a retrieval-backed assistant that answers in natural language with the underlying figures.
- Financial Assistant for every role: RAG over the Ledgerly records the signed-in person is allowed to see, then a local Ollama model writes a natural-language answer with summaries, budget checks, unusual spend, forecasts, period comparisons, and recommendations. Members see personal figures; admins and owners see company budgets, departments, subscriptions, and cash flow.
- Payment priority and follow-ups: pending payments are ranked High, Medium, or Low from overdue days, age, amount, and previous follow-ups. Employees can follow up after 7 days, then every 7 days, and admins or owners can respond.

---

## Pages

| Page | Route | What it does |
|---|---|---|
| Dashboard | `/` | Wallet balance, monthly spend, pending approvals, high-priority payments, budgets to watch, my recent claims, notifications. Admins also see an approval queue. |
| Assistant | `/assistant` | Role-aware RAG assistant. Retrieves permitted Ledgerly records and uses local Ollama to answer spend, budget, reimbursement, department, subscription, cash-flow, and forecast questions. |
| Expenses | `/expenses` | Claim list, filters, new claim form, and bulk approve for admins. |
| Payments | `/payments` | Pending payment queue with High/Medium/Low priority, follow-ups, and admin responses. |
| Expense detail | `/expenses/[id]` | Claim fields, status history, payment priority, follow-ups, submit / edit / delete, and approve / reject / reimburse. |
| Wallet | `/wallet` | Balance, monthly statement, ledger, teammate transfers, bank accounts, withdrawals. |
| Budgets | `/budgets` | Monthly limits, progress, and alerts. Admins can create and delete budgets. |
| Reports | `/reports` | Monthly summary, top categories, spend trend, and member breakdown. |
| Recurring | `/recurring` | Create, pause, and resume monthly series. |
| Team | `/team` | Members, roles, invites, petty-cash advances, and member ledgers. |
| Employees | `/employees` | Owner-only roster, subscriptions, unused-subscription review, and natural-language finance questions. |
| Employee | `/employees/[userId]` | Owner-only profile, spending patterns, expense calendar, claims, reimbursements, and assigned subscriptions. |
| Join | `/join?token=…` | Accept an invite, enter a name, and land on the dashboard. No sidebar. |

Use **Switch user** at the bottom of the sidebar to act as different demo people.

---

## Users

Seed data creates two isolated teams. Use these people from the switcher after `npm run seed`.

| User | Email | Team | Role |
|---|---|---|---|
| Aarav Mehta | `aarav@acme.test` | Acme Studio | owner |
| Diya Sharma | `diya@acme.test` | Acme Studio | admin |
| Kabir Rao | `kabir@acme.test` | Acme Studio | member |
| Meera Nair | `meera@acme.test` | Acme Studio | member |
| Arjun Das | `arjun@acme.test` | Acme Studio | member |
| Rohan Iyer | `rohan@northwind.test` | Northwind Labs | owner |
| Sana Khan | `sana@northwind.test` | Northwind Labs | admin |
| Vikram Joshi | `vikram@northwind.test` | Northwind Labs | member |

Each user belongs to exactly one team. Acme data is never visible to Northwind, and the reverse is also true.

---

## Roles

Roles, from least to most powerful: **member**, **admin**, **owner**. A team must always keep at least one owner.

| Capability | Member | Admin | Owner |
|---|---|---|---|
| Create, edit, submit, and delete own draft claims | Yes | Yes | Yes |
| See own claims, wallet, ledger, budgets, and reports | Yes | Yes | Yes |
| Transfer wallet money and withdraw to bank | Yes | Yes | Yes |
| See every claim in the team | No | Yes | Yes |
| Approve, reject, and reimburse claims | No | Yes | Yes |
| Advance petty cash | No | Yes | Yes |
| Manage budgets | No | Yes | Yes |
| Invite members | No | Yes | Yes |
| See team-wide reports and member ledgers | No | Yes | Yes |
| Invite admins, change roles, remove members | No | No | Yes |
| Read the audit log | No | No | Yes |
| Use the Financial Assistant on data allowed by role | Yes | Yes | Yes |
| See pending payment priority and raise a follow-up on own unresolved payments | Yes | Yes | Yes |
| Review the team payment queue and respond to follow-ups | No | Yes | Yes |
| Open Employee Management, calendars, subscriptions, and the employee finance assistant | No | No | Yes |

Members see only their own claims. Admins and owners see every claim in their team. Nobody can see or act on another team's data.

---

## Important backend

The UI is a thin client. Pages call JSON routes under `/api`. Business rules live in services, not in the page files.

```
Browser (src/app/**/page.tsx)
  → fetch (src/lib/client/api.ts)
  → Route handlers (src/app/api/**/route.ts)
  → Services (src/lib/<module>/service.ts)
  → Repositories / SQL (src/lib/<module>/repo.ts)
  → SQLite (data/app.db)
```

### Modules

| Module | Location | Responsibility |
|---|---|---|
| Core | `src/lib/core` | Errors, HTTP wrapper, validation, money, dates, cursors, logging |
| Auth | `src/lib/auth` | `uid` cookie session, role and permission checks |
| Teams | `src/lib/teams` | Members, invites, roles |
| Expenses | `src/lib/expenses` | Claims, lifecycle, policy, search, approvals, reimbursement |
| Wallet | `src/lib/wallet` | Balances, ledger, transfers, withdrawals, bank accounts |
| Budgets | `src/lib/budgets` | Monthly limits, spend tracking, 80% / 100% alerts |
| Reports | `src/lib/reports` | Monthly summaries, top categories, trends, member totals |
| Recurring | `src/lib/recurring` | Monthly series and the daily claim-creation job |
| Notifications | `src/lib/notifications` | In-app notifications; email is simulated |
| Audit | `src/lib/audit` | Append-only audit log |
| Employees | `src/lib/employees` | Owner profiles, calendars, subscriptions, and retrieval-backed answers |
| Assistant | `src/lib/assistant` | Role-scoped RAG over Ledgerly records, Ollama answers, anomaly flags, forecasts, and recommendations |
| Payments | `src/lib/payments` | Pending payment priority, follow-ups, admin responses, and request history |
| FX | `src/lib/fx` | Rates from `data/fx-rates.json` |
| Database | `src/lib/db` | SQLite connection, schema, transactions |

### Design rules
- **Money is integer paise** in the database and services. The UI formats rupees.
- **Calendar dates** are `YYYY-MM-DD`. "Which month" uses the team timezone (`TEAM_TIMEZONE`, default `Asia/Kolkata`).
- **Permissions** are defined in `src/lib/auth/permissions.ts`. Services must also check that the target record belongs to the caller's team.
- **Expense visibility** is enforced in `loadVisible()` in `src/lib/expenses/service.ts`. Hidden claims return HTTP 404.
- **Transactions** (`tx()` in `src/lib/db`) wrap multi-step writes such as reimbursement and wallet transfer.
- **Policy** in `src/lib/expenses/policy.ts` applies category limits, date windows, and edit rules.
- **Demo auth:** the sidebar switcher sets a `uid` cookie. There is no password login yet.

### Background jobs

| Job | Command | Purpose |
|---|---|---|
| Recurring claims | `npm run recurring` | Create due draft claims, including catch-up |
| Finance report | `npm run report` | Daily month-to-date report |
| Seed | `npm run seed` | Reset `data/app.db` and load the two demo teams |

Production cron also takes a weekly SQLite backup (`ops/crontab`).

### Main tables
`users`, `teams`, `team_members`, `invites`, `expenses`, `expense_events`, `wallets`, `ledger_entries`, `bank_accounts`, `budgets`, `budget_alerts`, `recurring_expenses`, `notifications`, `audit_log`, `daily_reports`, `employee_profiles`, `subscriptions`, `payment_priorities`, `payment_follow_ups`, `payment_follow_up_responses`, `payment_history`. Schema: `src/lib/db/schema.sql`.

---

## Strength and weakness

### Strengths
- One app covers the full path from claim to wallet to bank withdrawal.
- Role and team checks keep member, admin, and owner actions separate, and keep teams isolated.
- Integer paise, a non-negative wallet balance, and one ledger row per balance change make money movement auditable.
- Policy, FX conversion, IFSC checks, and timezone-aware months match a small Indian company workflow.
- Layered architecture keeps HTTP, business rules, and SQL in separate folders.
- Unit tests cover core, expenses, search, access, reimbursement, bulk approve, and wallet/budgets.
- Easy local setup: one SQLite file, a seed script, and a user switcher.

### Weaknesses
- Auth is a demo `uid` cookie. Anyone who can set that cookie can act as that user.
- Email delivery is simulated. Only in-app notifications are real.
- SQLite is a single writer. A long-running job can block other writes.
- The claim form has no receipt or attachment upload. `RECEIPT_REQUIRED_ABOVE` is in `.env.example` but is not enforced in the app.
- Withdrawals are recorded in the wallet ledger. There is no live bank payout integration.
- `reimburseExpense` has no explicit "cannot reimburse your own claim" check, unlike approve and reject.
- Unhandled server errors become a generic HTTP 500 `"Internal error"`.
- The owner audit log is available at `/api/audit` and has no dedicated page in the UI.
- SQLite WAL mode is not enabled in `src/lib/db/index.ts`.

---

## Getting started

Requires **Node.js 20 or newer**. The Financial Assistant also needs a local [Ollama](https://ollama.com) install with `llama3` and `nomic-embed-text`.

```bash
npm install
cp .env.example .env.local
ollama pull llama3
ollama pull nomic-embed-text
npm run seed        # creates data/app.db with two demo teams
npm run dev         # http://localhost:3000
```

On Windows PowerShell, `Copy-Item .env.example .env.local` can replace `cp`.

Run `npm run seed` at any time to reset all data, then **restart `npm run dev`**.

### Other commands

```bash
npm test                                  # unit tests
npm run typecheck                         # TypeScript
npm run recurring                         # create due recurring claims
npm run recurring -- --today 2027-01-31   # ...pretending it's another day
npm run report                            # finance's daily report job
```

### Calling the API directly

Every page is backed by a JSON API under `/api`. To act as a user from the command line, send their id in the `uid` cookie:

```bash
curl -b uid=2 "http://localhost:3000/api/expenses?status=submitted"
```

## Documentation

- **[docs/BUSINESS_RULES.md](docs/BUSINESS_RULES.md)**: how the product is supposed to behave.
- **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**: how the code is organised, and its conventions.
- **[docs/PROJECT_OVERVIEW.md](docs/PROJECT_OVERVIEW.md)**: problem statement, user flow, and current limitations.
