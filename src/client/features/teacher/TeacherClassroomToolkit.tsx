import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type SyntheticEvent,
} from "react";
import {
  AlertCircle,
  Award,
  ChevronDown,
  ChevronRight,
  Dices,
  Loader2,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Search,
  Settings2,
  Shuffle,
  Sparkles,
  ThumbsUp,
  Timer,
  Trash2,
  Users,
  Wrench,
} from "lucide-react";
import type {
  AwardBehaviorRequest,
  BehaviorCategory,
  BehaviorRule,
  ClassBehaviorSummaryResponse,
  ClassStudentSummary,
  SchoolClassSummary,
} from "@shared/types";
import {
  awardClassroomBehavior,
  createBehaviorRule,
  deleteBehaviorRule,
  fetchClassBehaviorSummary,
  listClassStudents,
} from "@/api";
import { useAgentWorkspaceRefresh } from "@/lib/use-agent-workspace-refresh";
import {
  getAsyncErrorMessage,
  isAbortLikeError,
  useLatestAsyncRequest,
} from "@/lib/use-latest-async-request";
import { useCloseOnRouteChange } from "@/hooks/use-close-on-route-change";
import {
  getSubjectTagLabel,
  partitionSubjectToolPluginsBySubject,
} from "@/features/subject-tools/registry";
import type { SubjectToolId, SubjectToolPlugin } from "@/features/subject-tools/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { FlipCard, FlipCardBack, FlipCardFront } from "@/components/ui/flip-card";
import {
  IndexCard,
  IndexCardContent,
  IndexCardHeader,
  IndexCardTitle,
} from "@/components/ui/index-card";
import { Input } from "@/components/ui/input";
import { Paper } from "@/components/ui/paper";
import { Progress } from "@/components/ui/progress";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
import { Seal } from "@/components/ui/seal";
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
  WorkbenchErrorState,
  useRoleSandboxWriteGuard,
} from "@/features/shared/workbench-primitives";
import { useI18nNamespace } from "@/i18n/context";

export interface ClassroomGroupMember {
  id: string;
  name: string;
}

export function formatBehaviorDelta(delta: number): string {
  return delta > 0 ? `+${delta}` : String(delta);
}

export function resolveActiveBehaviorRule(
  rules: ReadonlyArray<BehaviorRule>,
  selectedRuleId: string | null,
  preferredCategory: BehaviorCategory,
): BehaviorRule | null {
  if (selectedRuleId) {
    const matched = rules.find((r) => r.id === selectedRuleId);
    if (matched) return matched;
  }
  const byCategory = rules.find((r) => r.category === preferredCategory);
  if (byCategory) return byCategory;
  return rules[0] ?? null;
}

export function buildBehaviorAwardPayload(params: {
  studentUserIds: string[];
  activeRule: BehaviorRule | null;
  fallbackLabelZh: string;
  fallbackCategory: BehaviorCategory;
}): AwardBehaviorRequest {
  if (params.activeRule) {
    return {
      studentUserIds: params.studentUserIds,
      ruleId: params.activeRule.id,
      labelZh: params.activeRule.labelZh,
      labelEn: params.activeRule.labelEn || params.activeRule.labelZh,
      category: params.activeRule.category,
      delta: params.activeRule.defaultDelta,
      comment: params.activeRule.labelZh,
    };
  }
  const fallbackDelta = params.fallbackCategory === "needs_work" ? -1 : 1;
  return {
    studentUserIds: params.studentUserIds,
    labelZh: params.fallbackLabelZh,
    category: params.fallbackCategory,
    delta: fallbackDelta,
    comment: params.fallbackLabelZh,
  };
}

export function shuffleIntoClassroomGroups(
  roster: ReadonlyArray<ClassroomGroupMember>,
  groupCount: number,
  rng: () => number = Math.random,
): ClassroomGroupMember[][] {
  if (roster.length === 0) return [];
  const safeCount = Math.max(1, Math.trunc(groupCount));
  const shuffled = [...roster];
  for (let i = shuffled.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = shuffled[i];
    shuffled[i] = shuffled[j];
    shuffled[j] = tmp;
  }
  const buckets: ClassroomGroupMember[][] = Array.from({ length: safeCount }, () => []);
  shuffled.forEach((stu, i) => {
    buckets[i % safeCount].push(stu);
  });
  return buckets;
}

export interface TeacherClassroomToolkitProps {
  classes: SchoolClassSummary[];
  selectedClassId: string;
  onSelectClassId: (classId: string) => void;
  compact?: boolean;
  initialSubjectToolId?: SubjectToolId | null;
  onConsumeInitialSubjectToolId?: () => void;
  /** 当由外层 Sheet/工作台统一托管学科教具弹窗时传入，避免双层 Dialog 叠压 */
  onLaunchSubjectTool?: (toolId: SubjectToolId) => void;
}

const LazySubjectToolHost = lazy(() =>
  import("@/features/subject-tools/SubjectToolHost").then((m) => ({
    default: m.SubjectToolHost,
  })),
);

