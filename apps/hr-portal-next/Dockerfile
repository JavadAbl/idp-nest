# ---------- Build stage ----------
# Build context is the REPO ROOT (hr-portal-next shares the root lockfile as
# an npm workspace — no own package-lock.json):
#   docker build -f apps/hr-portal-next/Dockerfile .
FROM node:24-alpine AS builder

WORKDIR /app

# Root manifest + lockfile + .npmrc first (workspace resolution needs all
# three — legacy-peer-deps keeps ci identical to the host install), then a
# minimal workspace set: the root package.json plus only hr-portal-next.
COPY package.json package-lock.json .npmrc ./
COPY apps/hr-portal-next/package.json ./apps/hr-portal-next/

# Workspace-aware install of just hr-portal-next's dependency tree.
RUN npm ci --workspace apps/hr-portal-next --include-workspace-root

COPY apps/hr-portal-next ./apps/hr-portal-next

# next build with output:'standalone' (next.config.ts) emits a traced,
# self-contained server bundle — no node_modules needed in the runtime stage.
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build --workspace apps/hr-portal-next

# ---------- Runtime stage ----------
FROM node:24-alpine

# The standalone bundle mirrors the monorepo layout: server.js under
# apps/hr-portal-next, the traced node_modules at the root.
WORKDIR /app/apps/hr-portal-next

ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=4100 \
    HOSTNAME=0.0.0.0

# dumb-init gives proper signal handling / zombie reaping (node as PID 1
# does neither) — same as apps/idp-api/Dockerfile.
RUN apk add --no-cache dumb-init

COPY --from=builder --chown=node:node /app/apps/hr-portal-next/.next/standalone /app
COPY --from=builder --chown=node:node /app/apps/hr-portal-next/.next/static /app/apps/hr-portal-next/.next/static

USER node

EXPOSE 4100

# Session storage is demo-grade in-memory (src/session.ts) — container
# restart drops sessions by design, same tradeoff as inventory-demo.
ENTRYPOINT ["dumb-init", "--"]
CMD ["node", "server.js"]
