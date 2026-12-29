import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { StudentAssignmentDetail, TextbookSummary } from "@shared/types";
import {
  computeTextbookShelfProgress,
  type TextbookResumeState,
} from "../src/client/features/student/StudentTextbooksView";
import { inferTextbookMetadataFromFilename } from "../src/client/features/shared/CustomTextbookWizardDialog";

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

vi.mock("@/features/shared/workbench-primitives", async () => {
  const actual = await vi.importActual<typeof import("@/features/shared/workbench-primitives")>(
    "@/features/shared/workbench-primitives",
  );
  return {
    ...actual,
    useRoleSandboxWriteGuard: () => ({
      isSandbox: false,
      guardWrite: () => true,
    }),
  };
});

import { StudentAssignmentsView } from "../src/client/features/student/StudentAssignmentsView";

function makeAssignment(overrides: Partial<StudentAssignmentDetail> = {}): StudentAssignmentDetail {
  return {
    id: "asg-1",
    classId: "cls-1",
    className: "初三(1)班",
    courseId: "course-math",
    courseNameZh: "数学",
    titleZh: "二次函数综合练习",
    description: "完成第 1-5 题",
    type: "homework",
    maxScore: 100,
    dueDate: "2026-12-30T12:00:00.000Z",
    status: "published",
    isOverdue: false,
    submissionStatus: "pending",
    submissionId: null,
    score: null,
    feedback: null,
    importedMistakeCount: 0,
    ...overrides,
  } as StudentAssignmentDetail;
}

function makeBook(overrides: Partial<TextbookSummary> = {}): TextbookSummary {
  return {
    id: "tb-1",
    titleZh: "人教版八年级数学上册",
    stage: "middle",
    gradeLevel: 8,
    semester: "上册",
    subjectCode: "math",
    subjectNameZh: "数学",
    editionName: "人教版",
    publisher: "人民教育出版社",
    chapterCount: 5,
    ...overrides,
  } as TextbookSummary;
}