export function TeacherClassroomToolkit({
  classes,
  selectedClassId,
  compact = false,
  initialSubjectToolId = null,
  onConsumeInitialSubjectToolId,
  onLaunchSubjectTool,
}: TeacherClassroomToolkitProps) {
  const { tn } = useI18nNamespace("teacher");
  const { guardWrite } = useRoleSandboxWriteGuard("教师");
  const classDataRequest = useLatestAsyncRequest();
  const activeClass = useMemo(
    () => classes.find((c) => c.id === selectedClassId) ?? classes[0] ?? null,
    [classes, selectedClassId],
  );

  const [students, setStudents] = useState<ClassStudentSummary[]>([]);
  const [behaviorSummary, setBehaviorSummary] = useState<ClassBehaviorSummaryResponse | null>(null);
  const [loadingClassData, setLoadingClassData] = useState(false);
  const [rosterError, setRosterError] = useState<string | null>(null);
  const [behaviorError, setBehaviorError] = useState<string | null>(null);

  // Random picker with FlipCard
  const [flipped, setFlipped] = useState(false);
  const [pickedStudent, setPickedStudent] = useState<{ id: string; name: string } | null>(null);
  const [pickedHistory, setPickedHistory] = useState<string[]>([]);

  // Random groups
  const [groupCount, setGroupCount] = useState(3);
  const [groups, setGroups] = useState<ClassroomGroupMember[][]>([]);

  // Multi-dimensional classroom behavior rules & rule management
  const [behaviorCategory, setBehaviorCategory] = useState<BehaviorCategory>("positive");
  const [selectedRuleId, setSelectedRuleId] = useState<string | null>(null);
  const [awardingBehavior, setAwardingBehavior] = useState(false);
  const [rulesManagerOpen, setRulesManagerOpen] = useState(false);
  const [newRuleLabel, setNewRuleLabel] = useState("");
  const [newRuleCategory, setNewRuleCategory] = useState<BehaviorCategory>("positive");
  const [newRuleDelta, setNewRuleDelta] = useState(2);
  const [savingRule, setSavingRule] = useState(false);
  const [deletingRuleId, setDeletingRuleId] = useState<string | null>(null);

  // Praise roster search
  const [praiseSearch, setPraiseSearch] = useState("");

  // Timer
  const [totalSeconds, setTotalSeconds] = useState(180);
  const [remainingSeconds, setRemainingSeconds] = useState(180);
  const [running, setRunning] = useState(false);

  // 原生站内学科互动教具工作台状态（仅在未由外层 Sheet 托管时内部使用）
  const [internalSubjectToolId, setInternalSubjectToolId] = useState<SubjectToolId | null>(
    onLaunchSubjectTool ? null : (initialSubjectToolId ?? null),
  );
  const [otherToolsExpanded, setOtherToolsExpanded] = useState(false);

  const handleOpenSubjectTool = useCallback(
    (toolId: SubjectToolId) => {
      if (onLaunchSubjectTool) {
        onLaunchSubjectTool(toolId);
      } else {
        setInternalSubjectToolId(toolId);
      }
    },
    [onLaunchSubjectTool],
  );

  useEffect(() => {
    if (!initialSubjectToolId) return;
    handleOpenSubjectTool(initialSubjectToolId);
    onConsumeInitialSubjectToolId?.();
  }, [initialSubjectToolId, handleOpenSubjectTool, onConsumeInitialSubjectToolId]);

  useCloseOnRouteChange(internalSubjectToolId !== null, () => {
    setInternalSubjectToolId(null);
  });

  const partitionedSubjectTools = useMemo(
    () => partitionSubjectToolPluginsBySubject(activeClass?.subject, "teacher"),
    [activeClass?.subject],
  );

  const allTeacherTools = useMemo(
    () => [...partitionedSubjectTools.matched, ...partitionedSubjectTools.others],
    [partitionedSubjectTools.matched, partitionedSubjectTools.others],
  );

  const activeSubjectPlugin = useMemo(
    () => allTeacherTools.find((p) => p.id === internalSubjectToolId) ?? null,
    [allTeacherTools, internalSubjectToolId],
  );

  const renderSubjectToolButton = (plugin: SubjectToolPlugin, pinned: boolean) => {
    const Icon = plugin.icon;
    return (
      <button
        key={plugin.id}
        type="button"
        data-testid={`toolkit-subject-tool-${plugin.id}`}
        onClick={() => handleOpenSubjectTool(plugin.id)}
        className="flex items-start justify-between gap-2.5 rounded-sm border border-line-soft bg-paper/80 p-3 text-left transition-[background-color,border-color,transform] motion-reduce:transition-none hover:border-ink-you hover:bg-paper-shade/60 active:scale-[0.99] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ink-you"
      >
        <div className="flex min-w-0 items-start gap-2.5">
          <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-sm border border-line-soft bg-paper-shade text-ink-you">
            <Icon className="size-4" />
          </span>
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-hand text-sm font-bold text-ink">{plugin.name}</span>
              {plugin.subjects.map((tag) => (
                <Badge key={tag} variant="secondary" className="text-xs">
                  {getSubjectTagLabel(tag)}
                </Badge>
              ))}
              {pinned ? (
                <Badge variant="outline" className="text-xs">
                  {tn("toolkit.pinned", "本班推荐")}
                </Badge>
              ) : null}
            </div>
            <p className="line-clamp-2 text-xs text-ink-muted">{plugin.description}</p>
          </div>
        </div>
      </button>
    );
  };

  const loadClassData = useCallback(
    async (classId: string) => {
      if (!classId) return;
      const req = classDataRequest.begin();
      setLoadingClassData(true);
      setRosterError(null);
      setBehaviorError(null);
      try {
        const [stuRes, behRes] = await Promise.allSettled([
          listClassStudents(classId),
          fetchClassBehaviorSummary(classId, 20),
        ]);
        if (!req.isCurrent()) return;

        if (stuRes.status === "fulfilled") {
          setStudents(stuRes.value.students ?? []);
        } else if (!isAbortLikeError(stuRes.reason)) {
          setStudents([]);
          setRosterError(
            getAsyncErrorMessage(
              stuRes.reason,
              tn("toolkit.rosterLoadFailed", "加载班级学生名单失败，请重试"),
            ),
          );
        }

        if (behRes.status === "fulfilled") {
          setBehaviorSummary(behRes.value);
        } else if (!isAbortLikeError(behRes.reason)) {
          setBehaviorSummary(null);
          setBehaviorError(
            getAsyncErrorMessage(behRes.reason, tn("toolkit.behaviorLoadFailed", "加载课堂表扬记录失败")),
          );
        }
      } finally {
        if (req.isCurrent()) {
          setLoadingClassData(false);
        }
      }
    },
    [classDataRequest, tn],
  );

  useEffect(() => {
    classDataRequest.cancel();
    setStudents([]);
    setBehaviorSummary(null);
    setRosterError(null);
    setBehaviorError(null);
    setPickedStudent(null);
    setPickedHistory([]);
    setFlipped(false);
    setGroups([]);
    setPraiseSearch("");
    setBehaviorCategory("positive");
    setSelectedRuleId(null);
    setRulesManagerOpen(false);
    setNewRuleLabel("");
    if (activeClass?.id) {
      void loadClassData(activeClass.id);
    } else {
      setLoadingClassData(false);
    }
  }, [activeClass?.id, classDataRequest, loadClassData]);

  useAgentWorkspaceRefresh(
    ["behavior"],
    () => {
      if (activeClass?.id) {
        void loadClassData(activeClass.id);
      }
    },
    { enabled: Boolean(activeClass?.id) },
  );

  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => {
      setRemainingSeconds((prev) => {
        if (prev <= 1) {
          setRunning(false);
          toast.success(tn("toolkit.timerDone", "课堂倒计时结束！"));
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [running, tn]);

  const rosterPool = useMemo(
    () => students.map((s) => ({ id: s.studentId, name: s.displayName })),
    [students],
  );

  const filteredPraiseRoster = useMemo(() => {
    const q = praiseSearch.trim().toLowerCase();
    if (!q) return rosterPool;
    return rosterPool.filter((stu) => stu.name.toLowerCase().includes(q));
  }, [praiseSearch, rosterPool]);

  const handleDrawStudent = () => {
    if (rosterPool.length === 0) return;
    const remaining = rosterPool.filter((s) => !pickedHistory.includes(s.id));
    const pool = remaining.length > 0 ? remaining : rosterPool;
    const chosen = pool[Math.floor(Math.random() * pool.length)];
    if (!chosen) return;
    setPickedStudent(chosen);
    setPickedHistory((prev) => (remaining.length > 0 ? [...prev, chosen.id] : [chosen.id]));
    setFlipped(true);
  };

  const allBehaviorRules = useMemo(
    () => behaviorSummary?.rules ?? [],
    [behaviorSummary?.rules],
  );
  const positiveRules = useMemo(
    () => allBehaviorRules.filter((r) => r.category === "positive"),
    [allBehaviorRules],
  );
  const needsWorkRules = useMemo(
    () => allBehaviorRules.filter((r) => r.category === "needs_work"),
    [allBehaviorRules],
  );
  const visibleRules = behaviorCategory === "positive" ? positiveRules : needsWorkRules;

  const activeRule = useMemo(
    () => resolveActiveBehaviorRule(allBehaviorRules, selectedRuleId, behaviorCategory),
    [allBehaviorRules, selectedRuleId, behaviorCategory],
  );

  const effectiveCategory: BehaviorCategory = activeRule?.category ?? behaviorCategory;
  const effectiveDelta = activeRule?.defaultDelta ?? (behaviorCategory === "needs_work" ? -1 : 1);
  const effectiveDeltaText = formatBehaviorDelta(effectiveDelta);
  const effectiveRuleLabel =
    activeRule?.labelZh ??
    (behaviorCategory === "needs_work"
      ? tn("toolkit.defaultNeedsWorkLabel", "课堂待改进提醒")
      : tn("toolkit.praiseSpark", "课堂思维闪光点"));

  const studentPointsMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of behaviorSummary?.students ?? []) {
      map.set(item.studentUserId, item.totalPoints);
    }
    return map;
  }, [behaviorSummary?.students]);

  const handleSelectBehaviorCategory = (cat: BehaviorCategory) => {
    setBehaviorCategory(cat);
    const list = cat === "positive" ? positiveRules : needsWorkRules;
    setSelectedRuleId(list[0]?.id ?? null);
  };

  const handleShuffleGroups = () => {
    if (rosterPool.length === 0) return;
    setGroups(shuffleIntoClassroomGroups(rosterPool, groupCount));
  };

  const handleAwardBehavior = async (
    studentIds: string[],
    targetName: string,
    fallbackLabel?: string,
  ) => {
    if (!activeClass || studentIds.length === 0) return;
    if (!guardWrite(tn("toolkit.guardPraise", "记录课堂行为积分"))) return;
    const payload = buildBehaviorAwardPayload({
      studentUserIds: studentIds,
      activeRule,
      fallbackLabelZh: fallbackLabel ?? effectiveRuleLabel,
      fallbackCategory: behaviorCategory,
    });
    const appliedDelta = payload.delta ?? effectiveDelta;
    const appliedLabel = payload.labelZh ?? effectiveRuleLabel;
    setAwardingBehavior(true);
    try {
      await awardClassroomBehavior(activeClass.id, payload);
      if (studentIds.length === 1) {
        toast.success(
          tn("toolkit.behaviorAwardedSingle", "已为「{name}」记录：{label}（{delta}）", {
            name: targetName,
            label: appliedLabel,
            delta: formatBehaviorDelta(appliedDelta),
          }),
        );
      } else {
        const totalDelta = appliedDelta * studentIds.length;
        toast.success(
          tn(
            "toolkit.behaviorAwardedBatch",
            "已为「{target}」（{count} 人）记录「{label}」（每人 {delta}，合计 {totalDelta}）",
            {
              target: targetName,
              count: studentIds.length,
              label: appliedLabel,
              delta: formatBehaviorDelta(appliedDelta),
              totalDelta: formatBehaviorDelta(totalDelta),
            },
          ),
        );
      }
      await loadClassData(activeClass.id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tn("toolkit.praiseFailed", "记录行为积分失败"));
    } finally {
      setAwardingBehavior(false);
    }
  };

  const handleCreateRule = async (e: SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!activeClass || !guardWrite(tn("toolkit.guardCreateRule", "新增课堂行为规则"))) return;
    const labelZh = newRuleLabel.trim();
    if (!labelZh) {
      toast.error(tn("toolkit.ruleNameRequired", "请输入规则名称"));
      return;
    }
    const absDelta = Math.abs(Math.trunc(Number(newRuleDelta)));
    if (!Number.isFinite(absDelta) || absDelta < 1 || absDelta > 20) {
      toast.error(tn("toolkit.ruleDeltaRange", "分值需为 1–20 的整数"));
      return;
    }
    const signedDelta = newRuleCategory === "needs_work" ? -absDelta : absDelta;
    setSavingRule(true);
    try {
      const res = await createBehaviorRule(activeClass.id, {
        labelZh,
        labelEn: labelZh,
        category: newRuleCategory,
        defaultDelta: signedDelta,
        scope: "class",
      });
      setNewRuleLabel("");
      setBehaviorCategory(res.rule.category);
      setSelectedRuleId(res.rule.id);
      toast.success(
        tn("toolkit.ruleCreated", "已新增规则「{label}」（{delta}）", {
          label: res.rule.labelZh,
          delta: formatBehaviorDelta(res.rule.defaultDelta),
        }),
      );
      await loadClassData(activeClass.id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tn("toolkit.ruleCreateFailed", "新增行为规则失败"));
    } finally {
      setSavingRule(false);
    }
  };

  const handleDeleteRule = async (rule: BehaviorRule) => {
    if (!activeClass || !guardWrite(tn("toolkit.guardDeleteRule", "删除自定义行为规则"))) return;
    if (!rule.classId) {
      toast.info(tn("toolkit.systemRuleReadonly", "系统默认规则不可删除"));
      return;
    }
    setDeletingRuleId(rule.id);
    try {
      await deleteBehaviorRule(activeClass.id, rule.id);
      if (selectedRuleId === rule.id) {
        setSelectedRuleId(null);
      }
      toast.success(tn("toolkit.ruleDeleted", "已删除规则「{label}」", { label: rule.labelZh }));
      await loadClassData(activeClass.id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tn("toolkit.ruleDeleteFailed", "删除行为规则失败"));
    } finally {
      setDeletingRuleId(null);
    }
  };

  const mins = String(Math.floor(remainingSeconds / 60)).padStart(2, "0");
  const secs = String(remainingSeconds % 60).padStart(2, "0");
  const timerPercent = totalSeconds > 0 ? Math.round((remainingSeconds / totalSeconds) * 100) : 0;

  return (
    <div className="flex flex-col gap-6">
      {rosterError ? (
        <WorkbenchErrorState
          compact
          title={tn("toolkit.rosterErrorTitle", "班级学生名单加载失败")}
          error={rosterError}
          retrying={loadingClassData}
          onRetry={() => {
            if (activeClass?.id) void loadClassData(activeClass.id);
          }}
          testId="toolkit-roster-error-state"
          retryTestId="toolkit-roster-retry-btn"
        />
      ) : null}

      <div className={compact ? "flex flex-col gap-5" : "grid grid-cols-1 gap-6 lg:grid-cols-12"}>
        {/* 随机点名抽签活页纸 + FlipCard */}
        <div className={compact ? "" : "lg:col-span-6"}>
          <Paper stock="paper" rules="none" fastener="pin" seed="toolkit-random-picker" className="space-y-4 p-5">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0 flex-1">
                <h3 className="flex items-center gap-1.5 font-hand text-xl font-bold text-ink">
                  <Dices className="size-5 shrink-0 text-marker" />
                  <span className="truncate">{tn("toolkit.pickerTitle", "随机点名抽签纸")}</span>
                </h3>
                <p className="text-xs text-ink-muted">
                  {tn("toolkit.pickerDesc", "点击翻牌抽取一位同学（已自动防重复：{picked}/{total}）", {
                    picked: pickedHistory.length,
                    total: rosterPool.length,
                  })}
                </p>
              </div>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="shrink-0"
                disabled={rosterPool.length === 0 && pickedHistory.length === 0}
                onClick={() => {
                  setPickedHistory([]);
                  setPickedStudent(null);
                  setFlipped(false);
                }}
              >
                <RotateCcw className="size-3.5" />
                <span>{tn("toolkit.resetPicker", "重置签筒")}</span>
              </Button>
            </div>

            <div className="flex flex-col items-center gap-4 py-2">
              <FlipCard
                flipped={flipped}
                onFlippedChange={setFlipped}
                label={tn("toolkit.flipAria", "翻转点名签卡")}
                className="h-44 w-full max-w-xs"
              >
                <FlipCardFront rules="none" seed="picker-front">
                  <Seal variant="wax" text={tn("toolkit.sealDraw", "抽签")} tone="marker" size={44} decorative />
                  <span className="mt-2 font-hand text-base text-ink-muted">
                    {loadingClassData
                      ? tn("toolkit.loadingRoster", "正在读取本班名单...")
                      : rosterError
                        ? tn("toolkit.rosterErrorHint", "名单加载失败，请先点击重试")
                        : rosterPool.length === 0
                          ? tn("toolkit.noStudents", "当前班级暂无学生")
                          : tn("toolkit.clickToDraw", "点击下方按钮随机点名")}
                  </span>
                </FlipCardFront>
                <FlipCardBack seed="picker-back">
                  <span className="text-xs text-ink-muted">
                    {tn("toolkit.pickedLabel", "本轮请回答的同学")}
                  </span>
                  <span className="font-hand text-3xl font-bold text-ink">
                    {pickedStudent?.name ?? tn("toolkit.waitingDraw", "等待抽取")}
                  </span>
                  <Stamp
                    text={tn("toolkit.luckyStamp", "幸运签")}
                    shape="rect"
                    ink="green"
                    w={68}
                    h={24}
                    tilt={-3}
                    seed="picked-stamp"
                  />
                </FlipCardBack>
              </FlipCard>

              <div className="flex flex-wrap items-center justify-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  data-testid="toolkit-draw-student-btn"
                  disabled={loadingClassData || Boolean(rosterError) || rosterPool.length === 0}
                  onClick={handleDrawStudent}
                >
                  <Sparkles className="size-4" />
                  <span>{tn("toolkit.drawBtn", "抽一位同学")}</span>
                </Button>
                {pickedStudent ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    data-testid="toolkit-award-picked-btn"
                    disabled={awardingBehavior}
                    onClick={() =>
                      void handleAwardBehavior(
                        [pickedStudent.id],
                        pickedStudent.name,
                        tn("toolkit.praiseActive", "积极举手发言"),
                      )
                    }
                  >
                    <Award
                      className={
                        effectiveCategory === "needs_work"
                          ? "size-4 text-red"
                          : "size-4 text-marker"
                      }
                    />
                    <span className="tabular-nums">
                      {tn("toolkit.awardPickedWithRule", "按「{label}」赋分 ({delta})", {
                        label: effectiveRuleLabel,
                        delta: effectiveDeltaText,
                      })}
                    </span>
                  </Button>
                ) : null}
              </div>
            </div>
          </Paper>
        </div>

        {/* 课堂倒计时 + 小红花/表扬印章发放 */}
        <div className={compact ? "space-y-5" : "space-y-5 lg:col-span-6"}>
          <Paper stock="index-card" rules="none" seed="toolkit-timer" className="space-y-4 p-5">
            <div className="flex items-center justify-between">
              <h3 className="flex items-center gap-1.5 font-hand text-lg font-bold text-ink">
                <Timer className="size-4 text-ink-you" />
                <span>{tn("toolkit.timerTitle", "课堂讨论倒计时")}</span>
              </h3>
              <div className="flex gap-1">
                {[60, 180, 300, 600].map((sec) => (
                  <Button
                    key={sec}
                    type="button"
                    size="sm"
                    variant={totalSeconds === sec ? "secondary" : "ghost"}
                    className="h-7 px-2 text-xs tabular-nums"
                    onClick={() => {
                      setRunning(false);
                      setTotalSeconds(sec);
                      setRemainingSeconds(sec);
                    }}
                  >
                    {tn("toolkit.minutesShort", "{m}分", { m: sec / 60 })}
                  </Button>
                ))}
              </div>
            </div>

            <div className="text-center font-mono text-4xl font-bold tabular-nums text-ink">
              {mins}:{secs}
            </div>
            <Progress value={timerPercent} className="h-2.5" />

            <div className="flex items-center justify-center gap-2">
              <Button type="button" size="sm" onClick={() => setRunning((r) => !r)}>
                {running ? <Pause className="size-4" /> : <Play className="size-4" />}
                <span>{running ? tn("toolkit.pause", "暂停") : tn("toolkit.startTimer", "开始计时")}</span>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  setRunning(false);
                  setRemainingSeconds(totalSeconds);
                }}
              >
                <RotateCcw className="size-3.5" />
                <span>{tn("toolkit.reset", "重置")}</span>
              </Button>
            </div>
          </Paper>

          {/* 课堂多维行为规则与快速/批量赋分区 */}
          <Paper
            stock="paper"
            rules="none"
            seed="toolkit-praise-paper"
            data-testid="toolkit-behavior-section"
            className="space-y-3 p-5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Award className="size-4 text-ink-you" />
                <h3 className="font-hand text-lg font-bold text-ink">
                  {tn("toolkit.praiseTitle", "课堂行为规则与积分印章")}
                </h3>
              </div>
              <div className="flex items-center gap-1.5">
                <Badge variant="outline" className="text-xs tabular-nums">
                  {tn("toolkit.peopleCount", "{filtered}/{total} 人", {
                    filtered: filteredPraiseRoster.length,
                    total: rosterPool.length,
                  })}
                </Badge>
                <Button
                  type="button"
                  size="sm"
                  variant={rulesManagerOpen ? "secondary" : "outline"}
                  data-testid="toolkit-manage-rules-toggle"
                  className="h-7 px-2 text-xs"
                  onClick={() => setRulesManagerOpen((prev) => !prev)}
                >
                  <Settings2 className="size-3.5" />
                  <span>{tn("toolkit.manageRules", "管理规则")}</span>
                </Button>
              </div>
            </div>

            {/* 正向表扬 / 待改进 分类切换 */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5" role="tablist" aria-label={tn("toolkit.ruleCategoryAria", "行为规则分类")}>
                <Button
                  type="button"
                  size="sm"
                  role="tab"
                  aria-selected={behaviorCategory === "positive"}
                  variant={behaviorCategory === "positive" ? "secondary" : "outline"}
                  data-testid="toolkit-behavior-tab-positive"
                  className="h-7 px-2.5 text-xs"
                  onClick={() => handleSelectBehaviorCategory("positive")}
                >
                  <ThumbsUp className="size-3.5 text-green" />
                  <span>{tn("toolkit.categoryPositive", "正向表扬")}</span>
                  <span className="ml-0.5 tabular-nums text-ink-muted">({positiveRules.length})</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  role="tab"
                  aria-selected={behaviorCategory === "needs_work"}
                  variant={behaviorCategory === "needs_work" ? "secondary" : "outline"}
                  data-testid="toolkit-behavior-tab-needs-work"
                  className="h-7 px-2.5 text-xs"
                  onClick={() => handleSelectBehaviorCategory("needs_work")}
                >
                  <AlertCircle className="size-3.5 text-red" />
                  <span>{tn("toolkit.categoryNeedsWork", "待改进")}</span>
                  <span className="ml-0.5 tabular-nums text-ink-muted">({needsWorkRules.length})</span>
                </Button>
              </div>

              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid="toolkit-award-whole-class-btn"
                disabled={
                  loadingClassData ||
                  Boolean(rosterError) ||
                  rosterPool.length === 0 ||
                  awardingBehavior
                }
                className="h-7 px-2.5 text-xs tabular-nums"
                onClick={() =>
                  void handleAwardBehavior(
                    rosterPool.map((s) => s.id),
                    tn("toolkit.wholeClassTarget", "全班同学"),
                  )
                }
              >
                <Users className="size-3.5" />
                <span>
                  {tn("toolkit.awardWholeClassBtn", "全班赋分 ({count}人 {delta})", {
                    count: rosterPool.length,
                    delta: effectiveDeltaText,
                  })}
                </span>
              </Button>
            </div>

            {/* 当前分类规则标签选择区 */}
            {visibleRules.length > 0 ? (
              <div className="flex flex-wrap gap-1.5" data-testid="toolkit-rule-chips">
                {visibleRules.map((rule) => {
                  const isSelected = activeRule?.id === rule.id;
                  const deltaStr = formatBehaviorDelta(rule.defaultDelta);
                  return (
                    <Button
                      key={rule.id}
                      type="button"
                      size="sm"
                      variant={isSelected ? "default" : "outline"}
                      data-testid={`toolkit-rule-chip-${rule.id}`}
                      aria-pressed={isSelected}
                      className="h-7 gap-1 px-2.5 text-xs"
                      onClick={() => {
                        setSelectedRuleId(rule.id);
                        setBehaviorCategory(rule.category);
                      }}
                    >
                      <span>{rule.labelZh}</span>
                      <span
                        className={
                          isSelected
                            ? "font-mono font-semibold tabular-nums"
                            : rule.category === "needs_work"
                              ? "font-mono font-semibold tabular-nums text-red"
                              : "font-mono font-semibold tabular-nums text-green"
                        }
                      >
                        {deltaStr}
                      </span>
                    </Button>
                  );
                })}
              </div>
            ) : (
              <div
                data-testid="toolkit-empty-rules-guide"
                className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-dashed border-line-soft bg-paper-shade/40 px-3 py-2 text-xs text-ink-muted"
              >
                <span>
                  {tn(
                    "toolkit.emptyRulesHint",
                    "当前分类暂无规则，将使用默认分值（{delta}），也可立即新建本班专属规则。",
                    { delta: effectiveDeltaText },
                  )}
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-6 px-2 text-xs text-ink-you"
                  onClick={() => {
                    setNewRuleCategory(behaviorCategory);
                    setRulesManagerOpen(true);
                  }}
                >
                  <Plus className="size-3.5" />
                  <span>{tn("toolkit.createFirstRule", "新建规则")}</span>
                </Button>
              </div>
            )}

            {/* 弹窗内可折叠「管理行为规则」子面板 */}
            {rulesManagerOpen ? (
              <div
                data-testid="toolkit-rules-manager"
                className="space-y-3 rounded-sm border border-line-soft bg-paper-shade/40 p-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-ink">
                    {tn("toolkit.rulesManagerTitle", "管理本班行为规则")}
                  </span>
                  <span className="text-xs text-ink-muted">
                    {tn("toolkit.rulesManagerDesc", "自定义规则仅对当前班级生效，系统默认规则保留不可删除")}
                  </span>
                </div>

                <form
                  onSubmit={(e) => void handleCreateRule(e)}
                  className="space-y-2"
                >
                  <Input
                    value={newRuleLabel}
                    onChange={(e) => setNewRuleLabel(e.target.value)}
                    maxLength={60}
                    placeholder={tn("toolkit.ruleNamePlaceholder", "输入规则名称，如：高效协作")}
                    aria-label={tn("toolkit.ruleNameAria", "行为规则名称")}
                    data-testid="toolkit-rule-label-input"
                    className="h-8 w-full text-xs"
                  />
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      variant={newRuleCategory === "positive" ? "secondary" : "outline"}
                      data-testid="toolkit-rule-category-positive"
                      className="h-8 px-2.5 text-xs"
                      onClick={() => setNewRuleCategory("positive")}
                    >
                      {tn("toolkit.categoryPositiveShort", "正向 +")}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant={newRuleCategory === "needs_work" ? "secondary" : "outline"}
                      data-testid="toolkit-rule-category-needs-work"
                      className="h-8 px-2.5 text-xs"
                      onClick={() => setNewRuleCategory("needs_work")}
                    >
                      {tn("toolkit.categoryNeedsWorkShort", "待改进 -")}
                    </Button>
                    <Input
                      type="number"
                      min={1}
                      max={20}
                      value={newRuleDelta}
                      onChange={(e) => setNewRuleDelta(Number(e.target.value))}
                      aria-label={tn("toolkit.ruleDeltaAria", "默认分值")}
                      data-testid="toolkit-rule-delta-input"
                      className="h-8 w-16 text-xs tabular-nums"
                    />
                    <Button
                      type="submit"
                      size="sm"
                      data-testid="toolkit-rule-create-btn"
                      disabled={savingRule || !newRuleLabel.trim()}
                      className="ml-auto h-8 px-3 text-xs"
                    >
                      <Plus className="size-3.5" />
                      <span>
                        {savingRule
                          ? tn("toolkit.savingRule", "保存中...")
                          : tn("toolkit.createRuleBtn", "新增规则")}
                      </span>
                    </Button>
                  </div>
                </form>

                {allBehaviorRules.length > 0 ? (
                  <div className="max-h-36 space-y-1 overflow-y-auto scrollbar-none pr-1">
                    {allBehaviorRules.map((rule) => {
                      const isCustom = Boolean(rule.classId);
                      return (
                        <div
                          key={rule.id}
                          className="flex items-center justify-between gap-2 rounded-sm border border-line-soft/70 bg-paper px-2.5 py-1.5 text-xs"
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <span className="truncate font-medium text-ink">{rule.labelZh}</span>
                            <span
                              className={
                                rule.category === "needs_work"
                                  ? "shrink-0 font-mono font-semibold tabular-nums text-red"
                                  : "shrink-0 font-mono font-semibold tabular-nums text-green"
                              }
                            >
                              {formatBehaviorDelta(rule.defaultDelta)}
                            </span>
                            {!isCustom ? (
                              <Badge variant="outline" className="shrink-0 text-xs text-ink-muted">
                                {tn("toolkit.systemRuleBadge", "系统默认")}
                              </Badge>
                            ) : null}
                          </div>
                          {isCustom ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              data-testid={`toolkit-rule-delete-${rule.id}`}
                              disabled={deletingRuleId === rule.id}
                              aria-label={tn("toolkit.deleteRuleAria", "删除规则 {label}", {
                                label: rule.labelZh,
                              })}
                              className="h-6 px-1.5 text-xs text-red"
                              onClick={() => void handleDeleteRule(rule)}
                            >
                              <Trash2 className="size-3.5" />
                            </Button>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            ) : null}

            <p className="text-xs text-ink-muted">
              {tn(
                "toolkit.praiseDesc",
                "当前激活印章：「{label}」（{delta}），点击下方学生即刻记分：",
                {
                  label: effectiveRuleLabel,
                  delta: effectiveDeltaText,
                },
              )}
            </p>

            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-ink-muted" />
              <Input
                value={praiseSearch}
                onChange={(e) => setPraiseSearch(e.target.value)}
                placeholder={tn("toolkit.searchPlaceholder", "搜索本班任意学生姓名...")}
                aria-label={tn("toolkit.searchAria", "搜索表扬名单学生")}
                data-testid="toolkit-praise-search"
                className="h-8 pl-8 text-xs"
              />
            </div>

            {loadingClassData && rosterPool.length === 0 ? (
              <p className="py-3 text-center text-xs text-ink-muted">
                {tn("toolkit.loadingRosterShort", "正在加载本班学生名单...")}
              </p>
            ) : rosterError ? (
              <p className="py-3 text-center text-xs text-red">
                {tn("toolkit.rosterErrorRetry", "学生名单加载失败，请点击上方重试按钮恢复。")}
              </p>
            ) : rosterPool.length === 0 ? (
              <p
                data-testid="toolkit-roster-empty-state"
                className="py-3 text-center text-xs text-ink-muted"
              >
                {tn(
                  "toolkit.emptyRosterGuide",
                  "当前班级暂无学生，请先在「班级管理」导入花名册后再开展点名、表扬与分组。",
                )}
              </p>
            ) : filteredPraiseRoster.length === 0 ? (
              <p className="py-3 text-center text-xs text-ink-muted">
                {tn("toolkit.noMatch", "未找到匹配「{query}」的学生", { query: praiseSearch.trim() })}
              </p>
            ) : (
              <ScrollArea className="max-h-52 pr-2" data-testid="toolkit-praise-roster">
                <div className="flex flex-wrap gap-1.5">
                  {filteredPraiseRoster.map((stu) => {
                    const currentPts = studentPointsMap.get(stu.id);
                    return (
                      <Button
                        key={stu.id}
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={awardingBehavior}
                        className="h-7 gap-1 text-xs"
                        onClick={() => void handleAwardBehavior([stu.id], stu.name)}
                      >
                        <span
                          className={
                            effectiveCategory === "needs_work"
                              ? "font-mono tabular-nums text-red"
                              : "font-mono tabular-nums text-green"
                          }
                        >
                          {effectiveDeltaText}
                        </span>
                        <span>{stu.name}</span>
                        {currentPts !== undefined ? (
                          <span className="font-mono text-xs tabular-nums text-ink-muted">
                            ({currentPts})
                          </span>
                        ) : null}
                      </Button>
                    );
                  })}
                </div>
              </ScrollArea>
            )}

            <div className="border-t border-line-soft/60 pt-2 text-xs tabular-nums text-ink-muted">
              {behaviorError
                ? tn("toolkit.behaviorErrorFooter", "课堂行为记录加载失败：{error}", { error: behaviorError })
                : tn("toolkit.behaviorCountFooter", "近期累计行为记录：{count} 条", {
                    count: behaviorSummary?.recentLogs?.length ?? 0,
                  })}
            </div>
          </Paper>
        </div>
      </div>

      {/* 课堂快速分组 IndexCard */}
      <Paper stock="paper" rules="none" seed="toolkit-groups-paper" className="space-y-4 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Users className="size-4 text-ink-you" />
            <h3 className="font-hand text-lg font-bold text-ink">
              {tn("toolkit.groupsTitle", "课堂即席分组卡")}
            </h3>
          </div>
          <div className="flex items-center gap-2">
            {[2, 3, 4, 6].map((n) => (
              <Button
                key={n}
                type="button"
                size="sm"
                variant={groupCount === n ? "secondary" : "outline"}
                className="h-7 px-2.5 text-xs"
                onClick={() => setGroupCount(n)}
              >
                {tn("toolkit.groupCountLabel", "{n} 组", { n })}
              </Button>
            ))}
            <Button
              type="button"
              size="sm"
              data-testid="toolkit-shuffle-groups-btn"
              disabled={loadingClassData || Boolean(rosterError) || rosterPool.length === 0}
              onClick={handleShuffleGroups}
            >
              <Shuffle className="size-3.5" />
              <span>{tn("toolkit.shuffleGroups", "一键分组")}</span>
            </Button>
          </div>
        </div>
        <Separator />
        {loadingClassData && rosterPool.length === 0 ? (
          <p className="text-sm text-ink-muted">
            {tn("toolkit.loadingRosterShort", "正在加载本班学生名单...")}
          </p>
        ) : rosterError ? (
          <p className="text-sm text-red">
            {tn("toolkit.groupsError", "班级名单加载失败，请点击顶部「重新加载」后再生成小组。")}
          </p>
        ) : rosterPool.length === 0 ? (
          <p className="text-sm text-ink-muted">
            {tn("toolkit.groupsEmptyRoster", "当前班级暂无学生，请先在「班级管理」导入学生花名册后再一键分组。")}
          </p>
        ) : groups.length === 0 ? (
          <p className="text-sm text-ink-muted">
            {tn("toolkit.groupsGuide", "选择组数并点击「一键分组」，立即生成本节课合作探究小组卡片。")}
          </p>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {groups.map((members, idx) => {
              const groupLabel = tn("toolkit.groupTitle", "第 {n} 探究小组", { n: idx + 1 });
              return (
                <IndexCard key={idx} seed={`tk-grp-${idx}`} rules="none" hole>
                  <IndexCardHeader className="flex flex-row items-center justify-between gap-2 pb-1.5">
                    <IndexCardTitle className="font-hand text-base font-bold text-ink">
                      {groupLabel}
                    </IndexCardTitle>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      data-testid={`toolkit-group-award-btn-${idx}`}
                      disabled={members.length === 0 || awardingBehavior}
                      className="h-6 shrink-0 px-2 text-xs tabular-nums"
                      onClick={() =>
                        void handleAwardBehavior(
                          members.map((m) => m.id),
                          groupLabel,
                        )
                      }
                    >
                      {tn("toolkit.groupAwardBtn", "整组赋分 {delta}", {
                        delta: effectiveDeltaText,
                      })}
                    </Button>
                  </IndexCardHeader>
                  <IndexCardContent className="flex flex-wrap gap-1.5">
                    {members.map((m) => (
                      <Badge key={m.id} variant="secondary">
                        {m.name}
                      </Badge>
                    ))}
                  </IndexCardContent>
                </IndexCard>
              );
            })}
          </div>
        )}
      </Paper>

      {/* 站内原生学科互动教具工作台（按需 React.lazy 分包加载，零外部跳转） */}
      <Paper
        stock="paper"
        seed="toolkit-subject-tools"
        data-testid="toolkit-subject-tools-section"
        className="space-y-3 p-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="flex items-center gap-1.5 font-hand text-lg font-bold text-ink">
              <Wrench className="size-4 text-ink-you" />
              <span>{tn("toolkit.subjectToolsTitle", "站内原生学科互动教具")}</span>
            </h3>
            <p className="text-xs text-ink-muted">
              {partitionedSubjectTools.normalizedSubject
                ? tn(
                    "toolkit.subjectToolsMatchedDesc",
                    "已根据当前班级学科「{subject}」置顶推荐教具，点击即在宽工作台开启交互演示。",
                    {
                      subject:
                        activeClass?.subject ?? getSubjectTagLabel(partitionedSubjectTools.normalizedSubject),
                    },
                  )
                : tn(
                    "toolkit.subjectToolsDefaultDesc",
                    "站内原生交互式元素周期表、函数绘图与科学计算器、动态几何尺规画板与直流电路实验台，零外部跳转。",
                  )}
            </p>
          </div>
          {activeClass?.subject ? (
            <Badge variant="secondary" className="text-xs">
              {tn("toolkit.currentSubject", "当前学科：{subject}", { subject: activeClass.subject })}
            </Badge>
          ) : null}
        </div>

        {partitionedSubjectTools.matched.length > 0 ? (
          <div
            className="grid grid-cols-1 gap-2.5 sm:grid-cols-2"
            data-testid="toolkit-subject-tools-matched"
          >
            {partitionedSubjectTools.matched.map((plugin) =>
              renderSubjectToolButton(plugin, Boolean(partitionedSubjectTools.normalizedSubject)),
            )}
          </div>
        ) : (
          <p className="rounded-sm border border-dashed border-line-soft bg-paper-shade/40 px-3 py-2 text-xs text-ink-muted">
            {tn("toolkit.noMatchedTools", "当前学科暂无专属置顶教具，可展开下方其他学科教具一键打开。")}
          </p>
        )}

        {partitionedSubjectTools.others.length > 0 ? (
          <Collapsible open={otherToolsExpanded} onOpenChange={setOtherToolsExpanded}>
            <CollapsibleTrigger asChild>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                data-testid="toolkit-other-subject-tools-toggle"
                className="h-7 w-full justify-between px-2 text-xs text-ink-muted"
              >
                <span>
                  {tn("toolkit.otherTools", "其他学科教具（{count} 款）", {
                    count: partitionedSubjectTools.others.length,
                  })}
                </span>
                {otherToolsExpanded ? (
                  <ChevronDown className="size-3.5" />
                ) : (
                  <ChevronRight className="size-3.5" />
                )}
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent
              className="mt-2 grid grid-cols-1 gap-2.5 sm:grid-cols-2"
              data-testid="toolkit-subject-tools-others"
            >
              {partitionedSubjectTools.others.map((plugin) =>
                renderSubjectToolButton(plugin, false),
              )}
            </CollapsibleContent>
          </Collapsible>
        ) : null}
      </Paper>

      {/* 站内原生学科教具宽居中演示工作台 */}
      {!onLaunchSubjectTool ? (
        <SubjectToolWorkbenchDialog
          activeSubjectToolId={internalSubjectToolId}
          onChangeSubjectToolId={setInternalSubjectToolId}
          allTeacherTools={allTeacherTools}
          activeSubjectPlugin={activeSubjectPlugin}
          subject={activeClass?.subject}
        />
      ) : null}
    </div>
  );
}

function SubjectToolWorkbenchDialog({
  activeSubjectToolId,
  onChangeSubjectToolId,
  allTeacherTools,
  activeSubjectPlugin,
  subject,
}: {
  activeSubjectToolId: SubjectToolId | null;
  onChangeSubjectToolId: (toolId: SubjectToolId | null) => void;
  allTeacherTools: SubjectToolPlugin[];
  activeSubjectPlugin: SubjectToolPlugin | null;
  subject?: string;
}) {
  const { tn } = useI18nNamespace("teacher");
  return (
    <Dialog
      open={activeSubjectToolId !== null}
      onOpenChange={(open) => {
        if (!open) onChangeSubjectToolId(null);
      }}
    >
      <DialogContent
        data-testid="teacher-subject-tool-workbench-dialog"
        data-layout-mode="workspace"
        className="flex h-[92vh] max-h-[92vh] w-full max-w-[min(96vw,1320px)] flex-col gap-3 overflow-hidden p-5 sm:max-w-[min(96vw,1320px)]"
      >
        <DialogHeader className="shrink-0 space-y-1 pr-8 text-left">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <DialogTitle className="font-hand text-xl font-bold text-ink">
              {activeSubjectPlugin?.name ?? tn("toolkit.workbenchDefaultTitle", "学科互动教具演示工作台")}
            </DialogTitle>
            <div
              className="flex flex-wrap items-center gap-1"
              role="group"
              aria-label={tn("toolkit.switchToolAria", "切换学科教具")}
            >
              {allTeacherTools.map((plugin) => (
                <Button
                  key={plugin.id}
                  type="button"
                  size="sm"
                  variant={activeSubjectToolId === plugin.id ? "secondary" : "outline"}
                  data-testid={`workbench-switch-tool-${plugin.id}`}
                  className="h-7 px-2 text-xs"
                  onClick={() => onChangeSubjectToolId(plugin.id)}
                >
                  {plugin.name.split("与")[0]}
                </Button>
              ))}
            </div>
          </div>
          <DialogDescription className="text-xs text-ink-muted">
            {activeSubjectPlugin?.description ??
              tn(
                "toolkit.workbenchDefaultDesc",
                "站内原生交互式学科教学演示工作台，支持课堂全屏推演与实时度量。",
              )}
          </DialogDescription>
        </DialogHeader>

        <ScrollCueContainer
          direction="vertical"
          showScrollButtons={false}
          className="min-h-0 flex-1"
          viewportClassName="h-full pr-1 pb-2"
        >
          {activeSubjectToolId ? (
            <Suspense
              fallback={
                <div className="flex min-h-64 flex-col items-center justify-center gap-2 rounded-sm border border-dashed border-line-soft bg-paper-shade/40 p-8 text-xs text-ink-muted">
                  <Loader2 className="size-5 animate-spin text-ink-you motion-reduce:animate-none" />
                  <span>{tn("toolkit.loadingTool", "正在按需加载学科教具工作台...")}</span>
                </div>
              }
            >
              <LazySubjectToolHost
                key={activeSubjectToolId}
                toolId={activeSubjectToolId}
                subject={subject}
                mode="interactive"
                showHeader={false}
              />
            </Suspense>
          ) : null}
        </ScrollCueContainer>
      </DialogContent>
    </Dialog>
  );
}

export function TeacherClassroomToolkitSheet({
  open,
  onOpenChange,
  classes,
  selectedClassId,
  onSelectClassId,
  initialSubjectToolId = null,
  onConsumeInitialSubjectToolId,
  activeSubjectToolId: controlledSubjectToolId,
  onActiveSubjectToolIdChange,
}: TeacherClassroomToolkitProps & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  activeSubjectToolId?: SubjectToolId | null;
  onActiveSubjectToolIdChange?: (toolId: SubjectToolId | null) => void;
}) {
  const { tn } = useI18nNamespace("teacher");
  const [uncontrolledSubjectToolId, setUncontrolledSubjectToolId] = useState<SubjectToolId | null>(
    initialSubjectToolId ?? null,
  );
  const isControlledTool = controlledSubjectToolId !== undefined;
  const activeSubjectToolId = isControlledTool
    ? controlledSubjectToolId
    : uncontrolledSubjectToolId;

  const setActiveSubjectToolId = useCallback(
    (next: SubjectToolId | null) => {
      if (!isControlledTool) {
        setUncontrolledSubjectToolId(next);
      }
      onActiveSubjectToolIdChange?.(next);
    },
    [isControlledTool, onActiveSubjectToolIdChange],
  );

  // 从课堂工具箱或快捷命令启动具体学科教具时，自动收起工具箱弹窗，避免双层 Dialog 叠压
  const handleLaunchSubjectTool = useCallback(
    (toolId: SubjectToolId) => {
      onOpenChange(false);
      setActiveSubjectToolId(toolId);
    },
    [onOpenChange, setActiveSubjectToolId],
  );

  useEffect(() => {
    if (!initialSubjectToolId) return;
    handleLaunchSubjectTool(initialSubjectToolId);
    onConsumeInitialSubjectToolId?.();
  }, [initialSubjectToolId, handleLaunchSubjectTool, onConsumeInitialSubjectToolId]);

  // 路由（pathname / hash）变化时自动关闭课堂工具箱与学科教具弹窗
  useCloseOnRouteChange(open || activeSubjectToolId !== null, () => {
    onOpenChange(false);
    setActiveSubjectToolId(null);
  });

  const activeClass = useMemo(
    () => classes.find((c) => c.id === selectedClassId) ?? classes[0] ?? null,
    [classes, selectedClassId],
  );

  const partitionedSubjectTools = useMemo(
    () => partitionSubjectToolPluginsBySubject(activeClass?.subject, "teacher"),
    [activeClass?.subject],
  );

  const allTeacherTools = useMemo(
    () => [...partitionedSubjectTools.matched, ...partitionedSubjectTools.others],
    [partitionedSubjectTools.matched, partitionedSubjectTools.others],
  );

  const activeSubjectPlugin = useMemo(
    () => allTeacherTools.find((p) => p.id === activeSubjectToolId) ?? null,
    [allTeacherTools, activeSubjectToolId],
  );

  return (
    <>
      <Dialog open={open && activeSubjectToolId === null} onOpenChange={onOpenChange}>
        <DialogContent
          data-testid="teacher-classroom-toolkit-dialog"
          data-layout-mode="workspace"
          className="flex h-[88vh] max-h-[88vh] w-full max-w-[min(94vw,960px)] flex-col overflow-x-hidden sm:max-w-[min(94vw,960px)]"
        >
          <DialogHeader className="min-w-0">
            <DialogTitle className="font-hand text-xl">
              {tn("toolkit.sheetTitle", "课堂工具箱与学科教具")}
            </DialogTitle>
            <DialogDescription>
              {tn(
                "toolkit.sheetDesc",
                "随机翻牌点名、讨论倒计时、即席分组、小红花表扬印章与站内原生学科互动教具。",
              )}
            </DialogDescription>
          </DialogHeader>
          <ScrollCueContainer
            direction="vertical"
            className="mt-3 min-h-0 min-w-0 flex-1"
            viewportClassName="h-full min-w-0 overflow-x-hidden px-1 pb-2"
          >
            <TeacherClassroomToolkit
              classes={classes}
              selectedClassId={selectedClassId}
              onSelectClassId={onSelectClassId}
              onLaunchSubjectTool={handleLaunchSubjectTool}
            />
          </ScrollCueContainer>
        </DialogContent>
      </Dialog>

      <SubjectToolWorkbenchDialog
        activeSubjectToolId={activeSubjectToolId}
        onChangeSubjectToolId={setActiveSubjectToolId}
        allTeacherTools={allTeacherTools}
        activeSubjectPlugin={activeSubjectPlugin}
        subject={activeClass?.subject}
      />
    </>
  );
}
