import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AlertTriangle,
  BookMarked,
  BookOpen,
  Camera,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardCheck,
  Edit3,
  Filter,
  Loader2,
  Lock,
  MoreHorizontal,
  PenTool,
  Plus,
  Printer,
  RotateCcw,
  Sparkles,
  Trash2,
  Undo2,
  Wrench,
  X,
} from "lucide-react";
import type {
  FsrsRating,
  Locale,
  MistakeDifficulty,
  MistakeMasteryStatus,
  MistakeNotebookItem,
  MistakePreviousFsrsSnapshot,
  MistakeReviewDayCount,
  MistakeReviewStats,
  TextbookChapterNode,
} from "@shared/types";
import { useI18n } from "@/i18n/context";
import { useLazyOverlayMount } from "@/hooks/use-lazy-overlay-mount";
import { matchMistakeSubjectTool } from "@/features/subject-tools/mistake-tool-matcher";
import type { BuiltinSubjectToolId } from "@/features/subject-tools/types";
import {
  ApiError,
  createStudentMistake,
  deleteStudentMistake,
  fetchTextbookDetail,
  fetchTextbooks,
  fetchWorkbenchTextbooks,
  generateStudentMistakePractice,
  getActiveProviderRequestConfig,
  getStudentMistakeReviewStats,
  listDueStudentMistakes,
  listStudentMistakes,
  loadClientAISettings,
  recognizeStudentMistakePhoto,
  reviewStudentMistake,
  submitStudentPracticeSession,
  undoStudentMistakeReview,
  updateStudentMistake,
  type StudentPracticeQuestionItem,
  type StudentPracticeSession,
  type SubmitStudentPracticeResponse,
} from "@/api";
import { isAbortError } from "@/lib/abort";
import type { ProcessedPhotoResult } from "@/lib/image-preprocess";
import { getScrollBehavior } from "@/lib/scroll-behavior";
import { INK_SEED_POOL_SIZE } from "@/lib/ink/react/hooks";
import { hashSeed } from "@/lib/ink/rng";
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
import {
  BarChart,
  type ChartConfig,
} from "@/components/ui/chart";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { FlipCard, FlipCardBack, FlipCardFront, FlipCardTrigger } from "@/components/ui/flip-card";
import {
  IndexCard,
  IndexCardContent,
  IndexCardFooter,
  IndexCardHeader,
  IndexCardTitle,
} from "@/components/ui/index-card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Paper } from "@/components/ui/paper";
import { RichMarkdownMath } from "@/components/ui/rich-markdown-math";
import { Progress } from "@/components/ui/progress";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
import { Seal } from "@/components/ui/seal";
import {
  filterMistakesForWorksheetPreset,
  mistakeItemToWorksheetSnapshot,
  type PrintWorksheetBatchRecord,
} from "@/lib/paper-scan-worksheet-api";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "@/components/ui/sonner";
import { Stamp } from "@/components/ui/stamp";
import { StickyNote, StickyNoteContent, StickyNoteTitle } from "@/components/ui/sticky-note";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tally } from "@/components/ui/tally";
import { Textarea } from "@/components/ui/textarea";
import { formatShortMonthDayTime } from "@/lib/datetime";
import {
  useRoleSandboxWriteGuard,
  WorkbenchSectionSkeleton,
} from "@/features/shared/workbench-primitives";
import type {
  MistakeNavigationFilter,
  StudentTabId,
  TextbookFocusTarget,
  TutorLaunchContext,
} from "./shared";
import {
  useGlobalAssistantExamLocked,
  useRegisterAssistantContext,
} from "@/features/agent/GlobalAssistantContext";
import {
  buildStudentMistakesAssistantContextPatch,
  type StudentKnowledgeGraphFocusContext,
} from "./studentViewAssistantContext";
import type { PendingAgentPrefill, PendingEntityFocus } from "@/lib/agent-store";
import { useAgentWorkspaceRefresh } from "@/lib/use-agent-workspace-refresh";
import { InlineStructuredDraftShell } from "@/features/agent/InlineStructuredDraftShell";
import {
  formatMistakeDiagnosisForRecord,
  MISTAKE_ERROR_TYPE_OPTIONS,
  parseMistakeDiagnosisDraft,
  requestStructuredAIDraft,
  type MistakeDiagnosisDraft,
} from "@/features/agent/structuredDraftParsers";

const StudentKnowledgeGraphView = lazy(() =>
  import("./StudentKnowledgeGraphView").then((m) => ({
    default: m.StudentKnowledgeGraphView,
  })),
);

const LazyMistakePhotoCropper = lazy(() =>
  import("./MistakePhotoCropper").then((m) => ({
    default: m.MistakePhotoCropper,
  })),
);

const LazyPrintableWorksheetDialog = lazy(() =>
  import("@/features/shared/PrintableWorksheetDialog").then((m) => ({
    default: m.PrintableWorksheetDialog,
  })),
);

const LazyWorksheetBackfillDialog = lazy(() =>
  import("@/features/shared/WorksheetBackfillDialog").then((m) => ({
    default: m.WorksheetBackfillDialog,
  })),
);

const LATEX_MATH_PATTERN = /(?:\$\$[\s\S]+?\$\$|\$[^$\n]+\$|\\\([\s\S]+?\\\)|\\\[[\s\S]+?\\\])/;

export function hasMathFormula(text?: string | null): boolean {
  if (!text) return false;
  return LATEX_MATH_PATTERN.test(text);
}

const WEEKDAY_LABELS_ZH = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;

const REVIEW_TREND_CHART_CONFIG: ChartConfig = {
  count: {
    label: "复习题数",
    color: "var(--ll-green, #2b5941)",
  },
};

export type ReviewLast7DayPoint = {
  date: string;
  dayLabel: string;
  count: number;
};

function formatIsoDateToWeekdayZh(dateStr: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!match) return dateStr;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (Number.isNaN(dt.getTime())) return dateStr;
  return WEEKDAY_LABELS_ZH[dt.getUTCDay()] ?? dateStr;
}

export function buildReviewLast7DaysChartData(
  last7Days: MistakeReviewDayCount[] | undefined | null,
  reviewedToday: number,
  now: Date = new Date(),
): ReviewLast7DayPoint[] {
  const safeReviewedToday = Math.max(0, reviewedToday);
  if (Array.isArray(last7Days) && last7Days.length > 0) {
    const slice = last7Days.slice(-7);
    return slice.map((entry, idx) => ({
      date: entry.date,
      dayLabel: formatIsoDateToWeekdayZh(entry.date),
      count: idx === slice.length - 1 ? safeReviewedToday : Math.max(0, entry.count ?? 0),
    }));
  }

  const points: ReviewLast7DayPoint[] = [];
  for (let offset = 6; offset >= 0; offset -= 1) {
    const dt = new Date(now.getTime() - offset * 24 * 60 * 60 * 1000);
    const yyyy = dt.getFullYear();
    const mm = String(dt.getMonth() + 1).padStart(2, "0");
    const dd = String(dt.getDate()).padStart(2, "0");
    const iso = `${yyyy}-${mm}-${dd}`;
    points.push({
      date: iso,
      dayLabel: WEEKDAY_LABELS_ZH[dt.getDay()] ?? iso,
      count: offset === 0 ? safeReviewedToday : 0,
    });
  }
  return points;
}

interface QuickPasteStemBarProps {
  examLocked: boolean;
  onOpenInlineDraft: (prefillStem?: string, openPhoto?: boolean) => void;
}

const QuickPasteStemBar = memo(function QuickPasteStemBar({
  examLocked,
  onOpenInlineDraft,
}: QuickPasteStemBarProps) {
  const [quickPasteText, setQuickPasteText] = useState("");

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!quickPasteText.trim()) return;
        onOpenInlineDraft(quickPasteText);
        setQuickPasteText("");
      }}
      className="flex flex-wrap items-center gap-2 rounded-sm border border-line-soft bg-paper-shade/35 p-2.5"
    >
      <Input
        value={quickPasteText}
        onChange={(e) => setQuickPasteText(e.target.value)}
        onPaste={(e) => {
          const pasted = e.clipboardData?.getData("text")?.trim();
          if (pasted && pasted.length >= 6) {
            e.preventDefault();
            onOpenInlineDraft(pasted);
            setQuickPasteText("");
          }
        }}
        placeholder="粘贴或输入题干，快速生成草稿卡"
        className="w-full text-sm sm:w-auto sm:min-w-[220px] sm:flex-1"
        aria-label="粘贴题干快速建卡"
        data-testid="quick-paste-stem-input"
      />
      <Button
        type="submit"
        size="sm"
        variant="outline"
        disabled={!quickPasteText.trim()}
        data-testid="quick-paste-stem-submit"
      >
        <Sparkles className="size-3.5" />
        <span>生成草稿卡</span>
      </Button>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        disabled={examLocked}
        data-testid="quick-photo-mistake-btn"
        title={
          examLocked
            ? "考试锁定期间已暂停拍照识题"
            : "拍照或上传错题图片并在草稿卡内自动识别"
        }
        onClick={() => onOpenInlineDraft(quickPasteText, true)}
      >
        <Camera className="size-3.5 text-ink-you" />
        <span>拍照建卡</span>
      </Button>
    </form>
  );
});

const SUBJECT_CODE_ALIASES: Record<string, string[]> = {
  math: ["数学", "mathematics", "math"],
  physics: ["物理", "physics"],
  chemistry: ["化学", "chemistry"],
  chinese: ["语文", "chinese"],
  english: ["英语", "english"],
  biology: ["生物", "biology"],
  history: ["历史", "history"],
  geography: ["地理", "geography"],
  politics: ["道德与法治", "政治", "道法", "politics", "morality and law"],
};

function extractNormalizedSubjectTokens(raw: string): Set<string> {
  const tokens = new Set<string>();
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return tokens;
  tokens.add(trimmed);
  for (const part of trimmed.split("/")) {
    const seg = part.trim();
    if (seg) tokens.add(seg);
  }
  for (const [code, aliases] of Object.entries(SUBJECT_CODE_ALIASES)) {
    if (tokens.has(code) || aliases.some((alias) => tokens.has(alias))) {
      tokens.add(code);
      for (const alias of aliases) tokens.add(alias);
    }
  }
  return tokens;
}

export function matchesBilingualSubject(mistakeSubject: string, filterSubject: string): boolean {
  const trimmedFilter = filterSubject.trim();
  if (!trimmedFilter || trimmedFilter === "all") return true;
  const filterTokens = extractNormalizedSubjectTokens(trimmedFilter);
  const mistakeTokens = extractNormalizedSubjectTokens(mistakeSubject);
  for (const tok of filterTokens) {
    if (mistakeTokens.has(tok)) return true;
  }
  return false;
}

export function matchesKnowledgePointFilter(
  mistakeKnowledgePoint: string,
  filterKnowledgePoint: string,
): boolean {
  const trimmedFilter = filterKnowledgePoint.trim().toLowerCase();
  if (!trimmedFilter) return true;
  const trimmedMistake = mistakeKnowledgePoint.trim().toLowerCase();
  if (!trimmedMistake) return false;
  if (trimmedMistake === trimmedFilter) return true;
  const mistakeParts = trimmedMistake
    .split("/")
    .map((p) => p.trim())
    .filter(Boolean);
  const filterParts = trimmedFilter
    .split("/")
    .map((p) => p.trim())
    .filter(Boolean);
  return filterParts.some((fp) => mistakeParts.includes(fp));
}

export interface StudentMistakesViewProps {
  userId?: string | null;
  studentId?: string | null;
  studentName?: string | null;
  isExamLocked?: boolean;
  initialMode?: "catalog" | "review" | "knowledge";
  onClearInitialMode?: () => void;
  initialFilter?: MistakeNavigationFilter | null;
  onClearInitialFilter?: () => void;
  pendingAgentPrefill?: PendingAgentPrefill | null;
  onClearPendingPrefill?: () => void;
  pendingEntityFocus?: PendingEntityFocus | null;
  onClearEntityFocus?: () => void;
  onLaunchTutor?: (ctx: TutorLaunchContext) => void;
  onNavigateTab?: (tab: StudentTabId) => void;
  onOpenTextbook?: (target: TextbookFocusTarget) => void;
  onOpenSubjectTool?: (
    toolId: BuiltinSubjectToolId,
    context?: { subject?: string; title?: string },
  ) => void;
  onRefreshHub?: () => void;
}

interface LastUndoRecord {
  mistakeId: string;
  reviewLogId: string;
  previousSnapshot: MistakePreviousFsrsSnapshot;
  mistakeTitle: string;
}

interface CardPracticeState {
  open: boolean;
  loading: boolean;
  submitting: boolean;
  session: StudentPracticeSession | null;
  answers: Record<string, string>;
  result: SubmitStudentPracticeResponse | null;
  error: string | null;
  showHintIds: Record<string, boolean>;
}

interface InlineMistakeDraft {
  editingId?: string | null;
  subject: string;
  knowledgePoint: string;
  questionText: string;
  studentAnswer: string;
  correctAnswer: string;
  errorReason: string;
  difficulty: MistakeDifficulty;
  notes: string;
  textbookId: string;
  chapterId: string;
  sourcePage: string;
  autoDetectedHint: string | null;
  showPhotoCropper: boolean;
  showAdvancedFields: boolean;
  subjectTouched?: boolean;
}

interface TextbookSelectOption {
  id: string;
  title: string;
}

interface ChapterSelectOption {
  id: string;
  label: string;
  startPage?: number | null;
}

const NONE_SELECT_VALUE = "__none__";

export function flattenTextbookChapterOptions(
  nodes: TextbookChapterNode[] | undefined,
  depth = 0,
): ChapterSelectOption[] {
  if (!nodes || nodes.length === 0) return [];
  const result: ChapterSelectOption[] = [];
  for (const node of nodes) {
    const prefix = depth > 0 ? "　".repeat(depth) : "";
    const codePart = node.code?.trim() ? `${node.code.trim()} ` : "";
    const titlePart = node.titleZh?.trim() || node.titleEn?.trim() || node.id;
    const pagePart =
      typeof node.startPage === "number" && node.startPage > 0 ? ` (第${node.startPage}页)` : "";
    result.push({
      id: node.id,
      label: `${prefix}${codePart}${titlePart}${pagePart}`,
      startPage: node.startPage ?? null,
    });
    if (node.children && node.children.length > 0) {
      result.push(...flattenTextbookChapterOptions(node.children, depth + 1));
    }
  }
  return result;
}

export function parseOptionalPositivePage(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return parsed;
}

export function formatMistakeTextbookSourceLabel(
  item: Pick<
    MistakeNotebookItem,
    | "textbookId"
    | "chapterId"
    | "sourcePage"
    | "textbookTitle"
    | "textbookTitleEn"
    | "chapterTitle"
    | "chapterTitleEn"
  >,
  locale: Locale = "zh-CN",
): string | null {
  const tbTitle =
    (locale === "en" ? item.textbookTitleEn || item.textbookTitle : item.textbookTitle || item.textbookTitleEn)?.trim() ||
    "";
  const chTitle =
    (locale === "en" ? item.chapterTitleEn || item.chapterTitle : item.chapterTitle || item.chapterTitleEn)?.trim() ||
    "";
  const pageNum =
    typeof item.sourcePage === "number" && Number.isFinite(item.sourcePage) && item.sourcePage > 0
      ? Math.floor(item.sourcePage)
      : null;

  const parts: string[] = [];
  if (tbTitle) {
    parts.push(tbTitle);
  } else if (item.textbookId) {
    parts.push(locale === "en" ? "Linked Textbook" : "已关联教材");
  }
  if (chTitle) {
    parts.push(chTitle);
  } else if (item.chapterId) {
    parts.push(locale === "en" ? "Linked Chapter" : "已关联章节");
  }
  if (pageNum) {
    parts.push(locale === "en" ? `p. ${pageNum}` : `第 ${pageNum} 页`);
  }
  return parts.length > 0 ? parts.join(" · ") : null;
}

const DIFFICULTY_CYCLE: MistakeDifficulty[] = ["easy", "medium", "hard"];
export const CATALOG_PAGE_SIZE = 24;

const LIGHTWEIGHT_TAG_OUTLINE_CLASS =
  "inline-flex h-6 w-fit shrink-0 items-center justify-center rounded-sm border border-line bg-paper px-2.5 font-hand text-sm leading-none font-bold whitespace-nowrap text-ink select-none";

const LIGHTWEIGHT_TAG_SECONDARY_CLASS =
  "inline-flex h-6 w-fit shrink-0 cursor-pointer items-center justify-center rounded-sm border border-line-soft bg-paper-shade px-2.5 font-hand text-sm leading-none font-bold whitespace-nowrap text-ink transition-colors hover:border-ink-you/60 select-none";

const LIGHTWEIGHT_CARD_ACTION_OUTLINE_CLASS =
  "inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-sm border border-line bg-paper px-3 font-hand text-[15px] font-bold whitespace-nowrap text-ink transition-[background-color,border-color,transform] hover:border-ink-you/60 hover:bg-paper-shade active:scale-[0.98] motion-reduce:active:scale-100 [[data-motion=reduced]_&]:active:scale-100 focus-visible:ring-2 focus-visible:ring-pencil-mark focus-visible:ring-offset-1 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50";

const LIGHTWEIGHT_CARD_ACTION_GHOST_CLASS =
  "inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-sm border border-transparent px-2.5 font-hand text-[15px] font-bold whitespace-nowrap text-ink transition-[background-color,border-color,transform] hover:border-line-soft hover:bg-paper-shade active:scale-[0.98] motion-reduce:active:scale-100 [[data-motion=reduced]_&]:active:scale-100 focus-visible:ring-2 focus-visible:ring-pencil-mark focus-visible:ring-offset-1 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50";

function renderDiagnosisDraftEditor(
  draft: MistakeDiagnosisDraft,
  updateDraft: (
    updater: MistakeDiagnosisDraft | ((prev: MistakeDiagnosisDraft) => MistakeDiagnosisDraft),
  ) => void,
  idPrefix: string,
) {
  return (
    <div className="space-y-2.5 text-xs">
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor={`${idPrefix}-error-type`} className="text-xs font-bold text-ink">
            错误类型
          </Label>
          <Select
            value={
              MISTAKE_ERROR_TYPE_OPTIONS.includes(
                draft.errorType as (typeof MISTAKE_ERROR_TYPE_OPTIONS)[number],
              )
                ? draft.errorType
                : "思路断层"
            }
            onValueChange={(v) => updateDraft((prev) => ({ ...prev, errorType: v }))}
          >
            <SelectTrigger id={`${idPrefix}-error-type`} className="h-8 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {MISTAKE_ERROR_TYPE_OPTIONS.map((opt) => (
                <SelectItem key={opt} value={opt}>
                  {opt}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1">
          <Label htmlFor={`${idPrefix}-tags`} className="text-xs font-bold text-ink">
            知识点标签（顿号或逗号分隔）
          </Label>
          <Input
            id={`${idPrefix}-tags`}
            value={draft.knowledgeTags.join("、")}
            onChange={(e) => {
              const tags = e.target.value
                .split(/[、，,]+/)
                .map((t) => t.trim())
                .filter(Boolean);
              updateDraft((prev) => ({ ...prev, knowledgeTags: tags }));
            }}
            className="h-8 text-xs"
            placeholder="例如：二次函数、配方法"
          />
        </div>
      </div>

      {draft.knowledgeTags.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {draft.knowledgeTags.map((tag, idx) => (
            <Badge key={`${tag}-${idx}`} variant="secondary" className="text-xs">
              #{tag}
            </Badge>
          ))}
        </div>
      ) : null}

      <div className="space-y-1">
        <Label htmlFor={`${idPrefix}-root-cause`} className="text-xs font-bold text-ink">
          根因剖析
        </Label>
        <Textarea
          id={`${idPrefix}-root-cause`}
          rows={2}
          value={draft.rootCause}
          onChange={(e) => updateDraft((prev) => ({ ...prev, rootCause: e.target.value }))}
          className="text-xs"
        />
      </div>

      <div className="space-y-1">
        <Label htmlFor={`${idPrefix}-review`} className="text-xs font-bold text-ink">
          复习与变式建议
        </Label>
        <Textarea
          id={`${idPrefix}-review`}
          rows={2}
          value={draft.reviewSuggestions}
          onChange={(e) =>
            updateDraft((prev) => ({ ...prev, reviewSuggestions: e.target.value }))
          }
          className="text-xs"
        />
      </div>
    </div>
  );
}

export interface MistakeCatalogCardProps {
  item: MistakeNotebookItem;
  practiceState?: CardPracticeState;
  diagnoseNonce: number;
  menuOpen: boolean;
  savingDifficulty: boolean;
  effectiveExamLocked: boolean;
  isExamLocked?: boolean;
  hasLaunchTutor: boolean;
  hasOpenTextbook?: boolean;
  hasOpenSubjectTool?: boolean;
  textbookOptions?: TextbookSelectOption[];
  chaptersByTextbookId?: Record<string, ChapterSelectOption[]>;
  onEnsureTextbookOptions?: () => void;
  onEnsureTextbookChapters?: (textbookId: string) => void;
  onOpenTextbook?: (target: TextbookFocusTarget) => void;
  onOpenSubjectTool?: (
    toolId: BuiltinSubjectToolId,
    context?: { subject?: string; title?: string },
  ) => void;
  guardWrite: (actionLabel: string) => boolean;
  onItemUpdated: (updated: MistakeNotebookItem) => void;
  onCycleDifficulty: (item: MistakeNotebookItem) => void;
  onOpenOrTogglePractice: (item: MistakeNotebookItem, forceRegenerate?: boolean) => void;
  onClosePractice: (itemId: string) => void;
  onTogglePracticeHint: (itemId: string, questionId: string) => void;
  onUpdatePracticeAnswer: (itemId: string, questionId: string, answer: string) => void;
  onSubmitPractice: (item: MistakeNotebookItem) => void;
  onToggleMastered: (item: MistakeNotebookItem) => void;
  onToggleMenu: (itemId: string) => void;
  onCloseMenu: () => void;
  onTriggerDiagnose: (itemId: string) => void;
  onEditDetail?: (item: MistakeNotebookItem) => void;
  onAfterFullEdit?: () => void;
  onLaunchTutor: (ctx: TutorLaunchContext) => void;
  onDeleteRequest: (item: MistakeNotebookItem) => void;
  onRequestDiagnosisDraft: (
    params: {
      subject: string;
      knowledgePoint: string;
      questionText: string;
      studentAnswer: string;
      correctAnswer: string;
    },
    helpers: { signal: AbortSignal; setProgressText: (text: string) => void },
  ) => Promise<MistakeDiagnosisDraft>;
  onConfirmCardDiagnosis: (
    item: MistakeNotebookItem,
    draft: MistakeDiagnosisDraft,
  ) => Promise<void>;
}

