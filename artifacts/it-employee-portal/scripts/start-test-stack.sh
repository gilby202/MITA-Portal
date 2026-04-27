#!/usr/bin/env bash
#
# Boots both the api-server and the IT employee portal so the Playwright
# visual regression suite can run end-to-end against a realistic stack
# without depending on the platform's path-based router.
#
# Used by `webServer.command` in `playwright.config.ts`. Designed to stay in
# the foreground until killed (Playwright sends SIGTERM when the run ends).
#
# Required env:
#   DATABASE_URL                  — Postgres connection string for api-server
#   VITE_CLERK_PUBLISHABLE_KEY    — Clerk public key for the portal SPA bundle
#
# Optional env:
#   API_SERVER_PORT (default 8080)
#   PORTAL_PORT     (default 21212)

set -euo pipefail

API_PORT="${API_SERVER_PORT:-8080}"
PORTAL_PORT_VAL="${PORTAL_PORT:-21212}"

if [[ -z "${DATABASE_URL:-}" ]]; then
  echo "[start-test-stack] DATABASE_URL is required" >&2
  exit 1
fi

if [[ -z "${VITE_CLERK_PUBLISHABLE_KEY:-}" ]]; then
  echo "[start-test-stack] VITE_CLERK_PUBLISHABLE_KEY is required" >&2
  exit 1
fi

# Ensure both child processes die when this wrapper exits — otherwise
# Playwright's SIGTERM kills only the bash shell and orphan node processes
# linger between CI runs.
api_pid=""
portal_pid=""
cleanup() {
  trap - EXIT INT TERM
  [[ -n "$api_pid"    ]] && kill "$api_pid"    2>/dev/null || true
  [[ -n "$portal_pid" ]] && kill "$portal_pid" 2>/dev/null || true
  wait 2>/dev/null || true
}
trap cleanup EXIT INT TERM

echo "[start-test-stack] booting api-server on :$API_PORT"
PORT="$API_PORT" pnpm --filter @workspace/api-server run dev &
api_pid=$!

echo "[start-test-stack] booting portal on :$PORTAL_PORT_VAL (proxying /api -> http://localhost:$API_PORT)"
PORT="$PORTAL_PORT_VAL" \
  BASE_PATH="/" \
  VITE_API_PROXY_TARGET="http://localhost:$API_PORT" \
  pnpm --filter @workspace/it-employee-portal run dev &
portal_pid=$!

# Block in the foreground until either child exits (then propagate failure).
wait -n "$api_pid" "$portal_pid"
exit_code=$?
echo "[start-test-stack] a child exited (code $exit_code); shutting down"
exit "$exit_code"
