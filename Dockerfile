# syntax=docker/dockerfile:1.7
FROM oven/bun:1.4 AS deps
WORKDIR /app
COPY package.json bun.lock ./
# Persistent BuildKit cache for Bun's global package cache: re-installs are near-instant.
RUN --mount=type=cache,target=/root/.bun/install/cache,sharing=locked \
    bun install --frozen-lockfile

FROM deps AS builder
COPY . .
ENV NODE_ENV=production
RUN --mount=type=cache,target=/app/node_modules/.vite,sharing=locked \
    bun run build

FROM oven/bun:1.4-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production PORT=3000 DATA_DIR=/data DATABASE_URL=/data/stal.db \
    AUTH_SOCKET_PATH=/run/stal/stal.sock
COPY --from=builder /app/.output ./.output
COPY --from=builder /app/drizzle ./drizzle
COPY --from=builder /app/scripts/migrate.ts /app/scripts/start.sh ./scripts/
COPY --from=deps /app/node_modules/drizzle-orm ./node_modules/drizzle-orm
# The exercise library is seeded from the vendored dataset on start (src/server/exercise-seed.ts).
COPY --from=builder /app/vendor ./vendor
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD bun -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["sh", "/app/scripts/start.sh"]
