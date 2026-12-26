import type { AIMessage, Locale } from "../../shared/types";
import { ApiError } from "./api";
import { isAIDailyQuotaExceededError } from "./errors";

export type LessonSelectionAIActionId =
  | "polish"
  | "expand"
  | "concise"
  | "quiz"
  | "layered_objectives";

export type LessonSlashAICommandId =
  | "full_outline"
  | "lead_in"
  | "key_difficult_breakthrough"
  | "summary_board"
  | "layered_homework";

export interface LessonSelectionAIActionSpec {
  id: LessonSelectionAIActionId;
  labelZh: string;
  labelEn: string;
  shortDescZh: string;
  shortDescEn: string;
  instructionZh: string;
  instructionEn: string;
}

export interface LessonSlashAICommandSpec {
  id: LessonSlashAICommandId;
  labelZh: string;
  labelEn: string;
  descriptionZh: string;
  descriptionEn: string;
  keywords: readonly string[];
  instructionZh: string;
  instructionEn: string;
}

/**
 * 划词气泡 / 选区 AI 工具栏的 5 项快捷操作。
 */
export const LESSON_SELECTION_AI_ACTIONS: readonly LessonSelectionAIActionSpec[] = [
  {
    id: "polish",
    labelZh: "AI 润色",
    labelEn: "AI Polish",
    shortDescZh: "优化教学语言专业度与可读性",
    shortDescEn: "Improve clarity and pedagogical phrasing",
    instructionZh:
      "请对选中的教案片段进行专业教学语言润色，保留原有知识点与结构，使其表述更精准、流畅、便于课堂讲授。直接输出 Markdown 格式正文，不要添加开场白或代码块包裹。",
    instructionEn:
      "Polish the selected lesson plan excerpt for pedagogical clarity and flow while preserving all key concepts. Output clean Markdown directly without preamble or code fences.",
  },
  {
    id: "expand",
    labelZh: "扩写讲解",
    labelEn: "Expand Explanation",
    shortDescZh: "补充讲解步骤、生活案例与师生互动话术",
    shortDescEn: "Add teaching steps, examples, and classroom prompts",
    instructionZh:
      "请基于选中的教案片段进行教学扩写，补充清晰的讲解步骤、贴近学生的示例以及可落地的师生互动提问，使用清晰的 Markdown 列表或引用块组织。直接输出正文，不要添加多余解释。",
    instructionEn:
      "Expand the selected lesson plan excerpt with concrete explanation steps, relatable examples, and teacher-student interaction prompts using clean Markdown. Output only the content.",
  },
  {
    id: "concise",
    labelZh: "精简提炼",
    labelEn: "Condense",
    shortDescZh: "压缩冗余表述，提炼核心教学要点",
    shortDescEn: "Distill into crisp key teaching bullets",
    instructionZh:
      "请将选中的教案片段精简提炼为条理清晰的核心教学要点，保留所有关键概念与课堂要求，去除冗余修饰。直接输出 Markdown 列表或精炼段落，不要添加额外说明。",
    instructionEn:
      "Condense the selected lesson plan excerpt into crisp, actionable teaching points while keeping all essential concepts. Output clean Markdown only.",
  },
  {
    id: "quiz",
    labelZh: "转为随堂提问/练习",
    labelEn: "Turn into Quiz / Practice",
    shortDescZh: "将知识点转化为分层随堂检测与追问",
    shortDescEn: "Convert into formative check questions and exercises",
    instructionZh:
      "请将选中的教案内容转化为 2-3 道可直接用于课堂的随堂提问与练习题（含简短参考提示/追问方向），使用有序列表与引用块清晰呈现。直接输出 Markdown，不要添加开场白。",
    instructionEn:
      "Transform the selected lesson content into 2-3 classroom check-for-understanding questions or short exercises with brief teacher hints in clean Markdown. Output only the content.",
  },
  {
    id: "layered_objectives",
    labelZh: "生成分层目标",
    labelEn: "Layered Objectives",
    shortDescZh: "按基础 / 进阶 / 挑战三层拆解可观测目标",
    shortDescEn: "Break into Foundation / Standard / Challenge goals",
    instructionZh:
      "请围绕选中的教案内容，按「基础层」「进阶层」「挑战层」三个梯度生成可观测、可评估的分层教学目标，使用 Markdown 任务清单（- [ ]）或表格清晰呈现。直接输出正文，不要添加多余解释。",
    instructionEn:
      "Generate measurable differentiated learning objectives (Foundation, Standard, Challenge) from the selected content using Markdown task checklists (- [ ]) or a table. Output only the content.",
  },
];

/**
 * 斜杠命令 `/` 与行内 AI 助手条的 5 项一键生成指令。
 */
