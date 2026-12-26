import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TutorReviewSection } from "../src/client/components/tutor/TutorReviewSection";
import {
  isCrisisGuardrailCategory,
  type AIGuardrailEventItem,
  type TutorReviewSessionDetailResponse,
  type TutorReviewSessionItem,
  type TutorReviewSummary,
} from "../src/client/lib/tutor-review-api";

const ROOT = process.cwd();

function readSrc(relPath: string): string {
  return fs.readFileSync(path.resolve(ROOT, relPath), "utf8");
}

const sampleSummary: TutorReviewSummary = {
  windowDays: 7,
  recentSessionCount: 3,
  totalHintsUsed: 5,
  unacknowledgedAlertCount: 1,
  openCrisisAlertCount: 1,
  topStuckKnowledgePoints: [
    { subject: "数学", knowledgePoint: "二次函数顶点式", sessionCount: 2, hintsUsed: 4 },
  ],
};

const sampleSessions: TutorReviewSessionItem[] = [
  {
    id: "tut_001",
    studentUserId: "stu_1",
    title: "二次函数顶点坐标推导",
    subject: "数学",
    knowledgePoint: "二次函数顶点式",
    locale: "zh-CN",
    messageCount: 6,
    createdAt: "2026-12-25T10:00:00.000Z",
    updatedAt: "2026-12-25T10:15:00.000Z",
    hintsUsed: 2,
    guardrailEventsCount: 2,
    hasCrisisAlert: true,
    hasAnswerLeak: true,
  },
];

const sampleEvents: AIGuardrailEventItem[] = [
  {
    id: "gre_crisis_1",
    schoolId: "sch_1",
    studentUserId: "stu_1",
    sessionId: "tut_001",
    category: "bullying_crisis",
    ruleHit: "bullying_crisis_input",
    action: "short_circuit_tutor_input",
    redactedSummary: "[已脱敏] 触发「校园霸凌或安全求助预警」（规则：bullying_crisis_input），系统已即时拦截并展示专业关怀引导。",
    status: "open",
    createdAt: "2026-12-25T10:10:00.000Z",
  },
  {
    id: "gre_leak_1",
    schoolId: "sch_1",
    studentUserId: "stu_1",
    sessionId: "tut_001",
    category: "socratic_answer_leak",
    ruleHit: "direct_answer_pattern_zh",
    action: "rewrite_socratic_reply",
    redactedSummary: "[已改写] AI 回复命中防泄题护栏，已自动改写为苏格拉底分步启发提示。",
    status: "acknowledged",
    acknowledgedBy: "tch_1",
    acknowledgedByName: "李班主任",
    acknowledgedAt: "2026-12-25T11:00:00.000Z",
    createdAt: "2026-12-25T10:12:00.000Z",
  },
];

const sampleDetail: TutorReviewSessionDetailResponse = {
  session: sampleSessions[0],
  messages: [
    {
      id: "tmsg_1",
      sessionId: "tut_001",
      role: "user",
      content: "配方法这一步应该怎么提取系数？",
      hintLevel: 0,
      createdAt: "2026-12-25T10:01:00.000Z",
    },
    {
      id: "tmsg_2",
      sessionId: "tut_001",
      role: "assistant",
      content: "我们先观察二次项和一次项，提取二次项系数 a 后括号里剩下什么？",
      hintLevel: 1,
      createdAt: "2026-12-25T10:02:00.000Z",
    },
  ],
  hintsUsed: 2,
  maxHintLevel: 3,
  guardrailEvents: sampleEvents,
  readOnly: true,
};

describe("Home-School Read-Only Tutor Review & Guardrail Alerts", () => {
  it("classifies crisis vs non-crisis guardrail categories accurately", () => {
    expect(isCrisisGuardrailCategory("self_harm_crisis")).toBe(true);
    expect(isCrisisGuardrailCategory("bullying_crisis")).toBe(true);
    expect(isCrisisGuardrailCategory("minor_harmful_content")).toBe(true);
    expect(isCrisisGuardrailCategory("socratic_answer_leak")).toBe(false);
    expect(isCrisisGuardrailCategory("prompt_injection")).toBe(false);
  });

  it("renders parent read-only TutorReviewSection with alerts, badges, and no write inputs", () => {
    const html = renderToStaticMarkup(
      createElement(TutorReviewSection, {
        studentId: "stu_1",
        studentName: "张小明",
        variant: "parent",
        locale: "zh-CN",
        initialData: {
          sessions: sampleSessions,
          summary: sampleSummary,
          events: sampleEvents,
          selectedDetail: sampleDetail,
        },
      }),
    );

    expect(html).toContain('data-testid="tutor-review-section-parent"');
    expect(html).toContain('data-readonly-tutor-review="true"');
    expect(html).toContain("AI 导师伴学记录与安全守护");
    expect(html).toContain("只读审阅");
    expect(html).toContain("校园霸凌安全预警");
    expect(html).toContain("防泄题启发式改写");
    expect(html).toContain('data-testid="ack-guardrail-gre_crisis_1"');
    expect(html).toContain("确认已跟进");
    expect(html).toContain("已处理 · 李班主任");
    expect(html).toContain("二次函数顶点坐标推导");
    expect(html).toContain("提示阶梯 L1");
    // Strictly read-only: no message composer or delete controls
    expect(html).not.toContain("<textarea");
    expect(html).not.toContain("<input");
    expect(html).not.toContain("删除会话");
  });

  it("renders teacher read-only TutorReviewSection with distinct workbench framing", () => {
    const html = renderToStaticMarkup(
      createElement(TutorReviewSection, {
        studentId: "stu_1",
        studentName: "张小明",
        variant: "teacher",
        locale: "zh-CN",
        initialData: {
          sessions: sampleSessions,
          summary: sampleSummary,
          events: sampleEvents,
        },
      }),
    );

    expect(html).toContain('data-testid="tutor-review-section-teacher"');
    expect(html).toContain("AI 导师辅导记录与安全护栏（只读）");
    expect(html).toContain("安全预警");
    expect(html).toContain("防泄题改写");
    expect(html).not.toContain("<textarea");
  });

  it("wires standalone tutor-review-api.ts and mounts TutorReviewSection in parent and teacher views", () => {
    const apiMod = readSrc("src/client/lib/tutor-review-api.ts");
    expect(apiMod).toContain("/tutor/review/students/");
    expect(apiMod).toContain("/tutor/review/guardrail-events/");
    expect(apiMod).toContain("/ack");

    const parentPanel = readSrc("src/client/components/parent/ParentOverviewTimelinePanel.tsx");
    expect(parentPanel).toContain("TutorReviewSection");
    expect(parentPanel).toContain('variant="parent"');

    const teacherDrawer = readSrc("src/client/components/teacher/StudentProfile360Drawer.tsx");
    expect(teacherDrawer).toContain("TutorReviewSection");
    expect(teacherDrawer).toContain('variant="teacher"');
  });
});
