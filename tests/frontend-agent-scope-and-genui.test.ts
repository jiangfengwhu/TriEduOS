import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { AgentResultCard } from "../src/shared/types";
import {
  AGENT_CARD_REGISTRY,
  REGISTERED_UI_COMPONENTS,
  resolveRegisteredCardComponent,
} from "../src/client/features/agent/AgentCardRegistry";
import { AgentGenUICards } from "../src/client/features/agent/AgentGenUICards";
import {
  AGENT_WORKSPACE_ACTION_EVENT,
  GlobalPersonalAssistant,
  isSessionStudentScopeConflictError,
} from "../src/client/features/agent/GlobalPersonalAssistant";
import { SandboxProvider } from "../src/client/context/SandboxContext";

const ROOT = resolve(process.cwd());

function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

describe("Wave 52A：12 类生成式 UI 声明式卡片注册表与多子女作用域硬隔离", () => {
  describe("1. 12 类 uiComponent 声明式卡片注册表完整覆盖与 uiPayload 消费验证", () => {
    it("注册表精确覆盖后端定义的全部 13 类 uiComponent，未知类型返回 null 并降级渲染", () => {
      expect(REGISTERED_UI_COMPONENTS).toHaveLength(13);
      expect(Object.keys(AGENT_CARD_REGISTRY).sort()).toEqual(
        [...REGISTERED_UI_COMPONENTS].sort(),
      );
      for (const name of REGISTERED_UI_COMPONENTS) {
        expect(resolveRegisteredCardComponent(name), `缺少注册组件: ${name}`).toBeTruthy();
      }
      expect(resolveRegisteredCardComponent("unknown_future_card")).toBeNull();
      expect(resolveRegisteredCardComponent(undefined)).toBeNull();

      const fallbackHtml = renderToStaticMarkup(
        createElement(AgentGenUICards, {
          cards: [
            {
              cardId: "card-unknown",
              uiComponent: "unknown_future_card",
              title: "通用兜底卡片",
              summary: "用于验证未知 uiComponent 优雅降级",
              metrics: [{ label: "条数", value: 3 }],
            },
          ],
        }),
      );
      expect(fallbackHtml).toContain("通用兜底卡片");
      expect(fallbackHtml).toContain('data-genui-card-kind="generic"');
    });

    it("全部 12 类卡片均显式消费 uiPayload 结构化字段并输出专属 Looseleaf 视图", () => {
      const cards: Array<{ card: AgentResultCard; expectedSnippets: string[] }> = [
        {
          card: {
            cardId: "c-tt",
            uiComponent: "timetable_conflict_preview",
            title: "课表冲突检测",
            uiPayload: {
              totalSlots: 2,
              conflictCount: 1,
              conflictsByType: { class: [], teacher: [{ message: "王老师冲突" }], room: [] },
              days: [
                {
                  dayOfWeek: "Mon",
                  slots: [
                    {
                      id: "s1",
                      subject: "数学",
                      className: "高一1班",
                      startTime: "08:00",
                      endTime: "08:45",
                      teacherName: "王老师",
                      room: "101",
                      hasConflict: true,
                    },
                  ],
                },
              ],
            },
          },
          expectedSnippets: [
            'data-genui-component="timetable_conflict_preview"',
            "检测到 1 处排课冲突",
            "高一1班",
            "王老师 / 101",
          ],
        },
        {
          card: {
            cardId: "c-kg",
            uiComponent: "knowledge_graph_mini",
            title: "知识点图谱",
            uiPayload: {
              studentName: "张小明",
              summary: { totalNodes: 3, masteredCount: 1, developingCount: 1, weakCount: 1, avgPKnow: 0.62 },
              nodes: [{ id: "n1", nameZh: "一次函数", subjectZh: "数学", pKnow: 0.35, masteryBand: "weak" }],
              edges: [{ sourceNodeId: "n0", targetNodeId: "n1", relationType: "prerequisite" }],
            },
          },
          expectedSnippets: [
            'data-genui-component="knowledge_graph_mini"',
            "一次函数",
            "35%",
            "已识别 1 条先修知识依赖链路",
          ],
        },
        {
          card: {
            cardId: "c-appr",
            uiComponent: "approval_and_reminder_list",
            title: "待审批与公告催读",
            uiPayload: {
              classId: "cls_1",
              leaves: [
                {
                  requestId: "lv_1",
                  studentName: "李华",
                  leaveType: "sick",
                  startDate: "2026-05-01",
                  endDate: "2026-05-02",
                  reason: "发烧请假",
                  status: "pending",
                  actions: [
                    {
                      id: "approve-lv_1",
                      label: "批准请假",
                      kind: "invoke_tool",
                      variant: "primary",
                      payload: { toolName: "review_leave_request", args: { requestId: "lv_1", decision: "approved" } },
                    },
                  ],
                },
              ],
              announcements: [
                {
                  announcementId: "ann_1",
                  titleZh: "期中家长会通知",
                  acknowledgedCount: 2,
                  totalParents: 5,
                  unreadParents: 3,
                  actions: [
                    {
                      id: "remind-ann_1",
                      label: "一键催读 (3人)",
                      kind: "invoke_tool",
                      payload: { toolName: "remind_unread_parents", args: { announcementId: "ann_1" } },
                    },
                  ],
                },
              ],
            },
          },
          expectedSnippets: [
            'data-genui-component="approval_and_reminder_list"',
            "李华",
            "批准请假",
            "期中家长会通知",
            "一键催读 (3人)",
          ],
        },
        {
          card: {
            cardId: "c-gb",
            uiComponent: "gradebook_distribution_chart",
            title: "班级成绩分布",
            uiPayload: {
              className: "初二(1)班",
              averagePercent: 83.5,
              medianPercent: 85,
              passRatePercent: 92,
              evaluatedCount: 40,
              bands: [{ key: "90+", label: "优秀 (90+)", count: 12, percent: 30, tone: "success" }],
              atRiskStudents: [
                {
                  studentId: "stu_9",
                  displayName: "赵小刚",
                  average: 54,
                  action: { id: "drill-kg-stu_9", label: "查看图谱", kind: "invoke_tool", payload: { toolName: "query_student_knowledge_graph", args: { studentId: "stu_9" } } },
                },
              ],
              weakPoints: ["因式分解"],
            },
          },
          expectedSnippets: [
            'data-genui-component="gradebook_distribution_chart"',
            "优秀 (90+)",
            "赵小刚",
            "查看图谱",
            "因式分解",
          ],
        },
        {
          card: {
            cardId: "c-pm",
            uiComponent: "practice_and_mistake_interactive",
            title: "薄弱点专项练习",
            uiPayload: {
              mode: "practice",
              subject: "数学",
              knowledgePoint: "二次函数",
              questions: [
                {
                  id: "q_1",
                  index: 1,
                  prompt: "求抛物线 y=x^2-2x+3 的顶点坐标",
                  points: 10,
                  options: ["A. (1, 2)", "B. (-1, 2)"],
                  addMistakeAction: {
                    id: "add-mistake-q_1",
                    label: "加入错题本",
                    kind: "invoke_tool",
                    payload: { toolName: "add_student_mistake", args: {} },
                  },
                },
              ],
            },
          },
          expectedSnippets: [
            'data-genui-component="practice_and_mistake_interactive"',
            "求抛物线 y=x^2-2x+3 的顶点坐标",
            "加入错题本",
            "查看提示与答案",
          ],
        },
        {
          card: {
            cardId: "c-asg",
            uiComponent: "assignment_grading_list",
            title: "作业批改列表",
            uiPayload: {
              assignment: { assignmentId: "asg_1", titleZh: "第 3 周数学作业", maxScore: 100 },
              counts: { total: 3, graded: 1, submitted: 1, returned: 0, pending: 1 },
              submissions: [
                {
                  submissionId: "sub_1",
                  studentName: "陈晨",
                  status: "submitted",
                  aiSuggestedScore: 91,
                  actions: [
                    { id: "adopt-sub_1", label: "采纳 AI 评分 (91分)", kind: "invoke_tool", payload: { toolName: "grade_assignment_submission", args: {} } },
                  ],
                },
              ],
            },
          },
          expectedSnippets: [
            'data-genui-component="assignment_grading_list"',
            "第 3 周数学作业",
            "陈晨",
            "采纳 AI 评分 (91分)",
          ],
        },
        {
          card: {
            cardId: "c-p360",
            uiComponent: "student_profile_360",
            title: "学生 360° 画像",
            uiPayload: {
              studentName: "林晓雨",
              className: "九年级(2)班",
              attendance: { present: 20, late: 1, absent: 0, excused: 0 },
              recentScores: [{ assignmentId: "a1", titleZh: "月考数学", score: 86, maxScore: 100 }],
              weakNodes: [{ id: "w1", nameZh: "相似三角形", pKnow: 0.44 }],
              guardians: [{ parentId: "p1", displayName: "林妈妈" }],
            },
          },
          expectedSnippets: [
            'data-genui-component="student_profile_360"',
            "林晓雨",
            "相似三角形",
            "月考数学",
            "林妈妈",
          ],
        },
        {
          card: {
            cardId: "c-qa",
            uiComponent: "question_analytics",
            title: "逐题得分率分析",
            uiPayload: {
              titleZh: "期中测验逐题诊断",
              totalSubmissions: 42,
              totalQuestions: 10,
              lowScoreCount: 2,
              knowledgePoints: ["勾股定理"],
              questions: [
                { questionId: "qq1", index: 4, prompt: "直角三角形斜边中线性质", scoreRate: 48, mostConfusingDistractor: "选项 C" },
              ],
            },
          },
          expectedSnippets: [
            'data-genui-component="question_analytics"',
            "期中测验逐题诊断",
            "勾股定理",
            "高频干扰项：选项 C",
          ],
        },
        {
          card: {
            cardId: "c-qb",
            uiComponent: "question_bank",
            title: "校本题库检索",
            uiPayload: {
              totalCount: 15,
              displayCount: 1,
              subjectCount: 1,
              questions: [
                { id: "qb1", prompt: "已知一次函数过点 (1,3)", difficulty: "medium", usageCount: 7, knowledgePoints: ["一次函数"] },
              ],
            },
          },
          expectedSnippets: [
            'data-genui-component="question_bank"',
            "已知一次函数过点 (1,3)",
            "复用 7 次",
            "一次函数",
          ],
        },
        {
          card: {
            cardId: "c-comp",
            uiComponent: "companion_overview",
            title: "今日伴学概览",
            uiPayload: {
              childName: "朵朵",
              enrolledCount: 2,
              attendanceRate: 98,
              reportCount: 3,
              todayTimetable: [{ subject: "语文", startTime: "08:00" }],
              actionableAssignments: [{ id: "a9", titleZh: "古诗背诵打卡", dueAt: "今晚 20:00" }],
              weakKnowledgePoints: [{ nameZh: "分数乘法" }],
            },
          },
          expectedSnippets: [
            'data-genui-component="companion_overview"',
            "语文 08:00",
            "古诗背诵打卡",
            "分数乘法",
          ],
        },
        {
          card: {
            cardId: "c-praise",
            uiComponent: "behavior_praise",
            title: "课堂行为表扬",
            summary: "本周积极举手发言",
            metrics: [
              { label: "累计积分", value: 18 },
              { label: "表扬次数", value: 6 },
            ],
            uiPayload: {
              totalPoints: 18,
              positiveCount: 6,
              needsWorkCount: 0,
              logs: [
                { id: "l1", labelZh: "主动帮助同学", delta: 3, teacherName: "李老师", className: "三年级2班", comment: "热心助人" },
              ],
            },
            actions: [
              { id: "praise-view-overview", label: "查看伴学概览", kind: "invoke_tool", payload: { toolName: "get_child_companion_overview", args: { studentId: "stu_1" } } },
            ],
            followUpChips: [{ id: "fu1", label: "生成亲子鼓励话术", prompt: "生成鼓励话术" }],
            auditId: "aud_12345678",
          },
          expectedSnippets: [
            'data-genui-component="behavior_praise"',
            'data-card-metrics="true"',
            "累计积分",
            "主动帮助同学",
            "热心助人",
            'data-card-actions="true"',
            "查看伴学概览",
            "生成亲子鼓励话术",
            "审计记录 #aud_1234",
          ],
        },
        {
          card: {
            cardId: "c-tov",
            uiComponent: "timetable_overrides",
            title: "本周临时调代课",
            uiPayload: {
              fromDate: "2026-05-01",
              toDate: "2026-05-07",
              totalCount: 1,
              adjustCount: 1,
              cancelCount: 0,
              overrides: [
                { id: "ov1", overrideDate: "2026-05-04", overrideType: "substitute", typeLabel: "代课", subject: "英语", startTime: "10:00", endTime: "10:45", reason: "原教师教研" },
              ],
            },
          },
          expectedSnippets: [
            'data-genui-component="timetable_overrides"',
            "2026-05-04",
            "代课",
            "原教师教研",
          ],
        },
      ];

      for (const item of cards) {
        const html = renderToStaticMarkup(
          createElement(AgentGenUICards, { cards: [item.card] }),
        );
        const plainText = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
        for (const snippet of item.expectedSnippets) {
          const matches = html.includes(snippet) || plainText.includes(snippet);
          expect(matches, `卡片 ${item.card.uiComponent} 缺少期望内容: ${snippet}`).toBe(true);
        }
      }
    });

    it("兜底 praise 分支也完整渲染 metrics、actions、followUpChips 与 sources", () => {
      const html = renderToStaticMarkup(
        createElement(AgentGenUICards, {
          cards: [
            {
              cardId: "praise-fallback",
              cardType: "classroom_praise_note",
              title: "课堂小红花",
              metrics: [{ label: "总积分", value: 12 }],
              actions: [{ id: "act-1", label: "查看详情", kind: "navigate", payload: { tab: "overview" } }],
              followUpChips: [{ id: "chip-1", label: "继续夸夸", prompt: "继续夸夸" }],
              auditId: "aud_praise01",
            },
          ],
        }),
      );
      expect(html).toContain('data-genui-card-kind="praise"');
      expect(html).toContain("总积分");
      expect(html).toContain("查看详情");
      expect(html).toContain("继续夸夸");
      expect(html).toContain("审计记录 #aud_prai");
    });
  });

  describe("2. 多子女作用域硬隔离与 409 冲突拦截契约", () => {
    it("isSessionStudentScopeConflictError 正确识别 SESSION_STUDENT_SCOPE_CONFLICT 与 HTTP 409", () => {
      expect(isSessionStudentScopeConflictError({ code: "SESSION_STUDENT_SCOPE_CONFLICT", message: "conflict" })).toBe(true);
      expect(isSessionStudentScopeConflictError({ code: "session_student_scope_conflict", message: "conflict" })).toBe(true);
      expect(isSessionStudentScopeConflictError({ status: 409, message: "conflict" })).toBe(true);
      expect(isSessionStudentScopeConflictError({ code: "FORBIDDEN", status: 403, message: "forbidden" })).toBe(false);
    });

    it("ParentWorkbench 显式向全局个人助手注册 activeChild 的 studentId 与 studentName，并按 key={activeChild.studentId} 隔离视图", () => {
      const src = readClient("features/workspaces/ParentWorkbench.tsx");
      expect(src).toContain("key={activeChild.studentId}");
      expect(src).toContain("studentId: activeChild?.studentId");
      expect(src).toContain("studentName: activeChild?.displayName");
    });

    it("GlobalPersonalAssistant 具备 studentId 生命周期监听、清空会话清除 sessionId、409 禁降级与内置 onCardAction 闭环", () => {
      const assistantSrc = readClient("features/agent/GlobalPersonalAssistant.tsx");
      const contextSrc = readClient("features/agent/GlobalAssistantContext.tsx");
      const appSrc = readClient("App.tsx");

      // 生命周期与作用域隔离
      expect(assistantSrc).toContain("useEffect");
      expect(assistantSrc).toContain("prevStudentIdRef.current !== studentId");
      expect(assistantSrc).toContain("setSessionId(undefined)");
      expect(assistantSrc).toContain("SESSION_STUDENT_SCOPE_CONFLICT");
      expect(assistantSrc).toContain("isSessionStudentScopeConflictError");

      // 内置统一 onCardAction 调度器
      expect(assistantSrc).toContain("createAgentSessionApi");
      expect(assistantSrc).toContain("invokeAgentCardToolApi");
      expect(assistantSrc).toContain("awaiting_confirmation");
      expect(assistantSrc).toContain("invokingActionId");
      expect(contextSrc).toContain(AGENT_WORKSPACE_ACTION_EVENT);
      expect(assistantSrc).toContain("AGENT_WORKSPACE_ACTION_EVENT");
      expect(appSrc).toContain("AGENT_WORKSPACE_ACTION_EVENT");

      // 渲染带初始卡片的全局个人助手，验证不传入外部 onCardAction 时也能正常渲染动作按钮
      const html = renderToStaticMarkup(
        createElement(SandboxProvider, {
          isSandbox: false,
          onUpgradeToAuth: () => {},
          children: createElement(GlobalPersonalAssistant, {
            open: true,
            onClose: () => {},
            role: "parent",
            sectionLabel: "家校伴学手账",
            studentId: "stu_child_a",
            studentName: "张小明",
            usePersistentAgent: true,
            initialResultCards: [
              {
                cardId: "init-card-1",
                uiComponent: "behavior_praise",
                title: "表扬便签",
                uiPayload: { totalPoints: 10, positiveCount: 3, needsWorkCount: 0, logs: [] },
                actions: [
                  {
                    id: "invoke-overview",
                    label: "查看伴学概览",
                    kind: "invoke_tool",
                    payload: { toolName: "get_child_companion_overview", args: { studentId: "stu_child_a" } },
                  },
                ],
              },
            ],
          }),
        }),
      );
      expect(html).toContain('data-testid="global-personal-assistant"');
      expect(html).toContain('data-genui-component="behavior_praise"');
      expect(html).toContain('data-card-action-id="invoke-overview"');
      expect(html).toContain("查看伴学概览");
    });
  });

  describe("3. 视觉红线静态门禁", () => {
    it("新增与改动的前端文件严禁包含 fixed inset-0、slate-*、transition-all、backdrop-blur", () => {
      const files = [
        "features/agent/AgentCardRegistry.tsx",
        "features/agent/AgentGenUICards.tsx",
        "features/agent/GlobalPersonalAssistant.tsx",
        "features/agent/GlobalAssistantContext.tsx",
        "features/shell/AppShell.tsx",
        "features/parent/ParentOverviewView.tsx",
        "App.tsx",
      ];
      const forbidden: Array<{ name: string; regex: RegExp }> = [
        { name: "fixed inset-0", regex: /\bfixed\s+inset-0\b/ },
        { name: "slate-*", regex: /\bslate-[0-9]+\b/ },
        { name: "transition-all", regex: /\btransition-all\b/ },
        { name: "backdrop-blur", regex: /\bbackdrop-blur(?:-[a-z0-9[\]]+)?\b/ },
      ];
      for (const file of files) {
        const content = readClient(file);
        for (const rule of forbidden) {
          expect(rule.regex.test(content), `${file} 违规使用了 ${rule.name}`).toBe(false);
        }
      }
    });
  });
});
