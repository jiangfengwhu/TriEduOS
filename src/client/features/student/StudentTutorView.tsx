import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  BookmarkCheck,
  BookmarkPlus,
  Camera,
  History,
  ImagePlus,
  Lightbulb,
  Lock,
  Mic,
  MicOff,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
  X,
  ZoomIn,
} from "lucide-react";
import {
  EXAM_IN_PROGRESS_AI_LOCKED_CODE,
  isExamInProgressAILockedError,
} from "@shared/error-codes";
import type {
  TutorMessageItem,
  TutorScaffoldStage,
  TutorSessionItem,
} from "@shared/types";
import {
  createStudentMistake,
  createTutorSession,
  deleteTutorSession,
  fetchTutorSessionDetail,
  listTutorSessions,
  streamTutorMessage,
} from "@/api";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Bubble, BubbleContent, BubbleGroup } from "@/components/ui/bubble";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@/components/ui/message-scroller";
import { Paper } from "@/components/ui/paper";
import { RichMarkdownMath } from "@/components/ui/rich-markdown-math";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
import * as PromptInputPrimitive from "@/components/ui/prompt-input";
import {
  PromptInput,
  PromptInputBody,
  PromptInputFooter,
  PromptInputSubmit,
  PromptInputTextarea,
  PromptInputTools,
} from "@/components/ui/prompt-input";
import { Seal } from "@/components/ui/seal";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { toast } from "@/components/ui/sonner";
import { Stamp } from "@/components/ui/stamp";
import { StickyNote, StickyNoteContent, StickyNoteTitle } from "@/components/ui/sticky-note";
import { AgentGenUICards } from "@/features/agent/AgentGenUICards";
import { ReadAloudButton } from "@/features/shared/ReadAloudButton";
import { useSpeechRecognition } from "@/hooks/useSpeechRecognition";
import {
  appendTranscriptText,
  buildMultimodalRequestFields,
  CHAT_IMAGE_ACCEPT_ATTR,
  DEFAULT_MAX_CHAT_IMAGE_COUNT,
  extractImageFilesFromDataTransfer,
  formatAttachmentSize,
  getDefaultImagePrompt,
  isVisionModelUnsupportedError,
  prepareChatImageAttachment,
  requestStopReadAloud,
  toAttachmentPayloads,
  type ChatImageAttachment,
} from "@/lib/chat-attachments";
import {
  formatShortDate,
  useStudentSandboxWriteGuard,
  type TutorLaunchContext,
} from "./shared";

/**
 * 流式输出期间隐藏尚未闭合或已闭合的 <subject_tool>...</subject_tool> 原始指令块，
 * 完成后由服务端返回的标准 resultCards 渲染为交互式学科教具 GenUI 卡片。
 */
export function stripStreamingSubjectToolDirective(content: string): string {
  if (!content || !content.includes("<subject_tool")) return content;
  const withoutClosed = content.replace(/<subject_tool>[\s\S]*?<\/subject_tool>/g, "");
  const openIdx = withoutClosed.indexOf("<subject_tool");
  const cleaned = openIdx >= 0 ? withoutClosed.slice(0, openIdx) : withoutClosed;
  return cleaned.trimEnd();
}

export interface StudentTutorViewProps {
  variant?: "page" | "drawer";
  activeTab?: string;
  activeTabLabel?: string;
  examLocked?: boolean;
  launchContext?: TutorLaunchContext | null;
  onClearLaunchContext?: () => void;
  activeSessionId?: string | null;
  onActiveSessionChange?: (sessionId: string | null) => void;
}

const SUBJECT_OPTIONS = ["数学", "物理", "化学", "语文", "英语", "历史", "地理", "生物"] as const;

const SUBJECT_ALIAS_MAP: Record<string, (typeof SUBJECT_OPTIONS)[number]> = {
  math: "数学",
  mathematics: "数学",
  algebra: "数学",
  geometry: "数学",
  calculus: "数学",
  数学: "数学",
  physics: "物理",
  物理: "物理",
  chemistry: "化学",
  化学: "化学",
  chinese: "语文",
  literature: "语文",
  语文: "语文",
  english: "英语",
  英语: "英语",
  history: "历史",
  历史: "历史",
  geography: "地理",
  地理: "地理",
  biology: "生物",
  生物学: "生物",
  生物: "生物",
};

/**
 * 将后端学科编码、课程名或班级名规范化为学科下拉框的有效中文标签；
 * 未知但非空的学科名将被保留并动态挂载至下拉选项，避免 Select 空白渲染。
 */
export function normalizeTutorSubject(rawSubject?: string | null): string {
  const trimmed = (rawSubject ?? "").trim();
  if (!trimmed) return "数学";
  const lower = trimmed.toLowerCase();
  const exact = SUBJECT_ALIAS_MAP[lower];
  if (exact) return exact;
  for (const canonical of SUBJECT_OPTIONS) {
    if (trimmed.includes(canonical)) {
      return canonical;
    }
  }
  for (const [alias, canonical] of Object.entries(SUBJECT_ALIAS_MAP)) {
    if (/^[a-z]+$/.test(alias) && lower.includes(alias)) {
      return canonical;
    }
  }
  return trimmed;
}

const SCAFFOLD_STAGES: Array<{ id: TutorScaffoldStage; label: string }> = [
  { id: "understand", label: "1. 审题理解" },
  { id: "plan", label: "2. 思路规划" },
  { id: "derive", label: "3. 分步推导" },
  { id: "verify", label: "4. 检验反思" },
];

const QUICK_STARTERS = [
  "这道二次函数求最值我配完方总算错符号，能一步步问我吗？",
  "欧姆定律串联分压我老记混，请用生活例子启发我理解",
  "英语完形填空如何通过上下文逻辑排除干扰项？",
];

