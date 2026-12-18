# Ledgerly: Project Overview

## 1. What is the project?

**Ledgerly** is a web application for managing **team expense claims, approvals, reimbursement wallets, budgets and reports**. It is built for **small Indian companies**, so it works in rupees (₹), uses paise-exact money handling, and supports Indian bank details (IFSC validation).

| | |
|---|---|
| **Version** | 2.3.0 |
| **Frontend** | Next.js 15 (App Router), React 19, TypeScript |
| **Backend** | Next.js route handlers (`/api/**`), service and repository layers |
| **Database** | SQLite via `better-sqlite3` (single file, `data/app.db`) |
| **Background jobs** | Cron-driven scripts for recurring claims and a daily finance report |
| **Auth (current)** | Demo user switcher using a `uid` cookie. Real authentication is planned as a separate project. |

Employees submit expenses. Admins and owners review them and reimburse the money into the employee's in-app wallet. Employees can then move that money to a teammate or withdraw it to a bank account. Budgets, reports, notifications and an audit trail wrap around this core flow.

---

## 2. Problem Statement

Small companies usually run expense management through a mix of WhatsApp messages, spreadsheets, paper receipts, emailed screenshots and ad-hoc UPI or bank transfers. This causes several problems:

1. **No structured approval process.** Claims get approved verbally or over chat. Nobody can say who approved what, or when.
2. **Policy is unenforced.** Limits per category, claim deadlines and wrong dates are caught manually, or not at all.
3. **Reimbursement is slow and opaque.** Employees don't know when they'll be paid. Finance has no clean ledger of money paid out, advanced as petty cash, or passed between teammates.
4. **Budgets are reactive.** Overspend is found at month-end, after the damage is done.
5. **Little visibility.** Founders and finance can't quickly see spend by category, person or month.
6. **Recurring costs are forgotten.** Monthly subscriptions and rent-like expenses are claimed late or missed.
7. **Foreign-currency spend is awkward.** USD, EUR, AED and GBP expenses need manual conversion to INR.
8. **Weak accountability and data separation.** Without roles, anyone might see or change things they shouldn't, and there is no audit history.

Larger expense tools (such as Expensify or Zoho Expense) are often too heavy or costly for a 5 to 50 person company, and they aren't tailored to Indian workflows such as IFSC-based bank withdrawals and INR-first handling.

---

## 3. Solution

Ledgerly gives a small team **one lightweight system** for the whole expense lifecycle:

- **Structured claims.** Every expense is a claim with a clear lifecycle: `draft → submitted → approved → reimbursed`. A claim can be rejected, with a mandatory reason, and then corrected and resubmitted.
- **Role-based control.** Three roles (**member**, **admin**, **owner**) decide who can submit, approve, reimburse, manage budgets and manage the team. Every team's data is strictly isolated from every other team's.
- **Built-in policy checks.** Per-category amount limits, a no-future-dates rule and a 90-day submission window are enforced automatically.
- **Wallet-based reimbursement.** Approved money is credited to the member's wallet. Every change writes a ledger entry, balances never go negative, and amounts are exact to the paisa.
- **Proactive budgets.** Monthly budgets per category (team-wide or per person) trigger alerts at **80%** and **100%** of the limit.
- **Automation.** Recurring expenses create draft claims on schedule, including catch-up for missed runs. A daily month-to-date report is generated for finance.
- **Visibility and accountability.** Dashboards, reports, in-app notifications and an owner-only audit log show what is happening and who did it.
- **Multi-currency support.** Claims in INR, USD, EUR, AED or GBP are converted to INR at a configured rate.

### Key design choices

- **Money is stored as integer paise**, so there are no floating-point errors.
- **Dates are handled in the team timezone** (default `Asia/Kolkata`), so "which month" is always correct.
- **Layered architecture** (route → service → repository → SQLite) keeps business rules in one place.
- **Transactions** make multi-step writes, such as a wallet transfer, all-or-nothing.

---

