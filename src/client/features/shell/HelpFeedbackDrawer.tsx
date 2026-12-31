import {
  type ClipboardEvent,
  type DragEvent,
  type SyntheticEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AlertCircle,
  BookOpen,
  Check,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  Eye,
  HelpCircle,
  History,
  Image as ImageIcon,
  Keyboard,
  Loader2,
  MessageSquarePlus,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  ShieldAlert,
  Sparkles,
  Trash2,
  Upload,
  Wifi,
  WifiOff,
} from "lucide-react";
import type { AuthUser, WorkspaceRole } from "@shared/types";
import {
  buildSafeDiagnosticSnapshot,
  fetchMyFeedbackApi,
  formatDiagnosticSummaryText,
  submitUserFeedbackApi,
  uploadFeedbackAttachmentApi,
  type FeedbackAttachment,
  type ObservabilityFeedbackSummary,
  type UserFeedbackCategory,
  type UserFeedbackStatus,
  type UserFeedbackTicket,
} from "@/api";
import { useI18n } from "@/core";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Paper } from "@/components/ui/paper";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { toast } from "@/components/ui/sonner";
import { Stamp } from "@/components/ui/stamp";
import { WorkspacePageView } from "./WorkspaceRouteContext";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import {
  deriveTeacherOnboardingAutoCompletion,
  KEYBOARD_SHORTCUTS,
  loadTeacherOnboardingProgress,
  mergeTeacherOnboardingProgress,
  resolveTeacherOnboardingChecklist,
  saveTeacherOnboardingProgress,
  searchHelpArticles,
  type TeacherOnboardingWorkspaceSignals,
} from "./help-content";

export type HelpFeedbackTab = "guide" | "shortcuts" | "feedback";
export type HelpFeedbackSubView = "submit" | "mine";

export function shouldShowHelpShortcutsTab(
  role: WorkspaceRole,
  userRole?: AuthUser["role"] | string | null,
): boolean {
  return role === "teacher" || userRole === "admin";
}

export function resolveHelpFeedbackTab(
  requestedTab: HelpFeedbackTab,
  role: WorkspaceRole,
  userRole?: AuthUser["role"] | string | null,
): HelpFeedbackTab {
  if (requestedTab === "shortcuts" && !shouldShowHelpShortcutsTab(role, userRole)) {
    return "guide";
  }
  return requestedTab;
}

export const FEEDBACK_MAX_ATTACHMENTS = 3;
export const FEEDBACK_MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024; // 5 MiB
export const FEEDBACK_MY_PAGE_SIZE = 20;
export const FEEDBACK_ALLOWED_IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
]);

export type FeedbackImageValidationError = "invalid_format" | "too_large";

export function validateFeedbackImageFile(
  file: Pick<File, "name" | "type" | "size">,
): FeedbackImageValidationError | null {
  const mime = (file.type || "").toLowerCase().trim();
  const lowerName = (file.name || "").toLowerCase().trim();
  if (
    lowerName.endsWith(".svg") ||
    lowerName.endsWith(".svgz") ||
    lowerName.endsWith(".html") ||
    lowerName.endsWith(".htm") ||
    lowerName.endsWith(".js") ||
    !FEEDBACK_ALLOWED_IMAGE_TYPES.has(mime)
  ) {
    return "invalid_format";
  }
  if (file.size <= 0 || file.size > FEEDBACK_MAX_ATTACHMENT_BYTES) {
    return "too_large";
  }
  return null;
}

function formatAttachmentBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 KB";
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatTicketTime(iso?: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso.slice(0, 16);
  return date.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

interface DraftFeedbackAttachment {
  localId: string;
  file: File;
  previewUrl: string;
  status: "uploading" | "uploaded" | "error";
  errorMessage?: string;
  uploaded?: FeedbackAttachment;
}

export interface HelpFeedbackDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialTab?: HelpFeedbackTab;
  initialFeedbackSubView?: HelpFeedbackSubView;
  highlightedFeedbackId?: string | null;
  tabRequestId?: number;
  role: WorkspaceRole;
  user: AuthUser;
  activeTab: string;
  onSelectTab: (tabId: string) => void;
  isSandbox: boolean;
  onUpgradeToAuth?: () => void;
  isOnline: boolean;
  offlineQueueCount: number;
  teacherOnboardingSignals?: TeacherOnboardingWorkspaceSignals | null;
}

const ROLE_VISUAL_META: Record<
  WorkspaceRole,
  {
    badgeLabel: string;
    subtitle: string;
    stampInk: "ink-you" | "green" | "marker";
    accentClass: string;
    accentBorder: string;
  }
> = {
  teacher: {
    badgeLabel: "教师端指南",
    subtitle: "开班初始化清单、课堂批改与弱网同步支持",
    stampInk: "ink-you",
    accentClass: "text-ink-you",
    accentBorder: "border-ink-you/30 bg-ink-you/5",
  },
  student: {
    badgeLabel: "学生端指南",
    subtitle: "清爽无干扰的作业提交、错题复习与专注学习帮助",
    stampInk: "green",
    accentClass: "text-green",
    accentBorder: "border-green/30 bg-green/5",
  },
  parent: {
    badgeLabel: "家长端指南",
    subtitle: "温暖省心的伴学手账、成长周报与家校沟通指南",
    stampInk: "marker",
    accentClass: "text-marker",
    accentBorder: "border-marker/30 bg-marker/5",
  },
};

const FEEDBACK_CATEGORIES: Array<{
  value: UserFeedbackCategory;
  label: string;
  hint: string;
}> = [
  { value: "bug", label: "功能异常", hint: "页面报错、按钮无响应或数据展示异常" },
  { value: "suggestion", label: "体验建议", hint: "希望优化流程、补充功能或改进文案" },
  { value: "network_sync", label: "网络同步问题", hint: "校园弱网、断网暂存或队列同步异常" },
];

