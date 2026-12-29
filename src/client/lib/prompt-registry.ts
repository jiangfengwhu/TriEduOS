import { useCallback, useEffect, useMemo, useState } from "react";
import type { UserRole, WorkspaceRole } from "@shared/types";
import {
  AI_CUSTOM_PROMPTS_UPDATED_EVENT,
  fetchAIPromptTemplates,
  recordAIPromptTemplateUse,
  type AIPromptTemplateItem,
} from "./ai-custom-instructions-api";

export type PromptSource = "builtin" | "custom";

export type PromptSurface = "sidebar_quick" | "inline_assist" | "command_palette";

export type InlineTextAssistScenario =
  | "direct_message"
  | "announcement"
  | "batch_message"
  | "parent_message"
  | "leave_reason"
  | "lesson_plan"
  | "grading_feedback";

export interface InlineTextAssistPreset {
  id: string;
  label: string;
  description: string;
  instruction: string;
  requiresExistingText?: boolean;
  source?: PromptSource;
  command?: string;
  templateId?: string;
  isPinned?: boolean;
  useCount?: number;
}

export interface CommandPaletteAIAction {
  id: string;
  label: string;
  description: string;
  prompt: string;
  source: PromptSource;
  command?: string;
  templateId?: string;
  keywords?: readonly string[];
  isPinned: boolean;
  useCount: number;
}

export interface SidebarQuickPromptItem {
  id: string;
  label: string;
  prompt: string;
  source: PromptSource;
  command?: string;
  templateId?: string;
  isPinned: boolean;
  useCount: number;
}

export interface UnifiedPromptEntry {
  id: string;
  source: PromptSource;
  role: WorkspaceRole | "all";
  surfaces: readonly PromptSurface[];
  scenario?: InlineTextAssistScenario | "all";
  command?: string;
  title: string;
  description: string;
  content: string;
  keywords: readonly string[];
  isPinned: boolean;
  useCount: number;
  requiresExistingText?: boolean;
  templateId?: string;
}

export const BUILT_IN_ROLE_QUICK_PROMPTS: Record<WorkspaceRole, string[]> = {
  teacher: [
    "帮我梳理本节课的 3 个核心教学目标",
    "总结当前班级最近的作业提交与薄弱知识点",
    "给未交作业的同学起草一条温和的家校提醒",
  ],
  student: [
    "用苏格拉底提问一步步带我理解今天的重难点",
    "把最近的错题整理成 3 条考前避坑便签",
    "帮我安排今晚 45 分钟的高效自习节奏",
  ],
  parent: [
    "用温暖鼓励的口吻解读孩子本周的学习亮点",
    "今晚在家可以和孩子聊哪两个轻松的学习话题？",
    "帮我起草一条给班主任的礼貌请假留言",
  ],
};

export const BUILT_IN_INLINE_TEXT_ASSIST_PRESETS: Record<
  InlineTextAssistScenario,
  readonly InlineTextAssistPreset[]
