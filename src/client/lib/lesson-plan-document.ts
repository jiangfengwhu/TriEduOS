import type {
  LessonPlanExercise,
  LessonPlanFlowStep,
  LessonPlanLayeredData,
} from "../../shared/types";

/**
 * 无侵入式标记：标识 notes 字段已保存完整富文本教案（标准 Markdown 格式）。
 * 在普通 Markdown 渲染器中作为注释自动隐藏，导出 .md 时自动剥离。
 */
export const LESSON_RICH_DOC_MARKER = "<!-- triedu:rich-doc -->";

export interface LessonPlanDocumentSource {
  topic: string;
  subject?: string;
  gradeLevel?: number;
  durationMinutes?: number;
  objectives: string[];
  keyPoints: string[];
  difficultPoints: string[];
  teachingFlow: LessonPlanFlowStep[];
  exercises: LessonPlanExercise[];
  layeredPlan?: LessonPlanLayeredData | null;
  notes: string;
}

/**
 * 判断 notes 是否由富文本编辑器保存的完整教案文档。
 */
export function hasRichDocMarker(notes: string): boolean {
  return notes.trimStart().startsWith(LESSON_RICH_DOC_MARKER);
}

/**
 * 剥离内部富文本标记，获得干净的标准 Markdown。
 */
export function stripRichDocMarker(markdown: string): string {
  const trimmed = markdown.trimStart();
  if (!trimmed.startsWith(LESSON_RICH_DOC_MARKER)) {
    return markdown;
  }
  return trimmed.slice(LESSON_RICH_DOC_MARKER.length).replace(/^\r?\n+/, "");
}

/**
 * 为完整富文本 Markdown 添加内部标记，用于存入既有 notes 字段（0 数据库迁移）。
 */
