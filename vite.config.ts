import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import path from 'path';

export default defineConfig({
  // Build timestamp injected into the bundle so admins can verify which Vercel
  // deployment they are running (surfaced in the app footer).
  define: {
    __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
  },
  build: {
    sourcemap: false,
  },
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      // Registration is handled in src/registerServiceWorker.ts so update
      // detection + forced reload live in one place.
      injectRegister: false,
      workbox: {
        maximumFileSizeToCacheInBytes: 8000000,
        // New deployments take over immediately: the waiting worker skips
        // the waiting phase and claims open clients without requiring the
        // user to close tabs or clear caches manually.
        skipWaiting: true,
        clientsClaim: true,
      },
    }),
  ],
  resolve: { alias: { '@': path.resolve(__dirname, './src') } },
});
