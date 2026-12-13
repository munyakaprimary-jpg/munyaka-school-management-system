import React, { useMemo } from 'react';
import { BookOpen, Check, Copy, GraduationCap, Layers, Plus, Trash2, Users } from 'lucide-react';
import { normalizeKey } from '@/utils/caseNormalize';
import {
  ALL_STREAMS,
  StaffAllocationRule,
  allocationRuleLabel,
  createAllocationRuleId,
  createEmptyAllocationRule,
  isAllStreamsRule,
  summarizeAllocationRules,
} from '@/utils/staffAllocationRules';

export interface AllocationRulesEditorProps {
  rules: StaffAllocationRule[];
  onChange: (rules: StaffAllocationRule[]) => void;
  /** Active grades from the grades/streams store. */
  grades: string[];
  /** Streams configured for a grade (case-insensitive lookup handled by caller). */
  getStreamsForGrade: (grade: string) => string[];
  /** Learning areas available for a grade (already grade-filtered by caller). */
  getSubjectsForGrade: (grade: string) => string[];
  /** Fallback subject list shown when a grade has no configured learning areas. */
  allSubjects?: string[];
}

function ChipToggle({
  label,
  selected,
  onToggle,
  selectedClassName,
}: {
  label: string;
  selected: boolean;
  onToggle: () => void;
  selectedClassName: string;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      className={`flex items-center gap-2 p-2 rounded-lg text-left text-xs font-medium transition-all duration-200 border ${
        selected
          ? selectedClassName
          : 'bg-white border-slate-200 text-slate-600 hover:border-slate-300 hover:bg-slate-50'
      }`}
    >
      <span
        className={`w-4 h-4 shrink-0 rounded flex items-center justify-center border transition-all ${
          selected ? 'bg-current border-transparent text-white' : 'border-slate-300'
        }`}
      >
        {selected && <Check className="w-3 h-3 stroke-[3]" />}
      </span>
      <span className="truncate">{label}</span>
    </button>
  );
}

