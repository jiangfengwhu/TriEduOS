import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  cleanTextForOffice,
  exportLessonPlanToDocx,
  exportLessonPlanToPptx,
  sanitizeExportFilename,
  splitTextIntoSlideChunks,
  type LessonPlanExportSource,
} from "@/lib/lesson-plan-export";

const ROOT = resolve(__dirname, "..");

const SAMPLE_SOURCE: LessonPlanExportSource = {
  topic: "二次函数的图像与性质（第一课时）",
  subject: "数学",
  gradeLevel: 9,
  className: "初三（1）班",
  durationMinutes: 45,
  scheduledDate: "2026-09-14",
  pacingWeek: 3,
  pacingStatus: "ready",
  teacherName: "张老师",
  objectives: [
    "理解 **二次函数** $y = ax^2 + bx + c$ 的对称轴公式 $x = -\\frac{b}{2a}$",
    "掌握配方法求顶点坐标与最值",
  ],
  keyPoints: ["顶点式配方法", "对称轴与增减性"],
  difficultPoints: ["含参数区间的最值分类讨论"],
  teachingFlow: [
    {
      phase: "情境导入",
      durationMinutes: 5,
      activity: "通过投篮抛物线轨迹引出函数模型 $y = -\\frac{1}{4}x^2 + 2x + 1$。",
    },
    {
      phase: "新知探究",
      durationMinutes: 20,
      activity: "从 $y = ax^2$ 到 $y = a(x-h)^2 + k$，板书配方法核心步骤并强调符号变化。",
    },
    {
      phase: "课堂小结",
      durationMinutes: 8,
      activity: "学生口述顶点式公式，完成分层巩固小测。",
    },
  ],
  differentiatedExercises: [
    { level: "foundation", prompt: "画出 $y=(x-1)^2-2$ 的草图并标出顶点。", hint: "先找顶点 (1, -2)" },
    { level: "standard", prompt: "求 $y=2x^2-4x+1$ 在 $[0, 3]$ 上的最值。", hint: "比较对称轴与区间位置" },
    { level: "challenge", prompt: "探究抛物线与直线交点围成的三角形面积最值。", hint: "铅垂高法" },
  ],
  layeredPlan: {
    basic: { objectives: ["掌握标准顶点式"], teachingFlowNotes: "提供配方法填空脚手架卡片" },
    standard: { objectives: ["完成闭区间最值分析"], teachingFlowNotes: "强化数形结合草图演练" },
    challenge: { objectives: ["开放建模探究"], teachingFlowNotes: "引入压轴综合几何面积问题" },
  },
  notes: "重点关注学生在配方提公因式时的符号错误。",
};

describe("教研共享克隆、单元教学进度与 Word/PPT 一键导出", () => {
  describe("1. 纯文本与 LaTeX/Markdown 清理及分页工具", () => {
    it("剥离富文本标记、Markdown 语法并转换常见 LaTeX 符号为可读文本", () => {
      const raw =
        "<!-- triedu:rich-doc -->\n## 教学重点\n**配方法**：求 $\\frac{b}{2a}$ 与 $\\sqrt{x^2+1}$，注意 $a \\neq 0$ 且 $x \\leq 3$。";
      const cleaned = cleanTextForOffice(raw);
      expect(cleaned).not.toContain("triedu:rich-doc");
      expect(cleaned).not.toContain("**");
      expect(cleaned).not.toContain("##");
      expect(cleaned).toContain("(b)/(2a)");
      expect(cleaned).toContain("√(x^2+1)");
      expect(cleaned).toContain("≠");
      expect(cleaned).toContain("≤");
    });

    it("过长教学环节文本自动拆分为多页幻灯片块", () => {
      const longText = Array.from({ length: 12 }, (_, i) => `第${i + 1}步：${"详细讲解推导过程与例题分析。".repeat(3)}`).join("\n");
      const chunks = splitTextIntoSlideChunks(longText, 180);
      expect(chunks.length).toBeGreaterThan(2);
      for (const c of chunks) {
        expect(c.length).toBeLessThanOrEqual(200);
      }
    });

    it("导出文件名自动清理非法路径字符", () => {
      expect(sanitizeExportFilename("二次函数: 图像/性质*", "docx")).toBe("二次函数_ 图像_性质_.docx");
      expect(sanitizeExportFilename("", "pptx")).toBe("活页教案.pptx");
    });
  });

  describe("2. 按需懒加载生成标准 .docx 与 .pptx 文件", () => {
    it("src/client/lib/lesson-plan-export.ts 使用动态 import() 懒加载 docx 与 pptxgenjs", () => {
      const src = readFileSync(resolve(ROOT, "src/client/lib/lesson-plan-export.ts"), "utf8");
      expect(src).toContain('await import("docx")');
      expect(src).toContain('await import("pptxgenjs")');
      expect(src).not.toMatch(/^import\s+.*\s+from\s+["']docx["']/m);
      expect(src).not.toMatch(/^import\s+.*\s+from\s+["']pptxgenjs["']/m);
    });

    it("exportLessonPlanToDocx 生成合法的 .docx ZIP Blob", async () => {
      const blob = await exportLessonPlanToDocx(SAMPLE_SOURCE);
      expect(blob.size).toBeGreaterThan(2000);
      const bytes = new Uint8Array(await blob.arrayBuffer());
      // DOCX 是 OpenXML ZIP 包，文件头为 PK (0x50 0x4B)
      expect(bytes[0]).toBe(0x50);
      expect(bytes[1]).toBe(0x4b);
    });

    it("exportLessonPlanToPptx 生成合法的 .pptx ZIP Blob", async () => {
      const blob = await exportLessonPlanToPptx(SAMPLE_SOURCE);
      expect(blob.size).toBeGreaterThan(5000);
      const bytes = new Uint8Array(await blob.arrayBuffer());
      // PPTX 是 OpenXML ZIP 包，文件头为 PK (0x50 0x4B)
      expect(bytes[0]).toBe(0x50);
      expect(bytes[1]).toBe(0x4b);
    });
  });

  describe("3. 前端 Looseleaf 备课台集成与视觉红线检查", () => {
    it("TeacherLessonPrepView 与 TeacherLessonPacingPanel 完整挂载共享、进度表与导出入口", () => {
      const prepSrc = readFileSync(
        resolve(ROOT, "src/client/features/teacher/TeacherLessonPrepView.tsx"),
        "utf8",
      );
      const pacingSrc = readFileSync(
        resolve(ROOT, "src/client/features/teacher/TeacherLessonPacingPanel.tsx"),
        "utf8",
      );

      expect(prepSrc).toContain('data-testid="lesson-prep-subview-pacing"');
      expect(prepSrc).toContain('data-testid="lesson-library-scope-switcher"');
      expect(prepSrc).toContain('data-testid="lesson-scope-class-btn"');
      expect(prepSrc).toContain('data-testid="lesson-scope-school-btn"');
      expect(prepSrc).toContain('data-testid="lesson-prep-export-word-btn"');
      expect(prepSrc).toContain('data-testid="lesson-prep-export-ppt-btn"');
      expect(prepSrc).toContain('data-testid="lesson-textbook-open-pacing-btn"');
      expect(prepSrc).toContain("cloneLessonPlan");

      expect(pacingSrc).toContain('data-testid="lesson-pacing-panel"');
      expect(pacingSrc).toContain('data-testid="lesson-pacing-group-unit-btn"');
      expect(pacingSrc).toContain('data-testid="lesson-pacing-group-week-btn"');
      expect(pacingSrc).toContain("getLessonPlanPacing");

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
