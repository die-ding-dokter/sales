#!/usr/bin/env bash
# Confirm port 5173 is Private before starting. Synthetic records only.
set -eu
cd "$(dirname "$0")/.."
[[ "$(git branch --show-current)" == operations-development && "${CODESPACE_NAME:-}" == improved-doodle-p7679qq9vgvv29wx7 ]] || { echo 'STOP: Wrong development branch or Codespace'; exit 1; }
export DDD_DEV_AUTH_DB=/workspaces/.ddd-dev-20270102/auth.sqlite
[[ -f "$DDD_DEV_AUTH_DB" && -s "$DDD_DEV_AUTH_DB" && ! -L "$DDD_DEV_AUTH_DB" ]] || { echo 'STOP: Existing pilot database unavailable'; exit 1; }
export DDD_DEV_AUTH_ENABLED=yes DDD_DEV_CUSTOMER_PILOT=yes DDD_DEV_PRIVATE_HTTPS=yes
export DDD_DEV_GOOGLE_CLIENT_ID=147132068775-nbhvuala14cperphf8lv3c4q6enup9da.apps.googleusercontent.com
export DDD_DEV_HTTPS_ORIGIN="https://${CODESPACE_NAME}-5173.app.github.dev"
exec node --import tsx prototype/operations/run-customer-pilot.ts
