# Ledgerly

Team expense claims, approvals, reimbursement wallets, budgets and reports, for small Indian companies.

**Stack:** Next.js 15 (App Router) · React 19 · TypeScript · SQLite (`better-sqlite3`)

## Getting started

Requires **Node.js 20 or newer**.

```bash
npm install
cp .env.example .env.local
npm run seed        # creates data/app.db with two demo teams
npm run dev         # http://localhost:3000
```

Use the **Switch user** menu at the bottom of the sidebar to act as different people:

| User | Team | Role |
|---|---|---|
| Aarav Mehta | Acme Studio | owner |
| Diya Sharma | Acme Studio | admin |
| Kabir Rao, Meera Nair, Arjun Das | Acme Studio | member |
| Rohan Iyer | Northwind Labs | owner |
| Sana Khan | Northwind Labs | admin |
| Vikram Joshi | Northwind Labs | member |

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
