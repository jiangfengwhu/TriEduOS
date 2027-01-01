import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import {
  Award,
  ChevronDown,
  ChevronRight,
  Dices,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Search,
  Shuffle,
  Sparkles,
  Timer,
  Users,
  Wrench,
} from "lucide-react";
import type {
  ClassBehaviorSummaryResponse,
  ClassStudentSummary,
  SchoolClassSummary,
} from "@shared/types";
import {
  awardClassroomBehavior,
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
  StickyNote,
  StickyNoteContent,
  StickyNoteFooter,
  StickyNoteTitle,
} from "@/components/ui/sticky-note";
import {
  WorkbenchErrorState,
  useRoleSandboxWriteGuard,
} from "@/features/shared/workbench-primitives";
import { useI18nNamespace } from "@/i18n/context";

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
  const [groups, setGroups] = useState<string[][]>([]);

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

  const handleShuffleGroups = () => {
    if (rosterPool.length === 0) return;
    const shuffled = [...rosterPool].sort(() => Math.random() - 0.5);
    const buckets: string[][] = Array.from({ length: groupCount }, () => []);
    shuffled.forEach((stu, i) => {
      buckets[i % groupCount].push(stu.name);
    });
    setGroups(buckets);
  };

  const handleAwardPraise = async (studentId: string, studentName: string, label: string) => {
    if (!activeClass || !guardWrite(tn("toolkit.guardPraise", "发放课堂表扬印章"))) return;
    const rule = behaviorSummary?.rules?.[0];
    try {
      await awardClassroomBehavior(activeClass.id, {
        studentUserIds: [studentId],
        ruleId: rule?.id,
        labelZh: label,
        delta: rule?.defaultDelta ?? 2,
        comment: label,
      });
      toast.success(
        tn("toolkit.praiseAwarded", "已向「{name}」盖章表扬：{label} (+{delta})", {
          name: studentName,
          label,
          delta: rule?.defaultDelta ?? 2,
        }),
      );
      await loadClassData(activeClass.id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tn("toolkit.praiseFailed", "发放表扬失败"));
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
          <Paper stock="paper" rules="ruled" fastener="pin" seed="toolkit-random-picker" className="space-y-4 p-5">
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
                <FlipCardFront seed="picker-front">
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
                    onClick={() =>
                      void handleAwardPraise(
                        pickedStudent.id,
                        pickedStudent.name,
                        tn("toolkit.praiseActive", "积极举手发言"),
                      )
                    }
                  >
                    <Award className="size-4 text-marker" />
                    <span>{tn("toolkit.praisePickedBtn", "给 TA 盖表扬印章")}</span>
                  </Button>
                ) : null}
              </div>
            </div>
          </Paper>
        </div>

        {/* 课堂倒计时 + 小红花/表扬印章发放 */}
        <div className={compact ? "space-y-5" : "space-y-5 lg:col-span-6"}>
          <Paper stock="index-card" seed="toolkit-timer" className="space-y-4 p-5">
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

          {/* 课堂闪光点与表扬印章便签 */}
          <StickyNote
            color="green"
            seed="toolkit-praise-sticky"
            tilt={-0.6}
            className="w-full max-w-none"
          >
            <StickyNoteTitle className="flex items-center justify-between text-base font-bold">
              <span>{tn("toolkit.praiseTitle", "课堂闪光点与小红花印章")}</span>
              <Seal variant="scallop" text={tn("toolkit.sealExcellent", "优秀")} tone="green" size={34} decorative />
            </StickyNoteTitle>
            <StickyNoteContent className="mt-2 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-ink-soft">
                  {tn("toolkit.praiseDesc", "点击学生快速发放课堂正向表扬印章，同步至家长端温暖动态流：")}
                </p>
                <Badge variant="outline" className="text-xs tabular-nums">
                  {tn("toolkit.peopleCount", "{filtered}/{total} 人", {
                    filtered: filteredPraiseRoster.length,
                    total: rosterPool.length,
                  })}
                </Badge>
              </div>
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
                    {filteredPraiseRoster.map((stu) => (
                      <Button
                        key={stu.id}
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 text-xs"
                        onClick={() =>
                          void handleAwardPraise(
                            stu.id,
                            stu.name,
                            tn("toolkit.praiseSpark", "课堂思维闪光点"),
                          )
                        }
                      >
                        + {stu.name}
                      </Button>
                    ))}
                  </div>
                </ScrollArea>
              )}
            </StickyNoteContent>
            <StickyNoteFooter className="mt-2 text-xs text-ink-muted">
              {behaviorError
                ? tn("toolkit.behaviorErrorFooter", "课堂表扬记录加载失败：{error}", { error: behaviorError })
                : tn("toolkit.behaviorCountFooter", "近期累计表扬记录：{count} 条", {
                    count: behaviorSummary?.recentLogs?.length ?? 0,
                  })}
            </StickyNoteFooter>
          </StickyNote>
        </div>
      </div>

      {/* 课堂快速分组 IndexCard */}
      <Paper stock="paper" seed="toolkit-groups-paper" className="space-y-4 p-5">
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
            {groups.map((members, idx) => (
              <IndexCard key={idx} seed={`tk-grp-${idx}`} hole>
                <IndexCardHeader className="pb-1.5">
                  <IndexCardTitle className="font-hand text-base font-bold text-ink">
                    {tn("toolkit.groupTitle", "第 {n} 探究小组", { n: idx + 1 })}
                  </IndexCardTitle>
                </IndexCardHeader>
                <IndexCardContent className="flex flex-wrap gap-1.5">
                  {members.map((m) => (
                    <Badge key={m} variant="secondary">{m}</Badge>
                  ))}
                </IndexCardContent>
              </IndexCard>
            ))}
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
