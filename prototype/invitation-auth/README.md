# Invitation-only access: isolated development pilot

**Status:** development-only, fictional records; not an HTTP endpoint, not a live Google authentication integration, and not connected to either workbook. Do not deploy or use for real customers. The existing portal and production permissions remain unchanged.

## Run locally

From this directory with Node.js 22+:

```sh
node --test invitation-auth.test.mjs
```

The tests inject a fictional verified-identity adapter. They test invitation expiry, resend/replay invalidation, wrong or unverified identity, nonce rejection, atomic redemption within one process, subject binding, role restrictions, associate record projection, immediate suspension/revocation, last-admin protection and token-free audit logs. They do NOT verify a live Google token or database concurrency across server instances.

## Next integration gates

1. Use Google Identity Services (GIS) with a Web OAuth client ID restricted to approved development origins. Real Gmail identities are private configuration, not committed to the public repository. Google identity verification must occur in a trusted server adapter using a supported library, pinned client audience, Google issuer, signature and expiry, verified email, and nonce/CSRF controls. Bind activation to the immutable Google `sub` claim. No role is accepted from the browser or Google claims. See https://developers.google.com/identity/gsi/web/guides/verify-google-id-token and the approved requirements in `docs/INVITATION_AUTH_REQUIREMENTS.md`.
2. Replace this in-memory reference store with a durable transaction-capable store and implement restricted bootstrap, single-use token delivery, admin changes, session lifecycle and immediate revocation. The live transport must have secure origin/HTTPS and rate limits; no secrets or tokens in logs, browser storage or public source. Keep invitation links away from analytics and third-party requests. Review cross-instance atomic token redemption and uniqueness constraints before deployment. Production deployment remains gated on selecting and verifying an affordable backend.
3. Implement a development-only Google Sheets ticket adapter with least-privilege server credentials; do not grant associates direct access to the Head Office workbook. Derive ownership server-side; validate fields and version; perform idempotent handovers and safe audit logging.
4. With owner's approval, configure the three private Gmail test identities and test real sign-in, session revocation, owner-scoped reads AND writes, field-level projections, and synchronisation. Test role changes, invitation delivery and persistence/recovery. Do not use real customer data or deploy production until reviewed. Preserve the original Google Drive fallback and `main` until explicit migration approval.

This pilot is intentionally separate from the Microsoft/Azure-dependent main application and is not imported by production code. The pilot is not a replacement for production authentication. The currently mocked identity verifier and synchronous memory operations cannot be used as production security controls.