> = {
  direct_message: [
    {
      id: "draft_warm",
      label: "起草温暖家校沟通",
      description: "基于当前上下文直接生成一封简短得体的家校私信",
      instruction:
        "请起草一段发送给学生家长的温暖、真诚、条理清晰的家校沟通短消息，重点表达关怀与协同建议，直接输出纯文本正文，不要添加标题、引号或多余解释。",
      source: "builtin",
    },
    {
      id: "warmer_tone",
      label: "语气更温和",
      description: "转为低焦虑、尊重鼓励的家校沟通口吻",
      instruction:
        "请将以下家校沟通内容改写为更温和、尊重、低焦虑且具鼓励性的语气，保留全部关键事实与配合事项，直接输出改写后的纯文本正文，不要添加额外说明。",
      requiresExistingText: true,
      source: "builtin",
    },
    {
      id: "concise_points",
      label: "精简要点",
      description: "去除冗余表述，保留核心信息与行动项",
      instruction:
        "请将以下消息精简提炼为条理清晰、简明扼要的纯文本，保留关键信息与行动项，不要添加多余解释。",
      requiresExistingText: true,
      source: "builtin",
    },
    {
      id: "add_time_place",
      label: "补充时间地点提醒",
      description: "补齐时间、地点与家长配合事项提示结构",
      instruction:
        "请在保留原意的基础上，为以下家校消息补充清晰的时间、地点及需要家长配合事项的提醒框架（未明确的细节用【待填】占位），直接输出纯文本正文，不要添加额外解释。",
      source: "builtin",
    },
  ],
  announcement: [
    {
      id: "draft_announcement",
      label: "一键起草班级公告",
      description: "按背景、时间地点、配合事项结构直接起草公告正文",
      instruction:
        "请起草一份面向学生家长的班级通知公告正文，结构清晰（通知事由、时间与地点、需家长配合事项与温馨提醒，未确定信息可用【待补充】占位），语气亲切规范，直接输出纯文本正文，不要添加额外解释。",
      source: "builtin",
    },
    {
      id: "add_time_place",
      label: "补充时间地点与事项",
      description: "补全时间、地点、物品准备与回执提醒",
      instruction:
        "请在以下班级公告基础上补充完整的时间、地点、需准备物品及回执确认提醒（未提供的具体字段用【待填】占位），条理清晰，直接输出改写后的纯文本正文。",
      source: "builtin",
    },
    {
      id: "warmer_tone",
      label: "语气更温和亲切",
      description: "优化措辞为尊重、低焦虑、鼓励式家校口吻",
      instruction:
        "请将以下班级公告改写为更温和、亲切、尊重家长的沟通语气，保留所有时间地点与事项要求，直接输出纯文本正文，不要添加多余解释。",
      requiresExistingText: true,
      source: "builtin",
    },
    {
      id: "concise_points",
      label: "精简要点",
      description: "提炼分条要点，方便家长快速阅读",
      instruction:
        "请将以下班级公告精简为清晰易读的要点结构，保留全部时间、地点和配合要求，直接输出纯文本正文，不要添加额外说明。",
      requiresExistingText: true,
      source: "builtin",
    },
  ],
  batch_message: [
    {
      id: "draft_batch",
      label: "起草群发提醒",
      description: "生成通用且礼貌的班级家长群发通知",
      instruction:
        "请起草一段适合一对一群发给全班家长的简短提醒消息，开头使用「各位家长好，」，内容条理清晰、温和实用，直接输出纯文本正文，不要添加额外解释。",
      source: "builtin",
    },
    {
      id: "add_time_place",
      label: "补充时间地点",
      description: "补全时间、地点与物品准备清单",
      instruction:
        "请完善以下群发通知，补充清晰的时间、地点与需要孩子或家长准备的事项（未具体给出的信息用【待填】占位），直接输出纯文本正文。",
      source: "builtin",
    },
    {
      id: "warmer_tone",
      label: "语气更温和",
      description: "改为亲切低焦虑的沟通口吻",
      instruction:
        "请将以下群发通知改写为更温和、亲切且低焦虑的家校沟通语气，保留核心提醒事项，直接输出纯文本正文。",
      requiresExistingText: true,
      source: "builtin",
    },
    {
      id: "concise_points",
      label: "精简要点",
      description: "压缩字数，突出核心提醒",
      instruction:
        "请将以下群发通知精简为简明扼要的纯文本，保留全部关键信息与时间节点，不要添加额外说明。",
      requiresExistingText: true,
      source: "builtin",
    },
  ],
  parent_message: [
    {
      id: "draft_parent_letter",
      label: "起草礼貌沟通留言",
      description: "生成礼貌、清晰、合作式的家长致教师留言",
      instruction:
        "请以学生家长的口吻起草一段发送给任课或班主任老师的礼貌沟通留言，表达感谢并清晰说明希望交流的孩子学习或作息情况，直接输出纯文本正文，不要添加标题或多余说明。",
      source: "builtin",
    },
    {
      id: "warmer_tone",
      label: "语气更委婉礼貌",
      description: "润色为尊重理解、合作共育的语气",
      instruction:
        "请将以下家长发给老师的留言改写为更委婉、礼貌、合作共育的语气，保留原意与核心诉求，直接输出纯文本正文，不要添加额外说明。",
      requiresExistingText: true,
      source: "builtin",
    },
    {
      id: "concise_points",
      label: "精简要点",
      description: "条理清晰、直入主题，方便老师快速回复",
      instruction:
        "请将以下家长留言精简为条理清晰、简洁明了的纯文本，保留核心信息与期望配合事项，不要添加多余解释。",
      requiresExistingText: true,
      source: "builtin",
    },
  ],
  leave_reason: [
    {
      id: "draft_leave",
      label: "起草礼貌请假说明",
      description: "结合日期与事由生成规范简短的请假说明",
      instruction:
        "请以学生家长口吻起草一段简短规范、礼貌得体的请假事由说明，表达对老师的理解与配合（如居家休息后及时补齐作业），直接输出纯文本正文，不要添加标题或多余解释。",
      source: "builtin",
    },
    {
      id: "concise_points",
      label: "精简规范措辞",
      description: "润色为简洁明了的书面请假说明",
      instruction:
        "请将以下请假事由润色为简洁、礼貌、规范的纯文本说明，保留原意与关键时间/原因，不要添加额外说明。",
      requiresExistingText: true,
      source: "builtin",
    },
  ],
  lesson_plan: [
    {
      id: "draft_lesson_plan",
      label: "起草教学目标 / 备课要点",
      description: "结合课题与学情上下文直接生成条理清晰的目标或补救要点",
      instruction:
        "请结合当前课题与学情背景，起草清晰、可观测、适合 K12 课堂实施的教学目标或备课补救要点，每行一条，直接输出纯文本正文。",
      source: "builtin",
    },
    {
      id: "polish_observable",
      label: "润色为可观测表述",
      description: "使用清晰行为动词优化表达，提升可评估性与专业度",
      instruction:
        "请将以下备课内容润色为清晰、专业、可观测评估的教学表述，保留原有知识核心，直接输出纯文本正文。",
      requiresExistingText: true,
      source: "builtin",
    },
    {
      id: "expand_layered",
      label: "补充重难点与分层要求",
      description: "适度扩写易错点、支架策略或基础/进阶分层达成要求",
      instruction:
        "请在保留原意的基础上适度扩写，补充课堂重难点拆解、常见易错点或分层学习达成要求，直接输出纯文本正文。",
      requiresExistingText: true,
      source: "builtin",
    },
    {
      id: "concise_points",
      label: "精简条理要点",
      description: "去除冗余表述，提炼紧凑易读的备课条目",
      instruction:
        "请将以下备课内容精简为条理清晰、简明扼要的纯文本要点，保留所有核心知识点与教学要求。",
      requiresExistingText: true,
      source: "builtin",
    },
  ],
  grading_feedback: [
    {
      id: "draft_grading_feedback",
      label: "起草鼓励式红笔评语",
      description: "结合得分与学生作答亮点，直接起草温暖具体的批改评语",
      instruction:
        "请结合当前作业与得分情况，起草一段先肯定学生亮点、再给出具体可执行订正建议的温暖红笔评语，字数精炼，直接输出纯文本正文。",
      source: "builtin",
    },
    {
      id: "warmer_tone",
      label: "先扬后抑（温和鼓励）",
      description: "转为尊重鼓励、低焦虑的语气，先肯定再温和指正",
      instruction:
        "请将以下批改评语改写为先肯定亮点、再温和指出问题的鼓励式红笔评语，避免生硬批评，直接输出纯文本正文。",
      requiresExistingText: true,
      source: "builtin",
    },
    {
      id: "expand_correction",
      label: "补充具体订正步骤",
      description: "在原有评语基础上细化可落地的改错与自查建议",
      instruction:
        "请在保留原评语核心判断的基础上，补充 1-2 条具体、可操作的订正步骤或复查建议，篇幅适中，直接输出纯文本正文。",
      requiresExistingText: true,
      source: "builtin",
    },
    {
      id: "concise_points",
      label: "精炼评语措辞",
      description: "压缩冗余句子，保留核心肯定与扣分改进点",
      instruction:
        "请将以下批改评语精简为简明扼要、重点突出的红笔评语，保留关键亮点与改进建议，直接输出纯文本正文。",
      requiresExistingText: true,
      source: "builtin",
    },
  ],
};

