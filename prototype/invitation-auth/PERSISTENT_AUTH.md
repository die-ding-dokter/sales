# Persistent development auth service

**Development only; no hosting/deployment configuration and no connection to existing Sheets or production portal.** The prior local Google diagnostic passed all three intended identity checks plus deliberate mismatch rejection. This is the next implementation stage: a server-side SQLite reference store and a loopback HTTP adapter, using the existing JOSE Google verifier. No client secret or real account data is in source.

## Test results

Use Node 22.13+ (SQLite is experimental in earlier Node 22 builds) or Node 24 and the existing repo dependencies:

```sh
npm ci
node --test prototype/invitation-auth/*.test.mjs
```

Fourteen new tests passed on Node 24: 10 persistence/policy tests and 4 real HTTP transport tests with synthetic identities, including one signed JOSE fixture token test. The 12 previous isolated tests remain separate. Two independent connections to one SQLite file are tested; this is **not** distributed multi-host concurrency certification.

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

The first command outputs a one-time bootstrap invitation to the private operator terminal. Do not redirect to a log or paste into a public issue. The server listens only on loopback at port 5173; no browser UI yet. A genuine login still needs browser integration with Google Identity Services, a server-created nonce, cookie-bound challenge, private invitation and real account test. The HTTP cookie is not marked Secure only because this local development listener is HTTP-only and loopback. No production credentials or real customer records may be stored here.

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

- Wire the development browser login, admin invitation delivery and real test accounts. Existing Microsoft front end is untouched.
- Implement reviewed production HTTPS adapter with Secure cookies, rate limiting/abuse controls, secure secrets, backup, encrypted storage, recovery, authoritative account management, role/territory updates and reinstatement, and suitable hosting. Chose SQLite for local transactional testing only; not a multi-host service or approval of a paid service.
- In production, an invitation link must avoid exposing raw tokens in request logs, referrers or third-party analytics. Current operator-only invitation token is returned once and requires manual private delivery; link UI/email delivery not implemented.
- Write/read scope and field-level data projections still need actual ticket adapter, synthetic development records, and full integration acceptance tests. No access to production or grants to actual associates.
- Publish accurate privacy policy and enforce data handling obligations.
- Keep main and Google Drive fallback intact. Do not merge or deploy before review.
