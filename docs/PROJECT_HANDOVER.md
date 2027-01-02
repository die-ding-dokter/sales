# Die Ding Dokter | Portal handover · 31 December 2026
Reconstructed from available records. Selected passages from Continue Workbook Planning were recovered after unarchiving. This comparison is partial, not a complete transcript. Use operations-development and verify current head before resuming. Read [implementation](OPERATIONS_IMPLEMENTATION.md), [workbook alignment](WORKBOOK_PORTAL_ALIGNMENT.md), [purchasing](PURCHASING_CHANGELOG_2026-12-31.md), [transfers](TRANSFER_CHANGELOG.md) and [licensing](LICENSING_CHANGELOG.md). Preserve live site and independent Sheets fallback.

## Resume Google pilot
Willem confirmed an existing Google Cloud project and OAuth client. Reuse them. Client name, public ID and historic origins recovered below. Cloud project ID and current settings remain unverified. No secrets in records. Console unavailable at last attempt. Check localhost port 5173 against prototype/operations/run-customer-pilot.ts. Loopback access is local only. No invitations sent. Confirm associate choice before testing Head Office and one associate with fictional data. Check registration, account matching, suspension, shared customer edits with customer approval, protected finance and original commission ownership. Only Head Office can reassign or split commission.
GitHub run 52978630828 passed 43 automated and five browser tests. Real Google sign-in remains unverified.

## Open work
- Development workbooks use Africa/Johannesburg. Formal dashboard counts separated from legacy totals. Test populated figures and correct Head Office contact alignment and phone errors.
- Require customer payment allocated to each purchased item. Submit first and release for payment after quote and full availability. Keep legacy full-payment controls. Test mixed invoice, multi-supplier purchasing, receiving, transfers and reconciliation end to end.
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

## Carry-forward register | 31 December 2026
Reconciliation of selected Continue Workbook Planning passages with Portal Build Continued and the linked registers. Open means completion evidence is still needed. Only explicit postponements are treated as deferred. Review this list before closing a calendar task. Record the evidence, date and remaining exceptions when a status changes.

### Initial release priorities from 28 December
- Access and onboarding | Real Google pilot pending. Preserve the recovered client. Check account suspension, role visibility and cross-associate continuity using separate accounts. Keep private supplier, cost and payout data restricted.
- Data integrity and recovery | Demonstrate backup and restore in isolation, then compare customer, quote, order and audit references. A successful restart alone does not establish recoverability.
- Customer to order | Test an amendment through actual email delivery, customer approval and retained history. Validate duplicate prevention and continuity across staff. Confirm the manual fallback and reconcile overlapping edits before relying on two-way synchronisation.
- Basic service tickets | Earlier worksheet billing checks do not close the guided workflow. Demonstrate intake, assignment, authorisation, follow-up and closure with evidence. Track technician access and payouts separately.

### Unfinished work requiring evidence or prioritisation
- Banking (29 December) | Original twelve-column Capitec CSV header recognised. Verify populated rows including signs, dates, balances and fees before posting. Test duplicate imports across both entry points, one private archive, monthly PDF reconciliation, refunds, reversals and allocation corrections. Retain original evidence. No assumption of automatic posting.
- Reserve (28 December) | R150 pooled delivery reserve stays outside commissionable profit even if supplier delivery is included. Verify actual contributions, courier deductions and balance reconciliation separately from pricing tests.
- Labour and commissions | Validate labour concessions, mixed invoices, technician payments, commission splits, monthly statements and 25th cutoff. Preserve settled rates. Test diagnostic, post-repair and insurance reports separately.
- Sales continuity | Verify promotion codes and expiry, follow-up reminders, weekly responses, missing submissions, targets and dashboard counts with populated records. Keep head-office-only data out of the single associate workflow.
- Procurement and transfers | Verify supplier stock and price refresh, multi-supplier bundles, reserve reconciliation, partial deliveries, returns and exceptions. Check actual portal notices and recipient-specific workbook fallback. Fixture tests alone do not establish operational delivery.

### Decisions, deferrals and resolved checkpoints
- Resolved | See confirmed PO submission and payment sequence below.
- Explicitly deferred | Cosmetic document branding until stable operation. Retain approved letterhead and original logo. Advanced automation follows core launch functions. Do not silently defer core permissions or recovery.
- Later evidence | The 30 December pending PO authorisation checkpoint was recovered and validated on 31 December. See the implementation register's PO recovery section. Do not rebuild it or treat that validation as supplier-payment approval.
- Follow-up | Track Rhoda's rate feed separately from tested rounding logic. Confirm remaining licensing, service and finance priorities before declaring launch readiness.