export const LESSON_SLASH_AI_COMMANDS: readonly LessonSlashAICommandSpec[] = [
  {
    id: "full_outline",
    labelZh: "完整教案大纲",
    labelEn: "Full Lesson Outline",
    descriptionZh: "生成含教学目标清单、重难点、时间分配表与环节的完整教案框架",
    descriptionEn: "Generate objectives checklist, key points, pacing table, and full flow",
    keywords: ["大纲", "完整", "教案", "outline", "full", "plan", "dg"],
    instructionZh:
      "请为本节课生成一份结构完整的 K12 教案大纲，包含：教学目标（使用 - [ ] 任务清单）、教学重难点（使用引用块标注突破提示）、教学流程时间分配表（Markdown 表格）及各环节核心活动。直接输出标准 Markdown，不要使用代码围栏。",
    instructionEn:
      "Generate a complete K12 lesson plan outline including learning objectives (- [ ] task list), key & difficult points (with a blockquote tip), a Markdown pacing table, and core activities. Output clean Markdown without code fences.",
  },
  {
    id: "lead_in",
    labelZh: "导入环节",
    labelEn: "Lesson Lead-in",
    descriptionZh: "设计 5 分钟情境导入、问题驱动与新旧知识衔接",
    descriptionEn: "Design a 5-min hook, driving question, and prior-knowledge bridge",
    keywords: ["导入", "情境", "开场", "lead", "hook", "intro", "dr"],
    instructionZh:
      "请为本节课设计一个 5 分钟的「导入环节」（使用 ### 标题），包含贴近学生生活的教学情境、1-2 个启发式驱动问题、预设学生回答及自然过渡到新课的教师引导语。直接输出标准 Markdown。",
    instructionEn:
      "Design a 5-minute Lesson Lead-in section (using ### heading) with a relatable hook, 1-2 driving questions, anticipated student responses, and a transition to the main topic. Output clean Markdown.",
  },
  {
    id: "key_difficult_breakthrough",
    labelZh: "重难点突破",
    labelEn: "Key & Difficult Breakthrough",
    descriptionZh: "拆解常见误区、可视化脚手架与分步突破策略",
    descriptionEn: "Unpack misconceptions, scaffolding, and step-by-step strategies",
    keywords: ["重难点", "突破", "难点", "重点", "误区", "key", "difficult", "znd"],
    instructionZh:
      "请为本节课撰写「重难点突破」模块（使用 ### 标题），包含：核心难点剖析、学生高频易错点（用引用块高亮）、分步脚手架突破策略与课堂即时检验问题。直接输出标准 Markdown。",
    instructionEn:
      "Write a Key & Difficult Points Breakthrough section (using ### heading) covering core misconceptions (highlighted in a blockquote), step-by-step scaffolding, and a quick comprehension check. Output clean Markdown.",
  },
  {
    id: "summary_board",
    labelZh: "课堂小结与板书",
    labelEn: "Summary & Board Design",
    descriptionZh: "生成结构化课堂回顾清单与清晰板书布局",
    descriptionEn: "Create structured wrap-up checklist and chalkboard layout",
    keywords: ["小结", "板书", "总结", "回顾", "summary", "board", "xj", "bs"],
    instructionZh:
      "请为本节课生成「课堂小结与板书设计」（使用 ### 标题），包含：学生自检回顾清单（- [ ] 任务清单）、核心知识脉络，以及主板书/副板书分区对照表（Markdown 表格）。直接输出标准 Markdown。",
    instructionEn:
      "Create a Lesson Summary & Board Design section (using ### heading) with a student self-check list (- [ ] tasks), core takeaways, and a main/side board layout table in clean Markdown.",
  },
  {
    id: "layered_homework",
    labelZh: "课后分层作业",
    labelEn: "Layered Homework",
    descriptionZh: "按基础必做、进阶提升、挑战探究三层布置课后任务",
    descriptionEn: "Design Foundation, Standard, and Challenge homework tiers",
    keywords: ["作业", "分层", "练习", "课后", "homework", "layered", "zy"],
    instructionZh:
      "请为本节课设计「课后分层作业」（使用 ### 标题），用 Markdown 表格或分层列表清晰区分：基础必做题、进阶巩固题、挑战探究题，并标注预计完成时间与教师批改关注点。直接输出标准 Markdown。",
    instructionEn:
      "Design Layered Homework (using ### heading) clearly distinguishing Foundation (required), Standard (consolidation), and Challenge (extension) tasks with estimated completion time and grading focus in clean Markdown.",
  },
];

export function filterSlashAICommands(
  query: string,
  locale: Locale,
): LessonSlashAICommandSpec[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...LESSON_SLASH_AI_COMMANDS];
  return LESSON_SLASH_AI_COMMANDS.filter((cmd) => {
    const label = (locale === "en" ? cmd.labelEn : cmd.labelZh).toLowerCase();
    const desc = (locale === "en" ? cmd.descriptionEn : cmd.descriptionZh).toLowerCase();
    return (
      label.includes(q) ||
      desc.includes(q) ||
      cmd.id.toLowerCase().includes(q) ||
      cmd.keywords.some((kw) => kw.toLowerCase().includes(q))
    );
  });
}

export interface LessonAIContextInfo {
  subject: string;
  gradeLevel: number;
  topic: string;
  durationMinutes: number;
  documentExcerpt?: string;
}

