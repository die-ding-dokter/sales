# Pilot launch changes

## 31 December 2026 — Private Google pilot launcher
Previous restart flags were ignored by both committed launchers. Both now select the exact Codespace HTTPS origin when DDD_DEV_PRIVATE_HTTPS=yes and DDD_DEV_HTTPS_ORIGIN matches the current forwarded origin. Local selector test passed. HTTP origin checks remain unchanged. Check port 5173 is private, recover existing database outside repo, preserve any uncommitted Codespace patch and verify real login. No production or workbook access change. Live verification pending.

## 2027-01-01 — Development verification at 6ece677

Customer, proposal and quote tests passed (10). Separate synthetic export check confirmed R6361 telephone acceptance by another associate with original ownership. Shared issued-quote revision remains unverified and no revision route was found. Payment allocation and formal quote suites passed (4 including overlapping integration coverage). Unallocated credit and unpaid separate freight hold purchasing. Development Sheets headers matched 69 quotation and 42 supplier draft, release and dispatch fields. No live writes or deployment. Pending workbook permissions and entry, partial backorder UI, private partial export, dispatch, receiving and bank reconciliation.

## 2027-01-01 — Shared revisions and mixed labour pilot

Development only, based on b201a60. Superseding an issued quote uses another proposal for the same assessment, cancels the previous decision link, preserves the initiator and requires fresh Head Office review. Check prior split terms during reissue. Accepted labour creates one tracked ticket per line. Work status is evaluated on read using a current assignment, full cleared order payment and required equipment evidence. Technician allocation is separate from the product pool. Regression coverage includes cross-associate revision, replay, SLA amounts, assignment permissions and removal of availability.

Pending browser acceptance, technician roster and notifications, completion and payout posting, labour-only pricing, partial payments, revision split carry-forward, invoice rendering, CSV and Sheets parity and permission tests. Existing exports alone do not convey labour breakdown. No production deployment.

46 automated tests passed. Type check passed.


## 2027-01-01 — Issued quotation numbering

Based on 1b824c8. New revisions retain the preceding base reference with sequential -R01, -R02 suffixes. Existing records remain unchanged. Each replacement needs fresh review and customer acceptance. Accepted orders remain locked. Isolated numbering check passed through R101. API regression assertion added, full suite and workbook parity pending. No production deployment.

## 2027-01-01 — Accepted quote replacement

Based on c3fa173. Explicit cancellation with reason, fresh linked number and new approvals. Receipts, supplier draft lines (including released orders) or tickets require Admin action. Preserve prior acceptance. Hold affected supplier batches and reconcile commitments manually. No automatic reversals. Development Quote Replacements sheets 729041 and 729042 guide review only. F6:F7 verified in both. Seven isolated SQLite linkage checks and syntax checks passed. Pending full type and integration tests, bank and mixed batch reconciliation, workbook protection, automation and browser tests. No production changes.

## 2027-01-01 — Replacement regression checks

Against f5c7fde. Paid order with labour tickets tested through explicit confirmation, associate refusal, Admin cancellation, replay rejection, old order and assignment blocks, fresh issue and acceptance, and unpaid replacement tickets. 24 local tests passed using available fixtures including the updated formal quote integration test. Not a full branch suite. Both development Quote Replacements tabs now have protected rows 1–5 and column F below. Still pending separate-account verification, workbook workflow enforcement, browser coverage, mixed supplier orders and financial reconciliation. No production change.

## 2027-01-01 — Mixed supplier cancellation review

Based on a336e43. Reproduced ORDER_CANCELLED blocking supplier preview. Keep the mixed batch held, show affected lines and dispatch date when recorded, and list historical receipts for cancelled orders in private preview. No automatic reversal or reallocation. Regression covers two orders, associate denial, retained receipt reference, other order access and blocked export. 24 available local tests passed, UI syntax checked. Pending browser and separate-account tests, settlement, batch resolution and restricted workbook automation. Workbook metadata did not independently confirm range protections. No production changes.

## 2027-01-01 — Development replacement register checks

