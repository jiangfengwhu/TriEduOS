import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type {
  LessonPlanPacingChapterItem,
  SchoolClassSummary,
  TextbookSummary,
} from "@shared/types";
import {
  computePacingMetrics,
  getLessonStatusStampText,
  getSchedulablePacingChapters,
  partitionReaderTextbooks,
  selectDefaultTextbookForClass,
} from "@/lib/lesson-prep-utils";

const ROOT = resolve(__dirname, "..");

function makeTextbook(partial: Partial<TextbookSummary> & { id: string; titleZh: string }): TextbookSummary {
  return {
    regionCode: "cn-national",
    regionNameZh: "全国通用",
    regionNameEn: "National",
    stage: "middle",
    schoolSystem: "6-3",
    gradeLevel: 9,
    semester: "上册",
    semesterEn: "Term 1",
    subjectCode: "general",
    subjectZh: "综合",
    subjectEn: "General",
    titleEn: partial.titleZh,
    editionName: "人教版",
    publisher: "人民教育出版社",
    revisionYear: 2024,
    curriculumStandardZh: "",
    curriculumStandardEn: "",
    chapterCount: 7,
    ...partial,
  };
}

function makePacingChapter(
  partial: Partial<LessonPlanPacingChapterItem> & { chapterId: string; titleZh: string },
): LessonPlanPacingChapterItem {
  return {
    parentId: null,
    nodeType: "unit",
    sortOrder: 1,
    code: "",
    titleEn: partial.titleZh,
    lessonPlanCount: 0,
    assignmentCount: 0,
    primaryPlanId: null,
    scheduledDate: null,
    pacingWeek: null,
    pacingStatus: "planned",
    lessonPlans: [],
    ...partial,
  };
}

function makeClass(
  partial: Partial<SchoolClassSummary> & { id: string; subject: string },
): Pick<SchoolClassSummary, "id" | "subject" | "gradeLevel"> {
  return {
    gradeLevel: 9,
    ...partial,
  };
}