export const BUILT_IN_COMMAND_AI_ACTIONS: Record<WorkspaceRole, readonly CommandPaletteAIAction[]> =
  {
    teacher: [
      {
        id: "ai-teacher-lesson-goals",
        label: "AI 梳理本节课教学目标与板书",
        description: "唤起右侧全局个人助手，结合当前班级与页签生成教学提纲",
        prompt: "请结合当前授课班级与活页上下文，帮我梳理本节课的 3 个核心教学目标与板书结构。",
        source: "builtin",
        isPinned: false,
        useCount: 0,
      },
      {
        id: "ai-teacher-homework-digest",
        label: "AI 汇总近期作业提交与薄弱点",
        description: "调用教务工具核查未交作业同学与共性错题",
        prompt: "帮我查看当前班级最近的作业提交情况，汇总未交名单并提炼 3 个共性薄弱知识点。",
        source: "builtin",
        isPinned: false,
        useCount: 0,
      },
    ],
    student: [
      {
        id: "ai-student-study-plan",
        label: "AI 规划今晚 45 分钟高效自习",
        description: "结合当前待交作业与错题生成分时段复习清单",
        prompt: "请结合我当前的作业与错题情况，帮我安排今晚 45 分钟的高效自习节奏。",
        source: "builtin",
        isPinned: false,
        useCount: 0,
      },
      {
        id: "ai-student-mistake-tips",
        label: "AI 整理近期错题避坑便签",
        description: "提炼 3 条考前易错点与苏格拉底自查问题",
        prompt: "把我的近期错题整理成 3 条考前避坑便签，并用 2 个自查问题考考我。",
        source: "builtin",
        isPinned: false,
        useCount: 0,
      },
    ],
    parent: [
      {
        id: "ai-parent-weekly-highlights",
        label: "AI 解读孩子本周学习亮点",
        description: "以温暖低焦虑口吻生成居家鼓励建议",
        prompt: "请用温暖鼓励的口吻解读孩子本周的学习亮点，并给出今晚可以聊的两个轻松话题。",
        source: "builtin",
        isPinned: false,
        useCount: 0,
      },
      {
        id: "ai-parent-leave-draft",
        label: "AI 起草礼貌家校沟通/请假留言",
        description: "快速生成简洁得体的班主任沟通便签",
        prompt: "帮我起草一条给班主任的礼貌家校沟通留言，语言温和清晰。",
        source: "builtin",
        isPinned: false,
        useCount: 0,
      },
    ],
  };

