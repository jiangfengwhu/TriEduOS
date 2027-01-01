import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Eye,
  Image as ImageIcon,
  Layers,
  Lock,
  MessageSquareText,
  RefreshCw,
  Search,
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
  fetchTutorReviewGuardrailEvents,
  fetchTutorReviewSessionDetail,
  fetchTutorReviewSessions,
  getGuardrailActionLabel,
  getGuardrailCategoryMeta,
  getScaffoldStageLabel,
  isTutorReviewForbiddenError,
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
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
import { Paper } from "@/components/ui/paper";
import { Progress } from "@/components/ui/progress";
import { RichMarkdownMath } from "@/components/ui/rich-markdown-math";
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

  // Selected session detail state
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [sessionDetail, setSessionDetail] = useState<TutorReviewSessionDetailResponse | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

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
    setSelectedSessionId(null);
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
        setSelectedSessionId((prev) => {
          if (prev && res.sessions.some((s) => s.id === prev)) return prev;
          const prioritized =
            res.sessions.find((s) => s.hasCrisisAlert || s.guardrailEventsCount > 0) ??
            res.sessions[0];
          return prioritized?.id ?? null;
        });
      })
      .catch((err) => {
        if (ac.signal.aborted || seq !== studentSeqRef.current) return;
        setSessions([]);
        setSummary(null);
        setSelectedSessionId(null);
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
            setSelectedSessionId(matched.sessionId);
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

  // Fetch read-only session detail
  useEffect(() => {
    if (!activeStudentId || !selectedSessionId || forbiddenMessage) {
      setSessionDetail(null);
      setDetailError(null);
      return;
    }
    const seq = studentSeqRef.current;
    const ac = new AbortController();
    setLoadingDetail(true);
    setDetailError(null);

    fetchTutorReviewSessionDetail(activeStudentId, selectedSessionId, { signal: ac.signal })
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
  }, [activeStudentId, selectedSessionId, forbiddenMessage, reloadNonce]);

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

          {/* 高频卡点知识点条 */}
          {summary && summary.topStuckKnowledgePoints.length > 0 ? (
            <Paper
              stock="slip"
              edge="cut"
              seed="tutor-review-stuck-kp"
              data-testid="tutor-review-stuck-kps"
              className="flex flex-wrap items-center gap-2 px-4 py-3"
            >
              <div className="flex items-center gap-1.5 text-xs font-semibold text-ink">
                <Layers className="size-3.5 text-blue" />
                <span>近 {summary.windowDays} 日高频卡点知识点：</span>
              </div>
              {summary.topStuckKnowledgePoints.map((kp, idx) => (
                <Badge
                  key={`${kp.subject}-${kp.knowledgePoint}-${idx}`}
                  variant="outline"
                  className="gap-1.5 border-line bg-paper text-xs font-normal text-ink"
                >
                  {kp.subject ? (
                    <span className="font-medium text-blue">{kp.subject}</span>
                  ) : null}
                  <span>{kp.knowledgePoint}</span>
                  <span className="font-mono text-xs tabular-nums text-ink-muted">
                    {kp.sessionCount}次会话 / {kp.hintsUsed}次提示
                  </span>
                </Badge>
              ))}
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
                  <div className="max-h-[36rem] space-y-2.5 overflow-y-auto pr-0.5">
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
                        const isHighlighted =
                          Boolean(initialEventId && ev.id === initialEventId) ||
                          Boolean(ev.sessionId && ev.sessionId === selectedSessionId);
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
                              {ev.sessionId ? (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  className="h-7 px-2.5 text-xs"
                                  data-testid={`guardrail-open-session-btn-${ev.id}`}
                                  onClick={() => setSelectedSessionId(ev.sessionId ?? null)}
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
                  </div>
                </>
              ) : (
                /* 伴学会话列表 */
                <div className="max-h-[38rem] space-y-2 overflow-y-auto pr-0.5">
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
                      const isSelected = sess.id === selectedSessionId;
                      return (
                        <button
                          key={sess.id}
                          type="button"
                          data-testid={`tutor-review-session-item-${sess.id}`}
                          onClick={() => setSelectedSessionId(sess.id)}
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
                </div>
              )}
            </Paper>

            {/* 右栏（7 列）：宽幅只读 AI 对话详情阅览器 */}
            <Paper
              stock="paper"
              seed="tutor-review-detail-pane"
              data-testid="tutor-review-detail-pane"
              className="flex min-w-0 flex-col gap-4 p-4 sm:p-5 lg:col-span-7"
            >
              {!selectedSessionId ? (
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
                          <Badge variant="outline" className="text-xs">
                            脚手架阶段：{getScaffoldStageLabel(sessionDetail.scaffoldStage)}
                          </Badge>
                        </div>
                        <h3 className="font-hand text-xl font-bold text-ink">
                          {sessionDetail.session.title || "AI 伴学会话详情"}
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

                    {/* 提示消耗进度条 */}
                    <div className="rounded-md border border-line bg-paper-dim/60 px-3 py-2.5">
                      <div className="mb-1.5 flex items-center justify-between text-xs">
                        <span className="font-medium text-ink">苏格拉底启发提示进度</span>
                        <span className="font-mono tabular-nums text-ink-muted">
                          已用 {sessionDetail.hintsUsed} / 上限 {sessionDetail.maxHintLevel || 3} 阶
                        </span>
                      </div>
                      <Progress value={hintProgressPercent} className="h-2" />
                    </div>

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
                  <div
                    className="max-h-[34rem] space-y-3 overflow-y-auto pr-0.5"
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
                  </div>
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
    </div>
  );
}
