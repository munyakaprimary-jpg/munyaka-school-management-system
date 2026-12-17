"use client";

import React, { useState, useEffect, useMemo, useRef } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import Modal from "@/components/ui/Modal";
import BackButton from "@/components/ui/BackButton";
import AdminAuthModal from "@/components/common/AdminAuthModal";
import { Plus, Trash2, AlertTriangle, Search, Filter, CheckCircle2, XCircle, FileSpreadsheet, Pencil } from "lucide-react";
import { showSuccess, showError } from "@/utils/toast";
import { useAuth } from "@/context/AuthContext";
import { useNavigate } from "react-router-dom";
import { db } from "@/config/firebase";
import {
  collection,
  addDoc,
  doc,
  serverTimestamp,
  setDoc,
} from "firebase/firestore";
import { subscribeSharedExamTypes, readLocalExamTypes } from "@/services/sharedFirestoreListeners";
import { deleteEntity, useLiveRecords } from "@/services/cascadeDelete";
import { addTombstones } from "@/utils/deletedTombstones";
import { normalizeTermValue } from "@/utils/schoolSettings";

interface ExamType {
  id: string;
  title: string;
  term: string;
  academicYear: number;
  status: "Active" | "Closed";
  createdAt?: any;
  updatedAt?: any;
}

const TERMS = ["Term 1", "Term 2", "Term 3"];
const CURRENT_YEAR = new Date().getFullYear();
const YEAR_OPTIONS = Array.from({ length: 5 }, (_, i) => CURRENT_YEAR - 2 + i);