/**
 * 统一排序：置顶优先，其次按使用频次倒序，最后按更新时间/标题稳定排序。
 */
export function sortCustomPromptTemplates(
  items: readonly AIPromptTemplateItem[],
): AIPromptTemplateItem[] {
  return [...items].sort((a, b) => {
    if (Boolean(a.isPinned) !== Boolean(b.isPinned)) {
      return a.isPinned ? -1 : 1;
    }
    const useDiff = (b.useCount ?? 0) - (a.useCount ?? 0);
    if (useDiff !== 0) return useDiff;
    return (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "");
  });
}

export function canRoleConsumeCustomPromptTemplates(
  role: WorkspaceRole,
  userRole?: UserRole,
): boolean {
  return role === "teacher" || userRole === "admin";
}

/**
 * 将自定义模板转换为跨端统一提示词元数据。
 */
export function toUnifiedCustomPromptEntry(tpl: AIPromptTemplateItem): UnifiedPromptEntry {
  return {
    id: `custom:${tpl.id}`,
    source: "custom",
    role: "teacher",
    surfaces: ["sidebar_quick", "inline_assist", "command_palette"],
    scenario: "all",
    command: tpl.command,
    title: tpl.title,
    description: tpl.description || tpl.content,
    content: tpl.content,
    keywords: tpl.keywords ?? [],
    isPinned: Boolean(tpl.isPinned),
    useCount: tpl.useCount ?? 0,
    templateId: tpl.id,
  };
}

/**
 * 侧栏空态快捷提问：合并教师置顶/常用自定义模板与页面上下文/角色内置快捷提问。
 */