## 4. Features

### 4.1 Expense claims
- Create a claim with amount, currency, merchant, category, spend date and description.
- Categories: Food, Travel, Lodging, Office, Software, Utilities, Training, Other.
- Currencies: INR, USD, EUR, AED, GBP (auto-converted to INR).
- Save as a **draft**, or **Save & submit** in one step.
- Per-claim limits by category:

  | Category | Limit per claim |
  |---|---|
  | Food | ₹5,000 |
  | Travel | ₹75,000 |
  | Lodging | ₹40,000 |
  | Office | ₹50,000 |
  | Software | ₹1,00,000 |
  | Utilities | ₹15,000 |
  | Training | ₹60,000 |
  | Other | No limit |

- Spend date can't be in the future or more than 90 days in the past. The merchant is required.
- Claim detail page with a full **history timeline** of status changes.
- Only drafts can be deleted. Reimbursed claims are locked.
- Search and filter by person, status, category, date range (inclusive) and free text, with cursor-based pagination.

### 4.2 Approvals
- Admins and owners can **approve, reject and reimburse** claims.
- **Nobody can approve or reject their own claim**, owners included.
- Rejection requires a note. Approval can include an optional note.
- **Bulk approve** several claims at once, with a per-claim result.
- A dashboard **approval queue** shows what is waiting.

### 4.3 Wallets
- Every member has a reimbursement wallet.
- Money **in**: reimbursements, petty-cash advances from admins, transfers from teammates.
- Money **out**: transfers to teammates and bank withdrawals.
- A full **ledger** with a running balance. Each balance change creates exactly one ledger entry.
- **Monthly statement**: opening balance, money in, money out, closing balance.
- Transfers are by teammate email, within the same team only, never to yourself, with an optional memo.
- **Bank accounts**: add an account (9 to 18 digit number, IFSC validated against a local RBI directory snapshot) and withdraw to it.
- Balances can never go negative.

### 4.4 Budgets
- Monthly limit per category, for the **whole team** or for **one person**.
- Spend is calculated from approved and reimbursed claims by spend date.
- Progress bars on the dashboard and budgets page.
- **Alerts at 80% and 100%**, sent at most once per threshold per budget per month, to admins, owners and the budget's person (for personal budgets).

### 4.5 Reports
- Monthly summary: total spend, claim count and pending approvals.
- Top categories, spend trend over time and per-member breakdown.
- Members see their own numbers. Admins and owners see the whole team.

### 4.6 Recurring expenses
- Define a monthly recurring expense. It creates a **draft** claim each month, which the owner reviews and submits.
- Exactly one run per calendar month, kept close to the original day of the month.
- **Catch-up**: if the job missed days, it creates one claim for each missed run date.
- Pause and resume a series.

### 4.7 Team management
- Invite people by email with a shareable invite link. Invites expire, and the link opens the `/join` page.
- Roles: **member**, **admin**, **owner**. Admins can invite members. Only owners can invite admins, change roles or remove members.
- A team always keeps at least one owner.
- Admins see each member's pending claims and wallet balance, view their ledger and advance petty cash.

### 4.8 Notifications and audit
- In-app notifications with an unread badge on the sidebar. Events: expense submitted, approved, rejected and reimbursed, wallet transfer, wallet top-up, budget alert and team invite.
- **Append-only audit log**, readable by owners only.

### 4.9 Operations
- `npm run recurring`: creates due recurring claims. It runs daily just after midnight.
- `npm run report`: finance's daily month-to-date report.
- Weekly SQLite backup (cron).
- `npm run seed`: resets and loads demo data (two teams, 8 users).
- A JSON API sits behind every page. Unit tests cover core, expenses and wallet/budgets.

---

## 5. User Flow

### 5.1 Roles at a glance

