#!/usr/bin/env bash
# Screenshots of the main screens, light and dark, at iPhone size (for design review).
#   ./scripts/shots.sh <out-dir>
# Each theme gets a fresh throwaway database and its own dev server on 127.0.0.1:3290.
# CHROMIUM=/path/to/chromium uses a system browser instead of Playwright's.
# THEMES="light" limits the run to one theme.
set -euo pipefail
cd "$(dirname "$0")/.."
OUT=${1:?usage: scripts/shots.sh <out-dir>}
PORT=3290
BASE=http://127.0.0.1:$PORT
mkdir -p "$OUT"
OUT=$(cd "$OUT" && pwd)

for theme in ${THEMES:-dark light}; do
	# The previous theme's server may still be letting go of the port.
	for _ in $(seq 1 30); do curl -s -m 1 -o /dev/null "$BASE/api/health" || break; sleep 1; done
	tmp=$(mktemp -d)
	DATABASE_URL="$tmp/shots.db" bun scripts/migrate.ts >/dev/null
	DATABASE_URL="$tmp/shots.db" DATA_DIR="$tmp" PUBLIC_URL=$BASE AUTH_TRANSPORT=tcp DEV_LOGIN=owner@example.com \
		setsid bun --bun vite dev --port $PORT --strictPort --host 127.0.0.1 >"$tmp/dev.log" 2>&1 &
	pid=$!
	trap 'kill -- -$pid 2>/dev/null || true' EXIT
	# Wait for Vite to report ready before the first request: a request that arrives while
	# the dev server is still starting can stall it for good.
	up=0
	for _ in $(seq 1 90); do
		grep -q "ready in" "$tmp/dev.log" && { up=1; break; }
		sleep 1
	done
	[ "$up" = 1 ] && { curl -sf -m 60 "$BASE/api/health" >/dev/null || up=0; }
	if [ "$up" != 1 ]; then
		echo "dev server did not start ($theme):" >&2
		tail -20 "$tmp/dev.log" >&2
		exit 1
	fi
	# The first page load compiles the app; warm it up so screenshots don't race it.
	curl -sf -m 120 "$BASE/" >/dev/null || true
	BASE=$BASE THEME=$theme OUT="$OUT" bun scripts/shots.ts
	kill -- -$pid 2>/dev/null || true
	wait $pid 2>/dev/null || true
	rm -rf "$tmp"
done