export const MistakeCatalogCard = memo(function MistakeCatalogCard({
  item,
  practiceState,
  diagnoseNonce,
  menuOpen,
  savingDifficulty,
  effectiveExamLocked,
  isExamLocked,
  hasLaunchTutor,
  hasOpenTextbook = false,
  hasOpenSubjectTool = false,
  textbookOptions = [],
  chaptersByTextbookId = {},
  onEnsureTextbookOptions,
  onEnsureTextbookChapters,
  onOpenTextbook,
  onOpenSubjectTool,
  guardWrite,
  onItemUpdated,
  onCycleDifficulty,
  onOpenOrTogglePractice,
  onClosePractice,
  onTogglePracticeHint,
  onUpdatePracticeAnswer,
  onSubmitPractice,
  onToggleMastered,
  onToggleMenu,
  onCloseMenu,
  onTriggerDiagnose,
  onAfterFullEdit,
  onLaunchTutor,
  onDeleteRequest,
  onRequestDiagnosisDraft,
  onConfirmCardDiagnosis,
}: MistakeCatalogCardProps) {
  const { locale } = useI18n();
  // 下沉至单卡的行内编辑草稿态，按键输入仅触发当前单卡重渲染
  const [inlineKpEditing, setInlineKpEditing] = useState(false);
  const [inlineKpDraft, setInlineKpDraft] = useState("");
  const [savingInlineKp, setSavingInlineKp] = useState(false);
  const cancelInlineKpRef = useRef(false);
  const savingInlineKpRef = useRef(false);

  const [inlineErrorReasonEditing, setInlineErrorReasonEditing] = useState(false);
  const [inlineErrorReasonDraft, setInlineErrorReasonDraft] = useState("");
  const [savingInlineErrorReason, setSavingInlineErrorReason] = useState(false);
  const cancelInlineErrorReasonRef = useRef(false);
  const savingInlineErrorReasonRef = useRef(false);

  const [inlineNoteEditing, setInlineNoteEditing] = useState(false);
  const [inlineNoteDraft, setInlineNoteDraft] = useState("");
  const [savingInlineNote, setSavingInlineNote] = useState(false);
  const cancelInlineNoteRef = useRef(false);
  const savingInlineNoteRef = useRef(false);

  // 原位完整编辑态：点击菜单「编辑详情」在当前卡片内直接展开，不滚回顶部
  const [fullEditOpen, setFullEditOpen] = useState(false);
  const [savingFullEdit, setSavingFullEdit] = useState(false);
  const [fullEditDraft, setFullEditDraft] = useState<{
    subject: string;
    difficulty: MistakeDifficulty;
    knowledgePoint: string;
    questionText: string;
    studentAnswer: string;
    correctAnswer: string;
    errorReason: string;
    notes: string;
    textbookId: string;
    chapterId: string;
    sourcePage: string;
  }>({
    subject: item.subject,
    difficulty: item.difficulty,
    knowledgePoint: item.knowledgePoint,
    questionText: item.questionText,
    studentAnswer: item.studentAnswer,
    correctAnswer: item.correctAnswer,
    errorReason: item.errorReason,
    notes: item.notes,
    textbookId: item.textbookId ?? "",
    chapterId: item.chapterId ?? "",
    sourcePage:
      typeof item.sourcePage === "number" && item.sourcePage > 0 ? String(item.sourcePage) : "",
  });

  const startFullEdit = () => {
    setInlineKpEditing(false);
    setInlineErrorReasonEditing(false);
    setInlineNoteEditing(false);
    const nextTextbookId = item.textbookId ?? "";
    setFullEditDraft({
      subject: item.subject || "数学",
      difficulty: item.difficulty || "medium",
      knowledgePoint: item.knowledgePoint || "",
      questionText: item.questionText || "",
      studentAnswer: item.studentAnswer || "",
      correctAnswer: item.correctAnswer || "",
      errorReason: item.errorReason || "",
      notes: item.notes || "",
      textbookId: nextTextbookId,
      chapterId: item.chapterId ?? "",
      sourcePage:
        typeof item.sourcePage === "number" && item.sourcePage > 0 ? String(item.sourcePage) : "",
    });
    onEnsureTextbookOptions?.();
    if (nextTextbookId) {
      onEnsureTextbookChapters?.(nextTextbookId);
    }
    setFullEditOpen(true);
  };

  const cancelFullEdit = () => {
    setFullEditOpen(false);
  };

  const commitFullEdit = async (e: React.SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (savingFullEdit) return;
    const questionText = fullEditDraft.questionText.trim();
    if (!questionText) {
      toast.error("请填写错题题干内容");
      return;
    }
    if (!guardWrite("编辑错题笔记")) return;

    const subject = fullEditDraft.subject.trim() || "数学";
    const knowledgePoint = fullEditDraft.knowledgePoint.trim() || `${subject}易错点`;
    const nextTextbookId = fullEditDraft.textbookId.trim() || null;
    const nextChapterId = nextTextbookId ? fullEditDraft.chapterId.trim() || null : null;
    const nextSourcePage = nextTextbookId
      ? parseOptionalPositivePage(fullEditDraft.sourcePage)
      : null;
    setSavingFullEdit(true);
    try {
      const res = await updateStudentMistake(item.id, {
        subject,
        difficulty: fullEditDraft.difficulty,
        knowledgePoint,
        questionText,
        studentAnswer: fullEditDraft.studentAnswer.trim(),
        correctAnswer: fullEditDraft.correctAnswer.trim(),
        errorReason: fullEditDraft.errorReason.trim(),
        notes: fullEditDraft.notes.trim(),
        textbookId: nextTextbookId,
        chapterId: nextChapterId,
        sourcePage: nextSourcePage,
      });
      onItemUpdated(res.mistake);
      onAfterFullEdit?.();
      setFullEditOpen(false);
      toast.success("已更新错题详情");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存错题详情失败");
    } finally {
      setSavingFullEdit(false);
    }
  };

  const startInlineKpEdit = () => {
    cancelInlineKpRef.current = false;
    setInlineKpEditing(true);
    setInlineKpDraft(item.knowledgePoint ?? "");
  };

  const cancelInlineKpEdit = () => {
    cancelInlineKpRef.current = true;
    setInlineKpEditing(false);
    setInlineKpDraft("");
  };

  const commitInlineKpEdit = async () => {
    if (cancelInlineKpRef.current) {
      cancelInlineKpRef.current = false;
      return;
    }
    if (savingInlineKpRef.current || !inlineKpEditing) return;

    const nextKp = inlineKpDraft.trim();
    const prevKp = (item.knowledgePoint ?? "").trim();
    if (!nextKp || nextKp === prevKp) {
      setInlineKpEditing(false);
      return;
    }
    if (!guardWrite("原位更新知识点")) {
      setInlineKpEditing(false);
      return;
    }

    savingInlineKpRef.current = true;
    setSavingInlineKp(true);
    try {
      const res = await updateStudentMistake(item.id, { knowledgePoint: nextKp });
      onItemUpdated(res.mistake);
      setInlineKpEditing(false);
      toast.success("已更新知识点标签");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存知识点失败");
    } finally {
      savingInlineKpRef.current = false;
      setSavingInlineKp(false);
    }
  };

  const startInlineErrorReasonEdit = () => {
    cancelInlineErrorReasonRef.current = false;
    setInlineErrorReasonEditing(true);
    setInlineErrorReasonDraft(item.errorReason ?? "");
  };

  const cancelInlineErrorReasonEdit = () => {
    cancelInlineErrorReasonRef.current = true;
    setInlineErrorReasonEditing(false);
    setInlineErrorReasonDraft("");
  };

  const commitInlineErrorReasonEdit = async () => {
    if (cancelInlineErrorReasonRef.current) {
      cancelInlineErrorReasonRef.current = false;
      return;
    }
    if (savingInlineErrorReasonRef.current || !inlineErrorReasonEditing) return;

    const nextReason = inlineErrorReasonDraft.trim();
    const prevReason = (item.errorReason ?? "").trim();
    if (nextReason === prevReason) {
      setInlineErrorReasonEditing(false);
      return;
    }
    if (!guardWrite("原位更新错因归类")) {
      setInlineErrorReasonEditing(false);
      return;
    }

    savingInlineErrorReasonRef.current = true;
    setSavingInlineErrorReason(true);
    try {
      const res = await updateStudentMistake(item.id, { errorReason: nextReason });
      onItemUpdated(res.mistake);
      setInlineErrorReasonEditing(false);
      toast.success("已更新错因归类");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存错因失败");
    } finally {
      savingInlineErrorReasonRef.current = false;
      setSavingInlineErrorReason(false);
    }
  };

  const startInlineReflectionEdit = () => {
    cancelInlineNoteRef.current = false;
    setInlineNoteEditing(true);
    setInlineNoteDraft(item.notes ?? "");
  };

  const cancelInlineReflectionEdit = () => {
    cancelInlineNoteRef.current = true;
    setInlineNoteEditing(false);
    setInlineNoteDraft("");
  };

  const commitInlineReflectionEdit = async () => {
    if (cancelInlineNoteRef.current) {
      cancelInlineNoteRef.current = false;
      return;
    }
    if (savingInlineNoteRef.current || !inlineNoteEditing) return;

    const nextNotes = inlineNoteDraft.trim();
    const prevNotes = (item.notes ?? "").trim();
    if (nextNotes === prevNotes) {
      setInlineNoteEditing(false);
      return;
    }

    if (!guardWrite("原位更新个人反思")) {
      setInlineNoteEditing(false);
      return;
    }

    savingInlineNoteRef.current = true;
    setSavingInlineNote(true);
    try {
      const res = await updateStudentMistake(item.id, { notes: nextNotes });
      onItemUpdated(res.mistake);
      setInlineNoteEditing(false);
      toast.success("已更新个人反思");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存个人反思失败");
    } finally {
      savingInlineNoteRef.current = false;
      setSavingInlineNote(false);
    }
  };

  const textbookSourceLabel = formatMistakeTextbookSourceLabel(item, locale);
  const canJumpToTextbook = Boolean(
    hasOpenTextbook &&
      onOpenTextbook &&
      (item.textbookId || item.chapterId || (typeof item.sourcePage === "number" && item.sourcePage > 0)),
  );
  const matchedSubjectTool = useMemo(
    () =>
      matchMistakeSubjectTool({
        subject: item.subject,
        knowledgePoint: item.knowledgePoint,
      }),
    [item.knowledgePoint, item.subject],
  );
  const canOpenSubjectTool = Boolean(
    !effectiveExamLocked &&
      hasOpenSubjectTool &&
      onOpenSubjectTool &&
      matchedSubjectTool,
  );
  const handleJumpToTextbook = () => {
    if (!canJumpToTextbook || !onOpenTextbook) return;
    onOpenTextbook({
      textbookId: item.textbookId ?? undefined,
      chapterId: item.chapterId ?? undefined,
      pageNumber: item.sourcePage ?? undefined,
      entityLabel: textbookSourceLabel ?? item.knowledgePoint,
    });
  };
  const fullEditChapterOptions = fullEditDraft.textbookId
    ? chaptersByTextbookId[fullEditDraft.textbookId] ?? []
    : [];

  return (
    <div
      data-testid={`mistake-catalog-card-${item.id}`}
      style={{ contentVisibility: "auto", containIntrinsicSize: "auto 320px" }}
    >
      <IndexCard
        seed={`mistake-card-pool-${hashSeed(item.id) % INK_SEED_POOL_SIZE}`}
        data-mistake-id={item.id}
        rules="none"
        hole
      >
        <IndexCardHeader className="h-auto min-h-[49px] flex-row items-start justify-between gap-2 pt-2 pb-2.5">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className={LIGHTWEIGHT_TAG_OUTLINE_CLASS}>{item.subject}</span>
              <button
                type="button"
                disabled={savingDifficulty}
                data-testid={`inline-difficulty-trigger-${item.id}`}
                title="点击循环切换难度标签（基础 / 中等 / 进阶）"
                onClick={() => onCycleDifficulty(item)}
                className="inline-flex items-center rounded-sm transition-transform active:scale-[0.98] focus-visible:ring-2 focus-visible:ring-ink-you focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50"
              >
                <span className={LIGHTWEIGHT_TAG_SECONDARY_CLASS}>
                  {DIFFICULTY_LABELS[item.difficulty]}
                </span>
              </button>
            </div>
            {inlineKpEditing ? (
              <Input
                id={`inline-kp-${item.id}`}
                value={inlineKpDraft}
                autoFocus
                disabled={savingInlineKp}
                data-testid={`inline-kp-input-${item.id}`}
                aria-label="行内编辑知识点"
                placeholder="输入知识点名称..."
                className="h-7 text-xs font-semibold"
                onChange={(e) => setInlineKpDraft(e.target.value)}
                onBlur={() => void commitInlineKpEdit()}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    cancelInlineKpEdit();
                  } else if (e.key === "Enter" && !e.nativeEvent?.isComposing) {
                    e.preventDefault();
                    void commitInlineKpEdit();
                  }
                }}
              />
            ) : (
              <button
                type="button"
                onClick={startInlineKpEdit}
                data-testid={`inline-kp-trigger-${item.id}`}
                title="点击行内编辑知识点"
                className="group flex max-w-full items-center gap-1 rounded-sm text-left transition-[color,transform] hover:text-ink-you active:scale-[0.98] focus-visible:ring-2 focus-visible:ring-ink-you focus-visible:outline-none"
              >
                <IndexCardTitle className="font-hand text-base leading-snug font-bold text-ink group-hover:text-ink-you">
                  {item.knowledgePoint}
                </IndexCardTitle>
                <Edit3 className="size-3 shrink-0 text-ink-muted opacity-0 transition-opacity group-hover:opacity-100" />
              </button>
            )}
            {textbookSourceLabel ? (
              canJumpToTextbook ? (
                <button
                  type="button"
                  data-testid={`mistake-textbook-source-${item.id}`}
                  title="点击在应用内翻回教材原页"
                  onClick={handleJumpToTextbook}
                  className="inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-sm border border-ink-you/30 bg-ink-you/8 px-2 py-0.5 text-left text-xs font-medium text-ink-you transition-colors hover:border-ink-you/60 hover:bg-ink-you/15 focus-visible:ring-2 focus-visible:ring-ink-you focus-visible:outline-none"
                >
                  <BookOpen className="size-3 shrink-0" />
                  <span className="truncate">{textbookSourceLabel}</span>
                </button>
              ) : (
                <span
                  data-testid={`mistake-textbook-source-${item.id}`}
                  className="inline-flex max-w-full items-center gap-1.5 rounded-sm border border-line-soft bg-paper-shade/60 px-2 py-0.5 text-xs text-ink-soft"
                >
                  <BookOpen className="size-3 shrink-0 text-ink-you" />
                  <span className="truncate">{textbookSourceLabel}</span>
                </span>
              )
            ) : null}
          </div>
          <Stamp
            text={getMistakeMasteryStampText(item.masteryStatus, locale)}
            shape="rect"
            ink={
              item.masteryStatus === "mastered"
                ? "green"
                : item.masteryStatus === "reviewing"
                  ? "ink-you"
                  : "red"
            }
            w={74}
            h={26}
            tilt={-3}
            seed={`m-stamp-${item.masteryStatus}`}
          />
        </IndexCardHeader>

        <IndexCardContent className="space-y-2 pt-2 text-sm">
          {fullEditOpen ? (
            <form
              data-testid={`mistake-card-full-edit-form-${item.id}`}
              onSubmit={(e) => void commitFullEdit(e)}
              className="space-y-3 rounded-sm border border-line bg-paper-shade/35 p-3"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-hand text-sm font-bold text-ink">原位编辑错题详情</span>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-6 px-2 text-xs text-ink-muted"
                  onClick={cancelFullEdit}
                >
                  收起
                </Button>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor={`card-edit-subject-${item.id}`} className="text-xs text-ink-muted">
                    学科
                  </Label>
                  <Input
                    id={`card-edit-subject-${item.id}`}
                    data-testid={`mistake-card-edit-subject-${item.id}`}
                    value={fullEditDraft.subject}
                    disabled={savingFullEdit}
                    onChange={(e) =>
                      setFullEditDraft((prev) => ({ ...prev, subject: e.target.value }))
                    }
                    className="h-8 text-xs"
                    placeholder="如：数学 / 物理 / 英语"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor={`card-edit-difficulty-${item.id}`} className="text-xs text-ink-muted">
                    难度
                  </Label>
                  <Select
                    value={fullEditDraft.difficulty}
                    disabled={savingFullEdit}
                    onValueChange={(v) =>
                      setFullEditDraft((prev) => ({
                        ...prev,
                        difficulty: v as MistakeDifficulty,
                      }))
                    }
                  >
                    <SelectTrigger
                      id={`card-edit-difficulty-${item.id}`}
                      data-testid={`mistake-card-edit-difficulty-${item.id}`}
                      className="h-8 text-xs"
                      aria-label="错题难度"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="easy">基础</SelectItem>
                      <SelectItem value="medium">中等</SelectItem>
                      <SelectItem value="hard">进阶</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="space-y-1">
                <Label htmlFor={`card-edit-kp-${item.id}`} className="text-xs text-ink-muted">
                  知识点
                </Label>
                <Input
                  id={`card-edit-kp-${item.id}`}
                  data-testid={`mistake-card-edit-kp-${item.id}`}
                  value={fullEditDraft.knowledgePoint}
                  disabled={savingFullEdit}
                  onChange={(e) =>
                    setFullEditDraft((prev) => ({ ...prev, knowledgePoint: e.target.value }))
                  }
                  className="h-8 text-xs"
                  placeholder="填写对应知识点..."
                />
              </div>

              <div className="space-y-1">
                <Label htmlFor={`card-edit-question-${item.id}`} className="text-xs text-ink-muted">
                  题干内容
                </Label>
                <Textarea
                  id={`card-edit-question-${item.id}`}
                  data-testid={`mistake-card-edit-question-${item.id}`}
                  rows={3}
                  value={fullEditDraft.questionText}
                  disabled={savingFullEdit}
                  onChange={(e) =>
                    setFullEditDraft((prev) => ({ ...prev, questionText: e.target.value }))
                  }
                  className="text-xs"
                  placeholder="输入或修正错题题干..."
                />
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label
                    htmlFor={`card-edit-student-answer-${item.id}`}
                    className="text-xs text-ink-muted"
                  >
                    我的作答
                  </Label>
                  <Input
                    id={`card-edit-student-answer-${item.id}`}
                    data-testid={`mistake-card-edit-student-answer-${item.id}`}
                    value={fullEditDraft.studentAnswer}
                    disabled={savingFullEdit}
                    onChange={(e) =>
                      setFullEditDraft((prev) => ({ ...prev, studentAnswer: e.target.value }))
                    }
                    className="h-8 text-xs"
                    placeholder="当时的作答..."
                  />
                </div>
                <div className="space-y-1">
                  <Label
                    htmlFor={`card-edit-correct-answer-${item.id}`}
                    className="text-xs text-ink-muted"
                  >
                    参考答案
                  </Label>
                  <Input
                    id={`card-edit-correct-answer-${item.id}`}
                    data-testid={`mistake-card-edit-correct-answer-${item.id}`}
                    value={fullEditDraft.correctAnswer}
                    disabled={savingFullEdit}
                    onChange={(e) =>
                      setFullEditDraft((prev) => ({ ...prev, correctAnswer: e.target.value }))
                    }
                    className="h-8 text-xs"
                    placeholder="正确解答或答案..."
                  />
                </div>
              </div>

              <div className="space-y-1">
                <Label
                  htmlFor={`card-edit-error-reason-${item.id}`}
                  className="text-xs text-ink-muted"
                >
                  错因归类
                </Label>
                <Input
                  id={`card-edit-error-reason-${item.id}`}
                  data-testid={`mistake-card-edit-error-reason-${item.id}`}
                  value={fullEditDraft.errorReason}
                  disabled={savingFullEdit}
                  onChange={(e) =>
                    setFullEditDraft((prev) => ({ ...prev, errorReason: e.target.value }))
                  }
                  className="h-8 text-xs"
                  placeholder="分析出错原因..."
                />
              </div>

              <div className="space-y-1">
                <Label htmlFor={`card-edit-notes-${item.id}`} className="text-xs text-ink-muted">
                  个人反思
                </Label>
                <Textarea
                  id={`card-edit-notes-${item.id}`}
                  data-testid={`mistake-card-edit-notes-${item.id}`}
                  rows={2}
                  value={fullEditDraft.notes}
                  disabled={savingFullEdit}
                  onChange={(e) =>
                    setFullEditDraft((prev) => ({ ...prev, notes: e.target.value }))
                  }
                  className="text-xs"
                  placeholder="写下避坑提醒与复习反思..."
                />
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <div className="space-y-1">
                  <Label
                    htmlFor={`card-edit-textbook-${item.id}`}
                    className="text-xs text-ink-muted"
                  >
                    关联教材
                  </Label>
                  <Select
                    value={fullEditDraft.textbookId || NONE_SELECT_VALUE}
                    disabled={savingFullEdit}
                    onValueChange={(v) => {
                      const nextTb = v === NONE_SELECT_VALUE ? "" : v;
                      setFullEditDraft((prev) => ({
                        ...prev,
                        textbookId: nextTb,
                        chapterId: "",
                        sourcePage: nextTb ? prev.sourcePage : "",
                      }));
                      if (nextTb) {
                        onEnsureTextbookChapters?.(nextTb);
                      }
                    }}
                  >
                    <SelectTrigger
                      id={`card-edit-textbook-${item.id}`}
                      data-testid={`mistake-card-edit-textbook-${item.id}`}
                      className="h-8 text-xs"
                      aria-label="关联教材"
                    >
                      <SelectValue placeholder="未关联教材" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NONE_SELECT_VALUE}>未关联教材</SelectItem>
                      {textbookOptions.map((tb) => (
                        <SelectItem key={tb.id} value={tb.id}>
                          {tb.title}
                        </SelectItem>
                      ))}
                      {fullEditDraft.textbookId &&
                      !textbookOptions.some((tb) => tb.id === fullEditDraft.textbookId) ? (
                        <SelectItem value={fullEditDraft.textbookId}>
                          {item.textbookTitle || fullEditDraft.textbookId}
                        </SelectItem>
                      ) : null}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label
                    htmlFor={`card-edit-chapter-${item.id}`}
                    className="text-xs text-ink-muted"
                  >
                    关联章节
                  </Label>
                  <Select
                    value={fullEditDraft.chapterId || NONE_SELECT_VALUE}
                    disabled={savingFullEdit || !fullEditDraft.textbookId}
                    onValueChange={(v) => {
                      const nextCh = v === NONE_SELECT_VALUE ? "" : v;
                      const matched = fullEditChapterOptions.find((c) => c.id === nextCh);
                      setFullEditDraft((prev) => ({
                        ...prev,
                        chapterId: nextCh,
                        sourcePage:
                          !prev.sourcePage.trim() && matched?.startPage && matched.startPage > 0
                            ? String(matched.startPage)
                            : prev.sourcePage,
                      }));
                    }}
                  >
                    <SelectTrigger
                      id={`card-edit-chapter-${item.id}`}
                      data-testid={`mistake-card-edit-chapter-${item.id}`}
                      className="h-8 text-xs"
                      aria-label="关联章节"
                    >
                      <SelectValue placeholder="未关联章节" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NONE_SELECT_VALUE}>未关联章节</SelectItem>
                      {fullEditChapterOptions.map((ch) => (
                        <SelectItem key={ch.id} value={ch.id}>
                          {ch.label}
                        </SelectItem>
                      ))}
                      {fullEditDraft.chapterId &&
                      !fullEditChapterOptions.some((ch) => ch.id === fullEditDraft.chapterId) ? (
                        <SelectItem value={fullEditDraft.chapterId}>
                          {item.chapterTitle || fullEditDraft.chapterId}
                        </SelectItem>
                      ) : null}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label
                    htmlFor={`card-edit-source-page-${item.id}`}
                    className="text-xs text-ink-muted"
                  >
                    教材原页码
                  </Label>
                  <Input
                    id={`card-edit-source-page-${item.id}`}
                    type="number"
                    min={1}
                    data-testid={`mistake-card-edit-source-page-${item.id}`}
                    value={fullEditDraft.sourcePage}
                    disabled={savingFullEdit || !fullEditDraft.textbookId}
                    onChange={(e) =>
                      setFullEditDraft((prev) => ({ ...prev, sourcePage: e.target.value }))
                    }
                    className="h-8 text-xs"
                    placeholder="如：42（留空清除）"
                  />
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={savingFullEdit}
                  data-testid={`mistake-card-edit-cancel-${item.id}`}
                  onClick={cancelFullEdit}
                >
                  取消
                </Button>
                <Button
                  type="submit"
                  size="sm"
                  disabled={savingFullEdit}
                  data-testid={`mistake-card-edit-save-${item.id}`}
                >
                  {savingFullEdit ? "保存中..." : "保存修改"}
                </Button>
              </div>
            </form>
          ) : hasMathFormula(item.questionText) ? (
            <RichMarkdownMath
              content={item.questionText}
              compact
              className="line-clamp-3 font-medium text-ink [&>p]:my-0 [&>p]:inline"
            />
          ) : (
            <p className="line-clamp-3 font-medium text-ink">{item.questionText}</p>
          )}
          {inlineErrorReasonEditing ? (
            <div className="space-y-1">
              <Label
                htmlFor={`inline-error-reason-${item.id}`}
                className="text-xs text-ink-muted"
              >
                错因归类（Enter 或失焦保存，Esc 取消）
              </Label>
              <Input
                id={`inline-error-reason-${item.id}`}
                value={inlineErrorReasonDraft}
                autoFocus
                disabled={savingInlineErrorReason}
                data-testid={`inline-error-reason-input-${item.id}`}
                placeholder="写下错因归类..."
                className="h-8 text-xs"
                onChange={(e) => setInlineErrorReasonDraft(e.target.value)}
                onBlur={() => void commitInlineErrorReasonEdit()}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    cancelInlineErrorReasonEdit();
                  } else if (e.key === "Enter" && !e.nativeEvent?.isComposing) {
                    e.preventDefault();
                    void commitInlineErrorReasonEdit();
                  }
                }}
              />
            </div>
          ) : (
            <button
              type="button"
              onClick={startInlineErrorReasonEdit}
              data-testid={`inline-error-reason-trigger-${item.id}`}
              className="group flex h-auto w-full cursor-pointer items-start justify-between gap-2 rounded-sm border border-line-soft/70 bg-paper-shade/35 px-2.5 py-1.5 text-left text-xs font-normal whitespace-normal text-ink-soft transition-[color,background-color,border-color,transform] hover:border-line hover:bg-paper-shade/55 hover:text-ink active:scale-[0.98] motion-reduce:active:scale-100 [[data-motion=reduced]_&]:active:scale-100 focus-visible:ring-2 focus-visible:ring-ink-you focus-visible:outline-none"
              title="点击行内编辑错因归类"
            >
              <span className="min-w-0 flex-1">
                {item.errorReason && hasMathFormula(item.errorReason) ? (
                  <span className="inline">
                    <span>错因归类：</span>
                    <RichMarkdownMath
                      content={item.errorReason}
                      compact
                      className="inline text-xs text-inherit [&>p]:my-0 [&>p]:inline"
                    />
                  </span>
                ) : (
                  <>错因归类：{item.errorReason || "点击快速补充错因..."}</>
                )}
              </span>
              <Edit3 className="mt-0.5 size-3 shrink-0 opacity-60 group-hover:opacity-100" />
            </button>
          )}
          {inlineNoteEditing ? (
            <div className="space-y-1">
              <Label
                htmlFor={`inline-note-${item.id}`}
                className="text-xs text-ink-muted"
              >
                个人反思（Enter 或失焦保存，Esc 取消）
              </Label>
              <Input
                id={`inline-note-${item.id}`}
                value={inlineNoteDraft}
                autoFocus
                disabled={savingInlineNote}
                data-testid={`inline-reflection-input-${item.id}`}
                placeholder="写下避坑提醒..."
                className="h-8 text-xs"
                onChange={(e) => setInlineNoteDraft(e.target.value)}
                onBlur={() => void commitInlineReflectionEdit()}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    cancelInlineReflectionEdit();
                  } else if (e.key === "Enter" && !e.nativeEvent?.isComposing) {
                    e.preventDefault();
                    void commitInlineReflectionEdit();
                  }
                }}
              />
            </div>
          ) : (
            <button
              type="button"
              onClick={startInlineReflectionEdit}
              data-testid={`inline-reflection-trigger-${item.id}`}
              className="group flex h-auto w-full cursor-pointer items-start justify-between gap-2 rounded-sm border border-transparent px-2 py-1 text-left text-xs font-normal whitespace-normal text-ink-muted transition-[color,background-color,border-color,transform] hover:border-line-soft hover:bg-paper-shade/40 hover:text-ink active:scale-[0.98] motion-reduce:active:scale-100 [[data-motion=reduced]_&]:active:scale-100 focus-visible:ring-2 focus-visible:ring-ink-you focus-visible:outline-none"
              title="点击行内编辑个人反思"
            >
              <span className="min-w-0 flex-1">
                {item.notes && hasMathFormula(item.notes) ? (
                  <span className="inline">
                    <span>个人反思：</span>
                    <RichMarkdownMath
                      content={item.notes}
                      compact
                      className="inline text-xs text-inherit [&>p]:my-0 [&>p]:inline"
                    />
                  </span>
                ) : (
                  <>个人反思：{item.notes || "点击直接记录避坑反思..."}</>
                )}
              </span>
              <Edit3 className="mt-0.5 size-3 shrink-0 opacity-60 group-hover:opacity-100" />
            </button>
          )}
          <p className="text-xs text-ink-muted" data-testid={`mistake-next-review-${item.id}`}>
            下次复习：{formatShortMonthDayTime(item.dueAt || item.fsrs?.dueAt, "灵活安排")}
          </p>

          {/* 卡内变式巩固练习区 */}
          {practiceState?.open ? (
            <Paper
              stock="slip"
              seed={`mistake-practice-${item.id}`}
              className="space-y-3 p-3.5"
              data-testid={`mistake-practice-panel-${item.id}`}
            >
              {(() => {
                const pState = practiceState;
                if (pState.loading) {
                  return (
                    <div className="flex items-center gap-2 py-3 text-xs text-ink-muted">
                      <Loader2 className="size-4 animate-spin text-green" />
                      <span>正在结合本题薄弱知识点生成变式巩固题...</span>
                    </div>
                  );
                }
                if (pState.error && !pState.session) {
                  return (
                    <div className="space-y-2 text-xs">
                      <div className="flex items-start gap-2 text-red">
                        <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                        <span>{pState.error}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => onOpenOrTogglePractice(item, true)}
                        >
                          重新生成
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => onClosePractice(item.id)}
                        >
                          收起
                        </Button>
                      </div>
                    </div>
                  );
                }
                const session = pState.session;
                if (!session) return null;
                const graded = pState.result;
                const gradedAnswers = graded?.session?.answers ?? session.answers ?? [];
                const answerByQ = new Map(gradedAnswers.map((a) => [a.questionId, a]));
                const scoreValue = graded?.session?.score ?? session.score ?? 0;
                const maxScoreValue = graded?.session?.maxScore ?? session.maxScore ?? 100;
                const accuracyPct =
                  maxScoreValue > 0 ? Math.round((scoreValue / maxScoreValue) * 100) : 0;

                return (
                  <>
                    <div className="flex items-start justify-between gap-2">
                      <div className="space-y-0.5">
                        <p className="font-hand text-sm font-bold text-ink">
                          {session.title || `变式巩固 · ${item.knowledgePoint}`}
                        </p>
                        <p className="text-xs text-ink-muted">
                          共 {session.questions.length} 题 · 作答提交后自动同步间隔复习排期
                        </p>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        aria-label="收起变式巩固"
                        onClick={() => onClosePractice(item.id)}
                      >
                        <X className="size-3.5" />
                      </Button>
                    </div>

                    {pState.error ? (
                      <div className="flex items-start gap-2 rounded-sm border border-red/40 bg-red/5 px-2.5 py-1.5 text-xs text-red">
                        <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                        <span>{pState.error}</span>
                      </div>
                    ) : null}

                    {graded ? (
                      <div
                        className="space-y-1 rounded-sm border border-green/40 bg-green/10 px-3 py-2 text-xs text-ink"
                        data-testid={`mistake-practice-summary-${item.id}`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 font-semibold">
                          <span>
                            批改得分：{scoreValue} / {maxScoreValue}（正确率 {accuracyPct}%）
                          </span>
                          {graded.updatedMistake ? (
                            <Badge variant="outline" className="border-green text-green">
                              下次复习：
                              {formatShortMonthDayTime(
                                graded.updatedMistake.dueAt || graded.updatedMistake.fsrs?.dueAt,
                                "灵活安排",
                              )}
                            </Badge>
                          ) : null}
                        </div>
                        <p className="text-ink-muted">
                          已根据本次变式巩固表现同步更新记忆曲线与掌握进度。
                        </p>
                      </div>
                    ) : null}

                    <div className="space-y-3">
                      {session.questions.map((q, qIdx) => {
                        const currentAns = pState.answers[q.id] ?? "";
                        const gradedItem = answerByQ.get(q.id);
                        const isObjective = isObjectivePracticeQuestion(q);
                        const options =
                          Array.isArray(q.options) && q.options.length > 0
                            ? q.options
                            : q.type === "true_false"
                              ? ["正确", "错误"]
                              : [];

                        return (
                          <div
                            key={q.id}
                            className="space-y-2 rounded-sm border border-line-soft bg-paper p-2.5 text-xs"
                            data-testid={`mistake-practice-question-${item.id}-${q.id}`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0 flex-1 space-y-1">
                                <span className="font-semibold text-ink-you">
                                  变式 {qIdx + 1}（{q.points || 10} 分）
                                </span>
                                <RichMarkdownMath
                                  content={q.prompt}
                                  compact
                                  className="text-xs leading-relaxed text-ink"
                                />
                              </div>
                              {q.hint && !graded ? (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="ghost"
                                  className="h-7 shrink-0 px-2 text-xs text-ink-muted"
                                  onClick={() => onTogglePracticeHint(item.id, q.id)}
                                >
                                  {pState.showHintIds[q.id] ? "隐藏提示" : "思路提示"}
                                </Button>
                              ) : null}
                            </div>

                            {pState.showHintIds[q.id] && q.hint && !graded ? (
                              <div className="flex flex-wrap items-baseline gap-1 rounded-sm border border-dashed border-line bg-paper-shade/40 px-2 py-1 text-xs text-ink-muted">
                                <span className="shrink-0">提示：</span>
                                <RichMarkdownMath
                                  content={q.hint}
                                  inline
                                  className="min-w-0 flex-1 text-ink-muted"
                                />
                              </div>
                            ) : null}

                            {isObjective && options.length > 0 ? (
                              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                                {options.map((opt, optIdx) => {
                                  const selected = currentAns === opt;
                                  return (
                                    <Button
                                      key={`${q.id}-opt-${optIdx}`}
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      disabled={Boolean(graded) || pState.submitting}
                                      aria-pressed={selected}
                                      data-testid={`practice-opt-${item.id}-${q.id}-${optIdx}`}
                                      className={
                                        selected
                                          ? "h-auto justify-start border-green bg-green/10 px-2.5 py-1.5 text-left text-xs font-semibold whitespace-normal text-ink"
                                          : "h-auto justify-start px-2.5 py-1.5 text-left text-xs font-normal whitespace-normal text-ink"
                                      }
                                      onClick={() => onUpdatePracticeAnswer(item.id, q.id, opt)}
                                    >
                                      <RichMarkdownMath
                                        content={opt}
                                        inline
                                        className="text-left text-current"
                                      />
                                    </Button>
                                  );
                                })}
                              </div>
                            ) : (
                              <Textarea
                                rows={2}
                                disabled={Boolean(graded) || pState.submitting}
                                value={currentAns}
                                data-testid={`practice-input-${item.id}-${q.id}`}
                                placeholder="写下你的解题步骤或结论..."
                                className="text-xs"
                                onChange={(e) =>
                                  onUpdatePracticeAnswer(item.id, q.id, e.target.value)
                                }
                              />
                            )}

                            {gradedItem ? (
                              <div
                                className={
                                  gradedItem.isCorrect
                                    ? "space-y-1 rounded-sm border border-green/40 bg-green/10 px-2.5 py-1.5 text-xs"
                                    : "space-y-1 rounded-sm border border-red/40 bg-red/5 px-2.5 py-1.5 text-xs"
                                }
                                data-testid={`practice-feedback-${item.id}-${q.id}`}
                              >
                                <div className="flex items-center justify-between gap-2 font-semibold">
                                  <span
                                    className={
                                      gradedItem.isCorrect ? "text-green" : "text-red"
                                    }
                                  >
                                    {gradedItem.isCorrect ? "回答正确" : "仍需巩固"}
                                  </span>
                                  <span className="text-ink-muted">
                                    +{gradedItem.earnedPoints} / {gradedItem.maxPoints} 分
                                  </span>
                                </div>
                                {gradedItem.feedback ? (
                                  <p className="text-ink">{gradedItem.feedback}</p>
                                ) : null}
                                {q.explanation ? (
                                  <p className="text-ink-muted">解析：{q.explanation}</p>
                                ) : null}
                              </div>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>

                    <div className="flex flex-wrap items-center justify-end gap-2">
                      {graded ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => onOpenOrTogglePractice(item, true)}
                        >
                          再来一组变式
                        </Button>
                      ) : (
                        <Button
                          type="button"
                          size="sm"
                          disabled={pState.submitting || effectiveExamLocked}
                          data-testid={`mistake-practice-submit-${item.id}`}
                          onClick={() => onSubmitPractice(item)}
                        >
                          {pState.submitting ? (
                            <Loader2 className="size-3.5 animate-spin" />
                          ) : (
                            <CheckCircle2 className="size-3.5" />
                          )}
                          <span>
                            {pState.submitting ? "批改同步中..." : "提交并同步记忆曲线"}
                          </span>
                        </Button>
                      )}
                    </div>
                  </>
                );
              })()}
            </Paper>
          ) : null}

          {/* 原位 AI 错因诊断结构化草稿区（无聊天气泡） */}
          <InlineStructuredDraftShell<MistakeDiagnosisDraft>
            title="AI 错因诊断草稿"
            description="微调错误类型、根因剖析、知识点标签与复习建议，确认后直接写入本条错题记录"
            triggerLabel="AI 错因诊断"
            confirmLabel="确认保存诊断"
            loadingLabel="正在原位剖析错因与薄弱知识点..."
            examLocked={effectiveExamLocked}
            examLockedHint="考试锁定期间已暂停 AI 错因诊断"
            seed={`mistake-diagnosis-card-${item.id}`}
            testIdPrefix={`mistake-diagnosis-${item.id}`}
            hideTriggerWhenIdle
            externalTriggerNonce={diagnoseNonce}
            onGenerate={(helpers) =>
              onRequestDiagnosisDraft(
                {
                  subject: item.subject,
                  knowledgePoint: item.knowledgePoint,
                  questionText: item.questionText,
                  studentAnswer: item.studentAnswer,
                  correctAnswer: item.correctAnswer,
                },
                helpers,
              )
            }
            onConfirm={(draft) => onConfirmCardDiagnosis(item, draft)}
            renderDraft={(draft, updateDraft) =>
              renderDiagnosisDraftEditor(draft, updateDraft, `card-diag-${item.id}`)
            }
          />
        </IndexCardContent>

        <IndexCardFooter
          className="flex flex-wrap items-center justify-between gap-2"
          data-testid={`mistake-card-footer-${item.id}`}
        >
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={effectiveExamLocked}
              data-testid={`mistake-practice-btn-${item.id}`}
              title={
                effectiveExamLocked
                  ? "考试锁定期间已暂停变式巩固，交卷后自动恢复"
                  : "生成同知识点变式题并在卡内作答批改"
              }
              className={LIGHTWEIGHT_CARD_ACTION_OUTLINE_CLASS}
              onClick={() => onOpenOrTogglePractice(item)}
            >
              {effectiveExamLocked ? (
                <Lock className="size-3.5 text-ink-muted" />
              ) : (
                <PenTool className="size-3.5 text-green" />
              )}
              <span>变式巩固</span>
            </button>
            <button
              type="button"
              data-testid={`mistake-mastery-toggle-btn-${item.id}`}
              className={LIGHTWEIGHT_CARD_ACTION_OUTLINE_CLASS}
              onClick={() => onToggleMastered(item)}
            >
              <CheckCircle2 className="size-3.5" />
              <span>{item.masteryStatus === "mastered" ? "重温" : "标为掌握"}</span>
            </button>
            {canJumpToTextbook ? (
              <button
                type="button"
                data-testid={`mistake-open-textbook-btn-${item.id}`}
                title="在应用内直接翻回对应教材原页"
                className={LIGHTWEIGHT_CARD_ACTION_OUTLINE_CLASS}
                onClick={handleJumpToTextbook}
              >
                <BookOpen className="size-3.5 text-ink-you" />
                <span>翻回教材原页</span>
              </button>
            ) : null}
            {canOpenSubjectTool && matchedSubjectTool ? (
              <button
                type="button"
                data-testid={`mistake-open-subject-tool-btn-${item.id}`}
                data-subject-tool-id={matchedSubjectTool.toolId}
                title={`在站内居中工作台打开「${matchedSubjectTool.toolLabel}」验算本题`}
                className={LIGHTWEIGHT_CARD_ACTION_OUTLINE_CLASS}
                onClick={() =>
                  onOpenSubjectTool?.(matchedSubjectTool.toolId, {
                    subject: item.subject,
                    title: matchedSubjectTool.modalTitle,
                  })
                }
              >
                <Wrench className="size-3.5 text-ink-you" />
                <span>{matchedSubjectTool.buttonLabel}</span>
              </button>
            ) : null}
          </div>

          <div className="relative">
            <button
              type="button"
              data-testid={`mistake-card-more-btn-${item.id}`}
              aria-label={`更多操作 ${item.knowledgePoint}`}
              aria-expanded={menuOpen}
              aria-haspopup="menu"
              className={LIGHTWEIGHT_CARD_ACTION_GHOST_CLASS}
              onClick={() => onToggleMenu(item.id)}
            >
              <MoreHorizontal className="size-4" />
            </button>
            <div
              role="menu"
              aria-label={`错题更多操作 ${item.knowledgePoint}`}
              data-testid={`mistake-card-menu-${item.id}`}
              className={
                menuOpen
                  ? "absolute right-0 bottom-full z-30 mb-1.5 min-w-[184px] rounded-sm border border-line bg-paper p-1 shadow-md"
                  : "hidden"
              }
            >
              <button
                type="button"
                role="menuitem"
                disabled={effectiveExamLocked}
                data-testid={`mistake-ai-diagnose-btn-${item.id}`}
                title={
                  effectiveExamLocked
                    ? "考试锁定期间已暂停 AI 错因诊断"
                    : "原位生成结构化错因诊断草稿"
                }
                className="flex w-full items-center gap-2 rounded-sm px-2.5 py-1.5 text-left text-xs text-ink transition-[background-color,transform] hover:bg-paper-shade active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pencil-mark focus-visible:ring-offset-1 disabled:cursor-not-allowed disabled:opacity-50"
                onClick={() => {
                  if (effectiveExamLocked) return;
                  onCloseMenu();
                  onTriggerDiagnose(item.id);
                }}
              >
                {effectiveExamLocked ? (
                  <Lock className="size-3.5 text-ink-muted" />
                ) : (
                  <Sparkles className="size-3.5 text-marker" />
                )}
                <span>
                  {effectiveExamLocked ? "AI 错因诊断（考试锁定已暂停）" : "AI 错因诊断"}
                </span>
              </button>
              <button
                type="button"
                role="menuitem"
                data-testid={`mistake-edit-detail-btn-${item.id}`}
                className="flex w-full items-center gap-2 rounded-sm px-2.5 py-1.5 text-left text-xs text-ink transition-[background-color,transform] hover:bg-paper-shade active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pencil-mark focus-visible:ring-offset-1"
                onClick={() => {
                  onCloseMenu();
                  startFullEdit();
                }}
              >
                <Edit3 className="size-3.5" />
                <span>编辑详情</span>
              </button>
              {hasLaunchTutor ? (
                <button
                  type="button"
                  role="menuitem"
                  disabled={isExamLocked}
                  data-testid={`mistake-ask-tutor-btn-${item.id}`}
                  className="flex w-full items-center gap-2 rounded-sm px-2.5 py-1.5 text-left text-xs text-ink transition-[background-color,transform] hover:bg-paper-shade active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pencil-mark focus-visible:ring-offset-1 disabled:opacity-50"
                  onClick={() => {
                    onCloseMenu();
                    onLaunchTutor({
                      subject: item.subject,
                      knowledgePoint: item.knowledgePoint,
                      mistakeId: item.id,
                      prompt: `这道关于「${item.knowledgePoint}」的错题我卡壳了：${item.questionText}，请用提问带我理顺思路。`,
                    });
                  }}
                >
                  <Sparkles className="size-3.5" />
                  <span>问助教</span>
                </button>
              ) : null}
              <div className="my-1 h-px bg-line-soft" />
              <button
                type="button"
                role="menuitem"
                aria-label={`删除错题 ${item.knowledgePoint}`}
                data-testid={`mistake-delete-btn-${item.id}`}
                className="flex w-full items-center gap-2 rounded-sm px-2.5 py-1.5 text-left text-xs text-red transition-[background-color,transform] hover:bg-red/10 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pencil-mark focus-visible:ring-offset-1"
                onClick={() => {
                  onCloseMenu();
                  onDeleteRequest(item);
                }}
              >
                <Trash2 className="size-3.5 text-red" />
                <span>删除</span>
              </button>
            </div>
          </div>
        </IndexCardFooter>
      </IndexCard>
    </div>
  );
});

export function computeReviewedTodayCount(
  serverReviewedToday: number | null | undefined,
  reviewedInSession: number,
): number {
  return Math.max(0, (serverReviewedToday ?? 0) + reviewedInSession);
}

export function formatStudentAIErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof ApiError) {
    if (err.code === "CONTENT_SAFETY_BLOCKED") {
      return err.message || "内容触发未成年人学习安全护栏，请调整题目内容后重试。";
    }
    if (err.code === "EXAM_LOCKED" || err.code === "EXAM_AI_LOCKED" || err.status === 423) {
      return err.message || "考试锁定期间已暂停该智能功能，交卷后自动恢复。";
    }
    return err.message || fallback;
  }
  if (err && typeof err === "object") {
    const candidate = err as { code?: unknown; message?: unknown };
    if (candidate.code === "CONTENT_SAFETY_BLOCKED") {
      return typeof candidate.message === "string" && candidate.message.trim()
        ? candidate.message
        : "内容触发未成年人学习安全护栏，请调整题目内容后重试。";
    }
    if (candidate.code === "EXAM_LOCKED" || candidate.code === "EXAM_AI_LOCKED") {
      return typeof candidate.message === "string" && candidate.message.trim()
        ? candidate.message
        : "考试锁定期间已暂停该智能功能，交卷后自动恢复。";
    }
  }
  return err instanceof Error && err.message ? err.message : fallback;
}