describe("教师端活页备课 5 项体验缺陷回归测试", () => {
  describe("1. 教学进度表总章节分母与各状态统计（computePacingMetrics）", () => {
    it("多单元无子章节教材（如人教版化学九上 7 单元）准确统计分母为 7，而非错误统计为 1", () => {
      const chapters: LessonPlanPacingChapterItem[] = Array.from({ length: 7 }, (_, idx) =>
        makePacingChapter({
          chapterId: `chem-u${idx + 1}`,
          nodeType: "unit",
          parentId: null,
          sortOrder: idx + 1,
          code: `第${idx + 1}单元`,
          titleZh: `化学单元 ${idx + 1}`,
          lessonPlanCount: idx === 0 ? 1 : 0,
          pacingStatus: "planned",
        }),
      );

      // 模拟旧后端错误返回 plannedCount: 1 时，前端仍按 chapters 明细算出 0 / 7
      const metrics = computePacingMetrics({
        summary: {
          totalChapters: 7,
          plannedCount: 1,
          readyCount: 0,
          taughtCount: 0,
          totalLessonPlans: 1,
          totalAssignments: 0,
        },
        chapters,
      });

      expect(getSchedulablePacingChapters(chapters)).toHaveLength(7);
      expect(metrics).toEqual({
        totalChapters: 7,
        taughtCount: 0,
        readyCount: 0,
        plannedCount: 7,
      });
    });

    it("包含子章节的父级 unit 仅作为分组容器，不重复计入可排期总课时", () => {
      const chapters: LessonPlanPacingChapterItem[] = [
        makePacingChapter({ chapterId: "u1", nodeType: "unit", parentId: null, titleZh: "第一单元" }),
        makePacingChapter({
          chapterId: "s1",
          nodeType: "section",
          parentId: "u1",
          titleZh: "1.1 课题一",
          pacingStatus: "taught",
        }),
        makePacingChapter({
          chapterId: "s2",
          nodeType: "section",
          parentId: "u1",
          titleZh: "1.2 课题二",
          pacingStatus: "ready",
        }),
        makePacingChapter({
          chapterId: "u2",
          nodeType: "unit",
          parentId: null,
          titleZh: "第二单元（无子章节独立课时）",
          pacingStatus: "planned",
        }),
      ];

      const metrics = computePacingMetrics({
        summary: {
          totalChapters: 3,
          plannedCount: 1,
          readyCount: 1,
          taughtCount: 1,
          totalLessonPlans: 2,
          totalAssignments: 1,
        },
        chapters,
      });

      expect(metrics).toEqual({
        totalChapters: 3,
        taughtCount: 1,
        readyCount: 1,
        plannedCount: 1,
      });
    });

    it("后端 assignment_repo.go 仅跳过存在子章节的父级 unit 节点", () => {
      const repoSrc = readFileSync(
        resolve(ROOT, "server/internal/repository/assignment_repo.go"),
        "utf8",
      );
      expect(repoSrc).toContain("hasChildren := make(map[string]bool)");
      expect(repoSrc).toContain('if ch.NodeType == "unit" && hasChildren[ch.ChapterID]');
      expect(repoSrc).not.toContain('if ch.NodeType == "unit" && ch.LessonPlanCount == 0');
    });
  });

  describe("2. 按当前班级学科智能默认选中教材（selectDefaultTextbookForClass）", () => {
    const chem9 = makeTextbook({
      id: "tb-chem-9",
      titleZh: "人教版化学九年级上册",
      subjectCode: "chemistry",
      subjectZh: "化学",
      gradeLevel: 9,
    });
    const math8 = makeTextbook({
      id: "tb-math-8",
      titleZh: "人教版数学八年级上册",
      subjectCode: "math",
      subjectZh: "数学",
      gradeLevel: 8,
    });
    const math9 = makeTextbook({
      id: "tb-math-9",
      titleZh: "人教版数学九年级上册",
      subjectCode: "math",
      subjectZh: "数学",
      gradeLevel: 9,
    });
    const art9 = makeTextbook({
      id: "tb-art-9",
      titleZh: "人教版美术九年级上册",
      subjectCode: "art",
      subjectZh: "美术",
      gradeLevel: 9,
    });

    it("「18班 · 数学」优先匹配同年级已绑定《人教版数学九年级上册》，而非列表第一本化学教材", () => {
      const picked = selectDefaultTextbookForClass({
        activeClass: makeClass({ id: "class-18", subject: "数学", gradeLevel: 9 }),
        availableTextbooks: [chem9, math8, math9, art9],
        boundTextbookIds: new Set(["tb-chem-9", "tb-math-8", "tb-math-9"]),
      });
      expect(picked?.id).toBe("tb-math-9");
    });

    it("支持英文 subjectCode（如 chemistry / physics）与中文学科互认", () => {
      const picked = selectDefaultTextbookForClass({
        activeClass: makeClass({ id: "class-chem", subject: "chemistry", gradeLevel: 9 }),
        availableTextbooks: [math9, chem9],
        boundTextbookIds: new Set(["tb-math-9", "tb-chem-9"]),
      });
      expect(picked?.id).toBe("tb-chem-9");
    });

    it("无学科匹配时回退至第一本已绑定教材，而非跨到未绑定目录教材", () => {
      const picked = selectDefaultTextbookForClass({
        activeClass: makeClass({ id: "class-geo", subject: "地理", gradeLevel: 9 }),
        availableTextbooks: [art9, chem9, math9],
        boundTextbookIds: new Set(["tb-chem-9", "tb-math-9"]),
      });
      expect(picked?.id).toBe("tb-chem-9");
    });
  });

  describe("3. 同屏教材阅读器折叠全校 126 本教材按钮墙（partitionReaderTextbooks）", () => {
    it("126 本教材中默认仅展示当前班级已绑定教材，其余全部收纳至折叠区", () => {
      const all126 = Array.from({ length: 126 }, (_, idx) =>
        makeTextbook({
          id: `tb-${idx + 1}`,
          titleZh: `全校教材第 ${idx + 1} 本`,
        }),
      );
      const boundIds = new Set(["tb-2", "tb-5", "tb-9"]);

      const { primaryTextbooks, otherTextbooks } = partitionReaderTextbooks({
        availableTextbooks: all126,
        boundTextbookIds: boundIds,
        activeTextbookId: "tb-5",
      });

      expect(primaryTextbooks.map((tb) => tb.id)).toEqual(["tb-2", "tb-5", "tb-9"]);
      expect(otherTextbooks).toHaveLength(123);
    });

    it("若当前已选中了折叠区中的未绑定教材，自动将其置顶纳入默认可见列表", () => {
      const all20 = Array.from({ length: 20 }, (_, idx) =>
        makeTextbook({ id: `tb-${idx + 1}`, titleZh: `教材 ${idx + 1}` }),
      );
      const { primaryTextbooks, otherTextbooks } = partitionReaderTextbooks({
        availableTextbooks: all20,
        boundTextbookIds: new Set(["tb-1", "tb-2"]),
        activeTextbookId: "tb-15",
      });

      expect(primaryTextbooks[0]?.id).toBe("tb-15");
      expect(primaryTextbooks.map((tb) => tb.id)).toEqual(["tb-15", "tb-1", "tb-2"]);
      expect(otherTextbooks).toHaveLength(17);
    });
  });

  describe("4. 教案保存状态印章本地化（getLessonStatusStampText）", () => {
    it("简体中文模式显示「已保存 / 草稿」，英文模式保留「SAVED / DRAFT」", () => {
      expect(getLessonStatusStampText(true, "zh-CN")).toBe("已保存");
      expect(getLessonStatusStampText(false, "zh-CN")).toBe("草稿");
      expect(getLessonStatusStampText(true, "en")).toBe("SAVED");
      expect(getLessonStatusStampText(false, "en")).toBe("DRAFT");
      expect(getLessonStatusStampText(true, "en-US")).toBe("SAVED");
      expect(getLessonStatusStampText(true, undefined)).toBe("已保存");
    });
  });

  describe("5. 源码结构防回归与斜杠指令 Esc 关闭/焦点恢复检查", () => {
    it("LessonInlineEditor 在任意焦点及空筛选时支持 Escape 关闭斜杠面板并恢复焦点", () => {
      const editorSrc = readFileSync(
        resolve(ROOT, "src/client/features/teacher/LessonInlineEditor.tsx"),
        "utf8",
      );
      expect(editorSrc).toContain("closeSlashMenuAndRestoreFocus");
      expect(editorSrc).toContain('document.addEventListener("keydown", handleGlobalKeyDown, true)');
      expect(editorSrc).toContain('if (e.key === "Escape")');
      expect(editorSrc).toContain("el.focus({ preventScroll: true })");
      // 确保 Escape 处理位于 totalSlashItems === 0 拦截之前
      const escIdx = editorSrc.indexOf('if (e.key === "Escape") {\n            e.preventDefault();\n            e.stopPropagation();\n            closeSlashMenuAndRestoreFocus();');
      const zeroIdx = editorSrc.indexOf("if (totalSlashItems === 0) return;");
      expect(escIdx).toBeGreaterThan(-1);
      expect(zeroIdx).toBeGreaterThan(escIdx);
    });

    it("TeacherLessonPrepView 与 TeacherLessonPacingPanel 满足布局防溢出、同屏折叠与视觉红线", () => {
      const prepSrc = readFileSync(
        resolve(ROOT, "src/client/features/teacher/TeacherLessonPrepView.tsx"),
        "utf8",
      );
      const pacingSrc = readFileSync(
        resolve(ROOT, "src/client/features/teacher/TeacherLessonPacingPanel.tsx"),
        "utf8",
      );

      // Bug 1：关联教材参考改用裁切 ScrollCueContainer，不再使用无裁切 ScrollArea
      expect(prepSrc).toContain('data-testid="lesson-textbook-ref-list"');
      expect(prepSrc).not.toContain("<ScrollArea");

      // Bug 2：同屏教材阅读器接入折叠切换按钮
      expect(prepSrc).toContain('data-testid="lesson-textbook-toggle-all-btn"');
      expect(prepSrc).toContain("partitionReaderTextbooks");

      // Bug 3：进度表使用 computePacingMetrics
      expect(pacingSrc).toContain("computePacingMetrics");
      expect(pacingSrc).toContain('data-testid="lesson-pacing-stat-taught"');

      // Bug 4：按班级学科默认选书
      expect(prepSrc).toContain("selectDefaultTextbookForClass");
      expect(pacingSrc).toContain("selectDefaultTextbookForClass");

      // Bug 5：课题名称独占整行 + 中文印章本地化
      expect(prepSrc).toContain('libraryOpen ? "sm:col-span-12" : "sm:col-span-12 2xl:col-span-6"');
      expect(prepSrc).toContain("getLessonStatusStampText(Boolean(activePlanId), locale)");
      expect(prepSrc).not.toContain('text={activePlanId ? "SAVED" : "DRAFT"}');

      // Looseleaf 视觉红线
      for (const src of [prepSrc, pacingSrc]) {
        expect(src).not.toContain("fixed inset-0");
        expect(src).not.toContain("transition-all");
        expect(src).not.toContain("backdrop-blur");
        expect(src).not.toMatch(/\bslate-\d+/);
      }
    });
  });
});