Portal baseline 7e77fbe. Quote Replacements J6:J501 in Associate and M6:M501 in Head Office protected (717751841 and 2042260525). All 992 formula strings matched readback. Head Office N6:N501 records Approved or Declined. Temporary test sheet removed after checking eight synthetic Head Office cases with isolated reference ranges. No cross-workbook sync or enforcement. Separate associate account, settlement, browser and supplier resolution tests pending. Production unchanged.

## 2027-01-01 — External refund evidence

Based on 25bf587. Head Office records completed external refunds by cancelled receipt and unique outgoing transaction. No money movement, automated bank matching, transfer or supplier release. One outgoing transaction per entry. Development Head Office Cancellation Refunds 729047 uses manual entries and protected I2:J501 (1655346052), 500 formula pairs read back. Never sum repeated receipt balances. 24 local tests passed including associate denial, active order refusal, duplicate, excess, partial, full and restart. UI syntax checked. Pending browser, separate account, workbook sync, bank verification, corrections and settlement policy. No production change.

## 2027-01-01 — Refund bank comparison

Based on 80e9b63. Compare outgoing transaction reference and signed amount against staged bank rows on read. Reject known conflicts, flag later discrepancies, reserve refund keys against credit reuse. No automatic settlement. Development Cancellation Refunds K2:K501 protected 45821433 and 500 formula strings verified. Use stable bank references. Both development files unshared, separate account testing pending. 24 local tests passed including late mismatch. Browser, workbook data cases, account verification and transfer policy outstanding. No production changes.

## 2027-01-01 — Historical receipt matching and transfer review

Based on 5a1f3f9. Allow Head Office to match a late statement against an existing cancelled-order receipt only. Check tenant, bank key, date, amount and original order or invoice. No new receipt or credit posted. Private review flags invoice, bank, allocation, supplier, labour, refund and balance issues. No transfer authority inferred. Head Office Cancellation Refunds L2:L501 protected 222161282, 500 formulas verified by readback. 24 local tests passed, UI syntax checked. Pending transfer policy, workbook parity beyond refund holds, separate account and browser checks. No production changes.

## 2027-01-01 — Provisional transfer authorisation policy

Based on 2f150e4. Willem confirmed Head Office authorisation and recorded customer consent per transfer. Development API records actor, time, consent reference, original receipt, amount and linked replacement invoice. One approval per receipt for this pilot. No posting or funding. Revalidate holds and balances before any future posting. Head Office Credit Transfer Review 729048 has manual inputs and 500 protected formulas verified by readback. 24 local tests passed including invalid consent, role, invoice, amount, replay and unchanged paid balance. Pending revocation, posting, independent permission and browser checks. Production unchanged.

## 2027-01-01 — Development posting of approved credit

Based on 86d683e. Separate Admin confirmation rechecks consent record, amount, linked invoice and holds. A posting uses the original receipt once, reduces refund capacity and supplies replacement funding without creating another bank receipt. Re-cancellation blocked pending reversal support. One posting per receipt. 24 available local tests passed, including synthetic R100, denial, replay, refund block and restart. UI syntax checked. Development Head Office manual posting fields K:M and status N, transfer review J and refund balance I verified across 1500 formulas. Still pending browser, separate account, reversals, automated workbook sync and export reconciliation. Production untouched.

### 2027-01-02 | Development authentication | a380fa0
Private Codespace port 5173. Google button rendered after proxy validation fix. Node tests 28/28. Isolated Sheets roles 11/11. Fresh database outside Git. Pending Head Office activation, PTA invitation, real Google and Microsoft role checks and staging. Production unchanged.

### 2027-01-02 | Google activation on 01bc71d
Private Codespace only. Head Office Google activation showed Administrator and issued an associate invitation. After sign-out, PTA Google activation showed Associate with no admin controls, retained on refresh. No territory assigned. Authentication-only build. Sales and ticket integration, server-side role checks in the integrated build, Microsoft sign-in and staging remain pending. Sheets isolated tests remain separate. No production changes.

### 2027-01-02 | Customer pilot on a2cc140
Workflow suite 46/46 passed. Local pre-pilot database backup passed integrity check. Private 5173 pilot retained PTA role after reload. Fictional lookup returned no match. Still open: full sales flow, service tickets, integrated access enforcement, Microsoft, independent restore rehearsal and release approval. Production unchanged.
