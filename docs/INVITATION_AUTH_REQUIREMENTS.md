# Operations portal: invitation-only authentication

Approved requirements, 21 December 2026. Implementation pending.

- Preserve main branch, Microsoft implementation and existing Drive fallback. Use synthetic records only during development.
- Head office registers name, approved Google email, role, contact details and territories. No public self-registration. Bootstrap the first administrator through a restricted deployment procedure.
- Generate cryptographically random single-use invitation tokens; store only token hashes server-side. Default expiry 48 hours. Resending invalidates previous invitations. Support email delivery and copying a link for WhatsApp. Do not log raw tokens or expose them to third-party analytics.
- Verify Google identity token signature, issuer, audience, expiry and verified email server-side. Activation requires an exact approved email match and valid invitation. Bind account to Google subject identifier. Consume invitation atomically with activation; prevent replay and concurrent redemption.
- Account states: pending, invited, active, suspended, revoked. Invitation expiry is derived separately. Only authorised head-office administrators can register, invite, change roles, assign territories, suspend or revoke. Recheck active status and permissions on every protected request. Prevent removal of last administrator.
- Enforce ownership and field-level restrictions server-side. Never return supplier costs, margins, reserve balances or other associates' records to unauthorised users. Never store production records or secrets in public GitHub.
- Audit actor, timestamp, action, target and safe before/after details; exclude credentials and invitation tokens. Restrict audit access. Require account MFA as an operational policy; do not assume consumer Google sign-in proves MFA.
- Evaluate Google Apps Script/Sheets feasibility before production, including token verification, cross-origin transport, concurrency, quotas and recovery. No paid service activation without approval.

## Acceptance tests

Reject unregistered accounts, wrong-email redemption, expired/revoked/replayed invitations, concurrent double redemption, invalid Google tokens, suspended users, role escalation and cross-owner reads/writes. Verify resend invalidation, immediate access revocation, audit completeness, and no restricted fields in associate responses. Test first administrator bootstrap and last administrator protection. Use synthetic data only. Do not merge or deploy before review.
