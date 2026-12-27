import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { AppShell } from "../src/client/components/AppShell";
import { ParentWorkbenchShell } from "../src/client/components/parent/ParentWorkbenchShell";
import {
  deriveWeakKnowledgePointsTop3,
  StudentProgressPanel,
} from "../src/client/components/student/StudentProgressPanel";
import { QuestionBankPickerModal } from "../src/client/components/teacher/QuestionBankPickerModal";
import { I18nProvider } from "../src/client/i18n/context";
import { createDefaultAISettings } from "../src/client/lib/ai-settings";
import {
  ALL_FEATURE_FLAG_KEYS,
  DEFAULT_FEATURE_FLAGS_BY_ROLE,
  FEATURE_FLAG_METADATA,
  getFeatureFlags,
  resetFeatureFlagOverrides,
  resolveEffectiveFeatureRole,
  setFeatureFlagOverrides,
} from "../src/client/lib/featureFlags";
import { ThemeProvider } from "../src/client/theme/context";
import type {
  AuthUser,
  StudentKnowledgeMasterySummary,
  StudentProgressResponse,
  WorkspaceRole,
} from "../src/shared/types";

function readSource(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), "utf8");
}

const mockAISettings = createDefaultAISettings();

function makeAuthUser(role: WorkspaceRole, isAdmin = false): AuthUser {
  return {
    id: `user-${role}${isAdmin ? "-admin" : ""}`,
    schoolId: "school-1",
    role: isAdmin ? "admin" : role,
    email: `${role}@trieduos.test`,
    displayName: role === "teacher" ? "陈老师" : role === "student" ? "张宇涵" : "林妈妈",
    displayNameEn: role === "teacher" ? "Ms. Chen" : role === "student" ? "Yuhan Zhang" : "Ms. Lin",
    preferredLocale: "zh-CN",
    isDemo: false,
  };
}

function renderAppShell(role: WorkspaceRole): string {
  return renderToStaticMarkup(
    createElement(
      ThemeProvider,
      null,
      createElement(
        I18nProvider,
        null,
        createElement(AppShell, {
          authUser: makeAuthUser(role),
          role,
          onSwitchDemoRole: () => {},
          onSignOut: () => {},
          activeTab: "overview",
          onChangeTab: () => {},
          dashboard: null,
          providersData: null,
          aiSettings: mockAISettings,
          onOpenAIModal: () => {},
          onOpenChangePassword: () => {},
          children: createElement("div", null, "body"),
        }),
      ),
    ),
  );
}

const sampleStudentProgress: StudentProgressResponse = {
  overview: {
    totalAssignments: 13,
    completedAssignments: 12,
    gradedAssignments: 12,
    pendingAssignments: 1,
    overdueAssignments: 0,
    completionRate: 92,
    averageScorePercent: 86,
    overallMasteryPercent: 72,
  },
  subjectMastery: [
    {
      courseId: "c-math",
      subject: "数学",
      subjectEn: "Math",
      gradedCount: 4,
      averageScorePercent: 78,
      mistakesTotal: 3,
      mistakesMastered: 1,
      masteryPercent: 78,
    },
    {
      courseId: "c-phy",
      subject: "物理",
      subjectEn: "Physics",
      gradedCount: 3,
      averageScorePercent: 84,
      mistakesTotal: 2,
      mistakesMastered: 2,
      masteryPercent: 84,
    },
  ],
  scoreTrend: [
    {
      assignmentId: "a1",
      titleZh: "一次函数小测",
      titleEn: "Linear Functions Quiz",
      subject: "数学",
      score: 78,
      maxScore: 100,
      percent: 78,
      gradedAt: "2026-12-20T08:00:00Z",
    },
  ],
  mistakesSummary: {
    total: 5,
    unmastered: 2,
    reviewing: 0,
    mastered: 3,
    masteryRate: 60,
    practiceSessionsCompleted: 4,
  },
  attendance: {
    total: 20,
    present: 19,
    late: 1,
    absent: 0,
    excused: 0,
    attendanceRate: 95,
    recent: [],
  },
};

