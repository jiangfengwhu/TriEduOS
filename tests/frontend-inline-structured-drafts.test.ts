import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { InlineStructuredDraftShell } from "../src/client/features/agent/InlineStructuredDraftShell";
import {
  buildPreGradeDraft,
  cleanPolishedComment,
  convertAssignmentQuestionsToDrafts,
  extractJsonBlock,
  formatMistakeDiagnosisForRecord,
  formatQuestionsToAssignmentDescription,
  formatWeeklyReportDraftShareText,
  parseExamQuestionsDraft,
  parseMistakeDiagnosisDraft,
  parseParentWeeklyReportDraft,
  parseRubricDraft,
  type MistakeDiagnosisDraft,
  type ParentWeeklyReportDraft,
} from "../src/client/features/agent/structuredDraftParsers";
import type { AIGradeSuggestion, AssignmentQuestion } from "@shared/types";

const ROOT = resolve(process.cwd());

function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

describe("二期 B：业务表单与卡片的结构化数据原位生成", () => {
  describe("1. structuredDraftParsers 解析与确认落位格式化", () => {
    it("extractJsonBlock 支持围栏 JSON、裸 JSON 与夹杂说明文本的 JSON", () => {
      expect(extractJsonBlock('```json\n{"a":1}\n```')).toEqual({ a: 1 });
      expect(extractJsonBlock('前缀说明\n[{"k":"v"}]\n尾部说明')).toEqual([{ k: "v" }]);
      expect(extractJsonBlock("非 JSON 纯文本")).toBeNull();
    });

    it("parseExamQuestionsDraft 与 formatQuestionsToAssignmentDescription 支持 JSON 与纯文本拆题并写入表单", () => {
      const jsonRaw = `\`\`\`json
      {"questions":[
        {"type":"single_choice","points":5,"prompt":"下列函数属于二次函数的是？","answerKey":"B"},
        {"type":"problem_solving","points":15,"prompt":"求抛物线 y=x^2-4x+3 的顶点坐标","answerKey":"(2, -1)"}
      ]}
      \`\`\``;
      const drafts = parseExamQuestionsDraft(jsonRaw);
      expect(drafts).toHaveLength(2);
      expect(drafts[0]).toMatchObject({
        type: "single_choice",
        points: 5,
        prompt: "下列函数属于二次函数的是？",
        answerKey: "B",
      });
      expect(drafts[1]).toMatchObject({
        type: "problem_solving",
        points: 15,
        answerKey: "(2, -1)",
      });

      const formatted = formatQuestionsToAssignmentDescription(drafts);
      expect(formatted).toContain("1. 【单选题 · 5分】下列函数属于二次函数的是？");
      expect(formatted).toContain("参考答案：B");
      expect(formatted).toContain("2. 【解答题 · 15分】求抛物线 y=x^2-4x+3 的顶点坐标");

      // 纯文本兜底拆题
      const fallbackText = "1. 解方程 x^2-5x+6=0（10分）\n2. 已知直角三角形两直角边为 3 和 4，求斜边长（10分）";
      const fallbackDrafts = parseExamQuestionsDraft("", fallbackText);
      expect(fallbackDrafts).toHaveLength(2);
      expect(fallbackDrafts[0].points).toBe(10);
      expect(fallbackDrafts[1].prompt).toContain("斜边长");
    });

    it("convertAssignmentQuestionsToDrafts 转换 parseExamToAssignmentApi 返回的题目列表", () => {
      const apiQuestions: AssignmentQuestion[] = [
        {
          id: "q1",
          prompt: "计算 2+3×4 的值",
          points: 8,
          type: "short_answer",
          answerKey: "14",
        },
      ];
      const drafts = convertAssignmentQuestionsToDrafts(apiQuestions);
      expect(drafts).toEqual([
        {
          id: "q1",
          type: "short_answer",
          points: 8,
          prompt: "计算 2+3×4 的值",
          answerKey: "14",
        },
      ]);
    });

    it("parseRubricDraft 解析量规 JSON 并在回退时按满分生成 3 项标准维度", () => {
      const parsed = parseRubricDraft(
        '{"rubric":[{"criterion":"审题与建模","maxPoints":30,"description":"准确提取已知条件"},{"criterion":"推理与计算","maxPoints":70,"description":"步骤完整无误"}]}',
        100,
      );
      expect(parsed).toHaveLength(2);
      expect(parsed[0]).toEqual({
        criterion: "审题与建模",
        maxPoints: 30,
        description: "准确提取已知条件",
      });

      const fallback = parseRubricDraft("无 JSON 文本", 120);
      expect(fallback).toHaveLength(3);
      expect(fallback.reduce((s, i) => s + i.maxPoints, 0)).toBe(120);
    });

    it("buildPreGradeDraft 与 cleanPolishedComment 正确处理智能预批草稿与评语润色", () => {
      const suggestion: AIGradeSuggestion = {
        suggestedScore: 108,
        maxScore: 100,
        strengths: ["辅助线构造巧妙"],
        weaknesses: ["最后一步单位遗漏"],
        knowledgeGaps: [],
        feedback: "整体思路非常清晰，注意补齐结论单位。",
        rubricScores: [{ criterion: "步骤完整", score: 45, maxPoints: 50 }],
        provider: "mock",
        model: "mock",
        usedFallback: false,
      };
      const draft = buildPreGradeDraft(suggestion, 100);
      expect(draft.suggestedScore).toBe(100); // 自动限制不超过满分
      expect(draft.rubricScores[0].score).toBe(45);
      expect(draft.strengths).toContain("辅助线构造巧妙");

      expect(cleanPolishedComment('```text\n「解题规范，继续加油！」\n```')).toBe("解题规范，继续加油！");
      expect(cleanPolishedComment('{"polished":"思路清晰，建议复核符号变换。"}')).toBe(
        "思路清晰，建议复核符号变换。",
      );
    });

    it("parseMistakeDiagnosisDraft 与 formatMistakeDiagnosisForRecord 生成并落库错因诊断字段", () => {
      const raw = JSON.stringify({
        errorType: "计算疏漏",
        rootCause: "配方法提取二次项系数时未同步调整常数项符号。",
        knowledgeTags: ["二次函数", "配方法"],
        reviewSuggestions: "遮住答案重做本题并完成 2 道含负系数的配方练习。",
      });
      const draft: MistakeDiagnosisDraft = parseMistakeDiagnosisDraft(raw, {
        subject: "数学",
        knowledgePoint: "二次函数",
      });
      expect(draft.errorType).toBe("计算疏漏");
      expect(draft.knowledgeTags).toEqual(["二次函数", "配方法"]);

      const record = formatMistakeDiagnosisForRecord(draft);
      expect(record.errorReason).toBe("【计算疏漏】配方法提取二次项系数时未同步调整常数项符号。");
      expect(record.notes).toContain("知识点标签：二次函数、配方法");
      expect(record.notes).toContain("复习建议：遮住答案重做本题并完成 2 道含负系数的配方练习。");
      expect(record.knowledgePoint).toBe("二次函数");
    });

    it("parseParentWeeklyReportDraft 始终产出 3 条家庭陪伴建议，并可格式化为分享文本", () => {
      const raw = JSON.stringify({
        title: "小明第 12 周成长周报",
        summary: "本周学习节奏平稳，课堂参与更加主动。",
        highlights: ["按时完成全部数学作业", "主动整理 3 道典型错题"],
        weakPoints: ["应用题审题时可多圈画关键词"],
        companionshipTips: [
          "请孩子用 5 分钟分享一道本周最有收获的题",
          "晚饭后一起轻松散步聊聊校园趣事",
          "周末预留 30 分钟自由阅读时间",
        ],
      });
      const draft: ParentWeeklyReportDraft = parseParentWeeklyReportDraft(raw, "小明", null);
      expect(draft.companionshipTips).toHaveLength(3);
      expect(draft.highlights).toHaveLength(2);
      expect(draft.weakPoints).toHaveLength(1);

      const shareText = formatWeeklyReportDraftShareText(draft, "小明");
      expect(shareText).toContain("【小明第 12 周成长周报】");
      expect(shareText).toContain("本周亮点：");
      expect(shareText).toContain("待关注薄弱项：");
      expect(shareText).toContain("下周家庭陪伴建议：");
      expect(shareText).toContain("3. 周末预留 30 分钟自由阅读时间");
    });
  });

  describe("2. InlineStructuredDraftShell 组件渲染与考试锁契约", () => {
    it("空闲态渲染触发按钮，考试锁定时禁用并展示温和提示", () => {
      const lockedHtml = renderToStaticMarkup(
        createElement(InlineStructuredDraftShell<string>, {
          title: "AI 错因诊断草稿",
          triggerLabel: "AI 错因诊断",
          examLocked: true,
          examLockedHint: "考试锁定期间已暂停 AI 错因诊断",
          seed: "test-locked",
          testIdPrefix: "test-diag",
          onGenerate: async () => "ok",
          onConfirm: () => {},
          renderDraft: (d) => createElement("div", null, d),
        }),
      );

      expect(lockedHtml).toContain('data-testid="test-diag-trigger"');
      expect(lockedHtml).toContain("disabled");
      expect(lockedHtml).toContain("考试锁定期间已暂停 AI 错因诊断");
      expect(lockedHtml).not.toContain('data-inline-contextual-ai="true"');
    });

    it("草稿预览态渲染可编辑结构化内容与「确认落位 / 重新生成 / 放弃草稿」，无聊天气泡", () => {
      const draftHtml = renderToStaticMarkup(
        createElement(InlineStructuredDraftShell<{ note: string }>, {
          title: "AI 结构化草稿",
          triggerLabel: "生成草稿",
          confirmLabel: "确认落位",
          regenerateLabel: "重新生成",
          discardLabel: "放弃草稿",
          seed: "test-draft",
          testIdPrefix: "test-shell",
          initialDraft: { note: "已生成结构化内容" },
          onGenerate: async () => ({ note: "new" }),
          onConfirm: () => {},
          renderDraft: (d) => createElement("p", { "data-testid": "draft-body" }, d.note),
        }),
      );

      expect(draftHtml).toContain('data-testid="test-shell-shell"');
      expect(draftHtml).toContain('data-draft-phase="draft"');
      expect(draftHtml).toContain('data-testid="draft-body"');
      expect(draftHtml).toContain("已生成结构化内容");
      expect(draftHtml).toContain('data-testid="test-shell-confirm"');
      expect(draftHtml).toContain('data-testid="test-shell-regenerate"');
      expect(draftHtml).toContain('data-testid="test-shell-discard"');
      expect(draftHtml).toContain("确认落位");
      expect(draftHtml).toContain("重新生成");
      expect(draftHtml).toContain("放弃草稿");
      expect(draftHtml).not.toContain("data-bubble");
    });
  });

  describe("3. 三端业务视图原位结构化草稿接入与 Looseleaf 零红线门禁", () => {
    const targetFiles = [
      "features/agent/InlineStructuredDraftShell.tsx",
      "features/agent/structuredDraftParsers.ts",
      "features/teacher/TeacherAssignmentsView.tsx",
      "features/student/StudentMistakesView.tsx",
      "features/parent/ParentWeeklyReportView.tsx",
    ];

    it("教师作业与批改视图完整接入拆题、量规生成、智能预批与评语润色", () => {
      const src = readClient("features/teacher/TeacherAssignmentsView.tsx");
      expect(src).toContain("InlineStructuredDraftShell");
      expect(src).toContain('data-testid="assignment-ai-split-questions-btn"');
      expect(src).toContain('data-testid="assignment-exam-paste-input"');
      expect(src).toContain('testIdPrefix="assignment-question-draft"');
      expect(src).toContain('data-testid="assignment-ai-rubric-btn"');
      expect(src).toContain('testIdPrefix="assignment-rubric-draft"');
      expect(src).toContain('testIdPrefix="grading-pregrade-draft"');
      expect(src).toContain('data-testid="grading-ai-polish-btn"');
      expect(src).toContain('data-testid="grading-polish-accept-btn"');
      expect(src).toContain('data-testid="grading-polish-rewrite-btn"');
      expect(src).toContain('data-testid="grading-polish-undo-btn"');
    });

    it("学生错题本接入原位错因诊断草稿、确认落库与考试锁自动禁用", () => {
      const src = readClient("features/student/StudentMistakesView.tsx");
      expect(src).toContain("InlineStructuredDraftShell");
      expect(src).toContain("effectiveExamLocked");
      expect(src).toContain("AI 错因诊断");
      expect(src).toContain("formatMistakeDiagnosisForRecord");
      expect(src).toContain("updateStudentMistake");
      expect(src).toContain("考试锁定期间已暂停 AI 错因诊断");
    });

    it("家长端周报接入原位结构化周报草稿（亮点、薄弱项、3 条陪伴建议）与真持久化保存/分享", () => {
      const src = readClient("features/parent/ParentWeeklyReportView.tsx");
      expect(src).toContain("InlineStructuredDraftShell");
      expect(src).toContain('data-testid="parent-ai-weekly-draft-btn"');
      expect(src).toContain('testIdPrefix="parent-weekly-report-draft"');
      expect(src).toContain('data-testid="parent-weekly-draft-share-btn"');
      expect(src).toContain("下周家庭陪伴建议（3 条）");
      expect(src).toContain("formatWeeklyReportDraftShareText");
      expect(src).toContain("updateParentWeeklyReportApi");
      expect(src).not.toContain("id: `weekly-draft-");
      expect(src).not.toContain('aiProvider: "inline-draft"');
      expect(src).toContain("getBrowserTimezone()");
      expect(src).not.toContain('timezone: "Asia/Shanghai"');
    });

    it("所有新增与修改文件严格遵守 Looseleaf 零红线与无聊天气泡约束", () => {
      const forbidden: Array<{ name: string; regex: RegExp }> = [
        { name: "fixed inset-0", regex: /\bfixed\s+inset-0\b/ },
        { name: "backdrop-blur", regex: /\bbackdrop-blur(?:-[a-z0-9[\]]+)?\b/ },
        { name: "slate-*", regex: /\bslate-[0-9]+\b/ },
        { name: "transition-all", regex: /\btransition-all\b/ },
        { name: "bg-white", regex: /\bbg-white\b/ },
        { name: "InlineContextualAgentBar", regex: /<InlineContextualAgentBar\b/ },
      ];

      for (const relPath of targetFiles) {
        const src = readClient(relPath);
        for (const rule of forbidden) {
          expect(src, `${relPath} 违反红线: ${rule.name}`).not.toMatch(rule.regex);
        }
      }
    });

    it("全站 8 个原位 AI 入口已迁移至服务端权威协议，零客户端 role:system 构造", () => {
      const parsersSrc = readClient("features/agent/structuredDraftParsers.ts");
      expect(parsersSrc).toContain("streamAIStructuredDraft");
      expect(parsersSrc).not.toContain('role: "system"');
      expect(parsersSrc).not.toContain("streamContextualAIChat");

      const studentMistakesSrc = readClient("features/student/StudentMistakesView.tsx");
      expect(studentMistakesSrc).toContain('scenario: "student_mistake_diagnosis"');
      expect(studentMistakesSrc).not.toContain("systemPrompt:");

      const textbookCardSrc = readClient("features/student/TextbookInlineAnalysisCard.tsx");
      expect(textbookCardSrc).toContain("streamAIStructuredDraft");
      expect(textbookCardSrc).toContain('scenario: "student_textbook_analysis"');
      expect(textbookCardSrc).not.toContain("streamAIChat");

      const teacherAssignmentsSrc = readClient("features/teacher/TeacherAssignmentsView.tsx");
      expect(teacherAssignmentsSrc).toContain('scenario: "teacher_exam_split"');
      expect(teacherAssignmentsSrc).toContain('scenario: "teacher_rubric_draft"');
      expect(teacherAssignmentsSrc).toContain("streamAIInlinePolish");
      expect(teacherAssignmentsSrc).toContain('scenario: "grading_feedback"');
      expect(teacherAssignmentsSrc).not.toContain("systemPrompt:");

      const parentReportSrc = readClient("features/parent/ParentWeeklyReportView.tsx");
      expect(parentReportSrc).toContain('scenario: "parent_weekly_report"');
      expect(parentReportSrc).not.toContain("systemPrompt:");

      const lessonEditorSrc = readClient("features/teacher/LessonInlineEditor.tsx");
      expect(lessonEditorSrc).toContain("streamAIInlinePolish");
      expect(lessonEditorSrc).toContain('scenario: "lesson_plan"');
      expect(lessonEditorSrc).not.toContain("streamAIChat");

      const assistTriggerSrc = readClient("features/agent/InlineTextAssistTrigger.tsx");
      expect(assistTriggerSrc).toContain("streamAIInlinePolish");
      expect(assistTriggerSrc).not.toContain("streamAIChat");
    });
  });
});