describe("全链路低摩擦学生学习流与反转式校本建书改造单元测试", () => {
  describe("1. 作业页 3 互斥状态标签、逾期置顶与自动收录错题提示", () => {
    it("仅渲染「待完成 / 已提交 / 已批改」3 个互斥标签，并在待完成中将逾期作业置顶高亮", () => {
      const normalPending = makeAssignment({
        id: "asg-normal",
        titleZh: "普通待完成作业",
        submissionStatus: "pending",
        isOverdue: false,
      });
      const overduePending = makeAssignment({
        id: "asg-overdue",
        titleZh: "已逾期紧急作业",
        submissionStatus: "pending",
        isOverdue: true,
      });
      const submittedItem = makeAssignment({
        id: "asg-submitted",
        titleZh: "已提交待批改作业",
        submissionStatus: "submitted",
      });
      const gradedItem = makeAssignment({
        id: "asg-graded",
        titleZh: "已批改发回作业",
        submissionStatus: "graded",
        score: 86,
        importedMistakeCount: 2,
      });

      const html = renderToStaticMarkup(
        createElement(StudentAssignmentsView, {
          assignments: [normalPending, overduePending, submittedItem, gradedItem],
          studentId: "stu-1",
          onRefreshHub: () => undefined,
        }),
      );

      // 仅保留 3 个互斥状态标签
      expect(html).toContain('data-testid="assignments-tab-pending"');
      expect(html).toContain('data-testid="assignments-tab-submitted"');
      expect(html).toContain('data-testid="assignments-tab-graded"');
      expect(html).not.toContain('data-testid="assignments-tab-all"');
      expect(html).not.toContain('data-testid="assignments-tab-overdue"');
      expect(html).not.toContain('data-testid="assignments-tab-returned"');

      // 待完成列表中逾期作业置顶于普通作业之前，且带有红标警示
      const overdueIdx = html.indexOf("已逾期紧急作业");
      const normalIdx = html.indexOf("普通待完成作业");
      expect(overdueIdx).toBeGreaterThan(-1);
      expect(normalIdx).toBeGreaterThan(-1);
      expect(overdueIdx).toBeLessThan(normalIdx);
      expect(html).toContain("已逾期");
    });

    it("已批改作业详情在 importedMistakeCount > 0 时展示自动收录提示卡片并保留手动兜底入口", () => {
      const graded = makeAssignment({
        id: "asg-graded-auto",
        titleZh: "勾股定理单元测验",
        submissionStatus: "graded",
        submissionId: "sub-graded-1",
        score: 76,
        importedMistakeCount: 3,
      });

      const html = renderToStaticMarkup(
        createElement(StudentAssignmentsView, {
          assignments: [graded],
          studentId: "stu-1",
          initialAssignmentId: "asg-graded-auto",
          onRefreshHub: () => undefined,
          onNavigateMistakes: () => undefined,
        }),
      );

      expect(html).toContain('data-testid="graded-auto-ingested-card"');
      expect(html).toContain("已自动收录 3 道失分题");
      expect(html).toContain("前往错题本复习");
      expect(html).toContain("手动补录");
    });
  });

  describe("2. 教材阅读真实进度计算与原位选区浮窗契约", () => {
    it("未读教材返回 started=false（尚未开始），绝不显示伪造 35% 进度或假 8 章", () => {
      const unread = computeTextbookShelfProgress(makeBook({ chapterCount: 0 }), undefined, undefined);
      expect(unread.started).toBe(false);
      expect(unread.percent).toBe(0);
      expect(unread.statusLabel).toBe("尚未开始");
      expect(unread.chapterLabel).toBe("章节目录待同步");
    });

    it("优先依据本地续读页码或服务端学习记录计算真实阅读百分比", () => {
      const resume: TextbookResumeState = {
        lastPage: 60,
        totalPages: 120,
        updatedAt: "2026-12-28T08:00:00.000Z",
      };
      const withLocal = computeTextbookShelfProgress(makeBook(), undefined, resume);
      expect(withLocal.started).toBe(true);
      expect(withLocal.percent).toBe(50);
      expect(withLocal.statusLabel).toContain("60");

      const withServer = computeTextbookShelfProgress(
        makeBook({ chapterCount: 10 }),
        {
          totalChapters: 10,
          masteredCount: 3,
          inProgressCount: 1,
          bookmarkedCount: 2,
          completionPercent: 40,
        },
        undefined,
      );
      expect(withServer.started).toBe(true);
      expect(withServer.percent).toBe(40);
    });

    it("StudentTextbooksView 源码不包含硬编码 Progress value={35} 或 chapterCount || 8，且提供选区 4 色一键高亮浮窗", () => {
      const source = fs.readFileSync(
        path.resolve(__dirname, "../src/client/features/student/StudentTextbooksView.tsx"),
        "utf-8",
      );
      expect(source).not.toContain("value={35}");
      expect(source).not.toContain("chapterCount || 8");
      expect(source).toContain('data-testid="textbook-selection-popover"');
      expect(source).toContain("data-testid={`selection-highlight-${opt.color}`}");
      expect(source).toContain("尚未开始");
    });
  });

  describe("3. 校本建书文件名智能解析与反转式 PDF-first 向导契约", () => {
    it("inferTextbookMetadataFromFilename 从真实 PDF 文件名准确推导学段、年级、册次、学科与版本", () => {
      const hsMath = inferTextbookMetadataFromFilename("人教A版高中数学必修一.pdf");
      expect(hsMath.stage).toBe("high");
      expect(hsMath.gradeLevel).toBe(10);
      expect(hsMath.semester).toBe("必修第一册");
      expect(hsMath.subjectCode).toBe("math");
      expect(hsMath.editionName).toBe("人教A版");
      expect(hsMath.titleZh).toBe("人教A版高中数学必修一");

      const middleEng = inferTextbookMetadataFromFilename("七年级上册英语校本讲义.pdf");
      expect(middleEng.stage).toBe("middle");
      expect(middleEng.gradeLevel).toBe(7);
      expect(middleEng.semester).toBe("上册");
      expect(middleEng.subjectCode).toBe("english");

      const elemChinese = inferTextbookMetadataFromFilename("部编版小学五年级下册语文.pdf");
      expect(elemChinese.stage).toBe("elementary");
      expect(elemChinese.gradeLevel).toBe(5);
      expect(elemChinese.semester).toBe("下册");
      expect(elemChinese.subjectCode).toBe("chinese");
      expect(elemChinese.editionName).toBe("部编版");
    });

    it("CustomTextbookWizardDialog 具备 PDF-first 拖拽区、后台异步 OCR 默认动作与轻量章节列表", () => {
      const source = fs.readFileSync(
        path.resolve(__dirname, "../src/client/features/shared/CustomTextbookWizardDialog.tsx"),
        "utf-8",
      );
      expect(source).toContain('data-testid="custom-tb-dropzone"');
      expect(source).toContain('data-testid="custom-tb-async-ocr-btn"');
      expect(source).toContain("提交后台异步 OCR 并关闭弹窗");
      expect(source).toContain('data-testid="custom-tb-chapter-list"');
      expect(source).not.toContain("fixed inset-0");
      expect(source).not.toContain("backdrop-blur");
    });
  });

  describe("4. 错题本低摩擦降噪与原位轻编辑契约", () => {
    it("StudentMistakesView 包含原位轻量草稿卡、顶部更多工具菜单、卡片底部 2 主按钮+溢出菜单与轻字段原位直编", () => {
      const source = fs.readFileSync(
        path.resolve(__dirname, "../src/client/features/student/StudentMistakesView.tsx"),
        "utf-8",
      );
      expect(source).toContain('data-testid="mistakes-more-tools-btn"');
      expect(source).toContain('data-testid="inline-mistake-draft-card"');
      expect(source).toContain("补充作答、正解与 AI 错因诊断");
      expect(source).not.toContain('data-testid="inline-draft-expand-btn"');
      expect(source).not.toContain("展开完整编辑");
      expect(source).toContain("mistake-card-more-btn-");
      expect(source).toContain("inline-kp-trigger-");
      expect(source).toContain("inline-error-reason-");
      expect(source).toContain("inline-difficulty-trigger-");
    });
  });
});
