import { Suspense, lazy, memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import {
  BookOpen,
  BookPlus,
  Calendar,
  ChevronDown,
  ChevronUp,
  ClipboardCheck,
  Copy,
  Download,
  FileText,
  FileUp,
  FolderOpen,
  Globe,
  Layers,
  Link2,
  ListTree,
  Loader2,
  Lock,
  MoreHorizontal,
  Plus,
  Presentation,
  Printer,
  Save,
  Share2,
  Sparkles,
  Trash2,
  Unlink,
  Users,
  X,
} from "lucide-react";
import { useI18n } from "@/i18n/context";
import {
  getLessonStatusStampText,
  partitionReaderTextbooks,
  selectDefaultTextbookForClass,
} from "@/lib/lesson-prep-utils";
import {
  buildLessonPlanPrintModel,
  hasRichDocMarker,
  type LessonPlanPrintSource,
} from "@/lib/lesson-plan-document";
import {
  downloadLessonPlanDocx,
  downloadLessonPlanPptx,
  lessonPlanItemToExportSource,
  type LessonPlanExportSource,
} from "@/lib/lesson-plan-export";
import { InAppDocumentPreviewDialog } from "@/features/shared/InAppDocumentPreviewDialog";
import type {
  AssignmentQuestion,
  ClassMistakesAnalyticsResponse,
  ClassTextbookBindingItem,
  DocumentChunkItem,
  LessonPlanItem,
  LessonPlanPacingChapterItem,
  LessonPlanPacingStatus,
  LessonPlanScope,
  LessonPlanToAssignmentDraft,
  LessonPlanVisibility,
  RemediationLessonContext,
  SchoolClassSummary,
  TextbookChapterNode,
  TextbookSummary,
  WorkbenchTextbookItem,
} from "@shared/types";
import {
  cloneLessonPlan,
  createLessonPlan,
  deleteLessonPlan,
  fetchClassMistakesAnalyticsApi,
  fetchTextbookDetail,
  fetchTextbooks,
  fetchWorkbenchTextbooks,
  generateLessonPlanAI,
  listLessonPlans,
  restoreRecycleBinItem,
  updateLessonPlan,
} from "@/api";
import {
  deleteTextbookBindingApi,
  fetchDocumentChunksApi,
  fetchTextbookBindingsApi,
  openBuiltinTextbookReaderLightApi,
  upsertTextbookBindingApi,
} from "@/lib/textbook-chunks-api";
import {
  TEACHER_VIEW_CONTEXT_DEBOUNCE_MS,
  useTeacherViewAssistantContext,
  type TeacherViewAssistantContextInput,
} from "./useTeacherViewAssistantContext";
import { InlineTextAssistTrigger } from "@/features/agent/InlineTextAssistTrigger";
import { useLazyOverlayMount } from "@/hooks/use-lazy-overlay-mount";
import type { PrintWorksheetItemSnapshot } from "@/lib/paper-scan-worksheet-api";
import { formatRemediationAdditionalContext } from "@/lib/remediation-context";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notebook, NotebookTitle } from "@/components/ui/notebook";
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { toast } from "@/components/ui/sonner";
import { Stamp } from "@/components/ui/stamp";
import {
  StickyNote,
  StickyNoteContent,
  StickyNoteFooter,
  StickyNoteTitle,
} from "@/components/ui/sticky-note";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { LessonInlineEditor } from "./LessonInlineEditor";
import { formatShortMonthDayTime } from "@/lib/datetime";
import { useRoleSandboxWriteGuard } from "@/features/shared/workbench-primitives";
import type { TeacherTabId } from "./shared";
import type { RecycleBinFilterType } from "./TeacherRecycleBinPanel";
import type { PendingAgentPrefill, PendingEntityFocus } from "@/lib/agent-store";
import { useAgentWorkspaceRefresh } from "@/lib/use-agent-workspace-refresh";

export interface TeacherLessonPrepViewProps {
  classes: SchoolClassSummary[];
  selectedClassId: string;
  onSelectClassId: (classId: string) => void;
  currentUserId?: string;
  onNavigateTab?: (tab: TeacherTabId) => void;
  onCreateAssignmentFromPlan?: (draft: LessonPlanToAssignmentDraft) => void;
  pendingRemediationContext?: RemediationLessonContext | null;
  onClearPendingRemediationContext?: () => void;
  onRefreshWorkspace?: () => void;
  onOpenRecycleBin?: (defaultEntityType?: RecycleBinFilterType) => void;
  initialLibraryTab?: "plans" | "textbook" | null;
  onClearInitialLibraryTab?: () => void;
  initialAction?: "open-textbooks" | "create-lesson-plan" | null;
  onClearInitialAction?: () => void;
  pendingAgentPrefill?: PendingAgentPrefill | null;
  onClearPendingPrefill?: (nonce?: number) => void;
  pendingEntityFocus?: PendingEntityFocus | null;
  onClearEntityFocus?: (nonce?: number) => void;
}