function isObjectivePracticeQuestion(q: StudentPracticeQuestionItem): boolean {
  if (Array.isArray(q.options) && q.options.length > 0) return true;
  return (
    q.type === "multiple-choice" ||
    q.type === "single_choice" ||
    q.type === "multiple_choice" ||
    q.type === "true_false"
  );
}

const DIFFICULTY_LABELS: Record<MistakeDifficulty, string> = {
  easy: "基础",
  medium: "中等",
  hard: "进阶",
};

export function getMistakeMasteryStampText(
  status: MistakeMasteryStatus,
  locale: Locale = "zh-CN",
): string {
  const isEn = locale === "en";
  if (status === "mastered") return isEn ? "MASTERED" : "已掌握";
  if (status === "reviewing") return isEn ? "REVIEW" : "复习中";
  return isEn ? "TODO" : "待复习";
}

export function getMistakeDueSealText(dueCount: number, locale: Locale = "zh-CN"): string {
  return locale === "en" ? `DUE ${dueCount}` : `到期 ${dueCount}`;
}

export interface InferredMistakeFields {
  subject?: string;
  knowledgePoint?: string;
  cleanedQuestion: string;
}

const SUBJECT_RULES: Array<{
  subject: string;
  keywords: Array<{ pattern: RegExp; kp: string }>;
  fallbackPattern: RegExp;
}> = [
  {
    subject: "数学",
    keywords: [
      { pattern: /二次函数|抛物线|顶点式/, kp: "二次函数与抛物线" },
      { pattern: /一元二次方程|判别式|求根公式|韦达定理/, kp: "一元二次方程" },
      { pattern: /三角函数|\bsin\b|\bcos\b|\btan\b/i, kp: "三角函数" },
      { pattern: /勾股定理|相似三角形|全等三角形|等腰三角形|直角三角形/, kp: "三角形与几何证明" },
      { pattern: /圆周角|切线|垂径定理|扇形/, kp: "圆的性质与证明" },
      { pattern: /不等式|解集/, kp: "不等式与解集" },
      { pattern: /因式分解|配方法/, kp: "因式分解与配方法" },
      { pattern: /导数|极值|单调性/, kp: "导数与函数单调性" },
      { pattern: /数列|等差数列|等比数列/, kp: "数列通项与求和" },
      { pattern: /概率|排列组合|期望/, kp: "概率与统计" },
      { pattern: /向量|坐标/, kp: "平面向量与坐标" },
    ],
    fallbackPattern: /方程|函数|几何|求证|解得|f\(x\)|x\^2|x²|√|∠|△/i,
  },
  {
    subject: "物理",
    keywords: [
      { pattern: /牛顿第[一二三]定律|加速度|受力分析/, kp: "牛顿运动定律与受力分析" },
      { pattern: /欧姆定律|串并联|电阻|电压|电流|电功率|电路/, kp: "电路与欧姆定律" },
      { pattern: /动能|势能|机械能守恒|功和功率/, kp: "功与机械能守恒" },
      { pattern: /浮力|阿基米德|压强/, kp: "压强与浮力" },
      { pattern: /匀速直线|匀变速|位移|v-t/i, kp: "直线运动规律" },
      { pattern: /折射|反射|凸透镜|成像/, kp: "光学折射与成像" },
      { pattern: /摩擦力|弹力|重力/, kp: "力学基础与摩擦力" },
    ],
    fallbackPattern: /牛顿|焦耳|安培|伏特|m\/s|Ω|磁场|电磁感应/i,
  },
  {
    subject: "化学",
    keywords: [
      { pattern: /化学方程式|配平/, kp: "化学方程式配平与计算" },
      { pattern: /氧化还原|化合价/, kp: "氧化还原反应" },
      { pattern: /酸碱|中和反应|\bpH\b/i, kp: "酸碱中和与 pH" },
      { pattern: /离子方程式|沉淀|电解质/, kp: "离子反应与沉淀" },
      { pattern: /物质的量|摩尔|\bmol\b/i, kp: "物质的量与摩尔计算" },
      { pattern: /置换反应|分解反应|复分解/, kp: "基本化学反应类型" },
    ],
    fallbackPattern: /H2O|CO2|NaOH|HCl|H2SO4|化学式|溶液|质量分数/i,
  },
  {
    subject: "英语",
    keywords: [
      { pattern: /定语从句|relative clause/i, kp: "定语从句" },
      { pattern: /宾语从句|状语从句/, kp: "复合句与从句" },
      { pattern: /虚拟语气|subjunctive/i, kp: "虚拟语气" },
      { pattern: /被动语态|passive voice/i, kp: "被动语态" },
      { pattern: /现在完成时|过去完成时|一般过去时|时态/, kp: "动词时态辨析" },
      { pattern: /非谓语|不定式|动名词/, kp: "非谓语动词" },
      { pattern: /阅读理解|完形填空|短文改错/, kp: "阅读与完形综合" },
    ],
    fallbackPattern: /\b(choose|correct|sentence|grammar|translate|because|although|which|whose)\b/i,
  },
  {
    subject: "语文",
    keywords: [
      { pattern: /文言文|实词|虚词|古今异义/, kp: "文言文阅读与翻译" },
      { pattern: /古诗|诗词|赏析|意象/, kp: "古诗词鉴赏" },
      { pattern: /比喻|拟人|排比|修辞/, kp: "修辞手法与表达效果" },
      { pattern: /病句|语病|成语/, kp: "语言文字运用" },
      { pattern: /议论文|论点|论据/, kp: "议论文阅读" },
      { pattern: /记叙文|人物形象|主旨/, kp: "现代文阅读理解" },
    ],
    fallbackPattern: /默写|段意|中心思想|散文|小说/,
  },
  {
    subject: "生物",
    keywords: [
      { pattern: /光合作用|呼吸作用|叶绿体|线粒体/, kp: "光合作用与细胞呼吸" },
      { pattern: /有丝分裂|减数分裂|染色体/, kp: "细胞分裂与遗传" },
      { pattern: /基因|\bDNA\b|\bRNA\b|转录|翻译/i, kp: "遗传信息与基因表达" },
      { pattern: /生态系统|食物链|食物网/, kp: "生态系统结构与功能" },
      { pattern: /反射弧|神经调节|激素/, kp: "生命活动调节" },
    ],
    fallbackPattern: /细胞|酶|渗透压|免疫|种群/,
  },
  {
    subject: "历史",
    keywords: [
      { pattern: /条约|辛亥革命|抗日战争|五四运动/, kp: "中国近现代史" },
      { pattern: /工业革命|启蒙运动|文艺复兴/, kp: "世界近代史" },
      { pattern: /变法|朝代|中央集权|科举/, kp: "中国古代政治制度" },
    ],
    fallbackPattern: /史料|年代|统治|改革|王朝/,
  },
  {
    subject: "地理",
    keywords: [
      { pattern: /季风|气候|气压带|风带/, kp: "大气环流与气候" },
      { pattern: /等高线|地形|板块|地貌/, kp: "地形地貌与地质作用" },
      { pattern: /洋流|水循环|河流/, kp: "水循环与洋流" },
      { pattern: /经纬度|时区|昼夜长短/, kp: "地球运动与经纬网" },
    ],
    fallbackPattern: /海拔|降水|纬度|经度|自然带/,
  },
];

