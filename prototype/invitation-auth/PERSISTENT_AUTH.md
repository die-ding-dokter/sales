# Persistent development auth service

**Development only; no hosting/deployment configuration and no connection to existing Sheets or production portal.** The prior local Google diagnostic passed all three intended identity checks plus deliberate mismatch rejection. This is the next implementation stage: a server-side SQLite reference store and a loopback HTTP adapter, using the existing JOSE Google verifier. No client secret or real account data is in source.

## Test results

Use Node 22.13+ (SQLite is experimental in earlier Node 22 builds) or Node 24 and the existing repo dependencies:

```sh
npm ci
node --test prototype/invitation-auth/*.test.mjs
```

The combined automated suite now passes **27 tests on Node 24**: 12 earlier tests, 10 persistence/policy tests, 5 HTTP tests (including explicit frontend asset serving). A signed JOSE fixture token is tested separately from the simulated browser identity provider. A further Chromium browser smoke test also passed (see below). Two independent connections to one SQLite file are tested; this is **not** distributed multi-host concurrency certification.

## Local development (operator only)

Do not run this on Clarice or install anything there for this phase. Use a development machine with Node and a private database directory outside the repository. Set the real client ID and absolute private DB path via environment; never put test-account addresses or DB paths with private details into source. The server requires explicit DDD_DEV_AUTH_ENABLED=yes. Bootstrap is a **CLI command only**, never an HTTP endpoint:

```sh
# Use a private environment/configuration, not repository source.
# DDD_DEV_AUTH_ENABLED=yes
# DDD_DEV_GOOGLE_CLIENT_ID=<development OAuth client ID>
# DDD_DEV_AUTH_DB=<absolute path in private development directory>
# DDD_DEV_BOOTSTRAP_EMAIL=<approved administrator email>
# DDD_DEV_BOOTSTRAP_NAME=<administrator name>
node prototype/invitation-auth/run-dev-auth.mjs bootstrap
node prototype/invitation-auth/run-dev-auth.mjs
```

The first command outputs a one-time bootstrap invitation to the private operator terminal. Do not redirect to a log or paste into a public issue. The server listens only on loopback at port 5173. Open http://localhost:5173 on the development machine. Enter the private bootstrap invitation, then continue to Google sign-in with the matching approved account. The first activation binds the Google subject to the registered account; subsequent sign-ins need no invitation. A real Google sign-in through this new browser UI remains untested. The HTTP cookie is not marked Secure only because this local development listener is HTTP-only and loopback. No production credentials or real customer records may be stored here.

## Browser workflow (development checkpoint, 23 December 2026)

- The loopback service serves the standalone development UI, not the Microsoft production portal.
- Head Office registers an associate with an approved Gmail address and territory list. The browser UI only registers associates; creating additional Head Office administrators is not presented in this interface. The administrator-only backend retains its existing role support.
- Head Office creates a private, expiring, one-use invitation link. The link uses a URL fragment so the token is not part of the HTTP request, and the browser removes the fragment before loading Google Identity Services. Copy and deliver the link privately; there is no automatic email sender. A localhost URL is only usable on the development machine; do not send actual associates these links.
- The server independently checks identity, invitation, session and role. The client never chooses an authenticated role. A full page navigation after successful login unloads the external sign-in script before rendering private workspace data. Association, session and invitation controls are tested with synthetic identity fixtures.
- Head Office may replace invitations and suspend or revoke associates. There is no reinstatement interface yet. Access invalidation is enforced on the server; a previously opened screen clears on next validation or protected request. The audit is visible to Head Office only.
- The browser smoke test is opt-in because the default Node suite has no browser dependency. On a development machine only, install Playwright and Chromium in a disposable test environment, not on Clarice. Run:

```sh
# With Playwright and a compatible Chromium installed in the dev test environment:
DDD_TEST_CHROMIUM=/path/to/chromium node --test prototype/invitation-auth/auth-ui.browser-smoke.mjs
```

The smoke test passed in headless Chromium using a mocked GIS script and isolated test DB: bootstrap, registration, invitation creation, mismatched Google identity rejection, successful associate activation, re-used invitation rejection, admin API denial, session persistence on reload, logout, re-login, suspension and audit display. The actual Google popup, browser policies on Clarice, hosted HTTPS, real invitation delivery and live operational authentication are **not certified** by this test. Google Identity Services setup reference: https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid

## Endpoints

- GET /api/auth/config (client ID and development indicator)
- POST /api/auth/challenge (browser-bound short-lived nonce)
- POST /api/auth/login (verified ID token + nonce + invitation for first use; role derives from the database)
- GET /api/auth/session (active server-validated session)
- POST /api/auth/logout (server-side session invalidation)
- GET /api/admin/users, GET /api/admin/audit
- POST /api/admin/register, POST /api/admin/invite, POST /api/admin/status (administrator-only)

All POST requests require exact same-origin JSON. The loopback adapter rejects nonlocal requests and unexpected Host, and uses HttpOnly SameSite=Strict cookies. Challenges, invitation tokens and session credentials are hashed in the database, and sessions are rechecked against the active account. Invitations expire in 48 hours; login challenges 10 minutes; session idle timeout 30 minutes, absolute 2 hours. Gmail identities are compared exactly after case normalization and bound to Google subject on activation.

## Not yet production-ready

- Validate the new standalone UI with genuine test Google accounts in a suitable isolated environment. Integrate it with the actual operations portal only after verification; existing Microsoft front end is untouched.
- Implement reviewed production HTTPS adapter with Secure cookies, rate limiting/abuse controls, secure secrets, backup, encrypted storage, recovery, authoritative account management, role/territory updates and reinstatement, and suitable hosting. Chose SQLite for local transactional testing only; not a multi-host service or approval of a paid service.
- Review production invitation delivery and prevent raw tokens appearing in browser history, logs, email link tracking, clipboard history, referrers or analytics. Current private fragment link UI is local-only and manual; automated email delivery is not implemented.
- Write/read scope and field-level data projections still need actual ticket adapter, synthetic development records, and full integration acceptance tests. No access to production or grants to actual associates.
- Publish accurate privacy policy and enforce data handling obligations.
- Keep main and Google Drive fallback intact. Do not merge or deploy before review.
