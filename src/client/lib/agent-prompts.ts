import type {
  AgentContextPayload,
  AgentFocusedEntity,
  AgentResultCard,
  Locale,
  WorkspaceRole,
} from "../../shared/types";
import { getEntityKey, type AgentWorkspaceAction } from "./agent-store";

export interface AgentContextActionChip {
  id: string;
  label: string;
  description?: string;
  kind: "prompt" | "navigate" | "focus_entity" | "prefill_form";
  priority: number;
  action: AgentWorkspaceAction;
}

export function buildTeacherQuickPrompts(
  context: AgentContextPayload,
  locale: Locale,
): string[] {
  const cls = context.className?.trim();
  const clsPrefixZh = cls ? `「${cls}」` : "当前班级";
  const clsPrefixEn = cls ? `"${cls}"` : "the current class";
  const isEn = locale === "en";

  switch (context.activeTab) {
    case "lesson-prep":
      return isEn
        ? [
            `Generate a 45-minute structured lesson plan for ${clsPrefixEn} and save it after my review`,
            `Search textbooks & courseware documents for ${clsPrefixEn} to suggest differentiated exercises`,
          ]
        : [
            `为${clsPrefixZh}生成一份 45 分钟分层教案，确认后帮我保存到备课室`,
            `检索${clsPrefixZh}关联的教材与课件资料，提炼本节重难点与分层练习`,
          ];
    case "grading":
      return isEn
        ? [
            `Check ungraded and missing submissions for ${clsPrefixEn} assignments`,
            `Summarize common error patterns and draft encouraging grading feedback for ${clsPrefixEn}`,
          ]
        : [
            `查询${clsPrefixZh}作业的提交明细，列出待批改与未提交学生名单`,
            `帮我针对${clsPrefixZh}未交作业起草提醒，并总结近期常见错因`,
          ];
    case "classes":
      return isEn
        ? [
            `Analyze ${clsPrefixEn} gradebook distribution, pass rate, and at-risk students`,
            `List ${clsPrefixEn} students and linked parents for targeted follow-up`,
          ]
        : [
            `分析${clsPrefixZh}的成绩分布、平均分、及格率与需重点关注学生名单`,
            `查询${clsPrefixZh}学生与已绑定家长名册，方便定向家校沟通`,
          ];
    case "admin":
      return isEn
        ? [
            `List pending leave requests and unread announcement receipts for ${clsPrefixEn}`,
            `Check ${clsPrefixEn} timetable and summarize recent attendance anomalies`,
          ]
        : [
            `查看${clsPrefixZh}待审批请假单与班级公告未读家长统计`,
            `汇总${clsPrefixZh}本周课表安排及近期考勤异常情况`,
          ];
    case "messages":
      return isEn
        ? [
            `Find linked parent contacts in ${clsPrefixEn} and draft a warm progress update`,
            `Check unread notifications and pending home-school follow-ups`,
          ]
        : [
            `查询${clsPrefixZh}学生家长联系人，并起草一条温和积极的家校反馈私信`,
            `帮我梳理当前未读站内通知与需要跟进的家校事项`,
          ];
    default:
      return isEn
        ? [
            `Analyze ${clsPrefixEn} gradebook analytics and highlight students needing support`,
            `List pending leave requests and assignment submissions for ${clsPrefixEn}`,
          ]
        : [
            `帮我做一次${clsPrefixZh}学情与成绩分析，标出需要关注的学生`,
            `查看${clsPrefixZh}待审批请假单、公告未读情况与作业提交进度`,
          ];
  }
}