const sampleKnowledgeMastery: StudentKnowledgeMasterySummary = {
  totalNodes: 4,
  masteredCount: 1,
  developingCount: 1,
  weakCount: 2,
  averagePKnow: 0.63,
  nodes: [
    {
      nodeId: "kp-1",
      subjectCode: "math",
      subjectZh: "数学",
      subjectEn: "Math",
      nameZh: "二次函数顶点式",
      nameEn: "Quadratic Vertex Form",
      pKnow: 0.42,
      masteryBand: "weak",
      status: "in_progress",
      attempts: 5,
      correctCount: 2,
    },
    {
      nodeId: "kp-2",
      subjectCode: "physics",
      subjectZh: "物理",
      subjectEn: "Physics",
      nameZh: "欧姆定律综合电路",
      nameEn: "Ohm's Law Circuits",
      pKnow: 0.55,
      masteryBand: "weak",
      status: "in_progress",
      attempts: 4,
      correctCount: 2,
    },
    {
      nodeId: "kp-3",
      subjectCode: "english",
      subjectZh: "英语",
      subjectEn: "English",
      nameZh: "定语从句关系代词",
      nameEn: "Relative Pronouns",
      pKnow: 0.64,
      masteryBand: "developing",
      status: "in_progress",
      attempts: 6,
      correctCount: 4,
    },
    {
      nodeId: "kp-4",
      subjectCode: "math",
      subjectZh: "数学",
      subjectEn: "Math",
      nameZh: "勾股定理逆定理",
      nameEn: "Converse of Pythagorean Theorem",
      pKnow: 0.91,
      masteryBand: "mastered",
      status: "mastered",
      attempts: 8,
      correctCount: 7,
    },
  ],
  subjects: [],
};

afterEach(() => {
  resetFeatureFlagOverrides();
});

describe("Progressive Disclosure Feature Flags Registry", () => {
  it("registers all 11 flags with complete governance metadata (owner, reviewBy, cleanupPlan)", () => {
    expect(ALL_FEATURE_FLAG_KEYS).toHaveLength(11);
    for (const key of ALL_FEATURE_FLAG_KEYS) {
      const meta = FEATURE_FLAG_METADATA[key];
      expect(meta).toBeDefined();
      expect(meta.key).toBe(key);
      expect(meta.owner.trim().length).toBeGreaterThan(0);
      expect(meta.reviewBy).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(meta.cleanupPlan.trim().length).toBeGreaterThan(0);
    }
  });

  it("applies role-based K12 defaults cleanly across teacher, admin, student, and parent", () => {
    for (const role of ["teacher", "admin"] as const) {
      const flags = getFeatureFlags(role);
      expect(flags.showAgentTasksAudit).toBe(true);
      expect(flags.showTopbarAiSettings).toBe(true);
      expect(flags.showDevShortcuts).toBe(true);
      expect(flags.enableDrawerSocraticMirror).toBe(false);
      expect(flags.enableParentTextbooksNav).toBe(false);
      expect(flags.enableStemWorkbench).toBe(false);
      expect(flags.enableKnowledgeGraphDag).toBe(false);
      expect(flags.enableOerJsonImport).toBe(false);
      expect(flags.enableSchoolAutoSchedule).toBe(false);
      expect(flags.enableClassroomToolkit).toBe(false);
      expect(flags.enableInlineAdminOps).toBe(false);
    }

    for (const role of ["student", "parent"] as const) {
      const flags = getFeatureFlags(role);
      for (const key of ALL_FEATURE_FLAG_KEYS) {
        expect(flags[key]).toBe(false);
      }
    }

    expect(resolveEffectiveFeatureRole("teacher", "admin")).toBe("admin");
    expect(resolveEffectiveFeatureRole("teacher", "teacher")).toBe("teacher");
    expect(resolveEffectiveFeatureRole("student", "student")).toBe("student");
    expect(DEFAULT_FEATURE_FLAGS_BY_ROLE.student.showTopbarAiSettings).toBe(false);
  });

  it("supports runtime overrides and URL query overrides (?ff_<key>=1 and ?ff=key1,key2)", () => {
    const urlFlags = getFeatureFlags("student", {
      search: "?ff_enableStemWorkbench=1&ff=enableKnowledgeGraphDag",
    });
    expect(urlFlags.enableStemWorkbench).toBe(true);
    expect(urlFlags.enableKnowledgeGraphDag).toBe(true);
    expect(urlFlags.showTopbarAiSettings).toBe(false);

    setFeatureFlagOverrides({ enableOerJsonImport: true, showDevShortcuts: false });
    const overriddenTeacher = getFeatureFlags("teacher");
    expect(overriddenTeacher.enableOerJsonImport).toBe(true);
    expect(overriddenTeacher.showDevShortcuts).toBe(false);

    resetFeatureFlagOverrides();
    expect(getFeatureFlags("teacher").showDevShortcuts).toBe(true);
    expect(getFeatureFlags("teacher").enableOerJsonImport).toBe(false);
  });
});