const ExamTypes = () => {
  const { user } = useAuth();
  const navigate = useNavigate();
  const isAdmin = user?.role === "admin";

  // Session-based RBAC for exam-type management. The route itself is
  // already gated by ProtectedRoute (valid session + `assessments`
  // module permission + allowedRoles), so an authenticated user with an
  // authorized role may add exam types directly — no secondary admin
  // password prompt. Unauthorized roles (students, parents, bursar,
  // librarian, store, support, etc.) are still blocked cleanly here.
  const canManageExamTypes = (() => {
    if (!user) return false;
    const role = String(user.role || "").trim().toLowerCase();
    const rbac = String((user as any).rbacRole || "").trim().toLowerCase();
    const title = String((user as any).title || "").trim().toLowerCase();
    const candidates = [role, rbac, title];
    const ADMIN_LIKE = [
      "admin", "owner", "developer", "super_admin", "superadmin",
      "school_admin", "administrator", "platform_owner",
      "hoi", "dhoi", "head of institution", "deputy head of institution",
      "head_teacher", "head teacher", "senior_teacher", "senior teacher",
    ];
    if (candidates.some((c) => ADMIN_LIKE.includes(c))) return true;
    // Authorized academic staff (teachers) may also create exam types.
    const ACADEMIC = [
      "teacher", "class_teacher", "subject_teacher", "ict_teacher",
      "lab_teacher", "class teacher", "subject teacher", "ict teacher",
      "lab teacher", "staff",
    ];
    if (candidates.some((c) => ACADEMIC.includes(c))) return true;
    return false;
  })();

  // LOCAL-FIRST: seed synchronously from localStorage AND defaultExamTypes so the
  // list renders instantly with all active exam types on first paint.
  const [examTypesRaw, setExamTypes] = useState<ExamType[]>(() => {
    try {
      const stored = readLocalExamTypes();
      const list = stored && stored.length > 0 ? stored : [
        { id: "mid_term", title: "Mid term", term: "Term 2", academicYear: CURRENT_YEAR, status: "Active" },
        { id: "term_3", title: "Term 3 Exam", term: "Term 3", academicYear: 2026, status: "Active" }
      ];
      return list.map((d: any) => ({
        id: d.id,
        title: d.title && !d.title.toLowerCase().startsWith('term:') ? d.title : (d.name || d.term ? `Exam (${d.term})` : "Exam Type"),
        term: normalizeTermValue(d.term) || d.term || "Term 1",
        academicYear: d.academicYear || d.year || CURRENT_YEAR,
        status: (d.status as "Active" | "Closed") || "Active",
        createdAt: d.createdAt,
        updatedAt: d.updatedAt,
      }));
    } catch (err) {
      console.error("Error reading initial exam types from local storage:", err);
      return [
        { id: "mid_term", title: "Mid term", term: "Term 2", academicYear: CURRENT_YEAR, status: "Active" },
        { id: "term_3", title: "Term: Term 3", term: "Term 3", academicYear: 2026, status: "Active" }
      ];
    }
  });
  // Reactive tombstone binding: deleted exam types disappear instantly.
  const examTypes = useLiveRecords("exam_types", examTypesRaw);
  console.log("ExamTypes render state:", { examTypesRawCount: examTypesRaw.length, examTypesLiveCount: examTypes.length, examTypes, filterTerm, filterStatus, searchTerm });
  const examTypesRef = useRef(examTypesRaw);
  examTypesRef.current = examTypesRaw;
  // Loading starts false: local state is already on screen. The flag is
  // only ever cleared (in finally) — it must never gate first render.
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Mirror of the raw list length for the subscription callbacks (avoids
  // setState-inside-updater side effects when deciding to surface errors).
  // Seeded from the same local mirror as the initial state above.
  const examTypesCountRef = useRef<number>(0);
  if (examTypesCountRef.current === 0 && examTypesRaw.length > 0) {
    examTypesCountRef.current = examTypesRaw.length;
  }

  // Filter states
  const [searchTerm, setSearchTerm] = useState("");
  const [filterTerm, setFilterTerm] = useState<string>("all");
  const [filterStatus, setFilterStatus] = useState<string>("all");

  // Modal states
  const [isOpen, setIsOpen] = useState(false);
  const [isDeleteOpen, setIsDeleteOpen] = useState(false);
  // Full exam-type record targeted for deletion (id + name/title) —
  // saved BEFORE the modal opens so the confirmation always shows the
  // real name. `name` mirrors `title` for records that carry either.
  const [examTypeToDelete, setExamTypeToDelete] = useState<{
    id: string;
    title: string;
    name: string;
  } | null>(null);
  // Guards against double-clicks on "Yes, Delete" only — never blocks
  // Cancel / X / backdrop / Escape (those always close immediately).
  const [isDeleting, setIsDeleting] = useState(false);

  // Admin password gate state
  const [adminAuthOpen, setAdminAuthOpen] = useState(false);
  const [pendingAction, setPendingAction] = useState<"add" | "edit" | "delete" | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);

  // Form states
  const [title, setTitle] = useState("");
  const [term, setTerm] = useState("Term 1");
  const [academicYear, setAcademicYear] = useState(CURRENT_YEAR);
  const [status, setStatus] = useState<"Active" | "Closed">("Active");

  // Shared exam_types hub (one governed pull for every page — see
  // sharedFirestoreListeners). LOCAL-FIRST: the hub replays the
  // localStorage mirror synchronously, so this effect never blocks
  // rendering on Firestore. The background pull refreshes when the
  // 5-minute cooldown allows and falls back silently to local data on
  // quota/offline errors. `loading` is cleared in `finally` on every
  // path so the spinner can never stick.
  useEffect(() => {
    let cancelled = false;
    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = subscribeSharedExamTypes(
        (docs) => {
          if (cancelled) return;
          try {
            const types: ExamType[] = docs.map((data) => ({
              id: data.id,
              title: data.title && !data.title.toLowerCase().startsWith('term:') ? data.title : (data.name || data.term ? `Exam (${data.term})` : "Exam Type"),
              term: normalizeTermValue(data.term) || data.term || "Term 1",
              academicYear: data.academicYear || data.year || CURRENT_YEAR,
              status: (data.status as "Active" | "Closed") || "Active",
              createdAt: data.createdAt,
              updatedAt: data.updatedAt,
            }));
            // Anti-wipe: an empty cloud payload must not erase the
            // locally cached list already on screen.
            if (types.length > 0) {
              examTypesCountRef.current = types.length;
              setExamTypes(types);
              try {
                localStorage.setItem("munyaka_exam_types", JSON.stringify(types));
                localStorage.setItem("exam_types", JSON.stringify(types));
                localStorage.setItem("examTypes", JSON.stringify(types));
              } catch {}
            } else if (examTypesCountRef.current === 0 && docs.length === 0) {
              // If cloud is empty and local was also empty, ensure default mock/stored exists
              const stored = readLocalExamTypes();
              if (stored && stored.length > 0) {
                const mappedStored = stored.map((data: any) => ({
                  id: data.id,
                  title: data.title && !data.title.toLowerCase().startsWith('term:') ? data.title : (data.name || data.term ? `Exam (${data.term})` : "Exam Type"),
                  term: normalizeTermValue(data.term) || data.term || "Term 1",
                  academicYear: data.academicYear || data.year || CURRENT_YEAR,
                  status: (data.status as "Active" | "Closed") || "Active",
                  createdAt: data.createdAt,
                  updatedAt: data.updatedAt,
                }));
                examTypesCountRef.current = mappedStored.length;
                setExamTypes(mappedStored);
              }
            }
            setError(null);
          } catch (mapErr) {
            console.error("Error mapping exam_types:", mapErr);
          } finally {
            if (!cancelled) setLoading(false);
          }
        },
        (err) => {
          if (cancelled) return;
          try {
            console.error("Error listening to exam_types:", err);
            // Only surface an error when there is nothing local to show;
            // otherwise keep rendering the cached list.
            if (examTypesCountRef.current === 0) {
              setError("Failed to load exam types. Please check your connection.");
            }
          } finally {
            if (!cancelled) setLoading(false);
          }
        }
      );
    } catch (err) {
      console.error("Failed to subscribe to exam_types:", err);
      if (!cancelled && examTypesCountRef.current === 0) {
        setError("Failed to load exam types. Please check your connection.");
      }
    } finally {
      if (!cancelled) setLoading(false);
    }

    return () => {
      cancelled = true;
      try { unsubscribe?.(); } catch { /* ignore */ }
    };
  }, []);

  // Filtered exam types
  const filteredExamTypes = useMemo(() => {
    return examTypes.filter((exam) => {
      const matchesSearch =
        !searchTerm ||
        exam.title.toLowerCase().includes(searchTerm.toLowerCase()) ||
        exam.term.toLowerCase().includes(searchTerm.toLowerCase()) ||
        String(exam.academicYear).includes(searchTerm);

      const matchesTerm = filterTerm === "all" || (normalizeTermValue(exam.term) || exam.term).toLowerCase() === (normalizeTermValue(filterTerm) || filterTerm).toLowerCase();
      const matchesStatus = filterStatus === "all" || (exam.status || "Active").toLowerCase() === filterStatus.toLowerCase();

      console.log("ExamType filter check:", { title: exam.title, term: exam.term, status: exam.status, matchesSearch, matchesTerm, matchesStatus, filterTerm, filterStatus });
      return matchesSearch && matchesTerm && matchesStatus;
    });
  }, [examTypes, searchTerm, filterTerm, filterStatus]);

  const handleAddExamType = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;

    // Session/RBAC gate (no secondary password prompt): the active
    // authenticated session + authorized role is sufficient. The route
    // is already ProtectedRoute-gated; this is the in-page defense.
    if (!canManageExamTypes) {
      showError("You do not have permission to create exam types.");
      return;
    }

    try {
      const examId = `exam_${Date.now()}`;
      const newExam: ExamType = {
        id: examId,
        title: title.trim(),
        term,
        academicYear,
        status,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      // Optimistic local-first update: show the new exam type instantly
      // and persist it to the localStorage mirror so the next open
      // renders from cache with zero cloud delay.
      const existing = examTypesRef.current;
      const next = [newExam, ...existing.filter((ex) => ex.id !== examId)];
      examTypesCountRef.current = next.length;
      setExamTypes(next);
      console.log("ExamType created successfully, updated local state:", { newExam, previousCount: existing.length, nextCount: next.length, next });
      try {
        localStorage.setItem("munyaka_exam_types", JSON.stringify(next));
        localStorage.setItem("exam_types", JSON.stringify(next));
        localStorage.setItem("examTypes", JSON.stringify(next));
        // Also update shared snapshot in sharedFirestoreListeners if possible
        console.log("LocalStorage updated successfully with exam types:", next.length);
      } catch (lsErr) {
        console.error("Error writing exam types to localStorage:", lsErr);
      }
        localStorage.setItem("munyaka_exam_types", JSON.stringify(next));
        localStorage.setItem("exam_types", JSON.stringify(next));
        localStorage.setItem("examTypes", JSON.stringify(next));
      } catch (lsErr) {
        console.error("Error writing exam types to localStorage:", lsErr);
      }

      // Also persist to Firestore via universal sync / setDoc
      try {
        const docRef = doc(db, "exam_types", examId);
        await setDoc(docRef, {
          title: title.trim(),
          term,
          academicYear,
          status,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }, { merge: true });
      } catch (fbErr) {
        console.error("Cloud sync exam type write queued:", fbErr);
      }

      setIsOpen(false);
      setTitle("");
      setTerm("Term 1");
      setAcademicYear(CURRENT_YEAR);
      setStatus("Active");
      showSuccess(`Successfully created exam type "${title.trim()}"!`);
    } catch (err) {
      console.error("Error creating exam type:", err);
      showError("Failed to create exam type. Please try again.");
    }
  };

  // Close the delete confirmation and clear the target — used by
  // Cancel, the X button, backdrop click, and Escape. Always runs
  // immediately; never gated on loading/deleting flags.
  const closeDeleteModal = () => {
    setIsDeleteOpen(false);
    setExamTypeToDelete(null);
  };

  const confirmDeleteExamType = async () => {
    const target = examTypeToDelete;
    // Validate the target id before doing anything.
    if (!target?.id) {
      closeDeleteModal();
      return;
    }
    if (isDeleting) return;

    if (!isAdmin) {
      showError("Only administrators can delete exam types.");
      closeDeleteModal();
      return;
    }

    const targetId = target.id;
    const targetName = target.title || target.name || "exam type";
    setIsDeleting(true);
    try {
      // 1. Tombstone FIRST (local-first): every future sync/pull
      //    filters this id out, so the record can never resurrect.
      try {
        addTombstones("exam_types", [targetId, target.title, target.name]);
      } catch { /* tombstone store is best-effort */ }

      // 2. Remove from local state + localStorage mirror immediately —
      //    the row disappears instantly, no cloud round-trip needed.
      const next = examTypesRef.current.filter((e) => e.id !== targetId);
      examTypesCountRef.current = next.length;
      setExamTypes(next);
      try {
        localStorage.setItem("munyaka_exam_types", JSON.stringify(next));
      } catch { /* quota — best effort */ }

      // 3. Queue the cascading Firestore deletion asynchronously
      //    (queueOnly): tombstones, scrubs IndexedDB + local mirrors,
      //    queues the 4-segment delete
      //    (`schools/munyaka-primary-js/exam_types/<id>`), cleans
      //    hashes. Fire-and-forget so quota (`resource-exhausted`) or
      //    offline status can never freeze the UI.
      void deleteEntity("exam_types", targetId, {
        record: target,
        includeTopLevel: true,
        queueOnly: true,
      }).catch((err) => {
        console.error("Background exam type delete failed:", err);
      });

      showSuccess(`Removed "${targetName}" successfully.`);
    } catch (err) {
      console.error("Error deleting exam type:", err);
      showError("Failed to delete exam type. Please try again.");
    } finally {
      // Always close cleanly — success, failure, or offline.
      setIsDeleting(false);
      closeDeleteModal();
    }
  };

  const handleSelectForMarksEntry = (exam: ExamType) => {
    // Store the selected exam type for marks entry
    localStorage.setItem(
      "munyaka_active_exam_type",
      JSON.stringify({
        id: exam.id,
        title: exam.title,
        term: exam.term,
        academicYear: exam.academicYear,
      })
    );
    // Also set the active term for the marks entry page
    localStorage.setItem("munyaka_active_term", normalizeTermValue(exam.term) || exam.term);
    navigate("/assessments");
  };

  // Add: authorized users (valid session + role) open the form
  // directly — no secondary admin password prompt. Delete keeps the
  // admin password gate (destructive action), with the FULL exam-type
  // record (id + name/title) saved into `examTypeToDelete` BEFORE the
  // auth modal opens so the confirmation shows the actual name.
  const requireAdminAuth = (
    action: "add" | "edit" | "delete",
    payload?: { id: string; title?: string; name?: string }
  ) => {
    if (action === "add") {
      if (!canManageExamTypes) {
        showError("You do not have permission to add exam types.");
        return;
      }
      setIsOpen(true);
      return;
    }
    if (!isAdmin) {
      showError("Only administrators can manage exam types.");
      return;
    }
    setPendingAction(action);
    if (action === "delete" && payload?.id) {
      const displayName = payload.title || payload.name || "";
      setExamTypeToDelete({
        id: payload.id,
        title: displayName,
        name: payload.name || displayName,
      });
    }
    setAdminAuthOpen(true);
  };

  // AdminAuthModal calls onSuccess() and THEN onClose() on a successful
  // verification. Without this flag, handleAdminAuthClose would wipe
  // `examTypeToDelete` immediately after success — leaving the delete
  // confirmation showing "" and "Yes, Delete" with no target. The ref
  // (mutated synchronously) tells the close handler to keep the target
  // on the success path only; a genuine Cancel/X/backdrop/Escape still
  // clears it.
  const keepDeleteTargetRef = useRef(false);

  const handleAdminAuthSuccess = () => {
    if (pendingAction === "delete" && examTypeToDelete?.id) {
      keepDeleteTargetRef.current = true;
      setIsDeleteOpen(true);
    }
    setPendingAction(null);
  };

  const handleAdminAuthClose = () => {
    setAdminAuthOpen(false);
    setPendingAction(null);
    if (keepDeleteTargetRef.current) {
      keepDeleteTargetRef.current = false;
    } else {
      setExamTypeToDelete(null);
    }
  };

  const clearFilters = () => {
    setSearchTerm("");
    setFilterTerm("all");
    setFilterStatus("all");
  };

  const hasActiveFilters = searchTerm || filterTerm !== "all" || filterStatus !== "all";

  // NOTE: there is deliberately NO full-page loading gate here. The
  // view renders instantly from local state/localStorage (seeded above)
  // and the background hub refresh updates it in place. `loading` is
  // retained only as a non-blocking flag (cleared in finally) so a
  // throttled/offline/quota-exhausted cloud read can never trap the
  // page on a spinner again.

  return (
    <div className="w-full max-w-full overflow-x-hidden px-4 py-3 space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500 pb-20">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 action-bar">
        <div className="flex items-center gap-3">
          <BackButton parentPath="/" />
          <div>
            <h1 className="text-3xl font-bold tracking-tight text-slate-900">Exam Types</h1>
            <p className="text-muted-foreground">
              Configure and manage assessed exam types and their grading baselines.
            </p>
          </div>
        </div>
        {canManageExamTypes && (
          <Button
            className="rounded-2xl gap-2 h-11 px-6 shadow-lg shadow-indigo-100 bg-indigo-600 hover:bg-indigo-700"
            onClick={() => requireAdminAuth("add")}
          >
            <Plus size={18} /> Add Exam Type
          </Button>
        )}
      </div>

      {/* Non-blocking error notice — only shown when there is nothing
          local to display; never replaces the list. */}
      {error && examTypes.length === 0 && (
        <Card className="border-red-200 bg-red-50">
          <CardContent className="p-4 flex flex-col sm:flex-row items-center justify-between gap-3">
            <p className="text-red-700 text-sm flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" /> {error}
            </p>
            <Button
              variant="outline"
              className="rounded-xl shrink-0"
              onClick={() => window.location.reload()}
            >
              Retry
            </Button>
          </CardContent>
        </Card>
      )}

      {/* Search & Filter Bar */}
      <Card className="border-none shadow-sm rounded-[1.5rem] bg-white">
        <CardContent className="p-6">
          <div className="flex flex-col md:flex-row gap-4 items-start md:items-center">
            <div className="relative flex-1 max-w-md">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
              <Input
                placeholder="Search by title, term, or year..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="pl-9 h-11 rounded-xl border-slate-200"
              />
            </div>
            <div className="flex flex-wrap gap-3">
              <Select value={filterTerm} onValueChange={setFilterTerm}>
                <SelectTrigger className="w-[180px] h-11 rounded-xl border-slate-200">
                  <SelectValue placeholder="All Terms" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Terms</SelectItem>
                  {TERMS.map((t) => (
                    <SelectItem key={t} value={t}>
                      {t}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select value={filterStatus} onValueChange={setFilterStatus}>
                <SelectTrigger className="w-[180px] h-11 rounded-xl border-slate-200">
                  <SelectValue placeholder="All Statuses" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Statuses</SelectItem>
                  <SelectItem value="Active">Active</SelectItem>
                  <SelectItem value="Closed">Closed</SelectItem>
                </SelectContent>
              </Select>
              {hasActiveFilters && (
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-11 w-11 rounded-xl text-slate-500 hover:text-red-600 hover:bg-red-50"
                  onClick={clearFilters}
                  title="Clear filters"
                >
                  <XCircle size={18} />
                </Button>
              )}
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Exam Types Grid */}
      {filteredExamTypes.length === 0 ? (
        <Card className="border-none shadow-sm rounded-[1.5rem] bg-white">
          <CardContent className="p-12 text-center">
            <FileSpreadsheet className="w-16 h-16 text-slate-300 mx-auto mb-4" />
            <h3 className="text-lg font-semibold text-slate-700 mb-2">
              {examTypes.length === 0 ? "No exam types found" : "No matching exam types"}
            </h3>
            <p className="text-slate-500 mb-6">
              {examTypes.length === 0
                ? "Get started by creating your first exam type."
                : "Try adjusting your search or filters."}
            </p>
            {canManageExamTypes && examTypes.length === 0 && (
              <Button
                className="rounded-xl bg-indigo-600 hover:bg-indigo-700 font-bold px-8 shadow-lg shadow-indigo-100"
                onClick={() => requireAdminAuth("add")}
              >
                <Plus size={18} className="mr-2" /> Create Exam Type
              </Button>
            )}
          </CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {filteredExamTypes.map((exam) => (
            <Card
              key={exam.id}
              className="border-none shadow-sm hover:shadow-md transition-all rounded-[1.5rem] bg-white group relative"
            >
              <CardContent className="p-6 flex flex-col h-full justify-between">
                <div>
                  <div className="flex justify-between items-start mb-4">
                    <Badge
                      className={
                        exam.status === "Active"
                          ? "bg-emerald-50 text-emerald-700 font-bold"
                          : "bg-slate-100 text-slate-700 font-bold"
                      }
                    >
                      {exam.status}
                    </Badge>
                    {isAdmin && (
                      <div className="flex items-center gap-1">
                        <Button
                          variant="ghost"
                          size="icon"
                          className="rounded-full text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 h-9 w-9"
                          onClick={() => requireAdminAuth("edit", { id: exam.id, title: exam.title })}
                          title="Edit exam type"
                        >
                          <Pencil size={16} />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="rounded-full text-slate-400 hover:text-red-600 hover:bg-red-50 h-9 w-9"
                          onClick={() =>
                            requireAdminAuth("delete", {
                              id: exam.id,
                              title: exam.title,
                              name: exam.title,
                            })
                          }
                          title="Delete exam type"
                        >
                          <Trash2 size={16} />
                        </Button>
                      </div>
                    )}
                  </div>
                  <h4 className="text-lg font-bold text-slate-900 group-hover:text-indigo-600 transition-colors">
                    {exam.title}
                  </h4>
                  <div className="flex flex-wrap gap-3 mt-3 text-sm text-slate-500">
                    <span className="flex items-center gap-1">
                      <span className="font-medium text-slate-700">Term:</span>
                      {normalizeTermValue(exam.term) || exam.term}
                    </span>
                    <span className="flex items-center gap-1">
                      <span className="font-medium text-slate-700">Year:</span>
                      {exam.academicYear}
                    </span>
                  </div>
                </div>
                <div className="pt-4 border-t border-slate-50 flex flex-col gap-2 mt-auto">
                  {exam.status === "Active" && (
                    <Button
                      className="w-full rounded-xl bg-gradient-to-r from-indigo-500 to-purple-600 hover:from-indigo-600 hover:to-purple-700 text-white font-semibold shadow-sm gap-2"
                      onClick={() => handleSelectForMarksEntry(exam)}
                    >
                      <CheckCircle2 size={16} /> Select for Marks Entry
                    </Button>
                  )}
                  {exam.status === "Closed" && (
                    <Button
                      variant="outline"
                      className="w-full rounded-xl text-slate-500 border-slate-200 hover:bg-slate-50"
                      disabled
                    >
                      <XCircle size={16} className="mr-2" /> Closed — Not Available
                    </Button>
                  )}
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {/* Add Exam Type Modal */}
      <Modal
        isOpen={isOpen}
        onClose={() => setIsOpen(false)}
        title="Add Exam Type"
        description="Create a new assessment type for grading."
        footer={
          <>
            <Button variant="ghost" className="rounded-xl font-bold" onClick={() => setIsOpen(false)}>
              Cancel
            </Button>
            <Button
              className="rounded-xl bg-indigo-600 hover:bg-indigo-700 font-bold px-8 shadow-lg shadow-indigo-100"
              onClick={handleAddExamType}
              disabled={!title.trim()}
            >
              Add Exam Type
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="space-y-2">
            <Label>Exam Type Title</Label>
            <Input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Term 1 Opener Exam, Mid-Term Assessment, End of Term Exam"
              className="rounded-xl h-12"
            />
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label>Term</Label>
              <Select value={term} onValueChange={setTerm}>
                <SelectTrigger className="rounded-xl h-12">
                  <SelectValue placeholder="Select Term" />
                </SelectTrigger>
                <SelectContent>
                  {TERMS.map((t) => (
                    <SelectItem key={t} value={t}>
                      {t}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Academic Year</Label>
              <Select value={String(academicYear)} onValueChange={(v) => setAcademicYear(parseInt(v))}>
                <SelectTrigger className="rounded-xl h-12">
                  <SelectValue placeholder="Select Year" />
                </SelectTrigger>
                <SelectContent>
                  {YEAR_OPTIONS.map((y) => (
                    <SelectItem key={String(y)} value={String(y)}>
                      {y}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="space-y-2">
            <Label>Status</Label>
            <Select value={status} onValueChange={(val: string) => setStatus(val as "Active" | "Closed")}>
              <SelectTrigger className="rounded-xl h-12">
                <SelectValue placeholder="Select Status" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="Active">Active</SelectItem>
                <SelectItem value="Closed">Closed</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
      </Modal>

      {/* Delete Confirmation Modal — Cancel / X / backdrop / Escape all
          route through closeDeleteModal (reset target + close, never
          blocked by loading flags). */}
      <Modal
        isOpen={isDeleteOpen}
        onClose={closeDeleteModal}
        title="Delete Exam Type?"
        footer={
          <>
            <Button variant="ghost" className="rounded-xl font-bold flex-1" onClick={closeDeleteModal}>
              Cancel
            </Button>
            <Button
              className="rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold flex-1"
              onClick={confirmDeleteExamType}
              disabled={isDeleting}
            >
              {isDeleting ? "Deleting…" : "Yes, Delete"}
            </Button>
          </>
        }
      >
        <div className="flex flex-col items-center text-center space-y-4">
          <div className="w-16 h-16 bg-red-50 text-red-600 rounded-full flex items-center justify-center">
            <AlertTriangle size={32} />
          </div>
          <p className="text-slate-500">
            Are you sure you want to delete{" "}
            <strong className="text-slate-800">
              "{examTypeToDelete?.title || examTypeToDelete?.name || "this exam type"}"
            </strong>
            ? This action cannot be undone.
          </p>
        </div>
      </Modal>

      {/* Admin Password Gate Modal — delete/edit only. Adding an exam
          type no longer routes through here (session/RBAC gated). */}
      <AdminAuthModal
        isOpen={adminAuthOpen}
        onClose={handleAdminAuthClose}
        onSuccess={handleAdminAuthSuccess}
        title="Admin Authorization Required"
        description={
          pendingAction === "edit"
            ? "Enter your admin password to edit this exam type."
            : "Enter your admin password to delete this exam type."
        }
      />
    </div>
  );
};

export default ExamTypes;