export function buildParentQuickPrompts(
  context: AgentContextPayload,
  locale: Locale,
): string[] {
  const child = context.studentName?.trim() || (locale === "en" ? "my child" : "孩子");
  const entities = context.entities ?? [];
  const isEn = locale === "en";

  const weakEntity = entities.find((e) => e.type === "mistake" || e.type === "knowledge_node");
  const assignmentEntity = entities.find((e) => e.type === "assignment");

  const prompts: string[] = [];

  if (weakEntity) {
    prompts.push(
      isEn
        ? `Design a gentle 10-minute home practice plan to help ${child} strengthen "${weakEntity.label}" without giving direct answers`
        : `围绕「${weakEntity.label}」为${child}设计一个 10-15 分钟低焦虑亲子伴学计划（给引导话术，不直接给答案）`,
    );
  }

  if (assignmentEntity) {
    prompts.push(
      isEn
        ? `How can I warmly guide ${child} to tackle "${assignmentEntity.label}" step by step tonight?`
        : `今晚如何温和启发${child}一步步完成「${assignmentEntity.label}」？请给 2 句鼓励开场白`,
    );
  }

  if (prompts.length < 2 && (context.activeTab === "timetable" || context.activeTab === "attendance")) {
    prompts.push(
      isEn
        ? `Check this week's temporary timetable overrides or substitutions for ${child}`
        : `核对${child}本周临时调代课与停课安排，提醒我需要提前准备的事项`,
    );
  }

  if (
    prompts.length < 2 &&
    (context.activeTab === "communication" ||
      context.activeTab === "announcements" ||
      context.activeTab === "messages")
  ) {
    prompts.push(
      isEn
        ? `Check unread school announcements for ${child} and help me confirm their read receipts`
        : `帮我查看并确认未读学校公告回执，别遗漏${child}班级的重要通知`,
    );
  }

  if (prompts.length < 2) {
    prompts.push(
      isEn
        ? `Review ${child}'s recent classroom praise, this week's timetable overrides, and today's overview for a calm evening plan`
        : `查看${child}近期课堂表扬、核对本周临时调代课和今日伴学概览，帮我安排轻松的晚间伴学节奏`,
    );
  }

  if (prompts.length < 2) {
    prompts.push(
      isEn
        ? `Check unread school announcement receipts and share 3 warm ways to praise ${child}'s recent classroom effort`
        : `帮我确认未读学校公告回执，并结合${child}近期课堂表扬给我 3 句具体真诚的鼓励话术`,
    );
  }

  return prompts.slice(0, 2);
}

export function buildDynamicQuickPrompts(
  role: WorkspaceRole,
  context: AgentContextPayload,
  locale: Locale,
  studentFallbacks: string[],
): string[] {
  if (role === "teacher") {
    return buildTeacherQuickPrompts(context, locale);
  }
  if (role === "parent") {
    return buildParentQuickPrompts(context, locale);
  }
  return studentFallbacks;
}

function findFocusedEntity(
  context: AgentContextPayload,
  focusedEntityKey?: string | null,
): AgentFocusedEntity | undefined {
  const entities = context.entities ?? [];
  if (entities.length === 0) return undefined;
  if (focusedEntityKey) {
    const matched = entities.find((ent) => getEntityKey(ent) === focusedEntityKey);
    if (matched) return matched;
  }
  return entities[0];
}

function extractCardUIPayload(card: AgentResultCard): Record<string, unknown> {
  const raw = card.uiPayload;
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return {};
}

