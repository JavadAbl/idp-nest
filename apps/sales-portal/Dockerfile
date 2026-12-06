# ---------- Build stage ----------
# Build context is the REPO ROOT (sales-portal shares the root lockfile as
# an npm workspace — no own package-lock.json):
#   docker build -f apps/sales-portal/Dockerfile .
FROM node:24-alpine AS builder

WORKDIR /app

# Root manifest + lockfile + .npmrc first (workspace resolution needs all
# three — legacy-peer-deps keeps ci identical to the host install), then a
# minimal workspace set: the root package.json plus only sales-portal.
COPY package.json package-lock.json .npmrc ./
COPY apps/sales-portal/package.json ./apps/sales-portal/

# Workspace-aware install of just sales-portal's dependency tree.
RUN npm ci --workspace apps/sales-portal --include-workspace-root

COPY apps/sales-portal ./apps/sales-portal

# next build with output:'standalone' (next.config.ts) emits a traced,
# self-contained server bundle — no node_modules needed in the runtime stage.
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build --workspace apps/sales-portal

# ---------- Runtime stage ----------
FROM node:24-alpine

# The standalone bundle mirrors the monorepo layout: server.js under
# apps/sales-portal, the traced node_modules at the root.
WORKDIR /app/apps/sales-portal

ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=4200 \
    HOSTNAME=0.0.0.0

# dumb-init gives proper signal handling / zombie reaping (node as PID 1
# does neither) — same as apps/idp-api/Dockerfile.
RUN apk add --no-cache dumb-init

COPY --from=builder --chown=node:node /app/apps/sales-portal/.next/standalone /app
COPY --from=builder --chown=node:node /app/apps/sales-portal/.next/static /app/apps/sales-portal/.next/static

USER node

EXPOSE 4200

# Session storage is demo-grade in-memory (src/session.ts) — container
# restart drops sessions by design, same tradeoff as inventory-demo.
ENTRYPOINT ["dumb-init", "--"]
CMD ["node", "server.js"]
