import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Award,
  ChevronDown,
  ChevronRight,
  Dices,
  ExternalLink,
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
  getSubjectTagLabel,
  partitionSubjectToolPluginsBySubject,
  SubjectToolHost,
  type SubjectToolId,
  type SubjectToolPlugin,
} from "@/features/subject-tools";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { toast } from "@/components/ui/sonner";
import { Stamp } from "@/components/ui/stamp";
import {
  StickyNote,
  StickyNoteContent,
  StickyNoteFooter,
  StickyNoteTitle,
} from "@/components/ui/sticky-note";
import { useSandboxWriteGuard } from "./shared";

export interface TeacherClassroomToolkitProps {
  classes: SchoolClassSummary[];
  selectedClassId: string;
  onSelectClassId: (classId: string) => void;
  compact?: boolean;
}

const DEFAULT_DEMO_NAMES = ["林星辰", "周子墨", "陈雨桐", "王浩然", "苏明月", "陆嘉禾"];

export function TeacherClassroomToolkit({
  classes,
  selectedClassId,
  compact = false,
}: TeacherClassroomToolkitProps) {
  const { guardWrite } = useSandboxWriteGuard();
  const activeClass = useMemo(
    () => classes.find((c) => c.id === selectedClassId) ?? classes[0] ?? null,
    [classes, selectedClassId],
  );

  const [students, setStudents] = useState<ClassStudentSummary[]>([]);
  const [behaviorSummary, setBehaviorSummary] = useState<ClassBehaviorSummaryResponse | null>(null);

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

  // 学科互动教具插件抽屉状态
  const [activeSubjectToolId, setActiveSubjectToolId] = useState<SubjectToolId | null>(null);
  const [otherToolsExpanded, setOtherToolsExpanded] = useState(false);

  const partitionedSubjectTools = useMemo(
    () => partitionSubjectToolPluginsBySubject(activeClass?.subject, "teacher"),
    [activeClass?.subject],
  );

  const renderSubjectToolButton = (plugin: SubjectToolPlugin, pinned: boolean) => {
    const Icon = plugin.icon;
    return (
      <button
        key={plugin.id}
        type="button"
        data-testid={`toolkit-subject-tool-${plugin.id}`}
        onClick={() => setActiveSubjectToolId(plugin.id)}
        className="flex w-full items-start justify-between gap-2.5 rounded-sm border border-line-soft bg-paper/80 p-3 text-left transition-[background-color,border-color,transform] motion-reduce:transition-none hover:border-ink-you hover:bg-paper-shade/60 active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ink-you"
      >
        <div className="flex min-w-0 items-start gap-2.5">
          <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-sm border border-line-soft bg-paper-shade text-ink-you">
            <Icon className="size-4" />
          </span>
          <div className="min-w-0 space-y-0.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-hand text-sm font-bold text-ink">{plugin.name}</span>
              {plugin.subjects.map((tag) => (
                <Badge key={tag} variant="outline" className="text-xs">
                  {getSubjectTagLabel(tag)}
                </Badge>
              ))}
              {pinned ? (
                <Badge variant="secondary" className="text-xs">
                  当前学科置顶
                </Badge>
              ) : null}
            </div>
            <p className="line-clamp-2 text-xs text-ink-muted">{plugin.description}</p>
          </div>
        </div>
        <ExternalLink className="mt-1 size-3.5 shrink-0 text-ink-muted" />
      </button>
    );
  };

  const loadClassData = useCallback(async (classId: string) => {
    if (!classId) return;
    const [stuRes, behRes] = await Promise.allSettled([
      listClassStudents(classId),
      fetchClassBehaviorSummary(classId, 20),
    ]);
    if (stuRes.status === "fulfilled") setStudents(stuRes.value.students ?? []);
    if (behRes.status === "fulfilled") setBehaviorSummary(behRes.value);
  }, []);

  useEffect(() => {
    setPraiseSearch("");
    if (activeClass?.id) {
      void loadClassData(activeClass.id);
    }
  }, [activeClass?.id, loadClassData]);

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
          toast.success("课堂倒计时结束！");
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [running]);

  const rosterPool = useMemo(() => {
    if (students.length > 0) {
      return students.map((s) => ({ id: s.studentId, name: s.displayName }));
    }
    return DEFAULT_DEMO_NAMES.map((name, i) => ({ id: `demo-${i}`, name }));
  }, [students]);

  const filteredPraiseRoster = useMemo(() => {
    const q = praiseSearch.trim().toLowerCase();
    if (!q) return rosterPool;
    return rosterPool.filter((stu) => stu.name.toLowerCase().includes(q));
  }, [praiseSearch, rosterPool]);

  const handleDrawStudent = () => {
    const remaining = rosterPool.filter((s) => !pickedHistory.includes(s.id));
    const pool = remaining.length > 0 ? remaining : rosterPool;
    const chosen = pool[Math.floor(Math.random() * pool.length)];
    if (!chosen) return;
    setPickedStudent(chosen);
    setPickedHistory((prev) => (remaining.length > 0 ? [...prev, chosen.id] : [chosen.id]));
    setFlipped(true);
  };

  const handleShuffleGroups = () => {
    const shuffled = [...rosterPool].sort(() => Math.random() - 0.5);
    const buckets: string[][] = Array.from({ length: groupCount }, () => []);
    shuffled.forEach((stu, i) => {
      buckets[i % groupCount].push(stu.name);
    });
    setGroups(buckets);
  };

  const handleAwardPraise = async (studentId: string, studentName: string, label: string) => {
    if (!activeClass || !guardWrite("发放课堂表扬印章")) return;
    const rule = behaviorSummary?.rules?.[0];
    try {
      await awardClassroomBehavior(activeClass.id, {
        studentUserIds: [studentId],
        ruleId: rule?.id,
        labelZh: label,
        delta: rule?.defaultDelta ?? 2,
        comment: label,
      });
      toast.success(`已向「${studentName}」盖章表扬：${label} (+${rule?.defaultDelta ?? 2})`);
      await loadClassData(activeClass.id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "发放表扬失败");
    }
  };

  const mins = String(Math.floor(remainingSeconds / 60)).padStart(2, "0");
  const secs = String(remainingSeconds % 60).padStart(2, "0");
  const timerPercent = totalSeconds > 0 ? Math.round((remainingSeconds / totalSeconds) * 100) : 0;

  return (
    <div className="flex flex-col gap-6">
      {/* 学科互动教具插件面板（按当前班级学科自动置顶，其余学科折叠归类） */}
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
              <span>学科互动教具</span>
            </h3>
            <p className="text-xs text-ink-muted">
              {partitionedSubjectTools.normalizedSubject
                ? `已根据当前班级学科「${activeClass?.subject ?? getSubjectTagLabel(partitionedSubjectTools.normalizedSubject)}」置顶推荐教具，点击即开课堂演示。`
                : "点击任意教具一键打开课堂交互演示。"}
            </p>
          </div>
          {activeClass?.subject ? (
            <Badge variant="secondary" className="text-xs">
              当前学科：{activeClass.subject}
            </Badge>
          ) : null}
        </div>

        {partitionedSubjectTools.matched.length > 0 ? (
          <div className="grid grid-cols-1 gap-2.5" data-testid="toolkit-subject-tools-matched">
            {partitionedSubjectTools.matched.map((plugin) =>
              renderSubjectToolButton(plugin, Boolean(partitionedSubjectTools.normalizedSubject)),
            )}
          </div>
        ) : (
          <p className="rounded-sm border border-dashed border-line-soft bg-paper-shade/40 px-3 py-2 text-xs text-ink-muted">
            当前学科暂无专属置顶教具，可展开下方其他学科教具选用。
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
                <span>其他学科教具（{partitionedSubjectTools.others.length} 款）</span>
                {otherToolsExpanded ? (
                  <ChevronDown className="size-3.5" />
                ) : (
                  <ChevronRight className="size-3.5" />
                )}
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent className="mt-2 space-y-2" data-testid="toolkit-subject-tools-others">
              {partitionedSubjectTools.others.map((plugin) =>
                renderSubjectToolButton(plugin, false),
              )}
            </CollapsibleContent>
          </Collapsible>
        ) : null}
      </Paper>

      <div className={compact ? "flex flex-col gap-5" : "grid grid-cols-1 gap-6 lg:grid-cols-12"}>
        {/* 随机点名抽签活页纸 + FlipCard */}
        <div className={compact ? "" : "lg:col-span-6"}>
          <Paper stock="paper" rules="ruled" fastener="pin" seed="toolkit-random-picker" className="space-y-4 p-5">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0 flex-1">
                <h3 className="flex items-center gap-1.5 font-hand text-xl font-bold text-ink">
                  <Dices className="size-5 shrink-0 text-marker" />
                  <span className="truncate">随机点名抽签纸</span>
                </h3>
                <p className="text-xs text-ink-muted">
                  点击翻牌抽取一位同学（已自动防重复：{pickedHistory.length}/{rosterPool.length}）
                </p>
              </div>
              <Button type="button" size="sm" variant="ghost" className="shrink-0" onClick={() => { setPickedHistory([]); setFlipped(false); }}>
                <RotateCcw className="size-3.5" />
                <span>重置签筒</span>
              </Button>
            </div>

            <div className="flex flex-col items-center gap-4 py-2">
              <FlipCard
                flipped={flipped}
                onFlippedChange={setFlipped}
                label="翻转点名签卡"
                className="h-44 w-full max-w-xs"
              >
                <FlipCardFront seed="picker-front">
                  <Seal variant="wax" text="抽签" tone="marker" size={44} decorative />
                  <span className="mt-2 font-hand text-base text-ink-muted">
                    点击下方按钮随机点名
                  </span>
                </FlipCardFront>
                <FlipCardBack seed="picker-back">
                  <span className="text-xs text-ink-muted">本轮请回答的同学</span>
                  <span className="font-hand text-3xl font-bold text-ink">
                    {pickedStudent?.name ?? "等待抽取"}
                  </span>
                  <Stamp text="幸运签" shape="rect" ink="green" w={68} h={24} tilt={-3} seed="picked-stamp" />
                </FlipCardBack>
              </FlipCard>

              <div className="flex flex-wrap items-center justify-center gap-2">
                <Button type="button" size="sm" onClick={handleDrawStudent}>
                  <Sparkles className="size-4" />
                  <span>抽一位同学</span>
                </Button>
                {pickedStudent ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => void handleAwardPraise(pickedStudent.id, pickedStudent.name, "积极举手发言")}
                  >
                    <Award className="size-4 text-marker" />
                    <span>给 TA 盖表扬印章</span>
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
                <span>课堂讨论倒计时</span>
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
                    {sec / 60}分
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
                <span>{running ? "暂停" : "开始计时"}</span>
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
                <span>重置</span>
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
              <span>课堂闪光点与小红花印章</span>
              <Seal variant="scallop" text="优秀" tone="green" size={34} decorative />
            </StickyNoteTitle>
            <StickyNoteContent className="mt-2 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-ink-soft">
                  点击学生快速发放课堂正向表扬印章，同步至家长端温暖动态流：
                </p>
                <Badge variant="outline" className="text-xs tabular-nums">
                  {filteredPraiseRoster.length}/{rosterPool.length} 人
                </Badge>
              </div>
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-ink-muted" />
                <Input
                  value={praiseSearch}
                  onChange={(e) => setPraiseSearch(e.target.value)}
                  placeholder="搜索本班任意学生姓名..."
                  aria-label="搜索表扬名单学生"
                  data-testid="toolkit-praise-search"
                  className="h-8 pl-8 text-xs"
                />
              </div>
              {filteredPraiseRoster.length === 0 ? (
                <p className="py-3 text-center text-xs text-ink-muted">
                  未找到匹配「{praiseSearch.trim()}」的学生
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
                        onClick={() => void handleAwardPraise(stu.id, stu.name, "课堂思维闪光点")}
                      >
                        + {stu.name}
                      </Button>
                    ))}
                  </div>
                </ScrollArea>
              )}
            </StickyNoteContent>
            <StickyNoteFooter className="mt-2 text-xs text-ink-muted">
              近期累计表扬记录：{behaviorSummary?.recentLogs?.length ?? 0} 条
            </StickyNoteFooter>
          </StickyNote>
        </div>
      </div>

      {/* 课堂快速分组 IndexCard */}
      <Paper stock="paper" seed="toolkit-groups-paper" className="space-y-4 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Users className="size-4 text-ink-you" />
            <h3 className="font-hand text-lg font-bold text-ink">课堂即席分组卡</h3>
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
                {n} 组
              </Button>
            ))}
            <Button type="button" size="sm" onClick={handleShuffleGroups}>
              <Shuffle className="size-3.5" />
              <span>一键分组</span>
            </Button>
          </div>
        </div>
        <Separator />
        {groups.length === 0 ? (
          <p className="text-sm text-ink-muted">选择组数并点击「一键分组」，立即生成本节课合作探究小组卡片。</p>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {groups.map((members, idx) => (
              <IndexCard key={idx} seed={`tk-grp-${idx}`} hole>
                <IndexCardHeader className="pb-1.5">
                  <IndexCardTitle className="font-hand text-base font-bold text-ink">
                    第 {idx + 1} 探究小组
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

      {/* 学科互动教具全尺寸交互演示弹窗 */}
      <Dialog
        open={activeSubjectToolId !== null}
        onOpenChange={(open) => {
          if (!open) setActiveSubjectToolId(null);
        }}
      >
        <DialogContent className="max-h-[90vh] max-w-5xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>课堂互动教具演示台</DialogTitle>
            <DialogDescription>
              支持课堂实时交互演示；调整的参数与实验状态可随时在活页备课中通过 / 斜杠命令嵌入保存。
            </DialogDescription>
          </DialogHeader>
          {activeSubjectToolId ? (
            <SubjectToolHost
              toolId={activeSubjectToolId}
              subject={activeClass?.subject}
              mode="interactive"
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function TeacherClassroomToolkitSheet({
  open,
  onOpenChange,
  classes,
  selectedClassId,
  onSelectClassId,
}: TeacherClassroomToolkitProps & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="flex w-full max-w-full flex-col overflow-x-hidden sm:max-w-xl">
        <SheetHeader className="min-w-0">
          <SheetTitle>课堂工具箱与学科教具</SheetTitle>
          <SheetDescription>学科互动教具、随机翻牌点名、讨论倒计时、即席分组与小红花表扬印章。</SheetDescription>
        </SheetHeader>
        <ScrollCueContainer
          direction="vertical"
          className="mt-4 min-h-0 min-w-0 flex-1"
          viewportClassName="h-full min-w-0 overflow-x-hidden px-1"
        >
          <TeacherClassroomToolkit
            classes={classes}
            selectedClassId={selectedClassId}
            onSelectClassId={onSelectClassId}
            compact
          />
        </ScrollCueContainer>
      </SheetContent>
    </Sheet>
  );
}
