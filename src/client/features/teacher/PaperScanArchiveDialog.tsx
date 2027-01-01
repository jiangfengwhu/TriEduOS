import { useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Eye,
  FileScan,
  FileText,
  ImageOff,
  Loader2,
  RefreshCw,
  RotateCw,
  Sparkles,
  Upload,
  UserCheck,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { Paper } from "@/components/ui/paper";
import { toast } from "@/components/ui/sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { WorkspacePageView } from "@/features/shell/WorkspaceRouteContext";
import { InAppDocumentPreviewDialog } from "@/features/shared/InAppDocumentPreviewDialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { buildStorageDownloadUrl, uploadStorageFile } from "@/lib/api";
import { isAbortError, runWithConcurrency } from "@/lib/concurrency";
import {
  PAPER_SCAN_POLL_MAX_CONSECUTIVE_FAILURES,
  PAPER_SCAN_POLL_TIMEOUT_MS,
  canConfirmPaperScanBatch,
  computePaperScanPollDelayMs,
  confirmPaperScanBatchApi,
  createPaperScanBatchApi,
  getPaperScanBatchApi,
  isPaperScanBatchProcessing,
  isPdfScanPage,
  listPaperScanBatchesApi,
  pickRecoverablePaperScanBatch,
  updatePaperScanBatchPagesApi,
  type PaperScanBatchDetail,
  type PaperScanExistingSubmission,
  type PaperScanFilePayload,
  type PaperScanPageRecord,
} from "@/lib/paper-scan-worksheet-api";

export interface PaperScanOverwriteConflictItem {
  studentId: string;
  studentName: string;
  studentNo?: string;
  pageCount: number;
  existing: PaperScanExistingSubmission;
}

export function computePaperScanOverwriteConflicts(
  detail: PaperScanBatchDetail | null,
  pendingOverrides: Record<string, { matchedStudentId: string | null; skipped: boolean }>,
): PaperScanOverwriteConflictItem[] {
  if (!detail || !detail.existingSubmissions) return [];
  const rosterById = new Map(detail.roster.map((st) => [st.studentId, st]));
  const pageCountByStudent = new Map<string, number>();

  for (const page of detail.pages) {
    const override = pendingOverrides[page.id];
    let sid: string | null = null;
    if (override) {
      sid = override.skipped ? null : override.matchedStudentId;
    } else if (page.matchStatus !== "skipped") {
      sid = page.matchedStudentId;
    }
    if (!sid) continue;
    pageCountByStudent.set(sid, (pageCountByStudent.get(sid) ?? 0) + 1);
  }

  const conflicts: PaperScanOverwriteConflictItem[] = [];
  for (const [studentId, pageCount] of pageCountByStudent.entries()) {
    const existing = detail.existingSubmissions[studentId];
    if (!existing) continue;
    const rosterStudent = rosterById.get(studentId);
    conflicts.push({
      studentId,
      studentName: rosterStudent?.displayName || studentId,
      studentNo: rosterStudent?.studentNo,
      pageCount,
      existing,
    });
  }
  return conflicts;
}

function formatSubmissionSourceLabel(source?: string): string {
  switch (source) {
    case "paper_scan":
      return "纸质扫卷";
    case "online":
    case "web":
      return "在线提交";
    default:
      return source ? source : "历史提交";
  }
}

function formatConflictSubmittedAt(iso: string | null): string {
  if (!iso) return "时间未知";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export interface PaperScanArchiveDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  assignmentId: string;
  assignmentTitle: string;
  onArchived?: (archivedCount: number, runBatchAiAfter: boolean) => void;
}

const UNASSIGNED_VALUE = "__unassigned__";
const SKIPPED_VALUE = "__skipped__";

interface LightboxState {
  page: PaperScanPageRecord;
  pageNumber: number;
  zoomed: boolean;
  rotation: number;
}

function statusLabel(status: PaperScanPageRecord["matchStatus"]): {
  text: string;
  variant: "default" | "secondary" | "outline" | "destructive";
} {
  switch (status) {
    case "auto_matched":
      return { text: "已自动匹配", variant: "secondary" };
    case "manual_assigned":
      return { text: "人工已归属", variant: "default" };
    case "low_confidence":
      return { text: "待核对", variant: "outline" };
    case "skipped":
      return { text: "已跳过", variant: "outline" };
    default:
      return { text: "未识别", variant: "destructive" };
  }
}

export function PaperScanArchiveDialog({
  open,
  onOpenChange,
  assignmentId,
  assignmentTitle,
  onArchived,
}: PaperScanArchiveDialogProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const uploadAbortRef = useRef<AbortController | null>(null);
  const dragDepthRef = useRef(0);
  const batchAssignmentRef = useRef<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<{ completed: number; total: number } | null>(
    null,
  );
  const [isDragging, setIsDragging] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [detail, setDetail] = useState<PaperScanBatchDetail | null>(null);
  const [pendingOverrides, setPendingOverrides] = useState<
    Record<string, { matchedStudentId: string | null; skipped: boolean }>
  >({});
  const [pollError, setPollError] = useState<string | null>(null);
  const [pollRetryNonce, setPollRetryNonce] = useState(0);
  const [recoveringBatch, setRecoveringBatch] = useState(false);
  const [recoveredBatchHint, setRecoveredBatchHint] = useState(false);
  const [failedThumbIds, setFailedThumbIds] = useState<Record<string, boolean>>({});
  const [lightbox, setLightbox] = useState<LightboxState | null>(null);
  const [pdfPreviewPage, setPdfPreviewPage] = useState<{
    url: string;
    downloadUrl: string;
    title: string;
    filename: string;
  } | null>(null);
  const [confirmOverwrite, setConfirmOverwrite] = useState(false);
  const [skipConflictIds, setSkipConflictIds] = useState<string[]>([]);

  const isProcessing = isPaperScanBatchProcessing(detail?.batch);
  const pollingBatchId = open && isProcessing ? detail?.batch.id ?? null : null;

  // 切换作业时立即重置本地批次、待提交改派与轮询/预览状态
  useEffect(() => {
    uploadAbortRef.current?.abort();
    uploadAbortRef.current = null;
    dragDepthRef.current = 0;
    batchAssignmentRef.current = null;
    setUploading(false);
    setUploadProgress(null);
    setIsDragging(false);
    setDetail(null);
    setPendingOverrides({});
    setPollError(null);
    setPollRetryNonce(0);
    setRecoveredBatchHint(false);
    setFailedThumbIds({});
    setLightbox(null);
    setPdfPreviewPage(null);
    setConfirmOverwrite(false);
    setSkipConflictIds([]);
  }, [assignmentId]);

  // 弹窗打开且当前无本地批次时，自动恢复该作业最近一个 processing 或 draft 批次
  useEffect(() => {
    if (!open || !assignmentId) return;
    if (batchAssignmentRef.current === assignmentId) return;

    let cancelled = false;
    setRecoveringBatch(true);

    const recoverRecentBatch = async () => {
      try {
        const res = await listPaperScanBatchesApi(assignmentId);
        if (cancelled || batchAssignmentRef.current === assignmentId) return;
        const candidate = pickRecoverablePaperScanBatch(res.batches);
        if (!candidate) return;
        const loaded = await getPaperScanBatchApi(candidate.id);
        if (cancelled || batchAssignmentRef.current === assignmentId) return;
        batchAssignmentRef.current = assignmentId;
        setDetail(loaded);
        setPendingOverrides({});
        setPollError(null);
        setRecoveredBatchHint(true);
      } catch {
        // 自动恢复失败不阻断教师上传新批次
      } finally {
        if (!cancelled) {
          setRecoveringBatch(false);
        }
      }
    };

    void recoverRecentBatch();

    return () => {
      cancelled = true;
    };
  }, [open, assignmentId]);

  // 后台识别轮询：支持连续失败上限（3 次）、指数退避与 180 秒总超时保护
  useEffect(() => {
    if (!pollingBatchId) return;
    let cancelled = false;
    let inFlight = false;
    let timerId: number | null = null;
    let consecutiveFailures = 0;
    const startedAt = Date.now();

    const scheduleNext = (delayMs: number) => {
      if (cancelled) return;
      if (Date.now() - startedAt + delayMs >= PAPER_SCAN_POLL_TIMEOUT_MS) {
        setPollError("后台识别耗时较长，已暂停自动刷新，请点击「立即重试」获取最新进度。");
        return;
      }
      timerId = window.setTimeout(() => {
        void pollOnce();
      }, delayMs);
    };

    const pollOnce = async () => {
      if (cancelled || inFlight) return;
      if (Date.now() - startedAt >= PAPER_SCAN_POLL_TIMEOUT_MS) {
        setPollError("后台识别耗时较长，已暂停自动刷新，请点击「立即重试」获取最新进度。");
        return;
      }
      inFlight = true;
      try {
        const latest = await getPaperScanBatchApi(pollingBatchId);
        if (cancelled) return;
        consecutiveFailures = 0;
        setPollError(null);
        setDetail(latest);
        if (!isPaperScanBatchProcessing(latest.batch)) {
          if (latest.batch.ocrMode === "fallback_manual") {
            toast.info(
              `视觉识别已自动降级为手动核对：当前已匹配 ${latest.batch.matchedCount} / ${latest.pages.length} 页，可继续手动归属并归档`,
            );
          } else {
            toast.success(
              `后台识别已完成：共 ${latest.pages.length} 页，自动匹配 ${latest.summary.autoMatched} 页，待核对/未识别 ${latest.summary.lowConfidence + latest.summary.unmatched} 页`,
            );
          }
          return;
        }
        scheduleNext(computePaperScanPollDelayMs(0));
      } catch {
        if (cancelled) return;
        consecutiveFailures += 1;
        if (consecutiveFailures >= PAPER_SCAN_POLL_MAX_CONSECUTIVE_FAILURES) {
          setPollError("获取识别进度连续失败，已暂停自动刷新，请检查网络后点击「立即重试」。");
          return;
        }
        scheduleNext(computePaperScanPollDelayMs(consecutiveFailures));
      } finally {
        inFlight = false;
      }
    };

    // 手动点击「立即重试」时立刻触发一次请求，其余情况按默认间隔启动轮询
    if (pollRetryNonce > 0) {
      void pollOnce();
    } else {
      scheduleNext(computePaperScanPollDelayMs(0));
    }

    return () => {
      cancelled = true;
      if (timerId !== null) {
        window.clearTimeout(timerId);
      }
    };
  }, [pollingBatchId, pollRetryNonce]);

  useEffect(() => {
    if (!open) {
      if (uploadAbortRef.current) {
        uploadAbortRef.current.abort();
        uploadAbortRef.current = null;
      }
      dragDepthRef.current = 0;
      setIsDragging(false);
      setLightbox(null);
    }
  }, [open]);

  useEffect(() => {
    return () => {
      uploadAbortRef.current?.abort();
      uploadAbortRef.current = null;
    };
  }, []);

  const handleFilesSelected = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList).slice(0, 100);
    uploadAbortRef.current?.abort();
    const controller = new AbortController();
    uploadAbortRef.current = controller;
    setUploading(true);
    setUploadProgress({ completed: 0, total: files.length });
    try {
      const results = await runWithConcurrency(
        files,
        async (file, _idx, signal): Promise<PaperScanFilePayload> => {
          const res = await uploadStorageFile({
            file,
            category: "homework",
            scopeId: assignmentId,
            signal,
          });
          return {
            fileKey: res.object.key,
            filename: file.name,
            contentType: file.type || "image/jpeg",
          };
        },
        {
          concurrency: 4,
          signal: controller.signal,
          onProgress: (completed, total) => {
            if (!controller.signal.aborted) {
              setUploadProgress({ completed, total });
            }
          },
        },
      );

      if (controller.signal.aborted) return;

      const uploaded: PaperScanFilePayload[] = [];
      const failedNames: string[] = [];
      results.forEach((entry, idx) => {
        if (entry.status === "fulfilled") {
          uploaded.push(entry.value);
        } else if (!isAbortError(entry.reason)) {
          failedNames.push(files[idx]?.name || `第 ${idx + 1} 张`);
        }
      });

      if (uploaded.length === 0) {
        toast.error(
          failedNames.length > 0
            ? `${failedNames.length} 张答卷上传失败，请检查网络或文件格式后重试`
            : "上传或识别纸质答卷失败，请稍后重试",
        );
        return;
      }

      const batchRes = await createPaperScanBatchApi(assignmentId, uploaded);
      if (controller.signal.aborted) return;

      batchAssignmentRef.current = assignmentId;
      setDetail(batchRes);
      setPendingOverrides({});
      setPollError(null);
      setPollRetryNonce(0);
      setRecoveredBatchHint(false);
      setFailedThumbIds({});
      setLightbox(null);
      if (isPaperScanBatchProcessing(batchRes.batch)) {
        toast.info(
          `已提交 ${batchRes.pages.length} 页答卷，正在后台自动识别学号与姓名，请稍候...`,
        );
      } else {
        toast.success(
          `已识别 ${batchRes.pages.length} 页答卷：自动匹配 ${batchRes.summary.autoMatched} 页，待核对/未识别 ${batchRes.summary.lowConfidence + batchRes.summary.unmatched} 页`,
        );
      }
      if (failedNames.length > 0) {
        const preview = failedNames.slice(0, 3).join("、");
        const suffix = failedNames.length > 3 ? ` 等 ${failedNames.length} 张` : "";
        toast.warning(`有 ${failedNames.length} 张答卷上传失败（${preview}${suffix}），其余已成功归档识别`);
      }
    } catch (err) {
      if (controller.signal.aborted || isAbortError(err)) return;
      toast.error(err instanceof Error ? err.message : "上传或识别纸质答卷失败，请稍后重试");
    } finally {
      if (uploadAbortRef.current === controller) {
        uploadAbortRef.current = null;
        setUploading(false);
        setUploadProgress(null);
      }
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    }
  };

  const handleDragEnter = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current += 1;
    if (!uploading) {
      setIsDragging(true);
    }
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (!uploading && !isDragging) {
      setIsDragging(true);
    }
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDragging(false);
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = 0;
    setIsDragging(false);
    if (uploading) return;
    if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
      void handleFilesSelected(e.dataTransfer.files);
    }
  };

  const handleRetryPolling = () => {
    setPollError(null);
    setPollRetryNonce((n) => n + 1);
  };

  const getEffectiveValue = (page: PaperScanPageRecord): string => {
    const override = pendingOverrides[page.id];
    if (override) {
      if (override.skipped) return SKIPPED_VALUE;
      return override.matchedStudentId || UNASSIGNED_VALUE;
    }
    if (page.matchStatus === "skipped") return SKIPPED_VALUE;
    return page.matchedStudentId || UNASSIGNED_VALUE;
  };

  const handleAssignPage = (pageId: string, value: string) => {
    if (isProcessing) return;
    setPendingOverrides((prev) => ({
      ...prev,
      [pageId]:
        value === SKIPPED_VALUE
          ? { matchedStudentId: null, skipped: true }
          : value === UNASSIGNED_VALUE
            ? { matchedStudentId: null, skipped: false }
            : { matchedStudentId: value, skipped: false },
    }));
  };

  const handleConfirmArchive = async (runBatchAiAfter: boolean) => {
    if (!detail) return;
    setConfirming(true);
    try {
      const overrideEntries = Object.entries(pendingOverrides).map(([pageId, val]) => ({
        pageId,
        matchedStudentId: val.matchedStudentId,
        skipped: val.skipped,
      }));
      if (overrideEntries.length > 0) {
        const updated = await updatePaperScanBatchPagesApi(detail.batch.id, overrideEntries);
        setDetail(updated);
        setPendingOverrides({});
      }
      const confirmed = await confirmPaperScanBatchApi(detail.batch.id, {
        confirmOverwrite: activeConflicts.length > 0 ? confirmOverwrite : false,
        skipConflictStudentIds: skipConflictIds,
      });
      toast.success(
        `已归档 ${confirmed.submissions.length} 位学生的纸质答卷到批改队列${runBatchAiAfter ? "，即将启动批量 AI 预批" : ""}`,
      );
      batchAssignmentRef.current = null;
      setDetail(null);
      setRecoveredBatchHint(false);
      setConfirmOverwrite(false);
      setSkipConflictIds([]);
      onArchived?.(confirmed.submissions.length, runBatchAiAfter);
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "归档纸质答卷失败，请检查是否至少归属 1 位学生");
    } finally {
      setConfirming(false);
    }
  };

  const allConflicts = useMemo(
    () => computePaperScanOverwriteConflicts(detail, pendingOverrides),
    [detail, pendingOverrides],
  );
  const skipConflictSet = useMemo(() => new Set(skipConflictIds), [skipConflictIds]);
  const activeConflicts = useMemo(
    () => allConflicts.filter((c) => !skipConflictSet.has(c.studentId)),
    [allConflicts, skipConflictSet],
  );

  const assignableCount = detail
    ? detail.pages.filter((p) => {
        const val = getEffectiveValue(p);
        return val !== UNASSIGNED_VALUE && val !== SKIPPED_VALUE && !skipConflictSet.has(val);
      }).length
    : 0;
  const canConfirm =
    canConfirmPaperScanBatch(detail, assignableCount, confirming) &&
    (activeConflicts.length === 0 || confirmOverwrite);

  return (
    <>
      <WorkspacePageView
        open={open}
        onClose={() => onOpenChange(false)}
        subviewId="paper-scan-archive"
        entityId={assignmentId}
        testId="paper-scan-archive-dialog"
        breadcrumbLabel="批量扫卷归档"
        title={`批量扫卷归档 · 《${assignmentTitle}》`}
        description="一次性拖入或选择多张纸质作业照片/扫描件，系统自动识别学号与姓名匹配班级花名册，支持点击缩略图放大核对、人工改派与多页合并至同一学生。"
        icon={<FileScan className="size-5 text-ink-you" />}
        isDirty={Object.keys(pendingOverrides).length > 0}
        dirtyConfirmTitle="存在尚未归档的扫卷人工改派，确认离开？"
        dirtyConfirmDescription="您已修改部分答卷页面的学生归属，离开后本次未提交的改派暂不会生效。"
      >
        <Paper stock="paper" seed="paper-scan-archive-surface" className="flex flex-col gap-4 p-5">

          <Paper
            stock="slip"
            edge="cut"
            tilt={false}
            seed="paper-scan-upload-zone"
            data-testid="paper-scan-upload-zone"
            data-dragging={isDragging ? "true" : "false"}
            onDragEnter={handleDragEnter}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            className={`flex flex-wrap items-center justify-between gap-3 border-2 border-dashed p-4 transition-colors ${
              isDragging
                ? "border-ink-you bg-ink-you/5 ring-2 ring-ink-you/25"
                : "border-line-soft"
            }`}
          >
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-sm font-bold text-ink">
                  {isDragging
                    ? "松开鼠标即可批量上传答卷扫描件"
                    : "拖入或选择全班纸质答卷扫描件（支持 PNG / JPG / PDF）"}
                </p>
                {recoveredBatchHint ? (
                  <Badge variant="outline" className="text-xs" data-testid="paper-scan-recovered-badge">
                    已自动恢复最近批次
                  </Badge>
                ) : null}
              </div>
              <p className="text-xs text-ink-muted">
                建议高拍仪或手机连拍后一次拖入或多选上传；同一学生有多页答卷时，归属为同一姓名即可自动合并。
              </p>
            </div>
            <div className="flex items-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept="image/*,.pdf"
                className="hidden"
                onChange={(e) => void handleFilesSelected(e.target.files)}
                data-testid="paper-scan-file-input"
              />
              <Button
                type="button"
                size="sm"
                disabled={uploading}
                data-testid="paper-scan-upload-btn"
                onClick={() => fileInputRef.current?.click()}
              >
                <Upload className="size-4" />
                <span>
                  {uploading
                    ? uploadProgress
                      ? `上传中 (${uploadProgress.completed}/${uploadProgress.total})...`
                      : "正在上传并识别..."
                    : detail
                      ? "重新批量上传"
                      : "选择答卷图片/PDF"}
                </span>
              </Button>
            </div>
          </Paper>

          {detail ? (
            <>
              {isProcessing ? (
                <Paper
                  stock="slip"
                  edge="cut"
                  tilt={false}
                  seed="paper-scan-processing-banner"
                  className="space-y-2 p-3"
                  data-testid="paper-scan-processing-banner"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="flex items-center gap-1.5 font-bold text-ink">
                      <Loader2 className="size-4 animate-spin text-ink-you" />
                      <span>正在后台并发识别卷头学号与姓名，识别完成后即可手动改派并归档</span>
                    </span>
                    <span className="tabular-nums text-ink-soft">
                      当前已匹配 {detail.batch.matchedCount} / {detail.pages.length} 页
                    </span>
                  </div>
                  <div
                    className="relative h-1.5 w-full overflow-hidden rounded-full bg-ink/10"
                    role="progressbar"
                    aria-label="正在识别答卷"
                    aria-busy="true"
                  >
                    <div className="paper-scan-indeterminate-bar h-full rounded-full bg-ink-you" />
                  </div>
                </Paper>
              ) : null}

              {pollError ? (
                <Paper
                  stock="slip"
                  edge="cut"
                  tilt={false}
                  seed="paper-scan-poll-error"
                  className="flex flex-wrap items-center justify-between gap-2 border-red/40 bg-red/5 px-3 py-2.5 text-xs"
                  data-testid="paper-scan-poll-error-banner"
                >
                  <span className="flex items-center gap-1.5 font-medium text-ink">
                    <AlertTriangle className="size-4 shrink-0 text-red" />
                    <span>{pollError}</span>
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    data-testid="paper-scan-poll-retry-btn"
                    onClick={handleRetryPolling}
                  >
                    <RefreshCw className="size-3.5" />
                    <span>立即重试</span>
                  </Button>
                </Paper>
              ) : null}

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="secondary" className="tabular-nums">
                    共 {detail.pages.length} 页
                  </Badge>
                  {isProcessing ? (
                    <Badge variant="outline" className="tabular-nums">
                      识别中
                    </Badge>
                  ) : null}
                  <Badge variant="secondary" className="tabular-nums">
                    已自动匹配 {detail.summary.autoMatched}
                  </Badge>
                  <Badge variant="outline" className="tabular-nums">
                    待核对 {detail.summary.lowConfidence}
                  </Badge>
                  <Badge variant="destructive" className="tabular-nums">
                    未识别 {detail.summary.unmatched}
                  </Badge>
                </div>
                {!isProcessing && detail.batch.ocrMode === "fallback_manual" ? (
                  <span className="flex items-center gap-1 text-xs text-ink-muted">
                    <AlertTriangle className="size-3.5 text-marker" />
                    <span>当前已切换为手动核对模式，已按文件名自动预匹配并支持人工快速归属</span>
                  </span>
                ) : null}
              </div>

              <Separator />

              {!isProcessing && allConflicts.length > 0 ? (
                <Paper
                  stock="slip"
                  edge="cut"
                  tilt={false}
                  seed="paper-scan-overwrite-conflict"
                  data-testid="paper-scan-conflict-banner"
                  className="space-y-2.5 border-orange-text/45 bg-orange-text/10 p-3 text-xs dark:bg-orange-text/15"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex items-start gap-2">
                      <AlertTriangle className="mt-0.5 size-4 shrink-0 text-orange-text" />
                      <div className="space-y-1">
                        <p className="font-bold text-ink">
                          检测到 {allConflicts.length} 位学生已有历史提交，归档将保存历史版本快照并更新当前提交
                        </p>
                        <div className="flex flex-wrap gap-1.5">
                          {allConflicts.map((c) => {
                            const isSkipped = skipConflictSet.has(c.studentId);
                            return (
                              <Badge
                                key={c.studentId}
                                variant={isSkipped ? "outline" : "secondary"}
                                className="text-xs"
                              >
                                {c.studentName}（{formatSubmissionSourceLabel(c.existing.submissionSource)} ·{" "}
                                {formatConflictSubmittedAt(c.existing.submittedAt)}
                                {c.existing.score !== null ? ` · 已批 ${c.existing.score}分` : ""}
                                {isSkipped ? " · 已跳过" : ""}）
                              </Badge>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      data-testid="paper-scan-skip-conflicts-btn"
                      onClick={() => {
                        if (activeConflicts.length > 0) {
                          setSkipConflictIds(allConflicts.map((c) => c.studentId));
                          setConfirmOverwrite(false);
                        } else {
                          setSkipConflictIds([]);
                        }
                      }}
                    >
                      {activeConflicts.length > 0
                        ? `跳过这 ${activeConflicts.length} 位冲突学生`
                        : "恢复归档冲突学生"}
                    </Button>
                  </div>

                  {activeConflicts.length > 0 ? (
                    <label className="flex cursor-pointer items-center gap-2 pt-1 text-xs font-medium text-ink">
                      <Checkbox
                        checked={confirmOverwrite}
                        onCheckedChange={(checked) => setConfirmOverwrite(Boolean(checked))}
                        data-testid="paper-scan-confirm-overwrite-checkbox"
                      />
                      <span>
                        我确认覆盖上述 {activeConflicts.length} 位学生的当前提交（原提交将自动归档至「提交版本」快照，可随时回溯）
                      </span>
                    </label>
                  ) : (
                    <p className="text-xs text-ink-muted">
                      已选择跳过所有冲突学生，本次仅归档无冲突的 {assignableCount} 页答卷。
                    </p>
                  )}
                </Paper>
              ) : null}

              <ScrollArea className="max-h-[42vh] min-h-[180px] pr-2">
                <div className="space-y-2.5">
                  {detail.pages.map((page, idx) => {
                    const badge = statusLabel(page.matchStatus);
                    const val = getEffectiveValue(page);
                    const inlineUrl = buildStorageDownloadUrl(page.fileKey, "inline");
                    const isPdf = isPdfScanPage(page);
                    const thumbFailed = Boolean(failedThumbIds[page.id]);
                    const needsReview =
                      page.matchStatus === "low_confidence" || page.matchStatus === "unmatched";
                    return (
                      <Paper
                        key={page.id}
                        stock="paper"
                        edge="cut"
                        tilt={false}
                        seed={`scan-pg-${page.id}`}
                        className={`flex flex-wrap items-center justify-between gap-3 p-3 ${
                          needsReview ? "border-marker/60" : ""
                        }`}
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-3">
                          {isPdf ? (
                            <button
                              type="button"
                              aria-label={`站内预览第 ${idx + 1} 页 PDF`}
                              title="站内预览 PDF"
                              data-testid={`scan-pdf-preview-${page.id}`}
                              onClick={() =>
                                setPdfPreviewPage({
                                  url: inlineUrl,
                                  downloadUrl: buildStorageDownloadUrl(page.fileKey, "attachment"),
                                  title: `第 ${idx + 1} 页扫描 PDF · ${page.filename || "答卷.pdf"}`,
                                  filename: page.filename || `scan-page-${idx + 1}.pdf`,
                                })
                              }
                              className="group relative flex h-16 w-12 shrink-0 flex-col items-center justify-center gap-0.5 rounded-sm border border-line-soft bg-paper-soft text-ink-soft transition hover:border-ink-you hover:text-ink-you focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pencil-mark focus-visible:ring-offset-1"
                            >
                              <FileText className="size-5" />
                              <span className="text-xs font-bold">PDF</span>
                              <span className="absolute right-0.5 bottom-0.5 flex size-4 items-center justify-center rounded-full bg-ink/85 text-paper transition group-hover:bg-ink-you">
                                <Eye className="size-2.5" />
                              </span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              aria-label={`放大核对第 ${idx + 1} 页扫描原图`}
                              title="点击放大并旋转核对原图"
                              data-testid={`scan-thumb-btn-${page.id}`}
                              onClick={() =>
                                setLightbox({
                                  page,
                                  pageNumber: idx + 1,
                                  zoomed: false,
                                  rotation: 0,
                                })
                              }
                              className="group relative h-16 w-12 shrink-0 overflow-hidden rounded-sm border border-line-soft bg-paper-soft transition-[border-color,transform] hover:border-ink-you active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pencil-mark focus-visible:ring-offset-1"
                            >
                              {thumbFailed ? (
                                <span className="flex size-full flex-col items-center justify-center text-ink-muted">
                                  <ImageOff className="size-4" />
                                </span>
                              ) : (
                                <img
                                  src={inlineUrl}
                                  alt={`第 ${idx + 1} 页答卷缩略图`}
                                  loading="lazy"
                                  decoding="async"
                                  onError={() =>
                                    setFailedThumbIds((prev) => ({ ...prev, [page.id]: true }))
                                  }
                                  className="size-full object-cover"
                                />
                              )}
                              <span className="absolute right-0.5 bottom-0.5 flex size-4 items-center justify-center rounded-full bg-ink/85 text-paper transition group-hover:bg-ink-you">
                                <ZoomIn className="size-2.5" />
                              </span>
                            </button>
                          )}

                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-xs font-bold text-ink">第 {idx + 1} 页</span>
                              <span className="truncate text-xs text-ink-soft">{page.filename}</span>
                              <Badge variant={badge.variant} className="text-xs">
                                {badge.text}
                              </Badge>
                              {val !== UNASSIGNED_VALUE &&
                              val !== SKIPPED_VALUE &&
                              detail.existingSubmissions?.[val] ? (
                                <Badge
                                  variant="outline"
                                  className="border-orange-text/45 bg-orange-text/10 text-xs text-orange-text dark:border-orange-text/55 dark:bg-orange-text/15 dark:text-orange-text"
                                >
                                  {skipConflictSet.has(val) ? "冲突·已跳过" : "已有历史提交"}
                                </Badge>
                              ) : null}
                            </div>
                            <p className="text-xs text-ink-muted">
                              识别线索：
                              {page.detectedStudentNo ? `学号 ${page.detectedStudentNo}` : "未检出学号"}
                              {" · "}
                              {page.detectedStudentName ? `姓名 ${page.detectedStudentName}` : "未检出姓名"}
                            </p>
                          </div>
                        </div>

                        <div className="w-full space-y-1 sm:w-56">
                          <Select
                            value={val}
                            disabled={isProcessing}
                            onValueChange={(next) => handleAssignPage(page.id, next)}
                          >
                            <SelectTrigger
                              className="h-9 text-xs"
                              disabled={isProcessing}
                              data-testid={`scan-assign-${page.id}`}
                            >
                              <SelectValue placeholder="选择归属学生" />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value={UNASSIGNED_VALUE}>未归属（暂不入库）</SelectItem>
                              <SelectItem value={SKIPPED_VALUE}>跳过此页（空白/缺考）</SelectItem>
                              {detail.roster.map((st) => (
                                <SelectItem key={st.studentId} value={st.studentId}>
                                  {st.displayName}
                                  {st.studentNo ? ` (${st.studentNo})` : ""}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                          {isProcessing ? (
                            <p className="text-xs text-ink-muted">识别完成后可手动调整归属</p>
                          ) : null}
                        </div>
                      </Paper>
                    );
                  })}
                </div>
              </ScrollArea>
            </>
          ) : (
            <div className="py-6 text-center text-xs text-ink-muted">
              {recoveringBatch ? (
                <span className="inline-flex items-center gap-1.5">
                  <Loader2 className="size-4 animate-spin text-ink-you" />
                  <span>正在检查该作业是否有未归档的扫卷批次...</span>
                </span>
              ) : (
                <>
                  <UserCheck className="mx-auto mb-2 size-7 text-ink-muted" />
                  上传答卷后将在此展示「已自动匹配 / 待核对 / 未识别」核对清单，确认后一键入库并支持批量 AI 预批。
                </>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line-soft pt-3">
            <Button type="button" size="sm" variant="outline" onClick={() => onOpenChange(false)}>
              取消
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!canConfirm}
              data-testid="confirm-paper-scan-archive-btn"
              onClick={() => void handleConfirmArchive(false)}
            >
              <CheckCircle2 className="size-4" />
              <span>
                {confirming
                  ? "正在归档..."
                  : isProcessing
                    ? "识别中，暂不可归档"
                    : `仅确认归档（${assignableCount} 页）`}
              </span>
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={!canConfirm}
              data-testid="confirm-paper-scan-and-ai-btn"
              onClick={() => void handleConfirmArchive(true)}
            >
              <Sparkles className="size-4" />
              <span>{isProcessing ? "等待识别完成..." : "确认归档并启动批量 AI 预批"}</span>
            </Button>
          </div>
        </Paper>
      </WorkspacePageView>

      <Dialog
        open={Boolean(lightbox)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setLightbox(null);
        }}
      >
        <DialogContent
          className="flex max-h-[90vh] flex-col sm:max-w-4xl"
          data-testid="paper-scan-lightbox-dialog"
        >
          <DialogHeader>
            <DialogTitle className="flex flex-wrap items-center justify-between gap-2 pr-6 text-base text-ink">
              <span>
                原图核对 · 第 {lightbox?.pageNumber ?? 1} 页（{lightbox?.page.filename ?? ""}）
              </span>
            </DialogTitle>
            <DialogDescription>
              识别线索：
              {lightbox?.page.detectedStudentNo
                ? `学号 ${lightbox.page.detectedStudentNo}`
                : "未检出学号"}
              {" · "}
              {lightbox?.page.detectedStudentName
                ? `姓名 ${lightbox.page.detectedStudentName}`
                : "未检出姓名"}
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid="paper-scan-lightbox-zoom-btn"
                onClick={() =>
                  setLightbox((prev) => (prev ? { ...prev, zoomed: !prev.zoomed } : prev))
                }
              >
                {lightbox?.zoomed ? (
                  <>
                    <ZoomOut className="size-4" />
                    <span>还原大小</span>
                  </>
                ) : (
                  <>
                    <ZoomIn className="size-4" />
                    <span>放大核对</span>
                  </>
                )}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid="paper-scan-lightbox-rotate-btn"
                onClick={() =>
                  setLightbox((prev) =>
                    prev ? { ...prev, rotation: (prev.rotation + 90) % 360 } : prev,
                  )
                }
              >
                <RotateCw className="size-4" />
                <span>旋转 90°（当前 {lightbox?.rotation ?? 0}°）</span>
              </Button>
            </div>
            {lightbox ? (
              <Button type="button" size="sm" variant="ghost" asChild>
                <a
                  href={buildStorageDownloadUrl(lightbox.page.fileKey, "attachment")}
                  download={lightbox.page.filename || `scan-page-${lightbox.pageNumber}.jpg`}
                >
                  <Download className="size-4" />
                  <span>下载原图</span>
                </a>
              </Button>
            ) : null}
          </div>

          <div className="flex max-h-[65vh] min-h-[260px] flex-1 items-center justify-center overflow-auto rounded-sm border border-line-soft bg-paper-soft p-4">
            {lightbox ? (
              <img
                src={buildStorageDownloadUrl(lightbox.page.fileKey, "inline")}
                alt={`第 ${lightbox.pageNumber} 页答卷原图`}
                className="max-h-[58vh] max-w-full object-contain transition-transform duration-200"
                style={{
                  transform: `scale(${lightbox.zoomed ? 1.6 : 1}) rotate(${lightbox.rotation}deg)`,
                  transformOrigin: "center center",
                }}
              />
            ) : null}
          </div>
        </DialogContent>
      </Dialog>

      <InAppDocumentPreviewDialog
        open={Boolean(pdfPreviewPage)}
        onOpenChange={(isOpen) => {
          if (!isOpen) setPdfPreviewPage(null);
        }}
        url={pdfPreviewPage?.url ?? null}
        downloadUrl={pdfPreviewPage?.downloadUrl ?? null}
        title={pdfPreviewPage?.title}
        filename={pdfPreviewPage?.filename}
        mimeType="application/pdf"
        testId="paper-scan-pdf-preview-dialog"
      />
    </>
  );
}