describe("Progressive Disclosure UI Gating & Lazy Folding", () => {
  it("hides parent textbooks nav and student/parent Cmd+K / BYOK in AppShell by default, restoring on flag enable", () => {
    const parentDefault = renderAppShell("parent");
    expect(parentDefault).not.toContain('data-testid="command-center-trigger"');
    expect(parentDefault).not.toContain('data-testid="shortcut-help-trigger"');
    expect(parentDefault).not.toContain('data-testid="topbar-ai-settings-btn"');
    expect(parentDefault).not.toContain("教材与学情标准");

    const studentDefault = renderAppShell("student");
    expect(studentDefault).not.toContain('data-testid="command-center-trigger"');
    expect(studentDefault).not.toContain('data-testid="topbar-ai-settings-btn"');

    const teacherDefault = renderAppShell("teacher");
    expect(teacherDefault).toContain('data-testid="command-center-trigger"');
    expect(teacherDefault).toContain('data-testid="topbar-ai-settings-btn"');

    setFeatureFlagOverrides({
      enableParentTextbooksNav: true,
      showDevShortcuts: true,
      showTopbarAiSettings: true,
    });
    const parentEnabled = renderAppShell("parent");
    expect(parentEnabled).toContain('data-testid="command-center-trigger"');
    expect(parentEnabled).toContain('data-testid="topbar-ai-settings-btn"');
    expect(parentEnabled).toContain("教材与学情标准");
  });

  it("hides parent textbooks nav in ParentWorkbenchShell by default and restores it when enableParentTextbooksNav is true", () => {
    const renderShell = () =>
      renderToStaticMarkup(
        createElement(
          ThemeProvider,
          null,
          createElement(
            I18nProvider,
            null,
            createElement(ParentWorkbenchShell, {
              authUser: makeAuthUser("parent"),
              role: "parent",
              onSwitchDemoRole: () => {},
              onSignOut: () => {},
              activeTab: "overview",
              onChangeTab: () => {},
              dashboard: null,
              providersData: null,
              aiSettings: mockAISettings,
              onOpenAIModal: () => {},
              onOpenChangePassword: () => {},
              children: createElement("div", null, "parent-body"),
            }),
          ),
        ),
      );

    const defaultHtml = renderShell();
    expect(defaultHtml).not.toContain('data-testid="parent-desktop-nav-textbooks"');
    expect(defaultHtml).not.toContain('data-testid="command-center-trigger"');

    setFeatureFlagOverrides({
      enableParentTextbooksNav: true,
      showDevShortcuts: true,
    });
    const enabledHtml = renderShell();
    expect(enabledHtml).toContain('data-testid="parent-desktop-nav-textbooks"');
    expect(enabledHtml).toContain('data-testid="command-center-trigger"');

    const parentShellSrc = readSource("src/client/components/parent/ParentWorkbenchShell.tsx");
    expect(parentShellSrc).toContain("featureFlags.showTopbarAiSettings");
  });

  it("renders Top 3 weak knowledge points action list in StudentProgressPanel by default and gates Knowledge Graph DAG", () => {
    const top3 = deriveWeakKnowledgePointsTop3(sampleKnowledgeMastery, []);
    expect(top3).toHaveLength(3);
    expect(top3.map((item) => item.id)).toEqual(["kp-1", "kp-2", "kp-3"]);

    const renderProgress = () =>
      renderToStaticMarkup(
        createElement(
          ThemeProvider,
          null,
          createElement(
            I18nProvider,
            null,
            createElement(StudentProgressPanel, {
              initialProgress: sampleStudentProgress,
              knowledgeMastery: sampleKnowledgeMastery,
              onOpenMistakes: () => {},
              onStartTutor: () => {},
            }),
          ),
        ),
      );

    const defaultHtml = renderProgress();
    expect(defaultHtml).toContain('data-testid="student-weak-points-top3"');
    expect(defaultHtml).toContain("薄弱知识点 Top 3 行动清单");
    expect(defaultHtml).toContain("二次函数顶点式");
    expect(defaultHtml).toContain('data-testid="weak-point-practice-btn-1"');
    expect(defaultHtml).toContain('data-testid="weak-point-tutor-btn-1"');
    expect(defaultHtml).not.toContain('data-testid="student-progress-tab-knowledge"');

    setFeatureFlagOverrides({ enableKnowledgeGraphDag: true });
    const enabledHtml = renderProgress();
    expect(enabledHtml).toContain('data-testid="student-progress-tab-knowledge"');
  });

  it("gates manual OER JSON import behind enableOerJsonImport in QuestionBankPickerModal", () => {
    const pickerHtml = renderToStaticMarkup(
      createElement(
        I18nProvider,
        null,
        createElement(QuestionBankPickerModal, {
          open: true,
          locale: "zh-CN",
          defaultSubject: "数学",
          currentUserRole: "teacher",
          onClose: () => {},
          onImportQuestions: () => {},
        }),
      ),
    );
    expect(pickerHtml).not.toContain('data-testid="oer-json-import-toggle-btn"');
    expect(pickerHtml).not.toContain('data-testid="oer-json-import-form"');

    const pickerSrc = readSource("src/client/components/teacher/QuestionBankPickerModal.tsx");
    expect(pickerSrc).toContain("featureFlags.enableOerJsonImport");
    expect(pickerSrc).toContain('data-testid="oer-json-import-toggle-btn"');
    expect(pickerSrc).toContain('data-testid="oer-json-import-form"');
  });

  it("enforces singleton AIProviderModal in App.tsx and removes duplicate mounts from teacher panels", () => {
    const appSrc = readSource("src/client/App.tsx");
    const assignmentsSrc = readSource("src/client/components/teacher/AssignmentsGradingPanel.tsx");
    const lessonPrepSrc = readSource("src/client/components/teacher/LessonPrepStudio.tsx");

    expect(appSrc).toContain("<LazyAIProviderModal");
    expect(appSrc).toContain('onOpenAIModal={() => handleOpenAIModal("school")}');

    expect(assignmentsSrc).not.toContain("AIProviderModal");
    expect(assignmentsSrc).toContain("OPEN_AI_SETTINGS_EVENT");

    expect(lessonPrepSrc).not.toContain("AIProviderModal");
    expect(lessonPrepSrc).toContain("OPEN_AI_SETTINGS_EVENT");
  });

  it("enforces lazy loading and feature-flag gating for STEM workbench, ClassroomToolkit, AutoSchedule, GlobalAgentDrawer, and TeacherWorkspace admin ops", () => {
    const drawerSrc = readSource("src/client/components/agent/GlobalAgentDrawer.tsx");
    expect(drawerSrc).toContain("featureFlags.enableDrawerSocraticMirror");
    expect(drawerSrc).toContain("featureFlags.showAgentTasksAudit");

    const studentAssignmentsSrc = readSource(
      "src/client/components/student/StudentAssignmentsPanel.tsx",
    );
    expect(studentAssignmentsSrc).toContain("featureFlags.enableStemWorkbench");
    expect(studentAssignmentsSrc).toContain("LazyStemWorkbenchDrawer");

    const attendanceSrc = readSource(
      "src/client/components/teacher/AttendanceTimetablePanel.tsx",
    );
    expect(attendanceSrc).toContain("const LazyClassroomToolkitDrawer = lazy(");
    expect(attendanceSrc).not.toContain('from "./ClassroomToolkitDrawer"');
    expect(attendanceSrc).toContain("featureFlags.enableClassroomToolkit");
    expect(attendanceSrc).toContain("featureFlags.enableSchoolAutoSchedule");

    const teacherWorkspaceSrc = readSource("src/client/views/TeacherWorkspace.tsx");
    expect(teacherWorkspaceSrc).toContain("featureFlags.enableInlineAdminOps");
    expect(teacherWorkspaceSrc).toContain('data-testid="admin-ops-dropdown-trigger"');

    const parentWorkspaceSrc = readSource("src/client/views/ParentWorkspace.tsx");
    expect(parentWorkspaceSrc).toContain("featureFlags.enableParentTextbooksNav");

    const smokeSrc = readSource("e2e/trirole-smoke.mjs");
    expect(smokeSrc).not.toContain('tab: "textbooks"');
  });
});
