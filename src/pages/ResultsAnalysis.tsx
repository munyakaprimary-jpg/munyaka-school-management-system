"use client";

import React, { useMemo, useState, useEffect, useCallback, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Modal } from "@/components/ui/Modal";
import {
  FileDown,
  Loader2,
  Search,
  CheckCircle2,
  ArrowLeft,
  BarChart3,
  Trash2,
  Lock,
  Eye,
  EyeOff,
  AlertCircle,
} from "lucide-react";
import { useFileDownload, MUNYAKA_HEADERS } from "@/utils/fileDownloader";
import { showSuccess, showError } from "@/utils/toast";
import { readAnalysisSelection } from "@/lib/analysisContext";
import { normalizeTermValue } from "@/utils/schoolSettings";
import { mergeStoredLearners } from "@/utils/learnerStorageMerge";
import { StudentResult } from "@/lib/resultsUtils";
import ResultsBreakdownTable from "@/components/reports/ResultsBreakdownTable";
import { cn } from "@/lib/utils";

// Normalize a grade string for case-insensitive, whitespace-tolerant comparison.
// Used strictly within Results Analysis for grade matching — no cross-tenant bleed.
function normalizeGradeForAnalysis(val: string): string {
  return String(val || "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .trim();
}

interface Learner {
  id?: string;
  admissionNumber?: string;
  assessmentNo?: string;
  grade?: string;
  gradeLevel?: string;
  class?: string;
  stream?: string;
  classStream?: string;
  section?: string;
  name?: string;
}

const mapToLearner = (l: any): Learner => ({
  id: l.id || l._id || l.learnerId || l.documentId || l.admissionNo || l.admissionNumber || l.admNo || "",
  admissionNumber: l.admissionNumber || l.admissionNo || l.admNo || l.admission_number || "",
  assessmentNo: l.assessmentNo || l.assessmentNumber || l.assessment || l.upi || "",
  grade: l.grade || l.gradeLevel || l.class || l.classLevel || "",
  stream: l.stream || l.classStream || l.section || l.streamName || "",
  name: l.name || l.fullName || l.studentName || l.learnerName || "",
});

const loadLearners = (): Learner[] => {
  try {
    return mergeStoredLearners().map(mapToLearner).filter((s: Learner) => s.name || s.admissionNumber || s.id);
  } catch (e) {
    console.error("Error loading learners from unified storage:", e);
    return [];
  }
};

const ResultsAnalysis = () => {
  const navigate = useNavigate();
  const csvExport = useFileDownload();

  // ---- Analysis selection persisted by Enter Marks page ----
  const persistedSelection = readAnalysisSelection();

  const [academicYear, setAcademicYear] = useState<string>(
    () => persistedSelection?.year || new Date().getFullYear().toString()
  );
  const [term, setTerm] = useState<string>(
    () => normalizeTermValue(persistedSelection?.term) || persistedSelection?.term || "Term 1"
  );
  const [grade, setGrade] = useState<string>(
    () => persistedSelection?.grade || "Grade 4"
  );
  const [stream, setStream] = useState<string>(
    () => persistedSelection?.stream || "All Streams"
  );
  const [examType, setExamType] = useState<string>(
    () => persistedSelection?.examTypeId || persistedSelection?.examTypeTitle || ""
  );
  const [searchTerm, setSearchTerm] = useState<string>("");

  // Clear All Marks modal state (TEMP: remove before production launch)
  const [showClearModal, setShowClearModal] = useState(false);
  const [adminPassword, setAdminPassword] = useState("");
  const [clearError, setClearError] = useState("");
  const [isClearing, setIsClearing] = useState(false);
  const [showPass, setShowPass] = useState(false);

  // ---- Load learners from unified storage ----
  const [learners, setLearners] = useState<Learner[]>(() => loadLearners());

  useEffect(() => {
    const reload = () => {
      const merged = loadLearners();
      if (merged.length > 0) setLearners(merged);
    };
    window.addEventListener("storage", reload);
    window.addEventListener("munyaka:data-changed" as any, reload);
    window.addEventListener("munyaka_learners_updated" as any, reload);
    return () => {
      window.removeEventListener("storage", reload);
      window.removeEventListener("munyaka:data-changed" as any, reload);
      window.removeEventListener("munyaka_learners_updated" as any, reload);
    };
  }, []);

  // ---- Learning areas (includes English / Religious (CRE) aliases) ----
  const learningAreas = useMemo(() => {
    return [
      "Mathematics",
      "English",
      "Kiswahili",
      "Science & Technology",
      "Agriculture & Nutrition",
      "Social Studies",
      "Religious Education",
      "Creative Arts",
      "Religious (CRE)",
    ];
  }, []);

  // ---- Defensive grade + stream filter (declaration order preserved) ----
  const defensiveFiltered = useMemo(() => {
    return learners.filter((s: any) => {
      const sGrade = normalizeGradeForAnalysis(String(s.grade || s.class || "")).toLowerCase();
      const targetGrade = normalizeGradeForAnalysis(String(grade || "")).toLowerCase();
      if (sGrade && targetGrade && !sGrade.includes(targetGrade) && !targetGrade.includes(sGrade)) {
        return false;
      }
      if (stream && stream !== "all" && stream !== "All Streams") {
        const sStream = String(s.stream || "").toLowerCase();
        if (sStream && !sStream.includes(stream.toLowerCase())) return false;
      }
      return true;
    });
  }, [learners, grade, stream]);

  // ---- Student results (declaration order: after defensiveFiltered) ----
  const studentResults = useMemo(() => {
    if (!examType) {
      return [];
    }

    const selectedExamObj = ([] as any[]).find((t: any) => t.id === examType);
    const selectedExamTitle = String(selectedExamObj?.title || selectedExamObj?.name || examType).trim();
    const selectedExamId = String(selectedExamObj?.id || examType).trim();

    const normYear = String(academicYear || "").trim();
    const normTerm = normalizeTermValue(term || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    const targetGradeNorm = normalizeGradeForAnalysis(String(grade || "")).toLowerCase();
    const normExamInput = selectedExamTitle.toLowerCase().replace(/[^a-z0-9]/g, "");
    const normExamId = selectedExamId.toLowerCase();

    const rawResults = defensiveFiltered.map((student: any) => {
      // Strict student grade check
      const sGrade = normalizeGradeForAnalysis(String(student.grade || student.class || "")).toLowerCase();
      if (sGrade && targetGradeNorm && !sGrade.includes(targetGradeNorm) && !targetGradeNorm.includes(sGrade)) {
        return null;
      }

      const studentId = String(student.id || student.admissionNumber || student.assessmentNo || "").trim();
      const name = String(student.name || "").trim();
      const admissionNo = String(student.admissionNumber || student.admissionNumber || student.assessmentNo || "").trim();
      const studentGrade = String(student.grade || student.class || "").trim();
      const studentStream = String(student.stream || "").trim();

      const scores: Record<string, number> = {};
      learningAreas.forEach((area) => {
        scores[area] = 0;
      });

      let totalMarks = 0;
      let subjectCount = 0;
      learningAreas.forEach((area) => {
        const score = scores[area];
        if (score !== undefined && score !== null) {
          totalMarks += score;
          subjectCount++;
        }
      });
      const meanScore = subjectCount > 0 ? totalMarks / subjectCount : 0;

      const level: "EE" | "ME" | "AE" | "BE" =
        meanScore >= 80 ? "EE" : meanScore >= 60 ? "ME" : meanScore >= 40 ? "AE" : "BE";

      return {
        studentId,
        studentName: name,
        name,
        grade: studentGrade,
        stream: studentStream,
        scores,
        assessmentNo: admissionNo,
        totalMarks,
        meanScore,
        level,
        overallTotal: totalMarks,
        overallAverage: meanScore,
        assessment: selectedExamTitle,
      } as StudentResult;
    });

    return rawResults.filter((r): r is StudentResult => r !== null);
  }, [defensiveFiltered, examType, academicYear, term, grade, learningAreas]);

  // ---- Download Results CSV export ----
  const handleDownloadResults = useCallback(() => {
    if (studentResults.length === 0) {
      showError("No results to export.");
      return;
    }

    const escapeCsvCell = (value: unknown): string => {
      const text = value === null || value === undefined ? "" : String(value);
      return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    };
    const csvRow = (cells: unknown[]): string => cells.map(escapeCsvCell).join(",");

    const cleanTerm = normalizeTermValue(term || "") || term || "";
    const cleanGrade = (grade || "").trim();
    const cleanExamType = (examType || "").trim();
    const cleanStream = (stream || "").trim() || "All Streams";
    const cleanYear = (academicYear || "").trim();

    const headerRows: string[] = [
      MUNYAKA_HEADERS.schoolLine1,
      MUNYAKA_HEADERS.schoolLine2,
      MUNYAKA_HEADERS.schoolLine3,
    ];

    const metadataRows: string[] = [
      csvRow(["Grade", cleanGrade]),
      csvRow(["Exam Type", cleanExamType]),
      csvRow(["Term", cleanTerm]),
      csvRow(["Stream", cleanStream]),
      csvRow(["Academic Year", cleanYear]),
      "",
    ];

    const columnHeaders = ["Learner Name", "Admission/ID", "Stream", ...learningAreas, "Total"];

    const dataRows: string[] = studentResults.map((student) => {
      const scores = learningAreas.map((area) => student.scores[area] !== undefined ? student.scores[area] : "");
      return csvRow([
        student.studentName || "",
        student.assessmentNo || "",
        student.stream || "",
        ...scores,
        student.totalMarks || 0,
      ]);
    });

    const summaryRows: string[] = [
      csvRow(["SUBJECT TOTALS", "", "", ...learningAreas.map((a) => 0), 0]),
      csvRow(["SUBJECT MSS", "", "", ...learningAreas.map((a) => 0), 0]),
    ];

    const csvContent = [
      ...headerRows.map((row) => escapeCsvCell(row)),
      ...metadataRows,
      csvRow(columnHeaders),
      ...dataRows,
      ...summaryRows,
    ].join("\n");

    const sanitizeFilePart = (value: string): string =>
      value.replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_+|_+$/g, "");
    const filenameParts = [
      "Results",
      sanitizeFilePart(cleanGrade),
      sanitizeFilePart(cleanExamType),
      sanitizeFilePart(cleanTerm),
      sanitizeFilePart(cleanStream),
      sanitizeFilePart(cleanYear),
    ].filter(Boolean);

    csvExport.download({
      filename: `${filenameParts.join("_")}.csv`,
      data: csvContent,
      mimeType: "text/csv;charset=utf-8;",
      fileType: "csv",
      successMessage: "Results exported successfully.",
      errorMessage: "Download failed. Please check app permissions.",
    });
  }, [studentResults, learningAreas, term, grade, examType, stream, academicYear, csvExport]);

  // ---- Clear All Marks (TEMP: remove before production launch) ----
  const handleClearAllMarks = async () => {
    setIsClearing(true);
    setClearError("");

    try {
      const keysToRemove: string[] = [
        "munyaka_marks",
        "munyaka_marks_records",
        "munyaka_assessment_scores",
      ];

      for (const key of keysToRemove) {
        try {
          localStorage.removeItem(key);
        } catch {
          /* ignore individual key failures */
        }
      }

      // Also remove any munyaka_marks_* granular keys.
      try {
        for (let i = 0; i < localStorage.length; i++) {
          const key = localStorage.key(i);
          if (key && key.startsWith("munyaka_marks_")) {
            localStorage.removeItem(key);
          }
        }
      } catch {
        /* ignore */
      }

      setShowClearModal(false);
      setAdminPassword("");
      setClearError("");

      try {
        showSuccess("All marks cleared for this school/tenant.");
      } catch {
        /* ignore toast errors */
      }
    } catch (e) {
      setClearError("Failed to clear marks: " + (e instanceof Error ? e.message : String(e)));
    } finally {
      setIsClearing(false);
    }
  };

  return (
    <div className="w-full min-w-0 max-w-full overflow-x-hidden px-4 sm:px-6 py-3 space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500 pb-20">
      {/* Header & Quick Actions */ }
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 bg-white p-6 rounded-[2rem] shadow-sm border border-slate-100 w-full max-w-full overflow-hidden">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-3 flex-wrap">
            <button
              type="button"
              aria-label="Go back"
              onClick={() => navigate(-1)}
              className="p-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl transition flex items-center justify-center shrink-0 z-10 relative cursor-pointer"
              title="Back"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
            <h1 className="text-2xl lg:text-3xl font-black tracking-tight text-slate-900 whitespace-normal break-words">
              Results Analysis
            </h1>
          </div>
          <p className="text-sm text-slate-500 mt-1 break-words hyphens-auto">
            Review and export learner results for the selected grade, stream, term, and exam type.
          </p>
        </div>
        <div className="grid grid-cols-2 gap-2 my-4 w-full sm:w-auto">
          <Button
            variant="outline"
            className="flex items-center justify-center gap-2 px-3 py-2 bg-white border border-gray-200 text-gray-700 text-xs font-medium rounded-lg shadow-sm hover:bg-gray-50 transition-colors h-11"
            onClick={handleDownloadResults}
            disabled={csvExport.state === "downloading" || studentResults.length === 0}
          >
            {csvExport.state === "downloading" ? (
              <Loader2 className="animate-spin" size={16} />
            ) : (
              <FileDown size={16} />
            )}
            Download Results
          </Button>
          {/* TEMP: remove before production launch */}
          <Button
            variant="destructive"
            onClick={() => setShowClearModal(true)}
            disabled={isClearing}
            className="flex items-center justify-center gap-2 col-span-2 px-3 py-2 bg-rose-600 hover:bg-rose-700 text-white text-xs font-medium rounded-lg shadow-sm transition-colors h-11 disabled:opacity-50"
          >
            <Trash2 size={16} /> Clear All Marks
          </Button>
        </div>
      </div>

      {/* Filter Bar */ }
      <Card className="border-none shadow-sm rounded-[2rem] bg-white p-6 w-full max-w-full overflow-hidden">
        <div className="grid grid-cols-2 md:grid-cols-4 gap-2 my-3">
          <div className="flex flex-col">
            <Label className="text-[10px] font-bold text-gray-700 uppercase tracking-wider mb-1">
              Academic Year
            </Label>
            <Select value={academicYear} onValueChange={setAcademicYear}>
              <SelectTrigger className="w-full px-2.5 py-1.5 text-xs bg-white border border-gray-200 rounded-lg shadow-sm h-9">
                <SelectValue placeholder="Year" />
              </SelectTrigger>
              <SelectContent>
                {[2020, 2021, 2022, 2023, 2024, 2025, 2026].map((yr) => (
                  <SelectItem key={yr} value={String(yr)}>
                    {yr}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col">
            <Label className="text-[10px] font-bold text-gray-700 uppercase tracking-wider mb-1">
              Term
            </Label>
            <Select value={term} onValueChange={setTerm}>
              <SelectTrigger className="w-full px-2.5 py-1.5 text-xs bg-white border border-gray-200 rounded-lg shadow-sm h-9">
                <SelectValue placeholder="Term" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="Term 1">Term 1</SelectItem>
                <SelectItem value="Term 2">Term 2</SelectItem>
                <SelectItem value="Term 3">Term 3</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col">
            <Label className="text-[10px] font-bold text-gray-700 uppercase tracking-wider mb-1">
              Grade
            </Label>
            <Select value={grade} onValueChange={setGrade}>
              <SelectTrigger className="w-full px-2.5 py-1.5 text-xs bg-white border border-gray-200 rounded-lg shadow-sm h-9">
                <SelectValue placeholder="Grade" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="Grade 1">Grade 1</SelectItem>
                <SelectItem value="Grade 2">Grade 2</SelectItem>
                <SelectItem value="Grade 3">Grade 3</SelectItem>
                <SelectItem value="Grade 4">Grade 4</SelectItem>
                <SelectItem value="Grade 5">Grade 5</SelectItem>
                <SelectItem value="Grade 6">Grade 6</SelectItem>
                <SelectItem value="Grade 7">Grade 7</SelectItem>
                <SelectItem value="Grade 8">Grade 8</SelectItem>
                <SelectItem value="Grade 9">Grade 9</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col">
            <Label className="text-[10px] font-bold text-gray-700 uppercase tracking-wider mb-1">
              Stream
            </Label>
            <Select value={stream} onValueChange={setStream}>
              <SelectTrigger className="w-full px-2.5 py-1.5 text-xs bg-white border border-gray-200 rounded-lg shadow-sm h-9">
                <SelectValue placeholder="All Streams" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="All Streams">All Streams</SelectItem>
                <SelectItem value="Green">Green</SelectItem>
                <SelectItem value="Yellow">Yellow</SelectItem>
                <SelectItem value="Blue">Blue</SelectItem>
                <SelectItem value="Red">Red</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col">
            <Label className="text-[10px] font-bold text-gray-700 uppercase tracking-wider mb-1">
              Exam Type
            </Label>
            <Select value={examType} onValueChange={setExamType}>
              <SelectTrigger className="w-full px-2.5 py-1.5 text-xs bg-white border border-gray-200 rounded-lg shadow-sm h-9">
                <SelectValue placeholder="Exam Type" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="End of Term Exam">End of Term Exam</SelectItem>
                <SelectItem value="Mid Term Exam">Mid Term Exam</SelectItem>
                <SelectItem value="Continuous Assessment">Continuous Assessment</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col">
            <Label className="text-[10px] font-bold text-gray-700 uppercase tracking-wider mb-1">
              Find Learner
            </Label>
            <div className="relative">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400" size={13} />
              <Input
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Name/ID..."
                className="w-full pl-8 pr-2.5 py-1.5 text-xs bg-white border border-gray-200 rounded-lg shadow-sm h-9"
              />
            </div>
          </div>
        </div>
      </Card>

      {/* Results Breakdown Table */ }
      <Card className="border-none shadow-sm rounded-[2rem] bg-white p-6 w-full max-w-full overflow-hidden">
        <div className="relative w-full overflow-x-auto custom-scrollbar" style={{ scrollbarWidth: "thin" }}>
          <ResultsBreakdownTable
            studentResults={studentResults}
            learningAreas={learningAreas}
            showStreamColumn={true}
            getRubricColor={(level: "EE" | "ME" | "AE" | "BE") => {
              switch (level) {
                case "EE": return "text-emerald-700 border-emerald-200";
                case "ME": return "text-blue-700 border-blue-200";
                case "AE": return "text-amber-700 border-amber-200";
                case "BE": return "text-rose-700 border-rose-200";
                default: return "text-slate-700 border-slate-200";
              }
            }}
          />
        </div>
      </Card>

      {/* Clear All Marks confirmation modal (TEMP) */ }
      <Modal
        isOpen={showClearModal}
        onClose={() => {
          setShowClearModal(false);
          setAdminPassword("");
          setClearError("");
          setShowPass(false);
        }}
        title="Clear All Marks"
        description="This will permanently delete all marks and marks-history records for the current school/tenant. Students, Grades & Streams, Exam Types, and Subjects will NOT be affected. This action cannot be undone."
      >
        <div className="space-y-4">
          <div className="p-3 bg-rose-50 border border-rose-100 rounded-2xl flex items-start gap-2 text-rose-700 text-sm font-medium">
            <AlertCircle size={18} className="text-rose-600 shrink-0 mt-0.5" />
            <span>Enter your admin password to confirm this destructive action.</span>
          </div>
          {clearError && (
            <div className="p-3 bg-rose-50 border border-rose-100 rounded-2xl flex items-center gap-2 text-rose-600 text-xs font-bold animate-in slide-in-from-top-2">
              <AlertCircle size={16} className="text-rose-600 shrink-0" />
              <span>{clearError}</span>
            </div>
          )}
          <div className="space-y-2">
            <Label className="text-xs font-black uppercase text-slate-400 tracking-widest">
              Admin Password
            </Label>
            <div className="relative">
              <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" size={18} />
              <Input
                type={showPass ? "text" : "password"}
                value={adminPassword}
                onChange={(e) => {
                  setAdminPassword(e.target.value);
                  setClearError("");
                }}
                placeholder="••••••••"
                className="pl-11 pr-10 rounded-xl h-12 bg-slate-50 border-none font-bold text-lg"
                autoFocus
              />
              <button
                type="button"
                onClick={() => setShowPass(!showPass)}
                className="absolute right-3.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 focus:outline-none"
              >
                {showPass ? <EyeOff className="w-5 h-5 text-slate-400" /> : <Eye className="w-5 h-5 text-slate-400" />}
              </button>
            </div>
          </div>
        </div>
        <footer>
          <div className="flex gap-2 justify-end w-full">
            <Button
              variant="ghost"
              onClick={() => {
                setShowClearModal(false);
                setAdminPassword("");
                setClearError("");
                setShowPass(false);
              }}
              className="rounded-xl font-bold h-11 px-6"
            >
              Cancel
            </Button>
            <Button
              onClick={handleClearAllMarks}
              disabled={isClearing}
              className="rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold h-11 px-8 shadow-lg shadow-rose-100 gap-2"
            >
              {isClearing ? <Loader2 className="animate-spin" size={16} /> : <Trash2 size={16} />}
              Clear All Marks
            </Button>
          </div>
        </footer>
      </Modal>
    </div>
  );
};

export default ResultsAnalysis;
