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

/**
 * 将既有教案数据（结构化字段 + 旧版纯文本/Markdown notes）无损转换为完整 Markdown。
 * - 若 notes 已带富文本标记，直接还原（不重复拼接）。
 * - 若结构化字段全部为空且 notes 非空，直接保留旧 notes 原文（不强行添加空标题）。
 * - 否则将所有结构化字段与旧 notes 完整组装为规范教案 Markdown。
 */
export function lessonPlanToMarkdown(source: LessonPlanDocumentSource): string {
  if (hasRichDocMarker(source.notes)) {
    return stripRichDocMarker(source.notes);
  }

  const hasStructured =
    source.objectives.length > 0 ||
    source.keyPoints.length > 0 ||
    source.difficultPoints.length > 0 ||
    source.teachingFlow.length > 0 ||
    source.exercises.length > 0 ||
    Boolean(
      source.layeredPlan &&
        (source.layeredPlan.basic || source.layeredPlan.standard || source.layeredPlan.challenge),
    );

  const rawNotes = source.notes.trim();
  if (!hasStructured) {
    if (rawNotes) {
      return rawNotes;
    }
    if (source.topic.trim()) {
      return `# ${source.topic.trim()}\n`;
    }
    return "";
  }

  const lines: string[] = [];
  if (source.topic.trim()) {
    lines.push(`# ${source.topic.trim()}`);
    lines.push("");
  }

  if (source.objectives.length > 0) {
    lines.push("## 一、教学目标");
    for (const item of source.objectives) {
      if (item.trim()) lines.push(`- [ ] ${item.trim()}`);
    }
    lines.push("");
  }

  if (source.keyPoints.length > 0) {
    lines.push("## 二、教学重点");
    for (const item of source.keyPoints) {
      if (item.trim()) lines.push(`- ${item.trim()}`);
    }
    lines.push("");
  }

  if (source.difficultPoints.length > 0) {
    lines.push("## 三、教学难点");
    for (const item of source.difficultPoints) {
      if (item.trim()) lines.push(`> ${item.trim()}`);
    }
    lines.push("");
  }

  if (source.teachingFlow.length > 0) {
    lines.push("## 四、教学流程");
    source.teachingFlow.forEach((step, idx) => {
      const title = step.phase?.trim() || `环节 ${idx + 1}`;
      const mins = Number.isFinite(step.durationMinutes) && step.durationMinutes > 0 ? step.durationMinutes : 10;
      lines.push(`### ${idx + 1}. ${title}（${mins} 分钟）`);
      if (step.activity?.trim()) {
        lines.push(step.activity.trim());
      }
      lines.push("");
    });
  }

  if (
    source.layeredPlan &&
    (source.layeredPlan.basic || source.layeredPlan.standard || source.layeredPlan.challenge)
  ) {
    lines.push("## 五、分层教学设计");
    const tiers: Array<["basic" | "standard" | "challenge", string]> = [
      ["basic", "基础层"],
      ["standard", "进阶层"],
      ["challenge", "挑战层"],
    ];
    for (const [key, label] of tiers) {
      const tier = source.layeredPlan[key];
      if (!tier) continue;
      lines.push(`### ${label}`);
      if (tier.objectives?.length) {
        for (const obj of tier.objectives) {
          if (obj.trim()) lines.push(`- ${obj.trim()}`);
        }
      }
      if (tier.teachingFlowNotes?.trim()) {
        lines.push(`> **教学调整建议**：${tier.teachingFlowNotes.trim()}`);
      }
      lines.push("");
    }
  }

  if (source.exercises.length > 0) {
    lines.push("## 六、随堂与分层练习");
    source.exercises.forEach((ex, idx) => {
      const lvl =
        ex.level === "foundation" ? "基础" : ex.level === "challenge" ? "挑战" : "进阶";
      lines.push(`${idx + 1}. **[${lvl}]** ${ex.prompt.trim()}`);
      if (ex.hint?.trim()) {
        lines.push(`> 提示：${ex.hint.trim()}`);
      }
    });
    lines.push("");
  }

  if (rawNotes) {
    lines.push("## 七、教学反思与备注");
    lines.push(rawNotes);
    lines.push("");
  }

  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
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

function unescapeHtmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function htmlInlineToMarkdown(html: string): string {
  let out = html;
  out = out.replace(/<br\s*\/?>/gi, "\n");
  out = out.replace(/<strong[^>]*>([\s\S]*?)<\/strong>/gi, (_m, inner: string) => {
    const text = htmlInlineToMarkdown(inner).trim();
    return text ? `**${text}**` : "";
  });
  out = out.replace(/<b[^>]*>([\s\S]*?)<\/b>/gi, (_m, inner: string) => {
    const text = htmlInlineToMarkdown(inner).trim();
    return text ? `**${text}**` : "";
  });
  out = out.replace(/<em[^>]*>([\s\S]*?)<\/em>/gi, (_m, inner: string) => {
    const text = htmlInlineToMarkdown(inner).trim();
    return text ? `*${text}*` : "";
  });
  out = out.replace(/<i[^>]*>([\s\S]*?)<\/i>/gi, (_m, inner: string) => {
    const text = htmlInlineToMarkdown(inner).trim();
    return text ? `*${text}*` : "";
  });
  out = out.replace(/<u[^>]*>([\s\S]*?)<\/u>/gi, (_m, inner: string) => {
    const text = htmlInlineToMarkdown(inner).trim();
    return text ? `\uE000U_OPEN\uE001${text}\uE000U_CLOSE\uE001` : "";
  });
  out = out.replace(/<(s|del|strike)[^>]*>([\s\S]*?)<\/\1>/gi, (_m, _t: string, inner: string) => {
    const text = htmlInlineToMarkdown(inner).trim();
    return text ? `~~${text}~~` : "";
  });
  out = out.replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, (_m, inner: string) => {
    const text = unescapeHtmlEntities(inner.replace(/<[^>]+>/g, ""));
    return text ? `\`${text}\`` : "";
  });
  // 移除 TipTap 任务清单内部的 label/input 包装
  out = out.replace(/<label[^>]*>[\s\S]*?<\/label>/gi, "");
  out = out.replace(/<[^>]+>/g, "");
  out = out.replace(/\uE000U_OPEN\uE001/g, "<u>").replace(/\uE000U_CLOSE\uE001/g, "</u>");
  return unescapeHtmlEntities(out);
}

