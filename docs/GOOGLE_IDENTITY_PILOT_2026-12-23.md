# Local Google identity pilot — 23 December 2026

## Outcome

The owner configured a separate development Google OAuth Web client for localhost, an external audience in Testing mode, and three approved test identities. No client secret was used by the diagnostic. No production portal or workbook permissions changed.

| Case | Observed result | Evidence |
| --- | --- | --- |
| Head Office test identity | PASS — Google identity validated and approved account matched | Owner-provided result screenshot |
| QA-001 test identity | PASS — Google identity validated and approved account matched | Owner-provided result screenshot |
| QA-002 test identity | PASS — Google identity validated and approved account matched | Owner-provided result screenshot |
| QA-001 test challenge with QA-002 Google identity | Rejected, as expected | Owner-provided result screenshot confirms rejection |

The temporary private Windows PowerShell localhost diagnostic used Google's development `tokeninfo` endpoint plus an expiring nonce and approved-email match. Three accounts passed; the deliberately wrong account was rejected. This is evidence of live Google sign-in and account matching in the diagnostic, not proof of full portal authentication, data isolation, invitation redemption against a persistent backend, or production readiness.

Separately, the isolated repository invitation and Google-compatible signature verification modules passed 12 automated tests using signed synthetic keys/identities. The live diagnostic did not exercise the repository's production-bound JOSE verifier; it used Google's development validation endpoint instead.

## Remaining gates

- Select a suitable trusted, affordable development backend and durable transaction-capable identity/invitation store. No paid services without approval.
- Wire Google Identity Services to server-side token validation using the supported JWT library, single-use nonce/CSRF handling, session lifecycle, live invitation redemption, role assignment and revocation.
- Verify unapproved identities, provenance of actor/role, duplicate redemption across instances, and owner-scoped record reads/writes with synthetic records.
- Publish an accurate privacy disclosure and security controls before real-user data processing; review Google OAuth/user-data policy.
- Connect only a private development ticket workbook via a least-privilege server-side identity, then verify handovers, audit and synchronisation. Do not share Head Office sheets directly with associates.
- Review Raydo's separate work before merging; preserve existing `main` and Google Drive fallback. No production merge or deployment.

Private email identities, OAuth credentials and result screenshots intentionally not committed.
