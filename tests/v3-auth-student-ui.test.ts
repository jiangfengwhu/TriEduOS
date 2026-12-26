import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AuthScreen } from "../src/client/components/AuthScreen";
import { StudentOverviewPanel } from "../src/client/components/student/StudentOverviewPanel";
import { I18nProvider } from "../src/client/i18n/context";
import { createDefaultAISettings } from "../src/client/lib/ai-settings";
import { ThemeProvider } from "../src/client/theme/context";
import { StudentWorkspace } from "../src/client/views/StudentWorkspace";
import type {
  StudentHubResponse,
  WorkspaceDashboardResponse,
} from "../src/shared/types";

const mockDashboard: WorkspaceDashboardResponse = {
  role: "student",
  dataSource: "postgres",
  school: {
    id: "school-1",
    name: "实验中学",
    nameEn: "Experimental High School",
    code: "EXP-01",
  },
  currentUser: {
    id: "student-1",
    role: "student",
    displayName: "张宇涵",
    displayNameEn: "Yuhan Zhang",
    className: "高二(5)班",
    classNameEn: "Grade 11 Class 5",
  },
  stats: {
    primaryCount: 5,
    secondaryCount: 2,
    tertiaryValue: "90%",
    quaternaryCount: 1,
  },
  classes: [
    {
      id: "cls-1",
      stage: "high",
      gradeLevel: 11,
      className: "高二(5)班",
      classNameEn: "Grade 11 Class 5",
      subject: "数学",
      academicYear: "2026-2027",
      studentCount: 38,
    },
  ],
  courses: [],
  assignments: [],
  announcements: [],
  attendance: [],
  messages: [],
  materials: [],
  linkedChildren: [],
  parentLinkCodes: [],
};

const mockHub: StudentHubResponse = {
  enrolledClasses: mockDashboard.classes,
  assignments: [
    {
      id: "asg-1",
      courseId: "crs-math",
      courseNameZh: "高二数学",
      courseNameEn: "Grade 11 Math",
      titleZh: "微积分 II：定积分几何意义与面积挑战",
      titleEn: "Calculus II: Definite Integral & Area Challenge",
      descriptionZh: "",
      descriptionEn: "",
      dueAt: "2026-12-28T13:00:00Z",
      maxScore: 100,
      status: "published",
      submittedCount: 10,
      totalStudents: 38,
      classId: "cls-1",
      className: "高二(5)班",
      classNameEn: "Grade 11 Class 5",
      assignmentType: "homework",
      questions: [],
      rubric: [],
      submissionId: null,
      submissionContent: "",
      quizAnswers: [],
      submissionAttachmentKey: null,
      submissionStatus: "pending",
      score: null,
      feedback: null,
      aiSuggestedScore: null,
      aiFeedback: null,
      submittedAt: null,
      gradedAt: null,
      isOverdue: false,
    },
    {
      id: "asg-2",
      courseId: "crs-phys",
      courseNameZh: "高二物理",
      courseNameEn: "Grade 11 Physics",
      titleZh: "电磁感应综合练习",
      titleEn: "Electromagnetic Induction Lab",
      descriptionZh: "",
      descriptionEn: "",
      dueAt: "2026-12-26T13:00:00Z",
      maxScore: 100,
      status: "published",
      submittedCount: 35,
      totalStudents: 38,
      classId: "cls-1",
      className: "高二(5)班",
      classNameEn: "Grade 11 Class 5",
      assignmentType: "quiz",
      questions: [],
      rubric: [],
      submissionId: "sub-2",
      submissionContent: "done",
      quizAnswers: [],
      submissionAttachmentKey: null,
      submissionStatus: "graded",
      score: 92,
      feedback: null,
      aiSuggestedScore: null,
      aiFeedback: null,
      submittedAt: "2026-12-25T09:00:00Z",
      gradedAt: "2026-12-25T10:00:00Z",
      isOverdue: false,
    },
  ],
  materials: [],
  r2Materials: [],
  timetable: [],
  announcements: [],
  mistakesSummary: {
    total: 8,
    unmastered: 1,
    reviewing: 1,
    mastered: 6,
    dueCount: 3,
  },
  dailyActivity: {
    streakDays: 7,
    checkedInToday: true,
    activeDates: ["2026-12-25", "2026-12-24", "2026-12-23"],
    dailyGoal: {
      completed: 2,
      total: 4,
      completedAssignmentsToday: 1,
      reviewedMistakesToday: 1,
      dueAssignmentsToday: 1,
      returnedAssignments: 0,
      dueMistakesToday: 3,
    },
  },
};

describe("TriEduOS v3 UI Architecture: AuthScreen & StudentWorkspace", () => {
  it("renders all 3 layered role preview cards on AuthScreen while keeping role switcher hidden in login mode", () => {
    const html = renderToStaticMarkup(
      createElement(
        I18nProvider,
        null,
        createElement(
          ThemeProvider,
          null,
          createElement(AuthScreen, {
            onAuthenticated: () => {},
            initialMode: "login",
          }),
        ),
      ),
    );

    expect(html).toContain('data-testid="auth-carousel-slide-teacher"');
    expect(html).toContain('data-testid="auth-carousel-slide-student"');
    expect(html).toContain('data-testid="auth-carousel-slide-parent"');
    expect(html).toContain("欢迎回到 TriEduOS");
    expect(html).toContain("采用端到端加密认证");
    expect(html).not.toContain('data-testid="register-role-selector"');
  });

  it("renders StudentWorkspace XP badge, streak badge, and focus mode toggle cleanly", () => {
    const html = renderToStaticMarkup(
      createElement(
        ThemeProvider,
        null,
        createElement(
          I18nProvider,
          null,
          createElement(StudentWorkspace, {
            activeTab: "overview",
            dashboard: mockDashboard,
            aiSettings: createDefaultAISettings(),
            onRefresh: async () => {},
          }),
        ),
      ),
    );

    expect(html).toContain('data-testid="student-overview-header"');
    expect(html).toContain('data-testid="student-streak-badge"');
    expect(html).toContain('data-testid="student-xp-badge"');
    expect(html).toContain('data-testid="student-focus-mode-toggle"');
  });

  it("renders v3 StudentOverviewPanel Hero challenge card, 3-column Bento lab, and Socratic AI banner without internal jargon", () => {
    const html = renderToStaticMarkup(
      createElement(
        ThemeProvider,
        null,
        createElement(
          I18nProvider,
          null,
          createElement(StudentOverviewPanel, {
            dashboard: mockDashboard,
            hub: mockHub,
            loadingHub: false,
            onRefresh: async () => {},
            onOpenTab: () => {},
            onOpenDueMistakes: () => {},
            onOpenAssignment: () => {},
            onStartTutor: () => {},
          }),
        ),
      ),
    );

    expect(html).toContain('data-testid="student-hero-challenge"');
    expect(html).toContain('data-testid="student-bento-lab"');
    expect(html).toContain('data-testid="student-socratic-banner"');
    expect(html).toContain('data-testid="student-fsrs-due-banner"');
    expect(html).toContain("微积分 II：定积分几何意义与面积挑战");
    expect(html).toContain("智能错题复习");
    expect(html).toContain("我的课程与待交作业");
    expect(html).toContain("知识点掌握路径");
    expect(html).toContain("75%");
    expect(html).not.toContain("FSRS");
    expect(html).not.toContain("Cloudflare");
  });
});