| Role | Can do |
|---|---|
| **Member** | Create, edit and submit own claims. See own wallet, ledger, budgets and reports. Transfer money. Withdraw to bank. |
| **Admin** | Everything a member can do, plus approve, reject and reimburse claims. Advance petty cash. Manage budgets. Invite members. See team-wide claims, reports and ledgers. |
| **Owner** | Everything an admin can do, plus change roles, remove members, invite admins and read the audit log. |

### 5.2 Getting started
```
Owner/Admin creates an invite  →  shares the link  →  invitee opens /join and accepts
        →  lands on the Dashboard of their team
```
(In the demo, the sidebar **Switch user** menu replaces login.)

### 5.3 Main flow: from expense to money in the bank

```
 MEMBER                              ADMIN / OWNER                      SYSTEM
 ──────                              ─────────────                      ──────
 1. Click "New expense"
 2. Fill the form (amount,
    currency, merchant,
    category, date, notes)
 3. Save draft  ─or─ Save & submit
        │
        ▼
 4. Policy checks pass?  ──no──▶ Errors shown, fix and retry
        │ yes
        ▼
 5. Status: SUBMITTED  ────────────────────────────▶  Admins notified
                                     6. Open the Approval Queue
                                        (or bulk-select claims)
                                     7. Review the claim detail
                                        ┌───────────┴───────────┐
                                     Approve                  Reject (note required)
                                        │                        │
                                        ▼                        ▼
                                     Status: APPROVED       Status: REJECTED
                                        │                        │
                                        │                        └──▶ Member is notified,
                                        │                             edits and resubmits (back to step 3)
                                        ▼
                                     8. Click "Reimburse"
                                        │
                                        ▼
                                     Status: REIMBURSED  ─────▶  Wallet credited + ledger entry,
                                                                  member notified, budgets recalculated
 9. See the credit in Wallet
10. Choose: keep it, send it to a
    teammate, or withdraw to bank
        │
        ▼
11. Withdraw: add bank account
    (IFSC validated) → enter amount
    → withdrawal started
    (arrives within about one working day)
```

### 5.4 Supporting flows

**Budgets**
1. An admin sets a monthly budget for a category (team or person).
2. As claims are approved, spend rises against the budget.
3. At 80% and again at 100%, an alert notifies the admins, owners and the budget's person.
4. The dashboard "Budgets to watch" card and the Budgets page show the status.

**Recurring expense**
1. Create a recurring series (for example a monthly software subscription).
2. The daily job creates a **draft** claim for each due month.
3. The owner reviews and submits it, and it then follows the main approval flow.
4. The series can be paused or resumed at any time.

**Petty cash advance**
1. An admin opens **Team** and clicks **Advance** on a member.
2. They enter an amount, and it is credited to that member's wallet with a ledger entry and a notification.

**Wallet transfer**
1. In **Wallet** → *Send to a teammate*, enter the teammate's email, an amount and an optional memo.
2. Both wallets are updated in one transaction, with a ledger entry on each side.

**Reports**
1. Open **Reports** and pick a month.
2. View the monthly total, top categories, trend and per-member breakdown. Members see only their own data.

### 5.5 Navigation map

```
Sidebar
├── Dashboard  → wallet balance, spend, approvals pending, budgets to watch,
│                approval queue (admin), my recent claims, notifications
├── Expenses   → list + filters + New expense → Expense detail (history, actions)
├── Wallet     → balance, statement, send, withdraw, ledger
├── Budgets    → monthly limits and progress
├── Reports    → summary, top categories, trend, members
├── Recurring  → recurring series (create, pause, resume)
├── Team       → members, roles, invites, advances, ledgers
└── Switch user (demo only)
```

---

## 6. Current limitations and roadmap

- **No real authentication.** The demo uses a `uid` cookie. A proper login system is planned.
- **Email notifications are simulated.** Only in-app notifications are live.
- **Single SQLite database.** This suits small teams and is easy to run, but would need migrating for larger scale.
- **No receipt or attachment upload** in the current claim form.
- **No live bank payout integration is evident in the code.** Withdrawals are recorded in the wallet ledger, and I did not find a payment gateway.