/**
 * 构造发送给 POST /api/ai/chat 的教案 AI 辅助编辑消息。
 * 严格遵循服务端安全护栏：绝不发送 role: "system" 消息。
 */
export function buildLessonAIEditorMessages(params: {
  locale: Locale;
  context: LessonAIContextInfo;
  selectionActionId?: LessonSelectionAIActionId;
  slashCommandId?: LessonSlashAICommandId;
  customInstruction?: string;
  selectedText?: string;
}): AIMessage[] {
  const { locale, context, selectionActionId, slashCommandId, customInstruction, selectedText } =
    params;
  const isEn = locale === "en";

  const contextHeader = isEn
    ? `Lesson Context: Subject=${context.subject || "General"}, Grade=${context.gradeLevel}, Topic=${context.topic || "Untitled"}, Duration=${context.durationMinutes} min.`
    : `当前教案背景：学科=${context.subject || "通用学科"}，年级=${context.gradeLevel}年级，课题=${context.topic || "未命名课题"}，课时=${context.durationMinutes}分钟。`;

  let taskPrompt = "";
  if (selectionActionId) {
    const spec =
      LESSON_SELECTION_AI_ACTIONS.find((a) => a.id === selectionActionId) ??
      LESSON_SELECTION_AI_ACTIONS[0];
    taskPrompt = isEn ? spec.instructionEn : spec.instructionZh;
  } else if (slashCommandId) {
    const spec =
      LESSON_SLASH_AI_COMMANDS.find((c) => c.id === slashCommandId) ??
      LESSON_SLASH_AI_COMMANDS[0];
    taskPrompt = isEn ? spec.instructionEn : spec.instructionZh;
  } else if (customInstruction?.trim()) {
    taskPrompt = isEn
      ? `Follow this teacher instruction to draft or refine lesson plan content in clean Markdown (no code fences, no preamble): ${customInstruction.trim()}`
      : `请按以下教师指令撰写或优化教案内容，直接输出规范 Markdown 正文（可使用标题、列表、任务清单、引用块或表格，不要添加开场白或代码围栏）：${customInstruction.trim()}`;
  }

  const parts = [contextHeader, taskPrompt];

  if (selectedText?.trim()) {
    parts.push(
      isEn
        ? `Selected excerpt:\n---\n${selectedText.trim()}\n---`
        : `选中的教案片段：\n---\n${selectedText.trim()}\n---`,
    );
  } else if (context.documentExcerpt?.trim()) {
    const trimmedExcerpt = context.documentExcerpt.trim().slice(0, 1200);
    parts.push(
      isEn
        ? `Existing lesson plan excerpt (for continuity):\n---\n${trimmedExcerpt}\n---`
        : `已有教案上下文参考（保持风格与进度衔接）：\n---\n${trimmedExcerpt}\n---`,
    );
  }

  return [{ role: "user", content: parts.filter(Boolean).join("\n\n") }];
}

export interface LessonAIErrorPresentation {
  message: string;
  offerPersonalKey: boolean;
}

/**
 * 统一分类 AI 辅助编辑异常（未配置、限流/每日配额、鉴权失败、网络异常），确保绝不破坏已有教案内容。
 */
export function classifyLessonAIError(err: unknown, locale: Locale): LessonAIErrorPresentation {
  const isEn = locale === "en";

  if (isAIDailyQuotaExceededError(err)) {
    return {
      message: isEn
        ? "Daily school AI quota reached. Configure your personal AI Key to continue editing."
        : "今日学校 AI 公共额度已用尽，可配置个人 AI Key 继续使用；已有教案内容未受影响。",
      offerPersonalKey: true,
    };
  }

  const status =
    err instanceof ApiError
      ? err.status
      : typeof err === "object" && err !== null && "status" in err
        ? Number((err as { status?: unknown }).status)
        : 0;
  const code =
    err instanceof ApiError
      ? err.code
      : typeof err === "object" && err !== null && "code" in err
        ? String((err as { code?: unknown }).code ?? "")
        : "";

  if (status === 401 || status === 403 || code === "UNAUTHORIZED" || code === "FORBIDDEN") {
    return {
      message: isEn
        ? "AI provider is not configured or API key is invalid. Configure your AI Key to continue."
        : "AI 服务未配置或密钥校验失败，请检查个人 AI Key 配置；已有教案内容已完整保留。",
      offerPersonalKey: true,
    };
  }

  if (status === 429 || code === "RATE_LIMITED") {
    return {
      message: isEn
        ? "AI requests are temporarily rate-limited. Please wait a moment and retry."
        : "当前 AI 请求触发限流保护，请稍后重试；已有教案内容已完整保留。",
      offerPersonalKey: false,
    };
  }

  const rawMsg = err instanceof Error ? err.message : "";
  return {
    message: isEn
      ? `AI assistant request failed${rawMsg ? ` (${rawMsg})` : ""}. Your existing lesson plan was not modified.`
      : `AI 辅助编辑请求失败${rawMsg ? `（${rawMsg}）` : ""}，已完整保留您当前的教案内容。`,
    offerPersonalKey: false,
  };
}
