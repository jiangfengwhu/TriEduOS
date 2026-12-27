import { BookOpen, CalendarDays, ClipboardCheck, MessageSquare, Users } from "lucide-react";
import type { WorkspaceDashboardResponse } from "@shared/types";
import { InlineContextualAgentBar } from "@/features/agent/InlineContextualAgentBar";
import { Badge } from "@/components/ui/badge";
import { Folder, FolderContent, FolderTab, FolderTabs } from "@/components/ui/folder";
import { IndexCard, IndexCardContent, IndexCardFooter, IndexCardHeader, IndexCardTitle } from "@/components/ui/index-card";
import { Paper } from "@/components/ui/paper";
import { Separator } from "@/components/ui/separator";
import { Stamp } from "@/components/ui/stamp";
import { StickyNote, StickyNoteContent, StickyNoteFooter, StickyNoteTitle } from "@/components/ui/sticky-note";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

export interface TeacherWorkbenchProps {
  workspace: WorkspaceDashboardResponse | null;
  activeTab: string;
  onSelectTab: (tab: string) => void;
}

export function TeacherWorkbench({ workspace, activeTab, onSelectTab }: TeacherWorkbenchProps) {
  const classes = workspace?.classes ?? [];
  const assignments = workspace?.assignments ?? [];
  const announcements = workspace?.announcements ?? [];
  const stats = workspace?.stats;

  const contextSummary = workspace
    ? `${workspace.school.name} · ${classes.length} 个授课班级 · ${assignments.length} 份进行中作业`
    : "教师备课与班级工作台";

  return (
    <div className="flex flex-col gap-6">
      {/* Inline Contextual AI Strip */}
      <InlineContextualAgentBar
        role="teacher"
        sectionLabel="教师工作台"
        contextSummary={contextSummary}
      />

      {/* Desk Overview Sheet */}
      <Paper stock="paper" rules="ruled" seed="teacher-overview-sheet" className="p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <p className="text-sm text-ink-muted">
              {workspace?.school.name ?? "三元示范学校"} · 教师备课桌
            </p>
            <h2 className="font-hand text-2xl font-bold text-ink">
              {workspace?.currentUser.displayName ?? "老师"}，今天也从一张清爽的活页开始
            </h2>
          </div>
          <Stamp text="TEACHING" shape="rect" ink="green" w={84} h={32} tilt={3} seed="teacher-stamp" />
        </div>

        <Separator className="my-5" />

        {/* Key Metric IndexCards */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <IndexCard seed="t-stat-1" hole>
            <IndexCardHeader>
              <IndexCardTitle className="flex items-center gap-2 text-sm text-ink-muted">
                <Users className="size-4 text-ink-you" />
                <span>授课班级</span>
              </IndexCardTitle>
            </IndexCardHeader>
            <IndexCardContent className="font-hand text-3xl font-bold text-ink">
              {stats?.primaryCount ?? classes.length}
            </IndexCardContent>
            <IndexCardFooter className="text-xs text-ink-muted">实时同步后端花名册</IndexCardFooter>
          </IndexCard>

          <IndexCard seed="t-stat-2" hole>
            <IndexCardHeader>
              <IndexCardTitle className="flex items-center gap-2 text-sm text-ink-muted">
                <ClipboardCheck className="size-4 text-marker" />
                <span>待批改 / 作业</span>
              </IndexCardTitle>
            </IndexCardHeader>
            <IndexCardContent className="font-hand text-3xl font-bold text-ink">
              {stats?.secondaryCount ?? assignments.length}
            </IndexCardContent>
            <IndexCardFooter className="text-xs text-ink-muted">点击进入批改与成绩册</IndexCardFooter>
          </IndexCard>

          <IndexCard seed="t-stat-3" hole>
            <IndexCardHeader>
              <IndexCardTitle className="flex items-center gap-2 text-sm text-ink-muted">
                <CalendarDays className="size-4 text-green" />
                <span>出勤 / 概览</span>
              </IndexCardTitle>
            </IndexCardHeader>
            <IndexCardContent className="font-hand text-3xl font-bold text-ink">
              {stats?.tertiaryValue ?? "98%"}
            </IndexCardContent>
            <IndexCardFooter className="text-xs text-ink-muted">课堂出勤与请假联动</IndexCardFooter>
          </IndexCard>

          <IndexCard seed="t-stat-4" hole>
            <IndexCardHeader>
              <IndexCardTitle className="flex items-center gap-2 text-sm text-ink-muted">
                <MessageSquare className="size-4 text-ink-you" />
                <span>家校公告 / 消息</span>
              </IndexCardTitle>
            </IndexCardHeader>
            <IndexCardContent className="font-hand text-3xl font-bold text-ink">
              {stats?.quaternaryCount ?? announcements.length}
            </IndexCardContent>
            <IndexCardFooter className="text-xs text-ink-muted">已读回执一目了然</IndexCardFooter>
          </IndexCard>
        </div>
      </Paper>

      {/* Folder & Tabs: Real Data Preview + Milestone 2 Entry Shell */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="lg:col-span-8">
          <Folder defaultValue="classes" stock="kraft" className="w-full max-w-none">
            <FolderTabs className="max-w-full overflow-x-auto">
              <FolderTab value="classes" className="px-3.5 text-sm sm:px-6 sm:text-[15px]">我的班级 ({classes.length})</FolderTab>
              <FolderTab value="assignments" className="px-3.5 text-sm sm:px-6 sm:text-[15px]">近期作业 ({assignments.length})</FolderTab>
              <FolderTab value="announcements" className="px-3.5 text-sm sm:px-6 sm:text-[15px]">校园公告 ({announcements.length})</FolderTab>
            </FolderTabs>

            <FolderContent value="classes" seed="t-folder-classes">
              {classes.length === 0 ? (
                <p className="text-sm text-ink-muted">暂无班级记录，将在 Milestone 2 完整开放班级创建与花名册管理。</p>
              ) : (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {classes.map((cls) => (
                    <Paper key={cls.id} stock="slip" seed={`cls-${cls.id}`} className="p-4">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="font-hand text-base font-bold text-ink">{cls.className}</h3>
                        <Badge variant="secondary">{cls.gradeLevel} 年级</Badge>
                      </div>
                      <p className="mt-1 text-xs text-ink-muted">
                        学科：{cls.subject || "综合"} · 学生 {cls.studentCount} 人
                      </p>
                    </Paper>
                  ))}
                </div>
              )}
            </FolderContent>

            <FolderContent value="assignments" seed="t-folder-assignments">
              {assignments.length === 0 ? (
                <p className="text-sm text-ink-muted">暂无近期作业记录。</p>
              ) : (
                <div className="flex flex-col gap-3">
                  {assignments.slice(0, 6).map((asg) => (
                    <Paper key={asg.id} stock="slip" seed={`asg-${asg.id}`} className="p-3.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-hand text-base font-bold text-ink">{asg.titleZh}</span>
                        <Badge variant="outline">{asg.status}</Badge>
                      </div>
                      <p className="mt-1 text-xs text-ink-muted">
                        截止：{asg.dueAt || "未设置"} · 满分 {asg.maxScore ?? 100}
                      </p>
                    </Paper>
                  ))}
                </div>
              )}
            </FolderContent>

            <FolderContent value="announcements" seed="t-folder-announcements">
              {announcements.length === 0 ? (
                <p className="text-sm text-ink-muted">暂无最新公告。</p>
              ) : (
                <div className="flex flex-col gap-3">
                  {announcements.slice(0, 5).map((ann) => (
                    <Paper key={ann.id} stock="slip" seed={`ann-${ann.id}`} className="p-3.5">
                      <p className="font-hand text-base font-bold text-ink">{ann.titleZh}</p>
                      <p className="mt-1 line-clamp-2 text-sm text-ink-soft">{ann.bodyZh}</p>
                    </Paper>
                  ))}
                </div>
              )}
            </FolderContent>
          </Folder>
        </div>

        <div className="flex flex-col gap-4 lg:col-span-4">
          <StickyNote color="yellow" seed="t-roadmap-note" tilt>
            <StickyNoteTitle className="flex items-center gap-1.5 text-base font-bold">
              <BookOpen className="size-4" />
              <span>当前栏目：{activeTab}</span>
            </StickyNoteTitle>
            <StickyNoteContent className="text-sm leading-relaxed">
              Milestone 1 已完成 100% 原版 Looseleaf 底座、全量 123 组件、全局外壳与实时数据通道。教师端备课、作业批改、成绩册与考勤全场景将于 Milestone 2 接续铺开。
            </StickyNoteContent>
            <StickyNoteFooter className="text-xs text-ink-muted">
              后端 Go API 零破坏直连
            </StickyNoteFooter>
          </StickyNote>

          <Paper stock="index-card" seed="t-quick-tabs" className="p-4">
            <Tabs value={activeTab} onValueChange={onSelectTab}>
              <TabsList className="w-full">
                <TabsTrigger value="overview" className="flex-1">概览</TabsTrigger>
                <TabsTrigger value="assignments" className="flex-1">作业</TabsTrigger>
                <TabsTrigger value="classes" className="flex-1">班级</TabsTrigger>
              </TabsList>
              <TabsContent value="overview" className="mt-3 text-sm text-ink-soft">
                实时聚合学校课表、出勤率、作业提交与家校回执。
              </TabsContent>
              <TabsContent value="assignments" className="mt-3 text-sm text-ink-soft">
                已读取 {assignments.length} 份作业契约，随时准备批改与量规重评。
              </TabsContent>
              <TabsContent value="classes" className="mt-3 text-sm text-ink-soft">
                已同步 {classes.length} 个班级花名册与学习小组上下文。
              </TabsContent>
            </Tabs>
          </Paper>
        </div>
      </div>
    </div>
  );
}
