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
import type { WorkspaceDashboardResponse } from "@shared/types";
import { InlineContextualAgentBar } from "@/features/agent/InlineContextualAgentBar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Folder, FolderContent, FolderTab, FolderTabs } from "@/components/ui/folder";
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
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import {
  formatShortDate,
  handleTeacherAgentCardAction,
  shouldRefreshOnAgentActionUpdate,
  type TeacherTabId,
} from "./shared";

export interface TeacherOverviewViewProps {
  workspace: WorkspaceDashboardResponse | null;
  selectedClassId: string;
  onSelectClassId: (classId: string) => void;
  onNavigateTab: (tab: TeacherTabId) => void;
  onOpenGradingForAssignment: (assignmentId: string, classId?: string) => void;
  onOpenToolkitSheet: () => void;
  onRefreshWorkspace?: () => void;
}

export function TeacherOverviewView({
  workspace,
  selectedClassId,
  onSelectClassId,
  onNavigateTab,
  onOpenGradingForAssignment,
  onOpenToolkitSheet,
  onRefreshWorkspace,
}: TeacherOverviewViewProps) {
  const classes = workspace?.classes ?? [];
  const assignments = workspace?.assignments ?? [];
  const announcements = workspace?.announcements ?? [];
  const stats = workspace?.stats;
  const activeClass = classes.find((c) => c.id === selectedClassId) ?? classes[0];

  const pendingAssignments = assignments.filter((a) => a.status === "published");
  const totalStudents = classes.reduce((sum, cls) => sum + (cls.studentCount ?? 0), 0);

  const contextSummary = workspace
    ? `${workspace.school?.name ?? "本校"} · ${classes.length} 个授课班级（共 ${totalStudents} 名学生）· ${pendingAssignments.length} 份进行中作业`
    : "教师教学书桌总览";

  return (
    <div className="flex flex-col gap-6">
      {/* 顶部纸眉欢迎条 */}
      <Paper stock="paper" rules="ruled" tape="corner" seed="teacher-desk-header" className="p-5 sm:p-6">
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
              <p className="text-sm text-ink-soft">
                当前聚焦班级：
                <span className="font-bold text-ink">
                  {activeClass ? `${activeClass.className}（${activeClass.subject || "综合"}）` : "尚未选择班级"}
                </span>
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
              text="TEACHING"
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

        <Separator className="my-5" />

        {/* 关键指标索引卡 */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <IndexCard seed="t-ov-stat-1" hole className="cursor-pointer" onClick={() => onNavigateTab("classes")}>
            <IndexCardHeader>
              <IndexCardTitle className="flex items-center justify-between text-sm text-ink-muted">
                <span className="flex items-center gap-1.5">
                  <Users className="size-4 text-ink-you" />
                  授课班级
                </span>
                <Tally count={Math.min(classes.length, 15)} size="sm" tone="ink" seed="ov-tally-cls" />
              </IndexCardTitle>
            </IndexCardHeader>
            <IndexCardContent className="font-hand text-3xl font-bold tabular-nums text-ink">
              {stats?.primaryCount ?? classes.length}
            </IndexCardContent>
            <IndexCardFooter className="text-xs text-ink-muted">
              共 {totalStudents} 名在读学生 · 点击进花名册
            </IndexCardFooter>
          </IndexCard>

          <IndexCard seed="t-ov-stat-2" hole className="cursor-pointer" onClick={() => onNavigateTab("assignments")}>
            <IndexCardHeader>
              <IndexCardTitle className="flex items-center justify-between text-sm text-ink-muted">
                <span className="flex items-center gap-1.5">
                  <ClipboardCheck className="size-4 text-marker" />
                  进行中作业
                </span>
                <Tally count={Math.min(pendingAssignments.length, 15)} size="sm" tone="red" seed="ov-tally-asg" />
              </IndexCardTitle>
            </IndexCardHeader>
            <IndexCardContent className="font-hand text-3xl font-bold tabular-nums text-ink">
              {stats?.secondaryCount ?? assignments.length}
            </IndexCardContent>
            <IndexCardFooter className="text-xs text-ink-muted">
              进入分屏红笔批改工作台
            </IndexCardFooter>
          </IndexCard>

          <IndexCard seed="t-ov-stat-3" hole className="cursor-pointer" onClick={() => onNavigateTab("timetable")}>
            <IndexCardHeader>
              <IndexCardTitle className="flex items-center gap-1.5 text-sm text-ink-muted">
                <CalendarDays className="size-4 text-green" />
                <span>本周出勤率</span>
              </IndexCardTitle>
            </IndexCardHeader>
            <IndexCardContent className="font-hand text-3xl font-bold tabular-nums text-ink">
              {stats?.tertiaryValue ?? "98%"}
            </IndexCardContent>
            <IndexCardFooter className="text-xs text-ink-muted">
              方格纸课表与进班点名联动
            </IndexCardFooter>
          </IndexCard>

          <IndexCard seed="t-ov-stat-4" hole className="cursor-pointer" onClick={() => onNavigateTab("messages")}>
            <IndexCardHeader>
              <IndexCardTitle className="flex items-center gap-1.5 text-sm text-ink-muted">
                <MessageSquare className="size-4 text-ink-you" />
                <span>家校公告与书信</span>
              </IndexCardTitle>
            </IndexCardHeader>
            <IndexCardContent className="font-hand text-3xl font-bold tabular-nums text-ink">
              {stats?.quaternaryCount ?? announcements.length}
            </IndexCardContent>
            <IndexCardFooter className="text-xs text-ink-muted">
              已读回执与家校私信一站处理
            </IndexCardFooter>
          </IndexCard>
        </div>
      </Paper>

      {/* 今日待办便签软木板区 */}
      <Paper stock="kraft" seed="teacher-corkboard-tray" className="p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h3 className="font-hand text-lg font-bold text-ink">今日书桌待办便签</h3>
            <Badge variant="secondary">3 项核心节奏</Badge>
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
                <Stamp text="URGENT" shape="rect" ink="red" w={66} h={24} tilt={-3} seed="note-urgent" />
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
                <Stamp text="PREP" shape="rect" ink="ink-you" w={56} h={24} tilt={2} seed="note-prep" />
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
                <Stamp text="CLASS" shape="rect" ink="green" w={58} h={24} tilt={-2} seed="note-class" />
              </StickyNoteTitle>
              <StickyNoteContent className="mt-2 space-y-1.5 text-sm leading-relaxed">
                <p>查看五日方格纸周课表、一键全勤点名、审批家长请假条，或打开课堂工具箱抽签发印章。</p>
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
                onClick={() => onNavigateTab("gradebook")}
              >
                <FileSpreadsheet className="size-3.5" />
                <span>成绩册</span>
              </Button>
            </StickyNoteFooter>
          </StickyNote>
        </div>
      </Paper>

      {/* 负责班级活页夹 + 最近作业进度活页纸 */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="lg:col-span-7">
          <Folder defaultValue="classes" stock="kraft" className="w-full max-w-none">
            <FolderTabs className="max-w-full overflow-x-auto">
              <FolderTab value="classes" className="px-3.5 text-sm sm:px-5">
                负责班级 ({classes.length})
              </FolderTab>
              <FolderTab value="announcements" className="px-3.5 text-sm sm:px-5">
                班级公告 ({announcements.length})
              </FolderTab>
            </FolderTabs>

            <FolderContent value="classes" seed="ov-folder-classes">
              {classes.length === 0 ? (
                <Empty seed="ov-empty-classes">
                  <EmptyHeader>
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
                        className="cursor-pointer"
                        onClick={() => {
                          onSelectClassId(cls.id);
                          onNavigateTab("classes");
                        }}
                      >
                        <IndexCardHeader className="pb-2">
                          <div className="flex items-start justify-between gap-2">
                            <IndexCardTitle className="font-hand text-base font-bold text-ink">
                              {cls.className}
                            </IndexCardTitle>
                            <Stamp
                              text={isSelected ? "CURRENT" : `${cls.gradeLevel}G`}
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
            </FolderContent>

            <FolderContent value="announcements" seed="ov-folder-announcements">
              {announcements.length === 0 ? (
                <Empty seed="ov-empty-ann">
                  <EmptyHeader>
                    <EmptyTitle>暂无最新公告</EmptyTitle>
                    <EmptyDescription>在家校书信栏目中可一键发布班级公告并跟踪家长已读回执。</EmptyDescription>
                  </EmptyHeader>
                  <Button type="button" size="sm" variant="outline" onClick={() => onNavigateTab("messages")}>
                    发布公告
                  </Button>
                </Empty>
              ) : (
                <div className="flex flex-col gap-3">
                  {announcements.slice(0, 5).map((ann) => (
                    <Paper key={ann.id} stock="slip" seed={`ov-ann-${ann.id}`} className="p-3.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-hand text-base font-bold text-ink">{ann.titleZh}</span>
                        <Badge variant="outline">{formatShortDate(ann.publishedAt)}</Badge>
                      </div>
                      <p className="mt-1 line-clamp-2 text-sm text-ink-soft">{ann.bodyZh}</p>
                    </Paper>
                  ))}
                </div>
              )}
            </FolderContent>
          </Folder>
        </div>

        {/* 最近作业进度活页纸 */}
        <div className="lg:col-span-5">
          <Paper stock="paper" rules="ruled" fastener="clip" seed="ov-recent-assignments" className="p-5">
            <div className="mb-4 flex items-center justify-between gap-2">
              <div>
                <h3 className="font-hand text-lg font-bold text-ink">最近作业进度活页</h3>
                <p className="text-xs text-ink-muted">点击任意作业直接进入分屏红笔批改</p>
              </div>
              <Button type="button" variant="ghost" size="sm" onClick={() => onNavigateTab("assignments")}>
                全部作业
              </Button>
            </div>

            {assignments.length === 0 ? (
              <Empty seed="ov-empty-asg">
                <EmptyHeader>
                  <EmptyTitle>暂无近期作业</EmptyTitle>
                  <EmptyDescription>点击布置作业，支持校本题库选题与 AI 试卷解析导入。</EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <div className="flex flex-col gap-3">
                {assignments.slice(0, 5).map((asg, idx) => {
                  const pct = asg.status === "closed" ? 100 : asg.status === "published" ? 72 : 20;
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
                            截止：{formatShortDate(asg.dueAt)} · 满分 {asg.maxScore ?? 100}
                          </p>
                        </div>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => onOpenGradingForAssignment(asg.id, asg.classId)}
                        >
                          红笔批改
                        </Button>
                      </div>
                      <div className="mt-2.5 flex items-center gap-2">
                        <Progress value={pct} className="h-2 flex-1" />
                        <span className="text-xs tabular-nums text-ink-muted">{pct}%</span>
                      </div>
                    </Paper>
                  );
                })}
              </div>
            )}
          </Paper>
        </div>
      </div>

      {/* 嵌入式上下文 AI 条 */}
      <InlineContextualAgentBar
        role="teacher"
        sectionLabel="教学书桌总览"
        activeTab="overview"
        classId={activeClass?.id ?? null}
        classNameLabel={activeClass?.className}
        userId={workspace?.currentUser?.id ?? null}
        entities={
          activeClass
            ? [
                {
                  type: "class",
                  id: activeClass.id,
                  label: activeClass.className,
                  ...(activeClass.subject ? { sublabel: activeClass.subject } : {}),
                },
              ]
            : []
        }
        contextSummary={contextSummary}
        quickPrompts={[
          "根据本周作业和出勤情况，帮我列出今天最优先处理的 3 件教务事项",
          "帮我给九年级一班起草一条温馨的周末复习与作业提交提醒",
          "针对当前授课班级，建议一个 5 分钟课堂导入破冰活动",
        ]}
        onCardAction={(card, action) =>
          handleTeacherAgentCardAction(card, action, onNavigateTab, onOpenGradingForAssignment)
        }
        onActionUpdated={(action) => {
          if (shouldRefreshOnAgentActionUpdate(action)) {
            onRefreshWorkspace?.();
          }
        }}
      />
    </div>
  );
}
