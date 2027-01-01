import { useCallback, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  FileText,
  FileUp,
  Loader2,
  MessageSquareText,
  Presentation,
  RefreshCw,
} from "lucide-react";
import type { TextbookDocumentDetailResponse } from "@shared/types";
import { registerAndParseDocumentApi, uploadStorageFile } from "@/api";
import {
  preparseDocxInBrowser,
  preparsePptxInBrowser,
  type BrowserPreparseResult,
} from "@/lib/client-doc-parser";
import {
  buildCoursewareOutlineDrafts,
  buildLessonPlanDraftFromCourseware,
  buildPreparsedPayloadFromDrafts,
  formatCoursewareParseError,
  validateCoursewareFile,
  type CoursewareFileFormat,
  type CoursewareLessonDraft,
  type CoursewareOutlineDraftItem,
} from "./coursewareImportUtils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Paper } from "@/components/ui/paper";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
import { toast } from "sonner";

export interface CoursewareImportCompletedPayload {
  filename: string;
  format: CoursewareFileFormat;
  draft: CoursewareLessonDraft;
  documentDetail: TextbookDocumentDetailResponse;
}

export interface CoursewareImportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  guardWrite?: (actionLabel: string) => boolean;
  classId?: string | null;
  textbookId?: string | null;
  chapterId?: string | null;
  onImported: (payload: CoursewareImportCompletedPayload) => void;
}

