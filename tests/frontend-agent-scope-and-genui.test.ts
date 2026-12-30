import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement, type ReactElement } from "react";
import { renderToReadableStream, renderToStaticMarkup } from "react-dom/server";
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

async function renderToHtmlAsync(element: ReactElement): Promise<string> {
  const stream = await renderToReadableStream(element);
  await stream.allReady;
  return (await new Response(stream).text()).replace(/<!-- -->/g, "");
}

function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

describe("Wave 52A：12 类生成式 UI 声明式卡片注册表与多子女作用域硬隔离", () => {
  describe("1. 12 类 uiComponent 声明式卡片注册表完整覆盖与 uiPayload 消费验证", () => {
    it("注册表精确覆盖后端定义的全部 20 类 uiComponent，前后端常量列表完全一致，未知类型返回 null 并降级渲染", () => {
      expect(REGISTERED_UI_COMPONENTS).toHaveLength(20);
      expect(Object.keys(AGENT_CARD_REGISTRY).sort()).toEqual(
        [...REGISTERED_UI_COMPONENTS].sort(),
      );

      // 前后端 UIComponent 常量一致性校验
      const backendSource = readFileSync(
        resolve(ROOT, "server/internal/agent/ui_payload_builders.go"),
        "utf8",
      );
      const backendComponents = Array.from(
        backendSource.matchAll(/UIComponent[A-Za-z0-9_]+\s*=\s*"([^"]+)"/g),
      ).map((m) => m[1]);
      expect(backendComponents.sort()).toEqual([...REGISTERED_UI_COMPONENTS].sort());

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

    it("全部 12 类卡片均显式消费 uiPayload 结构化字段并输出专属 Looseleaf 视图", async () => {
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
        {
          card: {
            cardId: "c-lp",
            uiComponent: "lesson_plan_card",
            title: "教案已保存：《二元一次方程组》",
            uiPayload: {
              stageLabel: "初中",
              gradeLevel: 8,
              subject: "数学",
              topic: "二元一次方程组",
              durationMinutes: 45,
              objectives: ["掌握代入消元法"],
              keyPoints: ["消元转化思想"],
              difficultPoints: ["系数变换"],
              teachingFlow: [{ index: 1, title: "情境导入", durationMinutes: 5, activity: "鸡兔同笼" }],
              differentiatedExercises: [{ index: 1, level: "基础", prompt: "解方程组 x+y=5, x-y=1" }],
              notes: "强调移项变号",
            },
          },
          expectedSnippets: [
            'data-genui-component="lesson_plan_card"',
            "掌握代入消元法",
            "消元转化思想",
            "情境导入",
            "强调移项变号",
          ],
        },
        {
          card: {
            cardId: "c-tb",
            uiComponent: "textbook_courseware_search",
            title: "教材与课程标准检索",
            uiPayload: {
              mode: "textbook",
              bindings: [
                {
                  id: "b1",
                  titleZh: "义务教育教科书·数学（八年级下）",
                  subjectZh: "数学",
                  className: "八年级一班",
                  editionName: "人教版",
                  semester: "下册",
                },
              ],
              chapterContext: {
                titleZh: "二次根式",
                editionName: "人教版",
                curriculumStandard: "了解二次根式与最简二次根式的概念。",
              },
            },
          },
          expectedSnippets: [
            'data-genui-component="textbook_courseware_search"',
            "义务教育教科书·数学（八年级下）",
            "了解二次根式与最简二次根式的概念",
          ],
        },
        {
          card: {
            cardId: "c-asgl",
            uiComponent: "class_assignment_list",
            title: "班级作业列表",
            uiPayload: {
              userRole: "teacher",
              assignments: [
                {
                  id: "asg_1",
                  titleZh: "方程组周末巩固",
                  assignmentType: "homework",
                  status: "published",
                  dueAt: "2026-12-30",
                  maxScore: 100,
                  submittedCount: 30,
                  gradedCount: 15,
                  totalStudents: 42,
                  actions: [
                    {
                      id: "remind-asg_1",
                      label: "催交 (12人)",
                      kind: "invoke_tool",
                      payload: { toolName: "remind_missing_submissions", args: { assignmentId: "asg_1" } },
                    },
                  ],
                },
              ],
            },
          },
          expectedSnippets: [
            'data-genui-component="class_assignment_list"',
            "方程组周末巩固",
            "已提交 30/42",
            "催交 (12人)",
          ],
        },
        {
          card: {
            cardId: "c-cmc",
            uiComponent: "class_mistakes_cluster",
            title: "八年级一班 · 全班错题聚合分析",
            uiPayload: {
              totalStudents: 42,
              totalUnmasteredMistakes: 36,
              affectedStudents: 24,
              affectedRatio: 0.57,
              knowledgeGroups: [
                {
                  knowledgePoint: "二元一次方程组消元法",
                  subject: "数学",
                  mistakeCount: 18,
                  studentCount: 18,
                  totalStudents: 42,
                  studentRatio: 0.43,
                  avgPKnow: 0.38,
                  topErrorReasons: ["符号移项错误", "漏乘常数项"],
                },
              ],
            },
          },
          expectedSnippets: [
            'data-genui-component="class_mistakes_cluster"',
            "二元一次方程组消元法",
            "掌握度 38%",
            "符号移项错误",
          ],
        },
        {
          card: {
            cardId: "c-slh",
            uiComponent: "student_learning_hub",
            title: "张小明的今日学习概览",
            uiPayload: {
              studentName: "张小明",
              pendingAssignmentCount: 1,
              timetableCount: 1,
              mistakesTotal: 8,
              dueMistakesCount: 3,
              averageScorePercent: 86.5,
              pendingAssignments: [
                { id: "a1", titleZh: "二次根式基础练习", dueAt: "今晚 20:00", submissionStatus: "pending" },
              ],
              todayTimetable: [
                { dayOfWeek: "Mon", startTime: "08:00", endTime: "08:45", subject: "数学", room: "201" },
              ],
            },
          },
          expectedSnippets: [
            'data-genui-component="student_learning_hub"',
            "二次根式基础练习",
            "到期错题 3",
            "08:00-08:45",
          ],
        },
        {
          card: {
            cardId: "c-smt",
            uiComponent: "socratic_mistake_tutor",
            title: "错题详情：[数学] 一元一次方程去分母",
            uiPayload: {
              mode: "mistake_detail",
              subject: "数学",
              knowledgePoint: "一元一次方程去分母",
              questionText: "解方程 (x-1)/2 - (x+2)/3 = 1",
              errorReason: "去分母漏乘常数项",
              masteryStatus: "reviewing",
            },
          },
          expectedSnippets: [
            'data-genui-component="socratic_mistake_tutor"',
            "解方程 (x-1)/2 - (x+2)/3 = 1",
            "去分母漏乘常数项",
          ],
        },
        {
          card: {
            cardId: "c-rb",
            uiComponent: "recycle_bin_manager",
            title: "教学资产回收站",
            uiPayload: {
              retentionDays: 30,
              groups: [
                {
                  entityType: "lesson_plan",
                  label: "教案",
                  count: 1,
                  items: [
                    {
                      id: "lp_del_1",
                      entityType: "lesson_plan",
                      titleZh: "函数图像复习教案",
                      remainingDays: 4,
                      restoreAction: {
                        id: "restore-lesson_plan-lp_del_1",
                        label: "一键恢复",
                        kind: "invoke_tool",
                        payload: { toolName: "restore_recycle_bin_item", args: { entityType: "lesson_plan", id: "lp_del_1" } },
                      },
                    },
                  ],
                },
              ],
            },
          },
          expectedSnippets: [
            'data-genui-component="recycle_bin_manager"',
            "函数图像复习教案",
            "剩余 4 天",
            "一键恢复",
          ],
        },
      ];

      for (const item of cards) {
        const html = await renderToHtmlAsync(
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

    it("KnowledgeGraphMiniCard 渲染先修依赖拓扑与节点下钻抽屉，并严格执行角色隔离", async () => {
      const baseCard: AgentResultCard = {
        cardId: "kg-interactive-1",
        uiComponent: "knowledge_graph_mini",
        title: "知识点掌握与先修依赖迷你图谱",
        uiPayload: {
          studentName: "张明",
          subjectCode: "数学",
          summary: { totalNodes: 3, masteredCount: 0, developingCount: 1, weakCount: 2, avgPKnow: 0.45 },
          nodes: [
            { id: "n_sys", nameZh: "二元一次方程组", subjectZh: "数学", pKnow: 0.38, masteryBand: "weak", mistakeCount: 4 },
            { id: "n_lin", nameZh: "一元一次方程", subjectZh: "数学", pKnow: 0.45, masteryBand: "weak", mistakeCount: 2 },
            { id: "n_rat", nameZh: "有理数运算", subjectZh: "数学", pKnow: 0.52, masteryBand: "developing", mistakeCount: 1 },
          ],
          edges: [
            { sourceNodeId: "n_rat", targetNodeId: "n_lin", relationType: "prerequisite" },
            { sourceNodeId: "n_lin", targetNodeId: "n_sys", relationType: "prerequisite" },
          ],
          weakPrerequisites: {
            n_sys: ["n_rat", "n_lin"],
          },
        },
      };

      // 学生视角：可见一键练题与苏格拉底辅导下钻按钮，以及前置薄弱依赖溯源
      const stuHtml = await renderToHtmlAsync(
        createElement(AgentGenUICards, { cards: [baseCard], role: "student" }),
      );
      expect(stuHtml).toContain('data-kg-dependency-chain="true"');
      expect(stuHtml).toContain('data-kg-drilldown="true"');
      expect(stuHtml).toContain('data-kg-prereq-highlight="true"');
      expect(stuHtml).toContain("当前选中：二元一次方程组");
      expect(stuHtml).toContain("关联错题 4 道");
      expect(stuHtml).toContain("前置薄弱依赖：有理数运算 (52%)、一元一次方程 (45%)");
      expect(stuHtml).toContain("一键练题：二元一次方程组");
      expect(stuHtml).toContain("苏格拉底辅导");

      // 教师与家长视角：严格隐藏学生专属写操作工具按钮，仅可见只读补弱建议追问
      for (const role of ["teacher", "parent"] as const) {
        const html = await renderToHtmlAsync(
          createElement(AgentGenUICards, { cards: [baseCard], role }),
        );
        expect(html).toContain('data-kg-dependency-chain="true"');
        expect(html).toContain('data-kg-drilldown="true"');
        expect(html).toContain("获取补弱建议：二元一次方程组");
        expect(html).not.toContain("一键练题：二元一次方程组");
        expect(html).not.toContain("苏格拉底辅导");
      }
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

    it("GlobalPersonalAssistant 具备 studentId 生命周期监听、清空会话清除 sessionId、409 禁降级与内置 onCardAction 闭环", async () => {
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
      const html = await renderToHtmlAsync(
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
