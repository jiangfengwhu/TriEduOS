import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { INLINE_TEXT_ASSIST_PRESETS } from "../src/client/features/agent/InlineTextAssistTrigger";
import {
  applySelectionReplacement,
  buildSelectionContextHint,
  captureSelectionSnapshot,
  computeInlineTextDiff,
  MAX_INLINE_CUSTOM_INSTRUCTION_LENGTH,
  summarizeDiffStats,
  validateCustomInstructionInput,
} from "../src/client/features/agent/inlineTextAssistUtils";

const ROOT = resolve(process.cwd());

function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

describe("InlineTextAssistTrigger 选区改写、自定义指令、差异对比与核心编辑器接入", () => {
  describe("1. 选区捕获与局部替换拼接", () => {
    it("存在非空选区时仅捕获选区与前后文，采纳后仅替换选区且未选中内容一字不变", () => {
      const full = "1. 理解二次函数概念\n2. 会画抛物线图像\n3. 掌握顶点坐标公式";
      const start = full.indexOf("2. 会画抛物线图像");
      const end = start + "2. 会画抛物线图像".length;

      const snapshot = captureSelectionSnapshot(full, {
        selectionStart: start,
        selectionEnd: end,
      });
      expect(snapshot.isSelection).toBe(true);
      expect(snapshot.selectedText).toBe("2. 会画抛物线图像");
      expect(snapshot.beforeContext).toContain("理解二次函数概念");
      expect(snapshot.afterContext).toContain("掌握顶点坐标公式");

      const replaced = applySelectionReplacement(
        snapshot,
        "2. 能通过列表描点独立绘制 y=ax²+bx+c 图像并标注对称轴（基础/进阶分层达成）",
      );
      expect(replaced.nextValue).toBe(
        "1. 理解二次函数概念\n2. 能通过列表描点独立绘制 y=ax²+bx+c 图像并标注对称轴（基础/进阶分层达成）\n3. 掌握顶点坐标公式",
      );
      expect(replaced.nextSelectionStart).toBe(start);
      expect(replaced.nextSelectionEnd).toBe(
        start + "2. 能通过列表描点独立绘制 y=ax²+bx+c 图像并标注对称轴（基础/进阶分层达成）".length,
      );

      const hint = buildSelectionContextHint("课题：二次函数", "自定义改写指令", snapshot);
      expect(hint).toContain("仅改写选中片段");
      expect(hint.length).toBeLessThanOrEqual(195);
    });

    it("无选区或纯空白选区时自动退化为整框模式", () => {
      const full = "解题思路清晰，计算过程需再复核符号。";
      const collapsed = captureSelectionSnapshot(full, { selectionStart: 5, selectionEnd: 5 });
      expect(collapsed.isSelection).toBe(false);
      expect(collapsed.selectedText).toBe(full);

      const noEl = captureSelectionSnapshot(full, null);
      expect(noEl.isSelection).toBe(false);

      const applied = applySelectionReplacement(collapsed, "解题思路非常清晰，建议复核第2步正负号。");
      expect(applied.nextValue).toBe("解题思路非常清晰，建议复核第2步正负号。");
      expect(applied.nextSelectionStart).toBe(0);
      expect(applied.nextSelectionEnd).toBe("解题思路非常清晰，建议复核第2步正负号。".length);
    });
  });

  describe("2. 自定义自然语言指令校验与词级/字级差异对比", () => {
    it("严格校验空指令与长度上限（300 字）", () => {
      expect(validateCustomInstructionInput("   ").valid).toBe(false);
      expect(validateCustomInstructionInput("改为先肯定再给订正步骤").valid).toBe(true);
      expect(
        validateCustomInstructionInput("改".repeat(MAX_INLINE_CUSTOM_INSTRUCTION_LENGTH)).valid,
      ).toBe(true);
      const over = validateCustomInstructionInput(
        "改".repeat(MAX_INLINE_CUSTOM_INSTRUCTION_LENGTH + 1),
      );
      expect(over.valid).toBe(false);
      expect(over.error).toContain(String(MAX_INLINE_CUSTOM_INSTRUCTION_LENGTH));
    });

    it("准确计算中英文混合文本的删改差异并汇总统计", () => {
      const segments = computeInlineTextDiff(
        "会画抛物线图像，理解 a 的符号作用。",
        "能独立绘制二次函数抛物线图像，并说明系数 a 对开口方向的影响。",
      );
      const reconstructedOriginal = segments
        .filter((s) => s.type !== "insert")
        .map((s) => s.text)
        .join("");
      const reconstructedRewritten = segments
        .filter((s) => s.type !== "delete")
        .map((s) => s.text)
        .join("");

      expect(reconstructedOriginal).toBe("会画抛物线图像，理解 a 的符号作用。");
      expect(reconstructedRewritten).toBe(
        "能独立绘制二次函数抛物线图像，并说明系数 a 对开口方向的影响。",
      );
      expect(segments.some((s) => s.type === "equal" && s.text.includes("抛物线图像"))).toBe(true);
      expect(segments.some((s) => s.type === "delete")).toBe(true);
      expect(segments.some((s) => s.type === "insert")).toBe(true);

      const stats = summarizeDiffStats(segments);
      expect(stats.addedChars).toBeGreaterThan(0);
      expect(stats.removedChars).toBeGreaterThan(0);
    });
  });

  describe("3. 领域预设补齐、非破坏性流式缓冲与核心编辑器统一接入", () => {
    it("已补齐 lesson_plan 与 grading_feedback 场景预设并保留 5 类家校/请假场景", () => {
      expect(INLINE_TEXT_ASSIST_PRESETS.lesson_plan.length).toBeGreaterThanOrEqual(4);
      expect(INLINE_TEXT_ASSIST_PRESETS.grading_feedback.length).toBeGreaterThanOrEqual(4);
      expect(INLINE_TEXT_ASSIST_PRESETS.direct_message.length).toBeGreaterThanOrEqual(4);
      expect(INLINE_TEXT_ASSIST_PRESETS.announcement.length).toBeGreaterThanOrEqual(4);
      expect(INLINE_TEXT_ASSIST_PRESETS.batch_message.length).toBeGreaterThanOrEqual(4);
      expect(INLINE_TEXT_ASSIST_PRESETS.parent_message.length).toBeGreaterThanOrEqual(3);
      expect(INLINE_TEXT_ASSIST_PRESETS.leave_reason.length).toBeGreaterThanOrEqual(2);
    });

    it("InlineTextAssistTrigger 移除了 onDelta 直接覆写，支持差异对比切换与过期防错位守卫", () => {
      const src = readClient("features/agent/InlineTextAssistTrigger.tsx");
      expect(src).not.toContain("onChange(streamedText)");
      expect(src).toContain("setDraftText(streamedText)");
      expect(src).toContain("targetRef");
      expect(src).toContain("customInstruction");
      expect(src).toContain("diff-mode-inline");
      expect(src).toContain("diff-mode-side");
      expect(src).toContain("stale-warning");
      expect(src).toContain("放弃");
      expect(src).toContain("停止生成");
      // Looseleaf 视觉红线守卫
      expect(src).not.toContain("fixed inset-0");
      expect(src).not.toContain("backdrop-blur");
      expect(src).not.toMatch(/\bslate-\d+/);
      expect(src).not.toContain("transition-all");
      expect(src).not.toContain("bg-white");
    });

    it("备课页学情补救上下文框、核心教学目标 #lp-obj 与红笔批改评语框 #redpen-feedback 均已接入", () => {
      const lessonPrepSrc = readClient("features/teacher/TeacherLessonPrepView.tsx");
      expect(lessonPrepSrc).toContain("InlineTextAssistTrigger");
      expect(lessonPrepSrc).toContain('testIdPrefix="lesson-remediation-assist"');
      expect(lessonPrepSrc).toContain('testIdPrefix="lesson-objectives-assist"');
      expect(lessonPrepSrc).toContain("targetRef={remediationNotesRef}");
      expect(lessonPrepSrc).toContain("targetRef={objectivesTextareaRef}");

      const assignmentsSrc = readClient("features/teacher/TeacherAssignmentsView.tsx");
      expect(assignmentsSrc).toContain("InlineTextAssistTrigger");
      expect(assignmentsSrc).toContain('testIdPrefix="grading-feedback-assist"');
      expect(assignmentsSrc).toContain('scenario="grading_feedback"');
      expect(assignmentsSrc).toContain("targetRef={feedbackTextareaRef}");
      // 确保 PR #458 评语库 CRUD 浮层完好保留
      expect(assignmentsSrc).toContain('data-testid="grading-comment-bank-popover"');
      expect(assignmentsSrc).toContain('data-testid="comment-bank-collect-current-btn"');
      expect(assignmentsSrc).toContain('data-testid="comment-bank-create-submit"');
    });
  });
});
