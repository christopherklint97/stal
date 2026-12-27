# syntax=docker/dockerfile:1.29
FROM oven/bun:1.5 AS deps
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

FROM oven/bun:1.5-slim AS runtime
WORKDIR /app
# Loopback only: the container shares the host network (docker-compose.yml) so the tunnel's
# connections arrive from 127.0.0.1, the one peer whose CF-Connecting-IP header is trusted.
ENV NODE_ENV=production HOST=127.0.0.1 PORT=3290 DATA_DIR=/data DATABASE_URL=/data/stal.db
COPY --from=builder /app/.output ./.output
COPY --from=builder /app/drizzle ./drizzle
COPY --from=builder /app/scripts/migrate.ts /app/scripts/start.sh /app/scripts/user.ts ./scripts/
# scripts/user.ts (account admin) hashes passwords with the server's own code.
COPY --from=builder /app/src/server/password.ts ./src/server/password.ts
COPY --from=deps /app/node_modules/drizzle-orm ./node_modules/drizzle-orm
# The exercise library is seeded from the vendored dataset on start (src/server/exercise-seed.ts).
COPY --from=builder /app/vendor ./vendor
EXPOSE 3290
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD bun -e "fetch('http://127.0.0.1:3290/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["sh", "/app/scripts/start.sh"]
