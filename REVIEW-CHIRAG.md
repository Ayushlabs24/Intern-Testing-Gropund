# Code Review: `pr/c-webhooks`

Compared with `upstream/main` after reading `docs/BUSINESS_RULES.md` and `docs/ARCHITECTURE.md`.

**Evidence note:** All four findings below are confirmed by source-code inspection. None was successfully reproduced at runtime. The attempted test run failed before executing tests; see **Testing and coverage**.

## Findings

### 1. Webhook URLs permit requests to internal services

- **Severity:** High
- **Location:** `src/lib/webhooks/service.ts:29-37` (validation), `src/lib/webhooks/service.ts:67` (request)
- **Root cause:** Validation accepts any parseable `http:` or `https:` URL. It does not reject loopback, private, link-local, or reserved addresses, and the fetch follows redirects.
- **Reproduction scenario:** An admin registers `http://127.0.0.1:3000/...`, a private-network URL, or a URL redirecting to one. Testing the hook or triggering an alert makes the server send a request to that destination.
- **Impact:** Server-side request forgery can expose or affect internal services reachable from the application server.
- **Suggested fix:** Reject loopback, private, link-local, and reserved IPv4 and IPv6 destinations after DNS resolution; prevent or revalidate redirects, and apply outbound network controls.

### 2. Webhook listing exposes signing secrets to team members

- **Severity:** High
- **Location:** `src/app/api/webhooks/route.ts:7-9`; `src/lib/webhooks/service.ts:24,49-50`
- **Root cause:** The GET route requires only membership. `listWebhooks` returns `SELECT *`, including `secret`; unlike create and delete, listing does not require `budget.manage`.
- **Reproduction scenario:** A regular member requests `GET /api/webhooks` using their `uid` cookie and receives the team's webhook secret in the response.
- **Impact:** A member can forge requests that receivers accept as authentic Ledgerly events.
- **Suggested fix:** Require `budget.manage` to list hooks and return an explicit projection that excludes `secret`. Reveal a secret only in the creation response.

### 3. Webhook delivery has no timeout and can stall approval requests

- **Severity:** Medium
- **Location:** `src/lib/webhooks/service.ts:67,81-89`; `src/lib/budgets/alerts.ts:47`
- **Root cause:** `fetch` has no timeout; delivery awaits endpoints sequentially. Budget alert evaluation awaits delivery, and claim approval awaits alert evaluation. The catch handles errors only after a request settles.
- **Reproduction scenario:** Configure a webhook endpoint that accepts a connection but never responds, then approve a claim that crosses a budget threshold. The approval is recorded, but the API request remains pending on delivery.
- **Impact:** The approval response can appear stuck; subsequent deliveries are also delayed. A retry may fail because the claim is already approved.
- **Suggested fix:** Add a bounded request timeout and move delivery to a background queue with bounded retries so approval does not wait on external servers.

### 4. HMAC does not sign the complete posted body

- **Severity:** Medium
- **Location:** `src/lib/webhooks/service.ts:66,72,74`
- **Root cause:** The signature covers `{ event, data }`, while the posted body also includes `sentAt`.
- **Reproduction scenario:** A receiver computes HMAC-SHA256 over the exact received JSON body using the shared secret. Its signature differs from `x-ledgerly-signature` because `sentAt` is included in the body but not the signed payload.
- **Impact:** Receivers using whole-body verification cannot validate events; the timestamp is not authenticated.
- **Suggested fix:** Build the complete payload first, including `sentAt`, and sign the exact serialized bytes sent. Document the verification format for receivers.

## Top three by severity

1. **SSRF (High):** A registered URL can make the server contact internal services outside the team's intended access.
2. **Secret exposure (High):** Any team member can obtain credentials used to forge trusted webhook events.
3. **Missing timeout (Medium):** An unresponsive external endpoint can leave a claim approval request pending after approval is recorded.

## Verdict: Request changes

The PR permits SSRF, exposes webhook signing secrets to ordinary team members, and can block approval responses on unbounded external requests. These security and reliability issues should be addressed before merge; the signature/body mismatch also needs correction for reliable receiver verification.

## What the author did well

Webhook creation, deletion, and test sending require the budget management permission, and webhook lookup for test/delete is scoped to the caller's team.

## Testing and coverage

The added tests cover basic URL syntax, create permission, and the signing helper in isolation. They do not cover internal-address or redirect rejection, secret visibility through the GET route, cross-team access, actual request body/signature agreement, timeouts, or delivery failures.

Attempted `npm test -- --test-name-pattern=webhooks`. **No tests ran successfully:** Node's test runner failed to spawn each test file with `spawn EPERM` before executing tests. Accordingly, findings are source-code-confirmed, not runtime-reproduced.
