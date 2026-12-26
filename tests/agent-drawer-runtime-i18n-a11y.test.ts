import fs from "node:fs";
import path from "node:path";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  extractRunReasoning,
  extractRunSources,
  extractRunToolCalls,
  filterResidualTraceSteps,
} from "../src/client/components/agent/agentRunSteps";
import { AgentCardActionBar } from "../src/client/components/agent/AgentCardActionBar";
import {
  AgentManualEntityPicker,
  AgentMentionPopover,
  AgentSlashCommandPopover,
  getMentionOptionId,
  getSlashOptionId,
} from "../src/client/components/agent/AgentComposerPopovers";
import { AgentExecutionTrace } from "../src/client/components/agent/AgentExecutionTrace";
import ApprovalAndReminderCard from "../src/client/components/agent/cards/ApprovalAndReminderCard";
import AssignmentGradingCard from "../src/client/components/agent/cards/AssignmentGradingCard";
import GradebookDistributionCard from "../src/client/components/agent/cards/GradebookDistributionCard";
import KnowledgeGraphMiniCard from "../src/client/components/agent/cards/KnowledgeGraphMiniCard";
import PracticeAndMistakeCard from "../src/client/components/agent/cards/PracticeAndMistakeCard";
import SocraticTutorEntryCard from "../src/client/components/agent/cards/SocraticTutorEntryCard";
import TimetableConflictPreviewCard from "../src/client/components/agent/cards/TimetableConflictPreviewCard";
import { ChatComposer } from "../src/client/components/chat/ChatComposer";
import { I18nProvider } from "../src/client/i18n/context";
import { en } from "../src/client/i18n/dictionaries/en";
import type { SlashCommandItem } from "../src/client/lib/composer-commands";
import type { GlobalSearchGroup, GlobalSearchItem } from "../src/client/lib/search-api";
import type { AgentResultCard, AgentRunItem, AgentRunStepItem, AgentRunStepType } from "../src/shared/types";

const CJK_REGEX = /[\u4e00-\u9fff]/;

function readSource(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), "utf-8");
}

function renderEn(node: React.ReactElement): string {
  return renderToStaticMarkup(
    createElement(I18nProvider, { initialLocale: "en", initialDictionary: en, children: node }),
  );
}

function makeStep(overrides: Omit<Partial<AgentRunStepItem>, "stepType"> & { stepType?: string }): AgentRunStepItem {
  return {
    id: overrides.id ?? "st_1",
    runId: overrides.runId ?? "run_1",
    seq: overrides.seq ?? 1,
    stepType: (overrides.stepType ?? "plan") as AgentRunStepType,
    title: overrides.title ?? "step",
    payload: overrides.payload ?? {},
    createdAt: overrides.createdAt ?? "2026-12-26T10:00:00Z",
  };
}

function makeRun(overrides?: Partial<AgentRunItem>): AgentRunItem {
  return {
    id: "run_1",
    sessionId: "sess_1",
    schoolId: "sch_1",
    userId: "u_1",
    role: "teacher",
    studentId: null,
    status: "completed",
    provider: "openai",
    model: "gpt-4o",
    locale: "en",
    inputMessage: "Check gradebook",
    finalOutput: "Done",
    resultCards: [],
    errorCode: null,
    errorMessage: null,
    lastSeq: 6,
    heartbeatAt: "2026-12-26T10:00:00Z",
    timeoutAt: "2026-12-26T10:03:00Z",
    startedAt: "2026-12-26T10:00:00Z",
    completedAt: "2026-12-26T10:00:10Z",
    createdAt: "2026-12-26T10:00:00Z",
    updatedAt: "2026-12-26T10:00:10Z",
    ...overrides,
  };
}

