# Die Ding Dokter | Portal handover · 31 December 2026
Reconstructed from available records. Selected passages from Continue Workbook Planning were recovered after unarchiving. This comparison is partial, not a complete transcript. Use operations-development and verify current head before resuming. Read [implementation](OPERATIONS_IMPLEMENTATION.md), [workbook alignment](WORKBOOK_PORTAL_ALIGNMENT.md), [purchasing](PURCHASING_CHANGELOG_2026-12-31.md), [transfers](TRANSFER_CHANGELOG.md) and [licensing](LICENSING_CHANGELOG.md). Preserve live site and independent Sheets fallback.

## Resume Google pilot
Willem confirmed an existing Google Cloud project and OAuth client. Reuse them. Client name, public ID and historic origins recovered below. Cloud project ID and current settings remain unverified. No secrets in records. Console unavailable at last attempt. Check localhost port 5173 against prototype/operations/run-customer-pilot.ts. Loopback access is local only. No invitations sent. Confirm associate choice before testing Head Office and one associate with fictional data. Check registration, account matching, suspension, shared customer edits with customer approval, protected finance and original commission ownership. Only Head Office can reassign or split commission.
GitHub run 52978630828 passed 43 automated and five browser tests. Real Google sign-in remains unverified.

## Open work
- Development workbooks use Africa/Johannesburg. Formal dashboard counts separated from legacy totals. Test populated figures and correct Head Office contact alignment and phone errors.
- Require customer payment allocated to each purchased item. Supplier payment timing deferred to Willem. Keep legacy full-payment controls. Test mixed invoice, multi-supplier purchasing, receiving, transfers and reconciliation end to end.
- Transfer ledger tested with fixtures. Connect role-based screens, notifications and workbook records. Add common dashboard and linked detail views progressively.
- Microsoft USD licence rates rounded upward at 05:00 SAST. Confirm supplier feed with Rhoda. Live scheduling pending.
- Reconcile 26 Google Tasks and Calendar blocks with verified progress. Update both registers and changelogs at milestones. Prepare marketing and associate meeting for 4 January. No production release confirmed.

## Decision history across Continue Workbook Planning and Portal Build Continued
31 December 2026. Compare dated decisions with the two registers linked above. An earlier milestone may describe a restriction subsequently relaxed or a feature that was only tested in isolation.

### 20–21 December | Workbooks to portal
Multiple specialist sheets became one guided associate workbook plus restricted Head Office records. Keep that independent fallback as the portal grows. Preserve the existing sales pipeline, reminders, quote approvals, team scorecards and exports. The new shared overview links into permission-filtered work areas. Do not lose promotions with unique product codes and expiry dates, service follow-ups, commission visibility and weekly reporting. Manual handoffs still leave synchronisation outstanding.

### 28 December | Sign-in
Microsoft dependency gave way to invited Google accounts. Original thread identifies DDD Portal Development Client and public web ID 147132068775-nbhvuala14cperphf8lv3c4q6enup9da.apps.googleusercontent.com. Localhost retained. Added https://improved-doodle-p7679qq9vgvv29wx7-5173.app.github.dev as a JavaScript origin. Redirect URIs unchanged. Historical configuration only.
Earlier session reported a 403 after origin rewriting, a patch and 29 passing checks. Restart then lacked DDD_DEV_AUTH_ENABLED, DDD_DEV_GOOGLE_CLIENT_ID and DDD_DEV_AUTH_DB. Current prototype/invitation-auth/dev-auth-http.mjs supports optional private Codespaces with strict origin checks. prototype/operations/run-customer-pilot.ts explicitly selects localhost and additionally requires DDD_DEV_CUSTOMER_PILOT. Recover the exact earlier launcher and compare its patch before trying to reproduce it. Verify the active origin, private database and identity flow. Do not weaken origin checks. Google Calendar sign-in is separate.

### 28–29 December | Commercial rules and ownership
The 15% standalone hardware/accessory commission on profit excluding delivery reserve supersedes the stale 10% entry. Distinguish commission from standard 25% accessory markup. Complete desktops follow laptop policy including 20% commission. SLA labour 60% technician and 40% company supersedes 25% discussion. Non-SLA labour 100% technician. No SLA hardware commission for technicians. Check monthly statements and 25th cutoff.
Earlier owner-only access expanded to authorised associates assisting across territories with customer records, quotes, orders and service tickets. Keep changes auditable, require customer notification and approval for customer detail changes and retain original commission ownership. Head Office alone authorises and executes transfers and splits. Test continuity independently from payout permissions.

### 29–30 December | From acceptance to procurement
Acceptance creates the basis for invoicing. It is not verified payment. Original daily Capitec CSV replaces Excel. Monthly PDF is an independent check, never a second posting feed. Preserve single-upload private archiving and deduplication across workbook and portal entry points.
Full-invoice clearance evolved into verified line allocation for purchasing review. Hardware and applicable delivery must be covered. Outstanding labour alone need not block eligible hardware. Unallocated credit cannot qualify. The legacy full-payment queue was intentionally retained. Mixed labour billing and concessions still need integrated testing.

### 31 December | Decisions refined in the continuation
Separate supplier-grouped drafts, stock confirmation, Head Office authorisation, printable documents and manual dispatch. Willem then proposed supplier payment before release and explicitly deferred that sequence for reconsideration. Keep customer payment rules in force.
Direct goods receiving developed into inter-office transfers. Associates may request between offices. Head Office approves and coordinates. Notify initiator and sender. Waybill or automatic unique handover number activates tracking. Actual departure and receipt control custody. Designated recipients confirm matching deliveries. Head Office resolves holds. Ledger tests do not prove screen integration.
Common dashboard delivery is incremental. Retain the planned service reports, weekly reporting, promotion validity and 4 January marketing preparations alongside the access pilot. Compare every later change against this history and track unresolved decisions separately from implementation defects.
