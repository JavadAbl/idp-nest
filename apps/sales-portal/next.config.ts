import type { NextConfig } from 'next';
import path from 'node:path';

const nextConfig: NextConfig = {
  // Self-contained server bundle for the docker image (this app's
  // Dockerfile, compose.dev.yml `sales-portal`): .next/standalone carries a
  // traced node_modules + server.js, so the runtime stage needs no install.
  // Monorepo: trace from the repo root (the workspace lockfile lives there).
  output: 'standalone',
  outputFileTracingRoot: path.join(__dirname, '../..'),

  // dev-server origin allowlist for the OIDC redirect target — the app
  // redirects to the IdP on :3000, which is cross-origin from :4200.
  async redirects() {
    return [];
  },
};

export default nextConfig;
