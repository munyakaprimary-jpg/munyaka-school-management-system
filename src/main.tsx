import React from 'react';
import ReactDOM from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import App from './App';
import './index.css';
import { registerServiceWorker } from './registerServiceWorker';
import { initRealtimeSync } from './services/realtimeSyncEngine';

// ─── PWA Service Worker Registration ─────────────────────────────────────────
// Registers on every page load, forces a newly deployed worker to activate and
// reloads the page so mobile devices never stay pinned to a stale Vercel build.
registerServiceWorker();

// ─── Real-time Firestore Sync ────────────────────────────────────────────────
// Starts the two-way localStorage ↔ Firestore engine for every role
// (ADMIN, STAFF, STUDENT, JAMLYAN ANALYTICS, …): intercepts storage writes
// for instant local updates + cloud push, attaches onSnapshot listeners to
// every module collection, and flushes the offline queue on reconnect.
try {
  initRealtimeSync();
} catch (err) {
  console.error('[realtimeSync] Failed to start on boot:', err);
}

// ─── Global Error Boundary Guard ─────────────────────────────────────────────
window.addEventListener('error', (event) => {
  if (event.message && event.message.includes('toLowerCase')) {
    event.preventDefault();
    event.stopPropagation();
    return true;
  }
});

const queryClient = new QueryClient();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </React.StrictMode>
);
