/**
 * firebaseClient.ts — legacy import path kept for compatibility.
 *
 * This module previously created a SECOND, unconfigured Firestore
 * instance via `getFirestore(app)` (no offline persistence, no
 * long-polling transport). Two instances for one app means writes from
 * `SyncEngine.ts` used a different transport/cache than the rest of the
 * app — a prime suspect for the global "every module times out at 120s"
 * stall. It now simply re-exports the single configured instance from
 * `@/config/firebase` so every caller shares one transport, one cache,
 * and one offline write queue.
 */
export { db, auth } from '@/config/firebase';
import app from '@/config/firebase';
export default app;