/**
 * 将 TipTap 输出的 HTML 稳定序列化回规范 Markdown，用于无损持久化到既有教案字段。
 * 纯字符串实现，零 DOM 依赖，Node 单测与浏览器环境行为完全一致。
 */
export function editorHtmlToMarkdown(html: string): string {
  if (!html || !html.trim()) return "";

  // 提取顶层块级节点
  const blockPattern =
    /<(h[1-3]|p|blockquote|ul|ol|table|hr)\b([^>]*)>([\s\S]*?)<\/\1>|<hr\b[^>]*\/?>/gi;

  const chunks: string[] = [];
  let match: RegExpExecArray | null;

  while ((match = blockPattern.exec(html)) !== null) {
    const full = match[0];
    const tag = (match[1] ?? "hr").toLowerCase();
    const attrs = match[2] ?? "";
    const inner = match[3] ?? "";

    if (tag === "hr" || full.toLowerCase().startsWith("<hr")) {
      chunks.push("---");
      continue;
    }

    if (tag === "h1" || tag === "h2" || tag === "h3") {
      const level = Number(tag[1]);
      const text = htmlInlineToMarkdown(inner).trim();
      if (text) chunks.push(`${"#".repeat(level)} ${text}`);
      continue;
    }

    if (tag === "p") {
      const text = htmlInlineToMarkdown(inner).trim();
      if (text) chunks.push(text);
      continue;
    }

    if (tag === "blockquote") {
      const innerPs = [...inner.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)];
      const quoteLines =
        innerPs.length > 0
          ? innerPs.map((m) => htmlInlineToMarkdown(m[1]).trim()).filter(Boolean)
          : [htmlInlineToMarkdown(inner).trim()].filter(Boolean);
      if (quoteLines.length > 0) {
        chunks.push(quoteLines.map((l) => `> ${l}`).join("\n"));
      }
      continue;
    }

    if (tag === "ul") {
      const isTaskList = /data-type\s*=\s*["']taskList["']/i.test(attrs);
      const liMatches = [...inner.matchAll(/<li\b([^>]*)>([\s\S]*?)<\/li>/gi)];
      const lines: string[] = [];
      for (const li of liMatches) {
        const liAttrs = li[1] ?? "";
        const liInner = li[2] ?? "";
        const text = htmlInlineToMarkdown(liInner).trim();
        if (!text) continue;
        if (isTaskList || /data-type\s*=\s*["']taskItem["']/i.test(liAttrs)) {
          const checked = /data-checked\s*=\s*["']true["']/i.test(liAttrs);
          lines.push(`- [${checked ? "x" : " "}] ${text}`);
        } else {
          lines.push(`- ${text}`);
        }
      }
      if (lines.length > 0) chunks.push(lines.join("\n"));
      continue;
    }

    if (tag === "ol") {
      const liMatches = [...inner.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)];
      const lines: string[] = [];
      liMatches.forEach((li, idx) => {
        const text = htmlInlineToMarkdown(li[1] ?? "").trim();
        if (text) lines.push(`${idx + 1}. ${text}`);
      });
      if (lines.length > 0) chunks.push(lines.join("\n"));
      continue;
    }

    if (tag === "table") {
      const rowMatches = [...inner.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)];
      const matrix: string[][] = [];
      for (const row of rowMatches) {
        const cellMatches = [...row[1].matchAll(/<(th|td)\b[^>]*>([\s\S]*?)<\/\1>/gi)];
        if (cellMatches.length > 0) {
          matrix.push(
            cellMatches.map((c) =>
              htmlInlineToMarkdown(c[2] ?? "")
                .replace(/\n+/g, " ")
                .replace(/\|/g, "\\|")
                .trim(),
            ),
          );
        }
      }
      if (matrix.length > 0) {
        const colCount = Math.max(...matrix.map((r) => r.length));
        const normalized = matrix.map((r) =>
          Array.from({ length: colCount }, (_, idx) => r[idx] ?? ""),
        );
        const headerLine = `| ${normalized[0].join(" | ")} |`;
        const sepLine = `| ${Array.from({ length: colCount }, () => "---").join(" | ")} |`;
        const bodyLines = normalized.slice(1).map((r) => `| ${r.join(" | ")} |`);
        chunks.push([headerLine, sepLine, ...bodyLines].join("\n"));
      }
    }
  }

  return chunks.join("\n\n").trim();
}

