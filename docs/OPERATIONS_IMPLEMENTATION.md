# Operations implementation register

## 2026-12-28 — Google-first launch decision
Google is the primary sign-in provider. Microsoft is retained for later activation. Neither provider alone grants access; head office approves accounts. Explicit provider linking only, never email-based automatic linking. Preserve internal user IDs and existing record ownership. No production deployment or paid infrastructure commitment is authorised by this decision.

## Verified milestones
- Customer domain and tests: correction 21a2dc382d907b57792d8fa0cf09243ba6b38971; development and PR validation passed (runs 52297413940 and 52297423441).
- Provider-independent identity resolver: 66c7a9ed7a6cd3387bafcfa25858ecd04d3d1baa.
- Identity tests: a497b03d921ca58ad937e92d945425239c9b9520; development validation run 52300084787 succeeded.

- Session-to-Actor adapter: 049b5cc59f6f518af0c9fdedff036328b5a30ece; tests a81207fbf10daf582a65ccf594b53879361242c5; development validation run 52300597364 succeeded.

## Next integration gate
Reuse the existing development-only SQLite invitation/session service rather than duplicate its registry. It already generates permanent UUIDs, binds Google subjects, hashes tokens, and checks account status on each session. Introduce a server-side adapter from authenticated session to internal Actor; map associate to SalesRep and head-office to Admin initially, with finer role assignment requiring separate implementation. Never accept roles or IDs from browser input. Keep Microsoft linking disabled until explicitly implemented and tested. Existing Microsoft-owned records require a reviewed migration mapping before switching production authentication.

## Outstanding
- Live Google browser pilot; connect selected customer IDs to opportunities, quotes and tickets.
- Independent hosting/storage selection, cost and backup verification; SQLite prototype is not production hosting.
- Private HTTPS Google browser pilot; local configuration and uncommitted Codespaces changes remain unresolved.
- Review customer deduplication and cross-associate handoff without exposing private customer records; confirm final customer code format.
- End-to-end authorization, audit, recovery and deployment acceptance.
- Preserve main, live portal and Google Sheets fallback; no real customer data in development.

## 2026-12-28 — Customer register integration
- Development-only customer API and launcher in `prototype/operations/`; optional route hook in the existing invitation HTTP adapter. Same persistent approved-user registry and permanent internal IDs. No changes to live Microsoft/Azure routes, Google Sheets or production configuration.
- Registration, owner-scoped name/contact/code search, head-office oversight, durable customer and audit records. The provisional customer code is DDD-C- plus 16 uppercase hexadecimal characters with a database uniqueness constraint. Associate cannot supply an owner, role, tenant or code; head office alone can view the customer audit. Search results are limited to 50 with an explicit more flag; audit is cursor-paged.
- `tests/customer-pilot.test.ts` exercises HTTP with actual persisted invitation/session service and fictional identity verifier: anonymous/forged/cross-origin denial, ownership, audit, restart, suspension and logout. Local execution with Node 24, Zod 4.1.0 and tsx 4.20.0 passed 12/12 tests (customer, session actor, customer HTTP pilot and existing HTTP regression tests). Full repository validation succeeded on commit 548db3683a15b86cd9d72003ede278571c163758 (run 52302330645).
- The isolated launcher is loopback only and explicitly opt-in (`DDD_DEV_AUTH_ENABLED=yes`, `DDD_DEV_CUSTOMER_PILOT=yes`, client ID and private absolute DB path; run via `node --import tsx prototype/operations/run-customer-pilot.ts`). It is a development API, not a production deployment nor a completed associate UI. Bootstrap stays the existing private operator workflow.
- Local Codespaces edits to the auth transport and startup remain unsynchronised. Reconcile and preserve those edits before pulling or running the private HTTPS browser pilot. Do not reset the existing checkout or replace its database. No real data, secrets or production workbook access.
- Remaining launch gates: live Google-account pilot, guided customer UI and opportunity linkage, catalogue/quote/order and repair workflows, independent hosting/storage and backups, complete access and data migration tests. Single-process SQLite pilot; production concurrency/revocation and retention policies remain to be verified.

## 2026-12-28 — Guided customer workspace
- The existing development sign-in UI now exposes the customer register to an authenticated account only when the customer API is enabled. Invitation-only mode remains available.
- Search by unique code, name, email or telephone; select an existing record or open the new-customer form after search. Validate name and contact method, show server-generated code, avoid automatic retries after an uncertain registration response. Duplicate prevention beyond guided search is still outstanding.
- All requests use the same-origin opaque session cookie and server-side visibility checks. Customer content is rendered as text, never HTML; sign-out/account changes clear results and selection, and late responses are discarded.
- Local verification: 12/12 customer/auth HTTP regression tests passed; Chromium browser smoke passed with fictional customers and real persisted fixture sessions, including register/search/select, cross-associate denial, Head Office lookup, reload, suspension and sign-out. Screenshot inspected. No live Google credentials were used.
- Selected customer is currently held in page memory only, without quotation or ticket linkage. Next gate: guided needs capture, product selection and quote creation linked to the persistent customer ID. No production deployment or changes to the workbook fallback.

## 2026-12-28 — Configurable authentication boundary
- Added `api/src/request-auth.ts` and tests. Google mode consumes the server-extracted opaque session cookie via the approved registry; Microsoft mode accepts only a verified Microsoft bearer token. No automatic provider fallback, mixed credentials, role injection or authentication when configuration is absent. The previous attempted file creation had not landed, as confirmed by repository lookup.
- Local verification: nine request-auth and session-actor tests passed. The new adapter is a tested building block, not yet wired into the live Azure Functions API or a production hosting environment; existing Google customer pilot and existing Microsoft authentication remain unchanged. The private HTTPS browser pilot remains outstanding.

## 2026-12-29 — Shared customer lookup policy
Approved associates may access and amend customer records across territories. Commission attribution remains protected; only head office may split or transfer it. Customer changes require retained audit evidence and customer confirmation. This change implements shared lookup only, retaining tenant isolation and head-office-only audit access. Amendment routes, notification and confirmation, duplicate prevention and central Sheets integration remain outstanding. No production deployment authorised.

## 2026-12-29 — Versioned customer amendments (development)
- Recovered the previously submitted customer amendment API patch against the verified shared-lookup baseline 26db23b9f25e6d05a44c6281ac744dc2240016b4 (validation run 52456845855 succeeded). API file Git blob: be65b1be3aa6b37645f829664346ef597870aa81.
- Any approved associate can amend a visible customer through the authenticated server API. Permanent ID, customer code, creation timestamp and original owner are preserved. The submitted record version must match; stale requests return 409. Backend field validation rejects ownership, commission and confirmation-status injection. No-op changes produce no new amendment.
- Each actual change updates the register, stores the before/after customer details and actor/time/version with confirmation status pending, and records the audit event in one SQLite transaction. Head-office-only audit access remains intact.
- Local checks: 18/18 targeted customer, identity, HTTP and session tests passed with synthetic identities, including changes by a different associate, immutable attribution, invalid/stale requests, rollback after an injected audit failure, restart persistence and suspended, signed-out and expired accounts. Full GitHub validation must be checked separately.
- Outstanding launch gates: build the customer amendment UI, secure customer confirmation and email delivery (including confirmation through the prior trusted contact when email changes), approval/rejection handling, duplicate checks and controlled central Sheets read/write integration. The pilot updates the local development record immediately and records confirmation as pending; no email is sent and no customer confirmation is yet accepted. Not production-ready. No real customer data, production configuration, live workbook or Microsoft sign-in changed.
