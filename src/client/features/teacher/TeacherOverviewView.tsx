import {
  ArrowRight,
  BookOpen,
  CalendarDays,
  ClipboardCheck,
  FileSpreadsheet,
  MessageSquare,
  NotebookPen,
  Sparkles,
  Users,
} from "lucide-react";
import type { AssignmentItem, WorkspaceDashboardResponse } from "@shared/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  IndexCard,
  IndexCardContent,
  IndexCardFooter,
  IndexCardHeader,
  IndexCardTitle,
} from "@/components/ui/index-card";
import { Paper } from "@/components/ui/paper";
import { Progress } from "@/components/ui/progress";
import { Seal } from "@/components/ui/seal";
import { Separator } from "@/components/ui/separator";
import { Stamp } from "@/components/ui/stamp";
import {
  StickyNote,
  StickyNoteContent,
  StickyNoteFooter,
  StickyNoteTitle,
} from "@/components/ui/sticky-note";
import { Tally } from "@/components/ui/tally";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { formatShortMonthDayTime } from "@/lib/datetime";
import { useI18n } from "@/core";
import type { TeacherTabId } from "./shared";

export interface TeacherOverviewViewProps {
  workspace: WorkspaceDashboardResponse | null;
  selectedClassId: string;
  onSelectClassId: (classId: string) => void;
  onNavigateTab: (tab: TeacherTabId) => void;
  onOpenGradingForAssignment: (assignmentId: string, classId?: string) => void;
  onOpenToolkitSheet: () => void;
  onRefreshWorkspace?: () => void;
}

export interface AssignmentProgressSummary {
  percent: number;
  submittedCount: number;
  gradedCount: number;
  totalStudents: number;
  detailText: string;
}

/**
 * 基于真实提交人数与已批改人数计算作业进度（无提交时恒为 0%，禁止按状态硬编码假百分比）。
 */
export function computeAssignmentProgress(
  asg: Pick<
    AssignmentItem,
    "submittedCount" | "totalStudents" | "draftGradedCount" | "releasedGradedCount"
  >,
  fallbackClassStudentCount?: number,
): AssignmentProgressSummary {
  const submittedCount = Math.max(0, Number(asg.submittedCount ?? 0) || 0);
  const gradedRaw =
    Math.max(0, Number(asg.draftGradedCount ?? 0) || 0) +
    Math.max(0, Number(asg.releasedGradedCount ?? 0) || 0);
  const gradedCount = Math.min(gradedRaw, submittedCount);
  const totalStudents = Math.max(
    0,
    Number(asg.totalStudents || fallbackClassStudentCount || 0) || 0,
  );

  if (submittedCount === 0) {
    return {
      percent: 0,
      submittedCount: 0,
      gradedCount: 0,
      totalStudents,
      detailText: totalStudents > 0 ? `待提交 · 0/${totalStudents} 人` : "暂无提交",
    };
  }

  const percent =
    totalStudents > 0
      ? Math.min(100, Math.round((submittedCount / totalStudents) * 100))
      : Math.min(100, Math.round((gradedCount / submittedCount) * 100));

  const detailText =
    totalStudents > 0
      ? `已交 ${submittedCount}/${totalStudents} · 已批 ${gradedCount}/${submittedCount}`
      : `已交 ${submittedCount} 份 · 已批 ${gradedCount}/${submittedCount}`;

  return {
    percent,
    submittedCount,
    gradedCount,
    totalStudents,
    detailText,
  };
}

