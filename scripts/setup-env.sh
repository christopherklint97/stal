#!/usr/bin/env bash
# Create or update .env.production (mode 600) without printing secrets: asks for the public URL
# and owner login, and generates the VAPID key pair for web push if there is none yet.
#
#   ./scripts/setup-env.sh
set -euo pipefail
cd "$(dirname "$0")/.."
ENV_FILE=.env.production

umask 077
[ -f "$ENV_FILE" ] || touch "$ENV_FILE"
chmod 600 "$ENV_FILE"

current() { grep -E "^$1=" "$ENV_FILE" | tail -1 | cut -d= -f2- || true; }

# Replace or append KEY=value via a temp file (the value goes through the environment, not argv).
store() {
	local tmp
	tmp=$(mktemp "$ENV_FILE.XXXXXX")
	KEY="$1" VALUE="$2" awk '
		BEGIN { k = ENVIRON["KEY"]; v = ENVIRON["VALUE"]; done = 0 }
		index($0, k "=") == 1 { if (!done) print k "=" v; done = 1; next }
		{ print }
		END { if (!done) print k "=" v }
	' "$ENV_FILE" >"$tmp"
	chmod 600 "$tmp"
	mv "$tmp" "$ENV_FILE"
}

ask() {
	local key=$1 prompt=$2 have value
	have=$(current "$key")
	printf '%s [%s]: ' "$prompt" "${have:-not set}"
	IFS= read -r value
	value=${value//$'\r'/}
	[ -n "$value" ] && store "$key" "$value"
	return 0
}

ask PUBLIC_URL "Public URL (Tailscale Serve, https://...)"
ask OWNER_LOGIN "Owner tailnet login"
[ -n "$(current AUTH_TRANSPORT)" ] || store AUTH_TRANSPORT socket

if [ -z "$(current VAPID_PRIVATE_KEY)" ]; then
	# Captured into variables and written with store(): never printed, never in argv.
	keys=$(bun -e 'const { publicKey, privateKey } = require("web-push").generateVAPIDKeys(); console.log(publicKey + " " + privateKey);')
	store VAPID_PUBLIC_KEY "${keys%% *}"
	store VAPID_PRIVATE_KEY "${keys#* }"
	unset keys
	echo "VAPID keys generated."
fi
[ -n "$(current VAPID_SUBJECT)" ] || ask VAPID_SUBJECT "Push contact (mailto:...)"

chmod 600 "$ENV_FILE"
echo "$ENV_FILE is ready (mode $(stat -c %a "$ENV_FILE"))."
