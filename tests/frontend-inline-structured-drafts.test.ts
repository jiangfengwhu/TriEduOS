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
  convertDraftsToAssignmentQuestions,
  convertSchoolQuestionsToAssignmentQuestions,
  extractJsonBlock,
  formatAssignmentQuestionTypeLabel,
  formatMistakeDiagnosisForRecord,
  formatQuestionsToAssignmentDescription,
  formatTextbookChapterOptionLabel,
  formatWeeklyReportDraftShareText,
  mergeUniqueKnowledgePoints,
  parseExamQuestionsDraft,
  parseMistakeDiagnosisDraft,
  parseParentWeeklyReportDraft,
  parseRubricDraft,
  resolveFlatTextbookChapters,
  type MistakeDiagnosisDraft,
  type ParentWeeklyReportDraft,
  type StructuredQuestionDraft,
} from "../src/client/features/agent/structuredDraftParsers";
import type {
  AIGradeSuggestion,
  AssignmentQuestion,
  SchoolQuestionItem,
  TextbookChapterNode,
} from "@shared/types";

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

    it("convertAssignmentQuestionsToDrafts 与 convertDraftsToAssignmentQuestions 双向无损保留选项、答案、题型与不冲突 ID", () => {
      const apiQuestions: AssignmentQuestion[] = [
        {
          id: "q1",
          prompt: "下列哪项是二次函数？",
          points: 5,
          type: "single_choice",
          options: ["A. y=x+1", "B. y=x^2-2x+1", "C. y=1/x", "D. y=2^x"],
          optionKeys: ["A", "B", "C", "D"],
          allowMultiple: false,
          answerKey: "B",
        },
        {
          id: "q2",
          prompt: "关于二次函数 y=x^2-4x+3，下列说法正确的有？",
          points: 6,
          type: "multiple_choice",
          options: ["A. 开口向上", "B. 对称轴 x=2", "C. 顶点 (2, 1)", "D. 与 y 轴交于 (0, 3)"],
          optionKeys: ["A", "B", "C", "D"],
          allowMultiple: true,
          answerKey: "ABD",
        },
        {
          id: "q3",
          prompt: "所有菱形都是平行四边形。",
          points: 4,
          type: "true_false",
          options: ["正确", "错误"],
          answerKey: "正确",
        },
      ];

      const drafts = convertAssignmentQuestionsToDrafts(apiQuestions);
      expect(drafts).toHaveLength(3);
      expect(drafts[0]).toMatchObject({
        id: "q1",
        type: "single_choice",
        options: ["A. y=x+1", "B. y=x^2-2x+1", "C. y=1/x", "D. y=2^x"],
        optionKeys: ["A", "B", "C", "D"],
        allowMultiple: false,
        answerKey: "B",
      });
      expect(drafts[1]).toMatchObject({
        id: "q2",
        type: "multiple_choice",
        allowMultiple: true,
        answerKey: "ABD",
      });
      expect(drafts[2]).toMatchObject({
        id: "q3",
        type: "true_false",
        options: ["正确", "错误"],
        answerKey: "正确",
      });

      const extraDrafts: StructuredQuestionDraft[] = [
        ...drafts,
        {
          id: "q4",
          type: "problem_solving",
          points: 15,
          prompt: "求抛物线 y=x^2-4x+3 的顶点坐标",
          answerKey: "(2, -1)",
          knowledgePoints: ["二次函数顶点式"],
        },
        {
          id: "q5",
          type: "fill_blank",
          points: 5,
          prompt: "方程 x^2-5x+6=0 的两个根为 ____ 和 ____。",
          answerKey: "2, 3",
        },
      ];

      // 模拟已有 q1 ID，确保二次导入自动避让冲突
      const converted = convertDraftsToAssignmentQuestions(extraDrafts, ["q1"]);
      expect(converted).toHaveLength(5);
      expect(converted[0].id).not.toBe("q1");
      expect(converted[0].options).toEqual(["A. y=x+1", "B. y=x^2-2x+1", "C. y=1/x", "D. y=2^x"]);
      expect(converted[0].optionKeys).toEqual(["A", "B", "C", "D"]);
      expect(converted[0].answerKey).toBe("B");
      expect(converted[1].allowMultiple).toBe(true);
      expect(converted[2].type).toBe("true_false");
      expect(converted[3].type).toBe("problem-solving");
      expect(converted[4].type).toBe("short_answer");
      expect(new Set(converted.map((q) => q.id)).size).toBe(5);
      expect(formatAssignmentQuestionTypeLabel("problem-solving")).toBe("解答题");
      expect(formatAssignmentQuestionTypeLabel("true_false")).toBe("判断题");
    });

    it("convertSchoolQuestionsToAssignmentQuestions 无损转换校本题库题目并去重合并知识点与防冲突 ID", () => {
      const bankItems: SchoolQuestionItem[] = [
        {
          id: "bank-101",
          schoolId: "s1",
          creatorUserId: "t1",
          subject: "数学",
          questionType: "single_choice",
          difficulty: "medium",
          stem: "若 x^2 = 9，则 x = ?",
          options: ["A. 3", "B. -3", "C. ±3", "D. 9"],
          answerKey: "C",
          explanation: "平方根有正负两个解",
          knowledgePoints: ["一元二次方程", "平方根"],
          defaultPoints: 5,
          usageCount: 2,
          createdAt: "2026-01-01T00:00:00Z",
          updatedAt: "2026-01-01T00:00:00Z",
        },
        {
          id: "bank-102",
          schoolId: "s1",
          creatorUserId: "t1",
          subject: "数学",
          questionType: "multiple_choice",
          difficulty: "hard",
          stem: "以下哪些方程有两个不相等实数根？",
          options: ["A. x^2-1=0", "B. x^2+1=0", "C. x^2-4x+3=0"],
          answerKey: "AC",
          explanation: "判别式 Δ > 0",
          knowledgePoints: ["一元二次方程", "判别式"],
          defaultPoints: 8,
          usageCount: 1,
          createdAt: "2026-01-01T00:00:00Z",
          updatedAt: "2026-01-01T00:00:00Z",
        },
      ];

      const first = convertSchoolQuestionsToAssignmentQuestions(bankItems);
      expect(first.questions).toHaveLength(2);
      expect(first.questions[0]).toMatchObject({
        id: "q-bank-bank-101",
        type: "single_choice",
        points: 5,
        options: ["A. 3", "B. -3", "C. ±3", "D. 9"],
        answerKey: "C",
      });
      expect(first.questions[1]).toMatchObject({
        id: "q-bank-bank-102",
        type: "multiple_choice",
        points: 8,
        allowMultiple: true,
        answerKey: "AC",
      });
      expect(first.knowledgePoints).toEqual(["一元二次方程", "平方根", "判别式"]);

      // 再次导入同一题库条目时自动生成不冲突 ID
      const second = convertSchoolQuestionsToAssignmentQuestions(
        [bankItems[0]],
        first.questions.map((q) => q.id),
      );
      expect(second.questions[0].id).not.toBe("q-bank-bank-101");
      expect(
        mergeUniqueKnowledgePoints(["平方根", "二次函数"], first.knowledgePoints),
      ).toEqual(["平方根", "二次函数", "一元二次方程", "判别式"]);
    });

    it("resolveFlatTextbookChapters 优先读取 flatChapters 并在缺失时递归展平嵌套子章节且区分层级缩进", () => {
      const section11: TextbookChapterNode = {
        id: "sec-1-1",
        textbookId: "tb-1",
        parentId: "unit-1",
        sortOrder: 1,
        nodeType: "section",
        code: "1.1",
        titleZh: "正数和负数",
        titleEn: "Positive and Negative Numbers",
        learningObjectives: "",
        keyPoints: [],
        curriculumStandard: "",
        children: [],
      };
      const unit1: TextbookChapterNode = {
        id: "unit-1",
        textbookId: "tb-1",
        parentId: null,
        sortOrder: 1,
        nodeType: "unit",
        code: "第一章",
        titleZh: "有理数",
        titleEn: "Rational Numbers",
        learningObjectives: "",
        keyPoints: [],
        curriculumStandard: "",
        children: [section11],
      };

      // 1. 缺失 flatChapters 时递归展平 tree
      const flattened = resolveFlatTextbookChapters({ chapters: [unit1] });
      expect(flattened.map((c) => c.id)).toEqual(["unit-1", "sec-1-1"]);

      // 2. 存在 flatChapters 时优先使用后端扁平列表
      const fromFlat = resolveFlatTextbookChapters({
        chapters: [unit1],
        flatChapters: [unit1, section11],
      });
      expect(fromFlat.map((c) => c.id)).toEqual(["unit-1", "sec-1-1"]);

      // 3. 下拉选项标签区分单元与子章节缩进
      expect(formatTextbookChapterOptionLabel(unit1)).toBe("第一章 有理数");
      expect(formatTextbookChapterOptionLabel(section11)).toBe("\u3000└ 1.1 正数和负数");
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
      "features/teacher/TeacherRedPenGradingPanel.tsx",
      "features/teacher/TeacherAssignmentEditorDrawer.tsx",
      "features/student/StudentMistakesView.tsx",
      "features/parent/ParentWeeklyReportView.tsx",
    ];

    it("教师作业与批改视图完整接入拆题、量规生成、智能预批与评语润色", () => {
      const src = [
        readClient("features/teacher/TeacherAssignmentsView.tsx"),
        readClient("features/teacher/TeacherRedPenGradingPanel.tsx"),
        readClient("features/teacher/TeacherAssignmentEditorDrawer.tsx"),
      ].join("\n");
      expect(src).toContain("InlineStructuredDraftShell");
      expect(src).toContain('data-testid="assignment-ai-split-questions-btn"');
      expect(src).toContain('data-testid="assignment-exam-paste-input"');
      expect(src).toContain('testIdPrefix="assignment-question-draft"');
      expect(src).toContain('data-testid="assignment-ai-rubric-btn"');
      expect(src).toContain('testIdPrefix="assignment-rubric-draft"');
      expect(src).toContain('testIdPrefix="grading-pregrade-draft"');
      expect(src).toContain("InlineTextAssistTrigger");
      expect(src).toContain('scenario="grading_feedback"');
      expect(src).toContain('testIdPrefix="grading-feedback-assist"');
      expect(src).toContain('data-testid="grading-comment-bank-trigger"');
      // 结构化题目流转、快速微调面板、编辑保存透传与嵌套章节展平契约
      expect(src).toContain("convertDraftsToAssignmentQuestions");
      expect(src).toContain("convertSchoolQuestionsToAssignmentQuestions");
      expect(src).toContain("resolveFlatTextbookChapters");
      expect(src).toContain("formatTextbookChapterOptionLabel");
      expect(src).toContain('data-testid="assignment-structured-questions-panel"');
      expect(src).toContain('data-testid="assignment-structured-questions-clear-btn"');
      expect(src).toMatch(/updateAssignment\(editingAsg\.id,\s*\{[\s\S]*?questions:\s*structuredQuestions[\s\S]*?knowledgePoints:\s*draftKnowledgePoints/);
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

      const teacherAssignmentsSrc = [
        readClient("features/teacher/TeacherAssignmentsView.tsx"),
        readClient("features/teacher/TeacherRedPenGradingPanel.tsx"),
        readClient("features/teacher/TeacherAssignmentEditorDrawer.tsx"),
      ].join("\n");
      expect(teacherAssignmentsSrc).toContain('scenario: "teacher_exam_split"');
      expect(teacherAssignmentsSrc).toContain('scenario: "teacher_rubric_draft"');
      expect(teacherAssignmentsSrc).toContain("InlineTextAssistTrigger");
      expect(teacherAssignmentsSrc).toContain('scenario="grading_feedback"');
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
