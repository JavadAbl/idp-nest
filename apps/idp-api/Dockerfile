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
# allowScripts is honored by npm when copying the package.json,
# so native deps (argon2, prisma engines) build correctly
RUN npm i

COPY . .

# Generate the Prisma client into apps/idp-api/src/common/infrastructure/database/generated/prisma
RUN npm run prisma:generate --workspace @idp/idp-api

RUN npm run build --workspace @idp/idp-api

# Prune dev dependencies for the runtime image. Database migrations and seeding
# are run outside the image against the externally managed SQL Server.
RUN npm prune --omit=dev

# ---------- Runtime stage ----------
FROM node:24-alpine

# The app runs from its workspace directory; Node walks up to /app/node_modules.
WORKDIR /app/apps/idp-api

ENV NODE_ENV=production

# dumb-init gives proper signal handling / zombie reaping
RUN apk add --no-cache dumb-init

COPY --from=builder --chown=node:node /app/node_modules /app/node_modules
COPY --from=builder --chown=node:node /app/apps/idp-api/dist ./dist
COPY --from=builder --chown=node:node /app/apps/idp-api/package.json ./package.json
# Client skills served at /api/skills. SkillsController walks up from its
# compiled location looking for a `skills/<name>/SKILL.md` directory; without
# this the deployed page renders with an empty skill list.
COPY --from=builder --chown=node:node /app/skills /app/skills

# Runtime state lives in Redis and the external SQL Server. Logs are written
# relative to the process cwd (this WORKDIR), so they need their own writable
# directory here — not /app/logs.
RUN mkdir -p /app/apps/idp-api/logs \
  && chown -R node:node /app/apps/idp-api/logs

USER node

EXPOSE 3000

ENTRYPOINT ["/usr/bin/dumb-init", "--"]
CMD ["node", "dist/main"]
