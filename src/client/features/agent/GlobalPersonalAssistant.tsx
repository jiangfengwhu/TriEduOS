import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type Ref,
} from "react";
import {
  AlertCircle,
  AlertTriangle,
  AtSign,
  BellRing,
  BookmarkCheck,
  BookmarkPlus,
  Camera,
  Check,
  CheckCircle2,
  Clock,
  Compass,
  Copy,
  Download,
  FileSpreadsheet,
  FileText,
  History,
  ImagePlus,
  KeyRound,
  Lightbulb,
  ListPlus,
  Loader2,
  Lock,
  Mic,
  MicOff,
  MoreHorizontal,
  Pencil,
  Pin,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  ShoppingBag,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  X,
  ZoomIn,
} from "lucide-react";
import type {
  AgentCitationItem,
  AgentContextPayload,
  AgentFocusedEntity,
  AgentPendingActionItem,
  AgentResultCard,
  AgentResultCardAction,
  AgentRunDetailResponse,
  AgentRunItem,
  AgentRunSteeredEvent,
  AgentRunStepItem,
  AgentSessionItem,
  AgentSessionQueueItem,
  ChatImageAttachmentPayload,
  Locale,
  TutorMessageItem,
  UserRole,
  WorkspaceRole,
} from "@shared/types";
import {
  EXAM_IN_PROGRESS_AI_LOCKED_CODE,
  EXAM_LOCK_ERROR_MESSAGES,
} from "@shared/error-codes";
import { RichMarkdownMath } from "@/components/ui/rich-markdown-math";
import {
  archiveAgentSessionApi,
  cancelAgentRunApi,
  clearAgentSessionQueueApi,
  createAgentRunApi,
  createAgentSessionApi,
  deleteAgentSessionQueueItemApi,
  enqueueAgentSessionMessageApi,
  fetchAgentRunDetailApi,
  fetchAgentSessionDetailApi,
  getActiveProviderRequestConfig,
  invokeAgentCardToolApi,
  listAgentSessionQueueApi,
  listAgentSessionsApi,
  loadClientAISettings,
  notifyParentForFamilyPack,
  openAISettingsModal,
  recordAIPromptTemplateUse,
  renameAgentSessionApi,
  retryAgentRunApi,
  steerAgentRunApi,
  streamAgentRunEventsApi,
  submitQuotaExpansionRequest,
  updateAgentSessionQueueItemApi,
  type AIPromptTemplateItem,
} from "@/api";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { StreamAIChatError, streamContextualAIChat, useIsSandbox } from "@/core";
import {
  buildRoundsFromAgentRuns,
  buildSafeMarkdownFilename,
  buildSessionMarkdown,
  downloadMarkdownFile,
  type AgentMarkdownRound,
} from "@/lib/agent-markdown-export";
import { getEntityKey, isRunActiveStatus } from "@/lib/agent-store";
import { getScrollBehavior } from "@/lib/scroll-behavior";
import {
  applyMentionSelection,
  formatSlashCommandDisplay,
  getSearchEntityGroupLabel,
  mapSearchItemToAgentEntity,
  markEntityManuallyAttached,
  MAX_MANUAL_ATTACHED_ENTITIES,
  MENTION_SEARCH_DEBOUNCE_MS,
  mergeContextEntities,
  mergeSlashCommands,
  mergeUniqueAgentEntities,
  type SlashCommandItem,
} from "@/lib/composer-commands";
import {
  searchGlobalEntities,
  type GlobalSearchGroup,
  type GlobalSearchItem,
} from "@/lib/search-api";
import { createKeyedDeltaBatcher, type KeyedDeltaBatcher } from "@/lib/rafBatcher";
import { Badge } from "@/components/ui/badge";
import { Reveal } from "@/components/ui/reveal";
import { Bubble, BubbleContent, BubbleGroup } from "@/components/ui/bubble";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
  useMessageScroller,
} from "@/components/ui/message-scroller";
import * as PromptInputPrimitive from "@/components/ui/prompt-input";
import {
  PromptInput,
  PromptInputBody,
  PromptInputFooter,
  PromptInputSubmit,
  PromptInputSuggestion,
  PromptInputSuggestions,
  PromptInputTextarea,
  PromptInputTools,
  type PromptInputActiveTrigger,
} from "@/components/ui/prompt-input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
import { toast } from "@/components/ui/sonner";
import { Stamp } from "@/components/ui/stamp";
import { ReadAloudButton } from "@/features/shared/ReadAloudButton";
import { VoiceDictationStatusBar } from "@/features/shared/VoiceDictationStatusBar";
import { useSpeechRecognition } from "@/hooks/useSpeechRecognition";
import {
  appendTranscriptText,
  buildMultimodalRequestFields,
  buildPromptWithDocumentAttachments,
  CHAT_ATTACHMENT_ACCEPT_ATTR,
  CHAT_IMAGE_ACCEPT_ATTR,
  classifyChatAttachmentFile,
  DEFAULT_MAX_CHAT_DOCUMENT_COUNT,
  DEFAULT_MAX_CHAT_IMAGE_COUNT,
  DEFAULT_MAX_CHAT_TOTAL_IMAGE_DATA_URL_BYTES,
  extractImageFilesFromDataTransfer,
  formatAttachmentSize,
  formatDocumentKindLabel,
  getDefaultDocumentPrompt,
  getDefaultImagePrompt,
  isVisionModelUnsupportedError,
  mergeChatDocumentAttachments,
  mergeChatImageAttachments,
  parsePromptWithDocumentBlocks,
  prepareChatDocumentAttachment,
  prepareChatImageAttachment,
  requestStopReadAloud,
  toAttachmentPayloads,
  type ChatDocumentAttachment,
  type ChatDocumentKind,
  type ChatImageAttachment,
} from "@/lib/chat-attachments";
import { AgentExecutionTrace } from "./AgentExecutionTrace";
import {
  buildCardActionKey,
  resolveNormalizedCardId,
  shouldPersistCardActionLock,
  type CardActionStatesMap,
} from "./agentCardHelpers";
import { AgentHitlActionCard, type AgentHitlActionOutcome } from "./AgentHitlActionCard";
import { AgentSourcesBar } from "./AgentSourcesBar";
import {
  buildCitationNavigationPayload,
  extractCitationsFromSteps,
  extractRunSources,
  type AgentSourcePillItem,
} from "./agentCitations";
import {
  mergeAgentCitations,
  mergeCardPreviewIntoResultCards,
  reconcilePersistedResultCards,
} from "./agentStreamMerge";
import {
  AGENT_WORKSPACE_ACTION_EVENT,
  useGlobalAssistant,
  type AgentWorkspaceActionEventDetail,
  type AssistantPendingPrompt,
  type StudentAssistantMode,
} from "./GlobalAssistantContext";
import { openAIAutomationHub } from "@/features/shell/ai-automation-hub-events";
import { requestOpenFamilyAIPackDialog } from "./family-ai-pack-events";
import {
  BUILT_IN_ROLE_QUICK_PROMPTS,
  selectSidebarQuickPrompts,
  usePromptRegistry,
} from "@/lib/prompt-registry";
import { useStudentSocraticTutor } from "./useStudentSocraticTutor";
import { formatShortMonthDayTime } from "@/lib/datetime";
import {
  DEFAULT_SOCRATIC_HINT_PROMPT,
  SCAFFOLD_STAGES,
  SOCRATIC_QUICK_STARTERS,
  stripStreamingSubjectToolDirective,
} from "@/features/student/socraticTutorUtils";

export { AGENT_WORKSPACE_ACTION_EVENT, type AgentWorkspaceActionEventDetail };

const LazyAgentGenUICards = lazy(() =>
  import("./AgentGenUICards").then((m) => ({
    default: m.AgentGenUICards,
  })),
);

function AssistantCardsLoadingFallback() {
  return (
    <div
      className="flex min-h-24 items-center gap-2 rounded-sm border border-dashed border-line-soft bg-paper-shade/40 px-3.5 py-3 text-xs text-ink-muted"
      data-assistant-cards-loading="true"
      role="status"
      aria-live="polite"
    >
      <Sparkles className="size-3.5 shrink-0 text-ink-you" />
      <span>正在按需加载结构化卡片...</span>
    </div>
  );
}

export interface GlobalPersonalAssistantProps {
  open: boolean;
  onClose: () => void;
  role: WorkspaceRole;
  userRole?: UserRole;
  sectionLabel: string;
  activeTab?: string;
  contextSummary?: string;
  classId?: string | null;
  classNameLabel?: string;
  studentId?: string | null;
  studentName?: string | null;
  entities?: AgentFocusedEntity[];
  userId?: string | null;
  locale?: Locale;
  quickPrompts?: string[];
  prioritySlashIntents?: readonly string[];
  isExamLocked?: boolean;
  usePersistentAgent?: boolean;
  initialMode?: StudentAssistantMode;
  /** 助手已全面升级为居中宽屏专注工作区，保留该属性仅作向后兼容 */
  initialWorkspaceExpanded?: boolean;
  pendingPrompt?: AssistantPendingPrompt | null;
  onConsumePendingPrompt?: (id: number) => void;
  initialResultCards?: AgentResultCard[];
  initialPendingActions?: AgentPendingActionItem[];
  initialTraceSteps?: AgentRunStepItem[];
  initialErrorState?: InlineAIErrorState | null;
  initialCitations?: AgentCitationItem[];
  onCardAction?: (card: AgentResultCard, action: AgentResultCardAction) => boolean | void;
  onSelectSource?: (source: AgentSourcePillItem) => boolean | void;
  onActionUpdated?: (action: AgentPendingActionItem) => void;
}

export interface AssistantDocumentPreviewItem {
  name: string;
  kind: ChatDocumentKind;
  sizeLabel?: string;
  charCount: number;
  originalCharCount?: number;
  truncated?: boolean;
  pageCount?: number;
  encoding?: "utf-8" | "gb18030";
  extractedText: string;
}

export interface ChatTurn {
  id: string;
  role: "user" | "assistant";
  content: string;
  attachments?: ChatImageAttachmentPayload[];
  documents?: ChatDocumentAttachment[];
  runId?: string;
  runStatus?: AgentRunItem["status"];
  inputMessage?: string;
  createdAt?: string;
  resultCards?: AgentResultCard[];
  executionSteps?: AgentRunStepItem[];
  citations?: AgentCitationItem[];
}

export const MAX_AGENT_SESSION_TITLE_LENGTH = 120;
export const HISTORY_SEARCH_DEBOUNCE_MS = 250;

export function validateAgentSessionTitle(
  rawTitle: string,
): { ok: true; title: string } | { ok: false; error: string } {
  const trimmed = rawTitle.trim();
  if (!trimmed) {
    return { ok: false, error: "会话标题不能为空" };
  }
  if (Array.from(trimmed).length > MAX_AGENT_SESSION_TITLE_LENGTH) {
    return {
      ok: false,
      error: `会话标题不能超过 ${MAX_AGENT_SESSION_TITLE_LENGTH} 个字符`,
    };
  }
  return { ok: true, title: trimmed };
}

export function filterSocraticSessions<
  T extends { title?: string | null; subject?: string | null },
>(sessions: readonly T[], query: string): T[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return [...sessions];
  return sessions.filter((sess) => {
    const title = (sess.title ?? "").toLowerCase();
    const subject = (sess.subject ?? "").toLowerCase();
    return title.includes(normalized) || subject.includes(normalized);
  });
}

export function isRetryableAgentRunStatus(
  status?: AgentRunItem["status"] | string | null,
): boolean {
  return status === "failed" || status === "timed_out" || status === "cancelled";
}

export function convertAttachmentPayloadsToChatAttachments(
  payloads?: readonly ChatImageAttachmentPayload[],
): ChatImageAttachment[] {
  if (!payloads || payloads.length === 0) return [];
  return payloads
    .filter((att) => Boolean(att?.dataUrl))
    .map((att, idx) => ({
      id: `regen-att-${idx}-${Date.now()}`,
      name: att.name?.trim() || `image-${idx + 1}.png`,
      mimeType: att.mimeType?.trim() || "image/png",
      sizeBytes: att.dataUrl.length,
      dataUrl: att.dataUrl,
    }));
}

export const ASSISTANT_ESCAPE_POPUP_SELECTORS = [
  '[role="dialog"][data-state="open"]',
  '[role="alertdialog"][data-state="open"]',
  "[data-radix-popper-content-wrapper]",
  '[data-testid="assistant-mention-popover"]',
  '[data-testid="assistant-slash-popover"]',
] as const;

export function hasOpenAssistantNestedPopup(
  doc: Pick<Document, "querySelectorAll">,
  asideEl?: Element | null,
): boolean {
  return ASSISTANT_ESCAPE_POPUP_SELECTORS.some((selector) =>
    Array.from(doc.querySelectorAll(selector)).some((el) => el !== asideEl),
  );
}

export interface ShouldCloseAssistantOnEscapeParams {
  open: boolean;
  isMobileViewport: boolean;
  key: string;
  keyCode?: number;
  isComposing?: boolean;
  defaultPrevented?: boolean;
  previewImageOpen?: boolean;
  hasOpenPopup?: boolean;
  targetInsideAside?: boolean;
  targetIsBody?: boolean;
}

export function shouldCloseAssistantOnEscape({
  open,
  isMobileViewport,
  key,
  keyCode,
  isComposing = false,
  defaultPrevented = false,
  previewImageOpen = false,
  hasOpenPopup = false,
  targetInsideAside = false,
  targetIsBody = false,
}: ShouldCloseAssistantOnEscapeParams): boolean {
  if (!open || isMobileViewport) return false;
  if (key !== "Escape") return false;
  if (defaultPrevented || isComposing || keyCode === 229) return false;
  if (previewImageOpen || hasOpenPopup) return false;
  return targetInsideAside || targetIsBody;
}

export function resolveAssistantRestoreFocusTarget(
  previousEl: HTMLElement | null,
  fallbackSelector = '[data-testid="app-shell-assistant-trigger"]',
): HTMLElement | null {
  if (previousEl && previousEl.isConnected) {
    return previousEl;
  }
  if (typeof document !== "undefined") {
    return document.querySelector<HTMLElement>(fallbackSelector);
  }
  return null;
}

const ASSISTANT_FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  'input:not([disabled]):not([type="hidden"])',
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

export function getAssistantFocusableElements(container: HTMLElement | null): HTMLElement[] {
  if (!container) return [];
  const candidates = Array.from(container.querySelectorAll<HTMLElement>(ASSISTANT_FOCUSABLE_SELECTOR));
  return candidates.filter((el) => {
    if (el.hasAttribute("disabled") || el.getAttribute("aria-hidden") === "true") {
      return false;
    }
    if (el.closest('[inert], [hidden], [aria-hidden="true"]')) {
      return false;
    }
    if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
      const style = window.getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden") {
        return false;
      }
    }
    return true;
  });
}

export function resolveFocusTrapNextElement(
  focusables: readonly HTMLElement[],
  activeElement: HTMLElement | null,
  shiftKey: boolean,
): HTMLElement | null {
  if (focusables.length === 0) return null;
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const activeIndex = activeElement ? focusables.indexOf(activeElement) : -1;

  if (activeIndex === -1) {
    return shiftKey ? last : first;
  }
  if (!shiftKey && activeElement === last) {
    return first;
  }
  if (shiftKey && activeElement === first) {
    return last;
  }
  return null;
}

export function resolveStudentModeTabKeyAction(
  currentMode: StudentAssistantMode,
  key: string,
): StudentAssistantMode | null {
  switch (key) {
    case "ArrowRight":
    case "ArrowLeft":
      return currentMode === "general" ? "socratic" : "general";
    case "Home":
      return "general";
    case "End":
      return "socratic";
    default:
      return null;
  }
}

export interface InlineAIErrorState {
  code?: string;
  message: string;
  status?: number;
  requestId?: string;
  recoveryAction?: string;
  allowByok?: boolean;
  resetAt?: string;
}

export interface RoleQuotaErrorGuidance {
  title: string;
  description: string;
  stampText: string;
  showExpansionCta: boolean;
  showFamilyPackCta?: boolean;
  showNotifyParentCta?: boolean;
  showByokCta: boolean;
  showAdminManageCta?: boolean;
  resetLabel: string;
}

export function resolveQuotaErrorGuidance(
  role: WorkspaceRole | "admin",
  err: InlineAIErrorState,
): RoleQuotaErrorGuidance {
  const isStudentOrParent = role === "student" || role === "parent";
  const resetLabel = err.resetAt
    ? (() => {
        const d = new Date(err.resetAt);
        if (Number.isNaN(d.getTime())) return err.resetAt;
        return d.toLocaleString("zh-CN", {
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
        });
      })()
    : "明日 00:00（UTC）";

  if (isStudentOrParent) {
    return {
      title: "今日学校 AI 额度已用完",
      description:
        err.message && !/BYOK|API Key|密钥/i.test(err.message)
          ? err.message
          : role === "student"
            ? "今日学校 AI 学习额度已用完，将于明日自动重置。您可以向学校申请扩容，或通知家长开通家庭 AI 加量包。"
            : "今日学校 AI 辅导额度已用完，将于明日自动重置。您可向学校申请扩容，或按需购买家庭 AI 加量包立即恢复使用。",
      stampText: "额度已满",
      showExpansionCta: true,
      showFamilyPackCta: role === "parent",
      showNotifyParentCta: role === "student",
      showByokCta: false,
      showAdminManageCta: false,
      resetLabel,
    };
  }

  if (role === "admin") {
    return {
      title: "今日学校平台 AI 配额已用尽",
      description:
        err.message && !/向学校管理员申请/i.test(err.message)
          ? err.message
          : "当前学校今日平台 AI 配额已用尽。您拥有管理员权限，可直接前往配额与模型管理调整学校额度，或配置个人模型密钥恢复服务。",
      stampText: "学校额度",
      showExpansionCta: false,
      showByokCta: err.allowByok !== false,
      showAdminManageCta: true,
      resetLabel,
    };
  }

  return {
    title: "今日平台 AI 配额已用尽",
    description:
      err.message ||
      "当前教师或学校今日平台 AI 配额已用尽，建议向学校管理员申请临时扩容，或按需使用个人模型密钥恢复。",
    stampText: "额度已满",
    showExpansionCta: true,
    showByokCta: err.allowByok !== false,
    showAdminManageCta: false,
    resetLabel,
  };
}

type InlineAIErrorKind = "exam-locked" | "quota-byok" | "scope-conflict" | "generic";

export function isAgentSessionBusyError(err: InlineAIErrorState): boolean {
  return (err.code ?? "").toUpperCase() === "AGENT_SESSION_BUSY";
}

export function isSessionStudentScopeConflictError(err: InlineAIErrorState): boolean {
  const code = (err.code ?? "").toUpperCase();
  if (code === "AGENT_SESSION_BUSY") {
    return false;
  }
  return code === "SESSION_STUDENT_SCOPE_CONFLICT" || err.status === 409;
}

export function isAbortLikeError(err: unknown): boolean {
  if (err instanceof Error && err.name === "AbortError") {
    return true;
  }
  if (typeof err === "object" && err !== null && "name" in err) {
    return (err as { name?: unknown }).name === "AbortError";
  }
  return false;
}

export function mergeResumedRunDetailIntoTurns(
  turns: ChatTurn[],
  detail: AgentRunDetailResponse,
  pausedRunId: string,
  targetAssistantId: string | null,
): ChatTurn[] {
  return turns.map((item) => {
    if (item.role !== "assistant") return item;
    if (item.id !== targetAssistantId && item.runId !== pausedRunId) return item;
    const existingSteps = item.executionSteps ?? [];
    const seenSteps = new Set(existingSteps.map((s) => s.id));
    const mergedSteps =
      detail.steps && detail.steps.length > 0
        ? [...existingSteps, ...detail.steps.filter((s) => !seenSteps.has(s.id))]
        : existingSteps;
    return {
      ...item,
      content: detail.run.finalOutput || item.content,
      resultCards:
        detail.run.resultCards && detail.run.resultCards.length > 0
          ? detail.run.resultCards
          : item.resultCards,
      citations:
        detail.run.citations && detail.run.citations.length > 0
          ? detail.run.citations
          : item.citations,
      executionSteps: mergedSteps,
    };
  });
}

export function classifyInlineAIError(err: InlineAIErrorState): InlineAIErrorKind {
  const code = (err.code ?? "").toUpperCase();
  if (code === EXAM_IN_PROGRESS_AI_LOCKED_CODE || code === "EXAM_LOCKED") {
    return "exam-locked";
  }
  if (isSessionStudentScopeConflictError(err)) {
    return "scope-conflict";
  }
  if (
    code === "AI_DAILY_QUOTA_EXCEEDED" ||
    code === "QUOTA_EXCEEDED" ||
    code === "BYOK_REQUIRED" ||
    err.status === 429
  ) {
    return "quota-byok";
  }
  return "generic";
}

export function shouldBlockPersistentAgentFallback(err: unknown, hasPartialOutput = false): boolean {
  if (hasPartialOutput) {
    return true;
  }
  if (isAbortLikeError(err)) {
    return true;
  }
  const extracted = extractInlineAIErrorState(err);
  if (extracted.status === 500 || isAgentSessionBusyError(extracted)) {
    return true;
  }
  const code = (extracted.code ?? "").toUpperCase();
  if (
    isVisionModelUnsupportedError(extracted) ||
    code === "INVALID_IMAGE_FORMAT" ||
    code === "IMAGE_TOO_LARGE" ||
    code === "TOO_MANY_IMAGES"
  ) {
    return true;
  }
  const kind = classifyInlineAIError(extracted);
  return kind === "exam-locked" || kind === "quota-byok" || kind === "scope-conflict";
}

function extractInlineAIErrorState(err: unknown): InlineAIErrorState {
  if (err instanceof StreamAIChatError) {
    const details = err.details;
    return {
      code: err.code,
      message: err.message || "AI 助手暂时无法连接，请稍后重试。",
      status: err.status,
      requestId: err.requestId,
      recoveryAction: typeof details?.recoveryAction === "string" ? details.recoveryAction : undefined,
      allowByok: typeof details?.allowByok === "boolean" ? details.allowByok : undefined,
      resetAt: typeof details?.resetAt === "string" ? details.resetAt : undefined,
    };
  }
  if (err && typeof err === "object") {
    const candidate = err as {
      code?: unknown;
      message?: unknown;
      status?: unknown;
      requestId?: unknown;
      details?: Record<string, unknown>;
    };
    const details = candidate.details;
    return {
      code: typeof candidate.code === "string" ? candidate.code : undefined,
      message:
        typeof candidate.message === "string" && candidate.message.trim()
          ? candidate.message
          : "AI 助手暂时无法连接，请稍后重试。",
      status: typeof candidate.status === "number" ? candidate.status : undefined,
      requestId: typeof candidate.requestId === "string" ? candidate.requestId : undefined,
      recoveryAction: typeof details?.recoveryAction === "string" ? details.recoveryAction : undefined,
      allowByok: typeof details?.allowByok === "boolean" ? details.allowByok : undefined,
      resetAt: typeof details?.resetAt === "string" ? details.resetAt : undefined,
    };
  }
  return {
    message: "AI 助手暂时无法连接，请稍后重试。",
  };
}

export const ROLE_QUICK_PROMPTS: Record<WorkspaceRole, string[]> = BUILT_IN_ROLE_QUICK_PROMPTS;

export const MAX_ASSISTANT_QUEUE_ITEMS = 5;

export interface AssistantQueuedFollowUp {
  id: string;
  backendItemId?: string;
  message: string;
  images: ChatImageAttachment[];
  documents: ChatDocumentAttachment[];
  createdAt: string;
}

export interface AssistantComposerHandle {
  setDraft: (nextDraft: string) => void;
  setAttachments?: (nextAttachments: ChatImageAttachment[]) => void;
  clearAttachments?: () => void;
  focus: (moveCaretToEnd?: boolean) => void;
  resetMentionState?: () => void;
}

export interface AssistantComposerProps {
  role: WorkspaceRole;
  locale: Locale;
  sectionLabel: string;
  status: "ready" | "submitted" | "streaming" | "error";
  isExamLocked: boolean;
  isSandbox: boolean;
  customTemplates: AIPromptTemplateItem[];
  prioritySlashIntents?: readonly string[];
  studentId?: string | null;
  pageEntities?: readonly AgentFocusedEntity[];
  manualEntities?: readonly AgentFocusedEntity[];
  onAttachEntity?: (entity: AgentFocusedEntity) => void;
  onRemoveEntity?: (entityKey: string) => void;
  onPreviewImage?: (img: { dataUrl: string; name?: string }) => void;
  onPreviewDocument?: (doc: AssistantDocumentPreviewItem) => void;
  onSubmitPrompt: (
    rawText: string,
    attachments?: ChatImageAttachment[],
    documents?: ChatDocumentAttachment[],
  ) => void;
  onStop: () => void;
  onSteerActiveRun?: (rawText: string) => void | Promise<void>;
  isSteering?: boolean;
  queuedFollowUps?: readonly AssistantQueuedFollowUp[];
  onEnqueueFollowUp?: (
    rawText: string,
    attachments?: ChatImageAttachment[],
    documents?: ChatDocumentAttachment[],
  ) => void | Promise<void>;
  onEditQueuedFollowUp?: (itemId: string, nextMessage: string) => void | Promise<void>;
  onRemoveQueuedFollowUp?: (itemId: string) => void | Promise<void>;
  onClearQueuedFollowUps?: () => void | Promise<void>;
  onSendQueuedFollowUpNow?: (itemId: string) => void | Promise<void>;
  onOpenInstructionsManager?: () => void;
  socraticMode?: boolean;
  onRequestSocraticHint?: (draftText: string, attachments: ChatImageAttachment[]) => void;
  ref?: Ref<AssistantComposerHandle>;
}

