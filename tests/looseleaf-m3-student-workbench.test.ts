import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { StudentAssignmentDetail, WorkspaceDashboardResponse } from "../src/shared/types";
import { SandboxProvider } from "../src/client/context/SandboxContext";
import { InkProvider } from "../src/client/lib/ink/react";
import { StudentAssignmentsView } from "../src/client/features/student/StudentAssignmentsView";
import { StudentWorkbench } from "../src/client/features/workspaces/StudentWorkbench";

const STUDENT_DIR = path.resolve(__dirname, "../src/client/features/student");
const WORKBENCH_FILE = path.resolve(
  __dirname,
  "../src/client/features/workspaces/StudentWorkbench.tsx",
);

function buildMockStudentWorkspace(): WorkspaceDashboardResponse {
  return {
    role: "student",
    dataSource: "postgres",
    school: {
      id: "school-01",
      name: "三元示范中学",
      nameEn: "TriEdu Demo High School",
      code: "SYZX",
    },
    currentUser: {
      id: "student-01",
      displayName: "林知夏",
      displayNameEn: "Lin Zhixia",
      role: "student",
      classId: "class-9a",
      className: "九年级(1)班",
      classNameEn: "Grade 9 Class 1",
    },
    stats: {
      primaryCount: 3,
      secondaryCount: 6,
      tertiaryValue: "88%",
      quaternaryCount: 5,
    },
    classes: [],
    courses: [],
    assignments: [
      {
        id: "asg-hw-1",
        classId: "class-9a",
        className: "九年级(1)班",
        titleZh: "二次函数顶点式与图像变换专项训练",
        titleEn: "Quadratic Function Vertex Form",
        descriptionZh: "完成教材第 42 页 1-6 题，并写出完整配方法步骤。",
        dueAt: "2026-12-30T14:00:00Z",
        status: "published",
        maxScore: 100,
        assignmentType: "homework",
      },
    ],
    attendance: [],
    announcements: [
      {
        id: "ann-1",
        classId: "class-9a",
        titleZh: "本周五下午举行九年级数学期中复习交流会",
        bodyZh: "请同学们整理好错题活页本与笔记本，提前 5 分钟进入教室。",
        isPinned: true,
        publishedAt: "2026-12-26T08:00:00Z",
      },
    ],
    messages: [],
    materials: [],
  } as unknown as WorkspaceDashboardResponse;
}

function renderStudentTab(tab: string, isSandbox = false): string {
  const workspace = buildMockStudentWorkspace();
  return renderToStaticMarkup(
    React.createElement(
      InkProvider,
      { defs: true, textures: true },
      React.createElement(SandboxProvider, {
        isSandbox,
        onUpgradeToAuth: () => {},
        children: React.createElement(StudentWorkbench, {
          workspace,
          activeTab: tab,
          onSelectTab: () => {},
        }),
      }),
    ),
  );
}