Coverage remains partial. Unretrieved conversation passages, items without later evidence and unverified calendar completion must not be inferred complete.

## 31 December 2026 — Confirmed PO submission and payment sequence
Supersedes the earlier parked supplier-payment decision and any suggestion that payment precedes submission. Only verified, fully paid customer lines may enter the PO. Head Office submits the PO first. Record the supplier quote and availability separately, including a separate stock email when supplied. Link both to the same PO. Keep payment on hold until the quote is recorded and every ordered line is available in full. Then Head Office may release the PO for payment. Notify Willem with the supplier, PO, amount due and copyable supplier quotation or invoice number as payment reference. Retain proof of actual payment separately. Release for payment does not initiate a bank transfer.
Development change pending. Existing supplier confirmation before PO authorisation is not this sequence. Test missing quote, partial or missing availability, mismatched references, duplicate reminders, and full availability before rollout. No live action.

## 31 December 2026 — Item-level supplier review supersedes whole-order availability
Only fully paid, verified customer lines qualify. Head Office records submission evidence, then checks supplier quotation, SKU, catalogue unit price, availability and approved quantity. Unavailable units remain linked to the draft and original order. Approved quantities plus confirmed freight for this payment produce an in-panel payment reminder with a copyable supplier quote or invoice number. Record actual payment separately with unique bank evidence. No automatic transfer, email or supplier submission.
Development only. New supplier-check route and panel alongside the existing full-order path. Local synthetic calculator test passed for six of ten then four, duplicate lines, price mismatch, missing checks and payment holds. Pending browser acceptance of the new path, private workbook export, matching partial batches to dispatch and receiving, corrections, and independent bank reconciliation. No live release. Do not use the legacy path for partial quantities.

## 31 December — Daily bank preview verification
Commit f2a4bfda42c578b03586748720995be88d9fda17, GitHub run 53020913935 passed 45 automated and 5 browser tests. Local repeated fictional ZIP and CSV previews agreed. Native import returns staged:false before ledger writes. Park only native posting and duplicate prevention pending verified populated Capitec mapping (stable transaction identifier, dates, signs, fees, balance) and posting implementation. Before enabling, prove one ledger entry across CSV, ZIP, repeated batches and both entry points. Google login is a separate workstream. Resume the existing Google pilot.

## 31 December 2026 — Private Google pilot launcher
Previous restart flags were ignored by both committed launchers. Both now select the exact Codespace HTTPS origin when DDD_DEV_PRIVATE_HTTPS=yes and DDD_DEV_HTTPS_ORIGIN matches the current forwarded origin. Local selector test passed. HTTP origin checks remain unchanged. Check port 5173 is private, recover existing database outside repo, preserve any uncommitted Codespace patch and verify real login. No production or workbook access change. Live verification pending.

## 31 December 2026 — Open roadmap items for Willem
- [ ] Set up a restricted staging site based on operations-development. Proposed sales-dev repository and dev.diedingdokter.co.za address. Verify private access, independent backend, test database and costs before publishing. Use fictional records. Leave www and sales production unchanged.
- [ ] Prepare the portal as a reusable product for other businesses. Retain a common maintained core and make branding, document templates, permissions, workflows, pricing and integrations configurable per customer. Use staging to demonstrate a second fictional business. Verify separation of data, credentials and backups, and test upgrades without losing custom settings. Decide hosting and commercial terms later.
Willem requested tracking only. Neither deployment nor commercial launch is approved by this entry. Review configuration boundaries as features are built.

### 2027-01-02 | Development authentication | a380fa0
Private Codespace port 5173. Google button rendered after proxy validation fix. Node tests 28/28. Isolated Sheets roles 11/11. Fresh database outside Git. Pending Head Office activation, PTA invitation, real Google and Microsoft role checks and staging. Production unchanged.

### 2027-01-02 | Google activation on 01bc71d
Private Codespace only. Head Office Google activation showed Administrator and issued an associate invitation. After sign-out, PTA Google activation showed Associate with no admin controls, retained on refresh. No territory assigned. Authentication-only build. Sales and ticket integration, server-side role checks in the integrated build, Microsoft sign-in and staging remain pending. Sheets isolated tests remain separate. No production changes.

### 2027-01-02 | Customer pilot on a2cc140
Workflow suite 46/46 passed. Local pre-pilot database backup passed integrity check. Private 5173 pilot retained PTA role after reload. Fictional lookup returned no match. Still open: full sales flow, service tickets, integrated access enforcement, Microsoft, independent restore rehearsal and release approval. Production unchanged.