/**
 * 轻量前端规则解析：从粘贴或输入的题干中抽取学科与知识点默认值。
 */
export function inferMistakeFieldsFromStem(rawText: string): InferredMistakeFields {
  const cleanedQuestion = rawText.trim();
  if (!cleanedQuestion) {
    return { cleanedQuestion: "" };
  }

  let subject: string | undefined;
  let knowledgePoint: string | undefined;

  // 1. 显式学科标签：[数学] / 【物理】 / 学科：化学
  const explicitSubjectMatch = cleanedQuestion.match(
    /(?:[[【]\s*(数学|物理|化学|英语|语文|生物|历史|地理)\s*[\]】]|(?:学科|科目)\s*[:：]\s*(数学|物理|化学|英语|语文|生物|历史|地理))/,
  );
  if (explicitSubjectMatch) {
    subject = explicitSubjectMatch[1] || explicitSubjectMatch[2];
  }

  // 2. 显式知识点标签：知识点：xxx / 考点：xxx
  const explicitKpMatch = cleanedQuestion.match(/(?:知识点|考点)\s*[:：]\s*([^\s，,。；;]{2,24})/);
  if (explicitKpMatch) {
    knowledgePoint = explicitKpMatch[1].trim();
  }

  // 3. 关键词规则匹配学科与知识点
  for (const rule of SUBJECT_RULES) {
    for (const kw of rule.keywords) {
      if (kw.pattern.test(cleanedQuestion)) {
        if (!subject) subject = rule.subject;
        if (!knowledgePoint) knowledgePoint = kw.kp;
        break;
      }
    }
    if (subject && knowledgePoint) break;
    if (!subject && rule.fallbackPattern.test(cleanedQuestion)) {
      subject = rule.subject;
    }
  }

  // 4. 纯英文长句兜底判定英语
  if (!subject) {
    const englishWords = cleanedQuestion.match(/[A-Za-z]{2,}/g) ?? [];
    if (englishWords.length >= 6) {
      subject = "英语";
    }
  }

  // 5. 若有学科但未命中具体知识点，提取首句短摘要作为默认知识点
  if (!knowledgePoint && cleanedQuestion.length >= 4) {
    const stripped = cleanedQuestion
      .replace(/^[[【]\s*(?:数学|物理|化学|英语|语文|生物|历史|地理)\s*[\]】]\s*/, "")
      .replace(/^(?:学科|科目)\s*[:：]\s*(?:数学|物理|化学|英语|语文|生物|历史|地理)\s*/, "")
      .trim();
    const firstClause = stripped.split(/[\n。？！?!；;]/)[0]?.trim() ?? "";
    if (firstClause.length >= 2) {
      knowledgePoint = firstClause.length > 18 ? `${firstClause.slice(0, 18)}…` : firstClause;
    }
  }

  return { subject, knowledgePoint, cleanedQuestion };
}

function isKeyboardInputTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as {
    tagName?: string;
    isContentEditable?: boolean;
    closest?: (selector: string) => unknown;
  };
  const tag = (el.tagName ?? "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable) {
    return true;
  }
  if (typeof el.closest === "function") {
    return Boolean(el.closest("input, textarea, select, [contenteditable='true']"));
  }
  return false;
}

export interface FsrsRatingButtonMeta {
  rating: FsrsRating;
  shortcut: string;
  label: string;
  toneClass: string;
  fallbackInterval: string;
}

export function getFsrsRatingButtons(locale: Locale = "zh-CN"): FsrsRatingButtonMeta[] {
  const isEn = locale === "en";
  return [
    {
      rating: 1,
      shortcut: "1",
      label: isEn ? "Again" : "重来",
      toneClass: "text-red border-t-2 border-t-red/70",
      fallbackInterval: isEn ? "10 min" : "10 分钟后",
    },
    {
      rating: 2,
      shortcut: "2",
      label: isEn ? "Hard" : "困难",
      toneClass: "text-ink border-t-2 border-t-ink/60",
      fallbackInterval: isEn ? "1 day" : "1 天后",
    },
    {
      rating: 3,
      shortcut: "3",
      label: isEn ? "Good" : "良好",
      toneClass: "text-ink-you border-t-2 border-t-ink-you/70",
      fallbackInterval: isEn ? "3 days" : "3 天后",
    },
    {
      rating: 4,
      shortcut: "4",
      label: isEn ? "Easy" : "简单",
      toneClass: "text-green border-t-2 border-t-green/70",
      fallbackInterval: isEn ? "7 days" : "7 天后",
    },
  ];
}