export function AllocationRulesEditor({
  rules,
  onChange,
  grades,
  getStreamsForGrade,
  getSubjectsForGrade,
  allSubjects = [],
}: AllocationRulesEditorProps) {
  const summary = useMemo(
    () => summarizeAllocationRules(rules, getStreamsForGrade),
    [rules, getStreamsForGrade],
  );

  const updateRule = (ruleId: string, patch: Partial<StaffAllocationRule>) => {
    onChange(rules.map((r) => (r.id === ruleId ? { ...r, ...patch } : r)));
  };

  const removeRule = (ruleId: string) => {
    onChange(rules.filter((r) => r.id !== ruleId));
  };

  const duplicateRule = (rule: StaffAllocationRule) => {
    const copy: StaffAllocationRule = {
      ...rule,
      id: createAllocationRuleId(),
      streams: [...rule.streams],
      subjects: [...rule.subjects],
    };
    const idx = rules.findIndex((r) => r.id === rule.id);
    const next = [...rules];
    next.splice(idx + 1, 0, copy);
    onChange(next);
  };

  const addRule = () => {
    onChange([...rules, createEmptyAllocationRule(grades[0] || '')]);
  };

  const toggleStream = (rule: StaffAllocationRule, stream: string) => {
    if (isAllStreamsRule(rule)) {
      // Switching from "All Streams" to explicit picks starts from this stream.
      updateRule(rule.id, { streams: [stream] });
      return;
    }
    const has = rule.streams.some((s) => normalizeKey(s) === normalizeKey(stream));
    updateRule(rule.id, {
      streams: has
        ? rule.streams.filter((s) => normalizeKey(s) !== normalizeKey(stream))
        : [...rule.streams, stream],
    });
  };

  const toggleSubject = (rule: StaffAllocationRule, subject: string) => {
    const has = rule.subjects.some((s) => normalizeKey(s) === normalizeKey(subject));
    updateRule(rule.id, {
      subjects: has
        ? rule.subjects.filter((s) => normalizeKey(s) !== normalizeKey(subject))
        : [...rule.subjects, subject],
    });
  };

  return (
    <div className="space-y-3 bg-slate-50/50 p-4 rounded-xl border border-slate-100 min-w-0">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <h4 className="text-sm font-semibold text-slate-800 flex items-center gap-2">
          <Layers className="w-4 h-4 text-emerald-500" /> Allocation Rules
        </h4>
        <span className="text-xs text-slate-500 font-medium bg-white px-2 py-1 rounded-full border border-slate-100">
          {summary.ruleCount} rule(s) · {summary.grades.length} grade(s) · {summary.streams.length} stream(s) ·{' '}
          {summary.subjects.length} subject(s)
        </span>
      </div>
      <p className="text-[11px] text-slate-500">
        Each rule binds subjects to one grade and its streams independently — e.g. Grade 5 with Subjects A, B, C and
        Grade 6 Blue with Subjects A, B, C.
      </p>

      {rules.length === 0 ? (
        <div className="p-5 text-center bg-white border border-dashed border-slate-200 rounded-xl">
          <Layers className="w-7 h-7 text-slate-300 mx-auto mb-2" />
          <p className="text-xs font-semibold text-slate-700">No allocation rules yet.</p>
          <p className="text-[11px] text-slate-400 mt-1">Add a rule to assign this teacher to a grade, stream(s) and learning areas.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {rules.map((rule, ruleIdx) => {
            const streamsForGrade = rule.grade ? getStreamsForGrade(rule.grade) : [];
            const subjectsForGrade = rule.grade ? getSubjectsForGrade(rule.grade) : [];
            const subjectOptions = subjectsForGrade.length > 0 ? subjectsForGrade : allSubjects;
            const allStreams = isAllStreamsRule(rule);
            const label = allocationRuleLabel(rule, getStreamsForGrade);

            return (
              <div key={rule.id} className="bg-white border border-slate-200 rounded-xl p-3.5 space-y-3 min-w-0">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="text-xs font-bold text-slate-700 flex items-center gap-1.5">
                    <span className="inline-flex items-center justify-center w-5 h-5 rounded-full bg-emerald-600 text-white text-[10px] font-bold">
                      {ruleIdx + 1}
                    </span>
                    Rule {ruleIdx + 1}
                    {label && <span className="font-medium text-slate-400 truncate max-w-[320px]" title={label}>— {label}</span>}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => duplicateRule(rule)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold text-slate-600 bg-white border border-slate-200 hover:border-indigo-300 hover:text-indigo-600 transition-all"
                      title="Duplicate this rule"
                    >
                      <Copy className="w-3.5 h-3.5" /> Duplicate
                    </button>
                    <button
                      type="button"
                      onClick={() => removeRule(rule.id)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold text-rose-600 bg-white border border-rose-200 hover:bg-rose-50 transition-all"
                      title="Remove this rule"
                    >
                      <Trash2 className="w-3.5 h-3.5" /> Remove
                    </button>
                  </div>
                </div>

                {/* Grade */}
                <div>
                  <span className="text-[11px] font-semibold text-slate-500 flex items-center gap-1.5 mb-1.5">
                    <GraduationCap className="w-3.5 h-3.5 text-emerald-500" /> Grade <span className="text-rose-500">*</span>
                  </span>
                  <select
                    value={rule.grade}
                    onChange={(e) =>
                      updateRule(rule.id, {
                        grade: e.target.value,
                        // Streams/subjects are grade-scoped — reset when the grade changes.
                        streams: [],
                        subjects: [],
                      })
                    }
                    className="w-full sm:max-w-xs bg-white border border-slate-200 rounded-lg py-2 px-3 text-sm text-slate-700 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
                  >
                    <option value="">Select grade…</option>
                    {grades.map((g) => (
                      <option key={g} value={g}>
                        {g}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Streams */}
                <div>
                  <span className="text-[11px] font-semibold text-slate-500 flex items-center gap-1.5 mb-1.5">
                    <Users className="w-3.5 h-3.5 text-amber-500" /> Stream(s) for {rule.grade || 'this grade'}
                  </span>
                  {!rule.grade ? (
                    <p className="text-[11px] text-slate-400">Select a grade first to see its streams.</p>
                  ) : (
                    <div className="space-y-2">
                      <button
                        type="button"
                        onClick={() =>
                          updateRule(rule.id, { streams: allStreams ? [] : [ALL_STREAMS] })
                        }
                        className={`flex items-center gap-2 p-2 rounded-lg text-left text-xs font-semibold transition-all duration-200 border ${
                          allStreams
                            ? 'bg-amber-50 border-amber-300 text-amber-800 shadow-sm'
                            : 'bg-white border-slate-200 text-slate-600 hover:border-amber-300 hover:bg-amber-50/50'
                        }`}
                      >
                        <span
                          className={`w-4 h-4 shrink-0 rounded flex items-center justify-center border transition-all ${
                            allStreams ? 'bg-amber-600 border-amber-600 text-white' : 'border-slate-300'
                          }`}
                        >
                          {allStreams && <Check className="w-3 h-3 stroke-[3]" />}
                        </span>
                        All Streams
                        <span className="font-normal text-[10px] text-slate-400">
                          (teacher covers every stream in {rule.grade})
                        </span>
                      </button>
                      {streamsForGrade.length > 0 ? (
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                          {streamsForGrade.map((stream) => (
                            <ChipToggle
                              key={`${rule.id}-stream-${stream}`}
                              label={stream}
                              selected={!allStreams && rule.streams.some((s) => normalizeKey(s) === normalizeKey(stream))}
                              onToggle={() => toggleStream(rule, stream)}
                              selectedClassName="bg-amber-50 border-amber-200 text-amber-700 shadow-sm shadow-amber-100/50"
                            />
                          ))}
                        </div>
                      ) : (
                        <p className="text-[11px] text-slate-400">No streams configured for {rule.grade} — use “All Streams” or add streams under Grades &amp; Streams.</p>
                      )}
                    </div>
                  )}
                </div>

                {/* Subjects */}
                <div>
                  <span className="text-[11px] font-semibold text-slate-500 flex items-center gap-1.5 mb-1.5">
                    <BookOpen className="w-3.5 h-3.5 text-indigo-500" /> Learning Area(s) / Subject(s) for this rule
                    {rule.subjects.length > 0 && (
                      <span className="ml-1 text-indigo-700 font-bold bg-indigo-100 px-1.5 py-0.5 rounded-full border border-indigo-200">
                        {rule.subjects.length} selected
                      </span>
                    )}
                  </span>
                  {!rule.grade ? (
                    <p className="text-[11px] text-slate-400">Select a grade first to see its learning areas.</p>
                  ) : subjectOptions.length === 0 ? (
                    <p className="text-[11px] text-slate-400">
                      No learning areas configured for {rule.grade}. Add them under the Learning Areas module.
                    </p>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-44 overflow-y-auto p-1 custom-scrollbar">
                      {subjectOptions.map((subject) => {
                        const selected = rule.subjects.some((s) => normalizeKey(s) === normalizeKey(subject));
                        return (
                          <ChipToggle
                            key={`${rule.id}-subject-${subject}`}
                            label={subject}
                            selected={selected}
                            onToggle={() => toggleSubject(rule, subject)}
                            selectedClassName="bg-indigo-600 border-indigo-600 text-white shadow-sm shadow-indigo-200"
                          />
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <button
        type="button"
        onClick={addRule}
        className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold rounded-xl shadow-sm transition-all"
      >
        <Plus className="w-4 h-4" /> Add Allocation
      </button>

      {summary.ruleCount > 0 && (
        <div className="flex flex-wrap gap-1.5 text-[11px]">
          <span className="font-semibold text-slate-500">Summary:</span>
          <span className="bg-white border border-slate-200 rounded-full px-2 py-0.5 text-slate-600">
            {summary.ruleCount} rule(s)
          </span>
          <span className="bg-white border border-slate-200 rounded-full px-2 py-0.5 text-slate-600">
            Grades: {summary.grades.join(', ') || '—'}
          </span>
          <span className="bg-white border border-slate-200 rounded-full px-2 py-0.5 text-slate-600">
            Streams: {summary.streams.join(', ') || '—'}
            {summary.allStreamsGrades.length > 0 && ` · All streams in ${summary.allStreamsGrades.join(', ')}`}
          </span>
          <span className="bg-white border border-slate-200 rounded-full px-2 py-0.5 text-slate-600">
            Subjects: {summary.subjects.join(', ') || '—'}
          </span>
        </div>
      )}
    </div>
  );
}

export default AllocationRulesEditor;
