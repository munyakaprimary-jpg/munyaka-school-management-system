import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { mergeStoredLearners, saveMergedLearners } from '@/utils/learnerStorageMerge';
import { useTombstoneVersion } from '@/services/cascadeDelete';

const STORAGE_KEY = 'munyaka_learners_directory';

interface LearnerContextType {
  learners: any[];
  loading: boolean;
  addLearner: (newLearner: any) => Promise<void> | void;
  updateLearner: (id: string, updatedData: any) => void;
  deleteLearner: (id: string) => void;
  refreshLearners: () => void;
  resetToSeedData: () => void;
}

const LearnerContext = createContext<LearnerContextType | undefined>(undefined);

export const getStoredLearners = () => {
  return mergeStoredLearners();
};

export const saveStoredLearners = (learners: any[]) => {
  saveMergedLearners(learners);
};

import { upsertLearnerIntoList, findLearnerByIdentity, getLearnerAdmissionNo, getLearnerAssessmentNo } from '@/utils/learnerIdentity';
const deduplicateLearners = (list: any[]) => {
  const seen = new Set<string>();
  const unique: any[] = [];
  for (const l of list || []) {
    if (!l) continue;
    const name = String(l.fullName || l.name || l.studentName || '').trim();
    if (!name || name === 'undefined undefined' || name === 'null null' || name === 'Unnamed Learner' || name === 'Unregistered Learner' || name === 'Unregistered Name') continue;
    
    const admNo = String(l.admissionNo || l.admissionNumber || l.admNo || '').trim();
    if (!admNo || admNo === '—' || admNo === '-' || admNo === 'N/A' || admNo === 'undefined') continue;

    const id = String(l.id || l._id || admNo);
    if (id && seen.has(id)) continue;
    if (id) seen.add(id);
    unique.push(l);
  }
  return unique;
};

