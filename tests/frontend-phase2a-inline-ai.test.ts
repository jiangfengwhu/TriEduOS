import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildInlineTextAssistPrompt,
  INLINE_TEXT_ASSIST_PRESETS,
} from "../src/client/features/agent/InlineTextAssistTrigger";
import {
  applyLessonInlineDraft,
  detectSlashCommandTrigger,
} from "../src/client/features/teacher/LessonInlineEditor";
import { parseTextbookAnalysisPayload } from "../src/client/features/student/TextbookInlineAnalysisCard";

const ROOT = resolve(process.cwd());

function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

describe("Phase 2A：两分法 AI 原位起草润色、备课原位生成、PDF 划词浮卡与学生端单抽屉收口", () => {
  describe("1. 通用输入框原位 AI 起草 / 润色组件（InlineTextAssistTrigger）", () => {
    it("正确构造各场景预设指令与上下文提示，且接入教师/家长消息与公告输入框", () => {
      const prompt = buildInlineTextAssistPrompt({
        preset: INLINE_TEXT_ASSIST_PRESETS.announcement[1],
        currentValue: "周五开家长会。",
        contextHint: "九年级一班班级公告",
      });
      expect(prompt).toContain("九年级一班班级公告");
      expect(prompt).toContain("周五开家长会。");
      expect(prompt).toContain("时间");

      const triggerSrc = readClient("features/agent/InlineTextAssistTrigger.tsx");
      expect(triggerSrc).toContain("streamAIInlinePolish");
      expect(triggerSrc).not.toContain("streamAIChat");
      expect(triggerSrc).toContain("useIsSandbox");
      expect(triggerSrc).toContain("examLocked");
      expect(triggerSrc).toContain("采纳");
      expect(triggerSrc).toContain("重写");
      expect(triggerSrc).toContain("撤销");

      const teacherMsgSrc = readClient("features/teacher/TeacherMessagesView.tsx");
      expect(teacherMsgSrc).toContain("InlineTextAssistTrigger");
      expect(teacherMsgSrc).toContain('testIdPrefix="teacher-direct-msg-assist"');
      expect(teacherMsgSrc).toContain('testIdPrefix="teacher-ann-body-assist"');
      expect(teacherMsgSrc).toContain('testIdPrefix="teacher-batch-msg-assist"');

      const parentMsgSrc = readClient("features/parent/ParentMessagesView.tsx");
      expect(parentMsgSrc).toContain("InlineTextAssistTrigger");
      expect(parentMsgSrc).toContain('testIdPrefix="parent-direct-msg-assist"');

      const parentLeaveSrc = readClient("features/parent/ParentTimetableNoticesView.tsx");
      expect(parentLeaveSrc).toContain("InlineTextAssistTrigger");
      expect(parentLeaveSrc).toContain('testIdPrefix="parent-leave-reason-assist"');
    });
  });

  describe("2. 备课编辑器原位划词浮条与 / 斜杠指令流式生成（LessonInlineEditor）", () => {
    it("准确识别行首与空白后的 / 斜杠指令触发，并支持选区替换与光标原位插入", () => {
      expect(detectSlashCommandTrigger("/导入", 3)).toEqual({
        start: 0,
        end: 3,
        query: "导入",
      });
      expect(detectSlashCommandTrigger("第一段\n/板书", 7)).toEqual({
        start: 4,
        end: 7,
        query: "板书",
      });
      expect(detectSlashCommandTrigger("https://example.com", 19)).toBeNull();

      const replacedSelection = applyLessonInlineDraft({
        source: "前面内容【待润色】后面内容",
        generated: "【已润色精讲】",
        mode: "replace",
        selectionRange: { start: 4, end: 9, text: "【待润色】" },
        slashRange: null,
        caretPos: 9,
      });
      expect(replacedSelection).toBe("前面内容【已润色精讲】后面内容");

      const replacedSlash = applyLessonInlineDraft({
        source: "导入环节：\n/导入",
        generated: "### 导入环节\n以抛物线投篮情境引入",
        mode: "insert",
        selectionRange: null,
        slashRange: { start: 6, end: 9, query: "导入" },
        caretPos: 9,
      });
      expect(replacedSlash).toBe("导入环节：\n### 导入环节\n以抛物线投篮情境引入");

      const lessonPrepSrc = readClient("features/teacher/TeacherLessonPrepView.tsx");
      expect(lessonPrepSrc).toContain("<LessonInlineEditor");
    });
  });

  describe("3. 教材 PDF 划词 / 选页原位解析浮卡（TextbookInlineAnalysisCard）", () => {
    it("健壮解析 JSON 与回退文本为结构化知识卡片，并具备一键收错题与转全局助手入口", () => {
      const jsonResult = parseTextbookAnalysisPayload(
        '```json\n{"title":"二次函数顶点式","coreDefinition":"y=a(x-h)²+k 的顶点为 (h,k)","pitfalls":["易把 x-h 中的符号写反"],"examTags":["顶点坐标","对称轴"],"exampleHint":"结合开口方向判断最值"}\n```',
        "concept",
        "默认标题",
      );
      expect(jsonResult.title).toBe("二次函数顶点式");
      expect(jsonResult.coreDefinition).toContain("y=a(x-h)²+k");
      expect(jsonResult.pitfalls).toEqual(["易把 x-h 中的符号写反"]);
      expect(jsonResult.examTags).toEqual(["顶点坐标", "对称轴"]);
      expect(jsonResult.exampleHint).toContain("最值");

      const fallbackResult = parseTextbookAnalysisPayload(
        "欧姆定律描述导体中电流与电压成正比。\n易错点：未统一单位换算。\n考点：串联分压、并联分流",
        "exam",
        "欧姆定律",
      );
      expect(fallbackResult.title).toBe("欧姆定律");
      expect(fallbackResult.pitfalls[0]).toContain("单位换算");
      expect(fallbackResult.examTags.length).toBeGreaterThan(0);

      const cardSrc = readClient("features/student/TextbookInlineAnalysisCard.tsx");
      expect(cardSrc).toContain("概念拆解");
      expect(cardSrc).toContain("考点提炼");
      expect(cardSrc).toContain("一键收错题");
      expect(cardSrc).toContain("createStudentMistake");
      expect(cardSrc).toContain("openGlobalAssistant");
      expect(cardSrc).toContain("转至全局助手继续追问");

      const textbooksSrc = readClient("features/student/StudentTextbooksView.tsx");
      expect(textbooksSrc).toContain("<TextbookInlineAnalysisCard");
    });
  });

  describe("4. 学生端双抽屉收口与 Looseleaf 设计红线守卫", () => {
    it("已彻底移除 StudentTutorDrawer，所有新增原位组件零红线违规", () => {
      expect(existsSync(resolve(ROOT, "src/client/features/student/StudentTutorDrawer.tsx"))).toBe(
        false,
      );

      const newFiles = [
        "features/agent/InlineTextAssistTrigger.tsx",
        "features/teacher/LessonInlineEditor.tsx",
        "features/student/TextbookInlineAnalysisCard.tsx",
      ];
      for (const file of newFiles) {
        const src = readClient(file);
        expect(src, `${file} 严禁 fixed inset-0`).not.toContain("fixed inset-0");
        expect(src, `${file} 严禁 backdrop-blur`).not.toContain("backdrop-blur");
        expect(src, `${file} 严禁 slate-*`).not.toMatch(/\bslate-\d+/);
        expect(src, `${file} 严禁 transition-all`).not.toContain("transition-all");
        expect(src, `${file} 严禁 bg-white`).not.toContain("bg-white");
      }
    });
  });
});
