# Bug A-1: Unauthorized Expense Access

## 1. Bug description

Any signed-in user could read an expense claim that wasn't theirs by changing the id in `/expenses/<id>`:

- A **member** could open a **teammate's** claim.
- An **admin or owner** could open, and act on, claims belonging to **another team**.

The detail page is only a thin client of `GET /api/expenses/:id`, so the API had the same problem. Every other per-claim endpoint shared the same faulty check.

## 2. Steps to reproduce (before the fix)

Seed data (`npm run seed`). User ids come from `/api/session`. Acme claims are ids around 92 to 113, and Northwind claim 110 belongs to Vikram.

```bash
# Kabir Rao (uid 3, Acme member) reads Meera Nair's (uid 4) claim. Expected 404, got 200.
curl -b uid=3 http://localhost:3000/api/expenses/92

# Rohan Iyer (uid 6, Northwind owner) reads an Acme claim. Expected 404, got 200.
curl -b uid=6 http://localhost:3000/api/expenses/92

# ...and could approve, reject or reimburse it. Expected 404.
curl -X POST -b uid=6 http://localhost:3000/api/expenses/92/approve
```

## 3. Root cause

`loadVisible()` in `src/lib/expenses/service.ts` (the single gate used by every per-claim operation) had a wrongly grouped condition:

```ts
// before
if (!isOwn && !(sameTeam || can(member, 'expense.view_team'))) throw notFound('Expense');
```

It allowed the claim if the caller was the owner, **or** the claim was in the caller's team, **or** the caller had the admin-level `expense.view_team` permission. Both OR branches are wrong:

- `sameTeam` alone let any member of the team read every teammate's claim, including its `events` history. Business rule 2.2 says members see only their own.
- `can(member, 'expense.view_team')` alone ignored the team entirely, so admins and owners of any team passed for every team's claims. Business rule 1 says nobody can see anything in another team.

Because `loadVisible` is the only gate, every operation that goes through it inherited the flaw:

