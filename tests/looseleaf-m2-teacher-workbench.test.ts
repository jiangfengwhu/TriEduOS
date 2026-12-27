import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { WorkspaceDashboardResponse } from "../src/shared/types";
import { SandboxProvider } from "../src/client/context/SandboxContext";
import { InkProvider } from "../src/client/lib/ink/react";
import { TeacherWorkbench } from "../src/client/features/workspaces/TeacherWorkbench";

const TEACHER_DIR = path.resolve(__dirname, "../src/client/features/teacher");
const WORKBENCH_FILE = path.resolve(
  __dirname,
  "../src/client/features/workspaces/TeacherWorkbench.tsx",
);

function buildMockTeacherWorkspace(): WorkspaceDashboardResponse {
  return {
    school: {
      id: "school-01",
      name: "实验中学",
      code: "SYZX",
    },
    currentUser: {
      id: "teacher-01",
      displayName: "林清雅",
      name: "林清雅",
      email: "linqingya@school.edu.cn",
      role: "teacher",
      isAdmin: true,
      schoolId: "school-01",
      schoolName: "实验中学",
    },
    unreadMessages: 3,
    defaultClassId: "class-9a",
    classes: [
      {
        id: "class-9a",
        className: "九年级(1)班",
        gradeLevel: 9,
        subject: "数学",
        academicYear: "2026-2027",
        studentCount: 42,
        status: "active",
      },
      {
        id: "class-9b",
        className: "九年级(2)班",
        gradeLevel: 9,
        subject: "数学",
        academicYear: "2026-2027",
        studentCount: 40,
        status: "active",
      },
    ],
    assignments: [
      {
        id: "asg-1",
        classId: "class-9a",
        className: "九年级(1)班",
        titleZh: "二次函数顶点式与图像变换专项训练",
        titleEn: "Quadratic Function Vertex Form",
        descriptionZh: "完成教材第 42 页 1-8 题，并附上配方法完整推导步骤。",
        subject: "数学",
        dueAt: "2026-12-30T14:00:00Z",
        status: "published",
        maxScore: 100,
        submittedCount: 38,
        gradedCount: 24,
        studentCount: 42,
      },
      {
        id: "asg-2",
        classId: "class-9a",
        className: "九年级(1)班",
        titleZh: "圆周角定理与垂径定理综合测验",
        titleEn: "Circle Angles Quiz",
        descriptionZh: "限时 45 分钟，重点考察辅助线构造。",
        subject: "数学",
        dueAt: "2026-12-28T10:00:00Z",
        status: "published",
        maxScore: 100,
        submittedCount: 42,
        gradedCount: 42,
        studentCount: 42,
      },
    ],
    announcements: [
      {
        id: "ann-1",
        classId: "class-9a",
        className: "九年级(1)班",
        titleZh: "本周五下午举行九年级数学期中复习家长开放课",
        bodyZh: "请各位家长提前 10 分钟到阶梯教室签到，携带学生错题本。",
        isPinned: true,
        publishedAt: "2026-12-26T08:00:00Z",
      },
    ],
  } as unknown as WorkspaceDashboardResponse;
}

function renderTeacherTab(tab: string, isSandbox = false): string {
  const workspace = buildMockTeacherWorkspace();
  return renderToStaticMarkup(
    React.createElement(
      InkProvider,
      { defs: true, textures: true },
      React.createElement(SandboxProvider, {
        isSandbox,
        onUpgradeToAuth: () => {},
        children: React.createElement(TeacherWorkbench, {
          workspace,
          activeTab: tab,
          onSelectTab: () => {},
        }),
      }),
    ),
  );
}

describe("Milestone 2: Looseleaf Teacher Workbench", () => {
  it("contains zero forbidden styling patterns (fixed inset-0, bg-white, slate-*, transition-all) across all teacher feature files", () => {
    const teacherFiles = fs
      .readdirSync(TEACHER_DIR)
      .filter((f) => f.endsWith(".ts") || f.endsWith(".tsx"))
      .map((f) => path.join(TEACHER_DIR, f));
    const allFiles = [...teacherFiles, WORKBENCH_FILE];

    expect(allFiles.length).toBeGreaterThanOrEqual(10);

    for (const filePath of allFiles) {
      const content = fs.readFileSync(filePath, "utf8");
      const rel = path.relative(path.resolve(__dirname, ".."), filePath);
      expect(content, `${rel} must not use custom fixed inset-0 modal overlay`).not.toMatch(
        /\bfixed\s+inset-0\b/,
      );
      expect(content, `${rel} must not hardcode bg-white`).not.toMatch(/\bbg-white\b/);
      expect(content, `${rel} must not use slate-* Tailwind classes`).not.toMatch(
        /\b(?:bg|text|border|ring|from|to|via)-slate-\d+\b/,
      );
      expect(content, `${rel} must not use transition-all`).not.toMatch(/\btransition-all\b/);
    }
  });

  it("uses authentic Looseleaf UI components across the teacher workbench modules", () => {
    const teacherFiles = fs
      .readdirSync(TEACHER_DIR)
      .filter((f) => f.endsWith(".tsx"))
      .map((f) => fs.readFileSync(path.join(TEACHER_DIR, f), "utf8"))
      .join("\n");

    const requiredImports = [
      "@/components/ui/paper",
      "@/components/ui/index-card",
      "@/components/ui/notebook",
      "@/components/ui/sticky-note",
      "@/components/ui/stamp",
      "@/components/ui/seal",
      "@/components/ui/tally",
      "@/components/ui/folder",
      "@/components/ui/flip-card",
      "@/components/ui/resizable",
      "@/components/ui/chart",
      "@/components/ui/dialog",
      "@/components/ui/alert-dialog",
      "@/components/ui/sheet",
      "@/components/ui/table",
      "@/components/ui/bubble",
      "@/components/ui/message-scroller",
      "@/components/ui/prompt-input",
    ];

    for (const imp of requiredImports) {
      expect(teacherFiles, `Missing Looseleaf component import ${imp}`).toContain(imp);
    }
  });

  const tabs: Array<{ id: string; expectedText: string }> = [
    { id: "overview", expectedText: "林清雅" },
    { id: "classes", expectedText: "九年级(1)班" },
    { id: "lesson-prep", expectedText: "教案" },
    { id: "assignments", expectedText: "二次函数顶点式与图像变换专项训练" },
    { id: "gradebook", expectedText: "成绩" },
    { id: "timetable", expectedText: "课表" },
    { id: "toolkit", expectedText: "一键分组" },
    { id: "messages", expectedText: "家校" },
    { id: "system", expectedText: "AI" },
  ];

  for (const { id, expectedText } of tabs) {
    it(`renders teacher tab "${id}" cleanly via SSR without throwing`, () => {
      const html = renderTeacherTab(id);
      expect(html.length).toBeGreaterThan(200);
      expect(html).toContain(expectedText);
    });
  }

  it("preserves the inline contextual AI assistant contract on the teacher overview", () => {
    const html = renderTeacherTab("overview");
    expect(html).toContain('data-inline-contextual-ai="true"');
  });

  it("renders cleanly in SANDBOX_READ_ONLY mode", () => {
    const html = renderTeacherTab("overview", true);
    expect(html).toContain("林清雅");
  });
});
