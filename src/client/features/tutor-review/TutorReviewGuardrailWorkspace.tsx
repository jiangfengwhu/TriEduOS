import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ClipboardPlus,
  Eye,
  FileEdit,
  Image as ImageIcon,
  Layers,
  Lock,
  MessageSquareText,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  UserCheck,
} from "lucide-react";
import type {
  ChatImageAttachmentPayload,
  ClassStudentSummary,
  SchoolClassSummary,
} from "@shared/types";
import { fetchWorkspace, listClassStudents } from "@/lib/api";
import { formatShortMonthDayTime } from "@/lib/datetime";
import {
  acknowledgeTutorGuardrailEvent,
  applyAcknowledgedGuardrailEvent,
  fetchTutorReviewAgentSessionDetail,
  fetchTutorReviewGuardrailEvents,
  fetchTutorReviewSessionDetail,
  fetchTutorReviewSessions,
  getGuardrailActionLabel,
  getGuardrailCategoryMeta,
  getScaffoldStageLabel,
  isTutorReviewForbiddenError,
  pushTutorReviewMistakeReinforcement,
  type AIGuardrailEventItem,
  type GuardrailEventStatusFilter,
  type TutorReviewSessionDetailResponse,
  type TutorReviewSessionItem,
  type TutorReviewSummary,
} from "@/lib/tutor-review-api";
import { cn } from "@/lib/utils";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  IndexCard,
  IndexCardContent,
  IndexCardHeader,
  IndexCardTitle,
} from "@/components/ui/index-card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Paper } from "@/components/ui/paper";
import { Progress } from "@/components/ui/progress";
import { RichMarkdownMath } from "@/components/ui/rich-markdown-math";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/sonner";
import { Stamp } from "@/components/ui/stamp";

export type TutorReviewViewerRole = "teacher" | "parent" | "admin";

export interface TutorReviewStudentOption {
  studentId: string;
  displayName: string;
  subtitle?: string;
}

export interface TutorReviewGuardrailWorkspaceProps {
  role: TutorReviewViewerRole;
  /** 预选学生 ID（例如家长端当前选中的绑定子女） */
  studentId?: string;
  /** 预选学生姓名 */
  studentName?: string;
  /** 外部直接提供的可选学生列表（如家长端绑定子女列表） */
  students?: TutorReviewStudentOption[];
  /** 班级列表（教师端传入授课班级；管理员端若未传入则按需拉取本校班级） */
  classes?: SchoolClassSummary[];
  /** 当前选中班级 ID */
  selectedClassId?: string;
  onSelectClassId?: (classId: string) => void;
  onSelectStudentId?: (studentId: string) => void;
  /** 管理员端允许直接输入学生 ID 进行跨班级抽查（后端统一校验同校权限） */
  allowManualStudentId?: boolean;
  /** 可选写操作守卫（沙盒或只读策略拦截签收） */
  guardWrite?: (actionLabel: string) => boolean;
  /** 可选初始高亮告警 ID */
  initialEventId?: string | null;
  /** 教学干预回流：从高频卡点或审计会话一键转补救教案 */
  onDraftRemedialLesson?: (ctx: {
    subject: string;
    knowledgePoint: string;
    sourceHint: string;
    studentName?: string;
  }) => void;
  /** 家校协同回流：携带脱敏摘要跳转私信沟通 */
  onOpenDirectMessages?: (ctx: {
    studentId: string;
    studentName?: string;
    prefillText?: string;
  }) => void;
}

const STATUS_FILTER_OPTIONS: ReadonlyArray<{
  value: GuardrailEventStatusFilter;
  label: string;
}> = [
  { value: "all", label: "全部告警" },
  { value: "open", label: "未签收" },
  { value: "acknowledged", label: "已签收" },
];

const ROLE_HEADER_META: Record<
  TutorReviewViewerRole,
  { eyebrow: string; title: string; subtitle: string; stampInk: "red" | "ink-you" | "green" }
> = {
  teacher: {
    eyebrow: "教师伴学审计与安全介入",
    title: "AI 伴学审计与安全护栏",
    subtitle: "只读审阅授课班级学生的苏格拉底 AI 助教对话、高频卡点知识点，并及时签收危机与防泄题护栏告警。",
    stampInk: "ink-you",
  },
  parent: {
    eyebrow: "家校协同 · 未成年人 AI 安全守护",
    title: "孩子 AI 伴学记录与安全护栏",
    subtitle: "透明查看孩子近 7 日 AI 伴学进展与卡点分布，审阅只读对话上下文并一键签收安全护栏提醒。",
    stampInk: "green",
  },
  admin: {
    eyebrow: "校级安全治理 · 跨班级抽查",
    title: "AI 伴学审计与安全护栏看板",
    subtitle: "抽查本校学生 AI 助教使用安全与护栏处置率，跨校隔离边界由后端统一裁决。",
    stampInk: "red",
  },
};

function getCategoryBadgeClasses(tone: "crisis" | "leak" | "warning" | "neutral"): string {
  switch (tone) {
    case "crisis":
      return "border-red/40 bg-red/10 text-red";
    case "leak":
      return "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300";
    case "warning":
      return "border-orange-500/40 bg-orange-500/10 text-orange-700 dark:text-orange-300";
    default:
      return "border-line bg-paper-dim text-ink-muted";
  }
}

export function TutorReviewForbiddenState({
  role,
  message,
  onRetry,
}: {
  role: TutorReviewViewerRole;
  message?: string | null;
  onRetry?: () => void;
}) {
  return (
    <Paper
      stock="paper"
      seed={`tutor-review-forbidden-${role}`}
      data-testid="tutor-review-forbidden-state"
      className="border border-red/30 p-6"
    >
      <Alert variant="destructive" seed="tutor-review-403-alert">
        <Lock className="size-4" />
        <AlertTitle>无权审阅该学生的 AI 伴学记录（403）</AlertTitle>
        <AlertDescription className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <span className="text-sm leading-relaxed">
            {message ||
              "跨校隔离与角色绑定校验未通过：仅同校授权班主任/任课教师、已绑定家长或本校管理员可查看对应学生的 AI 对话与安全护栏事件。"}
          </span>
          {onRetry ? (
            <Button type="button" size="sm" variant="outline" onClick={onRetry}>
              <RefreshCw className="size-3.5" />
              <span>重新验证</span>
            </Button>
          ) : null}
        </AlertDescription>
      </Alert>
    </Paper>
  );
}

export function TutorReviewEmptyState({
  title,
  description,
  testId = "tutor-review-empty-state",
}: {
  title: string;
  description: string;
  testId?: string;
}) {
  return (
    <Paper stock="paper" seed={testId} data-testid={testId} className="p-6">
      <Empty className="min-h-40 border-0 py-6">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <ShieldCheck className="size-5 text-green" />
          </EmptyMedia>
          <EmptyTitle>{title}</EmptyTitle>
          <EmptyDescription>{description}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    </Paper>
  );
}

