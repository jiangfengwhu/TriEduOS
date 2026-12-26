import { AlertTriangle, CheckCircle2, FileSpreadsheet, Upload, X } from "lucide-react";
import { useEffect, useId, useRef, useState, type ChangeEvent } from "react";
import type { GradebookCsvImportPreview } from "../../../shared/types";
import { useI18n } from "../../i18n/context";
import {
  commitGradebookCsvImportApi,
  previewGradebookCsvImportApi,
} from "../../lib/api";
import { getLocalizedErrorMessage } from "../../lib/errors";
import { Dialog } from "../ui/Dialog";

interface GradebookCsvImportModalProps {
  open: boolean;
  classId: string;
  onClose: () => void;
  onImported: () => Promise<void> | void;
}

export function GradebookCsvImportModal({
  open,
  classId,
  onClose,
  onImported,
}: GradebookCsvImportModalProps) {
  const { t, locale } = useI18n();
  const isEn = locale === "en";
  const titleId = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [fileName, setFileName] = useState<string>("");
  const [csvContent, setCsvContent] = useState<string>("");
  const [overwriteGraded, setOverwriteGraded] = useState(true);
  const [overwriteExcused, setOverwriteExcused] = useState(false);
  const [preview, setPreview] = useState<GradebookCsvImportPreview | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setFileName("");
    setCsvContent("");
    setPreview(null);
    setOverwriteGraded(true);
    setOverwriteExcused(false);
    setError(null);
  }, [open, classId]);

  async function runPreview(rawText: string) {
    if (!rawText.trim()) {
      setError(isEn ? "CSV file is empty." : "CSV 文件内容为空。");
      return;
    }
    setLoadingPreview(true);
    setError(null);
    try {
      const res = await previewGradebookCsvImportApi(classId, {
        csvContent: rawText,
        overwriteGraded,
        overwriteExcused,
        notify: false,
      });
      setPreview(res);
    } catch (err) {
      setPreview(null);
      setError(getLocalizedErrorMessage(err, t));
    } finally {
      setLoadingPreview(false);
    }
  }

  async function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setFileName(file.name);
    const text = await file.text();
    setCsvContent(text);
    await runPreview(text);
  }

  async function handleCommit() {
    if (!csvContent.trim() || !preview || preview.validCellCount === 0) return;
    setCommitting(true);
    setError(null);
    try {
      await commitGradebookCsvImportApi(classId, {
        csvContent,
        overwriteGraded,
        overwriteExcused,
        notify: false,
      });
      await onImported();
      onClose();
    } catch (err) {
      setError(getLocalizedErrorMessage(err, t));
    } finally {
      setCommitting(false);
    }
  }

  return (
    <Dialog open={open} onClose={onClose} labelledBy={titleId} maxWidthClassName="max-w-2xl">
      <div className="p-5">
        <div className="flex items-start justify-between gap-2 border-b border-[var(--surface-border)] pb-3">
          <div className="flex items-start gap-2">
            <div className="mt-0.5 rounded-lg bg-[var(--role-soft)] p-1.5 text-[var(--role-soft-ink)]">
              <FileSpreadsheet className="h-4 w-4" />
            </div>
            <div>
              <h3 id={titleId} className="text-sm font-bold text-[var(--ink-primary)]">
                {isEn ? "Import Grades from CSV" : "CSV 成绩批量导入向导"}
              </h3>
              <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
                {isEn
                  ? "Supports exported gradebook CSVs or standard spreadsheets. Matches students by Student No., Email, or Name, and recognizes EX as Excused."
                  : "支持本系统导出的成绩册 CSV 及通用成绩表，自动按学号、邮箱或姓名匹配学生与作业列，并识别 EX / 免评 标记。"}
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label={t.common.closeDialog}
            onClick={onClose}
            className="rounded-lg p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-secondary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 space-y-4">
          {/* Step 1: Upload CSV */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/50 p-4">
            <div className="space-y-1">
              <div className="text-xs font-semibold text-[var(--ink-primary)]">
                {fileName
                  ? fileName
                  : isEn
                    ? "Select a .csv file to preview and validate"
                    : "选择 .csv 成绩表文件进行解析与校验"}
              </div>
              <div className="text-[11px] text-[var(--ink-muted)]">
                {isEn
                  ? "Tip: Export current CSV first as a ready-to-fill template."
                  : "提示：可先点击“导出 CSV”获取标准模板，填入分数或 EX 后重新上传。"}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                accept=".csv,text/csv"
                onChange={(e) => void handleFileChange(e)}
                className="hidden"
                data-testid="gradebook-csv-file-input"
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={loadingPreview}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-3 py-1.5 text-xs font-semibold text-[var(--ink-primary)] hover:bg-[var(--surface-hover)] disabled:opacity-50"
              >
                <Upload className="h-3.5 w-3.5" />
                <span>
                  {loadingPreview
                    ? isEn
                      ? "Parsing..."
                      : "解析中..."
                    : fileName
                      ? isEn
                        ? "Choose Another File"
                        : "重新选择文件"
                      : isEn
                        ? "Upload CSV"
                        : "上传 CSV 文件"}
                </span>
              </button>
            </div>
          </div>

          {error && (
            <div className="rounded-xl border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-3 py-2 text-xs font-medium text-[var(--tone-danger-ink)]">
              {error}
            </div>
          )}

          {/* Step 2: Validation Preview */}
          {preview && (
            <div data-testid="gradebook-csv-preview" className="space-y-3">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <div className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/60 p-2.5 text-center">
                  <div className="text-base font-bold text-[var(--ink-primary)] tabular-nums">
                    {preview.matchedStudents} / {preview.totalRows}
                  </div>
                  <div className="text-[11px] text-[var(--ink-muted)]">
                    {isEn ? "Matched Students" : "匹配学生数"}
                  </div>
                </div>
                <div className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/60 p-2.5 text-center">
                  <div className="text-base font-bold text-[var(--tone-success-ink)] tabular-nums">
                    {preview.validCellCount}
                  </div>
                  <div className="text-[11px] text-[var(--ink-muted)]">
                    {isEn ? "Valid Grades" : "可写入单元格"}
                  </div>
                </div>
                <div className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/60 p-2.5 text-center">
                  <div className="text-base font-bold text-[var(--role-soft-ink)] tabular-nums">
                    {preview.excusedCellCount}
                  </div>
                  <div className="text-[11px] text-[var(--ink-muted)]">
                    {isEn ? "Excused (EX)" : "识别免评 (EX)"}
                  </div>
                </div>
                <div className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/60 p-2.5 text-center">
                  <div
                    className={`text-base font-bold tabular-nums ${
                      preview.outOfRangeWarnings.length > 0
                        ? "text-[var(--tone-danger-ink)]"
                        : "text-[var(--ink-primary)]"
                    }`}
                  >
                    {preview.outOfRangeWarnings.length}
                  </div>
                  <div className="text-[11px] text-[var(--ink-muted)]">
                    {isEn ? "Invalid / Out-of-Range" : "越界/异常警告"}
                  </div>
                </div>
              </div>

              {/* Out-of-range warnings */}
              {preview.outOfRangeWarnings.length > 0 && (
                <div
                  data-testid="gradebook-csv-warnings"
                  className="max-h-36 overflow-auto rounded-xl border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)]/60 p-3 text-xs"
                >
                  <div className="mb-1.5 flex items-center gap-1.5 font-semibold text-[var(--tone-danger-ink)]">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                    <span>
                      {isEn
                        ? `Out-of-range or invalid cells (${preview.outOfRangeWarnings.length}, will be skipped):`
                        : `以下 ${preview.outOfRangeWarnings.length} 处异常分值将被自动跳过：`}
                    </span>
                  </div>
                  <ul className="space-y-1 text-[11px] text-[var(--ink-primary)]">
                    {preview.outOfRangeWarnings.slice(0, 20).map((w, idx) => (
                      <li key={idx} className="flex flex-wrap items-center gap-1.5 tabular-nums">
                        <span className="rounded bg-[var(--surface-card)] px-1.5 py-0.5 font-semibold">
                          {isEn ? `Row ${w.rowNumber}` : `第 ${w.rowNumber} 行`}
                        </span>
                        <span>{w.studentName}</span>
                        <span className="text-[var(--ink-muted)]">·</span>
                        <span>{w.assignmentTitle}</span>
                        <span className="font-bold text-[var(--tone-danger-ink)]">
                          “{w.rawValue}”
                        </span>
                        <span className="text-[var(--ink-muted)]">
                          ({isEn ? `Max ${w.maxScore}` : `满分 ${w.maxScore}`})
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Unmatched students & columns */}
              {(preview.unmatchedStudents.length > 0 || preview.unmatchedColumns.length > 0) && (
                <div className="space-y-1.5 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/60 p-3 text-xs">
                  {preview.unmatchedStudents.length > 0 && (
                    <div>
                      <span className="font-semibold text-[var(--ink-primary)]">
                        {isEn
                          ? `Unmatched students (${preview.unmatchedStudents.length}): `
                          : `未匹配学生（${preview.unmatchedStudents.length} 行）：`}
                      </span>
                      <span className="text-[var(--ink-secondary)]">
                        {preview.unmatchedStudents
                          .slice(0, 10)
                          .map((u) => `#${u.rowNumber} ${u.identifier}`)
                          .join("、")}
                      </span>
                    </div>
                  )}
                  {preview.unmatchedColumns.length > 0 && (
                    <div>
                      <span className="font-semibold text-[var(--ink-primary)]">
                        {isEn
                          ? `Ignored unmatched columns (${preview.unmatchedColumns.length}): `
                          : `未匹配作业列（已忽略）：`}
                      </span>
                      <span className="text-[var(--ink-secondary)]">
                        {preview.unmatchedColumns.join("、")}
                      </span>
                    </div>
                  )}
                </div>
              )}

              {/* Matched columns badge list */}
              {preview.matchedColumns.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <CheckCircle2 className="h-3.5 w-3.5 text-[var(--tone-success-ink)]" />
                  <span className="font-medium text-[var(--ink-secondary)]">
                    {isEn ? "Matched columns:" : "已匹配作业列："}
                  </span>
                  {preview.matchedColumns.map((col) => (
                    <span
                      key={col.assignmentId}
                      className="rounded-md border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-0.5 font-medium text-[var(--ink-primary)]"
                    >
                      {isEn ? col.titleEn || col.titleZh : col.titleZh} (/{col.maxScore})
                    </span>
                  ))}
                </div>
              )}

              {/* Overwrite policy checkboxes */}
              <div className="flex flex-wrap items-center gap-4 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/40 px-3 py-2 text-xs text-[var(--ink-secondary)]">
                <label className="inline-flex cursor-pointer items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={overwriteGraded}
                    onChange={(e) => setOverwriteGraded(e.target.checked)}
                    className="rounded border-[var(--surface-border)]"
                  />
                  <span>{isEn ? "Overwrite existing graded scores" : "覆盖已有分数"}</span>
                </label>
                <label className="inline-flex cursor-pointer items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={overwriteExcused}
                    onChange={(e) => setOverwriteExcused(e.target.checked)}
                    className="rounded border-[var(--surface-border)]"
                  />
                  <span>{isEn ? "Overwrite existing EX (excused) cells" : "覆盖已有免评 (EX)"}</span>
                </label>
              </div>
            </div>
          )}

          <div className="flex items-center justify-between gap-2 border-t border-[var(--surface-border)] pt-3">
            <span className="text-[11px] text-[var(--ink-muted)]">
              {isEn
                ? "Silent transactional import (no parent notification storm)."
                : "事务原子写入，默认静默落库并记录审计日志。"}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl border border-[var(--surface-border)] px-3 py-1.5 text-xs font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
              >
                {t.confirm.cancel}
              </button>
              <button
                type="button"
                data-testid="gradebook-csv-commit-btn"
                disabled={committing || !preview || preview.validCellCount === 0}
                onClick={() => void handleCommit()}
                className="rounded-xl bg-[var(--role-primary)] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[var(--role-primary-hover)] disabled:opacity-50"
              >
                {committing
                  ? t.common.saving
                  : isEn
                    ? `Import ${preview?.validCellCount ?? 0} Grades`
                    : `确认导入（${preview?.validCellCount ?? 0} 条）`}
              </button>
            </div>
          </div>
        </div>
      </div>
    </Dialog>
  );
}
