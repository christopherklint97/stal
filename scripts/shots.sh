#!/usr/bin/env bash
# Screenshots of the main screens, light and dark, at iPhone size (for design review).
#   ./scripts/shots.sh <out-dir>
# Each theme gets a fresh throwaway database and its own dev server on 127.0.0.1:3290.
# CHROMIUM=/path/to/chromium uses a system browser instead of Playwright's.
set -euo pipefail
cd "$(dirname "$0")/.."
OUT=${1:?usage: scripts/shots.sh <out-dir>}
PORT=3290
BASE=http://127.0.0.1:$PORT
mkdir -p "$OUT"
OUT=$(cd "$OUT" && pwd)

for theme in dark light; do
	tmp=$(mktemp -d)
	DATABASE_URL="$tmp/shots.db" bun scripts/migrate.ts >/dev/null
	DATABASE_URL="$tmp/shots.db" DATA_DIR="$tmp" PUBLIC_URL=$BASE AUTH_TRANSPORT=tcp DEV_LOGIN=owner@example.com \
		setsid bun --bun vite dev --port $PORT --host 127.0.0.1 >"$tmp/dev.log" 2>&1 &
	pid=$!
	trap 'kill -- -$pid 2>/dev/null || true' EXIT
	for _ in $(seq 1 60); do curl -sf "$BASE/api/health" >/dev/null && break; sleep 1; done
	# The first page load compiles the app; warm it up so screenshots don't race it.
	curl -sf "$BASE/" >/dev/null || true
	BASE=$BASE THEME=$theme OUT="$OUT" bun scripts/shots.ts
	kill -- -$pid 2>/dev/null || true
	wait $pid 2>/dev/null || true
	rm -rf "$tmp"
done
