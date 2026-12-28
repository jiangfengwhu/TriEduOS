import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildLessonPlanPrintDocumentHtml,
  buildLessonPlanPrintModel,
  withRichDocMarker,
  type LessonPlanPrintSource,
} from "../src/client/lib/lesson-plan-document";

const ROOT = resolve(process.cwd());

function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

describe("教师备课室打印讲义 / PDF 视图与安全转义管线", () => {
  it("富文本完整教案无损渲染标题、GFM 表格、任务清单、引用块与自定义章节，且不与旧结构化字段重复渲染", () => {
    const richMarkdown = withRichDocMarker(
      [
        "# 二次函数的图像与性质（富文本版）",
        "",
        "## 一、教学目标",
        "- [x] 掌握顶点式 `y = a(x - h)^2 + k` 配方流程",
        "- [ ] 辨析开口方向与**对称轴**符号陷阱",
        "",
        "## 二、课堂节奏与板书设计",
        "| 环节 | 时长 | 核心板书 |",
        "| --- | --- | --- |",
        "| 情境导入 | 5 分钟 | 投篮抛物线轨迹 |",
        "| 精讲配方 | 20 分钟 | <u>一提二配三化简</u> |",
        "",
        "> 重点提醒：~~不要直接背结论~~，先画草图再判单调性。",
        "",
        "## 三、教学反思",
        "下节课增加 *含参最值* 变式演练。",
      ].join("\n"),
    );

    const source: LessonPlanPrintSource = {
      topic: "二次函数的图像与性质（富文本版）",
      subject: "数学",
      gradeLevel: 9,
      className: "初三(2)班",
      durationMinutes: 45,
      objectives: ["旧结构化目标——不应在富文本模式下重复渲染"],
      keyPoints: ["旧结构化重点——不应重复渲染"],
      difficultPoints: ["旧结构化难点——不应重复渲染"],
      teachingFlow: [
        { phase: "旧环节", durationMinutes: 15, activity: "旧结构化流程——不应重复渲染" },
      ],
      layeredPlan: {
        basic: {
          objectives: ["完成系数 a=1 的基础配方题"],
          teachingFlowNotes: "- 提供配方步骤脚手架卡片",
        },
        standard: {
          objectives: ["解决闭区间最值分类讨论"],
          teachingFlowNotes: "- 完成 2 道图像与系数综合题",
        },
        challenge: {
          objectives: ["探索抛物线与一次函数面积最值"],
          teachingFlowNotes: "- 构造生活抛物线建模题",
        },
      },
      exercises: [
        { level: "foundation", prompt: "将 y=x²-4x+3 化为顶点式", hint: "先配平一次项系数一半的平方" },
      ],
      notes: richMarkdown,
    };

    const model = buildLessonPlanPrintModel(source);
    expect(model.isRichDocument).toBe(true);
    expect(model.objectivesHtml).toEqual([]);
    expect(model.keyPointsHtml).toEqual([]);
    expect(model.difficultPointsHtml).toEqual([]);
    expect(model.teachingFlow).toEqual([]);
    expect(model.notesHtml).toBe("");

    // 富文本正文无损保留表格、任务清单、引用块、自定义章节与行内格式
    expect(model.richBodyHtml).toContain("<table>");
    expect(model.richBodyHtml).toContain("<th><p>核心板书</p></th>");
    expect(model.richBodyHtml).toContain('data-type="taskList"');
    expect(model.richBodyHtml).toContain('data-checked="true"');
    expect(model.richBodyHtml).toContain('data-checked="false"');
    expect(model.richBodyHtml).toContain("<blockquote>");
    expect(model.richBodyHtml).toContain("<u>一提二配三化简</u>");
    expect(model.richBodyHtml).toContain("<s>不要直接背结论</s>");
    expect(model.richBodyHtml).toContain("<h2>三、教学反思</h2>");

    // 富文本未包含分层设计与练习章节时，补充输出分层与练习
    expect(model.layeredTiers.map((t) => t.label)).toEqual(["基础层", "进阶层", "挑战层"]);
    expect(model.exercises).toHaveLength(1);

    const fullHtml = buildLessonPlanPrintDocumentHtml(model);
    expect(fullHtml).toContain("初三(2)班");
    expect(fullHtml).toContain("九年级");
    expect(fullHtml).toContain("45 分钟");
    expect(fullHtml).not.toContain("旧结构化目标——不应在富文本模式下重复渲染");
    expect(fullHtml).not.toContain("旧结构化流程——不应重复渲染");
    expect(fullHtml).not.toContain("triedu:rich-doc");
  });

  it("未保存草稿同步构造打印快照：完整输出元信息、目标、重难点、分层教学设计与课堂练习并自动去重", () => {
    const sharedFoundationText = "• 先练系数 a=1 的顶点式配方\n• 列表描点画草图";
    const draftSource: LessonPlanPrintSource = {
      topic: "未保存草稿：勾股定理的逆定理",
      subject: "数学",
      gradeLevel: 8,
      className: "八年级(1)班",
      durationMinutes: 40,
      objectives: ["理解勾股定理逆定理的几何意义", "能判断三角形是否为直角三角形"],
      keyPoints: ["勾股数识别", "逆定理证明思路"],
      difficultPoints: ["构造全等直角三角形辅助线"],
      teachingFlow: [
        {
          phase: "主课堂推进",
          durationMinutes: 40,
          activity: "【导入 5min】古埃及打结绳子实验\n【新授 20min】验证 3-4-5 三角形",
        },
      ],
      layeredPlan: {
        basic: { objectives: [], teachingFlowNotes: sharedFoundationText },
        standard: { objectives: [], teachingFlowNotes: "• 结合网格求格点三角形角度" },
        challenge: { objectives: [], teachingFlowNotes: "• 探究空间长方体最短路径展开图" },
      },
      exercises: [
        // 与基础层完全一致的旧保存副本应自动去重
        { level: "foundation", prompt: sharedFoundationText, hint: "夯实核心概念" },
        // 独立课堂练习应保留
        {
          level: "challenge",
          prompt: "已知三边长为 5, 12, 13，求最长边上的高。",
          hint: "先判定直角，再用等面积法",
        },
      ],
      // 与 teachingFlow[0].activity 完全一致时不应重复打印
      notes: "【导入 5min】古埃及打结绳子实验\n【新授 20min】验证 3-4-5 三角形",
    };

    const model = buildLessonPlanPrintModel(draftSource);
    expect(model.isRichDocument).toBe(false);
    expect(model.meta).toEqual({
      topic: "未保存草稿：勾股定理的逆定理",
      subject: "数学",
      gradeLabel: "八年级",
      durationMinutes: 40,
      className: "八年级(1)班",
    });
    expect(model.objectivesHtml).toHaveLength(2);
    expect(model.keyPointsHtml).toHaveLength(2);
    expect(model.difficultPointsHtml).toEqual(["构造全等直角三角形辅助线"]);
    expect(model.teachingFlow).toHaveLength(1);
    expect(model.notesHtml).toBe("");
    expect(model.layeredTiers.map((t) => t.label)).toEqual(["基础层", "进阶层", "挑战层"]);
    // 去重后仅保留独立课堂练习
    expect(model.exercises).toHaveLength(1);
    expect(model.exercises[0].promptHtml).toContain("最长边上的高");

    const html = buildLessonPlanPrintDocumentHtml(model);
    expect(html).toContain("未保存草稿：勾股定理的逆定理");
    expect(html).toContain("分层教学设计");
    expect(html).toContain("基础层");
    expect(html).toContain("进阶层");
    expect(html).toContain("挑战层");
    expect(html).toContain("课堂练习与作业设计");
  });

  it("严格转义所有 XSS 与原始 HTML 注入载荷（标题、目标、富文本正文、表格、分层设计与练习）", () => {
    const xssSource: LessonPlanPrintSource = {
      topic: '<script>alert("topic")</script>安全教案',
      subject: '<img src=x onerror="alert(1)">数学',
      gradeLevel: 9,
      className: '<b>九(1)班</b>',
      durationMinutes: 45,
      objectives: ['<svg onload=alert(1)>理解函数概念'],
      keyPoints: ['<u onclick="alert(1)">重点</u>'],
      difficultPoints: ['<iframe src="javascript:alert(1)"></iframe>'],
      teachingFlow: [],
      layeredPlan: {
        basic: {
          objectives: ['<a href="javascript:alert(1)">点击</a>'],
          teachingFlowNotes: '<img src=x onerror=alert(2)> 基础练习',
        },
        standard: null,
        challenge: null,
      },
      exercises: [
        {
          level: "standard",
          prompt: '<script>evil()</script> 求解方程',
          hint: '<div onmouseover="steal()">提示</div>',
        },
      ],
      notes: withRichDocMarker(
        [
          '## 教学流程 <script>alert("h2")</script>',
          "",
          '| 栏位 | 内容 |',
          '| --- | --- |',
          '| 注入 | <img src=x onerror=alert(3)> |',
          "",
          '- [ ] <u onclick="alert(4)">带属性下划线应转义</u> 与 <u>安全下划线</u>',
        ].join("\n"),
      ),
    };

    const model = buildLessonPlanPrintModel(xssSource);
    const html = buildLessonPlanPrintDocumentHtml(model);

    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img ");
    expect(html).not.toContain("<svg ");
    expect(html).not.toContain("<iframe ");
    expect(html).not.toMatch(/<[a-z][^>]*\bon[a-z]+\s*=/i);
    expect(html).not.toMatch(/<[a-z][^>]*javascript:/i);

    // 确认危险标签以转义实体保留文本可读性，且合法无属性 <u> 保留
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("&lt;img src=x onerror=alert(3)&gt;");
    expect(html).toContain("&lt;u onclick=&quot;alert(4)&quot;&gt;");
    expect(html).toContain("<u>安全下划线</u>");
  });

  it("备课室视图与印刷样式表契约完整，且不影响屏幕态全局隐藏滚动条规则", () => {
    const viewSrc = readClient("features/teacher/TeacherLessonPrepView.tsx");
    const themeCss = readClient("styles/tri-edu-theme.css");
    const looseleafCss = readClient("styles/looseleaf.css");

    // 备课室工具栏与打印容器
    expect(viewSrc).toContain("打印讲义 / PDF");
    expect(viewSrc).toContain('data-testid="lesson-prep-print-btn"');
    expect(viewSrc).toContain("window.print()");
    expect(viewSrc).toContain("buildLessonPlanPrintModel");
    expect(viewSrc).toContain("lesson-plan-print-only");
    expect(viewSrc).toContain("print-hidden");
    expect(viewSrc).toContain("flushSync");

    // @media print 高对比度排版、表格边框、任务清单复选框、分页规则
    expect(themeCss).toContain("@media print");
    expect(themeCss).toContain(".lesson-plan-print-only");
    expect(themeCss).toContain(".lesson-rich-prose table");
    expect(themeCss).toContain("border-collapse: collapse");
    expect(themeCss).toContain('li[data-type="taskItem"]');
    expect(themeCss).toContain("break-inside: avoid");
    expect(themeCss).toContain("break-after: avoid");

    // PR #294 全局隐藏滚动条规则保持完好
    expect(looseleafCss).toMatch(/scrollbar-width:\s*none;/);
    expect(themeCss).not.toMatch(/scrollbar-width:\s*(?:thin|auto)/i);
  });
});
