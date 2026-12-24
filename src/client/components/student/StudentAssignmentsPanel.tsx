import {
  BookMarked,
  CheckCircle2,
  ClipboardCheck,
  Download,
  Paperclip,
  Send,
  Sparkles,
  Trash2,
  Upload,
} from "lucide-react";
import { useRef, useState, type DragEvent } from "react";
import type { QuizAnswerItem, StudentAssignmentDetail } from "../../../shared/types";
import { useI18n } from "../../i18n/context";
import {
  buildStorageDownloadUrl,
  importMistakeFromSubmission,
  submitStudentAssignment,
  uploadStorageFile,
} from "../../lib/api";

const MAX_STUDENT_UPLOAD_BYTES = 10 * 1024 * 1024;

interface StudentAssignmentsPanelProps {
  assignments: StudentAssignmentDetail[];
  loading: boolean;
  onRefresh: () => Promise<void>;
  onStartTutor: (opts: { subject?: string; assignmentId?: string }) => void;
}

type StatusFilter = "all" | "pending" | "submitted" | "graded";

export function StudentAssignmentsPanel({
  assignments,
  loading,
  onRefresh,
  onStartTutor,
}: StudentAssignmentsPanelProps) {
  const { t, pick } = useI18n();
  const [filter, setFilter] = useState<StatusFilter>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const [answerText, setAnswerText] = useState("");
  const [quizAnswers, setQuizAnswers] = useState<Record<string, string>>({});
  const [attachmentKey, setAttachmentKey] = useState<string | null>(null);
  const [attachmentTouched, setAttachmentTouched] = useState(false);

  const [isDragging, setIsDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [uploading, setUploading] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [importingMistakeId, setImportingMistakeId] = useState<string | null>(null);

  const filtered = assignments.filter((a) => {
    if (filter === "all") return true;
    if (filter === "pending") return a.submissionStatus === "pending";
    if (filter === "submitted")
      return a.submissionStatus === "submitted" || a.submissionStatus === "late";
    return a.submissionStatus === "graded";
  });

  const activeAsg =
    filtered.find((a) => a.id === selectedId) ??
    assignments.find((a) => a.id === selectedId) ??
    filtered[0] ??
    null;

  function selectAssignment(asg: StudentAssignmentDetail) {
    setSelectedId(asg.id);
    setAnswerText(asg.submissionContent || "");
    const qMap: Record<string, string> = {};
    for (const qa of asg.quizAnswers ?? []) {
      qMap[qa.questionId] = qa.answer;
    }
    setQuizAnswers(qMap);
    setAttachmentKey(asg.submissionAttachmentKey ?? null);
    setAttachmentTouched(false);
    setNotice(null);
    setError(null);
  }

  // Sync initial editor state when first assignment is shown
  const effectiveSelected = activeAsg;
  const currentAttachmentKey =
    selectedId === effectiveSelected?.id || attachmentTouched
      ? attachmentKey
      : (effectiveSelected?.submissionAttachmentKey ?? null);

  async function handleUploadFile(file: File | null | undefined) {
    if (!effectiveSelected || !file) return;
    setError(null);
    setNotice(null);
    if (file.size > MAX_STUDENT_UPLOAD_BYTES) {
      setError(t.student.uploadFileTooLarge);
      return;
    }
    if (selectedId !== effectiveSelected.id) {
      selectAssignment(effectiveSelected);
    }
    setUploading(true);
    try {
      const res = await uploadStorageFile({
        file,
        category: "homework",
        scopeId: effectiveSelected.id,
      });
      setAttachmentKey(res.object.key);
      setAttachmentTouched(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  function handleDropFile(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    void handleUploadFile(file);
  }

  function handleRemoveAttachment() {
    if (!effectiveSelected) return;
    if (selectedId !== effectiveSelected.id) {
      selectAssignment(effectiveSelected);
    }
    setAttachmentKey(null);
    setAttachmentTouched(true);
    setNotice(t.student.attachmentRemovedNotice);
  }

  async function handleSubmit() {
    if (!effectiveSelected) return;
    setSubmitting(true);
    setNotice(null);
    setError(null);
    try {
      const structured: QuizAnswerItem[] = effectiveSelected.questions
        .map((q) => ({ questionId: q.id, answer: (quizAnswers[q.id] ?? "").trim() }))
        .filter((item) => item.answer.length > 0);

      await submitStudentAssignment(effectiveSelected.id, {
        content:
          selectedId === effectiveSelected.id
            ? answerText.trim()
            : effectiveSelected.submissionContent,
        quizAnswers: structured,
        attachmentKey: attachmentTouched
          ? attachmentKey
          : (effectiveSelected.submissionAttachmentKey ?? undefined),
      });
      setAttachmentTouched(false);
      setNotice(t.student.submitSuccess);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Submission failed");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleImportMistake(submissionId: string) {
    setImportingMistakeId(submissionId);
    setNotice(null);
    setError(null);
    try {
      await importMistakeFromSubmission({ submissionId });
      setNotice(t.student.addedToMistakesNotice);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Import failed");
    } finally {
      setImportingMistakeId(null);
    }
  }

  const badgeFor = (status: StudentAssignmentDetail["submissionStatus"]) => {
    if (status === "graded") {
      return { label: t.common.submissionGraded, cls: "bg-emerald-100 text-emerald-700" };
    }
    if (status === "submitted") {
      return { label: t.common.submissionSubmitted, cls: "bg-sky-100 text-sky-700" };
    }
    if (status === "late") {
      return { label: t.common.submissionLate, cls: "bg-rose-100 text-rose-700" };
    }
    return { label: t.common.submissionPending, cls: "bg-amber-100 text-amber-800" };
  };

  return (
    <div className="space-y-5">
      {/* Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs">
        <div className="flex items-center gap-2">
          <ClipboardCheck className="h-5 w-5 text-emerald-600" />
          <div>
            <h2 className="text-base font-semibold text-slate-900">{t.student.homeworkTitle}</h2>
            <p className="text-xs text-slate-500">{t.student.homeworkSubtitle}</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {(
            [
              ["all", t.student.filterAll],
              ["pending", t.student.filterPending],
              ["submitted", t.student.filterSubmitted],
              ["graded", t.student.filterGraded],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilter(key)}
              className={`rounded-xl px-3 py-1.5 text-xs font-semibold transition ${
                filter === key
                  ? "bg-emerald-600 text-white"
                  : "bg-slate-100 text-slate-600 hover:bg-slate-200"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {loading && assignments.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-6 text-sm text-slate-500">
          {t.common.loading}
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-6 text-sm text-slate-500">
          {t.common.noData}
        </div>
      ) : (
        <div className="grid gap-6 lg:grid-cols-12">
          {/* Left List */}
          <div className="space-y-3 lg:col-span-5">
            {filtered.map((asg) => {
              const badge = badgeFor(asg.submissionStatus);
              const isSelected = effectiveSelected?.id === asg.id;
              return (
                <button
                  key={asg.id}
                  type="button"
                  onClick={() => selectAssignment(asg)}
                  className={`w-full rounded-2xl border p-4 text-left transition ${
                    isSelected
                      ? "border-emerald-500 bg-emerald-50/40 shadow-xs"
                      : "border-slate-200 bg-white hover:border-emerald-200"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
                          {asg.assignmentType === "quiz"
                            ? t.student.quizBadge
                            : t.student.homeworkBadge}
                        </span>
                        {asg.isOverdue && (
                          <span className="rounded-md bg-rose-100 px-2 py-0.5 text-[11px] font-semibold text-rose-700">
                            {t.student.overdueBadge}
                          </span>
                        )}
                      </div>
                      <h3 className="mt-1.5 truncate text-sm font-semibold text-slate-900">
                        {pick(asg.titleZh, asg.titleEn)}
                      </h3>
                      <p className="text-xs text-emerald-700">
                        {pick(asg.courseNameZh, asg.courseNameEn)}
                      </p>
                    </div>
                    <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium ${badge.cls}`}>
                      {badge.label}
                    </span>
                  </div>
                  <div className="mt-3 flex items-center justify-between text-xs text-slate-500">
                    <span>
                      {t.common.dueDate}: {asg.dueAt.slice(0, 10)}
                    </span>
                    {typeof asg.score === "number" ? (
                      <span className="font-bold text-emerald-700">
                        {t.common.score}: {asg.score}/{asg.maxScore}
                      </span>
                    ) : (
                      <span>
                        {t.common.maxScore}: {asg.maxScore}
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Right Detail & Submission Panel */}
          {effectiveSelected && (
            <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs lg:col-span-7">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-4">
                <div>
                  <span className="text-xs font-semibold text-emerald-700">
                    {pick(effectiveSelected.courseNameZh, effectiveSelected.courseNameEn)} ·{" "}
                    {pick(effectiveSelected.className, effectiveSelected.classNameEn)}
                  </span>
                  <h3 className="mt-1 text-lg font-bold text-slate-900">
                    {pick(effectiveSelected.titleZh, effectiveSelected.titleEn)}
                  </h3>
                  <p className="mt-1 text-sm text-slate-600">
                    {pick(effectiveSelected.descriptionZh, effectiveSelected.descriptionEn)}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    onStartTutor({
                      subject: pick(effectiveSelected.courseNameZh, effectiveSelected.courseNameEn),
                      assignmentId: effectiveSelected.id,
                    })
                  }
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-700 hover:bg-emerald-100"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  {t.student.askTutorBtn}
                </button>
              </div>

              {effectiveSelected.attachmentKey && (
                <div className="mt-3">
                  <a
                    href={buildStorageDownloadUrl(effectiveSelected.attachmentKey)}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 hover:border-emerald-300"
                  >
                    <Download className="h-3.5 w-3.5 text-emerald-600" />
                    <span>{t.student.downloadMaterial}</span>
                  </a>
                </div>
              )}

              {/* Graded Score, Teacher Feedback & AI Feedback */}
              {effectiveSelected.submissionStatus === "graded" && (
                <div className="mt-4 space-y-3 rounded-xl border border-emerald-200 bg-emerald-50/50 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-bold text-emerald-900">
                      {t.common.score}: {effectiveSelected.score ?? 0} / {effectiveSelected.maxScore}
                    </span>
                    {effectiveSelected.submissionId && (
                      <button
                        type="button"
                        disabled={importingMistakeId === effectiveSelected.submissionId}
                        onClick={() => void handleImportMistake(effectiveSelected.submissionId!)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
                      >
                        <BookMarked className="h-3.5 w-3.5" />
                        <span>
                          {importingMistakeId === effectiveSelected.submissionId
                            ? t.student.importingMistake
                            : t.student.addToMistakesBtn}
                        </span>
                      </button>
                    )}
                  </div>

                  {effectiveSelected.feedback && (
                    <div className="rounded-lg bg-white p-3 text-xs text-slate-700">
                      <p className="font-semibold text-emerald-800">
                        {t.student.teacherFeedbackLabel}
                      </p>
                      <p className="mt-1 leading-relaxed">{effectiveSelected.feedback}</p>
                    </div>
                  )}

                  {effectiveSelected.aiFeedback && (
                    <div className="rounded-lg border border-indigo-100 bg-indigo-50/50 p-3 text-xs text-slate-700">
                      <p className="font-semibold text-indigo-800">{t.student.aiFeedbackTitle}</p>
                      <p className="mt-1 leading-relaxed">{effectiveSelected.aiFeedback.feedback}</p>
                      {effectiveSelected.aiFeedback.strengths.length > 0 && (
                        <p className="mt-2">
                          <span className="font-semibold text-emerald-700">
                            {t.student.aiStrengthsLabel}:{" "}
                          </span>
                          {effectiveSelected.aiFeedback.strengths.join(" · ")}
                        </p>
                      )}
                      {effectiveSelected.aiFeedback.weaknesses.length > 0 && (
                        <p className="mt-1">
                          <span className="font-semibold text-amber-700">
                            {t.student.aiWeaknessesLabel}:{" "}
                          </span>
                          {effectiveSelected.aiFeedback.weaknesses.join(" · ")}
                        </p>
                      )}
                      {effectiveSelected.aiFeedback.knowledgeGaps.length > 0 && (
                        <p className="mt-1">
                          <span className="font-semibold text-rose-700">
                            {t.student.aiKnowledgeGapsLabel}:{" "}
                          </span>
                          {effectiveSelected.aiFeedback.knowledgeGaps.join(" · ")}
                        </p>
                      )}
                    </div>
                  )}

                  <p className="text-xs text-emerald-700">{t.student.alreadyGradedNotice}</p>
                </div>
              )}

              {/* Grading Rubric & Per-Criterion Scores */}
              {effectiveSelected.rubric.length > 0 && (
                <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
                  <h4 className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-700">
                    {t.student.rubricTitle}
                  </h4>
                  <div className="space-y-1.5">
                    {effectiveSelected.rubric.map((item, idx) => {
                      const earned = effectiveSelected.rubricScores?.find(
                        (rs) => rs.criterion === item.criterion,
                      );
                      return (
                        <div
                          key={`${item.criterion}-${idx}`}
                          className="flex items-start justify-between gap-3 rounded-lg bg-white px-3 py-2 text-xs shadow-2xs"
                        >
                          <div className="min-w-0">
                            <p className="font-semibold text-slate-900">{item.criterion}</p>
                            {item.description && (
                              <p className="mt-0.5 text-[11px] text-slate-500">
                                {item.description}
                              </p>
                            )}
                          </div>
                          <span className="shrink-0 rounded-md bg-emerald-50 px-2 py-0.5 text-[11px] font-bold text-emerald-700 tabular-nums">
                            {earned
                              ? `${t.student.rubricEarnedLabel} ${earned.score}/${item.maxPoints}`
                              : `${item.maxPoints} ${t.teacher.asgPointsUnit}`}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Structured Quiz Questions */}
              {effectiveSelected.questions.length > 0 && (
                <div className="mt-4 space-y-3">
                  <h4 className="text-xs font-bold uppercase tracking-wide text-slate-600">
                    {t.student.quizQuestionsTitle}
                  </h4>
                  {effectiveSelected.questions.map((q, idx) => (
                    <div key={q.id} className="rounded-xl border border-slate-200 bg-slate-50/60 p-3.5">
                      <div className="flex items-start justify-between gap-2 text-xs font-semibold text-slate-800">
                        <span>
                          {idx + 1}. {q.prompt}
                        </span>
                        <span className="shrink-0 text-emerald-700">
                          {q.points} {t.teacher.asgPointsUnit}
                        </span>
                      </div>
                      <input
                        type="text"
                        disabled={effectiveSelected.submissionStatus === "graded"}
                        value={
                          selectedId === effectiveSelected.id
                            ? (quizAnswers[q.id] ?? "")
                            : (effectiveSelected.quizAnswers.find((a) => a.questionId === q.id)
                                ?.answer ?? "")
                        }
                        onChange={(e) => {
                          if (selectedId !== effectiveSelected.id) {
                            selectAssignment(effectiveSelected);
                          }
                          setQuizAnswers((prev) => ({ ...prev, [q.id]: e.target.value }));
                        }}
                        placeholder={t.student.quizAnswerPlaceholder}
                        className="mt-2 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs focus:border-emerald-500 focus:outline-none disabled:bg-slate-100"
                      />
                    </div>
                  ))}
                </div>
              )}

              {/* Written Response */}
              <div className="mt-4">
                <label className="block text-xs font-semibold text-slate-700">
                  {t.student.answerTextLabel}
                </label>
                <textarea
                  rows={4}
                  disabled={effectiveSelected.submissionStatus === "graded"}
                  value={
                    selectedId === effectiveSelected.id
                      ? answerText
                      : effectiveSelected.submissionContent
                  }
                  onChange={(e) => {
                    if (selectedId !== effectiveSelected.id) {
                      selectAssignment(effectiveSelected);
                    }
                    setAnswerText(e.target.value);
                  }}
                  placeholder={t.student.answerTextPlaceholder}
                  className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm focus:border-emerald-500 focus:bg-white focus:outline-none disabled:bg-slate-100"
                />
              </div>

              {/* Optional Real File Attachment Dropzone */}
              {effectiveSelected.submissionStatus !== "graded" && (
                <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
                  <p className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-slate-700">
                    <Paperclip className="h-3.5 w-3.5 text-emerald-600" />
                    {t.student.attachFileTitle}
                  </p>
                  <div
                    onDragOver={(e) => {
                      e.preventDefault();
                      setIsDragging(true);
                    }}
                    onDragLeave={() => setIsDragging(false)}
                    onDrop={handleDropFile}
                    onClick={() => fileInputRef.current?.click()}
                    className={`flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed p-4 text-center transition ${
                      isDragging
                        ? "border-emerald-500 bg-emerald-50/70"
                        : "border-slate-300 bg-white hover:border-emerald-400 hover:bg-emerald-50/30"
                    }`}
                  >
                    <Upload className="h-5 w-5 text-emerald-600" />
                    <p className="mt-1.5 text-xs font-medium text-slate-700">
                      {uploading ? t.student.uploadingAttach : t.student.uploadFileDropHint}
                    </p>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".pdf,.png,.jpg,.jpeg,.webp,.txt,.md,.doc,.docx,.ppt,.pptx,.csv,.json"
                      disabled={uploading}
                      onChange={(e) => void handleUploadFile(e.target.files?.[0])}
                      className="hidden"
                    />
                  </div>
                </div>
              )}

              {currentAttachmentKey && (
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-100 bg-emerald-50/50 px-3 py-2 text-xs text-emerald-800">
                  <div className="flex min-w-0 items-center gap-2">
                    <Paperclip className="h-3.5 w-3.5 shrink-0" />
                    <span className="shrink-0 font-semibold">{t.student.attachedFileLabel}:</span>
                    <a
                      href={buildStorageDownloadUrl(currentAttachmentKey, "inline")}
                      target="_blank"
                      rel="noreferrer"
                      className="truncate underline"
                    >
                      {currentAttachmentKey.split("/").pop()}
                    </a>
                  </div>
                  {effectiveSelected.submissionStatus !== "graded" && (
                    <button
                      type="button"
                      onClick={handleRemoveAttachment}
                      className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-white px-2 py-0.5 text-[11px] font-medium text-rose-600 hover:bg-rose-50"
                    >
                      <Trash2 className="h-3 w-3" />
                      <span>{t.student.removeAttachmentBtn}</span>
                    </button>
                  )}
                </div>
              )}

              {notice && (
                <p className="mt-3 inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
                  <CheckCircle2 className="h-4 w-4" />
                  {notice}
                </p>
              )}
              {error && <p className="mt-3 text-xs font-medium text-rose-600">{error}</p>}

              {effectiveSelected.submissionStatus !== "graded" &&
                effectiveSelected.status === "published" && (
                  <div className="mt-4 flex justify-end">
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => void handleSubmit()}
                      className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-5 py-2.5 text-xs font-semibold text-white transition hover:bg-emerald-700 disabled:opacity-50"
                    >
                      <Send className="h-3.5 w-3.5" />
                      <span>
                        {submitting
                          ? t.student.submittingWork
                          : effectiveSelected.submissionStatus === "pending"
                            ? t.student.submitWorkBtn
                            : t.student.resubmitWorkBtn}
                      </span>
                    </button>
                  </div>
                )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
