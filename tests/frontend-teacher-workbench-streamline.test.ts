import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  getCurrentAcademicYear,
  inferClassMetaFromName,
} from "@/features/teacher/TeacherClassesView";

function readTeacherFile(filename: string): string {
  return readFileSync(
    resolve(process.cwd(), "src/client/features/teacher", filename),
    "utf8",
  );
}

describe("教师工作台入口去重与高频交互瘦身回归套件", () => {
  describe("1. 班级名称智能推断（inferClassMetaFromName & getCurrentAcademicYear）", () => {
    it("按 9 月新学年切换规则计算默认学年", () => {
      expect(getCurrentAcademicYear(new Date(2026, 8, 1))).toBe("2026-2027");
      expect(getCurrentAcademicYear(new Date(2026, 10, 15))).toBe("2026-2027");
      expect(getCurrentAcademicYear(new Date(2026, 2, 10))).toBe("2025-2026");
      expect(getCurrentAcademicYear(new Date(2026, 7, 31))).toBe("2025-2026");
    });

    it("从中文班级名称自动推断学段与年级（高一/高三/初二/九年级/三年级/数字）", () => {
      const fixedNow = new Date(2026, 8, 1);
      expect(inferClassMetaFromName("高一(3)班", fixedNow)).toEqual({
        stage: "high",
        gradeLevel: 10,
        academicYear: "2026-2027",
      });
      expect(inferClassMetaFromName("高三理科实验班", fixedNow)).toEqual({
        stage: "high",
        gradeLevel: 12,
        academicYear: "2026-2027",
      });
      expect(inferClassMetaFromName("初二（5）班", fixedNow)).toEqual({
        stage: "middle",
        gradeLevel: 8,
        academicYear: "2026-2027",
      });
      expect(inferClassMetaFromName("九年级一班", fixedNow)).toEqual({
        stage: "middle",
        gradeLevel: 9,
        academicYear: "2026-2027",
      });
      expect(inferClassMetaFromName("三年级二班", fixedNow)).toEqual({
        stage: "elementary",
        gradeLevel: 3,
        academicYear: "2026-2027",
      });
      expect(inferClassMetaFromName("7年级2班", fixedNow)).toEqual({
        stage: "middle",
        gradeLevel: 7,
        academicYear: "2026-2027",
      });
      expect(inferClassMetaFromName("数学兴趣小组", fixedNow)).toEqual({
        academicYear: "2026-2027",
      });
    });
  });

  describe("2. TeacherAssignmentsView 入口收口、统一抽屉与原位退回重做", () => {
    const src = [
      readTeacherFile("TeacherAssignmentsView.tsx"),
      readTeacherFile("TeacherRedPenGradingPanel.tsx"),
      readTeacherFile("TeacherAssignmentEditorDrawer.tsx"),
      readTeacherFile("teacherAssignmentHelpers.ts"),
    ].join("\n");

    it("顶部收口为「新建作业」+「更多」菜单，移除顶部平铺四入口与独立克隆弹窗", () => {
      expect(src).toContain('data-testid="open-assignment-create-drawer-btn"');
      expect(src).toContain('data-testid="assignments-more-menu-btn"');
      expect(src).toContain('data-testid="assignments-recycle-bin-btn"');
      expect(src).toContain('data-testid="open-class-mistakes-worksheet-btn"');
      expect(src).not.toContain('data-testid="open-assignment-exam-slot-btn"');
      expect(src).not.toContain('data-testid="open-assignment-bank-slot-btn"');
      expect(src).not.toContain('data-testid="open-assignment-reuse-dialog-btn"');
      expect(src).not.toContain('data-testid="assignment-clone-reuse-dialog"');
    });

    it("统一新建抽屉提供 4 种来源插槽（含复用/克隆），移除裸露工程字段附件键输入框", () => {
      expect(src).toContain('type AssignmentDrawerSlot = "none" | "bank" | "exam" | "reuse"');
      expect(src).toContain('data-testid="assignment-slot-tab-none"');
      expect(src).toContain('data-testid="assignment-slot-tab-bank"');
      expect(src).toContain('data-testid="assignment-slot-tab-exam"');
      expect(src).toContain('data-testid="assignment-slot-tab-reuse"');
      expect(src).toContain('data-testid="assignment-slot-reuse-panel"');
      expect(src).not.toContain('id="asg-attachment-key"');
      expect(src).not.toContain("附件键（选填）");
    });

    it("作业卡片瘦身且批改顶栏去重收纳，退回重做改为原位 Popover", () => {
      expect(src).toContain("data-testid={`assignment-card-more-btn-${asg.id}`}");
      expect(src).not.toContain('data-testid="grading-collect-bank-btn"');
      expect(src).toContain('data-testid="grading-more-tools-btn"');
      expect(src).toContain('data-testid="grading-return-revision-trigger"');
      expect(src).toContain('data-testid="grading-return-revision-popover"');
      expect(src).toContain("RETURN_REVISION_QUICK_CHIPS");
    });
  });

  describe("3. TeacherLessonPrepView 顶栏收口与 PDF 上传单入口去重", () => {
    const src = readTeacherFile("TeacherLessonPrepView.tsx");

    it("顶栏收口低频操作至更多菜单并移除顶栏上传校本 PDF 入口", () => {
      expect(src).toContain('data-testid="lesson-prep-more-menu-btn"');
      expect(src).toContain('data-testid="lesson-prep-print-btn"');
      expect(src).toContain('data-testid="lesson-prep-recycle-bin-btn"');
      expect(src).not.toContain('data-testid="lesson-prep-upload-textbook-btn"');
    });

    it("教材抽屉内仅在非空时渲染工具条上传按钮，避免空态双按钮并存", () => {
      expect(src).toContain("{availableTextbooks.length > 0 ? (");
      expect(src).toContain('data-testid="lesson-textbook-upload-btn"');
    });
  });

  describe("4. TeacherClassesView 统一凭证中心、行内密码重置与原位建班表单", () => {
    const src = readTeacherFile("TeacherClassesView.tsx");

    it("合并 3 处零散凭证入口为单一凭证中心面板，且无跳转回环", () => {
      expect(src).toContain('data-testid="teacher-credentials-center-btn"');
      expect(src).toContain('data-testid="class-credentials-center-panel"');
      expect(src).toContain('data-testid="credentials-tab-invite"');
      expect(src).toContain('data-testid="credentials-tab-cards"');
      expect(src).toContain('data-testid="credentials-tab-parent-links"');
      expect(src).not.toContain('data-testid="batch-parent-links-dialog"');
      expect(src).not.toContain('data-testid="open-cards-from-parent-links-btn"');
      expect(src).toContain('id="triedu-student-account-cards-print-sheet"');
    });

    it("使用行内 Popover 重置密码与原位 Paper 表单创建/编辑班级", () => {
      expect(src).toContain('data-testid="student-password-reset-popover"');
      expect(src).not.toContain('data-testid="student-password-reset-dialog"');
      expect(src).toContain('data-testid="class-form-inline-panel"');
      expect(src).toContain("inferClassMetaFromName");
      // 仅保留少量高风险/复杂表单弹窗，不再为建班与重置密码弹全屏模态框
      const dialogMatches = src.match(/<Dialog\b/g) ?? [];
      expect(dialogMatches.length).toBeLessThanOrEqual(2);
    });
  });

  describe("5. TeacherAttendanceTimetableView 零跨 Tab 泄漏与零冗余排课抽屉", () => {
    const src = readTeacherFile("TeacherAttendanceTimetableView.tsx");

    it("删除冗余 slotSheetOpen 抽屉与独立排课按钮，导入课表按钮归属课表子页", () => {
      expect(src).not.toContain("slotSheetOpen");
      expect(src).not.toContain('data-testid="timetable-open-sheet-btn"');
      expect(src).toContain('data-testid="timetable-open-import-btn"');
      const tabsStart = src.indexOf("<Tabs");
      const importBtnIdx = src.indexOf('data-testid="timetable-open-import-btn"');
      expect(tabsStart).toBeGreaterThan(-1);
      expect(importBtnIdx).toBeGreaterThan(tabsStart);
    });
  });

  describe("6. TeacherMessagesView 零跨 Tab 泄漏与原位撰写消息卡片", () => {
    const src = readTeacherFile("TeacherMessagesView.tsx");

    it("公告与群发工具栏归属公告子页，双弹窗合并为原位可折叠撰写卡片", () => {
      expect(src).toContain('data-testid="messages-inline-compose-card"');
      expect(src).toContain('data-testid="messages-open-compose-btn"');
      expect(src).toContain('data-testid="messages-compose-mode-announcement"');
      expect(src).toContain('data-testid="messages-compose-mode-batch"');
      expect(src).toContain('data-testid="messages-recycle-bin-btn"');
      expect(src).not.toContain("<Dialog");
      const tabsStart = src.indexOf("<Tabs");
      const composeBtnIdx = src.indexOf('data-testid="messages-open-compose-btn"');
      expect(tabsStart).toBeGreaterThan(-1);
      expect(composeBtnIdx).toBeGreaterThan(tabsStart);
    });
  });

  describe("7. Looseleaf 视觉红线检查", () => {
    const files = [
      "TeacherAssignmentsView.tsx",
      "TeacherLessonPrepView.tsx",
      "TeacherClassesView.tsx",
      "TeacherAttendanceTimetableView.tsx",
      "TeacherMessagesView.tsx",
    ];

    it("5 个教师工作台改造文件均不引入禁止的样式标记", () => {
      for (const file of files) {
        const src = readTeacherFile(file);
        expect(src, file).not.toContain("fixed inset-0");
        expect(src, file).not.toContain("transition-all");
        expect(src, file).not.toContain("backdrop-blur");
        expect(src, file).not.toMatch(/\bslate-\d+/);
      }
    });
  });
});