describe("Agent Drawer Runtime Removal & Trace Deduplication", () => {
  it("filters out covered trace steps while retaining residual confirmation and error steps", () => {
    const steps: AgentRunStepItem[] = [
      makeStep({ id: "s1", seq: 1, stepType: "thinking", title: "Analyzing query", payload: { thought: "Inspecting class" } }),
      makeStep({ id: "s2", seq: 2, stepType: "plan", title: "Planning", payload: { summary: "Fetch gradebook" } }),
      makeStep({ id: "s3", seq: 3, stepType: "tool_call", title: "Calling tool", payload: { toolName: "get_gradebook", args: { classId: "c1" } } }),
      makeStep({ id: "s4", seq: 4, stepType: "tool_result", title: "Tool done", payload: { toolName: "get_gradebook", ok: true, durationMs: 42 } }),
      makeStep({ id: "s5", seq: 5, stepType: "assistant_delta", title: "Delta", payload: { text: "Hello" } }),
      makeStep({ id: "s6", seq: 6, stepType: "result_card", title: "Card", payload: {} }),
    ];

    expect(extractRunReasoning(steps)).toContain("Inspecting class");
    expect(extractRunToolCalls(steps)).toHaveLength(1);
    expect(extractRunSources(makeRun())).toHaveLength(0);
    expect(filterResidualTraceSteps(steps)).toEqual([]);

    // When excludeCoveredSteps=true and only covered steps exist, AgentExecutionTrace renders nothing
    const emptyTraceHtml = renderToStaticMarkup(
      createElement(AgentExecutionTrace, {
        status: "completed",
        steps,
        excludeCoveredSteps: true,
      }),
    );
    expect(emptyTraceHtml).toBe("");

    // Default behavior (excludeCoveredSteps=false) preserves direct debug trace rendering
    const fullTraceHtml = renderToStaticMarkup(
      createElement(AgentExecutionTrace, {
        status: "completed",
        steps,
        defaultExpanded: true,
      }),
    );
    expect(fullTraceHtml).toContain("Calling tool");

    // Residual confirmation_required / error steps ARE rendered even when excludeCoveredSteps=true
    const withResidual: AgentRunStepItem[] = [
      ...steps,
      makeStep({
        id: "s7",
        seq: 7,
        stepType: "confirmation_required",
        title: "Approval needed before publishing",
        payload: { confirmationId: "conf_1", action: "publish" },
      }),
      makeStep({
        id: "s8",
        seq: 8,
        stepType: "error",
        title: "Upstream timeout",
        payload: { code: "TIMEOUT" },
      }),
    ];
    const residual = filterResidualTraceSteps(withResidual);
    expect(residual.map((s) => s.stepType)).toEqual(["confirmation_required", "error"]);

    const residualHtml = renderToStaticMarkup(
      createElement(AgentExecutionTrace, {
        status: "awaiting_confirmation",
        steps: withResidual,
        excludeCoveredSteps: true,
        defaultExpanded: true,
      }),
    );
    expect(residualHtml).toContain("Approval needed before publishing");
    expect(residualHtml).toContain("Upstream timeout");
    expect(residualHtml).not.toContain("Calling tool");
  });

  it("removes AssistantRuntimeProvider and deduplicates trace rendering in GlobalAgentDrawer", () => {
    const drawerSrc = readSource("src/client/components/agent/GlobalAgentDrawer.tsx");
    expect(drawerSrc).not.toContain("AssistantRuntimeProvider");
    expect(drawerSrc).not.toContain("useAgentExternalStoreRuntime");
    expect(drawerSrc).not.toContain('data-assistant-runtime="external-store"');
    expect(drawerSrc).toContain("filterResidualTraceSteps");
    expect(drawerSrc).toContain("excludeCoveredSteps");
  });
});

