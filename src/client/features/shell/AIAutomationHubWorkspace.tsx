import { lazy, Suspense } from "react";
import {
  BellRing,
  CalendarClock,
  SlidersHorizontal,
  Sparkles,
} from "lucide-react";
import type { SchoolClassSummary, UserRole, WorkspaceRole } from "@shared/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Paper } from "@/components/ui/paper";
import { Reveal } from "@/components/ui/reveal";
import { Skeleton } from "@/components/ui/skeleton";
import type { AIAutomationHubSection } from "./ai-automation-hub-events";
import { WorkspacePageView } from "./WorkspaceRouteContext";

const AIInstructionsAndPromptsTab = lazy(() =>
  import("./AIInstructionsAndPromptsTab").then((m) => ({
    default: m.AIInstructionsAndPromptsTab,
  })),
);

const TeacherAgentWorkflowsPanel = lazy(() =>
  import("@/features/teacher/TeacherAgentWorkflowsPanel").then((m) => ({
    default: m.TeacherAgentWorkflowsPanel,
  })),
);

const ParentCompanionAutomationPanel = lazy(() =>
  import("@/features/parent/ParentCompanionAutomationPanel").then((m) => ({
    default: m.ParentCompanionAutomationPanel,
  })),
);

const StudentWorkflowsContent = lazy(() =>
  import("@/features/student/StudentWorkflowsSheet").then((m) => ({
    default: m.StudentWorkflowsContent,
  })),
);

export interface AIAutomationHubWorkspaceProps {
  open?: boolean;
  role: WorkspaceRole;
  userRole: UserRole;
  isSandbox: boolean;
  activeSection: AIAutomationHubSection;
  onSelectSection: (section: AIAutomationHubSection) => void;
  onBack: () => void;
  prefillTemplateContent?: string | null;
  onConsumePrefillTemplate?: () => void;
  classes?: SchoolClassSummary[];
  selectedClassId?: string | null;
  onSelectClassId?: (classId: string) => void;
  onRefreshWorkspace?: () => void;
  onFocusInAssistant?: (target: { sessionId?: string; runId?: string }) => void;
  studentId?: string | null;
  studentName?: string | null;
  isExamLocked?: boolean;
  onOpenAccountSettings?: () => void;
}

function HubPanelFallback() {
  return (
    <Paper stock="paper" seed="ai-automation-hub-loading" className="space-y-4 p-6">
      <Skeleton className="h-6 w-48" />
      <Skeleton className="h-28 w-full" />
      <Skeleton className="h-28 w-full" />
    </Paper>
  );
}

/**
 * 统一全宽「AI 自动化与指令中心」主工作区：
 * - 接入 WorkspacePageView 标准二级路由体系，通过 app-shell-subview-host Portal 渲染；
 * - 双向同步 URL Hash subview=ai-automation-hub 与 subtab 参数，支持刷新恢复与浏览器后退；
 * - 教师/管理员：双分区切换「指令与模板」与「定时自动化」；
 * - 家长端：完整伴学计划与自动周报补充关注点管理；
 * - 学生端：去技术化的学习节奏卡片、只读伴学开关与运行简报历史。
 */