export function StudentMistakesView({
  userId,
  studentId,
  isExamLocked,
  initialMode,
  onClearInitialMode,
  initialFilter,
  onClearInitialFilter,
  pendingAgentPrefill,
  onClearPendingPrefill,
  pendingEntityFocus,
  onClearEntityFocus,
  onLaunchTutor,
  onOpenTextbook,
  onOpenSubjectTool,
  onRefreshHub,
}: StudentMistakesViewProps) {
  const { locale } = useI18n();
  const ratingButtons = useMemo(() => getFsrsRatingButtons(locale), [locale]);
  const { guardWrite } = useRoleSandboxWriteGuard("学生");
  const assistantExamLocked = useGlobalAssistantExamLocked();
  const effectiveExamLocked = Boolean(isExamLocked ?? assistantExamLocked);
  const [mode, setMode] = useState<"catalog" | "review" | "knowledge">(initialMode ?? "catalog");
  const [loading, setLoading] = useState(true);
  const [mistakes, setMistakes] = useState<MistakeNotebookItem[]>([]);
  const [dueQueue, setDueQueue] = useState<MistakeNotebookItem[]>([]);
  const [stats, setStats] = useState<MistakeReviewStats | null>(null);

  // Filters
  const [filterOpen, setFilterOpen] = useState(false);
  const [subjectFilter, setSubjectFilter] = useState("all");
  const [knowledgePointFilter, setKnowledgePointFilter] = useState("");
  const [activeKnowledgeNodeId, setActiveKnowledgeNodeId] = useState<string | null>(null);
  const [textbookFilter, setTextbookFilter] = useState("all");
  const [chapterFilter, setChapterFilter] = useState("all");
  const [activeChapterLabel, setActiveChapterLabel] = useState("");
  const [masteryFilter, setMasteryFilter] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const isSearchPending = searchQuery !== deferredSearchQuery;
  const [visibleCount, setVisibleCount] = useState(CATALOG_PAGE_SIZE);

  // Lazy textbook/chapter catalog for inline draft & full-edit forms
  const [catalogTextbooks, setCatalogTextbooks] = useState<TextbookSelectOption[]>([]);
  const [chaptersByTextbookId, setChaptersByTextbookId] = useState<
    Record<string, ChapterSelectOption[]>
  >({});
  const textbooksLoadedRef = useRef(false);
  const loadedChapterTbIdsRef = useRef<Set<string>>(new Set());

  // FlipCard review state
  const [flipped, setFlipped] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [reviewedInSession, setReviewedInSession] = useState(0);
  const [lastUndo, setLastUndo] = useState<LastUndoRecord | null>(null);
  const cardShownAtRef = useRef<number>(Date.now());

  // Delete / worksheet dialogs
  const [deleteTarget, setDeleteTarget] = useState<MistakeNotebookItem | null>(null);
  const [worksheetDialogOpen, setWorksheetDialogOpen] = useState(false);
  const worksheetDialogMounted = useLazyOverlayMount(worksheetDialogOpen);
  const [worksheetPreset, setWorksheetPreset] = useState<"due_today" | "week_unmastered" | "all_unmastered">("due_today");
  const [backfillDialogOpen, setBackfillDialogOpen] = useState(false);
  const backfillDialogMounted = useLazyOverlayMount(backfillDialogOpen);
  const [activeBackfillBatch, setActiveBackfillBatch] = useState<PrintWorksheetBatchRecord | null>(null);

  const [savingDifficultyId, setSavingDifficultyId] = useState<string | null>(null);
  const savingDifficultyIdRef = useRef<string | null>(null);
  savingDifficultyIdRef.current = savingDifficultyId;

  const guardWriteRef = useRef(guardWrite);
  guardWriteRef.current = guardWrite;
  const stableGuardWrite = useCallback((actionLabel: string) => guardWriteRef.current(actionLabel), []);

  const onLaunchTutorRef = useRef(onLaunchTutor);
  onLaunchTutorRef.current = onLaunchTutor;
  const stableOnLaunchTutor = useCallback((ctx: TutorLaunchContext) => {
    onLaunchTutorRef.current?.(ctx);
  }, []);

  const onOpenTextbookRef = useRef(onOpenTextbook);
  onOpenTextbookRef.current = onOpenTextbook;
  const stableOnOpenTextbook = useCallback((target: TextbookFocusTarget) => {
    onOpenTextbookRef.current?.(target);
  }, []);

  const onOpenSubjectToolRef = useRef(onOpenSubjectTool);
  onOpenSubjectToolRef.current = onOpenSubjectTool;
  const stableOnOpenSubjectTool = useCallback(
    (
      toolId: BuiltinSubjectToolId,
      context?: { subject?: string; title?: string },
    ) => {
      onOpenSubjectToolRef.current?.(toolId, context);
    },
    [],
  );

  const ensureTextbookOptionsLoaded = useCallback(() => {
    if (textbooksLoadedRef.current) return;
    textbooksLoadedRef.current = true;
    void fetchWorkbenchTextbooks()
      .then((res) => {
        const items = res.items ?? [];
        if (items.length > 0) {
          setCatalogTextbooks(
            items.map((item) => ({
              id: item.textbook.id,
              title: item.textbook.titleZh || item.textbook.titleEn || item.textbook.id,
            })),
          );
          return;
        }
        return fetchTextbooks().then((cat) => {
          const list = cat.textbooks ?? [];
          setCatalogTextbooks(
            list.map((tb) => ({
              id: tb.id,
              title: tb.titleZh || tb.titleEn || tb.id,
            })),
          );
        });
      })
      .catch(() => {
        textbooksLoadedRef.current = false;
      });
  }, []);

  const ensureTextbookChaptersLoaded = useCallback((tbId: string) => {
    const trimmed = tbId.trim();
    if (!trimmed || loadedChapterTbIdsRef.current.has(trimmed)) return;
    loadedChapterTbIdsRef.current.add(trimmed);
    void fetchTextbookDetail(trimmed)
      .then((res) => {
        const flat = flattenTextbookChapterOptions(res.chapters);
        setChaptersByTextbookId((prev) => ({ ...prev, [trimmed]: flat }));
      })
      .catch(() => {
        loadedChapterTbIdsRef.current.delete(trimmed);
      });
  }, []);

  const onRefreshHubRef = useRef(onRefreshHub);
  onRefreshHubRef.current = onRefreshHub;

  // In-place unified draft/edit card (single-track entry for new, edit, quick paste, photo, and agent prefill)
  const [inlineDraft, setInlineDraft] = useState<InlineMistakeDraft | null>(null);
  const [inlineDraftScrollNonce, setInlineDraftScrollNonce] = useState(0);
  const inlineDraftCardRef = useRef<HTMLDivElement | null>(null);
  const inlineDraftQuestionRef = useRef<HTMLTextAreaElement | null>(null);
  const [savingInlineDraft, setSavingInlineDraft] = useState(false);
  const [moreToolsOpen, setMoreToolsOpen] = useState(false);
  const [openCardMenuId, setOpenCardMenuId] = useState<string | null>(null);
  const [knowledgeFocusContext, setKnowledgeFocusContext] =
    useState<StudentKnowledgeGraphFocusContext | null>(null);

  // Inline AI mistake diagnosis trigger state per card
  const [diagnoseNonceMap, setDiagnoseNonceMap] = useState<Record<string, number>>({});

  // Photo crop & vision recognition state in inline draft card
  const [recognizingPhoto, setRecognizingPhoto] = useState(false);
  const [photoStatusNote, setPhotoStatusNote] = useState<string | null>(null);
  const [photoGuardNotice, setPhotoGuardNotice] = useState<string | null>(null);
  const photoAbortRef = useRef<AbortController | null>(null);

  // In-card variant practice state keyed by mistake id
  const [practiceMap, setPracticeMap] = useState<Record<string, CardPracticeState>>({});
  const practiceMapRef = useRef<Record<string, CardPracticeState>>(practiceMap);
  practiceMapRef.current = practiceMap;
  const practiceAbortMapRef = useRef<Record<string, AbortController>>({});

  useEffect(() => {
    return () => {
      photoAbortRef.current?.abort();
      for (const ctrl of Object.values(practiceAbortMapRef.current)) {
        ctrl.abort();
      }
      practiceAbortMapRef.current = {};
    };
  }, []);

  useEffect(() => {
    if (inlineDraftScrollNonce <= 0 || mode !== "catalog") return;
    const scrollAndFocusDraft = () => {
      const node = inlineDraftCardRef.current;
      if (node && typeof node.scrollIntoView === "function") {
        node.scrollIntoView({ behavior: getScrollBehavior(node), block: "start" });
      }
      const focusEl = inlineDraftQuestionRef.current;
      if (focusEl && typeof focusEl.focus === "function") {
        focusEl.focus({ preventScroll: true });
      }
    };
    const rafId =
      typeof window !== "undefined" && typeof window.requestAnimationFrame === "function"
        ? window.requestAnimationFrame(scrollAndFocusDraft)
        : null;
    if (rafId === null) {
      scrollAndFocusDraft();
    }
    return () => {
      if (rafId !== null && typeof window !== "undefined") {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [inlineDraftScrollNonce, mode]);

  const applyMistakeNavigationFilter = useCallback((filter?: MistakeNavigationFilter) => {
    setMode("catalog");
    if (!filter) return;
    const nextSubject = filter.subject?.trim();
    const nextKnowledgePoint = filter.knowledgePoint?.trim();
    const nextTextbookId = filter.textbookId?.trim();
    const nextChapterId = filter.chapterId?.trim();
    setSubjectFilter(nextSubject || "all");
    setKnowledgePointFilter(nextKnowledgePoint ?? "");
    setActiveKnowledgeNodeId(filter.nodeId?.trim() || null);
    setTextbookFilter(nextTextbookId || "all");
    setChapterFilter(nextChapterId || "all");
    setActiveChapterLabel(filter.chapterTitle?.trim() || "");
    setMasteryFilter("all");
    setSearchQuery("");
  }, []);

  const handleClearAllFilters = useCallback(() => {
    setSubjectFilter("all");
    setTextbookFilter("all");
    setChapterFilter("all");
    setActiveChapterLabel("");
    setMasteryFilter("all");
    setSearchQuery("");
    setKnowledgePointFilter("");
    setActiveKnowledgeNodeId(null);
  }, []);

  useEffect(() => {
    if (initialMode) {
      setMode(initialMode);
      onClearInitialMode?.();
    }
  }, [initialMode, onClearInitialMode]);

  useEffect(() => {
    if (!initialFilter) return;
    applyMistakeNavigationFilter(initialFilter);
    onClearInitialFilter?.();
  }, [applyMistakeNavigationFilter, initialFilter, onClearInitialFilter]);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [allRes, dueRes, statsRes] = await Promise.allSettled([
        listStudentMistakes(),
        listDueStudentMistakes(),
        getStudentMistakeReviewStats(),
      ]);
      if (allRes.status === "fulfilled") {
        setMistakes(allRes.value.mistakes ?? []);
      }
      if (dueRes.status === "fulfilled") {
        const items = dueRes.value.items ?? dueRes.value.dueMistakes ?? [];
        setDueQueue(items);
      }
      if (statsRes.status === "fulfilled") {
        setStats(statsRes.value);
        // 服务端 stats.reviewedToday 已包含本轮已落库评分，刷新成功时必须归零本地会话增量，避免撤销后双倍虚增
        setReviewedInSession(0);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useAgentWorkspaceRefresh(["mistakes"], () => {
    void loadData();
  });

  // 消费来自 Agent 的「错题录入」表单预填草稿
  const lastConsumedPrefillNonceRef = useRef<number | null>(null);
  useEffect(() => {
    if (!pendingAgentPrefill || pendingAgentPrefill.formKey !== "student_mistake") return;
    if (lastConsumedPrefillNonceRef.current === pendingAgentPrefill.nonce) return;
    lastConsumedPrefillNonceRef.current = pendingAgentPrefill.nonce;

    const params = pendingAgentPrefill.draftParams ?? {};
    const readStr = (key: string): string => {
      const val = params[key];
      return typeof val === "string" ? val.trim() : "";
    };

    const nextSubject = readStr("subject");
    const nextKp = readStr("knowledgePoint") || readStr("topic");
    const nextQuestion =
      readStr("questionText") || readStr("question") || readStr("stem") || readStr("content");
    const nextStudentAns = readStr("studentAnswer") || readStr("myAnswer");
    const nextCorrectAns = readStr("correctAnswer") || readStr("answer");
    const nextErrorReason = readStr("errorReason") || readStr("reason");
    const nextNotes = readStr("notes") || readStr("reflection") || readStr("summary");
    const nextTextbookId = readStr("textbookId");
    const nextChapterId = readStr("chapterId");
    const rawPage = params.sourcePage ?? params.pageNumber;
    const nextSourcePage =
      typeof rawPage === "number" && Number.isFinite(rawPage) && rawPage > 0
        ? String(Math.floor(rawPage))
        : typeof rawPage === "string" && rawPage.trim()
          ? rawPage.trim()
          : "";
    const rawDifficulty = readStr("difficulty");
    const nextDifficulty: MistakeDifficulty =
      rawDifficulty === "easy" || rawDifficulty === "medium" || rawDifficulty === "hard"
        ? rawDifficulty
        : "medium";

    photoAbortRef.current?.abort();
    photoAbortRef.current = null;
    setRecognizingPhoto(false);
    setPhotoStatusNote(null);
    setPhotoGuardNotice(null);
    ensureTextbookOptionsLoaded();
    if (nextTextbookId) {
      ensureTextbookChaptersLoaded(nextTextbookId);
    }
    setMode("catalog");
    setInlineDraft({
      editingId: null,
      subject: nextSubject || "数学",
      knowledgePoint: nextKp,
      questionText: nextQuestion,
      studentAnswer: nextStudentAns,
      correctAnswer: nextCorrectAns,
      errorReason: nextErrorReason,
      difficulty: nextDifficulty,
      notes: nextNotes,
      textbookId: nextTextbookId,
      chapterId: nextChapterId,
      sourcePage: nextSourcePage,
      autoDetectedHint: null,
      showPhotoCropper: false,
      showAdvancedFields: Boolean(nextStudentAns || nextCorrectAns),
      subjectTouched: Boolean(nextSubject),
    });
    setInlineDraftScrollNonce((n) => n + 1);
    onClearPendingPrefill?.();
  }, [
    ensureTextbookChaptersLoaded,
    ensureTextbookOptionsLoaded,
    onClearPendingPrefill,
    pendingAgentPrefill,
  ]);

  // 消费来自 Agent 的错题本子页签与实体聚焦
  const lastConsumedFocusNonceRef = useRef<number | null>(null);
  useEffect(() => {
    if (!pendingEntityFocus || pendingEntityFocus.tab !== "mistakes") return;
    if (lastConsumedFocusNonceRef.current === pendingEntityFocus.nonce) return;

    const sub = pendingEntityFocus.subtab;
    if (sub === "catalog" || sub === "review" || sub === "knowledge") {
      setMode(sub);
    }
    const targetMistakeId = pendingEntityFocus.mistakeId || pendingEntityFocus.entityId;
    if (targetMistakeId) {
      if (loading && mistakes.length === 0) return;
      const matched = mistakes.find((item) => item.id === targetMistakeId);
      if (matched) {
        if (!sub) setMode("catalog");
        setSearchQuery(matched.knowledgePoint || matched.questionText.slice(0, 24));
      }
    }
    lastConsumedFocusNonceRef.current = pendingEntityFocus.nonce;
    onClearEntityFocus?.();
  }, [pendingEntityFocus, loading, mistakes, onClearEntityFocus]);

  const activeReviewCard = dueQueue[0] ?? null;
  const activeReviewMatchedTool = useMemo(
    () =>
      activeReviewCard
        ? matchMistakeSubjectTool({
            subject: activeReviewCard.subject,
            knowledgePoint: activeReviewCard.knowledgePoint,
          })
        : null,
    [activeReviewCard],
  );

  useEffect(() => {
    cardShownAtRef.current = Date.now();
    setFlipped(false);
  }, [activeReviewCard?.id]);

  const handleUndoReview = useCallback(
    async (record: LastUndoRecord | null) => {
      if (!record) return;
      if (!guardWrite("撤销错题复习评分")) return;
      try {
        await undoStudentMistakeReview(record.mistakeId, {
          reviewLogId: record.reviewLogId,
          previousSnapshot: record.previousSnapshot,
        });
        setLastUndo(null);
        setReviewedInSession((n) => Math.max(0, n - 1));
        toast.success(`已撤销「${record.mistakeTitle}」的上一次复习评分`);
        void loadData();
        onRefreshHub?.();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "撤销复习评分失败");
      }
    },
    [guardWrite, loadData, onRefreshHub],
  );

  const handleRateCard = useCallback(
    async (rating: FsrsRating) => {
      if (!activeReviewCard || reviewing) return;
      if (!guardWrite("提交错题复习记忆评分")) return;

      setReviewing(true);
      const elapsedMs = Math.max(500, Date.now() - cardShownAtRef.current);
      try {
        const res = await reviewStudentMistake(activeReviewCard.id, { rating, elapsedMs });
        const undoInfo: LastUndoRecord | null =
          res.reviewLog && res.previousSnapshot
            ? {
                mistakeId: activeReviewCard.id,
                reviewLogId: res.reviewLog.id,
                previousSnapshot: res.previousSnapshot,
                mistakeTitle: activeReviewCard.knowledgePoint || activeReviewCard.subject,
              }
            : null;

        setLastUndo(undoInfo);
        setReviewedInSession((n) => n + 1);
        setDueQueue((prev) => prev.slice(1));
        setMistakes((prev) =>
          prev.map((m) => (m.id === activeReviewCard.id ? res.mistake : m)),
        );
        onRefreshHub?.();

        const ratingLabel = ratingButtons.find((r) => r.rating === rating)?.label ?? "已评分";
        toast.success(`已记录「${ratingLabel}」，系统已规划下次记忆巩固时间`, {
          action: undoInfo
            ? {
                label: "撤销 (Ctrl+Z)",
                onClick: () => void handleUndoReview(undoInfo),
              }
            : undefined,
        });
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "提交记忆评分失败");
      } finally {
        setReviewing(false);
      }
    },
    [activeReviewCard, guardWrite, handleUndoReview, onRefreshHub, ratingButtons, reviewing],
  );

  // Full keyboard review flow: Space to flip, 1-4 to rate, Ctrl/Cmd+Z to undo (ignored on inputs/dialogs)
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        mode !== "review" ||
        Boolean(deleteTarget) ||
        Boolean(inlineDraft)
      ) {
        return;
      }
      if (isKeyboardInputTarget(e.target)) return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        if (!lastUndo) return;
        e.preventDefault();
        void handleUndoReview(lastUndo);
        return;
      }

      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (!activeReviewCard) return;

      if (e.code === "Space" || e.key === " ") {
        e.preventDefault();
        setFlipped((prev) => !prev);
        return;
      }

      if (e.key === "1" || e.key === "2" || e.key === "3" || e.key === "4") {
        if (reviewing) return;
        e.preventDefault();
        void handleRateCard(Number(e.key) as FsrsRating);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    activeReviewCard,
    deleteTarget,
    handleRateCard,
    handleUndoReview,
    inlineDraft,
    lastUndo,
    mode,
    reviewing,
  ]);

  const closeInlineDraft = useCallback(() => {
    photoAbortRef.current?.abort();
    photoAbortRef.current = null;
    setRecognizingPhoto(false);
    setPhotoStatusNote(null);
    setPhotoGuardNotice(null);
    setInlineDraft(null);
  }, []);

  // 新增/编辑错题草稿卡展开时支持 Escape 快捷收起（避开输入法组合态 isComposing）
  useEffect(() => {
    if (!inlineDraft || typeof window === "undefined") return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (e.isComposing) return;
      if (e.defaultPrevented) return;
      if (savingInlineDraft || deleteTarget || worksheetDialogOpen || backfillDialogOpen) return;
      e.preventDefault();
      closeInlineDraft();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    backfillDialogOpen,
    closeInlineDraft,
    deleteTarget,
    inlineDraft,
    savingInlineDraft,
    worksheetDialogOpen,
  ]);

  const openInlineDraft = useCallback(
    (prefillStem = "", openPhoto = false) => {
      photoAbortRef.current?.abort();
      photoAbortRef.current = null;
      setRecognizingPhoto(false);
      setPhotoStatusNote(null);
      setPhotoGuardNotice(null);
      const trimmed = prefillStem.trim();
      const inferred = trimmed ? inferMistakeFieldsFromStem(trimmed) : null;
      const detected =
        inferred && (inferred.subject || inferred.knowledgePoint)
          ? [inferred.subject, inferred.knowledgePoint].filter(Boolean).join(" · ")
          : null;
      ensureTextbookOptionsLoaded();
      setMode("catalog");
      setInlineDraft({
        editingId: null,
        subject: inferred?.subject || "数学",
        knowledgePoint: inferred?.knowledgePoint || "",
        questionText: inferred?.cleanedQuestion || trimmed,
        studentAnswer: "",
        correctAnswer: "",
        errorReason: "",
        difficulty: "medium",
        notes: "",
        textbookId: "",
        chapterId: "",
        sourcePage: "",
        autoDetectedHint: detected,
        showPhotoCropper: openPhoto && !effectiveExamLocked,
        showAdvancedFields: false,
        subjectTouched: Boolean(inferred?.subject),
      });
      setInlineDraftScrollNonce((n) => n + 1);
    },
    [effectiveExamLocked, ensureTextbookOptionsLoaded],
  );

  const handleSaveInlineDraft = async () => {
    if (!inlineDraft || savingInlineDraft) return;
    const questionText = inlineDraft.questionText.trim();
    const knowledgePoint =
      inlineDraft.knowledgePoint.trim() || `${inlineDraft.subject.trim() || "数学"}易错点`;
    if (!questionText) {
      toast.error("请填写错题题干内容");
      return;
    }
    const isEditing = Boolean(inlineDraft.editingId);
    if (!guardWrite(isEditing ? "编辑错题笔记" : "新增错题")) return;
    setSavingInlineDraft(true);
    try {
      const nextTextbookId = inlineDraft.textbookId.trim() || null;
      const nextChapterId = nextTextbookId ? inlineDraft.chapterId.trim() || null : null;
      const nextSourcePage = nextTextbookId
        ? parseOptionalPositivePage(inlineDraft.sourcePage)
        : null;
      const payload = {
        subject: inlineDraft.subject.trim() || "数学",
        knowledgePoint,
        questionText,
        studentAnswer: inlineDraft.studentAnswer.trim(),
        correctAnswer: inlineDraft.correctAnswer.trim(),
        errorReason: inlineDraft.errorReason.trim(),
        difficulty: inlineDraft.difficulty,
        notes: inlineDraft.notes.trim(),
        textbookId: nextTextbookId,
        chapterId: nextChapterId,
        sourcePage: nextSourcePage,
      };
      if (inlineDraft.editingId) {
        const targetId = inlineDraft.editingId;
        const res = await updateStudentMistake(targetId, payload);
        setMistakes((prev) => prev.map((m) => (m.id === targetId ? res.mistake : m)));
        setDueQueue((prev) => prev.map((m) => (m.id === targetId ? res.mistake : m)));
        toast.success("已更新错题活页卡片");
      } else {
        const res = await createStudentMistake(payload);
        setMistakes((prev) => [res.mistake, ...prev]);
        toast.success("已将新错题收入活页错题本");
      }
      setInlineDraft(null);
      setPhotoStatusNote(null);
      setPhotoGuardNotice(null);
      onRefreshHub?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存错题失败");
    } finally {
      setSavingInlineDraft(false);
    }
  };

  const handleRecognizePhoto = async (processed: ProcessedPhotoResult) => {
    if (effectiveExamLocked) {
      toast.error("考试锁定期间已暂停拍照识题，交卷后自动恢复。");
      return;
    }
    if (!guardWrite("拍照识题预填")) return;

    photoAbortRef.current?.abort();
    const controller = new AbortController();
    photoAbortRef.current = controller;

    setRecognizingPhoto(true);
    setPhotoStatusNote("正在识别裁剪后的错题内容并预填草稿卡...");
    setPhotoGuardNotice(null);

    try {
      const providerCfg = getActiveProviderRequestConfig(loadClientAISettings(userId));
      const res = await recognizeStudentMistakePhoto(
        {
          ...providerCfg,
          imageDataUrl: processed.dataUrl,
          subject: inlineDraft?.subjectTouched ? inlineDraft.subject.trim() || undefined : undefined,
        },
        { signal: controller.signal },
      );

      if (!res.recognized || !res.draft) {
        const msg = res.reason || "未能识别出清晰题目，请重新框选单道错题或开启去阴影增强后重试";
        setPhotoStatusNote(msg);
        toast.error(msg);
        return;
      }

      const draft = res.draft;
      const detectedSummary = [draft.subject?.trim(), draft.knowledgePoint?.trim()]
        .filter(Boolean)
        .join(" · ");

      setInlineDraft((prev) =>
        prev
          ? {
              ...prev,
              questionText: draft.questionText?.trim() || prev.questionText,
              subject: draft.subject?.trim() || prev.subject,
              knowledgePoint: draft.knowledgePoint?.trim() || prev.knowledgePoint,
              studentAnswer: draft.studentAnswer?.trim() || prev.studentAnswer,
              correctAnswer: draft.correctAnswer?.trim() || prev.correctAnswer,
              errorReason: draft.errorReason?.trim() || prev.errorReason,
              autoDetectedHint: detectedSummary || prev.autoDetectedHint,
              showPhotoCropper: false,
              showAdvancedFields:
                prev.showAdvancedFields ||
                Boolean(draft.studentAnswer?.trim() || draft.correctAnswer?.trim()),
              subjectTouched: Boolean(draft.subject?.trim()) || prev.subjectTouched,
            }
          : prev,
      );

      if (draft.answerGuardTriggered || draft.isBlankQuestion) {
        setPhotoGuardNotice(
          "检测到空白原题，已启用防抄作业引导模式：系统已为你提取题干与知识点，但不会直接给出参考答案。请先补充自己的思考过程，或向苏格拉底助教求助。",
        );
      } else {
        setPhotoGuardNotice(null);
      }

      const compressedKb = Math.max(1, Math.round(processed.compressedBytes / 1024));
      setPhotoStatusNote(`识题完成（已压缩至 ${compressedKb} KB），请核对草稿卡后一键入库`);
      toast.success("已自动识别错题并预填至草稿卡");
    } catch (err) {
      if (isAbortError(err)) return;
      const msg = formatStudentAIErrorMessage(err, "拍照识题失败，请重试");
      setPhotoStatusNote(msg);
      toast.error(msg);
    } finally {
      if (photoAbortRef.current === controller) {
        photoAbortRef.current = null;
      }
      setRecognizingPhoto(false);
    }
  };

  const handleOpenOrTogglePractice = useCallback(
    async (item: MistakeNotebookItem, forceRegenerate = false) => {
      if (effectiveExamLocked) {
        toast.error("考试锁定期间已暂停变式巩固练习，交卷后自动恢复。");
        return;
      }

      const existing = practiceMapRef.current[item.id];
      if (!forceRegenerate && existing?.session) {
        setPracticeMap((prev) => ({
          ...prev,
          [item.id]: { ...existing, open: !existing.open },
        }));
        return;
      }

      if (!stableGuardWrite("生成错题变式巩固练习")) return;

      practiceAbortMapRef.current[item.id]?.abort();
      const controller = new AbortController();
      practiceAbortMapRef.current[item.id] = controller;

      setPracticeMap((prev) => ({
        ...prev,
        [item.id]: {
          open: true,
          loading: true,
          submitting: false,
          session: forceRegenerate ? null : prev[item.id]?.session ?? null,
          answers: {},
          result: null,
          error: null,
          showHintIds: {},
        },
      }));

      try {
        const providerCfg = getActiveProviderRequestConfig(loadClientAISettings(userId));
        const res = await generateStudentMistakePractice(
          item.id,
          {
            ...providerCfg,
            knowledgePoint: item.knowledgePoint,
            questionCount: 2,
            textbookId: item.textbookId ?? undefined,
            chapterId: item.chapterId ?? undefined,
          },
          { signal: controller.signal },
        );

        setPracticeMap((prev) => ({
          ...prev,
          [item.id]: {
            open: true,
            loading: false,
            submitting: false,
            session: res.session,
            answers: {},
            result: null,
            error: null,
            showHintIds: {},
          },
        }));
      } catch (err) {
        if (isAbortError(err)) return;
        const msg = formatStudentAIErrorMessage(err, "生成变式巩固题失败，请稍后重试");
        setPracticeMap((prev) => ({
          ...prev,
          [item.id]: {
            open: true,
            loading: false,
            submitting: false,
            session: null,
            answers: {},
            result: null,
            error: msg,
            showHintIds: {},
          },
        }));
        toast.error(msg);
      } finally {
        if (practiceAbortMapRef.current[item.id] === controller) {
          delete practiceAbortMapRef.current[item.id];
        }
      }
    },
    [effectiveExamLocked, stableGuardWrite, userId],
  );

  const handleClosePractice = useCallback((itemId: string) => {
    setPracticeMap((prev) => ({
      ...prev,
      [itemId]: { ...prev[itemId], open: false },
    }));
  }, []);

  const handleTogglePracticeHint = useCallback((itemId: string, questionId: string) => {
    setPracticeMap((prev) => ({
      ...prev,
      [itemId]: {
        ...prev[itemId],
        showHintIds: {
          ...prev[itemId].showHintIds,
          [questionId]: !prev[itemId].showHintIds[questionId],
        },
      },
    }));
  }, []);

  const handleUpdatePracticeAnswer = useCallback(
    (itemId: string, questionId: string, answer: string) => {
      setPracticeMap((prev) => ({
        ...prev,
        [itemId]: {
          ...prev[itemId],
          answers: {
            ...prev[itemId].answers,
            [questionId]: answer,
          },
        },
      }));
    },
    [],
  );

  const handleSubmitPractice = useCallback(
    async (item: MistakeNotebookItem) => {
      const state = practiceMapRef.current[item.id];
      if (!state?.session || state.submitting) return;
      if (effectiveExamLocked) {
        toast.error("考试锁定期间已暂停提交变式巩固练习，交卷后自动恢复。");
        return;
      }
      if (!stableGuardWrite("提交变式巩固作答")) return;

      const answersPayload = state.session.questions.map((q) => ({
        questionId: q.id,
        answer: (state.answers[q.id] ?? "").trim(),
      }));
      const hasAnyAnswer = answersPayload.some((a) => a.answer.length > 0);
      if (!hasAnyAnswer) {
        toast.error("请至少作答一题后再提交批改");
        return;
      }

      practiceAbortMapRef.current[item.id]?.abort();
      const controller = new AbortController();
      practiceAbortMapRef.current[item.id] = controller;

      setPracticeMap((prev) => ({
        ...prev,
        [item.id]: { ...prev[item.id], submitting: true, error: null },
      }));

      try {
        const providerCfg = getActiveProviderRequestConfig(loadClientAISettings(userId));
        const res = await submitStudentPracticeSession(
          state.session.id,
          {
            ...providerCfg,
            answers: answersPayload,
          },
          { signal: controller.signal },
        );

        setPracticeMap((prev) => ({
          ...prev,
          [item.id]: {
            ...prev[item.id],
            submitting: false,
            session: res.session ?? prev[item.id].session,
            result: res,
            error: null,
          },
        }));

        if (res.updatedMistake) {
          const updated = res.updatedMistake;
          setMistakes((prev) => prev.map((m) => (m.id === updated.id ? updated : m)));
          setDueQueue((prev) => prev.map((m) => (m.id === updated.id ? updated : m)));
        }
        onRefreshHubRef.current?.();
        toast.success("变式巩固已批改，已同步更新记忆曲线与下次复习时间");
      } catch (err) {
        if (isAbortError(err)) return;
        const msg = formatStudentAIErrorMessage(err, "提交变式巩固失败，请重试");
        setPracticeMap((prev) => ({
          ...prev,
          [item.id]: { ...prev[item.id], submitting: false, error: msg },
        }));
        toast.error(msg);
      } finally {
        if (practiceAbortMapRef.current[item.id] === controller) {
          delete practiceAbortMapRef.current[item.id];
        }
      }
    },
    [effectiveExamLocked, stableGuardWrite, userId],
  );

  const handleCardItemUpdated = useCallback((updated: MistakeNotebookItem) => {
    setMistakes((prev) => prev.map((m) => (m.id === updated.id ? updated : m)));
    setDueQueue((prev) => prev.map((m) => (m.id === updated.id ? updated : m)));
  }, []);

  const handleCycleInlineDifficulty = useCallback(
    async (item: MistakeNotebookItem) => {
      if (savingDifficultyIdRef.current === item.id) return;
      if (!stableGuardWrite("切换错题难度标签")) return;
      const currentIdx = DIFFICULTY_CYCLE.indexOf(item.difficulty);
      const nextDifficulty = DIFFICULTY_CYCLE[(currentIdx + 1) % DIFFICULTY_CYCLE.length];
      setSavingDifficultyId(item.id);
      try {
        const res = await updateStudentMistake(item.id, { difficulty: nextDifficulty });
        setMistakes((prev) => prev.map((m) => (m.id === item.id ? res.mistake : m)));
        setDueQueue((prev) => prev.map((m) => (m.id === item.id ? res.mistake : m)));
        toast.success(`难度已调整为「${DIFFICULTY_LABELS[nextDifficulty]}」`);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "更新难度失败");
      } finally {
        setSavingDifficultyId(null);
      }
    },
    [stableGuardWrite],
  );

  const handleToggleMastered = useCallback(
    async (item: MistakeNotebookItem) => {
      if (!stableGuardWrite("更新错题掌握状态")) return;
      const nextStatus: MistakeMasteryStatus =
        item.masteryStatus === "mastered" ? "reviewing" : "mastered";
      try {
        const res = await updateStudentMistake(item.id, { masteryStatus: nextStatus });
        setMistakes((prev) => prev.map((m) => (m.id === item.id ? res.mistake : m)));
        onRefreshHubRef.current?.();
        toast.success(nextStatus === "mastered" ? "已盖章标记为「已掌握」" : "已重新放回复习队列");
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "更新状态失败");
      }
    },
    [stableGuardWrite],
  );

  const requestMistakeDiagnosisDraft = useCallback(
    async (
      params: {
        subject: string;
        knowledgePoint: string;
        questionText: string;
        studentAnswer: string;
        correctAnswer: string;
      },
      helpers: { signal: AbortSignal; setProgressText: (text: string) => void },
    ): Promise<MistakeDiagnosisDraft> => {
      if (effectiveExamLocked) {
        throw new Error("考试锁定期间已暂停 AI 错因诊断功能，交卷后自动恢复。");
      }
      if (!stableGuardWrite("生成 AI 错因诊断草稿")) {
        throw new Error("当前为体验沙盒模式，请登录后使用 AI 错因诊断");
      }
      return requestStructuredAIDraft<MistakeDiagnosisDraft>({
        role: "student",
        scenario: "student_mistake_diagnosis",
        activeTab: "mistakes",
        tabLabel: "错题本错因诊断",
        userId,
        studentId,
        signal: helpers.signal,
        onProgress: helpers.setProgressText,
        contextHint: `学科:${params.subject || "综合"} · 知识点:${params.knowledgePoint || "未标注"}`,
        input: `学科：${params.subject || "综合"}\n知识点：${params.knowledgePoint || "未标注"}\n原题题干：${params.questionText}\n当时作答：${params.studentAnswer || "未填写"}\n参考正解：${params.correctAnswer || "未填写"}`,
        parse: (raw) =>
          parseMistakeDiagnosisDraft(raw, {
            subject: params.subject,
            knowledgePoint: params.knowledgePoint,
            questionText: params.questionText,
          }),
      });
    },
    [effectiveExamLocked, stableGuardWrite, studentId, userId],
  );

  const handleConfirmCardDiagnosis = useCallback(
    async (item: MistakeNotebookItem, draft: MistakeDiagnosisDraft) => {
      if (!stableGuardWrite("确认保存错因诊断")) return;
      const formatted = formatMistakeDiagnosisForRecord(draft);
      const mergedNotes = formatted.notes || item.notes;
      const res = await updateStudentMistake(item.id, {
        errorReason: formatted.errorReason,
        notes: mergedNotes,
        ...(formatted.knowledgePoint && !item.knowledgePoint.trim()
          ? { knowledgePoint: formatted.knowledgePoint }
          : {}),
      });
      setMistakes((prev) => prev.map((m) => (m.id === item.id ? res.mistake : m)));
      setDueQueue((prev) => prev.map((m) => (m.id === item.id ? res.mistake : m)));
      toast.success("已将错因诊断保存至该错题记录");
    },
    [stableGuardWrite],
  );

  const handleToggleCardMenu = useCallback((itemId: string) => {
    setOpenCardMenuId((prev) => (prev === itemId ? null : itemId));
  }, []);

  const handleCloseCardMenu = useCallback(() => {
    setOpenCardMenuId(null);
  }, []);

  const handleTriggerCardDiagnose = useCallback((itemId: string) => {
    setDiagnoseNonceMap((prev) => ({
      ...prev,
      [itemId]: (prev[itemId] ?? 0) + 1,
    }));
  }, []);

  const handleRequestDeleteCard = useCallback((item: MistakeNotebookItem) => {
    setDeleteTarget(item);
  }, []);

  const handleConfirmInlineDraftDiagnosis = (draft: MistakeDiagnosisDraft) => {
    const formatted = formatMistakeDiagnosisForRecord(draft);
    setInlineDraft((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        errorReason: formatted.errorReason,
        notes: formatted.notes || prev.notes,
        knowledgePoint:
          formatted.knowledgePoint && !prev.knowledgePoint.trim()
            ? formatted.knowledgePoint
            : prev.knowledgePoint,
      };
    });
    toast.success("已将错因诊断草稿填入草稿卡，点击保存即可落库");
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    if (!guardWrite("删除错题记录")) {
      setDeleteTarget(null);
      return;
    }
    try {
      await deleteStudentMistake(deleteTarget.id);
      setMistakes((prev) => prev.filter((m) => m.id !== deleteTarget.id));
      setDueQueue((prev) => prev.filter((m) => m.id !== deleteTarget.id));
      onRefreshHub?.();
      toast.success("已从错题本移除该卡片");
      setDeleteTarget(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "删除错题失败");
    }
  };

  const subjects = useMemo(() => {
    const set = new Set<string>();
    for (const m of mistakes) {
      if (m.subject) set.add(m.subject);
    }
    return Array.from(set);
  }, [mistakes]);

  const subjectSelectOptions = useMemo(() => {
    if (subjectFilter === "all" || subjects.includes(subjectFilter)) {
      return subjects;
    }
    return [subjectFilter, ...subjects];
  }, [subjectFilter, subjects]);

  const prevMergedTextbookOptionsRef = useRef<TextbookSelectOption[]>([]);
  const mergedTextbookOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const tb of catalogTextbooks) {
      map.set(tb.id, tb.title);
    }
    for (const m of mistakes) {
      if (m.textbookId && !map.has(m.textbookId)) {
        map.set(
          m.textbookId,
          (locale === "en" ? m.textbookTitleEn || m.textbookTitle : m.textbookTitle || m.textbookTitleEn)?.trim() ||
            m.textbookId,
        );
      }
    }
    const next = Array.from(map.entries()).map(([id, title]) => ({ id, title }));
    const prev = prevMergedTextbookOptionsRef.current;
    if (
      prev.length === next.length &&
      prev.every((item, i) => item.id === next[i]?.id && item.title === next[i]?.title)
    ) {
      return prev;
    }
    prevMergedTextbookOptionsRef.current = next;
    return next;
  }, [catalogTextbooks, locale, mistakes]);

  const filterChapterOptions = useMemo(() => {
    const map = new Map<string, string>();
    if (textbookFilter !== "all") {
      for (const ch of chaptersByTextbookId[textbookFilter] ?? []) {
        map.set(ch.id, ch.label);
      }
    }
    for (const m of mistakes) {
      if (!m.chapterId) continue;
      if (textbookFilter !== "all" && m.textbookId !== textbookFilter) continue;
      if (!map.has(m.chapterId)) {
        map.set(
          m.chapterId,
          (locale === "en" ? m.chapterTitleEn || m.chapterTitle : m.chapterTitle || m.chapterTitleEn)?.trim() ||
            m.chapterId,
        );
      }
    }
    if (chapterFilter !== "all" && !map.has(chapterFilter)) {
      map.set(chapterFilter, activeChapterLabel || chapterFilter);
    }
    return Array.from(map.entries()).map(([id, label]) => ({ id, label }));
  }, [activeChapterLabel, chapterFilter, chaptersByTextbookId, locale, mistakes, textbookFilter]);

  const filteredMistakes = useMemo(() => {
    const q = deferredSearchQuery.trim().toLowerCase();
    const isKnowledgeChapterUnion = Boolean(
      activeKnowledgeNodeId && chapterFilter !== "all" && knowledgePointFilter.trim(),
    );
    return mistakes.filter((m) => {
      if (isKnowledgeChapterUnion) {
        const chapterMatched = Boolean(m.chapterId && m.chapterId === chapterFilter);
        const kpMatched =
          (subjectFilter === "all" || matchesBilingualSubject(m.subject, subjectFilter)) &&
          matchesKnowledgePointFilter(m.knowledgePoint, knowledgePointFilter);
        if (!chapterMatched && !kpMatched) return false;
      } else {
        if (subjectFilter !== "all" && !matchesBilingualSubject(m.subject, subjectFilter)) return false;
        if (knowledgePointFilter && !matchesKnowledgePointFilter(m.knowledgePoint, knowledgePointFilter)) {
          return false;
        }
        if (textbookFilter !== "all" && m.textbookId !== textbookFilter) return false;
        if (chapterFilter !== "all" && m.chapterId !== chapterFilter) return false;
      }
      if (masteryFilter !== "all" && m.masteryStatus !== masteryFilter) return false;
      if (q) {
        const hay = `${m.subject} ${m.knowledgePoint} ${m.questionText} ${m.errorReason} ${m.textbookTitle ?? ""} ${m.chapterTitle ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [
    activeKnowledgeNodeId,
    chapterFilter,
    deferredSearchQuery,
    knowledgePointFilter,
    masteryFilter,
    mistakes,
    subjectFilter,
    textbookFilter,
  ]);

  const hasKnowledgeFilterContext =
    Boolean(knowledgePointFilter.trim()) ||
    Boolean(activeKnowledgeNodeId) ||
    textbookFilter !== "all" ||
    chapterFilter !== "all";
  const hasAnyActiveFilter =
    subjectFilter !== "all" ||
    masteryFilter !== "all" ||
    searchQuery.trim() !== "" ||
    hasKnowledgeFilterContext;

  useEffect(() => {
    setVisibleCount(CATALOG_PAGE_SIZE);
  }, [
    chapterFilter,
    deferredSearchQuery,
    knowledgePointFilter,
    masteryFilter,
    subjectFilter,
    textbookFilter,
  ]);

  const visibleMistakes = useMemo(
    () => filteredMistakes.slice(0, visibleCount),
    [filteredMistakes, visibleCount],
  );
  const remainingMistakesCount = Math.max(0, filteredMistakes.length - visibleMistakes.length);

  const studentWorksheetItems = useMemo(() => {
    if (!worksheetDialogOpen) return [];
    const presetItems = filterMistakesForWorksheetPreset(mistakes, worksheetPreset);
    const source = presetItems.length > 0 ? presetItems : filteredMistakes;
    return source.map(mistakeItemToWorksheetSnapshot);
  }, [worksheetDialogOpen, mistakes, worksheetPreset, filteredMistakes]);

  const reviewedToday = computeReviewedTodayCount(stats?.reviewedToday, reviewedInSession);
  const reviewTotalTarget = Math.max(1, reviewedToday + dueQueue.length);
  const reviewPercent = Math.min(100, Math.round((reviewedToday / reviewTotalTarget) * 100));
  const reviewStreakDays = Math.max(0, stats?.streakDays ?? 0);
  const last7DaysChartData = useMemo(
    () => buildReviewLast7DaysChartData(stats?.last7Days, reviewedToday),
    [stats?.last7Days, reviewedToday],
  );
  const handleToggleFlipCardClick = useCallback(() => {
    if (typeof window !== "undefined" && window.getSelection()?.toString()) {
      return;
    }
    setFlipped((prev) => !prev);
  }, []);

  const mistakesAssistantContext = useMemo(() => {
    const openPracticeEntry = Object.entries(practiceMap).find(([, st]) => st?.open);
    const openPracticeMistake = openPracticeEntry
      ? mistakes.find((m) => m.id === openPracticeEntry[0]) ?? null
      : null;
    const focusedMistakeId = inlineDraft?.editingId || openCardMenuId || null;
    const focusedMistake = focusedMistakeId
      ? mistakes.find((m) => m.id === focusedMistakeId) ?? null
      : null;

    return buildStudentMistakesAssistantContextPatch({
      mode,
      isExamLocked: effectiveExamLocked,
      totalMistakes: mistakes.length,
      filteredMistakesCount: filteredMistakes.length,
      dueCount: dueQueue.length,
      reviewedToday,
      subjectFilter,
      masteryFilter,
      focusedMistake: focusedMistake
        ? {
            id: focusedMistake.id,
            subject: focusedMistake.subject,
            knowledgePoint: focusedMistake.knowledgePoint,
            questionText: focusedMistake.questionText,
            masteryStatus: focusedMistake.masteryStatus,
          }
        : null,
      catalogMistakes: visibleMistakes.slice(0, 3).map((m) => ({
        id: m.id,
        subject: m.subject,
        knowledgePoint: m.knowledgePoint,
        questionText: m.questionText,
      })),
      activeReviewCard: activeReviewCard
        ? {
            id: activeReviewCard.id,
            subject: activeReviewCard.subject,
            knowledgePoint: activeReviewCard.knowledgePoint,
            questionText: activeReviewCard.questionText,
          }
        : null,
      activePractice:
        openPracticeEntry && openPracticeMistake
          ? {
              mistakeId: openPracticeMistake.id,
              sessionId: openPracticeEntry[1].session?.id ?? null,
              subject: openPracticeMistake.subject,
              knowledgePoint: openPracticeMistake.knowledgePoint,
              questionCount: openPracticeEntry[1].session?.questions?.length ?? 0,
              completed: Boolean(openPracticeEntry[1].result),
            }
          : null,
      knowledgeFocus: knowledgeFocusContext,
    });
  }, [
    activeReviewCard,
    dueQueue.length,
    effectiveExamLocked,
    filteredMistakes.length,
    inlineDraft?.editingId,
    knowledgeFocusContext,
    masteryFilter,
    mistakes,
    mode,
    openCardMenuId,
    practiceMap,
    reviewedToday,
    subjectFilter,
    visibleMistakes,
  ]);
  useRegisterAssistantContext(mistakesAssistantContext, "view");

  return (
    <div className="flex flex-col gap-6" data-student-view="mistakes">
      {/* 顶部纸眉 */}
      <Paper
        stock="paper"
        rules="none"
        fastener="clip"
        fastenerClassName="right-3 sm:right-4"
        seed="student-mistakes-header"
        className="space-y-4 p-6"
      >
        <div className="flex flex-wrap items-start justify-between gap-4 pr-10 sm:pr-12">
          <div className="space-y-1">
            <h2 className="font-hand text-2xl font-bold text-ink">错题与学情 · 间隔复习与知识掌握</h2>
            <p className="text-sm text-ink-muted">
              用翻卡自测巩固记忆，按遗忘曲线自动排期，并在同一工作区排查薄弱知识点与前置依赖
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2" data-testid="mistakes-header-actions">
            {onLaunchTutor ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={isExamLocked}
                data-testid="mistakes-launch-tutor-btn"
                onClick={() => {
                  const target = dueQueue[0] ?? mistakes[0];
                  onLaunchTutor(
                    target
                      ? {
                          subject: target.subject,
                          knowledgePoint: target.knowledgePoint,
                          mistakeId: target.id,
                          sourceTab: "mistakes",
                          sourceLabel: `错题 · ${target.knowledgePoint || target.subject}`,
                          prompt: `请结合我这道错题，用苏格拉底追问帮我分析错因：${target.questionText.slice(0, 120)}`,
                        }
                      : {
                          sourceTab: "mistakes",
                          sourceLabel: "错题与学情",
                        },
                  );
                }}
              >
                <Sparkles className="size-4 text-marker" />
                <span>问苏格拉底助教</span>
              </Button>
            ) : null}
            <Button
              type="button"
              size="sm"
              data-testid="mistakes-new-card-btn"
              onClick={() => openInlineDraft("")}
            >
              <Plus className="size-4" />
              <span>新增错题卡</span>
            </Button>
            <div className="relative">
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid="mistakes-more-tools-btn"
                aria-label="更多工具"
                aria-expanded={moreToolsOpen}
                aria-haspopup="menu"
                onClick={() => setMoreToolsOpen((prev) => !prev)}
              >
                <Wrench className="size-4 text-ink-you" />
                <span>更多工具</span>
              </Button>
              <div
                role="menu"
                aria-label="更多错题工具"
                data-testid="mistakes-more-tools-menu"
                className={
                  moreToolsOpen
                    ? "absolute right-0 top-full z-30 mt-1.5 min-w-[168px] rounded-sm border border-line bg-paper p-1 shadow-md"
                    : "hidden"
                }
              >
                <button
                  type="button"
                  role="menuitem"
                  data-testid="student-print-worksheet-btn"
                  className="flex w-full items-center gap-2 rounded-sm px-2.5 py-1.5 text-left text-xs text-ink transition-[background-color,transform] hover:bg-paper-shade active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pencil-mark focus-visible:ring-offset-1"
                  onClick={() => {
                    setMoreToolsOpen(false);
                    const dueItems = filterMistakesForWorksheetPreset(mistakes, "due_today");
                    setWorksheetPreset(dueItems.length > 0 ? "due_today" : "all_unmastered");
                    setWorksheetDialogOpen(true);
                  }}
                >
                  <Printer className="size-4 text-ink-you" />
                  <span>打印巩固卷</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  data-testid="student-backfill-worksheet-btn"
                  className="flex w-full items-center gap-2 rounded-sm px-2.5 py-1.5 text-left text-xs text-ink transition-[background-color,transform] hover:bg-paper-shade active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pencil-mark focus-visible:ring-offset-1"
                  onClick={() => {
                    setMoreToolsOpen(false);
                    setBackfillDialogOpen(true);
                  }}
                >
                  <ClipboardCheck className="size-4 text-green" />
                  <span>纸面重做回填</span>
                </button>
              </div>
            </div>
            <Seal
              variant="scallop"
              text={getMistakeDueSealText(dueQueue.length, locale)}
              tone="marker"
              size={54}
              seed="mistakes-due-seal"
            />
          </div>
        </div>

        <Tabs
          value={mode}
          onValueChange={(v) => setMode(v as "catalog" | "review" | "knowledge")}
          className="min-w-0 max-w-full"
        >
          <ScrollCueContainer direction="horizontal" className="max-w-full">
            <TabsList className="grid w-full max-w-none grid-cols-3 gap-1 overflow-x-visible sm:inline-flex sm:w-fit">
              <TabsTrigger
                value="catalog"
                data-testid="mistakes-tab-catalog"
                className="min-w-0 w-full justify-center px-1.5 text-sm whitespace-nowrap sm:w-auto sm:px-4 sm:text-[15px]"
              >
                <span className="truncate sm:hidden">错题({mistakes.length})</span>
                <span className="hidden sm:inline">错题本 ({mistakes.length})</span>
              </TabsTrigger>
              <TabsTrigger
                value="review"
                data-testid="mistakes-tab-review"
                className="min-w-0 w-full justify-center px-1.5 text-sm whitespace-nowrap sm:w-auto sm:px-4 sm:text-[15px]"
              >
                <span className="truncate sm:hidden">复习({dueQueue.length})</span>
                <span className="hidden sm:inline">间隔复习 ({dueQueue.length} 道到期)</span>
              </TabsTrigger>
              <TabsTrigger
                value="knowledge"
                data-testid="mistakes-tab-knowledge"
                className="min-w-0 w-full justify-center px-1.5 text-sm whitespace-nowrap sm:w-auto sm:px-4 sm:text-[15px]"
              >
                <span className="truncate sm:hidden">掌握</span>
                <span className="hidden sm:inline">知识掌握</span>
              </TabsTrigger>
            </TabsList>
          </ScrollCueContainer>

          {/* =================== 错题活页目录 =================== */}
          <TabsContent value="catalog" className="mt-4 space-y-4">
            <QuickPasteStemBar
              examLocked={effectiveExamLocked}
              onOpenInlineDraft={openInlineDraft}
            />

            {/* 原位单轨错题新建 / 编辑草稿卡 */}
            {inlineDraft ? (
              <div ref={inlineDraftCardRef}>
                <Paper
                  stock="index-card"
                  rules="none"
                  seed="inline-mistake-draft"
                  className="space-y-3 border-green/50 p-4"
                  data-testid="inline-mistake-draft-card"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="default">
                        {inlineDraft.editingId ? "编辑错题卡" : "新建错题草稿卡"}
                      </Badge>
                      {inlineDraft.autoDetectedHint ? (
                        <Badge variant="secondary" data-testid="inline-draft-detected-badge">
                          <Sparkles className="mr-1 size-3 text-marker" />
                          已识别：{inlineDraft.autoDetectedHint}
                        </Badge>
                      ) : null}
                    </div>
                    <div className="flex items-center gap-1.5">
                      {!inlineDraft.editingId ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          disabled={effectiveExamLocked}
                          data-testid="inline-draft-photo-toggle-btn"
                          title={
                            effectiveExamLocked
                              ? "考试锁定期间已暂停拍照识题，交卷后自动恢复"
                              : "拍照或选图后自由裁剪、去阴影并智能预填"
                          }
                          className="h-7 px-2 text-xs"
                          onClick={() =>
                            setInlineDraft((prev) =>
                              prev ? { ...prev, showPhotoCropper: !prev.showPhotoCropper } : prev,
                            )
                          }
                        >
                          {effectiveExamLocked ? (
                            <Lock className="size-3.5" />
                          ) : (
                            <Camera className="size-3.5" />
                          )}
                          <span>
                            {effectiveExamLocked
                              ? "拍照识题（锁定）"
                              : inlineDraft.showPhotoCropper
                                ? "收起拍照"
                                : "拍照识题"}
                          </span>
                        </Button>
                      ) : null}
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="h-7 px-2 text-xs text-ink-muted"
                        aria-label={inlineDraft.editingId ? "取消编辑错题" : "取消新建草稿"}
                        data-testid="inline-draft-cancel-btn"
                        onClick={closeInlineDraft}
                      >
                        <X className="size-3.5" />
                      </Button>
                    </div>
                  </div>

                  {inlineDraft.showPhotoCropper && !effectiveExamLocked ? (
                    <div className="space-y-2 rounded-sm border border-line-soft bg-paper-shade/35 p-3">
                      <Suspense
                        fallback={
                          <div className="flex items-center gap-2 py-4 text-xs text-ink-muted">
                            <Loader2 className="size-4 animate-spin text-ink-you" />
                            <span>正在加载拍照裁剪工具...</span>
                          </div>
                        }
                      >
                        <LazyMistakePhotoCropper
                          examLocked={effectiveExamLocked}
                          recognizing={recognizingPhoto}
                          statusNote={photoStatusNote}
                          onRecognize={handleRecognizePhoto}
                          onError={(msg) => {
                            setPhotoStatusNote(msg);
                            toast.error(msg);
                          }}
                        />
                      </Suspense>
                    </div>
                  ) : null}

                  {!inlineDraft.showPhotoCropper && photoStatusNote ? (
                    <p className="text-xs text-ink-muted">{photoStatusNote}</p>
                  ) : null}

                  {photoGuardNotice ? (
                    <div
                      className="flex items-start gap-2 rounded-md border border-dashed border-marker bg-paper-shade/55 px-3 py-2 text-xs leading-relaxed text-ink"
                      role="status"
                      data-testid="photo-answer-guard-banner"
                    >
                      <AlertTriangle className="mt-0.5 size-4 shrink-0 text-marker" />
                      <span>{photoGuardNotice}</span>
                    </div>
                  ) : null}

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                    <div className="space-y-1">
                      <Label htmlFor="inline-draft-subject" className="text-xs text-ink-muted">
                        学科
                      </Label>
                      <Input
                        id="inline-draft-subject"
                        data-testid="inline-draft-subject-input"
                        value={inlineDraft.subject}
                        onChange={(e) =>
                          setInlineDraft((prev) =>
                            prev
                              ? { ...prev, subject: e.target.value, subjectTouched: true }
                              : prev,
                          )
                        }
                        className="h-8 text-xs"
                        placeholder="数学 / 物理 / 英语..."
                      />
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="inline-draft-kp" className="text-xs text-ink-muted">
                        知识点
                      </Label>
                      <Input
                        id="inline-draft-kp"
                        data-testid="inline-draft-kp-input"
                        value={inlineDraft.knowledgePoint}
                        onChange={(e) =>
                          setInlineDraft((prev) =>
                            prev ? { ...prev, knowledgePoint: e.target.value } : prev,
                          )
                        }
                        className="h-8 text-xs"
                        placeholder="例如：二次函数与抛物线"
                      />
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="inline-draft-difficulty" className="text-xs text-ink-muted">
                        难度
                      </Label>
                      <Select
                        value={inlineDraft.difficulty}
                        onValueChange={(v) =>
                          setInlineDraft((prev) =>
                            prev ? { ...prev, difficulty: v as MistakeDifficulty } : prev,
                          )
                        }
                      >
                        <SelectTrigger id="inline-draft-difficulty" className="h-8 text-xs">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="easy">基础</SelectItem>
                          <SelectItem value="medium">中等</SelectItem>
                          <SelectItem value="hard">进阶</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  </div>

                  <div className="space-y-1">
                    <Label htmlFor="inline-draft-question" className="text-xs text-ink-muted">
                      原题题干
                    </Label>
                    <Textarea
                      ref={inlineDraftQuestionRef}
                      id="inline-draft-question"
                      data-testid="inline-draft-question-input"
                      rows={2}
                      value={inlineDraft.questionText}
                      onChange={(e) => {
                        const nextText = e.target.value;
                        setInlineDraft((prev) => {
                          if (!prev) return prev;
                          const inferred =
                            !prev.editingId &&
                            nextText.trim().length >= 6 &&
                            !prev.knowledgePoint.trim()
                              ? inferMistakeFieldsFromStem(nextText)
                              : null;
                          return {
                            ...prev,
                            questionText: nextText,
                            subject: inferred?.subject || prev.subject,
                            knowledgePoint: inferred?.knowledgePoint || prev.knowledgePoint,
                          };
                        });
                      }}
                      placeholder="输入或粘贴错题题干..."
                      className="text-sm"
                    />
                  </div>

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <Input
                      value={inlineDraft.errorReason}
                      data-testid="inline-draft-error-reason-input"
                      onChange={(e) =>
                        setInlineDraft((prev) =>
                          prev ? { ...prev, errorReason: e.target.value } : prev,
                        )
                      }
                      className="h-8 text-xs"
                      placeholder="错因归类（可选，如：公式符号记错）"
                      aria-label="草稿错因归类"
                    />
                    <Input
                      value={inlineDraft.notes}
                      data-testid="inline-draft-notes-input"
                      onChange={(e) =>
                        setInlineDraft((prev) => (prev ? { ...prev, notes: e.target.value } : prev))
                      }
                      className="h-8 text-xs"
                      placeholder="避坑反思（可选）"
                      aria-label="草稿避坑反思"
                    />
                  </div>

                  {/* 教材、章节与原页码绑定（主工作区内联表单） */}
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                    <div className="space-y-1">
                      <Label htmlFor="inline-draft-textbook" className="text-xs text-ink-muted">
                        关联教材（可选）
                      </Label>
                      <Select
                        value={inlineDraft.textbookId || NONE_SELECT_VALUE}
                        onValueChange={(v) => {
                          const nextTb = v === NONE_SELECT_VALUE ? "" : v;
                          setInlineDraft((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  textbookId: nextTb,
                                  chapterId: "",
                                  sourcePage: nextTb ? prev.sourcePage : "",
                                }
                              : prev,
                          );
                          if (nextTb) {
                            ensureTextbookChaptersLoaded(nextTb);
                          }
                        }}
                      >
                        <SelectTrigger
                          id="inline-draft-textbook"
                          data-testid="inline-draft-textbook-select"
                          className="h-8 text-xs"
                          aria-label="草稿关联教材"
                        >
                          <SelectValue placeholder="不关联教材" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={NONE_SELECT_VALUE}>不关联教材</SelectItem>
                          {mergedTextbookOptions.map((tb) => (
                            <SelectItem key={tb.id} value={tb.id}>
                              {tb.title}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="inline-draft-chapter" className="text-xs text-ink-muted">
                        关联章节（可选）
                      </Label>
                      <Select
                        value={inlineDraft.chapterId || NONE_SELECT_VALUE}
                        disabled={!inlineDraft.textbookId}
                        onValueChange={(v) => {
                          const nextCh = v === NONE_SELECT_VALUE ? "" : v;
                          const matched = (
                            chaptersByTextbookId[inlineDraft.textbookId] ?? []
                          ).find((c) => c.id === nextCh);
                          setInlineDraft((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  chapterId: nextCh,
                                  sourcePage:
                                    !prev.sourcePage.trim() &&
                                    matched?.startPage &&
                                    matched.startPage > 0
                                      ? String(matched.startPage)
                                      : prev.sourcePage,
                                }
                              : prev,
                          );
                        }}
                      >
                        <SelectTrigger
                          id="inline-draft-chapter"
                          data-testid="inline-draft-chapter-select"
                          className="h-8 text-xs"
                          aria-label="草稿关联章节"
                        >
                          <SelectValue placeholder="先选择教材" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={NONE_SELECT_VALUE}>不指定章节</SelectItem>
                          {(chaptersByTextbookId[inlineDraft.textbookId] ?? []).map((ch) => (
                            <SelectItem key={ch.id} value={ch.id}>
                              {ch.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="inline-draft-source-page" className="text-xs text-ink-muted">
                        教材原页码（可选）
                      </Label>
                      <Input
                        id="inline-draft-source-page"
                        type="number"
                        min={1}
                        disabled={!inlineDraft.textbookId}
                        data-testid="inline-draft-source-page-input"
                        value={inlineDraft.sourcePage}
                        onChange={(e) =>
                          setInlineDraft((prev) =>
                            prev ? { ...prev, sourcePage: e.target.value } : prev,
                          )
                        }
                        className="h-8 text-xs"
                        placeholder="如：42"
                      />
                    </div>
                  </div>

                  {/* 可折叠：补充作答、正解与 AI 错因诊断 */}
                  <div className="space-y-2.5 rounded-sm border border-line-soft bg-paper-shade/30 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        data-testid="inline-draft-advanced-toggle-btn"
                        aria-expanded={inlineDraft.showAdvancedFields}
                        className="h-7 px-2 text-xs text-ink"
                        onClick={() =>
                          setInlineDraft((prev) =>
                            prev ? { ...prev, showAdvancedFields: !prev.showAdvancedFields } : prev,
                          )
                        }
                      >
                        {inlineDraft.showAdvancedFields ? (
                          <ChevronUp className="size-3.5" />
                        ) : (
                          <ChevronDown className="size-3.5" />
                        )}
                        <span>补充作答、正解与 AI 错因诊断</span>
                      </Button>
                      {!inlineDraft.showAdvancedFields &&
                      (inlineDraft.studentAnswer.trim() || inlineDraft.correctAnswer.trim()) ? (
                        <Badge variant="outline" className="text-xs">
                          已填作答/正解
                        </Badge>
                      ) : null}
                    </div>

                    {inlineDraft.showAdvancedFields ? (
                      <div
                        data-testid="inline-draft-advanced-panel"
                        className="space-y-3 pt-1"
                      >
                        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                          <div className="space-y-1">
                            <Label
                              htmlFor="inline-draft-student-answer"
                              className="text-xs text-ink-muted"
                            >
                              当时作答
                            </Label>
                            <Textarea
                              id="inline-draft-student-answer"
                              data-testid="inline-draft-student-answer-input"
                              rows={2}
                              value={inlineDraft.studentAnswer}
                              onChange={(e) =>
                                setInlineDraft((prev) =>
                                  prev ? { ...prev, studentAnswer: e.target.value } : prev,
                                )
                              }
                              placeholder="记录当时写错的思路"
                              className="text-xs"
                            />
                          </div>
                          <div className="space-y-1">
                            <Label
                              htmlFor="inline-draft-correct-answer"
                              className="text-xs text-ink-muted"
                            >
                              参考正解
                            </Label>
                            <Textarea
                              id="inline-draft-correct-answer"
                              data-testid="inline-draft-correct-answer-input"
                              rows={2}
                              value={inlineDraft.correctAnswer}
                              onChange={(e) =>
                                setInlineDraft((prev) =>
                                  prev ? { ...prev, correctAnswer: e.target.value } : prev,
                                )
                              }
                              placeholder="写下正确推导与结论"
                              className="text-xs"
                            />
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-xs text-ink-muted">
                            AI 错因诊断可根据题干与作答生成错因归类与避坑反思
                          </span>
                          <InlineStructuredDraftShell<MistakeDiagnosisDraft>
                            title="AI 错因诊断草稿"
                            description="微调后点击确认，直接填入错因归类与避坑反思笔记"
                            triggerLabel="AI 错因诊断"
                            confirmLabel="确认填入草稿卡"
                            loadingLabel="正在剖析错因与知识点标签..."
                            disabled={!inlineDraft.questionText.trim()}
                            examLocked={effectiveExamLocked}
                            examLockedHint="考试锁定期间已暂停 AI 错因诊断"
                            seed="mistake-inline-draft-diagnosis"
                            testIdPrefix="mistake-inline-draft-diagnosis"
                            onGenerate={(helpers) =>
                              requestMistakeDiagnosisDraft(
                                {
                                  subject: inlineDraft.subject,
                                  knowledgePoint: inlineDraft.knowledgePoint,
                                  questionText: inlineDraft.questionText,
                                  studentAnswer: inlineDraft.studentAnswer,
                                  correctAnswer: inlineDraft.correctAnswer,
                                },
                                helpers,
                              )
                            }
                            onConfirm={handleConfirmInlineDraftDiagnosis}
                            renderDraft={(draft, updateDraft) =>
                              renderDiagnosisDraftEditor(draft, updateDraft, "inline-draft-diag")
                            }
                          />
                        </div>
                      </div>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={savingInlineDraft}
                      onClick={closeInlineDraft}
                    >
                      取消
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      disabled={savingInlineDraft || !inlineDraft.questionText.trim()}
                      data-testid="inline-draft-save-btn"
                      onClick={() => void handleSaveInlineDraft()}
                    >
                      {savingInlineDraft ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : (
                        <CheckCircle2 className="size-3.5" />
                      )}
                      <span>
                        {savingInlineDraft
                          ? "保存中..."
                          : inlineDraft.editingId
                            ? "保存修改"
                            : "确认收入错题本"}
                      </span>
                    </Button>
                  </div>
                </Paper>
              </div>
            ) : null}

            <Collapsible open={filterOpen} onOpenChange={setFilterOpen}>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <Input
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="搜索知识点、题干或错因..."
                  className="w-full sm:w-72"
                  aria-label="搜索错题"
                />
                <CollapsibleTrigger asChild>
                  <Button type="button" variant="outline" size="sm">
                    <Filter className="size-4" />
                    <span>学科与掌握度筛选</span>
                    {filterOpen ? <ChevronUp className="size-4" /> : <ChevronDown className="size-4" />}
                  </Button>
                </CollapsibleTrigger>
              </div>

              {hasKnowledgeFilterContext ? (
                <div
                  data-testid="mistakes-knowledge-filter-pill"
                  className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-ink-you/30 bg-ink-you/5 px-3 py-2 text-xs text-ink"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <BookMarked className="size-3.5 shrink-0 text-ink-you" />
                    <span className="font-medium text-ink-muted">当前筛选：</span>
                    {subjectFilter !== "all" ? (
                      <Badge variant="outline" className="text-xs">
                        {subjectFilter}
                      </Badge>
                    ) : null}
                    {textbookFilter !== "all" ? (
                      <Badge variant="outline" className="text-xs">
                        {mergedTextbookOptions.find((tb) => tb.id === textbookFilter)?.title ||
                          textbookFilter}
                      </Badge>
                    ) : null}
                    {chapterFilter !== "all" ? (
                      <Badge variant="secondary" className="text-xs">
                        {filterChapterOptions.find((ch) => ch.id === chapterFilter)?.label ||
                          activeChapterLabel ||
                          chapterFilter}
                      </Badge>
                    ) : null}
                    {knowledgePointFilter ? (
                      <span className="font-semibold text-ink">{knowledgePointFilter}</span>
                    ) : null}
                    <span className="ll-num text-ink-muted tabular-nums">
                      命中 {filteredMistakes.length} 道错题
                    </span>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    data-testid="mistakes-clear-knowledge-filter-btn"
                    className="h-7 gap-1 px-2 text-xs text-ink-muted hover:text-ink"
                    onClick={handleClearAllFilters}
                  >
                    <X className="size-3.5" />
                    <span>清除筛选</span>
                  </Button>
                </div>
              ) : null}

              <CollapsibleContent className="mt-3">
                <Paper stock="slip" seed="mistakes-filter-bar" className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-2 lg:grid-cols-5">
                  <div className="space-y-1">
                    <Label>按学科</Label>
                    <Select value={subjectFilter} onValueChange={setSubjectFilter}>
                      <SelectTrigger>
                        <SelectValue placeholder="全部学科" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">全部学科</SelectItem>
                        {subjectSelectOptions.map((sub) => (
                          <SelectItem key={sub} value={sub}>
                            {sub}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="space-y-1">
                    <Label>按教材</Label>
                    <Select
                      value={textbookFilter}
                      onValueChange={(v) => {
                        setActiveKnowledgeNodeId(null);
                        setTextbookFilter(v);
                        setChapterFilter("all");
                        setActiveChapterLabel("");
                        if (v !== "all") {
                          ensureTextbookChaptersLoaded(v);
                        }
                      }}
                    >
                      <SelectTrigger data-testid="mistakes-filter-textbook-select">
                        <SelectValue placeholder="全部教材" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">全部教材</SelectItem>
                        {mergedTextbookOptions.map((tb) => (
                          <SelectItem key={tb.id} value={tb.id}>
                            {tb.title}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="space-y-1">
                    <Label>按章节</Label>
                    <Select
                      value={chapterFilter}
                      onValueChange={(v) => {
                        setActiveKnowledgeNodeId(null);
                        setChapterFilter(v);
                        setActiveChapterLabel("");
                      }}
                    >
                      <SelectTrigger data-testid="mistakes-filter-chapter-select">
                        <SelectValue placeholder="全部章节" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">全部章节</SelectItem>
                        {filterChapterOptions.map((ch) => (
                          <SelectItem key={ch.id} value={ch.id}>
                            {ch.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="space-y-1">
                    <Label>按掌握状态</Label>
                    <Select value={masteryFilter} onValueChange={setMasteryFilter}>
                      <SelectTrigger>
                        <SelectValue placeholder="全部状态" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">全部状态</SelectItem>
                        <SelectItem value="unmastered">待巩固</SelectItem>
                        <SelectItem value="reviewing">复习中</SelectItem>
                        <SelectItem value="mastered">已掌握</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="flex items-end">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={handleClearAllFilters}
                    >
                      <RotateCcw className="size-3.5" />
                      <span>重置筛选</span>
                    </Button>
                  </div>
                </Paper>
              </CollapsibleContent>
            </Collapsible>

            {loading ? (
              <WorkbenchSectionSkeleton rows={3} seed="student-skeleton-sheet" />
            ) : filteredMistakes.length === 0 ? (
              <Paper stock="index-card" rules="none" seed="mistakes-empty" className="p-8">
                <Empty>
                  <EmptyMedia pose="celebrate" size={84} seed="mistakes-empty-mascot" />
                  <EmptyHeader>
                    <EmptyTitle>
                      {hasAnyActiveFilter
                        ? knowledgePointFilter
                          ? `「${knowledgePointFilter}」暂无匹配错题`
                          : "当前筛选条件下暂无匹配错题"
                        : "活页错题本还是空的"}
                    </EmptyTitle>
                    <EmptyDescription>
                      {hasAnyActiveFilter
                        ? "该筛选条件下目前没有符合条件的错题记录，可以清除筛选查看全部错题。"
                        : "点击右上角「新增错题卡」手动记录，或在批改后的作业页一键收录错题。"}
                    </EmptyDescription>
                  </EmptyHeader>
                  {hasAnyActiveFilter ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      data-testid="mistakes-empty-clear-filter-btn"
                      onClick={handleClearAllFilters}
                    >
                      <RotateCcw className="size-3.5" />
                      <span>清除筛选，查看全部错题</span>
                    </Button>
                  ) : null}
                </Empty>
              </Paper>
            ) : (
              <div className="space-y-4">
                <div
                  data-testid="mistakes-catalog-grid"
                  className={
                    isSearchPending
                      ? "grid grid-cols-1 gap-4 opacity-70 transition-opacity md:grid-cols-2"
                      : "grid grid-cols-1 gap-4 transition-opacity md:grid-cols-2"
                  }
                >
                  {visibleMistakes.map((item) => (
                    <MistakeCatalogCard
                      key={item.id}
                      item={item}
                      practiceState={practiceMap[item.id]}
                      diagnoseNonce={diagnoseNonceMap[item.id] ?? 0}
                      menuOpen={openCardMenuId === item.id}
                      savingDifficulty={savingDifficultyId === item.id}
                      effectiveExamLocked={effectiveExamLocked}
                      isExamLocked={isExamLocked}
                      hasLaunchTutor={Boolean(onLaunchTutor)}
                      hasOpenTextbook={Boolean(onOpenTextbook)}
                      hasOpenSubjectTool={Boolean(onOpenSubjectTool)}
                      textbookOptions={mergedTextbookOptions}
                      chaptersByTextbookId={chaptersByTextbookId}
                      onEnsureTextbookOptions={ensureTextbookOptionsLoaded}
                      onEnsureTextbookChapters={ensureTextbookChaptersLoaded}
                      onOpenTextbook={stableOnOpenTextbook}
                      onOpenSubjectTool={stableOnOpenSubjectTool}
                      guardWrite={stableGuardWrite}
                      onItemUpdated={handleCardItemUpdated}
                      onCycleDifficulty={handleCycleInlineDifficulty}
                      onOpenOrTogglePractice={handleOpenOrTogglePractice}
                      onClosePractice={handleClosePractice}
                      onTogglePracticeHint={handleTogglePracticeHint}
                      onUpdatePracticeAnswer={handleUpdatePracticeAnswer}
                      onSubmitPractice={handleSubmitPractice}
                      onToggleMastered={handleToggleMastered}
                      onToggleMenu={handleToggleCardMenu}
                      onCloseMenu={handleCloseCardMenu}
                      onTriggerDiagnose={handleTriggerCardDiagnose}
                      onAfterFullEdit={onRefreshHub}
                      onLaunchTutor={stableOnLaunchTutor}
                      onDeleteRequest={handleRequestDeleteCard}
                      onRequestDiagnosisDraft={requestMistakeDiagnosisDraft}
                      onConfirmCardDiagnosis={handleConfirmCardDiagnosis}
                    />
                  ))}
                </div>

                {filteredMistakes.length > CATALOG_PAGE_SIZE ? (
                  <div
                    data-testid="mistakes-catalog-pagination"
                    className="flex flex-wrap items-center justify-between gap-3 rounded-sm border border-line-soft bg-paper-shade/35 px-4 py-3 text-xs text-ink-muted"
                  >
                    <span>
                      已显示 {visibleMistakes.length} / 共 {filteredMistakes.length} 题
                    </span>
                    {remainingMistakesCount > 0 ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          data-testid="mistakes-load-more-btn"
                          onClick={() =>
                            setVisibleCount((prev) =>
                              Math.min(filteredMistakes.length, prev + CATALOG_PAGE_SIZE),
                            )
                          }
                        >
                          加载更多（剩余 {remainingMistakesCount} 题）
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          data-testid="mistakes-show-all-btn"
                          onClick={() => setVisibleCount(filteredMistakes.length)}
                        >
                          显示全部
                        </Button>
                      </div>
                    ) : (
                      <span>已全部展示</span>
                    )}
                  </div>
                ) : null}
              </div>
            )}
          </TabsContent>

          {/* =================== 沉浸翻转复习流 =================== */}
          <TabsContent value="review" className="mt-5 space-y-5">
            {/* 今日复习进度与近 7 天复习趋势 */}
            <Paper
              stock="slip"
              rules="none"
              seed="review-progress-bar"
              className="grid grid-cols-1 gap-4 p-4 lg:grid-cols-12 lg:items-center lg:gap-6"
            >
              <div className="space-y-3 lg:col-span-7">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-3">
                    <BookMarked className="size-4 text-marker" />
                    <span className="font-hand text-base font-bold text-ink">
                      今日复习进度：已完成 {reviewedToday} 题，剩余 {dueQueue.length} 题
                    </span>
                    <Tally
                      count={reviewedToday}
                      size="sm"
                      tone="blue"
                      seed="review-today-tally"
                      data-testid="review-today-tally"
                      className={reviewedToday === 0 ? "sr-only" : undefined}
                    />
                    {reviewedToday === 0 ? (
                      <span
                        data-testid="review-today-tally-zero"
                        className="inline-flex items-center gap-1.5 text-xs text-ink-muted"
                      >
                        <span
                          aria-hidden="true"
                          className="inline-flex size-5 items-center justify-center rounded border border-dashed border-ink-muted/50 bg-paper-shade/40 font-mono text-xs tabular-nums"
                        >
                          0
                        </span>
                        <span>今日 0 笔 · 翻转首张卡片点亮</span>
                      </span>
                    ) : null}
                  </div>
                  {lastUndo ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => void handleUndoReview(lastUndo)}
                    >
                      <Undo2 className="size-3.5" />
                      <span>撤销上次评分 (Ctrl+Z)</span>
                    </Button>
                  ) : null}
                </div>
                <Progress value={reviewPercent} />
              </div>

              <div className="flex flex-col justify-between gap-1.5 border-t border-line-soft pt-3 lg:col-span-5 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-ink-soft">近 7 天复习趋势</span>
                  <Badge
                    variant="outline"
                    data-testid="review-streak-badge"
                    className={
                      reviewStreakDays > 0
                        ? "border-green/40 bg-green/10 px-2 py-0.5 text-xs font-semibold text-green"
                        : "border-line-soft bg-paper-shade/40 px-2 py-0.5 text-xs text-ink-muted"
                    }
                  >
                    连续 {reviewStreakDays} 天
                  </Badge>
                </div>
                <div data-testid="review-7day-trend-chart" className="w-full">
                  <BarChart
                    config={REVIEW_TREND_CHART_CONFIG}
                    data={last7DaysChartData}
                    xKey="dayLabel"
                    series={["count"]}
                    showGrid={false}
                    showYAxis={false}
                    showXAxis
                    showValues
                    integerAxis
                    tooltip
                    valueFormatter={(v) => `${v} 题`}
                    label="近 7 天每日复习量柱状趋势图"
                    className="aspect-auto h-20 w-full"
                  />
                </div>
              </div>
            </Paper>

            {activeReviewCard ? (
              <div className="mx-auto flex w-full max-w-2xl flex-col items-center gap-6">
                <FlipCard
                  flipped={flipped}
                  onFlippedChange={setFlipped}
                  trigger={false}
                  label="翻转查看错题解析与反思"
                  className="h-auto min-h-80 max-h-[min(34rem,70vh)] w-full max-w-2xl sm:min-h-96"
                >
                  <FlipCardFront
                    rules="none"
                    seed={`flip-front-${activeReviewCard.id}`}
                    onClick={handleToggleFlipCardClick}
                    className="cursor-pointer items-start justify-between p-6 text-left font-sans text-base"
                  >
                    <div className="flex w-full shrink-0 items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant="outline">{activeReviewCard.subject}</Badge>
                        <Badge variant="secondary">{activeReviewCard.knowledgePoint}</Badge>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {!effectiveExamLocked && onOpenSubjectTool && activeReviewMatchedTool ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            data-testid="review-front-open-subject-tool"
                            data-subject-tool-id={activeReviewMatchedTool.toolId}
                            title={`在站内居中工作台打开「${activeReviewMatchedTool.toolLabel}」验算本题`}
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenSubjectTool(activeReviewMatchedTool.toolId, {
                                subject: activeReviewCard.subject,
                                title: activeReviewMatchedTool.modalTitle,
                              });
                            }}
                          >
                            <Wrench className="size-3.5 text-ink-you" />
                            <span>{activeReviewMatchedTool.buttonLabel}</span>
                          </Button>
                        ) : null}
                        {onLaunchTutor ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={isExamLocked}
                            data-testid="review-front-ask-tutor"
                            onClick={(e) => {
                              e.stopPropagation();
                              onLaunchTutor({
                                subject: activeReviewCard.subject,
                                knowledgePoint: activeReviewCard.knowledgePoint,
                                mistakeId: activeReviewCard.id,
                                prompt: `这道关于「${activeReviewCard.knowledgePoint}」的错题我卡壳了：${activeReviewCard.questionText}，请用提问带我理顺思路。`,
                              });
                            }}
                          >
                            <Sparkles className="size-3.5" />
                            <span>问助教</span>
                          </Button>
                        ) : null}
                        <FlipCardTrigger
                          overlay={false}
                          onClick={(e) => e.stopPropagation()}
                          className="rounded-sm border border-line-soft px-2 py-0.5 text-xs text-ink-muted hover:text-ink"
                        >
                          翻面 (Space)
                        </FlipCardTrigger>
                      </div>
                    </div>

                    <div className="my-auto w-full space-y-3 py-2">
                      <RichMarkdownMath
                        content={activeReviewCard.questionText}
                        className="font-hand text-xl font-bold leading-snug text-ink"
                      />
                      {activeReviewCard.errorReason ? (
                        <div className="flex flex-wrap items-baseline gap-1 text-sm text-ink-muted">
                          <span className="shrink-0">上次错因提示：</span>
                          <RichMarkdownMath
                            content={activeReviewCard.errorReason}
                            compact
                            className="min-w-0 flex-1 text-sm text-ink-muted"
                          />
                        </div>
                      ) : null}
                    </div>

                    <div className="flex w-full shrink-0 items-center justify-between text-xs text-ink-muted">
                      <span>先在脑中回想解题第一步，点击卡片或按 Space 翻开背面</span>
                      <span>第 {reviewedInSession + 1} 张</span>
                    </div>
                  </FlipCardFront>

                  <FlipCardBack
                    rules="none"
                    seed={`flip-back-${activeReviewCard.id}`}
                    onClick={handleToggleFlipCardClick}
                    className="cursor-pointer items-start justify-between p-6 text-left font-sans text-base"
                  >
                    <div className="flex w-full shrink-0 items-center justify-between gap-2">
                      <span className="font-hand text-base font-bold text-ink-you">
                        标准解析与个人反思
                      </span>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge variant="outline">{activeReviewCard.knowledgePoint}</Badge>
                        {!effectiveExamLocked && onOpenSubjectTool && activeReviewMatchedTool ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            data-testid="review-back-open-subject-tool"
                            data-subject-tool-id={activeReviewMatchedTool.toolId}
                            title={`在站内居中工作台打开「${activeReviewMatchedTool.toolLabel}」验算本题`}
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenSubjectTool(activeReviewMatchedTool.toolId, {
                                subject: activeReviewCard.subject,
                                title: activeReviewMatchedTool.modalTitle,
                              });
                            }}
                          >
                            <Wrench className="size-3.5 text-ink-you" />
                            <span>{activeReviewMatchedTool.buttonLabel}</span>
                          </Button>
                        ) : null}
                        {onLaunchTutor ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={isExamLocked}
                            data-testid="review-back-ask-tutor"
                            onClick={(e) => {
                              e.stopPropagation();
                              onLaunchTutor({
                                subject: activeReviewCard.subject,
                                knowledgePoint: activeReviewCard.knowledgePoint,
                                mistakeId: activeReviewCard.id,
                                prompt: `这道关于「${activeReviewCard.knowledgePoint}」的错题我看了参考解析仍不够透彻：${activeReviewCard.questionText}，请帮我进一步拆解关键步骤。`,
                              });
                            }}
                          >
                            <Sparkles className="size-3.5" />
                            <span>问助教</span>
                          </Button>
                        ) : null}
                        <FlipCardTrigger
                          overlay={false}
                          onClick={(e) => e.stopPropagation()}
                          className="rounded-sm border border-line-soft px-2 py-0.5 text-xs text-ink-muted hover:text-ink"
                        >
                          翻回 (Space)
                        </FlipCardTrigger>
                      </div>
                    </div>

                    <div className="my-auto w-full space-y-3 py-2 text-sm">
                      <div>
                        <p className="text-xs font-bold text-green">参考正解</p>
                        <RichMarkdownMath
                          content={
                            activeReviewCard.correctAnswer || "请结合课堂笔记与公式推导核对步骤。"
                          }
                          className="mt-0.5 leading-relaxed text-ink"
                        />
                      </div>
                      {activeReviewCard.studentAnswer ? (
                        <div>
                          <p className="text-xs font-bold text-red">当时的作答</p>
                          <RichMarkdownMath
                            content={activeReviewCard.studentAnswer}
                            compact
                            className="mt-0.5 text-sm text-ink-soft"
                          />
                        </div>
                      ) : null}
                      {activeReviewCard.notes ? (
                        <div>
                          <p className="text-xs font-bold text-ink-muted">我的避坑便签</p>
                          <RichMarkdownMath
                            content={activeReviewCard.notes}
                            compact
                            className="mt-0.5 text-sm text-ink-soft"
                          />
                        </div>
                      ) : null}
                    </div>

                    <div className="shrink-0 text-xs text-ink-muted">
                      按数字键 1-4 或点击下方 4 档印章按钮记录掌握情况（Space 翻面 · Ctrl+Z 撤销）
                    </div>
                  </FlipCardBack>
                </FlipCard>

                {/* 4 档记忆自评按钮 */}
                <div className="w-full space-y-2">
                  <p className="text-center text-xs text-ink-muted">
                    记忆自评（快捷键：Space 翻卡 · 1-4 对应 4 档评分 · Ctrl+Z 撤销）
                  </p>
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    {ratingButtons.map((meta) => {
                      const preview = activeReviewCard.schedulePreview?.[meta.rating];
                      const intervalLabel =
                        locale === "en"
                          ? preview?.intervalLabelEn || meta.fallbackInterval
                          : preview?.intervalLabelZh || meta.fallbackInterval;
                      return (
                        <Button
                          key={meta.rating}
                          type="button"
                          variant="outline"
                          disabled={reviewing}
                          data-testid={`review-rate-btn-${meta.rating}`}
                          onClick={() => void handleRateCard(meta.rating)}
                          className={`flex h-auto flex-col items-center gap-1.5 py-3 ${meta.toneClass}`}
                        >
                          <span className="flex items-center gap-1.5 font-hand text-base font-bold">
                            <span>{meta.label}</span>
                            <kbd className="rounded border border-line-soft bg-paper-shade/60 px-1.5 py-0.5 font-mono text-xs leading-none text-ink-muted">
                              {meta.shortcut}
                            </kbd>
                          </span>
                          <span className="text-xs text-ink-muted">{intervalLabel}</span>
                        </Button>
                      );
                    })}
                  </div>
                </div>
              </div>
            ) : (
              <StickyNote color="green" seed="review-all-done" tilt={false} className="mx-auto max-w-xl">
                <StickyNoteTitle className="font-hand text-xl font-bold">
                  今天的到期错题全部复习完啦！
                </StickyNoteTitle>
                <StickyNoteContent className="space-y-2 text-sm leading-relaxed">
                  <p>
                    你今天已经完成了 {reviewedToday} 次有效回忆巩固，大脑正在把这些知识点写进长期记忆。
                  </p>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setMode("catalog")}
                  >
                    回到错题活页目录
                  </Button>
                </StickyNoteContent>
              </StickyNote>
            )}
          </TabsContent>

          {/* =================== 知识掌握与前置依赖 =================== */}
          <TabsContent value="knowledge" className="mt-4">
            {mode === "knowledge" ? (
              <Suspense fallback={<WorkbenchSectionSkeleton rows={3} seed="student-skeleton-sheet" />}>
                <StudentKnowledgeGraphView
                  embedded
                  isExamLocked={effectiveExamLocked}
                  onNavigateMistakes={applyMistakeNavigationFilter}
                  onLaunchTutor={onLaunchTutor}
                  onOpenTextbook={stableOnOpenTextbook}
                  onFocusContextChange={setKnowledgeFocusContext}
                />
              </Suspense>
            ) : null}
          </TabsContent>
        </Tabs>
      </Paper>

      {/* 删除确认 AlertDialog */}
      <AlertDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>确定删除这张错题活页卡吗？</AlertDialogTitle>
            <AlertDialogDescription>
              删除「{deleteTarget?.knowledgePoint}」后，该卡片的复习记录将同步清除且无法恢复。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>保留卡片</AlertDialogCancel>
            <AlertDialogAction onClick={() => void handleConfirmDelete()}>
              确认删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* 学生个人 A4 错题巩固卷打印弹窗 */}
      {worksheetDialogMounted ? (
        <Suspense fallback={null}>
          <LazyPrintableWorksheetDialog
            open={worksheetDialogOpen}
            onOpenChange={setWorksheetDialogOpen}
            role="student"
            scopeType="student_mistakes"
            defaultTitle={
              worksheetPreset === "due_today"
                ? "今日到期错题巩固卷"
                : worksheetPreset === "week_unmastered"
                  ? "本周未掌握错题巩固卷"
                  : "个人错题巩固练习卷"
            }
            subtitle="支持按今日到期或本周未掌握快速组卷，附独立参考答案页，纸面重做后可一键回填掌握进度。"
            studentUserId={studentId ?? undefined}
            items={studentWorksheetItems}
            onOpenBackfill={(batch) => {
              setActiveBackfillBatch(batch);
              setBackfillDialogOpen(true);
            }}
          />
        </Suspense>
      ) : null}

      {/* 纸面重做结果回填弹窗 */}
      {backfillDialogMounted ? (
        <Suspense fallback={null}>
          <LazyWorksheetBackfillDialog
            open={backfillDialogOpen}
            onOpenChange={setBackfillDialogOpen}
            role="student"
            studentId={studentId ?? undefined}
            initialBatch={activeBackfillBatch}
            onBackfilled={() => {
              void loadData();
              onRefreshHub?.();
            }}
          />
        </Suspense>
      ) : null}
    </div>
  );
}
