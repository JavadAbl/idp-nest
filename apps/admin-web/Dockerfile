# ---------- Build stage ----------
# Build context is the REPO ROOT (admin-web shares the root lockfile as an
# npm workspace — no own package-lock.json):
#   docker build -f apps/admin-web/Dockerfile .
FROM node:24-alpine AS builder

WORKDIR /app

# Root manifest + lockfile first (workspace resolution needs both), then a
# minimal workspace set: the root package.json plus only admin-web.
COPY package.json package-lock.json ./
RUN mkdir -p libs apps
COPY apps/admin-web/package.json ./apps/admin-web/

# Workspace-aware install of just admin-web's dependency tree.
RUN npm ci --workspace apps/admin-web --include-workspace-root

COPY apps/admin-web ./apps/admin-web

# VITE_API_BASE: same-origin /api — the edge nginx proxies to the IdP, so
# the browser only ever talks to https://sso.corp.local.
ARG VITE_API_BASE=/api
ENV VITE_API_BASE=$VITE_API_BASE

RUN npm run build --workspace apps/admin-web

# ---------- Runtime stage ----------
FROM nginx:1.27-alpine

# Static SPA + same-origin API proxy (see nginx.conf: /api → idp:3000).
# The proxy exists for split deployments; behind the edge nginx of
# docker-compose.yml the SPA assets are served here and /api never reaches
# this container — one config serves both shapes.
COPY apps/admin-web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/apps/admin-web/dist /usr/share/nginx/html

EXPOSE 80

# SPA history-mode fallback lives in nginx.conf (try_files → index.html,
# so /callback and deep links work on refresh).
CMD ["nginx", "-g", "daemon off;"]