export function AIAutomationHubWorkspace({
  open = true,
  role,
  userRole,
  isSandbox,
  activeSection,
  onSelectSection,
  onBack,
  prefillTemplateContent = null,
  onConsumePrefillTemplate,
  classes = [],
  selectedClassId = "",
  onSelectClassId,
  onRefreshWorkspace,
  onFocusInAssistant,
  studentId = null,
  studentName = null,
  isExamLocked = false,
  onOpenAccountSettings,
}: AIAutomationHubWorkspaceProps) {
  const isStaff = role === "teacher" || userRole === "admin";
  const resolvedStaffSection: "instructions" | "automation" =
    activeSection === "automation" ? "automation" : "instructions";
  const resolvedSubtab: AIAutomationHubSection = isStaff
    ? resolvedStaffSection
    : role === "parent"
      ? "parent-companion"
      : "student-rhythm";

  const roleBadgeLabel = isStaff
    ? "教学与教务中心"
    : role === "parent"
      ? "家长伴学计划"
      : "学生学习节奏";

  const descriptionText = isStaff
    ? "在宽幅工作区维护班级教学指令、个人 / 快捷模板与定时教务工作流；自定义模板保存后自动同步至全局个人助手、行内写作与全局命令面板。"
    : role === "parent"
      ? "统一管理孩子的自动成长周报补充关注点与个性化伴学提醒计划。"
      : "轻松选择适合自己的每日或周末学习节奏，按时在学习助手中查看只读复习简报。";

  return (
    <WorkspacePageView
      open={open}
      onClose={onBack}
      subviewId="ai-automation-hub"
      subtab={resolvedSubtab}
      data-testid="ai-automation-hub-workspace"
      dataRole={role}
      breadcrumbLabel="AI 自动化与指令中心"
      title="AI 自动化与指令中心"
      icon={<Sparkles className="size-4 shrink-0 text-marker" />}
      description={descriptionText}
      backLabel="返回工作台"
      headerActions={
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="secondary" className="text-xs">
            {roleBadgeLabel}
          </Badge>
          {isStaff ? (
            <div
              role="tablist"
              aria-label="AI 自动化与指令中心分区"
              data-testid="ai-automation-hub-tabs"
              className="inline-flex rounded-sm border border-line-soft bg-paper-shade/40 p-1"
            >
              <Button
                type="button"
                role="tab"
                size="sm"
                variant={resolvedStaffSection === "instructions" ? "default" : "ghost"}
                aria-selected={resolvedStaffSection === "instructions"}
                data-testid="ai-automation-hub-tab-instructions"
                onClick={() => onSelectSection("instructions")}
                className="gap-1.5 text-xs"
              >
                <SlidersHorizontal className="size-3.5" />
                <span>指令与模板</span>
              </Button>
              <Button
                type="button"
                role="tab"
                size="sm"
                variant={resolvedStaffSection === "automation" ? "default" : "ghost"}
                aria-selected={resolvedStaffSection === "automation"}
                data-testid="ai-automation-hub-tab-automation"
                onClick={() => onSelectSection("automation")}
                className="gap-1.5 text-xs"
              >
                <CalendarClock className="size-3.5" />
                <span>定时自动化</span>
              </Button>
            </div>
          ) : null}
        </div>
      }
    >
      <div
        data-layout-mode="workspace"
        data-hub-role={role}
        className="flex w-full flex-col gap-5"
      >
        {/* 主体宽幅工作区内容 */}
        <Suspense fallback={<HubPanelFallback />}>
          <Reveal effect="soak" threshold={0.01}>
            {isStaff ? (
              resolvedStaffSection === "instructions" ? (
                <Paper
                  stock="paper"
                  seed="ai-hub-instructions-panel"
                  data-testid="ai-automation-hub-panel-instructions"
                  className="p-5 sm:p-6"
                >
                  <AIInstructionsAndPromptsTab
                    userRole={userRole}
                    isSandbox={isSandbox}
                    prefillTemplateContent={prefillTemplateContent}
                    onConsumePrefillTemplate={onConsumePrefillTemplate}
                  />
                </Paper>
              ) : (
                <Paper
                  stock="paper"
                  seed="ai-hub-automation-panel"
                  data-testid="ai-automation-hub-panel-automation"
                  className="p-5 sm:p-6"
                >
                  <TeacherAgentWorkflowsPanel
                    classes={classes}
                    selectedClassId={selectedClassId ?? ""}
                    onSelectClassId={onSelectClassId}
                    onRefreshWorkspace={onRefreshWorkspace}
                    onFocusInAssistant={onFocusInAssistant}
                  />
                </Paper>
              )
            ) : role === "parent" ? (
              <div data-testid="ai-automation-hub-panel-parent">
                <ParentCompanionAutomationPanel
                  studentId={studentId}
                  studentName={studentName}
                  onOpenAccountSettings={onOpenAccountSettings}
                />
              </div>
            ) : (
              <Paper
                stock="paper"
                seed="ai-hub-student-panel"
                data-testid="ai-automation-hub-panel-student"
                className="space-y-4 p-5 sm:p-6"
              >
                <div className="flex items-center gap-2">
                  <BellRing className="size-4 text-ink-you" />
                  <h3 className="font-hand text-base font-bold text-ink">我的学习节奏与伴学简报</h3>
                </div>
                <StudentWorkflowsContent
                  isExamLocked={isExamLocked}
                  onClose={onBack}
                />
              </Paper>
            )}
          </Reveal>
        </Suspense>
      </div>
    </WorkspacePageView>
  );
}