function buildChipsFromLatestCards(
  role: WorkspaceRole,
  latestCards: readonly AgentResultCard[],
  locale: Locale,
): AgentContextActionChip[] {
  const isEn = locale === "en";
  const chips: AgentContextActionChip[] = [];

  for (let i = latestCards.length - 1; i >= 0 && chips.length < 4; i--) {
    const card = latestCards[i];
    const cardType = String(card.cardType ?? card.type ?? "").toLowerCase();
    const cardTitle = String(card.title ?? card.name ?? "").trim();

    // 1. Explicit followUpChips on the card
    if (Array.isArray(card.followUpChips)) {
      for (let j = 0; j < card.followUpChips.length && chips.length < 4; j++) {
        const follow = card.followUpChips[j];
        if (!follow?.label?.trim() || !follow?.prompt?.trim()) continue;
        chips.push({
          id: `card-followup-${i}-${follow.id || j}`,
          label: follow.label.trim(),
          kind: "prompt",
          priority: 95 - j,
          action: {
            type: "runPrompt",
            prompt: follow.prompt.trim(),
            label: follow.label.trim(),
          },
        });
      }
    }

    // 2. Semantic workspace bridge chips inferred from cardType + role
    const uiPayload = extractCardUIPayload(card);
    if (role === "teacher") {
      if (cardType.includes("lesson_plan") || cardType.includes("courseware")) {
        chips.push({
          id: `card-prefill-lesson-${i}`,
          label: isEn ? "Prefill Lesson Prep Form" : "填入备课表单",
          kind: "prefill_form",
          priority: 100,
          action: {
            type: "prefillForm",
            targetTab: "lesson-prep",
            targetFormKey: "lesson_plan",
            draftValues: {
              ...uiPayload,
              ...(typeof uiPayload.topic === "string" && uiPayload.topic.trim()
                ? {}
                : cardTitle
                  ? { topic: cardTitle }
                  : {}),
            },
            label: isEn ? "Prefill Lesson Prep Form" : "填入备课表单",
          },
        });
      } else if (
        cardType.includes("assignment") ||
        cardType.includes("submission") ||
        cardType.includes("grading") ||
        cardType.includes("question_analytics")
      ) {
        chips.push({
          id: `card-nav-grading-${i}`,
          label: isEn ? "Open Grading Panel" : "定位到作业批改",
          kind: "navigate",
          priority: 96,
          action: {
            type: "navigate",
            targetTab: "grading",
            label: isEn ? "Open Grading Panel" : "定位到作业批改",
          },
        });
      } else if (cardType.includes("home_school") || cardType.includes("announcement")) {
        const isAnnouncement = cardType.includes("announcement");
        chips.push({
          id: `card-prefill-msg-${i}`,
          label: isAnnouncement
            ? isEn
              ? "Prefill Announcement Draft"
              : "填入公告草稿"
            : isEn
              ? "Prefill Home-School Draft"
              : "填入家校消息草稿",
          kind: "prefill_form",
          priority: 96,
          action: {
            type: "prefillForm",
            targetTab: isAnnouncement ? "admin" : "messages",
            targetFormKey: isAnnouncement ? "announcement" : "home_school_message",
            draftValues: {
              ...uiPayload,
              ...(typeof uiPayload.body === "string" && uiPayload.body.trim()
                ? {}
                : card.summary
                  ? { body: String(card.summary), bodyZh: String(card.summary) }
                  : {}),
              ...(typeof uiPayload.titleZh === "string" && uiPayload.titleZh.trim()
                ? {}
                : cardTitle
                  ? { titleZh: cardTitle, subject: cardTitle }
                  : {}),
            },
            label: isAnnouncement
              ? isEn
                ? "Prefill Announcement Draft"
                : "填入公告草稿"
              : isEn
                ? "Prefill Home-School Draft"
                : "填入家校消息草稿",
          },
        });
      } else if (cardType.includes("attendance") || cardType.includes("leave")) {
        chips.push({
          id: `card-nav-admin-${i}`,
          label: isEn ? "Open Attendance & Leave" : "前往考勤与请假",
          kind: "navigate",
          priority: 94,
          action: {
            type: "navigate",
            targetTab: "classes",
            targetFormKey: cardType.includes("leave") ? "leave_review" : "attendance",
            label: isEn ? "Open Attendance & Leave" : "前往考勤与请假",
          },
        });
      }
    } else if (role === "student") {
      if (cardType.includes("mistake") || cardType.includes("knowledge")) {
        chips.push({
          id: `card-practice-variant-${i}`,
          label: isEn ? "3 Variant Practice Questions" : "出 3 道巩固变式题",
          kind: "prompt",
          priority: 98,
          action: {
            type: "runPrompt",
            prompt: isEn
              ? `Generate 3 targeted practice variants based on "${cardTitle || "this topic"}" with step-by-step hints`
              : `基于「${cardTitle || "当前诊断知识点"}」帮我出 3 道难度递进的巩固变式题（先给引导提示，不直接给答案）`,
            label: isEn ? "3 Variant Practice Questions" : "出 3 道巩固变式题",
          },
        });
        chips.push({
          id: `card-nav-mistakes-${i}`,
          label: isEn ? "Locate in Mistake Notebook" : "在错题本中定位",
          kind: "navigate",
          priority: 94,
          action: {
            type: "navigate",
            targetTab: "mistakes",
            label: isEn ? "Locate in Mistake Notebook" : "在错题本中定位",
          },
        });
      } else if (cardType.includes("socratic")) {
        chips.push({
          id: `card-nav-tutor-${i}`,
          label: isEn ? "Open Socratic Focus Mode" : "切换苏格拉底辅导",
          kind: "navigate",
          priority: 96,
          action: {
            type: "navigate",
            targetTab: "ai-tutor",
            label: isEn ? "Open Socratic Focus Mode" : "切换苏格拉底辅导",
          },
        });
      }
    } else if (role === "parent") {
      if (cardType.includes("companion") || cardType.includes("weekly") || cardType.includes("learning")) {
        chips.push({
          id: `card-nav-weekly-${i}`,
          label: isEn ? "View Growth Weekly Report" : "查看成长周报",
          kind: "navigate",
          priority: 96,
          action: {
            type: "navigate",
            targetTab: "weekly-reports",
            label: isEn ? "View Growth Weekly Report" : "查看成长周报",
          },
        });
      }
      if (cardType.includes("assignment") || cardType.includes("homework")) {
        chips.push({
          id: `card-nav-parent-hw-${i}`,
          label: isEn ? "Check Homework View" : "前往作业视图",
          kind: "navigate",
          priority: 94,
          action: {
            type: "navigate",
            targetTab: "homework",
            label: isEn ? "Check Homework View" : "前往作业视图",
          },
        });
      }
    }
  }

  return chips;
}