export function selectSidebarQuickPrompts(params: {
  role: WorkspaceRole;
  userRole?: UserRole;
  customTemplates: readonly AIPromptTemplateItem[];
  contextQuickPrompts?: readonly string[];
  maxCustomCount?: number;
}): SidebarQuickPromptItem[] {
  const {
    role,
    userRole,
    customTemplates,
    contextQuickPrompts,
    maxCustomCount = 3,
  } = params;

  const result: SidebarQuickPromptItem[] = [];
  const seenPrompts = new Set<string>();

  if (canRoleConsumeCustomPromptTemplates(role, userRole)) {
    const sorted = sortCustomPromptTemplates(customTemplates).slice(0, maxCustomCount);
    for (const tpl of sorted) {
      const content = tpl.content.trim();
      if (!content || seenPrompts.has(content)) continue;
      seenPrompts.add(content);
      result.push({
        id: `custom-${tpl.id}`,
        label: tpl.title || `/${tpl.command}`,
        prompt: content,
        source: "custom",
        command: tpl.command,
        templateId: tpl.id,
        isPinned: Boolean(tpl.isPinned),
        useCount: tpl.useCount ?? 0,
      });
    }
  }

  const basePrompts =
    contextQuickPrompts && contextQuickPrompts.length > 0
      ? contextQuickPrompts
      : BUILT_IN_ROLE_QUICK_PROMPTS[role];

  for (let idx = 0; idx < basePrompts.length; idx += 1) {
    const q = basePrompts[idx]?.trim();
    if (!q || seenPrompts.has(q)) continue;
    seenPrompts.add(q);
    result.push({
      id: `builtin-${role}-${idx}`,
      label: q,
      prompt: q,
      source: "builtin",
      isPinned: false,
      useCount: 0,
    });
  }

  return result;
}

/**
 * 行内文本辅助预设：返回当前场景内置预设，以及教师端同步的自定义 `/command` 模板。
 */
export function selectInlineAssistPresets(params: {
  role: WorkspaceRole;
  userRole?: UserRole;
  scenario: InlineTextAssistScenario;
  customTemplates: readonly AIPromptTemplateItem[];
  overridePresets?: readonly InlineTextAssistPreset[];
  maxCustomCount?: number;
}): {
  builtInPresets: readonly InlineTextAssistPreset[];
  customPresets: readonly InlineTextAssistPreset[];
} {
  const {
    role,
    userRole,
    scenario,
    customTemplates,
    overridePresets,
    maxCustomCount = 6,
  } = params;

  const builtInPresets =
    overridePresets && overridePresets.length > 0
      ? overridePresets
      : BUILT_IN_INLINE_TEXT_ASSIST_PRESETS[scenario];

  if (!canRoleConsumeCustomPromptTemplates(role, userRole)) {
    return { builtInPresets, customPresets: [] };
  }

  const customPresets: InlineTextAssistPreset[] = sortCustomPromptTemplates(customTemplates)
    .slice(0, maxCustomCount)
    .map((tpl) => ({
      id: `custom_${tpl.id}`,
      label: tpl.title || `/${tpl.command}`,
      description: tpl.description?.trim() || tpl.content.slice(0, 60),
      instruction: tpl.content,
      source: "custom",
      command: tpl.command,
      templateId: tpl.id,
      isPinned: Boolean(tpl.isPinned),
      useCount: tpl.useCount ?? 0,
    }));

  return { builtInPresets, customPresets };
}

/**
 * 全局命令面板 AI 动作：返回排序后的自定义模板与角色内置 AI 动作。
 */
export function selectCommandPalettePrompts(params: {
  role: WorkspaceRole;
  userRole?: UserRole;
  customTemplates: readonly AIPromptTemplateItem[];
}): {
  customTemplates: AIPromptTemplateItem[];
  builtInAiActions: readonly CommandPaletteAIAction[];
} {
  const customTemplates = canRoleConsumeCustomPromptTemplates(params.role, params.userRole)
    ? sortCustomPromptTemplates(params.customTemplates)
    : [];
  return {
    customTemplates,
    builtInAiActions: BUILT_IN_COMMAND_AI_ACTIONS[params.role],
  };
}

// ---------------------------------------------------------------------------
// 轻量级跨组件共享状态缓存（保证侧栏、行内改写与命令面板零重复拉取且 <1s 实时同步）
// ---------------------------------------------------------------------------

type RegistryListener = () => void;

let cachedTemplates: AIPromptTemplateItem[] = [];
let hasFetchedOnce = false;
let inflightFetch: Promise<AIPromptTemplateItem[]> | null = null;
const registryListeners = new Set<RegistryListener>();
let globalEventBound = false;

function notifyRegistryListeners(): void {
  for (const listener of registryListeners) {
    listener();
  }
}

export function resetPromptRegistryCacheForTests(): void {
  cachedTemplates = [];
  hasFetchedOnce = false;
  inflightFetch = null;
  notifyRegistryListeners();
}

