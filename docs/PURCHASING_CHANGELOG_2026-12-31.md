# Purchasing decisions

## 2026-12-31 — Supplier payment before PO release
Willem confirmed two separate controls. Only customer order lines marked fully paid through verified allocation may enter a supplier PO draft. Keep reconciliation and applicable delivery checks. Head Office may release a PO only once Die Ding Dokter has paid the supplier. Approval, supplier stock confirmation and freight funding alone are insufficient. Open blocker: link supplier payment evidence, amount, date and reference to the correct supplier and draft, check coverage before release and prevent payment reuse. Test unpaid, partial, wrong supplier, replay, and paid cases. Existing development release does not enforce this independently. No live release authorised.
Associate development dashboard now separates formal sales from legacy history. Legacy purchase queue and draft labelled for restricted use. Full transaction verification pending.
