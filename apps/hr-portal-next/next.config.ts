import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // dev-server origin allowlist for the OIDC redirect target — the app
  // redirects to the IdP on :3000, which is cross-origin from :4100.
  async redirects() {
    return [];
  },
};

export default nextConfig;