export function StudentTutorView({
  variant = "page",
  activeTab = "overview",
  activeTabLabel = "学习书桌",
  examLocked = false,
  launchContext,
  onClearLaunchContext,
  activeSessionId,
  onActiveSessionChange,
}: StudentTutorViewProps) {
  const { isSandbox, guardWrite } = useStudentSandboxWriteGuard();
  const [sessions, setSessions] = useState<TutorSessionItem[]>([]);
  const [activeSession, setActiveSession] = useState<TutorSessionItem | null>(null);
  const activeSessionRef = useRef<TutorSessionItem | null>(null);
  const activeSessionIdRef = useRef(activeSessionId);
  activeSessionIdRef.current = activeSessionId;
  const onActiveSessionChangeRef = useRef(onActiveSessionChange);
  onActiveSessionChangeRef.current = onActiveSessionChange;
  const loadSeqRef = useRef(0);
  const detailSeqRef = useRef(0);
  const isolatedByLaunchContextRef = useRef(false);
  const lastRequestHintRef = useRef(false);
  const [messages, setMessages] = useState<TutorMessageItem[]>([]);

  const setActiveSessionSync = useCallback((next: TutorSessionItem | null) => {
    activeSessionRef.current = next;
    setActiveSession(next);
  }, []);
  const [scaffoldStage, setScaffoldStage] = useState<TutorScaffoldStage>("understand");
  const [historyOpen, setHistoryOpen] = useState(false);

  const [subject, setSubject] = useState("数学");
  const [knowledgePoint, setKnowledgePoint] = useState("");
  const [contextSourceLabel, setContextSourceLabel] = useState<string | null>(null);
  const [contextExcerpt, setContextExcerpt] = useState<string | null>(null);
  const [contextPageSnippet, setContextPageSnippet] = useState<string | null>(null);
  const [serverExamLocked, setServerExamLocked] = useState(false);
  const [draft, setDraft] = useState("");
  const [attachments, setAttachments] = useState<ChatImageAttachment[]>([]);
  const attachmentsRef = useRef<ChatImageAttachment[]>(attachments);
  attachmentsRef.current = attachments;
  const [isDraggingImage, setIsDraggingImage] = useState(false);
  const [previewImage, setPreviewImage] = useState<{ dataUrl: string; name?: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const [status, setStatus] = useState<"ready" | "submitted" | "streaming" | "error">("ready");
  const [lastStreamError, setLastStreamError] = useState<string | null>(null);
  const [lastStreamErrorIsVision, setLastStreamErrorIsVision] = useState(false);
  const [savedNotes, setSavedNotes] = useState<Record<string, boolean>>({});
  const abortRef = useRef<AbortController | null>(null);
  const effectiveExamLocked = examLocked || serverExamLocked;

  const speech = useSpeechRecognition({
    locale: "zh-CN",
    disabled: effectiveExamLocked || status === "streaming",
    onStart: () => {
      requestStopReadAloud();
    },
    onFinalTranscript: (transcript) => {
      setDraft((prev) => appendTranscriptText(prev, transcript));
    },
  });

  const handleIncomingImageFiles = useCallback(
    async (files: File[]) => {
      if (effectiveExamLocked) {
        toast.warning("限时测验进行中，暂不可上传题目图片。");
        return;
      }
      if (!files || files.length === 0) return;
      if (files.length > DEFAULT_MAX_CHAT_IMAGE_COUNT) {
        toast.info("单轮提问最多附带 1 张图片，已为你选取第 1 张。");
      }
      const prepared = await prepareChatImageAttachment(files[0], { locale: "zh-CN" });
      if (!prepared.ok || !prepared.attachment) {
        toast.error(prepared.errorMessage || "图片格式或体积不符合要求，请重新选择。");
        return;
      }
      setAttachments([prepared.attachment]);
      setLastStreamError(null);
      setLastStreamErrorIsVision(false);
      if (prepared.compressed) {
        toast.info("已自动压缩高清照片，方便快速识别题目。");
      }
    },
    [effectiveExamLocked],
  );

  const handleRemoveAttachment = useCallback((id: string) => {
    setAttachments((prev) => prev.filter((item) => item.id !== id));
    setLastStreamErrorIsVision(false);
  }, []);

  const subjectSelectOptions = useMemo(() => {
    const options: string[] = [...SUBJECT_OPTIONS];
    if (subject && !options.includes(subject)) {
      options.unshift(subject);
    }
    return options;
  }, [subject]);

  const loadSessions = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    try {
      const res = await listTutorSessions();
      if (seq !== loadSeqRef.current) return;
      const list = res.sessions ?? [];
      setSessions(list);
      if (list.length > 0 && !activeSessionRef.current && !isolatedByLaunchContextRef.current) {
        const preferredId = activeSessionIdRef.current;
        const preferred =
          (preferredId ? list.find((s) => s.id === preferredId) : null) ?? list[0];
        setActiveSessionSync(preferred);
        onActiveSessionChangeRef.current?.(preferred.id);
        setSubject(normalizeTutorSubject(preferred.subject));
        setKnowledgePoint(preferred.knowledgePoint || "");
        const detailSeq = ++detailSeqRef.current;
        const detail = await fetchTutorSessionDetail(preferred.id);
        if (seq !== loadSeqRef.current || detailSeq !== detailSeqRef.current) return;
        setMessages(detail.messages ?? []);
        if (detail.scaffoldStage) setScaffoldStage(detail.scaffoldStage);
      }
    } catch {
      // keep clean empty state if unavailable
    }
  }, [setActiveSessionSync]);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  // 组件卸载时中止可能仍在进行的流式助教请求并停止语音朗读
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
      requestStopReadAloud();
      loadSeqRef.current += 1;
      detailSeqRef.current += 1;
    };
  }, []);

  // Handle cross-view launch context (e.g. from Overview / Assignments / Mistakes / Knowledge Mastery / Textbooks)
  useEffect(() => {
    if (!launchContext) return;
    const hasExplicitContext = Boolean(
      launchContext.subject ||
        launchContext.sourceLabel ||
        launchContext.knowledgePoint ||
        launchContext.sourceTab,
    );
    if (hasExplicitContext) {
      isolatedByLaunchContextRef.current = true;
      detailSeqRef.current += 1;
      setActiveSessionSync(null);
      onActiveSessionChangeRef.current?.(null);
      setMessages([]);
      setScaffoldStage("understand");
      setLastStreamError(null);
    }
    if (launchContext.subject) setSubject(normalizeTutorSubject(launchContext.subject));
    if (launchContext.knowledgePoint !== undefined) {
      setKnowledgePoint(launchContext.knowledgePoint);
    }
    if (launchContext.sourceLabel !== undefined) {
      setContextSourceLabel(launchContext.sourceLabel);
    }
    if (launchContext.excerpt !== undefined) setContextExcerpt(launchContext.excerpt);
    if (launchContext.pageContext !== undefined) setContextPageSnippet(launchContext.pageContext);
    if (launchContext.prompt) setDraft(launchContext.prompt);
    onClearLaunchContext?.();
  }, [launchContext, onClearLaunchContext, setActiveSessionSync]);

  const handleSelectSession = async (session: TutorSessionItem) => {
    requestStopReadAloud();
    speech.stop();
    isolatedByLaunchContextRef.current = false;
    setLastStreamError(null);
    setLastStreamErrorIsVision(false);
    setActiveSessionSync(session);
    onActiveSessionChange?.(session.id);
    setSubject(normalizeTutorSubject(session.subject));
    setKnowledgePoint(session.knowledgePoint || "");
    setHistoryOpen(false);
    const detailSeq = ++detailSeqRef.current;
    try {
      const detail = await fetchTutorSessionDetail(session.id);
      if (detailSeq !== detailSeqRef.current) return;
      setMessages(detail.messages ?? []);
      if (detail.scaffoldStage) setScaffoldStage(detail.scaffoldStage);
    } catch (err) {
      if (detailSeq !== detailSeqRef.current) return;
      toast.error(err instanceof Error ? err.message : "加载历史对话失败");
    }
  };

  const handleCreateSession = async () => {
    if (effectiveExamLocked) {
      toast.warning("限时测验进行中，AI 助教已锁定。");
      return;
    }
    if (!guardWrite("新建苏格拉底启发对话")) return;
    requestStopReadAloud();
    speech.stop();
    try {
      const detail = await createTutorSession({
        title: knowledgePoint.trim()
          ? `${subject} · ${knowledgePoint.trim()}`
          : contextSourceLabel
            ? `${subject} · ${contextSourceLabel}`
            : `${subject}启发自习`,
        subject,
        knowledgePoint: knowledgePoint.trim() || undefined,
        locale: "zh-CN",
      });
      isolatedByLaunchContextRef.current = false;
      setLastStreamError(null);
      detailSeqRef.current += 1;
      setActiveSessionSync(detail.session);
      onActiveSessionChange?.(detail.session.id);
      setMessages(detail.messages ?? []);
      setScaffoldStage(detail.scaffoldStage ?? "understand");
      setSessions((prev) => [detail.session, ...prev]);
      toast.success("已铺好一张新的启发对话活页纸");
    } catch (err) {
      if (isExamInProgressAILockedError(err)) {
        setServerExamLocked(true);
        toast.warning("限时测验进行中，AI 助教已锁定（" + EXAM_IN_PROGRESS_AI_LOCKED_CODE + "）。");
        return;
      }
      toast.error(err instanceof Error ? err.message : "创建对话失败");
    }
  };

  const handleDeleteSession = async (sessionId: string) => {
    if (!guardWrite("删除历史启发对话")) return;
    try {
      await deleteTutorSession(sessionId);
      setSessions((prev) => prev.filter((s) => s.id !== sessionId));
      if (activeSessionRef.current?.id === sessionId) {
        requestStopReadAloud();
        detailSeqRef.current += 1;
        setActiveSessionSync(null);
        onActiveSessionChange?.(null);
        setMessages([]);
      }
      toast.success("已删除该历史对话");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "删除对话失败");
    }
  };

  const handleStop = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setStatus("ready");
  };

  const handleSend = async (
    rawText: string,
    requestHint = false,
    overrideAttachments?: ChatImageAttachment[],
  ) => {
    const activeAttachments = overrideAttachments ?? attachmentsRef.current;
    const rawTrimmed = rawText.trim();
    if (!rawTrimmed && activeAttachments.length === 0) return;
    if (effectiveExamLocked) {
      toast.warning("限时测验进行中，交卷前 AI 助教已锁定。");
      return;
    }
    if (!guardWrite("向苏格拉底助教发送提问")) return;

    requestStopReadAloud();
    speech.stop();

    const content = rawTrimmed || getDefaultImagePrompt("tutor", "zh-CN");
    const prevDraft = rawTrimmed;
    const prevAttachments = activeAttachments;
    const prevExcerpt = contextExcerpt;
    const prevPageSnippet = contextPageSnippet;
    lastRequestHintRef.current = requestHint;
    setLastStreamError(null);
    setLastStreamErrorIsVision(false);

    const contextLines: string[] = [];
    if (contextSourceLabel) {
      contextLines.push(`学习来源：${contextSourceLabel}（${activeTabLabel || activeTab}）`);
    }
    if (prevExcerpt) {
      contextLines.push(`选中摘录：「${prevExcerpt.slice(0, 240)}」`);
    }
    if (prevPageSnippet) {
      contextLines.push(`页面上下文参考：${prevPageSnippet.slice(0, 420)}`);
    }
    const payloadContent =
      contextLines.length > 0 ? `${contextLines.join("\n")}\n\n${content}` : content;
    const multimodalFields = buildMultimodalRequestFields(activeAttachments);
    const optimisticAttachmentPayloads =
      activeAttachments.length > 0 ? toAttachmentPayloads(activeAttachments) : undefined;

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setStatus("streaming");

    let targetSession = activeSessionRef.current;
    let tempUserId: string | null = null;
    let tempAssistantId: string | null = null;
    let receivedAssistantDelta = false;

    const rollbackFailedTurn = () => {
      if (tempAssistantId) {
        const assistantIdToClean = tempAssistantId;
        const userIdToClean = tempUserId;
        setMessages((prev) =>
          prev.filter((m) => {
            if (m.id === assistantIdToClean) {
              return receivedAssistantDelta && m.content.trim().length > 0;
            }
            if (!receivedAssistantDelta && userIdToClean && m.id === userIdToClean) {
              return false;
            }
            return true;
          }),
        );
      }
      if (!receivedAssistantDelta) {
        setDraft(prevDraft);
        setAttachments(prevAttachments);
        setContextExcerpt(prevExcerpt);
        setContextPageSnippet(prevPageSnippet);
      }
    };

    try {
      if (!targetSession) {
        const created = await createTutorSession({
          title: knowledgePoint.trim()
            ? `${subject} · ${knowledgePoint.trim()}`
            : contextSourceLabel
              ? `${subject} · ${contextSourceLabel}`
              : `${subject}启发自习`,
          subject,
          knowledgePoint: knowledgePoint.trim() || undefined,
          locale: "zh-CN",
        });
        targetSession = created.session;
        isolatedByLaunchContextRef.current = false;
        detailSeqRef.current += 1;
        setActiveSessionSync(created.session);
        onActiveSessionChange?.(created.session.id);
        setSessions((prev) => [created.session, ...prev]);
      }

      tempUserId = `temp-u-${Date.now()}`;
      tempAssistantId = `temp-a-${Date.now() + 1}`;
      const nowIso = new Date().toISOString();

      setMessages((prev) => [
        ...prev,
        {
          id: tempUserId!,
          sessionId: targetSession!.id,
          role: "user",
          content,
          attachments: optimisticAttachmentPayloads,
          hintLevel: 0,
          aiProvider: null,
          aiModel: null,
          createdAt: nowIso,
        },
        {
          id: tempAssistantId!,
          sessionId: targetSession!.id,
          role: "assistant",
          content: "",
          hintLevel: requestHint ? 1 : 0,
          aiProvider: null,
          aiModel: null,
          createdAt: nowIso,
        },
      ]);
      setDraft("");
      setAttachments([]);
      // 消耗一次性的教材摘录/页面上下文，避免后续每轮重复拼接
      setContextExcerpt(null);
      setContextPageSnippet(null);

      const res = await streamTutorMessage(
        targetSession.id,
        {
          content: payloadContent,
          requestHint,
          stream: true,
          ...multimodalFields,
        },
        {
          signal: controller.signal,
          onDelta: (delta) => {
            if (delta) {
              receivedAssistantDelta = true;
            }
            setMessages((prev) =>
              prev.map((m) =>
                m.id === tempAssistantId ? { ...m, content: m.content + delta } : m,
              ),
            );
          },
        },
      );

      const finalAssistantContent = res?.assistantMessage?.content?.trim() ?? "";
      if (!receivedAssistantDelta && !finalAssistantContent) {
        rollbackFailedTurn();
        const emptyMsg = "苏格拉底助教未返回有效回复，已为你保留提问草稿，请重试。";
        setLastStreamError(emptyMsg);
        setStatus("error");
        toast.error(emptyMsg);
        return;
      }

      if (res?.assistantMessage) {
        setMessages((prev) =>
          prev.map((m) => {
            if (m.id === tempUserId && res.userMessage) {
              return {
                ...res.userMessage,
                attachments:
                  res.userMessage.attachments && res.userMessage.attachments.length > 0
                    ? res.userMessage.attachments
                    : optimisticAttachmentPayloads,
              };
            }
            if (m.id === tempAssistantId) return res.assistantMessage;
            return m;
          }),
        );
      }
      if (res?.scaffoldStage) setScaffoldStage(res.scaffoldStage);
      setStatus("ready");
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        rollbackFailedTurn();
        setStatus("ready");
        return;
      }
      if (isExamInProgressAILockedError(err)) {
        rollbackFailedTurn();
        setServerExamLocked(true);
        setStatus("ready");
        toast.warning("限时测验进行中，AI 助教已锁定。");
        return;
      }
      rollbackFailedTurn();
      const errMsg = err instanceof Error ? err.message : "苏格拉底助教暂时无法连接";
      const errCode =
        err && typeof err === "object" && "code" in err && typeof err.code === "string"
          ? err.code
          : undefined;
      setLastStreamErrorIsVision(isVisionModelUnsupportedError({ code: errCode, message: errMsg }));
      setLastStreamError(errMsg);
      setStatus("error");
      toast.error(errMsg);
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
    }
  };

  const handleSaveInspirationNote = async (msg: TutorMessageItem) => {
    if (savedNotes[msg.id]) return;
    if (!guardWrite("收藏启发笔记到错题本")) return;
    try {
      await createStudentMistake({
        subject: activeSession?.subject || subject || "数学",
        knowledgePoint: activeSession?.knowledgePoint || knowledgePoint.trim() || "苏格拉底启发笔记",
        questionText: activeSession?.title || "启发式问答思路整理",
        correctAnswer: msg.content.slice(0, 400),
        notes: "来自苏格拉底启发式助教的一键收藏笔记",
        difficulty: "medium",
      });
      setSavedNotes((prev) => ({ ...prev, [msg.id]: true }));
      toast.success("已将该启发笔记一键收藏到活页错题本");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "收藏启发笔记失败");
    }
  };

  return (
    <div className="flex flex-col gap-4" data-student-view="tutor">
      {effectiveExamLocked ? (
        <Alert variant="destructive" data-testid="student-tutor-exam-lock-alert">
          <Lock className="size-4" />
          <AlertTitle>限时测验防作弊锁已开启</AlertTitle>
          <AlertDescription className="text-xs">
            当前存在进行中的限时测验，交卷前已锁定苏格拉底助教提问与新会话创建，请独立完成作答。
          </AlertDescription>
        </Alert>
      ) : null}

      {/* 顶部纸眉与学科上下文 */}
      <Paper
        stock="paper"
        rules="ruled"
        fastener="clip"
        fastenerClassName="right-3 sm:right-4"
        seed="student-tutor-header"
        className="space-y-3 p-4 sm:p-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 pr-10 sm:pr-12">
          {variant === "page" ? (
            <div className="space-y-1">
              <h2 className="flex items-center gap-2 font-hand text-xl font-bold text-ink sm:text-2xl">
                <Sparkles className="size-5 text-marker" />
                <span>苏格拉底启发式 AI 助教</span>
              </h2>
              <p className="text-xs text-ink-muted sm:text-sm">
                绝不直接剧透答案，用分步提问带你亲手推导出结论
              </p>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="secondary" className="text-xs">
                {activeSession ? activeSession.title : "新启发会话"}
              </Badge>
              {contextSourceLabel ? (
                <Badge variant="outline" className="text-xs" data-testid="tutor-context-source">
                  上下文：{contextSourceLabel}
                </Badge>
              ) : null}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-testid="tutor-history-btn"
              onClick={() => setHistoryOpen(true)}
            >
              <History className="size-4" />
              <span>历史对话 ({sessions.length})</span>
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={effectiveExamLocked}
              data-testid="tutor-new-session-btn"
              onClick={() => void handleCreateSession()}
            >
              <Plus className="size-4" />
              <span>新开一页</span>
            </Button>
            {variant === "page" ? (
              <Seal
                variant="scallop"
                text="答疑"
                tone="ink-you"
                textColor="paper"
                size={46}
                seed="tutor-brand-seal"
              />
            ) : null}
          </div>
        </div>

        {contextExcerpt ? (
          <div
            className="flex items-start justify-between gap-2 rounded-sm border border-line-soft bg-paper-shade/50 px-3 py-2 text-xs text-ink-soft"
            data-testid="tutor-context-excerpt"
          >
            <p className="line-clamp-2">已携带摘录：「{contextExcerpt}」</p>
            <Button
              type="button"
              variant="link"
              size="xs"
              className="h-auto shrink-0 p-0 text-xs font-normal text-ink-muted underline"
              onClick={() => {
                setContextExcerpt(null);
                setContextPageSnippet(null);
              }}
            >
              清除
            </Button>
          </div>
        ) : null}

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-12">
          <div className="sm:col-span-3">
            <Select value={subject} onValueChange={(v) => setSubject(normalizeTutorSubject(v))}>
              <SelectTrigger aria-label="选择提问学科" data-testid="tutor-subject-select">
                <SelectValue placeholder="选择学科" />
              </SelectTrigger>
              <SelectContent>
                {subjectSelectOptions.map((sub) => (
                  <SelectItem key={sub} value={sub}>
                    {sub}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="sm:col-span-6">
            <Input
              value={knowledgePoint}
              onChange={(e) => setKnowledgePoint(e.target.value)}
              placeholder="输入当前卡壳的知识点（例如：二次函数配方法、欧姆定律）"
              aria-label="当前知识点"
            />
          </div>
          <div className="flex items-center justify-end gap-1.5 sm:col-span-3">
            <Stamp
              text={
                effectiveExamLocked
                  ? "LOCKED"
                  : isSandbox
                    ? "READONLY"
                    : status === "streaming"
                      ? "THINKING"
                      : "SOCRATIC"
              }
              shape="rect"
              ink={effectiveExamLocked ? "red" : isSandbox ? "ink" : "ink-you"}
              w={84}
              h={26}
              tilt={-2}
              seed="tutor-status-stamp"
            />
          </div>
        </div>

        {/* 思维脚手架阶段条 */}
        <div className="flex flex-wrap items-center gap-2">
          {SCAFFOLD_STAGES.map((st) => (
            <Badge
              key={st.id}
              variant={scaffoldStage === st.id ? "default" : "outline"}
              className="text-xs"
            >
              {st.label}
            </Badge>
          ))}
        </div>
      </Paper>

      {/* 纸质问答对话纸面 */}
      <div className={variant === "page" ? "grid grid-cols-1 gap-6 lg:grid-cols-12" : "flex flex-col gap-4"}>
        <div className={variant === "page" ? "lg:col-span-9" : "w-full"}>
          <Paper
            stock="paper"
            rules="ruled"
            seed="student-tutor-canvas"
            className="flex min-h-[24rem] flex-col justify-between gap-4 p-4 sm:p-5"
          >
            {messages.length === 0 ? (
              <div className="my-auto space-y-4 py-4">
                <Empty>
                  <EmptyMedia pose="think" size={84} seed="student-tutor-empty-mascot" />
                  <EmptyHeader>
                    <EmptyTitle>把你的卡壳点写在下面，我们一步步拆开</EmptyTitle>
                    <EmptyDescription>
                      可以描述题目条件、你已经想到的第一步，或者点选下面的示范开场白。
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
                <div className="flex flex-wrap justify-center gap-2">
                  {QUICK_STARTERS.map((q) => (
                    <Button
                      key={q}
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={effectiveExamLocked}
                      className="h-auto whitespace-normal py-1.5 text-left text-xs"
                      onClick={() => {
                        setDraft(q);
                        void handleSend(q, false);
                      }}
                    >
                      {q}
                    </Button>
                  ))}
                </div>
              </div>
            ) : (
              <MessageScrollerProvider>
                <MessageScroller className="relative max-h-[24rem] pr-1">
                  <MessageScrollerViewport>
                    <MessageScrollerContent className="flex flex-col gap-4">
                      {messages.map((msg, idx) => {
                        const isStreamingThisMessage =
                          msg.role === "assistant" &&
                          status === "streaming" &&
                          idx === messages.length - 1;
                        const cleanedAssistantText =
                          msg.role === "assistant"
                            ? stripStreamingSubjectToolDirective(msg.content)
                            : msg.content;
                        return (
                        <MessageScrollerItem key={msg.id}>
                          <BubbleGroup>
                            <Bubble
                              align={msg.role === "user" ? "end" : "start"}
                              variant={msg.role === "user" ? "secondary" : "tinted"}
                              shape={msg.role === "user" ? "cloud" : "note"}
                            >
                              <BubbleContent className="space-y-2 text-sm leading-relaxed">
                                {msg.role === "user" &&
                                msg.attachments &&
                                msg.attachments.length > 0 ? (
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
                                          setPreviewImage({
                                            dataUrl: att.dataUrl,
                                            name: att.name || "题目图片",
                                          })
                                        }
                                        className="group relative overflow-hidden rounded-sm border border-line-soft bg-paper p-1 text-left transition-colors hover:border-ink-you"
                                      >
                                        <img
                                          src={att.dataUrl}
                                          alt={att.name || "题目图片"}
                                          className="max-h-40 max-w-[220px] rounded-sm object-contain"
                                        />
                                        <span className="mt-1 flex items-center justify-between gap-1 text-xs text-ink-muted">
                                          <span className="max-w-[170px] truncate">
                                            {att.name || "题目图片"}
                                          </span>
                                          <ZoomIn className="size-3 shrink-0 text-ink-you" />
                                        </span>
                                      </button>
                                    ))}
                                  </div>
                                ) : null}
                                {msg.role === "assistant" &&
                                cleanedAssistantText.trim().length > 0 ? (
                                  <RichMarkdownMath content={cleanedAssistantText} />
                                ) : (
                                  <p className="whitespace-pre-wrap">
                                    {msg.content || "正在整理启发问题，请稍候..."}
                                  </p>
                                )}
                                {msg.role === "assistant" &&
                                msg.resultCards &&
                                msg.resultCards.length > 0 ? (
                                  <div className="pt-1" data-testid="student-tutor-genui-cards">
                                    <AgentGenUICards
                                      cards={msg.resultCards}
                                      role="student"
                                      onFollowUp={(prompt) => void handleSend(prompt, false)}
                                    />
                                  </div>
                                ) : null}
                                {msg.role === "assistant" &&
                                cleanedAssistantText.trim().length > 0 ? (
                                  <div className="flex flex-wrap items-center justify-end gap-1 pt-1">
                                    {!isStreamingThisMessage ? (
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
                                      className="h-7 px-2 text-xs"
                                      onClick={() => void handleSaveInspirationNote(msg)}
                                    >
                                      {savedNotes[msg.id] ? (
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
                      })}
                    </MessageScrollerContent>
                  </MessageScrollerViewport>
                  <MessageScrollerButton />
                </MessageScroller>
              </MessageScrollerProvider>
            )}

            <Separator />

            {lastStreamError ? (
              <Alert variant="destructive" data-testid="tutor-stream-error-alert">
                <AlertCircle className="size-4" />
                <AlertTitle>发送失败，已保留你的输入草稿</AlertTitle>
                <AlertDescription className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="space-y-1">
                    <p>{lastStreamError}</p>
                    {lastStreamErrorIsVision ? (
                      <p className="text-ink-muted" data-testid="tutor-vision-fallback-hint">
                        当前模型暂不支持识图，你可以移除图片继续纯文本提问，或在右上角 AI 设置中切换支持视觉的模型。
                      </p>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {lastStreamErrorIsVision && attachments.length > 0 ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        data-testid="tutor-remove-image-retry-btn"
                        disabled={status === "streaming" || effectiveExamLocked}
                        onClick={() => {
                          setAttachments([]);
                          setLastStreamError(null);
                          setLastStreamErrorIsVision(false);
                          if (draft.trim()) {
                            void handleSend(draft, lastRequestHintRef.current, []);
                          }
                        }}
                      >
                        <X className="size-3.5" />
                        <span>{draft.trim() ? "移除图片并纯文本重发" : "移除图片"}</span>
                      </Button>
                    ) : null}
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={
                        status === "streaming" ||
                        effectiveExamLocked ||
                        (!draft.trim() && attachments.length === 0)
                      }
                      data-testid="tutor-retry-send-btn"
                      onClick={() => void handleSend(draft, lastRequestHintRef.current)}
                    >
                      <RotateCcw className="size-3.5" />
                      <span>重新发送</span>
                    </Button>
                  </div>
                </AlertDescription>
              </Alert>
            ) : null}

            <input
              ref={fileInputRef}
              type="file"
              accept={CHAT_IMAGE_ACCEPT_ATTR}
              className="hidden"
              data-testid="tutor-image-file-input"
              disabled={effectiveExamLocked}
              onChange={(e) => {
                const picked = e.target.files ? Array.from(e.target.files) : [];
                e.target.value = "";
                void handleIncomingImageFiles(picked);
              }}
            />
            <input
              ref={cameraInputRef}
              type="file"
              accept={CHAT_IMAGE_ACCEPT_ATTR}
              capture="environment"
              className="hidden"
              data-testid="tutor-camera-file-input"
              disabled={effectiveExamLocked}
              onChange={(e) => {
                const picked = e.target.files ? Array.from(e.target.files) : [];
                e.target.value = "";
                void handleIncomingImageFiles(picked);
              }}
            />

            <div
              className={
                isDraggingImage && !effectiveExamLocked
                  ? "rounded-sm ring-2 ring-ink-you ring-offset-2 ring-offset-paper"
                  : undefined
              }
              onDragOver={(e) => {
                if (effectiveExamLocked) return;
                if (
                  e.dataTransfer?.types &&
                  Array.from(e.dataTransfer.types).includes("Files")
                ) {
                  e.preventDefault();
                  setIsDraggingImage(true);
                }
              }}
              onDragLeave={() => setIsDraggingImage(false)}
              onDrop={(e) => {
                setIsDraggingImage(false);
                if (effectiveExamLocked) {
                  e.preventDefault();
                  toast.warning("限时测验进行中，暂不可拖入图片。");
                  return;
                }
                const dropped = extractImageFilesFromDataTransfer(e.dataTransfer);
                if (dropped.length > 0) {
                  e.preventDefault();
                  void handleIncomingImageFiles(dropped);
                }
              }}
            >
              <PromptInput
                value={draft}
                onValueChange={setDraft}
                status={status}
                allowEmpty={attachments.length > 0}
                onStop={handleStop}
                onSubmit={(val) => void handleSend(val, false)}
                stock="slip"
                seed="student-tutor-prompt"
                className="w-full"
              >
                {attachments.length > 0
                  ? (() => {
                      const AttachmentsSlot = PromptInputPrimitive.PromptInputAttachments;
                      const attachmentNodes = attachments.map((att) => (
                        <div
                          key={att.id}
                          data-testid="tutor-pending-attachment"
                          className="inline-flex max-w-full items-center gap-2 rounded-sm border border-line-soft bg-paper px-2 py-1.5 text-xs text-ink"
                        >
                          <button
                            type="button"
                            onClick={() =>
                              setPreviewImage({ dataUrl: att.dataUrl, name: att.name })
                            }
                            aria-label={`预览图片 ${att.name}`}
                            className="shrink-0 overflow-hidden rounded-sm border border-line-soft"
                          >
                            <img
                              src={att.dataUrl}
                              alt={att.name}
                              className="size-10 object-cover"
                            />
                          </button>
                          <div className="min-w-0">
                            <p className="max-w-[160px] truncate font-medium text-ink">
                              {att.name}
                            </p>
                            <p className="text-xs text-ink-muted">
                              {formatAttachmentSize(att.sizeBytes)}
                            </p>
                          </div>
                          <Button
                            type="button"
                            size="icon"
                            variant="ghost"
                            className="size-6 shrink-0 text-ink-muted hover:text-red"
                            data-testid="tutor-remove-attachment-btn"
                            aria-label={`移除图片 ${att.name}`}
                            onClick={() => handleRemoveAttachment(att.id)}
                          >
                            <X className="size-3.5" />
                          </Button>
                        </div>
                      ));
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

                {speech.isListening ? (
                  <div
                    data-testid="tutor-voice-listening-bar"
                    className="mx-1 mt-1 flex flex-wrap items-center justify-between gap-2 rounded-sm border border-ink-you/40 bg-paper-shade/70 px-2.5 py-1.5 text-xs text-ink"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        aria-hidden="true"
                        /* motion-allow: pulse */
                        className="size-2 shrink-0 animate-pulse rounded-full bg-red"
                      />
                      <span className="truncate">
                        {speech.interimTranscript
                          ? `正在识别：${speech.interimTranscript}`
                          : "正在聆听中，请说出你的题目或想法..."}
                      </span>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-6 px-2 text-xs text-ink-you"
                      onClick={speech.stop}
                    >
                      结束口述
                    </Button>
                  </div>
                ) : null}

                {speech.error ? (
                  <div
                    data-testid="tutor-voice-error-bar"
                    className="mx-1 mt-1 flex items-center justify-between gap-2 rounded-sm border border-line-soft bg-paper-shade/60 px-2.5 py-1.5 text-xs text-ink-muted"
                  >
                    <span>{speech.error}</span>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-6 px-1.5 text-xs"
                      onClick={speech.clearError}
                    >
                      知道了
                    </Button>
                  </div>
                ) : null}

                <PromptInputBody>
                  <PromptInputTextarea
                    disabled={effectiveExamLocked}
                    className="font-sans text-sm leading-6 sm:text-[15px] compact:text-sm calm:text-sm"
                    placeholder={
                      effectiveExamLocked
                        ? "限时测验进行中，交卷后恢复启发问答..."
                        : attachments.length > 0
                          ? "补充你想问的地方，或直接点击发送让助教看图引导..."
                          : "写下你的解题思路、粘贴/拖入题目截图，或点击下方语音口述..."
                    }
                    aria-label="向苏格拉底助教输入想法"
                    onPaste={(e) => {
                      const pastedImages = extractImageFilesFromDataTransfer(e.clipboardData);
                      if (pastedImages.length === 0) return;
                      e.preventDefault();
                      if (effectiveExamLocked) {
                        toast.warning("限时测验进行中，暂不可粘贴题目图片。");
                        return;
                      }
                      void handleIncomingImageFiles(pastedImages);
                    }}
                  />
                </PromptInputBody>
                <PromptInputFooter className="flex-wrap">
                  <PromptInputTools className="flex-wrap">
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-7 gap-1 px-2 text-xs text-ink-muted hover:text-ink"
                      data-testid="tutor-upload-image-btn"
                      disabled={status === "streaming" || effectiveExamLocked}
                      onClick={() => fileInputRef.current?.click()}
                    >
                      <ImagePlus className="size-3.5 text-ink-you" />
                      <span>上传图片</span>
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-7 gap-1 px-2 text-xs text-ink-muted hover:text-ink"
                      data-testid="tutor-camera-image-btn"
                      disabled={status === "streaming" || effectiveExamLocked}
                      onClick={() => cameraInputRef.current?.click()}
                    >
                      <Camera className="size-3.5 text-ink-you" />
                      <span>拍照传题</span>
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant={speech.isListening ? "secondary" : "ghost"}
                      className="h-7 gap-1 px-2 text-xs text-ink-muted hover:text-ink"
                      data-testid="tutor-voice-input-btn"
                      disabled={
                        status === "streaming" || effectiveExamLocked || !speech.isSupported
                      }
                      title={speech.unsupportedMessage ?? "点击语音口述提问"}
                      aria-label={speech.isListening ? "停止语音输入" : "语音提问"}
                      aria-pressed={speech.isListening}
                      onClick={speech.toggle}
                    >
                      {speech.isListening ? (
                        <>
                          {/* motion-allow: pulse */}
                          <MicOff className="size-3.5 animate-pulse text-red" />
                          <span className="text-red">停止口述</span>
                        </>
                      ) : (
                        <>
                          <Mic className="size-3.5 text-ink-you" />
                          <span>{speech.isSupported ? "语音提问" : "暂不支持语音"}</span>
                        </>
                      )}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={status === "streaming" || effectiveExamLocked}
                      onClick={() =>
                        void handleSend(
                          draft.trim() || "我有点卡住了，可以给我一步小提示引导我往下想吗？",
                          true,
                        )
                      }
                    >
                      <Lightbulb className="size-3.5 text-marker" />
                      <span>给我一步小提示</span>
                    </Button>
                  </PromptInputTools>
                  <PromptInputSubmit disabled={effectiveExamLocked} />
                </PromptInputFooter>
              </PromptInput>
            </div>
          </Paper>
        </div>

        {/* 右侧启发方法便签（仅全屏/宽屏模式显示） */}
        {variant === "page" ? (
          <div className="flex flex-col gap-4 lg:col-span-3">
            <StickyNote color="yellow" seed="tutor-tip-1" tilt>
              <StickyNoteTitle className="text-base font-bold">三步提问法</StickyNoteTitle>
              <StickyNoteContent className="space-y-1.5 text-xs leading-relaxed">
                <p>1. 先说出题目给了哪些已知条件；</p>
                <p>2. 说出你卡在哪一步转化；</p>
                <p>3. 跟着助教的追问自己算出结论，记忆深度提升 3 倍！</p>
              </StickyNoteContent>
            </StickyNote>

            <StickyNote color="blue" seed="tutor-tip-2" tilt>
              <StickyNoteTitle className="text-base font-bold">笔记一键沉淀</StickyNoteTitle>
              <StickyNoteContent className="text-xs leading-relaxed">
                遇到醍醐灌顶的启发步骤，点击气泡右下角「一键收藏启发笔记」，即可自动写入活页错题本。
              </StickyNoteContent>
            </StickyNote>
          </div>
        ) : null}
      </div>

      {/* 题目图片大图预览弹窗 */}
      {previewImage ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setPreviewImage(null);
          }}
        >
          <DialogContent
            data-testid="tutor-image-lightbox"
            className="max-w-3xl p-4 sm:p-5"
          >
            <DialogHeader>
              <DialogTitle className="truncate font-hand text-base text-ink">
                {previewImage.name || "题目图片预览"}
              </DialogTitle>
              <DialogDescription className="sr-only">
                查看已上传题目图片的高清大图
              </DialogDescription>
            </DialogHeader>
            <div className="flex justify-center pt-1">
              <img
                src={previewImage.dataUrl}
                alt={previewImage.name || "题目图片大图预览"}
                className="max-h-[75vh] max-w-full rounded-sm object-contain"
              />
            </div>
          </DialogContent>
        </Dialog>
      ) : null}

      {/* 历史对话切换 Sheet */}
      <Sheet open={historyOpen} onOpenChange={setHistoryOpen}>
        <SheetContent side="right" className="flex w-full flex-col overflow-hidden sm:max-w-md">
          <SheetHeader>
            <SheetTitle className="font-hand text-xl">历史启发对话活页</SheetTitle>
            <SheetDescription>随时切换回之前的思考记录，继续追问或复盘。</SheetDescription>
          </SheetHeader>

          <ScrollCueContainer direction="vertical" className="mt-5 min-h-0 flex-1" viewportClassName="h-full space-y-3 pr-1">
            {sessions.length === 0 ? (
              <p className="text-sm text-ink-muted">暂无历史对话记录。</p>
            ) : (
              sessions.map((s) => (
                <Paper
                  key={s.id}
                  stock="slip"
                  seed={`tutor-hist-${s.id}`}
                  className="flex items-start justify-between gap-2 p-3.5"
                >
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => void handleSelectSession(s)}
                    className="block h-auto min-w-0 flex-1 p-0 text-left font-normal whitespace-normal"
                  >
                    <div className="flex items-center gap-1.5">
                      <Badge variant="outline">{s.subject || "综合"}</Badge>
                      {activeSession?.id === s.id ? <Badge variant="secondary">当前</Badge> : null}
                    </div>
                    <p className="mt-1 truncate font-hand text-base font-bold text-ink">
                      {s.title}
                    </p>
                    <p className="ll-num text-xs tabular-nums text-ink-muted">
                      {s.messageCount} 条对话 · {formatShortDate(s.updatedAt)}
                    </p>
                  </Button>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    aria-label={`删除对话 ${s.title}`}
                    onClick={() => void handleDeleteSession(s.id)}
                  >
                    <Trash2 className="size-4 text-red" />
                  </Button>
                </Paper>
              ))
            )}
          </ScrollCueContainer>
        </SheetContent>
      </Sheet>
    </div>
  );
}