function stripListPrefix(line: string): string {
  return line
    .trim()
    .replace(/^[-*+]\s+\[[ xX]\]\s+/, "")
    .replace(/^[-*+]\s+/, "")
    .replace(/^\d+\.\s+/, "")
    .replace(/^>\s?/, "")
    .trim();
}

export interface ExtractedLessonStructuredFields {
  objectives: string[];
  keyPoints: string[];
  difficultPoints: string[];
  teachingFlow: LessonPlanFlowStep[];
}

/**
 * 从富文本 Markdown 中尽量同步提取结构化教案字段（教学目标、教学重点、教学难点、教学流程）。
 * 若某分段在富文本中未显式出现，则保留 fallback 原值，确保下游「转为作业」「打印讲义」不丢失数据。
 */
export function extractStructuredFieldsFromMarkdown(
  markdown: string,
  fallback: ExtractedLessonStructuredFields,
): ExtractedLessonStructuredFields {
  const clean = stripRichDocMarker(markdown).replace(/\r\n/g, "\n");
  if (!clean.trim()) {
    return fallback;
  }

  const lines = clean.split("\n");
  let section: "none" | "objectives" | "keyPoints" | "difficultPoints" | "teachingFlow" = "none";

  const objectives: string[] = [];
  const keyPoints: string[] = [];
  const difficultPoints: string[] = [];
  const teachingFlow: LessonPlanFlowStep[] = [];
  let currentStep: LessonPlanFlowStep | null = null;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    const h2 = trimmed.match(/^##\s+(.+)$/);
    if (h2) {
      if (currentStep) {
        teachingFlow.push(currentStep);
        currentStep = null;
      }
      const title = h2[1];
      if (/教学目标|学习目标|Learning Objectives/i.test(title)) {
        section = "objectives";
      } else if (/教学重点|核心重点|Key Points/i.test(title)) {
        section = "keyPoints";
      } else if (/教学难点|重难点突破|Difficult Points/i.test(title)) {
        section = "difficultPoints";
      } else if (/教学流程|教学过程|教学环节|Teaching Flow/i.test(title)) {
        section = "teachingFlow";
      } else {
        section = "none";
      }
      continue;
    }

    if (section === "objectives") {
      const item = stripListPrefix(trimmed);
      if (item) objectives.push(item);
    } else if (section === "keyPoints") {
      const item = stripListPrefix(trimmed);
      if (item) keyPoints.push(item);
    } else if (section === "difficultPoints") {
      const item = stripListPrefix(trimmed);
      if (item) difficultPoints.push(item);
    } else if (section === "teachingFlow") {
      const h3 = trimmed.match(/^###\s+(.+)$/);
      if (h3) {
        if (currentStep) teachingFlow.push(currentStep);
        const rawHeading = h3[1].replace(/^\d+\.\s*/, "").trim();
        const durMatch = rawHeading.match(/[（(]\s*(\d+)\s*(?:分钟|min|mins?)\s*[）)]/i);
        const durationMinutes = durMatch ? Math.max(1, Number(durMatch[1])) : 10;
        const phase = rawHeading.replace(/[（(]\s*\d+\s*(?:分钟|min|mins?)\s*[）)]/gi, "").trim();
        currentStep = { phase: phase || rawHeading, durationMinutes, activity: "" };
      } else if (currentStep) {
        currentStep.activity = currentStep.activity
          ? `${currentStep.activity}\n${trimmed}`
          : trimmed;
      }
    }
  }

  if (currentStep) {
    teachingFlow.push(currentStep);
  }

  return {
    objectives: objectives.length > 0 ? objectives : fallback.objectives,
    keyPoints: keyPoints.length > 0 ? keyPoints : fallback.keyPoints,
    difficultPoints: difficultPoints.length > 0 ? difficultPoints : fallback.difficultPoints,
    teachingFlow: teachingFlow.length > 0 ? teachingFlow : fallback.teachingFlow,
  };
}
