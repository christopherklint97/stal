#!/usr/bin/env sh
set -e
mkdir -p /data/backups
bun /app/scripts/migrate.ts
exec bun /app/.output/server/index.mjs
