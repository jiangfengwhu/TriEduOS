import { useRef, useState } from "react";
import { AlertCircle, BookPlus, CheckCircle2, FileUp, ListTree, Plus, Trash2 } from "lucide-react";
import type {
  CustomTextbookChapterDraft,
  K12Stage,
  TextbookChapterNode,
  TextbookSummary,
} from "@shared/types";
import {
  createCustomTextbookApi,
  deleteCustomTextbookApi,
  fetchTextbookDetail,
  registerAndParseDocumentApi,
  updateTextbookChaptersApi,
  uploadStorageFile,
} from "@/api";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Paper } from "@/components/ui/paper";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { toast } from "@/components/ui/sonner";

export interface CustomTextbookWizardDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated?: (textbook: TextbookSummary) => void;
  guardWrite?: (actionLabel: string) => boolean;
}

const STAGE_GRADE_OPTIONS: Record<K12Stage, Array<{ value: number; label: string }>> = {
  elementary: [
    { value: 1, label: "一年级" },
    { value: 2, label: "二年级" },
    { value: 3, label: "三年级" },
    { value: 4, label: "四年级" },
    { value: 5, label: "五年级" },
    { value: 6, label: "六年级" },
  ],
  middle: [
    { value: 7, label: "七年级（初一）" },
    { value: 8, label: "八年级（初二）" },
    { value: 9, label: "九年级（初三）" },
  ],
  high: [
    { value: 10, label: "高一（10年级）" },
    { value: 11, label: "高二（11年级）" },
    { value: 12, label: "高三（12年级）" },
  ],
};

const SEMESTER_OPTIONS_BY_STAGE: Record<K12Stage, string[]> = {
  elementary: ["上册", "下册", "全一册"],
  middle: ["上册", "下册", "全一册"],
  high: ["必修第一册", "必修第二册", "选择性必修第一册", "选择性必修第二册", "选择性必修第三册", "全一册"],
};

const SUBJECT_OPTIONS: Array<{ code: string; label: string }> = [
  { code: "chinese", label: "语文" },
  { code: "math", label: "数学" },
  { code: "english", label: "英语" },
  { code: "physics", label: "物理" },
  { code: "chemistry", label: "化学" },
  { code: "biology", label: "生物学" },
  { code: "history", label: "历史" },
  { code: "geography", label: "地理" },
  { code: "morality_politics", label: "道德与法治" },
  { code: "science", label: "科学" },
];

function flattenChapterNodes(nodes: TextbookChapterNode[]): CustomTextbookChapterDraft[] {
  const out: CustomTextbookChapterDraft[] = [];
  for (const n of nodes) {
    out.push({
      id: n.id,
      parentId: n.parentId,
      nodeType: n.nodeType === "section" ? "section" : "unit",
      code: n.code || "",
      titleZh: n.titleZh,
      titleEn: n.titleEn,
      learningObjectives: n.learningObjectives,
      keyPoints: n.keyPoints ?? [],
      startPage: n.startPage ?? 1,
      endPage: n.endPage ?? n.startPage ?? 1,
    });
    if (n.children?.length) {
      out.push(...flattenChapterNodes(n.children));
    }
  }
  return out;
}

