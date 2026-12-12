"use client";

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import Modal from '@/components/ui/Modal';
import BackButton from '@/components/ui/BackButton';
import { Layers, Plus, Users, User, Trash2, Edit2, Lock, AlertCircle, Loader2 } from 'lucide-react';
import { showSuccess, showError, showWarning } from '@/utils/toast';
import { GRADES_DATA, GradeInfo, StreamInfo } from '@/lib/mock-data';
import { sortGrades, GRADE_ORDER } from '@/utils/gradeSort';
import { notifyDataChanged } from '@/utils/storage';
import { cn } from '@/lib/utils';
import { normalizeKey, keysEqual, mergeDuplicateGradeRecords } from '@/utils/caseNormalize';
import { verifyActiveAdminPassword } from '@/services/adminCredentials';
import { capitalizeWords } from '@/utils/capitalize';
import { deleteEntity, useLiveRecords } from '@/services/cascadeDelete';

type Grade = GradeInfo;
type Stream = StreamInfo;

// Primary canonical key — all readers should now use `configured_streams`.
const STORAGE_KEY = 'configured_streams';
// Legacy key kept so existing cross-tab listeners and other pages that
// watch `munyaka_grades` keep working without needing to be updated.
const LEGACY_STORAGE_KEY = 'munyaka_grades';
const SCHOOL_INFO_KEY = 'munyaka_school_info';

// Filter helper: detect "mock" grades and streams by checking against the
// known-default seed data shipped in @/lib/mock-data. Anything that came
// from GRADES_DATA — including the seeded stream objects like "ALPHA" /
// "BETA" / "Blue" / "Green" — is treated as a placeholder and filtered
// out. Real user-created entries (which have localStorage-only IDs and
// were never part of the seed list) survive this filter untouched.
//
// IMPORTANT: seed detection matches by ID ONLY, never by name. Seed ids
// are fixed ("pp1", "grade-1"…"grade-9", streams "s1"…"s30") while
// user-created entries always get fresh "g-<timestamp>" / "s-<timestamp>"
// ids. Matching by name (keysEqual) wrongly classified a user-created
// "Grade 1" as seed data and filtered it straight back out of state —
// the toast fired but the card never rendered.
const isSeedGrade = (g: Grade): boolean => {
  return GRADES_DATA.some((sg) => sg.id === g.id);
};

const isSeedStream = (g: Grade, s: Stream): boolean => {
  const seedGrade = GRADES_DATA.find((sg) => sg.id === g.id);
  if (!seedGrade) return false;
  return seedGrade.streams.some((ss) => ss.id === s.id);
};

// Normalize a stream value that may be a plain string (e.g. "Blue") or a
// stream object (e.g. { id, name, teacher, studentsCount }) into a proper
// StreamInfo object with safe defaults for every field.
const normalizeStream = (s: any, fallbackId?: string): Stream => {
  if (typeof s === 'string') {
    return {
      id: fallbackId || `s-${Date.now()}`,
      name: s.trim() || 'Stream',
      teacher: 'Unassigned',
      studentsCount: 0,
    };
  }
  if (s && typeof s === 'object') {
    return {
      id: s.id || fallbackId || `s-${Date.now()}`,
      name: String(s.name || '').trim() || 'Stream',
      teacher: String(s.teacher || '').trim() || 'Unassigned',
      studentsCount: Number.isFinite(Number(s.studentsCount)) ? Number(s.studentsCount) : 0,
    };
  }
  return {
    id: fallbackId || `s-${Date.now()}`,
    name: 'Stream',
    teacher: 'Unassigned',
    studentsCount: 0,
  };
};

// Normalize a grade value to guarantee it has a category and properly
// shaped streams array. Streams stored as strings or objects with missing
// fields are normalized to full StreamInfo objects.
const normalizeGrade = (g: any): Grade => {
  const streams = Array.isArray(g.streams)
    ? g.streams.map((s: any, i: number) => normalizeStream(s, `s-${g.id}-${i}`))
    : [];

  return {
    id: g.id || `g-${Date.now()}`,
    name: String(g.name || '').trim() || 'Grade',
    category: g.category || 'Primary',
    streams,
    studentsCount: Number.isFinite(Number(g.studentsCount)) ? Number(g.studentsCount) : 0,
    streamCount: streams.length,
  };
};

