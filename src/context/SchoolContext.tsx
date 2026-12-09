import React, { createContext, useContext, useState, useEffect, ReactNode } from 'react';
import { showSuccess, showError } from '@/utils/toast';
import {
  SCHOOL_SETTINGS_UPDATED_EVENT,
  extractLiveSchoolSettings,
  readLiveSchoolSettings,
  repairCorruptedSettingsStorage,
} from '@/utils/schoolSettings';

interface SchoolContextType {
  data: {
    learners: any[];
    staff: any[];
    fees: any[];
    attendance: any[];
    exams: any[];
    marks: any[];
    timetable: any[];
    library: any[];
    inventory: any[];
    streams: any[];
    settings: Record<string, any>;
    [key: string]: any;
  };
  updateData: (section: string, payload: any) => void;
  refreshState: () => void;
  exportMasterJSON: () => void;
  importMasterJSON: (file: File) => Promise<boolean>;
}

const SchoolContext = createContext<SchoolContextType | undefined>(undefined);

export const SchoolProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  // Repair corrupted settings blobs (nested wrapper objects) before the
  // initial state snapshot so no consumer ever sees `[object Object]`.
  repairCorruptedSettingsStorage();

  const [data, setData] = useState(() => {
    try {
      const saved = localStorage.getItem('munyaka_master_state');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed && typeof parsed === 'object') return parsed;
      }
    } catch (e) {
      console.error('Failed to load munyaka_master_state:', e);
    }

    // Fallback: collect from localStorage keys or initial defaults
    const allData: Record<string, any> = {
      learners: [],
      staff: [],
      fees: [],
      attendance: [],
      exams: [],
      marks: [],
      timetable: [],
      library: [],
      inventory: [],
      streams: [],
      settings: { schoolName: "Munyaka Primary and Junior School" }
    };

    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key) {
        const rawValue = localStorage.getItem(key);
        try {
          allData[key] = rawValue ? JSON.parse(rawValue) : null;
        } catch {
          allData[key] = rawValue;
        }
      }
    }
    return allData;
  });

  // Fingerprint of the last full-store snapshot we applied. The storage /
  // data-changed handlers fire on EVERY write anywhere in the app; without
  // this guard each event re-parsed all of localStorage and setData'd a
  // brand-new object, re-rendering the entire tree — the core of the
  // post-login freeze storm. We now skip the parse+set entirely when the
  // store hasn't actually changed, and coalesce bursts into one refresh.
  const lastFingerprintRef = React.useRef<string>('');

  const storeFingerprint = (): string => {
    let fp = '';
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (!key) continue;
        const raw = localStorage.getItem(key);
        fp += `${key}:${raw ? raw.length : 0}:${raw ? raw.slice(0, 32) : ''}|`;
      }
    } catch {}
    return fp;
  };

  const refreshState = () => {
    try {
      // Unwrap any nested settings wrappers that landed in localStorage
      // (e.g. from a remote sync merge) before snapshotting state.
      repairCorruptedSettingsStorage();
      const fp = storeFingerprint();
      if (fp === lastFingerprintRef.current) return;
      lastFingerprintRef.current = fp;

      const allData: Record<string, any> = {};
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key) {
          const rawValue = localStorage.getItem(key);
          try {
            allData[key] = rawValue ? JSON.parse(rawValue) : null;
          } catch {
            allData[key] = rawValue;
          }
        }
      }
      // Always expose the merged live institutional profile as `settings`
      // so the Cover Page reflects the latest saved/pulled values.
      const liveSettings = readLiveSchoolSettings();
      setData(prev => ({
        ...prev,
        ...allData,
        settings: { ...(prev.settings || {}), ...liveSettings },
      }));
    } catch (err) {
      console.error('Failed to refresh school state:', err);
    }
  };

  // Auto-save master state on change with quota safeguard
  useEffect(() => {
    try {
      // Store minimal metadata in munyaka_master_state instead of compounding redundant bulky blobs
      const minimalState = {
        updatedAt: new Date().toISOString(),
        keysCount: Object.keys(data || {}).length
      };
      localStorage.setItem('munyaka_master_state', JSON.stringify(minimalState));
    } catch (err: any) {
      console.warn('QuotaExceededError handled when saving munyaka_master_state:', err);
    }
  }, [data]);

  useEffect(() => {
    refreshState();
    let scheduled = false;
    const handleStorageChange = () => {
      // Coalesce event bursts (a single mutation often fires several
      // events) into one refresh on the next frame.
      if (scheduled) return;
      scheduled = true;
      requestAnimationFrame(() => {
        scheduled = false;
        refreshState();
      });
    };
    window.addEventListener('storage', handleStorageChange);
    window.addEventListener('munyaka:data-changed', handleStorageChange);
    window.addEventListener('storage-updated', handleStorageChange);
    window.addEventListener('students-updated', handleStorageChange);
    window.addEventListener(SCHOOL_SETTINGS_UPDATED_EVENT, handleStorageChange);
    return () => {
      window.removeEventListener('storage', handleStorageChange);
      window.removeEventListener('munyaka:data-changed', handleStorageChange);
      window.removeEventListener('storage-updated', handleStorageChange);
      window.removeEventListener('students-updated', handleStorageChange);
      window.removeEventListener(SCHOOL_SETTINGS_UPDATED_EVENT, handleStorageChange);
    };
  }, []);

  const updateData = (section: string, payload: any) => {
    setData(prev => {
      const next = { ...prev, [section]: payload };
      try {
        localStorage.setItem(section, typeof payload === 'string' ? payload : JSON.stringify(payload));
      } catch (err) {
        console.error(`Failed to persist section ${section} to localStorage:`, err);
      }
      return next;
    });
    // Keep the shared `settings` slice in sync whenever any settings-shaped
    // section is written, so Cover Page consumers see the change instantly.
    const isSettingsSection =
      section === 'settings' ||
      section === 'school_profile' ||
      section === 'munyaka_school_profile' ||
      section === 'munyaka_system_settings' ||
      section === 'munyaka_system_settings_v3' ||
      section === 'munyaka_settings' ||
      section === 'system_settings';
    if (isSettingsSection) {
      const extracted = extractLiveSchoolSettings(payload);
      if (Object.keys(extracted).length > 0) {
        setData(prev => ({
          ...prev,
          settings: { ...(prev.settings || {}), ...extracted },
        }));
      }
    }
  };

  const exportMasterJSON = () => {
    try {
      const allData: Record<string, any> = {};
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key) {
          const rawValue = localStorage.getItem(key);
          try {
            allData[key] = rawValue ? JSON.parse(rawValue) : null;
          } catch {
            allData[key] = rawValue;
          }
        }
      }

      const masterPayload = {
        version: "4.0",
        timestamp: new Date().toISOString(),
        school: "Munyaka Primary and Junior School",
        totalKeysCaptured: Object.keys(allData).length,
        state: {
          ...data,
          ...allData
        }
      };

      const jsonString = JSON.stringify(masterPayload, null, 2);
      const blob = new Blob([jsonString], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      
      const a = document.createElement('a');
      a.href = url;
      a.download = `Munyaka_Master_Export_${new Date().toISOString().split('T')[0]}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      
      showSuccess("Master full backup exported successfully!");
    } catch (error: any) {
      console.error("Master export failed:", error);
      showError("Failed to generate master backup file.");
    }
  };

  const importMasterJSON = async (file: File): Promise<boolean> => {
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = (event) => {
        try {
          const text = event.target?.result as string;
          const parsed = JSON.parse(text);
          const targetState = parsed.state || parsed.data || parsed;

          if (!targetState || typeof targetState !== 'object') {
            showError('Invalid master backup file format.');
            resolve(false);
            return;
          }

          // Save every key into localStorage
          Object.keys(targetState).forEach(key => {
            const val = targetState[key];
            try {
              localStorage.setItem(key, typeof val === 'string' ? val : JSON.stringify(val));
            } catch (err) {
              console.error(`Failed to store key ${key}:`, err);
            }
          });

          setData(targetState);
          refreshState();
          showSuccess('Master backup imported successfully! Refreshing app...');
          
          setTimeout(() => {
            window.location.reload();
          }, 1000);

          resolve(true);
        } catch (err: any) {
          console.error('Failed to parse master backup:', err);
          showError('Error importing backup. Invalid JSON file format.');
          resolve(false);
        }
      };
      reader.onerror = () => {
        showError('Failed to read uploaded file.');
        resolve(false);
      };
      reader.readAsText(file);
    });
  };

  return (
    <SchoolContext.Provider value={{ data, updateData, refreshState, exportMasterJSON, importMasterJSON }}>
      {children}
    </SchoolContext.Provider>
  );
};

export const useSchool = () => {
  const context = useContext(SchoolContext);
  if (!context) {
    throw new Error('useSchool must be used within a SchoolProvider');
  }
  return context;
};

export const useSchoolContext = useSchool;
