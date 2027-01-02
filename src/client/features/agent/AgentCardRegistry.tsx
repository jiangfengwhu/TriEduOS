import { lazy, Suspense, useState, type ComponentType } from "react";
import { Loader2 } from "lucide-react";
import { Callout } from "@/components/ui/callout";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Paper } from "@/components/ui/paper";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
import { useLazyOverlayMount } from "@/hooks/use-lazy-overlay-mount";
import { resolveCanonicalSubjectToolId } from "@/features/subject-tools/registry";
import type { SubjectToolId } from "@/features/subject-tools/types";
import { asRecord, strVal } from "./agentCardHelpers";
import {
  CardActionsAndFollowUps,
  CardSourcesFooter,
  type AgentCardRendererProps,
} from "./agentCardPrimitives";

export {
  buildCardActionKey,
  resolveLeaveStatusDisplay,
  resolveNormalizedCardId,
  shouldPersistCardActionLock,
  type CardActionLockState,
  type CardActionLockStatus,
  type CardActionStatesMap,
} from "./agentCardHelpers";
export {
  AgentCardLoadingFallback,
  CardActionButton,
  CardActionsAndFollowUps,
  CardActionStatesContext,
  CardMetricsGrid,
  CardSourcesFooter,
  type AgentCardRendererProps,
} from "./agentCardPrimitives";

const LazySubjectToolHost = lazy(() =>
  import("@/features/subject-tools/SubjectToolHost").then((m) => ({
    default: m.SubjectToolHost,
  })),
);

const LazyGradebookDistributionChartCard = lazy(() =>
  import("./cards/TeacherTeachingAgentCards").then((m) => ({
    default: m.GradebookDistributionChartCard,
  })),
);
const LazyAssignmentGradingListCard = lazy(() =>
  import("./cards/TeacherTeachingAgentCards").then((m) => ({
    default: m.AssignmentGradingListCard,
  })),
);
const LazyQuestionAnalyticsCard = lazy(() =>
  import("./cards/TeacherTeachingAgentCards").then((m) => ({
    default: m.QuestionAnalyticsCard,
  })),
);
const LazyQuestionBankCard = lazy(() =>
  import("./cards/TeacherTeachingAgentCards").then((m) => ({
    default: m.QuestionBankCard,
  })),
);
const LazyLessonPlanCard = lazy(() =>
  import("./cards/TeacherTeachingAgentCards").then((m) => ({
    default: m.LessonPlanCard,
  })),
);
const LazyTextbookCoursewareSearchCard = lazy(() =>
  import("./cards/TeacherTeachingAgentCards").then((m) => ({
    default: m.TextbookCoursewareSearchCard,
  })),
);
const LazyClassAssignmentListCard = lazy(() =>
  import("./cards/TeacherTeachingAgentCards").then((m) => ({
    default: m.ClassAssignmentListCard,
  })),
);
const LazyClassMistakesClusterCard = lazy(() =>
  import("./cards/TeacherTeachingAgentCards").then((m) => ({
    default: m.ClassMistakesClusterCard,
  })),
);

const LazyKnowledgeGraphMiniCard = lazy(() =>
  import("./cards/StudentLearningAgentCards").then((m) => ({
    default: m.KnowledgeGraphMiniCard,
  })),
);
const LazyPracticeAndMistakeInteractiveCard = lazy(() =>
  import("./cards/StudentLearningAgentCards").then((m) => ({
    default: m.PracticeAndMistakeInteractiveCard,
  })),
);
const LazyStudentLearningHubCard = lazy(() =>
  import("./cards/StudentLearningAgentCards").then((m) => ({
    default: m.StudentLearningHubCard,
  })),
);
const LazySocraticMistakeTutorCard = lazy(() =>
  import("./cards/StudentLearningAgentCards").then((m) => ({
    default: m.SocraticMistakeTutorCard,
  })),
);

const LazyStudentProfile360Card = lazy(() =>
  import("./cards/ParentCompanionAgentCards").then((m) => ({
    default: m.StudentProfile360Card,
  })),
);
const LazyCompanionOverviewCard = lazy(() =>
  import("./cards/ParentCompanionAgentCards").then((m) => ({
    default: m.CompanionOverviewCard,
  })),
);
const LazyBehaviorPraiseCard = lazy(() =>
  import("./cards/ParentCompanionAgentCards").then((m) => ({
    default: m.BehaviorPraiseCard,
  })),
);

