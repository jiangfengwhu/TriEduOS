import { lazy, Suspense, type ComponentType } from "react";
import { Loader2 } from "lucide-react";
import { Callout } from "@/components/ui/callout";
import { Paper } from "@/components/ui/paper";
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

// 13. subject_tool（历史学科教具 GenUI 卡片只读兼容视图，按需懒加载且不再拉起全局工作台弹窗）
function SubjectToolGenUICard(props: AgentCardRendererProps) {
  const { card, cardId, title, summary, sources, actions, followUps, invokingActionId, onCardAction, onFollowUp } =
    props;
  const payload = asRecord(card.uiPayload);
  const toolId = (strVal(payload, "toolId") || strVal(payload, "tool_id")) as SubjectToolId;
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
          />
        </Suspense>
      ) : (
        <div className="rounded-sm border border-dashed border-line-soft bg-paper-shade/40 p-3 text-xs text-ink-muted">
          学科教具卡片缺少有效的 toolId 参数，无法加载对应只读视图。
        </div>
      )}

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