describe("Agent Cards & Action Bar Bilingual (en) i18n & Contrast Tokens", () => {
  it("renders AgentCardActionBar in English with zero hardcoded CJK characters", () => {
    const html = renderEn(
      createElement(AgentCardActionBar, {
        card: {
          cardId: "card_en_bar",
          cardType: "generic",
          title: "Class Overview",
          summary: "Average score 88%",
          targetTab: "classes",
          actions: [
            { id: "a1", label: "Open class", kind: "navigate", payload: { targetTab: "classes" } },
            { id: "a2", label: "Review draft", kind: "draft_prompt", payload: { prompt: "Review draft" } },
          ],
          followUpChips: [
            { id: "f1", label: "Summarize weak topics", prompt: "Summarize weak topics" },
          ],
        },
        onAction: () => {},
        onFollowUp: () => {},
      }),
    );

    expect(html).toContain("Open class");
    expect(html).toContain("Review draft");
    expect(html).toContain("Summarize weak topics");
    expect(html).not.toMatch(CJK_REGEX);
  });

  it("renders all 7 specialized agent cards in English with zero hardcoded CJK UI chrome", () => {
    const cases: Array<{ name: string; el: React.ReactElement; expectedText: string }> = [
      {
        name: "ApprovalAndReminderCard",
        el: createElement(ApprovalAndReminderCard, {
          card: {
            cardId: "c_appr",
            cardType: "approval",
            title: "Leave Approval",
            summary: "1 pending request",
            uiPayload: {
              leaves: [
                {
                  requestId: "req_1",
                  studentName: "Alice Lin",
                  leaveType: "sick",
                  reason: "Medical leave",
                  startDate: "2026-12-27",
                  endDate: "2026-12-27",
                  status: "pending",
                },
              ],
            },
          } satisfies AgentResultCard,
        }),
        expectedText: "1 leaves",
      },
      {
        name: "AssignmentGradingCard",
        el: createElement(AssignmentGradingCard, {
          card: {
            cardId: "c_grade",
            cardType: "assignment_grading_list",
            title: "Quadratic Functions Homework",
            summary: "2 submissions",
            uiPayload: {
              assignmentId: "asg_1",
              maxScore: 100,
              submissions: [
                { submissionId: "s1", studentName: "Alice Lin", status: "submitted" },
                { submissionId: "s2", studentName: "Bob Chen", status: "graded", score: 92 },
              ],
            },
          } satisfies AgentResultCard,
        }),
        expectedText: "To Grade",
      },
      {
        name: "GradebookDistributionCard",
        el: createElement(GradebookDistributionCard, {
          card: {
            cardId: "c_gb",
            cardType: "gradebook_analytics",
            title: "Midterm Score Distribution",
            summary: "Class average 84%",
            uiPayload: {
              averagePercent: 84,
              passRatePercent: 92,
              bands: [
                { key: "a", label: "90-100", count: 10, percent: 33, tone: "success" },
                { key: "b", label: "80-89", count: 12, percent: 40, tone: "info" },
              ],
            },
          } satisfies AgentResultCard,
        }),
        expectedText: "Avg 84%",
      },
      {
        name: "KnowledgeGraphMiniCard",
        el: createElement(KnowledgeGraphMiniCard, {
          card: {
            cardId: "c_kg",
            cardType: "knowledge_graph",
            title: "Algebra Mastery",
            summary: "2 weak points",
            uiPayload: {
              summary: { masteredCount: 5, weakCount: 2 },
              nodes: [
                { id: "n1", nameZh: "Quadratic Formula", pKnow: 0.45, masteryBand: "weak", mistakeCount: 3 },
                { id: "n2", nameZh: "Linear Slope", pKnow: 0.9, masteryBand: "mastered", mistakeCount: 0 },
              ],
            },
          } satisfies AgentResultCard,
        }),
        expectedText: "mastered",
      },
      {
        name: "PracticeAndMistakeCard",
        el: createElement(PracticeAndMistakeCard, {
          card: {
            cardId: "c_prac",
            cardType: "weak_point_practice",
            title: "Quadratic Practice",
            summary: "1 question",
            uiPayload: {
              mode: "practice",
              questions: [
                {
                  id: "q1",
                  index: 1,
                  prompt: "If y = 2x + 1, what is y when x = 3?",
                  options: ["A. 5", "B. 7"],
                  referenceAnswer: "B. 7",
                },
              ],
            },
          } satisfies AgentResultCard,
        }),
        expectedText: "Practice · 1 Qs",
      },
      {
        name: "SocraticTutorEntryCard",
        el: createElement(SocraticTutorEntryCard, {
          card: {
            cardId: "c_soc",
            cardType: "socratic_tutor",
            title: "Socratic Guidance",
            summary: "Step-by-step hint",
            items: [{ title: "Completing the Square", subtitle: "Step 1 hint ready" }],
          } satisfies AgentResultCard,
        }),
        expectedText: "Ready",
      },
      {
        name: "TimetableConflictPreviewCard",
        el: createElement(TimetableConflictPreviewCard, {
          card: {
            cardId: "c_tt",
            cardType: "timetable",
            title: "Timetable Conflict Preview",
            summary: "1 conflict detected",
            uiPayload: {
              conflictCount: 1,
              days: [
                {
                  dayOfWeek: "Mon",
                  slots: [
                    {
                      id: "sl_1",
                      dayOfWeek: "Mon",
                      startTime: "08:00",
                      endTime: "08:45",
                      subject: "Physics",
                      teacherName: "Mr. Wang",
                      room: "Lab 201",
                      hasConflict: true,
                    },
                  ],
                },
              ],
              conflictsByType: {
                teacher: [
                  {
                    type: "teacher",
                    dayOfWeek: "Mon",
                    startTime: "08:00",
                    endTime: "08:45",
                    entityLabel: "Mr. Wang",
                    conflictingSubject: "Physics",
                  },
                ],
              },
            },
          } satisfies AgentResultCard,
        }),
        expectedText: "Mon",
      },
    ];

    for (const c of cases) {
      const html = renderEn(c.el);
      expect(html, `${c.name} should contain "${c.expectedText}"`).toContain(c.expectedText);
      expect(html, `${c.name} must not leak hardcoded CJK UI strings in English mode`).not.toMatch(CJK_REGEX);
    }
  });

  it("uses --role-primary-ink instead of hardcoded text-white on primary buttons in agent cards", () => {
    const cardsDir = path.resolve(process.cwd(), "src/client/components/agent/cards");
    const files = fs.readdirSync(cardsDir).filter((f) => f.endsWith(".tsx"));
    expect(files.length).toBeGreaterThanOrEqual(7);

    for (const file of files) {
      const content = fs.readFileSync(path.join(cardsDir, file), "utf-8");
      expect(content, `${file} must not use bg-[var(--role-primary)] text-white`).not.toContain(
        "bg-[var(--role-primary)] text-white",
      );
    }

    const gradingHtml = renderEn(
      createElement(AssignmentGradingCard, {
        card: {
          cardId: "c_grade_contrast",
          cardType: "assignment_grading_list",
          title: "Homework",
          uiPayload: {
            assignmentId: "asg_2",
            submissions: [{ submissionId: "s1", studentName: "Alice", status: "submitted" }],
          },
        },
      }),
    );
    expect(gradingHtml).toContain("text-[var(--role-primary-ink)]");
  });
});

