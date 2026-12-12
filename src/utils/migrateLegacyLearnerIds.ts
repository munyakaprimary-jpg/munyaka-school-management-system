import { db } from '../config/firebase';
import { collection, getDocs } from 'firebase/firestore';
import { deleteEntity } from '@/services/cascadeDelete';

export const migrateLegacyLearnerIds = async () => {
  try {
    console.log('[Firestore Purge] Scanning learners collection for legacy non-prefixed IDs...');
    const learnersRef = collection(db, 'learners');
    const snapshot = await getDocs(learnersRef);

    let purgedCount = 0;

    for (const docSnap of snapshot.docs) {
      const docId = docSnap.id;
      // Identify all documents whose Document ID does NOT start with 'learner-'
      if (!docId.startsWith('learner-')) {
        // Unified cascading delete: tombstones the legacy id (and its
        // `learner-` alias), scrubs local mirrors, queues the 4-segment
        // Firestore delete, and cleans `lastSyncedHashes`.
        await deleteEntity('learners', docId, {
          record: docSnap.data(),
          docIds: [docId],
          includeTopLevel: true,
        });
        purgedCount++;
        console.log(`[Firestore Purge] Deleted legacy non-prefixed learner document ID: ${docId}`);
      }
    }

    console.log(`[Firestore Purge] Completed. Removed ${purgedCount} legacy documents.`);
    return { success: true, purgedCount };
  } catch (error) {
    console.error('[Firestore Purge Error] Failed to purge legacy IDs:', error);
    return { success: false, error };
  }
};