export function TeacherOverviewView({
  workspace,
  selectedClassId,
  onSelectClassId,
  onNavigateTab,
  onOpenGradingForAssignment,
  onOpenToolkitSheet,
}: TeacherOverviewViewProps) {
  const { locale } = useI18n();
  const isEn = locale === "en";
  const classes = workspace?.classes ?? [];
  const assignments = workspace?.assignments ?? [];
  const announcements = workspace?.announcements ?? [];
  const stats = workspace?.stats;
  const activeClass = classes.find((c) => c.id === selectedClassId) ?? classes[0];

  const pendingAssignments = assignments.filter((a) => a.status === "published");
  const totalStudents = classes.reduce((sum, cls) => sum + (cls.studentCount ?? 0), 0);

  return (
    <div className="flex flex-col gap-6">
      {/* 顶部纸眉欢迎条 */}
      <Paper stock="paper" rules="none" tape="corner" seed="teacher-desk-header" className="p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <Seal
              variant="wax"
              text="教研"
              tone="marker"
              size={48}
              seed="teacher-overview-seal"
              decorative
              className="hidden shrink-0 sm:block"
            />
            <div className="space-y-1">
              <p className="text-xs font-medium tracking-wide text-ink-muted">
                {workspace?.school.name ?? "三元示范学校"} · 教师活页教学手账
              </p>
              <h2 className="font-hand text-2xl font-bold text-ink sm:text-3xl">
                {workspace?.currentUser.displayName ?? "老师"}，今天也从一张清爽的活页开始
              </h2>
              <p className="text-xs text-ink-soft">
                可在页面顶部全局班级栏随时切换授课班级或一键呼出课堂工具箱
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              onClick={() => onNavigateTab("lesson-prep")}
            >
              <NotebookPen className="size-4" />
              <span>新建活页备课</span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => onNavigateTab("assignments")}
            >
              <ClipboardCheck className="size-4" />
              <span>布置与红笔批改</span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={onOpenToolkitSheet}
            >
              <Sparkles className="size-4" />
              <span>课堂工具箱</span>
            </Button>
            <Stamp
              text={isEn ? "TEACHING" : "教学中"}
              shape="rect"
              ink="green"
              w={82}
              h={30}
              tilt={3}
              seed="teacher-overview-stamp"
              className="hidden md:inline-block"
            />
          </div>
        </div>

        <Separator disableInk className="my-5" />

        {/* 关键指标索引卡（容器查询：助手停靠压缩宽度时自动由 4 列降为 2 列） */}
        <div className="@container" data-testid="teacher-overview-kpi-container">
          <div className="grid grid-cols-1 gap-4 @md:grid-cols-2 @4xl:grid-cols-4">
          <IndexCard seed="t-ov-stat-1" rules="none" hole className="min-h-0 cursor-pointer gap-2 pt-4 pb-8" onClick={() => onNavigateTab("classes")}>
            <IndexCardHeader className="h-auto pb-0">
              <IndexCardTitle className="flex items-center justify-between text-sm text-ink-muted">
                <span className="flex items-center gap-1.5">
                  <Users className="size-4 text-ink-you" />
                  授课班级
                </span>
                <Tally count={Math.min(classes.length, 15)} size="sm" tone="ink" seed="ov-tally-cls" />
              </IndexCardTitle>
            </IndexCardHeader>
            <IndexCardContent className="font-hand text-3xl font-bold leading-tight tabular-nums text-ink">
              {stats?.primaryCount ?? classes.length}
            </IndexCardContent>
            <IndexCardFooter className="text-xs leading-snug text-ink-muted">
              共 {totalStudents} 名在读学生 · 点击进花名册
            </IndexCardFooter>
          </IndexCard>

          <IndexCard seed="t-ov-stat-2" rules="none" hole className="min-h-0 cursor-pointer gap-2 pt-4 pb-8" onClick={() => onNavigateTab("assignments")}>
            <IndexCardHeader className="h-auto pb-0">
              <IndexCardTitle className="flex items-center justify-between text-sm text-ink-muted">
                <span className="flex items-center gap-1.5">
                  <ClipboardCheck className="size-4 text-marker" />
                  进行中作业
                </span>
                <Tally count={Math.min(pendingAssignments.length, 15)} size="sm" tone="red" seed="ov-tally-asg" />
              </IndexCardTitle>
            </IndexCardHeader>
            <IndexCardContent className="font-hand text-3xl font-bold leading-tight tabular-nums text-ink">
              {stats?.secondaryCount ?? assignments.length}
            </IndexCardContent>
            <IndexCardFooter className="text-xs leading-snug text-ink-muted">
              进入分屏红笔批改工作台
            </IndexCardFooter>
          </IndexCard>

          <IndexCard seed="t-ov-stat-3" rules="none" hole className="min-h-0 cursor-pointer gap-2 pt-4 pb-8" onClick={() => onNavigateTab("timetable")}>
            <IndexCardHeader className="h-auto pb-0">
              <IndexCardTitle className="flex items-center gap-1.5 text-sm text-ink-muted">
                <CalendarDays className="size-4 text-green" />
                <span>本周出勤率</span>
              </IndexCardTitle>
            </IndexCardHeader>
            <IndexCardContent className="font-hand text-3xl font-bold leading-tight tabular-nums text-ink">
              {stats?.tertiaryValue ?? "--"}
            </IndexCardContent>
            <IndexCardFooter className="text-xs leading-snug text-ink-muted">
              {stats?.tertiaryValue ? "周课表与进班点名联动" : "暂无本周出勤统计 · 点击进班点名"}
            </IndexCardFooter>
          </IndexCard>

          <IndexCard seed="t-ov-stat-4" rules="none" hole className="min-h-0 cursor-pointer gap-2 pt-4 pb-8" onClick={() => onNavigateTab("messages")}>
            <IndexCardHeader className="h-auto pb-0">
              <IndexCardTitle className="flex items-center gap-1.5 text-sm text-ink-muted">
                <MessageSquare className="size-4 text-ink-you" />
                <span>家校公告与书信</span>
              </IndexCardTitle>
            </IndexCardHeader>
            <IndexCardContent className="font-hand text-3xl font-bold leading-tight tabular-nums text-ink">
              {stats?.quaternaryCount ?? announcements.length}
            </IndexCardContent>
            <IndexCardFooter className="text-xs leading-snug text-ink-muted">
              已读回执与家校私信一站处理
            </IndexCardFooter>
          </IndexCard>
          </div>
        </div>
      </Paper>

      {/* 今日待办便签软木板区 */}
      <Paper stock="kraft" seed="teacher-corkboard-tray" className="p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h3 className="font-hand text-lg font-bold text-ink">今日书桌待办便签</h3>
            <Badge variant="secondary" disableInk>3 项核心节奏</Badge>
          </div>
          <span className="text-xs text-ink-muted">点击任意便签直达对应教务台账</span>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <StickyNote
            color="pink"
            seed="todo-note-grade"
            tilt={-1.2}
            className="flex w-full max-w-none flex-col justify-between"
          >
            <div>
              <StickyNoteTitle className="flex items-center justify-between text-base font-bold">
                <span className="flex items-center gap-1.5">
                  <ClipboardCheck className="size-4 text-red" />
                  待红笔批改作业
                </span>
                <Stamp text={isEn ? "URGENT" : "待办"} shape="rect" ink="red" w={66} h={24} tilt={-3} seed="note-urgent" />
              </StickyNoteTitle>
              <StickyNoteContent className="mt-2 space-y-1.5 text-sm leading-relaxed">
                <p>
                  当前共有 <strong className="tabular-nums">{pendingAssignments.length}</strong> 份已发布作业待核验提交与批改。
                </p>
                {pendingAssignments[0] ? (
                  <p className="text-xs text-ink-soft">
                    最近一份：《{pendingAssignments[0].titleZh}》
                  </p>
                ) : null}
              </StickyNoteContent>
            </div>
            <StickyNoteFooter className="mt-3 flex items-center justify-between">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  if (pendingAssignments[0]) {
                    onOpenGradingForAssignment(pendingAssignments[0].id, pendingAssignments[0].classId);
                  } else {
                    onNavigateTab("assignments");
                  }
                }}
              >
                <span>去批改</span>
                <ArrowRight className="size-3.5" />
              </Button>
            </StickyNoteFooter>
          </StickyNote>

          <StickyNote
            color="yellow"
            seed="todo-note-prep"
            tilt={0.8}
            className="flex w-full max-w-none flex-col justify-between"
          >
            <div>
              <StickyNoteTitle className="flex items-center justify-between text-base font-bold">
                <span className="flex items-center gap-1.5">
                  <BookOpen className="size-4 text-ink-you" />
                  今日活页备课
                </span>
                <Stamp text={isEn ? "PREP" : "备课"} shape="rect" ink="ink-you" w={56} h={24} tilt={2} seed="note-prep" />
              </StickyNoteTitle>
              <StickyNoteContent className="mt-2 space-y-1.5 text-sm leading-relaxed">
                <p>结合班级高频错题便签与分层教学（基础 / 进阶 / 挑战），10 分钟完成一节结构化活页教案。</p>
              </StickyNoteContent>
            </div>
            <StickyNoteFooter className="mt-3 flex items-center justify-between">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => onNavigateTab("lesson-prep")}
              >
                <span>打开备课纸</span>
                <ArrowRight className="size-3.5" />
              </Button>
            </StickyNoteFooter>
          </StickyNote>

          <StickyNote
            color="green"
            seed="todo-note-class"
            tilt={-0.6}
            className="flex w-full max-w-none flex-col justify-between"
          >
            <div>
              <StickyNoteTitle className="flex items-center justify-between text-base font-bold">
                <span className="flex items-center gap-1.5">
                  <CalendarDays className="size-4 text-green" />
                  进班上课与考勤
                </span>
                <Stamp text={isEn ? "CLASS" : "课堂"} shape="rect" ink="green" w={58} h={24} tilt={-2} seed="note-class" />
              </StickyNoteTitle>
              <StickyNoteContent className="mt-2 space-y-1.5 text-sm leading-relaxed">
                <p>查看五日周课表、一键全勤点名、审批家长请假条，或打开课堂工具箱抽签发印章。</p>
              </StickyNoteContent>
            </div>
            <StickyNoteFooter className="mt-3 flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => onNavigateTab("timetable")}
              >
                <span>课表与点名</span>
                <ArrowRight className="size-3.5" />
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disableInk
                onClick={() => onNavigateTab("gradebook")}
              >
                <FileSpreadsheet className="size-3.5" />
                <span>成绩册</span>
              </Button>
            </StickyNoteFooter>
          </StickyNote>
        </div>
      </Paper>

      {/* 负责班级卡片区 + 最近作业进度活页纸 */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="flex flex-col gap-4 lg:col-span-7">
          <Paper stock="kraft" seed="ov-classes-board" className="space-y-4 p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h3 className="font-hand text-lg font-bold text-ink">
                  负责班级 ({classes.length})
                </h3>
                <span className="text-xs text-ink-muted">点击卡片切换顶部当前聚焦班级</span>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => onNavigateTab("classes")}
              >
                <span>管理花名册</span>
                <ArrowRight className="size-3.5" />
              </Button>
            </div>

            {classes.length === 0 ? (
              <Empty seed="ov-empty-classes">
                <EmptyHeader>
                  <EmptyMedia doodle="book" size={56} />
                  <EmptyTitle>还没有创建授课班级</EmptyTitle>
                  <EmptyDescription>前往班级花名册新建班级并生成邀请码，即可开始同步学生数据。</EmptyDescription>
                </EmptyHeader>
                <Button type="button" size="sm" onClick={() => onNavigateTab("classes")}>
                  前往创建班级
                </Button>
              </Empty>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {classes.map((cls) => {
                  const isSelected = cls.id === activeClass?.id;
                  return (
                    <IndexCard
                      key={cls.id}
                      seed={`ov-cls-${cls.id}`}
                      rules="none"
                      className="min-h-0 cursor-pointer pt-4 pb-8"
                      onClick={() => onSelectClassId(cls.id)}
                    >
                      <IndexCardHeader className="h-auto pb-2">
                        <div className="flex items-start justify-between gap-2">
                          <IndexCardTitle className="font-hand text-base font-bold text-ink">
                            {cls.className}
                          </IndexCardTitle>
                          <Stamp
                            text={
                              isSelected
                                ? isEn
                                  ? "CURRENT"
                                  : "当前"
                                : isEn
                                  ? `${cls.gradeLevel}G`
                                  : `${cls.gradeLevel}年级`
                            }
                            shape="rect"
                            ink={isSelected ? "ink-you" : "ink"}
                            w={64}
                            h={24}
                            tilt={-2}
                            seed={`ov-cls-stamp-${cls.id}`}
                          />
                        </div>
                      </IndexCardHeader>
                      <IndexCardContent className="space-y-1 text-xs text-ink-muted">
                        <p>学科：{cls.subject || "综合"} · 学年：{cls.academicYear || "2025-2026"}</p>
                        <p className="tabular-nums">在读学生：{cls.studentCount} 人</p>
                      </IndexCardContent>
                    </IndexCard>
                  );
                })}
              </div>
            )}
          </Paper>

          {/* 指向家校书信的快捷入口（替代重复班级公告活页） */}
          <Paper
            stock="slip"
            edge="cut"
            tilt={false}
            seed="ov-messages-shortcut"
            data-testid="overview-messages-shortcut"
            className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5"
          >
            <div className="flex items-center gap-2.5">
              <MessageSquare className="size-4 shrink-0 text-ink-you" />
              <div>
                <p className="font-hand text-sm font-bold text-ink">
                  班级公告与家校书信（{announcements.length} 条公告）
                </p>
                <p className="text-xs text-ink-muted">
                  公告发布、家长已读回执统计与一对一私信统一在「家校书信」处理
                </p>
              </div>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => onNavigateTab("messages")}
            >
              <span>前往家校书信</span>
              <ArrowRight className="size-3.5" />
            </Button>
          </Paper>
        </div>

        {/* 最近作业进度活页纸 */}
        <div className="lg:col-span-5">
          <Paper
            stock="paper"
            rules="none"
            fastener="clip"
            fastenerClassName="right-3 sm:right-4"
            seed="ov-recent-assignments"
            className="p-5"
          >
            <div className="mb-4 flex items-center justify-between gap-2 pr-10 sm:pr-12">
              <div>
                <h3 className="font-hand text-lg font-bold text-ink">最近作业进度活页</h3>
                <p className="text-xs text-ink-muted">点击任意作业直接进入分屏红笔批改</p>
              </div>
              <Button type="button" variant="ghost" size="sm" disableInk onClick={() => onNavigateTab("assignments")}>
                全部作业
              </Button>
            </div>

            {assignments.length === 0 ? (
              <Empty seed="ov-empty-asg">
                <EmptyHeader>
                  <EmptyMedia doodle="pencil" size={56} />
                  <EmptyTitle>暂无近期作业</EmptyTitle>
                  <EmptyDescription>点击布置作业，支持校本题库选题与 AI 试卷解析导入。</EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <div className="flex flex-col gap-3">
                {assignments.slice(0, 5).map((asg, idx) => {
                  const classStudentCount =
                    classes.find((c) => c.id === asg.classId)?.studentCount ??
                    activeClass?.studentCount;
                  const progress = computeAssignmentProgress(asg, classStudentCount);
                  return (
                    <Paper
                      key={asg.id}
                      stock="slip"
                      edge="cut"
                      tilt={false}
                      seed={`ov-asg-row-${asg.id}`}
                      className="p-3.5"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <p className="truncate font-hand text-sm font-bold text-ink">
                            {idx + 1}. {asg.titleZh}
                          </p>
                          <p className="mt-0.5 text-xs text-ink-muted">
                            截止：{formatShortMonthDayTime(asg.dueAt)} · 满分 {asg.maxScore ?? 100}
                          </p>
                        </div>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disableInk
                          onClick={() => onOpenGradingForAssignment(asg.id, asg.classId)}
                        >
                          红笔批改
                        </Button>
                      </div>
                      <div className="mt-2.5 space-y-1">
                        <div className="flex items-center gap-2">
                          <Progress value={progress.percent} disableInk className="h-2 flex-1" />
                          <span className="text-xs tabular-nums text-ink-muted">
                            {progress.percent}%
                          </span>
                        </div>
                        <p className="text-xs tabular-nums text-ink-muted">{progress.detailText}</p>
                      </div>
                    </Paper>
                  );
                })}
              </div>
            )}
          </Paper>
        </div>
      </div>
    </div>
  );
}