export function HelpFeedbackDrawer({
  open,
  onOpenChange,
  initialTab = "guide",
  initialFeedbackSubView = "submit",
  highlightedFeedbackId = null,
  tabRequestId = 0,
  role,
  user,
  activeTab,
  onSelectTab,
  isSandbox,
  onUpgradeToAuth,
  isOnline,
  offlineQueueCount,
  teacherOnboardingSignals = null,
}: HelpFeedbackDrawerProps) {
  const { locale, t } = useI18n();
  const showShortcutsTab = shouldShowHelpShortcutsTab(role, user.role);
  const [tab, setTab] = useState<HelpFeedbackTab>(() =>
    resolveHelpFeedbackTab(initialTab, role, user.role),
  );
  const activeDrawerTab = resolveHelpFeedbackTab(tab, role, user.role);
  const [feedbackSubView, setFeedbackSubView] =
    useState<HelpFeedbackSubView>(initialFeedbackSubView);
  const [focusedTicketId, setFocusedTicketId] = useState<string | null>(highlightedFeedbackId);
  const [searchQuery, setSearchQuery] = useState("");
  const [onboardingProgress, setOnboardingProgress] = useState<Record<string, boolean>>(() =>
    role === "teacher" ? loadTeacherOnboardingProgress(user.id, user.schoolId) : {},
  );
  const [showOnboarding, setShowOnboarding] = useState(true);

  // Feedback submit form state
  const [category, setCategory] = useState<UserFeedbackCategory>("bug");
  const [description, setDescription] = useState("");
  const [includeDiagnostics, setIncludeDiagnostics] = useState(true);
  const [showDiagPreview, setShowDiagPreview] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [copiedDiag, setCopiedDiag] = useState(false);
  const [receiptCode, setReceiptCode] = useState<string | null>(null);
  const [lastCreatedTicketId, setLastCreatedTicketId] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  // Screenshot attachment drafts state
  const [draftAttachments, setDraftAttachments] = useState<DraftFeedbackAttachment[]>([]);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const previewUrlsRef = useRef<Set<string>>(new Set());

  // "My Feedback" list state
  const [mineStatusFilter, setMineStatusFilter] = useState<"all" | UserFeedbackStatus>("all");
  const [mineItems, setMineItems] = useState<UserFeedbackTicket[]>([]);
  const [mineTotal, setMineTotal] = useState(0);
  const [mineSummary, setMineSummary] = useState<ObservabilityFeedbackSummary | null>(null);
  const [loadingMine, setLoadingMine] = useState(false);
  const [loadingMoreMine, setLoadingMoreMine] = useState(false);
  const [mineError, setMineError] = useState<string | null>(null);
  const mineAbortRef = useRef<AbortController | null>(null);

  // Safe image preview dialog state
  const [previewAttachment, setPreviewAttachment] = useState<{
    url: string;
    filename: string;
    size?: number;
  } | null>(null);

  useEffect(() => {
    if (!open) return;
    setTab(resolveHelpFeedbackTab(initialTab, role, user.role));
    if (initialTab === "feedback") {
      setFeedbackSubView(initialFeedbackSubView);
      setFocusedTicketId(highlightedFeedbackId ?? null);
    }
  }, [open, initialTab, initialFeedbackSubView, highlightedFeedbackId, tabRequestId, role, user.role]);

  useEffect(() => {
    if (role === "teacher") {
      setOnboardingProgress(loadTeacherOnboardingProgress(user.id, user.schoolId));
    }
  }, [role, user.id, user.schoolId]);

  // Cleanup local object URLs on unmount
  useEffect(() => {
    const urls = previewUrlsRef.current;
    return () => {
      for (const u of urls) {
        URL.revokeObjectURL(u);
      }
      urls.clear();
    };
  }, []);

  const loadMyFeedback = useCallback(
    async (opts?: { append?: boolean; offset?: number }) => {
      if (isSandbox) return;
      const append = opts?.append ?? false;
      const offset = opts?.offset ?? 0;

      mineAbortRef.current?.abort();
      const controller = new AbortController();
      mineAbortRef.current = controller;

      if (append) {
        setLoadingMoreMine(true);
      } else {
        setLoadingMine(true);
        setMineError(null);
      }

      try {
        const res = await fetchMyFeedbackApi(
          {
            status: mineStatusFilter,
            limit: FEEDBACK_MY_PAGE_SIZE,
            offset,
          },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        const nextItems = res.items ?? [];
        setMineItems((prev) => (append ? [...prev, ...nextItems] : nextItems));
        setMineTotal(res.total ?? nextItems.length);
        setMineSummary(res.summary ?? null);
      } catch (err) {
        if (controller.signal.aborted) return;
        const msg = err instanceof Error ? err.message : t.feedback.mineLoadError;
        setMineError(msg);
      } finally {
        if (!controller.signal.aborted) {
          setLoadingMine(false);
          setLoadingMoreMine(false);
        }
      }
    },
    [isSandbox, mineStatusFilter, t],
  );

  useEffect(() => {
    if (!open || activeDrawerTab !== "feedback" || feedbackSubView !== "mine" || isSandbox) return;
    void loadMyFeedback({ append: false, offset: 0 });
    return () => {
      mineAbortRef.current?.abort();
    };
  }, [open, activeDrawerTab, feedbackSubView, isSandbox, loadMyFeedback]);

  const visual = ROLE_VISUAL_META[role];

  const searchResults = useMemo(
    () => searchHelpArticles(role, activeTab, searchQuery),
    [role, activeTab, searchQuery],
  );

  const diagnosticSnapshot = useMemo(
    () =>
      buildSafeDiagnosticSnapshot({
        role,
        activeTab,
        isOnline,
        offlineQueueCount,
        locale,
      }),
    [role, activeTab, isOnline, offlineQueueCount, locale],
  );

  const onboardingChecklist = useMemo(() => {
    if (role !== "teacher") {
      return { items: [], completedCount: 0, totalCount: 0 };
    }
    const autoCompleted = deriveTeacherOnboardingAutoCompletion(teacherOnboardingSignals);
    const mergedProgress = mergeTeacherOnboardingProgress(onboardingProgress, autoCompleted);
    return resolveTeacherOnboardingChecklist(
      onboardingProgress,
      teacherOnboardingSignals,
      mergedProgress,
    );
  }, [role, onboardingProgress, teacherOnboardingSignals]);

  const formatStatusLabel = useCallback(
    (status: UserFeedbackStatus): string => {
      switch (status) {
        case "open":
          return t.feedback.statusOpen;
        case "in_progress":
          return t.feedback.statusInProgress;
        case "resolved":
          return t.feedback.statusResolved;
        case "closed":
          return t.feedback.statusClosed;
      }
    },
    [t],
  );

  const formatCategoryLabel = useCallback((cat: UserFeedbackCategory): string => {
    const found = FEEDBACK_CATEGORIES.find((c) => c.value === cat);
    return found ? found.label : cat;
  }, []);

  const handleToggleOnboardingStep = useCallback(
    (stepId: string, checked: boolean) => {
      setOnboardingProgress((prev) => {
        const next = { ...prev, [stepId]: checked };
        saveTeacherOnboardingProgress(user.id, user.schoolId, next);
        return next;
      });
    },
    [user.id, user.schoolId],
  );

  const handleCopyDiagnostics = useCallback(async () => {
    const text = formatDiagnosticSummaryText(diagnosticSnapshot);
    try {
      await navigator.clipboard.writeText(text);
      setCopiedDiag(true);
      toast.success("已复制脱敏诊断摘要到剪贴板");
      window.setTimeout(() => setCopiedDiag(false), 2000);
    } catch {
      toast.error("复制失败，请手动展开诊断摘要复制");
    }
  }, [diagnosticSnapshot]);

  const uploadSingleDraft = useCallback(async (localId: string, file: File) => {
    setDraftAttachments((prev) =>
      prev.map((item) =>
        item.localId === localId
          ? { ...item, status: "uploading", errorMessage: undefined }
          : item,
      ),
    );
    try {
      const res = await uploadFeedbackAttachmentApi(file);
      setDraftAttachments((prev) =>
        prev.map((item) =>
          item.localId === localId
            ? { ...item, status: "uploaded", uploaded: res.attachment, errorMessage: undefined }
            : item,
        ),
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : t.feedback.uploadFailedBadge;
      setDraftAttachments((prev) =>
        prev.map((item) =>
          item.localId === localId ? { ...item, status: "error", errorMessage: msg } : item,
        ),
      );
    }
  }, [t]);

  const handleAddFiles = useCallback(
    (incomingFiles: File[]) => {
      if (isSandbox) {
        toast.info(t.feedback.sandboxDegradedHint);
        return;
      }
      if (incomingFiles.length === 0) return;

      setAttachmentError(null);
      const remainingSlots = FEEDBACK_MAX_ATTACHMENTS - draftAttachments.length;
      if (remainingSlots <= 0) {
        setAttachmentError(t.feedback.maxCountErr);
        return;
      }

      const accepted: DraftFeedbackAttachment[] = [];
      let firstError: string | null = null;

      for (const file of incomingFiles) {
        if (accepted.length >= remainingSlots) {
          firstError = firstError ?? t.feedback.maxCountErr;
          break;
        }
        const validationErr = validateFeedbackImageFile(file);
        if (validationErr === "invalid_format") {
          firstError = firstError ?? t.feedback.invalidFormatErr;
          continue;
        }
        if (validationErr === "too_large") {
          firstError = firstError ?? t.feedback.tooLargeErr;
          continue;
        }
        const previewUrl = URL.createObjectURL(file);
        previewUrlsRef.current.add(previewUrl);
        accepted.push({
          localId: `draft_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
          file,
          previewUrl,
          status: "uploading",
        });
      }

      if (firstError) {
        setAttachmentError(firstError);
      }
      if (accepted.length === 0) return;

      setDraftAttachments((prev) => [...prev, ...accepted]);
      for (const item of accepted) {
        void uploadSingleDraft(item.localId, item.file);
      }
    },
    [draftAttachments.length, isSandbox, t, uploadSingleDraft],
  );

  const handleRemoveDraftAttachment = useCallback((localId: string) => {
    setDraftAttachments((prev) => {
      const target = prev.find((item) => item.localId === localId);
      if (target) {
        URL.revokeObjectURL(target.previewUrl);
        previewUrlsRef.current.delete(target.previewUrl);
      }
      return prev.filter((item) => item.localId !== localId);
    });
    setAttachmentError(null);
  }, []);

  const handlePasteScreenshot = useCallback(
    (e: ClipboardEvent<HTMLElement>) => {
      if (isSandbox) return;
      const items = e.clipboardData?.items;
      if (!items || items.length === 0) return;
      const pastedImages: File[] = [];
      for (let i = 0; i < items.length; i += 1) {
        const clipItem = items[i];
        if (clipItem.kind === "file" && clipItem.type.startsWith("image/")) {
          const f = clipItem.getAsFile();
          if (f) {
            const ext =
              f.type === "image/jpeg" ? "jpg" : f.type === "image/webp" ? "webp" : "png";
            const namedFile =
              f.name && f.name !== "image.png"
                ? f
                : new File([f], `screenshot-${Date.now()}.${ext}`, { type: f.type });
            pastedImages.push(namedFile);
          }
        }
      }
      if (pastedImages.length > 0) {
        e.preventDefault();
        handleAddFiles(pastedImages);
      }
    },
    [handleAddFiles, isSandbox],
  );

  const handleDropFiles = useCallback(
    (e: DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      setDragActive(false);
      if (isSandbox) return;
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (files.length > 0) {
        handleAddFiles(files);
      }
    },
    [handleAddFiles, isSandbox],
  );

  const hasPendingOrFailedAttachments = useMemo(
    () => draftAttachments.some((item) => item.status !== "uploaded"),
    [draftAttachments],
  );

  const handleSubmitFeedback = async (e: SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (isSandbox) {
      toast.info(t.feedback.sandboxDegradedHint);
      return;
    }
    const trimmed = description.trim();
    if (!trimmed) {
      setSubmitError("请简要描述您遇到的问题或改进建议");
      return;
    }
    if (hasPendingOrFailedAttachments) {
      setSubmitError(t.feedback.pendingUploadSubmitHint);
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    try {
      const attachmentIds = draftAttachments
        .map((item) => item.uploaded?.id)
        .filter((id): id is string => Boolean(id));

      const res = await submitUserFeedbackApi({
        category,
        description: trimmed,
        diagnostics: includeDiagnostics
          ? (diagnosticSnapshot as unknown as Record<string, unknown>)
          : undefined,
        attachmentIds: attachmentIds.length > 0 ? attachmentIds : undefined,
      });
      setReceiptCode(res.receiptCode);
      setLastCreatedTicketId(res.feedback?.id ?? null);
      setDescription("");
      for (const item of draftAttachments) {
        URL.revokeObjectURL(item.previewUrl);
        previewUrlsRef.current.delete(item.previewUrl);
      }
      setDraftAttachments([]);
      setAttachmentError(null);
      toast.success(`反馈已提交，回执编号：${res.receiptCode}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "提交反馈失败，请稍后重试";
      setSubmitError(msg);
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <WorkspacePageView
        open={open}
        onClose={() => onOpenChange(false)}
        subviewId="help-feedback"
        subtab={activeDrawerTab}
        testId="help-feedback-drawer"
        dataRole={role}
        breadcrumbLabel="帮助中心与问题反馈"
        title="帮助中心与问题反馈"
        description={visual.subtitle}
        icon={<HelpCircle className={`size-5 ${visual.accentClass}`} aria-hidden="true" />}
        isDirty={Boolean(description.trim() || draftAttachments.length > 0)}
        dirtyConfirmTitle="反馈表单中有未提交内容，确认离开？"
        dirtyConfirmDescription="您已填写问题描述或上传了附件截图，离开后未提交的内容可能会丢失。"
        headerActions={
          <Stamp
            text={visual.badgeLabel}
            shape="rect"
            ink={visual.stampInk}
            w={88}
            h={26}
            tilt={-2}
            seed={`help-drawer-stamp-${role}`}
          />
        }
      >
        <Paper
          stock="paper"
          rules="none"
          seed={`help-feedback-drawer-${role}`}
          className="flex min-h-[60vh] flex-1 flex-col overflow-hidden p-0"
        >
          <Tabs
            value={activeDrawerTab}
            onValueChange={(v) =>
              setTab(resolveHelpFeedbackTab(v as HelpFeedbackTab, role, user.role))
            }
            className="flex min-h-0 flex-1 flex-col"
          >
            <div className="border-b border-line-soft bg-paper px-5 py-2.5">
              <TabsList
                className={`grid w-full ${showShortcutsTab ? "grid-cols-3" : "grid-cols-2"}`}
              >
                <TabsTrigger value="guide" data-testid="help-drawer-tab-guide">
                  <BookOpen className="mr-1.5 size-3.5" aria-hidden="true" />
                  <span>帮助指南</span>
                </TabsTrigger>
                {showShortcutsTab ? (
                  <TabsTrigger value="shortcuts" data-testid="help-drawer-tab-shortcuts">
                    <Keyboard className="mr-1.5 size-3.5" aria-hidden="true" />
                    <span>快捷键速查</span>
                  </TabsTrigger>
                ) : null}
                <TabsTrigger value="feedback" data-testid="help-drawer-tab-feedback">
                  <MessageSquarePlus className="mr-1.5 size-3.5" aria-hidden="true" />
                  <span>问题反馈</span>
                </TabsTrigger>
              </TabsList>
            </div>

            {/* 1. 帮助指南 */}
            <TabsContent
              value="guide"
              className="mt-0 flex min-h-0 flex-1 flex-col overflow-hidden"
            >
              <div className="border-b border-line-soft bg-paper px-5 py-3">
                <div className="relative">
                  <Search
                    className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-muted"
                    aria-hidden="true"
                  />
                  <Input
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="搜索操作指南、常见问题（如：批改、交作业、弱网、401、建班）..."
                    className="pl-9"
                    data-testid="help-drawer-search-input"
                    aria-label="搜索帮助指南与常见问题"
                  />
                </div>
              </div>

              <ScrollArea className="min-h-0 flex-1 px-5 py-4">
                <div className="space-y-4 pb-6">
                  {/* 教师开班初始化与核心教学流程检查清单（随时可重新唤起） */}
                  {role === "teacher" && !searchQuery.trim() ? (
                    <Paper
                      stock="ledger"
                      rules="none"
                      seed="teacher-onboarding-checklist-card"
                      data-testid="teacher-onboarding-checklist"
                      className={`space-y-3 border p-4 ${visual.accentBorder}`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <ClipboardCheck className="size-4 text-ink-you" aria-hidden="true" />
                          <h3 className="font-hand text-base font-bold text-ink">
                            教师开班初始化检查清单
                          </h3>
                          <Badge
                            variant="outline"
                            disableInk
                            className="tabular-nums"
                            data-testid="teacher-onboarding-progress-badge"
                          >
                            {onboardingChecklist.completedCount} / {onboardingChecklist.totalCount}
                          </Badge>
                        </div>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => setShowOnboarding((prev) => !prev)}
                        >
                          {showOnboarding ? "收起清单" : "展开清单"}
                        </Button>
                      </div>
                      {showOnboarding ? (
                        <div className="space-y-2.5">
                          {onboardingChecklist.items.map(({ step, checked, isAutoDetected }) => (
                            <div
                              key={step.id}
                              data-testid={`teacher-onboarding-step-${step.id}`}
                              data-checked={checked ? "true" : "false"}
                              className="flex items-start justify-between gap-3 rounded-md border border-line-soft bg-paper/80 p-2.5"
                            >
                              <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5">
                                <Checkbox
                                  checked={checked}
                                  disableInk
                                  seed={`teacher-onboarding-check-${step.id}`}
                                  data-testid={`teacher-onboarding-checkbox-${step.id}`}
                                  onCheckedChange={(v) =>
                                    handleToggleOnboardingStep(step.id, Boolean(v))
                                  }
                                  className="mt-0.5"
                                />
                                <div className="min-w-0 flex-1">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <p
                                      data-testid={`teacher-onboarding-title-${step.id}`}
                                      className={`text-sm font-medium ${
                                        checked ? "text-ink-muted line-through" : "text-ink"
                                      }`}
                                    >
                                      {step.title}
                                    </p>
                                    {isAutoDetected ? (
                                      <Badge
                                        variant="secondary"
                                        disableInk
                                        className="h-5 px-1.5 text-xs font-normal"
                                        data-testid={`teacher-onboarding-auto-${step.id}`}
                                      >
                                        已自动检测
                                      </Badge>
                                    ) : null}
                                  </div>
                                  <p className="mt-0.5 text-xs leading-relaxed text-ink-muted">
                                    {step.description}
                                  </p>
                                </div>
                              </label>
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                className="shrink-0"
                                onClick={() => {
                                  onSelectTab(step.targetTab);
                                  onOpenChange(false);
                                }}
                              >
                                {step.actionLabel}
                              </Button>
                            </div>
                          ))}
                        </div>
                      ) : null}
                    </Paper>
                  ) : null}

                  {/* 检索/推荐结果 */}
                  {searchResults.length === 0 ? (
                    <Paper
                      stock="paper"
                      seed="help-empty-result"
                      className="space-y-3 p-6 text-center"
                    >
                      <p className="text-sm font-medium text-ink">
                        未找到与「{searchQuery}」匹配的指南条目
                      </p>
                      <p className="text-xs text-ink-muted">
                        您可以尝试换一个关键词，或直接切换至「问题反馈」页签联系技术支持。
                      </p>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => setTab("feedback")}
                      >
                        <MessageSquarePlus className="mr-1.5 size-3.5" aria-hidden="true" />
                        <span>提交问题反馈</span>
                      </Button>
                    </Paper>
                  ) : (
                    <div className="space-y-3" data-testid="help-drawer-article-list">
                      {searchResults.map(({ article, isPinnedForTab }) => {
                        const kindLabel =
                          article.kind === "quickstart"
                            ? "快速入门"
                            : article.kind === "faq"
                              ? "高频 FAQ"
                              : "";
                        return (
                          <Paper
                            key={article.id}
                            stock="paper"
                            rules="none"
                            seed={`help-art-${article.id}`}
                            data-testid={`help-article-${article.id}`}
                            className="space-y-2.5 border border-line-soft p-4"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-1.5">
                                {isPinnedForTab ? (
                                  <Badge
                                    variant="default"
                                    disableInk
                                    className="text-xs"
                                    data-testid={`help-article-pinned-${article.id}`}
                                  >
                                    <Sparkles className="mr-1 size-3" aria-hidden="true" />
                                    当前活页推荐
                                  </Badge>
                                ) : null}
                                {kindLabel ? (
                                  <Badge
                                    variant="outline"
                                    disableInk
                                    className="text-xs"
                                    data-testid={`help-article-kind-${article.id}`}
                                  >
                                    {kindLabel}
                                  </Badge>
                                ) : null}
                              </div>
                              {article.targetTab && article.targetTab !== activeTab ? (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => {
                                    onSelectTab(article.targetTab!);
                                    onOpenChange(false);
                                  }}
                                >
                                  前往对应活页
                                </Button>
                              ) : null}
                            </div>
                            <h4 className="font-hand text-base font-bold text-ink">
                              {article.title}
                            </h4>
                            <p className="text-xs leading-relaxed text-ink-muted">
                              {article.summary}
                            </p>
                            <ol className="list-decimal space-y-1 pl-4 text-xs leading-relaxed text-ink">
                              {article.steps.map((step, idx) => (
                                <li key={idx}>{step}</li>
                              ))}
                            </ol>
                          </Paper>
                        );
                      })}
                    </div>
                  )}
                </div>
              </ScrollArea>
            </TabsContent>

            {/* 2. 快捷键速查（仅教师与管理员展示） */}
            {showShortcutsTab ? (
              <TabsContent
                value="shortcuts"
                className="mt-0 flex min-h-0 flex-1 flex-col overflow-hidden"
              >
                <ScrollArea className="min-h-0 flex-1 px-5 py-4">
                  <div className="space-y-3 pb-6" data-testid="help-drawer-shortcuts-list">
                    <p className="text-xs text-ink-muted">
                      以下全局快捷键在三端桌面工作台通用（macOS 使用 ⌘ 键，Windows / Linux 使用 Ctrl 键）：
                    </p>
                    {KEYBOARD_SHORTCUTS.filter((sc) => sc.roles.includes(role)).map((sc) => (
                      <Paper
                        key={sc.id}
                        stock="paper"
                        seed={`shortcut-${sc.id}`}
                        className="flex flex-wrap items-center justify-between gap-3 border border-line-soft p-3.5"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-semibold text-ink">{sc.label}</p>
                          <p className="mt-0.5 text-xs text-ink-muted">{sc.description}</p>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          {sc.keys.map((k, idx) => (
                            <kbd
                              key={idx}
                              className="inline-flex min-w-7 items-center justify-center rounded border border-line bg-paper-shade px-2 py-1 font-mono text-xs font-bold text-ink shadow-xs"
                            >
                              {k}
                            </kbd>
                          ))}
                        </div>
                      </Paper>
                    ))}
                  </div>
                </ScrollArea>
              </TabsContent>
            ) : null}

            {/* 3. 问题反馈（提交反馈 / 我的反馈 子视图闭环） */}
            <TabsContent
              value="feedback"
              className="mt-0 flex min-h-0 flex-1 flex-col overflow-hidden"
            >
              <div className="flex items-center justify-between gap-2 border-b border-line-soft bg-paper px-5 py-2.5">
                <div
                  className="inline-flex rounded-md border border-line-soft bg-paper-shade/60 p-0.5"
                  role="tablist"
                  aria-label="反馈子视图"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={feedbackSubView === "submit"}
                    data-testid="feedback-subview-submit"
                    onClick={() => setFeedbackSubView("submit")}
                    className={`inline-flex items-center gap-1.5 rounded px-3 py-1.5 text-xs font-semibold transition-[color,background-color,transform] active:scale-[0.98] motion-reduce:active:scale-100 [[data-motion=reduced]_&]:active:scale-100 ${
                      feedbackSubView === "submit"
                        ? "bg-paper text-ink shadow-xs"
                        : "text-ink-muted hover:text-ink"
                    }`}
                  >
                    <MessageSquarePlus className="size-3.5" aria-hidden="true" />
                    <span>{t.feedback.submitSubTab}</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={feedbackSubView === "mine"}
                    data-testid="feedback-subview-mine"
                    onClick={() => setFeedbackSubView("mine")}
                    className={`inline-flex items-center gap-1.5 rounded px-3 py-1.5 text-xs font-semibold transition-[color,background-color,transform] active:scale-[0.98] motion-reduce:active:scale-100 [[data-motion=reduced]_&]:active:scale-100 ${
                      feedbackSubView === "mine"
                        ? "bg-paper text-ink shadow-xs"
                        : "text-ink-muted hover:text-ink"
                    }`}
                  >
                    <History className="size-3.5" aria-hidden="true" />
                    <span>{t.feedback.mineSubTab}</span>
                    {!isSandbox && mineSummary && mineSummary.total > 0 ? (
                      <Badge variant="secondary" className="ml-0.5 px-1.5 py-0 text-xs tabular-nums">
                        {mineSummary.total}
                      </Badge>
                    ) : null}
                  </button>
                </div>
              </div>

              <ScrollArea className="min-h-0 flex-1 px-5 py-4">
                <div className="space-y-4 pb-6">
                  {isSandbox ? (
                    <Alert data-testid="help-feedback-sandbox-notice">
                      <Eye className="size-4" aria-hidden="true" />
                      <AlertTitle>当前为 30 秒只读沙盒模式</AlertTitle>
                      <AlertDescription className="mt-1 space-y-2 text-xs">
                        <p>{t.feedback.sandboxDegradedHint}</p>
                        {onUpgradeToAuth ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              onOpenChange(false);
                              onUpgradeToAuth();
                            }}
                          >
                            登录正式账号提交反馈
                          </Button>
                        ) : null}
                      </AlertDescription>
                    </Alert>
                  ) : null}

                  {feedbackSubView === "submit" ? (
                    <>
                      {receiptCode ? (
                        <Paper
                          stock="ledger"
                          rules="none"
                          seed="feedback-receipt-card"
                          data-testid="help-feedback-receipt"
                          className="space-y-3 border border-green/40 bg-green/5 p-4"
                        >
                          <div className="flex items-center gap-2 text-green">
                            <CheckCircle2 className="size-5" aria-hidden="true" />
                            <h4 className="font-hand text-base font-bold">感谢反馈，已生成受理回执</h4>
                          </div>
                          <p className="text-xs text-ink">
                            您的反馈已安全送达本校管理员运维台，管理员处理后将通过站内通知及时同步进展。
                          </p>
                          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line-soft bg-paper px-3 py-2">
                            <span className="text-xs text-ink-muted">回执编号：</span>
                            <code
                              className="font-mono text-sm font-bold text-ink"
                              data-testid="help-feedback-receipt-code"
                            >
                              {receiptCode}
                            </code>
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <Button
                              type="button"
                              size="sm"
                              data-testid="feedback-receipt-view-mine"
                              onClick={() => {
                                setFocusedTicketId(lastCreatedTicketId);
                                setFeedbackSubView("mine");
                              }}
                            >
                              <History className="mr-1.5 size-3.5" aria-hidden="true" />
                              <span>{t.feedback.viewMineCta}</span>
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => setReceiptCode(null)}
                            >
                              继续提交新反馈
                            </Button>
                          </div>
                        </Paper>
                      ) : null}

                      <form
                        onSubmit={handleSubmitFeedback}
                        onPaste={handlePasteScreenshot}
                        className="space-y-4"
                      >
                        <div className="space-y-2">
                          <Label className="text-sm font-semibold text-ink">问题类型</Label>
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                            {FEEDBACK_CATEGORIES.map((item) => {
                              const selected = category === item.value;
                              return (
                                <button
                                  key={item.value}
                                  type="button"
                                  data-testid={`feedback-category-${item.value}`}
                                  onClick={() => setCategory(item.value)}
                                  className={`rounded-md border p-2.5 text-left transition-[color,background-color,border-color,transform] active:scale-[0.98] motion-reduce:active:scale-100 [[data-motion=reduced]_&]:active:scale-100 ${
                                    selected
                                      ? "border-ink bg-paper-shade font-medium text-ink"
                                      : "border-line-soft bg-paper text-ink-muted hover:border-line hover:text-ink"
                                  }`}
                                >
                                  <div className="text-sm font-semibold">{item.label}</div>
                                  <div className="mt-0.5 text-xs leading-snug text-ink-muted">
                                    {item.hint}
                                  </div>
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        <div className="space-y-2">
                          <div className="flex items-center justify-between">
                            <Label
                              htmlFor="help-feedback-desc"
                              className="text-sm font-semibold text-ink"
                            >
                              问题描述或建议
                            </Label>
                            <span className="text-xs tabular-nums text-ink-muted">
                              {description.length} / 2000
                            </span>
                          </div>
                          <Textarea
                            id="help-feedback-desc"
                            data-testid="help-feedback-description"
                            value={description}
                            onChange={(e) => setDescription(e.target.value.slice(0, 2000))}
                            rows={5}
                            placeholder="请简述您正在进行的操作、看到的提示或希望改进的地方（支持直接 Ctrl+V / ⌘+V 粘贴截图）..."
                            disabled={submitting || isSandbox}
                          />
                        </div>

                        {/* 截图附件上传区（粘贴 / 拖拽 / 选图 + 隐私脱敏提示） */}
                        <div className="space-y-2" data-testid="feedback-attachments-section">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <Label className="text-sm font-semibold text-ink">
                              {t.feedback.attachmentsLabel}
                            </Label>
                            <span className="text-xs tabular-nums text-ink-muted">
                              {draftAttachments.length} / {FEEDBACK_MAX_ATTACHMENTS}
                            </span>
                          </div>

                          <div
                            data-testid="feedback-privacy-warning"
                            className="flex items-center gap-2 rounded-md border border-marker/40 bg-marker/10 px-3 py-2 text-xs text-ink"
                          >
                            <ShieldAlert
                              className="size-4 shrink-0 text-marker"
                              aria-hidden="true"
                            />
                            <span>{t.feedback.privacyWarning}</span>
                          </div>

                          <div
                            onDragOver={(e) => {
                              e.preventDefault();
                              if (!isSandbox) setDragActive(true);
                            }}
                            onDragLeave={() => setDragActive(false)}
                            onDrop={handleDropFiles}
                            className={`rounded-md border border-dashed p-3.5 text-center transition-colors ${
                              isSandbox
                                ? "cursor-not-allowed border-line-soft bg-paper-shade/40 opacity-65"
                                : dragActive
                                  ? "border-ink bg-paper-shade"
                                  : "border-line bg-paper/70 hover:border-ink/60"
                            }`}
                          >
                            <input
                              ref={fileInputRef}
                              type="file"
                              accept="image/png,image/jpeg,image/webp"
                              multiple
                              disabled={
                                isSandbox ||
                                submitting ||
                                draftAttachments.length >= FEEDBACK_MAX_ATTACHMENTS
                              }
                              data-testid="feedback-attachment-file-input"
                              className="hidden"
                              onChange={(e) => {
                                const selected = Array.from(e.target.files ?? []);
                                handleAddFiles(selected);
                                e.target.value = "";
                              }}
                            />
                            <div className="flex flex-col items-center gap-2 sm:flex-row sm:justify-between sm:text-left">
                              <div className="flex items-center gap-2 text-xs text-ink-muted">
                                <Upload className="size-4 shrink-0 text-ink" aria-hidden="true" />
                                <span>{t.feedback.attachmentsHint}</span>
                              </div>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={
                                  isSandbox ||
                                  submitting ||
                                  draftAttachments.length >= FEEDBACK_MAX_ATTACHMENTS
                                }
                                data-testid="feedback-attachment-select-btn"
                                onClick={() => fileInputRef.current?.click()}
                              >
                                <ImageIcon className="mr-1.5 size-3.5" aria-hidden="true" />
                                <span>{t.feedback.selectImagesBtn}</span>
                              </Button>
                            </div>
                          </div>

                          {attachmentError ? (
                            <div
                              role="alert"
                              data-testid="feedback-attachment-error"
                              className="flex items-center gap-2 rounded-md border border-red/40 bg-red/5 px-3 py-2 text-xs text-red"
                            >
                              <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
                              <span>{attachmentError}</span>
                            </div>
                          ) : null}

                          {draftAttachments.length > 0 ? (
                            <div
                              className="grid grid-cols-1 gap-2 sm:grid-cols-3"
                              data-testid="feedback-draft-attachments-list"
                            >
                              {draftAttachments.map((item) => (
                                <div
                                  key={item.localId}
                                  className="flex flex-col overflow-hidden rounded-md border border-line-soft bg-paper"
                                >
                                  <button
                                    type="button"
                                    className="relative h-24 w-full overflow-hidden bg-paper-shade text-left transition-transform active:scale-[0.98] motion-reduce:active:scale-100 [[data-motion=reduced]_&]:active:scale-100"
                                    onClick={() =>
                                      setPreviewAttachment({
                                        url: item.uploaded?.url || item.previewUrl,
                                        filename: item.file.name,
                                        size: item.file.size,
                                      })
                                    }
                                  >
                                    <img
                                      src={item.previewUrl}
                                      alt={item.file.name}
                                      className="h-full w-full object-cover"
                                    />
                                  </button>
                                  <div className="space-y-1.5 p-2 text-xs">
                                    <div className="truncate font-medium text-ink">
                                      {item.file.name}
                                    </div>
                                    <div className="flex items-center justify-between gap-1 text-ink-muted">
                                      <span className="tabular-nums">
                                        {formatAttachmentBytes(item.file.size)}
                                      </span>
                                      {item.status === "uploading" ? (
                                        <span className="inline-flex items-center gap-1 text-ink">
                                          <Loader2
                                            className="size-3 animate-spin"
                                            aria-hidden="true"
                                          />
                                          {t.feedback.uploadingBadge}
                                        </span>
                                      ) : item.status === "uploaded" ? (
                                        <span className="inline-flex items-center gap-1 text-green">
                                          <Check className="size-3" aria-hidden="true" />
                                          已上传
                                        </span>
                                      ) : (
                                        <span className="text-red">
                                          {t.feedback.uploadFailedBadge}
                                        </span>
                                      )}
                                    </div>
                                    {item.errorMessage ? (
                                      <p className="line-clamp-2 text-xs text-red">
                                        {item.errorMessage}
                                      </p>
                                    ) : null}
                                    <div className="flex items-center justify-end gap-1 pt-0.5">
                                      {item.status === "error" ? (
                                        <Button
                                          type="button"
                                          size="sm"
                                          variant="outline"
                                          data-testid={`feedback-attachment-retry-${item.localId}`}
                                          onClick={() =>
                                            void uploadSingleDraft(item.localId, item.file)
                                          }
                                        >
                                          <RotateCcw className="mr-1 size-3" aria-hidden="true" />
                                          {t.feedback.retryUploadBtn}
                                        </Button>
                                      ) : null}
                                      <Button
                                        type="button"
                                        size="sm"
                                        variant="ghost"
                                        data-testid={`feedback-attachment-remove-${item.localId}`}
                                        onClick={() => handleRemoveDraftAttachment(item.localId)}
                                      >
                                        <Trash2 className="mr-1 size-3" aria-hidden="true" />
                                        {t.feedback.removeAttachmentBtn}
                                      </Button>
                                    </div>
                                  </div>
                                </div>
                              ))}
                            </div>
                          ) : null}
                        </div>

                        {/* 诊断上下文开关与脱敏预览 */}
                        <Paper
                          stock="paper"
                          seed="feedback-diagnostics-box"
                          className="space-y-3 border border-line-soft p-3.5"
                        >
                          <label className="flex cursor-pointer items-start gap-2.5">
                            <Checkbox
                              checked={includeDiagnostics}
                              onCheckedChange={(v) => setIncludeDiagnostics(Boolean(v))}
                              data-testid="help-feedback-include-diagnostics"
                              className="mt-0.5"
                            />
                            <div className="min-w-0 flex-1">
                              <p className="text-sm font-medium text-ink">
                                附带安全脱敏的诊断上下文
                              </p>
                              <p className="mt-0.5 text-xs leading-relaxed text-ink-muted">
                                仅包含当前页面路由、角色、浏览器环境、最近 API 追踪号与离线队列条数；严禁且不会采集登录凭证、Cookie、个人 AI 密钥或学生隐私数据。
                              </p>
                            </div>
                          </label>

                          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="inline-flex items-center gap-1">
                                {isOnline ? (
                                  <Wifi className="size-3.5 text-green" aria-hidden="true" />
                                ) : (
                                  <WifiOff className="size-3.5 text-red" aria-hidden="true" />
                                )}
                                {isOnline ? "在线" : "离线"}
                              </span>
                              <span>·</span>
                              <span>待同步队列：{offlineQueueCount} 条</span>
                              {diagnosticSnapshot.lastRequestId ? (
                                <>
                                  <span>·</span>
                                  <code className="font-mono text-ink">
                                    req:{diagnosticSnapshot.lastRequestId}
                                  </code>
                                </>
                              ) : null}
                            </div>
                            <div className="flex items-center gap-1.5">
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                onClick={() => setShowDiagPreview((prev) => !prev)}
                              >
                                {showDiagPreview ? "收起详情" : "预览内容"}
                              </Button>
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                data-testid="help-feedback-copy-diagnostics"
                                onClick={() => void handleCopyDiagnostics()}
                              >
                                {copiedDiag ? (
                                  <Check className="mr-1 size-3.5 text-green" aria-hidden="true" />
                                ) : (
                                  <Copy className="mr-1 size-3.5" aria-hidden="true" />
                                )}
                                <span>{copiedDiag ? "已复制" : "一键复制诊断摘要"}</span>
                              </Button>
                            </div>
                          </div>

                          {showDiagPreview ? (
                            <>
                              <Separator />
                              <pre className="max-h-40 overflow-auto rounded bg-paper-shade p-2.5 font-mono text-xs text-ink">
                                {JSON.stringify(diagnosticSnapshot, null, 2)}
                              </pre>
                            </>
                          ) : null}
                        </Paper>

                        {submitError ? (
                          <div
                            role="alert"
                            className="flex items-center gap-2 rounded-md border border-red/40 bg-red/5 px-3 py-2 text-xs text-red"
                          >
                            <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
                            <span>{submitError}</span>
                          </div>
                        ) : null}

                        <div className="flex items-center justify-end gap-2">
                          <Button
                            type="button"
                            variant="outline"
                            onClick={() => onOpenChange(false)}
                          >
                            关闭
                          </Button>
                          <Button
                            type="submit"
                            disabled={
                              submitting ||
                              isSandbox ||
                              !description.trim() ||
                              hasPendingOrFailedAttachments
                            }
                            data-testid="help-feedback-submit-btn"
                          >
                            <Send className="mr-1.5 size-3.5" aria-hidden="true" />
                            <span>{submitting ? "正在提交..." : "提交反馈"}</span>
                          </Button>
                        </div>
                      </form>
                    </>
                  ) : (
                    /* 我的反馈子视图 */
                    <div className="space-y-4" data-testid="feedback-mine-view">
                      {!isSandbox ? (
                        <>
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                              {(
                                [
                                  { value: "all", label: t.feedback.statusAll },
                                  { value: "open", label: t.feedback.statusOpen },
                                  { value: "in_progress", label: t.feedback.statusInProgress },
                                  { value: "resolved", label: t.feedback.statusResolved },
                                  { value: "closed", label: t.feedback.statusClosed },
                                ] as const
                              ).map((opt) => (
                                <Button
                                  key={opt.value}
                                  type="button"
                                  size="sm"
                                  variant={mineStatusFilter === opt.value ? "default" : "outline"}
                                  data-testid={`feedback-mine-filter-${opt.value}`}
                                  onClick={() => setMineStatusFilter(opt.value)}
                                >
                                  {opt.label}
                                </Button>
                              ))}
                            </div>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              disabled={loadingMine}
                              onClick={() => void loadMyFeedback({ append: false, offset: 0 })}
                            >
                              <RefreshCw
                                className={`mr-1 size-3.5 ${loadingMine ? "animate-spin" : ""}`}
                                aria-hidden="true"
                              />
                              <span>{t.feedback.refreshBtn}</span>
                            </Button>
                          </div>

                          {mineError ? (
                            <Paper
                              stock="paper"
                              seed="feedback-mine-error"
                              className="space-y-2 border border-red/40 bg-red/5 p-4 text-xs text-red"
                            >
                              <p>{mineError}</p>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => void loadMyFeedback({ append: false, offset: 0 })}
                              >
                                {t.feedback.retryUploadBtn}
                              </Button>
                            </Paper>
                          ) : loadingMine && mineItems.length === 0 ? (
                            <div className="flex items-center justify-center gap-2 py-10 text-xs text-ink-muted">
                              <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                              <span>正在加载您的历史反馈...</span>
                            </div>
                          ) : mineItems.length === 0 ? (
                            <Paper
                              stock="paper"
                              seed="feedback-mine-empty"
                              className="space-y-3 border border-line-soft p-6 text-center"
                            >
                              <p className="text-sm font-semibold text-ink">
                                {t.feedback.mineEmptyTitle}
                              </p>
                              <p className="text-xs text-ink-muted">
                                {t.feedback.mineEmptyDesc}
                              </p>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => setFeedbackSubView("submit")}
                              >
                                <MessageSquarePlus className="mr-1.5 size-3.5" aria-hidden="true" />
                                <span>{t.feedback.submitSubTab}</span>
                              </Button>
                            </Paper>
                          ) : (
                            <div className="space-y-3" data-testid="feedback-mine-list">
                              {mineItems.map((ticket) => {
                                const isHighlighted = focusedTicketId === ticket.id;
                                return (
                                  <Paper
                                    key={ticket.id}
                                    stock="paper"
                                    seed={`my-feedback-${ticket.id}`}
                                    data-testid={`feedback-mine-item-${ticket.id}`}
                                    className={`space-y-2.5 border p-4 ${
                                      isHighlighted
                                        ? "border-ink ring-2 ring-ink/20"
                                        : "border-line-soft"
                                    }`}
                                  >
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                      <div className="flex flex-wrap items-center gap-1.5">
                                        <code className="font-mono text-xs font-bold text-ink">
                                          {ticket.receiptCode}
                                        </code>
                                        <Badge variant="outline" className="text-xs">
                                          {formatCategoryLabel(ticket.category)}
                                        </Badge>
                                        <Badge
                                          variant={
                                            ticket.status === "resolved"
                                              ? "default"
                                              : ticket.status === "open"
                                                ? "destructive"
                                                : "secondary"
                                          }
                                          className="text-xs"
                                        >
                                          {formatStatusLabel(ticket.status)}
                                        </Badge>
                                      </div>
                                      <span className="text-xs tabular-nums text-ink-muted">
                                        {formatTicketTime(ticket.createdAt)}
                                      </span>
                                    </div>

                                    <p className="whitespace-pre-wrap text-sm leading-relaxed text-ink">
                                      {ticket.description}
                                    </p>

                                    {ticket.attachments && ticket.attachments.length > 0 ? (
                                      <div className="flex flex-wrap items-center gap-2 pt-1">
                                        {ticket.attachments.map((att) => (
                                          <button
                                            key={att.id}
                                            type="button"
                                            data-testid={`feedback-mine-att-${att.id}`}
                                            onClick={() =>
                                              setPreviewAttachment({
                                                url: att.url,
                                                filename: att.filename,
                                                size: att.size,
                                              })
                                            }
                                            className="group overflow-hidden rounded border border-line-soft bg-paper-shade text-left transition-[border-color,transform] hover:border-ink active:scale-[0.98] motion-reduce:active:scale-100 [[data-motion=reduced]_&]:active:scale-100"
                                          >
                                            <img
                                              src={att.url}
                                              alt={att.filename}
                                              loading="lazy"
                                              className="h-16 w-24 object-cover"
                                            />
                                          </button>
                                        ))}
                                      </div>
                                    ) : null}

                                    {ticket.resolutionNote ? (
                                      <div
                                        data-testid={`feedback-mine-resolution-${ticket.id}`}
                                        className="rounded-md border border-green/35 bg-green/5 p-3 text-xs"
                                      >
                                        <div className="flex items-center justify-between gap-2 font-semibold text-green">
                                          <span>{t.feedback.resolutionNoteLabel}</span>
                                          <span className="font-normal tabular-nums text-ink-muted">
                                            {t.feedback.updatedAtLabel}{" "}
                                            {formatTicketTime(ticket.updatedAt)}
                                          </span>
                                        </div>
                                        <p className="mt-1 whitespace-pre-wrap leading-relaxed text-ink">
                                          {ticket.resolutionNote}
                                        </p>
                                      </div>
                                    ) : null}
                                  </Paper>
                                );
                              })}

                              {mineItems.length < mineTotal ? (
                                <div className="flex justify-center pt-2">
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    disabled={loadingMoreMine}
                                    onClick={() =>
                                      void loadMyFeedback({
                                        append: true,
                                        offset: mineItems.length,
                                      })
                                    }
                                  >
                                    {loadingMoreMine ? (
                                      <Loader2
                                        className="mr-1.5 size-3.5 animate-spin"
                                        aria-hidden="true"
                                      />
                                    ) : null}
                                    <span>{t.feedback.loadMoreBtn}</span>
                                  </Button>
                                </div>
                              ) : null}
                            </div>
                          )}
                        </>
                      ) : null}
                    </div>
                  )}
                </div>
              </ScrollArea>
            </TabsContent>
          </Tabs>
        </Paper>
      </WorkspacePageView>

      <Dialog
        open={Boolean(previewAttachment)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setPreviewAttachment(null);
        }}
      >
        <DialogContent className="sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>{t.feedback.previewTitle}</DialogTitle>
            <DialogDescription className="truncate text-xs">
              {previewAttachment?.filename}
              {previewAttachment?.size
                ? ` · ${formatAttachmentBytes(previewAttachment.size)}`
                : ""}
            </DialogDescription>
          </DialogHeader>
          {previewAttachment ? (
            <div className="flex max-h-[70vh] items-center justify-center overflow-auto rounded-md border border-line-soft bg-paper-shade p-2">
              <img
                src={previewAttachment.url}
                alt={previewAttachment.filename}
                className="max-h-[65vh] w-auto max-w-full rounded object-contain"
              />
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}
