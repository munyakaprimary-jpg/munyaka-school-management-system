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
import { Plus, Trash2, AlertTriangle, Search, CheckCircle2, XCircle, FileSpreadsheet, Pencil } from "lucide-react";
import { showSuccess, showError } from "@/utils/toast";
import { useAuth } from "@/context/AuthContext";
import { useNavigate } from "react-router-dom";
import { db } from "@/config/firebase";
import {
  doc,
  setDoc,
  serverTimestamp,
} from "firebase/firestore";
import { subscribeSharedExamTypes, readLocalExamTypes } from "@/services/sharedFirestoreListeners";
import { deleteEntity } from "@/services/cascadeDelete";
import { idbStore } from "@/services/idbStore";
import { addTombstones } from "@/utils/deletedTombstones";
import { normalizeTermValue } from "@/utils/schoolSettings";
import { writeAnalysisSelection } from "@/lib/analysisContext";

interface ExamType {
  id: string;
  title: string;
  term: string;
  academicYear: number;
  status: "Active" | "Closed";
  createdAt?: any;
  updatedAt?: any;
  dirty?: boolean;
}

const TERMS = ["Term 1", "Term 2", "Term 3"];
const CURRENT_YEAR = new Date().getFullYear();
const YEAR_OPTIONS = Array.from({ length: 5 }, (_, i) => CURRENT_YEAR - 2 + i);