const GradesStreams = () => {
  // Helper: filter out any grades / streams that originated from the
  // built-in mock seed. Only user-created entries (added via the "Add
  // Stream" / "Add Grade Level" buttons) survive. Also normalizes any
  // stream stored as a plain string or an object with missing fields into
  // a full StreamInfo object with safe defaults.
  const stripSeedData = (rawGrades: Grade[]): Grade[] => {
    const cleaned = rawGrades
      .filter((g) => !isSeedGrade(g))
      .map((g) => normalizeGrade({
        ...g,
        streams: (g.streams || []).filter((s) => !isSeedStream(g, s)),
      }));
    // Non-destructive dedupe: merge any duplicate grade cards (same name,
    // different ids) into one, unioning their streams so nothing is lost.
    return mergeDuplicateGradeRecords(cleaned);
  };

  // Initial state — reads from the canonical key first, then the legacy
  // key, so users don't lose data when the key name is unified. If both
  // are missing or corrupted, falls through to an empty array (the page
  // will show its friendly empty state rather than crashing).
  const [gradesRaw, setGrades] = useState<Grade[]>(() => {
    const keys = [STORAGE_KEY, LEGACY_STORAGE_KEY];
    for (const k of keys) {
      try {
        const saved = localStorage.getItem(k);
        if (saved) {
          const parsed = JSON.parse(saved);
          if (Array.isArray(parsed) && parsed.length > 0) {
            return stripSeedData(parsed);
          }
        }
      } catch {
        // Corrupted JSON — skip this key and try the next one
      }
    }
    return [];
  });
  // Reactive tombstone binding: deleted grades/streams vanish instantly
  // (including their learner totals) without a reload.
  const grades = useLiveRecords('grades', gradesRaw);

  const [isGradeOpen, setIsGradeOpen] = useState(false);
  const [isStreamOpen, setIsStreamOpen] = useState(false);
  const [isEditStreamOpen, setIsEditStreamOpen] = useState(false);
  const [isAuthOpen, setIsAuthOpen] = useState(false);

  // Edit stream state
  const [editingGradeId, setEditingGradeId] = useState("");
  const [editingStreamId, setEditingStreamId] = useState("");
  const [editStreamName, setEditStreamName] = useState("");
  const [editStreamTeacher, setEditStreamTeacher] = useState("");
  const [editStreamStudents, setEditStreamStudents] = useState("");

  // Auth state
  const [authPassword, setAuthPassword] = useState("");
  const [authError, setAuthError] = useState("");
  const [isVerifying, setIsVerifying] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<{ type: 'grade' | 'stream', gradeId: string, streamId?: string } | null>(null);

  const [newGradeName, setNewGradeName] = useState("");
  const [newGradeCategory, setNewGradeCategory] = useState<'Pre-Primary' | 'Primary' | 'Junior School'>("Primary");
  const [selectedGradeId, setSelectedGradeId] = useState("");
  const [newStreamName, setNewStreamName] = useState("");
  const [newStreamTeacher, setNewStreamTeacher] = useState("");
  const [newStreamStudents, setNewStreamStudents] = useState("");

  // Tracks the exact serialized payload this component last persisted, so
  // the refresh listener below can ignore its own echo (the persist effect
  // dispatches `munyaka_grades_updated`, which this page also listens to).
  // Without this guard, every local write re-triggers a state reset from
  // storage — which previously wiped newly created grades from the screen.
  const lastPersistedRef = useRef<string>('');

  useEffect(() => {
    // Always persist to the canonical key AND the legacy key so that:
    //   1. New readers find data under the canonical name
    //   2. Existing pages listening on `munyaka_grades` still work
    // Including when grades becomes [] after a delete so we don't leave
    // stale entries in localStorage.
    try {
      const data = JSON.stringify(grades);
      lastPersistedRef.current = data;
      localStorage.setItem(STORAGE_KEY, data);
      localStorage.setItem(LEGACY_STORAGE_KEY, data);
      notifyDataChanged(STORAGE_KEY);
      notifyDataChanged(LEGACY_STORAGE_KEY);
    } catch (e) {
      // localStorage quota exceeded — best-effort, fall through silently
    }
  }, [grades]);

  // Broadcast changes to other tabs/pages via a custom event
  useEffect(() => {
    window.dispatchEvent(new Event('munyaka_grades_updated'));
  }, [grades]);

  // Listen for storage changes (cross-tab sync) and the custom broadcast
  // event so changes made in the "Students" page filter dropdowns show up
  // here immediately without a full page reload.
  useEffect(() => {
    const refresh = () => {
      try {
        const saved = localStorage.getItem(STORAGE_KEY);
        // Ignore our own echo: if storage still holds exactly what this
        // component last persisted, state is already current. Only apply
        // genuinely external changes (other tabs/pages, Firestore sync).
        if (saved !== null && saved === lastPersistedRef.current) return;
        if (saved) {
          const parsed = JSON.parse(saved);
          if (Array.isArray(parsed)) {
            setGrades(stripSeedData(parsed));
          } else {
            setGrades([]);
          }
        } else {
          setGrades([]);
        }
      } catch {
        setGrades([]);
      }
    };

    const handleStorage = (e: StorageEvent) => {
      if (!e.key || e.key === STORAGE_KEY) refresh();
    };
    const handleCustom = () => refresh();
    const handleFocus = () => refresh();

    window.addEventListener('storage', handleStorage);
    window.addEventListener('munyaka_grades_updated', handleCustom);
    window.addEventListener('focus', handleFocus);

    return () => {
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener('munyaka_grades_updated', handleCustom);
      window.removeEventListener('focus', handleFocus);
    };
  }, []);

  // ── Strict grade ordering ───────────────────────────────────────────────
  // Rendered in canonical sequence: PP1 → PP2 → Grade 1 → … → Grade 9.
  // Any custom user-added grade not in GRADE_ORDER is pushed to the end
  // and sorted alphabetically. The sortGrades() helper from
  // @/utils/gradeSort enforces this via index lookup against GRADE_ORDER.
  const sortedGrades = useMemo(() => {
    return sortGrades(grades);
  }, [grades]);

  const normalizeGradeKey = (name: string) => normalizeKey(name);

  // Canonical display name for a grade input: prefixes "Grade " when the
  // user typed just a number ("1" -> "Grade 1"), then applies automatic
  // word capitalization. Duplicate checks MUST run against this formatted
  // name — checking the raw input let "1" slip past an existing "Grade 1".
  const formatGradeName = (raw: string): string => {
    const trimmed = String(raw || '').trim();
    if (!trimmed) return '';
    const withPrefix = /^grade\s/i.test(trimmed) || /^(pp\d)/i.test(trimmed)
      ? trimmed
      : `Grade ${trimmed}`;
    return capitalizeWords(withPrefix);
  };

  // The existing grade (if any) that the current input would duplicate.
  // Compares the FORMATTED name case-insensitively against all grades.
  const duplicateGrade = useMemo(() => {
    const formatted = formatGradeName(newGradeName);
    if (!formatted) return null;
    const norm = normalizeGradeKey(formatted);
    return grades.find(g => normalizeGradeKey(g.name) === norm) || null;
  }, [newGradeName, grades]);

  const duplicateGradeExists = duplicateGrade !== null;

  // Briefly highlights a grade card (ring + scroll into view) so users can
  // see the existing entry when a duplicate creation is blocked.
  const [highlightedGradeId, setHighlightedGradeId] = useState<string>("");
  const highlightGradeCard = (gradeId: string) => {
    setHighlightedGradeId(gradeId);
    requestAnimationFrame(() => {
      document
        .getElementById(`grade-card-${gradeId}`)
        ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
    window.setTimeout(() => setHighlightedGradeId(""), 2500);
  };

  const selectedParentGrade = useMemo(() => {
    return grades.find(g => g.id === selectedGradeId);
  }, [selectedGradeId, grades]);

  const duplicateStreamExists = useMemo(() => {
    const trimmed = String(newStreamName || '').trim();
    if (!trimmed || !selectedParentGrade) return false;
    return selectedParentGrade.streams.some(
      s => keysEqual(s.name, trimmed)
    );
  }, [newStreamName, selectedParentGrade]);

  const handleAddGrade = () => {
    const trimmedName = String(newGradeName || '').trim();
    if (!trimmedName) {
      showError("Please enter a grade name.");
      return;
    }

    // Format FIRST ("1" -> "Grade 1"), then duplicate-check the formatted
    // name case-insensitively — this closes the bypass where a bare number
    // created a second "Grade 1" card.
    const formattedName = formatGradeName(trimmedName);
    const existing = grades.find(
      g => normalizeGradeKey(g.name) === normalizeGradeKey(formattedName),
    );
    if (existing) {
      setIsGradeOpen(false);
      setNewGradeName("");
      showWarning(`${existing.name} already exists.`);
      highlightGradeCard(existing.id);
      return;
    }

    const newGrade: Grade = {
      id: `g-${Date.now()}`,
      name: formattedName,
      category: newGradeCategory,
      streams: [],
      studentsCount: 0,
      streamCount: 0
    };

    setGrades([...grades, newGrade]);
    setIsGradeOpen(false);
    setNewGradeName("");
    showSuccess(`Successfully created ${formattedName}!`);
  };

  const handleAddStream = () => {
    const trimmedStreamName = String(newStreamName || '').trim();

    if (!selectedGradeId) {
      showError("Please select a grade level.");
      return;
    }
    if (!trimmedStreamName) {
      showError("Please enter a stream name.");
      return;
    }

    // Save-time re-check (case-insensitive, within this grade only) so a
    // duplicate can never slip in even if state changed while the modal
    // was open. The same stream name in a DIFFERENT grade stays allowed.
    const parentNow = grades.find(g => g.id === selectedGradeId);
    const existingStreamNow = parentNow?.streams.find(
      s => keysEqual(s.name, trimmedStreamName),
    );
    if (existingStreamNow && parentNow) {
      const existingStream = existingStreamNow;
      setIsStreamOpen(false);
      showWarning(
        `${existingStream.name} stream already exists in ${parentNow.name}.`,
      );
      highlightGradeCard(parentNow.id);
      return;
    }

    if (duplicateStreamExists && selectedParentGrade) {
      const existingStream = selectedParentGrade.streams.find(
        s => keysEqual(s.name, trimmedStreamName),
      );
      setIsStreamOpen(false);
      showWarning(
        `${existingStream?.name || capitalizeWords(trimmedStreamName)} stream already exists in ${selectedParentGrade.name}.`,
      );
      highlightGradeCard(selectedParentGrade.id);
      return;
    }

    const studentsCount = parseInt(newStreamStudents) || 0;
    const capitalizedStreamName = capitalizeWords(trimmedStreamName);
    const updatedGrades = grades.map(grade => {
      if (grade.id === selectedGradeId) {
        const newStream: Stream = {
          id: `s-${Date.now()}`,
          name: capitalizedStreamName,
          teacher: String(newStreamTeacher || '').trim() || "Unassigned",
          studentsCount
        };
        return { ...grade, streams: [...grade.streams, newStream] };
      }
      return grade;
    });

    setGrades(updatedGrades);
    setIsStreamOpen(false);
    setSelectedGradeId("");
    setNewStreamName("");
    setNewStreamTeacher("");
    setNewStreamStudents("");
    showSuccess(`Successfully added ${capitalizedStreamName} stream!`);
  };

  const handleOpenEditStream = (gradeId: string, stream: Stream) => {
    setEditingGradeId(gradeId);
    setEditingStreamId(stream.id);
    setEditStreamName(stream.name);
    setEditStreamTeacher(stream.teacher === "Unassigned" ? "" : stream.teacher);
    setEditStreamStudents(String(stream.studentsCount));
    setIsEditStreamOpen(true);
  };

  const handleUpdateStream = () => {
    const trimmedName = String(editStreamName || '').trim();
    if (!editingGradeId || !editingStreamId) return;
    if (!trimmedName) {
      showError("Please enter a stream name.");
      return;
    }

    const parentGrade = grades.find(g => g.id === editingGradeId);
    if (parentGrade) {
      const duplicate = parentGrade.streams.some(
        s => s.id !== editingStreamId && keysEqual(s.name, trimmedName)
      );
      if (duplicate) {
        showWarning(`Stream "${capitalizeWords(trimmedName)}" already exists in ${parentGrade.name}.`);
        return;
      }
    }

    const studentsCount = parseInt(editStreamStudents) || 0;
    const capitalizedName = capitalizeWords(trimmedName);
    const updatedGrades = grades.map(grade => {
      if (grade.id === editingGradeId) {
        const updatedStreams = grade.streams.map(stream => {
          if (stream.id === editingStreamId) {
            return {
              ...stream,
              name: capitalizedName,
              teacher: String(editStreamTeacher || '').trim() || "Unassigned",
              studentsCount
            };
          }
          return stream;
        });
        return { ...grade, streams: updatedStreams };
      }
      return grade;
    });

    setGrades(updatedGrades);
    setIsEditStreamOpen(false);
    setEditingGradeId("");
    setEditingStreamId("");
    showSuccess(`Successfully updated ${capitalizedName} stream!`);
  };

  const requestDelete = (type: 'grade' | 'stream', gradeId: string, streamId?: string) => {
    setPendingDelete({ type, gradeId, streamId });
    setAuthPassword("");
    setAuthError("");
    setIsAuthOpen(true);
  };

  const handleVerifyAuth = async () => {
    if (!String(authPassword || '').trim()) {
      setAuthError("Password is required");
      return;
    }

    setIsVerifying(true);
    await new Promise(r => setTimeout(r, 800));

    // Dynamically verify against the password configured in
    // Security & Authentication (read fresh at verification time).
    if (verifyActiveAdminPassword(authPassword)) {
      executeDelete();
      setIsAuthOpen(false);
      showSuccess(`${pendingDelete?.type === 'grade' ? 'Grade' : 'Stream'} deleted successfully.`);
    } else {
      setAuthError("Invalid admin password");
      showError("Authorization failed");
    }
    setIsVerifying(false);
  };

  const executeDelete = async () => {
    if (!pendingDelete) return;

    // Unified cascading delete: tombstones the grade/stream id, scrubs
    // local mirrors, queues the 4-segment Firestore delete
    // (`schools/munyaka-primary-js/grades/<id>`), cleans hashes, and
    // fires reactive events so every screen updates instantly.
    if (pendingDelete.type === 'grade') {
      const target = grades.find(g => g.id === pendingDelete.gradeId);
      await deleteEntity('grades', pendingDelete.gradeId, { record: target });
      setGrades(grades.filter(g => g.id !== pendingDelete.gradeId));
    } else if (pendingDelete.type === 'stream' && pendingDelete.streamId) {
      const parent = grades.find(g => g.id === pendingDelete.gradeId);
      const targetStream = parent?.streams.find(s => s.id === pendingDelete.streamId);
      await deleteEntity('streams', pendingDelete.streamId, { record: targetStream });
      setGrades(grades.map(g =>
        g.id === pendingDelete.gradeId
          ? { ...g, streams: g.streams.filter(s => s.id !== pendingDelete.streamId) }
          : g
      ));
    }
    setPendingDelete(null);
  };

  const handleCloseAuth = () => {
    setIsAuthOpen(false);
    setPendingDelete(null);
    setAuthPassword("");
    setAuthError("");
  };

  return (
    <div className="w-full max-w-full overflow-x-hidden px-4 py-3 space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500 pb-20">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 action-bar">
        <div className="flex items-center gap-3">
          <BackButton parentPath="/" />
          <div>
            <h1 className="text-3xl font-bold tracking-tight text-slate-900">Grades & Streams</h1>
            <p className="text-muted-foreground">Configure school classes, streams, and assign class teachers.</p>
          </div>
        </div>
        <div className="flex gap-2">
          <Button
            variant="outline"
            className="rounded-2xl border-slate-200 gap-2 disabled:opacity-50"
            onClick={() => setIsStreamOpen(true)}
            disabled={grades.length === 0}
          >
            <Plus size={18} /> Add Stream
          </Button>
          <Button
            className="rounded-2xl shadow-lg shadow-indigo-100 bg-indigo-600 hover:bg-indigo-700 gap-2"
            onClick={() => setIsGradeOpen(true)}
          >
            <Layers size={18} /> Add Grade Level
          </Button>
        </div>
      </div>

      {/* Empty state — shown when the user has not yet added any grade */}
      {grades.length === 0 && (
        <Card className="border-none shadow-sm rounded-3xl bg-white p-12 text-center">
          <div className="flex flex-col items-center gap-4 max-w-md mx-auto">
            <div className="p-4 bg-indigo-50 rounded-full">
              <Layers className="w-10 h-10 text-indigo-500" />
            </div>
            <h3 className="text-lg font-bold text-slate-900">No Custom Grades Yet</h3>
            <p className="text-sm text-slate-500">
              You haven't created any grade levels yet. Click
              <span className="font-bold text-indigo-600">"Add Grade Level"</span>
              above to start building your school's structure.
            </p>
            <Button
              onClick={() => setIsGradeOpen(true)}
              className="mt-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold gap-2"
            >
              <Plus size={18} /> Add Your First Grade
            </Button>
          </div>
        </Card>
      )}

      <div className="grid grid-cols-1 gap-8">
        {sortedGrades.map((grade, gradeIdx) => (
          <Card
            key={`${grade.id ?? grade.name ?? 'grade'}-${gradeIdx}`}
            id={`grade-card-${grade.id}`}
            className={cn(
              "border-none shadow-sm rounded-[2rem] bg-white overflow-hidden group transition-shadow duration-300",
              highlightedGradeId === grade.id && "ring-4 ring-amber-400 shadow-lg shadow-amber-100",
            )}
          >
            <CardHeader className="p-8 border-b bg-slate-50/40 flex flex-row items-center justify-between flex-wrap gap-4">
              <div>
                <div className="flex items-center gap-3">
                  <CardTitle className="text-2xl font-black text-slate-900">{grade.name}</CardTitle>
                  <Badge className="bg-indigo-50 text-indigo-700 font-bold">{grade.category || 'Primary'}</Badge>
                </div>
                <CardDescription className="mt-1">
                  Total Streams: {grade.streams.length} • Total Learners: {grade.streams.reduce((acc, s) => acc + (s.studentsCount || 0), 0)}
                </CardDescription>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-indigo-600 font-bold rounded-xl hover:bg-indigo-50"
                  onClick={() => { setSelectedGradeId(grade.id); setIsStreamOpen(true); }}
                >
                  <Plus size={16} className="mr-1" /> Add Stream
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="rounded-xl text-slate-300 hover:text-red-500 hover:bg-red-50 h-9 w-9"
                  onClick={() => requestDelete('grade', grade.id)}
                  title="Delete grade"
                >
                  <Trash2 size={16} />
                </Button>
              </div>
            </CardHeader>
            <CardContent className="p-8">
              {grade.streams.length === 0 ? (
                <div className="border-2 border-dashed border-slate-200 rounded-3xl p-8 text-center">
                  <p className="text-sm font-bold text-slate-500">
                    No streams created yet for {grade.name}.
                  </p>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="mt-3 text-indigo-600 font-bold"
                    onClick={() => { setSelectedGradeId(grade.id); setIsStreamOpen(true); }}
                  >
                    <Plus size={14} className="mr-1" /> Add the first stream
                  </Button>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
                  {grade.streams.map((stream, streamIdx) => (
                    <div
                      key={`${grade.id ?? 'grade'}-${stream.id ?? stream.name ?? 'stream'}-${streamIdx}`}
                      className="p-4 rounded-2xl border border-slate-100 bg-slate-50/50 hover:bg-slate-50 transition-all relative group/stream"
                    >
                      <div className="flex justify-between items-start mb-3">
                        <div>
                          <h4 className="text-base font-bold text-slate-900">{stream.name} Stream</h4>
                        </div>
                        <div className="flex items-center gap-1">
                          <Button
                            variant="ghost"
                            size="icon"
                            className="rounded-full text-slate-300 hover:text-indigo-600 hover:bg-indigo-50 h-7 w-7"
                            onClick={() => handleOpenEditStream(grade.id, stream)}
                            title="Edit stream"
                          >
                            <Edit2 size={13} />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="rounded-full text-slate-300 hover:text-red-500 hover:bg-red-50 h-7 w-7"
                            onClick={() => requestDelete('stream', grade.id, stream.id)}
                            title="Delete stream"
                          >
                            <Trash2 size={13} />
                          </Button>
                        </div>
                      </div>
                      <div
                        onClick={() => handleOpenEditStream(grade.id, stream)}
                        className="space-y-2 pt-3 border-t border-slate-100 cursor-pointer group-hover/stream:bg-indigo-50/20 transition-colors rounded-xl p-1.5 -mx-1.5 text-xs"
                      >
                        <div className="flex items-center gap-2 text-slate-600">
                          <User size={14} className="text-slate-400 shrink-0" />
                          <span className="font-medium truncate">
                            Teacher: <strong className="text-slate-800">{stream.teacher || 'Unassigned'}</strong>
                          </span>
                        </div>
                        <div className="flex items-center gap-2 text-slate-600">
                          <Users size={14} className="text-slate-400 shrink-0" />
                          <span className="font-medium">
                            Students: <strong className="text-slate-800">{stream.studentsCount || 0} Learners</strong>
                          </span>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Grade Modal */}
      <Modal
        isOpen={isGradeOpen}
        onClose={() => setIsGradeOpen(false)}
        title="Add Grade Level"
        description="Create a new academic grade level for the school."
        footer={
          <>
            <Button variant="ghost" className="rounded-xl font-bold" onClick={() => setIsGradeOpen(false)}>Cancel</Button>
            <Button
              className="rounded-xl bg-indigo-600 hover:bg-indigo-700 font-bold px-8 shadow-lg shadow-indigo-100 disabled:opacity-50"
              onClick={handleAddGrade}
              disabled={!String(newGradeName || '').trim() || duplicateGradeExists}
            >
              Create Grade
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="space-y-2">
            <Label>Grade Name</Label>
            <Input
              value={newGradeName}
              onChange={(e) => setNewGradeName(e.target.value)}
              onBlur={(e) => setNewGradeName(capitalizeWords(e.target.value))}
              placeholder="e.g. Grade 9"
              className={cn("rounded-xl h-12", duplicateGradeExists && "border-red-500 focus-visible:ring-red-500")}
            />
            {duplicateGradeExists && duplicateGrade && (
              <p className="text-xs font-bold text-red-500 flex items-center gap-1 mt-1">
                <AlertCircle size={13} /> {duplicateGrade.name} already exists.
              </p>
            )}
          </div>
          <div className="space-y-2">
            <Label>Category</Label>
            <Select value={newGradeCategory} onValueChange={(val: any) => setNewGradeCategory(val)}>
              <SelectTrigger className="rounded-xl h-12">
                <SelectValue placeholder="Select category" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="Pre-Primary">Pre-Primary</SelectItem>
                <SelectItem value="Primary">Primary</SelectItem>
                <SelectItem value="Junior School">Junior School</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
      </Modal>

      {/* Stream Modal */}
      <Modal
        isOpen={isStreamOpen}
        onClose={() => setIsStreamOpen(false)}
        title="Add Stream"
        description="Create a new stream/class group under a grade level."
        footer={
          <>
            <Button variant="ghost" className="rounded-xl font-bold" onClick={() => setIsStreamOpen(false)}>Cancel</Button>
            <Button
              className="rounded-xl bg-indigo-600 hover:bg-indigo-700 font-bold px-8 shadow-lg shadow-indigo-100 disabled:opacity-50"
              onClick={handleAddStream}
              disabled={!selectedGradeId || !String(newStreamName || '').trim() || duplicateStreamExists}
            >
              Add Stream
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="space-y-2">
            <Label>Select Grade Level</Label>
            <Select
              value={selectedGradeId}
              onValueChange={setSelectedGradeId}
              disabled={grades.length === 0}
            >
              <SelectTrigger className="rounded-xl h-12">
                <SelectValue placeholder={grades.length === 0 ? "Create a grade first" : "Choose grade"} />
              </SelectTrigger>
              <SelectContent>
                {sortedGrades.map((g, gIdx) => (
                  <SelectItem key={`${g.id ?? g.name ?? 'grade'}-${gIdx}`} value={g.id}>{g.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label>Stream Name</Label>
            <Input
              value={newStreamName}
              onChange={(e) => setNewStreamName(e.target.value)}
              onBlur={(e) => setNewStreamName(capitalizeWords(e.target.value))}
              placeholder="e.g. Blue"
              className={cn("rounded-xl h-12", duplicateStreamExists && "border-red-500 focus-visible:ring-red-500")}
            />
            {duplicateStreamExists && selectedParentGrade && (
              <p className="text-xs font-bold text-red-500 flex items-center gap-1 mt-1">
                <AlertCircle size={13} /> Stream {newStreamName.trim()} already exists in this Grade!
              </p>
            )}
          </div>
          <div className="space-y-2">
            <Label>Class Teacher (Optional)</Label>
            <Input
              value={newStreamTeacher}
              onChange={(e) => setNewStreamTeacher(e.target.value)}
              placeholder="e.g. Jane Mwangi"
              className="rounded-xl h-12"
            />
          </div>
          <div className="space-y-2">
            <Label>Initial Student Count</Label>
            <Input
              type="number"
              min="0"
              value={newStreamStudents}
              onChange={(e) => setNewStreamStudents(e.target.value)}
              placeholder="e.g. 40"
              className="rounded-xl h-12"
            />
          </div>
        </div>
      </Modal>

      {/* Edit Stream Modal */}
      <Modal
        isOpen={isEditStreamOpen}
        onClose={() => setIsEditStreamOpen(false)}
        title="Edit Stream Details"
        description="Update stream name, assigned teacher, and student count."
        footer={
          <>
            <Button variant="ghost" className="rounded-xl font-bold" onClick={() => setIsEditStreamOpen(false)}>Cancel</Button>
            <Button
              className="rounded-xl bg-indigo-600 hover:bg-indigo-700 font-bold px-8 shadow-lg shadow-indigo-100"
              onClick={handleUpdateStream}
            >
              Save Changes
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="space-y-2">
            <Label>Stream Name</Label>
            <Input
              value={editStreamName}
              onChange={(e) => setEditStreamName(e.target.value)}
              onBlur={(e) => setEditStreamName(capitalizeWords(e.target.value))}
              placeholder="e.g. Blue"
              className="rounded-xl h-12"
            />
          </div>
          <div className="space-y-2">
            <Label>Class Teacher</Label>
            <Input
              value={editStreamTeacher}
              onChange={(e) => setEditStreamTeacher(e.target.value)}
              placeholder="e.g. Jane Mwangi"
              className="rounded-xl h-12"
            />
          </div>
          <div className="space-y-2">
            <Label>Total Student Count</Label>
            <Input
              type="number"
              min="0"
              value={editStreamStudents}
              onChange={(e) => setEditStreamStudents(e.target.value)}
              placeholder="e.g. 40"
              className="rounded-xl h-12"
            />
          </div>
        </div>
      </Modal>

      {/* Auth Modal for Deletion */}
      <Modal
        isOpen={isAuthOpen}
        onClose={handleCloseAuth}
        title="Admin Verification"
        description={`Please enter the admin password to delete this ${pendingDelete?.type}.`}
        footer={
          <>
            <Button variant="ghost" onClick={handleCloseAuth} className="rounded-xl font-bold flex-1">Cancel</Button>
            <Button
              className="rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold flex-1"
              onClick={handleVerifyAuth}
              disabled={isVerifying}
            >
              {isVerifying ? <Loader2 className="animate-spin mr-2" size={16} /> : null}
              Authorize Delete
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {authError && (
            <div className="p-3 bg-red-50 border border-red-100 rounded-xl flex items-center gap-2 text-red-600 text-xs font-bold animate-in slide-in-from-top-2">
              <AlertCircle size={14} /> {authError}
            </div>
          )}
          <div className="space-y-2">
            <Label className="text-xs font-black uppercase text-slate-400 tracking-widest">Admin Password</Label>
            <div className="relative">
              <Lock className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" size={16} />
              <Input
                type="password"
                value={authPassword}
                onChange={(e) => { setAuthPassword(e.target.value); if (authError) setAuthError(""); }}
                placeholder="••••••••"
                className="pl-10 rounded-xl h-12 bg-slate-50 border-none font-bold"
                autoFocus
              />
            </div>
          </div>
        </div>
      </Modal>
    </div>
  );
};

export default GradesStreams;