const LazyTimetableConflictPreviewCard = lazy(() =>
  import("./cards/OpsAdminAgentCards").then((m) => ({
    default: m.TimetableConflictPreviewCard,
  })),
);
const LazyApprovalAndReminderListCard = lazy(() =>
  import("./cards/OpsAdminAgentCards").then((m) => ({
    default: m.ApprovalAndReminderListCard,
  })),
);
const LazyTimetableOverridesCard = lazy(() =>
  import("./cards/OpsAdminAgentCards").then((m) => ({
    default: m.TimetableOverridesCard,
  })),
);
const LazyRecycleBinManagerCard = lazy(() =>
  import("./cards/OpsAdminAgentCards").then((m) => ({
    default: m.RecycleBinManagerCard,
  })),
);

export const REGISTERED_UI_COMPONENTS = [
  "timetable_conflict_preview",
  "knowledge_graph_mini",
  "approval_and_reminder_list",
  "gradebook_distribution_chart",
  "practice_and_mistake_interactive",
  "assignment_grading_list",
  "student_profile_360",
  "question_analytics",
  "question_bank",
  "companion_overview",
  "behavior_praise",
  "timetable_overrides",
  "subject_tool",
  "lesson_plan_card",
  "textbook_courseware_search",
  "class_assignment_list",
  "class_mistakes_cluster",
  "student_learning_hub",
  "socratic_mistake_tutor",
  "recycle_bin_manager",
] as const;

export type RegisteredUIComponentName = (typeof REGISTERED_UI_COMPONENTS)[number];

// 13. subject_tool（学科互动教具 GenUI 卡片：卡片内按需懒加载只读预览，点击「在工作台打开」唤起宽居中交互工作台）
function SubjectToolGenUICard(props: AgentCardRendererProps) {
  const { card, cardId, title, summary, sources, actions, followUps, invokingActionId, onCardAction, onFollowUp } =
    props;
  const payload = asRecord(card.uiPayload);
  const rawToolId = strVal(payload, "toolId") || strVal(payload, "tool_id");
  const toolId = (rawToolId ? resolveCanonicalSubjectToolId(rawToolId) : "") as SubjectToolId;
  const resolvedTitle = strVal(payload, "title", title);
  const subject = strVal(payload, "subject") || undefined;
  const caption = strVal(payload, "caption") || summary || "";
  const guidingQuestion = strVal(payload, "guidingQuestion") || strVal(payload, "guiding_question");
  const initialState =
    payload.initialState && typeof payload.initialState === "object" && !Array.isArray(payload.initialState)
      ? (payload.initialState as Record<string, unknown>)
      : payload.initial_state && typeof payload.initial_state === "object" && !Array.isArray(payload.initial_state)
        ? (payload.initial_state as Record<string, unknown>)
        : undefined;

  const [workbenchOpen, setWorkbenchOpen] = useState(false);
  const [workbenchState, setWorkbenchState] = useState<Record<string, unknown> | undefined>(initialState);
  const workbenchMounted = useLazyOverlayMount(Boolean(toolId && workbenchOpen));

  return (
    <Paper
      stock="index-card"
      seed={`genui-st-${cardId}`}
      className="space-y-3 p-4"
      data-genui-component="subject_tool"
      data-subject-tool-card-id={toolId || "unknown"}
    >
      {caption ? <p className="text-sm leading-relaxed text-ink-soft">{caption}</p> : null}

      {toolId ? (
        <Suspense
          fallback={
            <div className="flex min-h-24 items-center justify-center gap-2 rounded-sm border border-dashed border-line-soft bg-paper-shade/40 p-4 text-xs text-ink-muted">
              <Loader2 className="size-4 animate-spin text-ink-you motion-reduce:animate-none" />
              <span>正在按需加载历史教具只读视图...</span>
            </div>
          }
        >
          <LazySubjectToolHost
            toolId={toolId}
            title={resolvedTitle}
            subject={subject}
            mode="readonly"
            initialState={initialState}
            onOpenInWorkbench={(wb) => {
              setWorkbenchState(
                wb.state && typeof wb.state === "object"
                  ? (wb.state as Record<string, unknown>)
                  : initialState,
              );
              setWorkbenchOpen(true);
            }}
          />
        </Suspense>
      ) : (
        <div className="rounded-sm border border-dashed border-line-soft bg-paper-shade/40 p-3 text-xs text-ink-muted">
          学科教具卡片缺少有效的 toolId 参数，无法加载对应视图。
        </div>
      )}

      {toolId && workbenchMounted ? (
        <Dialog open={workbenchOpen} onOpenChange={setWorkbenchOpen}>
          <DialogContent
            data-testid={`agent-subject-tool-workbench-${toolId}`}
            data-layout-mode="workspace"
            className="flex h-[90vh] max-h-[90vh] w-full max-w-[min(96vw,1320px)] flex-col gap-3 overflow-hidden p-5 sm:max-w-[min(96vw,1320px)]"
          >
            <DialogHeader className="shrink-0 space-y-1 pr-8 text-left">
              <DialogTitle className="font-hand text-xl font-bold text-ink">
                {resolvedTitle || "学科互动教具工作台"}
              </DialogTitle>
              <DialogDescription className="text-xs text-ink-muted">
                已同步当前教具状态，可在宽幅工作台自由交互推演与度量。
              </DialogDescription>
            </DialogHeader>
            <ScrollCueContainer
              direction="vertical"
              showScrollButtons={false}
              className="min-h-0 flex-1"
              viewportClassName="h-full pr-1 pb-2"
            >
              <Suspense
                fallback={
                  <div className="flex min-h-48 items-center justify-center gap-2 text-xs text-ink-muted">
                    <Loader2 className="size-4 animate-spin text-ink-you motion-reduce:animate-none" />
                    <span>正在打开宽工作台...</span>
                  </div>
                }
              >
                <LazySubjectToolHost
                  toolId={toolId}
                  title={resolvedTitle}
                  subject={subject}
                  mode="interactive"
                  showHeader={false}
                  initialState={workbenchState}
                />
              </Suspense>
            </ScrollCueContainer>
          </DialogContent>
        </Dialog>
      ) : null}

      {guidingQuestion ? (
        <Callout direction="left" tone="marker" arrow={false} seed={`callout-st-${cardId}`}>
          <span className="font-medium">探究思考：</span>
          {guidingQuestion}
        </Callout>
      ) : null}

      <CardActionsAndFollowUps
        card={card}
        cardId={cardId}
        actions={actions}
        followUps={followUps}
        invokingActionId={invokingActionId}
        onCardAction={onCardAction}
        onFollowUp={onFollowUp}
      />
      <CardSourcesFooter cardId={cardId} sources={sources} />
    </Paper>
  );
}

