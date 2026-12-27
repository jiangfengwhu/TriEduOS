import { lazy, type ComponentType } from "react";
import type { AgentResultCard } from "../../../shared/types";
import type { SpecializedCardProps } from "./cards/TimetableConflictPreviewCard";

export interface AgentUIComponentEntry {
  key: string;
  component: ComponentType<SpecializedCardProps>;
  validate: (card: AgentResultCard) => boolean;
}

const LazyTimetableConflictPreviewCard = lazy(
  () => import("./cards/TimetableConflictPreviewCard"),
);
const LazyKnowledgeGraphMiniCard = lazy(() => import("./cards/KnowledgeGraphMiniCard"));
const LazyApprovalAndReminderCard = lazy(() => import("./cards/ApprovalAndReminderCard"));
const LazyGradebookDistributionCard = lazy(() => import("./cards/GradebookDistributionCard"));
const LazyPracticeAndMistakeCard = lazy(() => import("./cards/PracticeAndMistakeCard"));
const LazyAssignmentGradingCard = lazy(() => import("./cards/AssignmentGradingCard"));
const LazySocraticTutorEntryCard = lazy(() => import("./cards/SocraticTutorEntryCard"));
const LazyStudentProfile360Card = lazy(() => import("./cards/StudentProfile360Card"));
const LazyQuestionAnalyticsCard = lazy(() => import("./cards/QuestionAnalyticsCard"));
const LazyQuestionBankCard = lazy(() => import("./cards/QuestionBankCard"));
const LazyCompanionOverviewCard = lazy(() => import("./cards/CompanionOverviewCard"));
const LazyBehaviorPraiseCard = lazy(() => import("./cards/BehaviorPraiseCard"));
const LazyTimetableOverridesCard = lazy(() => import("./cards/TimetableOverridesCard"));

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

const timetableEntry: AgentUIComponentEntry = {
  key: "timetable_conflict_preview",
  component: LazyTimetableConflictPreviewCard,
  validate: (card) => {
    if (!isPlainObject(card.uiPayload)) return false;
    return (
      Array.isArray(card.uiPayload.days) ||
      typeof card.uiPayload.conflictCount === "number"
    );
  },
};

const knowledgeGraphEntry: AgentUIComponentEntry = {
  key: "knowledge_graph_mini",
  component: LazyKnowledgeGraphMiniCard,
  validate: (card) => {
    if (!isPlainObject(card.uiPayload)) return false;
    return Array.isArray(card.uiPayload.nodes);
  },
};

const approvalAndReminderEntry: AgentUIComponentEntry = {
  key: "approval_and_reminder_list",
  component: LazyApprovalAndReminderCard,
  validate: (card) => {
    if (!isPlainObject(card.uiPayload)) return false;
    return (
      Array.isArray(card.uiPayload.leaves) ||
      Array.isArray(card.uiPayload.announcements)
    );
  },
};

const gradebookDistributionEntry: AgentUIComponentEntry = {
  key: "gradebook_distribution_chart",
  component: LazyGradebookDistributionCard,
  validate: (card) => {
    if (!isPlainObject(card.uiPayload)) return false;
    return Array.isArray(card.uiPayload.bands) && card.uiPayload.bands.length > 0;
  },
};

const practiceAndMistakeEntry: AgentUIComponentEntry = {
  key: "practice_and_mistake_interactive",
  component: LazyPracticeAndMistakeCard,
  validate: (card) => {
    if (
      isPlainObject(card.uiPayload) &&
      (Array.isArray(card.uiPayload.questions) || Array.isArray(card.uiPayload.mistakes))
    ) {
      return true;
    }
    return Boolean(card.title || card.summary || Array.isArray(card.items));
  },
};

const assignmentGradingEntry: AgentUIComponentEntry = {
  key: "assignment_grading_list",
  component: LazyAssignmentGradingCard,
  validate: (card) => {
    if (!isPlainObject(card.uiPayload)) return false;
    return Array.isArray(card.uiPayload.submissions);
  },
};

const socraticTutorEntry: AgentUIComponentEntry = {
  key: "socratic_tutor",
  component: LazySocraticTutorEntryCard,
  validate: (card) => Boolean(card.title || card.summary),
};

const studentProfile360Entry: AgentUIComponentEntry = {
  key: "student_profile_360",
  component: LazyStudentProfile360Card,
  validate: (card) => {
    if (!isPlainObject(card.uiPayload)) return false;
    return (
      typeof card.uiPayload.studentId === "string" &&
      card.uiPayload.studentId.trim().length > 0 &&
      (Array.isArray(card.uiPayload.recentScores) ||
        Array.isArray(card.uiPayload.weakNodes) ||
        isPlainObject(card.uiPayload.attendance))
    );
  },
};

