# Operations implementation register

## 2026-12-28 — Google-first launch decision
Google is the primary sign-in provider. Microsoft is retained for later activation. Neither provider alone grants access; head office approves accounts. Explicit provider linking only, never email-based automatic linking. Preserve internal user IDs and existing record ownership. No production deployment or paid infrastructure commitment is authorised by this decision.

## Verified milestones
- Customer domain and tests: correction 21a2dc382d907b57792d8fa0cf09243ba6b38971; development and PR validation passed (runs 52297413940 and 52297423441).
- Provider-independent identity resolver: 66c7a9ed7a6cd3387bafcfa25858ecd04d3d1baa.
- Identity tests: a497b03d921ca58ad937e92d945425239c9b9520; development validation run 52300084787 succeeded.

## Next integration gate
Reuse the existing development-only SQLite invitation/session service rather than duplicate its registry. It already generates permanent UUIDs, binds Google subjects, hashes tokens, and checks account status on each session. Introduce a server-side adapter from authenticated session to internal Actor; map associate to SalesRep and head-office to Admin initially, with finer role assignment requiring separate implementation. Never accept roles or IDs from browser input. Keep Microsoft linking disabled until explicitly implemented and tested. Existing Microsoft-owned records require a reviewed migration mapping before switching production authentication.

## Outstanding
- Session-to-Actor adapter and tests; persistent registry integration with business API.
- Independent hosting/storage selection, cost and backup verification; SQLite prototype is not production hosting.
- Private HTTPS Google browser pilot; local configuration and uncommitted Codespaces changes remain unresolved.
- Customer persistence, lookup UI and opportunity linkage.
- End-to-end authorization, audit, recovery and deployment acceptance.
- Preserve main, live portal and Google Sheets fallback; no real customer data in development.