export function CoursewareImportDialog({
  open,
  onOpenChange,
  guardWrite,
  classId,
  textbookId,
  chapterId,
  onImported,
}: CoursewareImportDialogProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [fileFormat, setFileFormat] = useState<CoursewareFileFormat | null>(null);
  const [resolvedMimeType, setResolvedMimeType] = useState<string>("");
  const [parsing, setParsing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [parseResult, setParseResult] = useState<BrowserPreparseResult | null>(null);
  const [outlineDrafts, setOutlineDrafts] = useState<CoursewareOutlineDraftItem[]>([]);

  const resetState = useCallback(() => {
    setDragOver(false);
    setSelectedFile(null);
    setFileFormat(null);
    setResolvedMimeType("");
    setParsing(false);
    setSubmitting(false);
    setErrorMessage(null);
    setParseResult(null);
    setOutlineDrafts([]);
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  }, []);

  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (!nextOpen && !submitting) {
        resetState();
      }
      if (!submitting) {
        onOpenChange(nextOpen);
      }
    },
    [onOpenChange, resetState, submitting],
  );

  const handleProcessFile = useCallback(async (file: File) => {
    setErrorMessage(null);
    setParseResult(null);
    setOutlineDrafts([]);

    const validation = validateCoursewareFile(file);
    if (!validation.ok) {
      setSelectedFile(null);
      setFileFormat(null);
      setResolvedMimeType("");
      setErrorMessage(validation.error);
      return;
    }

    setSelectedFile(file);
    setFileFormat(validation.format);
    setResolvedMimeType(validation.mimeType);
    setParsing(true);

    try {
      const result =
        validation.format === "docx"
          ? await preparseDocxInBrowser(file)
          : await preparsePptxInBrowser(file);

      const drafts = buildCoursewareOutlineDrafts(result);
      if (drafts.length === 0) {
        setErrorMessage(
          "未能从该课件中提取到可读文本内容（可能是纯图片课件或空白文档），请确认后重新选择文件。",
        );
        return;
      }

      setParseResult(result);
      setOutlineDrafts(drafts);
    } catch (err) {
      setErrorMessage(formatCoursewareParseError(err));
    } finally {
      setParsing(false);
    }
  }, []);

  const selectedCount = useMemo(
    () => outlineDrafts.filter((item) => item.selected).length,
    [outlineDrafts],
  );

  const notesCount = useMemo(
    () => outlineDrafts.filter((item) => item.selected && item.notesText.trim().length > 0).length,
    [outlineDrafts],
  );

  const handleToggleAll = useCallback((checked: boolean) => {
    setOutlineDrafts((prev) => prev.map((item) => ({ ...item, selected: checked })));
  }, []);

  const handleToggleSection = useCallback((id: string, checked: boolean) => {
    setOutlineDrafts((prev) =>
      prev.map((item) => (item.id === id ? { ...item, selected: checked } : item)),
    );
  }, []);

  const handleHeadingChange = useCallback((id: string, heading: string) => {
    setOutlineDrafts((prev) =>
      prev.map((item) => (item.id === id ? { ...item, heading } : item)),
    );
  }, []);

  const handleConfirmImport = useCallback(async () => {
    if (!selectedFile || !fileFormat || !parseResult) return;
    const chosenDrafts = outlineDrafts.filter((item) => item.selected);
    if (chosenDrafts.length === 0) {
      toast.error("请至少勾选 1 个大纲节次再导入");
      return;
    }
    if (guardWrite && !guardWrite("导入课件并解析入库")) {
      return;
    }

    setSubmitting(true);
    setErrorMessage(null);

    try {
      const scopeId = (classId || textbookId || "courseware").trim() || "courseware";
      const uploaded = await uploadStorageFile({
        file: selectedFile,
        category: "lesson-materials",
        scopeId,
      });

      const payload = buildPreparsedPayloadFromDrafts(
        outlineDrafts,
        parseResult.summaryText,
        parseResult.pageCount,
      );

      const documentDetail = await registerAndParseDocumentApi({
        r2Key: uploaded.object.key,
        filename: selectedFile.name,
        mimeType: resolvedMimeType || selectedFile.type || "application/octet-stream",
        fileSize: selectedFile.size,
        sourceType: "courseware",
        classId: classId || null,
        textbookId: textbookId || null,
        chapterId: chapterId || null,
        preparsedChunks: payload.preparsedChunks,
        outline: payload.outline,
        summaryText: payload.summaryText,
        pageCount: payload.pageCount,
      });

      const draft = buildLessonPlanDraftFromCourseware(
        selectedFile.name,
        chosenDrafts,
        payload.summaryText,
      );

      onImported({
        filename: selectedFile.name,
        format: fileFormat,
        draft,
        documentDetail,
      });
      resetState();
      onOpenChange(false);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "课件上传或解析入库失败，请稍后重试。";
      setErrorMessage(msg);
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  }, [
    chapterId,
    classId,
    fileFormat,
    guardWrite,
    onImported,
    onOpenChange,
    outlineDrafts,
    parseResult,
    resetState,
    resolvedMimeType,
    selectedFile,
    textbookId,
  ]);

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        className="flex max-h-[90vh] flex-col gap-4 overflow-hidden sm:max-w-3xl"
        data-testid="courseware-import-dialog"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 font-hand text-xl text-ink">
            <FileUp className="size-5 text-ink-you" />
            <span>导入课件（DOCX / PPTX）</span>
          </DialogTitle>
          <DialogDescription>
            在浏览器本地解析 Word 讲义与 PPT 幻灯片（含演讲者备注），确认大纲后自动归档至课程资料并写入当前活页教案。
          </DialogDescription>
        </DialogHeader>

        <input
          ref={fileInputRef}
          type="file"
          accept=".docx,.pptx,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.presentationml.presentation"
          className="sr-only"
          data-testid="courseware-file-input"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) {
              void handleProcessFile(file);
            }
          }}
        />

        {/* 上传拖拽区 */}
        {!parseResult ? (
          <Paper
            stock="slip"
            edge="cut"
            rules="none"
            tilt={false}
            seed="courseware-dropzone"
            data-testid="courseware-dropzone"
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              const file = e.dataTransfer.files?.[0];
              if (file) {
                void handleProcessFile(file);
              }
            }}
            className={`flex flex-col items-center justify-center gap-3 border-2 border-dashed p-8 text-center transition-colors ${
              dragOver
                ? "border-ink-you bg-paper-shade/60"
                : "border-line-soft bg-paper/80"
            }`}
          >
            {parsing ? (
              <>
                <Loader2 className="size-8 animate-spin text-ink-you motion-reduce:animate-none" />
                <div className="space-y-1">
                  <p className="font-hand text-base font-bold text-ink">
                    正在浏览器本地解析课件结构...
                  </p>
                  <p className="text-xs text-ink-muted">
                    {selectedFile?.name}（提取分节标题、正文与演讲者备注）
                  </p>
                </div>
              </>
            ) : (
              <>
                <div className="flex items-center gap-2 text-ink-you">
                  <FileText className="size-7" />
                  <Presentation className="size-7" />
                </div>
                <div className="space-y-1">
                  <p className="font-hand text-base font-bold text-ink">
                    拖拽 .docx / .pptx 课件到此处，或点击选择文件
                  </p>
                  <p className="text-xs text-ink-muted">
                    支持最大 30 MB；PPTX 自动提取每页标题、正文与演讲者备注（上限 500 条目）
                  </p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  data-testid="courseware-pick-file-btn"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <FileUp className="size-4" />
                  <span>选择本地课件</span>
                </Button>
              </>
            )}
          </Paper>
        ) : null}

        {/* 错误提示 */}
        {errorMessage ? (
          <Paper
            stock="paper"
            edge="cut"
            rules="none"
            tilt={false}
            seed="courseware-error"
            data-testid="courseware-error-alert"
            role="alert"
            className="flex items-start gap-2.5 border border-ink-red/40 bg-ink-red/5 p-3 text-xs text-ink-red"
          >
            <AlertCircle className="mt-0.5 size-4 shrink-0" />
            <div className="min-w-0 flex-1 space-y-1">
              <p className="font-bold">无法解析所选课件</p>
              <p className="leading-relaxed">{errorMessage}</p>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 shrink-0 text-xs"
              onClick={() => {
                resetState();
                fileInputRef.current?.click();
              }}
            >
              重新选择
            </Button>
          </Paper>
        ) : null}

        {/* 解析成功后的可勾选、可编辑大纲预览 */}
        {parseResult && outlineDrafts.length > 0 ? (
          <div className="flex min-h-0 flex-1 flex-col gap-3">
            <Paper
              stock="slip"
              edge="cut"
              rules="none"
              tilt={false}
              seed="courseware-summary-bar"
              className="flex flex-wrap items-center justify-between gap-2 p-3"
            >
              <div className="flex min-w-0 items-center gap-2">
                <CheckCircle2 className="size-4 shrink-0 text-ink-green" />
                <span className="truncate font-hand text-sm font-bold text-ink">
                  {selectedFile?.name}
                </span>
                <Badge variant="secondary" className="shrink-0 uppercase">
                  {fileFormat}
                </Badge>
                <Badge variant="outline" className="shrink-0 tabular-nums">
                  共 {outlineDrafts.length} 节 · 已选 {selectedCount} 节
                </Badge>
                {notesCount > 0 ? (
                  <Badge variant="outline" className="shrink-0 tabular-nums">
                    含 {notesCount} 条演讲者备注
                  </Badge>
                ) : null}
              </div>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2 text-xs"
                  onClick={() => handleToggleAll(selectedCount < outlineDrafts.length)}
                >
                  {selectedCount < outlineDrafts.length ? "全选" : "取消全选"}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 px-2 text-xs"
                  disabled={submitting}
                  onClick={() => {
                    resetState();
                    fileInputRef.current?.click();
                  }}
                >
                  <RefreshCw className="size-3.5" />
                  <span>更换文件</span>
                </Button>
              </div>
            </Paper>

            <ScrollCueContainer
              direction="vertical"
              className="min-h-0 flex-1 rounded-sm border border-line-soft bg-paper-shade/25"
              viewportClassName="max-h-[46vh] space-y-2 p-3"
              data-testid="courseware-outline-list"
            >
              {outlineDrafts.map((item, idx) => (
                <Paper
                  key={item.id}
                  stock="paper"
                  edge="cut"
                  rules="none"
                  tilt={false}
                  seed={`cw-card-${item.id}`}
                  data-testid={`courseware-outline-item-${idx}`}
                  className={`space-y-2 p-3 transition-opacity ${
                    item.selected ? "opacity-100" : "opacity-55"
                  }`}
                >
                  <div className="flex items-center gap-2.5">
                    <Checkbox
                      checked={item.selected}
                      aria-label={`勾选第 ${idx + 1} 节`}
                      onCheckedChange={(checked) => handleToggleSection(item.id, Boolean(checked))}
                    />
                    <Badge variant="outline" className="shrink-0 font-mono text-xs tabular-nums">
                      {fileFormat === "pptx" ? `P${item.pageNumber}` : `#${idx + 1}`}
                    </Badge>
                    <Input
                      value={item.heading}
                      onChange={(e) => handleHeadingChange(item.id, e.target.value)}
                      placeholder="输入节次标题..."
                      aria-label={`第 ${idx + 1} 节标题`}
                      className="h-8 flex-1 text-sm font-medium"
                    />
                  </div>
                  {item.content ? (
                    <p className="line-clamp-3 pl-7 text-xs leading-relaxed text-ink-soft whitespace-pre-line">
                      {item.content}
                    </p>
                  ) : null}
                  {item.notesText ? (
                    <div className="ml-7 flex items-start gap-1.5 rounded-sm border border-line-soft bg-paper-shade/50 px-2.5 py-1.5 text-xs text-ink-muted">
                      <MessageSquareText className="mt-0.5 size-3.5 shrink-0 text-ink-you" />
                      <span className="line-clamp-2">演讲者备注：{item.notesText}</span>
                    </div>
                  ) : null}
                </Paper>
              ))}
            </ScrollCueContainer>
          </div>
        ) : null}

        <DialogFooter className="gap-2 sm:justify-between">
          <p className="text-xs text-ink-muted">
            {parseResult
              ? "确认后将上传原件至课程资料库并把所选大纲写入当前活页教案。"
              : "支持站内离线预解析，上传前即可自由勾选与微调节标题。"}
          </p>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={submitting}
              onClick={() => handleOpenChange(false)}
            >
              取消
            </Button>
            <Button
              type="button"
              data-testid="courseware-confirm-import-btn"
              disabled={!parseResult || selectedCount === 0 || parsing || submitting}
              onClick={() => void handleConfirmImport()}
            >
              {submitting ? (
                <>
                  <Loader2 className="size-4 animate-spin motion-reduce:animate-none" />
                  <span>正在归档并写入教案...</span>
                </>
              ) : (
                <span>确认导入并写入教案 ({selectedCount})</span>
              )}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