const questionAnalyticsEntry: AgentUIComponentEntry = {
  key: "question_analytics",
  component: LazyQuestionAnalyticsCard,
  validate: (card) => {
    if (!isPlainObject(card.uiPayload)) return false;
    return Array.isArray(card.uiPayload.questions);
  },
};

const questionBankEntry: AgentUIComponentEntry = {
  key: "question_bank",
  component: LazyQuestionBankCard,
  validate: (card) => {
    if (!isPlainObject(card.uiPayload)) return false;
    return Array.isArray(card.uiPayload.questions);
  },
};

const companionOverviewEntry: AgentUIComponentEntry = {
  key: "companion_overview",
  component: LazyCompanionOverviewCard,
  validate: (card) => {
    if (!isPlainObject(card.uiPayload)) return false;
    return (
      typeof card.uiPayload.studentId === "string" &&
      card.uiPayload.studentId.trim().length > 0 &&
      (Array.isArray(card.uiPayload.todayTimetable) ||
        Array.isArray(card.uiPayload.actionableAssignments) ||
        Array.isArray(card.uiPayload.weakKnowledgePoints))
    );
  },
};

const behaviorPraiseEntry: AgentUIComponentEntry = {
  key: "behavior_praise",
  component: LazyBehaviorPraiseCard,
  validate: (card) => {
    if (!isPlainObject(card.uiPayload)) return false;
    return Array.isArray(card.uiPayload.logs);
  },
};

const timetableOverridesEntry: AgentUIComponentEntry = {
  key: "timetable_overrides",
  component: LazyTimetableOverridesCard,
  validate: (card) => {
    if (!isPlainObject(card.uiPayload)) return false;
    return Array.isArray(card.uiPayload.overrides);
  },
};

const REGISTRY_MAP: Record<string, AgentUIComponentEntry> = {
  // Generative uiComponent keys
  timetable_conflict_preview: timetableEntry,
  knowledge_graph_mini: knowledgeGraphEntry,
  approval_and_reminder_list: approvalAndReminderEntry,
  gradebook_distribution_chart: gradebookDistributionEntry,
  practice_and_mistake_interactive: practiceAndMistakeEntry,
  assignment_grading_list: assignmentGradingEntry,
  student_profile_360: studentProfile360Entry,
  question_analytics: questionAnalyticsEntry,
  question_bank: questionBankEntry,
  companion_overview: companionOverviewEntry,
  behavior_praise: behaviorPraiseEntry,
  timetable_overrides: timetableOverridesEntry,

  // Backward-compatible cardType aliases
  timetable: timetableEntry,
  knowledge_graph: knowledgeGraphEntry,
  leaves_and_announcements: approvalAndReminderEntry,
  gradebook_analytics: gradebookDistributionEntry,
  weak_point_practice: practiceAndMistakeEntry,
  mistake_review: practiceAndMistakeEntry,
  mistake_created: practiceAndMistakeEntry,
  submission_list: assignmentGradingEntry,
  socratic_tutor: socraticTutorEntry,
  child_companion_overview: companionOverviewEntry,
  child_behavior_praise: behaviorPraiseEntry,
  child_timetable_overrides: timetableOverridesEntry,
};

/**
 * Resolves the lookup key for a ResultCard following priority:
 * `card.uiComponent` -> `card.cardType` -> `card.type`.
 */
export function getCardRegistryKey(card: AgentResultCard): string | null {
  const raw =
    (typeof card.uiComponent === "string" && card.uiComponent.trim()) ||
    (typeof card.cardType === "string" && card.cardType.trim()) ||
    (typeof card.type === "string" && card.type.trim()) ||
    "";
  return raw || null;
}

/**
 * Resolves a registered generative UI component entry if the card matches a known
 * key and passes its lightweight runtime payload validator. Returns `null` when
 * the card should gracefully fall back to the generic ResultCard renderer.
 */
export function resolveAgentUIComponent(card: AgentResultCard): AgentUIComponentEntry | null {
  const key = getCardRegistryKey(card);
  if (!key) return null;
  const entry = REGISTRY_MAP[key];
  if (!entry) return null;
  try {
    if (!entry.validate(card)) {
      return null;
    }
    return entry;
  } catch {
    return null;
  }
}

export function listRegisteredAgentUIComponentKeys(): string[] {
  return Object.keys(REGISTRY_MAP);
}