export const AssistantComposer = memo(function AssistantComposer({
  role,
  locale,
  sectionLabel: _sectionLabel,
  status,
  isExamLocked,
  isSandbox,
  customTemplates,
  prioritySlashIntents,
  studentId = null,
  pageEntities,
  manualEntities = [],
  onAttachEntity,
  onRemoveEntity,
  onPreviewImage,
  onPreviewDocument,
  onSubmitPrompt,
  onStop,
  onSteerActiveRun,
  isSteering = false,
  queuedFollowUps = [],
  onEnqueueFollowUp,
  onEditQueuedFollowUp,
  onRemoveQueuedFollowUp,
  onClearQueuedFollowUps,
  onSendQueuedFollowUpNow,
  onOpenInstructionsManager,
  socraticMode = false,
  onRequestSocraticHint,
  ref,
}: AssistantComposerProps) {
    const [draft, setDraft] = useState("");
    const [editingQueueItemId, setEditingQueueItemId] = useState<string | null>(null);
    const [editingQueueDraft, setEditingQueueDraft] = useState("");
    const [imageAttachments, setImageAttachments] = useState<ChatImageAttachment[]>([]);
    const imageAttachmentsRef = useRef<ChatImageAttachment[]>(imageAttachments);
    imageAttachmentsRef.current = imageAttachments;
    const [documentAttachments, setDocumentAttachments] = useState<ChatDocumentAttachment[]>([]);
    const documentAttachmentsRef = useRef<ChatDocumentAttachment[]>(documentAttachments);
    documentAttachmentsRef.current = documentAttachments;
    const [isParsingAttachments, setIsParsingAttachments] = useState(false);
    const attachments = useMemo(
      () => [...imageAttachments, ...documentAttachments],
      [documentAttachments, imageAttachments],
    );
    const [isDraggingImage, setIsDraggingImage] = useState(false);
    const fileInputRef = useRef<HTMLInputElement | null>(null);
    const cameraInputRef = useRef<HTMLInputElement | null>(null);
    const [slashTrigger, setSlashTrigger] = useState<PromptInputActiveTrigger | null>(null);
    const [mentionTrigger, setMentionTrigger] = useState<PromptInputActiveTrigger | null>(null);
    const [mentionGroups, setMentionGroups] = useState<GlobalSearchGroup[]>([]);
    const [mentionLoading, setMentionLoading] = useState(false);
    const [mentionError, setMentionError] = useState<string | null>(null);
    const textareaRef = useRef<HTMLTextAreaElement | null>(null);
    const draftRef = useRef(draft);
    draftRef.current = draft;
    const mentionAbortRef = useRef<AbortController | null>(null);
    const mentionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const speech = useSpeechRecognition({
      locale,
      disabled: isExamLocked,
      onStart: () => {
        requestStopReadAloud();
      },
      onFinalTranscript: (transcript) => {
        setDraft((prev) => appendTranscriptText(prev, transcript));
      },
    });

    const handleIncomingFiles = useCallback(
      async (files: File[]) => {
        if (isExamLocked) {
          toast.warning(
            locale === "en"
              ? "Uploading images or documents is disabled while a timed exam is in progress."
              : "限时测验进行中，暂不可上传图片或文档。",
          );
          return;
        }
        if (!files || files.length === 0) return;

        const incomingImages: File[] = [];
        const incomingDocs: File[] = [];
        const unsupportedFiles: File[] = [];

        for (const file of files) {
          const category = classifyChatAttachmentFile(file);
          if (category === "image") {
            incomingImages.push(file);
          } else if (category === "document") {
            incomingDocs.push(file);
          } else {
            unsupportedFiles.push(file);
          }
        }

        if (unsupportedFiles.length > 0) {
          const names = unsupportedFiles
            .slice(0, 2)
            .map((f) => f.name || "未知文件")
            .join("、");
          toast.error(
            locale === "en"
              ? `Unsupported file format (${names}). Supported: PNG, JPEG, WebP, PDF, DOCX, TXT, MD, CSV.`
              : `不支持的文件格式（${names}），仅支持 PNG/JPEG/WebP 图片及 PDF/DOCX/TXT/MD/CSV 文档。`,
          );
        }

        if (incomingImages.length === 0 && incomingDocs.length === 0) return;

        setIsParsingAttachments(true);
        try {
          if (incomingImages.length > 0) {
            const preparedImages: ChatImageAttachment[] = [];
            let compressedCount = 0;
            for (const imgFile of incomingImages) {
              const prepared = await prepareChatImageAttachment(imgFile, { locale });
              if (!prepared.ok || !prepared.attachment) {
                toast.error(
                  prepared.errorMessage ||
                    (locale === "en"
                      ? "Unsupported image format or size."
                      : "图片格式或体积不符合要求，请重新选择。"),
                );
                continue;
              }
              if (prepared.compressed) compressedCount += 1;
              preparedImages.push(prepared.attachment);
            }

            if (preparedImages.length > 0) {
              const merged = mergeChatImageAttachments(
                imageAttachmentsRef.current,
                preparedImages,
                {
                  maxCount: DEFAULT_MAX_CHAT_IMAGE_COUNT,
                  maxTotalDataUrlBytes: DEFAULT_MAX_CHAT_TOTAL_IMAGE_DATA_URL_BYTES,
                  locale,
                },
              );
              imageAttachmentsRef.current = merged.attachments;
              setImageAttachments(merged.attachments);

              if (merged.warningMessage) {
                toast.warning(merged.warningMessage);
              }
              if (compressedCount > 0 && merged.addedCount > 0) {
                toast.info(
                  locale === "en"
                    ? "High-resolution photo was automatically compressed for faster upload."
                    : "已自动压缩高清照片，方便快速识别。",
                );
              }
            }
          }

          if (incomingDocs.length > 0) {
            const preparedDocs: ChatDocumentAttachment[] = [];
            let singleTruncatedCount = 0;
            for (const docFile of incomingDocs) {
              const prepared = await prepareChatDocumentAttachment(docFile, { locale });
              if (!prepared.ok || !prepared.attachment) {
                toast.error(
                  prepared.errorMessage ||
                    (locale === "en"
                      ? `Failed to parse "${docFile.name}".`
                      : `解析文档「${docFile.name}」失败，请检查文件后重试。`),
                );
                continue;
              }
              if (prepared.attachment.truncated) singleTruncatedCount += 1;
              preparedDocs.push(prepared.attachment);
            }

            if (preparedDocs.length > 0) {
              const merged = mergeChatDocumentAttachments(
                documentAttachmentsRef.current,
                preparedDocs,
                {
                  maxCount: DEFAULT_MAX_CHAT_DOCUMENT_COUNT,
                  locale,
                },
              );
              documentAttachmentsRef.current = merged.documents;
              setDocumentAttachments(merged.documents);

              if (merged.warningMessage) {
                toast.warning(merged.warningMessage);
              } else if (singleTruncatedCount > 0) {
                toast.info(
                  locale === "en"
                    ? "Long document text was trimmed to 12,000 characters to fit context."
                    : "较长文档已按单文档 12,000 字符上限自动裁剪摘要。",
                );
              }
            }
          }
        } finally {
          setIsParsingAttachments(false);
        }
      },
      [isExamLocked, locale],
    );

    const handleRemoveImageAttachment = useCallback((id: string) => {
      setImageAttachments((prev) => prev.filter((item) => item.id !== id));
    }, []);

    const handleRemoveDocumentAttachment = useCallback((id: string) => {
      setDocumentAttachments((prev) => prev.filter((item) => item.id !== id));
    }, []);

    const abortMentionSearch = useCallback(() => {
      if (mentionTimerRef.current !== null) {
        clearTimeout(mentionTimerRef.current);
        mentionTimerRef.current = null;
      }
      if (mentionAbortRef.current) {
        mentionAbortRef.current.abort();
        mentionAbortRef.current = null;
      }
    }, []);

    const resetMentionState = useCallback(() => {
      abortMentionSearch();
      setMentionTrigger(null);
      setMentionGroups([]);
      setMentionLoading(false);
      setMentionError(null);
    }, [abortMentionSearch]);

    useEffect(() => {
      return () => {
        abortMentionSearch();
      };
    }, [abortMentionSearch]);

    const focusTextareaAt = useCallback((pos: number) => {
      const applyCaret = () => {
        const el = textareaRef.current;
        if (!el) return;
        el.focus();
        try {
          el.setSelectionRange(pos, pos);
          if (typeof el.dispatchEvent === "function" && typeof Event === "function") {
            el.dispatchEvent(new Event("select", { bubbles: true }));
          }
        } catch {
          // 容忍不支持 setSelectionRange 或 Event 的环境
        }
      };
      if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
        window.requestAnimationFrame(applyCaret);
      } else {
        applyCaret();
      }
    }, []);

    useImperativeHandle(
      ref,
      () => ({
        setDraft: (nextDraft: string) => {
          setDraft(nextDraft);
          if (!nextDraft) {
            setSlashTrigger(null);
            resetMentionState();
          }
        },
        setAttachments: (nextAttachments: ChatImageAttachment[]) => {
          imageAttachmentsRef.current = nextAttachments;
          setImageAttachments(nextAttachments);
        },
        clearAttachments: () => {
          imageAttachmentsRef.current = [];
          documentAttachmentsRef.current = [];
          setImageAttachments([]);
          setDocumentAttachments([]);
        },
        focus: (moveCaretToEnd = false) => {
          const applyFocus = () => {
            const el = textareaRef.current;
            if (!el) return;
            el.focus();
            if (moveCaretToEnd) {
              const len = draftRef.current.length;
              try {
                el.setSelectionRange(len, len);
              } catch {
                // 容忍不支持 setSelectionRange 的环境
              }
            }
          };
          if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
            window.requestAnimationFrame(applyFocus);
          } else {
            applyFocus();
          }
        },
        resetMentionState,
      }),
      [resetMentionState],
    );

    const isMentionOpen = mentionTrigger !== null;
    const mentionQuery = mentionTrigger?.query ?? "";

    // 监听 `@` 触发查询词：250ms 防抖 + AbortController 调用跨实体搜索；沙盒模式与空词不发起远程请求
    useEffect(() => {
      abortMentionSearch();

      if (!isMentionOpen) {
        setMentionGroups([]);
        setMentionLoading(false);
        setMentionError(null);
        return;
      }

      const trimmed = mentionQuery.trim();
      if (isSandbox || !trimmed) {
        setMentionGroups([]);
        setMentionLoading(false);
        setMentionError(null);
        return;
      }

      setMentionLoading(true);
      setMentionError(null);

      mentionTimerRef.current = setTimeout(() => {
        mentionTimerRef.current = null;
        const controller = new AbortController();
        mentionAbortRef.current = controller;

        void searchGlobalEntities(trimmed, {
          limit: 5,
          ...(role === "parent" && studentId ? { studentId } : {}),
          signal: controller.signal,
        })
          .then((res) => {
            if (controller.signal.aborted) return;
            const nonEmptyGroups = (res.groups ?? []).filter(
              (group) => Array.isArray(group.items) && group.items.length > 0,
            );
            setMentionGroups(nonEmptyGroups);
            setMentionLoading(false);
          })
          .catch((err: unknown) => {
            if (
              controller.signal.aborted ||
              (err instanceof Error && err.name === "AbortError")
            ) {
              return;
            }
            setMentionGroups([]);
            setMentionError(
              locale === "en"
                ? "Unable to search entities right now. Please try again."
                : "暂时无法检索跨页实体，请稍后重试。",
            );
            setMentionLoading(false);
          });
      }, MENTION_SEARCH_DEBOUNCE_MS);

      return () => {
        abortMentionSearch();
      };
    }, [abortMentionSearch, isMentionOpen, isSandbox, locale, mentionQuery, role, studentId]);

    const attachedEntityKeys = useMemo(
      () => new Set(manualEntities.map((ent) => getEntityKey(ent))),
      [manualEntities],
    );

    const quickPageEntities = useMemo(() => {
      const valid = (pageEntities ?? []).filter(
        (ent) => Boolean(ent.id?.trim()) && Boolean(ent.label?.trim()),
      );
      const q = mentionQuery.trim().toLowerCase();
      if (!q) return valid;
      return valid.filter((ent) => {
        const label = ent.label.toLowerCase();
        const sublabel = (ent.sublabel ?? "").toLowerCase();
        return label.includes(q) || sublabel.includes(q);
      });
    }, [mentionQuery, pageEntities]);

    const mergedSlashCommands = useMemo(
      () =>
        mergeSlashCommands(
          role,
          locale,
          slashTrigger?.query ?? "",
          customTemplates,
          prioritySlashIntents,
        ),
      [role, locale, slashTrigger?.query, customTemplates, prioritySlashIntents],
    );
    const customSlashCommands = useMemo(
      () => mergedSlashCommands.filter((cmd) => cmd.source === "custom"),
      [mergedSlashCommands],
    );
    const builtinSlashCommands = useMemo(
      () => mergedSlashCommands.filter((cmd) => cmd.source !== "custom"),
      [mergedSlashCommands],
    );

    const handleSelectSlashCommand = useCallback(
      (cmd: SlashCommandItem) => {
        const tplText = locale === "en" ? cmd.templateEn : cmd.templateZh;
        if (slashTrigger) {
          const currentDraft = draftRef.current;
          const before = currentDraft.slice(0, slashTrigger.from);
          const after = currentDraft.slice(slashTrigger.to);
          setDraft(`${before}${tplText}${after}`);
        } else {
          setDraft(tplText);
        }
        setSlashTrigger(null);
        if (cmd.source === "custom" && cmd.templateId && !isSandbox) {
          void recordAIPromptTemplateUse(cmd.templateId).catch(() => {});
        }
        if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
          window.requestAnimationFrame(() => {
            textareaRef.current?.focus();
          });
        }
      },
      [isSandbox, locale, slashTrigger],
    );

    const handleSelectMentionEntity = useCallback(
      (entity: AgentFocusedEntity) => {
        onAttachEntity?.(markEntityManuallyAttached(entity));
        if (mentionTrigger) {
          const { nextValue, nextCaret } = applyMentionSelection(draftRef.current, {
            kind: "mention",
            query: mentionTrigger.query,
            start: mentionTrigger.from,
            end: mentionTrigger.to,
          });
          setDraft(nextValue);
          focusTextareaAt(nextCaret);
        }
        resetMentionState();
      },
      [focusTextareaAt, mentionTrigger, onAttachEntity, resetMentionState],
    );

    const handleSelectMentionItem = useCallback(
      (item: GlobalSearchItem) => {
        handleSelectMentionEntity(mapSearchItemToAgentEntity(item, locale));
      },
      [handleSelectMentionEntity, locale],
    );

    const handleInsertMentionTrigger = useCallback(() => {
      if (isExamLocked) return;
      const el = textareaRef.current;
      const current = draftRef.current;
      const start =
        el && typeof el.selectionStart === "number" ? el.selectionStart : current.length;
      const end = el && typeof el.selectionEnd === "number" ? el.selectionEnd : start;
      const before = current.slice(0, start);
      const after = current.slice(end);
      const needsSpace =
        before.length > 0 && !/[\s,，。、;；:：!！?？(（[【{「『]$/.test(before);
      const insert = needsSpace ? " @" : "@";
      const nextDraft = `${before}${insert}${after}`;
      const nextCaret = before.length + insert.length;
      setDraft(nextDraft);
      focusTextareaAt(nextCaret);
    }, [focusTextareaAt, isExamLocked]);

    const handleTriggerChange = useCallback((t: PromptInputActiveTrigger | null) => {
      setSlashTrigger(t?.char === "/" ? t : null);
      setMentionTrigger(t?.char === "@" ? t : null);
    }, []);

    return (
      <div className="border-t border-line-soft bg-paper px-3.5 py-3">
        {!socraticMode && queuedFollowUps.length > 0 ? (
          <div
            data-testid="assistant-queue-bar"
            className="mb-2.5 rounded-xl border border-line-soft bg-paper-shade/40 px-3 py-2 dark:bg-card"
            aria-label={locale === "en" ? "Queued follow-up messages" : "待发追问队列"}
          >
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-medium text-ink">
                <ListPlus className="size-3.5 text-ink-you" />
                <span>
                  {locale === "en"
                    ? `Follow-up Queue (${queuedFollowUps.length}/${MAX_ASSISTANT_QUEUE_ITEMS})`
                    : `待发追问队列（${queuedFollowUps.length}/${MAX_ASSISTANT_QUEUE_ITEMS}）`}
                </span>
                {status === "streaming" ? (
                  <span className="text-ink-muted">
                    {locale === "en" ? "· Auto-runs after current reply" : "· 当前回复结束后自动衔接"}
                  </span>
                ) : null}
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-xs text-ink-muted hover:text-red"
                data-testid="assistant-queue-clear-btn"
                onClick={() => {
                  setEditingQueueItemId(null);
                  void onClearQueuedFollowUps?.();
                }}
              >
                <Trash2 className="mr-1 size-3" />
                {locale === "en" ? "Clear" : "清空队列"}
              </Button>
            </div>
            <ScrollCueContainer
              direction="vertical"
              showScrollButtons={false}
              className="max-h-36"
              viewportClassName="space-y-1.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            >
              {queuedFollowUps.map((item, idx) => {
                const isEditing = editingQueueItemId === item.id;
                const attachCount = item.images.length + item.documents.length;
                return (
                  <div
                    key={item.id}
                    data-testid="assistant-queue-item"
                    className="flex items-center gap-2 rounded-lg border border-line-soft/80 bg-paper px-2.5 py-1.5 text-xs text-ink dark:bg-paper-shade/25"
                  >
                    <span className="shrink-0 rounded bg-paper-shade px-1.5 py-0.5 font-mono text-xs font-semibold tabular-nums text-ink-you">
                      #{idx + 1}
                    </span>
                    {isEditing ? (
                      <div className="flex min-w-0 flex-1 items-center gap-1.5">
                        <input
                          type="text"
                          value={editingQueueDraft}
                          onChange={(e) => setEditingQueueDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" && editingQueueDraft.trim()) {
                              e.preventDefault();
                              void onEditQueuedFollowUp?.(item.id, editingQueueDraft.trim());
                              setEditingQueueItemId(null);
                            } else if (e.key === "Escape") {
                              setEditingQueueItemId(null);
                            }
                          }}
                          data-testid="assistant-queue-edit-input"
                          aria-label={locale === "en" ? "Edit queued prompt" : "编辑排队追问"}
                          className="h-7 min-w-0 flex-1 rounded-sm border border-line-soft bg-paper px-2 text-xs text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pencil-mark"
                        />
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          className="h-7 px-2 text-xs"
                          data-testid="assistant-queue-save-edit-btn"
                          disabled={!editingQueueDraft.trim()}
                          onClick={() => {
                            if (!editingQueueDraft.trim()) return;
                            void onEditQueuedFollowUp?.(item.id, editingQueueDraft.trim());
                            setEditingQueueItemId(null);
                          }}
                        >
                          <Check className="size-3" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-7 px-1.5 text-xs text-ink-muted"
                          onClick={() => setEditingQueueItemId(null)}
                        >
                          <X className="size-3" />
                        </Button>
                      </div>
                    ) : (
                      <>
                        <p className="min-w-0 flex-1 truncate text-ink" title={item.message}>
                          {item.message}
                        </p>
                        {attachCount > 0 ? (
                          <span className="shrink-0 rounded bg-paper-shade px-1.5 py-0.5 text-xs text-ink-muted">
                            {locale === "en" ? `${attachCount} att.` : `${attachCount} 个附件`}
                          </span>
                        ) : null}
                        <div className="flex shrink-0 items-center gap-0.5">
                          {onSendQueuedFollowUpNow ? (
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="h-6 px-1.5 text-xs text-ink-you hover:bg-paper-shade"
                              data-testid="assistant-queue-send-now-btn"
                              disabled={isExamLocked || isSandbox}
                              title={
                                status === "streaming"
                                  ? locale === "en"
                                    ? "Stop current reply and send now"
                                    : "停止当前生成并立即发送"
                                  : locale === "en"
                                    ? "Send now"
                                    : "立即发送"
                              }
                              onClick={() => void onSendQueuedFollowUpNow(item.id)}
                            >
                              <Send className="mr-0.5 size-3" />
                              <span>{status === "streaming" ? (locale === "en" ? "Interrupt" : "停并发送") : (locale === "en" ? "Send" : "发送")}</span>
                            </Button>
                          ) : null}
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="size-6 text-ink-muted hover:text-ink"
                            data-testid="assistant-queue-edit-btn"
                            aria-label={locale === "en" ? "Edit queued item" : "编辑排队追问"}
                            onClick={() => {
                              setEditingQueueItemId(item.id);
                              setEditingQueueDraft(item.message);
                            }}
                          >
                            <Pencil className="size-3" />
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="size-6 text-ink-muted hover:text-red"
                            data-testid="assistant-queue-remove-btn"
                            aria-label={locale === "en" ? "Remove queued item" : "移除排队追问"}
                            onClick={() => void onRemoveQueuedFollowUp?.(item.id)}
                          >
                            <X className="size-3" />
                          </Button>
                        </div>
                      </>
                    )}
                  </div>
                );
              })}
            </ScrollCueContainer>
          </div>
        ) : null}

        {manualEntities.length > 0 ? (
          <div
            data-testid="assistant-manual-entities-bar"
            className="mb-2 flex flex-wrap items-center gap-1.5"
            aria-label={locale === "en" ? "Referenced context entities" : "已手动引用的实体上下文"}
          >
            <span className="text-xs font-medium text-ink-muted">
              {locale === "en"
                ? `Cited (${manualEntities.length}/${MAX_MANUAL_ATTACHED_ENTITIES})`
                : `已引用 (${manualEntities.length}/${MAX_MANUAL_ATTACHED_ENTITIES})`}
            </span>
            {manualEntities.map((ent) => {
              const key = getEntityKey(ent);
              return (
                <span
                  key={key}
                  data-testid="assistant-manual-entity-pill"
                  data-entity-key={key}
                  className="inline-flex max-w-[200px] items-center gap-1 rounded-sm border border-ink-you/40 bg-paper-shade/80 px-2 py-0.5 text-xs text-ink"
                >
                  <AtSign className="size-3 shrink-0 text-ink-you" />
                  <span className="truncate font-medium" title={ent.label}>
                    {ent.label}
                  </span>
                  <button
                    type="button"
                    data-testid={`assistant-manual-entity-remove-${ent.type}-${ent.id}`}
                    aria-label={
                      locale === "en"
                        ? `Remove referenced entity ${ent.label}`
                        : `移除引用实体 ${ent.label}`
                    }
                    className="ml-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded-sm text-ink-muted transition-[background-color,color,transform] hover:bg-paper hover:text-ink active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pencil-mark focus-visible:ring-offset-1"
                    onClick={() => onRemoveEntity?.(key)}
                  >
                    <X className="size-3" />
                  </button>
                </span>
              );
            })}
          </div>
        ) : null}

        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept={CHAT_ATTACHMENT_ACCEPT_ATTR}
          className="hidden"
          data-testid="assistant-image-file-input"
          disabled={isExamLocked}
          onChange={(e) => {
            const picked = e.target.files ? Array.from(e.target.files) : [];
            e.target.value = "";
            void handleIncomingFiles(picked);
          }}
        />
        <input
          ref={cameraInputRef}
          type="file"
          accept={CHAT_IMAGE_ACCEPT_ATTR}
          capture="environment"
          className="hidden"
          data-testid="assistant-camera-file-input"
          disabled={isExamLocked}
          onChange={(e) => {
            const picked = e.target.files ? Array.from(e.target.files) : [];
            e.target.value = "";
            void handleIncomingFiles(picked);
          }}
        />

        <div
          className={
            isDraggingImage && !isExamLocked
              ? "rounded-sm ring-2 ring-ink-you ring-offset-2 ring-offset-paper"
              : undefined
          }
          onDragOver={(e) => {
            if (isExamLocked) return;
            if (e.dataTransfer?.types && Array.from(e.dataTransfer.types).includes("Files")) {
              e.preventDefault();
              setIsDraggingImage(true);
            }
          }}
          onDragLeave={() => setIsDraggingImage(false)}
          onDrop={(e) => {
            setIsDraggingImage(false);
            if (isExamLocked) {
              e.preventDefault();
              toast.warning(
                locale === "en"
                  ? "File drag-and-drop is disabled during a timed exam."
                  : "限时测验进行中，暂不可拖入图片或文档。",
              );
              return;
            }
            const dropped = extractImageFilesFromDataTransfer(e.dataTransfer);
            if (dropped.length > 0) {
              e.preventDefault();
              void handleIncomingFiles(dropped);
            }
          }}
        >
        <PromptInput
          value={draft}
          onValueChange={setDraft}
          status={status}
          allowEmpty={attachments.length > 0}
          onStop={onStop}
          onSubmit={(val) => {
            if (isParsingAttachments) {
              toast.info(
                locale === "en"
                  ? "Extracting document text, please wait a moment..."
                  : "正在解析文档文本，请稍候片刻再发送...",
              );
              return;
            }
            speech.stop();
            const currentImages = imageAttachmentsRef.current;
            const currentDocs = documentAttachmentsRef.current;
            onSubmitPrompt(
              val,
              currentImages.length > 0 ? currentImages : undefined,
              currentDocs.length > 0 ? currentDocs : undefined,
            );
          }}
          triggers={["/", "@"]}
          onTriggerChange={handleTriggerChange}
          stock="paper"
          edge="cut"
          shadow="none"
          tilt={false}
          seed={`global-prompt-input-${role}`}
          className="w-full rounded-xl border border-line-soft bg-paper-shade/35 px-3 py-2.5 dark:bg-card"
        >
          <PromptInputSuggestions trigger="@" data-testid="assistant-mention-popover">
            {isSandbox ? (
              <div className="space-y-1.5">
                <div
                  data-testid="assistant-mention-sandbox-notice"
                  className="rounded-sm bg-paper-shade/70 px-2.5 py-2 text-xs leading-relaxed text-ink-muted"
                >
                  {locale === "en"
                    ? "Cross-page search is unavailable in read-only sandbox mode. You can attach entities from the current page below."
                    : "只读沙盒模式暂不支持跨页远程检索，可直接引用下方当前页面已感知的实体。"}
                </div>
                {quickPageEntities.length > 0 ? (
                  <div className="space-y-0.5" data-testid="assistant-mention-page-entities">
                    <div className="px-2.5 py-1 text-xs font-medium text-ink-muted">
                      {locale === "en" ? "Current Page Context" : "当前页可快捷引用"}
                    </div>
                    {quickPageEntities.map((ent) => {
                      const key = getEntityKey(ent);
                      const isAttached = attachedEntityKeys.has(key);
                      return (
                        <PromptInputSuggestion
                          key={key}
                          onSelect={() => handleSelectMentionEntity(ent)}
                          data-testid={`mention-page-entity-${ent.type}-${ent.id}`}
                          className="flex-col items-start gap-0.5 rounded-sm py-1.5"
                        >
                          <div className="flex w-full items-center justify-between gap-2">
                            <span className="truncate text-xs font-medium text-ink">
                              {ent.label}
                            </span>
                            {isAttached ? (
                              <span
                                data-testid={`mention-attached-badge-${ent.type}-${ent.id}`}
                                className="inline-flex shrink-0 items-center gap-0.5 rounded bg-paper-shade px-1.5 py-0.5 text-xs font-medium text-ink-you"
                              >
                                <Check className="size-2.5" />
                                {locale === "en" ? "Attached" : "已挂载"}
                              </span>
                            ) : null}
                          </div>
                          {ent.sublabel ? (
                            <span className="line-clamp-1 text-xs text-ink-muted">
                              {ent.sublabel}
                            </span>
                          ) : null}
                        </PromptInputSuggestion>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            ) : !mentionQuery.trim() ? (
              <div className="space-y-1.5">
                <div
                  data-testid="assistant-mention-empty-hint"
                  className="px-2.5 py-1.5 text-xs text-ink-muted"
                >
                  {locale === "en"
                    ? "Type keywords to search classes, students, assignments, textbooks, or mistakes..."
                    : "输入关键词检索班级、学生、作业、教材或错题..."}
                </div>
                {quickPageEntities.length > 0 ? (
                  <div className="space-y-0.5" data-testid="assistant-mention-page-entities">
                    <div className="px-2.5 py-1 text-xs font-medium text-ink-muted">
                      {locale === "en" ? "Current Page Context" : "当前页可快捷引用"}
                    </div>
                    {quickPageEntities.map((ent) => {
                      const key = getEntityKey(ent);
                      const isAttached = attachedEntityKeys.has(key);
                      return (
                        <PromptInputSuggestion
                          key={key}
                          onSelect={() => handleSelectMentionEntity(ent)}
                          data-testid={`mention-page-entity-${ent.type}-${ent.id}`}
                          className="flex-col items-start gap-0.5 rounded-sm py-1.5"
                        >
                          <div className="flex w-full items-center justify-between gap-2">
                            <span className="truncate text-xs font-medium text-ink">
                              {ent.label}
                            </span>
                            {isAttached ? (
                              <span
                                data-testid={`mention-attached-badge-${ent.type}-${ent.id}`}
                                className="inline-flex shrink-0 items-center gap-0.5 rounded bg-paper-shade px-1.5 py-0.5 text-xs font-medium text-ink-you"
                              >
                                <Check className="size-2.5" />
                                {locale === "en" ? "Attached" : "已挂载"}
                              </span>
                            ) : null}
                          </div>
                          {ent.sublabel ? (
                            <span className="line-clamp-1 text-xs text-ink-muted">
                              {ent.sublabel}
                            </span>
                          ) : null}
                        </PromptInputSuggestion>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            ) : mentionLoading ? (
              <div
                data-testid="assistant-mention-loading"
                className="px-3 py-2 text-xs text-ink-muted"
              >
                {locale === "en" ? "Searching cross-page entities..." : "正在检索跨页实体..."}
              </div>
            ) : mentionError ? (
              <div
                data-testid="assistant-mention-error"
                className="px-3 py-2 text-xs text-red"
              >
                {mentionError}
              </div>
            ) : mentionGroups.length === 0 ? (
              <div
                data-testid="assistant-mention-no-results"
                className="px-3 py-2 text-xs text-ink-muted"
              >
                {locale === "en"
                  ? "No matching entities found. Try another keyword."
                  : "未找到匹配的跨页实体，请尝试其他关键词。"}
              </div>
            ) : (
              <div className="space-y-1.5" data-testid="assistant-mention-results">
                {mentionGroups.map((group) => (
                  <div
                    key={group.entityType}
                    className="space-y-0.5"
                    data-testid={`mention-group-${group.entityType}`}
                  >
                    <div className="px-2.5 py-1 text-xs font-medium text-ink-muted">
                      {getSearchEntityGroupLabel(group.entityType, locale)}
                    </div>
                    {group.items.map((item) => {
                      const mapped = mapSearchItemToAgentEntity(item, locale);
                      const key = getEntityKey(mapped);
                      const isAttached = attachedEntityKeys.has(key);
                      const title = locale === "en" && item.titleEn ? item.titleEn : item.title;
                      const subtitle =
                        locale === "en" && item.subtitleEn ? item.subtitleEn : item.subtitle;
                      return (
                        <PromptInputSuggestion
                          key={`${item.entityType}-${item.id}`}
                          onSelect={() => handleSelectMentionItem(item)}
                          data-testid={`mention-item-${item.entityType}-${item.id}`}
                          className="flex-col items-start gap-0.5 rounded-sm py-1.5"
                        >
                          <div className="flex w-full items-center justify-between gap-2">
                            <span className="truncate text-xs font-medium text-ink">
                              {title}
                            </span>
                            {isAttached ? (
                              <span
                                data-testid={`mention-attached-badge-${item.entityType}-${item.id}`}
                                className="inline-flex shrink-0 items-center gap-0.5 rounded bg-paper-shade px-1.5 py-0.5 text-xs font-medium text-ink-you"
                              >
                                <Check className="size-2.5" />
                                {locale === "en" ? "Attached" : "已挂载"}
                              </span>
                            ) : null}
                          </div>
                          {subtitle ? (
                            <span className="line-clamp-1 text-xs text-ink-muted">
                              {subtitle}
                            </span>
                          ) : null}
                        </PromptInputSuggestion>
                      );
                    })}
                  </div>
                ))}
              </div>
            )}
          </PromptInputSuggestions>

          <PromptInputSuggestions trigger="/" data-testid="assistant-slash-popover">
            {customSlashCommands.length > 0 ? (
              <div className="space-y-0.5 pb-1" data-testid="assistant-slash-my-templates">
                <div className="px-2.5 py-1 text-xs font-medium text-ink-muted">
                  {locale === "en" ? "My Templates" : "我的模板"}
                </div>
                {customSlashCommands.map((cmd) => (
                  <PromptInputSuggestion
                    key={cmd.id}
                    onSelect={() => handleSelectSlashCommand(cmd)}
                    data-testid={`slash-cmd-${cmd.id}`}
                    className="flex-col items-start gap-0.5 rounded-sm py-1.5"
                  >
                    <div className="flex w-full items-center justify-between gap-2">
                      <span className="font-mono text-xs font-semibold text-ink">
                        {formatSlashCommandDisplay(cmd, locale)}
                      </span>
                      <div className="flex items-center gap-1">
                        {cmd.isPinned ? (
                          <span className="inline-flex items-center gap-0.5 rounded bg-paper-shade px-1.5 py-0.5 text-xs font-medium text-ink">
                            <Pin className="size-2.5" />
                            {locale === "en" ? "Pinned" : "置顶"}
                          </span>
                        ) : null}
                        <span className="text-xs font-medium text-ink">
                          {locale === "en" ? cmd.labelEn : cmd.labelZh}
                        </span>
                      </div>
                    </div>
                    <span className="line-clamp-1 text-xs text-ink-muted">
                      {locale === "en" ? cmd.descriptionEn : cmd.descriptionZh}
                    </span>
                  </PromptInputSuggestion>
                ))}
              </div>
            ) : null}

            {builtinSlashCommands.length > 0 ? (
              <div className="space-y-0.5" data-testid="assistant-slash-builtin-commands">
                <div className="px-2.5 py-1 text-xs font-medium text-ink-muted">
                  {locale === "en" ? "Built-in Commands" : "内置指令"}
                </div>
                {builtinSlashCommands.map((cmd) => (
                  <PromptInputSuggestion
                    key={cmd.id}
                    onSelect={() => handleSelectSlashCommand(cmd)}
                    data-testid={`slash-cmd-${cmd.id}`}
                    className="flex-col items-start gap-0.5 rounded-sm py-1.5"
                  >
                    <div className="flex w-full items-center justify-between gap-2">
                      <span className="font-mono text-xs font-semibold text-ink">
                        {formatSlashCommandDisplay(cmd, locale)}
                      </span>
                      <span className="text-xs font-medium text-ink">
                        {locale === "en" ? cmd.labelEn : cmd.labelZh}
                      </span>
                    </div>
                    <span className="line-clamp-1 text-xs text-ink-muted">
                      {locale === "en" ? cmd.descriptionEn : cmd.descriptionZh}
                    </span>
                  </PromptInputSuggestion>
                ))}
              </div>
            ) : null}

            {mergedSlashCommands.length === 0 ? (
              <div className="px-3 py-2 text-xs text-ink-muted">
                {locale === "en"
                  ? "No matching slash commands. Create a custom template below."
                  : "未找到匹配的斜杠指令，可点击下方按钮新建自定义模板。"}
              </div>
            ) : null}

            <div className="mt-1 border-t border-line-soft pt-1">
              <Button
                type="button"
                variant="ghost"
                className="h-auto w-full justify-start gap-1.5 rounded-sm px-2.5 py-1.5 text-left font-sans text-xs font-medium text-ink-you hover:bg-paper-shade/60"
                data-testid="assistant-slash-manage-btn"
                onClick={() => {
                  setSlashTrigger(null);
                  onOpenInstructionsManager?.();
                }}
              >
                <SlidersHorizontal className="size-3.5" />
                <span>
                  {locale === "en" ? "Manage Instructions & Prompts" : "管理指令与模板"}
                </span>
              </Button>
            </div>
          </PromptInputSuggestions>

          {attachments.length > 0 || isParsingAttachments
            ? (() => {
                const AttachmentsSlot = PromptInputPrimitive.PromptInputAttachments;
                const imageNodes = imageAttachments.map((att) => (
                  <div
                    key={att.id}
                    data-testid="assistant-pending-attachment"
                    className="inline-flex max-w-full items-center gap-2 rounded-sm border border-line-soft bg-paper-shade/50 px-2 py-1 text-xs text-ink"
                  >
                    <button
                      type="button"
                      onClick={() => onPreviewImage?.({ dataUrl: att.dataUrl, name: att.name })}
                      aria-label={locale === "en" ? `Preview ${att.name}` : `预览图片 ${att.name}`}
                      className="shrink-0 overflow-hidden rounded-sm border border-line-soft transition-[border-color,transform] hover:border-ink-you active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pencil-mark focus-visible:ring-offset-1"
                    >
                      <img src={att.dataUrl} alt={att.name} className="size-9 object-cover" />
                    </button>
                    <div className="min-w-0">
                      <p className="max-w-[140px] truncate font-medium text-ink">{att.name}</p>
                      <p className="text-xs tabular-nums text-ink-muted">
                        {formatAttachmentSize(att.sizeBytes)}
                      </p>
                    </div>
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      className="size-9 shrink-0 text-ink-muted hover:text-red sm:size-6"
                      data-testid="assistant-remove-attachment-btn"
                      aria-label={locale === "en" ? `Remove ${att.name}` : `移除图片 ${att.name}`}
                      onClick={() => handleRemoveImageAttachment(att.id)}
                    >
                      <X className="size-3.5" />
                    </Button>
                  </div>
                ));
                const documentNodes = documentAttachments.map((doc) => {
                  const DocIcon = doc.kind === "csv" ? FileSpreadsheet : FileText;
                  const kindLabel = formatDocumentKindLabel(doc.kind);
                  return (
                    <div
                      key={doc.id}
                      data-testid="assistant-pending-doc-attachment"
                      className="inline-flex max-w-full items-center gap-2 rounded-sm border border-line-soft bg-paper-shade/50 px-2.5 py-1.5 text-xs text-ink"
                    >
                      <button
                        type="button"
                        data-testid="assistant-pending-doc-preview-btn"
                        onClick={() =>
                          onPreviewDocument?.({
                            name: doc.name,
                            kind: doc.kind,
                            sizeLabel: formatAttachmentSize(doc.sizeBytes),
                            charCount: doc.charCount,
                            originalCharCount: doc.originalCharCount,
                            truncated: doc.truncated,
                            pageCount: doc.pageCount,
                            encoding: doc.encoding,
                            extractedText: doc.extractedText,
                          })
                        }
                        aria-label={
                          locale === "en"
                            ? `Preview extracted text of ${doc.name}`
                            : `查看文档提取摘要：${doc.name}`
                        }
                        className="flex min-w-0 items-center gap-2 text-left transition-colors hover:text-ink-you focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pencil-mark focus-visible:ring-offset-1"
                      >
                        <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-sm border border-line-soft bg-paper text-ink-you">
                          <DocIcon className="size-4" />
                        </span>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="max-w-[150px] truncate font-medium text-ink">
                              {doc.name}
                            </span>
                            <Badge variant="outline" className="h-5 px-1.5 text-xs font-medium">
                              {kindLabel}
                            </Badge>
                          </div>
                          <p className="text-xs tabular-nums text-ink-muted">
                            {formatAttachmentSize(doc.sizeBytes)} ·{" "}
                            {locale === "en"
                              ? `${doc.charCount.toLocaleString()} chars`
                              : `${doc.charCount.toLocaleString()} 字`}
                            {doc.truncated
                              ? locale === "en"
                                ? " · trimmed"
                                : " · 已裁剪"
                              : ""}
                          </p>
                        </div>
                      </button>
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        className="size-9 shrink-0 text-ink-muted hover:text-red sm:size-6"
                        data-testid="assistant-remove-doc-attachment-btn"
                        aria-label={
                          locale === "en" ? `Remove ${doc.name}` : `移除文档 ${doc.name}`
                        }
                        onClick={() => handleRemoveDocumentAttachment(doc.id)}
                      >
                        <X className="size-3.5" />
                      </Button>
                    </div>
                  );
                });
                const parsingNode = isParsingAttachments ? (
                  <div
                    key="parsing-indicator"
                    data-testid="assistant-parsing-attachments-indicator"
                    role="status"
                    aria-live="polite"
                    className="inline-flex items-center gap-1.5 rounded-sm border border-dashed border-line-soft bg-paper-shade/40 px-2.5 py-1.5 text-xs text-ink-muted"
                  >
                    <Loader2 className="size-3.5 animate-spin text-ink-you motion-reduce:animate-none" />
                    <span>{locale === "en" ? "Parsing files..." : "正在解析附件..."}</span>
                  </div>
                ) : null;
                const attachmentNodes = [...imageNodes, ...documentNodes, parsingNode];
                return AttachmentsSlot ? (
                  <AttachmentsSlot className="pt-1">{attachmentNodes}</AttachmentsSlot>
                ) : (
                  <div
                    data-slot="prompt-input-attachments"
                    className="flex flex-wrap gap-2 px-1 pt-1"
                  >
                    {attachmentNodes}
                  </div>
                );
              })()
            : null}

          <VoiceDictationStatusBar
            locale={locale}
            status={speech.status}
            isListening={speech.isListening}
            isLoadingModel={speech.isLoadingModel}
            loadProgress={speech.loadProgress}
            activeEngine={speech.activeEngine}
            enginePreference={speech.enginePreference}
            isTinyAsrAvailable={speech.isTinyAsrAvailable}
            isBrowserSpeechAvailable={speech.isBrowserSpeechAvailable}
            interimTranscript={speech.interimTranscript}
            fallbackNotice={speech.fallbackNotice}
            error={speech.error}
            onStop={speech.stop}
            onCancel={speech.cancel}
            onClearError={speech.clearError}
            onEnginePreferenceChange={speech.setEnginePreference}
            listeningTestId="assistant-voice-listening-bar"
            errorTestId="assistant-voice-error-bar"
            loadingTestId="assistant-voice-loading-bar"
          />

          <PromptInputBody>
            <PromptInputTextarea
              ref={textareaRef}
              disabled={isExamLocked}
              className="font-sans text-sm leading-6 sm:text-[15px] compact:text-sm calm:text-sm"
              placeholder={
                isExamLocked
                  ? socraticMode
                    ? "限时测验进行中，交卷后恢复启发问答..."
                    : "限时测验进行中，交卷后恢复提问..."
                  : attachments.length > 0
                    ? locale === "en"
                      ? "Add a question or send attached images/documents directly..."
                      : socraticMode
                        ? "补充你想问的地方，或直接点击发送让助教结合图片/文档引导..."
                        : "补充你想问的内容，或直接发送让助手结合图片/文档解答..."
                    : socraticMode
                      ? "写下你的解题思路、粘贴/拖入题目截图或文档，或点击下方语音口述..."
                      : locale === "en"
                        ? "Ask assistant, type / for templates..."
                        : "向助教提问，输入 / 调用模板..."
              }
              aria-label={socraticMode ? "向苏格拉底助教输入想法" : "向全局个人助手提问"}
              onPaste={(e) => {
                const pastedFiles = extractImageFilesFromDataTransfer(e.clipboardData);
                if (pastedFiles.length === 0) return;
                e.preventDefault();
                if (isExamLocked) {
                  toast.warning(
                    locale === "en"
                      ? "Pasting images or documents is disabled during a timed exam."
                      : "限时测验进行中，暂不可粘贴图片或文档。",
                  );
                  return;
                }
                void handleIncomingFiles(pastedFiles);
              }}
            />
          </PromptInputBody>
          <PromptInputFooter className="flex-nowrap items-center justify-between gap-2 pt-1.5">
            <PromptInputTools className="min-w-0 flex-1 flex-wrap gap-1">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={isExamLocked}
                title={
                  locale === "en"
                    ? "Attach up to 4 images (PNG/JPEG/WebP) or up to 3 documents (PDF/DOCX/TXT/MD/CSV)"
                    : "上传图片（最多 4 张）或教学文档（PDF/DOCX/TXT/MD/CSV，最多 3 份）"
                }
                className="min-h-9 h-9 gap-1 px-2 text-xs text-ink-muted hover:text-ink"
                data-testid="assistant-upload-image-btn"
                onClick={() => fileInputRef.current?.click()}
              >
                <ImagePlus className="size-3.5 text-ink-you" />
                <span>{locale === "en" ? "Attach" : "传图/文档"}</span>
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={isExamLocked}
                className="min-h-9 h-9 gap-1 px-2 text-xs text-ink-muted hover:text-ink"
                data-testid="assistant-camera-image-btn"
                onClick={() => cameraInputRef.current?.click()}
              >
                <Camera className="size-3.5 text-ink-you" />
                <span>{locale === "en" ? "Camera" : "拍照"}</span>
              </Button>
              <Button
                type="button"
                variant={speech.isListening || speech.isLoadingModel ? "secondary" : "ghost"}
                size="sm"
                disabled={isExamLocked || !speech.isSupported}
                title={
                  speech.unsupportedMessage ??
                  (locale === "en" ? "Voice dictation (TinyASR / Browser)" : "点击语音口述提问（本地 TinyASR / 浏览器语音）")
                }
                aria-label={
                  speech.isListening
                    ? locale === "en"
                      ? "Stop voice input"
                      : "停止语音输入"
                    : speech.isLoadingModel
                      ? locale === "en"
                        ? "Cancel voice model loading"
                        : "取消语音模型加载"
                      : locale === "en"
                        ? "Voice input"
                        : "语音提问"
                }
                aria-pressed={speech.isListening || speech.isLoadingModel}
                className="min-h-9 h-9 gap-1 px-2 text-xs text-ink-muted hover:text-ink"
                data-testid="assistant-voice-input-btn"
                onClick={speech.toggle}
              >
                {speech.isLoadingModel ? (
                  <>
                    <Loader2 className="size-3.5 animate-spin text-ink-you motion-reduce:animate-none" />
                    <span className="tabular-nums text-ink">
                      {speech.status === "requesting_mic"
                        ? locale === "en"
                          ? "Mic..."
                          : "申请权限"
                        : `${Math.max(0, Math.min(100, Math.round(speech.loadProgress?.percent ?? 0)))}%`}
                    </span>
                  </>
                ) : speech.isListening ? (
                  <>
                    {/* motion-allow: pulse */}
                    <MicOff className="size-3.5 animate-pulse text-red motion-reduce:animate-none" />
                    <span className="text-red">{locale === "en" ? "Stop" : "停止"}</span>
                  </>
                ) : (
                  <>
                    <Mic className="size-3.5 text-ink-you" />
                    <span>
                      {speech.isSupported
                        ? locale === "en"
                          ? "Voice"
                          : "语音"
                        : locale === "en"
                          ? "No Voice"
                          : "暂不支持语音"}
                    </span>
                  </>
                )}
              </Button>
              {socraticMode ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={isExamLocked || status === "streaming"}
                  className="min-h-9 h-9 gap-1 px-2 text-xs"
                  data-testid="assistant-socratic-hint-btn"
                  onClick={() =>
                    onRequestSocraticHint?.(draftRef.current, imageAttachmentsRef.current)
                  }
                >
                  <Lightbulb className="size-3.5 text-marker" />
                  <span>给我一步小提示</span>
                </Button>
              ) : (
                <>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={isExamLocked}
                    className="min-h-9 h-9 gap-1 px-2 text-xs text-ink-muted hover:text-ink"
                    data-testid="assistant-mention-trigger-btn"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={handleInsertMentionTrigger}
                  >
                    <AtSign className="size-3.5" />
                    <span>{locale === "en" ? "Mention" : "引用"}</span>
                  </Button>
                  {onOpenInstructionsManager ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="min-h-9 h-9 gap-1 px-2 text-xs text-ink-muted hover:text-ink"
                      data-testid="assistant-manage-instructions-btn"
                      onClick={onOpenInstructionsManager}
                    >
                      <SlidersHorizontal className="size-3.5" />
                      <span>{locale === "en" ? "Instructions" : "指令与模板"}</span>
                    </Button>
                  ) : null}
                </>
              )}
            </PromptInputTools>
            {status === "streaming" && !socraticMode ? (
              <div
                className="flex shrink-0 flex-wrap items-center justify-end gap-1.5"
                data-testid="assistant-streaming-actions"
              >
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="min-h-9 h-9 gap-1 px-2.5 text-xs"
                  data-testid="assistant-steer-btn"
                  disabled={
                    isExamLocked ||
                    isSandbox ||
                    isSteering ||
                    !draft.trim()
                  }
                  title={
                    locale === "en"
                      ? "Inject steering constraint at next reasoning step without stopping"
                      : "在不中断当前任务的前提下，于下一个推理步骤注入补充纠偏"
                  }
                  onClick={() => {
                    const trimmed = draftRef.current.trim();
                    if (!trimmed) return;
                    speech.stop();
                    void onSteerActiveRun?.(trimmed);
                  }}
                >
                  {isSteering ? (
                    <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" />
                  ) : (
                    <Compass className="size-3.5 text-ink-you" />
                  )}
                  <span>{locale === "en" ? "Steer" : "补充纠偏"}</span>
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="min-h-9 h-9 gap-1 px-2.5 text-xs"
                  data-testid="assistant-enqueue-btn"
                  disabled={
                    isExamLocked ||
                    isSandbox ||
                    isParsingAttachments ||
                    queuedFollowUps.length >= MAX_ASSISTANT_QUEUE_ITEMS ||
                    (!draft.trim() && attachments.length === 0)
                  }
                  title={
                    locale === "en"
                      ? "Queue follow-up to run automatically after current reply finishes"
                      : "加入会话追问队列，待当前回复结束后自动衔接执行"
                  }
                  onClick={() => {
                    if (isParsingAttachments) return;
                    speech.stop();
                    const currentImages = imageAttachmentsRef.current;
                    const currentDocs = documentAttachmentsRef.current;
                    void onEnqueueFollowUp?.(
                      draftRef.current,
                      currentImages.length > 0 ? currentImages : undefined,
                      currentDocs.length > 0 ? currentDocs : undefined,
                    );
                  }}
                >
                  <ListPlus className="size-3.5 text-ink-you" />
                  <span>{locale === "en" ? "Queue" : "加入队列"}</span>
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="min-h-9 h-9 gap-1 border-red/35 px-2.5 text-xs text-red hover:bg-red/10 hover:text-red"
                  data-testid="assistant-stop-streaming-btn"
                  aria-label={locale === "en" ? "Stop generating" : "停止生成"}
                  onClick={onStop}
                >
                  <Square className="size-3 fill-current" />
                  <span>{locale === "en" ? "Stop" : "停止生成"}</span>
                </Button>
              </div>
            ) : (
              <PromptInputSubmit disabled={isExamLocked} className="shrink-0" />
            )}
          </PromptInputFooter>
        </PromptInput>
        <p
          data-testid="assistant-composer-hint"
          className="mt-1.5 hidden text-center text-xs text-ink-muted sm:block"
        >
          {locale === "en"
            ? role === "student"
              ? "Cross-page · @ Mention · / Templates"
              : "Cross-page · @ Mention · / Templates · ⌘J"
            : role === "student"
              ? "跨页助手 · @ 引用 · / 模板"
              : "跨页连续会话 · @ 引用 · / 模板 · ⌘J"}
        </p>
        </div>
      </div>
    );
});

export interface AssistantTurnItemProps {
  turn: ChatTurn;
  isLatestAssistant: boolean;
  isStreaming: boolean;
  isBusy?: boolean;
  precedingUserPrompt: string;
  precedingUserAttachments?: ChatImageAttachmentPayload[];
  isHighlightedRun: boolean;
  isExamLocked: boolean;
  role: WorkspaceRole;
  locale?: Locale;
  invokingActionId?: string | null;
  cardActionStates?: CardActionStatesMap;
  latestRunCitations?: readonly AgentCitationItem[];
  latestTraceSteps?: readonly AgentRunStepItem[];
  latestResultCards?: readonly AgentResultCard[];
  latestAgentContext?: AgentContextPayload | null;
  onSelectSource: (source: AgentSourcePillItem) => void;
  onCopyReply: (content: string) => void;
  onEditAndResend: (promptText: string) => void;
  onRegenerate?: (
    turn: ChatTurn,
    promptText: string,
    attachments?: ChatImageAttachmentPayload[],
  ) => void;
  onSaveAsTemplate?: (content: string) => void;
  onPreviewImage?: (img: { dataUrl: string; name?: string }) => void;
  onPreviewDocument?: (doc: AssistantDocumentPreviewItem) => void;
  onFollowUp?: (prompt: string) => void;
  onCardAction?: (
    card: AgentResultCard,
    action: AgentResultCardAction,
    resolvedCardId?: string,
  ) => void;
}

export const AssistantTurnItem = memo(function AssistantTurnItem({
  turn,
  isLatestAssistant,
  isStreaming,
  isBusy = false,
  precedingUserPrompt,
  precedingUserAttachments,
  isHighlightedRun,
  isExamLocked,
  role,
  locale = "zh-CN",
  invokingActionId = null,
  cardActionStates,
  latestRunCitations,
  latestTraceSteps,
  latestResultCards,
  latestAgentContext,
  onSelectSource,
  onCopyReply,
  onEditAndResend,
  onRegenerate,
  onSaveAsTemplate,
  onPreviewImage,
  onPreviewDocument,
  onFollowUp,
  onCardAction,
}: AssistantTurnItemProps) {
  const parsedUserPrompt = useMemo(
    () =>
      turn.role === "user"
        ? parsePromptWithDocumentBlocks(turn.content)
        : { displayContent: turn.content, documents: [] },
    [turn.content, turn.role],
  );
  const turnDocuments = useMemo<AssistantDocumentPreviewItem[]>(() => {
    if (turn.role !== "user") return [];
    if (turn.documents && turn.documents.length > 0) {
      return turn.documents.map((doc) => ({
        name: doc.name,
        kind: doc.kind,
        sizeLabel: formatAttachmentSize(doc.sizeBytes),
        charCount: doc.charCount,
        originalCharCount: doc.originalCharCount,
        truncated: doc.truncated,
        pageCount: doc.pageCount,
        encoding: doc.encoding,
        extractedText: doc.extractedText,
      }));
    }
    return parsedUserPrompt.documents.map((doc) => ({
      name: doc.name,
      kind: doc.kind,
      sizeLabel: doc.sizeLabel,
      charCount: doc.charCount,
      truncated: doc.truncated,
      extractedText: doc.extractedText,
    }));
  }, [parsedUserPrompt.documents, turn.documents, turn.role]);
  const renderedUserContent =
    turn.role === "user" ? parsedUserPrompt.displayContent : turn.content;
  const hasReplyContent = Boolean(turn.content.trim());
  const isRetryableTurn =
    turn.role === "assistant" &&
    Boolean(turn.runId) &&
    isRetryableAgentRunStatus(turn.runStatus);
  const canRegenerate =
    Boolean(onRegenerate) &&
    (Boolean(precedingUserPrompt.trim()) ||
      Boolean(precedingUserAttachments && precedingUserAttachments.length > 0) ||
      isRetryableTurn);
  const showReplyActions =
    turn.role === "assistant" && !isStreaming && (hasReplyContent || isRetryableTurn);

  const effectiveSteps =
    turn.executionSteps && turn.executionSteps.length > 0
      ? turn.executionSteps
      : isLatestAssistant && latestTraceSteps && latestTraceSteps.length > 0
        ? latestTraceSteps
        : undefined;

  const effectiveCards =
    turn.resultCards && turn.resultCards.length > 0
      ? turn.resultCards
      : isLatestAssistant && latestResultCards && latestResultCards.length > 0
        ? latestResultCards
        : undefined;

  const turnSources = useMemo(
    () =>
      turn.role === "assistant"
        ? extractRunSources({
            citations:
              turn.citations && turn.citations.length > 0
                ? turn.citations
                : isLatestAssistant
                  ? latestRunCitations
                  : undefined,
            steps: effectiveSteps,
            resultCards: effectiveCards,
            agentContext: isLatestAssistant ? (latestAgentContext ?? null) : null,
            role,
          })
        : [],
    [
      effectiveCards,
      effectiveSteps,
      isLatestAssistant,
      latestAgentContext,
      latestRunCitations,
      role,
      turn.citations,
      turn.role,
    ],
  );

  return (
    <MessageScrollerItem
      data-turn-run-id={turn.runId ?? undefined}
      className={
        isHighlightedRun
          ? "rounded-sm ring-2 ring-marker/70 ring-offset-2 ring-offset-paper"
          : undefined
      }
    >
      {turn.role === "assistant" && effectiveSteps && effectiveSteps.length > 0 ? (
        <div className="mb-2" data-testid="assistant-turn-execution-trace">
          <AgentExecutionTrace steps={effectiveSteps} isRunning={isStreaming} />
        </div>
      ) : null}
      <BubbleGroup>
        <Bubble
          align={turn.role === "user" ? "end" : "start"}
          variant={turn.role === "user" ? "secondary" : "tinted"}
          shape={turn.role === "user" ? "cloud" : "note"}
        >
          <BubbleContent>
            {turn.role === "user" && turn.attachments && turn.attachments.length > 0 ? (
              <div
                className="mb-2 flex flex-wrap gap-2"
                data-testid={`assistant-turn-attachments-${turn.id}`}
              >
                {turn.attachments.map((att, attIdx) => (
                  <button
                    key={`${turn.id}-att-${attIdx}`}
                    type="button"
                    data-testid="assistant-message-image-thumb"
                    aria-label={
                      locale === "en"
                        ? `Preview image: ${att.name || "attachment"}`
                        : `查看大图：${att.name || "题目图片"}`
                    }
                    onClick={() =>
                      onPreviewImage?.({
                        dataUrl: att.dataUrl,
                        name: att.name || (locale === "en" ? "Image attachment" : "题目图片"),
                      })
                    }
                    className="group overflow-hidden rounded-sm border border-line-soft bg-paper p-1 text-left transition-[border-color,transform] hover:border-ink-you active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pencil-mark focus-visible:ring-offset-1"
                  >
                    <img
                      src={att.dataUrl}
                      alt={att.name || (locale === "en" ? "Image attachment" : "题目图片")}
                      className="max-h-36 max-w-[200px] rounded-sm object-contain"
                    />
                    <span className="mt-1 flex items-center justify-between gap-1 text-xs text-ink-muted">
                      <span className="max-w-[150px] truncate">
                        {att.name || (locale === "en" ? "Image" : "题目图片")}
                      </span>
                      <ZoomIn className="size-3 shrink-0 text-ink-you" />
                    </span>
                  </button>
                ))}
              </div>
            ) : null}
            {turn.role === "user" && turnDocuments.length > 0 ? (
              <div
                className="mb-2 flex flex-wrap gap-2"
                data-testid={`assistant-turn-documents-${turn.id}`}
              >
                {turnDocuments.map((doc, docIdx) => {
                  const DocIcon = doc.kind === "csv" ? FileSpreadsheet : FileText;
                  const kindLabel = formatDocumentKindLabel(doc.kind);
                  return (
                    <button
                      key={`${turn.id}-doc-${docIdx}`}
                      type="button"
                      data-testid="assistant-message-doc-card"
                      aria-label={
                        locale === "en"
                          ? `View extracted text of ${doc.name}`
                          : `查看文档摘要：${doc.name}`
                      }
                      onClick={() => onPreviewDocument?.(doc)}
                      className="inline-flex max-w-full items-center gap-2 rounded-sm border border-line-soft bg-paper px-2.5 py-1.5 text-left text-xs text-ink transition-[border-color,transform] hover:border-ink-you active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pencil-mark focus-visible:ring-offset-1"
                    >
                      <DocIcon className="size-4 shrink-0 text-ink-you" />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="max-w-[160px] truncate font-medium text-ink">
                            {doc.name}
                          </span>
                          <Badge variant="outline" className="h-5 px-1.5 text-xs font-medium">
                            {kindLabel}
                          </Badge>
                        </div>
                        <p className="text-xs tabular-nums text-ink-muted">
                          {doc.sizeLabel ? `${doc.sizeLabel} · ` : ""}
                          {locale === "en"
                            ? `${doc.charCount.toLocaleString()} chars`
                            : `${doc.charCount.toLocaleString()} 字`}
                          {doc.truncated
                            ? locale === "en"
                              ? " · trimmed"
                              : " · 已裁剪"
                            : ""}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            ) : null}
            {turn.role === "assistant" && turn.content.trim().length > 0 ? (
              <RichMarkdownMath content={turn.content} isStreaming={isStreaming} />
            ) : (
              <div className="whitespace-pre-wrap">
                {renderedUserContent || "正在结合当前活页上下文思考..."}
              </div>
            )}
            {turn.role === "assistant" && turnSources.length > 0 ? (
              <AgentSourcesBar sources={turnSources} onSelectSource={onSelectSource} />
            ) : null}
            {turn.role === "assistant" &&
            turn.resultCards &&
            turn.resultCards.length > 0 ? (
              <div
                className="mt-2.5"
                data-testid={
                  isLatestAssistant
                    ? "assistant-turn-result-cards"
                    : "assistant-turn-history-cards"
                }
              >
                <ErrorBoundary
                  scope="assistant-turn-genui-cards"
                  variant="section"
                  title="结构化卡片加载失败"
                  description="卡片模块加载异常，请点击重试。"
                  resetKeys={[turn.runId ?? turn.id, turn.resultCards.length]}
                >
                  <Suspense fallback={<AssistantCardsLoadingFallback />}>
                    <LazyAgentGenUICards
                      cards={turn.resultCards}
                      cardScopePrefix={turn.runId ?? turn.id}
                      invokingActionId={invokingActionId}
                      cardActionStates={cardActionStates}
                      role={role}
                      onFollowUp={onFollowUp}
                      onCardAction={onCardAction}
                    />
                  </Suspense>
                </ErrorBoundary>
              </div>
            ) : turn.role === "assistant" &&
              isLatestAssistant &&
              latestResultCards &&
              latestResultCards.length > 0 ? (
              <div
                className="mt-2.5"
                data-testid="assistant-turn-result-cards"
              >
                <ErrorBoundary
                  scope="assistant-latest-genui-cards"
                  variant="section"
                  title="结构化卡片加载失败"
                  description="卡片模块加载异常，请点击重试。"
                  resetKeys={[turn.runId ?? turn.id, latestResultCards.length]}
                >
                  <Suspense fallback={<AssistantCardsLoadingFallback />}>
                    <LazyAgentGenUICards
                      cards={latestResultCards}
                      cardScopePrefix={turn.runId ?? turn.id}
                      invokingActionId={invokingActionId}
                      cardActionStates={cardActionStates}
                      role={role}
                      onFollowUp={onFollowUp}
                      onCardAction={onCardAction}
                    />
                  </Suspense>
                </ErrorBoundary>
              </div>
            ) : null}
            {showReplyActions ? (
              <div
                className="mt-2 flex flex-wrap items-center gap-1 border-t border-line-soft/70 pt-1.5"
                data-testid="assistant-reply-actions"
              >
                {hasReplyContent ? (
                  <>
                    <ReadAloudButton
                      text={turn.content}
                      locale={locale}
                      size="xs"
                      testId={`assistant-read-aloud-${turn.id}`}
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="min-h-9 gap-1 px-2 text-xs text-ink-muted hover:text-ink sm:min-h-0 sm:h-6 sm:px-1.5"
                      data-testid="assistant-copy-reply-btn"
                      onClick={() => void onCopyReply(turn.content)}
                    >
                      <Copy className="size-3" />
                      <span>复制回复</span>
                    </Button>
                    {onSaveAsTemplate ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="min-h-9 gap-1 px-2 text-xs text-ink-muted hover:text-ink sm:min-h-0 sm:h-6 sm:px-1.5"
                        data-testid="assistant-save-as-template-btn"
                        onClick={() => onSaveAsTemplate(precedingUserPrompt || turn.content)}
                      >
                        <BookmarkPlus className="size-3" />
                        <span>存为 / 模板</span>
                      </Button>
                    ) : null}
                  </>
                ) : null}
                {canRegenerate ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="min-h-9 gap-1 px-2 text-xs text-ink-muted hover:text-ink sm:min-h-0 sm:h-6 sm:px-1.5"
                    data-testid="assistant-regenerate-btn"
                    disabled={isExamLocked || isStreaming || isBusy}
                    onClick={() =>
                      onRegenerate?.(turn, precedingUserPrompt, precedingUserAttachments)
                    }
                  >
                    <RefreshCw className="size-3" />
                    <span>重新生成</span>
                  </Button>
                ) : null}
                {precedingUserPrompt ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="min-h-9 gap-1 px-2 text-xs text-ink-muted hover:text-ink sm:min-h-0 sm:h-6 sm:px-1.5"
                    data-testid="assistant-edit-resend-btn"
                    disabled={isExamLocked}
                    onClick={() => onEditAndResend(precedingUserPrompt)}
                  >
                    <Pencil className="size-3" />
                    <span>编辑并重发</span>
                  </Button>
                ) : null}
              </div>
            ) : null}
          </BubbleContent>
        </Bubble>
      </BubbleGroup>
    </MessageScrollerItem>
  );
});

export interface SocraticMessageItemProps {
  message: TutorMessageItem;
  isStreaming: boolean;
  isSaved: boolean;
  onPreviewImage: (img: { dataUrl: string; name?: string }) => void;
  onFollowUp: (prompt: string) => void;
  onSaveNote: (msg: TutorMessageItem) => void | Promise<void>;
}

export const SocraticMessageItem = memo(function SocraticMessageItem({
  message: msg,
  isStreaming,
  isSaved,
  onPreviewImage,
  onFollowUp,
  onSaveNote,
}: SocraticMessageItemProps) {
  const cleanedAssistantText =
    msg.role === "assistant"
      ? stripStreamingSubjectToolDirective(msg.content)
      : msg.content;

  return (
    <MessageScrollerItem>
      <BubbleGroup>
        <Bubble
          align={msg.role === "user" ? "end" : "start"}
          variant={msg.role === "user" ? "secondary" : "tinted"}
          shape={msg.role === "user" ? "cloud" : "note"}
        >
          <BubbleContent className="space-y-2 text-sm leading-relaxed">
            {msg.role === "user" && msg.attachments && msg.attachments.length > 0 ? (
              <div
                className="flex flex-wrap gap-2"
                data-testid={`tutor-message-attachments-${msg.id}`}
              >
                {msg.attachments.map((att, attIdx) => (
                  <button
                    key={`${msg.id}-att-${attIdx}`}
                    type="button"
                    data-testid="tutor-message-image-thumb"
                    aria-label={`查看大图：${att.name || "题目图片"}`}
                    onClick={() =>
                      onPreviewImage({
                        dataUrl: att.dataUrl,
                        name: att.name || "题目图片",
                      })
                    }
                    className="group relative overflow-hidden rounded-sm border border-line-soft bg-paper p-1 text-left transition-[border-color,transform] hover:border-ink-you active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pencil-mark focus-visible:ring-offset-1"
                  >
                    <img
                      src={att.dataUrl}
                      alt={att.name || "题目图片"}
                      className="max-h-36 max-w-[200px] rounded-sm object-contain"
                    />
                    <span className="mt-1 flex items-center justify-between gap-1 text-xs text-ink-muted">
                      <span className="max-w-[150px] truncate">
                        {att.name || "题目图片"}
                      </span>
                      <ZoomIn className="size-3 shrink-0 text-ink-you" />
                    </span>
                  </button>
                ))}
              </div>
            ) : null}
            {msg.role === "assistant" && cleanedAssistantText.trim().length > 0 ? (
              <RichMarkdownMath content={cleanedAssistantText} isStreaming={isStreaming} />
            ) : (
              <p className="whitespace-pre-wrap">
                {msg.content || "正在整理启发问题，请稍候..."}
              </p>
            )}
            {msg.role === "assistant" && msg.resultCards && msg.resultCards.length > 0 ? (
              <div className="pt-1" data-testid="student-tutor-genui-cards">
                <ErrorBoundary
                  scope="student-tutor-genui-cards"
                  variant="section"
                  title="结构化卡片加载失败"
                  description="卡片模块加载异常，请点击重试。"
                  resetKeys={[msg.id, msg.resultCards.length]}
                >
                  <Suspense fallback={<AssistantCardsLoadingFallback />}>
                    <LazyAgentGenUICards
                      cards={msg.resultCards}
                      role="student"
                      onFollowUp={onFollowUp}
                    />
                  </Suspense>
                </ErrorBoundary>
              </div>
            ) : null}
            {msg.role === "assistant" && cleanedAssistantText.trim().length > 0 ? (
              <div className="flex flex-wrap items-center justify-end gap-1 pt-1">
                {!isStreaming ? (
                  <ReadAloudButton
                    text={cleanedAssistantText}
                    locale="zh-CN"
                    size="xs"
                    testId={`tutor-read-aloud-${msg.id}`}
                  />
                ) : null}
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  data-testid={`tutor-save-note-${msg.id}`}
                  className="h-7 px-2 text-xs"
                  onClick={() => void onSaveNote(msg)}
                >
                  {isSaved ? (
                    <>
                      <BookmarkCheck className="size-3.5 text-green" />
                      <span>已收藏笔记</span>
                    </>
                  ) : (
                    <>
                      <BookmarkPlus className="size-3.5" />
                      <span>一键收藏启发笔记</span>
                    </>
                  )}
                </Button>
              </div>
            ) : null}
          </BubbleContent>
        </Bubble>
      </BubbleGroup>
    </MessageScrollerItem>
  );
});

function AssistantStreamAutoScroll({
  pendingActionCount,
  hasError,
}: {
  pendingActionCount: number;
  hasError: boolean;
}) {
  const { scrollToEnd } = useMessageScroller();
  const prevPendingRef = useRef(pendingActionCount);
  const prevErrorRef = useRef(hasError);

  useEffect(() => {
    const newActionArrived = pendingActionCount > prevPendingRef.current;
    const newErrorArrived = hasError && !prevErrorRef.current;
    prevPendingRef.current = pendingActionCount;
    prevErrorRef.current = hasError;
    if (newActionArrived || newErrorArrived) {
      scrollToEnd({ behavior: getScrollBehavior() });
    }
  }, [hasError, pendingActionCount, scrollToEnd]);

  return null;
}

export function GlobalPersonalAssistant({
  open,
  onClose,
  role,
  userRole,
  sectionLabel,
  activeTab,
  contextSummary,
  classId = null,
  classNameLabel,
  studentId = null,
  studentName = null,
  entities,
  userId = null,
  locale = "zh-CN",
  quickPrompts: customQuickPrompts,
  prioritySlashIntents,
  isExamLocked = false,
  usePersistentAgent = true,
  initialMode = "general",
  initialWorkspaceExpanded: _initialWorkspaceExpanded = true,
  pendingPrompt = null,
  onConsumePendingPrompt,
  initialResultCards = [],
  initialPendingActions = [],
  initialTraceSteps = [],
  initialErrorState = null,
  initialCitations = [],
  onCardAction,
  onSelectSource,
  onActionUpdated,
}: GlobalPersonalAssistantProps) {
  const isSandbox = useIsSandbox();
  const {
    runningCount,
    pendingActionCount,
    unreadCompletionCount,
    pendingFocusTarget,
    pendingSocraticLaunch,
    setWorkspaceExpanded: setContextWorkspaceExpanded,
    consumePendingFocusTarget,
    consumePendingSocraticLaunch,
    clearUnreadCompletions,
    reportLocalRunState,
  } = useGlobalAssistant();
  const canUseStaffHub = role === "teacher" || userRole === "admin";
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [assistantMode, setAssistantMode] = useState<StudentAssistantMode>(
    role === "student" ? initialMode : "general",
  );
  const [historyScope, setHistoryScope] = useState<StudentAssistantMode>(
    role === "student" ? initialMode : "general",
  );
  const isSocraticMode = role === "student" && assistantMode === "socratic";
  const [lastPrompt, setLastPrompt] = useState("");
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [status, setStatus] = useState<"ready" | "submitted" | "streaming" | "error">(
    initialErrorState ? "error" : "ready",
  );
  const [errorState, setErrorState] = useState<InlineAIErrorState | null>(initialErrorState);
  const [expansionSubmitting, setExpansionSubmitting] = useState(false);
  const [expansionSubmittedMsg, setExpansionSubmittedMsg] = useState<string | null>(null);
  const [notifyingParent, setNotifyingParent] = useState(false);
  const [sessionId, setSessionId] = useState<string | undefined>(undefined);
  const [sessionTitle, setSessionTitle] = useState<string | null>(null);
  const [traceSteps, setTraceSteps] = useState<AgentRunStepItem[]>(initialTraceSteps);
  const [resultCards, setResultCards] = useState<AgentResultCard[]>(initialResultCards);
  const [runCitations, setRunCitations] = useState<AgentCitationItem[]>(initialCitations);
  const [pendingActions, setPendingActions] =
    useState<AgentPendingActionItem[]>(initialPendingActions);
  const [invokingActionId, setInvokingActionId] = useState<string | null>(null);
  const [cardActionStates, setCardActionStates] = useState<CardActionStatesMap>({});
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historySessions, setHistorySessions] = useState<AgentSessionItem[]>([]);
  const [historySearchQuery, setHistorySearchQuery] = useState("");
  const [renamingSessionId, setRenamingSessionId] = useState<string | null>(null);
  const [renamingTitleDraft, setRenamingTitleDraft] = useState("");
  const [renamingSubmitting, setRenamingSubmitting] = useState(false);
  const [archivingSessionId, setArchivingSessionId] = useState<string | null>(null);
  const [exportingSessionId, setExportingSessionId] = useState<string | null>(null);
  const [retryableRunId, setRetryableRunId] = useState<string | null>(null);
  const [highlightedRunId, setHighlightedRunId] = useState<string | null>(null);
  const [highlightedActionId, setHighlightedActionId] = useState<string | null>(null);
  const historySearchAbortRef = useRef<AbortController | null>(null);
  const prevHistoryOpenRef = useRef(false);
  const { customTemplates, recordUse: recordPromptTemplateUse } = usePromptRegistry({
    role,
    userRole,
    isSandbox,
    isExamLocked,
    enabled: open,
  });
  const [manualEntities, setManualEntities] = useState<AgentFocusedEntity[]>([]);
  const [isMobileViewport, setIsMobileViewport] = useState(false);
  const [previewImage, setPreviewImage] = useState<{ dataUrl: string; name?: string } | null>(null);
  const [lastPreviewImage, setLastPreviewImage] = useState<{
    dataUrl: string;
    name?: string;
  } | null>(null);
  useEffect(() => {
    if (previewImage) {
      setLastPreviewImage(previewImage);
    }
  }, [previewImage]);
  const activePreviewImage = previewImage ?? lastPreviewImage;
  const [previewDocument, setPreviewDocument] = useState<AssistantDocumentPreviewItem | null>(null);
  const [lastPreviewDocument, setLastPreviewDocument] =
    useState<AssistantDocumentPreviewItem | null>(null);
  useEffect(() => {
    if (previewDocument) {
      setLastPreviewDocument(previewDocument);
    }
  }, [previewDocument]);
  const activePreviewDocument = previewDocument ?? lastPreviewDocument;
  const lastAttachmentsRef = useRef<ChatImageAttachment[]>([]);
  const lastDocumentsRef = useRef<ChatDocumentAttachment[]>([]);
  const manualEntitiesRef = useRef<AgentFocusedEntity[]>(manualEntities);
  manualEntitiesRef.current = manualEntities;

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(max-width: 1023px)");
    const update = () => setIsMobileViewport(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  const abortRef = useRef<AbortController | null>(null);
  const composerRef = useRef<AssistantComposerHandle | null>(null);

  const handleRestoreSocraticDraft = useCallback(
    (restoredDraft: string, restoredAttachments: ChatImageAttachment[]) => {
      composerRef.current?.setDraft(restoredDraft);
      if (restoredAttachments.length > 0) {
        composerRef.current?.setAttachments?.(restoredAttachments);
      }
    },
    [],
  );

  const handleClearSocraticComposer = useCallback(() => {
    composerRef.current?.setDraft("");
    composerRef.current?.clearAttachments?.();
  }, []);

  const socratic = useStudentSocraticTutor({
    enabled: role === "student" && open && (assistantMode === "socratic" || historyOpen),
    activeTab,
    sectionLabel,
    examLocked: isExamLocked,
    onRestoreDraft: handleRestoreSocraticDraft,
    onClearComposer: handleClearSocraticComposer,
  });

  const {
    applyLaunchContext: applySocraticLaunchContext,
    handleSaveInspirationNote: handleSocraticSaveNote,
    handleSend: handleSocraticSend,
    handleStop: handleSocraticStop,
    loadSessions: loadSocraticSessions,
  } = socratic;

  const handleSocraticSendRef = useRef(handleSocraticSend);
  handleSocraticSendRef.current = handleSocraticSend;
  const handleSocraticFollowUp = useCallback((prompt: string) => {
    void handleSocraticSendRef.current(prompt, false);
  }, []);

  const effectiveExamLocked = isExamLocked || (isSocraticMode && socratic.effectiveExamLocked);
  const activeStatus = isSocraticMode ? socratic.status : status;

  useEffect(() => {
    if (role !== "student" && assistantMode !== "general") {
      setAssistantMode("general");
    }
  }, [assistantMode, role]);
  const desktopAsideRef = useRef<HTMLElement | null>(null);
  const workspaceTriggerFocusRef = useRef<HTMLElement | null>(null);
  const wasWorkspaceExpandedRef = useRef<boolean>(false);
  const generalModeTabRef = useRef<HTMLButtonElement | null>(null);
  const socraticModeTabRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    const activeDesktopModal = open && !isMobileViewport;
    setContextWorkspaceExpanded(activeDesktopModal);
  }, [isMobileViewport, open, setContextWorkspaceExpanded]);

  useEffect(() => {
    return () => {
      setContextWorkspaceExpanded(false);
    };
  }, [setContextWorkspaceExpanded]);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const wasDesktopOpenRef = useRef<boolean>(false);
  const turnsRef = useRef<ChatTurn[]>(turns);
  turnsRef.current = turns;
  const deltaBatcherRef = useRef<KeyedDeltaBatcher | null>(null);
  const getDeltaBatcher = useCallback((): KeyedDeltaBatcher => {
    if (!deltaBatcherRef.current) {
      deltaBatcherRef.current = createKeyedDeltaBatcher((deltasByKey) => {
        setTurns((prev) => {
          let changed = false;
          const next = prev.map((item) => {
            const chunk = deltasByKey[item.id];
            if (!chunk) return item;
            changed = true;
            return { ...item, content: item.content + chunk };
          });
          return changed ? next : prev;
        });
      });
    }
    return deltaBatcherRef.current;
  }, []);
  const activeRunIdRef = useRef<string | null>(null);
  const pausedRunIdOnCloseRef = useRef<string | null>(null);
  const activeLastSeqRef = useRef<number>(0);
  const activeAssistantIdRef = useRef<string | null>(null);
  const activeSessionIdRef = useRef<string | undefined>(sessionId);
  const statusRef = useRef(status);
  statusRef.current = status;
  const [queuedFollowUps, setQueuedFollowUps] = useState<AssistantQueuedFollowUp[]>([]);
  const queuedFollowUpsRef = useRef<AssistantQueuedFollowUp[]>(queuedFollowUps);
  queuedFollowUpsRef.current = queuedFollowUps;
  const [isSteering, setIsSteering] = useState(false);
  const handleSendRef = useRef<
    (
      rawText: string,
      attachedImages?: ChatImageAttachment[],
      attachedDocuments?: ChatDocumentAttachment[],
      options?: { forceInterrupt?: boolean; attachRun?: AgentRunItem },
    ) => Promise<void>
  >(async () => {});
  const sessionGenerationRef = useRef<number>(0);
  const sessionLoadSeqRef = useRef<number>(0);
  const sessionLoadAbortRef = useRef<AbortController | null>(null);
  const drawerResumeAbortRef = useRef<AbortController | null>(null);
  const seenSteerIdsRef = useRef<Set<string>>(new Set());
  const lastQueueErrorKeyRef = useRef<string | null>(null);
  const queuePollTimerRef = useRef<number | null>(null);
  const prevOpenRef = useRef<boolean>(open);
  const prevStudentIdRef = useRef<string | null>(studentId);
  const prevScopeIdentityRef = useRef<string>(`${userId ?? "anon"}::${role}`);

  const updateActiveSessionId = useCallback((nextSessionId: string | undefined) => {
    activeSessionIdRef.current = nextSessionId;
    setSessionId(nextSessionId);
  }, []);

  useEffect(() => {
    return () => {
      sessionLoadAbortRef.current?.abort();
      sessionLoadAbortRef.current = null;
      drawerResumeAbortRef.current?.abort();
      drawerResumeAbortRef.current = null;
      if (queuePollTimerRef.current !== null && typeof window !== "undefined") {
        window.clearTimeout(queuePollTimerRef.current);
        queuePollTimerRef.current = null;
      }
    };
  }, []);

  const quickPromptItems = useMemo(
    () =>
      selectSidebarQuickPrompts({
        role,
        userRole,
        customTemplates,
        contextQuickPrompts: customQuickPrompts,
      }),
    [customQuickPrompts, customTemplates, role, userRole],
  );

  const cancelActiveBackendRun = useCallback(() => {
    const runId = activeRunIdRef.current;
    if (!runId) return;
    activeRunIdRef.current = null;
    void cancelAgentRunApi(runId).catch(() => {
      // 容忍任务已进入终态或网络瞬断，不阻塞本地停止交互
    });
  }, []);

  const handleStop = useCallback(() => {
    const stoppedRunId = activeRunIdRef.current;
    const stoppedAssistantId = activeAssistantIdRef.current;
    deltaBatcherRef.current?.cancel();
    abortRef.current?.abort();
    abortRef.current = null;
    cancelActiveBackendRun();
    if (stoppedRunId) {
      setRetryableRunId(stoppedRunId);
      setTurns((prev) =>
        prev.map((item) =>
          item.role === "assistant" &&
          (item.id === stoppedAssistantId || item.runId === stoppedRunId)
            ? { ...item, runStatus: "cancelled" }
            : item,
        ),
      );
    }
    setStatus("ready");
  }, [cancelActiveBackendRun]);

  const resetActiveSessionState = useCallback(() => {
    sessionGenerationRef.current += 1;
    sessionLoadSeqRef.current += 1;
    sessionLoadAbortRef.current?.abort();
    sessionLoadAbortRef.current = null;
    drawerResumeAbortRef.current?.abort();
    drawerResumeAbortRef.current = null;
    pausedRunIdOnCloseRef.current = null;
    requestStopReadAloud();
    handleStop();
    activeSessionIdRef.current = undefined;
    setSessionId(undefined);
    setSessionTitle(null);
    activeLastSeqRef.current = 0;
    activeAssistantIdRef.current = null;
    setRetryableRunId(null);
    setTurns([]);
    setTraceSteps([]);
    setResultCards([]);
    setRunCitations([]);
    setPendingActions([]);
    setErrorState(null);
    setManualEntities([]);
    setQueuedFollowUps([]);
    queuedFollowUpsRef.current = [];
    setIsSteering(false);
    lastAttachmentsRef.current = [];
    composerRef.current?.clearAttachments?.();
    composerRef.current?.resetMentionState?.();
    setLastPrompt("");
    setInvokingActionId(null);
    setCardActionStates({});
    setHighlightedRunId(null);
    setHighlightedActionId(null);
    setStatus("ready");
  }, [handleStop]);

  // 监听 studentId / userId / role 变更：立即中止活跃 SSE 流并原子重置所有会话与交互状态，杜绝跨作用域串扰
  useEffect(() => {
    const nextScopeIdentity = `${userId ?? "anon"}::${role}`;
    if (prevStudentIdRef.current !== studentId || prevScopeIdentityRef.current !== nextScopeIdentity) {
      prevStudentIdRef.current = studentId;
      prevScopeIdentityRef.current = nextScopeIdentity;
      historySearchAbortRef.current?.abort();
      historySearchAbortRef.current = null;
      resetActiveSessionState();
      composerRef.current?.setDraft("");
      setHistoryOpen(false);
      setHistorySessions([]);
      setHistorySearchQuery("");
      setRenamingSessionId(null);
      setRenamingTitleDraft("");
    }
  }, [studentId, userId, role, resetActiveSessionState]);

  // 同步本地运行态与待审批数到 GlobalAssistantContext，供抽屉关闭后触发低频状态同步与徽标展示
  useEffect(() => {
    const activePendingCount = pendingActions.filter((a) => a.status === "pending").length;
    const activeRunId = activeRunIdRef.current ?? pausedRunIdOnCloseRef.current;
    reportLocalRunState({
      runningCount: status === "streaming" || Boolean(pausedRunIdOnCloseRef.current) ? 1 : 0,
      pendingActionCount: activePendingCount,
      activeRunId: status === "streaming" || Boolean(pausedRunIdOnCloseRef.current) ? activeRunId : null,
      activeSessionId: sessionId ?? null,
    });
  }, [pendingActions, reportLocalRunState, sessionId, status]);

  // 组件卸载时中止可能仍在进行的 SSE 流、停止朗读、取消未提交帧缓冲并在持久化模式下触发后端取消
  useEffect(() => {
    return () => {
      requestStopReadAloud();
      deltaBatcherRef.current?.cancel();
      historySearchAbortRef.current?.abort();
      historySearchAbortRef.current = null;
      abortRef.current?.abort();
      abortRef.current = null;
      const runId = activeRunIdRef.current;
      activeRunIdRef.current = null;
      if (runId) {
        void cancelAgentRunApi(runId).catch(() => {});
      }
    };
  }, []);

  const openByokRecovery = useCallback(() => {
    onClose();
    openAISettingsModal("personal");
  }, [onClose]);

  const openAutomationHubCenter = useCallback(
    (section?: "instructions" | "automation" | "parent-companion" | "student-rhythm", prefill?: string) => {
      setMoreMenuOpen(false);
      onClose();
      const targetSection =
        section ??
        (canUseStaffHub
          ? "instructions"
          : role === "parent"
            ? "parent-companion"
            : "student-rhythm");
      openAIAutomationHub({
        section: targetSection,
        prefillTemplateContent: prefill,
        studentId,
        isExamLocked,
      });
    },
    [canUseStaffHub, isExamLocked, onClose, role, studentId],
  );

  const openInstructionsManager = useCallback(() => {
    if (canUseStaffHub) {
      openAutomationHubCenter("instructions");
    } else {
      onClose();
      openAISettingsModal("personal");
    }
  }, [canUseStaffHub, onClose, openAutomationHubCenter]);

  const handleSaveMessageAsTemplate = useCallback(
    (content: string) => {
      if (!canUseStaffHub) return;
      const trimmed = content.trim();
      if (!trimmed) return;
      openAutomationHubCenter("instructions", trimmed);
    },
    [canUseStaffHub, openAutomationHubCenter],
  );

  const handleRequestQuotaExpansion = useCallback(async () => {
    if (isSandbox) {
      setExpansionSubmittedMsg("只读沙盒模式暂不支持提交学校扩容申请。");
      return;
    }
    setExpansionSubmitting(true);
    try {
      const res = await submitQuotaExpansionRequest({
        reason: `在「${sectionLabel}」使用 AI 助教时触达当日配额上限，申请临时扩容。`,
      });
      setExpansionSubmittedMsg(
        res.deduplicated
          ? "您今日已提交扩容申请，学校管理员正在处理中；您可先继续离线浏览作业与教材。"
          : "已通知学校管理员，您可先继续离线浏览作业与教材。",
      );
    } catch (err) {
      setExpansionSubmittedMsg(
        err instanceof Error ? err.message : "提交扩容申请失败，请稍后重试。",
      );
    } finally {
      setExpansionSubmitting(false);
    }
  }, [isSandbox, sectionLabel]);

  const handleOpenFamilyPackDialog = useCallback(() => {
    if (role !== "parent") return;
    onClose();
    requestOpenFamilyAIPackDialog({ studentId });
  }, [onClose, role, studentId]);

  const handleNotifyParentForFamilyPack = useCallback(async () => {
    if (role !== "student") return;
    if (isSandbox) {
      setExpansionSubmittedMsg("只读沙盒模式暂不支持向家长发送通知。");
      return;
    }
    setNotifyingParent(true);
    try {
      const res = await notifyParentForFamilyPack(
        `我在「${sectionLabel}」学习时今日学校 AI 额度已用完，希望家长帮忙评估并开通家庭 AI 加量包。`,
      );
      setExpansionSubmittedMsg(
        res.message ||
          (res.notifiedCount > 0
            ? "已向绑定家长发送家庭 AI 加量包开通提醒。"
            : "暂未查到绑定家长账号，请联系老师协助绑定。"),
      );
    } catch (err) {
      setExpansionSubmittedMsg(
        err instanceof Error ? err.message : "发送家长提醒失败，请稍后重试。",
      );
    } finally {
      setNotifyingParent(false);
    }
  }, [isSandbox, role, sectionLabel]);

  const handleAttachManualEntity = useCallback(
    (entity: AgentFocusedEntity) => {
      const normalized = markEntityManuallyAttached(entity);
      const key = getEntityKey(normalized);
      const current = manualEntitiesRef.current;
      const alreadyExists = current.some((ent) => getEntityKey(ent) === key);
      if (!alreadyExists && current.length >= MAX_MANUAL_ATTACHED_ENTITIES) {
        toast.info(
          locale === "en"
            ? `Up to ${MAX_MANUAL_ATTACHED_ENTITIES} referenced entities per conversation. Remove one before adding another.`
            : `单次对话最多挂载 ${MAX_MANUAL_ATTACHED_ENTITIES} 个引用实体，请先移除部分实体后再添加。`,
        );
        return;
      }
      setManualEntities((prev) => mergeUniqueAgentEntities(prev, normalized));
    },
    [locale],
  );

  const handleRemoveManualEntity = useCallback((entityKey: string) => {
    setManualEntities((prev) => prev.filter((ent) => getEntityKey(ent) !== entityKey));
  }, []);

  const buildAgentContextPayload = useCallback((): AgentContextPayload => {
    const mergedEntities = mergeContextEntities(entities, manualEntities);
    return {
      role,
      activeTab: activeTab?.trim() || sectionLabel,
      tabLabel: sectionLabel,
      ...(classId ? { classId } : {}),
      ...(classNameLabel ? { className: classNameLabel } : {}),
      ...(studentId ? { studentId } : {}),
      ...(studentName ? { studentName } : {}),
      ...(mergedEntities.length > 0 ? { entities: mergedEntities } : {}),
      ...(contextSummary ? { summary: contextSummary } : {}),
    };
  }, [
    activeTab,
    classId,
    classNameLabel,
    contextSummary,
    entities,
    manualEntities,
    role,
    sectionLabel,
    studentId,
    studentName,
  ]);

  const syncLocalQueueFromServer = useCallback((serverItems: AgentSessionQueueItem[]) => {
    setQueuedFollowUps((prev) => {
      const byBackendId = new Map<string, AssistantQueuedFollowUp>();
      for (const item of prev) {
        if (item.backendItemId) {
          byBackendId.set(item.backendItemId, item);
        }
      }
      return serverItems.map((srv) => {
        const existing = byBackendId.get(srv.id);
        if (existing) {
          return {
            ...existing,
            message: srv.message,
            createdAt: srv.createdAt || existing.createdAt,
          };
        }
        const images: ChatImageAttachment[] = (srv.attachments ?? []).map((att, idx) => ({
          id: `${srv.id}_img_${idx}`,
          name: att.name || `image-${idx + 1}.png`,
          mimeType: att.mimeType || "image/png",
          sizeBytes: att.dataUrl.length,
          dataUrl: att.dataUrl,
        }));
        return {
          id: srv.id,
          backendItemId: srv.id,
          message: srv.message,
          images,
          documents: [],
          createdAt: srv.createdAt || new Date().toISOString(),
        };
      });
    });
  }, []);

  const upsertSteeredTraceStep = useCallback(
    (assistantId: string, runId: string, runSteered: AgentRunSteeredEvent) => {
      const steerKey = runSteered.steerId ? `${runSteered.runId || runId}:${runSteered.steerId}` : "";
      if (steerKey && seenSteerIdsRef.current.has(steerKey)) {
        return;
      }
      if (steerKey) {
        seenSteerIdsRef.current.add(steerKey);
      }
      const steerStep: AgentRunStepItem = {
        id: `steer_${runSteered.steerId}`,
        runId: runSteered.runId || runId,
        seq: 0,
        stepType: "status_change",
        title:
          locale === "en"
            ? "Mid-run steering injected"
            : "已注入中途纠偏",
        payload: {
          kind: "run.steered",
          steerId: runSteered.steerId,
          message: runSteered.message,
          step: runSteered.step,
          injectedAt: runSteered.injectedAt,
        },
        createdAt: runSteered.injectedAt || new Date().toISOString(),
      };
      const mergeStep = (list: AgentRunStepItem[]): AgentRunStepItem[] => {
        if (
          list.some(
            (s) =>
              s.id === steerStep.id ||
              (s.payload?.kind === "run.steered" &&
                s.payload?.steerId === runSteered.steerId),
          )
        ) {
          return list;
        }
        return [...list, steerStep];
      };
      setTraceSteps((prev) => mergeStep(prev));
      setTurns((prev) =>
        prev.map((item) =>
          item.id === assistantId
            ? { ...item, executionSteps: mergeStep(item.executionSteps ?? []) }
            : item,
        ),
      );
    },
    [locale],
  );

  const handleEnqueueFollowUp = useCallback(
    async (
      rawText: string,
      attachedImages?: ChatImageAttachment[],
      attachedDocuments?: ChatDocumentAttachment[],
    ) => {
      const activeAttachments = attachedImages ?? [];
      const activeDocuments = attachedDocuments ?? [];
      const rawTrimmed = rawText.trim();
      if (!rawTrimmed && activeAttachments.length === 0 && activeDocuments.length === 0) return;

      if (isExamLocked) {
        toast.warning(
          locale === "en"
            ? "AI Assistant is locked during a timed exam."
            : EXAM_LOCK_ERROR_MESSAGES["zh-CN"],
        );
        return;
      }
      if (isSandbox) {
        toast.info(
          locale === "en"
            ? "Follow-up queue is unavailable in read-only sandbox mode."
            : "只读体验模式下暂不支持追问排队。",
        );
        return;
      }
      if (queuedFollowUpsRef.current.length >= MAX_ASSISTANT_QUEUE_ITEMS) {
        toast.warning(
          locale === "en"
            ? `Queue limit reached (${MAX_ASSISTANT_QUEUE_ITEMS} items).`
            : `当前会话待发追问队列已达上限（最多 ${MAX_ASSISTANT_QUEUE_ITEMS} 条）。`,
        );
        return;
      }

      const prompt =
        rawTrimmed ||
        (activeAttachments.length > 0
          ? getDefaultImagePrompt("agent", locale)
          : getDefaultDocumentPrompt("agent", locale));
      const requestMessage = buildPromptWithDocumentAttachments(prompt, activeDocuments);
      const localId = `q_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const queuedItem: AssistantQueuedFollowUp = {
        id: localId,
        message: prompt,
        images: activeAttachments,
        documents: activeDocuments,
        createdAt: new Date().toISOString(),
      };

      setQueuedFollowUps((prev) => {
        if (prev.length >= MAX_ASSISTANT_QUEUE_ITEMS) return prev;
        return [...prev, queuedItem];
      });
      composerRef.current?.setDraft("");
      composerRef.current?.clearAttachments?.();

      const currentSessionId = activeSessionIdRef.current;
      if (usePersistentAgent && currentSessionId) {
        try {
          const multimodalFields = buildMultimodalRequestFields(activeAttachments);
          const agentContext = buildAgentContextPayload();
          const savedAISettings = loadClientAISettings(userId);
          const providerConfig = getActiveProviderRequestConfig(savedAISettings);
          const byokKey = providerConfig.apiKey?.trim() || "";
          const byokPayload = byokKey
            ? {
                provider: providerConfig.provider,
                model: providerConfig.model,
                apiKey: byokKey,
                baseUrl: providerConfig.baseUrl,
              }
            : {};
          const res = await enqueueAgentSessionMessageApi(currentSessionId, {
            studentId,
            message: requestMessage,
            locale,
            allowFallback: true,
            agentContext,
            ...byokPayload,
            ...multimodalFields,
          });
          setQueuedFollowUps((prev) =>
            prev.map((item) =>
              item.id === localId ? { ...item, backendItemId: res.item.id } : item,
            ),
          );
        } catch (err) {
          const extracted = extractInlineAIErrorState(err);
          const kind = classifyInlineAIError(extracted);
          if (kind === "exam-locked" || extracted.code === "SESSION_QUEUE_FULL") {
            setQueuedFollowUps((prev) => prev.filter((item) => item.id !== localId));
            toast.warning(extracted.message || "加入追问队列失败，请稍后重试。");
          }
        }
      }
    },
    [
      buildAgentContextPayload,
      isExamLocked,
      isSandbox,
      locale,
      studentId,
      usePersistentAgent,
      userId,
    ],
  );

  const handleEditQueuedFollowUp = useCallback(
    async (itemId: string, nextMessage: string) => {
      const trimmed = nextMessage.trim();
      if (!trimmed) return;
      const target = queuedFollowUpsRef.current.find((item) => item.id === itemId);
      setQueuedFollowUps((prev) =>
        prev.map((item) => (item.id === itemId ? { ...item, message: trimmed } : item)),
      );
      const currentSessionId = activeSessionIdRef.current;
      if (usePersistentAgent && currentSessionId && target?.backendItemId) {
        const requestMessage = buildPromptWithDocumentAttachments(trimmed, target.documents);
        await updateAgentSessionQueueItemApi(currentSessionId, target.backendItemId, {
          message: requestMessage,
        }).catch(() => {});
      }
    },
    [usePersistentAgent],
  );

  const handleRemoveQueuedFollowUp = useCallback(
    async (itemId: string) => {
      const target = queuedFollowUpsRef.current.find((item) => item.id === itemId);
      setQueuedFollowUps((prev) => prev.filter((item) => item.id !== itemId));
      const currentSessionId = activeSessionIdRef.current;
      if (usePersistentAgent && currentSessionId && target?.backendItemId) {
        await deleteAgentSessionQueueItemApi(currentSessionId, target.backendItemId).catch(() => {});
      }
    },
    [usePersistentAgent],
  );

  const handleClearQueuedFollowUps = useCallback(async () => {
    setQueuedFollowUps([]);
    const currentSessionId = activeSessionIdRef.current;
    if (usePersistentAgent && currentSessionId) {
      await clearAgentSessionQueueApi(currentSessionId).catch(() => {});
    }
  }, [usePersistentAgent]);

  const handleSendQueuedFollowUpNow = useCallback(
    async (itemId: string) => {
      const target = queuedFollowUpsRef.current.find((item) => item.id === itemId);
      if (!target) return;
      setQueuedFollowUps((prev) => prev.filter((item) => item.id !== itemId));
      const currentSessionId = activeSessionIdRef.current;
      if (usePersistentAgent && currentSessionId && target.backendItemId) {
        await deleteAgentSessionQueueItemApi(currentSessionId, target.backendItemId).catch(() => {});
      }
      await handleSendRef.current(target.message, target.images, target.documents, {
        forceInterrupt: statusRef.current === "streaming",
      });
    },
    [usePersistentAgent],
  );

  const handleSteerActiveRun = useCallback(
    async (rawText: string) => {
      const trimmed = rawText.trim();
      if (!trimmed) return;
      if (isExamLocked) {
        toast.warning(
          locale === "en"
            ? "AI Assistant is locked during a timed exam."
            : EXAM_LOCK_ERROR_MESSAGES["zh-CN"],
        );
        return;
      }
      if (isSandbox) {
        toast.info(
          locale === "en"
            ? "Mid-run steering is unavailable in read-only sandbox mode."
            : "只读体验模式下暂不支持运行中纠偏。",
        );
        return;
      }
      const runId = activeRunIdRef.current;
      if (!usePersistentAgent || !runId) {
        await handleEnqueueFollowUp(trimmed);
        return;
      }
      setIsSteering(true);
      try {
        const res = await steerAgentRunApi(runId, { message: trimmed });
        if (res.status === "terminal") {
          composerRef.current?.setDraft("");
          toast.info(
            locale === "en"
              ? "Previous run already finished; starting a new follow-up."
              : "当前任务已结束，已自动转为新一轮追问。",
          );
          await handleSendRef.current(trimmed, undefined, undefined, { forceInterrupt: false });
          return;
        }
        composerRef.current?.setDraft("");
        toast.success(
          locale === "en"
            ? "Steering constraint queued for next reasoning step."
            : "已发送中途纠偏，将在下一个推理步骤自动生效。",
        );
      } catch (err) {
        const extracted = extractInlineAIErrorState(err);
        toast.warning(
          extracted.message ||
            (locale === "en" ? "Failed to steer active run." : "中途纠偏发送失败，请稍后重试。"),
        );
      } finally {
        setIsSteering(false);
      }
    },
    [handleEnqueueFollowUp, isExamLocked, isSandbox, locale, usePersistentAgent],
  );

  const drainNextQueuedFollowUp = useCallback(
    async (expectedSessionGeneration: number, retryAttempt = 0) => {
      if (sessionGenerationRef.current !== expectedSessionGeneration) return;
      if (queuePollTimerRef.current !== null && typeof window !== "undefined") {
        window.clearTimeout(queuePollTimerRef.current);
        queuePollTimerRef.current = null;
      }

      const currentSessionId = activeSessionIdRef.current;
      if (usePersistentAgent && currentSessionId) {
        // 持久化会话模式下，服务端是追问队列自动派发的单一权威方：
        // 前端仅拉取队列状态认领服务端派发的 DispatchedRun 或透出错误，严禁并发调用 createAgentRunApi。
        try {
          const queueState = await listAgentSessionQueueApi(currentSessionId);
          if (sessionGenerationRef.current !== expectedSessionGeneration) return;

          const matchedLocalHead = queueState.dispatchedRun?.itemId
            ? queuedFollowUpsRef.current.find(
                (item) =>
                  item.backendItemId === queueState.dispatchedRun?.itemId ||
                  item.id === queueState.dispatchedRun?.itemId,
              )
            : undefined;
          syncLocalQueueFromServer(queueState.items ?? []);

          if (queueState.lastDispatchError) {
            const errKey = `${queueState.lastDispatchError.itemId}:${queueState.lastDispatchError.occurredAt}`;
            if (lastQueueErrorKeyRef.current !== errKey) {
              lastQueueErrorKeyRef.current = errKey;
              toast.warning(queueState.lastDispatchError.message);
            }
          }

          if (queueState.dispatchedRun?.run?.id) {
            const dispatchedRun = queueState.dispatchedRun.run;
            if (activeRunIdRef.current !== dispatchedRun.id) {
              const message =
                matchedLocalHead?.message || dispatchedRun.inputMessage || "";
              await handleSendRef.current(
                message,
                matchedLocalHead?.images,
                matchedLocalHead?.documents,
                {
                  forceInterrupt: false,
                  attachRun: dispatchedRun,
                },
              );
            }
            return;
          }

          if (
            (queueState.items?.length ?? 0) > 0 &&
            retryAttempt < 2 &&
            statusRef.current !== "streaming" &&
            typeof window !== "undefined"
          ) {
            const delayMs = retryAttempt === 0 ? 300 : 700;
            queuePollTimerRef.current = window.setTimeout(() => {
              queuePollTimerRef.current = null;
              void drainNextQueuedFollowUp(expectedSessionGeneration, retryAttempt + 1);
            }, delayMs);
          }
        } catch {
          // 队列状态拉取失败时静默保留队列，避免与服务端后台派发冲突产生 409 误降级
        }
        return;
      }

      const head = queuedFollowUpsRef.current[0];
      if (!head) return;
      setQueuedFollowUps((prev) => prev.filter((item) => item.id !== head.id));
      if (sessionGenerationRef.current !== expectedSessionGeneration) return;
      await handleSendRef.current(head.message, head.images, head.documents, {
        forceInterrupt: false,
      });
    },
    [syncLocalQueueFromServer, usePersistentAgent],
  );

  const handleSend = useCallback(
    async (
      rawText: string,
      attachedImages?: ChatImageAttachment[],
      attachedDocuments?: ChatDocumentAttachment[],
      options?: { forceInterrupt?: boolean; attachRun?: AgentRunItem },
    ) => {
      const activeAttachments = attachedImages ?? [];
      const activeDocuments = attachedDocuments ?? [];
      const rawTrimmed = rawText.trim();
      if (!rawTrimmed && activeAttachments.length === 0 && activeDocuments.length === 0) return;

      const prompt =
        rawTrimmed ||
        (activeAttachments.length > 0
          ? getDefaultImagePrompt("agent", locale)
          : getDefaultDocumentPrompt("agent", locale));
      const requestMessage = buildPromptWithDocumentAttachments(prompt, activeDocuments);

      if (isExamLocked) {
        setErrorState({
          code: EXAM_IN_PROGRESS_AI_LOCKED_CODE,
          message: EXAM_LOCK_ERROR_MESSAGES["zh-CN"],
          status: 403,
        });
        setStatus("error");
        return;
      }

      if (isSandbox) {
        setErrorState({
          code: "SANDBOX_READ_ONLY",
          message:
            "当前处于 30 秒只读体验模式，AI 实时生成已暂停；登录正式账号即可开启完整实时对话与辅助功能。",
        });
        setStatus("error");
        return;
      }

      const forceInterrupt = options?.forceInterrupt === true;
      if (statusRef.current === "streaming" && !forceInterrupt && !options?.attachRun) {
        await handleEnqueueFollowUp(rawText, attachedImages, attachedDocuments);
        return;
      }

      requestStopReadAloud();
      if (forceInterrupt) {
        deltaBatcherRef.current?.cancel();
        abortRef.current?.abort();
        cancelActiveBackendRun();
      }
      const controller = new AbortController();
      abortRef.current = controller;
      const sendSessionGeneration = sessionGenerationRef.current;

      const multimodalFields = buildMultimodalRequestFields(activeAttachments);
      const optimisticAttachments =
        activeAttachments.length > 0 ? toAttachmentPayloads(activeAttachments) : undefined;

      const nowIso = new Date().toISOString();
      const userTurn: ChatTurn = {
        id: `u-${Date.now()}`,
        role: "user",
        content: prompt,
        attachments: optimisticAttachments,
        documents: activeDocuments.length > 0 ? activeDocuments : undefined,
        createdAt: nowIso,
      };
      const assistantId = `a-${Date.now() + 1}`;
      activeAssistantIdRef.current = assistantId;
      activeRunIdRef.current = null;
      pausedRunIdOnCloseRef.current = null;
      activeLastSeqRef.current = 0;

      const historyForApi = [
        ...turnsRef.current.slice(-6).map((t) => ({ role: t.role, content: t.content })),
        { role: "user" as const, content: requestMessage },
      ];

      setLastPrompt(prompt);
      lastAttachmentsRef.current = activeAttachments;
      lastDocumentsRef.current = activeDocuments;
      setRetryableRunId(null);
      setTraceSteps([]);
      setResultCards([]);
      setRunCitations([]);
      setPendingActions([]);
      setTurns((prev) => [
        ...prev,
        userTurn,
        {
          id: assistantId,
          role: "assistant",
          content: "",
          inputMessage: prompt,
          createdAt: nowIso,
          executionSteps: [],
          resultCards: [],
        },
      ]);
      composerRef.current?.setDraft("");
      composerRef.current?.clearAttachments?.();
      setErrorState(null);
      setStatus("streaming");

      const agentContext = buildAgentContextPayload();
      const savedAISettings = loadClientAISettings(userId);
      const providerConfig = getActiveProviderRequestConfig(savedAISettings);
      const byokKey = providerConfig.apiKey?.trim() || "";
      const byokPayload = byokKey
        ? {
            provider: providerConfig.provider,
            model: providerConfig.model,
            apiKey: byokKey,
            baseUrl: providerConfig.baseUrl,
          }
        : {};

      const applyRunSnapshotOrSync = (
        run: {
          status: string;
          resultCards?: AgentResultCard[];
          citations?: AgentCitationItem[];
          finalOutput?: string;
          errorCode?: string | null;
          errorMessage?: string | null;
          lastSeq?: number;
        },
        nextPending?: AgentPendingActionItem[],
        lastSeq?: number,
      ): boolean => {
        if (typeof lastSeq === "number") {
          activeLastSeqRef.current = Math.max(activeLastSeqRef.current, lastSeq);
        } else if (typeof run.lastSeq === "number") {
          activeLastSeqRef.current = Math.max(activeLastSeqRef.current, run.lastSeq);
        }
        let produced = false;
        if (run.resultCards && run.resultCards.length > 0) {
          const persistedCards = run.resultCards;
          setResultCards((prev) => reconcilePersistedResultCards(prev, persistedCards, run.status));
          setTurns((prev) =>
            prev.map((item) =>
              item.id === assistantId
                ? {
                    ...item,
                    resultCards: reconcilePersistedResultCards(
                      item.resultCards ?? [],
                      persistedCards,
                      run.status,
                    ),
                  }
                : item,
            ),
          );
          produced = true;
        }
        if (run.citations && run.citations.length > 0) {
          const nextCitations = run.citations;
          setRunCitations(nextCitations);
          setTurns((prev) =>
            prev.map((item) =>
              item.id === assistantId ? { ...item, citations: nextCitations } : item,
            ),
          );
          produced = true;
        }
        if (nextPending && nextPending.length > 0) {
          setPendingActions(nextPending);
          produced = true;
        }
        if (run.finalOutput) {
          produced = true;
          setTurns((prev) =>
            prev.map((item) =>
              item.id === assistantId ? { ...item, content: run.finalOutput ?? item.content } : item,
            ),
          );
        }
        setTurns((prev) =>
          prev.map((item) =>
            item.id === assistantId
              ? { ...item, runStatus: run.status as AgentRunItem["status"] }
              : item,
          ),
        );
        if (run.status === "failed" || run.status === "timed_out") {
          const failedId = activeRunIdRef.current;
          activeRunIdRef.current = null;
          if (failedId) setRetryableRunId(failedId);
          setErrorState({
            code: run.errorCode || (run.status === "timed_out" ? "RUN_TIMED_OUT" : "RUN_FAILED"),
            message:
              run.errorMessage ||
              (run.status === "timed_out"
                ? "AI 助手任务执行超时，已保留部分已生成内容，可点击重试。"
                : "AI 助手任务执行失败，请稍后重试。"),
          });
          setStatus("error");
        } else if (run.status === "cancelled") {
          const cancelledId = activeRunIdRef.current;
          activeRunIdRef.current = null;
          if (cancelledId) setRetryableRunId(cancelledId);
        } else if (run.status === "completed" || run.status === "awaiting_confirmation") {
          activeRunIdRef.current = null;
          setRetryableRunId(null);
        }
        return produced;
      };

      try {
        if (usePersistentAgent) {
          let hasPartialOutput = false;
          let terminalErrorStatus = false;
          let finishedNormally = false;
          try {
            const attachedRun = options?.attachRun;
            let resolvedCreated: {
              session: { id: string; title: string };
              run: { id: string; lastSeq?: number };
              lastSeq?: number;
            };
            if (attachedRun) {
              resolvedCreated = {
                session: {
                  id: attachedRun.sessionId || activeSessionIdRef.current || sessionId || "",
                  title: attachedRun.sessionTitle || sessionTitle || "",
                },
                run: attachedRun,
                lastSeq: 0,
              };
            } else {
              const created = await createAgentRunApi(
                {
                  agentContext,
                  ...byokPayload,
                  sessionId: activeSessionIdRef.current ?? sessionId,
                  studentId,
                  message: requestMessage,
                  locale,
                  allowFallback: true,
                  ...multimodalFields,
                },
                controller.signal,
              );
              if (
                controller.signal.aborted ||
                sessionGenerationRef.current !== sendSessionGeneration
              ) {
                return;
              }
              resolvedCreated = created;
            }
            if (
              controller.signal.aborted ||
              sessionGenerationRef.current !== sendSessionGeneration
            ) {
              return;
            }
            if (resolvedCreated.session.id) {
              updateActiveSessionId(resolvedCreated.session.id);
            }
            if (resolvedCreated.session.title) {
              setSessionTitle(resolvedCreated.session.title);
            }
            activeRunIdRef.current = resolvedCreated.run.id;
            activeLastSeqRef.current = resolvedCreated.lastSeq ?? resolvedCreated.run.lastSeq ?? 0;
            setTurns((prev) =>
              prev.map((item) =>
                item.id === assistantId
                  ? { ...item, runId: resolvedCreated.run.id, inputMessage: prompt }
                  : item,
              ),
            );
            reportLocalRunState({
              runningCount: 1,
              activeRunId: resolvedCreated.run.id,
              activeSessionId: resolvedCreated.session.id || activeSessionIdRef.current,
            });

            const batcher = getDeltaBatcher();
            await streamAgentRunEventsApi(resolvedCreated.run.id, activeLastSeqRef.current, {
              signal: controller.signal,
              onSnapshot: ({ run, pendingActions: snapPending, lastSeq }) => {
                if (sessionGenerationRef.current !== sendSessionGeneration) return;
                batcher.flush(assistantId);
                if (applyRunSnapshotOrSync(run, snapPending, lastSeq)) {
                  hasPartialOutput = true;
                }
                if (run.status === "failed" || run.status === "timed_out") {
                  terminalErrorStatus = true;
                }
              },
              onDelta: ({ delta }) => {
                if (sessionGenerationRef.current !== sendSessionGeneration) return;
                if (delta) {
                  hasPartialOutput = true;
                  batcher.push(assistantId, delta);
                }
              },
              onCardPreview: ({ cardPreview }) => {
                if (sessionGenerationRef.current !== sendSessionGeneration) return;
                hasPartialOutput = true;
                setResultCards((prev) => mergeCardPreviewIntoResultCards(prev, cardPreview));
                setTurns((prev) =>
                  prev.map((item) =>
                    item.id === assistantId
                      ? {
                          ...item,
                          resultCards: mergeCardPreviewIntoResultCards(
                            item.resultCards ?? [],
                            cardPreview,
                          ),
                        }
                      : item,
                  ),
                );
              },
              onCitationDelta: ({ citations }) => {
                if (sessionGenerationRef.current !== sendSessionGeneration) return;
                if (citations.length === 0) return;
                hasPartialOutput = true;
                setRunCitations((prev) => mergeAgentCitations(prev, citations));
                setTurns((prev) =>
                  prev.map((item) =>
                    item.id === assistantId
                      ? { ...item, citations: mergeAgentCitations(item.citations ?? [], citations) }
                      : item,
                  ),
                );
              },
              onRunSteered: ({ runSteered }) => {
                if (sessionGenerationRef.current !== sendSessionGeneration) return;
                hasPartialOutput = true;
                upsertSteeredTraceStep(assistantId, resolvedCreated.run.id, runSteered);
              },
              onStep: (step) => {
                if (sessionGenerationRef.current !== sendSessionGeneration) return;
                hasPartialOutput = true;
                if (typeof step.seq === "number") {
                  activeLastSeqRef.current = Math.max(activeLastSeqRef.current, step.seq);
                }
                const mergePersistedStep = (prev: AgentRunStepItem[]): AgentRunStepItem[] => {
                  if (prev.some((s) => s.id === step.id)) return prev;
                  const stepSteerId =
                    step.payload?.kind === "run.steered" && typeof step.payload?.steerId === "string"
                      ? step.payload.steerId
                      : null;
                  if (stepSteerId) {
                    seenSteerIdsRef.current.add(`${step.runId || resolvedCreated.run.id}:${stepSteerId}`);
                    const idx = prev.findIndex(
                      (s) =>
                        s.id === `steer_${stepSteerId}` ||
                        (s.payload?.kind === "run.steered" && s.payload?.steerId === stepSteerId),
                    );
                    if (idx >= 0) {
                      const next = [...prev];
                      next[idx] = step;
                      return next;
                    }
                  }
                  return [...prev, step];
                };
                setTraceSteps((prev) => mergePersistedStep(prev));
                setTurns((prev) =>
                  prev.map((item) => {
                    if (item.id !== assistantId) return item;
                    return { ...item, executionSteps: mergePersistedStep(item.executionSteps ?? []) };
                  }),
                );
                const stepCitations = extractCitationsFromSteps([step]);
                if (stepCitations.length > 0) {
                  setRunCitations((prev) => mergeAgentCitations(prev, stepCitations));
                  setTurns((prev) =>
                    prev.map((item) =>
                      item.id === assistantId
                        ? {
                            ...item,
                            citations: mergeAgentCitations(item.citations ?? [], stepCitations),
                          }
                        : item,
                    ),
                  );
                }
              },
              onSync: ({ run, pendingActions: nextPending, lastSeq }) => {
                if (sessionGenerationRef.current !== sendSessionGeneration) return;
                batcher.flush(assistantId);
                if (applyRunSnapshotOrSync(run, nextPending, lastSeq)) {
                  hasPartialOutput = true;
                }
                if (run.status === "failed" || run.status === "timed_out") {
                  terminalErrorStatus = true;
                }
              },
              onDone: ({ runId: doneRunId, status: doneStatus, lastSeq }) => {
                if (sessionGenerationRef.current !== sendSessionGeneration) return;
                batcher.flush(assistantId);
                if (typeof lastSeq === "number") {
                  activeLastSeqRef.current = Math.max(activeLastSeqRef.current, lastSeq);
                }
                activeRunIdRef.current = null;
                setTurns((prev) =>
                  prev.map((item) =>
                    item.id === assistantId ? { ...item, runStatus: doneStatus } : item,
                  ),
                );
                if (doneStatus === "failed" || doneStatus === "timed_out") {
                  setRetryableRunId(doneRunId || resolvedCreated.run.id);
                  terminalErrorStatus = true;
                  setStatus("error");
                } else if (doneStatus === "cancelled") {
                  setRetryableRunId(doneRunId || resolvedCreated.run.id);
                  if (!terminalErrorStatus) {
                    setStatus("ready");
                  }
                } else if (!terminalErrorStatus) {
                  if (doneStatus === "completed") {
                    finishedNormally = true;
                  }
                  setRetryableRunId(null);
                  setStatus("ready");
                }
              },
            });
            if (sessionGenerationRef.current !== sendSessionGeneration) {
              return;
            }
            batcher.flush(assistantId);
            activeRunIdRef.current = null;
            if (!terminalErrorStatus) {
              setStatus("ready");
              statusRef.current = "ready";
            }
            if (finishedNormally && queuedFollowUpsRef.current.length > 0) {
              void drainNextQueuedFollowUp(sendSessionGeneration);
            }
            return;
          } catch (agentErr) {
            deltaBatcherRef.current?.cancel(assistantId);
            activeRunIdRef.current = null;
            if (agentErr instanceof Error && agentErr.name === "AbortError") {
              setStatus("ready");
              return;
            }
            const extractedAgentErr = extractInlineAIErrorState(agentErr);
            if (isSessionStudentScopeConflictError(extractedAgentErr)) {
              // 作用域冲突（HTTP 409 / SESSION_STUDENT_SCOPE_CONFLICT）：严禁静默降级至无状态聊天
              sessionGenerationRef.current += 1;
              updateActiveSessionId(undefined);
              setCardActionStates({});
              setManualEntities([]);
              composerRef.current?.resetMentionState?.();
              setErrorState({
                code: extractedAgentErr.code || "SESSION_STUDENT_SCOPE_CONFLICT",
                status: extractedAgentErr.status ?? 409,
                requestId: extractedAgentErr.requestId,
                message:
                  extractedAgentErr.message ||
                  "当前查看的孩子与原助手会话不一致，已自动清空旧会话，请点击下方按钮重试当前孩子的提问。",
              });
              setStatus("error");
              setTurns((prev) =>
                prev.filter((item) => item.id !== assistantId || item.content.length > 0),
              );
              return;
            }
            const agentErrorKind = classifyInlineAIError(extractedAgentErr);
            if (agentErrorKind === "exam-locked" || agentErrorKind === "quota-byok") {
              // 考试锁定或配额/BYOK 错误严禁静默降级至无状态接口，直接上抛展示内联恢复卡
              throw agentErr;
            }
            if (shouldBlockPersistentAgentFallback(agentErr, hasPartialOutput)) {
              // 500 服务端内部异常及已产出部分内容的任务严禁静默降级至无状态接口
              throw agentErr;
            }
            // Fall back to lightweight contextual chat SSE if persistent agent run is unavailable
          }
        }

        const fallbackBatcher = getDeltaBatcher();
        await streamContextualAIChat({
          messages: historyForApi,
          role,
          locale,
          studentId: studentId ?? undefined,
          agentContext,
          ...byokPayload,
          signal: controller.signal,
          onToken: (delta) => {
            if (delta) {
              fallbackBatcher.push(assistantId, delta);
            }
          },
          onDone: (fullText) => {
            fallbackBatcher.flush(assistantId);
            if (!fullText.trim()) {
              setTurns((prev) =>
                prev.map((item) =>
                  item.id === assistantId
                    ? { ...item, content: "已完成上下文分析，可继续追问细节。" }
                    : item,
                ),
              );
            }
            setStatus("ready");
            statusRef.current = "ready";
            if (queuedFollowUpsRef.current.length > 0) {
              void drainNextQueuedFollowUp(sendSessionGeneration);
            }
          },
        });
        fallbackBatcher.flush(assistantId);
      } catch (err) {
        deltaBatcherRef.current?.cancel(assistantId);
        if (err instanceof Error && err.name === "AbortError") {
          setStatus("ready");
          return;
        }
        setErrorState(extractInlineAIErrorState(err));
        setStatus("error");
        setTurns((prev) => prev.filter((item) => item.id !== assistantId || item.content.length > 0));
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
      }
    },
    [
      buildAgentContextPayload,
      cancelActiveBackendRun,
      drainNextQueuedFollowUp,
      getDeltaBatcher,
      handleEnqueueFollowUp,
      isExamLocked,
      isSandbox,
      locale,
      reportLocalRunState,
      role,
      sessionId,
      sessionTitle,
      studentId,
      updateActiveSessionId,
      upsertSteeredTraceStep,
      usePersistentAgent,
      userId,
    ],
  );
  handleSendRef.current = handleSend;

  // 响应来自 ⌘K 命令中心或外部事件注入的提示词
  useEffect(() => {
    if (!pendingPrompt || !open) return;
    onConsumePendingPrompt?.(pendingPrompt.id);
    composerRef.current?.setDraft(pendingPrompt.prompt);
    if (pendingPrompt.autoSend) {
      if (isSocraticMode) {
        void handleSocraticSend(pendingPrompt.prompt, false);
      } else {
        void handleSend(pendingPrompt.prompt);
      }
    }
  }, [handleSend, handleSocraticSend, isSocraticMode, onConsumePendingPrompt, open, pendingPrompt]);

  // 响应来自学生端 11 处原位入口或旧路由回退的苏格拉底导学唤起
  useEffect(() => {
    if (!open || !pendingSocraticLaunch) return;
    consumePendingSocraticLaunch(pendingSocraticLaunch.id);
    if (role === "student") {
      setAssistantMode(pendingSocraticLaunch.mode);
      if (pendingSocraticLaunch.mode === "socratic") {
        const launchContext = pendingSocraticLaunch.sessionId
          ? {
              ...pendingSocraticLaunch.tutorContext,
              sessionId: pendingSocraticLaunch.sessionId,
            }
          : pendingSocraticLaunch.tutorContext;
        applySocraticLaunchContext(launchContext);
        if (pendingSocraticLaunch.prompt) {
          composerRef.current?.setDraft(pendingSocraticLaunch.prompt);
          if (pendingSocraticLaunch.autoSend) {
            void handleSocraticSend(pendingSocraticLaunch.prompt, false, [], launchContext);
          }
        }
        return;
      }
    }
    if (pendingSocraticLaunch.prompt) {
      composerRef.current?.setDraft(pendingSocraticLaunch.prompt);
      if (pendingSocraticLaunch.autoSend) {
        void handleSend(pendingSocraticLaunch.prompt);
      }
    }
  }, [
    applySocraticLaunchContext,
    consumePendingSocraticLaunch,
    handleSend,
    handleSocraticSend,
    open,
    pendingSocraticLaunch,
    role,
  ]);

  const resumeRunEventStream = useCallback(
    async (runId: string, afterSeq: number) => {
      deltaBatcherRef.current?.cancel();
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const resumeSessionGeneration = sessionGenerationRef.current;
      activeRunIdRef.current = runId;
      activeLastSeqRef.current = Math.max(activeLastSeqRef.current, afterSeq);

      const resumeAssistantId = activeAssistantIdRef.current ?? `a-resume-${Date.now()}`;
      activeAssistantIdRef.current = resumeAssistantId;
      setTurns((prev) =>
        prev.some((t) => t.id === resumeAssistantId)
          ? prev
          : [...prev, { id: resumeAssistantId, role: "assistant", content: "" }],
      );
      setErrorState(null);
      setStatus("streaming");

      let terminalErrorStatus = false;
      let finishedNormally = false;
      const syncResumedRun = (
        run: {
          status: string;
          resultCards?: AgentResultCard[];
          citations?: AgentCitationItem[];
          finalOutput?: string;
          errorCode?: string | null;
          errorMessage?: string | null;
          lastSeq?: number;
        },
        nextPending?: AgentPendingActionItem[],
        lastSeq?: number,
      ) => {
        if (typeof lastSeq === "number") {
          activeLastSeqRef.current = Math.max(activeLastSeqRef.current, lastSeq);
        } else if (typeof run.lastSeq === "number") {
          activeLastSeqRef.current = Math.max(activeLastSeqRef.current, run.lastSeq);
        }
        if (run.resultCards && run.resultCards.length > 0) {
          const persistedCards = run.resultCards;
          setResultCards((prev) => reconcilePersistedResultCards(prev, persistedCards, run.status));
          setTurns((prev) =>
            prev.map((item) =>
              item.id === resumeAssistantId
                ? {
                    ...item,
                    resultCards: reconcilePersistedResultCards(
                      item.resultCards ?? [],
                      persistedCards,
                      run.status,
                    ),
                  }
                : item,
            ),
          );
        }
        if (run.citations && run.citations.length > 0) {
          const nextCitations = run.citations;
          setRunCitations(nextCitations);
          setTurns((prev) =>
            prev.map((item) =>
              item.id === resumeAssistantId ? { ...item, citations: nextCitations } : item,
            ),
          );
        }
        if (nextPending && nextPending.length > 0) {
          setPendingActions(nextPending);
        }
        if (run.finalOutput) {
          setTurns((prev) =>
            prev.map((item) =>
              item.id === resumeAssistantId
                ? { ...item, content: run.finalOutput ?? item.content }
                : item,
            ),
          );
        }
        setTurns((prev) =>
          prev.map((item) =>
            item.id === resumeAssistantId
              ? { ...item, runStatus: run.status as AgentRunItem["status"] }
              : item,
          ),
        );
        if (run.status === "failed" || run.status === "timed_out") {
          terminalErrorStatus = true;
          activeRunIdRef.current = null;
          setRetryableRunId(runId);
          setErrorState({
            code: run.errorCode || (run.status === "timed_out" ? "RUN_TIMED_OUT" : "RUN_FAILED"),
            message:
              run.errorMessage ||
              (run.status === "timed_out"
                ? "AI 助手续跑超时，请稍后重试。"
                : "AI 助手续跑失败，请稍后重试。"),
          });
          setStatus("error");
        } else if (run.status === "cancelled") {
          activeRunIdRef.current = null;
          setRetryableRunId(runId);
        } else if (run.status === "completed" || run.status === "awaiting_confirmation") {
          activeRunIdRef.current = null;
          setRetryableRunId(null);
        }
      };

      const resumeBatcher = getDeltaBatcher();
      try {
        await streamAgentRunEventsApi(runId, activeLastSeqRef.current, {
          signal: controller.signal,
          onSnapshot: ({ run, pendingActions: snapPending, lastSeq }) => {
            if (sessionGenerationRef.current !== resumeSessionGeneration) return;
            resumeBatcher.flush(resumeAssistantId);
            syncResumedRun(run, snapPending, lastSeq);
          },
          onDelta: ({ delta }) => {
            if (sessionGenerationRef.current !== resumeSessionGeneration) return;
            if (delta) {
              resumeBatcher.push(resumeAssistantId, delta);
            }
          },
          onCardPreview: ({ cardPreview }) => {
            if (sessionGenerationRef.current !== resumeSessionGeneration) return;
            setResultCards((prev) => mergeCardPreviewIntoResultCards(prev, cardPreview));
            setTurns((prev) =>
              prev.map((item) =>
                item.id === resumeAssistantId
                  ? {
                      ...item,
                      resultCards: mergeCardPreviewIntoResultCards(
                        item.resultCards ?? [],
                        cardPreview,
                      ),
                    }
                  : item,
              ),
            );
          },
          onCitationDelta: ({ citations }) => {
            if (sessionGenerationRef.current !== resumeSessionGeneration) return;
            if (citations.length === 0) return;
            setRunCitations((prev) => mergeAgentCitations(prev, citations));
            setTurns((prev) =>
              prev.map((item) =>
                item.id === resumeAssistantId
                  ? { ...item, citations: mergeAgentCitations(item.citations ?? [], citations) }
                  : item,
              ),
            );
          },
          onRunSteered: ({ runSteered }) => {
            if (sessionGenerationRef.current !== resumeSessionGeneration) return;
            upsertSteeredTraceStep(resumeAssistantId, runId, runSteered);
          },
          onStep: (step) => {
            if (sessionGenerationRef.current !== resumeSessionGeneration) return;
            if (typeof step.seq === "number") {
              activeLastSeqRef.current = Math.max(activeLastSeqRef.current, step.seq);
            }
            const mergeResumedStep = (prev: AgentRunStepItem[]): AgentRunStepItem[] => {
              if (prev.some((s) => s.id === step.id)) return prev;
              const stepSteerId =
                step.payload?.kind === "run.steered" && typeof step.payload?.steerId === "string"
                  ? step.payload.steerId
                  : null;
              if (stepSteerId) {
                seenSteerIdsRef.current.add(`${step.runId || runId}:${stepSteerId}`);
                const idx = prev.findIndex(
                  (s) =>
                    s.id === `steer_${stepSteerId}` ||
                    (s.payload?.kind === "run.steered" && s.payload?.steerId === stepSteerId),
                );
                if (idx >= 0) {
                  const next = [...prev];
                  next[idx] = step;
                  return next;
                }
              }
              return [...prev, step];
            };
            setTraceSteps((prev) => mergeResumedStep(prev));
            setTurns((prev) =>
              prev.map((item) => {
                if (item.id !== resumeAssistantId) return item;
                return { ...item, executionSteps: mergeResumedStep(item.executionSteps ?? []) };
              }),
            );
            const stepCitations = extractCitationsFromSteps([step]);
            if (stepCitations.length > 0) {
              setRunCitations((prev) => mergeAgentCitations(prev, stepCitations));
              setTurns((prev) =>
                prev.map((item) =>
                  item.id === resumeAssistantId
                    ? {
                        ...item,
                        citations: mergeAgentCitations(item.citations ?? [], stepCitations),
                      }
                    : item,
                ),
              );
            }
          },
          onSync: ({ run, pendingActions: nextPending, lastSeq }) => {
            if (sessionGenerationRef.current !== resumeSessionGeneration) return;
            resumeBatcher.flush(resumeAssistantId);
            syncResumedRun(run, nextPending, lastSeq);
          },
          onDone: ({ runId: doneRunId, status: doneStatus, lastSeq }) => {
            if (sessionGenerationRef.current !== resumeSessionGeneration) return;
            resumeBatcher.flush(resumeAssistantId);
            if (typeof lastSeq === "number") {
              activeLastSeqRef.current = Math.max(activeLastSeqRef.current, lastSeq);
            }
            activeRunIdRef.current = null;
            setTurns((prev) =>
              prev.map((item) =>
                item.id === resumeAssistantId ? { ...item, runStatus: doneStatus } : item,
              ),
            );
            if (doneStatus === "failed" || doneStatus === "timed_out") {
              setRetryableRunId(doneRunId || runId);
              terminalErrorStatus = true;
              setStatus("error");
            } else if (doneStatus === "cancelled") {
              setRetryableRunId(doneRunId || runId);
              if (!terminalErrorStatus) {
                setStatus("ready");
              }
            } else if (!terminalErrorStatus) {
              if (doneStatus === "completed") {
                finishedNormally = true;
              }
              setRetryableRunId(null);
              setStatus("ready");
            }
          },
        });
        if (sessionGenerationRef.current !== resumeSessionGeneration) {
          return;
        }
        resumeBatcher.flush(resumeAssistantId);
        activeRunIdRef.current = null;
        if (!terminalErrorStatus) {
          setStatus("ready");
          statusRef.current = "ready";
        }
        if (finishedNormally && queuedFollowUpsRef.current.length > 0) {
          void drainNextQueuedFollowUp(resumeSessionGeneration);
        }
      } catch (err) {
        resumeBatcher.cancel(resumeAssistantId);
        activeRunIdRef.current = null;
        if (sessionGenerationRef.current !== resumeSessionGeneration) {
          return;
        }
        if (err instanceof Error && err.name === "AbortError") {
          setStatus("ready");
          return;
        }
        setErrorState(extractInlineAIErrorState(err));
        setStatus("error");
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
      }
    },
    [drainNextQueuedFollowUp, getDeltaBatcher, upsertSteeredTraceStep],
  );

  const loadSessionById = useCallback(
    async (
      targetSessionId: string,
      focus?: { runId?: string; actionId?: string },
    ) => {
      if (isSandbox) return;
      const requestSeq = sessionLoadSeqRef.current + 1;
      sessionLoadSeqRef.current = requestSeq;
      const targetGeneration = sessionGenerationRef.current + 1;
      sessionGenerationRef.current = targetGeneration;

      sessionLoadAbortRef.current?.abort();
      const loadController = new AbortController();
      sessionLoadAbortRef.current = loadController;
      drawerResumeAbortRef.current?.abort();
      drawerResumeAbortRef.current = null;

      requestStopReadAloud();
      deltaBatcherRef.current?.cancel();
      abortRef.current?.abort();
      abortRef.current = null;
      pausedRunIdOnCloseRef.current = null;
      if (queuePollTimerRef.current !== null && typeof window !== "undefined") {
        window.clearTimeout(queuePollTimerRef.current);
        queuePollTimerRef.current = null;
      }
      setQueuedFollowUps([]);
      queuedFollowUpsRef.current = [];
      seenSteerIdsRef.current.clear();
      lastQueueErrorKeyRef.current = null;

      try {
        const detail = await fetchAgentSessionDetailApi(targetSessionId, loadController.signal);
        if (
          loadController.signal.aborted ||
          sessionLoadSeqRef.current !== requestSeq ||
          sessionGenerationRef.current !== targetGeneration
        ) {
          return;
        }
        updateActiveSessionId(detail.session.id);
        setSessionTitle(detail.session.title || null);

        const orderedRuns = [...(detail.runs ?? [])].sort((a, b) => {
          const ta = Date.parse(a.createdAt || "") || 0;
          const tb = Date.parse(b.createdAt || "") || 0;
          return ta - tb;
        });

        const stepsByRunId = new Map<string, AgentRunStepItem[]>();
        for (const step of detail.steps ?? []) {
          const rId = step.runId;
          if (!rId) continue;
          const list = stepsByRunId.get(rId);
          if (list) {
            list.push(step);
          } else {
            stepsByRunId.set(rId, [step]);
          }
        }

        const nextTurns: ChatTurn[] = [];
        for (const run of orderedRuns) {
          if (run.inputMessage || (run.attachments && run.attachments.length > 0)) {
            nextTurns.push({
              id: `u-${run.id}`,
              role: "user",
              content: run.inputMessage || "",
              attachments: run.attachments,
              runId: run.id,
              createdAt: run.createdAt,
            });
          }
          nextTurns.push({
            id: `a-${run.id}`,
            role: "assistant",
            content: run.finalOutput || "",
            runId: run.id,
            runStatus: run.status,
            inputMessage: run.inputMessage,
            createdAt: run.completedAt || run.updatedAt || run.createdAt,
            resultCards: run.resultCards,
            executionSteps: stepsByRunId.get(run.id) ?? [],
            citations: run.citations,
          });
        }

        const latestRun = orderedRuns[orderedRuns.length - 1];
        const focusedRun = focus?.runId
          ? orderedRuns.find((r) => r.id === focus.runId) ?? latestRun
          : latestRun;

        setTurns(nextTurns);
        setCardActionStates({});
        setInvokingActionId(null);
        setTraceSteps(detail.steps ?? []);
        setResultCards(focusedRun?.resultCards ?? []);
        setRunCitations(focusedRun?.citations ?? []);
        setPendingActions(detail.pendingActions ?? []);
        setErrorState(
          focusedRun && (focusedRun.status === "failed" || focusedRun.status === "timed_out")
            ? {
                code:
                  focusedRun.errorCode ||
                  (focusedRun.status === "timed_out" ? "RUN_TIMED_OUT" : "RUN_FAILED"),
                message:
                  focusedRun.errorMessage ||
                  (focusedRun.status === "timed_out"
                    ? "AI 助手任务执行超时，请查看详情或重试。"
                    : "AI 助手任务执行失败，请稍后重试。"),
              }
            : null,
        );
        setStatus(
          focusedRun && (focusedRun.status === "failed" || focusedRun.status === "timed_out")
            ? "error"
            : "ready",
        );
        setRetryableRunId(
          focusedRun && isRetryableAgentRunStatus(focusedRun.status) ? focusedRun.id : null,
        );
        if (focusedRun?.inputMessage) {
          setLastPrompt(focusedRun.inputMessage);
        }
        setHistoryOpen(false);
        setHighlightedRunId(focus?.runId ?? null);
        setHighlightedActionId(focus?.actionId ?? null);

        const hasActiveFocusedRun = Boolean(focusedRun && isRunActiveStatus(focusedRun.status));
        if (hasActiveFocusedRun && focusedRun) {
          for (const step of stepsByRunId.get(focusedRun.id) ?? []) {
            if (step.payload?.kind === "run.steered" && typeof step.payload?.steerId === "string") {
              seenSteerIdsRef.current.add(`${focusedRun.id}:${step.payload.steerId}`);
            }
          }
          activeAssistantIdRef.current = `a-${focusedRun.id}`;
          void resumeRunEventStream(focusedRun.id, focusedRun.lastSeq ?? 0);
        }

        void listAgentSessionQueueApi(detail.session.id, loadController.signal)
          .then((queueState) => {
            if (
              loadController.signal.aborted ||
              sessionLoadSeqRef.current !== requestSeq ||
              sessionGenerationRef.current !== targetGeneration
            ) {
              return;
            }
            syncLocalQueueFromServer(queueState.items ?? []);
            if (queueState.lastDispatchError) {
              const errKey = `${queueState.lastDispatchError.itemId}:${queueState.lastDispatchError.occurredAt}`;
              if (lastQueueErrorKeyRef.current !== errKey) {
                lastQueueErrorKeyRef.current = errKey;
                toast.warning(queueState.lastDispatchError.message);
              }
            }
            if (!hasActiveFocusedRun && queueState.dispatchedRun?.run?.id) {
              const dispatched = queueState.dispatchedRun.run;
              if (isRunActiveStatus(dispatched.status)) {
                void handleSendRef.current(dispatched.inputMessage || "", undefined, undefined, {
                  forceInterrupt: false,
                  attachRun: dispatched,
                });
              }
            }
          })
          .catch(() => {
            // 队列拉取失败或会话切换取消时静默忽略
          });

        if (typeof window !== "undefined" && (focus?.actionId || focus?.runId)) {
          window.setTimeout(() => {
            const selector = focus?.actionId
              ? `[data-hitl-action-id="${focus.actionId}"]`
              : `[data-turn-run-id="${focus?.runId}"]`;
            const target = document.querySelector(selector);
            target?.scrollIntoView?.({
              behavior: getScrollBehavior(target),
              block: "center",
            });
          }, 120);
        }
      } catch (err) {
        if (
          isAbortLikeError(err) ||
          loadController.signal.aborted ||
          sessionLoadSeqRef.current !== requestSeq ||
          sessionGenerationRef.current !== targetGeneration
        ) {
          return;
        }
        toast.error(err instanceof Error ? err.message : "加载历史会话失败，请稍后重试");
      } finally {
        if (sessionLoadAbortRef.current === loadController) {
          sessionLoadAbortRef.current = null;
        }
      }
    },
    [isSandbox, resumeRunEventStream, syncLocalQueueFromServer, updateActiveSessionId],
  );

  // 解耦抽屉关闭后的 SSE 推送与后台状态同步：关闭时仅暂停前端 SSE 而不取消后端任务，重新打开时自动同步/续流
  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;

    if (wasOpen && !open) {
      drawerResumeAbortRef.current?.abort();
      drawerResumeAbortRef.current = null;
      requestStopReadAloud();
      const runningId = activeRunIdRef.current;
      if (runningId && abortRef.current) {
        pausedRunIdOnCloseRef.current = runningId;
        deltaBatcherRef.current?.cancel();
        abortRef.current.abort();
        abortRef.current = null;
        reportLocalRunState({
          runningCount: 1,
          activeRunId: runningId,
          activeSessionId: sessionId ?? null,
        });
      }
      return;
    }

    if (!wasOpen && open) {
      clearUnreadCompletions();
      const pausedRunId = pausedRunIdOnCloseRef.current;
      if (pausedRunId && !pendingFocusTarget && !isSandbox) {
        pausedRunIdOnCloseRef.current = null;
        drawerResumeAbortRef.current?.abort();
        const resumeController = new AbortController();
        drawerResumeAbortRef.current = resumeController;
        const expectedGeneration = sessionGenerationRef.current;
        const expectedSessionId = activeSessionIdRef.current ?? sessionId;

        void fetchAgentRunDetailApi(pausedRunId, activeLastSeqRef.current, resumeController.signal)
          .then((detail) => {
            if (
              resumeController.signal.aborted ||
              sessionGenerationRef.current !== expectedGeneration ||
              (expectedSessionId && activeSessionIdRef.current !== expectedSessionId) ||
              (detail.run.sessionId &&
                activeSessionIdRef.current &&
                detail.run.sessionId !== activeSessionIdRef.current)
            ) {
              return;
            }
            if (detail.steps && detail.steps.length > 0) {
              setTraceSteps((prev) => {
                const seen = new Set(prev.map((s) => s.id));
                const next = detail.steps.filter((s) => !seen.has(s.id));
                return next.length > 0 ? [...prev, ...next] : prev;
              });
            }
            if (detail.run.resultCards && detail.run.resultCards.length > 0) {
              setResultCards(detail.run.resultCards);
            }
            if (detail.run.citations && detail.run.citations.length > 0) {
              setRunCitations(detail.run.citations);
            }
            if (detail.pendingActions && detail.pendingActions.length > 0) {
              setPendingActions(detail.pendingActions);
            }
            const targetAssistantId = activeAssistantIdRef.current;
            setTurns((prev) =>
              mergeResumedRunDetailIntoTurns(prev, detail, pausedRunId, targetAssistantId),
            );
            activeLastSeqRef.current = Math.max(
              activeLastSeqRef.current,
              detail.lastSeq ?? detail.run.lastSeq ?? 0,
            );
            if (isRunActiveStatus(detail.run.status)) {
              void resumeRunEventStream(pausedRunId, activeLastSeqRef.current);
            } else if (detail.run.status === "failed" || detail.run.status === "timed_out") {
              setErrorState({
                code:
                  detail.run.errorCode ||
                  (detail.run.status === "timed_out" ? "RUN_TIMED_OUT" : "RUN_FAILED"),
                message: detail.run.errorMessage || "后台 AI 助手任务执行异常，请重试。",
              });
              setStatus("error");
            } else {
              setStatus("ready");
            }
          })
          .catch(() => {
            // 容忍重连瞬断或会话切换中止
          })
          .finally(() => {
            if (drawerResumeAbortRef.current === resumeController) {
              drawerResumeAbortRef.current = null;
            }
          });
      }
    }
  }, [
    clearUnreadCompletions,
    isSandbox,
    open,
    pendingFocusTarget,
    reportLocalRunState,
    resumeRunEventStream,
    sessionId,
  ]);

  // 桌面端焦点管理：首开与重开自动聚焦输入框（禁输时回退关闭按钮或抽屉容器），关闭时归还焦点至触发入口
  useEffect(() => {
    if (typeof document === "undefined" || isMobileViewport) return;

    if (open) {
      const activeEl = document.activeElement as HTMLElement | null;
      const asideEl = desktopAsideRef.current;
      if (activeEl && activeEl !== document.body && (!asideEl || !asideEl.contains(activeEl))) {
        previousFocusRef.current = activeEl;
      }
      wasDesktopOpenRef.current = true;

      const rafId =
        typeof window !== "undefined" && typeof window.requestAnimationFrame === "function"
          ? window.requestAnimationFrame(() => {
              if (!isExamLocked) {
                composerRef.current?.focus();
              } else if (closeButtonRef.current) {
                closeButtonRef.current.focus();
              } else {
                desktopAsideRef.current?.focus();
              }
            })
          : null;

      return () => {
        if (rafId !== null && typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") {
          window.cancelAnimationFrame(rafId);
        }
      };
    }

    if (wasDesktopOpenRef.current) {
      wasDesktopOpenRef.current = false;
      const asideEl = desktopAsideRef.current;
      const activeEl = document.activeElement as HTMLElement | null;
      const focusInsideOrBody =
        !activeEl || activeEl === document.body || (asideEl ? asideEl.contains(activeEl) : false);
      if (focusInsideOrBody) {
        const restoreTarget = resolveAssistantRestoreFocusTarget(previousFocusRef.current);
        restoreTarget?.focus?.();
      }
    }
  }, [isExamLocked, isMobileViewport, open]);

  // 桌面端受保护的 Escape 关闭监听（兼容 IME 组合态、弹出层、图片预览与主工作区隔离）
  useEffect(() => {
    if (!open || isMobileViewport || typeof window === "undefined" || typeof document === "undefined") {
      return;
    }

    const handleDesktopEscape = (event: KeyboardEvent) => {
      const asideEl = desktopAsideRef.current;
      const targetNode = event.target as Node | null;
      const targetInsideAside = Boolean(asideEl && targetNode && asideEl.contains(targetNode));
      const targetIsBody = targetNode === document.body || targetNode === document.documentElement;
      const hasOpenPopup = hasOpenAssistantNestedPopup(document, asideEl);

      const legacyKeyCode = Number(
        (event as unknown as { keyCode?: number }).keyCode ?? 0,
      );

      if (
        shouldCloseAssistantOnEscape({
          open,
          isMobileViewport,
          key: event.key,
          keyCode: legacyKeyCode,
          isComposing: event.isComposing,
          defaultPrevented: event.defaultPrevented,
          previewImageOpen: previewImage !== null || previewDocument !== null,
          hasOpenPopup,
          targetInsideAside,
          targetIsBody,
        })
      ) {
        event.preventDefault();
        onClose();
      }
    };

    window.addEventListener("keydown", handleDesktopEscape);
    return () => window.removeEventListener("keydown", handleDesktopEscape);
  }, [isMobileViewport, onClose, open, previewDocument, previewImage]);

  // 桌面宽屏专注工作区焦点陷阱与关闭时焦点归还（Tab / Shift+Tab 限制在工作区容器内）
  useEffect(() => {
    if (typeof document === "undefined" || isMobileViewport) return;

    const isDesktopModalActive = open;
    if (isDesktopModalActive) {
      if (!wasWorkspaceExpandedRef.current) {
        const activeEl = document.activeElement as HTMLElement | null;
        if (activeEl && activeEl !== document.body) {
          workspaceTriggerFocusRef.current = activeEl;
        }
        wasWorkspaceExpandedRef.current = true;
      }

      const handleWorkspaceFocusTrap = (event: KeyboardEvent) => {
        if (event.key !== "Tab" || event.defaultPrevented) return;
        if (previewImage !== null || previewDocument !== null) return;
        const container = desktopAsideRef.current;
        const hasOpenPopup = hasOpenAssistantNestedPopup(document, container);
        if (hasOpenPopup) return;

        if (!container) return;
        const focusables = getAssistantFocusableElements(container);
        if (focusables.length === 0) {
          event.preventDefault();
          container.focus();
          return;
        }
        const activeEl = document.activeElement as HTMLElement | null;
        const nextEl = resolveFocusTrapNextElement(focusables, activeEl, event.shiftKey);
        if (nextEl) {
          event.preventDefault();
          nextEl.focus();
        }
      };

      window.addEventListener("keydown", handleWorkspaceFocusTrap);
      return () => window.removeEventListener("keydown", handleWorkspaceFocusTrap);
    }

    if (wasWorkspaceExpandedRef.current) {
      wasWorkspaceExpandedRef.current = false;
      const restoreTarget = workspaceTriggerFocusRef.current?.isConnected
        ? workspaceTriggerFocusRef.current
        : null;
      restoreTarget?.focus?.();
      workspaceTriggerFocusRef.current = null;
    }
  }, [isMobileViewport, open, previewDocument, previewImage]);

  // 响应后台完成/审批提醒 Toast 点击：一键定位至目标会话、运行记录或 HITL 审批卡片
  useEffect(() => {
    if (!open || !pendingFocusTarget) return;
    consumePendingFocusTarget(pendingFocusTarget.id);
    clearUnreadCompletions();

    if (pendingFocusTarget.sessionId) {
      void loadSessionById(pendingFocusTarget.sessionId, {
        runId: pendingFocusTarget.runId,
        actionId: pendingFocusTarget.actionId,
      });
    } else if (pendingFocusTarget.runId && !isSandbox) {
      void fetchAgentRunDetailApi(pendingFocusTarget.runId, 0)
        .then((detail) => {
          if (detail.run.sessionId) {
            void loadSessionById(detail.run.sessionId, {
              runId: pendingFocusTarget.runId,
              actionId: pendingFocusTarget.actionId,
            });
          }
        })
        .catch(() => {});
    }
  }, [
    clearUnreadCompletions,
    consumePendingFocusTarget,
    isSandbox,
    loadSessionById,
    open,
    pendingFocusTarget,
  ]);

  const handleToggleHistory = useCallback(() => {
    const nextOpen = !historyOpen;
    setHistoryOpen(nextOpen);
    if (!nextOpen) {
      historySearchAbortRef.current?.abort();
      historySearchAbortRef.current = null;
      setHistorySearchQuery("");
      setRenamingSessionId(null);
      setRenamingTitleDraft("");
      return;
    }
    if (role === "student") {
      setHistoryScope(assistantMode);
    }
    if (!isSandbox && role === "student") {
      void loadSocraticSessions(true);
    }
  }, [assistantMode, historyOpen, isSandbox, loadSocraticSessions, role]);

  // 通用历史会话搜索：打开时立即加载，输入关键词时 250ms 防抖并通过 AbortController 取消过期请求
  useEffect(() => {
    const justOpened = !prevHistoryOpenRef.current && historyOpen;
    prevHistoryOpenRef.current = historyOpen;

    if (!historyOpen || isSandbox) {
      historySearchAbortRef.current?.abort();
      historySearchAbortRef.current = null;
      return;
    }

    if (role === "student" && historyScope === "socratic" && !justOpened) {
      return;
    }

    const trimmedQuery = historySearchQuery.trim();
    const delayMs = justOpened && !trimmedQuery ? 0 : HISTORY_SEARCH_DEBOUNCE_MS;

    const timer = window.setTimeout(() => {
      historySearchAbortRef.current?.abort();
      const controller = new AbortController();
      historySearchAbortRef.current = controller;
      setHistoryLoading(true);

      void listAgentSessionsApi(
        {
          q: trimmedQuery || undefined,
          studentId: role === "parent" && studentId ? studentId : undefined,
          limit: 20,
        },
        controller.signal,
      )
        .then((agentRes) => {
          if (controller.signal.aborted) return;
          setHistorySessions(Array.isArray(agentRes.sessions) ? agentRes.sessions : []);
        })
        .catch((err) => {
          if (controller.signal.aborted || (err instanceof Error && err.name === "AbortError")) {
            return;
          }
          toast.error(err instanceof Error ? err.message : "加载历史会话列表失败");
        })
        .finally(() => {
          if (!controller.signal.aborted) {
            setHistoryLoading(false);
          }
        });
    }, delayMs);

    return () => {
      window.clearTimeout(timer);
    };
  }, [historyOpen, historyScope, historySearchQuery, isSandbox, role, studentId]);

  const filteredSocraticSessions = useMemo(
    () => filterSocraticSessions(socratic.sessions, historySearchQuery),
    [historySearchQuery, socratic.sessions],
  );

  const handleStartRenameSession = useCallback(
    (sess: AgentSessionItem) => {
      if (isSandbox) {
        toast.info("只读沙盒模式暂不支持重命名历史会话。");
        return;
      }
      setRenamingSessionId(sess.id);
      setRenamingTitleDraft(sess.title || "");
    },
    [isSandbox],
  );

  const handleCancelRenameSession = useCallback(() => {
    setRenamingSessionId(null);
    setRenamingTitleDraft("");
  }, []);

  const handleConfirmRenameSession = useCallback(
    async (targetSessionId: string) => {
      if (isSandbox) {
        toast.info("只读沙盒模式暂不支持重命名历史会话。");
        handleCancelRenameSession();
        return;
      }
      if (renamingSubmitting) return;
      const validation = validateAgentSessionTitle(renamingTitleDraft);
      if (!validation.ok) {
        toast.error(validation.error);
        return;
      }
      setRenamingSubmitting(true);
      try {
        const res = await renameAgentSessionApi(targetSessionId, validation.title);
        const updatedSession = res.session;
        const nextTitle = updatedSession?.title || validation.title;
        setHistorySessions((prev) =>
          prev.map((item) =>
            item.id === targetSessionId
              ? { ...item, ...updatedSession, title: nextTitle }
              : item,
          ),
        );
        if (targetSessionId === sessionId) {
          setSessionTitle(nextTitle);
        }
        handleCancelRenameSession();
        toast.success("已更新会话标题");
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "重命名会话失败，请稍后重试");
      } finally {
        setRenamingSubmitting(false);
      }
    },
    [
      handleCancelRenameSession,
      isSandbox,
      renamingSubmitting,
      renamingTitleDraft,
      sessionId,
    ],
  );

  const handleArchiveHistorySession = useCallback(
    async (sess: AgentSessionItem) => {
      if (isSandbox) {
        toast.info("只读沙盒模式暂不支持归档删除历史会话。");
        return;
      }
      if (archivingSessionId) return;
      const isCurrentActiveSession = sess.id === sessionId;
      if (isCurrentActiveSession) {
        // 归档正在流式输出的当前会话前，先终止 SSE 与后端任务，防止卸载后产生脏状态更新
        pausedRunIdOnCloseRef.current = null;
        requestStopReadAloud();
        handleStop();
      }
      setArchivingSessionId(sess.id);
      try {
        await archiveAgentSessionApi(sess.id);
        setHistorySessions((prev) => prev.filter((item) => item.id !== sess.id));
        if (renamingSessionId === sess.id) {
          handleCancelRenameSession();
        }
        if (isCurrentActiveSession) {
          resetActiveSessionState();
        }
        toast.success("已归档删除历史会话");
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "归档删除会话失败，请稍后重试");
      } finally {
        setArchivingSessionId(null);
      }
    },
    [
      archivingSessionId,
      handleCancelRenameSession,
      handleStop,
      isSandbox,
      renamingSessionId,
      resetActiveSessionState,
      sessionId,
    ],
  );

  const handleExportCurrentSessionMarkdown = useCallback(() => {
    const rounds: AgentMarkdownRound[] = [];
    for (let i = 0; i < turns.length; i += 1) {
      const turn = turns[i];
      if (turn.role === "user") {
        const next = turns[i + 1];
        if (next && next.role === "assistant") {
          const isLastAssistant = i + 1 === turns.length - 1;
          rounds.push({
            runId: next.runId ?? turn.runId,
            inputMessage: turn.content,
            assistantOutput: next.content,
            createdAt: turn.createdAt ?? next.createdAt,
            resultCards:
              next.resultCards && next.resultCards.length > 0
                ? next.resultCards
                : isLastAssistant
                  ? resultCards
                  : undefined,
            citations:
              next.citations && next.citations.length > 0
                ? next.citations
                : isLastAssistant
                  ? runCitations
                  : undefined,
          });
          i += 1;
        } else {
          rounds.push({
            runId: turn.runId,
            inputMessage: turn.content,
            assistantOutput: "",
            createdAt: turn.createdAt,
          });
        }
      } else {
        const isLastAssistant = i === turns.length - 1;
        rounds.push({
          runId: turn.runId,
          inputMessage: turn.inputMessage || lastPrompt || "",
          assistantOutput: turn.content,
          createdAt: turn.createdAt,
          resultCards:
            turn.resultCards && turn.resultCards.length > 0
              ? turn.resultCards
              : isLastAssistant
                ? resultCards
                : undefined,
          citations:
            turn.citations && turn.citations.length > 0
              ? turn.citations
              : isLastAssistant
                ? runCitations
                : undefined,
        });
      }
    }

    if (rounds.length === 0 && resultCards.length > 0) {
      rounds.push({
        inputMessage: lastPrompt || `「${sectionLabel}」结构化卡片`,
        assistantOutput: "",
        resultCards,
        citations: runCitations,
      });
    }

    const title = sessionTitle || `${sectionLabel} · AI 助教对话`;
    const md = buildSessionMarkdown({
      title,
      role,
      sectionLabel,
      classNameLabel,
      studentName,
      rounds,
    });
    const filename = buildSafeMarkdownFilename(title);
    if (downloadMarkdownFile(filename, md)) {
      toast.success(`已导出 Markdown：${filename}`);
    }
  }, [
    classNameLabel,
    lastPrompt,
    resultCards,
    role,
    runCitations,
    sectionLabel,
    sessionTitle,
    studentName,
    turns,
  ]);

  const handleExportHistorySessionMarkdown = useCallback(
    async (session: AgentSessionItem) => {
      if (isSandbox || exportingSessionId) return;
      setExportingSessionId(session.id);
      try {
        const detail = await fetchAgentSessionDetailApi(session.id);
        const rounds = buildRoundsFromAgentRuns(detail.runs ?? []);
        const title = detail.session.title || session.title || "AI 助教历史会话";
        const md = buildSessionMarkdown({
          title,
          role: detail.session.role === "admin" ? "admin" : role,
          sectionLabel,
          classNameLabel,
          studentName,
          rounds,
        });
        const filename = buildSafeMarkdownFilename(title);
        if (downloadMarkdownFile(filename, md)) {
          toast.success(`已导出历史会话 Markdown：${filename}`);
        }
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "导出历史会话 Markdown 失败");
      } finally {
        setExportingSessionId(null);
      }
    },
    [classNameLabel, exportingSessionId, isSandbox, role, sectionLabel, studentName],
  );

  const handleCopyReply = useCallback(async (content: string) => {
    if (!content.trim() || typeof navigator === "undefined" || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(content);
      toast.success("已复制助教回复");
    } catch {
      toast.error("复制失败，请手动选中复制");
    }
  }, []);

  const handleEditAndResend = useCallback((promptText: string) => {
    const trimmed = promptText.trim();
    if (!trimmed) return;
    composerRef.current?.setDraft(trimmed);
    composerRef.current?.focus(true);
  }, []);

  const handleRetryAgentRun = useCallback(
    async (
      runId: string,
      fallbackPrompt?: string,
      fallbackAttachments?: ChatImageAttachment[],
    ) => {
      if (isExamLocked) {
        setErrorState({
          code: EXAM_IN_PROGRESS_AI_LOCKED_CODE,
          message: EXAM_LOCK_ERROR_MESSAGES["zh-CN"],
          status: 403,
        });
        setStatus("error");
        return;
      }

      if (isSandbox) {
        toast.info("只读沙盒模式暂不支持重试 AI 任务，请登录正式账号后操作。");
        return;
      }

      requestStopReadAloud();
      deltaBatcherRef.current?.cancel();
      abortRef.current?.abort();
      cancelActiveBackendRun();

      const retryAssistantId = `a-retry-${Date.now()}`;
      activeAssistantIdRef.current = retryAssistantId;
      activeRunIdRef.current = null;
      pausedRunIdOnCloseRef.current = null;
      activeLastSeqRef.current = 0;

      const resolvedPrompt = fallbackPrompt?.trim() || lastPrompt;
      if (resolvedPrompt) {
        setLastPrompt(resolvedPrompt);
      }
      if (fallbackAttachments) {
        lastAttachmentsRef.current = fallbackAttachments;
      }

      setRetryableRunId(null);
      setTraceSteps([]);
      setResultCards([]);
      setRunCitations([]);
      setPendingActions([]);
      setErrorState(null);
      setStatus("streaming");
      setTurns((prev) => [
        ...prev,
        {
          id: retryAssistantId,
          role: "assistant",
          content: "",
          inputMessage: resolvedPrompt,
          createdAt: new Date().toISOString(),
          executionSteps: [],
          resultCards: [],
        },
      ]);

      const agentContext = buildAgentContextPayload();
      const savedAISettings = loadClientAISettings(userId);
      const providerConfig = getActiveProviderRequestConfig(savedAISettings);
      const byokKey = providerConfig.apiKey?.trim() || "";
      const byokPayload = byokKey
        ? {
            provider: providerConfig.provider,
            model: providerConfig.model,
            apiKey: byokKey,
            baseUrl: providerConfig.baseUrl,
          }
        : {};

      try {
        const retried = await retryAgentRunApi(runId, {
          allowFallback: true,
          agentContext,
          ...byokPayload,
        });
        updateActiveSessionId(retried.session.id);
        if (retried.session.title) {
          setSessionTitle(retried.session.title);
        }
        activeRunIdRef.current = retried.run.id;
        activeLastSeqRef.current = retried.lastSeq ?? retried.run.lastSeq ?? 0;
        setTurns((prev) =>
          prev.map((item) =>
            item.id === retryAssistantId
              ? {
                  ...item,
                  runId: retried.run.id,
                  runStatus: retried.run.status,
                  inputMessage: retried.run.inputMessage || resolvedPrompt,
                }
              : item,
          ),
        );
        reportLocalRunState({
          runningCount: 1,
          activeRunId: retried.run.id,
          activeSessionId: retried.session.id,
        });
        await resumeRunEventStream(retried.run.id, activeLastSeqRef.current);
      } catch (err) {
        activeRunIdRef.current = null;
        if (err instanceof Error && err.name === "AbortError") {
          setStatus("ready");
          return;
        }
        setErrorState(extractInlineAIErrorState(err));
        setStatus("error");
        setTurns((prev) =>
          prev.filter((item) => item.id !== retryAssistantId || item.content.length > 0),
        );
      }
    },
    [
      buildAgentContextPayload,
      cancelActiveBackendRun,
      isExamLocked,
      isSandbox,
      lastPrompt,
      reportLocalRunState,
      resumeRunEventStream,
      updateActiveSessionId,
      userId,
    ],
  );

  const handleRegenerateTurn = useCallback(
    async (
      turn: ChatTurn,
      promptText: string,
      attachments?: ChatImageAttachmentPayload[],
    ) => {
      if (isExamLocked || status === "streaming" || status === "submitted") return;
      if (isSandbox) {
        toast.info("只读沙盒模式暂不支持重新生成回复，请登录正式账号后操作。");
        return;
      }

      const convertedAttachments = convertAttachmentPayloadsToChatAttachments(attachments);
      if (usePersistentAgent && turn.runId && isRetryableAgentRunStatus(turn.runStatus)) {
        await handleRetryAgentRun(turn.runId, promptText, convertedAttachments);
        return;
      }

      const effectivePrompt = promptText.trim();
      if (!effectivePrompt && convertedAttachments.length === 0) return;
      await handleSend(effectivePrompt, convertedAttachments);
    },
    [handleRetryAgentRun, handleSend, isExamLocked, isSandbox, status, usePersistentAgent],
  );

  const handleActionStateUpdate = useCallback(
    (updated: AgentPendingActionItem, outcome?: AgentHitlActionOutcome) => {
      setPendingActions((prev) =>
        prev.map((item) => (item.id === updated.id ? updated : item)),
      );
      if (
        updated.status === "rejected" ||
        updated.status === "failed" ||
        updated.status === "expired"
      ) {
        setCardActionStates((prev) => {
          let changed = false;
          const next: CardActionStatesMap = { ...prev };
          for (const [key, state] of Object.entries(prev)) {
            if (state.pendingActionId === updated.id) {
              delete next[key];
              changed = true;
            }
          }
          return changed ? next : prev;
        });
      } else if (updated.status === "executed" || updated.status === "confirmed") {
        setCardActionStates((prev) => {
          let changed = false;
          const next: CardActionStatesMap = { ...prev };
          for (const [key, state] of Object.entries(prev)) {
            if (state.pendingActionId === updated.id) {
              next[key] = { ...state, status: "completed" };
              changed = true;
            }
          }
          return changed ? next : prev;
        });
      }
      onActionUpdated?.(updated);
      if (outcome?.shouldResumeRun && outcome.run?.id) {
        void resumeRunEventStream(
          outcome.run.id,
          Math.max(activeLastSeqRef.current, outcome.run.lastSeq ?? 0),
        );
      }
    },
    [onActionUpdated, resumeRunEventStream],
  );

  const handleCardActionDispatch = useCallback(
    async (card: AgentResultCard, action: AgentResultCardAction, resolvedCardId?: string) => {
      if (onCardAction) {
        const handled = onCardAction(card, action);
        if (handled === true) {
          return;
        }
      }

      const payload =
        action.payload && typeof action.payload === "object"
          ? action.payload
          : {};

      if (action.kind === "prompt") {
        const promptText =
          typeof payload.prompt === "string" && payload.prompt.trim()
            ? payload.prompt.trim()
            : action.label;
        composerRef.current?.setDraft(promptText);
        await handleSend(promptText);
        return;
      }

      if (action.kind === "navigate" || action.kind === "prefill_form") {
        if (typeof window !== "undefined") {
          window.dispatchEvent(
            new CustomEvent<AgentWorkspaceActionEventDetail>(AGENT_WORKSPACE_ACTION_EVENT, {
              detail: {
                kind: action.kind,
                role,
                cardId: resolvedCardId ?? card.cardId,
                actionId: action.id,
                label: action.label,
                payload,
              },
            }),
          );
        }
        return;
      }

      if (action.kind === "invoke_tool") {
        if (isSandbox) {
          setErrorState({
            code: "SANDBOX_READ_ONLY",
            message:
              "当前处于 30 秒只读体验模式，无法执行卡片操作；登录正式账号即可开启完整功能。",
          });
          setStatus("error");
          return;
        }

        const effectiveCardId = resolvedCardId ?? resolveNormalizedCardId(card, 0);
        const cardKey = buildCardActionKey(effectiveCardId, action.id);
        const existingLock = cardActionStates[cardKey];
        if (
          existingLock &&
          (existingLock.status === "invoking" ||
            existingLock.status === "completed" ||
            existingLock.status === "awaiting_confirmation")
        ) {
          return;
        }
        if (invokingActionId) return;

        const toolName =
          typeof payload.toolName === "string" ? payload.toolName.trim() : "";
        if (!toolName) {
          setErrorState({
            code: "INVALID_CARD_ACTION",
            message: `卡片操作「${action.label}」缺少目标工具定义，请稍后重试。`,
          });
          setStatus("error");
          return;
        }

        const args =
          payload.args && typeof payload.args === "object" && !Array.isArray(payload.args)
            ? (payload.args as Record<string, unknown>)
            : {};

        const shouldLock = shouldPersistCardActionLock(action);
        const dispatchGeneration = sessionGenerationRef.current;
        let activeSessionId = activeSessionIdRef.current ?? sessionId;
        const isDispatchStillCurrent = (expectedSessionId?: string) =>
          sessionGenerationRef.current === dispatchGeneration &&
          (expectedSessionId === undefined || activeSessionIdRef.current === expectedSessionId);

        setInvokingActionId(cardKey);
        setCardActionStates((prev) => ({
          ...prev,
          [cardKey]: { status: "invoking" },
        }));
        setErrorState(null);

        try {
          if (!activeSessionId) {
            const created = await createAgentSessionApi({
              title: action.label || card.title || toolName,
              studentId: studentId ?? undefined,
            });
            if (!isDispatchStillCurrent()) {
              return;
            }
            activeSessionId = created.session.id;
            updateActiveSessionId(activeSessionId);
          }

          const res = await invokeAgentCardToolApi(activeSessionId, {
            toolName,
            args,
            cardId: card.cardId ?? effectiveCardId,
            actionId: action.id,
            label: action.label,
            locale,
            agentContext: buildAgentContextPayload(),
          });

          if (!isDispatchStillCurrent(activeSessionId)) {
            return;
          }

          if (res.session?.id) {
            updateActiveSessionId(res.session.id);
          }
          if (Array.isArray(res.steps) && res.steps.length > 0) {
            setTraceSteps((prev) => {
              const existing = new Set(prev.map((s) => s.id));
              const next = res.steps.filter((s) => !existing.has(s.id));
              return next.length > 0 ? [...prev, ...next] : prev;
            });
          }

          if (res.status === "completed") {
            if (shouldLock) {
              const decision =
                typeof args.decision === "string" ? args.decision.trim() : undefined;
              setCardActionStates((prev) => ({
                ...prev,
                [cardKey]: { status: "completed", decision },
              }));
            } else {
              setCardActionStates((prev) => {
                const next = { ...prev };
                delete next[cardKey];
                return next;
              });
            }
            if (res.resultCard) {
              const newCard = res.resultCard;
              setResultCards((prev) => {
                if (newCard.cardId && prev.some((c) => c.cardId === newCard.cardId)) {
                  return prev.map((c) => (c.cardId === newCard.cardId ? newCard : c));
                }
                return [...prev, newCard];
              });
              setTurns((prev) => {
                const lastAssistantIdx = [...prev]
                  .reverse()
                  .findIndex((t) => t.role === "assistant");
                if (lastAssistantIdx === -1) return prev;
                const actualIdx = prev.length - 1 - lastAssistantIdx;
                return prev.map((t, idx) => {
                  if (idx !== actualIdx) return t;
                  const existingCards = t.resultCards ?? [];
                  const updatedCards =
                    newCard.cardId && existingCards.some((c) => c.cardId === newCard.cardId)
                      ? existingCards.map((c) => (c.cardId === newCard.cardId ? newCard : c))
                      : [...existingCards, newCard];
                  return { ...t, resultCards: updatedCards };
                });
              });
            }
            setStatus("ready");
          } else if (res.status === "awaiting_confirmation") {
            setCardActionStates((prev) => ({
              ...prev,
              [cardKey]: {
                status: "awaiting_confirmation",
                pendingActionId: res.pendingAction?.id,
              },
            }));
            if (res.pendingAction) {
              const nextAction = res.pendingAction;
              setPendingActions((prev) =>
                prev.some((a) => a.id === nextAction.id)
                  ? prev.map((a) => (a.id === nextAction.id ? nextAction : a))
                  : [...prev, nextAction],
              );
            }
            setStatus("ready");
          } else {
            setCardActionStates((prev) => {
              const next = { ...prev };
              delete next[cardKey];
              return next;
            });
            setErrorState({
              code: res.errorCode || "CARD_ACTION_FAILED",
              message: res.errorMessage || `卡片操作「${action.label}」执行失败，请稍后重试。`,
            });
            setStatus("error");
          }
        } catch (err) {
          if (!isDispatchStillCurrent(activeSessionId)) {
            return;
          }
          setCardActionStates((prev) => {
            const next = { ...prev };
            delete next[cardKey];
            return next;
          });
          const extracted = extractInlineAIErrorState(err);
          if (isAgentSessionBusyError(extracted)) {
            setErrorState({
              code: "AGENT_SESSION_BUSY",
              status: extracted.status ?? 409,
              requestId: extracted.requestId,
              message:
                extracted.message ||
                "当前会话已有正在执行或待确认的任务，请等待完成后再操作。",
            });
          } else if (isSessionStudentScopeConflictError(extracted)) {
            sessionGenerationRef.current += 1;
            updateActiveSessionId(undefined);
            setCardActionStates({});
            setManualEntities([]);
            composerRef.current?.resetMentionState?.();
            setErrorState({
              code: extracted.code || "SESSION_STUDENT_SCOPE_CONFLICT",
              status: extracted.status ?? 409,
              requestId: extracted.requestId,
              message:
                extracted.message ||
                "当前孩子与原助手会话不一致，已自动重置会话，请重新点击该操作。",
            });
          } else {
            setErrorState(extracted);
          }
          setStatus("error");
        } finally {
          if (sessionGenerationRef.current === dispatchGeneration) {
            setInvokingActionId((prev) => (prev === cardKey ? null : prev));
          }
        }
      }
    },
    [
      buildAgentContextPayload,
      cardActionStates,
      handleSend,
      invokingActionId,
      isSandbox,
      locale,
      onCardAction,
      role,
      sessionId,
      studentId,
      updateActiveSessionId,
    ],
  );

  const handleSelectSource = useCallback(
    (source: AgentSourcePillItem) => {
      if (onSelectSource) {
        const handled = onSelectSource(source);
        if (handled === true) {
          return;
        }
      }
      const navPayload = buildCitationNavigationPayload(source, role, studentId);
      if (!navPayload) return;
      if (typeof window !== "undefined") {
        window.dispatchEvent(
          new CustomEvent<AgentWorkspaceActionEventDetail>(AGENT_WORKSPACE_ACTION_EVENT, {
            detail: {
              kind: "navigate",
              role,
              actionId: source.citationId || source.id,
              label: source.label,
              payload: navPayload,
            },
          }),
        );
      }
    },
    [onSelectSource, role, studentId],
  );

  const handleFollowUp = useCallback(
    (prompt: string) => {
      composerRef.current?.setDraft(prompt);
      void handleSend(prompt);
    },
    [handleSend],
  );

  const handleGenUICardAction = useCallback(
    (card: AgentResultCard, action: AgentResultCardAction, resolvedCardId?: string) => {
      void handleCardActionDispatch(card, action, resolvedCardId);
    },
    [handleCardActionDispatch],
  );

  const handleComposerSubmit = useCallback(
    (
      val: string,
      attachedImages?: ChatImageAttachment[],
      attachedDocuments?: ChatDocumentAttachment[],
    ) => {
      if (isSocraticMode) {
        const docs = attachedDocuments ?? [];
        const basePrompt =
          val.trim() ||
          (docs.length > 0 && (!attachedImages || attachedImages.length === 0)
            ? getDefaultDocumentPrompt("tutor", locale)
            : val);
        const socraticMessage =
          docs.length > 0 ? buildPromptWithDocumentAttachments(basePrompt, docs) : basePrompt;
        void handleSocraticSend(socraticMessage, false, attachedImages ?? []);
        return;
      }
      void handleSend(val, attachedImages, attachedDocuments);
    },
    [handleSend, handleSocraticSend, isSocraticMode, locale],
  );

  const handleRequestSocraticHint = useCallback(
    (draftText: string, attachedImages: ChatImageAttachment[]) => {
      void handleSocraticSend(
        draftText.trim() || DEFAULT_SOCRATIC_HINT_PROMPT,
        true,
        attachedImages,
      );
    },
    [handleSocraticSend],
  );

  const hasInteractiveContent =
    turns.length > 0 ||
    traceSteps.length > 0 ||
    resultCards.length > 0 ||
    runCitations.length > 0 ||
    pendingActions.length > 0;

  const currentAgentContext = useMemo(() => buildAgentContextPayload(), [buildAgentContextPayload]);
  const standaloneSources = useMemo(
    () =>
      turns.length === 0
        ? extractRunSources({
            citations: runCitations,
            steps: traceSteps,
            resultCards,
            agentContext: runCitations.length > 0 || resultCards.length > 0 ? currentAgentContext : null,
            role,
          })
        : [],
    [currentAgentContext, resultCards, role, runCitations, traceSteps, turns.length],
  );

  const effectiveAccountRole: WorkspaceRole | "admin" = userRole ?? role;
  const errorKind = errorState ? classifyInlineAIError(errorState) : null;
  const quotaGuidance =
    errorState && errorKind === "quota-byok"
      ? resolveQuotaErrorGuidance(effectiveAccountRole, errorState)
      : null;

  const aggregatedStatusParts: string[] = [];
  if (runningCount > 0) aggregatedStatusParts.push(`运行 ${runningCount}`);
  if (pendingActionCount > 0) aggregatedStatusParts.push(`待审批 ${pendingActionCount}`);
  if (unreadCompletionCount > 0) aggregatedStatusParts.push(`新完成 ${unreadCompletionCount}`);
  const aggregatedStatusSummary = aggregatedStatusParts.join(" · ");

  const panelBody = (
    <>
      {/* 助手顶栏：精简为标题、聚合状态指示器与「历史 / 更多 / 宽屏 / 关闭」四控件 */}
      <div className="flex items-center justify-between gap-2 border-b border-line-soft px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          <Sparkles className="size-4 shrink-0 text-marker" />
          <div className="min-w-0">
            <h2 className="truncate font-hand text-base font-bold text-ink">全局个人助手</h2>
          </div>
          <Stamp
            text={
              effectiveExamLocked
                ? "测验锁定"
                : isSandbox
                  ? "只读体验"
                  : activeStatus === "streaming"
                    ? "生成中"
                    : isSocraticMode
                      ? "导学就绪"
                      : "就绪"
            }
            shape="rect"
            ink={effectiveExamLocked ? "red" : isSandbox ? "ink" : "ink-you"}
            w={72}
            h={24}
            tilt={-2}
            seed="global-assistant-status-stamp"
          />
          {aggregatedStatusSummary ? (
            <Badge
              variant={pendingActionCount > 0 ? "outline" : "secondary"}
              data-testid="global-assistant-status-summary"
              title={aggregatedStatusSummary}
              className={
                pendingActionCount > 0
                  ? "max-w-32 truncate border-marker text-xs font-normal text-marker"
                  : "max-w-32 truncate text-xs font-normal"
              }
            >
              {aggregatedStatusSummary}
            </Badge>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-2 sm:gap-1">
          {!isSandbox ? (
            <Button
              type="button"
              variant={historyOpen ? "secondary" : "ghost"}
              size="sm"
              className="max-sm:min-w-11"
              data-testid="global-assistant-history-toggle"
              onClick={() => void handleToggleHistory()}
              aria-label="查看历史会话"
              aria-expanded={historyOpen}
              title="历史会话"
            >
              <History className="size-3.5" />
            </Button>
          ) : null}

          <Popover open={moreMenuOpen} onOpenChange={setMoreMenuOpen}>
            <PopoverTrigger asChild>
              <Button
                type="button"
                variant={moreMenuOpen ? "secondary" : "ghost"}
                size="sm"
                className="max-sm:min-w-11"
                data-testid="global-assistant-more-menu-trigger"
                aria-label="更多操作与 AI 自动化中心"
                title="更多操作"
              >
                <MoreHorizontal className="size-4" />
              </Button>
            </PopoverTrigger>
            {moreMenuOpen ? (
              <PopoverContent
                align="end"
                tilt={false}
                seed="global-assistant-more-menu"
                data-testid="global-assistant-more-menu"
                className="w-56 space-y-1 p-1.5"
              >
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  data-testid="global-assistant-open-automation-hub"
                  onClick={() => openAutomationHubCenter()}
                  className="w-full justify-start gap-2 text-xs font-medium text-ink"
                >
                  <SlidersHorizontal className="size-3.5 text-ink-you" />
                  <span>AI 自动化与指令中心</span>
                </Button>
                {hasInteractiveContent ? (
                  <>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      data-testid="global-assistant-export-md"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        handleExportCurrentSessionMarkdown();
                      }}
                      className="w-full justify-start gap-2 text-xs text-ink"
                    >
                      <Download className="size-3.5 text-ink-muted" />
                      <span>导出当前会话（Markdown）</span>
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      data-testid="global-assistant-clear"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        resetActiveSessionState();
                      }}
                      className="w-full justify-start gap-2 text-xs text-red hover:text-red"
                    >
                      <RotateCcw className="size-3.5" />
                      <span>清空对话便签</span>
                    </Button>
                  </>
                ) : null}
              </PopoverContent>
            ) : null}
          </Popover>

          <Button
            ref={closeButtonRef}
            type="button"
            variant="ghost"
            size="sm"
            className="max-sm:min-w-11"
            data-testid="global-assistant-close"
            onClick={onClose}
            aria-label="关闭全局个人助手工作区"
            title="关闭工作区 (Esc)"
          >
            <X className="size-4" />
            <span className="hidden sm:inline text-xs">关闭</span>
          </Button>
        </div>
      </div>

      {/* 轻量对话主视图：严格限定 340px 侧栏为对话、快捷提问、上下文引用与待审批卡 */}
      <div
        className="flex min-h-0 flex-1 flex-col"
        data-testid="assistant-subview-panel-chat"
      >
      {/* 学生端顶部紧凑模式切换条：统一通用伴学与苏格拉底导学双模式 */}
      {role === "student" ? (
        <div
          data-testid="student-assistant-mode-bar"
          className="flex items-center justify-between gap-2 border-b border-line-soft bg-paper-shade/30 px-4 py-2"
        >
          <div
            role="tablist"
            aria-label="学生端 AI 伴学模式切换"
            className="inline-flex rounded-sm border border-line-soft bg-paper p-0.5"
          >
            <Button
              ref={generalModeTabRef}
              id="assistant-mode-tab-general"
              type="button"
              role="tab"
              size="sm"
              variant={!isSocraticMode ? "default" : "ghost"}
              aria-selected={!isSocraticMode}
              aria-controls="assistant-mode-panel-general"
              tabIndex={!isSocraticMode ? 0 : -1}
              data-testid="assistant-mode-general"
              className="min-h-9 px-2.5 text-xs sm:min-h-0 sm:h-7"
              onClick={() => {
                requestStopReadAloud();
                setAssistantMode("general");
              }}
              onKeyDown={(event) => {
                const nextMode = resolveStudentModeTabKeyAction(assistantMode, event.key);
                if (!nextMode) return;
                event.preventDefault();
                requestStopReadAloud();
                setAssistantMode(nextMode);
                if (nextMode === "general") {
                  generalModeTabRef.current?.focus();
                } else {
                  socraticModeTabRef.current?.focus();
                }
              }}
            >
              通用伴学
            </Button>
            <Button
              ref={socraticModeTabRef}
              id="assistant-mode-tab-socratic"
              type="button"
              role="tab"
              size="sm"
              variant={isSocraticMode ? "default" : "ghost"}
              aria-selected={isSocraticMode}
              aria-controls="assistant-mode-panel-socratic"
              tabIndex={isSocraticMode ? 0 : -1}
              data-testid="assistant-mode-socratic"
              className="min-h-9 gap-1 px-2.5 text-xs sm:min-h-0 sm:h-7"
              onClick={() => {
                requestStopReadAloud();
                setAssistantMode("socratic");
              }}
              onKeyDown={(event) => {
                const nextMode = resolveStudentModeTabKeyAction(assistantMode, event.key);
                if (!nextMode) return;
                event.preventDefault();
                requestStopReadAloud();
                setAssistantMode(nextMode);
                if (nextMode === "general") {
                  generalModeTabRef.current?.focus();
                } else {
                  socraticModeTabRef.current?.focus();
                }
              }}
            >
              <Sparkles className="size-3 text-marker" />
              <span>苏格拉底导学</span>
            </Button>
          </div>
          {isSocraticMode ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={effectiveExamLocked}
              data-testid="tutor-new-session-btn"
              className="min-h-9 gap-1 px-2 text-xs sm:min-h-0 sm:h-7"
              onClick={() => void socratic.handleCreateSession()}
            >
              <Plus className="size-3.5" />
              <span>新开一页</span>
            </Button>
          ) : null}
        </div>
      ) : null}

      {/* 历史会话列表与逐会话 Markdown 导出菜单 */}
      {historyOpen ? (
        <ScrollCueContainer
          direction="vertical"
          data-testid="global-assistant-history-panel"
          className="border-b border-line-soft bg-paper-shade/55"
          viewportClassName="max-h-60 space-y-2 px-4 py-2.5"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-hand text-xs font-bold text-ink">历史会话</span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="min-h-9 px-2 text-xs sm:min-h-0 sm:h-6 sm:px-1.5"
              onClick={() => {
                historySearchAbortRef.current?.abort();
                historySearchAbortRef.current = null;
                setHistoryOpen(false);
                setHistorySearchQuery("");
                handleCancelRenameSession();
              }}
            >
              收起
            </Button>
          </div>
          <div className="relative flex items-center">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute left-2.5 z-10 size-3.5 text-ink-muted"
            />
            <Input
              type="search"
              value={historySearchQuery}
              onChange={(e) => setHistorySearchQuery(e.target.value)}
              placeholder={
                role === "student" && historyScope === "socratic"
                  ? "按标题或学科搜索苏格拉底会话..."
                  : "按关键词搜索历史会话..."
              }
              aria-label="搜索历史会话"
              data-testid="global-assistant-history-search-input"
              className="h-8 bg-paper pl-8 pr-8 text-xs"
            />
            {historySearchQuery ? (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                data-testid="global-assistant-history-search-clear"
                aria-label="清除搜索关键词"
                className="absolute right-1 size-6 text-ink-muted hover:text-ink"
                onClick={() => setHistorySearchQuery("")}
              >
                <X className="size-3.5" />
              </Button>
            ) : null}
          </div>
          {role === "student" ? (
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                size="sm"
                variant={historyScope === "general" ? "secondary" : "ghost"}
                data-testid="assistant-history-tab-general"
                className="min-h-9 px-2 text-xs sm:min-h-0 sm:h-6"
                onClick={() => setHistoryScope("general")}
              >
                通用会话 ({historySessions.length})
              </Button>
              <Button
                type="button"
                size="sm"
                variant={historyScope === "socratic" ? "secondary" : "ghost"}
                data-testid="assistant-history-tab-socratic"
                className="min-h-9 px-2 text-xs sm:min-h-0 sm:h-6"
                onClick={() => setHistoryScope("socratic")}
              >
                苏格拉底会话 ({filteredSocraticSessions.length})
              </Button>
            </div>
          ) : null}
          {role === "student" && historyScope === "socratic" ? (
            socratic.sessionsLoading ? (
              <Reveal effect="soak" threshold={0.01}>
                <p className="text-xs text-ink-muted">正在加载苏格拉底会话...</p>
              </Reveal>
            ) : filteredSocraticSessions.length === 0 ? (
              <p className="text-xs text-ink-muted">
                {historySearchQuery.trim()
                  ? "未找到匹配的苏格拉底导学会话。"
                  : "暂无历史苏格拉底导学会话。"}
              </p>
            ) : (
              <ul className="space-y-1.5" data-testid="assistant-history-socratic-list">
                {filteredSocraticSessions.map((sess) => {
                  const isActive = socratic.activeSession?.id === sess.id;
                  return (
                    <li
                      key={sess.id}
                      className={`flex items-center justify-between gap-2 rounded-sm border px-2.5 py-1.5 text-xs ${
                        isActive
                          ? "border-ink-you bg-paper"
                          : "border-line-soft bg-paper/70 hover:border-line"
                      }`}
                    >
                      <Button
                        type="button"
                        variant="ghost"
                        className="h-auto min-w-0 flex-1 flex-col items-start gap-0.5 px-1 py-0.5 text-left font-sans text-xs font-medium text-ink hover:bg-transparent"
                        onClick={() => {
                          setAssistantMode("socratic");
                          setHistoryOpen(false);
                          void socratic.handleSelectSession(sess);
                        }}
                        title={sess.title}
                      >
                        <span className="flex w-full items-center gap-1.5 truncate">
                          <Badge variant="outline" className="h-5 px-1.5 text-xs">
                            {sess.subject || "综合"}
                          </Badge>
                          <span className="truncate">{sess.title}</span>
                        </span>
                        <span className="ll-num text-xs font-normal tabular-nums text-ink-muted">
                          {sess.messageCount} 条对话 · {formatShortMonthDayTime(sess.updatedAt, "灵活安排")}
                        </span>
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-9 shrink-0 text-ink-muted hover:text-red sm:size-6"
                        aria-label={`删除对话 ${sess.title}`}
                        onClick={() => void socratic.handleDeleteSession(sess.id)}
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </li>
                  );
                })}
              </ul>
            )
          ) : historyLoading ? (
            <p className="text-xs text-ink-muted">正在加载历史会话...</p>
          ) : historySessions.length === 0 ? (
            <p className="text-xs text-ink-muted">
              {historySearchQuery.trim() ? "未找到匹配的历史会话。" : "暂无历史会话记录。"}
            </p>
          ) : (
            <ul className="space-y-1.5" data-testid="assistant-history-general-list">
              {historySessions.map((sess) => {
                const isActive = !isSocraticMode && sess.id === sessionId;
                const isExporting = exportingSessionId === sess.id;
                const isRenaming = renamingSessionId === sess.id;
                const isArchiving = archivingSessionId === sess.id;
                return (
                  <li
                    key={sess.id}
                    data-session-id={sess.id}
                    className={`flex items-center justify-between gap-1.5 rounded-sm border px-2.5 py-1.5 text-xs ${
                      isActive
                        ? "border-ink-you bg-paper"
                        : "border-line-soft bg-paper/70 hover:border-line"
                    }`}
                  >
                    {isRenaming ? (
                      <div className="flex min-w-0 flex-1 items-center gap-1">
                        <Input
                          value={renamingTitleDraft}
                          maxLength={MAX_AGENT_SESSION_TITLE_LENGTH}
                          autoFocus
                          disabled={renamingSubmitting}
                          aria-label="输入新会话标题"
                          data-testid="global-assistant-history-rename-input"
                          className="h-7 min-w-0 flex-1 bg-paper px-2 text-xs"
                          onChange={(e) => setRenamingTitleDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                              e.preventDefault();
                              void handleConfirmRenameSession(sess.id);
                            } else if (e.key === "Escape") {
                              e.preventDefault();
                              e.stopPropagation();
                              handleCancelRenameSession();
                            }
                          }}
                        />
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="size-8 shrink-0 text-ink hover:text-ink-you sm:size-6"
                          data-testid="global-assistant-history-rename-save"
                          disabled={renamingSubmitting}
                          aria-label="保存会话标题"
                          onClick={() => void handleConfirmRenameSession(sess.id)}
                        >
                          <Check className="size-3.5" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="size-8 shrink-0 text-ink-muted hover:text-ink sm:size-6"
                          data-testid="global-assistant-history-rename-cancel"
                          disabled={renamingSubmitting}
                          aria-label="取消重命名"
                          onClick={handleCancelRenameSession}
                        >
                          <X className="size-3.5" />
                        </Button>
                      </div>
                    ) : (
                      <>
                        <Button
                          type="button"
                          variant="ghost"
                          className="h-auto min-w-0 flex-1 justify-start truncate px-1 py-0.5 text-left font-sans text-xs font-medium text-ink hover:bg-transparent"
                          onClick={() => {
                            if (role === "student") setAssistantMode("general");
                            void loadSessionById(sess.id);
                          }}
                          title={sess.title || "未命名会话"}
                        >
                          {sess.title || "未命名会话"}
                        </Button>
                        <div className="flex shrink-0 items-center gap-0.5">
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="size-8 shrink-0 text-ink-muted hover:text-ink sm:size-6"
                            data-testid="global-assistant-history-rename-btn"
                            disabled={isArchiving}
                            onClick={() => handleStartRenameSession(sess)}
                            aria-label={`重命名会话「${sess.title || "未命名会话"}」`}
                            title="重命名会话"
                          >
                            <Pencil className="size-3" />
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="min-h-8 shrink-0 gap-1 px-1.5 text-xs sm:min-h-0 sm:h-6 sm:px-1.5"
                            data-testid="global-assistant-history-export-md"
                            disabled={isExporting || isArchiving}
                            onClick={() => void handleExportHistorySessionMarkdown(sess)}
                            aria-label={`导出会话「${sess.title || "未命名会话"}」为 Markdown`}
                          >
                            <Download className="size-3" />
                            <span>{isExporting ? "导出中" : "导出 .md"}</span>
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="size-8 shrink-0 text-ink-muted hover:text-red sm:size-6"
                            data-testid="global-assistant-history-archive-btn"
                            disabled={isArchiving}
                            onClick={() => void handleArchiveHistorySession(sess)}
                            aria-label={`归档删除会话「${sess.title || "未命名会话"}」`}
                            title="归档删除会话"
                          >
                            <Trash2 className="size-3.5" />
                          </Button>
                        </div>
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </ScrollCueContainer>
      ) : null}

      {/* 苏格拉底导学上下文与四阶段支架条 + 对话主体面板 */}
      <div
        className="flex min-h-0 flex-1 flex-col"
        role={role === "student" ? "tabpanel" : undefined}
        id={
          role === "student"
            ? isSocraticMode
              ? "assistant-mode-panel-socratic"
              : "assistant-mode-panel-general"
            : undefined
        }
        aria-labelledby={
          role === "student"
            ? isSocraticMode
              ? "assistant-mode-tab-socratic"
              : "assistant-mode-tab-general"
            : undefined
        }
      >
      {isSocraticMode ? (
        <div
          data-testid="student-socratic-context-bar"
          className="space-y-2 border-b border-line-soft bg-paper-shade/40 px-4 py-2.5"
        >
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant="secondary" className="text-xs font-normal">
              {socratic.activeSession ? socratic.activeSession.title : "新启发会话"}
            </Badge>
            {socratic.contextSourceLabel ? (
              <Badge
                variant="outline"
                className="max-w-[200px] truncate text-xs font-normal"
                data-testid="tutor-context-source"
              >
                上下文：{socratic.contextSourceLabel}
              </Badge>
            ) : null}
          </div>
          {socratic.contextExcerpt ? (
            <div
              className="flex items-start justify-between gap-2 rounded-sm border border-line-soft bg-paper px-2.5 py-1.5 text-xs text-ink-soft"
              data-testid="tutor-context-excerpt"
            >
              <p className="line-clamp-2">已携带摘录：「{socratic.contextExcerpt}」</p>
              <Button
                type="button"
                variant="link"
                size="xs"
                className="min-h-9 shrink-0 px-2 text-xs font-normal text-ink-muted underline sm:min-h-0 sm:h-auto sm:p-0"
                onClick={socratic.clearContextExcerpt}
              >
                清除
              </Button>
            </div>
          ) : null}
          <div className="grid grid-cols-12 gap-2">
            <div className="col-span-4">
              <Select value={socratic.subject} onValueChange={socratic.setSubject}>
                <SelectTrigger
                  aria-label="选择提问学科"
                  data-testid="tutor-subject-select"
                  className="h-8 text-xs"
                >
                  <SelectValue placeholder="选择学科" />
                </SelectTrigger>
                <SelectContent>
                  {socratic.subjectSelectOptions.map((sub) => (
                    <SelectItem key={sub} value={sub}>
                      {sub}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="col-span-8">
              <Input
                value={socratic.knowledgePoint}
                onChange={(e) => socratic.setKnowledgePoint(e.target.value)}
                placeholder="卡壳知识点（如：二次函数配方法）"
                aria-label="当前知识点"
                className="h-8 text-xs"
              />
            </div>
          </div>
          <div
            className="flex flex-wrap items-center gap-1.5"
            data-testid="socratic-scaffold-stages"
          >
            {SCAFFOLD_STAGES.map((st) => (
              <Badge
                key={st.id}
                variant={socratic.scaffoldStage === st.id ? "default" : "outline"}
                className="text-xs"
              >
                {st.label}
              </Badge>
            ))}
          </div>
        </div>
      ) : (
        /* 自动上下文感知胶囊 */
        <div
          data-testid="global-assistant-context-capsule"
          className="space-y-1.5 border-b border-line-soft bg-paper-shade/40 px-4 py-2.5"
        >
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant="secondary" className="text-xs font-normal">
              页签：{sectionLabel}
            </Badge>
            {classNameLabel ? (
              <Badge variant="outline" className="text-xs font-normal">
                班级：{classNameLabel}
              </Badge>
            ) : null}
            {studentName ? (
              <Badge variant="outline" className="text-xs font-normal">
                {role === "parent" ? "子女" : "学生"}：{studentName}
              </Badge>
            ) : null}
            {entities && entities.length > 0
              ? entities
                  .filter((ent) => {
                    const label = (ent.label ?? "").trim();
                    if (!label) return false;
                    if (classNameLabel && label === classNameLabel.trim()) return false;
                    if (studentName && label === studentName.trim()) return false;
                    return true;
                  })
                  .slice(0, 2)
                  .map((ent) => (
                    <Badge
                      key={`${ent.type}-${ent.id}`}
                      variant="outline"
                      className="max-w-[180px] text-xs font-normal"
                    >
                      <span className="min-w-0 truncate">{ent.label}</span>
                    </Badge>
                  ))
              : null}
          </div>
          {contextSummary ? (
            <p className="line-clamp-2 text-xs leading-relaxed text-ink-muted">{contextSummary}</p>
          ) : null}
        </div>
      )}

      {/* 主体对话与结果单层滚动区 */}
      {isSocraticMode ? (
        <MessageScrollerProvider>
          <MessageScroller
            data-testid="global-assistant-socratic-scroller"
            className="relative flex min-h-0 flex-1 flex-col"
          >
            <MessageScrollerViewport className="px-4 py-3">
              <MessageScrollerContent
                role="log"
                aria-live="polite"
                aria-relevant="additions text"
                aria-busy={socratic.status === "streaming"}
                className="flex flex-col gap-3 p-0 pb-12"
              >
                {effectiveExamLocked ? (
                  <div
                    role="alert"
                    data-testid="student-tutor-exam-lock-alert"
                    className="space-y-2 rounded-sm border border-line bg-paper-shade/50 p-3.5 text-ink"
                  >
                    <div className="flex items-center gap-2 font-hand text-sm font-bold text-ink">
                      <Lock className="size-4 text-red" />
                      <span>限时测验防作弊锁已开启</span>
                    </div>
                    <p className="text-xs leading-relaxed text-ink-muted">
                      当前存在进行中的限时测验，交卷前已锁定苏格拉底助教提问与新会话创建，请独立完成作答。
                    </p>
                  </div>
                ) : null}

                {socratic.messages.length === 0 ? (
                  <div className="space-y-2.5" data-testid="socratic-empty-state">
                    <p className="text-xs text-ink-muted">
                      绝不直接剧透答案，用四步启发提问带你亲手推导出结论。写下你的卡壳点，或试试示范开场白：
                    </p>
                    <div className="flex flex-col gap-2" aria-label="苏格拉底示范提问">
                      {SOCRATIC_QUICK_STARTERS.map((q) => (
                        <Button
                          key={q}
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={effectiveExamLocked}
                          className="min-h-9 h-auto w-full justify-start whitespace-normal px-3 py-2 text-left text-xs"
                          onClick={() => {
                            composerRef.current?.setDraft(q);
                            void socratic.handleSend(q, false);
                          }}
                        >
                          {q}
                        </Button>
                      ))}
                    </div>
                  </div>
                ) : (() => {
                  const lastIdx = socratic.messages.length - 1;
                  const lastMsg = socratic.messages[lastIdx];
                  const streamingTailId =
                    socratic.status === "streaming" && lastMsg?.role === "assistant"
                      ? lastMsg.id
                      : null;
                  return socratic.messages.map((msg) => (
                    <SocraticMessageItem
                      key={msg.id}
                      message={msg}
                      isStreaming={streamingTailId !== null && msg.id === streamingTailId}
                      isSaved={Boolean(socratic.savedNotes[msg.id])}
                      onPreviewImage={setPreviewImage}
                      onFollowUp={handleSocraticFollowUp}
                      onSaveNote={handleSocraticSaveNote}
                    />
                  ));
                })()}

                {socratic.lastStreamError ? (
                  <div
                    role="alert"
                    data-testid="tutor-stream-error-alert"
                    className="space-y-2 rounded-sm border border-red/40 bg-paper-shade/60 p-3 text-xs text-ink"
                  >
                    <div className="flex items-center gap-1.5 font-medium text-red">
                      <AlertCircle className="size-4 shrink-0" />
                      <span>发送失败，已保留你的输入草稿</span>
                    </div>
                    <p className="text-ink-muted">{socratic.lastStreamError}</p>
                    {socratic.lastStreamErrorIsVision ? (
                      <p className="text-ink-muted" data-testid="tutor-vision-fallback-hint">
                        当前模型暂不支持识图，你可以移除图片继续纯文本提问，或在右上角 AI 设置中切换支持视觉的模型。
                      </p>
                    ) : null}
                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      {socratic.lastStreamErrorIsVision && socratic.lastAttachmentsCount > 0 ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          data-testid="tutor-remove-image-retry-btn"
                          disabled={socratic.status === "streaming" || effectiveExamLocked}
                          onClick={() => {
                            composerRef.current?.clearAttachments?.();
                            socratic.retryLastSend(true);
                          }}
                        >
                          <X className="size-3.5" />
                          <span>
                            {socratic.lastDraftText.trim() ? "移除图片并纯文本重发" : "移除图片"}
                          </span>
                        </Button>
                      ) : null}
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={socratic.status === "streaming" || effectiveExamLocked}
                        data-testid="tutor-retry-send-btn"
                        onClick={() => socratic.retryLastSend(false)}
                      >
                        <RotateCcw className="size-3.5" />
                        <span>重新发送</span>
                      </Button>
                    </div>
                  </div>
                ) : null}
              </MessageScrollerContent>
            </MessageScrollerViewport>
            <MessageScrollerButton />
          </MessageScroller>
        </MessageScrollerProvider>
      ) : (
        <MessageScrollerProvider>
        <MessageScroller
          data-testid="global-assistant-scroller"
          className="relative flex min-h-0 flex-1 flex-col"
        >
          <MessageScrollerViewport className="px-4 py-3">
            <MessageScrollerContent
              role="log"
              aria-live="polite"
              aria-relevant="additions text"
              aria-busy={status === "streaming"}
              className="flex flex-col gap-3 p-0 pb-12"
            >
              {isExamLocked ? (
                <div
                  role="alert"
                  data-testid="global-assistant-exam-locked"
                  className="space-y-2 rounded-sm border border-line bg-paper-shade/50 p-3.5 text-ink"
                >
                  <div className="flex items-center gap-2 font-hand text-sm font-bold text-ink">
                    <Lock className="size-4 text-red" />
                    <span>限时测验进行中 · 全局助手已锁定</span>
                  </div>
                  <p className="text-xs leading-relaxed text-ink-muted">
                    {EXAM_LOCK_ERROR_MESSAGES["zh-CN"]}
                  </p>
                </div>
              ) : null}

              {turns.length === 0 &&
              resultCards.length === 0 &&
              runCitations.length === 0 &&
              pendingActions.length === 0 ? (
                <div className="space-y-2.5">
                  <p className="text-xs text-ink-muted">
                    跨页切换不中断会话，已自动感知当前「{sectionLabel}」上下文。试试直接提问：
                  </p>
                  <div className="flex flex-col gap-2" aria-label="快捷上下文提问">
                    {quickPromptItems.map((item) => (
                      <Button
                        key={item.id}
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={isExamLocked}
                        data-testid={
                          item.source === "custom"
                            ? `assistant-quick-custom-template-${item.templateId}`
                            : undefined
                        }
                        className="min-h-9 h-auto w-full items-start justify-between gap-2 whitespace-normal px-3 py-2 text-left text-xs"
                        onClick={() => {
                          if (item.source === "custom" && item.templateId) {
                            recordPromptTemplateUse(item.templateId);
                          }
                          composerRef.current?.setDraft(item.prompt);
                          void handleSend(item.prompt);
                        }}
                      >
                        <span className="min-w-0 flex-1">{item.label}</span>
                        {item.source === "custom" && item.command ? (
                          <Badge variant="secondary" className="shrink-0 font-mono text-xs">
                            /{item.command}
                          </Badge>
                        ) : null}
                      </Button>
                    ))}
                  </div>
                </div>
              ) : null}

              {turns.length === 0 && traceSteps.length > 0 ? (
                <AgentExecutionTrace steps={traceSteps} isRunning={status === "streaming"} />
              ) : null}

              {turns.map((turn, idx) => {
                const isLatestAssistant =
                  turn.role === "assistant" && idx === turns.length - 1;
                const precedingUserTurn =
                  turn.role === "assistant" && idx > 0 && turns[idx - 1]?.role === "user"
                    ? turns[idx - 1]
                    : undefined;
                const precedingUserPrompt =
                  turn.role === "assistant"
                    ? turn.inputMessage || precedingUserTurn?.content || lastPrompt
                    : "";
                const precedingUserAttachments = precedingUserTurn?.attachments;
                const isHighlightedRun =
                  Boolean(highlightedRunId) && turn.runId === highlightedRunId;

                return (
                  <AssistantTurnItem
                    key={turn.id}
                    turn={turn}
                    isLatestAssistant={isLatestAssistant}
                    isStreaming={isLatestAssistant && status === "streaming"}
                    isBusy={status === "streaming" || status === "submitted"}
                    precedingUserPrompt={precedingUserPrompt}
                    precedingUserAttachments={precedingUserAttachments}
                    isHighlightedRun={isHighlightedRun}
                    isExamLocked={isExamLocked}
                    role={role}
                    locale={locale}
                    invokingActionId={invokingActionId}
                    cardActionStates={cardActionStates}
                    latestRunCitations={isLatestAssistant ? runCitations : undefined}
                    latestTraceSteps={isLatestAssistant ? traceSteps : undefined}
                    latestResultCards={isLatestAssistant ? resultCards : undefined}
                    latestAgentContext={isLatestAssistant ? currentAgentContext : null}
                    onSelectSource={handleSelectSource}
                    onCopyReply={handleCopyReply}
                    onEditAndResend={handleEditAndResend}
                    onRegenerate={handleRegenerateTurn}
                    onSaveAsTemplate={canUseStaffHub ? handleSaveMessageAsTemplate : undefined}
                    onPreviewImage={setPreviewImage}
                    onPreviewDocument={setPreviewDocument}
                    onFollowUp={handleFollowUp}
                    onCardAction={handleGenUICardAction}
                  />
                );
              })}

              {standaloneSources.length > 0 ? (
                <AgentSourcesBar sources={standaloneSources} onSelectSource={handleSelectSource} />
              ) : null}

              {turns.length === 0 && resultCards.length > 0 ? (
                <ErrorBoundary
                  scope="assistant-standalone-genui-cards"
                  variant="section"
                  title="结构化卡片加载失败"
                  description="卡片模块加载异常，请点击重试。"
                  resetKeys={[resultCards.length]}
                >
                  <Suspense fallback={<AssistantCardsLoadingFallback />}>
                    <LazyAgentGenUICards
                      cards={resultCards}
                      invokingActionId={invokingActionId}
                      cardActionStates={cardActionStates}
                      onFollowUp={handleFollowUp}
                      onCardAction={handleGenUICardAction}
                    />
                  </Suspense>
                </ErrorBoundary>
              ) : null}

              {pendingActions.length > 0 ? (
                <div className="flex flex-col gap-3" aria-live="polite" data-agent-hitl-list="true">
                  {pendingActions.map((act) => (
                    <div
                      key={act.id}
                      data-hitl-action-id={act.id}
                      className={
                        highlightedActionId === act.id
                          ? "rounded-sm ring-2 ring-marker/70 ring-offset-2 ring-offset-paper"
                          : undefined
                      }
                    >
                      <AgentHitlActionCard
                        action={act}
                        role={role}
                        locale={locale}
                        onUpdated={handleActionStateUpdate}
                      />
                    </div>
                  ))}
                </div>
              ) : null}

              {errorState ? (
                <div
                  role="alert"
                  data-testid="inline-ai-error-card"
                  data-error-kind={errorKind ?? "generic"}
                  data-error-code={errorState.code ?? ""}
                  className="space-y-2.5 rounded-sm border border-line bg-paper p-3.5 text-ink"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex items-start gap-2.5">
                      {errorKind === "exam-locked" ? (
                        <Lock className="mt-0.5 size-4 shrink-0 text-marker" />
                      ) : errorKind === "quota-byok" ? (
                        quotaGuidance?.showByokCta ? (
                          <KeyRound className="mt-0.5 size-4 shrink-0 text-marker" />
                        ) : (
                          <Clock className="mt-0.5 size-4 shrink-0 text-marker" />
                        )
                      ) : (
                        <AlertTriangle className="mt-0.5 size-4 shrink-0 text-red" />
                      )}
                      <div className="space-y-1">
                        <p className="font-hand text-sm font-bold text-ink">
                          {errorKind === "exam-locked"
                            ? "限时测验进行中 · AI 助手已锁定"
                            : errorKind === "quota-byok" && quotaGuidance
                              ? quotaGuidance.title
                              : errorKind === "scope-conflict"
                                ? "当前孩子上下文已切换 · 会话已自动重置"
                                : "AI 助手响应异常"}
                        </p>
                        <p className="text-xs leading-relaxed text-ink-muted">
                          {errorKind === "exam-locked"
                            ? errorState.message || EXAM_LOCK_ERROR_MESSAGES["zh-CN"]
                            : errorKind === "quota-byok" && quotaGuidance
                              ? quotaGuidance.description
                              : errorState.message}
                        </p>
                        {errorKind === "quota-byok" && quotaGuidance?.resetLabel ? (
                          <p
                            data-testid="inline-ai-quota-reset"
                            className="text-xs font-medium text-ink"
                          >
                            预计重置时间：{quotaGuidance.resetLabel}
                          </p>
                        ) : null}
                        {errorKind === "quota-byok" && expansionSubmittedMsg ? (
                          <p
                            data-testid="inline-ai-expansion-feedback"
                            className="flex items-center gap-1.5 text-xs font-medium text-ink"
                          >
                            <CheckCircle2 className="size-3.5 shrink-0 text-marker" />
                            <span>{expansionSubmittedMsg}</span>
                          </p>
                        ) : null}
                        {isVisionModelUnsupportedError(errorState) ? (
                          <p
                            data-testid="assistant-vision-fallback-hint"
                            className="text-xs leading-relaxed text-ink"
                          >
                            当前模型暂不支持识图，你可以移除图片继续纯文本提问，或在 AI 设置中切换支持视觉的模型。
                          </p>
                        ) : null}
                        {errorState.code || errorState.requestId ? (
                          <p className="font-mono text-xs text-ink-muted">
                            {errorState.code ? `错误码：${errorState.code}` : ""}
                            {errorState.code && errorState.requestId ? " · " : ""}
                            {errorState.requestId ? `追踪号：${errorState.requestId}` : ""}
                          </p>
                        ) : null}
                      </div>
                    </div>

                    <Stamp
                      text={
                        errorKind === "exam-locked"
                          ? "测验锁定中"
                          : errorKind === "quota-byok" && quotaGuidance
                            ? quotaGuidance.stampText
                            : errorKind === "scope-conflict"
                              ? "范围冲突"
                              : "提示"
                      }
                      shape="rect"
                      ink={
                        errorKind === "generic" || errorKind === "scope-conflict"
                          ? "red"
                          : "ink-you"
                      }
                      w={84}
                      h={26}
                      tilt={-2}
                      seed={`inline-ai-err-${errorKind ?? "generic"}`}
                    />
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {errorKind === "exam-locked" ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setErrorState(null);
                          setStatus("ready");
                        }}
                      >
                        知道了，先完成并提交测验
                      </Button>
                    ) : errorKind === "quota-byok" && quotaGuidance ? (
                      <>
                        {quotaGuidance.showAdminManageCta ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="default"
                            data-testid="inline-ai-admin-quota-btn"
                            onClick={openByokRecovery}
                          >
                            <SlidersHorizontal className="size-3.5" />
                            <span>管理配额与模型</span>
                          </Button>
                        ) : null}
                        {quotaGuidance.showExpansionCta ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="default"
                            data-testid="inline-ai-request-expansion-btn"
                            disabled={expansionSubmitting}
                            onClick={() => void handleRequestQuotaExpansion()}
                          >
                            <Send className="size-3.5" />
                            <span>{expansionSubmitting ? "提交中..." : "向学校申请扩容"}</span>
                          </Button>
                        ) : null}
                        {quotaGuidance.showFamilyPackCta && role === "parent" ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            data-testid="inline-ai-family-pack-btn"
                            onClick={() => void handleOpenFamilyPackDialog()}
                          >
                            <ShoppingBag className="size-3.5" />
                            <span>购买家庭 AI 加量包</span>
                          </Button>
                        ) : null}
                        {quotaGuidance.showNotifyParentCta && role === "student" ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            data-testid="inline-ai-notify-parent-btn"
                            disabled={notifyingParent}
                            onClick={() => void handleNotifyParentForFamilyPack()}
                          >
                            <BellRing className="size-3.5" />
                            <span>{notifyingParent ? "通知中..." : "邀请家长开通家庭加量包"}</span>
                          </Button>
                        ) : null}
                        {quotaGuidance.showByokCta ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            data-testid="inline-ai-byok-trigger"
                            onClick={openByokRecovery}
                          >
                            <KeyRound className="size-3.5" />
                            <span>配置个人模型密钥</span>
                          </Button>
                        ) : null}
                        {lastPrompt ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => void handleSend(lastPrompt)}
                          >
                            <RefreshCw className="size-3.5" />
                            <span>重试上次提问</span>
                          </Button>
                        ) : null}
                      </>
                    ) : (
                      <>
                        {isVisionModelUnsupportedError(errorState) &&
                        lastAttachmentsRef.current.length > 0 &&
                        lastPrompt ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="default"
                            data-testid="assistant-remove-image-retry-btn"
                            onClick={() => {
                              lastAttachmentsRef.current = [];
                              void handleSend(lastPrompt, [], lastDocumentsRef.current);
                            }}
                          >
                            <X className="size-3.5" />
                            <span>移除图片并纯文本重发</span>
                          </Button>
                        ) : null}
                        {retryableRunId || lastPrompt ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            data-testid="inline-ai-retry-btn"
                            disabled={isExamLocked || status === "streaming"}
                            onClick={() => {
                              if (
                                usePersistentAgent &&
                                retryableRunId &&
                                errorKind !== "scope-conflict"
                              ) {
                                void handleRetryAgentRun(
                                  retryableRunId,
                                  lastPrompt,
                                  lastAttachmentsRef.current,
                                );
                              } else if (lastPrompt) {
                                void handleSend(
                                  lastPrompt,
                                  lastAttachmentsRef.current,
                                  lastDocumentsRef.current,
                                );
                              }
                            }}
                          >
                            <RefreshCw className="size-3.5" />
                            <span>重试</span>
                          </Button>
                        ) : null}
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            setErrorState(null);
                            setStatus("ready");
                          }}
                        >
                          关闭提示
                        </Button>
                      </>
                    )}
                  </div>
                </div>
              ) : null}
            </MessageScrollerContent>
          </MessageScrollerViewport>
          <MessageScrollerButton />
          <AssistantStreamAutoScroll
            pendingActionCount={pendingActions.length}
            hasError={Boolean(errorState)}
          />
        </MessageScroller>
      </MessageScrollerProvider>
      )}
      </div>

      {/* 底部输入区：独立 AssistantComposer 隔离击键与斜杠/@ 引用态 */}
      <AssistantComposer
        ref={composerRef}
        role={role}
        locale={locale}
        sectionLabel={sectionLabel}
        status={activeStatus}
        isExamLocked={effectiveExamLocked}
        isSandbox={isSandbox}
        customTemplates={customTemplates}
        prioritySlashIntents={prioritySlashIntents}
        studentId={studentId}
        pageEntities={entities}
        manualEntities={manualEntities}
        onAttachEntity={handleAttachManualEntity}
        onRemoveEntity={handleRemoveManualEntity}
        onPreviewImage={setPreviewImage}
        onPreviewDocument={setPreviewDocument}
        onSubmitPrompt={handleComposerSubmit}
        onStop={isSocraticMode ? handleSocraticStop : handleStop}
        onSteerActiveRun={handleSteerActiveRun}
        isSteering={isSteering}
        queuedFollowUps={queuedFollowUps}
        onEnqueueFollowUp={handleEnqueueFollowUp}
        onEditQueuedFollowUp={handleEditQueuedFollowUp}
        onRemoveQueuedFollowUp={handleRemoveQueuedFollowUp}
        onClearQueuedFollowUps={handleClearQueuedFollowUps}
        onSendQueuedFollowUpNow={handleSendQueuedFollowUpNow}
        onOpenInstructionsManager={canUseStaffHub ? openInstructionsManager : undefined}
        socraticMode={isSocraticMode}
        onRequestSocraticHint={handleRequestSocraticHint}
      />
      </div>

      <Dialog
        open={Boolean(previewImage)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setPreviewImage(null);
        }}
      >
        <DialogContent
          data-testid="assistant-image-lightbox"
          className="max-w-3xl p-4 sm:p-5"
        >
          <DialogHeader>
            <DialogTitle className="truncate font-hand text-base text-ink">
              {activePreviewImage?.name || (locale === "en" ? "Image preview" : "题目图片预览")}
            </DialogTitle>
            <DialogDescription className="sr-only">
              {locale === "en" ? "Full-size image attachment preview" : "查看已上传图片的高清大图"}
            </DialogDescription>
          </DialogHeader>
          {activePreviewImage ? (
            <div className="flex justify-center pt-1">
              <img
                src={activePreviewImage.dataUrl}
                alt={
                  activePreviewImage.name ||
                  (locale === "en" ? "Image preview" : "题目图片大图预览")
                }
                className="max-h-[75vh] max-w-full rounded-sm object-contain"
              />
            </div>
          ) : null}
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(previewDocument)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setPreviewDocument(null);
        }}
      >
        <DialogContent
          data-testid="assistant-document-preview-dialog"
          className="max-w-3xl p-4 sm:p-5"
        >
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 pr-6 font-hand text-base text-ink">
              <span className="truncate">
                {activePreviewDocument?.name ||
                  (locale === "en" ? "Document preview" : "教学文档提取摘要")}
              </span>
              {activePreviewDocument ? (
                <Badge variant="outline" className="shrink-0 text-xs font-medium">
                  {formatDocumentKindLabel(activePreviewDocument.kind)}
                </Badge>
              ) : null}
            </DialogTitle>
            <DialogDescription className="text-xs text-ink-muted">
              {activePreviewDocument ? (
                <>
                  {activePreviewDocument.sizeLabel ? `${activePreviewDocument.sizeLabel} · ` : ""}
                  {locale === "en"
                    ? `${activePreviewDocument.charCount.toLocaleString()} extracted characters`
                    : `已提取 ${activePreviewDocument.charCount.toLocaleString()} 字符`}
                  {activePreviewDocument.pageCount
                    ? locale === "en"
                      ? ` · ${activePreviewDocument.pageCount} page(s)`
                      : ` · 共 ${activePreviewDocument.pageCount} 页`
                    : ""}
                  {activePreviewDocument.encoding === "gb18030"
                    ? locale === "en"
                      ? " · GB18030 decoded"
                      : " · GB18030 自动解码"
                    : ""}
                  {activePreviewDocument.truncated
                    ? locale === "en"
                      ? " · Trimmed to fit chat context budget"
                      : " · 已按对话上下文预算自动裁剪"
                    : ""}
                </>
              ) : locale === "en" ? (
                "Extracted text summary from attached document"
              ) : (
                "查看从教学文档中提取的文本摘要"
              )}
            </DialogDescription>
          </DialogHeader>
          {activePreviewDocument ? (
            <ScrollCueContainer
              direction="vertical"
              showScrollButtons={false}
              className="mt-2 max-h-[65vh] rounded-sm border border-line-soft bg-paper-shade/40"
              viewportClassName="p-3.5"
            >
              <pre
                data-testid="assistant-document-preview-text"
                className="whitespace-pre-wrap break-words font-sans text-xs leading-6 text-ink sm:text-sm"
              >
                {activePreviewDocument.extractedText}
              </pre>
            </ScrollCueContainer>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );

  if (isMobileViewport) {
    return (
      <Dialog
        open={open}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) onClose();
        }}
      >
        <DialogContent
          showCloseButton={false}
          aria-label="全局个人 AI 助手宽屏专注工作区"
          data-testid="global-personal-assistant"
          data-state={open ? "open" : "closed"}
          data-layout-mode="workspace"
          data-role={role}
          data-active-tab={activeTab ?? sectionLabel}
          className="flex h-[94dvh] max-h-[94dvh] w-[calc(100vw-1rem)] max-w-2xl flex-col gap-0 p-0 text-ink sm:max-w-2xl print:hidden"
        >
          <DialogTitle className="sr-only">全局个人助手</DialogTitle>
          <DialogDescription className="sr-only">
            跨页连续对话与待审批操作工作区
          </DialogDescription>
          {panelBody}
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <section
      ref={desktopAsideRef}
      tabIndex={-1}
      inert={!open}
      role={open ? "dialog" : undefined}
      aria-modal={open ? true : undefined}
      aria-label="全局个人 AI 助手宽屏专注工作区"
      aria-hidden={!open}
      data-testid="global-personal-assistant"
      data-state={open ? "open" : "closed"}
      data-layout-mode="workspace"
      data-role={role}
      data-active-tab={activeTab ?? sectionLabel}
      className={
        open
          ? "absolute inset-x-0 top-0 bottom-0 z-30 flex min-h-[calc(100svh-var(--app-shell-top-offset,var(--app-shell-header-height,53px)))] flex-col bg-paper-shade text-ink opacity-100 outline-none transition-[opacity] duration-200 motion-reduce:transition-none print:hidden"
          : "sticky top-[var(--app-shell-top-offset,var(--app-shell-header-height,53px))] z-10 flex h-[calc(100svh-var(--app-shell-top-offset,var(--app-shell-header-height,53px)))] w-0 max-w-0 shrink-0 flex-col overflow-hidden border-l-0 bg-paper text-ink opacity-0 pointer-events-none outline-none transition-[width,opacity] duration-200 motion-reduce:transition-none print:hidden"
      }
    >
      <div
        className={
          open
            ? "sticky top-[var(--app-shell-top-offset,var(--app-shell-header-height,53px))] mx-auto flex h-[calc(100svh-var(--app-shell-top-offset,var(--app-shell-header-height,53px)))] w-full max-w-5xl min-h-0 flex-col border-x border-line-soft bg-paper shadow-sm"
            : "flex h-full w-full min-h-0 flex-1 flex-col"
        }
      >
        {panelBody}
      </div>
    </section>
  );
}
