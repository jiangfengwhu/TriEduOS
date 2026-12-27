import { BookOpen, CheckCircle2, Compass, NotebookPen } from "lucide-react";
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

export interface StudentWorkbenchProps {
  workspace: WorkspaceDashboardResponse | null;
  activeTab: string;
  onSelectTab: (tab: string) => void;
}

export function StudentWorkbench({ workspace, activeTab, onSelectTab }: StudentWorkbenchProps) {
  const assignments = workspace?.assignments ?? [];
  const courses = workspace?.courses ?? [];
  const stats = workspace?.stats;

  const contextSummary = workspace
    ? `${workspace.school.name} · ${workspace.currentUser.className ?? "我的班级"} · ${assignments.length} 项学习任务`
    : "学生沉浸自习本";

  return (
    <div className="flex flex-col gap-6">
      <InlineContextualAgentBar
        role="student"
        sectionLabel="学生自习本"
        contextSummary={contextSummary}
      />

      <Paper stock="paper" rules="ruled" seed="student-overview-sheet" className="p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <p className="text-sm text-ink-muted">
              {workspace?.school.name ?? "三元示范学校"} · {workspace?.currentUser.className ?? "自习书桌"}
            </p>
            <h2 className="font-hand text-2xl font-bold text-ink">
              {workspace?.currentUser.displayName ?? "同学"}，翻开今天的活页本吧
            </h2>
          </div>
          <Stamp text="STUDY" shape="round" ink="ink-you" size={62} tilt={-4} seed="student-stamp" />
        </div>

        <Separator className="my-5" />

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <IndexCard seed="s-stat-1" hole>
            <IndexCardHeader>
              <IndexCardTitle className="flex items-center gap-2 text-sm text-ink-muted">
                <NotebookPen className="size-4 text-marker" />
                <span>待完成任务</span>
              </IndexCardTitle>
            </IndexCardHeader>
            <IndexCardContent className="font-hand text-3xl font-bold text-ink">
              {stats?.primaryCount ?? assignments.length}
            </IndexCardContent>
            <IndexCardFooter className="text-xs text-ink-muted">按截止时间温和排序</IndexCardFooter>
          </IndexCard>

          <IndexCard seed="s-stat-2" hole>
            <IndexCardHeader>
              <IndexCardTitle className="flex items-center gap-2 text-sm text-ink-muted">
                <BookOpen className="size-4 text-ink-you" />
                <span>本学期课程</span>
              </IndexCardTitle>
            </IndexCardHeader>
            <IndexCardContent className="font-hand text-3xl font-bold text-ink">
              {stats?.secondaryCount ?? courses.length}
            </IndexCardContent>
            <IndexCardFooter className="text-xs text-ink-muted">教材阅读与章节进度联动</IndexCardFooter>
          </IndexCard>

          <IndexCard seed="s-stat-3" hole>
            <IndexCardHeader>
              <IndexCardTitle className="flex items-center gap-2 text-sm text-ink-muted">
                <CheckCircle2 className="size-4 text-green" />
                <span>近期掌握度</span>
              </IndexCardTitle>
            </IndexCardHeader>
            <IndexCardContent className="font-hand text-3xl font-bold text-ink">
              {stats?.tertiaryValue ?? "稳步提升"}
            </IndexCardContent>
            <IndexCardFooter className="text-xs text-ink-muted">错题复习与苏格拉底追问</IndexCardFooter>
          </IndexCard>
        </div>
      </Paper>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="lg:col-span-8">
          <Folder defaultValue="tasks" stock="kraft" className="w-full max-w-none">
            <FolderTabs>
              <FolderTab value="tasks">今日作业 ({assignments.length})</FolderTab>
              <FolderTab value="courses">我的课程 ({courses.length})</FolderTab>
            </FolderTabs>

            <FolderContent value="tasks" seed="s-folder-tasks">
              {assignments.length === 0 ? (
                <p className="text-sm text-ink-muted">今天还没有待提交的作业，去翻翻教材或错题本吧。</p>
              ) : (
                <div className="flex flex-col gap-3">
                  {assignments.slice(0, 6).map((asg) => (
                    <Paper key={asg.id} stock="slip" seed={`s-asg-${asg.id}`} className="p-3.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-hand text-base font-bold text-ink">{asg.titleZh}</span>
                        <Badge variant="secondary">{asg.status}</Badge>
                      </div>
                      <p className="mt-1 text-xs text-ink-muted">
                        截止：{asg.dueAt || "灵活完成"}
                      </p>
                    </Paper>
                  ))}
                </div>
              )}
            </FolderContent>

            <FolderContent value="courses" seed="s-folder-courses">
              {courses.length === 0 ? (
                <p className="text-sm text-ink-muted">暂无课程列表。</p>
              ) : (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {courses.map((course) => (
                    <Paper key={course.id} stock="slip" seed={`s-crs-${course.id}`} className="p-3.5">
                      <p className="font-hand text-base font-bold text-ink">{course.nameZh}</p>
                      <p className="mt-1 text-xs text-ink-muted">{course.code}</p>
                    </Paper>
                  ))}
                </div>
              )}
            </FolderContent>
          </Folder>
        </div>

        <div className="flex flex-col gap-4 lg:col-span-4">
          <StickyNote color="blue" seed="s-study-note" tilt>
            <StickyNoteTitle className="flex items-center gap-1.5 text-base font-bold">
              <Compass className="size-4" />
              <span>自习小贴士</span>
            </StickyNoteTitle>
            <StickyNoteContent className="text-sm leading-relaxed">
              遇到卡壳的题目时，可以在上方活页 AI 助教条里描述你的思路，它会像同桌一样用提问引导你找到突破口。
            </StickyNoteContent>
            <StickyNoteFooter className="text-xs text-ink-muted">
              Milestone 3 将上线全新手绘教材阅读器
            </StickyNoteFooter>
          </StickyNote>

          <Paper stock="index-card" seed="s-quick-tabs" className="p-4">
            <Tabs value={activeTab} onValueChange={onSelectTab}>
              <TabsList className="w-full">
                <TabsTrigger value="overview" className="flex-1">自习首页</TabsTrigger>
                <TabsTrigger value="assignments" className="flex-1">作业</TabsTrigger>
                <TabsTrigger value="textbooks" className="flex-1">教材</TabsTrigger>
              </TabsList>
              <TabsContent value="overview" className="mt-3 text-sm text-ink-soft">
                今日学习节奏与任务总览。
              </TabsContent>
              <TabsContent value="assignments" className="mt-3 text-sm text-ink-soft">
                共 {assignments.length} 项作业与练习已同步。
              </TabsContent>
              <TabsContent value="textbooks" className="mt-3 text-sm text-ink-soft">
                电子教材与错题本入口就绪。
              </TabsContent>
            </Tabs>
          </Paper>
        </div>
      </div>
    </div>
  );
}