export const LearnerProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [learners, setLearnersState] = useState<any[]>(() => {
    try {
      const merged = mergeStoredLearners();
      return merged;
    } catch (e) {
      console.error("Failed to parse learners storage", e);
      return [];
    }
  });

  const [loading, setLoading] = useState(false);

  // Reactive tombstone version: bumps whenever `deleteEntity` tombstones
  // a learner (from any screen), so this context re-reads the merged
  // roster and drops the deleted learner instantly — no reload.
  const tombstoneVersion = useTombstoneVersion();
  useEffect(() => {
    if (tombstoneVersion === 0) return;
    try {
      const merged = mergeStoredLearners();
      setLearnersState(prev => {
        if (prev.length === merged.length) {
          const same = merged.every((m: any, i: number) => {
            const p: any = prev[i];
            return (
              String(p?.id || '') === String(m?.id || '') &&
              String(p?.admissionNo || p?.admissionNumber || '') ===
                String(m?.admissionNo || m?.admissionNumber || '') &&
              String(p?.fullName || p?.name || '') === String(m?.fullName || m?.name || '') &&
              String(p?.grade || '') === String(m?.grade || '') &&
              String(p?.stream || '') === String(m?.stream || '') &&
              String(p?.status || '') === String(m?.status || '')
            );
          });
          if (same) return prev;
        }
        return merged;
      });
    } catch (e) {
      console.error('[LearnerContext] tombstone sync error:', e);
    }
  }, [tombstoneVersion]);

  const setLearners = useCallback((newLearners: any[] | ((prev: any[]) => any[])) => {
    try {
      const resolved = typeof newLearners === 'function' ? newLearners(learners) : newLearners;
      const clean = deduplicateLearners(resolved);
      setLearnersState(clean);
      saveStoredLearners(clean);
    } catch (e) {
      console.error("Failed to update learners", e);
    }
  }, [learners]);

  const setLearnersStateRaw = useCallback((newLearners: any[] | ((prev: any[]) => any[])) => {
    try {
      const resolved = typeof newLearners === 'function' ? newLearners(learners) : newLearners;
      const clean = deduplicateLearners(resolved);
      setLearnersState(clean);
      saveStoredLearners(clean);
    } catch (e) {
      console.error("Failed to update learners raw", e);
    }
  }, [learners]);

  useEffect(() => {
    const handleStorage = () => {
      try {
        const merged = mergeStoredLearners();
        // Equality guard: mergeStoredLearners() returns a fresh array on
        // every call, so an unconditional setState re-renders the whole
        // tree on every storage/data-changed event (the freeze storm).
        // Only update when the merged content actually changed.
        setLearnersState(prev => {
          if (prev.length === merged.length) {
            const same = merged.every((m: any, i: number) => {
              const p: any = prev[i];
              return (
                String(p?.id || '') === String(m?.id || '') &&
                String(p?.admissionNo || p?.admissionNumber || '') ===
                  String(m?.admissionNo || m?.admissionNumber || '') &&
                String(p?.fullName || p?.name || '') === String(m?.fullName || m?.name || '') &&
                String(p?.grade || '') === String(m?.grade || '') &&
                String(p?.stream || '') === String(m?.stream || '') &&
                String(p?.status || '') === String(m?.status || '')
              );
            });
            if (same) return prev;
          }
          return merged;
        });
      } catch (e) {
        console.error("Storage sync error", e);
      }
    };

    const handleOnline = () => {
      handleStorage();
    };

    window.addEventListener('storage', handleStorage);
    window.addEventListener('munyaka_learners_updated', handleStorage);
    window.addEventListener('munyaka:data-changed', handleStorage);
    window.addEventListener('online', handleOnline);
    
    // Initial sync on mount
    handleStorage();

    return () => {
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener('munyaka_learners_updated', handleStorage);
      window.removeEventListener('munyaka:data-changed', handleStorage);
      window.removeEventListener('online', handleOnline);
    };
  }, []);

  const addLearner = useCallback(async (newLearner: any) => {
      try {
        const current = getStoredLearners();
        const formatted = {
          ...newLearner,
          id: newLearner.id || `learner-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
          admissionNumber: newLearner.admissionNumber || newLearner.admissionNo || newLearner.admNo || `MUN-${String(current.length + 1).padStart(3, '0')}-${new Date().getFullYear()}`,
          admissionNo: newLearner.admissionNo || newLearner.admissionNumber || newLearner.admNo || `MUN-${String(current.length + 1).padStart(3, '0')}-${new Date().getFullYear()}`,
          fullName: newLearner.fullName || newLearner.name || '',
          name: newLearner.name || newLearner.fullName || '',
          createdAt: newLearner.createdAt || new Date().toISOString()
        };
  
        // Upsert: if a learner with the same admissionNo or assessmentNo exists,
        // update the existing record instead of creating a duplicate.
        const { list: updatedList, merged } = upsertLearnerIntoList(current, formatted);
        const clean = deduplicateLearners(updatedList);
        setLearnersState(clean);
        saveStoredLearners(clean);
  
        window.dispatchEvent(new Event('munyaka_learners_updated'));
        window.dispatchEvent(new Event('munyaka:data-changed'));
      } catch (err) {
        console.error('[LearnerContext] addLearner error:', err);
      }
    }, []);

  const updateLearner = useCallback((id: string, updatedData: any) => {
    try {
      const current = getStoredLearners();
      const updated = current.map(l => (l.id === id || l.admissionNo === id || l.admissionNumber === id) ? { ...l, ...updatedData } : l);
      const clean = deduplicateLearners(updated);
      setLearnersState(clean);
      saveStoredLearners(clean);

      window.dispatchEvent(new Event('munyaka_learners_updated'));
      window.dispatchEvent(new Event('munyaka:data-changed'));
    } catch (err) {
      console.error('[LearnerContext] updateLearner error:', err);
    }
  }, []);

  const deleteLearner = useCallback(async (id: string) => {
        try {
          const current = getStoredLearners();
          const target = current.find(l =>
            l.id === id || l.admissionNo === id || l.admissionNumber === id || l.admNo === id ||
            l.assessmentNo === id || l.assessmentNumber === id || l.birthCertificateNo === id || l.birthCertNo === id
          );
          if (target) {
            // Use purgeLearnerPermanently for true hard deletion across all storage layers
            const { purgeLearnerPermanently } = await import('@/services/purgeLearnerService');
            await purgeLearnerPermanently(target);
          }
          const filtered = current.filter(l => l.id !== id && l.admissionNo !== id && l.admissionNumber !== id && l.admNo !== id &&
            l.assessmentNo !== id && l.assessmentNumber !== id && l.birthCertificateNo !== id && l.birthCertNo !== id);
          const clean = deduplicateLearners(filtered);
          setLearnersState(clean);
          saveStoredLearners(clean);
  
          window.dispatchEvent(new Event('munyaka_learners_updated'));
          window.dispatchEvent(new Event('munyaka:data-changed'));
        } catch (err) {
          console.error('[LearnerContext] deleteLearner error:', err);
        }
      }, []);

  const refreshLearners = useCallback(() => {
    try {
      const data = getStoredLearners();
      const clean = deduplicateLearners(data);
      setLearnersState(clean);
    } catch (err) {
      console.error('[LearnerContext] refreshLearners error:', err);
    }
  }, []);

  const resetToSeedData = useCallback(() => {
    try {
      const seed = [];
      const clean = deduplicateLearners(seed);
      setLearnersState(clean);
      saveStoredLearners(clean);
    } catch (err) {
      console.error('[LearnerContext] resetToSeedData error:', err);
    }
  }, []);

  return (
    <LearnerContext.Provider
      value={{
        learners,
        loading,
        addLearner,
        updateLearner,
        deleteLearner,
        refreshLearners,
        resetToSeedData,
      }}
    >
      {children}
    </LearnerContext.Provider>
  );
};

export const useLearners = () => {
  const context = useContext(LearnerContext);
  if (!context) {
    throw new Error('useLearners must be used within a LearnerProvider');
  }
  return context;
};
