import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import path from 'path';

export default defineConfig({
  // Build timestamp injected at compile time so EVERY build — Dyad preview,
  // Vercel deployment, or Capacitor/APK bundle — displays its true build
  // time automatically (surfaced in the app footer via AppBuildStamp).
  // Vite re-evaluates this config on every production build, so the stamp
  // can never go stale or be hardcoded. (In `vite dev` it reflects the dev
  // server start time, which is the honest "build" for that environment.)
  define: {
    __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
  },
  build: {
    sourcemap: false,
  },
  plugins: [
    react(),
    VitePWA({
      // autoUpdate + skipWaiting + clientsClaim: a newly deployed worker
      // activates and takes control of open pages immediately, so phones
      // never stay pinned to a stale Vercel build.
      registerType: 'autoUpdate',
      // Registration is handled in src/registerServiceWorker.ts so update
      // detection + forced reload live in one place.
      injectRegister: false,
      workbox: {
        skipWaiting: true,
        clientsClaim: true,
        maximumFileSizeToCacheInBytes: 8000000,
      },
    }),
  ],
  resolve: { alias: { '@': path.resolve(__dirname, './src') } },
});
