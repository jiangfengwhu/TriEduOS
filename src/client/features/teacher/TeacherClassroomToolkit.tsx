import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Award,
  Compass,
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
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
import { useRoleSandboxWriteGuard } from "@/features/shared/workbench-primitives";

export interface TeacherClassroomToolkitProps {
  classes: SchoolClassSummary[];
  selectedClassId: string;
  onSelectClassId: (classId: string) => void;
  compact?: boolean;
}

const DEFAULT_DEMO_NAMES = ["林星辰", "周子墨", "陈雨桐", "王浩然", "苏明月", "陆嘉禾"];

export interface ExternalSubjectToolLink {
  id: string;
  name: string;
  subjectLabel: string;
  description: string;
  url: string;
}

export const EXTERNAL_SUBJECT_TOOL_LINKS: readonly ExternalSubjectToolLink[] = [
  {
    id: "geogebra",
    name: "GeoGebra 动态数学",
    subjectLabel: "数学",
    description: "平面几何、立体几何、函数图像与概率统计交互作图",
    url: "https://www.geogebra.org/calculator",
  },
  {
    id: "desmos",
    name: "Desmos 图形计算器",
    subjectLabel: "数学",
    description: "高精度函数绘图、参数滑块与课堂即时图像演示",
    url: "https://www.desmos.com/calculator?lang=zh-CN",
  },
  {
    id: "phet",
    name: "PhET 科学仿真实验",
    subjectLabel: "物理 / 化学",
    description: "科罗拉多大学开源互动实验，覆盖电路、力学、光学与化学反应",
    url: "https://phet.colorado.edu/zh_CN/",
  },
  {
    id: "ptable",
    name: "Ptable 元素周期表",
    subjectLabel: "化学",
    description: "完整元素性质、电子排布、同位素与化合物交互查询",
    url: "https://ptable.com/?lang=zh-hans",
  },
];

export function TeacherClassroomToolkit({
  classes,
  selectedClassId,
  compact = false,
}: TeacherClassroomToolkitProps) {
  const { guardWrite } = useRoleSandboxWriteGuard("教师");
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

      {/* 外部专业学科工具导航（轻量只读外链，不占用首屏与主包体积） */}
      <Paper
        stock="paper"
        seed="toolkit-external-tools"
        data-testid="toolkit-external-tools-section"
        className="space-y-3 p-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="flex items-center gap-1.5 font-hand text-lg font-bold text-ink">
              <Compass className="size-4 text-ink-you" />
              <span>外部专业学科工具导航</span>
            </h3>
            <p className="text-xs text-ink-muted">
              如需动态几何、函数绘图或理化仿真实验，可按需打开以下成熟专业工具（新标签页打开）。
            </p>
          </div>
          {activeClass?.subject ? (
            <Badge variant="outline" className="text-xs">
              当前班级：{activeClass.subject}
            </Badge>
          ) : null}
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {EXTERNAL_SUBJECT_TOOL_LINKS.map((tool) => (
            <a
              key={tool.id}
              href={tool.url}
              target="_blank"
              rel="noopener noreferrer"
              data-testid={`toolkit-external-tool-${tool.id}`}
              className="flex items-start justify-between gap-2.5 rounded-sm border border-line-soft bg-paper/80 p-3 text-left transition-[background-color,border-color,transform] motion-reduce:transition-none hover:border-ink-you hover:bg-paper-shade/60 active:scale-[0.99] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ink-you"
            >
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-hand text-sm font-bold text-ink">{tool.name}</span>
                  <Badge variant="secondary" className="text-xs">
                    {tool.subjectLabel}
                  </Badge>
                </div>
                <p className="line-clamp-2 text-xs text-ink-muted">{tool.description}</p>
              </div>
              <ExternalLink className="mt-1 size-3.5 shrink-0 text-ink-muted" />
            </a>
          ))}
        </div>
      </Paper>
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
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="teacher-classroom-toolkit-dialog"
        data-layout-mode="workspace"
        className="flex h-[88vh] max-h-[88vh] w-full max-w-[min(94vw,960px)] flex-col overflow-x-hidden sm:max-w-[min(94vw,960px)]"
      >
        <DialogHeader className="min-w-0">
          <DialogTitle className="font-hand text-xl">课堂工具箱</DialogTitle>
          <DialogDescription>随机翻牌点名、讨论倒计时、即席分组、小红花表扬印章与外部专业学科工具导航。</DialogDescription>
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
          />
        </ScrollCueContainer>
      </DialogContent>
    </Dialog>
  );
}