| Endpoint | Function | Effect of the bug |
|---|---|---|
| `GET /api/expenses/:id` | `getExpenseDetail` | Read claim and history |
| `POST /api/expenses/:id/approve` | `approveExpense` | Cross-team approval |
| `POST /api/expenses/:id/reject` | `rejectExpense` | Cross-team rejection |
| `POST /api/expenses/:id/reimburse` | `reimburseExpense` | Cross-team reimbursement (credits the claimant's wallet) |
| `POST /api/expenses/bulk-approve` | `bulkApprove` → `approveExpense` | Cross-team approval |
| `PATCH` / `DELETE` / `POST …/submit` | `loadOwn` → `loadVisible` | Leaked existence via 403 vs 404. No actual write, because `loadOwn` still requires the owner. |

The route handlers correctly call `requireMember()`, the `uid` cookie is resolved correctly in `src/lib/auth/session.ts`, and `expense.team_id` and `expense.user_id` are read correctly in `src/lib/expenses/repo.ts`. Only the check was wrong. `listExpenses` already scoped by team and, for members, by user, so it was not affected.

## 4. Files modified

| File | Change |
|---|---|
| `src/lib/expenses/service.ts` | One line fixed in `loadVisible()` |
| `tests/expense-access.test.ts` | New regression tests (new file) |
| `NOTES-KRISHNA.md` | This document (new file) |

No UI, CSS, schema, dependency, auth or other module changes. `package-lock.json` already showed as modified in the working tree before this work started. I did not touch it.

## 5. Fix

```ts
// after
if (!sameTeam || !(isOwn || can(member, 'expense.view_team'))) throw notFound('Expense');
```

A claim is visible only if it is in the caller's team **and** the caller either made it or is an admin or owner. Anything else gets the existing `notFound('Expense')`, which is HTTP 404 and looks identical to a nonexistent id. Because `loadVisible` is the shared gate, the fix covers the detail page, history, approve, reject, reimburse, bulk approve, and edit, submit and delete (via `loadOwn`).

Behaviour that is deliberately unchanged:

- Members can access their own claims.
- Same-team admins and owners can view, approve, reject and reimburse (subject to the existing rules).
- A same-team admin trying to edit a member's claim still gets 403 (`loadOwn`), as before. This is an existing business rule, not part of this bug.
- Approving, rejecting or reimbursing as a plain member still returns 403 (`requirePermission`).

## 6. Regression tests

`tests/expense-access.test.ts`, 18 tests. Each asserts the HTTP status on the thrown `HttpError`.

| Scenario | Expected |
|---|---|
| Member opens own claim | Allowed |
| Member opens teammate's claim | 404 |
| Member opens another team's claim | 404 |
| Admin opens member's claim, with history | Allowed |
| Owner opens member's claim | Allowed |
| Admin opens another team's claim | 404 |
| Other team's owner opens this team's claim | 404 |
| Nonexistent claim | 404 |
| Member edits, submits and deletes own claims | Allowed |
| Teammate edits, submits or deletes a claim | 404, claim unchanged |
| Other team's owner edits, submits or deletes a claim | 404, claim unchanged |
| Same-team admin edits a member's claim | 403 (existing rule) |
| Same-team admin approves and reimburses, owner approves, admin rejects with a note | Allowed |
| Member approves, rejects or reimburses | 403, status unchanged |
| Other team's owner approves, rejects or reimburses | 404, status unchanged |
| Other team's owner reimburses an approved claim | 404, status unchanged |
| Other team's owner bulk-approves | Claim stays `submitted` |

**Results**

- `npm test`: **56 pass, 0 fail**. That is the 38 existing tests plus the 18 new ones.
- `npm run typecheck`: clean.
- Run against the **original** code, the new file gave **8 failures, 10 passes**. The failures are the teammate and cross-team view, edit and approve scenarios, so the tests do catch the bug.
- Live check against the running dev server with the `uid` cookie:

  | Request | Status |
  |---|---|
  | Member reads own claim | 200 |
  | Member reads teammate's claim | 404 |
  | Member reads Northwind's claim | 404 |
  | Acme admin or owner reads a member's claim | 200 |
  | Acme admin reads Northwind claim | 404 |
  | Northwind owner reads Acme claim | 404 |
  | Northwind owner approves Acme claim | 404 |
  | Northwind owner reimburses Acme claim | 404 |
  | Member `DELETE`s teammate's claim | 404 |

## 7. Production impact

- **Confidentiality.** Any user could read claim details and approval history (merchant, amount, description, decision notes) of colleagues, and, for admins and owners, of other companies. Reads leave no application trace.
- **Integrity.** Admins and owners of one team could approve, reject or reimburse another team's claims. Reimbursement credits real wallet balance (`ledger_entries`) and so affects money. Members could not approve, reject or reimburse (`requirePermission` blocks them). No other write was possible, because `loadOwn` still required the claim's owner.
- After the fix, deployed clients see a 404 where they previously saw data. No client change is needed, because the UI already shows API errors.

## 8. Finding and repairing affected records

Reads can't be identified from the data. The server only logs `method path status` per request, without the user. Check request or access logs if you retain them, for 200 responses on `/api/expenses/<id>` where the caller isn't the owner.

**Cross-team writes** can be found, because every write records the actor. Run these against the production database. They are read-only.

```sql
-- Audit rows where the actor's team differs from the expense's team
SELECT a.id, a.actor_id, a.team_id AS actor_team, e.team_id AS expense_team, a.action, a.entity_id, a.created_at
FROM audit_log a JOIN expenses e ON e.id = a.entity_id
WHERE a.entity = 'expense' AND a.team_id <> e.team_id;

-- Status events by an actor from another team (uses current team membership)
SELECT ev.id, ev.expense_id, ev.actor_id, ev.to_status, ev.created_at
FROM expense_events ev
JOIN expenses e ON e.id = ev.expense_id
JOIN team_members m ON m.user_id = ev.actor_id
WHERE m.team_id <> e.team_id;

-- Reimbursements credited by someone outside the claim's team
SELECT l.id, l.user_id, l.amount_paise, l.created_by, l.created_at
FROM ledger_entries l
JOIN expenses e ON e.id = l.ref_id AND l.ref_type = 'expense'
JOIN team_members m ON m.user_id = l.created_by
WHERE l.kind = 'reimbursement' AND m.team_id <> e.team_id;
```

The second and third queries rely on current `team_members`, so a user who moved teams can produce false positives. The audit query uses the team recorded at the time.

**Local data.** These three queries returned **no rows** against the local development database (`data/app.db`). I have no evidence about any production data, so I'm not claiming that any was affected.

**Repair, if rows are found.** Confirm with the affected teams first. For wrongly approved or rejected claims, set the status back and record a correcting event. For wrongly reimbursed claims, post a compensating `adjustment` ledger entry through the wallet service, so each balance change still has one ledger entry and `balance_after` stays correct. Do not edit rows by hand.

## 9. Related issues noticed but not fixed (out of scope for A-1)

- `bulkApprove` uses `ids.forEach(async …)`. The result is returned before the approvals finish, so `approved` and `failed` in the response are not reliable. Authorization still applies per claim.
- `reimburseExpense` has no self-reimbursement guard, unlike approve and reject. That's a business-rule question, not an access-control one.