describe("Milestone 3: Looseleaf Student Workbench", () => {
  it("contains zero forbidden styling patterns (fixed inset-0, bg-white, slate-*, transition-all) across all student files", () => {
    const studentFiles = fs
      .readdirSync(STUDENT_DIR)
      .filter((f) => f.endsWith(".ts") || f.endsWith(".tsx"))
      .map((f) => path.join(STUDENT_DIR, f));
    const allFiles = [...studentFiles, WORKBENCH_FILE];

    expect(allFiles.length).toBeGreaterThanOrEqual(8);

    for (const filePath of allFiles) {
      const content = fs.readFileSync(filePath, "utf8");
      const rel = path.relative(path.resolve(__dirname, ".."), filePath);
      expect(content, `${rel} must not use custom fixed inset-0 modal overlay`).not.toMatch(
        /\bfixed\s+inset-0\b/,
      );
      expect(content, `${rel} must not hardcode bg-white (use .pdf-page-surface for PDF canvas)`).not.toMatch(
        /\bbg-white\b/,
      );
      expect(content, `${rel} must not use slate-* Tailwind classes`).not.toMatch(
        /\b(?:bg|text|border|ring|from|to|via)-slate-\d+\b/,
      );
      expect(content, `${rel} must not use transition-all`).not.toMatch(/\btransition-all\b/);
    }

    const textbookSource = fs.readFileSync(
      path.join(STUDENT_DIR, "StudentTextbooksView.tsx"),
      "utf8",
    );
    expect(textbookSource).toContain("pdf-page-surface");
    expect(textbookSource).toContain("InlineReadingCompanionOverlay");
  });

  it("uses authentic Looseleaf UI components across the student workbench modules", () => {
    const studentSource = fs
      .readdirSync(STUDENT_DIR)
      .filter((f) => f.endsWith(".tsx"))
      .map((f) => fs.readFileSync(path.join(STUDENT_DIR, f), "utf8"))
      .join("\n");

    const requiredImports = [
      "@/components/ui/paper",
      "@/components/ui/index-card",
      "@/components/ui/sticky-note",
      "@/components/ui/flip-card",
      "@/components/ui/stamp",
      "@/components/ui/seal",
      "@/components/ui/tally",
      "@/components/ui/progress",
      "@/components/ui/chart",
      "@/components/ui/dialog",
      "@/components/ui/alert-dialog",
      "@/components/ui/sheet",
      "@/components/ui/popover",
      "@/components/ui/collapsible",
      "@/components/ui/tabs",
      "@/components/ui/table",
      "@/components/ui/bubble",
      "@/components/ui/message-scroller",
      "@/components/ui/prompt-input",
    ];

    for (const imp of requiredImports) {
      expect(studentSource, `Missing Looseleaf component import ${imp}`).toContain(imp);
    }
  });

  const tabs: Array<{ id: string; expectedText: string }> = [
    { id: "overview", expectedText: "林知夏" },
    { id: "assignments", expectedText: "二次函数顶点式与图像变换专项训练" },
    { id: "mistakes", expectedText: "活页错题本与科学间隔复习" },
    { id: "knowledge-graph", expectedText: "方格纸知识图谱与学习成长档案" },
    { id: "tutor", expectedText: "苏格拉底启发式 AI 助教" },
    { id: "textbooks", expectedText: "我的电子教材书架与批注阅读台" },
    { id: "schedule", expectedText: "五日方格纸周课表" },
  ];

  for (const { id, expectedText } of tabs) {
    it(`renders student tab "${id}" cleanly via SSR without throwing`, () => {
      const html = renderStudentTab(id);
      expect(html.length).toBeGreaterThan(200);
      expect(html).toContain(expectedText);
    });
  }

  it("preserves the inline contextual AI assistant contract on the student overview", () => {
    const html = renderStudentTab("overview");
    expect(html).toContain('data-inline-contextual-ai="true"');
  });

  it("enforces the exam anti-spoiler lock during an active timed quiz", () => {
    const activeQuiz: StudentAssignmentDetail = {
      id: "quiz-locked-1",
      classId: "class-9a",
      className: "九年级(1)班",
      classNameEn: "Grade 9 Class 1",
      courseId: "course-math",
      titleZh: "圆周角定理限时随堂测验",
      titleEn: "Circle Angles Timed Quiz",
      descriptionZh: "限时 30 分钟独立完成。",
      dueAt: "2026-12-30T15:00:00Z",
      status: "published",
      maxScore: 100,
      assignmentType: "quiz",
      timeLimitMinutes: 30,
      questions: [
        {
          id: "q1",
          prompt: "同弧所对的圆周角等于圆心角的多少？",
          points: 20,
          type: "single_choice",
          options: ["一半", "两倍", "相等", "互补"],
        },
      ],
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
      startedAt: new Date().toISOString(),
      isOverdue: false,
      createdAt: "2026-12-26T00:00:00Z",
    } as unknown as StudentAssignmentDetail;

    const html = renderToStaticMarkup(
      React.createElement(
        InkProvider,
        { defs: true, textures: true },
        React.createElement(SandboxProvider, {
          isSandbox: false,
          onUpgradeToAuth: () => {},
          children: React.createElement(StudentAssignmentsView, {
            assignments: [activeQuiz],
            initialAssignmentId: "quiz-locked-1",
          }),
        }),
      ),
    );

    expect(html).toContain('data-exam-lock="true"');
    expect(html).toContain("限时测验考场专注模式已开启");
    expect(html).not.toContain('data-inline-contextual-ai="true"');
  });

  it("renders cleanly in SANDBOX_READ_ONLY mode", () => {
    const html = renderStudentTab("overview", true);
    expect(html).toContain("林知夏");
  });
});
