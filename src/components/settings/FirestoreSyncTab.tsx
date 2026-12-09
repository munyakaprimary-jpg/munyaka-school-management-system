import { useState, useEffect } from 'react';
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Cloud, CheckCircle2, AlertCircle, RefreshCw, Database, Trash2, ShieldCheck, Download, Upload } from 'lucide-react';
import { db } from '@/config/firebase';
import { collection, getDocs, doc, writeBatch, deleteDoc, setDoc } from 'firebase/firestore';

export function FirestoreSyncTab() {
  const [localCount, setLocalCount] = useState<number>(0);
  const [cloudLearnersCount, setCloudLearnersCount] = useState<number>(0);
  const [localTimetablesCount, setLocalTimetablesCount] = useState<number>(0);
  const [cloudTimetablesCount, setCloudTimetablesCount] = useState<number>(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Independent Loading States for Universal Sync & Clear card
  const [isSyncingAllModules, setIsSyncingAllModules] = useState(false);
  const [isClearingAllCloudModules, setIsClearingAllCloudModules] = useState(false);
  const [allModulesStatusMessage, setAllModulesStatusMessage] = useState<string | null>(null);
  const [lastSyncInfo, setLastSyncInfo] = useState<{ count: number; time: string } | null>(null);

  const handleTestCloudTables = async () => {
    setErrorMessage(null);
    try {
      // Check learners local vs cloud
      const localStudents = localStorage.getItem('munyaka_students');
      if (localStudents) {
        try {
          const parsed = JSON.parse(localStudents);
          if (Array.isArray(parsed)) setLocalCount(parsed.length);
        } catch {}
      }

      const snap = await getDocs(collection(db, 'students'));
      setCloudLearnersCount(snap.size);

      const localTT = localStorage.getItem('munyaka_timetables');
      if (localTT) {
        try {
          const parsed = JSON.parse(localTT);
          if (Array.isArray(parsed)) setLocalTimetablesCount(parsed.length);
        } catch {}
      }

      const ttSnap = await getDocs(collection(db, 'timetables'));
      setCloudTimetablesCount(ttSnap.size);
    } catch (e: any) {
      console.error('Error testing cloud tables:', e);
      setErrorMessage(e?.message || 'Could not connect to Firebase Firestore');
    }
  };

  useEffect(() => {
    handleTestCloudTables();
  }, []);

  const handleClearAllCloudModules = async () => {
    if (!confirm("⚠️ Are you sure you want to delete ALL cloud records across ALL modules from Firestore? This will clear library, science lab, fees, students, staff, assessment marks, exam records, grades, streams, attendance, ict lab, and all synced module collections (core school settings & licenses remain safely untouched).")) return;
    setIsClearingAllCloudModules(true);
    setAllModulesStatusMessage('Clearing all cloud collections from Firestore...');
    try {
      const collectionsToClear = [
        'library',
        'library_records',
        'science_lab',
        'science_lab_records',
        'finance',
        'fees',
        'students',
        'learners',
        'staff',
        'marks',
        'assessment_marks',
        'report_cards',
        'events_notices',
        'timetables',
        'exam_types',
        'exam_creator_records',
        'communications',
        'learning_areas',
        'store',
        'ict_lab',
        'ict_lab_records',
        'users',
        'games',
        'grades',
        'streams',
        'attendance',
        'canteen',
        'inventory',
        'assets',
        'maintenance',
        'visitors',
        'discipline',
        'homework',
        'syllabus',
        'analytics',
        'reports'
      ];

      let totalDeleted = 0;
      for (const colName of collectionsToClear) {
        try {
          const snap = await getDocs(collection(db, colName));
          for (const d of snap.docs) {
            await deleteDoc(doc(db, colName, d.id));
            totalDeleted++;
          }
        } catch {}

        try {
          const subSnap = await getDocs(collection(db, 'schools', 'munyaka-primary-js', colName));
          for (const d of subSnap.docs) {
            await deleteDoc(doc(db, 'schools', 'munyaka-primary-js', colName, d.id));
            totalDeleted++;
          }
        } catch {}
      }

      setAllModulesStatusMessage(`Successfully cleared ${totalDeleted} cloud records from Firestore.`);
      setLastSyncInfo(null);
      handleTestCloudTables();
    } catch (e: any) {
      console.error('Error clearing all cloud modules:', e);
      setAllModulesStatusMessage('Clear all modules failed: ' + (e.message || 'Unknown error'));
    } finally {
      setIsClearingAllCloudModules(false);
    }
  };

  const handleSyncAllModulesToFirestore = async () => {
    setIsSyncingAllModules(true);
    setAllModulesStatusMessage('Reading offline local storage modules...');

    const modules = [
      { key: 'munyaka_library_inventory', collection: 'library' },
      { key: 'munyaka_science_lab_inventory', collection: 'science_lab' },
      { key: 'munyaka_fees_finance', collection: 'finance' },
      { key: 'munyaka_students', collection: 'students' },
      { key: 'munyaka_staff', collection: 'staff' },
      { key: 'munyaka_timetables', collection: 'timetables' },
      { key: 'munyaka_grades', collection: 'grades' },
      { key: 'munyaka_streams', collection: 'streams' },
      { key: 'munyaka_ict_lab', collection: 'ict_lab_records' },
    ];

    let totalRecordsSynced = 0;

    try {
      for (const mod of modules) {
        setAllModulesStatusMessage(`Pushing ${mod.collection.toUpperCase()} records to Firestore...`);
        const rawData = localStorage.getItem(mod.key);

        if (rawData) {
          const parsed = JSON.parse(rawData);
          if (Array.isArray(parsed) && parsed.length > 0) {
            const batch = writeBatch(db);

            parsed.forEach((item: any, idx: number) => {
              const documentId = item.id || item.admNo || item.code || `doc_${idx}_${Date.now()}`;
              const docRef = doc(db, mod.collection, String(documentId));
              batch.set(docRef, {
                ...item,
                syncedAt: new Date().toISOString(),
                source: 'Cloud DB Sync',
              }, { merge: true });
              totalRecordsSynced++;
            });

            await batch.commit();
          }
        }
      }

      setLastSyncInfo({
        count: totalRecordsSynced,
        time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      });
      setAllModulesStatusMessage(`Sync complete! ${totalRecordsSynced} records pushed to Firestore.`);
      handleTestCloudTables();
    } catch (err: any) {
      console.error('Firestore sync error:', err);
      setAllModulesStatusMessage('Sync failed. Please check internet connectivity or Firestore rules.');
    } finally {
      setIsSyncingAllModules(false);
    }
  };

  return (
    <div className="space-y-6 pb-12">
      <Card className="border-none shadow-sm rounded-3xl bg-white p-6 sm:p-8">
        <CardHeader className="px-0 pt-0 pb-6 border-b">
          <div className="flex items-center justify-between">
            <CardTitle className="text-xl font-bold text-slate-900 flex items-center gap-2">
              <Cloud className="text-amber-500" size={24} /> Firebase Firestore Sync Center
            </CardTitle>
            <div className="flex items-center gap-2 flex-wrap">
              <Badge variant="outline" className="bg-amber-50 text-amber-700 border-amber-300 font-bold px-3 py-1">
                Connected to Firebase
              </Badge>
              <Badge variant="outline" className="bg-blue-50 text-blue-700 border-blue-300 font-bold px-3 py-1">
                Local: {localCount} | Cloud: {cloudLearnersCount}
              </Badge>
              <Badge variant="outline" className="bg-purple-50 text-purple-700 border-purple-300 font-bold px-3 py-1">
                Timetables Local: {localTimetablesCount} | Cloud: {cloudTimetablesCount}
              </Badge>
            </div>
          </div>
          <CardDescription>
            Synchronize learners, assessment marks, staff members, and attendance in real-time across all connected devices using Firebase Firestore cloud database.
          </CardDescription>
        </CardHeader>

        <CardContent className="px-0 pt-6 space-y-6">
          {/* CloudDBSyncCard (Sync All Modules to Firestore) */}
          <div className="bg-white p-6 rounded-2xl border border-gray-100 shadow-sm space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-lg font-bold text-gray-900">🔥 Firestore Cloud DB Universal Sync</h3>
                <p className="text-xs text-gray-500">
                  Batch push all local workstation data (Library, Science Lab, Fees, Students & Staff) to Firestore collections.
                </p>
              </div>
              {lastSyncInfo && (
                <span className="px-3 py-1 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                  {lastSyncInfo.count} Records Synced at {lastSyncInfo.time}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <Button
                onClick={handleSyncAllModulesToFirestore}
                disabled={isSyncingAllModules || isClearingAllCloudModules}
                className={`flex-1 sm:flex-initial px-6 py-3 rounded-xl font-bold text-sm text-white transition-all shadow-md flex items-center justify-center space-x-2 ${
                  isSyncingAllModules ? 'bg-gray-400 cursor-not-allowed' : 'bg-emerald-600 hover:bg-emerald-700 active:scale-95'
                }`}
              >
                {isSyncingAllModules ? (
                  <>
                    <svg className="animate-spin h-4 w-4 text-white mr-2" viewBox="0 0 24 24" fill="none">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                    </svg>
                    <span>Syncing All Modules...</span>
                  </>
                ) : (
                  <>
                    <span className="mr-1">🔥</span>
                    <span>Sync All Modules to Firestore</span>
                  </>
                )}
              </Button>

              <Button
                onClick={handleClearAllCloudModules}
                disabled={isSyncingAllModules || isClearingAllCloudModules}
                variant="destructive"
                className={`flex-1 sm:flex-initial px-6 py-3 rounded-xl font-bold text-sm text-white transition-all shadow-md flex items-center justify-center space-x-2 ${
                  isClearingAllCloudModules ? 'bg-gray-400 cursor-not-allowed' : 'bg-red-600 hover:bg-red-700 active:scale-95'
                }`}
              >
                {isClearingAllCloudModules ? (
                  <>
                    <svg className="animate-spin h-4 w-4 text-white mr-2" viewBox="0 0 24 24" fill="none">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                    </svg>
                    <span>Clearing All Cloud...</span>
                  </>
                ) : (
                  <>
                    <span className="mr-1">🗑️</span>
                    <span>Clear All Cloud Modules</span>
                  </>
                )}
              </Button>
            </div>

            {allModulesStatusMessage && (
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium text-slate-700">
                {allModulesStatusMessage}
              </div>
            )}
          </div>

          {/* Error Banner if any */}
          {errorMessage && (
            <div className="p-4 rounded-2xl bg-red-50 border border-red-200 text-red-800 text-sm flex items-center justify-between">
              <div>
                <span className="font-bold">Firestore Notice:</span> {errorMessage}
              </div>
              <Button size="sm" variant="outline" className="border-red-300 text-red-700 hover:bg-red-100" onClick={handleTestCloudTables}>
                Retry Connection
              </Button>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