export function setPromptRegistryTemplates(items: readonly AIPromptTemplateItem[]): void {
  cachedTemplates = sortCustomPromptTemplates(items);
  hasFetchedOnce = true;
  notifyRegistryListeners();
}

export async function refreshPromptRegistryTemplates(options?: {
  force?: boolean;
}): Promise<AIPromptTemplateItem[]> {
  if (!options?.force && inflightFetch) {
    return inflightFetch;
  }
  const req = fetchAIPromptTemplates()
    .then((res) => {
      const sorted = sortCustomPromptTemplates(res.items ?? []);
      cachedTemplates = sorted;
      hasFetchedOnce = true;
      notifyRegistryListeners();
      return sorted;
    })
    .catch(() => cachedTemplates)
    .finally(() => {
      if (inflightFetch === req) {
        inflightFetch = null;
      }
    });
  inflightFetch = req;
  return req;
}

export async function recordUnifiedPromptUse(
  templateId: string,
  options?: { isSandbox?: boolean; isExamLocked?: boolean },
): Promise<void> {
  if (!templateId || options?.isSandbox || options?.isExamLocked) return;
  try {
    const res = await recordAIPromptTemplateUse(templateId);
    if (res?.template) {
      cachedTemplates = sortCustomPromptTemplates(
        cachedTemplates.map((item) => (item.id === res.template.id ? res.template : item)),
      );
      notifyRegistryListeners();
    }
  } catch {
    // 计次失败不阻塞主流程
  }
}

function ensureGlobalPromptUpdateListener(): void {
  if (globalEventBound || typeof window === "undefined") return;
  globalEventBound = true;
  window.addEventListener(AI_CUSTOM_PROMPTS_UPDATED_EVENT, () => {
    void refreshPromptRegistryTemplates({ force: true });
  });
}

export interface UsePromptRegistryOptions {
  role: WorkspaceRole;
  userRole?: UserRole;
  isSandbox?: boolean;
  isExamLocked?: boolean;
  enabled?: boolean;
}

export interface UsePromptRegistryResult {
  customTemplates: AIPromptTemplateItem[];
  refresh: () => Promise<void>;
  recordUse: (templateId: string) => void;
}

/**
 * 跨端统一提示词注册层 Hook：
 * - 自动订阅 AI_CUSTOM_PROMPTS_UPDATED_EVENT 并共享内存快照；
 * - 严格遵守只读沙盒（isSandbox）与考试锁（isExamLocked）门禁；
 * - 教师在主工作区新增/编辑/置顶/删除自定义 `/command` 模板后，侧栏、行内改写与 ⌘K 实时同步。
 */
export function usePromptRegistry({
  role,
  userRole,
  isSandbox = false,
  isExamLocked = false,
  enabled = true,
}: UsePromptRegistryOptions): UsePromptRegistryResult {
  const canLoadCustom =
    enabled &&
    !isSandbox &&
    !isExamLocked &&
    canRoleConsumeCustomPromptTemplates(role, userRole);

  const [templates, setTemplates] = useState<AIPromptTemplateItem[]>(() =>
    canLoadCustom ? cachedTemplates : [],
  );

  useEffect(() => {
    if (!canLoadCustom) {
      setTemplates([]);
      return;
    }
    ensureGlobalPromptUpdateListener();
    const sync = () => {
      setTemplates(cachedTemplates);
    };
    registryListeners.add(sync);
    sync();
    if (!hasFetchedOnce) {
      void refreshPromptRegistryTemplates();
    }
    return () => {
      registryListeners.delete(sync);
    };
  }, [canLoadCustom]);

  const refresh = useCallback(async () => {
    if (!canLoadCustom) return;
    await refreshPromptRegistryTemplates({ force: true });
  }, [canLoadCustom]);

  const recordUse = useCallback(
    (templateId: string) => {
      if (!canLoadCustom || !templateId) return;
      void recordUnifiedPromptUse(templateId, { isSandbox, isExamLocked });
    },
    [canLoadCustom, isExamLocked, isSandbox],
  );

  return useMemo(
    () => ({
      customTemplates: canLoadCustom ? templates : [],
      refresh,
      recordUse,
    }),
    [canLoadCustom, recordUse, refresh, templates],
  );
}
