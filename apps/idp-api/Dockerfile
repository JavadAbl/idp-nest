# Build context is the REPO ROOT (the workspace root owns the lockfile):
#   docker build -f apps/idp-api/Dockerfile .
# ---------- Build stage ----------
FROM node:24-alpine AS builder

WORKDIR /app

COPY package.json package-lock.json .npmrc ./
# Every workspace manifest must exist before `npm ci` so the install matches
# the lockfile — including workspaces this image does not build. The list has
# to track the root workspaces (`apps/*`, `libs/*`): a missing manifest or a
# stale path fails `npm ci` with a lockfile mismatch.
COPY apps/idp-api/package.json ./apps/idp-api/package.json
COPY apps/admin-web/package.json ./apps/admin-web/package.json
COPY apps/hr-portal-next/package.json ./apps/hr-portal-next/package.json
COPY apps/sales-portal/package.json ./apps/sales-portal/package.json
# allowScripts is honored by npm when copying the package.json,
# so native deps (better-sqlite3, prisma engines) build correctly
RUN npm ci

COPY . .

# Generate the Prisma client into apps/idp-api/src/common/infrastructure/database/generated/prisma
RUN npm run prisma:generate --workspace @idp/idp-api

RUN npm run build --workspace @idp/idp-api

# Prune dev dependencies for the runtime image.
# Keep prisma (devDependency) — the entrypoint runs `prisma db push` at startup.
RUN npm prune --omit=dev && npm install -O prisma@$(node -p "require('./package-lock.json').packages['node_modules/prisma'].version")

# ---------- Runtime stage ----------
FROM node:24-alpine

# The app runs from its workspace directory; Node walks up to /app/node_modules.
WORKDIR /app/apps/idp-api

ENV NODE_ENV=production

# dumb-init gives proper signal handling / zombie reaping
RUN apk add --no-cache dumb-init

COPY --from=builder --chown=node:node /app/node_modules /app/node_modules
COPY --from=builder --chown=node:node /app/apps/idp-api/dist ./dist
COPY --from=builder --chown=node:node /app/apps/idp-api/prisma ./prisma
COPY --from=builder --chown=node:node /app/apps/idp-api/prisma.config.ts ./prisma.config.ts
COPY --from=builder --chown=node:node /app/apps/idp-api/package.json ./package.json
# JWKS bootstrap + rotation scripts — the entrypoint generates a keyset on
# first boot (fresh idp-jwks volume); scripts/rotate-jwks.mjs runs from here
# too (docs/11).
COPY --from=builder --chown=node:node /app/apps/idp-api/scripts ./scripts

# Runtime state lives on volumes: SQLite at /app/data, JWKS at /app/jwks.
# Logs are written relative to the process cwd (this WORKDIR), so they need
# their own writable directory here — not /app/logs.
# Set DATABASE_URL=file:/app/data/app.db in the environment.
RUN mkdir -p /app/data /app/jwks /app/apps/idp-api/logs \
  && chown -R node:node /app/data /app/jwks /app/apps/idp-api/logs
VOLUME /app/data

USER node

EXPOSE 3000

COPY --chown=node:node apps/idp-api/docker-entrypoint.sh ./docker-entrypoint.sh
RUN chmod +x ./docker-entrypoint.sh

ENTRYPOINT ["/usr/bin/dumb-init", "--", "./docker-entrypoint.sh"]
CMD ["node", "dist/main"]
