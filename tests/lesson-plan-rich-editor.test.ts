import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  applyLessonAIPreviewToMarkdown,
  LessonPlanRichEditor,
} from "../src/client/components/teacher/LessonPlanRichEditor";
import { I18nProvider } from "../src/client/i18n/context";
import { ApiError } from "../src/client/lib/api";
import {
  buildLessonAIEditorMessages,
  classifyLessonAIError,
  filterSlashAICommands,
  LESSON_SELECTION_AI_ACTIONS,
  LESSON_SLASH_AI_COMMANDS,
} from "../src/client/lib/lesson-plan-ai";
import {
  editorHtmlToMarkdown,
  extractStructuredFieldsFromMarkdown,
  hasRichDocMarker,
  LESSON_RICH_DOC_MARKER,
  lessonPlanToMarkdown,
  markdownToEditorHtml,
  stripRichDocMarker,
  withRichDocMarker,
} from "../src/client/lib/lesson-plan-document";
import { resolveManualChunk } from "../vite.config";

function renderWithI18n(node: ReturnType<typeof createElement>): string {
  return renderToStaticMarkup(createElement(I18nProvider, null, node));
}

describe("Lesson Plan Rich Text Editor & In-Place AI Editing", () => {
  describe("Markdown <-> TipTap HTML bidirectional serialization & legacy compatibility", () => {
    it("round-trips headings, inline styles, lists, task checklists, blockquotes, tables, and hr", () => {
      const sourceMd = [
        "# 勾股定理的探索与证明",
        "",
        "## 一、教学目标",
        "",
        "- [ ] 理解**勾股定理**的几何意义与*面积法*证明",
        "- [x] 掌握<u>直角三角形</u>三边关系并排除~~死记硬背~~",
        "",
        "## 二、重难点提示",
        "",
        "> 重点：通过赵爽弦图建立数形结合思想",
        "",
        "### 教学流程表",
        "",
        "| 环节 | 时长 | 核心活动 |",
        "| --- | --- | --- |",
        "| 情境导入 | 5 分钟 | 展示毕达哥拉斯地砖图案 |",
        "| 合作探究 | 15 分钟 | 拼接直角三角形验证面积关系 |",
        "",
        "1. 完成基础题第 1 题",
        "2. 小组汇报解题思路",
        "",
        "---",
        "",
        "- 课后反思：关注学困生作图步骤",
      ].join("\n");

      const html = markdownToEditorHtml(sourceMd);
      expect(html).toContain("<h1>勾股定理的探索与证明</h1>");
      expect(html).toContain("<h2>一、教学目标</h2>");
      expect(html).toContain("<h3>教学流程表</h3>");
      expect(html).toContain("<strong>勾股定理</strong>");
      expect(html).toContain("<em>面积法</em>");
      expect(html).toContain("<u>直角三角形</u>");
      expect(html).toContain("<s>死记硬背</s>");
      expect(html).toContain('<ul data-type="taskList">');
      expect(html).toContain('data-checked="false"');
      expect(html).toContain('data-checked="true"');
      expect(html).toContain("<blockquote><p>重点：通过赵爽弦图建立数形结合思想</p></blockquote>");
      expect(html).toContain("<table><tbody>");
      expect(html).toContain("<hr />");

      const roundTripped = editorHtmlToMarkdown(html);
      expect(roundTripped).toContain("# 勾股定理的探索与证明");
      expect(roundTripped).toContain("## 一、教学目标");
      expect(roundTripped).toContain("### 教学流程表");
      expect(roundTripped).toContain("- [ ] 理解**勾股定理**的几何意义与*面积法*证明");
      expect(roundTripped).toContain("- [x] 掌握<u>直角三角形</u>三边关系并排除~~死记硬背~~");
      expect(roundTripped).toContain("> 重点：通过赵爽弦图建立数形结合思想");
      expect(roundTripped).toContain("| 环节 | 时长 | 核心活动 |");
      expect(roundTripped).toContain("| 情境导入 | 5 分钟 | 展示毕达哥拉斯地砖图案 |");
      expect(roundTripped).toContain("1. 完成基础题第 1 题");
      expect(roundTripped).toContain("---");
      expect(roundTripped).toContain("- 课后反思：关注学困生作图步骤");
    });

    it("escapes unsafe HTML/XSS payloads while preserving safe underline tags", () => {
      const malicious = '普通内容 <script>alert(1)</script> <img src=x onerror=alert(2)> <u>重点词</u>';
      const html = markdownToEditorHtml(malicious);
      expect(html).not.toContain("<script>");
      expect(html).not.toContain("<img");
      expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
      expect(html).toContain("<u>重点词</u>");
    });

    it("seamlessly converts legacy structured lesson plans and plain-text notes without losing content", () => {
      const legacyStructured = lessonPlanToMarkdown({
        topic: "一次函数的图像与性质",
        objectives: ["会画一次函数图像", "理解斜率 k 对增减性的影响"],
        keyPoints: ["k 与 b 的几何意义"],
        difficultPoints: ["结合实际问题确定自变量取值范围"],
        teachingFlow: [
          { phase: "情境导入", durationMinutes: 5, activity: "观察出租车计费图像" },
          { phase: "探究新知", durationMinutes: 20, activity: "动手列表描点连线" },
        ],
        exercises: [
          { level: "foundation", prompt: "画出 y=2x+1 的图像", hint: "取两点 (0,1) 与 (1,3)" },
        ],
        layeredPlan: {
          basic: { objectives: ["能正确描点"], teachingFlowNotes: "提供坐标纸模板" },
        },
        notes: "上节课部分同学坐标系象限易混淆，本节需强化。",
      });

      expect(legacyStructured).toContain("# 一次函数的图像与性质");
      expect(legacyStructured).toContain("## 一、教学目标");
      expect(legacyStructured).toContain("- [ ] 会画一次函数图像");
      expect(legacyStructured).toContain("## 四、教学流程");
      expect(legacyStructured).toContain("### 1. 情境导入（5 分钟）");
      expect(legacyStructured).toContain("观察出租车计费图像");
      expect(legacyStructured).toContain("## 七、教学反思与备注");
      expect(legacyStructured).toContain("上节课部分同学坐标系象限易混淆，本节需强化。");

      // 纯旧版备注/Markdown（无结构化字段）应原样保留，不强行包裹空标题
      const legacyPlainOnly = lessonPlanToMarkdown({
        topic: "古诗赏析",
        objectives: [],
        keyPoints: [],
        difficultPoints: [],
        teachingFlow: [],
        exercises: [],
        notes: "第一课时：朗读背诵与意象赏析\n重点体悟诗人借景抒情手法。",
      });
      expect(legacyPlainOnly).toBe("第一课时：朗读背诵与意象赏析\n重点体悟诗人借景抒情手法。");

      // 带富文本标记的已保存文档直接还原，不重复拼接
      const persisted = withRichDocMarker("# 自定义富文本教案\n\n- [x] 已完成导入");
      expect(hasRichDocMarker(persisted)).toBe(true);
      expect(persisted.startsWith(LESSON_RICH_DOC_MARKER)).toBe(true);
      expect(stripRichDocMarker(persisted)).toBe("# 自定义富文本教案\n\n- [x] 已完成导入");
      expect(
        lessonPlanToMarkdown({
          topic: "忽略重复标题",
          objectives: ["旧目标"],
          keyPoints: [],
          difficultPoints: [],
          teachingFlow: [],
          exercises: [],
          notes: persisted,
        }),
      ).toBe("# 自定义富文本教案\n\n- [x] 已完成导入");
    });

    it("extracts structured fields from edited rich Markdown while preserving fallbacks", () => {
      const editedMd = [
        "# 浮力与阿基米德原理",
        "",
        "## 一、教学目标",
        "- [ ] 能用称重法测量浮力大小",
        "- [x] 推导并应用阿基米德原理公式",
        "",
        "## 二、教学重点",
        "- 浮力产生的原因与阿基米德原理实验",
        "",
        "## 四、教学流程",
        "### 1. 实验引入（6 分钟）",
        "演示乒乓球沉浮实验，激发认知冲突。",
        "### 2. 分组探究（18 分钟）",
        "使用溢水杯与弹簧测力计收集数据。",
      ].join("\n");

      const extracted = extractStructuredFieldsFromMarkdown(editedMd, {
        objectives: ["旧目标"],
        keyPoints: ["旧重点"],
        difficultPoints: ["原有难点保留"],
        teachingFlow: [],
      });

      expect(extracted.objectives).toEqual([
        "能用称重法测量浮力大小",
        "推导并应用阿基米德原理公式",
      ]);
      expect(extracted.keyPoints).toEqual(["浮力产生的原因与阿基米德原理实验"]);
      // 未在富文本中重写「教学难点」时，安全回退保留原有结构化字段
      expect(extracted.difficultPoints).toEqual(["原有难点保留"]);
      expect(extracted.teachingFlow).toEqual([
        { phase: "实验引入", durationMinutes: 6, activity: "演示乒乓球沉浮实验，激发认知冲突。" },
        { phase: "分组探究", durationMinutes: 18, activity: "使用溢水杯与弹簧测力计收集数据。" },
      ]);
    });
  });

  describe("In-place AI actions, slash commands, prompts, error handling & controlled commit", () => {
    it("defines all 5 selection AI actions and 5 slash AI generation commands", () => {
      expect(LESSON_SELECTION_AI_ACTIONS.map((a) => a.labelZh)).toEqual([
        "AI 润色",
        "扩写讲解",
        "精简提炼",
        "转为随堂提问/练习",
        "生成分层目标",
      ]);

      expect(LESSON_SLASH_AI_COMMANDS.map((c) => c.labelZh)).toEqual([
        "完整教案大纲",
        "导入环节",
        "重难点突破",
        "课堂小结与板书",
        "课后分层作业",
      ]);

      expect(filterSlashAICommands("导入", "zh-CN").map((c) => c.id)).toEqual(["lead_in"]);
      expect(filterSlashAICommands("homework", "en").map((c) => c.id)).toEqual(["layered_homework"]);
      expect(filterSlashAICommands("板书", "zh-CN").map((c) => c.id)).toEqual(["summary_board"]);
      expect(filterSlashAICommands("", "zh-CN")).toHaveLength(5);
    });

    it("builds guardrail-compliant user-only messages for selection, slash, and custom prompts", () => {
      const ctx = {
        subject: "数学",
        gradeLevel: 8,
        topic: "勾股定理",
        durationMinutes: 45,
        documentExcerpt: "## 一、教学目标\n- 掌握定理内容",
      };

      const selMsgs = buildLessonAIEditorMessages({
        locale: "zh-CN",
        context: ctx,
        selectionActionId: "quiz",
        selectedText: "直角三角形两直角边的平方和等于斜边的平方",
      });
      expect(selMsgs).toHaveLength(1);
      expect(selMsgs[0].role).toBe("user");
      expect(selMsgs[0].content).toContain("数学");
      expect(selMsgs[0].content).toContain("勾股定理");
      expect(selMsgs[0].content).toContain("直角三角形两直角边的平方和等于斜边的平方");

      const slashMsgs = buildLessonAIEditorMessages({
        locale: "zh-CN",
        context: ctx,
        slashCommandId: "full_outline",
      });
      expect(slashMsgs[0].role).toBe("user");
      expect(slashMsgs[0].content).toContain("完整");
      expect(slashMsgs[0].content).toContain("已有教案上下文参考");

      const customMsgs = buildLessonAIEditorMessages({
        locale: "en",
        context: ctx,
        customInstruction: "Add a 5-minute peer discussion activity",
      });
      expect(customMsgs[0].role).toBe("user");
      expect(customMsgs[0].content).toContain("Add a 5-minute peer discussion activity");
    });

    it("classifies quota, auth/unconfigured, rate-limit, and network errors gracefully", () => {
      const quotaErr = classifyLessonAIError(
        new ApiError(429, "Daily quota exceeded", "AI_DAILY_QUOTA_EXCEEDED"),
        "zh-CN",
      );
      expect(quotaErr.offerPersonalKey).toBe(true);
      expect(quotaErr.message).toContain("个人 AI Key");

      const authErr = classifyLessonAIError(
        new ApiError(401, "Missing key", "UNAUTHORIZED"),
        "zh-CN",
      );
      expect(authErr.offerPersonalKey).toBe(true);
      expect(authErr.message).toContain("完整保留");

      const rateLimitErr = classifyLessonAIError(
        new ApiError(429, "Too many requests", "RATE_LIMITED"),
        "zh-CN",
      );
      expect(rateLimitErr.offerPersonalKey).toBe(false);
      expect(rateLimitErr.message).toContain("限流");

      const netErr = classifyLessonAIError(new Error("Network offline"), "zh-CN");
      expect(netErr.offerPersonalKey).toBe(false);
      expect(netErr.message).toContain("Network offline");
    });

    it("supports controlled preview commit: insert, replace selection, and discard", () => {
      const original = "# 勾股定理\n\n学生初步了解直角三角形边长关系。\n\n## 课堂小结";

      const replaced = applyLessonAIPreviewToMarkdown({
        currentMarkdown: original,
        generatedMarkdown: "学生通过面积拼图自主推导直角三角形三边平方关系。",
        decision: "replace",
        selectedText: "学生初步了解直角三角形边长关系。",
      });
      expect(replaced).toBe(
        "# 勾股定理\n\n学生通过面积拼图自主推导直角三角形三边平方关系。\n\n## 课堂小结",
      );

      const inserted = applyLessonAIPreviewToMarkdown({
        currentMarkdown: original,
        generatedMarkdown: "### 课后分层作业\n- 基础题：完成教材 P12 第 1 题",
        decision: "insert",
      });
      expect(inserted).toContain(original);
      expect(inserted).toContain("### 课后分层作业");

      const discarded = applyLessonAIPreviewToMarkdown({
        currentMarkdown: original,
        generatedMarkdown: "不应写入的内容",
        decision: "discard",
        selectedText: "学生初步了解直角三角形边长关系。",
      });
      expect(discarded).toBe(original);
    });
  });

  describe("Editor toolbar rendering, chunk isolation, and design token gates", () => {
    it("renders full rich formatting toolbar and inline AI assistant bar in SSR/Node", () => {
      const html = renderWithI18n(
        createElement(LessonPlanRichEditor, {
          markdown: "# 测试教案\n\n- [ ] 目标一",
          syncKey: 1,
          onChange: () => {},
          context: {
            subject: "数学",
            gradeLevel: 8,
            topic: "勾股定理",
            durationMinutes: 45,
          },
        }),
      );

      expect(html).toContain('data-testid="lesson-rich-editor-toolbar"');
      for (const toolId of [
        "h1",
        "h2",
        "h3",
        "bold",
        "italic",
        "underline",
        "strike",
        "bullet-list",
        "ordered-list",
        "task-list",
        "blockquote",
        "table",
        "hr",
        "undo",
        "redo",
      ]) {
        expect(html).toContain(`data-testid="lesson-toolbar-${toolId}"`);
      }

      expect(html).toContain('data-testid="lesson-ai-inline-bar"');
      expect(html).toContain('data-testid="lesson-ai-custom-input"');
      for (const cmd of LESSON_SLASH_AI_COMMANDS) {
        expect(html).toContain(`data-testid="lesson-inline-ai-${cmd.id}"`);
      }
    });

    it("isolates TipTap/ProseMirror into vendor-tiptap chunk and bans indigo-* classes in new files", () => {
      expect(resolveManualChunk("/app/node_modules/@tiptap/react/dist/index.js")).toBe(
        "vendor-tiptap",
      );
      expect(resolveManualChunk("/app/node_modules/prosemirror-view/dist/index.js")).toBe(
        "vendor-tiptap",
      );

      const filesToCheck = [
        "src/client/lib/lesson-plan-document.ts",
        "src/client/lib/lesson-plan-ai.ts",
        "src/client/components/teacher/LessonPlanRichEditor.tsx",
        "src/client/components/teacher/LessonPrepStudio.tsx",
      ];
      for (const rel of filesToCheck) {
        const src = fs.readFileSync(path.resolve(process.cwd(), rel), "utf8");
        expect(src, `${rel} must not use indigo-* classes`).not.toMatch(/\bindigo-\d{2,3}\b/);
      }
    });
  });
});
