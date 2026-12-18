# Ledgerly business rules

This is the product specification.

## 1. Teams and roles

- Every user belongs to exactly one team.
- Roles, from least to most powerful: **member**, **admin**, **owner**.
- Admins can approve, reject and reimburse claims, advance petty cash, manage budgets and invite members.
- Only owners can change roles, remove members, invite admins and read the audit log.
- Only owners can open Employee Management: profiles, employee calendars, assigned subscriptions, and the employee finance assistant. Members and admins receive HTTP 403.
- Every signed-in member can use the Financial Assistant. Members receive answers about their own expenses, budgets, reimbursements and wallet. Admins and owners receive company budgets, department spend, employee expenses, subscriptions, cash flow and forecasts. Nobody receives another team's data.
- The Financial Assistant retrieves those permitted Ledgerly records first, then a local Ollama model writes the natural-language answer from the retrieved records only.
- A team must always have at least one owner.
- **Nobody can see or act on anything that belongs to another team.** That covers claims, wallets, ledgers, budgets and reports.

## 2. Expense claims

### 2.1 Lifecycle

```
draft ──submit──▶ submitted ──approve──▶ approved ──reimburse──▶ reimbursed
  ▲                   │                      │
  └──── edit ◀──── rejected ◀────reject──────┘
```

### 2.2 Who can see a claim

- **Members** see only their own claims.
- **Admins and owners** see every claim in their own team.

### 2.3 Editing

- Claims can be edited by the person who made them until they enter approval.
- Corrections after submission go through rejection and resubmission.
- Only drafts can be deleted.

### 2.4 Approving

- Only admins and owners can approve, reject or reimburse.
- Nobody can approve or reject their own claim, owners included.
- Rejecting requires a note explaining why.
- Bulk approve tells the admin what happened to each claim.

### 2.5 Submission policy

- Per-claim category limits are listed in `src/lib/expenses/policy.ts`.
- The spend date can't be in the future, or more than 90 days in the past.
- Foreign-currency claims are converted to INR at the rate in `data/fx-rates.json` when they are created or edited.

### 2.6 Searching

- Search supports filtering by person, status, category, date range and text.
- The date range is inclusive at both ends and refers to the spend date.

## 3. Wallets

- Every member has a reimbursement wallet. Money comes in from reimbursements, petty-cash advances from admins, and transfers from teammates. Money goes out through transfers and bank withdrawals.
- A wallet balance can never go negative.
- Every change to a balance writes exactly one ledger entry, and `balance_after` on the latest entry always equals the wallet balance.
- Amounts are exact to the paisa.
- You can't transfer to yourself.
- Transfers only go to members of your own team.
- Members can see their own ledger. Admins and owners can see the ledgers of members **of their own team only**.

## 4. Budgets

- A budget is a monthly limit for one category, either for the whole team or for one person.
- Spend counted against a budget is the total of approved and reimbursed claims whose spend date falls in that month, in the team's timezone (`TEAM_TIMEZONE`, default Asia/Kolkata).
- Alerts fire when approved spend reaches 80% and 100% of the budget.
- Each threshold alerts **at most once** per budget per month.
- Admins and owners, plus the person for a personal budget, are notified.

## 5. Recurring expenses

- A recurring expense creates a **draft** claim on each run date, which the owner reviews and submits.
- Every calendar month gets exactly one run, as close as possible to the day of the month of the first run.
- If the job didn't run for a while, it catches up by creating one claim for each missed run date.
- A paused series creates nothing until it's resumed.

## 6. Payment priority and follow-ups

- Pending payments are claims that are still `submitted` or `approved`.
- Each pending payment gets a priority score from days overdue after a 7-day window, payment age since submission, outstanding amount, and the number of previous follow-ups.
- Scores map to **High**, **Medium**, or **Low**. Admins and owners see the team queue. Members see only their own pending payments.
- A member can raise a follow-up on their own unresolved payment 7 days after submission. Further follow-ups are allowed every 7 days while it stays unresolved.
- A follow-up notifies the team's admins and owners. An admin or owner can respond with an update or explanation, which notifies the employee.
- Follow-ups, responses, status changes, and priority changes are stored in the payment request history. Priorities are recalculated when the payment is listed or when its status or follow-up count changes.

## 7. Reports

- Reports count approved and reimbursed claims by **spend date**.
- "Top categories" lists the biggest categories first.
- Members see their own numbers. Admins and owners see the whole team.