export function CustomTextbookWizardDialog({
  open,
  onOpenChange,
  onCreated,
  guardWrite,
}: CustomTextbookWizardDialogProps) {
  const [step, setStep] = useState<1 | 2>(1);
  const [stage, setStage] = useState<K12Stage>("high");
  const [gradeLevel, setGradeLevel] = useState<number>(11);
  const [semester, setSemester] = useState<string>("选择性必修第一册");
  const [subjectCode, setSubjectCode] = useState<string>("math");
  const [titleZh, setTitleZh] = useState<string>("");
  const [editionName, setEditionName] = useState<string>("校本版");
  const [publisher, setPublisher] = useState<string>("本校教研组");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [savingChapters, setSavingChapters] = useState(false);
  const [cleaningUp, setCleaningUp] = useState(false);
  const [createdBook, setCreatedBook] = useState<TextbookSummary | null>(null);
  const [chapterDrafts, setChapterDrafts] = useState<CustomTextbookChapterDraft[]>([]);
  const [stepError, setStepError] = useState<string | null>(null);
  const completedRef = useRef(false);

  const resetWizard = () => {
    setStep(1);
    setTitleZh("");
    setSelectedFile(null);
    setCreatedBook(null);
    setChapterDrafts([]);
    setStepError(null);
    completedRef.current = false;
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const handleCloseWithCleanup = async () => {
    if (cleaningUp || submitting || savingChapters) return;
    const pendingBook = createdBook;
    if (pendingBook && !completedRef.current) {
      setCleaningUp(true);
      try {
        await deleteCustomTextbookApi(pendingBook.id);
      } catch (err) {
        toast.error(
          err instanceof Error
            ? `清理未完成教材失败：${err.message}`
            : "清理未完成教材失败，请稍后手动删除",
        );
      } finally {
        setCleaningUp(false);
      }
    }
    resetWizard();
    onOpenChange(false);
  };

  const handleStageChange = (nextStage: K12Stage) => {
    setStage(nextStage);
    const grades = STAGE_GRADE_OPTIONS[nextStage];
    setGradeLevel(grades[0].value);
    setSemester(SEMESTER_OPTIONS_BY_STAGE[nextStage][0]);
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] ?? null;
    setSelectedFile(file);
    if (file && !titleZh.trim()) {
      setTitleZh(file.name.replace(/\.pdf$/i, "").trim());
    }
  };

  const handleCreateAndParse = async (e: React.SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!titleZh.trim()) {
      toast.error("请填写校本教材书名");
      return;
    }
    if (guardWrite && !guardWrite("上传校本 PDF 新建教材")) return;

    setSubmitting(true);
    setStepError(null);
    try {
      let book = createdBook;
      if (!book) {
        const created = await createCustomTextbookApi({
          stage,
          schoolSystem: stage === "high" ? "unified" : "6-3",
          gradeLevel,
          semester,
          subjectCode,
          titleZh: titleZh.trim(),
          editionName: editionName.trim() || "校本版",
          publisher: publisher.trim() || "本校教研组",
          addToWorkbench: true,
        });
        book = created.textbook;
        setCreatedBook(book);
        completedRef.current = false;
      }

      let drafts: CustomTextbookChapterDraft[] = [];
      if (selectedFile) {
        const uploaded = await uploadStorageFile({
          file: selectedFile,
          category: "textbook-docs",
          scopeId: book.id,
        });
        const parseRes = (await registerAndParseDocumentApi({
          r2Key: uploaded.object.key,
          filename: selectedFile.name,
          mimeType: selectedFile.type || "application/pdf",
          fileSize: selectedFile.size,
          sourceType: "textbook",
          textbookId: book.id,
        })) as { materializedChapters?: TextbookChapterNode[] };

        if (parseRes.materializedChapters && parseRes.materializedChapters.length > 0) {
          drafts = flattenChapterNodes(parseRes.materializedChapters);
        } else {
          const detail = await fetchTextbookDetail(book.id);
          drafts = flattenChapterNodes(detail.chapters ?? []);
        }
      }

      if (drafts.length === 0) {
        drafts = [
          {
            nodeType: "unit",
            code: "第1章",
            titleZh: book.titleZh,
            startPage: 1,
            endPage: 20,
          },
        ];
      }

      setChapterDrafts(drafts);
      setStep(2);
      toast.success(
        selectedFile
          ? `已建书并解析出 ${drafts.length} 个章节，可微调页码后确认`
          : "已创建校本教材，请确认章节目录",
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : "创建校本教材失败";
      setStepError(msg);
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleChapterFieldChange = (
    idx: number,
    patch: Partial<CustomTextbookChapterDraft>,
  ) => {
    setChapterDrafts((prev) =>
      prev.map((item, i) => (i === idx ? { ...item, ...patch } : item)),
    );
  };

  const handleAddChapterRow = (nodeType: "unit" | "section") => {
    setChapterDrafts((prev) => {
      const lastEnd = prev.length > 0 ? (prev[prev.length - 1].endPage ?? 1) : 0;
      const nextStart = Math.max(1, lastEnd + 1);
      return [
        ...prev,
        {
          nodeType,
          code: nodeType === "unit" ? `第${prev.length + 1}章` : `${prev.length + 1}.1`,
          titleZh: "",
          startPage: nextStart,
          endPage: nextStart + 9,
        },
      ];
    });
  };

  const handleRemoveChapterRow = (idx: number) => {
    setChapterDrafts((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleSaveChapters = async () => {
    if (!createdBook) return;
    const valid = chapterDrafts.filter((ch) => ch.titleZh.trim() !== "");
    if (valid.length === 0) {
      toast.error("请至少保留一个带标题的章节");
      return;
    }
    setSavingChapters(true);
    try {
      const res = await updateTextbookChaptersApi(createdBook.id, { chapters: valid });
      completedRef.current = true;
      toast.success(
        `已同步 ${res.flatChapters.length} 个章节与知识节点，回填 ${res.reassignedChunks} 个章节 RAG 分片`,
      );
      onCreated?.(res.textbook);
      resetWizard();
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存章节目录失败");
    } finally {
      setSavingChapters(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          void handleCloseWithCleanup();
        } else {
          onOpenChange(true);
        }
      }}
    >
      <DialogContent
        className="max-h-[88vh] overflow-y-auto sm:max-w-2xl"
        data-testid="custom-textbook-wizard-dialog"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 font-hand text-xl text-ink">
            <BookPlus className="size-5 text-ink-you" />
            <span>上传校本 PDF 新建教材</span>
          </DialogTitle>
          <DialogDescription>
            支持小学、初中、高中全学段独立建书，自动识别章节目录、派生知识图谱节点并建立章节级 RAG 索引。
          </DialogDescription>
        </DialogHeader>

        {/* 步骤指示条 */}
        <div className="flex items-center gap-2 text-xs">
          <Badge variant={step === 1 ? "default" : "secondary"}>1. 学段信息与 PDF 上传</Badge>
          <Separator className="flex-1" />
          <Badge variant={step === 2 ? "default" : "outline"}>2. 章节目录预览与页码微调</Badge>
        </div>

        {step === 1 ? (
          <form onSubmit={(e) => void handleCreateAndParse(e)} className="space-y-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="custom-tb-stage">学段</Label>
                <Select value={stage} onValueChange={(v) => handleStageChange(v as K12Stage)}>
                  <SelectTrigger id="custom-tb-stage" aria-label="学段">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="elementary">小学（1-6年级）</SelectItem>
                    <SelectItem value="middle">初中（7-9年级）</SelectItem>
                    <SelectItem value="high">高中（高一至高三）</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="custom-tb-grade">年级</Label>
                <Select
                  value={String(gradeLevel)}
                  onValueChange={(v) => setGradeLevel(Number.parseInt(v, 10))}
                >
                  <SelectTrigger id="custom-tb-grade" aria-label="年级">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {STAGE_GRADE_OPTIONS[stage].map((opt) => (
                      <SelectItem key={opt.value} value={String(opt.value)}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="custom-tb-semester">学期 / 册次</Label>
                <Select value={semester} onValueChange={setSemester}>
                  <SelectTrigger id="custom-tb-semester" aria-label="学期册次">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {SEMESTER_OPTIONS_BY_STAGE[stage].map((sem) => (
                      <SelectItem key={sem} value={sem}>
                        {sem}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="custom-tb-subject">学科</Label>
                <Select value={subjectCode} onValueChange={setSubjectCode}>
                  <SelectTrigger id="custom-tb-subject" aria-label="学科">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {SUBJECT_OPTIONS.map((subj) => (
                      <SelectItem key={subj.code} value={subj.code}>
                        {subj.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="custom-tb-title">教材书名</Label>
              <Input
                id="custom-tb-title"
                value={titleZh}
                onChange={(e) => setTitleZh(e.target.value)}
                placeholder="例如：高二数学选修校本导学案（2026版）"
                required
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="custom-tb-edition">版本名称</Label>
                <Input
                  id="custom-tb-edition"
                  value={editionName}
                  onChange={(e) => setEditionName(e.target.value)}
                  placeholder="校本版 / 人教A版 / 苏教版"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="custom-tb-publisher">出版社 / 编写教研组</Label>
                <Input
                  id="custom-tb-publisher"
                  value={publisher}
                  onChange={(e) => setPublisher(e.target.value)}
                  placeholder="本校教研组"
                />
              </div>
            </div>

            <Paper stock="slip" seed="custom-tb-upload-box" className="space-y-2 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="space-y-0.5 text-xs">
                  <p className="font-bold text-ink">上传校本 PDF 教材文件（推荐）</p>
                  <p className="text-ink-muted">
                    仅本校账号可见；解析后自动抽取目录章节、生成知识节点并建立章节级 RAG 检索。
                  </p>
                </div>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="application/pdf"
                  className="hidden"
                  onChange={handleFileChange}
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <FileUp className="size-4" />
                  <span>{selectedFile ? "更换 PDF" : "选择 PDF 文件"}</span>
                </Button>
              </div>
              {selectedFile ? (
                <p className="truncate text-xs font-medium text-ink-you">
                  已选文件：{selectedFile.name}（{Math.max(1, Math.round(selectedFile.size / 1024))} KB）
                </p>
              ) : null}
            </Paper>

            {stepError ? (
              <Alert variant="destructive" data-testid="custom-tb-error-alert">
                <AlertCircle className="size-4" />
                <AlertTitle>{createdBook ? "PDF 上传或解析未完成" : "创建校本教材失败"}</AlertTitle>
                <AlertDescription className="text-xs">
                  {stepError}
                  {createdBook
                    ? "（已保留本次建书记录，直接重试将复用该教材继续上传解析；点击取消将自动清理未完成的空教材。）"
                    : ""}
                </AlertDescription>
              </Alert>
            ) : null}

            <DialogFooter className="gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={submitting || cleaningUp}
                data-testid="custom-tb-cancel-btn"
                onClick={() => void handleCloseWithCleanup()}
              >
                {cleaningUp ? "正在清理未完成教材..." : "取消"}
              </Button>
              <Button
                type="submit"
                disabled={submitting || cleaningUp}
                data-testid="custom-tb-submit-btn"
              >
                {submitting
                  ? "建书并解析目录中..."
                  : createdBook
                    ? "重试上传并解析章节"
                    : "创建教材并识别章节"}
              </Button>
            </DialogFooter>
          </form>
        ) : (
          <div className="space-y-4">
            <Paper stock="slip" seed="custom-tb-chapters-summary" className="flex flex-wrap items-center justify-between gap-2 p-3 text-xs">
              <div className="flex items-center gap-2">
                <ListTree className="size-4 text-ink-you" />
                <span className="font-bold text-ink">{createdBook?.titleZh}</span>
                <Badge variant="secondary">{chapterDrafts.length} 个章节</Badge>
              </div>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => handleAddChapterRow("unit")}
                >
                  <Plus className="size-3.5" />
                  <span>新增章/单元</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => handleAddChapterRow("section")}
                >
                  <Plus className="size-3.5" />
                  <span>新增节</span>
                </Button>
              </div>
            </Paper>

            <ScrollCueContainer direction="vertical" viewportClassName="max-h-72 space-y-2 pr-1">
              {chapterDrafts.map((ch, idx) => (
                <div
                  key={ch.id ?? `draft-${idx}`}
                  className="grid grid-cols-12 items-center gap-2 rounded-sm border border-line-soft bg-paper-shade/30 p-2"
                >
                  <div className="col-span-2">
                    <Select
                      value={ch.nodeType}
                      onValueChange={(v) =>
                        handleChapterFieldChange(idx, { nodeType: v as "unit" | "section" })
                      }
                    >
                      <SelectTrigger className="h-8 text-xs" aria-label={`章节层级 ${idx + 1}`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="unit">章/单元</SelectItem>
                        <SelectItem value="section">节</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="col-span-2">
                    <Input
                      className="h-8 text-xs"
                      value={ch.code}
                      onChange={(e) => handleChapterFieldChange(idx, { code: e.target.value })}
                      placeholder="编号"
                      aria-label={`章节编号 ${idx + 1}`}
                    />
                  </div>
                  <div className="col-span-4">
                    <Input
                      className="h-8 text-xs"
                      value={ch.titleZh}
                      onChange={(e) => handleChapterFieldChange(idx, { titleZh: e.target.value })}
                      placeholder="章节标题"
                      aria-label={`章节标题 ${idx + 1}`}
                    />
                  </div>
                  <div className="col-span-3 flex items-center gap-1">
                    <Input
                      type="number"
                      min={1}
                      className="h-8 px-1.5 text-center text-xs"
                      value={ch.startPage ?? 1}
                      onChange={(e) =>
                        handleChapterFieldChange(idx, {
                          startPage: Math.max(1, Number.parseInt(e.target.value, 10) || 1),
                        })
                      }
                      aria-label={`起始页 ${idx + 1}`}
                    />
                    <span className="text-xs text-ink-muted">-</span>
                    <Input
                      type="number"
                      min={1}
                      className="h-8 px-1.5 text-center text-xs"
                      value={ch.endPage ?? ch.startPage ?? 1}
                      onChange={(e) =>
                        handleChapterFieldChange(idx, {
                          endPage: Math.max(1, Number.parseInt(e.target.value, 10) || 1),
                        })
                      }
                      aria-label={`结束页 ${idx + 1}`}
                    />
                  </div>
                  <div className="col-span-1 flex justify-end">
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      className="size-7"
                      aria-label={`删除章节 ${idx + 1}`}
                      onClick={() => handleRemoveChapterRow(idx)}
                    >
                      <Trash2 className="size-3.5 text-red" />
                    </Button>
                  </div>
                </div>
              ))}
            </ScrollCueContainer>

            <DialogFooter className="gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={savingChapters || cleaningUp}
                onClick={() => {
                  completedRef.current = true;
                  if (createdBook) onCreated?.(createdBook);
                  resetWizard();
                  onOpenChange(false);
                }}
              >
                跳过微调直接完成
              </Button>
              <Button
                type="button"
                disabled={savingChapters}
                onClick={() => void handleSaveChapters()}
                data-testid="custom-tb-save-chapters-btn"
              >
                <CheckCircle2 className="size-4" />
                <span>{savingChapters ? "同步章节与 RAG 索引中..." : "确认章节并同步知识节点"}</span>
              </Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
