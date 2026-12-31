# Stock transfer changelog

## 2026-12-31 — Inter-office transfers, development checkpoint 1
Code 6d6772f956aa13cff59d35a0da55a8e7beb53f30 follows decision 5b3e8c38. Isolated SQLite ledger supports sales requests, Admin approval against one original custody row per transfer, reservation, split parcels and Admin activation with supplied courier waybill or immutable generated DDD-HO number. Activation leaves physical custody unchanged. Node 24 local synthetic test passed (one scenario with reduced fixture tables, including replay, access, duplicate, rollback and allocation checks). Full integration and CI unverified. No deployment or live data.
Pending authenticated API and UI, independent waybill checks, approval notifications, multi-row serial selection, departure and receipt evidence, exception handling, cancellation and reservation release, returns, reconciliation and end-to-end verification. Do not use for actual movements.