function buildChipsFromFocusedEntity(
  role: WorkspaceRole,
  entity: AgentFocusedEntity,
  context: AgentContextPayload,
  locale: Locale,
): AgentContextActionChip[] {
  const isEn = locale === "en";
  const label = entity.label.trim();
  const shortLabel = label.length > 14 ? `${label.slice(0, 13)}…` : label;
  const entityKey = getEntityKey(entity);
  const child = context.studentName?.trim() || (isEn ? "my child" : "孩子");

  if (role === "student") {
    if (entity.type === "mistake" || entity.type === "knowledge_node") {
      return [
        {
          id: `entity-practice-${entityKey}`,
          label: isEn ? `3 Practice Qs: ${shortLabel}` : `针对「${shortLabel}」出 3 道巩固题`,
          kind: "prompt",
          priority: 92,
          action: {
            type: "runPrompt",
            prompt: isEn
              ? `Create 3 step-by-step practice questions for "${label}" with gentle Socratic hints`
              : `针对「${label}」帮我生成 3 道巩固练习题，并按步骤给出引导提示`,
            label: isEn ? `3 Practice Qs: ${shortLabel}` : `针对「${shortLabel}」出 3 道巩固题`,
          },
        },
        {
          id: `entity-focus-${entityKey}`,
          label: isEn ? `Locate "${shortLabel}"` : `定位到「${shortLabel}」`,
          kind: "focus_entity",
          priority: 88,
          action: {
            type: "focusEntity",
            targetTab: entity.type === "mistake" ? "mistakes" : "progress",
            entity,
            entityKey,
            label: isEn ? `Locate "${shortLabel}"` : `定位到「${shortLabel}」`,
          },
        },
      ];
    }
    if (entity.type === "assignment" || entity.type === "chapter" || entity.type === "document") {
      return [
        {
          id: `entity-explain-${entityKey}`,
          label: isEn ? `Key Points: ${shortLabel}` : `梳理「${shortLabel}」要点`,
          kind: "prompt",
          priority: 90,
          action: {
            type: "runPrompt",
            prompt: isEn
              ? `Break down the key concepts and common pitfalls of "${label}" for me`
              : `帮我梳理「${label}」的核心知识点与易错点`,
            label: isEn ? `Key Points: ${shortLabel}` : `梳理「${shortLabel}」要点`,
          },
        },
      ];
    }
  }

  if (role === "teacher") {
    if (entity.type === "assignment") {
      return [
        {
          id: `entity-teacher-asg-${entityKey}`,
          label: isEn ? `Missing List: ${shortLabel}` : `查看「${shortLabel}」未交名单`,
          kind: "prompt",
          priority: 92,
          action: {
            type: "runPrompt",
            prompt: isEn
              ? `Check missing and ungraded submissions for "${label}" and draft a gentle reminder`
              : `查询作业「${label}」的未提交与待批改学生名单，并起草温和的催交提醒`,
            label: isEn ? `Missing List: ${shortLabel}` : `查看「${shortLabel}」未交名单`,
          },
        },
        {
          id: `entity-teacher-focus-asg-${entityKey}`,
          label: isEn ? "Locate in Grading" : "在批改页定位该作业",
          kind: "focus_entity",
          priority: 86,
          action: {
            type: "focusEntity",
            targetTab: "grading",
            entity,
            entityKey,
            label: isEn ? "Locate in Grading" : "在批改页定位该作业",
          },
        },
      ];
    }
    if (entity.type === "lesson_plan" || entity.type === "chapter") {
      return [
        {
          id: `entity-teacher-lp-${entityKey}`,
          label: isEn ? `Differentiated Plan: ${shortLabel}` : `围绕「${shortLabel}」生成分层教案`,
          kind: "prompt",
          priority: 92,
          action: {
            type: "runPrompt",
            prompt: isEn
              ? `Design a 45-minute differentiated lesson plan for "${label}" and prepare it for my review`
              : `围绕「${label}」设计一份 45 分钟分层教案，确认后保存到备课室`,
            label: isEn ? `Differentiated Plan: ${shortLabel}` : `围绕「${shortLabel}」生成分层教案`,
          },
        },
      ];
    }
  }

  if (role === "parent") {
    if (entity.type === "mistake" || entity.type === "knowledge_node") {
      return [
        {
          id: `entity-parent-calm-${entityKey}`,
          label: isEn ? `10-Min Plan: ${shortLabel}` : `「${shortLabel}」10分钟伴学计划`,
          kind: "prompt",
          priority: 92,
          action: {
            type: "runPrompt",
            prompt: isEn
              ? `Design a warm, low-stress 10-minute home practice routine for ${child} on "${label}" with encouraging questions`
              : `围绕「${label}」为${child}设计一份 10 分钟温暖低焦虑的亲子伴学节奏与鼓励话术`,
            label: isEn ? `10-Min Plan: ${shortLabel}` : `「${shortLabel}」10分钟伴学计划`,
          },
        },
      ];
    }
    if (entity.type === "assignment") {
      return [
        {
          id: `entity-parent-hw-${entityKey}`,
          label: isEn ? `Guide: ${shortLabel}` : `温和引导「${shortLabel}」`,
          kind: "prompt",
          priority: 90,
          action: {
            type: "runPrompt",
            prompt: isEn
              ? `Give me 2 warm opening sentences to guide ${child} through "${label}" calmly tonight`
              : `给我 2 句温和鼓励的开场白，陪伴${child}分步完成「${label}」`,
            label: isEn ? `Guide: ${shortLabel}` : `温和引导「${shortLabel}」`,
          },
        },
      ];
    }
  }

  return [];
}

