# Bank import changes

## 31 December 2026 — Daily Capitec ZIP preview
Head Office development bank upload accepts a daily ZIP containing one account_transaction_history_YYYY_MM_DD.csv file or the existing plain CSV. In-memory extraction validates the member name, size, CRC and twelve headers. Local comparison of 30 December archive with independent extraction matched, zero transaction rows. Six altered archives rejected. No bank files included in Git. Original native format previews only, so neither path stages payments. Before posting, validate populated statements, cross-format deduplication and private original archive retention. No spreadsheet change or production rollout.