export function buildLessonPlanToAssignmentDraft(input: {
  activePlanId?: string | null;
  topic: string;
  subject: string;
  textbookId?: string | null;
  chapterId?: string | null;
  keyPointsText: string;
  tierContent: { foundation: string; advanced: string; challenge: string };
  targetClassId?: string;
}): LessonPlanToAssignmentDraft {
  const knowledgePoints = input.keyPointsText
    .split(/[、,，\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
  const layers: Array<{ label: string; prompt: string; points: number }> = [
    { label: "基础层", prompt: input.tierContent.foundation.trim(), points: 30 },
    { label: "进阶层", prompt: input.tierContent.advanced.trim(), points: 35 },
    { label: "挑战层", prompt: input.tierContent.challenge.trim(), points: 35 },
  ];
  const questions: AssignmentQuestion[] = layers
    .filter((l) => l.prompt.length > 0)
    .map((l, idx) => ({
      id: `q_lp_${idx + 1}`,
      type: "short-answer",
      prompt: `【${l.label}】${l.prompt}`,
      points: l.points,
    }));

  const safeTopic = input.topic.trim() || "课堂分层练习";
  return {
    sourceLessonPlanId: input.activePlanId || undefined,
    titleZh: `${safeTopic} · 课后分层作业`,
    titleEn: `${safeTopic} Practice`,
    descriptionZh:
      knowledgePoints.length > 0
        ? `围绕本课重点（${knowledgePoints.join("、")}）布置的分层巩固作业，请按自身层级完成并写出关键推导步骤。`
        : `围绕《${safeTopic}》教案生成的课后分层巩固作业。`,
    subject: input.subject.trim() || undefined,
    textbookId: input.textbookId || null,
    chapterId: input.chapterId || null,
    knowledgePoints,
    questions,
    layerFilter: "all",
    targetClassId: input.targetClassId || undefined,
  };
}

type TierKey = "general" | "foundation" | "advanced" | "challenge";

const TIER_META: Record<TierKey, { label: string; hint: string }> = {
  general: { label: "通用主教案", hint: "面向全班的完整课堂推进与板书脚本" },
  foundation: { label: "基础层", hint: "概念支架、例题分步拆解与低门槛练习" },
  advanced: { label: "进阶层", hint: "变式迁移、综合探究与一题多解" },
  challenge: { label: "挑战层", hint: "跨知识拓展、开放建模与压轴思维题" },
};

export function flattenTextbookChapters(nodes: TextbookChapterNode[]): TextbookChapterNode[] {
  const result: TextbookChapterNode[] = [];
  for (const node of nodes) {
    result.push(node);
    if (node.children?.length) {
      result.push(...flattenTextbookChapters(node.children));
    }
  }
  return result;
}

export function hasTextbookPdf(textbook: TextbookSummary | null | undefined): boolean {
  if (!textbook) return false;
  if (typeof textbook.hasPdf === "boolean") {
    return textbook.hasPdf;
  }
  return Boolean(textbook.pdfUrl?.trim() || textbook.pdfFilename?.trim());
}

export const LESSON_PREP_CONTEXT_DEBOUNCE_MS = TEACHER_VIEW_CONTEXT_DEBOUNCE_MS;

const VISIBILITY_META: Record<LessonPlanVisibility, { label: string; shortLabel: string }> = {
  private: { label: "仅自己可见", shortLabel: "仅自己" },
  class: { label: "同班协作者共享", shortLabel: "班级共享" },
  school: { label: "校内教研组共享", shortLabel: "校内教研" },
};

const CustomTextbookWizardDialog = lazy(() =>
  import("@/features/shared/CustomTextbookWizardDialog").then((m) => ({
    default: m.CustomTextbookWizardDialog,
  })),
);

const CoursewareImportDialog = lazy(() =>
  import("./CoursewareImportDialog").then((m) => ({
    default: m.CoursewareImportDialog,
  })),
);

const PrintableWorksheetDialog = lazy(() =>
  import("@/features/shared/PrintableWorksheetDialog").then((m) => ({
    default: m.PrintableWorksheetDialog,
  })),
);

const TeacherLessonPacingPanel = lazy(() =>
  import("./TeacherLessonPacingPanel").then((m) => ({
    default: m.TeacherLessonPacingPanel,
  })),
);

function LessonPrepLazyFallback({ label }: { label: string }) {
  return (
    <div
      className="flex min-h-20 items-center justify-center gap-2 rounded-sm border border-dashed border-line-soft bg-paper-shade/40 px-4 py-3 text-xs text-ink-muted"
      data-testid="lesson-prep-lazy-fallback"
      role="status"
      aria-live="polite"
    >
      <Loader2 className="size-4 shrink-0 animate-spin text-ink-you motion-reduce:animate-none" />
      <span>{label}</span>
    </div>
  );
}

const PACING_STATUS_META: Record<LessonPlanPacingStatus, string> = {
  planned: "未开始",
  ready: "已备课",
  taught: "已授课",
};

interface LessonReferencePaneProps {
  referencePaneMode: "insights" | "plans" | "textbook";
  onSwitchReferencePane: (mode: "insights" | "plans" | "textbook") => void;
  activeClassName: string;
  weakPoints: NonNullable<ClassMistakesAnalyticsResponse["knowledgeGroups"]>;
  onOpenClassWorksheet: () => void;
  availableTextbooks: TextbookSummary[];
  boundTextbookIds: ReadonlySet<string>;
  selectedTextbookId: string;
  onSelectTextbookId: (id: string) => void;
  onOpenTextbookReader: (textbookId?: string) => void;
  plans: LessonPlanItem[];
  sharedPlans: LessonPlanItem[];
  loadingSharedPlans: boolean;
  libraryScope: LessonPlanScope;
  onChangeLibraryScope: (scope: LessonPlanScope) => void;
  currentUserId?: string;
  exportingCardKey: string | null;
  cloningPlanId: string | null;
  onCreateBlankPlan: () => void;
  onSelectLessonPlan: (plan: LessonPlanItem) => void;
  onDeletePlan: (planId: string) => void;
  onExportWordPlan: (plan: LessonPlanItem) => void;
  onExportPptPlan: (plan: LessonPlanItem) => void;
  onClonePlan: (plan: LessonPlanItem) => void;
  onOpenCustomWizard: () => void;
  activeTextbook: TextbookSummary | null;
  activeTextbookBindingsCount: number;
  loadingChapters: boolean;
  flatChapters: TextbookChapterNode[];
  activeChapter: TextbookChapterNode | null;
  onSelectChapterId: (id: string) => void;
  onOpenPacingFromTextbook: () => void;
  onExcerptChapterToLesson: () => void;
  loadingChapterChunks: boolean;
  chapterChunks: DocumentChunkItem[];
}

export const LessonReferencePane = memo(function LessonReferencePane({
  referencePaneMode,
  onSwitchReferencePane,
  activeClassName,
  weakPoints,
  onOpenClassWorksheet,
  availableTextbooks,
  boundTextbookIds,
  selectedTextbookId,
  onSelectTextbookId,
  onOpenTextbookReader,
  plans,
  sharedPlans,
  loadingSharedPlans,
  libraryScope,
  onChangeLibraryScope,
  currentUserId,
  exportingCardKey,
  cloningPlanId,
  onCreateBlankPlan,
  onSelectLessonPlan,
  onDeletePlan,
  onExportWordPlan,
  onExportPptPlan,
  onClonePlan,
  onOpenCustomWizard,
  activeTextbook,
  activeTextbookBindingsCount,
  loadingChapters,
  flatChapters,
  activeChapter,
  onSelectChapterId,
  onOpenPacingFromTextbook,
  onExcerptChapterToLesson,
  loadingChapterChunks,
  chapterChunks,
}: LessonReferencePaneProps) {
  const visiblePlans = libraryScope === "mine" ? plans : sharedPlans;
  const [pdfPreviewOpen, setPdfPreviewOpen] = useState(false);
  const [showAllCatalogTextbooks, setShowAllCatalogTextbooks] = useState(false);

  const { primaryTextbooks, otherTextbooks } = useMemo(
    () =>
      partitionReaderTextbooks({
        availableTextbooks,
        boundTextbookIds,
        activeTextbookId: activeTextbook?.id ?? selectedTextbookId,
      }),
    [activeTextbook?.id, availableTextbooks, boundTextbookIds, selectedTextbookId],
  );

  return (
    <>
      {/* 同屏参考模式切换条（零输入纯按钮切换，桌面端 7:5 并排，窄屏自动全宽堆叠） */}
      <div
        className="flex flex-wrap items-center gap-1 rounded-sm border border-line-soft bg-paper-shade/40 p-1"
        data-testid="lesson-reference-mode-switcher"
      >
        <Button
          type="button"
          size="sm"
          variant={referencePaneMode === "insights" ? "secondary" : "ghost"}
          className="flex-1 text-xs"
          data-testid="lesson-reference-tab-insights"
          onClick={() => onSwitchReferencePane("insights")}
        >
          <Sparkles className="size-3.5" />
          <span>学情依据</span>
        </Button>
        <Button
          type="button"
          size="sm"
          variant={referencePaneMode === "plans" ? "secondary" : "ghost"}
          className="flex-1 text-xs"
          data-testid="lesson-drawer-tab-plans"
          onClick={() => onSwitchReferencePane("plans")}
        >
          <FolderOpen className="size-3.5" />
          <span>历史教案库 ({plans.length})</span>
        </Button>
        <Button
          type="button"
          size="sm"
          variant={referencePaneMode === "textbook" ? "secondary" : "ghost"}
          className="flex-1 text-xs"
          data-testid="lesson-drawer-tab-textbook"
          onClick={() => onSwitchReferencePane("textbook")}
        >
          <BookOpen className="size-3.5" />
          <span>教材章节阅读</span>
        </Button>
      </div>

      {referencePaneMode === "insights" ? (
        <>
          <StickyNote color="yellow" seed="lesson-weakpoint-sticky" tilt={-1} className="w-full max-w-none">
            <StickyNoteTitle className="flex items-center justify-between text-base font-bold">
              <span>班级学情与高频错题依据</span>
              <Badge disableInk variant="outline">{activeClassName}</Badge>
            </StickyNoteTitle>
            <StickyNoteContent className="mt-2 space-y-2.5 text-sm">
              {weakPoints.length > 0 ? (
                weakPoints.slice(0, 4).map((wp) => (
                  <div
                    key={wp.knowledgePoint}
                    className="flex items-center justify-between gap-2 border-b border-line-soft/60 pb-1.5"
                  >
                    <span className="font-medium text-ink">{wp.knowledgePoint}</span>
                    <Badge disableInk variant="secondary" className="tabular-nums">
                      错题 {wp.mistakeCount} 次
                    </Badge>
                  </div>
                ))
              ) : (
                <div className="space-y-1.5 text-xs leading-relaxed text-ink-soft">
                  <p>• 顶点式配方符号易错（建议板书对比正负号）</p>
                  <p>• 对称轴与闭区间最值讨论（进阶层重点演练）</p>
                  <p>• 抛物线平移口诀混淆（课前 3 分钟小测核验）</p>
                </div>
              )}
            </StickyNoteContent>
            <StickyNoteFooter className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
              <span>备课时自动将薄弱点注入教学重难点</span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid="lesson-print-class-worksheet-btn"
                onClick={onOpenClassWorksheet}
              >
                <Printer className="size-3.5" />
                <span>打印全班讲评卷</span>
              </Button>
            </StickyNoteFooter>
          </StickyNote>

          <Paper
            stock="index-card"
            rules="none"
            seed="lesson-textbook-ref"
            data-testid="lesson-textbook-ref-card"
            className="space-y-3 p-4"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 font-hand text-sm font-bold text-ink">
                <BookOpen className="size-4 text-ink-you" />
                关联教材参考 ({availableTextbooks.length})
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid="lesson-open-textbook-reader-btn"
                onClick={() => onOpenTextbookReader()}
              >
                <ListTree className="size-3.5" />
                <span>阅读章节正文</span>
              </Button>
            </div>
            {availableTextbooks.length > 0 ? (
              <ScrollCueContainer
                direction="vertical"
                className="overflow-hidden"
                viewportClassName="max-h-52 overscroll-contain pr-1"
                data-testid="lesson-textbook-ref-list"
              >
                <div className="space-y-2">
                  {availableTextbooks.map((tb) => {
                    const chosen = selectedTextbookId === tb.id;
                    return (
                      <div
                        key={tb.id}
                        className="flex items-center justify-between gap-2 rounded-sm border border-line-soft px-3 py-2 text-xs hover:bg-paper-shade/60"
                      >
                        <Button
                          disableInk
                          type="button"
                          variant="ghost"
                          onClick={() => onSelectTextbookId(chosen ? "" : tb.id)}
                          className="h-auto min-w-0 flex-1 flex-col items-start justify-start p-0 text-left font-sans text-xs font-normal hover:bg-transparent"
                        >
                          <span className="block w-full truncate font-medium text-ink">{tb.titleZh}</span>
                          {tb.publisher ? (
                            <span className="block w-full truncate text-ink-muted">{tb.publisher}</span>
                          ) : null}
                        </Button>
                        <div className="flex shrink-0 items-center gap-1">
                          {chosen ? <Badge disableInk variant="secondary">已关联</Badge> : null}
                          <Button
                            disableInk
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="h-7 px-2 text-xs"
                            onClick={() => onOpenTextbookReader(tb.id)}
                          >
                            阅读
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </ScrollCueContainer>
            ) : (
              <p className="text-xs text-ink-muted">
                当前工作台暂无已绑定的电子教材，可随时自由备课或导出 Markdown 教案。
              </p>
            )}
          </Paper>
        </>
      ) : referencePaneMode === "plans" ? (
        <Paper
          stock="paper"
          seed="lesson-reference-plans-pane"
          className="flex flex-col gap-3 p-4 lg:sticky lg:top-4 lg:max-h-[calc(100vh-8rem)]"
        >
          <div className="flex items-center justify-between gap-2">
            <div>
              <p className="font-hand text-base font-bold text-ink">历史教案库（只读对照）</p>
              <p className="text-xs text-ink-muted">
                点击任意教案载入左侧编辑器，或克隆教研共享教案，无需遮挡主画布。
              </p>
            </div>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-xs text-ink-muted"
              data-testid="lesson-reference-collapse-btn"
              onClick={() => onSwitchReferencePane("insights")}
            >
              <X className="size-3.5" />
              <span>收起</span>
            </Button>
          </div>

          {/* 教案库范围切换：我的教案 / 班级共享 / 校内教研库 */}
          <div
            className="flex items-center gap-1 rounded-sm border border-line-soft bg-paper-shade/40 p-1"
            data-testid="lesson-library-scope-switcher"
          >
            <Button
              type="button"
              size="sm"
              variant={libraryScope === "mine" ? "secondary" : "ghost"}
              className="flex-1 text-xs"
              data-testid="lesson-scope-mine-btn"
              onClick={() => onChangeLibraryScope("mine")}
            >
              <Lock className="size-3.5" />
              <span>我的教案 ({plans.length})</span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant={libraryScope === "class" ? "secondary" : "ghost"}
              className="flex-1 text-xs"
              data-testid="lesson-scope-class-btn"
              onClick={() => onChangeLibraryScope("class")}
            >
              <Users className="size-3.5" />
              <span>班级共享</span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant={libraryScope === "school" ? "secondary" : "ghost"}
              className="flex-1 text-xs"
              data-testid="lesson-scope-school-btn"
              onClick={() => onChangeLibraryScope("school")}
            >
              <Globe className="size-3.5" />
              <span>校内教研库</span>
            </Button>
          </div>

          {libraryScope === "mine" ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="w-full"
              onClick={onCreateBlankPlan}
            >
              <FileText className="size-4" />
              <span>新建空白活页教案</span>
            </Button>
          ) : null}

          <ScrollCueContainer
            direction="vertical"
            className="min-h-0 flex-1"
            viewportClassName="max-h-[62vh] pr-1 pb-2"
          >
            {libraryScope !== "mine" && loadingSharedPlans ? (
              <p className="py-6 text-center text-xs text-ink-muted">
                正在加载共享教研教案...
              </p>
            ) : visiblePlans.length === 0 ? (
              <Empty seed={`lesson-plans-empty-${libraryScope}`}>
                <EmptyHeader>
                  <EmptyMedia doodle="pencil" size={56} />
                  <EmptyTitle>
                    {libraryScope === "mine"
                      ? "教案库暂无历史记录"
                      : libraryScope === "class"
                        ? "当前班级暂无共享教案"
                        : "校内教研库暂无公开教案"}
                  </EmptyTitle>
                  <EmptyDescription>
                    {libraryScope === "mine"
                      ? "保存当前活页后，教案会自动归档至此。"
                      : "教师将教案可见范围设为「同班协作者共享」或「校内教研组共享」后，将展示在此供一键克隆复用。"}
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <div className="space-y-2.5">
                {visiblePlans.map((p) => {
                  const vis = p.visibility ?? "private";
                  const isOwn = !currentUserId || !p.teacherUserId || p.teacherUserId === currentUserId;
                  return (
                    <Paper
                      key={p.id}
                      disableInk
                      stock="slip"
                      edge="cut"
                      tilt={false}
                      seed={`lp-item-${p.id}`}
                      className="space-y-2.5 p-3.5"
                      data-testid={`lesson-plan-card-${p.id}`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <Button
                          disableInk
                          type="button"
                          variant="ghost"
                          className="h-auto min-w-0 flex-1 flex-col items-start justify-start p-0 text-left font-normal whitespace-normal hover:bg-transparent"
                          onClick={() => onSelectLessonPlan(p)}
                        >
                          <p className="w-full truncate font-hand text-sm font-bold text-ink">{p.topic}</p>
                          <p className="mt-0.5 text-xs text-ink-muted">
                            {p.subject} · {p.durationMinutes} 分钟 · 更新于 {formatShortMonthDayTime(p.updatedAt)}
                          </p>
                        </Button>
                        {isOwn && libraryScope === "mine" ? (
                          <Button
                            disableInk
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="text-red"
                            aria-label="删除教案"
                            onClick={() => onDeletePlan(p.id)}
                          >
                            <Trash2 className="size-3.5" />
                          </Button>
                        ) : null}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge disableInk variant="outline" className="text-xs">
                          {VISIBILITY_META[vis].shortLabel}
                        </Badge>
                        {p.teacherName && libraryScope !== "mine" ? (
                          <Badge disableInk variant="secondary" className="text-xs">
                            作者：{p.teacherName}
                          </Badge>
                        ) : null}
                        {p.sourcePlanId ? (
                          <Badge disableInk variant="secondary" className="text-xs">
                            克隆副本
                          </Badge>
                        ) : null}
                        {p.pacingStatus ? (
                          <Badge disableInk variant="outline" className="text-xs">
                            {PACING_STATUS_META[p.pacingStatus]}
                            {p.scheduledDate ? ` · ${p.scheduledDate}` : ""}
                          </Badge>
                        ) : null}
                      </div>

                      <div className="flex flex-wrap items-center justify-end gap-1.5 border-t border-line-soft/60 pt-2">
                        <Button
                          disableInk
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-7 px-2 text-xs"
                          disabled={exportingCardKey === `${p.id}:docx`}
                          data-testid={`lesson-card-export-word-${p.id}`}
                          onClick={() => onExportWordPlan(p)}
                        >
                          <FileText className="size-3.5" />
                          <span>{exportingCardKey === `${p.id}:docx` ? "生成中..." : "Word"}</span>
                        </Button>
                        <Button
                          disableInk
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-7 px-2 text-xs"
                          disabled={exportingCardKey === `${p.id}:pptx`}
                          data-testid={`lesson-card-export-ppt-${p.id}`}
                          onClick={() => onExportPptPlan(p)}
                        >
                          <Presentation className="size-3.5" />
                          <span>{exportingCardKey === `${p.id}:pptx` ? "生成中..." : "PPT"}</span>
                        </Button>
                        {libraryScope !== "mine" || !isOwn ? (
                          <Button
                            disableInk
                            type="button"
                            size="sm"
                            variant="secondary"
                            className="h-7 px-2.5 text-xs"
                            disabled={cloningPlanId === p.id}
                            data-testid={`lesson-card-clone-${p.id}`}
                            onClick={() => onClonePlan(p)}
                          >
                            <Copy className="size-3.5" />
                            <span>{cloningPlanId === p.id ? "克隆中..." : "克隆到我的教案"}</span>
                          </Button>
                        ) : null}
                      </div>
                    </Paper>
                  );
                })}
              </div>
            )}
          </ScrollCueContainer>
        </Paper>
      ) : (
        <Paper
          stock="paper"
          seed="lesson-reference-textbook-pane"
          data-testid="lesson-textbook-reader-panel"
          className="flex flex-col gap-3 p-4 lg:sticky lg:top-4 lg:max-h-[calc(100vh-8rem)]"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="font-hand text-base font-bold text-ink">教材章节阅读（同屏对照）</p>
              <p className="text-xs text-ink-muted">
                共 {availableTextbooks.length} 本可用教材 · 边读边摘录，左侧教案保持实时可编辑
              </p>
            </div>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 shrink-0 px-2 text-xs text-ink-muted"
              data-testid="lesson-reference-collapse-btn"
              onClick={() => onSwitchReferencePane("insights")}
            >
              <X className="size-3.5" />
              <span>收起</span>
            </Button>
          </div>

          <ScrollCueContainer
            direction="vertical"
            className="min-h-0 flex-1"
            viewportClassName="max-h-[66vh] space-y-4 pr-1 pb-2"
          >
            {availableTextbooks.length === 0 ? (
              <Empty seed="lesson-textbooks-empty">
                <EmptyHeader>
                  <EmptyMedia doodle="book" size={56} />
                  <EmptyTitle>暂无可阅读的电子教材</EmptyTitle>
                  <EmptyDescription>
                    可通过顶部工具栏「上传校本 PDF」或「教材班级绑定」配置电子教材后，在此同屏对照章节目录与正文。
                  </EmptyDescription>
                </EmptyHeader>
                <Button
                  type="button"
                  size="sm"
                  data-testid="lesson-textbook-empty-upload-btn"
                  onClick={onOpenCustomWizard}
                >
                  <BookPlus className="size-4" />
                  <span>上传校本 PDF 新建教材</span>
                </Button>
              </Empty>
            ) : (
              <>
                {/* 紧凑教材切换条：默认仅展示当前班级已绑定教材，其余全校教材折叠收纳（零输入控件，严格遵守侧边栏零输入规则） */}
                <div className="space-y-2" data-testid="lesson-textbook-switcher">
                  <div className="flex items-center justify-between gap-2 text-xs text-ink-muted">
                    <span className="font-medium text-ink">
                      切换参考教材（已绑定 {primaryTextbooks.length} 本）
                    </span>
                    {activeTextbook ? (
                      <Badge disableInk variant="secondary" className="text-xs">
                        已绑定 {activeTextbookBindingsCount} 个班
                      </Badge>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap gap-1.5" data-testid="lesson-textbook-primary-list">
                    {primaryTextbooks.map((tb) => {
                      const isSelected = activeTextbook?.id === tb.id;
                      return (
                        <Button
                          disableInk
                          key={tb.id}
                          type="button"
                          size="sm"
                          variant={isSelected ? "secondary" : "outline"}
                          data-testid={`lesson-textbook-option-${tb.id}`}
                          className="h-auto max-w-full justify-start px-2.5 py-1.5 text-left text-xs"
                          onClick={() => onSelectTextbookId(tb.id)}
                        >
                          <BookOpen className="size-3.5 shrink-0" />
                          <span className="truncate">
                            {tb.titleZh}
                            {tb.isCustom ? "（校本）" : ""}
                          </span>
                        </Button>
                      );
                    })}
                  </div>
                  {otherTextbooks.length > 0 ? (
                    <div className="space-y-1.5">
                      <Button
                        disableInk
                        type="button"
                        size="sm"
                        variant="ghost"
                        data-testid="lesson-textbook-toggle-all-btn"
                        aria-expanded={showAllCatalogTextbooks}
                        onClick={() => setShowAllCatalogTextbooks((prev) => !prev)}
                        className="h-7 px-2 text-xs text-ink-muted hover:text-ink"
                      >
                        {showAllCatalogTextbooks ? (
                          <ChevronUp className="size-3.5" />
                        ) : (
                          <ChevronDown className="size-3.5" />
                        )}
                        <span>
                          {showAllCatalogTextbooks
                            ? `收起其余 ${otherTextbooks.length} 本教材`
                            : `展开全部可用教材（共 ${availableTextbooks.length} 本）`}
                        </span>
                      </Button>
                      {showAllCatalogTextbooks ? (
                        <ScrollCueContainer
                          direction="vertical"
                          className="overflow-hidden rounded-sm border border-line-soft bg-paper-shade/25"
                          viewportClassName="max-h-44 overscroll-contain p-2"
                          data-testid="lesson-textbook-other-list"
                        >
                          <div className="flex flex-wrap gap-1.5">
                            {otherTextbooks.map((tb) => {
                              const isSelected = activeTextbook?.id === tb.id;
                              return (
                                <Button
                                  disableInk
                                  key={tb.id}
                                  type="button"
                                  size="sm"
                                  variant={isSelected ? "secondary" : "outline"}
                                  data-testid={`lesson-textbook-option-${tb.id}`}
                                  className="h-auto max-w-full justify-start px-2.5 py-1.5 text-left text-xs"
                                  onClick={() => {
                                    onSelectTextbookId(tb.id);
                                    setShowAllCatalogTextbooks(false);
                                  }}
                                >
                                  <BookOpen className="size-3.5 shrink-0" />
                                  <span className="truncate">
                                    {tb.titleZh}
                                    {tb.isCustom ? "（校本）" : ""}
                                  </span>
                                </Button>
                              );
                            })}
                          </div>
                        </ScrollCueContainer>
                      ) : null}
                    </div>
                  ) : null}
                </div>

                {loadingChapters ? (
                  <p className="py-6 text-center text-xs text-ink-muted">正在加载教材章节目录...</p>
                ) : flatChapters.length === 0 ? (
                  <Paper
                    disableInk
                    stock="slip"
                    edge="cut"
                    tilt={false}
                    seed="lesson-tb-no-chapters"
                    className="p-4 text-xs text-ink-muted"
                  >
                    该教材暂未配置结构化章节目录。
                  </Paper>
                ) : (
                  <div className="space-y-4">
                    {/* 章节目录 */}
                    <div className="space-y-1.5">
                      <p className="font-hand text-xs font-bold text-ink">
                        章节目录（共 {flatChapters.length} 节）
                      </p>
                      <ScrollCueContainer
                        direction="vertical"
                        className="overflow-hidden rounded-sm border border-line-soft"
                        viewportClassName="max-h-44 overscroll-contain p-2"
                      >
                        <div className="space-y-1">
                          {flatChapters.map((ch) => {
                            const isCurrent = ch.id === activeChapter?.id;
                            return (
                              <Button
                                disableInk
                                key={ch.id}
                                type="button"
                                variant="ghost"
                                data-testid={`lesson-textbook-chapter-${ch.id}`}
                                onClick={() => onSelectChapterId(ch.id)}
                                className={`h-auto w-full items-center justify-between gap-2 rounded-sm px-2.5 py-1.5 text-left font-sans text-xs ${
                                  ch.nodeType === "section" ? "pl-5 font-normal" : "font-bold"
                                } ${
                                  isCurrent
                                    ? "bg-paper-shade text-ink hover:bg-paper-shade"
                                    : "text-ink-soft hover:bg-paper-shade/60"
                                }`}
                              >
                                <span className="truncate">
                                  {ch.code ? `${ch.code} ` : ""}
                                  {ch.titleZh}
                                </span>
                                {ch.startPage ? (
                                  <span className="shrink-0 font-mono text-xs text-ink-muted">
                                    P{ch.startPage}
                                    {ch.endPage && ch.endPage !== ch.startPage ? `-${ch.endPage}` : ""}
                                  </span>
                                ) : null}
                              </Button>
                            );
                          })}
                        </div>
                      </ScrollCueContainer>
                    </div>

                    {/* 当前章节正文与知识点阅读区 */}
                    {activeChapter ? (
                      <Paper
                        stock="paper"
                        rules="none"
                        seed={`lesson-tb-ch-${activeChapter.id}`}
                        data-testid="lesson-textbook-chapter-body"
                        className="space-y-3 p-4"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <h4 className="font-hand text-base font-bold text-ink">
                              {activeChapter.code ? `${activeChapter.code} ` : ""}
                              {activeChapter.titleZh}
                            </h4>
                            {activeChapter.curriculumStandard ? (
                              <p className="mt-0.5 text-xs text-ink-muted">
                                课标要求：{activeChapter.curriculumStandard}
                              </p>
                            ) : null}
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            {activeTextbook && hasTextbookPdf(activeTextbook) ? (
                              <Button
                                disableInk
                                type="button"
                                size="sm"
                                variant="outline"
                                data-testid="lesson-textbook-open-pdf-btn"
                                onClick={() => setPdfPreviewOpen(true)}
                              >
                                <FileText className="size-3.5" />
                                <span>原版 PDF</span>
                              </Button>
                            ) : null}
                            <Button
                              disableInk
                              type="button"
                              size="sm"
                              variant="ghost"
                              data-testid="lesson-textbook-open-pacing-btn"
                              onClick={onOpenPacingFromTextbook}
                            >
                              <Calendar className="size-3.5" />
                              <span>教学进度表</span>
                            </Button>
                            <Button
                              disableInk
                              type="button"
                              size="sm"
                              variant="outline"
                              data-testid="lesson-excerpt-chapter-btn"
                              onClick={onExcerptChapterToLesson}
                            >
                              <Plus className="size-3.5" />
                              <span>摘录到当前教案</span>
                            </Button>
                          </div>
                        </div>

                        {activeChapter.keyPoints?.length ? (
                          <div className="flex flex-wrap gap-1.5">
                            {activeChapter.keyPoints.map((kp) => (
                              <Badge disableInk key={kp} variant="secondary" className="text-xs">
                                {kp}
                              </Badge>
                            ))}
                          </div>
                        ) : null}

                        {activeChapter.learningObjectives ? (
                          <div className="rounded-sm border border-line-soft bg-paper-shade/40 p-3 text-xs leading-relaxed text-ink">
                            <p className="mb-1 font-bold text-ink">学习目标</p>
                            <p className="whitespace-pre-wrap">{activeChapter.learningObjectives}</p>
                          </div>
                        ) : null}

                        <Separator />

                        <div className="space-y-2">
                          <p className="font-hand text-xs font-bold text-ink-muted">章节正文内容</p>
                          {!hasTextbookPdf(activeTextbook) ? (
                            <p
                              className="text-xs leading-relaxed text-ink-muted"
                              data-testid="lesson-textbook-no-pdf-hint"
                            >
                              该教材暂未配置电子书 PDF，当前仅展示结构化章节大纲、学习目标与核心知识点，可直接点击上方按钮摘录到教案。
                            </p>
                          ) : loadingChapterChunks ? (
                            <p className="py-4 text-center text-xs text-ink-muted">
                              正在加载教材章节正文...
                            </p>
                          ) : chapterChunks.length > 0 ? (
                            <ScrollCueContainer
                              direction="vertical"
                              className="overflow-hidden"
                              viewportClassName="max-h-72 overscroll-contain pr-2"
                            >
                              <div className="space-y-3 text-sm leading-7 text-ink">
                                {chapterChunks.map((chunk) => (
                                  <div
                                    key={chunk.id}
                                    className="rounded-sm border border-line-soft/70 bg-paper p-3"
                                  >
                                    {chunk.pageNumber ? (
                                      <p className="mb-1 font-mono text-xs text-ink-muted">
                                        第 {chunk.pageNumber} 页
                                        {chunk.heading ? ` · ${chunk.heading}` : ""}
                                      </p>
                                    ) : null}
                                    <p className="whitespace-pre-wrap">{chunk.content}</p>
                                  </div>
                                ))}
                              </div>
                            </ScrollCueContainer>
                          ) : (
                            <p className="text-xs leading-relaxed text-ink-muted">
                              本章节暂未解析出电子书正文段落，可参考上方学习目标与核心知识点进行备课摘录。
                            </p>
                          )}
                        </div>
                      </Paper>
                    ) : null}
                  </div>
                )}
              </>
            )}
          </ScrollCueContainer>
        </Paper>
      )}

      <InAppDocumentPreviewDialog
        open={pdfPreviewOpen && Boolean(activeTextbook && hasTextbookPdf(activeTextbook))}
        onOpenChange={setPdfPreviewOpen}
        url={
          activeTextbook
            ? activeTextbook.pdfUrl?.trim() ||
              `/api/textbooks/${encodeURIComponent(activeTextbook.id)}/pdf`
            : null
        }
        title={activeTextbook?.titleZh || "电子教材 PDF"}
        filename={
          activeTextbook?.pdfFilename ||
          (activeTextbook ? `${activeTextbook.titleZh}.pdf` : "textbook.pdf")
        }
        mimeType="application/pdf"
        initialPage={activeChapter?.startPage ?? 1}
        testId="teacher-lesson-textbook-pdf-preview-dialog"
      />
    </>
  );
});

export function TeacherLessonPrepView({
  classes,
  selectedClassId,
  currentUserId,
  onNavigateTab,
  onCreateAssignmentFromPlan,
  onRefreshWorkspace,
  onOpenRecycleBin,
  pendingRemediationContext,
  onClearPendingRemediationContext,
  initialLibraryTab,
  onClearInitialLibraryTab,
  initialAction,
  onClearInitialAction,
  pendingAgentPrefill,
  onClearPendingPrefill,
  pendingEntityFocus,
  onClearEntityFocus,
}: TeacherLessonPrepViewProps) {
  const { guardWrite } = useRoleSandboxWriteGuard("教师");
  const activeClass = useMemo(
    () => classes.find((c) => c.id === selectedClassId) ?? classes[0] ?? null,
    [classes, selectedClassId],
  );

  const [plans, setPlans] = useState<LessonPlanItem[]>([]);
  const [activePlanId, setActivePlanId] = useState<string | null>(null);
  const activePlanIdRef = useRef<string | null>(null);
  const skipAutoSelectFirstPlanRef = useRef(false);
  const { locale } = useI18n();
  const topicInputRef = useRef<HTMLInputElement | null>(null);
  const loadSeqRef = useRef(0);
  const prevClassIdRef = useRef<string | undefined>(activeClass?.id);
  const [textbooks, setTextbooks] = useState<WorkbenchTextbookItem[]>([]);
  const [catalogTextbooks, setCatalogTextbooks] = useState<TextbookSummary[]>([]);
  const [mistakes, setMistakes] = useState<ClassMistakesAnalyticsResponse | null>(null);
  const [classWorksheetOpen, setClassWorksheetOpen] = useState(false);
  const classWorksheetMounted = useLazyOverlayMount(classWorksheetOpen);

  const classWorksheetItems = useMemo<PrintWorksheetItemSnapshot[]>(
    () =>
      (mistakes?.frequentMistakes ?? []).map((fm) => ({
        id: fm.id,
        subject: fm.subject || activeClass?.subject || "综合",
        knowledgePoint: fm.knowledgePoint,
        questionText: fm.questionText,
        correctAnswer: fm.correctAnswer || "",
        errorReasons: fm.errorReasons ?? [],
        difficulty: fm.difficulty,
        studentRatio: fm.studentRatio,
        mistakeCount: fm.mistakeCount,
      })),
    [mistakes?.frequentMistakes, activeClass?.subject],
  );

  const setActivePlanIdSync = useCallback((nextId: string | null) => {
    activePlanIdRef.current = nextId;
    setActivePlanId(nextId);
  }, []);

  // Canvas fields
  const [topic, setTopic] = useState("二次函数的图像与性质（第一课时）");
  const [subject, setSubject] = useState(activeClass?.subject || "数学");
  const [duration, setDuration] = useState("45");
  const [objectivesText, setObjectivesText] = useState(
    "1. 理解二次函数 y=ax²+bx+c 的对称轴与顶点坐标公式\n2. 能通过配方法将一般式化为顶点式并画出草图\n3. 结合高频错题辨析开口方向与增减性",
  );
  const [keyPointsText, setKeyPointsText] = useState("顶点式配方法、对称轴与最值判定、图像平移规律");
  const [tierTab, setTierTab] = useState<TierKey>("general");
  const [tierContent, setTierContent] = useState<Record<TierKey, string>>({
    general:
      "【导入 5min】通过投篮抛物线轨迹引出二次函数图像特征。\n【新授 20min】从 y=ax² 到 y=a(x-h)²+k，板书配方法核心三步。\n【例题精讲 12min】结合本班高频错题，示范符号陷阱排查。\n【课堂小结与布置分层作业 8min】学生口述顶点公式，完成活页小测。",
    foundation:
      "• 提供配方法填空脚手架卡片，先练系数 a=1 的标准题型\n• 列表描点画 y=(x-1)²-2，直观标出顶点与对称轴",
    advanced:
      "• 讨论含参数 m 的二次函数在给定闭区间 [0, 3] 上的最值分类讨论\n• 完成 2 道图像与系数 a,b,c 符号综合判断题",
    challenge:
      "• 探究抛物线与一次函数交点围成的三角形面积最值问题\n• 尝试用数形结合思想构造生活应用建模题",
  });
  const [selectedTextbookId, setSelectedTextbookId] = useState<string>("");
  const [visibility, setVisibility] = useState<LessonPlanVisibility>("private");
  const [scheduledDate, setScheduledDate] = useState<string>("");
  const [pacingWeek, setPacingWeek] = useState<string>("");
  const [pacingStatus, setPacingStatus] = useState<LessonPlanPacingStatus>("planned");
  const [workspaceView, setWorkspaceView] = useState<"editor" | "pacing">("editor");
  const [libraryScope, setLibraryScope] = useState<LessonPlanScope>("mine");
  const [sharedPlans, setSharedPlans] = useState<LessonPlanItem[]>([]);
  const [loadingSharedPlans, setLoadingSharedPlans] = useState(false);
  const [viewingSharedPlan, setViewingSharedPlan] = useState<LessonPlanItem | null>(null);
  const [cloningPlanId, setCloningPlanId] = useState<string | null>(null);
  const [exportingFormat, setExportingFormat] = useState<"docx" | "pptx" | null>(null);
  const [exportingCardKey, setExportingCardKey] = useState<string | null>(null);
  const [metaOpen, setMetaOpen] = useState(() =>
    typeof window === "undefined"
      ? true
      : !window.matchMedia?.("(max-width: 639px)")?.matches,
  );
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [libraryTab, setLibraryTab] = useState<"plans" | "textbook">("plans");
  const [customWizardOpen, setCustomWizardOpen] = useState(false);
  const customWizardMounted = useLazyOverlayMount(customWizardOpen);
  const [coursewareImportOpen, setCoursewareImportOpen] = useState(false);
  const coursewareImportMounted = useLazyOverlayMount(coursewareImportOpen);
  const [pendingCoursewareImport, setPendingCoursewareImport] = useState<
    import("./CoursewareImportDialog").CoursewareImportCompletedPayload | null
  >(null);
  const [textbookBindings, setTextbookBindings] = useState<ClassTextbookBindingItem[]>([]);
  const [loadingBindings, setLoadingBindings] = useState(false);
  const [bindingBusyClassId, setBindingBusyClassId] = useState<string | null>(null);
  const [bindingsPanelOpen, setBindingsPanelOpen] = useState(false);

  // Embedded textbook chapter reader state
  const [chapters, setChapters] = useState<TextbookChapterNode[]>([]);
  const [loadingChapters, setLoadingChapters] = useState(false);
  const [selectedChapterId, setSelectedChapterId] = useState<string>("");
  const [chapterChunks, setChapterChunks] = useState<DocumentChunkItem[]>([]);
  const [loadingChapterChunks, setLoadingChapterChunks] = useState(false);
  const [focusedTextbookPage, setFocusedTextbookPage] = useState<number | null>(null);
  const pendingTextbookFocusRef = useRef<{
    textbookId?: string;
    chapterId?: string;
    pageNumber?: number;
  } | null>(null);
  const consumedPrefillNonceRef = useRef<number>(0);
  const consumedFocusNonceRef = useRef<number>(0);
  const chapterDetailCacheRef = useRef<Map<string, TextbookChapterNode[]>>(new Map());
  const textbookDocIdCacheRef = useRef<Map<string, string | null>>(new Map());

  const [saving, setSaving] = useState(false);
  const [generatingAI, setGeneratingAI] = useState(false);
  const [printTimestamp, setPrintTimestamp] = useState("");
  const [isPrintMounted, setIsPrintMounted] = useState(false);
  const [remediationNotes, setRemediationNotes] = useState("");
  const [remediationSourceLabel, setRemediationSourceLabel] = useState("");
  const [pendingOverwriteRemediation, setPendingOverwriteRemediation] =
    useState<RemediationLessonContext | null>(null);
  const hasUserEditedRef = useRef(false);

  const applyRemediationContext = useCallback(
    (ctx: RemediationLessonContext) => {
      setActivePlanIdSync(null);
      if (ctx.topic?.trim()) {
        setTopic(ctx.topic.trim());
      }
      if (ctx.subject?.trim()) {
        setSubject(ctx.subject.trim());
      }
      if (ctx.knowledgePoints && ctx.knowledgePoints.length > 0) {
        setKeyPointsText(ctx.knowledgePoints.join("、"));
      }
      if (ctx.textbookId !== undefined) {
        setSelectedTextbookId(ctx.textbookId || "");
      }
      if (ctx.chapterId !== undefined) {
        setSelectedChapterId(ctx.chapterId || "");
      }
      const formatted = formatRemediationAdditionalContext(ctx, "zh-CN");
      setRemediationNotes(formatted);
      setRemediationSourceLabel(ctx.sourceLabel || ctx.topic || "学情补救上下文");
      hasUserEditedRef.current = false;
      toast.success(`已注入补救备课上下文：《${ctx.topic}》`);
    },
    [setActivePlanIdSync],
  );

  useEffect(() => {
    if (!pendingRemediationContext) return;
    if (hasUserEditedRef.current) {
      setPendingOverwriteRemediation(pendingRemediationContext);
    } else {
      applyRemediationContext(pendingRemediationContext);
    }
    onClearPendingRemediationContext?.();
  }, [applyRemediationContext, onClearPendingRemediationContext, pendingRemediationContext]);

  const handleConvertPlanToAssignment = useCallback(() => {
    const draft = buildLessonPlanToAssignmentDraft({
      activePlanId,
      topic,
      subject,
      textbookId: selectedTextbookId || null,
      chapterId: selectedChapterId || null,
      keyPointsText,
      tierContent,
      targetClassId: activeClass?.id,
    });
    if (onCreateAssignmentFromPlan) {
      onCreateAssignmentFromPlan(draft);
      toast.success("已携带教材章节与分层练习跳转至作业布置草稿");
    } else {
      onNavigateTab?.("assignments");
    }
  }, [
    activeClass?.id,
    activePlanId,
    keyPointsText,
    onCreateAssignmentFromPlan,
    onNavigateTab,
    selectedChapterId,
    selectedTextbookId,
    subject,
    tierContent,
    topic,
  ]);

  const remediationNotesRef = useRef<HTMLTextAreaElement | null>(null);
  const objectivesTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  const lessonPrepAssistantInput = useMemo<TeacherViewAssistantContextInput>(
    () => ({
      view: "lesson-prep",
      activeClass: activeClass
        ? {
            id: activeClass.id,
            className: activeClass.className,
            subject: activeClass.subject,
            studentCount: activeClass.studentCount,
          }
        : null,
      activePlanId,
      topic,
      subject,
      duration,
    }),
    [activeClass, activePlanId, duration, subject, topic],
  );
  useTeacherViewAssistantContext(lessonPrepAssistantInput, LESSON_PREP_CONTEXT_DEBOUNCE_MS);

  const loadData = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    const [plansRes, tbRes, mistakeRes] = await Promise.allSettled([
      listLessonPlans(activeClass?.id),
      fetchWorkbenchTextbooks(),
      activeClass?.id ? fetchClassMistakesAnalyticsApi(activeClass.id, { limit: 6 }) : Promise.resolve(null),
    ]);
    if (seq !== loadSeqRef.current) return;

    if (plansRes.status === "fulfilled") {
      const list = plansRes.value.lessonPlans ?? [];
      setPlans(list);
      if (list.length > 0 && !activePlanIdRef.current && !skipAutoSelectFirstPlanRef.current) {
        const first = list[0];
        setActivePlanIdSync(first.id);
        setTopic(first.topic);
        setSubject(first.subject || activeClass?.subject || "数学");
        setDuration(String(first.durationMinutes || 45));
        setVisibility(first.visibility ?? "private");
        setScheduledDate(first.scheduledDate ?? "");
        setPacingWeek(first.pacingWeek ? String(first.pacingWeek) : "");
        setPacingStatus(first.pacingStatus ?? "planned");
        setViewingSharedPlan(null);
        if (first.objectives?.length) setObjectivesText(first.objectives.join("\n"));
        if (first.keyPoints?.length) setKeyPointsText(first.keyPoints.join("、"));
        setTierContent((prev) => ({
          ...prev,
          general:
            first.notes ||
            (first.teachingFlow ?? [])
              .map((s) => `【${s.phase} ${s.durationMinutes}min】${s.activity}`)
              .join("\n") ||
            prev.general,
          foundation:
            first.layeredPlan?.basic?.teachingFlowNotes ||
            first.differentiatedExercises?.find((e) => e.level === "foundation")?.prompt ||
            prev.foundation,
          advanced:
            first.layeredPlan?.standard?.teachingFlowNotes ||
            first.differentiatedExercises?.find((e) => e.level === "standard")?.prompt ||
            prev.advanced,
          challenge:
            first.layeredPlan?.challenge?.teachingFlowNotes ||
            first.differentiatedExercises?.find((e) => e.level === "challenge")?.prompt ||
            prev.challenge,
        }));
      }
    }
    if (tbRes.status === "fulfilled") {
      setTextbooks(tbRes.value.items ?? []);
    }
    if (mistakeRes.status === "fulfilled") {
      setMistakes(mistakeRes.value);
    }
  }, [activeClass?.id, activeClass?.subject, setActivePlanIdSync]);

  useEffect(() => {
    if (prevClassIdRef.current !== activeClass?.id) {
      prevClassIdRef.current = activeClass?.id;
      skipAutoSelectFirstPlanRef.current = false;
      setActivePlanIdSync(null);
      setMistakes(null);
      setSelectedTextbookId("");
    }
    void loadData();
  }, [activeClass?.id, loadData, setActivePlanIdSync]);

  useEffect(() => {
    return () => {
      loadSeqRef.current += 1;
    };
  }, []);

  // 消费教案预填草稿
  useEffect(() => {
    if (
      !pendingAgentPrefill ||
      pendingAgentPrefill.formKey !== "lesson_plan" ||
      consumedPrefillNonceRef.current === pendingAgentPrefill.nonce
    ) {
      return;
    }
    consumedPrefillNonceRef.current = pendingAgentPrefill.nonce;
    const draft = pendingAgentPrefill.draftParams ?? {};
    setWorkspaceView("editor");
    setMetaOpen(true);
    setActivePlanIdSync(null);
    setViewingSharedPlan(null);
    if (typeof draft.topic === "string" && draft.topic.trim()) {
      setTopic(draft.topic.trim());
    } else if (typeof draft.title === "string" && draft.title.trim()) {
      setTopic(draft.title.trim());
    }
    if (typeof draft.subject === "string" && draft.subject.trim()) {
      setSubject(draft.subject.trim());
    }
    const rawDuration = draft.durationMinutes ?? draft.duration;
    if (typeof rawDuration === "number" && Number.isFinite(rawDuration) && rawDuration > 0) {
      setDuration(String(Math.floor(rawDuration)));
    } else if (typeof rawDuration === "string" && rawDuration.trim()) {
      setDuration(rawDuration.trim());
    }
    if (Array.isArray(draft.objectives)) {
      const lines = draft.objectives
        .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
        .map((item) => item.trim());
      if (lines.length > 0) setObjectivesText(lines.join("\n"));
    } else if (typeof draft.objectives === "string" && draft.objectives.trim()) {
      setObjectivesText(draft.objectives.trim());
    }
    if (Array.isArray(draft.keyPoints)) {
      const pts = draft.keyPoints
        .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
        .map((item) => item.trim());
      if (pts.length > 0) setKeyPointsText(pts.join("、"));
    } else if (typeof draft.keyPoints === "string" && draft.keyPoints.trim()) {
      setKeyPointsText(draft.keyPoints.trim());
    }
    const generalNotes =
      (typeof draft.notes === "string" && draft.notes.trim()) ||
      (typeof draft.content === "string" && draft.content.trim()) ||
      (Array.isArray(draft.teachingFlow)
        ? draft.teachingFlow
            .map((step) => {
              if (!step || typeof step !== "object") return "";
              const s = step as Record<string, unknown>;
              const phase = typeof s.phase === "string" ? s.phase : "课堂环节";
              const mins = typeof s.durationMinutes === "number" ? `${s.durationMinutes}min` : "";
              const act = typeof s.activity === "string" ? s.activity : "";
              return act ? `【${phase}${mins ? ` ${mins}` : ""}】${act}` : "";
            })
            .filter(Boolean)
            .join("\n")
        : "");
    if (generalNotes) {
      setTierContent((prev) => ({ ...prev, general: generalNotes }));
    }
    if (
      draft.visibility === "private" ||
      draft.visibility === "class" ||
      draft.visibility === "school"
    ) {
      setVisibility(draft.visibility);
    }
    if (typeof draft.scheduledDate === "string" && draft.scheduledDate.trim()) {
      setScheduledDate(draft.scheduledDate.trim());
    }
    if (typeof draft.pacingWeek === "number" && Number.isFinite(draft.pacingWeek)) {
      setPacingWeek(String(draft.pacingWeek));
    } else if (typeof draft.pacingWeek === "string" && draft.pacingWeek.trim()) {
      setPacingWeek(draft.pacingWeek.trim());
    }
    if (typeof draft.textbookId === "string" && draft.textbookId.trim()) {
      setSelectedTextbookId(draft.textbookId.trim());
    }
    hasUserEditedRef.current = true;
    onClearPendingPrefill?.(pendingAgentPrefill.nonce);
  }, [onClearPendingPrefill, pendingAgentPrefill, setActivePlanIdSync]);

  // 消费教材/章节/页码深链聚焦
  useEffect(() => {
    if (
      !pendingEntityFocus ||
      consumedFocusNonceRef.current === pendingEntityFocus.nonce
    ) {
      return;
    }
    const hasTextbookTarget = Boolean(
      pendingEntityFocus.textbookId ||
        pendingEntityFocus.chapterId ||
        pendingEntityFocus.pageNumber,
    );
    if (!hasTextbookTarget) {
      if (pendingEntityFocus.subtab === "pacing") {
        consumedFocusNonceRef.current = pendingEntityFocus.nonce;
        setWorkspaceView("pacing");
        onClearEntityFocus?.(pendingEntityFocus.nonce);
      }
      return;
    }
    consumedFocusNonceRef.current = pendingEntityFocus.nonce;
    pendingTextbookFocusRef.current = {
      textbookId: pendingEntityFocus.textbookId,
      chapterId: pendingEntityFocus.chapterId,
      pageNumber: pendingEntityFocus.pageNumber,
    };
    if (pendingEntityFocus.textbookId) {
      setSelectedTextbookId(pendingEntityFocus.textbookId);
    }
    if (pendingEntityFocus.chapterId) {
      setSelectedChapterId(pendingEntityFocus.chapterId);
    }
    if (pendingEntityFocus.pageNumber) {
      setFocusedTextbookPage(pendingEntityFocus.pageNumber);
    }
    setLibraryTab("textbook");
    setLibraryOpen(true);
    onClearEntityFocus?.(pendingEntityFocus.nonce);
  }, [onClearEntityFocus, pendingEntityFocus]);

  useAgentWorkspaceRefresh(["lesson_plans", "mistakes", "textbook_documents"], () => {
    void loadData();
  });

  // 仅当打开教案库且切换至「班级共享」或「校内教研库」时按需加载共享教案
  useEffect(() => {
    if (!libraryOpen || libraryTab !== "plans" || libraryScope === "mine") return;
    const controller = new AbortController();
    setLoadingSharedPlans(true);
    void listLessonPlans(
      libraryScope === "class" ? activeClass?.id : undefined,
      controller.signal,
      libraryScope,
    )
      .then((res) => {
        if (!controller.signal.aborted) {
          setSharedPlans(res.lessonPlans ?? []);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setSharedPlans([]);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoadingSharedPlans(false);
        }
      });
    return () => {
      controller.abort();
    };
  }, [activeClass?.id, libraryOpen, libraryScope, libraryTab]);

  const selectLessonPlan = useCallback(
    (plan: LessonPlanItem) => {
      const isOtherTeacherPlan = Boolean(
        currentUserId && plan.teacherUserId && plan.teacherUserId !== currentUserId,
      );
      setActivePlanIdSync(plan.id);
      setViewingSharedPlan(isOtherTeacherPlan ? plan : null);
      setTopic(plan.topic);
      setSubject(plan.subject || "数学");
      setDuration(String(plan.durationMinutes || 45));
      setVisibility(plan.visibility ?? "private");
      setScheduledDate(plan.scheduledDate ?? "");
      setPacingWeek(plan.pacingWeek ? String(plan.pacingWeek) : "");
      setPacingStatus(plan.pacingStatus ?? "planned");
      setObjectivesText((plan.objectives ?? []).join("\n"));
      setKeyPointsText((plan.keyPoints ?? []).join("、"));
      setTierContent((prev) => ({
        ...prev,
        general:
          plan.notes ||
          (plan.teachingFlow ?? [])
            .map((s) => `【${s.phase} ${s.durationMinutes}min】${s.activity}`)
            .join("\n"),
        foundation:
          plan.layeredPlan?.basic?.teachingFlowNotes ||
          plan.differentiatedExercises?.find((e) => e.level === "foundation")?.prompt ||
          prev.foundation,
        advanced:
          plan.layeredPlan?.standard?.teachingFlowNotes ||
          plan.differentiatedExercises?.find((e) => e.level === "standard")?.prompt ||
          prev.advanced,
        challenge:
          plan.layeredPlan?.challenge?.teachingFlowNotes ||
          plan.differentiatedExercises?.find((e) => e.level === "challenge")?.prompt ||
          prev.challenge,
      }));
      setSelectedTextbookId(plan.textbookId || "");
      setSelectedChapterId(plan.chapterId || "");
      setWorkspaceView("editor");
      hasUserEditedRef.current = false;
      toast.success(
        isOtherTeacherPlan
          ? `已只读预览共享教案《${plan.topic}》，点击「克隆到我的教案」即可二次编辑`
          : `已载入教案《${plan.topic}》`,
      );
    },
    [currentUserId, setActivePlanIdSync],
  );

  const handleClonePlan = useCallback(
    async (plan: LessonPlanItem) => {
      if (!guardWrite("克隆共享教案到我的备课室")) return;
      setCloningPlanId(plan.id);
      try {
        const res = await cloneLessonPlan(plan.id, {
          classId: activeClass?.id ?? null,
        });
        const cloned = res.lessonPlan;
        setPlans((prev) => [cloned, ...prev.filter((item) => item.id !== cloned.id)]);
        setLibraryScope("mine");
        setViewingSharedPlan(null);
        selectLessonPlan(cloned);
        toast.success(`已克隆《${plan.topic}》到我的教案，可自由编辑`);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "克隆教案失败");
      } finally {
        setCloningPlanId(null);
      }
    },
    [activeClass?.id, guardWrite, selectLessonPlan],
  );

  const handleSavePlan = async () => {
    if (!guardWrite("保存活页教案")) return;
    if (viewingSharedPlan) {
      toast.error("他人共享教案为只读预览，请先点击「克隆到我的教案」后再编辑保存");
      return;
    }
    if (!topic.trim()) {
      toast.error("请先填写课题名称");
      return;
    }
    setSaving(true);
    try {
      const parsedWeek = pacingWeek.trim() ? Number(pacingWeek) : null;
      const payload = {
        classId: activeClass?.id ?? null,
        stage: activeClass?.stage ?? ("middle" as const),
        gradeLevel: activeClass?.gradeLevel ?? 9,
        subject: subject.trim() || "数学",
        topic: topic.trim(),
        durationMinutes: Math.max(15, Number(duration) || 45),
        objectives: objectivesText
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean),
        keyPoints: keyPointsText
          .split(/[、,，\n]/)
          .map((s) => s.trim())
          .filter(Boolean),
        difficultPoints: (mistakes?.knowledgeGroups ?? []).slice(0, 3).map((k) => k.knowledgePoint),
        teachingFlow: [
          {
            phase: "主课堂推进",
            durationMinutes: Math.max(15, Number(duration) || 45),
            activity: tierContent.general,
          },
        ],
        differentiatedExercises: [
          { level: "foundation" as const, prompt: tierContent.foundation, hint: "夯实核心概念" },
          { level: "standard" as const, prompt: tierContent.advanced, hint: "完成变式迁移" },
          { level: "challenge" as const, prompt: tierContent.challenge, hint: "综合思维拓展" },
        ],
        notes: tierContent.general,
        textbookId: selectedTextbookId || null,
        chapterId: selectedChapterId || null,
        visibility,
        scheduledDate: scheduledDate.trim() || "",
        pacingWeek:
          parsedWeek !== null && Number.isFinite(parsedWeek) && parsedWeek >= 1 && parsedWeek <= 52
            ? parsedWeek
            : 0,
        pacingStatus,
      };

      if (activePlanId) {
        const res = await updateLessonPlan(activePlanId, payload);
        setPlans((prev) => prev.map((p) => (p.id === activePlanId ? res.lessonPlan : p)));
        hasUserEditedRef.current = false;
        toast.success("已更新活页教案");
      } else {
        const res = await createLessonPlan(payload);
        setActivePlanIdSync(res.lessonPlan.id);
        setPlans((prev) => [res.lessonPlan, ...prev]);
        hasUserEditedRef.current = false;
        toast.success("已新建并保存活页教案");
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存教案失败");
    } finally {
      setSaving(false);
    }
  };

  const handleAIGenerateFull = async () => {
    if (!guardWrite("AI 一键生成结构化教案")) return;
    if (!topic.trim()) {
      toast.error("请先输入课题名称");
      return;
    }
    setGeneratingAI(true);
    try {
      const res = await generateLessonPlanAI({
        classId: activeClass?.id,
        stage: activeClass?.stage ?? "middle",
        gradeLevel: activeClass?.gradeLevel ?? 9,
        subject: subject.trim() || "数学",
        topic: topic.trim(),
        durationMinutes: Math.max(15, Number(duration) || 45),
        textbookId: selectedTextbookId || null,
        chapterId: selectedChapterId || null,
        ...(remediationNotes.trim() ? { additionalContext: remediationNotes.trim() } : {}),
      });
      const plan = res.draft;
      setObjectivesText((plan.objectives ?? []).join("\n"));
      setKeyPointsText((plan.keyPoints ?? []).join("、"));
      const flowText = (plan.teachingFlow ?? [])
        .map((step) => `【${step.phase} ${step.durationMinutes}min】\n${step.activity}`)
        .join("\n\n");
      setTierContent((prev) => ({
        ...prev,
        general: flowText || plan.notes || prev.general,
        foundation: plan.differentiatedExercises?.[0]?.prompt || prev.foundation,
        advanced: plan.differentiatedExercises?.[1]?.prompt || prev.advanced,
        challenge: plan.differentiatedExercises?.[2]?.prompt || prev.challenge,
      }));
      toast.success("AI 已结合学情生成完整活页教案");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "AI 备课生成失败");
    } finally {
      setGeneratingAI(false);
    }
  };

  const handleExportMarkdown = () => {
    const md = [
      `# ${topic}`,
      `- 班级：${activeClass?.className ?? "未指定"} | 学科：${subject} | 时长：${duration} 分钟`,
      "",
      "## 教学目标",
      objectivesText,
      "",
      "## 教学重点",
      keyPointsText,
      "",
      "## 通用主教案",
      tierContent.general,
      "",
      "## 分层设计",
      `### 基础层\n${tierContent.foundation}`,
      `### 进阶层\n${tierContent.advanced}`,
      `### 挑战层\n${tierContent.challenge}`,
    ].join("\n");
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${topic || "活页教案"}.md`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success("已导出 Markdown 活页教案");
  };

  const buildCurrentExportSource = (): LessonPlanExportSource => {
    const parsedWeek = pacingWeek.trim() ? Number(pacingWeek) : null;
    const parsedObjectives = objectivesText
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    const parsedKeyPoints = keyPointsText
      .split(/[、,，\n]/)
      .map((s) => s.trim())
      .filter(Boolean);
    const parsedDifficultPoints =
      weakPoints.length > 0
        ? weakPoints.slice(0, 3).map((k) => k.knowledgePoint)
        : (activePlan?.difficultPoints ?? []);
    const useSavedFlow =
      Boolean(activePlan?.teachingFlow && activePlan.teachingFlow.length > 1) &&
      tierContent.general.trim() === (activePlan?.notes ?? "").trim();

    return {
      topic: topic.trim() || "未命名教案",
      subject: subject.trim() || activeClass?.subject || "数学",
      gradeLevel: activeClass?.gradeLevel ?? activePlan?.gradeLevel ?? 9,
      className: activeClass?.className ?? "",
      durationMinutes: Math.max(15, Number(duration) || 45),
      scheduledDate: scheduledDate.trim() || null,
      pacingWeek:
        parsedWeek !== null && Number.isFinite(parsedWeek) && parsedWeek >= 1 && parsedWeek <= 52
          ? parsedWeek
          : null,
      pacingStatus,
      teacherName: viewingSharedPlan?.teacherName || activePlan?.teacherName || "",
      objectives: parsedObjectives,
      keyPoints: parsedKeyPoints,
      difficultPoints: parsedDifficultPoints,
      teachingFlow: useSavedFlow
        ? (activePlan?.teachingFlow ?? [])
        : [
            {
              phase: "主课堂教学推进",
              durationMinutes: Math.max(15, Number(duration) || 45),
              activity: tierContent.general,
            },
          ],
      differentiatedExercises: [
        { level: "foundation", prompt: tierContent.foundation, hint: "夯实核心概念" },
        { level: "standard", prompt: tierContent.advanced, hint: "完成变式迁移" },
        { level: "challenge", prompt: tierContent.challenge, hint: "综合思维拓展" },
      ],
      layeredPlan: {
        basic: tierContent.foundation.trim()
          ? { objectives: [], teachingFlowNotes: tierContent.foundation.trim() }
          : null,
        standard: tierContent.advanced.trim()
          ? { objectives: [], teachingFlowNotes: tierContent.advanced.trim() }
          : null,
        challenge: tierContent.challenge.trim()
          ? { objectives: [], teachingFlowNotes: tierContent.challenge.trim() }
          : null,
      },
      notes: tierContent.general,
    };
  };

  const handleExportCardWord = useCallback(
    async (plan: LessonPlanItem) => {
      const key = `${plan.id}:docx`;
      setExportingCardKey(key);
      try {
        const source = lessonPlanItemToExportSource(plan, activeClass?.className);
        await downloadLessonPlanDocx(source);
        toast.success(`已导出 Word 教案《${source.topic}.docx》`);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "导出 Word 教案失败");
      } finally {
        setExportingCardKey(null);
      }
    },
    [activeClass?.className],
  );

  const handleExportCardPpt = useCallback(
    async (plan: LessonPlanItem) => {
      const key = `${plan.id}:pptx`;
      setExportingCardKey(key);
      try {
        const source = lessonPlanItemToExportSource(plan, activeClass?.className);
        await downloadLessonPlanPptx(source);
        toast.success(`已导出 PPT 课件大纲《${source.topic}.pptx》`);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "导出 PPT 课件失败");
      } finally {
        setExportingCardKey(null);
      }
    },
    [activeClass?.className],
  );

  const handleExportWord = async (plan?: LessonPlanItem) => {
    if (plan) {
      await handleExportCardWord(plan);
      return;
    }
    setExportingFormat("docx");
    try {
      const source = buildCurrentExportSource();
      await downloadLessonPlanDocx(source);
      toast.success(`已导出 Word 教案《${source.topic}.docx》`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "导出 Word 教案失败");
    } finally {
      setExportingFormat(null);
    }
  };

  const handleExportPpt = async (plan?: LessonPlanItem) => {
    if (plan) {
      await handleExportCardPpt(plan);
      return;
    }
    setExportingFormat("pptx");
    try {
      const source = buildCurrentExportSource();
      await downloadLessonPlanPptx(source);
      toast.success(`已导出 PPT 课件大纲《${source.topic}.pptx》`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "导出 PPT 课件失败");
    } finally {
      setExportingFormat(null);
    }
  };

  const handlePrepFromPacingChapter = (
    chapter: LessonPlanPacingChapterItem,
    textbook: TextbookSummary | null,
  ) => {
    setActivePlanIdSync(null);
    setViewingSharedPlan(null);
    setTopic(`${chapter.code ? `${chapter.code} ` : ""}${chapter.titleZh}`);
    if (textbook) {
      setSelectedTextbookId(textbook.id);
      if (textbook.subjectZh) setSubject(textbook.subjectZh);
    }
    setSelectedChapterId(chapter.chapterId);
    setScheduledDate(chapter.scheduledDate ?? "");
    setPacingWeek(chapter.pacingWeek ? String(chapter.pacingWeek) : "");
    setPacingStatus(chapter.pacingStatus ?? "planned");
    setWorkspaceView("editor");
    toast.success(`已切换至《${chapter.titleZh}》备课画布`);
  };

  const handleOpenPlanFromPacing = (planId: string) => {
    const found = plans.find((p) => p.id === planId) ?? sharedPlans.find((p) => p.id === planId);
    if (found) {
      selectLessonPlan(found);
      return;
    }
    void listLessonPlans(activeClass?.id, undefined, "all")
      .then((res) => {
        const match = (res.lessonPlans ?? []).find((p) => p.id === planId);
        if (match) {
          selectLessonPlan(match);
        } else {
          setWorkspaceView("editor");
        }
      })
      .catch(() => {
        setWorkspaceView("editor");
      });
  };

  const handleDeletePlan = useCallback(
    async (planId: string) => {
      if (!guardWrite("删除历史教案")) return;
      const targetPlan = plans.find((p) => p.id === planId);
      try {
        await deleteLessonPlan(planId);
        setPlans((prev) => prev.filter((p) => p.id !== planId));
        if (activePlanIdRef.current === planId) setActivePlanIdSync(null);
        toast.success(
          targetPlan?.topic ? `已将教案「${targetPlan.topic}」移入回收站` : "已移入回收站",
          {
            duration: 5000,
            action: {
              label: "撤销",
              onClick: () => {
                void restoreRecycleBinItem("lesson_plan", planId)
                  .then(async () => {
                    toast.success("已撤销删除并恢复教案");
                    await loadData();
                    onRefreshWorkspace?.();
                  })
                  .catch((err) => {
                    toast.error(err instanceof Error ? err.message : "撤销恢复失败");
                  });
              },
            },
          },
        );
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "删除失败");
      }
    },
    [guardWrite, loadData, onRefreshWorkspace, plans, setActivePlanIdSync],
  );

  const weakPoints = useMemo(() => mistakes?.knowledgeGroups ?? [], [mistakes]);
  const activePlan = useMemo(
    () => plans.find((p) => p.id === activePlanId) ?? null,
    [plans, activePlanId],
  );

  const printSource = useMemo<LessonPlanPrintSource | null>(() => {
    if (!isPrintMounted) return null;
    const parsedObjectives = objectivesText
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    const parsedKeyPoints = keyPointsText
      .split(/[、,，\n]/)
      .map((s) => s.trim())
      .filter(Boolean);
    const parsedDifficultPoints =
      weakPoints.length > 0
        ? weakPoints.slice(0, 3).map((k) => k.knowledgePoint)
        : (activePlan?.difficultPoints ?? []);

    const isRichNotes = hasRichDocMarker(tierContent.general);
    const useSavedStructuredFlow =
      !isRichNotes &&
      Boolean(activePlan?.teachingFlow && activePlan.teachingFlow.length > 1) &&
      tierContent.general.trim() === (activePlan?.notes ?? "").trim();

    return {
      topic: topic.trim() || "未命名教案",
      subject: subject.trim() || activeClass?.subject || "数学",
      gradeLevel: activeClass?.gradeLevel ?? activePlan?.gradeLevel ?? 9,
      className: activeClass?.className ?? "",
      durationMinutes: Math.max(15, Number(duration) || 45),
      objectives: parsedObjectives,
      keyPoints: parsedKeyPoints,
      difficultPoints: parsedDifficultPoints,
      teachingFlow: useSavedStructuredFlow ? (activePlan?.teachingFlow ?? []) : [],
      exercises: activePlan?.differentiatedExercises ?? [],
      layeredPlan: {
        basic: tierContent.foundation.trim()
          ? {
              objectives: activePlan?.layeredPlan?.basic?.objectives ?? [],
              teachingFlowNotes: tierContent.foundation.trim(),
            }
          : (activePlan?.layeredPlan?.basic ?? null),
        standard: tierContent.advanced.trim()
          ? {
              objectives: activePlan?.layeredPlan?.standard?.objectives ?? [],
              teachingFlowNotes: tierContent.advanced.trim(),
            }
          : (activePlan?.layeredPlan?.standard ?? null),
        challenge: tierContent.challenge.trim()
          ? {
              objectives: activePlan?.layeredPlan?.challenge?.objectives ?? [],
              teachingFlowNotes: tierContent.challenge.trim(),
            }
          : (activePlan?.layeredPlan?.challenge ?? null),
      },
      notes: tierContent.general,
    };
  }, [
    activeClass?.className,
    activeClass?.gradeLevel,
    activeClass?.subject,
    activePlan,
    duration,
    isPrintMounted,
    keyPointsText,
    objectivesText,
    subject,
    tierContent,
    topic,
    weakPoints,
  ]);

  const availableTextbooks = useMemo<TextbookSummary[]>(() => {
    const seen = new Set<string>();
    const list: TextbookSummary[] = [];
    for (const item of textbooks) {
      if (item.textbook && !seen.has(item.textbook.id)) {
        seen.add(item.textbook.id);
        list.push(item.textbook);
      }
    }
    for (const tb of catalogTextbooks) {
      if (tb && !seen.has(tb.id)) {
        seen.add(tb.id);
        list.push(tb);
      }
    }
    return list;
  }, [textbooks, catalogTextbooks]);

  const currentClassBoundTextbookIds = useMemo(() => {
    const classIds = new Set<string>();
    const activeClassId = activeClass?.id;
    if (activeClassId) {
      for (const item of textbooks) {
        if (item.textbook && item.bindings?.some((b) => b.classId === activeClassId)) {
          classIds.add(item.textbook.id);
        }
      }
      for (const binding of textbookBindings) {
        if (binding.classId === activeClassId && binding.textbookId) {
          classIds.add(binding.textbookId);
        }
      }
    }
    if (classIds.size > 0) {
      return classIds;
    }
    const workbenchIds = new Set<string>();
    for (const item of textbooks) {
      if (item.textbook) {
        workbenchIds.add(item.textbook.id);
      }
    }
    return workbenchIds;
  }, [activeClass?.id, textbookBindings, textbooks]);

  const preferredDefaultTextbook = useMemo(
    () =>
      selectDefaultTextbookForClass({
        activeClass,
        availableTextbooks,
        boundTextbookIds: currentClassBoundTextbookIds,
      }),
    [activeClass, availableTextbooks, currentClassBoundTextbookIds],
  );

  const activeTextbook = useMemo(
    () =>
      availableTextbooks.find((tb) => tb.id === selectedTextbookId) ??
      preferredDefaultTextbook,
    [availableTextbooks, preferredDefaultTextbook, selectedTextbookId],
  );

  const flatChapters = useMemo(() => flattenTextbookChapters(chapters), [chapters]);
  const activeChapter = useMemo(
    () => flatChapters.find((ch) => ch.id === selectedChapterId) ?? flatChapters[0] ?? null,
    [flatChapters, selectedChapterId],
  );

  // Support external deep-link / shortcut opening the textbook management panel directly
  useEffect(() => {
    if (!initialLibraryTab) return;
    setLibraryTab(initialLibraryTab);
    setLibraryOpen(true);
    onClearInitialLibraryTab?.();
  }, [initialLibraryTab, onClearInitialLibraryTab]);

  // 消费来自全局命令面板的一次性初始动作（打开教材管理 / 新建空白教案）
  useEffect(() => {
    if (!initialAction) return;
    if (initialAction === "open-textbooks") {
      setLibraryTab("textbook");
      setLibraryOpen(true);
    } else if (initialAction === "create-lesson-plan") {
      skipAutoSelectFirstPlanRef.current = true;
      setWorkspaceView("editor");
      setLibraryOpen(false);
      setMetaOpen(true);
      setActivePlanIdSync(null);
      setViewingSharedPlan(null);
      setTopic("");
      setObjectivesText("");
      setKeyPointsText("");
      setVisibility("private");
      setScheduledDate("");
      setPacingWeek("");
      setPacingStatus("planned");
      hasUserEditedRef.current = true;
      if (typeof window !== "undefined") {
        window.requestAnimationFrame(() => {
          topicInputRef.current?.focus({ preventScroll: true });
        });
      }
    }
    onClearInitialAction?.();
  }, [initialAction, onClearInitialAction, setActivePlanIdSync]);

  const loadTextbookBindings = useCallback(async (signal?: AbortSignal) => {
    setLoadingBindings(true);
    try {
      const res = await fetchTextbookBindingsApi(undefined, signal);
      if (!signal?.aborted) {
        setTextbookBindings(res.bindings ?? []);
      }
    } catch {
      // Keep previous bindings snapshot if request fails or is aborted
    } finally {
      if (!signal?.aborted) {
        setLoadingBindings(false);
      }
    }
  }, []);

  // Lazily load full textbook catalog & class bindings when textbook reader pane or bindings dialog is opened
  useEffect(() => {
    if ((!libraryOpen || libraryTab !== "textbook") && !bindingsPanelOpen) return;
    const controller = new AbortController();
    void loadTextbookBindings(controller.signal);

    if (catalogTextbooks.length === 0) {
      void fetchTextbooks()
        .then((res) => {
          if (!controller.signal.aborted) {
            setCatalogTextbooks(res.textbooks ?? []);
          }
        })
        .catch(() => {
          // Keep workbench textbooks fallback if catalog request fails
        });
    }
    return () => {
      controller.abort();
    };
  }, [bindingsPanelOpen, libraryOpen, libraryTab, catalogTextbooks.length, loadTextbookBindings]);

  const activeTextbookBindings = useMemo(() => {
    if (!activeTextbook) return [];
    return textbookBindings.filter((b) => b.textbookId === activeTextbook.id);
  }, [activeTextbook, textbookBindings]);

  const handleBindClassToActiveTextbook = async (classId: string) => {
    if (!activeTextbook) return;
    if (!guardWrite("绑定班级电子教材")) return;
    setBindingBusyClassId(classId);
    try {
      await upsertTextbookBindingApi({
        classId,
        textbookId: activeTextbook.id,
        subjectCode: activeTextbook.subjectCode,
        note: "教师端备课教材面板绑定",
      });
      toast.success("已绑定至该班级，学生端书架立即同步可见");
      await loadTextbookBindings();
      const tbRes = await fetchWorkbenchTextbooks().catch(() => null);
      if (tbRes?.items) {
        setTextbooks(tbRes.items);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "绑定班级失败");
    } finally {
      setBindingBusyClassId(null);
    }
  };

  const handleUnbindClassFromActiveTextbook = async (classId: string, bindingId: string) => {
    if (!guardWrite("解除班级教材绑定")) return;
    setBindingBusyClassId(classId);
    try {
      await deleteTextbookBindingApi(bindingId);
      toast.success("已解除该班级的教材绑定");
      setTextbookBindings((prev) => prev.filter((b) => b.id !== bindingId));
      const tbRes = await fetchWorkbenchTextbooks().catch(() => null);
      if (tbRes?.items) {
        setTextbooks(tbRes.items);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "解除绑定失败");
    } finally {
      setBindingBusyClassId(null);
    }
  };

  const handleCustomTextbookCreated = (created: TextbookSummary) => {
    chapterDetailCacheRef.current.delete(created.id);
    textbookDocIdCacheRef.current.delete(created.id);
    setSelectedTextbookId(created.id);
    setLibraryTab("textbook");
    setLibraryOpen(true);
    void Promise.allSettled([
      fetchWorkbenchTextbooks().then((res) => setTextbooks(res.items ?? [])),
      fetchTextbooks().then((res) => setCatalogTextbooks(res.textbooks ?? [])),
      loadTextbookBindings(),
    ]);
  };

  // Load textbook chapter outline when textbook reader tab is open
  useEffect(() => {
    if (!libraryOpen || libraryTab !== "textbook") return;
    const targetId = selectedTextbookId || preferredDefaultTextbook?.id || "";
    if (!targetId) {
      setChapters([]);
      setSelectedChapterId("");
      return;
    }
    const resolvePreferredChapterId = (flat: TextbookChapterNode[], prevId: string): string => {
      const pendingFocus = pendingTextbookFocusRef.current;
      if (pendingFocus && (!pendingFocus.textbookId || pendingFocus.textbookId === targetId)) {
        if (pendingFocus.chapterId && flat.some((c) => c.id === pendingFocus.chapterId)) {
          pendingTextbookFocusRef.current = null;
          return pendingFocus.chapterId;
        }
        if (typeof pendingFocus.pageNumber === "number" && pendingFocus.pageNumber > 0) {
          const targetPage = pendingFocus.pageNumber;
          const byPage =
            flat.find(
              (c) =>
                typeof c.startPage === "number" &&
                targetPage >= c.startPage &&
                targetPage <= (c.endPage ?? c.startPage + 8),
            ) ?? flat.find((c) => typeof c.startPage === "number" && c.startPage <= targetPage);
          if (byPage) {
            pendingTextbookFocusRef.current = null;
            return byPage.id;
          }
        }
        pendingTextbookFocusRef.current = null;
      }
      if (flat.some((c) => c.id === prevId)) return prevId;
      const preferred = flat.find((c) => c.nodeType === "section") ?? flat[0];
      return preferred?.id ?? "";
    };

    const cached = chapterDetailCacheRef.current.get(targetId);
    if (cached) {
      setChapters(cached);
      const flat = flattenTextbookChapters(cached);
      setSelectedChapterId((prev) => resolvePreferredChapterId(flat, prev));
      return;
    }
    let cancelled = false;
    setLoadingChapters(true);
    void fetchTextbookDetail(targetId)
      .then((detail) => {
        if (cancelled) return;
        const tree = detail.chapters ?? [];
        chapterDetailCacheRef.current.set(targetId, tree);
        setChapters(tree);
        const flat = flattenTextbookChapters(tree);
        setSelectedChapterId((prev) => resolvePreferredChapterId(flat, prev));
      })
      .catch(() => {
        if (!cancelled) {
          setChapters([]);
          setSelectedChapterId("");
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingChapters(false);
      });
    return () => {
      cancelled = true;
    };
  }, [libraryOpen, libraryTab, preferredDefaultTextbook?.id, selectedTextbookId]);

  // Lazily fetch chapter text chunks when a chapter is selected in the reader drawer
  useEffect(() => {
    if (
      !libraryOpen ||
      libraryTab !== "textbook" ||
      !activeTextbook ||
      !activeChapter ||
      (activeChapter.textbookId && activeChapter.textbookId !== activeTextbook.id)
    ) {
      setChapterChunks([]);
      setLoadingChapterChunks(false);
      return;
    }
    if (!hasTextbookPdf(activeTextbook)) {
      textbookDocIdCacheRef.current.set(activeTextbook.id, null);
      setChapterChunks([]);
      setLoadingChapterChunks(false);
      return;
    }
    const controller = new AbortController();
    let active = true;
    setLoadingChapterChunks(true);

    (async () => {
      try {
        let docId = textbookDocIdCacheRef.current.get(activeTextbook.id);
        if (docId === undefined) {
          const opened = await openBuiltinTextbookReaderLightApi(
            activeTextbook.id,
            { includeChunks: false },
            controller.signal,
          );
          docId = opened.document?.id ?? null;
          textbookDocIdCacheRef.current.set(activeTextbook.id, docId);
        }
        if (!active || !docId) {
          if (active) setChapterChunks([]);
          return;
        }
        const baseStart = activeChapter.startPage ?? 1;
        const baseEnd = activeChapter.endPage ?? baseStart + 3;
        const pageStart =
          focusedTextbookPage && focusedTextbookPage > 0
            ? Math.min(baseStart, focusedTextbookPage)
            : baseStart;
        const pageEnd =
          focusedTextbookPage && focusedTextbookPage > 0
            ? Math.max(baseEnd, focusedTextbookPage)
            : baseEnd;
        const res = await fetchDocumentChunksApi(
          docId,
          { pageStart, pageEnd, limit: 12 },
          controller.signal,
        );
        if (active) {
          setChapterChunks(res.chunks ?? []);
        }
      } catch {
        if (active) {
          setChapterChunks([]);
        }
      } finally {
        if (active) setLoadingChapterChunks(false);
      }
    })();

    return () => {
      active = false;
      controller.abort();
    };
  }, [activeChapter, activeTextbook, focusedTextbookPage, libraryOpen, libraryTab]);

  const handleOpenTextbookReader = useCallback(
    (textbookId?: string) => {
      if (textbookId) {
        setSelectedTextbookId(textbookId);
      } else if (!selectedTextbookId && preferredDefaultTextbook) {
        setSelectedTextbookId(preferredDefaultTextbook.id);
      }
      setWorkspaceView("editor");
      setLibraryTab("textbook");
      setLibraryOpen(true);
    },
    [preferredDefaultTextbook, selectedTextbookId],
  );

  const referencePaneMode: "insights" | "plans" | "textbook" = libraryOpen
    ? libraryTab
    : "insights";

  const handleSwitchReferencePane = useCallback(
    (mode: "insights" | "plans" | "textbook") => {
      if (mode === "insights") {
        setLibraryOpen(false);
        return;
      }
      if (mode === "textbook" && !selectedTextbookId && preferredDefaultTextbook) {
        setSelectedTextbookId(preferredDefaultTextbook.id);
      }
      setWorkspaceView("editor");
      setLibraryTab(mode);
      setLibraryOpen(true);
    },
    [preferredDefaultTextbook, selectedTextbookId],
  );

  const handleOpenClassWorksheet = useCallback(() => {
    setClassWorksheetOpen(true);
  }, []);

  const handleOpenCustomWizard = useCallback(() => {
    setCustomWizardOpen(true);
  }, []);

  const handleCreateBlankPlan = useCallback(() => {
    setActivePlanIdSync(null);
    setViewingSharedPlan(null);
    setTopic("");
    setObjectivesText("");
    setKeyPointsText("");
    setVisibility("private");
    setScheduledDate("");
    setPacingWeek("");
    setPacingStatus("planned");
  }, [setActivePlanIdSync]);

  const handleOpenPacingFromTextbook = useCallback(() => {
    if (activeTextbook) {
      setSelectedTextbookId(activeTextbook.id);
    }
    setLibraryOpen(false);
    setWorkspaceView("pacing");
  }, [activeTextbook]);

  const handleExcerptChapterToLesson = useCallback(() => {
    if (!activeChapter) return;
    const excerptParts: string[] = [
      `\n【教材摘录：${activeChapter.code ? `${activeChapter.code} ` : ""}${activeChapter.titleZh}】`,
    ];
    if (activeChapter.learningObjectives?.trim()) {
      excerptParts.push(`学习目标：${activeChapter.learningObjectives.trim()}`);
    }
    if (activeChapter.keyPoints?.length) {
      excerptParts.push(`核心知识点：${activeChapter.keyPoints.join("、")}`);
    }
    const chunkSnippet = chapterChunks
      .map((c) => c.content?.trim())
      .filter(Boolean)
      .slice(0, 2)
      .join("\n")
      .slice(0, 320);
    if (chunkSnippet) {
      excerptParts.push(`正文参考：\n${chunkSnippet}`);
    }
    const addition = excerptParts.join("\n");
    setTierContent((prev) => ({
      ...prev,
      [tierTab]: `${prev[tierTab].trimEnd()}\n${addition}`,
    }));
    toast.success(`已摘录《${activeChapter.titleZh}》到「${TIER_META[tierTab].label}」`);
  }, [activeChapter, chapterChunks, tierTab]);

  const applyCoursewareDraftToEditor = useCallback(
    (
      payload: import("./CoursewareImportDialog").CoursewareImportCompletedPayload,
      mode: "replace" | "append",
    ) => {
      const snapshot = {
        topic,
        objectivesText,
        keyPointsText,
        tierContent: { ...tierContent },
      };

      const { draft, filename } = payload;
      if (mode === "replace") {
        setActivePlanIdSync(null);
        setTopic(draft.topic);
        if (draft.objectivesText) {
          setObjectivesText(draft.objectivesText);
        }
        if (draft.keyPointsText) {
          setKeyPointsText(draft.keyPointsText);
        }
        setTierContent((prev) => ({
          ...prev,
          [tierTab]: draft.bodyText,
        }));
      } else {
        if (!topic.trim()) {
          setTopic(draft.topic);
        }
        if (draft.keyPointsText) {
          setKeyPointsText((prev) =>
            prev.trim() ? `${prev.trim()}、${draft.keyPointsText}` : draft.keyPointsText,
          );
        }
        setTierContent((prev) => ({
          ...prev,
          [tierTab]: prev[tierTab].trim()
            ? `${prev[tierTab].trimEnd()}\n\n【课件导入：${filename}】\n${draft.bodyText}`
            : draft.bodyText,
        }));
      }

      hasUserEditedRef.current = true;
      toast.success(
        `已导入课件《${filename}》（${draft.sectionCount} 节${draft.notesCount > 0 ? `，含 ${draft.notesCount} 条演讲者备注` : ""}）`,
        {
          action: {
            label: "撤销导入",
            onClick: () => {
              setTopic(snapshot.topic);
              setObjectivesText(snapshot.objectivesText);
              setKeyPointsText(snapshot.keyPointsText);
              setTierContent(snapshot.tierContent);
              toast.info("已撤销上次课件导入，恢复原有教案内容");
            },
          },
        },
      );
    },
    [keyPointsText, objectivesText, setActivePlanIdSync, tierContent, tierTab, topic],
  );

  const handleCoursewareImported = useCallback(
    (payload: import("./CoursewareImportDialog").CoursewareImportCompletedPayload) => {
      if (hasUserEditedRef.current) {
        setPendingCoursewareImport(payload);
      } else {
        applyCoursewareDraftToEditor(payload, "replace");
      }
    },
    [applyCoursewareDraftToEditor],
  );

  const lessonEditorContext = useMemo(
    () => ({
      subject: subject.trim() || "数学",
      gradeLevel: activeClass?.gradeLevel ?? 9,
      topic: topic.trim() || "未命名课题",
      durationMinutes: Math.max(15, Number(duration) || 45),
    }),
    [activeClass?.gradeLevel, duration, subject, topic],
  );

  const handleTierContentChange = useCallback((key: TierKey, nextVal: string) => {
    setTierContent((prev) => (prev[key] === nextVal ? prev : { ...prev, [key]: nextVal }));
  }, []);

  const tierOnChangeHandlers = useMemo<Record<TierKey, (nextVal: string) => void>>(
    () => ({
      general: (nextVal) => handleTierContentChange("general", nextVal),
      foundation: (nextVal) => handleTierContentChange("foundation", nextVal),
      advanced: (nextVal) => handleTierContentChange("advanced", nextVal),
      challenge: (nextVal) => handleTierContentChange("challenge", nextVal),
    }),
    [handleTierContentChange],
  );

  const handleDeletePlanForCard = useCallback(
    (planId: string) => {
      void handleDeletePlan(planId);
    },
    [handleDeletePlan],
  );

  const handleExportWordForCard = useCallback(
    (plan: LessonPlanItem) => {
      void handleExportCardWord(plan);
    },
    [handleExportCardWord],
  );

  const handleExportPptForCard = useCallback(
    (plan: LessonPlanItem) => {
      void handleExportCardPpt(plan);
    },
    [handleExportCardPpt],
  );

  const handleClonePlanForCard = useCallback(
    (plan: LessonPlanItem) => {
      void handleClonePlan(plan);
    },
    [handleClonePlan],
  );

  const printModel = useMemo(
    () => (printSource ? buildLessonPlanPrintModel(printSource) : null),
    [printSource],
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleBeforePrint = () => {
      flushSync(() => {
        setPrintTimestamp(new Date().toLocaleDateString("zh-CN"));
        setIsPrintMounted(true);
      });
    };
    const handleAfterPrint = () => {
      setIsPrintMounted(false);
    };
    window.addEventListener("beforeprint", handleBeforePrint);
    window.addEventListener("afterprint", handleAfterPrint);
    return () => {
      window.removeEventListener("beforeprint", handleBeforePrint);
      window.removeEventListener("afterprint", handleAfterPrint);
    };
  }, []);

  const handlePrintLessonPlan = () => {
    flushSync(() => {
      setPrintTimestamp(new Date().toLocaleDateString("zh-CN"));
      setIsPrintMounted(true);
    });
    if (typeof window !== "undefined" && typeof window.print === "function") {
      window.print();
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <div className="print-hidden flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          className="flex items-center gap-1 rounded-sm border border-line-soft bg-paper-shade/40 p-1"
          data-testid="lesson-prep-subview-switcher"
        >
          <Button
            type="button"
            size="sm"
            variant={workspaceView === "editor" ? "secondary" : "ghost"}
            className="min-h-9 sm:min-h-0"
            data-testid="lesson-prep-subview-editor"
            onClick={() => setWorkspaceView("editor")}
          >
            <FileText className="size-3.5" />
            <span>教案编辑与共享库</span>
          </Button>
          <Button
            type="button"
            size="sm"
            variant={workspaceView === "pacing" ? "secondary" : "ghost"}
            className="min-h-9 sm:min-h-0"
            data-testid="lesson-prep-subview-pacing"
            onClick={() => setWorkspaceView("pacing")}
          >
            <Calendar className="size-3.5" />
            <span>教学进度表</span>
          </Button>
        </div>

        <div className="flex flex-wrap items-center justify-start gap-2 sm:justify-end">
        <Button
          type="button"
          size="sm"
          className="min-h-9 sm:min-h-0"
          disabled={saving || Boolean(viewingSharedPlan)}
          onClick={() => void handleSavePlan()}
        >
          <Save className="size-4" />
          <span>{saving ? "保存中..." : "保存活页"}</span>
        </Button>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          className="hidden min-h-9 sm:inline-flex sm:min-h-0"
          data-testid="lesson-prep-to-assignment-btn"
          onClick={handleConvertPlanToAssignment}
        >
          <ClipboardCheck className="size-4" />
          <span>一键转为结构化作业</span>
        </Button>
        <Button
          type="button"
          size="sm"
          variant={libraryOpen ? "secondary" : "outline"}
          className="min-h-9 sm:min-h-0"
          data-testid="lesson-prep-library-btn"
          onClick={() => {
            if (libraryOpen && libraryTab === "plans") {
              setLibraryOpen(false);
            } else {
              handleSwitchReferencePane("plans");
            }
          }}
        >
          <FolderOpen className="size-4" />
          <span>{libraryOpen ? "对照参考栏已开启" : `教案库与教材 (${plans.length})`}</span>
        </Button>
        {classes.length > 0 ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="hidden min-h-9 sm:inline-flex sm:min-h-0"
            data-testid="lesson-textbook-toggle-bindings-btn"
            onClick={() => setBindingsPanelOpen(true)}
          >
            <Users className="size-4" />
            <span>教材班级绑定</span>
          </Button>
        ) : null}
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="hidden min-h-9 sm:inline-flex sm:min-h-0"
          data-testid="lesson-courseware-import-btn"
          onClick={() => setCoursewareImportOpen(true)}
        >
          <FileUp className="size-4" />
          <span>导入课件</span>
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="hidden min-h-9 sm:inline-flex sm:min-h-0"
          data-testid="lesson-textbook-upload-btn"
          onClick={() => setCustomWizardOpen(true)}
        >
          <BookPlus className="size-4" />
          <span>上传校本 PDF</span>
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="min-h-9 sm:min-h-0"
              data-testid="lesson-prep-more-menu-btn"
              aria-label="更多备课操作"
            >
              <MoreHorizontal className="size-4" />
              <span>更多</span>
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem
              className="sm:hidden"
              onClick={handleConvertPlanToAssignment}
            >
              <ClipboardCheck className="size-4" />
              <span>一键转为结构化作业</span>
            </DropdownMenuItem>
            {classes.length > 0 ? (
              <DropdownMenuItem
                className="sm:hidden"
                onClick={() => setBindingsPanelOpen(true)}
              >
                <Users className="size-4" />
                <span>教材班级绑定</span>
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem
              className="sm:hidden"
              onClick={() => setCoursewareImportOpen(true)}
            >
              <FileUp className="size-4" />
              <span>导入课件</span>
            </DropdownMenuItem>
            <DropdownMenuItem
              className="sm:hidden"
              onClick={() => setCustomWizardOpen(true)}
            >
              <BookPlus className="size-4" />
              <span>上传校本 PDF</span>
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={exportingFormat !== null}
              data-testid="lesson-prep-menu-export-word"
              onClick={() => void handleExportWord()}
            >
              <FileText className="size-4" />
              <span>{exportingFormat === "docx" ? "正在生成 Word..." : "导出 Word (.docx)"}</span>
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={exportingFormat !== null}
              data-testid="lesson-prep-menu-export-ppt"
              onClick={() => void handleExportPpt()}
            >
              <Presentation className="size-4" />
              <span>{exportingFormat === "pptx" ? "正在生成 PPT..." : "导出 PPT (.pptx)"}</span>
            </DropdownMenuItem>
            <DropdownMenuItem onClick={handleExportMarkdown}>
              <Download className="size-4" />
              <span>导出 Markdown (.md)</span>
            </DropdownMenuItem>
            <DropdownMenuItem
              data-testid="lesson-prep-print-btn"
              onClick={handlePrintLessonPlan}
            >
              <Printer className="size-4" />
              <span>打印讲义 / PDF</span>
            </DropdownMenuItem>
            <DropdownMenuItem
              data-testid="lesson-prep-recycle-bin-btn"
              onClick={() => onOpenRecycleBin?.("lesson_plan")}
            >
              <Trash2 className="size-4" />
              <span>教案回收站</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        </div>
      </div>

      {remediationNotes.trim().length > 0 ? (
        <Paper
          stock="slip"
          edge="cut"
          tilt={false}
          seed="lesson-prep-remediation-banner"
          data-testid="lesson-prep-remediation-context"
          className="space-y-2 border border-marker/40 bg-marker/10 p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Sparkles className="size-4 text-ink-you" />
              <span className="font-hand text-sm font-bold text-ink">
                已注入学情补救备课上下文：{remediationSourceLabel}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <InlineTextAssistTrigger
                role="teacher"
                scenario="lesson_plan"
                value={remediationNotes}
                onChange={setRemediationNotes}
                targetRef={remediationNotesRef}
                userId={currentUserId ?? null}
                disabled={Boolean(viewingSharedPlan)}
                contextHint={`学情补救备课上下文 · ${remediationSourceLabel || activeClass?.className || "班级学情"} · 课题：${topic || "未命名教案"}`}
                testIdPrefix="lesson-remediation-assist"
              />
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="min-h-9 px-2 text-xs text-ink-muted sm:min-h-0 sm:h-7"
                onClick={() => {
                  setRemediationNotes("");
                  setRemediationSourceLabel("");
                }}
              >
                <X className="size-3.5" />
                <span>清除上下文</span>
              </Button>
            </div>
          </div>
          <Textarea
            ref={remediationNotesRef}
            rows={4}
            value={remediationNotes}
            onChange={(e) => setRemediationNotes(e.target.value)}
            data-testid="lesson-prep-remediation-notes-input"
            className="bg-paper/80 text-xs leading-relaxed"
            placeholder="AI 备课补充上下文（将随「AI 生成教案」一并提交，保留完整题干与干扰项错因）"
          />
        </Paper>
      ) : null}

      {workspaceView === "pacing" ? (
        <Suspense fallback={<LessonPrepLazyFallback label="正在加载教学进度表..." />}>
          <TeacherLessonPacingPanel
            activeClass={activeClass}
            availableTextbooks={availableTextbooks}
            selectedTextbookId={activeTextbook?.id ?? ""}
            onSelectTextbookId={setSelectedTextbookId}
            guardWrite={guardWrite}
            onPrepChapter={handlePrepFromPacingChapter}
            onOpenExistingPlan={handleOpenPlanFromPacing}
          />
        </Suspense>
      ) : (
      <>
      {viewingSharedPlan ? (
        <Paper
          stock="slip"
          edge="cut"
          tilt={false}
          seed="lesson-shared-readonly-banner"
          data-testid="lesson-shared-readonly-banner"
          className="flex flex-wrap items-center justify-between gap-3 border border-line-soft bg-paper-shade/50 p-3.5"
        >
          <div className="flex flex-wrap items-center gap-2 text-xs text-ink">
            <Share2 className="size-4 text-ink-you" />
            <span className="font-bold">正在只读预览教研共享教案</span>
            {viewingSharedPlan.teacherName ? (
              <Badge variant="outline">原作者：{viewingSharedPlan.teacherName}</Badge>
            ) : null}
            <Badge variant="secondary">
              {VISIBILITY_META[viewingSharedPlan.visibility ?? "school"].label}
            </Badge>
          </div>
          <Button
            type="button"
            size="sm"
            disabled={cloningPlanId === viewingSharedPlan.id}
            data-testid="lesson-shared-banner-clone-btn"
            onClick={() => void handleClonePlan(viewingSharedPlan)}
          >
            <Copy className="size-3.5" />
            <span>
              {cloningPlanId === viewingSharedPlan.id ? "克隆中..." : "克隆到我的教案"}
            </span>
          </Button>
        </Paper>
      ) : null}

      {/* 主画布：默认左 8 右 4（学情依据），开启参考对照时平滑切换为左 7 栏活页教案编辑器 + 右 5 栏非阻塞只读参考栏 */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12" data-testid="lesson-prep-split-canvas">
        <div className={libraryOpen ? "lg:col-span-7" : "lg:col-span-8"}>
          <Notebook
            binding="spiral"
            side="start"
            rules="none"
            pages={2}
            seed="lesson-prep-notebook"
            className="w-full max-sm:px-4 max-sm:[&>svg[data-ink=notebook]]:hidden"
          >
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0 flex-1 space-y-1">
                <p className="text-xs text-ink-muted">AI 活页备课工作室 · 三孔教案纸</p>
                <NotebookTitle className="break-words font-hand text-xl font-bold leading-snug text-ink sm:text-2xl">
                  {topic || "未命名教案"}
                </NotebookTitle>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  className="min-h-9 sm:min-h-0"
                  disabled={generatingAI}
                  onClick={() => void handleAIGenerateFull()}
                >
                  <Sparkles className="size-3.5" />
                  <span>{generatingAI ? "AI 生成中..." : "AI 生成教案"}</span>
                </Button>
                <Stamp
                  text={getLessonStatusStampText(Boolean(activePlanId), locale)}
                  shape="rect"
                  ink={activePlanId ? "green" : "ink-you"}
                  w={68}
                  h={26}
                  tilt={-2}
                  seed="lesson-status-stamp"
                  data-testid="lesson-status-stamp"
                />
                <span className="sr-only">{activePlanId ? "已保存教案" : "草稿快照"}</span>
              </div>
            </div>

            <Separator className="my-4" />

            {/* 折叠式课程信息与教材关联区 */}
            <Collapsible open={metaOpen} onOpenChange={setMetaOpen}>
              <div className="flex items-center justify-between">
                <span className="font-hand text-sm font-bold text-ink">课程元信息与教材关联</span>
                <CollapsibleTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="min-h-9 sm:min-h-0"
                    data-testid="lesson-prep-meta-toggle-btn"
                  >
                    {metaOpen ? <ChevronUp className="size-4" /> : <ChevronDown className="size-4" />}
                    <span>{metaOpen ? "收起信息" : "展开信息"}</span>
                  </Button>
                </CollapsibleTrigger>
              </div>
              <CollapsibleContent className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-12">
                <div className={libraryOpen ? "sm:col-span-12" : "sm:col-span-12 2xl:col-span-6"}>
                  <Label htmlFor="lp-topic" className="text-xs">课题名称</Label>
                  <Input
                    ref={topicInputRef}
                    id="lp-topic"
                    value={topic}
                    onChange={(e) => {
                      hasUserEditedRef.current = true;
                      setTopic(e.target.value);
                    }}
                    placeholder="输入本节课课题..."
                    className="mt-1"
                  />
                </div>
                <div className={libraryOpen ? "sm:col-span-7" : "sm:col-span-7 2xl:col-span-4"}>
                  <Label htmlFor="lp-subject" className="text-xs">学科</Label>
                  <Input
                    id="lp-subject"
                    value={subject}
                    onChange={(e) => setSubject(e.target.value)}
                    className="mt-1"
                  />
                </div>
                <div className={libraryOpen ? "sm:col-span-5" : "sm:col-span-5 2xl:col-span-2"}>
                  <Label htmlFor="lp-duration" className="text-xs">时长(分)</Label>
                  <Input
                    id="lp-duration"
                    type="number"
                    value={duration}
                    onChange={(e) => setDuration(e.target.value)}
                    className="mt-1 tabular-nums"
                  />
                </div>
                <div className="space-y-1.5 sm:col-span-12">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Label htmlFor="lp-obj" className="text-xs">核心教学目标（每行一条）</Label>
                    <InlineTextAssistTrigger
                      role="teacher"
                      scenario="lesson_plan"
                      value={objectivesText}
                      onChange={setObjectivesText}
                      targetRef={objectivesTextareaRef}
                      userId={currentUserId ?? null}
                      disabled={Boolean(viewingSharedPlan)}
                      contextHint={`课题：${topic || "未命名教案"} · 学科：${subject || "通用"} · 核心教学目标`}
                      testIdPrefix="lesson-objectives-assist"
                    />
                  </div>
                  <Textarea
                    ref={objectivesTextareaRef}
                    id="lp-obj"
                    rows={3}
                    value={objectivesText}
                    onChange={(e) => setObjectivesText(e.target.value)}
                  />
                </div>
                <div className="sm:col-span-12">
                  <Label htmlFor="lp-kp" className="text-xs">教学重难点</Label>
                  <Input
                    id="lp-kp"
                    value={keyPointsText}
                    onChange={(e) => setKeyPointsText(e.target.value)}
                    className="mt-1"
                  />
                </div>
                <div className={libraryOpen ? "sm:col-span-6" : "sm:col-span-6 2xl:col-span-4"}>
                  <Label className="text-xs">教研共享范围</Label>
                  <div
                    className="mt-1 flex items-center gap-1 rounded-sm border border-line-soft bg-paper-shade/40 p-1"
                    data-testid="lesson-visibility-select"
                  >
                    {(["private", "class", "school"] as LessonPlanVisibility[]).map((vis) => (
                      <Button
                        key={vis}
                        type="button"
                        size="sm"
                        variant={visibility === vis ? "secondary" : "ghost"}
                        disabled={Boolean(viewingSharedPlan)}
                        className="h-7 min-w-0 flex-1 whitespace-nowrap px-2 text-xs"
                        onClick={() => setVisibility(vis)}
                      >
                        {VISIBILITY_META[vis].shortLabel}
                      </Button>
                    ))}
                  </div>
                </div>
                <div className={libraryOpen ? "sm:col-span-6" : "sm:col-span-6 2xl:col-span-3"}>
                  <Label htmlFor="lp-scheduled-date" className="text-xs">计划授课日期</Label>
                  <Input
                    id="lp-scheduled-date"
                    type="date"
                    value={scheduledDate}
                    disabled={Boolean(viewingSharedPlan)}
                    onChange={(e) => setScheduledDate(e.target.value)}
                    className="mt-1 min-w-0 tabular-nums"
                  />
                </div>
                <div className={libraryOpen ? "sm:col-span-4" : "sm:col-span-4 2xl:col-span-2"}>
                  <Label htmlFor="lp-pacing-week" className="text-xs">周次</Label>
                  <Input
                    id="lp-pacing-week"
                    type="number"
                    min={1}
                    max={52}
                    placeholder="3"
                    value={pacingWeek}
                    disabled={Boolean(viewingSharedPlan)}
                    onChange={(e) => setPacingWeek(e.target.value)}
                    className="mt-1 min-w-0 px-2 tabular-nums"
                  />
                </div>
                <div className={libraryOpen ? "sm:col-span-8" : "sm:col-span-8 2xl:col-span-3"}>
                  <Label className="text-xs">授课进度状态</Label>
                  <div
                    className="mt-1 grid grid-cols-3 gap-1 rounded-sm border border-line-soft bg-paper-shade/40 p-1"
                    data-testid="lesson-pacing-status-select"
                  >
                    {(["planned", "ready", "taught"] as LessonPlanPacingStatus[]).map((st) => (
                      <Button
                        key={st}
                        type="button"
                        size="sm"
                        variant={pacingStatus === st ? "secondary" : "ghost"}
                        disabled={Boolean(viewingSharedPlan)}
                        className="h-7 min-w-0 whitespace-nowrap px-2 text-xs"
                        onClick={() => setPacingStatus(st)}
                      >
                        {PACING_STATUS_META[st]}
                      </Button>
                    ))}
                  </div>
                </div>
              </CollapsibleContent>
            </Collapsible>

            <Separator className="my-4" />

            {/* 分层教学 Tabs：通用 / 基础 / 进阶 / 挑战 */}
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 font-hand text-sm font-bold text-ink">
                  <Layers className="size-4 text-ink-you" />
                  <span>分层教学活页正文</span>
                </div>
                <Badge variant="outline" className="text-xs">
                  支持划词浮条与 / 斜杠原位生成
                </Badge>
              </div>

              <Tabs value={tierTab} onValueChange={(v) => setTierTab(v as TierKey)}>
                <TabsList className="w-full flex-wrap">
                  {(Object.keys(TIER_META) as TierKey[]).map((key) => (
                    <TabsTrigger key={key} value={key} className="min-h-9 flex-1 sm:min-h-0">
                      {TIER_META[key].label}
                    </TabsTrigger>
                  ))}
                </TabsList>

                {(Object.keys(TIER_META) as TierKey[]).map((key) => (
                  <TabsContent key={key} value={key} className="mt-3 space-y-2">
                    <p className="text-xs text-ink-muted">{TIER_META[key].hint}</p>
                    <LessonInlineEditor
                      value={tierContent[key]}
                      onChange={tierOnChangeHandlers[key]}
                      tierLabel={TIER_META[key].label}
                      context={lessonEditorContext}
                      testIdPrefix={`lesson-inline-editor-${key}`}
                      placeholder={`在此撰写${TIER_META[key].label}教学流程、板书与练习（行首输入 / 唤起 AI 模块）...`}
                    />
                  </TabsContent>
                ))}
              </Tabs>
            </div>

            <Separator className="my-4" />

            {/* 编辑器底部导出工具栏：Word / PPT / Markdown / 打印 */}
            <div
              className="flex flex-wrap items-center justify-between gap-2"
              data-testid="lesson-prep-export-toolbar"
            >
              <span className="text-xs text-ink-muted">
                一键交付教案与课件（支持 Microsoft Office 与 WPS 打开）
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={exportingFormat !== null}
                  data-testid="lesson-prep-export-word-btn"
                  onClick={() => void handleExportWord()}
                >
                  <FileText className="size-3.5" />
                  <span>{exportingFormat === "docx" ? "生成 Word 中..." : "导出 Word (.docx)"}</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={exportingFormat !== null}
                  data-testid="lesson-prep-export-ppt-btn"
                  onClick={() => void handleExportPpt()}
                >
                  <Presentation className="size-3.5" />
                  <span>{exportingFormat === "pptx" ? "生成 PPT 中..." : "导出 PPT (.pptx)"}</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={handleExportMarkdown}
                >
                  <Download className="size-3.5" />
                  <span>Markdown</span>
                </Button>
              </div>
            </div>
          </Notebook>
        </div>

        {/* 右侧：非阻塞同屏只读参考栏（支持「学情依据」「历史教案库」「教材章节阅读」即时切换，严格遵守零输入规则） */}
        <div
          className={
            libraryOpen
              ? "flex flex-col gap-4 lg:col-span-5"
              : "flex flex-col gap-4 lg:col-span-4"
          }
          data-testid="lesson-reference-drawer"
          data-layout-mode={libraryOpen ? "split-reference" : "insights"}
        >
          <LessonReferencePane
            referencePaneMode={referencePaneMode}
            onSwitchReferencePane={handleSwitchReferencePane}
            activeClassName={activeClass?.className ?? "默认班"}
            weakPoints={weakPoints}
            onOpenClassWorksheet={handleOpenClassWorksheet}
            availableTextbooks={availableTextbooks}
            boundTextbookIds={currentClassBoundTextbookIds}
            selectedTextbookId={selectedTextbookId}
            onSelectTextbookId={setSelectedTextbookId}
            onOpenTextbookReader={handleOpenTextbookReader}
            plans={plans}
            sharedPlans={sharedPlans}
            loadingSharedPlans={loadingSharedPlans}
            libraryScope={libraryScope}
            onChangeLibraryScope={setLibraryScope}
            currentUserId={currentUserId}
            exportingCardKey={exportingCardKey}
            cloningPlanId={cloningPlanId}
            onCreateBlankPlan={handleCreateBlankPlan}
            onSelectLessonPlan={selectLessonPlan}
            onDeletePlan={handleDeletePlanForCard}
            onExportWordPlan={handleExportWordForCard}
            onExportPptPlan={handleExportPptForCard}
            onClonePlan={handleClonePlanForCard}
            onOpenCustomWizard={handleOpenCustomWizard}
            activeTextbook={activeTextbook}
            activeTextbookBindingsCount={activeTextbookBindings.length}
            loadingChapters={loadingChapters}
            flatChapters={flatChapters}
            activeChapter={activeChapter}
            onSelectChapterId={setSelectedChapterId}
            onOpenPacingFromTextbook={handleOpenPacingFromTextbook}
            onExcerptChapterToLesson={handleExcerptChapterToLesson}
            loadingChapterChunks={loadingChapterChunks}
            chapterChunks={chapterChunks}
          />
        </div>
      </div>
      </>
      )}

      {/* 打印全班讲评卷弹窗 */}
      {classWorksheetMounted ? (
        <Suspense fallback={<LessonPrepLazyFallback label="正在加载全班讲评卷..." />}>
          <PrintableWorksheetDialog
            open={classWorksheetOpen}
            onOpenChange={setClassWorksheetOpen}
            role="teacher"
            scopeType="class_mistakes"
            defaultTitle={`${activeClass?.className || "班级"} · 讲评课高频错题巩固卷`}
            classId={activeClass?.id}
            className={activeClass?.className}
            items={classWorksheetItems}
          />
        </Suspense>
      ) : null}

      {/* 班级教材绑定管理居中宽弹窗（从顶部工具栏独立触发，避免弹窗嵌套与右侧栏表单） */}
      <Dialog open={bindingsPanelOpen} onOpenChange={setBindingsPanelOpen}>
        <DialogContent
          className="flex max-h-[85vh] flex-col overflow-hidden sm:max-w-2xl"
          data-testid="lesson-textbook-bindings-dialog"
        >
          <DialogHeader className="shrink-0">
            <DialogTitle className="flex items-center gap-2">
              <Users className="size-4 text-ink-you" />
              <span>班级电子教材绑定管理</span>
            </DialogTitle>
            <DialogDescription>
              为任教班级绑定或解绑电子教材，绑定后对应班级学生书架将立即同步可见。
            </DialogDescription>
          </DialogHeader>

          <ScrollCueContainer
            direction="vertical"
            showScrollButtons={false}
            className="min-h-0 flex-1"
            viewportClassName="pr-0.5"
          >
          {availableTextbooks.length === 0 ? (
            <Empty seed="lesson-bindings-empty">
              <EmptyHeader>
                <EmptyMedia doodle="book" size={48} />
                <EmptyTitle>暂无可绑定的电子教材</EmptyTitle>
                <EmptyDescription>
                  请先点击顶部「上传校本 PDF」新建教材，或等待校级教材库同步。
                </EmptyDescription>
              </EmptyHeader>
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  setBindingsPanelOpen(false);
                  setCustomWizardOpen(true);
                }}
              >
                <BookPlus className="size-4" />
                <span>上传校本 PDF 新建教材</span>
              </Button>
            </Empty>
          ) : (
            <div className="space-y-4">
              <div className="space-y-1.5">
                <Label className="text-xs">选择要管理绑定的电子教材</Label>
                <Select
                  value={activeTextbook?.id ?? ""}
                  onValueChange={(val) => setSelectedTextbookId(val)}
                >
                  <SelectTrigger data-testid="lesson-textbook-select">
                    <SelectValue placeholder="选择一本教材" />
                  </SelectTrigger>
                  <SelectContent>
                    {availableTextbooks.map((tb) => (
                      <SelectItem key={tb.id} value={tb.id}>
                        {tb.titleZh}
                        {tb.isCustom ? "（校本）" : ""}
                        {tb.publisher ? ` · ${tb.publisher}` : ""}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {activeTextbook && classes.length > 0 ? (
                <Paper
                  stock="slip"
                  edge="cut"
                  tilt={false}
                  seed={`lesson-tb-bindings-${activeTextbook.id}`}
                  className="space-y-2.5 p-3.5 text-xs"
                  data-testid="lesson-textbook-bindings-panel"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 font-bold text-ink">
                      <Users className="size-3.5 text-ink-you" />
                      <span>《{activeTextbook.titleZh}》班级绑定</span>
                    </div>
                    {loadingBindings ? (
                      <span className="text-ink-muted">同步绑定状态中...</span>
                    ) : (
                      <Badge variant="outline">
                        {activeTextbookBindings.length} / {classes.length} 个班已绑定
                      </Badge>
                    )}
                  </div>
                  <div className="space-y-1.5">
                    {classes.map((cls) => {
                      const existing = activeTextbookBindings.find(
                        (b) => b.classId === cls.id,
                      );
                      const busy = bindingBusyClassId === cls.id;
                      return (
                        <div
                          key={cls.id}
                          className="flex items-center justify-between gap-2 rounded-sm border border-line-soft bg-paper-shade/30 px-2.5 py-1.5"
                          data-testid={`lesson-textbook-binding-row-${cls.id}`}
                        >
                          <div className="min-w-0">
                            <p className="truncate font-medium text-ink">
                              {cls.className}
                              {cls.id === activeClass?.id ? "（当前班级）" : ""}
                            </p>
                            <p className="text-ink-muted">
                              {existing ? "已绑定 · 学生书架可见" : "未绑定"}
                            </p>
                          </div>
                          {existing ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              disabled={busy}
                              data-testid={`lesson-textbook-unbind-btn-${cls.id}`}
                              className="h-7 text-red"
                              onClick={() =>
                                void handleUnbindClassFromActiveTextbook(cls.id, existing.id)
                              }
                            >
                              <Unlink className="size-3.5" />
                              <span>{busy ? "处理中..." : "解绑"}</span>
                            </Button>
                          ) : (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={busy}
                              data-testid={`lesson-textbook-bind-btn-${cls.id}`}
                              className="h-7"
                              onClick={() => void handleBindClassToActiveTextbook(cls.id)}
                            >
                              <Link2 className="size-3.5" />
                              <span>{busy ? "处理中..." : "绑定"}</span>
                            </Button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </Paper>
              ) : null}
            </div>
          )}
          </ScrollCueContainer>
        </DialogContent>
      </Dialog>

      {/* 校本 PDF 建书与多班绑定向导 */}
      {customWizardMounted ? (
        <Suspense fallback={<LessonPrepLazyFallback label="正在加载校本建书向导..." />}>
          <CustomTextbookWizardDialog
            open={customWizardOpen}
            onOpenChange={setCustomWizardOpen}
            guardWrite={guardWrite}
            classes={classes}
            defaultClassId={activeClass?.id}
            onCreated={handleCustomTextbookCreated}
          />
        </Suspense>
      ) : null}

      {/* BYOD 课件（DOCX/PPTX）导入与大纲解析弹窗 */}
      {coursewareImportMounted ? (
        <Suspense fallback={<LessonPrepLazyFallback label="正在加载课件解析弹窗..." />}>
          <CoursewareImportDialog
            open={coursewareImportOpen}
            onOpenChange={setCoursewareImportOpen}
            guardWrite={guardWrite}
            classId={activeClass?.id ?? null}
            textbookId={selectedTextbookId || null}
            chapterId={selectedChapterId || null}
            onImported={handleCoursewareImported}
          />
        </Suspense>
      ) : null}

      {/* 课件导入覆盖未保存编辑确认框 */}
      <AlertDialog
        open={Boolean(pendingCoursewareImport)}
        onOpenChange={(open) => {
          if (!open) setPendingCoursewareImport(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>如何写入已解析的课件大纲？</AlertDialogTitle>
            <AlertDialogDescription>
              检测到当前活页教案有未保存的编辑内容。课件
              {pendingCoursewareImport?.filename ? `《${pendingCoursewareImport.filename}》` : ""}
              已归档至课程资料库，您可以选择追加到当前分层或直接替换当前教案草稿。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="gap-2">
            <AlertDialogCancel>保留当前内容</AlertDialogCancel>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                if (pendingCoursewareImport) {
                  applyCoursewareDraftToEditor(pendingCoursewareImport, "append");
                  setPendingCoursewareImport(null);
                }
              }}
            >
              追加至当前分层
            </Button>
            <AlertDialogAction
              onClick={() => {
                if (pendingCoursewareImport) {
                  applyCoursewareDraftToEditor(pendingCoursewareImport, "replace");
                  setPendingCoursewareImport(null);
                }
              }}
            >
              替换当前教案
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* 补救备课上下文覆盖未保存编辑确认框 */}
      <AlertDialog
        open={Boolean(pendingOverwriteRemediation)}
        onOpenChange={(open) => {
          if (!open) setPendingOverwriteRemediation(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>覆盖当前未保存的备课内容？</AlertDialogTitle>
            <AlertDialogDescription>
              检测到当前活页教案有未保存的编辑内容。确认后将注入补救备课上下文
              {pendingOverwriteRemediation?.topic ? `《${pendingOverwriteRemediation.topic}》` : ""}
              并替换当前课题与教材章节。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>保留当前内容</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (pendingOverwriteRemediation) {
                  applyRemediationContext(pendingOverwriteRemediation);
                  setPendingOverwriteRemediation(null);
                }
              }}
            >
              确认注入补救上下文
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      </div>

      {/* 专属打印讲义视图：仅在打印按钮或 beforeprint 触发时按需挂载，afterprint 后释放 */}
      {isPrintMounted && printModel ? (
      <article
        className="lesson-plan-print-only"
        data-testid="lesson-plan-print-only"
        aria-label="教案打印讲义视图"
      >
        <header className="lesson-plan-print-header">
          <h1 className="lesson-plan-print-title">{printModel.meta.topic}</h1>
          <div className="lesson-plan-print-meta">
            <span>学科：{printModel.meta.subject}</span>
            {printModel.meta.gradeLabel ? <span>年级：{printModel.meta.gradeLabel}</span> : null}
            {printModel.meta.className ? <span>班级：{printModel.meta.className}</span> : null}
            <span>课时：{printModel.meta.durationMinutes} 分钟</span>
            <span>状态：{activePlanId ? "已保存教案" : "草稿快照"}</span>
          </div>
        </header>

        {printModel.isRichDocument ? (
          <section className="lesson-plan-print-section">
            <div
              className="lesson-rich-prose"
              dangerouslySetInnerHTML={{ __html: printModel.richBodyHtml }}
            />
          </section>
        ) : (
          <>
            {printModel.objectivesHtml.length > 0 ? (
              <section className="lesson-plan-print-section">
                <h2 className="lesson-plan-print-section-title">一、教学目标</h2>
                <ol className="lesson-plan-print-list">
                  {printModel.objectivesHtml.map((html, idx) => (
                    <li key={`obj-${idx}`} dangerouslySetInnerHTML={{ __html: html }} />
                  ))}
                </ol>
              </section>
            ) : null}

            {printModel.keyPointsHtml.length > 0 || printModel.difficultPointsHtml.length > 0 ? (
              <section className="lesson-plan-print-section">
                <h2 className="lesson-plan-print-section-title">二、教学重难点</h2>
                <div className="lesson-plan-print-grid">
                  {printModel.keyPointsHtml.length > 0 ? (
                    <div className="lesson-plan-print-card">
                      <h3 className="lesson-plan-print-card-title">教学重点</h3>
                      <ul className="lesson-plan-print-list">
                        {printModel.keyPointsHtml.map((html, idx) => (
                          <li key={`kp-${idx}`} dangerouslySetInnerHTML={{ __html: html }} />
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  {printModel.difficultPointsHtml.length > 0 ? (
                    <div className="lesson-plan-print-card">
                      <h3 className="lesson-plan-print-card-title">教学难点（学情薄弱点）</h3>
                      <ul className="lesson-plan-print-list">
                        {printModel.difficultPointsHtml.map((html, idx) => (
                          <li key={`dp-${idx}`} dangerouslySetInnerHTML={{ __html: html }} />
                        ))}
                      </ul>
                    </div>
                  ) : null}
                </div>
              </section>
            ) : null}

            {printModel.teachingFlow.length > 0 ? (
              <section className="lesson-plan-print-section">
                <h2 className="lesson-plan-print-section-title">三、教学流程</h2>
                {printModel.teachingFlow.map((step) => (
                  <div key={`flow-${step.index}`} className="lesson-plan-print-flow-step">
                    <h3 className="lesson-plan-print-card-title">
                      {step.index}. {step.phase}（{step.durationMinutes} 分钟）
                    </h3>
                    <div
                      className="lesson-rich-prose"
                      dangerouslySetInnerHTML={{ __html: step.activityHtml }}
                    />
                  </div>
                ))}
              </section>
            ) : null}

            {printModel.notesHtml ? (
              <section className="lesson-plan-print-section">
                <h2 className="lesson-plan-print-section-title">
                  {printModel.teachingFlow.length > 0 ? "教学反思与备注" : "三、教学流程与主教案"}
                </h2>
                <div
                  className="lesson-rich-prose"
                  dangerouslySetInnerHTML={{ __html: printModel.notesHtml }}
                />
              </section>
            ) : null}
          </>
        )}

        {printModel.layeredTiers.length > 0 ? (
          <section className="lesson-plan-print-section">
            <h2 className="lesson-plan-print-section-title">分层教学设计</h2>
            {printModel.layeredTiers.map((tier) => (
              <div key={`tier-${tier.key}`} className="lesson-plan-print-tier">
                <h3 className="lesson-plan-print-card-title">{tier.label}</h3>
                {tier.objectivesHtml.length > 0 ? (
                  <ul className="lesson-plan-print-list">
                    {tier.objectivesHtml.map((html, idx) => (
                      <li key={`tier-obj-${tier.key}-${idx}`} dangerouslySetInnerHTML={{ __html: html }} />
                    ))}
                  </ul>
                ) : null}
                {tier.notesHtml ? (
                  <div
                    className="lesson-rich-prose"
                    dangerouslySetInnerHTML={{ __html: tier.notesHtml }}
                  />
                ) : null}
              </div>
            ))}
          </section>
        ) : null}

        {printModel.exercises.length > 0 ? (
          <section className="lesson-plan-print-section">
            <h2 className="lesson-plan-print-section-title">课堂练习与作业设计</h2>
            {printModel.exercises.map((ex) => (
              <div key={`ex-${ex.index}`} className="lesson-plan-print-exercise">
                <h3 className="lesson-plan-print-card-title">
                  {ex.index}. [{ex.levelLabel}]
                </h3>
                <div
                  className="lesson-rich-prose"
                  dangerouslySetInnerHTML={{ __html: ex.promptHtml }}
                />
                {ex.hintHtml ? (
                  <p
                    className="lesson-plan-print-hint"
                    dangerouslySetInnerHTML={{ __html: `提示：${ex.hintHtml}` }}
                  />
                ) : null}
              </div>
            ))}
          </section>
        ) : null}

        <footer className="lesson-plan-print-footer">
          <span>三元教育活页备课讲义 · {printModel.meta.subject}</span>
          <span>{printTimestamp ? `打印日期：${printTimestamp}` : "A4 讲义打印视图"}</span>
        </footer>
      </article>
      ) : null}
    </div>
  );
}
