import { CalendarHeart, HeartHandshake, Mail, Sparkles } from "lucide-react";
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

export interface ParentWorkbenchProps {
  workspace: WorkspaceDashboardResponse | null;
  activeTab: string;
  onSelectTab: (tab: string) => void;
}

export function ParentWorkbench({ workspace, activeTab, onSelectTab }: ParentWorkbenchProps) {
  const children = workspace?.linkedChildren ?? [];
  const childSummary = workspace?.childSummary;
  const announcements = workspace?.announcements ?? [];
  const messages = workspace?.messages ?? [];

  const contextSummary = childSummary
    ? `${childSummary.displayName}（${childSummary.className}）· 近期出勤 ${Math.round(childSummary.attendanceRate * 100)}%`
    : workspace
      ? `${workspace.school.name} · 已关联 ${children.length} 位孩子`
      : "家长温暖陪伴信笺";

  return (
    <div className="flex flex-col gap-6">
      <InlineContextualAgentBar
        role="parent"
        sectionLabel="家长陪伴台"
        contextSummary={contextSummary}
      />

      <Paper stock="paper" rules="ruled" seed="parent-overview-sheet" className="p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <p className="text-sm text-ink-muted">
              {workspace?.school.name ?? "三元示范学校"} · 温暖家校信笺
            </p>
            <h2 className="font-hand text-2xl font-bold text-ink">
              {workspace?.currentUser.displayName ?? "家长"}，看看孩子这周的成长足迹
            </h2>
          </div>
          <Stamp text="FAMILY" shape="rect" ink="green" w={78} h={30} tilt={-2} seed="parent-stamp" />
        </div>

        <Separator className="my-5" />

        {/* Low-anxiety warm summary cards (no raw rankings or alarming red alerts) */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <IndexCard seed="p-stat-1" hole>
            <IndexCardHeader>
              <IndexCardTitle className="flex items-center gap-2 text-sm text-ink-muted">
                <HeartHandshake className="size-4 text-green" />
                <span>已关联孩子</span>
              </IndexCardTitle>
            </IndexCardHeader>
            <IndexCardContent className="font-hand text-3xl font-bold text-ink">
              {children.length || (childSummary ? 1 : 0)}
            </IndexCardContent>
            <IndexCardFooter className="text-xs text-ink-muted">
              {childSummary ? `${childSummary.displayName} · ${childSummary.className}` : "支持多子女切换"}
            </IndexCardFooter>
          </IndexCard>

          <IndexCard seed="p-stat-2" hole>
            <IndexCardHeader>
              <IndexCardTitle className="flex items-center gap-2 text-sm text-ink-muted">
                <CalendarHeart className="size-4 text-marker" />
                <span>学习参与节奏</span>
              </IndexCardTitle>
            </IndexCardHeader>
            <IndexCardContent className="font-hand text-3xl font-bold text-ink">
              {childSummary
                ? `${childSummary.completedAssignments}/${childSummary.totalAssignments}`
                : workspace?.stats.tertiaryValue ?? "良好"}
            </IndexCardContent>
            <IndexCardFooter className="text-xs text-ink-muted">关注过程进步与习惯养成</IndexCardFooter>
          </IndexCard>

          <IndexCard seed="p-stat-3" hole>
            <IndexCardHeader>
              <IndexCardTitle className="flex items-center gap-2 text-sm text-ink-muted">
                <Mail className="size-4 text-ink-you" />
                <span>校园来信</span>
              </IndexCardTitle>
            </IndexCardHeader>
            <IndexCardContent className="font-hand text-3xl font-bold text-ink">
              {announcements.length + messages.length}
            </IndexCardContent>
            <IndexCardFooter className="text-xs text-ink-muted">公告回执与班主任私信</IndexCardFooter>
          </IndexCard>
        </div>
      </Paper>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="lg:col-span-8">
          <Folder defaultValue="announcements" stock="kraft" className="w-full max-w-none">
            <FolderTabs>
              <FolderTab value="announcements">校园通知 ({announcements.length})</FolderTab>
              <FolderTab value="children">子女档案 ({children.length})</FolderTab>
            </FolderTabs>

            <FolderContent value="announcements" seed="p-folder-announcements">
              {announcements.length === 0 ? (
                <p className="text-sm text-ink-muted">近期暂无新的校园通知，一切平稳有序。</p>
              ) : (
                <div className="flex flex-col gap-3">
                  {announcements.slice(0, 5).map((ann) => (
                    <Paper key={ann.id} stock="slip" seed={`p-ann-${ann.id}`} className="p-3.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-hand text-base font-bold text-ink">{ann.titleZh}</span>
                        <Badge variant="secondary">校园信笺</Badge>
                      </div>
                      <p className="mt-1 line-clamp-2 text-sm text-ink-soft">{ann.bodyZh}</p>
                    </Paper>
                  ))}
                </div>
              )}
            </FolderContent>

            <FolderContent value="children" seed="p-folder-children">
              {children.length === 0 ? (
                <p className="text-sm text-ink-muted">尚未绑定子女，可在 Milestone 4 中扫码或输入绑定码快速关联。</p>
              ) : (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {children.map((child) => (
                    <Paper key={child.studentId} stock="slip" seed={`p-child-${child.studentId}`} className="p-3.5">
                      <p className="font-hand text-base font-bold text-ink">{child.displayName}</p>
                      <p className="mt-1 text-xs text-ink-muted">
                        {child.className || "已入班"} · {child.relationship || "家长"}
                      </p>
                    </Paper>
                  ))}
                </div>
              )}
            </FolderContent>
          </Folder>
        </div>

        <div className="flex flex-col gap-4 lg:col-span-4">
          <StickyNote color="green" seed="p-warm-note" tilt>
            <StickyNoteTitle className="flex items-center gap-1.5 text-base font-bold">
              <Sparkles className="size-4" />
              <span>低焦虑陪伴原则</span>
            </StickyNoteTitle>
            <StickyNoteContent className="text-sm leading-relaxed">
              我们不展示冷冰冰的班级排名，而是把孩子的课堂闪光点、坚持完成的作业与每周微小进步写成温暖的活页信笺。
            </StickyNoteContent>
            <StickyNoteFooter className="text-xs text-ink-muted">
              Milestone 4 将上线完整家长周报与家校信箱
            </StickyNoteFooter>
          </StickyNote>

          <Paper stock="index-card" seed="p-quick-tabs" className="p-4">
            <Tabs value={activeTab} onValueChange={onSelectTab}>
              <TabsList className="w-full">
                <TabsTrigger value="overview" className="flex-1">陪伴首页</TabsTrigger>
                <TabsTrigger value="reports" className="flex-1">成长周报</TabsTrigger>
                <TabsTrigger value="messages" className="flex-1">家校沟通</TabsTrigger>
              </TabsList>
              <TabsContent value="overview" className="mt-3 text-sm text-ink-soft">
                孩子日常出勤、亮点与学习节奏一览。
              </TabsContent>
              <TabsContent value="reports" className="mt-3 text-sm text-ink-soft">
                每周自动汇总的温暖成长信笺与家庭互动清单。
              </TabsContent>
              <TabsContent value="messages" className="mt-3 text-sm text-ink-soft">
                与班主任和任课老师的安心对话通道。
              </TabsContent>
            </Tabs>
          </Paper>
        </div>
      </div>
    </div>
  );
}