/**
 * Structured context-aware Action Chips engine.
 * Works in both empty sessions and active multi-turn sessions with result cards,
 * returning at most 4 deduplicated, high-priority executable action chips.
 */
export function buildContextActionChips(params: {
  role: WorkspaceRole;
  context: AgentContextPayload;
  locale: Locale;
  focusedEntityKey?: string | null;
  latestCards?: readonly AgentResultCard[];
  hasRuns?: boolean;
  studentFallbacks?: readonly string[];
}): AgentContextActionChip[] {
  const {
    role,
    context,
    locale,
    focusedEntityKey,
    latestCards = [],
    hasRuns = false,
    studentFallbacks = [],
  } = params;
  const isEn = locale === "en";

  const candidates: AgentContextActionChip[] = [];

  // 1. Highest priority: actions derived from latest result cards
  if (latestCards.length > 0) {
    candidates.push(...buildChipsFromLatestCards(role, latestCards, locale));
  }

  // 2. Focused entity actions
  const focused = findFocusedEntity(context, focusedEntityKey);
  if (focused) {
    candidates.push(...buildChipsFromFocusedEntity(role, focused, context, locale));
  }

  // Avoid duplicating empty-state quickPrompts in the bottom chip bar when there
  // are no runs, no result cards, and no focused entity.
  if (!hasRuns && latestCards.length === 0 && !focused) {
    return [];
  }

  // 3. Role + activeTab contextual quick prompts & workspace navigation
  const fallbackPrompts = buildDynamicQuickPrompts(
    role,
    context,
    locale,
    studentFallbacks.length > 0
      ? [...studentFallbacks]
      : isEn
        ? [
            "Review my due mistakes and plan a 15-minute practice",
            "Explain the key concepts in my current chapter step by step",
          ]
        : [
            "整理我今天到期的错题，安排 15 分钟复习节奏",
            "结合当前章节帮我梳理核心知识点与解题思路",
          ],
  );

  for (let i = 0; i < fallbackPrompts.length; i++) {
    const prompt = fallbackPrompts[i];
    const compactLabel = prompt.length > 22 ? `${prompt.slice(0, 21)}…` : prompt;
    candidates.push({
      id: `prompt-${role}-${context.activeTab}-${i}`,
      label: compactLabel,
      description: prompt,
      kind: "prompt",
      priority: 60 - i * 5,
      action: {
        type: "runPrompt",
        prompt,
        label: compactLabel,
      },
    });
  }

  // Add one contextual workspace navigation chip if space remains
  if (role === "teacher" && context.activeTab !== "lesson-prep") {
    candidates.push({
      id: "nav-teacher-lesson-prep",
      label: isEn ? "Open Lesson Prep" : "前往备课室",
      kind: "navigate",
      priority: 45,
      action: {
        type: "navigate",
        targetTab: "lesson-prep",
        label: isEn ? "Open Lesson Prep" : "前往备课室",
      },
    });
  } else if (role === "student" && context.activeTab !== "mistakes") {
    candidates.push({
      id: "nav-student-mistakes",
      label: isEn ? "Open Mistake Notebook" : "打开错题本",
      kind: "navigate",
      priority: 45,
      action: {
        type: "navigate",
        targetTab: "mistakes",
        label: isEn ? "Open Mistake Notebook" : "打开错题本",
      },
    });
  } else if (role === "parent" && context.activeTab !== "weekly-reports") {
    candidates.push({
      id: "nav-parent-weekly",
      label: isEn ? "View Weekly Report" : "查看成长周报",
      kind: "navigate",
      priority: 45,
      action: {
        type: "navigate",
        targetTab: "weekly-reports",
        label: isEn ? "View Weekly Report" : "查看成长周报",
      },
    });
  }

  // Deduplicate by normalized label & sort by descending priority, cap at 4
  candidates.sort((a, b) => b.priority - a.priority);
  const seenLabels = new Set<string>();
  const result: AgentContextActionChip[] = [];
  for (const chip of candidates) {
    const key = chip.label.trim().toLowerCase();
    if (!key || seenLabels.has(key)) continue;
    seenLabels.add(key);
    result.push(chip);
    if (result.length >= 4) break;
  }

  return result;
}