export function withRichDocMarker(markdown: string): string {
  const clean = stripRichDocMarker(markdown).trim();
  if (!clean) return "";
  return `${LESSON_RICH_DOC_MARKER}\n${clean}`;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * 转换行内 Markdown 语法为安全 HTML（防 XSS，仅允许受控语义标签）。
 */
function renderInlineMarkdown(raw: string): string {
  // 暂存合法的 <u>...</u> 下划线片段，避免被转义同时拦截任何属性注入
  const underlinePlaceholders: string[] = [];
  const withPlaceholders = raw.replace(/<u>([\s\S]*?)<\/u>/gi, (_match, inner: string) => {
    const idx = underlinePlaceholders.length;
    underlinePlaceholders.push(inner);
    return `\uE000U_${idx}\uE001`;
  });

  let html = escapeHtml(withPlaceholders);

  // 行内代码
  html = html.replace(/`([^`\n]+)`/g, "<code>$1</code>");
  // 加粗 + 斜体
  html = html.replace(/\*\*\*([^*]+)\*\*\*/g, "<strong><em>$1</em></strong>");
  // 加粗
  html = html.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  html = html.replace(/__([^_]+)__/g, "<strong>$1</strong>");
  // 删除线
  html = html.replace(/~~([^~]+)~~/g, "<s>$1</s>");
  // 斜体
  html = html.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>");

  // 还原安全的 <u>...</u>
  html = html.replace(/\uE000U_(\d+)\uE001/g, (_match, idxStr: string) => {
    const inner = underlinePlaceholders[Number(idxStr)] ?? "";
    return `<u>${renderInlineMarkdown(inner)}</u>`;
  });

  return html;
}

function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("|")) return false;
  const cells = trimmed.replace(/^\|/, "").replace(/\|$/, "").split("|");
  return cells.length >= 1 && cells.every((cell) => /^:?-{3,}:?$/.test(cell.trim()));
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());
}

/**
 * 将 Markdown / 纯文本安全反序列化为 TipTap 富文本 HTML。
 * 支持：H1/H2/H3、加粗、斜体、下划线、删除线、无序/有序列表、任务清单、引用块、GFM 表格、分割线。
 */
export function markdownToEditorHtml(markdown: string): string {
  const clean = stripRichDocMarker(markdown).replace(/\r\n/g, "\n");
  if (!clean.trim()) {
    return "<p></p>";
  }

  const lines = clean.split("\n");
  const blocks: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // 分割线
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push("<hr />");
      i += 1;
      continue;
    }

    // 标题 H1 - H3 (及降级 H4-H6 为 H3)
    const headingMatch = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      const level = Math.min(3, headingMatch[1].length);
      blocks.push(`<h${level}>${renderInlineMarkdown(headingMatch[2].trim())}</h${level}>`);
      i += 1;
      continue;
    }

    // GFM 表格
    if (
      trimmed.includes("|") &&
      i + 1 < lines.length &&
      isTableSeparatorLine(lines[i + 1])
    ) {
      const headers = splitTableRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().includes("|")) {
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      const headerHtml = `<tr>${headers
        .map((cell) => `<th><p>${renderInlineMarkdown(cell)}</p></th>`)
        .join("")}</tr>`;
      const bodyHtml = rows
        .map((row) => {
          const padded = headers.map((_, idx) => row[idx] ?? "");
          return `<tr>${padded
            .map((cell) => `<td><p>${renderInlineMarkdown(cell)}</p></td>`)
            .join("")}</tr>`;
        })
        .join("");
      blocks.push(`<table><tbody>${headerHtml}${bodyHtml}</tbody></table>`);
      continue;
    }

    // 引用块
    if (/^>\s?/.test(trimmed)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ""));
        i += 1;
      }
      const innerParagraphs = quoteLines
        .map((ql) => `<p>${renderInlineMarkdown(ql)}</p>`)
        .join("");
      blocks.push(`<blockquote>${innerParagraphs}</blockquote>`);
      continue;
    }

    // 任务清单 - [ ] / - [x]
    if (/^[-*+]\s+\[([ xX])\]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length) {
        const m = lines[i].trim().match(/^[-*+]\s+\[([ xX])\]\s+(.*)$/);
        if (!m) break;
        const checked = m[1].toLowerCase() === "x";
        items.push(
          `<li data-type="taskItem" data-checked="${checked ? "true" : "false"}"><p>${renderInlineMarkdown(m[2])}</p></li>`,
        );
        i += 1;
      }
      blocks.push(`<ul data-type="taskList">${items.join("")}</ul>`);
      continue;
    }

    // 无序列表
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length) {
        const tLine = lines[i].trim();
        if (/^[-*+]\s+\[([ xX])\]\s+/.test(tLine)) break;
        const m = tLine.match(/^[-*+]\s+(.*)$/);
        if (!m) break;
        items.push(`<li><p>${renderInlineMarkdown(m[1])}</p></li>`);
        i += 1;
      }
      blocks.push(`<ul>${items.join("")}</ul>`);
      continue;
    }

    // 有序列表
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length) {
        const m = lines[i].trim().match(/^\d+\.\s+(.*)$/);
        if (!m) break;
        items.push(`<li><p>${renderInlineMarkdown(m[1])}</p></li>`);
        i += 1;
      }
      blocks.push(`<ol>${items.join("")}</ol>`);
      continue;
    }

    // 普通段落（合并连续非空普通行）
    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i];
      const curTrim = cur.trim();
      if (
        !curTrim ||
        /^#{1,6}\s+/.test(curTrim) ||
        /^(-{3,}|\*{3,}|_{3,})$/.test(curTrim) ||
        /^>\s?/.test(curTrim) ||
        /^[-*+]\s+/.test(curTrim) ||
        /^\d+\.\s+/.test(curTrim) ||
        (curTrim.includes("|") && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1]))
      ) {
        break;
      }
      paraLines.push(renderInlineMarkdown(curTrim));
      i += 1;
    }
    if (paraLines.length > 0) {
      blocks.push(`<p>${paraLines.join("<br />")}</p>`);
    }
  }

  return blocks.length > 0 ? blocks.join("") : "<p></p>";
}

export interface ExtractedLessonStructuredFields {
  objectives: string[];
  keyPoints: string[];
  difficultPoints: string[];
  teachingFlow: LessonPlanFlowStep[];
}

export interface LessonPlanPrintSource extends LessonPlanDocumentSource {
  className?: string;
}

export interface LessonPlanPrintMeta {
  topic: string;
  subject: string;
  gradeLabel: string;
  durationMinutes: number;
  className: string;
}

export interface LessonPlanPrintFlowItem {
  index: number;
  phase: string;
  durationMinutes: number;
  activityHtml: string;
}

export interface LessonPlanPrintTierItem {
  key: "basic" | "standard" | "challenge";
  label: string;
  objectivesHtml: string[];
  notesHtml: string;
}

export interface LessonPlanPrintExerciseItem {
  index: number;
  level: "foundation" | "standard" | "challenge";
  levelLabel: string;
  promptHtml: string;
  hintHtml: string;
}

export interface LessonPlanPrintModel {
  meta: LessonPlanPrintMeta;
  isRichDocument: boolean;
  richBodyHtml: string;
  objectivesHtml: string[];
  keyPointsHtml: string[];
  difficultPointsHtml: string[];
  teachingFlow: LessonPlanPrintFlowItem[];
  layeredTiers: LessonPlanPrintTierItem[];
  exercises: LessonPlanPrintExerciseItem[];
  notesHtml: string;
}

const GRADE_LABELS: Record<number, string> = {
  1: "一年级",
  2: "二年级",
  3: "三年级",
  4: "四年级",
  5: "五年级",
  6: "六年级",
  7: "七年级",
  8: "八年级",
  9: "九年级",
  10: "高一",
  11: "高二",
  12: "高三",
};

function formatGradeLevelLabel(gradeLevel?: number): string {
  if (!gradeLevel || !Number.isFinite(gradeLevel) || gradeLevel <= 0) {
    return "";
  }
  const rounded = Math.round(gradeLevel);
  return GRADE_LABELS[rounded] ?? `${rounded} 年级`;
}

function normalizeForDedup(text: string): string {
  return text.replace(/\r\n/g, "\n").trim();
}

function buildLayeredPrintTiers(
  layeredPlan?: LessonPlanLayeredData | null,
): { tiers: LessonPlanPrintTierItem[]; rawTexts: Set<string> } {
  const tiers: LessonPlanPrintTierItem[] = [];
  const rawTexts = new Set<string>();
  if (!layeredPlan) {
    return { tiers, rawTexts };
  }

  const defs: Array<["basic" | "standard" | "challenge", string]> = [
    ["basic", "基础层"],
    ["standard", "进阶层"],
    ["challenge", "挑战层"],
  ];

  for (const [key, label] of defs) {
    const tier = layeredPlan[key];
    if (!tier) continue;
    const cleanObjectives = (tier.objectives ?? []).map((item) => item.trim()).filter(Boolean);
    const cleanNotes = normalizeForDedup(tier.teachingFlowNotes ?? "");
    if (cleanObjectives.length === 0 && !cleanNotes) continue;
    if (cleanNotes) {
      rawTexts.add(cleanNotes);
    }
    tiers.push({
      key,
      label,
      objectivesHtml: cleanObjectives.map((item) => renderInlineMarkdown(item)),
      notesHtml: cleanNotes ? markdownToEditorHtml(cleanNotes) : "",
    });
  }

  return { tiers, rawTexts };
}

function buildPrintExercises(
  exercises: LessonPlanExercise[],
  dedupRawTexts: Set<string>,
): LessonPlanPrintExerciseItem[] {
  const result: LessonPlanPrintExerciseItem[] = [];
  for (const ex of exercises) {
    const prompt = normalizeForDedup(ex.prompt ?? "");
    if (!prompt || dedupRawTexts.has(prompt)) continue;
    const hint = normalizeForDedup(ex.hint ?? "");
    const levelLabel =
      ex.level === "foundation" ? "基础" : ex.level === "challenge" ? "挑战" : "进阶";
    result.push({
      index: result.length + 1,
      level: ex.level,
      levelLabel,
      promptHtml: markdownToEditorHtml(prompt),
      hintHtml: hint ? renderInlineMarkdown(hint) : "",
    });
  }
  return result;
}

/**
 * 基于当前编辑态（未保存草稿或已保存教案）构造无损、防 XSS 且无重复渲染的打印讲义模型。
 * - 若 notes 携带 `<!-- triedu:rich-doc -->` 富文本标记且正文非空，则以富文本正文为主渲染源，
 *   不重复输出旧版结构化目标/重难点/教学流程字段；仅在富文本未包含对应章节时补充渲染分层设计与练习。
 * - 否则按标准结构化讲义渲染元信息、目标、重难点、教学流程、分层教学设计、课堂练习与补充正文，
 *   并自动对与教学流程/分层设计完全重复的字段去重。
 */
export function buildLessonPlanPrintModel(source: LessonPlanPrintSource): LessonPlanPrintModel {
  const meta: LessonPlanPrintMeta = {
    topic: source.topic.trim() || "未命名教案",
    subject: source.subject?.trim() || "未指定学科",
    gradeLabel: formatGradeLevelLabel(source.gradeLevel),
    durationMinutes:
      Number.isFinite(source.durationMinutes) && (source.durationMinutes ?? 0) > 0
        ? Math.round(source.durationMinutes as number)
        : 45,
    className: source.className?.trim() || "",
  };

  const rawNotes = source.notes ?? "";
  const cleanRichMarkdown = hasRichDocMarker(rawNotes) ? stripRichDocMarker(rawNotes).trim() : "";
  const isRichDocument = cleanRichMarkdown.length > 0;

  const { tiers: allLayeredTiers, rawTexts: tierRawTexts } = buildLayeredPrintTiers(
    source.layeredPlan,
  );
  const allExercises = buildPrintExercises(source.exercises ?? [], tierRawTexts);

  if (isRichDocument) {
    const richHasLayeredHeading = /^#{1,3}\s+.*(?:分层教学|分层设计)/m.test(cleanRichMarkdown);
    const richHasExerciseHeading =
      /^#{1,3}\s+.*(?:随堂|课堂练习|分层练习|作业设计)/m.test(cleanRichMarkdown);

    return {
      meta,
      isRichDocument: true,
      richBodyHtml: markdownToEditorHtml(cleanRichMarkdown),
      objectivesHtml: [],
      keyPointsHtml: [],
      difficultPointsHtml: [],
      teachingFlow: [],
      layeredTiers: richHasLayeredHeading ? [] : allLayeredTiers,
      exercises: richHasExerciseHeading ? [] : allExercises,
      notesHtml: "",
    };
  }

  const objectivesHtml = (source.objectives ?? [])
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => renderInlineMarkdown(item));

  const keyPointsHtml = (source.keyPoints ?? [])
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => renderInlineMarkdown(item));

  const difficultPointsHtml = (source.difficultPoints ?? [])
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => renderInlineMarkdown(item));

  const teachingFlow: LessonPlanPrintFlowItem[] = [];
  const flowActivitySet = new Set<string>();
  for (const step of source.teachingFlow ?? []) {
    const phase = step.phase?.trim() || `环节 ${teachingFlow.length + 1}`;
    const activity = normalizeForDedup(step.activity ?? "");
    if (!activity) continue;
    flowActivitySet.add(activity);
    teachingFlow.push({
      index: teachingFlow.length + 1,
      phase,
      durationMinutes:
        Number.isFinite(step.durationMinutes) && step.durationMinutes > 0
          ? Math.round(step.durationMinutes)
          : 10,
      activityHtml: markdownToEditorHtml(activity),
    });
  }

  const trimmedNotes = normalizeForDedup(rawNotes);
  const notesDuplicatesFlow = trimmedNotes.length > 0 && flowActivitySet.has(trimmedNotes);
  const notesHtml = trimmedNotes && !notesDuplicatesFlow ? markdownToEditorHtml(trimmedNotes) : "";

  return {
    meta,
    isRichDocument: false,
    richBodyHtml: "",
    objectivesHtml,
    keyPointsHtml,
    difficultPointsHtml,
    teachingFlow,
    layeredTiers: allLayeredTiers,
    exercises: allExercises,
    notesHtml,
  };
}

/**
 * 将 LessonPlanPrintModel 序列化为纯 HTML 字符串（全量经由安全转义管线），
 * 便于测试校验打印快照的完整输出与 XSS 防护边界。
 */
export function buildLessonPlanPrintDocumentHtml(model: LessonPlanPrintModel): string {
  const parts: string[] = [];
  const metaItems: string[] = [
    `学科：${escapeHtml(model.meta.subject)}`,
    ...(model.meta.gradeLabel ? [`年级：${escapeHtml(model.meta.gradeLabel)}`] : []),
    ...(model.meta.className ? [`班级：${escapeHtml(model.meta.className)}`] : []),
    `课时：${model.meta.durationMinutes} 分钟`,
  ];

  parts.push(
    `<header class="lesson-plan-print-header"><h1>${escapeHtml(model.meta.topic)}</h1><div class="lesson-plan-print-meta">${metaItems.map((item) => `<span>${item}</span>`).join("")}</div></header>`,
  );

  if (model.isRichDocument) {
    parts.push(
      `<section class="lesson-plan-print-section"><div class="lesson-rich-prose">${model.richBodyHtml}</div></section>`,
    );
  } else {
    if (model.objectivesHtml.length > 0) {
      parts.push(
        `<section class="lesson-plan-print-section"><h2>教学目标</h2><ol>${model.objectivesHtml.map((html) => `<li>${html}</li>`).join("")}</ol></section>`,
      );
    }
    if (model.keyPointsHtml.length > 0 || model.difficultPointsHtml.length > 0) {
      const kp = model.keyPointsHtml.length
        ? `<div class="lesson-plan-print-card"><h3>教学重点</h3><ul>${model.keyPointsHtml.map((html) => `<li>${html}</li>`).join("")}</ul></div>`
        : "";
      const dp = model.difficultPointsHtml.length
        ? `<div class="lesson-plan-print-card"><h3>教学难点</h3><ul>${model.difficultPointsHtml.map((html) => `<li>${html}</li>`).join("")}</ul></div>`
        : "";
      parts.push(`<section class="lesson-plan-print-section"><h2>教学重难点</h2>${kp}${dp}</section>`);
    }
    if (model.teachingFlow.length > 0) {
      const steps = model.teachingFlow
        .map(
          (step) =>
            `<div class="lesson-plan-print-flow-step"><h3>${step.index}. ${escapeHtml(step.phase)}（${step.durationMinutes} 分钟）</h3><div class="lesson-rich-prose">${step.activityHtml}</div></div>`,
        )
        .join("");
      parts.push(`<section class="lesson-plan-print-section"><h2>教学流程</h2>${steps}</section>`);
    }
    if (model.notesHtml) {
      parts.push(
        `<section class="lesson-plan-print-section"><h2>${model.teachingFlow.length > 0 ? "教学反思与备注" : "教学流程与主教案"}</h2><div class="lesson-rich-prose">${model.notesHtml}</div></section>`,
      );
    }
  }

  if (model.layeredTiers.length > 0) {
    const tiers = model.layeredTiers
      .map((tier) => {
        const objs = tier.objectivesHtml.length
          ? `<ul>${tier.objectivesHtml.map((html) => `<li>${html}</li>`).join("")}</ul>`
          : "";
        const body = tier.notesHtml ? `<div class="lesson-rich-prose">${tier.notesHtml}</div>` : "";
        return `<div class="lesson-plan-print-tier"><h3>${escapeHtml(tier.label)}</h3>${objs}${body}</div>`;
      })
      .join("");
    parts.push(`<section class="lesson-plan-print-section"><h2>分层教学设计</h2>${tiers}</section>`);
  }

  if (model.exercises.length > 0) {
    const items = model.exercises
      .map(
        (ex) =>
          `<div class="lesson-plan-print-exercise"><div class="lesson-plan-print-exercise-title">${ex.index}. [${escapeHtml(ex.levelLabel)}]</div><div class="lesson-rich-prose">${ex.promptHtml}</div>${ex.hintHtml ? `<p class="lesson-plan-print-hint">提示：${ex.hintHtml}</p>` : ""}</div>`,
      )
      .join("");
    parts.push(
      `<section class="lesson-plan-print-section"><h2>课堂练习与作业设计</h2>${items}</section>`,
    );
  }

  return parts.join("");
}
