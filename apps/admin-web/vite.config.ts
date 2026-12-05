import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// Dev server on 5173 (the origin the IdP allows by default via
// ADMIN_WEB_ORIGIN). API target can be overridden per environment.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      // Same-origin /api in dev — avoids CORS entirely when both run locally;
      // the IdP's CORS stays as the fallback for split deployments.
      '/api': {
        target: process.env.IDP_URL ?? 'http://localhost:3000',
        changeOrigin: true,
      },
    },
  },
});
