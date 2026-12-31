# Pilot launch changes

## 31 December 2026 — Private Google pilot launcher
Previous restart flags were ignored by both committed launchers. Both now select the exact Codespace HTTPS origin when DDD_DEV_PRIVATE_HTTPS=yes and DDD_DEV_HTTPS_ORIGIN matches the current forwarded origin. Local selector test passed. HTTP origin checks remain unchanged. Check port 5173 is private, recover existing database outside repo, preserve any uncommitted Codespace patch and verify real login. No production or workbook access change. Live verification pending.