const ExamTypes = () => {
  const { user } = useAuth();
  const navigate = useNavigate();
  const isAdmin = user?.role === "admin";

  // Session-based RBAC for exam-type management.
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
    const ACADEMIC = [
      "teacher", "class_teacher", "subject_teacher", "ict_teacher",
      "lab_teacher", "class teacher", "subject teacher", "ict teacher",
      "lab teacher", "staff",
    ];
    if (candidates.some((c) => ACADEMIC.includes(c))) return true;
    return false;
  })();

  // LOCAL-FIRST state & refs
  const [examTypesRaw, setExamTypesRaw] = useState<ExamType[]>(() => {
    try {
      const stored = readLocalExamTypes();
      const list = stored && stored.length > 0 ? stored : [];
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
      return [];
    }
  });

  const examTypes = examTypesRaw;
  const examTypesRef = useRef(examTypes);
  useEffect(() => {
    examTypesRef.current = examTypes;
  }, [examTypes]);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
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
  const [examTypeToDelete, setExamTypeToDelete] = useState<{
    id: string;
    title: string;
    name: string;
  } | null>(null);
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

  // ── IndexedDB hydration fallback (runs only when localStorage is empty) ──
  useEffect(() => {
    let cancelled = false;
    async function hydrateFromIdb() {
      if (examTypesRaw.length > 0) return; // localStorage already hydrated
      try {
        const records = await idbStore.getAll<any>("exam_types");
        if (records && records.length > 0 && !cancelled) {
          const types: ExamType[] = records.map((d: any) => ({
            id: d.id,
            title: d.title && !String(d.title).toLowerCase().startsWith("term:") ? d.title : (d.name || d.term ? `Exam (${d.term})` : "Exam Type"),
            term: normalizeTermValue(d.term) || d.term || "Term 1",
            academicYear: d.academicYear || d.year || CURRENT_YEAR,
            status: (d.status as "Active" | "Closed") || "Active",
            createdAt: d.createdAt,
            updatedAt: d.updatedAt,
          }));
          setExamTypesRaw(types);
          try {
            localStorage.setItem("munyaka_exam_types", JSON.stringify(types));
            localStorage.setItem("exam_types", JSON.stringify(types));
            localStorage.setItem("examTypes", JSON.stringify(types));
          } catch {}
        }
      } catch (err) {
        console.error("Error hydrating exam types from IndexedDB:", err);
      }
    }
    hydrateFromIdb();
    return () => {
      cancelled = true;
    };
  }, []);

  // Subscription sync
  useEffect(() => {
    let cancelled = false;
    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = subscribeSharedExamTypes(
        (docs) => {
            if (cancelled) return;
            try {
              if (docs.length > 0) {
                const incomingTypes: ExamType[] = docs.map((data) => ({
                  id: data.id,
                  title: data.title && !data.title.toLowerCase().startsWith('term:') ? data.title : (data.name || data.term ? `Exam (${data.term})` : "Exam Type"),
                  term: normalizeTermValue(data.term) || data.term || "Term 1",
                  academicYear: data.academicYear || data.year || CURRENT_YEAR,
                  status: (data.status as "Active" | "Closed") || "Active",
                  createdAt: data.createdAt,
                  updatedAt: data.updatedAt,
                }));
                // Defensive: never replace non-empty local data with a subset
                // that drops locally created exam types not yet in the cloud.
                const currentIds = new Set(examTypesRef.current.map((t) => t.id));
                const incomingIds = new Set(incomingTypes.map((t) => t.id));
                const missingLocalIds = [...currentIds].filter((id) => !incomingIds.has(id));
                const finalTypes =
                  missingLocalIds.length > 0 && examTypesRef.current.length > 0
                    ? [
                        ...incomingTypes,
                        ...examTypesRef.current.filter((t) => missingLocalIds.includes(t.id)),
                      ]
                    : incomingTypes;
                examTypesCountRef.current = finalTypes.length;
                setExamTypesRaw(finalTypes);
                try {
                  localStorage.setItem("munyaka_exam_types", JSON.stringify(finalTypes));
                  localStorage.setItem("exam_types", JSON.stringify(finalTypes));
                  localStorage.setItem("examTypes", JSON.stringify(finalTypes));
                } catch {}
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
      try { unsubscribe?.(); } catch {}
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

      return matchesSearch && matchesTerm && matchesStatus;
    });
  }, [examTypes, searchTerm, filterTerm, filterStatus]);

  const handleAddExamType = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;

    if (!canManageExamTypes) {
      showError("You do not have permission to create exam types.");
      return;
    }

    try {
      const examId = editingId || `exam_${Date.now()}`;
      const newExam: ExamType = {
        id: examId,
        title: title.trim(),
        term,
        academicYear,
        status,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        dirty: true,
      };

      const existing = examTypesRef.current;
      const next = editingId
        ? existing.map((ex) => (ex.id === editingId ? { ...newExam, dirty: false } : ex))
        : [newExam, ...existing.filter((ex) => ex.id !== examId)];

      // 1. Commit synchronously to localStorage BEFORE state update or modal close
      try {
        localStorage.setItem("munyaka_exam_types", JSON.stringify(next));
        localStorage.setItem("exam_types", JSON.stringify(next));
        localStorage.setItem("examTypes", JSON.stringify(next));
      } catch (lsErr) {
        console.error("Error writing exam types to localStorage:", lsErr);
      }

      // 2. Trigger IndexedDB persistence write immediately (durable across tab close)
      void idbStore.putMany("exam_types", next).catch((idbErr) => {
        console.error("Error writing exam types to IndexedDB:", idbErr);
      });

      // 3. Update React state
      examTypesCountRef.current = next.length;
      setExamTypesRaw(next);

      // 4. Close modal and reset form
      setIsOpen(false);
      setEditingId(null);
      setTitle("");
      setTerm("Term 1");
      setAcademicYear(CURRENT_YEAR);
      setStatus("Active");
      showSuccess(editingId ? `Successfully updated exam type!` : `Successfully created exam type "${newExam.title}"!`);

      if (typeof db !== 'undefined' && db) {
        setDoc(doc(db, "exam_types", examId), {
          title: newExam.title,
          term: newExam.term,
          academicYear: newExam.academicYear,
          status: newExam.status,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }, { merge: true }).catch((fbErr) => {
          console.error("Cloud sync exam type write queued:", fbErr);
        });
      }
    } catch (err: any) {
      console.error("Error creating/updating exam type:", err);
      showError(`Failed to save exam type: ${err?.message || err || "Please try again."}`);
    }
  };

  const closeDeleteModal = () => {
    setIsDeleteOpen(false);
    setExamTypeToDelete(null);
  };

  const confirmDeleteExamType = async () => {
    const target = examTypeToDelete;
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
      try {
        addTombstones("exam_types", [targetId, target.title, target.name]);
      } catch {}

      const next = examTypesRef.current.filter((e) => e.id !== targetId);
      examTypesCountRef.current = next.length;
      setExamTypesRaw(next);
      try {
        localStorage.setItem("munyaka_exam_types", JSON.stringify(next));
        localStorage.setItem("exam_types", JSON.stringify(next));
        localStorage.setItem("examTypes", JSON.stringify(next));
      } catch {}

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
      setIsDeleting(false);
      closeDeleteModal();
    }
  };

  const handleSelectForMarksEntry = (exam: ExamType) => {
    localStorage.setItem(
      "munyaka_active_exam_type",
      JSON.stringify({
        id: exam.id,
        title: exam.title,
        term: exam.term,
        academicYear: exam.academicYear,
      })
    );
    localStorage.setItem("munyaka_active_term", normalizeTermValue(exam.term) || exam.term);

    // Write the active selection into the shared analysis context so Results
    // Analysis opens pre-populated when launched from Assessments & Exams.
    writeAnalysisSelection({
      examTypeId: exam.id,
      examTypeTitle: exam.title,
      term: normalizeTermValue(exam.term) || exam.term,
      year: String(exam.academicYear),
      grade: "",
      stream: "",
      source: "assessments-exams",
    });

    navigate("/assessments");
  };

  const requireAdminAuth = (
    action: "add" | "edit" | "delete",
    payload?: { id: string; title?: string; name?: string; term?: string; academicYear?: number; status?: "Active" | "Closed" }
  ) => {
    if (action === "add") {
      if (!canManageExamTypes) {
        showError("You do not have permission to create exam types.");
        return;
      }
      setEditingId(null);
      setTitle("");
      setTerm("Term 1");
      setAcademicYear(CURRENT_YEAR);
      setStatus("Active");
      setIsOpen(true);
    } else if (action === "edit" && payload) {
      if (!canManageExamTypes) {
        showError("You do not have permission to edit exam types.");
        return;
      }
      setEditingId(payload.id);
      setTitle(payload.title || "");
      setTerm(payload.term || "Term 1");
      setAcademicYear(payload.academicYear || CURRENT_YEAR);
      setStatus(payload.status || "Active");
      setIsOpen(true);
    } else if (action === "delete" && payload) {
      if (!isAdmin) {
        setPendingAction("delete");
        setExamTypeToDelete({
          id: payload.id,
          title: payload.title || payload.name || "Exam Type",
          name: payload.name || payload.title || "Exam Type",
        });
        setAdminAuthOpen(true);
        return;
      }
      setExamTypeToDelete({
        id: payload.id,
        title: payload.title || payload.name || "Exam Type",
        name: payload.name || payload.title || "Exam Type",
      });
      setIsDeleteOpen(true);
    }
  };

  const handleAdminAuthSuccess = () => {
    setAdminAuthOpen(false);
    if (pendingAction === "delete" && examTypeToDelete) {
      setIsDeleteOpen(true);
    }
    setPendingAction(null);
  };

  return (
    <div className="space-y-6 pb-12">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <div className="flex items-center gap-3">
            <BackButton fallback="/dashboard" />
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">
              Exam Types Catalogue
            </h1>
          </div>
          <p className="text-sm text-slate-500 mt-1">
            Configure examination types, assessment periods, and grading catalogs for the academic year.
          </p>
        </div>
        {canManageExamTypes && (
          <Button
            onClick={() => requireAdminAuth("add")}
            className="bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm"
          >
            <Plus className="w-4 h-4 mr-2" />
            Add Exam Type
          </Button>
        )}
      </div>

      {/* Filters & Search */}
      <Card className="border-slate-200 shadow-sm">
        <CardContent className="p-4 sm:p-6">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
              <Input
                placeholder="Search exam types..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="pl-9 bg-white"
              />
            </div>
            <div>
              <Select value={filterTerm} onValueChange={setFilterTerm}>
                <SelectTrigger className="bg-white">
                  <SelectValue placeholder="Filter by term" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Terms</SelectItem>
                  {TERMS.map((t) => (
                    <SelectItem key={t} value={t}>{t}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Select value={filterStatus} onValueChange={setFilterStatus}>
                <SelectTrigger className="bg-white">
                  <SelectValue placeholder="Filter by status" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Statuses</SelectItem>
                  <SelectItem value="active">Active</SelectItem>
                  <SelectItem value="closed">Closed</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Exam Types Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
        {filteredExamTypes.map((exam) => (
          <Card key={exam.id} className="border-slate-200 shadow-sm hover:shadow-md transition-shadow flex flex-col justify-between bg-white">
            <CardHeader className="pb-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <CardTitle className="text-lg font-semibold text-slate-900">
                    {exam.title}
                  </CardTitle>
                  <div className="flex items-center gap-2 mt-2">
                    <Badge variant="secondary" className="bg-indigo-50 text-indigo-700 border-indigo-200">
                      {exam.term}
                    </Badge>
                    <Badge variant="outline" className="text-slate-600">
                      {exam.academicYear}
                    </Badge>
                  </div>
                </div>
                <Badge
                  className={
                    exam.status === "Active"
                      ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                      : "bg-slate-100 text-slate-600 border-slate-200"
                  }
                >
                  {exam.status === "Active" ? (
                    <CheckCircle2 className="w-3 h-3 mr-1 inline" />
                  ) : (
                    <XCircle className="w-3 h-3 mr-1 inline" />
                  )}
                  {exam.status}
                </Badge>
              </div>
            </CardHeader>
            <CardContent className="pt-0 flex flex-col gap-3">
              <div className="text-xs text-slate-400">
                ID: {exam.id}
              </div>
              <div className="flex items-center gap-2 pt-2 border-t border-slate-100">
                <Button
                  variant="default"
                  size="sm"
                  onClick={() => handleSelectForMarksEntry(exam)}
                  className="flex-1 bg-indigo-600 hover:bg-indigo-700 text-white text-xs"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5 mr-1.5" />
                  Enter Marks
                </Button>
                {canManageExamTypes && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => requireAdminAuth("edit", exam)}
                    className="text-slate-600 hover:text-indigo-600"
                    title="Edit Exam Type"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                  </Button>
                )}
                {isAdmin && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => requireAdminAuth("delete", exam)}
                    className="text-red-600 hover:text-red-700 hover:bg-red-50 border-red-200"
                    title="Delete Exam Type"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </Button>
                )}
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      {filteredExamTypes.length === 0 && (
        <Card className="border-dashed border-slate-300 bg-slate-50/50 py-12">
          <CardContent className="text-center">
            <AlertTriangle className="w-10 h-10 text-slate-400 mx-auto mb-3" />
            <h3 className="text-lg font-medium text-slate-700">No Exam Types Found</h3>
            <p className="text-sm text-slate-500 mt-1 max-w-sm mx-auto">
              {searchTerm || filterTerm !== "all" || filterStatus !== "all"
                ? "No exam types match your filter criteria. Try adjusting your search or filters."
                : "No exam types have been created yet. Click 'Add Exam Type' to get started."}
            </p>
            {canManageExamTypes && (!searchTerm && filterTerm === "all" && filterStatus === "all") && (
              <Button
                onClick={() => requireAdminAuth("add")}
                variant="outline"
                className="mt-4 border-indigo-200 text-indigo-600 hover:bg-indigo-50"
              >
                <Plus className="w-4 h-4 mr-2" />
                Add First Exam Type
              </Button>
            )}
          </CardContent>
        </Card>
      )}

      {/* Add / Edit Modal */}
      <Modal
        isOpen={isOpen}
        onClose={() => setIsOpen(false)}
        title={editingId ? "Edit Exam Type" : "Add New Exam Type"}
      >
        <form onSubmit={handleAddExamType} className="space-y-4 pt-2">
          <div>
            <Label htmlFor="title" className="text-sm font-medium text-slate-700">
              Exam Type Title *
            </Label>
            <Input
              id="title"
              placeholder="e.g. Mid Term, End Term, Opener Exam"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              required
              className="mt-1 bg-white"
            />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label htmlFor="term" className="text-sm font-medium text-slate-700">
                Term
              </Label>
              <Select value={term} onValueChange={setTerm}>
                <SelectTrigger id="term" className="mt-1 bg-white">
                  <SelectValue placeholder="Select term" />
                </SelectTrigger>
                <SelectContent>
                  {TERMS.map((t) => (
                    <SelectItem key={t} value={t}>{t}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div>
              <Label htmlFor="year" className="text-sm font-medium text-slate-700">
                Academic Year
              </Label>
              <Select
                value={String(academicYear)}
                onValueChange={(val) => setAcademicYear(Number(val))}
              >
                <SelectTrigger id="year" className="mt-1 bg-white">
                  <SelectValue placeholder="Select year" />
                </SelectTrigger>
                <SelectContent>
                  {YEAR_OPTIONS.map((y) => (
                    <SelectItem key={y} value={String(y)}>{y}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div>
            <Label htmlFor="status" className="text-sm font-medium text-slate-700">
              Status
            </Label>
            <Select
              value={status}
              onValueChange={(val) => setStatus(val as "Active" | "Closed")}
            >
              <SelectTrigger id="status" className="mt-1 bg-white">
                <SelectValue placeholder="Select status" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="Active">Active</SelectItem>
                <SelectItem value="Closed">Closed</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="flex justify-end gap-3 pt-4 border-t border-slate-100">
            <Button
              type="button"
              variant="outline"
              onClick={() => setIsOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              className="bg-indigo-600 hover:bg-indigo-700 text-white"
            >
              {editingId ? "Save Changes" : "Create Exam Type"}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Delete Confirmation Modal */}
      <Modal
        isOpen={isDeleteOpen}
        onClose={closeDeleteModal}
        title="Delete Exam Type"
      >
        <div className="space-y-4 pt-2">
          <div className="flex items-center gap-3 p-3 bg-red-50 text-red-800 rounded-lg border border-red-200">
            <AlertTriangle className="w-5 h-5 flex-shrink-0 text-red-600" />
            <p className="text-sm">
              Are you sure you want to delete <span className="font-semibold">"{examTypeToDelete?.title}"</span>? This will remove it from the catalogue.
            </p>
          </div>
          <div className="flex justify-end gap-3 pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={closeDeleteModal}
              disabled={isDeleting}
            >
              Cancel
            </Button>
            <Button
              type="button"
              onClick={confirmDeleteExamType}
              disabled={isDeleting}
              className="bg-red-600 hover:bg-red-700 text-white"
            >
              {isDeleting ? "Deleting..." : "Yes, Delete"}
            </Button>
          </div>
        </div>
      </Modal>

      {/* Admin Password Gate Modal */}
      <AdminAuthModal
        isOpen={adminAuthOpen}
        onClose={() => {
          setAdminAuthOpen(false);
          setPendingAction(null);
        }}
        onSuccess={handleAdminAuthSuccess}
      />
    </div>
  );
};

export default ExamTypes;