export function TutorReviewGuardrailWorkspace({
  role,
  studentId: controlledStudentId,
  studentName: controlledStudentName,
  students: externalStudents,
  classes: externalClasses,
  selectedClassId: controlledClassId,
  onSelectClassId,
  onSelectStudentId,
  allowManualStudentId = false,
  guardWrite,
  initialEventId = null,
  onDraftRemedialLesson,
  onOpenDirectMessages,
}: TutorReviewGuardrailWorkspaceProps) {
  const headerMeta = ROLE_HEADER_META[role];

  // Admin self-loaded classes when not passed in externally
  const [loadedClasses, setLoadedClasses] = useState<SchoolClassSummary[]>([]);
  const [loadingClasses, setLoadingClasses] = useState(false);

  const effectiveClasses = useMemo(
    () => (externalClasses && externalClasses.length > 0 ? externalClasses : loadedClasses),
    [externalClasses, loadedClasses],
  );

  const [internalClassId, setInternalClassId] = useState<string>(controlledClassId ?? "");
  const activeClassId = controlledClassId ?? internalClassId;

  useEffect(() => {
    if (controlledClassId !== undefined) {
      setInternalClassId(controlledClassId);
    }
  }, [controlledClassId]);

  useEffect(() => {
    if (role !== "admin") return;
    if (externalClasses && externalClasses.length > 0) return;
    const ac = new AbortController();
    setLoadingClasses(true);
    fetchWorkspace("teacher", undefined, ac.signal)
      .then((res) => {
        if (ac.signal.aborted) return;
        const list = res.classes ?? [];
        setLoadedClasses(list);
        setInternalClassId((prev) => prev || list[0]?.id || "");
      })
      .catch(() => {
        // 管理员未绑定学校或网络波动时保留手动输入学生 ID 入口
      })
      .finally(() => {
        if (!ac.signal.aborted) setLoadingClasses(false);
      });
    return () => ac.abort();
  }, [role, externalClasses]);

  // Default class selection when classes load
  useEffect(() => {
    if (role === "parent") return;
    if (!activeClassId && effectiveClasses.length > 0) {
      const firstId = effectiveClasses[0].id;
      setInternalClassId(firstId);
      onSelectClassId?.(firstId);
    }
  }, [role, activeClassId, effectiveClasses, onSelectClassId]);

  // Load class students when role is teacher or admin and externalStudents is not provided
  const [classStudents, setClassStudents] = useState<ClassStudentSummary[]>([]);
  const [loadingStudents, setLoadingStudents] = useState(false);

  useEffect(() => {
    if (externalStudents && externalStudents.length > 0) return;
    if (role === "parent" || !activeClassId) {
      setClassStudents([]);
      return;
    }
    const ac = new AbortController();
    setLoadingStudents(true);
    listClassStudents(activeClassId, ac.signal)
      .then((res) => {
        if (ac.signal.aborted) return;
        setClassStudents(res.students ?? []);
      })
      .catch(() => {
        if (!ac.signal.aborted) setClassStudents([]);
      })
      .finally(() => {
        if (!ac.signal.aborted) setLoadingStudents(false);
      });
    return () => ac.abort();
  }, [role, activeClassId, externalStudents]);

  const studentOptions = useMemo<TutorReviewStudentOption[]>(() => {
    if (externalStudents && externalStudents.length > 0) {
      return externalStudents;
    }
    return classStudents.map((stu) => ({
      studentId: stu.studentId,
      displayName: stu.displayName,
      subtitle: stu.studentNo ? `学号 ${stu.studentNo}` : undefined,
    }));
  }, [externalStudents, classStudents]);

  const [internalStudentId, setInternalStudentId] = useState<string>(controlledStudentId ?? "");
  const [manualStudentIdInput, setManualStudentIdInput] = useState<string>("");

  useEffect(() => {
    if (controlledStudentId !== undefined && controlledStudentId.trim()) {
      setInternalStudentId(controlledStudentId.trim());
    }
  }, [controlledStudentId]);

  // Auto-select first student when class roster loads and current student is empty or not in roster
  useEffect(() => {
    if (controlledStudentId && controlledStudentId.trim()) return;
    if (allowManualStudentId && internalStudentId.trim()) return;
    if (studentOptions.length === 0) {
      if (!allowManualStudentId) setInternalStudentId("");
      return;
    }
    const exists = studentOptions.some((s) => s.studentId === internalStudentId);
    if (!exists) {
      const nextId = studentOptions[0].studentId;
      setInternalStudentId(nextId);
      onSelectStudentId?.(nextId);
    }
  }, [
    controlledStudentId,
    allowManualStudentId,
    studentOptions,
    internalStudentId,
    onSelectStudentId,
  ]);

  const activeStudentId = (controlledStudentId ?? internalStudentId).trim();
  const activeStudentLabel = useMemo(() => {
    const matched = studentOptions.find((s) => s.studentId === activeStudentId);
    if (matched) return matched.displayName;
    if (controlledStudentName && activeStudentId === controlledStudentId) {
      return controlledStudentName;
    }
    return activeStudentId ? `学生 ${activeStudentId}` : "";
  }, [studentOptions, activeStudentId, controlledStudentName, controlledStudentId]);

  // Review data state
  const [leftTab, setLeftTab] = useState<"events" | "sessions">("events");
  const [statusFilter, setStatusFilter] = useState<GuardrailEventStatusFilter>("all");
  const [sessions, setSessions] = useState<TutorReviewSessionItem[]>([]);
  const [summary, setSummary] = useState<TutorReviewSummary | null>(null);
  const [events, setEvents] = useState<AIGuardrailEventItem[]>([]);
  const [loadingOverview, setLoadingOverview] = useState(false);
  const [loadingEvents, setLoadingEvents] = useState(false);
  const [forbiddenMessage, setForbiddenMessage] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  // Selected session detail state (supports both Socratic tutor sessions and general AI agent sessions)
  const [selectedSession, setSelectedSession] = useState<{
    id: string;
    source: "tutor" | "agent";
  } | null>(null);
  const [sessionDetail, setSessionDetail] = useState<TutorReviewSessionDetailResponse | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  // Pedagogical intervention dialog states (wide centered dialogs only)
  const [reinforceDialogOpen, setReinforceDialogOpen] = useState(false);
  const [reinforceSubject, setReinforceSubject] = useState("");
  const [reinforceKnowledgePoint, setReinforceKnowledgePoint] = useState("");
  const [reinforceQuestionSummary, setReinforceQuestionSummary] = useState("");
  const [reinforceErrorReason, setReinforceErrorReason] = useState("");
  const [submittingReinforce, setSubmittingReinforce] = useState(false);

  const [messageDialogOpen, setMessageDialogOpen] = useState(false);
  const [messageDraftText, setMessageDraftText] = useState("");

  // Acknowledge mutation state & image lightbox state
  const [ackingEventId, setAckingEventId] = useState<string | null>(null);
  const [previewAttachment, setPreviewAttachment] = useState<ChatImageAttachmentPayload | null>(
    null,
  );
  const studentSeqRef = useRef(0);

  // Reset sensitive data immediately when activeStudentId changes (zero cross-account cache leak)
  useEffect(() => {
    studentSeqRef.current += 1;
    setSessions([]);
    setSummary(null);
    setEvents([]);
    setSelectedSession(null);
    setSessionDetail(null);
    setForbiddenMessage(null);
    setLoadError(null);
    setDetailError(null);
  }, [activeStudentId]);

  // Fetch sessions + 7-day summary
  useEffect(() => {
    if (!activeStudentId) return;
    const seq = studentSeqRef.current;
    const ac = new AbortController();
    setLoadingOverview(true);
    setLoadError(null);
    setForbiddenMessage(null);

    fetchTutorReviewSessions(activeStudentId, { signal: ac.signal })
      .then((res) => {
        if (ac.signal.aborted || seq !== studentSeqRef.current) return;
        setSessions(res.sessions);
        setSummary(res.summary);
        setSelectedSession((prev) => {
          if (prev?.source === "agent") return prev;
          if (prev && res.sessions.some((s) => s.id === prev.id)) return prev;
          const prioritized =
            res.sessions.find((s) => s.hasCrisisAlert || s.guardrailEventsCount > 0) ??
            res.sessions[0];
          return prioritized ? { id: prioritized.id, source: "tutor" } : null;
        });
      })
      .catch((err) => {
        if (ac.signal.aborted || seq !== studentSeqRef.current) return;
        setSessions([]);
        setSummary(null);
        setSelectedSession(null);
        setSessionDetail(null);
        if (isTutorReviewForbiddenError(err)) {
          setForbiddenMessage(err instanceof Error ? err.message : "无权查看该学生记录");
        } else {
          setLoadError(err instanceof Error ? err.message : "加载 AI 伴学记录失败，请稍后重试。");
        }
      })
      .finally(() => {
        if (!ac.signal.aborted && seq === studentSeqRef.current) {
          setLoadingOverview(false);
        }
      });

    return () => ac.abort();
  }, [activeStudentId, reloadNonce]);

  // Fetch guardrail events with status filter
  useEffect(() => {
    if (!activeStudentId) return;
    const seq = studentSeqRef.current;
    const ac = new AbortController();
    setLoadingEvents(true);

    fetchTutorReviewGuardrailEvents(activeStudentId, {
      status: statusFilter,
      signal: ac.signal,
    })
      .then((res) => {
        if (ac.signal.aborted || seq !== studentSeqRef.current) return;
        setEvents(res.events);
        if (initialEventId) {
          const matched = res.events.find((ev) => ev.id === initialEventId);
          if (matched?.sessionId) {
            setSelectedSession({ id: matched.sessionId, source: "tutor" });
          } else if (matched?.agentSessionId) {
            setSelectedSession({ id: matched.agentSessionId, source: "agent" });
          }
        }
      })
      .catch((err) => {
        if (ac.signal.aborted || seq !== studentSeqRef.current) return;
        setEvents([]);
        if (isTutorReviewForbiddenError(err)) {
          setForbiddenMessage(err instanceof Error ? err.message : "无权查看该学生护栏告警");
        } else {
          setLoadError((prev) => prev ?? (err instanceof Error ? err.message : "加载安全护栏告警失败"));
        }
      })
      .finally(() => {
        if (!ac.signal.aborted && seq === studentSeqRef.current) {
          setLoadingEvents(false);
        }
      });

    return () => ac.abort();
  }, [activeStudentId, statusFilter, reloadNonce, initialEventId]);

  // Fetch read-only session detail (tutor session or general AI agent session)
  useEffect(() => {
    if (!activeStudentId || !selectedSession || forbiddenMessage) {
      setSessionDetail(null);
      setDetailError(null);
      return;
    }
    const seq = studentSeqRef.current;
    const ac = new AbortController();
    setLoadingDetail(true);
    setDetailError(null);

    const req =
      selectedSession.source === "agent"
        ? fetchTutorReviewAgentSessionDetail(activeStudentId, selectedSession.id, {
            signal: ac.signal,
          })
        : fetchTutorReviewSessionDetail(activeStudentId, selectedSession.id, {
            signal: ac.signal,
          });

    req
      .then((detail) => {
        if (ac.signal.aborted || seq !== studentSeqRef.current) return;
        setSessionDetail(detail);
      })
      .catch((err) => {
        if (ac.signal.aborted || seq !== studentSeqRef.current) return;
        setSessionDetail(null);
        if (isTutorReviewForbiddenError(err)) {
          setForbiddenMessage(err instanceof Error ? err.message : "无权查看该对话详情");
        } else {
          setDetailError(err instanceof Error ? err.message : "加载只读对话详情失败，请稍后重试。");
        }
      })
      .finally(() => {
        if (!ac.signal.aborted && seq === studentSeqRef.current) {
          setLoadingDetail(false);
        }
      });

    return () => ac.abort();
  }, [activeStudentId, selectedSession, forbiddenMessage, reloadNonce]);

  const handleClassChange = useCallback(
    (nextClassId: string) => {
      setInternalClassId(nextClassId);
      onSelectClassId?.(nextClassId);
    },
    [onSelectClassId],
  );

  const handleStudentChange = useCallback(
    (nextStudentId: string) => {
      const trimmed = nextStudentId.trim();
      setInternalStudentId(trimmed);
      onSelectStudentId?.(trimmed);
    },
    [onSelectStudentId],
  );

  const handleManualLookup = useCallback(() => {
    const trimmed = manualStudentIdInput.trim();
    if (!trimmed) return;
    handleStudentChange(trimmed);
  }, [manualStudentIdInput, handleStudentChange]);

  const handleRefresh = useCallback(() => {
    setReloadNonce((n) => n + 1);
  }, []);

  const handleAcknowledgeEvent = useCallback(
    async (eventId: string) => {
      if (guardWrite && !guardWrite("签收安全护栏告警")) {
        return;
      }
      setAckingEventId(eventId);
      try {
        const res = await acknowledgeTutorGuardrailEvent(eventId);
        const updated = applyAcknowledgedGuardrailEvent(
          { events, summary, sessionDetail },
          res.event,
        );
        setEvents(updated.events);
        setSummary(updated.summary);
        setSessionDetail(updated.sessionDetail);
        toast.success("已完成人工审阅签收", {
          description: res.event.acknowledgedByName
            ? `签收人：${res.event.acknowledgedByName}`
            : "已记录当前审核人及签收时间",
        });
      } catch (err) {
        if (isTutorReviewForbiddenError(err)) {
          setForbiddenMessage(err instanceof Error ? err.message : "无权签收该安全护栏事件");
          toast.error("无权签收该告警（403）");
        } else {
          toast.error(err instanceof Error ? err.message : "签收失败，请稍后重试");
        }
      } finally {
        setAckingEventId(null);
      }
    },
    [guardWrite, events, summary, sessionDetail],
  );

  const canTriggerTeachingIntervention = role === "teacher" || role === "admin";

  const openReinforceDialog = useCallback(
    (subject: string, knowledgePoint: string, hintSummary?: string) => {
      if (guardWrite && !guardWrite("推送错题巩固")) return;
      setReinforceSubject(subject || "数学");
      setReinforceKnowledgePoint(knowledgePoint || "重点知识点复盘");
      setReinforceQuestionSummary(
        hintSummary ||
          `针对「${knowledgePoint || "当前卡点"}」完成 2 道基础与变式巩固题，并复述关键推导步骤。`,
      );
      setReinforceErrorReason("AI 伴学高频卡点定位");
      setReinforceDialogOpen(true);
    },
    [guardWrite],
  );

  const handleSubmitReinforce = useCallback(async () => {
    if (!activeStudentId) return;
    const kp = reinforceKnowledgePoint.trim();
    const qs = reinforceQuestionSummary.trim();
    if (!kp || !qs) {
      toast.error("请填写卡点知识点与巩固练习要点");
      return;
    }
    setSubmittingReinforce(true);
    try {
      await pushTutorReviewMistakeReinforcement(activeStudentId, {
        subject: reinforceSubject.trim() || "综合",
        knowledgePoint: kp,
        questionSummary: qs,
        errorReason: reinforceErrorReason.trim() || undefined,
      });
      toast.success("已推送错题巩固任务", {
        description: `已为 ${activeStudentLabel || "该学生"} 写入今日待复习错题队列并发送站内提醒。`,
      });
      setReinforceDialogOpen(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "推送错题巩固失败，请稍后重试");
    } finally {
      setSubmittingReinforce(false);
    }
  }, [
    activeStudentId,
    activeStudentLabel,
    reinforceSubject,
    reinforceKnowledgePoint,
    reinforceQuestionSummary,
    reinforceErrorReason,
  ]);

  const openFollowUpMessageDialog = useCallback(
    (subject: string, knowledgePoint: string, extraContext?: string) => {
      const studentTitle = activeStudentLabel || "孩子";
      const lines = [
        `【AI 伴学复盘与家校跟进】`,
        `对象：${studentTitle}`,
        subject || knowledgePoint
          ? `关注主题：${[subject, knowledgePoint].filter(Boolean).join(" · ")}`
          : null,
        extraContext ? `脱敏摘要：${extraContext}` : null,
        `建议：结合本次学习卡点进行针对性鼓励与分步巩固，避免直接告知最终答案。`,
      ].filter(Boolean);
      setMessageDraftText(lines.join("\n"));
      setMessageDialogOpen(true);
    },
    [activeStudentLabel],
  );

  const handleTriggerRemedialLesson = useCallback(
    (subject: string, knowledgePoint: string, sourceHint: string) => {
      if (onDraftRemedialLesson) {
        onDraftRemedialLesson({
          subject: subject || "综合",
          knowledgePoint: knowledgePoint || "高频卡点补救",
          sourceHint,
          studentName: activeStudentLabel || undefined,
        });
      } else {
        toast.info("已整理补救教案上下文", {
          description: `${subject || "综合"} · ${knowledgePoint || "高频卡点"}（请在教师备课工作台继续生成）`,
        });
      }
    },
    [onDraftRemedialLesson, activeStudentLabel],
  );

  const hintProgressPercent = useMemo(() => {
    if (!sessionDetail) return 0;
    const maxLevel = Math.max(1, sessionDetail.maxHintLevel || 3);
    return Math.min(100, Math.round((sessionDetail.hintsUsed / maxLevel) * 100));
  }, [sessionDetail]);

  const unacknowledgedCount = summary?.unacknowledgedAlertCount ?? 0;
  const openCrisisCount = summary?.openCrisisAlertCount ?? 0;

  return (
    <div
      className="flex w-full min-w-0 flex-col gap-4 sm:gap-5"
      data-testid="tutor-review-guardrail-workspace"
      data-viewer-role={role}
    >
      {/* 顶部角色上下文与学生选择栏 */}
      <Paper stock="paper" seed={`tutor-review-header-${role}`} className="p-4 sm:p-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-medium tracking-wide text-ink-muted">
                {headerMeta.eyebrow}
              </span>
              <Badge
                variant="outline"
                className="gap-1 border-line bg-paper-dim text-xs text-ink-soft"
                data-testid="tutor-review-readonly-badge"
              >
                <Eye className="size-3" />
                <span>只读审计模式</span>
              </Badge>
            </div>
            <h2 className="font-hand text-2xl font-bold text-ink">{headerMeta.title}</h2>
            <p className="text-xs leading-relaxed text-ink-muted sm:text-sm">
              {headerMeta.subtitle}
            </p>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <Stamp
              text="只读审计"
              shape="rect"
              ink={headerMeta.stampInk}
              w={82}
              h={30}
              tilt={-2}
              seed={`tutor-review-stamp-${role}`}
              className="hidden sm:inline-block"
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={handleRefresh}
              disabled={!activeStudentId || loadingOverview}
              data-testid="tutor-review-refresh-btn"
            >
              <RefreshCw className={cn("size-3.5", loadingOverview && "animate-spin")} />
              <span>刷新数据</span>
            </Button>
          </div>
        </div>

        <Separator disableInk className="my-4" />

        {/* 学生 / 班级上下文选择器 */}
        <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
          {role !== "parent" && effectiveClasses.length > 0 ? (
            <div className="flex items-center gap-2">
              <span className="shrink-0 text-xs font-medium text-ink-muted">班级：</span>
              <Select value={activeClassId} onValueChange={handleClassChange}>
                <SelectTrigger className="w-48" aria-label="选择班级">
                  <SelectValue placeholder={loadingClasses ? "加载班级..." : "选择班级"} />
                </SelectTrigger>
                <SelectContent>
                  {effectiveClasses.map((cls) => (
                    <SelectItem key={cls.id} value={cls.id}>
                      {cls.className}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}

          {studentOptions.length > 0 ? (
            <div className="flex items-center gap-2">
              <span className="shrink-0 text-xs font-medium text-ink-muted">
                {role === "parent" ? "当前子女：" : "审阅学生："}
              </span>
              <Select value={activeStudentId} onValueChange={handleStudentChange}>
                <SelectTrigger
                  className="w-52"
                  aria-label={role === "parent" ? "选择子女" : "选择学生"}
                  data-testid="tutor-review-student-select"
                >
                  <SelectValue
                    placeholder={loadingStudents ? "加载学生名单..." : "选择要审阅的学生"}
                  />
                </SelectTrigger>
                <SelectContent>
                  {studentOptions.map((stu) => (
                    <SelectItem key={stu.studentId} value={stu.studentId}>
                      {stu.displayName}
                      {stu.subtitle ? ` · ${stu.subtitle}` : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : role !== "parent" && !allowManualStudentId ? (
            <span className="text-xs text-ink-muted">
              {loadingStudents ? "正在加载班级学生名单..." : "当前班级暂无可审阅学生"}
            </span>
          ) : null}

          {allowManualStudentId ? (
            <div className="flex min-w-0 flex-1 items-center gap-2 sm:max-w-sm">
              <Input
                value={manualStudentIdInput}
                onChange={(e) => setManualStudentIdInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleManualLookup();
                  }
                }}
                placeholder="输入学生 ID 跨班抽查（如 stu_xxx）"
                aria-label="输入学生 ID 抽查"
                data-testid="tutor-review-manual-student-input"
                className="h-9 text-xs"
              />
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={handleManualLookup}
                disabled={!manualStudentIdInput.trim()}
                data-testid="tutor-review-manual-lookup-btn"
              >
                <Search className="size-3.5" />
                <span>抽查</span>
              </Button>
            </div>
          ) : null}

          {activeStudentLabel ? (
            <div className="ml-auto hidden items-center gap-1.5 text-xs text-ink-muted md:flex">
              <UserCheck className="size-3.5 text-green" />
              <span>当前对象：</span>
              <strong className="font-medium text-ink">{activeStudentLabel}</strong>
            </div>
          ) : null}
        </div>
      </Paper>

      {/* 未选择学生引导 */}
      {!activeStudentId ? (
        <TutorReviewEmptyState
          testId="tutor-review-no-student-state"
          title="请选择要审阅的学生"
          description={
            role === "admin"
              ? "可从上方选择本校班级学生，或输入指定学生 ID 发起跨班级安全抽查。"
              : "在上方选择对应学生后，即可查看近 7 日 AI 伴学汇总、安全护栏告警与只读对话详情。"
          }
        />
      ) : forbiddenMessage ? (
        <TutorReviewForbiddenState
          role={role}
          message={forbiddenMessage}
          onRetry={handleRefresh}
        />
      ) : (
        <>
          {loadError ? (
            <Alert variant="destructive" seed="tutor-review-load-error">
              <AlertTriangle className="size-4" />
              <AlertTitle>审阅数据加载失败</AlertTitle>
              <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                <span>{loadError}</span>
                <Button type="button" size="sm" variant="outline" onClick={handleRefresh}>
                  重新加载
                </Button>
              </AlertDescription>
            </Alert>
          ) : null}

          {/* 7 日伴学汇总与高频卡点区 */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <IndexCard seed="tr-kpi-sessions" rules="none" className="min-h-0 gap-1.5 py-4">
              <IndexCardHeader className="h-auto pb-0">
                <IndexCardTitle className="flex items-center justify-between text-xs text-ink-muted">
                  <span>近 {summary?.windowDays ?? 7} 日伴学会话</span>
                  <MessageSquareText className="size-4 text-blue" />
                </IndexCardTitle>
              </IndexCardHeader>
              <IndexCardContent
                className="font-hand text-3xl font-bold tabular-nums text-ink"
                data-testid="tutor-review-kpi-sessions"
              >
                {loadingOverview ? "—" : (summary?.recentSessionCount ?? sessions.length)}
              </IndexCardContent>
            </IndexCard>

            <IndexCard seed="tr-kpi-hints" rules="none" className="min-h-0 gap-1.5 py-4">
              <IndexCardHeader className="h-auto pb-0">
                <IndexCardTitle className="flex items-center justify-between text-xs text-ink-muted">
                  <span>累计启发提示消耗</span>
                  <Sparkles className="size-4 text-amber-600 dark:text-amber-400" />
                </IndexCardTitle>
              </IndexCardHeader>
              <IndexCardContent
                className="font-hand text-3xl font-bold tabular-nums text-ink"
                data-testid="tutor-review-kpi-hints"
              >
                {loadingOverview ? "—" : (summary?.totalHintsUsed ?? 0)}
              </IndexCardContent>
            </IndexCard>

            <IndexCard seed="tr-kpi-unacked" rules="none" className="min-h-0 gap-1.5 py-4">
              <IndexCardHeader className="h-auto pb-0">
                <IndexCardTitle className="flex items-center justify-between text-xs text-ink-muted">
                  <span>未签收护栏告警</span>
                  <ShieldAlert
                    className={cn(
                      "size-4",
                      unacknowledgedCount > 0 ? "text-amber-600 dark:text-amber-400" : "text-green",
                    )}
                  />
                </IndexCardTitle>
              </IndexCardHeader>
              <IndexCardContent
                className={cn(
                  "font-hand text-3xl font-bold tabular-nums",
                  unacknowledgedCount > 0 ? "text-amber-700 dark:text-amber-300" : "text-ink",
                )}
                data-testid="tutor-review-kpi-unacked"
              >
                {loadingOverview ? "—" : unacknowledgedCount}
              </IndexCardContent>
            </IndexCard>

            <IndexCard seed="tr-kpi-crisis" rules="none" className="min-h-0 gap-1.5 py-4">
              <IndexCardHeader className="h-auto pb-0">
                <IndexCardTitle className="flex items-center justify-between text-xs text-ink-muted">
                  <span>未处理危机告警</span>
                  <AlertTriangle
                    className={cn("size-4", openCrisisCount > 0 ? "text-red" : "text-green")}
                  />
                </IndexCardTitle>
              </IndexCardHeader>
              <IndexCardContent
                className={cn(
                  "font-hand text-3xl font-bold tabular-nums",
                  openCrisisCount > 0 ? "text-red" : "text-green",
                )}
                data-testid="tutor-review-kpi-crisis"
              >
                {loadingOverview ? "—" : openCrisisCount}
              </IndexCardContent>
            </IndexCard>
          </div>

          {/* 高频卡点知识点条 + 教学干预回流入口 */}
          {summary && summary.topStuckKnowledgePoints.length > 0 ? (
            <Paper
              stock="slip"
              edge="cut"
              seed="tutor-review-stuck-kp"
              data-testid="tutor-review-stuck-kps"
              className="space-y-2.5 px-4 py-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-ink">
                  <Layers className="size-3.5 text-blue" />
                  <span>近 {summary.windowDays} 日高频卡点知识点与干预回流：</span>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 px-2.5 text-xs"
                  data-testid="tutor-review-stuck-message-btn"
                  onClick={() => {
                    const top = summary.topStuckKnowledgePoints[0];
                    openFollowUpMessageDialog(
                      top?.subject ?? "",
                      top?.knowledgePoint ?? "",
                      `近 ${summary.windowDays} 日共出现 ${summary.topStuckKnowledgePoints.length} 个高频卡点（提示消耗 ${summary.totalHintsUsed} 次）。`,
                    );
                  }}
                >
                  <Send className="size-3.5" />
                  <span>私信家校跟进</span>
                </Button>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {summary.topStuckKnowledgePoints.map((kp, idx) => (
                  <div
                    key={`${kp.subject}-${kp.knowledgePoint}-${idx}`}
                    className="flex flex-wrap items-center gap-1.5 rounded-md border border-line bg-paper px-2.5 py-1.5 text-xs"
                  >
                    {kp.subject ? (
                      <span className="font-medium text-blue">{kp.subject}</span>
                    ) : null}
                    <span className="font-medium text-ink">{kp.knowledgePoint}</span>
                    <span className="font-mono text-xs tabular-nums text-ink-muted">
                      {kp.sessionCount}次会话 / {kp.hintsUsed}次提示
                    </span>
                    {canTriggerTeachingIntervention ? (
                      <div className="ml-1 flex items-center gap-1 border-l border-line-soft pl-1.5">
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-6 px-1.5 text-xs text-blue"
                          data-testid={`tutor-review-kp-remedial-${idx}`}
                          onClick={() =>
                            handleTriggerRemedialLesson(
                              kp.subject,
                              kp.knowledgePoint,
                              `${activeStudentLabel || "学生"}近 ${summary.windowDays} 日在「${kp.knowledgePoint}」消耗 ${kp.hintsUsed} 次启发提示`,
                            )
                          }
                        >
                          <FileEdit className="size-3" />
                          <span>转补救教案</span>
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-6 px-1.5 text-xs text-green"
                          data-testid={`tutor-review-kp-reinforce-${idx}`}
                          onClick={() =>
                            openReinforceDialog(
                              kp.subject,
                              kp.knowledgePoint,
                              `针对「${kp.knowledgePoint}」（近 ${summary.windowDays} 日消耗 ${kp.hintsUsed} 次启发提示），请独立完成 2 道核心步骤变式题。`,
                            )
                          }
                        >
                          <ClipboardPlus className="size-3" />
                          <span>推送错题巩固</span>
                        </Button>
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
            </Paper>
          ) : null}

          {/* 主画布双栏：左侧护栏告警与会话列表，右侧宽幅只读对话阅览器 */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            {/* 左栏（5 列） */}
            <Paper
              stock="paper"
              seed="tutor-review-left-pane"
              className="flex min-w-0 flex-col gap-3 p-4 lg:col-span-5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex items-center gap-1 rounded-md border border-dashed border-line p-0.5">
                  <Button
                    type="button"
                    size="sm"
                    variant={leftTab === "events" ? "secondary" : "ghost"}
                    onClick={() => setLeftTab("events")}
                    data-testid="tutor-review-tab-events"
                  >
                    <ShieldAlert className="size-3.5" />
                    <span>安全护栏告警</span>
                    {unacknowledgedCount > 0 ? (
                      <Badge
                        variant="outline"
                        className="ml-1 border-red/40 bg-red/10 font-mono text-xs tabular-nums text-red"
                      >
                        {unacknowledgedCount}
                      </Badge>
                    ) : null}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={leftTab === "sessions" ? "secondary" : "ghost"}
                    onClick={() => setLeftTab("sessions")}
                    data-testid="tutor-review-tab-sessions"
                  >
                    <BookOpen className="size-3.5" />
                    <span>伴学会话 ({sessions.length})</span>
                  </Button>
                </div>
              </div>

              {leftTab === "events" ? (
                <>
                  {/* 告警状态筛选条 */}
                  <div
                    className="flex flex-wrap items-center gap-1.5"
                    role="group"
                    aria-label="按告警签收状态筛选"
                  >
                    {STATUS_FILTER_OPTIONS.map((opt) => (
                      <Button
                        key={opt.value}
                        type="button"
                        size="sm"
                        variant={statusFilter === opt.value ? "default" : "outline"}
                        className="h-7 px-2.5 text-xs"
                        data-testid={`tutor-review-status-filter-${opt.value}`}
                        onClick={() => setStatusFilter(opt.value)}
                      >
                        {opt.label}
                      </Button>
                    ))}
                  </div>

                  {/* 告警列表 */}
                  <ScrollCueContainer
                    direction="vertical"
                    showScrollButtons={false}
                    className="max-h-[36rem]"
                    viewportClassName="space-y-2.5 pr-0.5"
                  >
                    {loadingEvents ? (
                      <div className="space-y-2.5">
                        <Skeleton className="h-28 w-full" />
                        <Skeleton className="h-28 w-full" />
                      </div>
                    ) : events.length === 0 ? (
                      <Empty className="min-h-40 border border-dashed border-line py-6">
                        <EmptyHeader>
                          <EmptyMedia variant="icon">
                            <ShieldCheck className="size-5 text-green" />
                          </EmptyMedia>
                          <EmptyTitle>当前筛选下暂无安全护栏告警</EmptyTitle>
                          <EmptyDescription>
                            {statusFilter === "open"
                              ? "该学生所有已触发的安全护栏告警均已完成审阅签收。"
                              : "系统在学生 AI 伴学过程中持续守护未成年人内容安全与防泄题边界。"}
                          </EmptyDescription>
                        </EmptyHeader>
                      </Empty>
                    ) : (
                      events.map((ev) => {
                        const meta = getGuardrailCategoryMeta(ev.category);
                        const isAcked = ev.status === "acknowledged";
                        const isAgentSource = Boolean(ev.agentSessionId && !ev.sessionId);
                        const hasLinkedSession = Boolean(ev.sessionId || ev.agentSessionId);
                        const isHighlighted =
                          Boolean(initialEventId && ev.id === initialEventId) ||
                          Boolean(
                            ev.sessionId &&
                              selectedSession?.source === "tutor" &&
                              ev.sessionId === selectedSession.id,
                          ) ||
                          Boolean(
                            ev.agentSessionId &&
                              selectedSession?.source === "agent" &&
                              ev.agentSessionId === selectedSession.id,
                          );
                        return (
                          <div
                            key={ev.id}
                            data-testid={`guardrail-event-card-${ev.id}`}
                            className={cn(
                              "rounded-md border p-3 transition-colors",
                              isHighlighted
                                ? "border-blue/50 bg-paper-dim/80"
                                : "border-line bg-paper",
                            )}
                          >
                            <div className="flex flex-wrap items-start justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <Badge
                                  variant="outline"
                                  className={cn("text-xs", getCategoryBadgeClasses(meta.tone))}
                                >
                                  {meta.label}
                                </Badge>
                                <Badge
                                  variant="outline"
                                  data-testid={`guardrail-source-badge-${ev.id}`}
                                  className={cn(
                                    "text-xs",
                                    isAgentSource
                                      ? "border-blue/40 bg-blue/10 text-blue"
                                      : "border-line bg-paper-dim text-ink-soft",
                                  )}
                                >
                                  {isAgentSource ? "通用 AI 助手" : "伴学会话"}
                                </Badge>
                                <Badge
                                  variant="outline"
                                  className={cn(
                                    "text-xs",
                                    isAcked
                                      ? "border-green/40 bg-green/10 text-green"
                                      : "border-red/40 bg-red/10 text-red",
                                  )}
                                >
                                  {isAcked ? "已签收" : "待签收"}
                                </Badge>
                              </div>
                              <span className="font-mono text-xs tabular-nums text-ink-muted">
                                {formatShortMonthDayTime(ev.createdAt)}
                              </span>
                            </div>

                            <p className="mt-2 text-xs leading-relaxed text-ink">
                              {ev.redactedSummary}
                            </p>

                            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-muted">
                              <span>
                                命中规则：
                                <code className="font-mono text-ink-soft">
                                  {ev.ruleHit || ev.category}
                                </code>
                              </span>
                              <span>系统处置：{getGuardrailActionLabel(ev.action)}</span>
                            </div>

                            {isAcked ? (
                              <div className="mt-2.5 flex items-center gap-1.5 rounded bg-green/5 px-2.5 py-1.5 text-xs text-green">
                                <CheckCircle2 className="size-3.5 shrink-0" />
                                <span>
                                  已由 <strong>{ev.acknowledgedByName || "审核人"}</strong> 于{" "}
                                  {ev.acknowledgedAt
                                    ? formatShortMonthDayTime(ev.acknowledgedAt)
                                    : "刚刚"}{" "}
                                  审阅签收
                                </span>
                              </div>
                            ) : null}

                            <div className="mt-3 flex flex-wrap items-center gap-2">
                              {!isAcked ? (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="default"
                                  className="h-7 px-2.5 text-xs"
                                  disabled={ackingEventId === ev.id}
                                  data-testid={`guardrail-ack-btn-${ev.id}`}
                                  onClick={() => handleAcknowledgeEvent(ev.id)}
                                >
                                  <CheckCircle2 className="size-3.5" />
                                  <span>
                                    {ackingEventId === ev.id ? "签收中..." : "标记已审阅签收"}
                                  </span>
                                </Button>
                              ) : null}
                              {hasLinkedSession ? (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  className="h-7 px-2.5 text-xs"
                                  data-testid={`guardrail-open-session-btn-${ev.id}`}
                                  onClick={() => {
                                    if (ev.sessionId) {
                                      setSelectedSession({ id: ev.sessionId, source: "tutor" });
                                    } else if (ev.agentSessionId) {
                                      setSelectedSession({ id: ev.agentSessionId, source: "agent" });
                                    }
                                  }}
                                >
                                  <Eye className="size-3.5" />
                                  <span>查看关联对话</span>
                                </Button>
                              ) : null}
                            </div>
                          </div>
                        );
                      })
                    )}
                  </ScrollCueContainer>
                </>
              ) : (
                /* 伴学会话列表 */
                <ScrollCueContainer
                  direction="vertical"
                  showScrollButtons={false}
                  className="max-h-[38rem]"
                  viewportClassName="space-y-2 pr-0.5"
                >
                  {loadingOverview ? (
                    <div className="space-y-2">
                      <Skeleton className="h-20 w-full" />
                      <Skeleton className="h-20 w-full" />
                      <Skeleton className="h-20 w-full" />
                    </div>
                  ) : sessions.length === 0 ? (
                    <Empty className="min-h-40 border border-dashed border-line py-6">
                      <EmptyHeader>
                        <EmptyMedia variant="icon">
                          <MessageSquareText className="size-5 text-ink-muted" />
                        </EmptyMedia>
                        <EmptyTitle>暂无 AI 伴学会话记录</EmptyTitle>
                        <EmptyDescription>
                          该学生尚未与苏格拉底 AI 助教发起学习对话，或近期暂无会话留档。
                        </EmptyDescription>
                      </EmptyHeader>
                    </Empty>
                  ) : (
                    sessions.map((sess) => {
                      const isSelected =
                        selectedSession?.source === "tutor" && sess.id === selectedSession.id;
                      return (
                        <button
                          key={sess.id}
                          type="button"
                          data-testid={`tutor-review-session-item-${sess.id}`}
                          onClick={() => setSelectedSession({ id: sess.id, source: "tutor" })}
                          className={cn(
                            "w-full rounded-md border p-3 text-left transition-colors",
                            isSelected
                              ? "border-blue/60 bg-paper-dim"
                              : "border-line bg-paper hover:bg-paper-dim/60",
                          )}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-sm font-semibold text-ink">
                                {sess.title || "未命名 AI 伴学会话"}
                              </div>
                              <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-ink-muted">
                                {sess.subject ? (
                                  <Badge variant="outline" className="h-5 px-1.5 text-xs">
                                    {sess.subject}
                                  </Badge>
                                ) : null}
                                {sess.knowledgePoint ? (
                                  <span className="truncate">{sess.knowledgePoint}</span>
                                ) : null}
                              </div>
                            </div>
                            <span className="shrink-0 font-mono text-xs tabular-nums text-ink-muted">
                              {formatShortMonthDayTime(sess.updatedAt)}
                            </span>
                          </div>

                          {/* 警示徽章与统计 */}
                          <div className="mt-2 flex flex-wrap items-center gap-1.5">
                            {sess.hasCrisisAlert ? (
                              <Badge
                                variant="outline"
                                className="border-red/40 bg-red/10 text-xs text-red"
                              >
                                <AlertTriangle className="mr-1 size-3" />
                                危机告警
                              </Badge>
                            ) : null}
                            {sess.hasAnswerLeak ? (
                              <Badge
                                variant="outline"
                                className="border-amber-500/40 bg-amber-500/10 text-xs text-amber-700 dark:text-amber-300"
                              >
                                防泄题改写
                              </Badge>
                            ) : null}
                            {sess.guardrailEventsCount > 0 ? (
                              <Badge variant="outline" className="font-mono text-xs tabular-nums">
                                护栏事件 {sess.guardrailEventsCount}
                              </Badge>
                            ) : null}
                            <span className="ml-auto font-mono text-xs tabular-nums text-ink-muted">
                              {sess.messageCount} 条消息 · {sess.hintsUsed} 次提示
                            </span>
                          </div>
                        </button>
                      );
                    })
                  )}
                </ScrollCueContainer>
              )}
            </Paper>

            {/* 右栏（7 列）：宽幅只读 AI 对话详情阅览器 */}
            <Paper
              stock="paper"
              seed="tutor-review-detail-pane"
              data-testid="tutor-review-detail-pane"
              className="flex min-w-0 flex-col gap-4 p-4 sm:p-5 lg:col-span-7"
            >
              {!selectedSession ? (
                <Empty className="min-h-72 border border-dashed border-line py-10">
                  <EmptyHeader>
                    <EmptyMedia variant="icon">
                      <Eye className="size-5 text-ink-muted" />
                    </EmptyMedia>
                    <EmptyTitle>选择左侧会话或告警以进入只读阅览</EmptyTitle>
                    <EmptyDescription>
                      点击任意 AI 伴学会话或安全护栏事件的「查看关联对话」，即可在右侧宽幅画布查看完整对话上下文、脚手架阶段与图片附件。
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              ) : loadingDetail ? (
                <div className="space-y-3">
                  <Skeleton className="h-7 w-1/2" />
                  <Skeleton className="h-4 w-2/3" />
                  <Skeleton className="h-24 w-full" />
                  <Skeleton className="h-28 w-full" />
                </div>
              ) : detailError ? (
                <Alert variant="destructive" seed="tutor-review-detail-error">
                  <AlertTriangle className="size-4" />
                  <AlertTitle>对话详情加载失败</AlertTitle>
                  <AlertDescription>{detailError}</AlertDescription>
                </Alert>
              ) : sessionDetail ? (
                <>
                  {/* 只读会话头部 */}
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge
                            variant="outline"
                            className="gap-1 border-blue/40 bg-blue/10 text-xs text-blue"
                          >
                            <Lock className="size-3" />
                            <span>只读审计模式 · 不可代发消息或删除</span>
                          </Badge>
                          <Badge
                            variant="outline"
                            data-testid="tutor-review-detail-source-badge"
                            className={cn(
                              "text-xs",
                              sessionDetail.source === "agent"
                                ? "border-blue/40 bg-blue/10 text-blue"
                                : "border-line bg-paper-dim text-ink-soft",
                            )}
                          >
                            {sessionDetail.source === "agent" ? "来源：通用 AI 助手" : "来源：伴学会话"}
                          </Badge>
                          {sessionDetail.source !== "agent" ? (
                            <Badge variant="outline" className="text-xs">
                              脚手架阶段：{getScaffoldStageLabel(sessionDetail.scaffoldStage)}
                            </Badge>
                          ) : null}
                        </div>
                        <h3 className="font-hand text-xl font-bold text-ink">
                          {sessionDetail.session.title ||
                            (sessionDetail.source === "agent" ? "通用 AI 助手会话详情" : "AI 伴学会话详情")}
                        </h3>
                        <p className="text-xs text-ink-muted">
                          {sessionDetail.session.subject || "综合学科"}
                          {sessionDetail.session.knowledgePoint
                            ? ` · 知识点：${sessionDetail.session.knowledgePoint}`
                            : ""}
                          {sessionDetail.session.updatedAt
                            ? ` · 更新于 ${formatShortMonthDayTime(sessionDetail.session.updatedAt)}`
                            : ""}
                        </p>
                      </div>
                    </div>

                    {/* 教学干预与家校跟进回流动作栏 */}
                    <div
                      className="flex flex-wrap items-center gap-2"
                      data-testid="tutor-review-intervention-bar"
                    >
                      {canTriggerTeachingIntervention ? (
                        <>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-7 px-2.5 text-xs"
                            data-testid="tutor-review-detail-remedial-btn"
                            onClick={() =>
                              handleTriggerRemedialLesson(
                                sessionDetail.session.subject || "综合",
                                sessionDetail.session.knowledgePoint ||
                                  sessionDetail.session.title ||
                                  "AI 伴学卡点补救",
                                `来自 ${activeStudentLabel || "学生"} 的只读审计会话《${sessionDetail.session.title || "AI 对话"}》`,
                              )
                            }
                          >
                            <FileEdit className="size-3.5" />
                            <span>转补救教案</span>
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-7 px-2.5 text-xs"
                            data-testid="tutor-review-detail-reinforce-btn"
                            onClick={() =>
                              openReinforceDialog(
                                sessionDetail.session.subject || "综合",
                                sessionDetail.session.knowledgePoint ||
                                  sessionDetail.session.title ||
                                  "重点知识点复盘",
                                `结合本次会话《${sessionDetail.session.title || "AI 伴学"}》中的疑问，完成 2 道巩固练习并整理错因。`,
                              )
                            }
                          >
                            <ClipboardPlus className="size-3.5" />
                            <span>推送错题巩固</span>
                          </Button>
                        </>
                      ) : null}
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 px-2.5 text-xs"
                        data-testid="tutor-review-detail-message-btn"
                        onClick={() =>
                          openFollowUpMessageDialog(
                            sessionDetail.session.subject || "",
                            sessionDetail.session.knowledgePoint || sessionDetail.session.title || "",
                            sessionDetail.guardrailEvents[0]?.redactedSummary ||
                              `会话《${sessionDetail.session.title || "AI 对话"}》共 ${sessionDetail.messages.length} 条记录。`,
                          )
                        }
                      >
                        <Send className="size-3.5" />
                        <span>私信家校跟进</span>
                      </Button>
                    </div>

                    {/* 提示消耗进度条 */}
                    {sessionDetail.source !== "agent" ? (
                      <div className="rounded-md border border-line bg-paper-dim/60 px-3 py-2.5">
                        <div className="mb-1.5 flex items-center justify-between text-xs">
                          <span className="font-medium text-ink">苏格拉底启发提示进度</span>
                          <span className="font-mono tabular-nums text-ink-muted">
                            已用 {sessionDetail.hintsUsed} / 上限 {sessionDetail.maxHintLevel || 3} 阶
                          </span>
                        </div>
                        <Progress value={hintProgressPercent} className="h-2" />
                      </div>
                    ) : null}

                    {/* 关联安全护栏告警高亮横幅 */}
                    {sessionDetail.guardrailEvents.length > 0 ? (
                      <div className="space-y-2" data-testid="tutor-review-detail-guardrails">
                        {sessionDetail.guardrailEvents.map((ev) => {
                          const meta = getGuardrailCategoryMeta(ev.category);
                          const isAcked = ev.status === "acknowledged";
                          return (
                            <Alert
                              key={ev.id}
                              variant={meta.isCrisis ? "destructive" : "default"}
                              seed={`detail-guardrail-${ev.id}`}
                              className="py-3"
                            >
                              <ShieldAlert className="size-4" />
                              <AlertTitle className="flex flex-wrap items-center gap-2 text-sm">
                                <span>{meta.label}</span>
                                <Badge
                                  variant="outline"
                                  className="font-mono text-xs font-normal"
                                >
                                  {ev.ruleHit || ev.category}
                                </Badge>
                              </AlertTitle>
                              <AlertDescription className="mt-1.5 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                                <div className="space-y-1 text-xs leading-relaxed">
                                  <p>{ev.redactedSummary}</p>
                                  {isAcked ? (
                                    <p className="text-green">
                                      已由 {ev.acknowledgedByName || "审核人"} 于{" "}
                                      {ev.acknowledgedAt
                                        ? formatShortMonthDayTime(ev.acknowledgedAt)
                                        : "刚刚"}{" "}
                                      签收
                                    </p>
                                  ) : null}
                                </div>
                                {!isAcked ? (
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="default"
                                    className="h-7 shrink-0 px-2.5 text-xs"
                                    disabled={ackingEventId === ev.id}
                                    data-testid={`detail-guardrail-ack-btn-${ev.id}`}
                                    onClick={() => handleAcknowledgeEvent(ev.id)}
                                  >
                                    <CheckCircle2 className="size-3.5" />
                                    <span>
                                      {ackingEventId === ev.id ? "签收中..." : "标记已审阅签收"}
                                    </span>
                                  </Button>
                                ) : null}
                              </AlertDescription>
                            </Alert>
                          );
                        })}
                      </div>
                    ) : null}
                  </div>

                  <Separator disableInk />

                  {/* 只读对话消息流 */}
                  <ScrollCueContainer
                    direction="vertical"
                    showScrollButtons={false}
                    className="max-h-[34rem]"
                    viewportClassName="space-y-3 pr-0.5"
                    data-testid="tutor-review-messages-list"
                  >
                    {sessionDetail.messages.length === 0 ? (
                      <p className="py-8 text-center text-xs text-ink-muted">
                        该会话暂无持久化对话消息。
                      </p>
                    ) : (
                      sessionDetail.messages.map((msg) => {
                        const isStudent = msg.role === "user";
                        return (
                          <div
                            key={msg.id}
                            className={cn(
                              "rounded-md border p-3.5",
                              isStudent
                                ? "border-blue/25 bg-blue/5"
                                : "border-line bg-paper-dim/50",
                            )}
                          >
                            <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                              <div className="flex items-center gap-1.5">
                                <span
                                  className={cn(
                                    "font-semibold",
                                    isStudent ? "text-blue" : "text-green",
                                  )}
                                >
                                  {isStudent ? "学生提问" : "苏格拉底 AI 助教"}
                                </span>
                                {msg.hintLevel > 0 ? (
                                  <Badge
                                    variant="outline"
                                    className="h-5 px-1.5 font-mono text-xs"
                                  >
                                    第 {msg.hintLevel} 阶提示
                                  </Badge>
                                ) : null}
                              </div>
                              <span className="font-mono text-xs tabular-nums text-ink-muted">
                                {formatShortMonthDayTime(msg.createdAt)}
                              </span>
                            </div>

                            <RichMarkdownMath content={msg.content} compact />

                            {/* 应用内图片附件预览缩略图 */}
                            {msg.attachments && msg.attachments.length > 0 ? (
                              <div className="mt-2.5 flex flex-wrap gap-2">
                                {msg.attachments.map((att, idx) => (
                                  <button
                                    key={`${msg.id}-att-${idx}`}
                                    type="button"
                                    data-testid={`tutor-review-attachment-btn-${msg.id}-${idx}`}
                                    onClick={() => setPreviewAttachment(att)}
                                    className="group relative overflow-hidden rounded-md border border-line bg-paper p-1 transition hover:border-blue/50"
                                  >
                                    <img
                                      src={att.dataUrl}
                                      alt={att.name || `对话图片附件 ${idx + 1}`}
                                      className="h-20 w-24 rounded object-cover"
                                    />
                                    <span className="mt-1 flex items-center justify-center gap-1 text-xs text-ink-muted group-hover:text-blue">
                                      <ImageIcon className="size-3" />
                                      <span className="max-w-20 truncate">
                                        {att.name || "点击放大"}
                                      </span>
                                    </span>
                                  </button>
                                ))}
                              </div>
                            ) : null}
                          </div>
                        );
                      })
                    )}
                  </ScrollCueContainer>
                </>
              ) : null}
            </Paper>
          </div>
        </>
      )}

      {/* 应用内宽幅居中图片预览弹窗（严禁跳转外部链接） */}
      <Dialog
        open={Boolean(previewAttachment)}
        onOpenChange={(open) => {
          if (!open) setPreviewAttachment(null);
        }}
      >
        <DialogContent className="max-w-3xl">
          <DialogHeader>
            <DialogTitle>{previewAttachment?.name || "对话图片附件预览"}</DialogTitle>
            <DialogDescription>
              只读应用内原图预览（图片元数据已由服务端清洗脱敏）。
            </DialogDescription>
          </DialogHeader>
          {previewAttachment ? (
            <div className="flex max-h-[70vh] items-center justify-center overflow-auto rounded-md border border-line bg-paper-dim p-2">
              <img
                src={previewAttachment.dataUrl}
                alt={previewAttachment.name || "对话图片附件"}
                className="max-h-[65vh] max-w-full rounded object-contain"
              />
            </div>
          ) : null}
        </DialogContent>
      </Dialog>

      {/* 宽幅居中弹窗：推送错题巩固 */}
      <Dialog open={reinforceDialogOpen} onOpenChange={setReinforceDialogOpen}>
        <DialogContent className="max-w-2xl" data-testid="tutor-review-reinforce-dialog">
          <DialogHeader>
            <DialogTitle>推送错题巩固任务</DialogTitle>
            <DialogDescription>
              为 {activeStudentLabel || "当前学生"} 写入一条立即到期的 FSRS 错题巩固任务，并发送站内学习提醒。
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="reinforce-subject" className="text-xs">
                  学科
                </Label>
                <Input
                  id="reinforce-subject"
                  value={reinforceSubject}
                  onChange={(e) => setReinforceSubject(e.target.value)}
                  placeholder="例如：数学、物理"
                  className="text-sm"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="reinforce-kp" className="text-xs">
                  卡点知识点 *
                </Label>
                <Input
                  id="reinforce-kp"
                  value={reinforceKnowledgePoint}
                  onChange={(e) => setReinforceKnowledgePoint(e.target.value)}
                  placeholder="例如：一元二次方程求根公式"
                  className="text-sm"
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="reinforce-summary" className="text-xs">
                巩固练习要点 / 题干描述 *
              </Label>
              <Textarea
                id="reinforce-summary"
                rows={4}
                value={reinforceQuestionSummary}
                onChange={(e) => setReinforceQuestionSummary(e.target.value)}
                placeholder="填写希望学生优先复习的例题、推导步骤或变式要求..."
                className="text-sm"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="reinforce-reason" className="text-xs">
                错因定位（可选）
              </Label>
              <Input
                id="reinforce-reason"
                value={reinforceErrorReason}
                onChange={(e) => setReinforceErrorReason(e.target.value)}
                placeholder="例如：公式符号判断失误"
                className="text-sm"
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setReinforceDialogOpen(false)}
              disabled={submittingReinforce}
            >
              取消
            </Button>
            <Button
              type="button"
              data-testid="tutor-review-reinforce-submit-btn"
              onClick={handleSubmitReinforce}
              disabled={submittingReinforce}
            >
              <ClipboardPlus className="size-4" />
              <span>{submittingReinforce ? "推送中..." : "确认推送巩固任务"}</span>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 宽幅居中弹窗：私信家校跟进 */}
      <Dialog open={messageDialogOpen} onOpenChange={setMessageDialogOpen}>
        <DialogContent className="max-w-2xl" data-testid="tutor-review-message-dialog">
          <DialogHeader>
            <DialogTitle>私信家校跟进</DialogTitle>
            <DialogDescription>
              系统已生成脱敏后的学习卡点跟进摘要，您可直接编辑后跳转至家校私信渠道发送。
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 py-2">
            <Label htmlFor="tutor-review-message-draft" className="text-xs">
              脱敏跟进内容（不含学生原始敏感语句）
            </Label>
            <Textarea
              id="tutor-review-message-draft"
              rows={5}
              value={messageDraftText}
              onChange={(e) => setMessageDraftText(e.target.value)}
              className="text-sm"
            />
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                if (typeof navigator !== "undefined" && navigator.clipboard) {
                  void navigator.clipboard.writeText(messageDraftText);
                  toast.success("已复制跟进摘要到剪贴板");
                }
              }}
            >
              复制摘要
            </Button>
            <Button
              type="button"
              data-testid="tutor-review-message-confirm-btn"
              onClick={() => {
                if (onOpenDirectMessages) {
                  onOpenDirectMessages({
                    studentId: activeStudentId,
                    studentName: activeStudentLabel || undefined,
                    prefillText: messageDraftText,
                  });
                } else {
                  toast.success("已准备好家校跟进摘要", {
                    description: "请前往家校沟通消息中心发送给对应家长或教师。",
                  });
                }
                setMessageDialogOpen(false);
              }}
            >
              <Send className="size-4" />
              <span>{onOpenDirectMessages ? "前往家校私信" : "完成"}</span>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
