import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  EXAM_IN_PROGRESS_AI_LOCKED_CODE,
  EXAM_LOCK_ERROR_MESSAGES,
  EXTENDED_API_ERROR_CODES,
  isExamInProgressAILockedError,
} from "../src/shared/error-codes";
import type { StudentAssignmentDetail } from "../src/shared/types";
import {
  INITIAL_EXAM_LOCK_STATE,
  type ExamLockState,
} from "../src/client/agent/GlobalAgentProvider";
import { I18nProvider } from "../src/client/i18n/context";
import { ConfirmProvider } from "../src/client/components/ui/ConfirmDialog";
import { StudentAssignmentsPanel } from "../src/client/components/student/StudentAssignmentsPanel";

function createTimedQuizAssignment(
  overrides: Partial<StudentAssignmentDetail> = {},
): StudentAssignmentDetail {
  return {
    id: "asg_timed_quiz_1",
    classId: "cls_1",
    className: "高一(1)班",
    classNameEn: "Grade 10 Class 1",
    courseId: "course_math_1",
    courseNameZh: "高中数学",
    courseNameEn: "High School Math",
    titleZh: "函数单调性限时测验",
    titleEn: "Function Monotonicity Timed Quiz",
    descriptionZh: "请在 30 分钟内独立完成本测验。",
    descriptionEn: "Complete this quiz independently within 30 minutes.",
    dueAt: "2099-12-31T23:59:59.000Z",
    status: "published",
    assignmentType: "quiz",
    maxScore: 100,
    attachmentKey: null,
    rubric: [],
    submissionStatus: "pending",
    submissionId: "sub_timed_1",
    submissionContent: "",
    submissionAttachmentKey: null,
    quizAnswers: [],
    flaggedQuestionIds: [],
    score: null,
    feedback: null,
    aiSuggestedScore: null,
    aiFeedback: null,
    submittedAt: null,
    gradedAt: null,
    isOverdue: false,
    timeLimitMinutes: 30,
    startedAt: new Date().toISOString(),
    questions: [
      {
        id: "q1",
        type: "multiple-choice",
        prompt: "若函数 f(x) = x^2 - 2x 在区间 [a, +∞) 单调递增，则 a 的最小值为？",
        options: ["A. 0", "B. 1", "C. 2", "D. -1"],
        points: 50,
      },
    ],
    ...overrides,
  };
}

describe("Wave 22 Track A: Exam Lock Error Code Contract", () => {
  it("registers EXAM_IN_PROGRESS_AI_LOCKED in shared error-codes.ts with bilingual messages", () => {
    expect(EXAM_IN_PROGRESS_AI_LOCKED_CODE).toBe("EXAM_IN_PROGRESS_AI_LOCKED");
    expect(EXTENDED_API_ERROR_CODES).toContain("EXAM_IN_PROGRESS_AI_LOCKED");
    expect(EXAM_LOCK_ERROR_MESSAGES["zh-CN"]).toContain("限时测验");
    expect(EXAM_LOCK_ERROR_MESSAGES.en.toLowerCase()).toContain("timed quiz");
    expect(isExamInProgressAILockedError("EXAM_IN_PROGRESS_AI_LOCKED")).toBe(true);
    expect(isExamInProgressAILockedError({ code: "EXAM_IN_PROGRESS_AI_LOCKED" })).toBe(true);
    expect(isExamInProgressAILockedError({ code: "FORBIDDEN" })).toBe(false);
    expect(isExamInProgressAILockedError(null)).toBe(false);
  });

  it("exports INITIAL_EXAM_LOCK_STATE with locked=false", () => {
    const state: ExamLockState = INITIAL_EXAM_LOCK_STATE;
    expect(state.locked).toBe(false);
  });
});

describe("Wave 22 Track A: StudentAssignmentsPanel Exam AI Lock UI", () => {
  it("hides top Ask AI Tutor and per-question Ask AI buttons while timed quiz is in progress", () => {
    const assignment = createTimedQuizAssignment({
      submissionStatus: "pending",
      startedAt: new Date().toISOString(),
    });

    const html = renderToStaticMarkup(
      createElement(
        I18nProvider,
        null,
        createElement(
          ConfirmProvider,
          null,
          createElement(StudentAssignmentsPanel, {
            currentUserId: "stu_1",
            assignments: [assignment],
            loading: false,
            onRefresh: vi.fn(async () => {}),
            onStartTutor: vi.fn(),
          }),
        ),
      ),
    );

    expect(html).toContain('data-testid="timed-quiz-ai-locked-banner"');
    expect(html).not.toContain('data-testid="assignment-ask-tutor-btn"');
    expect(html).not.toContain('data-testid="question-ask-ai-btn-q1"');
  });

  it("restores top Ask AI Tutor and per-question Ask AI buttons after timed quiz is submitted", () => {
    const submittedQuiz = createTimedQuizAssignment({
      submissionStatus: "submitted",
      startedAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
      submittedAt: new Date().toISOString(),
    });

    const html = renderToStaticMarkup(
      createElement(
        I18nProvider,
        null,
        createElement(
          ConfirmProvider,
          null,
          createElement(StudentAssignmentsPanel, {
            currentUserId: "stu_1",
            assignments: [submittedQuiz],
            loading: false,
            onRefresh: vi.fn(async () => {}),
            onStartTutor: vi.fn(),
          }),
        ),
      ),
    );

    expect(html).not.toContain('data-testid="timed-quiz-ai-locked-banner"');
    expect(html).toContain('data-testid="assignment-ask-tutor-btn"');
    expect(html).toContain('data-testid="question-ask-ai-btn-q1"');
  });
});

describe("Wave 22 Track A: GlobalAgentProvider & AppShell Exam Lock Wiring", () => {
  it("guards GlobalAgentProvider drawer opening, toggling, messaging, and auto-close on exam lock", () => {
    const providerSrc = readFileSync(
      resolve(__dirname, "../src/client/agent/GlobalAgentProvider.tsx"),
      "utf-8",
    );
    expect(providerSrc).toContain("examLockState: ExamLockState;");
    expect(providerSrc).toContain("setExamLockState: (state: ExamLockState) => void;");
    expect(providerSrc).toContain("if (examLockStateRef.current.locked)");
    expect(providerSrc).toContain("if (normalized.locked)");
    expect(providerSrc).toContain("isExamInProgressAILockedError(err)");
  });

  it("disables Cmd/Ctrl+J, shows exam-locked badge, and keeps detached global drawer unmounted in AppShell", () => {
    const shellSrc = readFileSync(
      resolve(__dirname, "../src/client/components/AppShell.tsx"),
      "utf-8",
    );
    const inlineBarSrc = readFileSync(
      resolve(__dirname, "../src/client/components/agent/InlineContextualAgentBar.tsx"),
      "utf-8",
    );
    expect(shellSrc).toContain("const isExamAILocked = Boolean(agentShell?.examLockState?.locked);");
    expect(shellSrc).toContain("if (examAILockedRef.current)");
    expect(shellSrc).toContain('data-testid="exam-ai-locked-badge"');
    expect(shellSrc).not.toContain("LazyGlobalAgentDrawer");
    expect(inlineBarSrc).toContain("const isExamAILocked = Boolean(agentShell?.examLockState?.locked);");
  });
});
