"use client";

import React, {
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef,
} from "react";
import {
  FileText,
  Printer,
  Download,
  Upload,
  Bot,
  Trash2,
  Copy,
  Edit3,
  ToggleRight,
  ToggleLeft,
  List,
  Check,
  X,
  ChevronUp,
  ChevronDown,
  Plus,
  Eye,
  EyeOff,
  ShieldAlert,
  WifiOff,
  GraduationCap,
  Save,
  RotateCcw,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { BookmarkPlus, FolderOpen } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { showSuccess, showWarning, showError } from "@/utils/toast";
import { cn } from "@/lib/utils";
import {
  SavedExamPaper,
  loadSavedPapers,
  saveSavedPapers,
  normalizeTenantId,
  getSavedExamPapersKey,
  loadSavedExamPapers,
  exportTenantSavedPapersJSON,
  importTenantSavedPapersJSON,
} from "@/types/savedExamPaper";
import type { Assessment } from "@/types/questions";

// ─────────────────────────────────────────────────────────────────────────────
// Types (isolated from the existing marks / questions modules)
// ─────────────────────────────────────────────────────────────────────────────

export type ExamQuestionType = "mcq" | "true_false" | "short_answer" | "structured";

export interface ExamMCQOption {
  id: "a" | "b" | "c" | "d";
  label: "A" | "B" | "C" | "D";
  text: string;
}

export interface ExamQuestion {
  id: string;
  type: ExamQuestionType;
  academicYear: string;
  term: string;
  grade: string;
  learningArea: string;
  topic: string;
  strand: string;
  subStrand?: string;
  tags?: string[];
  difficulty: "easy" | "medium" | "hard";
  points: number;
  prompt: string;
  // MCQ
  options?: ExamMCQOption[];
  correctOptionId?: string;
  // True / False
  correctAnswer?: boolean;
  // Short Answer / Structured — editable answer key + marking scheme / rubric
  answerKey: string;
  markingScheme: string;
  // Toggle inclusion in the active generated paper
  isIncludedInPaper: boolean;
  order: number;
  createdAt: string;
  updatedAt: string;
}

export interface ExamScope {
  academicYear: string;
  term: string;
  grade: string;
  learningArea: string;
  topic: string;
  strand: string;
  subStrand: string;
  assessmentType: string;
  schoolName: string;
  teacherName: string;
  totalMarks: number;
  durationMinutes: number;
  instructions: string;
  difficulty: string;
  questionTypes: ExamQuestionType[];
  questionCount: number;
  difficultyDistribution: { easy: number; medium: number; hard: number };
}

// ─────────────────────────────────────────────────────────────────────────────
// Constants
// ─────────────────────────────────────────────────────────────────────────────

const ACTIVE_TENANT_KEY = "munyaka_active_tenant_id";
const DEFAULT_TENANT = "default";
const Q_BANK_KEY_PREFIX = "munyaka_exam_qbank_";

const ACADEMIC_YEARS = ["2024", "2025", "2026"];
const TERMS = ["Term 1", "Term 2", "Term 3"];
const GRADES = [
  "PP1",
  "PP2",
  "Grade 1",
  "Grade 2",
  "Grade 3",
  "Grade 4",
  "Grade 5",
  "Grade 6",
  "Grade 7",
  "Grade 8",
  "Grade 9",
];
const LEARNING_AREAS = [
  "Mathematics",
  "English",
  "Kiswahili",
  "Science & Technology",
  "Religious Education",
  "Social Studies",
  "Creative Arts",
  "Pre-Technical Studies",
  "Agriculture",
  "Life Skills",
];
const DIFFICULTIES = ["easy", "medium", "hard"] as const;
const DIFFICULTY_LABELS: Record<string, string> = {
  easy: "Easy",
  medium: "Medium",
  hard: "Hard",
};
const QUESTION_TYPES: { value: ExamQuestionType; label: string; icon: React.ElementType }[] = [
  { value: "mcq", label: "Multiple Choice (A–D)", icon: List },
  { value: "true_false", label: "True / False", icon: ToggleRight },
  { value: "short_answer", label: "Short Answer", icon: Edit3 },
  { value: "structured", label: "Structured / Application", icon: GraduationCap },
];

const DIFFICULTY_BADGE: Record<string, string> = {
  easy: "bg-emerald-100 text-emerald-700 border-emerald-200",
  medium: "bg-amber-100 text-amber-700 border-amber-200",
  hard: "bg-rose-100 text-rose-700 border-rose-200",
};

const TYPE_BADGE: Record<string, string> = {
  mcq: "bg-indigo-100 text-indigo-700 border-indigo-200",
  true_false: "bg-teal-100 text-teal-700 border-teal-200",
  short_answer: "bg-violet-100 text-violet-700 border-violet-200",
  structured: "bg-orange-100 text-orange-700 border-orange-200",
};

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

const qBankKey = (tenantId: string) => `${Q_BANK_KEY_PREFIX}${tenantId}`;

const loadBank = (tenantId: string): ExamQuestion[] => {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(qBankKey(tenantId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed;
  } catch {
    return [];
  }
};

const saveBank = (tenantId: string, questions: ExamQuestion[]): void => {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(qBankKey(tenantId), JSON.stringify(questions));
    window.dispatchEvent(new Event("munyaka:exam-qbank-changed"));
  } catch (err) {
    console.error("[ExamQuestionsGenerator] Failed to persist question bank:", err);
  }
};

const newId = () => `eq_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
const nowISO = () => new Date().toISOString();

// ─── Scope normalization helpers ────────────────────────────────────────────

const normalizeSubject = (s: string): string => {
  const s2 = s.trim();
  if (/science\s*&\s*tech/i.test(s2)) return "Science & Technology";
  if (/science\s*&\s*technology/i.test(s2)) return "Science & Technology";
  if (/cre/i.test(s2) || /ire/i.test(s2) || /religious/i.test(s2)) return "Religious Education";
  return s2;
};

const normalizeTerm = (value?: string | null): string => {
  if (!value) return "";
  const t = value.trim();
  if (!t) return "";
  const m = t.match(/^term\s*[_\-\s]?\s*([123])$/i);
  if (m) return `Term ${m[1]}`;
  if (/^term\s*1$/i.test(t)) return "Term 1";
  if (/^term\s*2$/i.test(t)) return "Term 2";
  if (/^term\s*3$/i.test(t)) return "Term 3";
  return t;
};

const normalizeGrade = (g: string): string => g.trim();

const normalizeType = (t: string): string => t.trim().toLowerCase();

const createBlankQuestion = (type: ExamQuestionType, order: number): ExamQuestion => {
  const base: ExamQuestion = {
    id: newId(),
    type,
    academicYear: "",
    term: "",
    grade: "",
    learningArea: "",
    topic: "",
    strand: "",
    difficulty: "medium",
    points: type === "mcq" ? 1 : 5,
    prompt: "",
    answerKey: "",
    markingScheme: "",
    isIncludedInPaper: true,
    order,
    createdAt: nowISO(),
    updatedAt: nowISO(),
  };
  if (type === "mcq") {
    base.options = [
      { id: "a", label: "A", text: "" },
      { id: "b", label: "B", text: "" },
      { id: "c", label: "C", text: "" },
      { id: "d", label: "D", text: "" },
    ];
    base.correctOptionId = undefined;
  }
  if (type === "true_false") {
    base.correctAnswer = undefined;
  }
  return base;
};

// ─────────────────────────────────────────────────────────────────────────────
// Offline Parametric Question Generation Engine
// ─────────────────────────────────────────────────────────────────────────────

const randInt = (min: number, max: number): number =>
  Math.floor(Math.random() * (max - min + 1)) + min;

function randPick<T>(arr: T[]): T {
  return arr[randInt(0, arr.length - 1)];
}

function shuffle<T>(arr: T[]): T[] {
  return [...arr].sort(() => Math.random() - 0.5);
}

const resolveDifficulty = (d: string): "easy" | "medium" | "hard" => {
  if (d === "easy" || d === "medium" || d === "hard") return d;
  return "medium";
};

const gradeNumberRange = (grade: string): { min: number; max: number } => {
  if (grade === "PP1" || grade === "PP2") return { min: 1, max: 10 };
  if (grade === "Grade 1" || grade === "Grade 2") return { min: 1, max: 20 };
  if (grade === "Grade 3") return { min: 1, max: 100 };
  if (grade === "Grade 4" || grade === "Grade 5") return { min: 1, max: 500 };
  if (grade === "Grade 6") return { min: 1, max: 1000 };
  return { min: 1, max: 100 };
};

// ─── Mathematics parametric generator ───────────────────────────────────────

const makeMathMCQ = (
  prompt: string,
  correct: number | string,
  distractors: (number | string)[],
  grade: string,
  difficulty: string,
  topic: string,
  order: number,
): ExamQuestion => {
  const opts: ExamMCQOption[] = shuffle([
    { id: "a", label: "A", text: String(correct) },
    { id: "b", label: "B", text: String(distractors[0]) },
    { id: "c", label: "C", text: String(distractors[1]) },
    { id: "d", label: "D", text: String(distractors[2]) },
  ]);
  const correctId = opts.find((o) => o.text === String(correct))!.id;
  return {
    id: newId(),
    type: "mcq",
    academicYear: "",
    term: "",
    grade,
    learningArea: "Mathematics",
    topic,
    strand: topic,
    difficulty: resolveDifficulty(difficulty),
    points: 1,
    prompt,
    options: opts,
    correctOptionId: correctId,
    answerKey: String(correct),
    markingScheme: `Correct answer: ${correct}. Award 1 mark for the correct option.`,
    isIncludedInPaper: true,
    order,
    createdAt: nowISO(),
    updatedAt: nowISO(),
  };
};

const generateMathQuestion = (
  type: ExamQuestionType,
  grade: string,
  difficulty: string,
  topic: string,
  order: number,
): ExamQuestion => {
  const diff = resolveDifficulty(difficulty);
  const range = gradeNumberRange(grade);
  const isLower = grade === "PP1" || grade === "PP2" || grade === "Grade 1" || grade === "Grade 2";
  const isMid = grade === "Grade 3" || grade === "Grade 4" || grade === "Grade 5";
  const isUpper = grade === "Grade 6" || grade === "Grade 7" || grade === "Grade 8" || grade === "Grade 9";

  if (type === "mcq") {
    if (isLower) {
      const a = randInt(range.min, range.max);
      const b = randInt(range.min, range.max);
      const op = randPick(["+", "-"]);
      const correct = op === "+" ? a + b : a - b;
      const d1 = correct + randInt(1, 5);
      const d2 = correct - randInt(1, 5);
      const d3 = correct + randInt(6, 12);
      return makeMathMCQ(
        `What is ${a} ${op} ${b}?`,
        correct,
        [d1, d2, d3],
        grade,
        difficulty,
        topic,
        order,
      );
    }
    if (isMid) {
      const a = randInt(range.min, range.max);
      const b = randInt(range.min, range.max);
      const op = randPick(["+", "-", "×"]);
      const correct = op === "+" ? a + b : op === "-" ? a - b : a * b;
      const d1 = correct + randInt(5, 20);
      const d2 = correct - randInt(5, 20);
      const d3 = correct * 2;
      return makeMathMCQ(
        `Calculate: ${a} ${op === "×" ? "×" : op} ${b}`,
        correct,
        [d1, d2, d3],
        grade,
        difficulty,
        topic,
        order,
      );
    }
    // Upper primary / junior secondary
    const a = randInt(range.min, range.max);
    const b = randInt(range.min, range.max);
    const op = randPick(["+", "-", "×", "÷"]);
    let correct: number | string;
    let expr: string;
    if (op === "+") { correct = a + b; expr = `${a} + ${b}`; }
    else if (op === "-") { correct = a - b; expr = `${a} - ${b}`; }
    else if (op === "×") { correct = a * b; expr = `${a} × ${b}`; }
    else { correct = Math.round((a / b) * 10) / 10; expr = `${a} ÷ ${b}`; }
    const d1 = correct + randInt(10, 50);
    const d2 = correct - randInt(10, 50);
    const d3 = correct * 2;
    return makeMathMCQ(
      `Evaluate: ${expr}`,
      correct,
      [d1, d2, d3],
      grade,
      difficulty,
      topic,
      order,
    );
  }

  if (type === "true_false") {
    const a = randInt(range.min, range.max);
    const b = randInt(range.min, range.max);
    const correct = a + b;
    const statement = `${a} + ${b} = ${correct + randInt(1, 5)}`;
    return {
      id: newId(),
      type: "true_false",
      academicYear: "",
      term: "",
      grade,
      learningArea: "Mathematics",
      topic,
      strand: topic,
      difficulty: resolveDifficulty(difficulty),
      points: 1,
      prompt: `True or False: ${statement}`,
      correctAnswer: false,
      answerKey: "False",
      markingScheme: `The correct sum is ${a} + ${b} = ${correct}, not ${correct + randInt(1, 5)}. Award 1 mark for "False".`,
      isIncludedInPaper: true,
      order,
      createdAt: nowISO(),
      updatedAt: nowISO(),
    };
  }

  if (type === "short_answer") {
    const a = randInt(range.min, range.max);
    const b = randInt(range.min, range.max);
    const correct = a * b;
    return {
      id: newId(),
      type: "short_answer",
      academicYear: "",
      term: "",
      grade,
      learningArea: "Mathematics",
      topic,
      strand: topic,
      difficulty: resolveDifficulty(difficulty),
      points: 2,
      prompt: `What is ${a} × ${b}?`,
      answerKey: String(correct),
      markingScheme: `Correct answer: ${correct}. Award 2 marks for the correct product; 1 mark for showing the multiplication setup.`,
      isIncludedInPaper: true,
      order,
      createdAt: nowISO(),
      updatedAt: nowISO(),
    };
  }

  // structured
  const a = randInt(range.min, range.max);
  const b = randInt(range.min, range.max);
  return {
    id: newId(),
    type: "structured",
    academicYear: "",
    term: "",
    grade,
    learningArea: "Mathematics",
    topic,
    strand: topic,
    difficulty: resolveDifficulty(difficulty),
    points: 5,
    prompt: `A shopkeeper has ${a} items and sells ${b} of them. How many items remain? Show your working.`,
    answerKey: String(a - b),
    markingScheme: `Working: ${a} − ${b} = ${a - b}. Award 2 marks for correct subtraction setup, 2 marks for correct answer ${a - b}, 1 mark for units/labeling.`,
    isIncludedInPaper: true,
    order,
    createdAt: nowISO(),
    updatedAt: nowISO(),
  };
};

// ─── Template bank for non-math subjects ────────────────────────────────────

type Template = {
  stem: string;
  answer: string;
  rubric: string;
  options?: string[];
};

const SUBJECT_TEMPLATES: Record<string, Template[]> = {
  English: [
    {
      stem: "Choose the correct word to complete the sentence: The cat {{blank}} on the mat.",
      answer: "sat",
      rubric: "Correct word: 'sat'. Award 1 mark for correct past-tense verb.",
      options: ["sat", "sit", "sits", "sitting"],
    },
    {
      stem: "Which of the following is a noun? {{blank}}",
      answer: "Teacher",
      rubric: "Correct answer: 'Teacher' (a person/place/thing). Award 1 mark.",
      options: ["Teacher", "Run", "Happy", "Quickly"],
    },
    {
      stem: "Complete the sentence: The sun {{blank}} in the east.",
      answer: "rises",
      rubric: "Correct verb: 'rises'. Award 1 mark for subject-verb agreement.",
      options: ["rise", "rises", "rising", "raised"],
    },
    {
      stem: "Identify the punctuation error: 'where is my book'",
      answer: "Missing capital letter and question mark",
      rubric: "Should be: 'Where is my book?' Award 1 mark for identifying both errors.",
    },
    {
      stem: "Write a synonym for the word 'big': {{blank}}",
      answer: "large",
      rubric: "Accept: large, huge, enormous, giant. Award 1 mark for any valid synonym.",
    },
  ],
  Kiswahili: [
    {
      stem: "Chagua neno sahihi: Mtu {{blank}} shuleni.",
      answer: "analipi",
      rubric: "Sahihi: 'analipi'. Mark 1 kwa neno sahihi.",
      options: ["analipi", "lala", "cheza", "la"],
    },
    {
      stem: "Neno linalosemwa: 'Safari' ni {{blank}}.",
      answer: "Journey",
      rubric: "Safari = Journey. Mark 1.",
    },
    {
      stem: "Complete: Asubuhi {{blank}} ni jambo la kwanza.",
      answer: "chai",
      rubric: "Accept: chai, uji. Mark 1.",
    },
  ],
  "Science & Technology": [
    {
      stem: "Vertebrates are animals that have a {{blank}}.",
      answer: "backbone",
      rubric: "Correct answer: backbone/spinal column. Award 1 mark.",
      options: ["backbone", "shell", "feather", "scales only"],
    },
    {
      stem: "Which of the following is an example of an invertebrate? {{blank}}",
      answer: "Earthworm",
      rubric: "Correct answer: Earthworm/insect/spider. Award 1 mark.",
      options: ["Earthworm", "Cow", "Tilapia", "Frog"],
    },
    {
      stem: "Animals that live both in water and on land are called {{blank}}.",
      answer: "amphibians",
      rubric: "Correct answer: amphibians. Award 1 mark.",
      options: ["amphibians", "mammals", "reptiles", "birds"],
    },
    {
      stem: "The natural home or environment of an animal is known as its {{blank}}.",
      answer: "habitat",
      rubric: "Correct answer: habitat. Award 1 mark.",
      options: ["habitat", "nest", "shed", "burrow"],
    },
    {
      stem: "Which part of the plant absorbs water from the soil? {{blank}}",
      answer: "Roots",
      rubric: "Correct answer: Roots. Award 1 mark.",
      options: ["Roots", "Leaves", "Flowers", "Stem"],
    },
    {
      stem: "The process by which plants make food is called {{blank}}.",
      answer: "Photosynthesis",
      rubric: "Correct answer: Photosynthesis. Award 1 mark.",
    },
    {
      stem: "Which of these is a source of light? {{blank}}",
      answer: "Sun",
      rubric: "Correct answer: Sun. Award 1 mark.",
      options: ["Sun", "Moon", "Mirror", "Glass"],
    },
  ],
  "Religious Education": [
    {
      stem: "Who is considered the founder of Christianity? {{blank}}",
      answer: "Jesus Christ",
      rubric: "Correct answer: Jesus Christ. Award 1 mark.",
    },
    {
      stem: "The holy book of Christianity is the {{blank}}.",
      answer: "Bible",
      rubric: "Correct answer: Bible. Award 1 mark.",
    },
  ],
  "Social Studies": [
    {
      stem: "The capital city of Kenya is {{blank}}.",
      answer: "Nairobi",
      rubric: "Correct answer: Nairobi. Award 1 mark.",
    },
    {
      stem: "Which of these is a natural resource? {{blank}}",
      answer: "Water",
      rubric: "Correct answer: Water. Award 1 mark.",
      options: ["Water", "Car", "Phone", "Building"],
    },
  ],
  Agriculture: [
    {
      stem: "Which tool is used for digging the soil? {{blank}}",
      answer: "Hoe",
      rubric: "Correct answer: Hoe. Award 1 mark.",
      options: ["Hoe", "Pen", "Spoon", "Book"],
    },
    {
      stem: "Plants need {{blank}}, water, and sunlight to grow.",
      answer: "Soil",
      rubric: "Correct answer: Soil. Award 1 mark.",
    },
  ],
  "Creative Arts": [
    {
      stem: "The primary colors are {{blank}}, {{blank}}, and {{blank}}.",
      answer: "Red, Blue, Yellow",
      rubric: "Correct: Red, Blue, Yellow. Award 1 mark for all three.",
    },
    {
      stem: "Which of these is a musical instrument? {{blank}}",
      answer: "Drum",
      rubric: "Correct answer: Drum. Award 1 mark.",
      options: ["Drum", "Table", "Chair", "Spoon"],
    },
  ],
  "Pre-Technical Studies": [
    {
      stem: "A computer is an example of {{blank}} technology.",
      answer: "digital",
      rubric: "Correct answer: digital. Award 1 mark.",
    },
  ],
  "Life Skills": [
    {
      stem: "Washing hands before eating helps prevent {{blank}}.",
      answer: "disease",
      rubric: "Correct answer: disease/germs. Award 1 mark.",
    },
  ],
};

// ─── Main generation entry point ────────────────────────────────────────────

const generateQuestions = (
  scope: ExamScope,
  count: number,
  types: ExamQuestionType[],
  existing: ExamQuestion[],
): ExamQuestion[] => {
  const diff = resolveDifficulty(scope.difficulty);
  const grade = scope.grade || "Grade 4";
  const topic = scope.topic || "General";
  const subject = scope.learningArea;
  const generated: ExamQuestion[] = [];
  let order = existing.length + 1;

  const typePool = types.length > 0 ? types : ["mcq" as ExamQuestionType];

  for (let i = 0; i < count; i++) {
    const type = randPick(typePool) as ExamQuestionType;
    let q: ExamQuestion | null = null;

    if (subject === "Mathematics") {
      q = generateMathQuestion(type, grade, diff, topic, order);
    } else {
      const templates = SUBJECT_TEMPLATES[subject] || SUBJECT_TEMPLATES["English"];
      const t = randPick(templates);

      if (type === "mcq" && t.options) {
        const opts = shuffle(t.options.map((txt, idx) => ({
          id: String.fromCharCode(97 + idx) as "a" | "b" | "c" | "d",
          label: String.fromCharCode(65 + idx) as "A" | "B" | "C" | "D",
          text: txt,
        })));
        const correctId = opts.find((o) => o.text === t.answer)!.id;
        q = {
          id: newId(),
          type: "mcq",
          academicYear: "",
          term: "",
          grade,
          learningArea: subject,
          topic,
          strand: topic,
          difficulty: diff,
          points: 1,
          prompt: t.stem.replace("{{blank}}", "______"),
          options: opts,
          correctOptionId: correctId,
          answerKey: t.answer,
          markingScheme: t.rubric,
          isIncludedInPaper: true,
          order,
          createdAt: nowISO(),
          updatedAt: nowISO(),
        };
      } else if (type === "true_false") {
        const isTrue = Math.random() > 0.5;
        q = {
          id: newId(),
          type: "true_false",
          academicYear: "",
          term: "",
          grade,
          learningArea: subject,
          topic,
          strand: topic,
          difficulty: diff,
          points: 1,
          prompt: `True or False: ${t.stem}`,
          correctAnswer: isTrue,
          answerKey: t.answer,
          markingScheme: t.rubric,
          isIncludedInPaper: true,
          order,
          createdAt: nowISO(),
          updatedAt: nowISO(),
        };
      } else if (type === "short_answer") {
        q = {
          id: newId(),
          type: "short_answer",
          academicYear: "",
          term: "",
          grade,
          learningArea: subject,
          topic,
          strand: topic,
          difficulty: diff,
          points: 2,
          prompt: t.stem,
          answerKey: t.answer,
          markingScheme: t.rubric,
          isIncludedInPaper: true,
          order,
          createdAt: nowISO(),
          updatedAt: nowISO(),
        };
      } else {
        // structured
        q = {
          id: newId(),
          type: "structured",
          academicYear: "",
          term: "",
          grade,
          learningArea: subject,
          topic,
          strand: topic,
          difficulty: diff,
          points: 5,
          prompt: t.stem,
          answerKey: t.answer,
          markingScheme: t.rubric,
          isIncludedInPaper: true,
          order,
          createdAt: nowISO(),
          updatedAt: nowISO(),
        };
      }
    }

    if (q) {
      q.academicYear = scope.academicYear;
      q.term = scope.term;
      q.grade = normalizeGrade(scope.grade);
      q.learningArea = normalizeSubject(scope.learningArea);
      generated.push(q);
      order++;
    }
  }

  return generated;
};

const regenerateSingleQuestion = (
  q: ExamQuestion,
  scope: ExamScope,
): ExamQuestion => {
  const types: ExamQuestionType[] = [q.type];
  const generated = generateQuestions(scope, 1, types, [q]);
  if (generated.length > 0) {
    const g = generated[0];
    return {
      ...g,
      id: q.id,
      order: q.order,
      createdAt: q.createdAt,
      isIncludedInPaper: q.isIncludedInPaper,
    };
  }
  return q;
};

// ─────────────────────────────────────────────────────────────────────────────
// Page
// ─────────────────────────────────────────────────────────────────────────────

export default function ExamQuestionsGenerator() {
  // ── Tenant scope ─────────────────────────────────────────────────────────
  const [tenantId, setTenantId] = useState<string>(() => {
    if (typeof window === "undefined") return DEFAULT_TENANT;
    return localStorage.getItem(ACTIVE_TENANT_KEY) || DEFAULT_TENANT;
  });

  useEffect(() => {
    const handleStorage = () => {
      setTenantId(localStorage.getItem(ACTIVE_TENANT_KEY) || DEFAULT_TENANT);
    };
    window.addEventListener("storage", handleStorage);
    return () => window.removeEventListener("storage", handleStorage);
  }, []);

  // ── Question bank state ──────────────────────────────────────────────────
  const [questions, setQuestions] = useState<ExamQuestion[]>(() =>
    loadBank(tenantId)
  );

  // Reload bank when tenant changes
  useEffect(() => {
    setQuestions(loadBank(tenantId));
  }, [tenantId]);

  // Persist on every change
  useEffect(() => {
    saveBank(tenantId, questions);
  }, [tenantId, questions]);

  // ── UI scope state ───────────────────────────────────────────────────────
  const [scope, setScope] = useState<ExamScope>({
    academicYear: ACADEMIC_YEARS[ACADEMIC_YEARS.length - 1],
    term: TERMS[0],
    grade: "",
    learningArea: "",
    topic: "",
    strand: "",
    subStrand: "",
    difficulty: "medium",
    assessmentType: "Exam",
    schoolName: "",
    teacherName: "",
    totalMarks: 50,
    durationMinutes: 60,
    instructions: "Answer all questions in the spaces provided.",
    questionCount: 10,
    questionTypes: ["mcq"],
    difficultyDistribution: { easy: 30, medium: 50, hard: 20 },
  });

  // ── Derived filter state (must be initialized before handlers that reference filteredQuestions or includedQuestions) ──
  const filteredQuestions = useMemo(() => {
    return questions.filter((q) => {
      if (scope.academicYear && q.academicYear && q.academicYear !== scope.academicYear) return false;
      if (scope.term && q.term && normalizeTerm(q.term) !== normalizeTerm(scope.term)) return false;
      if (scope.grade && q.grade && normalizeGrade(q.grade) !== normalizeGrade(scope.grade)) return false;
      if (scope.learningArea && q.learningArea && normalizeSubject(q.learningArea) !== normalizeSubject(scope.learningArea)) return false;
      if (scope.topic && scope.topic !== "All Topics") {
        const targetTopic = scope.topic.toLowerCase().trim();
        const qTopic = (q.topic || "").toLowerCase();
        const qStrand = (q.strand || "").toLowerCase();
        const qSubStrand = (q.subStrand || "").toLowerCase();
        const qTags = Array.isArray(q.tags) ? q.tags.map(t => t.toLowerCase()) : [];
        const matchesTopic = qTopic.includes(targetTopic) || qStrand.includes(targetTopic) || qSubStrand.includes(targetTopic) || qTags.some(t => t.includes(targetTopic));
        if (!matchesTopic) return false;
      }
      if (scope.difficulty && scope.difficulty !== "ALL" && q.difficulty && q.difficulty !== scope.difficulty) return false;
      return true;
    });
  }, [questions, scope]);

  const includedQuestions = filteredQuestions.filter((q) => q.isIncludedInPaper);
  const paperQuestions = includedQuestions.slice(0, scope.questionCount || includedQuestions.length);
  const totalAvailable = includedQuestions.length;

  const [activeTab, setActiveTab] = useState<"builder" | "results" | "report">("builder");

  // ── Saved papers state ───────────────────────────────────────────────────
  const [savedPapers, setSavedPapers] = useState<SavedExamPaper[]>(() => loadSavedPapers(tenantId));
  const [showSavedPapersModal, setShowSavedPapersModal] = useState(false);
  const [savePaperTitle, setSavePaperTitle] = useState("");

  const totalInBank = questions.length;
  const [activeType, setActiveType] = useState<ExamQuestionType>("mcq");

  const topScrollRef = useRef<HTMLDivElement>(null);
  const bottomScrollRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const topSpacerRef = useRef<HTMLDivElement>(null);
  const bottomSpacerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const isSyncingScroll = useRef(false);

  useEffect(() => {
    const updateSpacers = () => {
      if (contentRef.current) {
        const w = `${contentRef.current.scrollWidth}px`;
        if (topSpacerRef.current) topSpacerRef.current.style.width = w;
        if (bottomSpacerRef.current) bottomSpacerRef.current.style.width = w;
      }
    };
    updateSpacers();
    const observer = new ResizeObserver(() => updateSpacers());
    if (contentRef.current) observer.observe(contentRef.current);
    return () => observer.disconnect();
  }, [savedPapers.length, totalInBank, activeType]);

  useEffect(() => {
    const refreshPapers = () => {
      setSavedPapers(loadSavedPapers(tenantId));
    };
    refreshPapers();
    window.addEventListener("munyaka:saved-exams-changed", refreshPapers);
    window.addEventListener("munyaka:saved-exams-updated", refreshPapers);
    window.addEventListener("storage", refreshPapers);
    return () => {
      window.removeEventListener("munyaka:saved-exams-changed", refreshPapers);
      window.removeEventListener("munyaka:saved-exams-updated", refreshPapers);
      window.removeEventListener("storage", refreshPapers);
    };
  }, [tenantId]);

  const handleSaveExamQuiz = useCallback(() => {
    if (questions.length === 0) {
      showWarning("Question bank is empty. Add or generate questions before saving a quiz/exam.");
      return;
    }
    const defaultTitle = `${scope.grade || "Untitled Grade"} ${scope.learningArea || "Untitled Subject"} ${scope.term || "Untitled Term"} Exam - ${new Date().toISOString().slice(0, 10)}`.trim();
    const titleInput = window.prompt("Enter a title for this saved exam / quiz:", defaultTitle);
    const title = titleInput?.trim() || defaultTitle;

    // Fall back: scope-filtered included > scope-filtered all > all questions
    const paperQList = (includedQuestions.length > 0 ? includedQuestions : (filteredQuestions.length > 0 ? filteredQuestions : questions)).slice(0, scope.questionCount || questions.length);

    const cleanTenantId = normalizeTenantId(tenantId);
    const newPaper: SavedExamPaper = {
      id: newId(),
      title,
      createdAt: nowISO(),
      scope,
      questions: [...paperQList],
    };

    try {
      const currentList = loadSavedPapers(cleanTenantId);
      const updatedList = [newPaper, ...currentList];
      saveSavedPapers(cleanTenantId, updatedList);
      
      // Immediate re-read verification
      const verifiedList = loadSavedPapers(cleanTenantId);
      setSavedPapers(verifiedList);
      
      window.dispatchEvent(new Event("munyaka:saved-exams-changed"));
      window.dispatchEvent(new Event("munyaka:saved-exams-updated"));
      
      // ─── Also mirror to the unified all_set_exams key ─────────────────────
      // This is the same key read by the All Set Exams page (/assessments/list),
      // so the saved exam/quiz appears there and can be previewed via its View
      // button (ExamViewModal). Mirrors what ExamCreator + CSVImporter already do.
      const ALL_SET_EXAMS_KEY = "all_set_exams";
      const totalMarks = paperQList.reduce((s, q) => s + (q.points || 0), 0);
      const scopeExt = scope as ExamScope & {
        assessmentType?: string;
        durationMinutes?: number;
        schoolName?: string;
        teacherName?: string;
        instructions?: string;
        subStrand?: string;
      };

      const assessment: Assessment & { grade?: string; stream?: string } = {
        id: newPaper.id,
        title: newPaper.title,
        category: (scopeExt.assessmentType || "formative") as string,
        classLevel: scope.grade || "—",
        grade: scope.grade || "",
        stream: "all",
        subject: scope.learningArea || "—",
        duration: scopeExt.durationMinutes || 60,
        totalMarks,
        randomizeQuestions: false,
        showImmediateFeedback: false,
        status: "published",
        questions: paperQList.map((q) => ({
          id: q.id,
          type: q.type === "mcq" ? "mcq" : "structured",
          prompt: q.prompt,
          points: q.points,
          order: q.order,
          ...(q.type === "mcq" && q.options ? { options: q.options } : {}),
          ...(q.correctOptionId ? { correctOptionId: q.correctOptionId } : {}),
          ...(q.type !== "mcq" ? { modelAnswer: q.answerKey } : {}),
          ...(q.type === "true_false" ? { correctAnswer: String(q.correctAnswer ?? false) } : {}),
          ...(q.markingScheme ? { rubric: q.markingScheme } : {}),
        })),
        createdAt: newPaper.createdAt,
        updatedAt: newPaper.createdAt,
      };

      try {
        let allSetExams: Array<Assessment & { grade?: string; stream?: string }> = [];
        const raw = localStorage.getItem(ALL_SET_EXAMS_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) allSetExams = parsed;
        }
        const withoutAll = allSetExams.filter((a) => a.id !== assessment.id);
        localStorage.setItem(ALL_SET_EXAMS_KEY, JSON.stringify([...withoutAll, assessment]));
        window.dispatchEvent(new Event("assessments_updated"));
      } catch (mirrorErr) {
        console.error("[ExamQuestionsGenerator] Failed to mirror exam to all_set_exams:", mirrorErr);
      }
      // ──────────────────────────────────────────────────────────────────────

      // ─── 1. Persist First, Then Reset Draft Preview Only ──────────────────
      // Clear active working preview / draft state so editor is ready for fresh subject exam creation
      setQuestions([]);
      setScope((prev) => ({
        ...prev,
        topic: "",
        strand: "",
        subStrand: "",
      }));

      // Show brief confirmation toast/banner with saved paper title and one-click Open Saved Exams action
      showSuccess(`Saved "${newPaper.title}"! Working canvas auto-cleared for fresh subject exam creation.`);
      setTimeout(() => {
        if (window.confirm(`Paper "${newPaper.title}" saved successfully!\n\nWould you like to open Saved Exams now to view it?`)) {
          setShowSavedPapersModal(true);
        }
      }, 300);
    } catch (err) {
      console.error("[ExamQuestionsGenerator] Error saving exam paper:", err);
      showError(`Failed to save exam paper to storage: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [questions, scope, tenantId, includedQuestions, filteredQuestions]);

  const handleLoadPaper = useCallback((paper: SavedExamPaper) => {
    if (!window.confirm(`Load "${paper.title}" into the current question bank? Existing un-saved questions will be replaced or appended.`)) return;
    setQuestions(paper.questions);
    const paperScope: ExamScope = paper.scope || ({} as ExamScope);
    setScope((prev) => ({
      ...prev,
      academicYear: paperScope.academicYear || prev.academicYear,
      term: paperScope.term || prev.term,
      grade: paperScope.grade || prev.grade,
      learningArea: paperScope.learningArea || prev.learningArea,
      topic: paperScope.topic || prev.topic,
    }));
    setShowSavedPapersModal(false);
    showSuccess(`Loaded "${paper.title}" into active workspace.`);
  }, []);

  const handleDuplicatePaper = useCallback((paper: SavedExamPaper) => {
    const copy: SavedExamPaper = {
      ...paper,
      id: newId(),
      title: `${paper.title} (Copy)`,
      createdAt: nowISO(),
    };
    const currentList = loadSavedPapers(tenantId);
    const updatedList = [copy, ...currentList];
    saveSavedPapers(tenantId, updatedList);
    setSavedPapers(updatedList);
    window.dispatchEvent(new Event("munyaka:saved-exams-changed"));
    window.dispatchEvent(new Event("munyaka:saved-exams-updated"));
    showSuccess(`Duplicated saved exam "${copy.title}".`);
  }, [tenantId]);

  const handleDeletePaper = useCallback((paperId: string) => {
    if (!window.confirm("Delete this saved exam / quiz from your saved bank?")) return;
    const currentList = loadSavedPapers(tenantId);
    const updatedList = currentList.filter((p) => p.id !== paperId);
    saveSavedPapers(tenantId, updatedList);
    setSavedPapers(updatedList);
    window.dispatchEvent(new Event("munyaka:saved-exams-changed"));
    window.dispatchEvent(new Event("munyaka:saved-exams-updated"));
    showSuccess("Saved exam deleted.");
  }, [tenantId]);

  const handleExportPaperJSON = useCallback((paper: SavedExamPaper) => {
    const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(paper, null, 2));
    const a = document.createElement("a");
    a.href = dataStr;
    a.download = `exam-quiz-${paper.title.replace(/\s+/g, "_").toLowerCase()}-${tenantId}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    showSuccess("Saved exam exported as JSON.");
  }, [tenantId]);

  // ── UI state ─────────────────────────────────────────────────────────────
  const [viewMode, setViewMode] = useState<"bank" | "print">("bank");
  const [showMarkingScheme, setShowMarkingScheme] = useState(false);
  const [editing, setEditing] = useState<ExamQuestion | null>(null);
  const [openEditDialog, setOpenEditDialog] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [aiMode, setAiMode] = useState(false);

  // ── Handlers ─────────────────────────────────────────────────────────────
  const setScopeField = useCallback((key: keyof ExamScope, value: string | number | string[]) => {
    setScope((prev) => ({ ...prev, [key]: value }));
  }, []);

  const addQuestion = useCallback(() => {
    const q = createBlankQuestion(activeType, questions.length + 1);
    setQuestions((prev) => [...prev, q]);
    setEditing(q);
    setOpenEditDialog(true);
  }, [questions.length, activeType]);

  const saveQuestion = useCallback((updated: ExamQuestion) => {
    setQuestions((prev) => {
      const next = prev.map((q) => (q.id === updated.id ? { ...updated, updatedAt: nowISO() } : q));
      return next.sort((a, b) => a.order - b.order);
    });
    setOpenEditDialog(false);
    setEditing(null);
  }, []);

  const duplicateQuestion = useCallback((id: string) => {
    const source = questions.find((q) => q.id === id);
    if (!source) return;
    const copy: ExamQuestion = {
      ...source,
      id: newId(),
      prompt: source.prompt ? `[Copy] ${source.prompt}` : "",
      order: questions.length + 1,
      createdAt: nowISO(),
      updatedAt: nowISO(),
      isIncludedInPaper: true,
    };
    setQuestions((prev) => [...prev, copy]);
    showSuccess("Question duplicated.");
  }, [questions.length]);

  const deleteQuestion = useCallback((id: string) => {
    if (!window.confirm("Delete this question from the bank? This cannot be undone.")) return;
    setQuestions((prev) => prev.filter((q) => q.id !== id));
    showSuccess("Question deleted.");
  }, []);

  const toggleInclusion = useCallback((id: string) => {
    setQuestions((prev) =>
      prev.map((q) => (q.id === id ? { ...q, isIncludedInPaper: !q.isIncludedInPaper, updatedAt: nowISO() } : q))
    );
  }, []);

  const clearBank = useCallback(() => {
    if (!window.confirm("Clear the entire question bank for this tenant? This cannot be undone.")) return;
    setQuestions([]);
    showWarning("Question bank cleared.");
  }, []);

  // ── AI / Local LLM Draft ─────────────────────────────────────────────────
  const isOffline = !navigator.onLine;
  const aiEndpoint = ""; // Configured via settings; empty = not configured
  const aiConfigured = aiEndpoint.length > 0;

  const handleAIDraft = useCallback(async () => {
    // Try AI first if configured and online; otherwise fall back to offline generator
    if (aiConfigured && !isOffline) {
      try {
        setIsGenerating(true);
        await new Promise((resolve) => setTimeout(resolve, 800));
        // AI endpoint would be called here; not wired yet — fall through to offline
        throw new Error("AI endpoint not implemented");
      } catch {
        showWarning("AI unavailable — falling back to offline generator.");
      } finally {
        setIsGenerating(false);
      }
    }

    // Offline fallback
    if (!scope.grade || !scope.learningArea) {
      showError("Please select Grade and Learning Area before generating.");
      return;
    }
    const types: ExamQuestionType[] = scope.questionTypes.length > 0 ? scope.questionTypes : ["mcq"];
    const generated = generateQuestions(scope, scope.questionCount, types, questions);
    setQuestions((prev) => {
      const next = [...prev, ...generated];
      return next.sort((a, b) => a.order - b.order);
    });
    showSuccess(`Generated ${generated.length} question(s) (offline engine).`);
  }, [aiConfigured, isOffline, scope, questions]);

  // ── Auto-Generate Questions ──────────────────────────────────────────────
  const handleAutoGenerate = useCallback(async () => {
    if (!scope.grade || !scope.learningArea) {
      showError("Please select Grade and Learning Area before generating.");
      return;
    }
    if (scope.questionCount < 1) {
      showError("Question count must be at least 1.");
      return;
    }

    if (aiMode) {
      await handleAIDraft();
      return;
    }

    setIsGenerating(true);
    try {
      await new Promise((resolve) => setTimeout(resolve, 300));

      const types: ExamQuestionType[] = scope.questionTypes.length > 0 ? scope.questionTypes : ["mcq"];
      const generated = generateQuestions(scope, scope.questionCount, types, questions);

      setQuestions((prev) => {
        const next = [...prev, ...generated];
        return next.sort((a, b) => a.order - b.order);
      });
      showSuccess(`Auto-generated ${generated.length} question(s) for ${scope.learningArea}.`);

      // Auto-switch active type if current tab has no generated matches
      const generatedTypes = [...new Set(generated.map((g) => g.type))];
      if (!generatedTypes.includes(activeType) && generatedTypes.length > 0) {
        setActiveType(generatedTypes[0]);
      }
    } catch {
      showError("Failed to generate questions. Please try again.");
    } finally {
      setIsGenerating(false);
    }
  }, [scope, questions, aiMode, handleAIDraft]);

  const handleRegenerateSingle = useCallback((id: string) => {
    const source = questions.find((q) => q.id === id);
    if (!source) return;
    const regenerated = regenerateSingleQuestion(source, scope);
    setQuestions((prev) =>
      prev.map((q) => (q.id === id ? regenerated : q)),
    );
    showSuccess("Question regenerated.");
  }, [questions, scope]);

  // ── Import / Export ──────────────────────────────────────────────────────
  const handleExportJSON = useCallback(() => {
    const data = {
      tenantId,
      exportedAt: nowISO(),
      questions,
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `exam-question-bank-${tenantId}-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showSuccess("Question bank exported as JSON.");
  }, [tenantId, questions]);

  const handleExportCSV = useCallback(() => {
    const headers = [
      "id", "type", "academicYear", "term", "grade", "learningArea", "topic", "strand",
      "difficulty", "points", "prompt", "answerKey", "markingScheme", "isIncludedInPaper",
    ];
    const rows = questions.map((q) => [
      q.id, q.type, q.academicYear, q.term, q.grade, q.learningArea, q.topic, q.strand,
      q.difficulty, q.points, `"${q.prompt.replace(/"/g, '""')}"`,
      `"${q.answerKey.replace(/"/g, '""')}"`, `"${q.markingScheme.replace(/"/g, '""')}"`,
      q.isIncludedInPaper,
    ]);
    const csv = [headers.join(","), ...rows.map((r) => r.join(","))].join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `exam-question-bank-${tenantId}-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showSuccess("Question bank exported as CSV.");
  }, [tenantId, questions]);

  const handleImportJSON = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      try {
        const parsed = JSON.parse(ev.target?.result as string);
        const imported: ExamQuestion[] = Array.isArray(parsed.questions) ? parsed.questions : Array.isArray(parsed) ? parsed : [];
        const valid = imported.filter(
          (q: any) => q && q.id && q.type && typeof q.prompt === "string"
        );
        if (valid.length === 0) {
          showError("No valid questions found in the file.");
          return;
        }
        setQuestions((prev) => {
          const next = [...prev, ...valid.map((q) => ({ ...q, id: newId(), order: prev.length + 1 }))];
          return next.sort((a, b) => a.order - b.order);
        });
        showSuccess(`Imported ${valid.length} question(s).`);
      } catch {
        showError("Failed to parse the import file.");
      }
    };
    reader.readAsText(file);
    e.target.value = "";
  }, []);

  // ── Print ────────────────────────────────────────────────────────────────
  const handlePrint = useCallback(() => {
    window.print();
  }, []);

  // ── Edit dialog form ─────────────────────────────────────────────────────
  const [draft, setDraft] = useState<ExamQuestion | null>(null);

  useEffect(() => {
    setDraft(editing ? { ...editing } : null);
  }, [editing]);

  const handleDraftChange = (key: string, value: any) => {
    if (!draft) return;
    setDraft((prev) => ({ ...prev, [key]: value, updatedAt: nowISO() }));
  };

  const handleDraftOptionChange = (optionId: string, field: "text" | "label", value: string) => {
    if (!draft || !draft.options) return;
    setDraft((prev) => ({
      ...prev,
      options: prev.options!.map((o) => (o.id === optionId ? { ...o, [field]: value } : o)),
      updatedAt: nowISO(),
    }));
  };

  const handleDraftAddOption = () => {
    if (!draft || !draft.options) return;
    const nextLabel = String.fromCharCode(65 + draft.options.length) as "A" | "B" | "C" | "D";
    setDraft((prev) => ({
      ...prev,
      options: [
        ...(prev.options || []),
        { id: nextLabel.toLowerCase() as "a" | "b" | "c" | "d", label: nextLabel, text: "" },
      ],
      updatedAt: nowISO(),
    }));
  };

  const handleDraftRemoveOption = (optionId: string) => {
    if (!draft || !draft.options || draft.options.length <= 2) return;
    setDraft((prev) => ({
      ...prev,
      options: prev.options!.filter((o) => o.id !== optionId),
      updatedAt: nowISO(),
    }));
  };

  const handleSubmitDraft = () => {
    if (!draft) return;
    if (!draft.prompt.trim()) {
      showError("Please enter a question prompt.");
      return;
    }
    if (draft.type === "mcq") {
      if (!draft.options || draft.options.some((o) => !o.text.trim())) {
        showError("Please fill in all MCQ options.");
        return;
      }
      let resolvedOptionId = draft.correctOptionId;
      if (!resolvedOptionId && draft.answerKey && draft.options) {
        const akTrimmed = draft.answerKey.trim();
        const akUpper = akTrimmed.toUpperCase();
        const akLower = akTrimmed.toLowerCase();
        // Check if answerKey matches option id or label (e.g. "a", "A", "b", etc.)
        const matchById = draft.options.find(
          (o) => o.id.toLowerCase() === akLower || o.label.toUpperCase() === akUpper
        );
        if (matchById) {
          resolvedOptionId = matchById.id;
        } else {
          // Check if answerKey matches numeric index 0-3 or 1-4
          const num = parseInt(akTrimmed, 10);
          if (!isNaN(num)) {
            const idx = num >= 1 && num <= draft.options.length ? num - 1 : num;
            if (idx >= 0 && idx < draft.options.length) {
              resolvedOptionId = draft.options[idx].id;
            }
          } else {
            // Check if answerKey matches option text value
            const matchByText = draft.options.find(
              (o) => o.text.trim().toLowerCase() === akLower || o.label.toUpperCase() === akUpper
            );
            if (matchByText) {
              resolvedOptionId = matchByText.id;
            }
          }
        }
      }
      if (!resolvedOptionId) {
        showError("Please select the correct MCQ option.");
        return;
      }
      // Ensure both correctOptionId and answerKey are synchronized before save
      const matchedOpt = draft.options.find((o) => o.id === resolvedOptionId);
      const syncedAnswerKey = matchedOpt ? matchedOpt.label : draft.answerKey;
      draft.correctOptionId = resolvedOptionId;
      draft.answerKey = syncedAnswerKey;
    }
    if (draft.type === "true_false" && draft.correctAnswer === undefined) {
      showError("Please select True or False.");
      return;
    }
    if (!draft.answerKey.trim()) {
      showError("Please enter an answer key.");
      return;
    }
    saveQuestion(draft);
  };

  const handleDraftSetCorrect = (optionId: string) => {
    if (!draft) return;
    setDraft((prev) => ({ ...prev, correctOptionId: optionId, updatedAt: nowISO() }));
  };

  // ─────────────────────────────────────────────────────────────────────────
  // Render: Bank Manager
  // ─────────────────────────────────────────────────────────────────────────
  const renderBank = () => (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-indigo-600">
            <GraduationCap className="w-6 h-6" />
            <h1 className="text-xl font-bold text-slate-900">Exam / Quiz Questions Generator</h1>
          </div>
          <p className="text-slate-500 text-sm mt-1">
            Tenant-scoped, offline-first question bank. Data is kept under tenant-scoped
            localStorage keys, completely separate from marks and marks history.
          </p>
        </div>
        <Badge variant="outline" className="text-xs font-bold uppercase tracking-wider">
          Tenant: {tenantId}
        </Badge>
      </div>

      {/* Scope / filter controls */}
      <Card className="border-slate-200 shadow-sm">
        <CardHeader className="flex flex-row items-center justify-between gap-2 p-4">
          <div className="flex items-center gap-2">
            <List className="w-4 h-4 text-indigo-500" />
            <span className="font-semibold text-slate-700">Scope &amp; Filter</span>
          </div>
          <p className="text-xs text-slate-400">
            {totalInBank} in bank &middot; {totalAvailable} match scope &middot; {paperQuestions.length} in paper
          </p>
        </CardHeader>
        <CardContent className="p-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 lg:grid-cols-8 gap-3">
            <div className="space-y-2">
              <Label className="text-xs font-semibold text-slate-600">Academic Year</Label>
              <Select
                value={scope.academicYear}
                onValueChange={(v) => setScopeField("academicYear", v)}
              >
                <SelectTrigger className="h-10">
                  <SelectValue placeholder="Year" />
                </SelectTrigger>
                <SelectContent>
                  {ACADEMIC_YEARS.map((y) => (
                    <SelectItem key={y} value={y}>{y}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label className="text-xs font-semibold text-slate-600">Term</Label>
              <Select value={scope.term} onValueChange={(v) => setScopeField("term", v)}>
                <SelectTrigger className="h-10">
                  <SelectValue placeholder="Term" />
                </SelectTrigger>
                <SelectContent>
                  {TERMS.map((t) => (
                    <SelectItem key={t} value={t}>{t}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label className="text-xs font-semibold text-slate-600">Grade</Label>
              <Select value={scope.grade} onValueChange={(v) => setScopeField("grade", v)}>
                <SelectTrigger className="h-10">
                  <SelectValue placeholder="Grade" />
                </SelectTrigger>
                <SelectContent>
                  {GRADES.map((g) => (
                    <SelectItem key={g} value={g}>{g}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label className="text-xs font-semibold text-slate-600">Learning Area</Label>
              <Select value={scope.learningArea} onValueChange={(v) => setScopeField("learningArea", v)}>
                <SelectTrigger className="h-10">
                  <SelectValue placeholder="Subject" />
                </SelectTrigger>
                <SelectContent>
                  {LEARNING_AREAS.map((a) => (
                    <SelectItem key={a} value={a}>{a}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label className="text-xs font-semibold text-slate-600">Topic / Strand</Label>
              <Input
                value={scope.topic}
                onChange={(e) => setScopeField("topic", e.target.value)}
                placeholder="e.g. Algebra"
                className="h-10"
              />
            </div>
            <div className="space-y-2">
              <Label className="text-xs font-semibold text-slate-600">Difficulty</Label>
              <Select value={scope.difficulty || "ALL"} onValueChange={(v) => setScopeField("difficulty", v)}>
                <SelectTrigger className="h-10">
                  <SelectValue placeholder="Any" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ALL">Any</SelectItem>
                  {DIFFICULTIES.map((d) => (
                    <SelectItem key={d} value={d}>{DIFFICULTY_LABELS[d]}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label className="text-xs font-semibold text-slate-600">Question Count</Label>
              <Input
                type="number"
                min={1}
                value={scope.questionCount}
                onChange={(e) => setScopeField("questionCount", Math.max(1, parseInt(e.target.value) || 1))}
                className="h-10"
              />
            </div>
            <div className="space-y-2">
              <Label className="text-xs font-semibold text-slate-600">Question Types</Label>
              <div className="flex gap-1">
                {QUESTION_TYPES.map((qt) => (
                  <button
                    key={qt.value}
                    type="button"
                    onClick={() => {
                      const selected = scope.questionTypes.includes(qt.value)
                        ? scope.questionTypes.filter((t) => t !== qt.value)
                        : [...scope.questionTypes, qt.value];
                      setScopeField("questionTypes", selected.length > 0 ? selected : ["mcq"]);
                    }}
                    className={cn(
                      "px-2 py-1.5 rounded-lg text-xs font-medium border transition-all",
                      scope.questionTypes.includes(qt.value)
                        ? "bg-indigo-600 text-white border-indigo-600"
                        : "bg-white text-slate-600 border-slate-200 hover:border-indigo-300"
                    )}
                  >
                    {qt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Actions */}
      <div className="flex flex-col gap-2">
        {/* Top Scroll Rail */}
        <div
          ref={topScrollRef}
          onScroll={() => {
            if (isSyncingScroll.current) return;
            isSyncingScroll.current = true;
            const left = topScrollRef.current?.scrollLeft || 0;
            if (toolbarRef.current) toolbarRef.current.scrollLeft = left;
            if (bottomScrollRef.current) bottomScrollRef.current.scrollLeft = left;
            setTimeout(() => {
              isSyncingScroll.current = false;
            }, 50);
          }}
          className="overflow-x-auto w-full scrollbar-thin h-3 bg-slate-100 rounded-full"
        >
          <div ref={topSpacerRef} className="h-full pointer-events-none" />
        </div>

        {/* Toolbar Container */}
        <div
          ref={toolbarRef}
          onScroll={() => {
            if (isSyncingScroll.current) return;
            isSyncingScroll.current = true;
            const left = toolbarRef.current?.scrollLeft || 0;
            if (topScrollRef.current) topScrollRef.current.scrollLeft = left;
            if (bottomScrollRef.current) bottomScrollRef.current.scrollLeft = left;
            setTimeout(() => {
              isSyncingScroll.current = false;
            }, 50);
          }}
          className="overflow-x-hidden pb-2 w-full"
        >
          <div ref={contentRef} className="flex items-center gap-2 w-max min-w-full">
            <Button
              onClick={addQuestion}
              className="rounded-xl font-semibold bg-gradient-to-r from-indigo-500 to-purple-600 hover:from-indigo-600 hover:to-purple-700 shrink-0"
            >
              <Plus className="w-4 h-4 mr-2" />
              Add {activeType.replace("_", " ").toUpperCase()} Question
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={handleSaveExamQuiz}
              disabled={questions.length === 0}
              className={cn(
                "rounded-xl border-indigo-200 text-indigo-600 hover:bg-indigo-50 shrink-0",
                questions.length === 0 && "opacity-50 cursor-not-allowed"
              )}
            >
              <BookmarkPlus className="w-4 h-4 mr-2" />
              Save Exam / Quiz
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setSavedPapers(loadSavedPapers(tenantId));
                setShowSavedPapersModal(true);
              }}
              className="rounded-xl border-indigo-200 text-indigo-600 hover:bg-indigo-50 shrink-0"
            >
              <FolderOpen className="w-4 h-4 mr-2" />
              Saved Exams ({savedPapers.length})
            </Button>
            <Button
              onClick={handleAutoGenerate}
              disabled={isGenerating || !scope.grade || !scope.learningArea}
              className={cn(
                "rounded-xl font-semibold bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-emerald-600 hover:to-teal-700 shrink-0",
                isGenerating ? "opacity-80 cursor-not-allowed" : ""
              )}
            >
              {isGenerating ? (
                <>
                  <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin mr-2" />
                  Generating...
                </>
              ) : (
                <>
                  <Bot className="w-4 h-4 mr-2" />
                  Auto-Generate Questions
                </>
              )}
            </Button>
            <Button
              variant="outline"
              onClick={clearBank}
              disabled={totalInBank === 0}
              className="rounded-xl text-red-500 border-red-200 hover:bg-red-50 hover:text-red-600 shrink-0"
            >
              <Trash2 className="w-4 h-4 mr-2" />
              Clear Bank
            </Button>
          </div>
        </div>

        {/* Bottom Scroll Rail */}
        <div
          ref={bottomScrollRef}
          onScroll={() => {
            if (isSyncingScroll.current) return;
            isSyncingScroll.current = true;
            const left = bottomScrollRef.current?.scrollLeft || 0;
            if (toolbarRef.current) toolbarRef.current.scrollLeft = left;
            if (topScrollRef.current) topScrollRef.current.scrollLeft = left;
            setTimeout(() => {
              isSyncingScroll.current = false;
            }, 50);
          }}
          className="overflow-x-auto w-full scrollbar-thin h-3 bg-slate-100 rounded-full"
        >
          <div ref={bottomSpacerRef} className="h-full pointer-events-none" />
        </div>
      </div>

      {/* Question bank list */}
      {filteredQuestions.length === 0 ? (
        <Card className="border-2 border-dashed border-slate-200 rounded-3xl">
          <CardContent className="py-20 flex flex-col items-center justify-center text-center">
            <div className="w-16 h-16 rounded-2xl bg-slate-100 flex items-center justify-center mb-4">
              <List className="w-8 h-8 text-slate-400" />
            </div>
            <h3 className="text-lg font-semibold text-slate-700 mb-2">No questions match this scope</h3>
            <p className="text-slate-500 mb-4">
              Add your first question or broaden the filters above.
            </p>
            <Button onClick={addQuestion} className="rounded-xl">
              <Plus className="w-4 h-4 mr-2" />
              Add Question
            </Button>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {filteredQuestions.map((q) => {
            const isMCQ = q.type === "mcq";
            return (
              <Card
                key={q.id}
                className={cn(
                  "border-0 shadow-sm rounded-2xl overflow-hidden transition-all",
                  q.isIncludedInPaper
                    ? "ring-1 ring-indigo-200 bg-indigo-50/40"
                    : "bg-slate-50/30 border-slate-200/50"
                )}
              >
                <div className="p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                    <div className="flex items-center gap-2">
                      <Badge variant="outline" className={TYPE_BADGE[q.type]}>[Q{q.order}]</Badge>
                      <Badge variant="outline" className={DIFFICULTY_BADGE[q.difficulty]}>{DIFFICULTY_LABELS[q.difficulty]}</Badge>
                      <Badge variant="outline" className="text-xs">{q.learningArea}</Badge>
                      <Badge variant="outline" className="text-xs">{q.grade}</Badge>
                    </div>
                    <div className="flex items-center gap-2">
                      <label className="flex items-center gap-2 cursor-pointer text-sm font-medium text-slate-700 select-none">
                        <input
                          type="checkbox"
                          checked={q.isIncludedInPaper}
                          onChange={() => toggleInclusion(q.id)}
                          className="w-4 h-4 rounded accent-indigo-600"
                        />
                        {q.isIncludedInPaper ? "Include in paper" : "Excluded from paper"}
                      </label>
                    </div>
                  </div>

                  <div className="mb-3">
                    <Label className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">Prompt</Label>
                    <p className="text-slate-800 text-sm leading-relaxed">{q.prompt || "<em>No prompt yet</em>"}</p>
                  </div>

                  {isMCQ && q.options && q.options.length > 0 && (
                    <div className="mb-3">
                      <Label className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">Options</Label>
                      <div className="grid grid-cols-2 gap-2 text-sm">
                        {q.options.map((o) => (
                          <div
                            key={o.id}
                            className={cn(
                              "p-2 rounded-lg border text-xs flex items-center gap-2",
                              q.correctOptionId === o.id
                                ? "border-emerald-400 bg-emerald-50 text-emerald-800"
                                : "border-slate-200 bg-white text-slate-600"
                            )}
                          >
                            <span className="font-bold">{o.label}.</span> {o.text || "<em>empty</em>"}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {q.type === "true_false" && (
                    <div className="mb-3">
                      <Label className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">Answer</Label>
                      <span className={cn("text-sm font-medium", q.correctAnswer === true ? "text-emerald-600" : q.correctAnswer === false ? "text-rose-600" : "text-slate-400")}>
                        {q.correctAnswer === true ? "True" : q.correctAnswer === false ? "False" : "<em>not set</em>"}
                      </span>
                    </div>
                  )}

                  <div className="mb-3">
                    <Label className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">Answer Key</Label>
                    <p className="text-sm text-slate-700">{q.answerKey || "<em>not set</em>"}</p>
                  </div>

                  <div className="flex items-center justify-between gap-3 pt-3 border-t border-slate-100">
                    <div className="text-xs text-slate-400">
                      {q.term} &middot; {q.academicYear} &middot; {q.points} pts
                    </div>
                    <div className="flex items-center gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setEditing(q);
                          setOpenEditDialog(true);
                        }}
                        className="rounded-lg text-indigo-600 border-indigo-200 hover:bg-indigo-50"
                      >
                        <Edit3 className="w-3.5 h-3.5 mr-1" />
                        Edit
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => handleRegenerateSingle(q.id)}
                        className="rounded-lg text-teal-600 border-teal-200 hover:bg-teal-50"
                      >
                        <RotateCcw className="w-3.5 h-3.5 mr-1" />
                        Regenerate
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => duplicateQuestion(q.id)}
                        className="rounded-lg text-slate-600 border-slate-200 hover:bg-slate-100"
                      >
                        <Copy className="w-3.5 h-3.5 mr-1" />
                        Duplicate
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => deleteQuestion(q.id)}
                        className="rounded-lg text-red-500 border-red-200 hover:bg-red-50 hover:text-red-600"
                      >
                        <Trash2 className="w-3.5 h-3.5 mr-1" />
                        Delete
                      </Button>
                    </div>
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {/* Bottom action bar */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 pt-4 border-t border-slate-200">
        <div className="flex items-center gap-3 text-sm text-slate-500">
          <span className="font-semibold">Offline-first:</span> all data persists in localStorage under tenant-scoped keys.
          <div className="flex items-center gap-2">
            <Switch
              checked={aiMode}
              onCheckedChange={setAiMode}
              className="w-8 h-4"
            />
            <span className="text-xs font-medium">{aiMode ? "AI Mode" : "Offline Mode"}</span>
          </div>
        </div>
        <div className="flex gap-3">
          <Button
            onClick={handleExportJSON}
            variant="outline"
            className="rounded-xl"
          >
            <Download className="w-4 h-4 mr-2" />
            Export JSON
          </Button>
          <Button
            onClick={handleExportCSV}
            variant="outline"
            className="rounded-xl"
          >
            <Download className="w-4 h-4 mr-2" />
            Export CSV
          </Button>
          <input
            type="file"
            accept=".json"
            className="hidden"
            onChange={handleImportJSON}
          />
          <Button
            variant="outline"
            onClick={() => {
              const hiddenInput = document.querySelector(
                'input[type="file"][accept=".json"]'
              ) as HTMLInputElement | null;
              hiddenInput?.click();
            }}
            className="rounded-xl"
          >
            <Upload className="w-4 h-4 mr-2" />
            Import JSON
          </Button>
          <Button
            onClick={() => setViewMode("print")}
            disabled={paperQuestions.length === 0}
            className="rounded-xl font-semibold bg-indigo-600 text-white hover:bg-indigo-700"
          >
            <Printer className="w-4 h-4 mr-2" />
            Print Exam Paper
          </Button>
          <Button
            onClick={handleAIDraft}
            disabled={isOffline || !aiConfigured}
            className={cn(
              "rounded-xl text-xs font-medium px-3 py-2 flex items-center gap-2",
              isOffline || !aiConfigured
                ? "bg-slate-200 text-slate-400 border-slate-300 cursor-not-allowed"
                : "bg-amber-500 text-white hover:bg-amber-600"
            )}
            title={
              isOffline
                ? "AI drafting unavailable while offline"
                : !aiConfigured
                  ? "AI / Local LLM not configured"
                  : "Generate AI draft questions"
            }
          >
            <Bot className="w-3.5 h-3.5 mr-1" />
            AI Draft
            {isOffline && <span className="text-xs opacity-70">(offline)</span>}
          </Button>
        </div>
      </div>
    </div>
  );

  // ─────────────────────────────────────────────────────────────────────────
  // Render: Print View
  // ─────────────────────────────────────────────────────────────────────────
  const renderPrint = () => (
    <div className="print-view max-w-4xl mx-auto p-6">
      <div className="flex items-center justify-between mb-8 border-b border-slate-300 pb-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Exam Paper</h1>
          <p className="text-sm text-slate-500">
            {tenantId} &middot; {scope.academicYear} &middot; {scope.term} &middot; {scope.grade} &middot; {scope.learningArea}
          </p>
        </div>
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-2 cursor-pointer text-sm font-medium text-slate-700">
            <input
              type="checkbox"
              checked={showMarkingScheme}
              onChange={(e) => setShowMarkingScheme(e.target.checked)}
              className="w-4 h-4 rounded accent-indigo-600"
            />
            Show Teacher Marking Scheme
          </label>
          <Button onClick={handlePrint} className="rounded-xl bg-slate-900 text-white hover:bg-slate-800">
            <Printer className="w-4 h-4 mr-2" />
            Print
          </Button>
          <Button
            onClick={() => setViewMode("bank")}
            variant="outline"
            className="rounded-xl"
          >
            <X className="w-4 h-4 mr-2" />
            Back to Bank
          </Button>
        </div>
      </div>

      <div className="space-y-6">
        <div className="bg-slate-100 p-4 rounded-xl text-sm text-slate-600 mb-4">
          <p className="font-bold mb-1">Instructions:</p>
          <p>Answer all questions in the spaces provided. This paper contains {paperQuestions.length} question(s).</p>
        </div>

        {paperQuestions.map((q, index) => (
          <div key={q.id} className="border border-slate-200 rounded-xl p-5 break-inside-auto">
            <div className="flex items-center justify-between mb-3">
              <span className="font-bold text-indigo-600">Question {index + 1}</span>
              <span className={cn("text-xs font-bold px-2 py-0.5 rounded", TYPE_BADGE[q.type])}>
                {q.type.replace("_", " ").toUpperCase()}
              </span>
              <span className="text-xs text-slate-500">{q.points} pts</span>
            </div>
            <p className="text-slate-800 text-sm leading-relaxed mb-3">{q.prompt}</p>

            {q.type === "mcq" && q.options && (
              <div className="space-y-2 mb-3">
                {q.options.map((o) => (
                  <div key={o.id} className="flex items-center gap-3 pl-4">
                    <input
                      type="radio"
                      name={`print_q_${q.id}`}
                      className="w-4 h-4 accent-indigo-600"
                    />
                    <span className="font-bold text-slate-700">{o.label}.</span>
                    <span className="text-slate-600">{o.text}</span>
                  </div>
                ))}
              </div>
            )}

            {q.type === "true_false" && (
              <div className="flex items-center gap-3 pl-4 mb-3">
                <input type="radio" name={`print_q_${q.id}`} className="w-4 h-4 accent-indigo-600" />
                <span className="font-bold text-slate-700">True</span>
                <input type="radio" name={`print_q_${q.id}`} className="w-4 h-4 accent-indigo-600 ml-4" />
                <span className="font-bold text-slate-700">False</span>
              </div>
            )}

            {(q.type === "short_answer" || q.type === "structured") && (
              <div className="mb-3">
                <div className="h-24 border border-slate-200 rounded-lg text-slate-400 text-sm italic flex items-center justify-center">
                  Answer space
                </div>
              </div>
            )}

            {showMarkingScheme && (
              <div className="mt-4 pt-4 border-t border-slate-200 bg-amber-50 rounded-lg p-3">
                <div className="flex items-center gap-2 mb-2">
                  <ShieldAlert className="w-4 h-4 text-amber-600" />
                  <span className="text-xs font-bold text-amber-800 uppercase tracking-wider">Marking Scheme</span>
                </div>
                <div className="space-y-1 text-sm">
                  <p className="text-amber-700"><span className="font-bold">Answer Key:</span> {q.answerKey || "<em>not set</em>"}</p>
                  <p className="text-amber-700"><span className="font-bold">Rubric / Notes:</span> {q.markingScheme || "<em>none</em>"}</p>
                </div>
              </div>
            )}
          </div>
        ))}

        {paperQuestions.length === 0 && (
          <div className="text-center py-12 text-slate-400">
            No questions in the generated paper. Adjust scope or include questions in the bank.
          </div>
        )}
      </div>

      {/* Print-only styles */}
      <style>{`
        @media print {
          .print-view .no-print, .print-view button, .print-view input[type="checkbox"]:not([data-print]) { display: none !important; }
          .print-view { background: white !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
          .print-view .border { border-color: #cbd5e1 !important; }
        }
      `}</style>
    </div>
  );

  // ─────────────────────────────────────────────────────────────────────────
  // Edit / Add dialog
  // ─────────────────────────────────────────────────────────────────────────
  const renderDialog = () => (
    <Dialog open={openEditDialog} onOpenChange={setOpenEditDialog}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl">
        <DialogHeader>
          <DialogTitle>{editing ? "Edit Question" : "Add Question"}</DialogTitle>
          <DialogDescription>
            Configure the question, answer key, and marking scheme / rubric.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4 p-4">
          {!draft && <p className="text-slate-400 text-sm">Select a question to edit.</p>}
          {draft && (
            <>
              <div className="space-y-2">
                <Label className="text-sm font-semibold text-slate-700">Question Type</Label>
                <div className="flex gap-2">
                  {QUESTION_TYPES.map((qt) => (
                    <button
                      key={qt.value}
                      type="button"
                      onClick={() => {
                        const next = createBlankQuestion(qt.value, draft.order);
                        setDraft(next);
                        setActiveType(qt.value);
                      }}
                      className={cn(
                        "flex-1 px-3 py-2 rounded-lg text-sm font-medium border transition-all",
                        draft.type === qt.value
                          ? "bg-indigo-600 text-white border-indigo-600"
                          : "bg-white text-slate-600 border-slate-200 hover:border-indigo-300"
                      )}
                    >
                      {qt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label className="text-sm font-semibold text-slate-700">Academic Year</Label>
                  <Select value={draft.academicYear} onValueChange={(v) => handleDraftChange("academicYear", v)}>
                    <SelectTrigger className="h-10"><SelectValue placeholder="Year" /></SelectTrigger>
                    <SelectContent>
                      {ACADEMIC_YEARS.map((y) => (
                        <SelectItem key={y} value={y}>{y}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label className="text-sm font-semibold text-slate-700">Term</Label>
                  <Select value={draft.term} onValueChange={(v) => handleDraftChange("term", v)}>
                    <SelectTrigger className="h-10"><SelectValue placeholder="Term" /></SelectTrigger>
                    <SelectContent>
                      {TERMS.map((t) => (
                        <SelectItem key={t} value={t}>{t}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label className="text-sm font-semibold text-slate-700">Grade</Label>
                  <Select value={draft.grade} onValueChange={(v) => handleDraftChange("grade", v)}>
                    <SelectTrigger className="h-10"><SelectValue placeholder="Grade" /></SelectTrigger>
                    <SelectContent>
                      {GRADES.map((g) => (
                        <SelectItem key={g} value={g}>{g}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label className="text-sm font-semibold text-slate-700">Learning Area</Label>
                  <Select value={draft.learningArea} onValueChange={(v) => handleDraftChange("learningArea", v)}>
                    <SelectTrigger className="h-10"><SelectValue placeholder="Subject" /></SelectTrigger>
                    <SelectContent>
                      {LEARNING_AREAS.map((a) => (
                        <SelectItem key={a} value={a}>{a}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label className="text-sm font-semibold text-slate-700">Topic</Label>
                  <Input value={draft.topic} onChange={(e) => handleDraftChange("topic", e.target.value)} className="h-10" />
                </div>
                <div className="space-y-2">
                  <Label className="text-sm font-semibold text-slate-700">Strand</Label>
                  <Input value={draft.strand} onChange={(e) => handleDraftChange("strand", e.target.value)} className="h-10" />
                </div>
                <div className="space-y-2">
                  <Label className="text-sm font-semibold text-slate-700">Difficulty</Label>
                  <Select value={draft.difficulty} onValueChange={(v) => handleDraftChange("difficulty", v)}>
                    <SelectTrigger className="h-10"><SelectValue placeholder="Medium" /></SelectTrigger>
                    <SelectContent>
                      {DIFFICULTIES.map((d) => (
                        <SelectItem key={d} value={d}>{DIFFICULTY_LABELS[d]}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label className="text-sm font-semibold text-slate-700">Points</Label>
                  <Input
                    type="number"
                    min={1}
                    value={draft.points}
                    onChange={(e) => handleDraftChange("points", Math.max(1, parseInt(e.target.value) || 1))}
                    className="h-10"
                  />
                </div>
              </div>

              <div className="space-y-2">
                <Label className="text-sm font-semibold text-slate-700">Question Prompt</Label>
                <Textarea
                  value={draft.prompt}
                  onChange={(e) => handleDraftChange("prompt", e.target.value)}
                  placeholder="Enter the question prompt..."
                  className="min-h-[120px] rounded-xl"
                />
              </div>

              {draft.type === "mcq" && (
                <div className="space-y-3">
                  <Label className="text-sm font-semibold text-slate-700">Answer Options (A–D)</Label>
                  <div className="space-y-2">
                    {(draft.options || []).map((o) => (
                      <div key={o.id} className="flex items-center gap-3 p-3 rounded-lg border border-slate-200 bg-white">
                        <span className="font-bold text-slate-600 w-6">{o.label}.</span>
                        <Input
                          value={o.text}
                          onChange={(e) => handleDraftOptionChange(o.id, "text", e.target.value)}
                          placeholder={`Option ${o.label}`}
                          className="flex-1 h-9"
                        />
                        <button
                          type="button"
                          onClick={() => handleDraftSetCorrect(o.id)}
                          className={cn(
                            "w-6 h-6 rounded-full border flex items-center justify-center text-xs font-bold",
                            draft.correctOptionId === o.id
                              ? "bg-emerald-500 text-white border-emerald-500"
                              : "bg-white text-slate-400 border-slate-300 hover:border-indigo-400"
                          )}
                        >
                          {draft.correctOptionId === o.id ? <Check className="w-3 h-3" /> : <X className="w-3 h-3" />}
                        </button>
                        {draft.options!.length > 2 && (
                          <button
                            type="button"
                            onClick={() => handleDraftRemoveOption(o.id)}
                            className="text-slate-400 hover:text-red-500"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    ))}
                    <Button variant="outline" size="sm" onClick={handleDraftAddOption} className="rounded-lg">
                      <Plus className="w-3 h-3 mr-1" />
                      Add Option
                    </Button>
                  </div>
                </div>
              )}

              {draft.type === "true_false" && (
                <div className="space-y-2">
                  <Label className="text-sm font-semibold text-slate-700">Correct Answer</Label>
                  <div className="flex gap-4">
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="radio"
                        name="tf_answer"
                        checked={draft.correctAnswer === true}
                        onChange={() => handleDraftChange("correctAnswer", true)}
                        className="w-4 h-4 accent-indigo-600"
                      />
                      True
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="radio"
                        name="tf_answer"
                        checked={draft.correctAnswer === false}
                        onChange={() => handleDraftChange("correctAnswer", false)}
                        className="w-4 h-4 accent-indigo-600"
                      />
                      False
                    </label>
                  </div>
                </div>
              )}

              <div className="space-y-2">
                <Label className="text-sm font-semibold text-slate-700">Answer Key</Label>
                <Textarea
                  value={draft.answerKey}
                  onChange={(e) => handleDraftChange("answerKey", e.target.value)}
                  placeholder="The correct answer / answer key..."
                  className="min-h-[100px] rounded-xl font-mono text-sm"
                />
              </div>

              <div className="space-y-2">
                <Label className="text-sm font-semibold text-slate-700">Marking Scheme / Rubric Note</Label>
                <Textarea
                  value={draft.markingScheme}
                  onChange={(e) => handleDraftChange("markingScheme", e.target.value)}
                  placeholder="Rubric notes, awarding guidance, partial credit..."
                  className="min-h-[100px] rounded-xl"
                />
              </div>
            </>
          )}
        </div>
        <DialogFooter>
          <Button onClick={() => setOpenEditDialog(false)} variant="outline" className="rounded-xl">
            Cancel
          </Button>
          <Button onClick={handleSubmitDraft} className="rounded-xl bg-indigo-600 text-white hover:bg-indigo-700">
            {editing ? "Save Changes" : "Add to Bank"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );

  // ─────────────────────────────────────────────────────────────────────────
  // Render: Saved Exams Modal
  // ─────────────────────────────────────────────────────────────────────────
  const renderSavedPapersModal = () => (
    <Dialog open={showSavedPapersModal} onOpenChange={setShowSavedPapersModal}>
      <DialogContent className="z-50 max-w-2xl max-h-[80vh] overflow-y-auto rounded-2xl">
        <DialogHeader>
          <div className="flex items-center justify-between">
            <DialogTitle>Saved Exams / Quizzes</DialogTitle>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => exportTenantSavedPapersJSON(tenantId)}
                className="rounded-lg text-indigo-600 border-indigo-200 hover:bg-indigo-50 text-xs"
              >
                <Download className="w-3.5 h-3.5 mr-1" />
                Export Bank JSON
              </Button>
              <input
                type="file"
                accept=".json"
                id="import-saved-papers-file"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  const reader = new FileReader();
                  reader.onload = (ev) => {
                    const text = ev.target?.result as string;
                    const res = importTenantSavedPapersJSON(tenantId, text);
                    if (res.success) {
                      setSavedPapers(loadSavedPapers(tenantId));
                      showSuccess(`Successfully imported ${res.count} saved exam paper(s).`);
                    } else {
                      showError(res.error || "Failed to import saved exam papers.");
                    }
                  };
                  reader.readAsText(file);
                  e.target.value = "";
                }}
              />
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  document.getElementById("import-saved-papers-file")?.click();
                }}
                className="rounded-lg text-indigo-600 border-indigo-200 hover:bg-indigo-50 text-xs"
              >
                <Upload className="w-3.5 h-3.5 mr-1" />
                Import Bank JSON
              </Button>
            </div>
          </div>
          <DialogDescription>
            {savedPapers.length} saved paper(s) for tenant "{normalizeTenantId(tenantId)}" (storage key: <code className="text-xs bg-slate-100 px-1 py-0.5 rounded">{getSavedExamPapersKey(tenantId)}</code>). Load, preview, or delete a saved paper.
          </DialogDescription>
        </DialogHeader>
        <div className="p-4 space-y-4">
          {savedPapers.length === 0 ? (
            <Card className="border-2 border-dashed border-slate-200 rounded-2xl">
              <CardContent className="py-12 flex flex-col items-center justify-center text-center">
                <FolderOpen className="w-12 h-12 text-slate-400 mb-3" />
                <h3 className="text-lg font-semibold text-slate-700">No saved exams yet</h3>
                <p className="text-slate-500 text-sm">
                  Generate questions and click "Save Exam / Quiz" to save a paper here.
                </p>
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-3">
              {savedPapers.map((paper) => {
                const qCount = Array.isArray(paper.questions) ? paper.questions.length : 0;
                const paperScope: ExamScope = paper.scope || ({} as ExamScope);
                return (
                  <Card key={paper.id} className="border-slate-200 rounded-xl overflow-hidden">
                    <CardContent className="p-4">
                      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                        <div>
                          <h3 className="font-semibold text-slate-800">{paper.title || "Untitled Exam"}</h3>
                          <p className="text-xs text-slate-500">
                            {qCount} question(s) &middot; {paperScope.grade || "—"} &middot; {paperScope.learningArea || "—"} &middot; {paperScope.term || "—"}
                          </p>
                        </div>
                        <div className="flex items-center gap-2">
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => {
                              handleLoadPaper(paper);
                              setShowSavedPapersModal(false);
                            }}
                            className="rounded-lg text-indigo-600 border-indigo-200 hover:bg-indigo-50"
                          >
                            <List className="w-3.5 h-3.5 mr-1" />
                            Load
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => {
                              handleLoadPaper(paper);
                              setViewMode("print");
                              setShowSavedPapersModal(false);
                            }}
                            className="rounded-lg text-teal-600 border-teal-200 hover:bg-teal-50"
                          >
                            <Printer className="w-3.5 h-3.5 mr-1" />
                            Preview
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => handleDeletePaper(paper.id)}
                            className="rounded-lg text-red-500 border-red-200 hover:bg-red-50 hover:text-red-600"
                          >
                            <Trash2 className="w-3.5 h-3.5 mr-1" />
                            Delete
                          </Button>
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}
        </div>
        <DialogFooter>
          <Button onClick={() => setShowSavedPapersModal(false)} variant="outline" className="rounded-xl">
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 py-8">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8">
        {viewMode === "bank" ? renderBank() : renderPrint()}
        {renderDialog()}
        {renderSavedPapersModal()}
      </div>
    </div>
  );
}