describe("Agent Drawer, Grading Card & Popovers WAI-ARIA Keyboard Accessibility", () => {
  it("binds tablist/tab/tabpanel ARIA attributes and roving tabIndex in AssignmentGradingCard", () => {
    const html = renderEn(
      createElement(AssignmentGradingCard, {
        card: {
          cardId: "c_grade_a11y",
          cardType: "assignment_grading_list",
          title: "Homework",
          uiPayload: {
            assignmentId: "asg_a11y",
            submissions: [
              { submissionId: "s1", studentName: "Alice", status: "submitted" },
              { submissionId: "s2", studentName: "Bob", status: "graded", score: 95 },
            ],
          },
        },
      }),
    );

    expect(html).toContain('role="tablist"');
    expect(html).toContain('role="tab"');
    expect(html).toContain('aria-selected="true"');
    expect(html).toContain('tabindex="0"');
    expect(html).toContain('tabindex="-1"');
    expect(html).toContain('role="tabpanel"');

    const controlsMatch = html.match(/aria-controls="([^"]+)"/);
    expect(controlsMatch).not.toBeNull();
    const panelId = controlsMatch![1];
    expect(html).toContain(`id="${panelId}"`);

    const activeTabIdMatch = html.match(
      /id="([^"]+)"[^>]*role="tab"[^>]*aria-selected="true"|role="tab"[^>]*id="([^"]+)"[^>]*aria-selected="true"/,
    );
    const activeTabId = activeTabIdMatch?.[1] ?? activeTabIdMatch?.[2];
    expect(activeTabId).toBeTruthy();
    expect(html).toContain(`aria-labelledby="${activeTabId}"`);

    const gradingSrc = readSource("src/client/components/agent/cards/AssignmentGradingCard.tsx");
    expect(gradingSrc).toContain("ArrowLeft");
    expect(gradingSrc).toContain("ArrowRight");
    expect(gradingSrc).toContain("Home");
    expect(gradingSrc).toContain("End");
  });

  it("implements WAI-ARIA tablist/tabpanel keyboard navigation in GlobalAgentDrawer desktop & mobile headers", () => {
    const drawerSrc = readSource("src/client/components/agent/GlobalAgentDrawer.tsx");
    expect(drawerSrc).toContain("handleSubViewTabKeyDown");
    expect(drawerSrc).toContain("agent-subview-tab-desktop-");
    expect(drawerSrc).toContain("agent-subview-tab-mobile-");
    expect(drawerSrc).toContain("agent-subview-panel-chat");
    expect(drawerSrc).toContain("agent-subview-panel-tasks");
    expect(drawerSrc).toContain("agent-subview-panel-audit");
    expect(drawerSrc).toContain('role="tabpanel"');
    expect(drawerSrc).toContain("aria-labelledby");
    expect(drawerSrc).toContain("aria-controls");
    expect(drawerSrc).toContain("ArrowLeft");
    expect(drawerSrc).toContain("ArrowRight");
    expect(drawerSrc).toContain("Home");
    expect(drawerSrc).toContain("End");
  });

  it("wires listbox/option IDs, aria-activedescendant, and safeScrollIntoView across composer popovers and ChatComposer", () => {
    const mentionItems: GlobalSearchItem[] = [
      {
        entityType: "student",
        id: "stu_1",
        title: "Alice",
        subtitle: "Grade 8",
        targetTab: "students",
      },
      {
        entityType: "class",
        id: "cls_1",
        title: "Class 1",
        subtitle: "Math",
        targetTab: "classes",
      },
    ];
    const mentionGroups: GlobalSearchGroup[] = [
      { entityType: "student", items: [mentionItems[0]] },
      { entityType: "class", items: [mentionItems[1]] },
    ];
    const mentionHtml = renderToStaticMarkup(
      createElement(AgentMentionPopover, {
        query: "Al",
        groups: mentionGroups,
        flatItems: mentionItems,
        activeIndex: 1,
        loading: false,
        error: null,
        attachedEntityKeys: new Set<string>(),
        locale: "en",
        listboxId: "drawer-mention-listbox",
        optionIdPrefix: "drawer-mention-option",
        onSelect: () => {},
        onHighlight: () => {},
        onClose: () => {},
      }),
    );
    const expectedMentionActiveId = getMentionOptionId("drawer-mention-option", mentionItems[1]);
    expect(mentionHtml).toContain('id="drawer-mention-listbox"');
    expect(mentionHtml).toContain('role="listbox"');
    expect(mentionHtml).toContain(`id="${expectedMentionActiveId}"`);
    expect(mentionHtml).toContain('aria-selected="true"');

    const slashItems: SlashCommandItem[] = [
      {
        id: "grade",
        command: "grade",
        commandEn: "grade",
        roles: ["teacher"],
        keywords: ["grade"],
        labelZh: "批改作业",
        labelEn: "Grade homework",
        descriptionZh: "打开待批改作业列表",
        descriptionEn: "Open grading list",
        templateZh: "请帮我查看待批改作业",
        templateEn: "Help me review pending grading",
      },
      {
        id: "mistake",
        command: "mistake",
        commandEn: "mistake",
        roles: ["student"],
        keywords: ["mistake"],
        labelZh: "错题复习",
        labelEn: "Review mistakes",
        descriptionZh: "查看薄弱错题",
        descriptionEn: "Open mistakes",
        templateZh: "帮我整理错题",
        templateEn: "Review my mistakes",
      },
    ];
    const slashHtml = renderToStaticMarkup(
      createElement(AgentSlashCommandPopover, {
        query: "g",
        commands: slashItems,
        activeIndex: 0,
        locale: "en",
        listboxId: "drawer-slash-listbox",
        optionIdPrefix: "drawer-slash-option",
        onSelect: () => {},
        onHighlight: () => {},
        onClose: () => {},
      }),
    );
    const expectedSlashActiveId = getSlashOptionId("drawer-slash-option", slashItems[0]);
    expect(slashHtml).toContain('id="drawer-slash-listbox"');
    expect(slashHtml).toContain(`id="${expectedSlashActiveId}"`);

    const pickerHtml = renderToStaticMarkup(
      createElement(AgentManualEntityPicker, {
        open: true,
        locale: "en",
        attachedEntityKeys: new Set<string>(),
        onAttachEntity: () => {},
        onClose: () => {},
      }),
    );
    expect(pickerHtml).toContain('role="combobox"');
    expect(pickerHtml).toContain('aria-expanded="true"');
    expect(pickerHtml).toContain("aria-controls=");

    const composerHtml = renderToStaticMarkup(
      createElement(ChatComposer, {
        value: "@Al",
        onChange: () => {},
        onSubmit: () => {},
        placeholder: "Ask anything",
        sendLabel: "Send",
        sendingLabel: "Sending...",
        ariaExpanded: true,
        ariaControls: "drawer-mention-listbox",
        ariaActiveDescendant: expectedMentionActiveId,
      }),
    );
    expect(composerHtml).toContain('aria-expanded="true"');
    expect(composerHtml).toContain('aria-controls="drawer-mention-listbox"');
    expect(composerHtml).toContain(`aria-activedescendant="${expectedMentionActiveId}"`);

    const popoversSrc = readSource("src/client/components/agent/AgentComposerPopovers.tsx");
    expect(popoversSrc).toContain("safeScrollIntoView");
    expect(popoversSrc).not.toMatch(/\.scrollIntoView\s*\(/);
  });
});