export const AGENT_CARD_REGISTRY: Record<RegisteredUIComponentName, ComponentType<AgentCardRendererProps>> = {
  timetable_conflict_preview: LazyTimetableConflictPreviewCard,
  knowledge_graph_mini: LazyKnowledgeGraphMiniCard,
  approval_and_reminder_list: LazyApprovalAndReminderListCard,
  gradebook_distribution_chart: LazyGradebookDistributionChartCard,
  practice_and_mistake_interactive: LazyPracticeAndMistakeInteractiveCard,
  assignment_grading_list: LazyAssignmentGradingListCard,
  student_profile_360: LazyStudentProfile360Card,
  question_analytics: LazyQuestionAnalyticsCard,
  question_bank: LazyQuestionBankCard,
  companion_overview: LazyCompanionOverviewCard,
  behavior_praise: LazyBehaviorPraiseCard,
  timetable_overrides: LazyTimetableOverridesCard,
  subject_tool: SubjectToolGenUICard,
  lesson_plan_card: LazyLessonPlanCard,
  textbook_courseware_search: LazyTextbookCoursewareSearchCard,
  class_assignment_list: LazyClassAssignmentListCard,
  class_mistakes_cluster: LazyClassMistakesClusterCard,
  student_learning_hub: LazyStudentLearningHubCard,
  socratic_mistake_tutor: LazySocraticMistakeTutorCard,
  recycle_bin_manager: LazyRecycleBinManagerCard,
};

export function resolveRegisteredCardComponent(
  uiComponent?: string | null,
): ComponentType<AgentCardRendererProps> | null {
  if (!uiComponent) return null;
  const key = uiComponent.trim() as RegisteredUIComponentName;
  return Object.prototype.hasOwnProperty.call(AGENT_CARD_REGISTRY, key)
    ? AGENT_CARD_REGISTRY[key]
    : null;
}
