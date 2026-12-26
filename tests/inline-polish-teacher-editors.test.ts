import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildInlinePolishRequest,
  INLINE_POLISH_ACTIONS,
  INLINE_POLISH_SCENARIOS,
} from "../src/client/lib/inline-ai-polish";

describe("专用内联润色接口契约与 4 个教师高频编辑器接入", () => {
  it("buildInlinePolishRequest 仅发送白名单 action/scenario/language 与待润色文本，不携带客户端 system 提示词", () => {
    expect(INLINE_POLISH_SCENARIOS).toEqual([
      "lesson_plan",
      "announcement",
      "grading_feedback",
      "return_reason",
      "direct_message",
      "batch_message",
    ]);

    for (const action of INLINE_POLISH_ACTIONS) {
      for (const scenario of INLINE_POLISH_SCENARIOS) {
        const reqZh = buildInlinePolishRequest({
          actionId: action.id,
          scenario,
          sourceText: "尊敬的{{parentName}}，{{studentName}}本周作业表现优秀。",
          locale: "zh-CN",
          contextHint: "  测试场景  ",
        });
        expect(reqZh).toEqual({
          action: action.id,
          scenario,
          text: "尊敬的{{parentName}}，{{studentName}}本周作业表现优秀。",
          language: "zh",
          locale: "zh-CN",
          contextHint: "测试场景",
        });
        expect("messages" in reqZh).toBe(false);

        const reqEn = buildInlinePolishRequest({
          actionId: action.id,
          scenario,
          sourceText: "Great job on your homework.",
          locale: "en",
        });
        expect(reqEn.language).toBe("en");
        expect(reqEn.locale).toBe("en");
        expect(reqEn.contextHint).toBeUndefined();
      }
    }
  });

  it("InlineAIPolishTextarea 切换至 POST /api/ai/inline-polish 并支持 polishScenario 与 textareaRef 透传", () => {
    const apiSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/lib/api.ts"),
      "utf8",
    );
    expect(apiSrc).toContain('"/ai/inline-polish"');
    expect(apiSrc).toContain("export function streamAIInlinePolish");

    const compSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/components/common/InlineAIPolishTextarea.tsx"),
      "utf8",
    );
    expect(compSrc).toContain("polishScenario?: InlinePolishScenarioId");
    expect(compSrc).toContain("textareaRef?: Ref<HTMLTextAreaElement>");
    expect(compSrc).toContain("streamAIInlinePolish");
    expect(compSrc).toContain("buildInlinePolishRequest");
    expect(compSrc).not.toMatch(/\bbg-white\b|\bslate-\d+|\bindigo-\d+/);
  });

  it("作业批改评语与退回原因均已接入 InlineAIPolishTextarea 并声明对应场景枚举", () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/components/teacher/AssignmentsGradingPanel.tsx"),
      "utf8",
    );
    expect(src).toContain('polishScenario="grading_feedback"');
    expect(src).toContain('testId="grading-feedback-polish"');
    expect(src).toContain('polishScenario="return_reason"');
    expect(src).toContain('testId="return-reason-polish"');
  });

  it("批量群发家长私信正文接入 InlineAIPolishTextarea(batch_message) 且透传 batchBodyTextareaRef 保留光标插变量", () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/components/teacher/TeacherMessagesPanel.tsx"),
      "utf8",
    );
    expect(src).toContain("textareaRef={batchBodyTextareaRef}");
    expect(src).toContain('polishScenario="batch_message"');
    expect(src).toContain('testId="batch-message-body-polish"');
  });

  it("MessageComposer 仅在 teacher 变体启用 InlineAIPolishTextarea(direct_message)，parent 变体保持原生 textarea", () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/components/messaging/MessageComposer.tsx"),
      "utf8",
    );
    expect(src).toContain('variant === "teacher"');
    expect(src).toContain('polishScenario="direct_message"');
    expect(src).toContain('testId="teacher-direct-message-polish"');
    // Parent branch still renders native <textarea>
    expect(src).toMatch(/:\s*\(\s*<textarea/);
  });
});
