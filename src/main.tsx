import React from 'react';
import ReactDOM from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import App from './App';
import './index.css';
import { registerServiceWorker } from './registerServiceWorker';
import { startUniversalSync } from './services/universalFirestoreSync';
import { installGranularReconnectFlush } from './services/granularFirestoreSync';

// Install the universal sync storage interceptor at boot. It only QUEUES
// writes — background sync (listeners, queue flush, error toasts) starts
// after authentication via ensureUniversalSyncStarted() in AuthContext,
// so the public Cover Page never shows sync errors before sign-in.
startUniversalSync();

// Granular offline queue (staff check-ins / attendance / marks): flush
// on online/focus/visible + once at boot for any persisted backlog.
// Previously this queue had no flush trigger at all, so offline
// check-ins never reached Firestore.
installGranularReconnectFlush();

// ─── PWA Service Worker Registration ─────────────────────────────────────────
// Registers on every page load, forces a newly deployed worker to activate and
// reloads the page so mobile devices never stay pinned to a stale Vercel build.
registerServiceWorker();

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
