# Ledgerly business rules

This is the product specification.

## 1. Teams and roles

- Every user belongs to exactly one team.
- Roles, from least to most powerful: **member**, **admin**, **owner**.
- Admins can approve, reject and reimburse claims, advance petty cash, manage budgets and invite members.
- Only owners can change roles, remove members, invite admins and read the audit log.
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
- Budget rollover is off by default. Admins and owners can schedule it on or off for a budget; setting changes take effect at the start of the next team calendar month.
- When rollover is on, the prior month's unused base amount is added to the current base limit. Prior overspend subtracts from the current limit. The adjustment is bounded between minus one base amount and plus one base amount, and the effective limit cannot be below zero. A prior month's rollover is excluded from the next month's calculation, so unused rollover does not compound.
- The current schema stores one base amount per budget rather than monthly amount history. That stored amount is used as the base for both the current and prior month. If the effective limit is zero, the UI shows over-budget status once there is spending, and both threshold alerts fire on the first positive spend.
- Alerts fire when approved spend reaches 80% and 100% of the effective limit (base amount plus or minus rollover, when enabled).
- Each threshold alerts **at most once** per budget per month.
- Admins and owners, plus the person for a personal budget, are notified.

## 5. Recurring expenses

- A recurring expense creates a **draft** claim on each run date, which the owner reviews and submits.
- Every calendar month gets exactly one run, as close as possible to the day of the month of the first run.
- If the job didn't run for a while, it catches up by creating one claim for each missed run date.
- A paused series creates nothing until it's resumed.

## 6. Reports

- Reports count approved and reimbursed claims by **spend date**.
- "Top categories" lists the biggest categories first.
- Members see their own numbers. Admins and owners see the whole team.
