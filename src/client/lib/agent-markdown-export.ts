import type {
  AgentCitationItem,
  AgentResultCard,
  AgentResultCardMetric,
  AgentRunItem,
  WorkspaceRole,
} from "@shared/types";

export interface AgentMarkdownRound {
  runId?: string;
  inputMessage: string;
  assistantOutput: string;
  createdAt?: string | null;
  status?: string;
  resultCards?: readonly AgentResultCard[];
  citations?: readonly AgentCitationItem[];
}

export interface AgentSessionMarkdownInput {
  title?: string | null;
  role: WorkspaceRole | "admin";
  sectionLabel?: string | null;
  classNameLabel?: string | null;
  studentName?: string | null;
  exportedAt?: Date;
  rounds: readonly AgentMarkdownRound[];
}

const ROLE_DISPLAY_LABEL: Record<WorkspaceRole | "admin", string> = {
  teacher: "教师视角",
  student: "学生视角",
  parent: "家长视角",
  admin: "管理员视角",
};

const SENSITIVE_PATTERNS: Array<{ pattern: RegExp; replacement: string }> = [
  // OpenAI / Anthropic / Gemini / generic secret keys
  { pattern: /\b(sk-[A-Za-z0-9_-]{12,})\b/g, replacement: "[REDACTED_KEY]" },
  { pattern: /\b(AIza[0-9A-Za-z_-]{20,})\b/g, replacement: "[REDACTED_KEY]" },
  { pattern: /\b(ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, replacement: "[REDACTED_TOKEN]" },
  { pattern: /\bBearer\s+[A-Za-z0-9._~+/-]{12,}=*/gi, replacement: "Bearer [REDACTED_TOKEN]" },
  // Key-value secret assignments (JSON, query string, or env style)
  {
    pattern:
      /((?:"|')?(?:api[_-]?key|access[_-]?token|refresh[_-]?token|authorization|password|secret|confirmationToken|token)(?:"|')?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;}&]+)/gi,
    replacement: "$1[REDACTED]",
  },
];

/**
 * 脱敏导出文本中的敏感令牌、密钥、密码及内部调试凭据。
 */
export function sanitizeExportText(raw: string | null | undefined): string {
  if (!raw) return "";
  let text = String(raw);
  for (const { pattern, replacement } of SENSITIVE_PATTERNS) {
    text = text.replace(pattern, replacement);
  }
  return text.trim();
}

function normalizeCardMetrics(metrics: AgentResultCard["metrics"]): AgentResultCardMetric[] {
  if (!metrics) return [];
  if (Array.isArray(metrics)) return metrics;
  if (typeof metrics === "object") {
    return Object.entries(metrics)
      .filter(([key]) => !/token|secret|password|apikey|debug|trace/i.test(key))
      .map(([label, value]) => ({ label, value }));
  }
  return [];
}

function formatCardItemLine(item: unknown): string {
  if (typeof item === "string") {
    return sanitizeExportText(item);
  }
  if (item && typeof item === "object") {
    const rec = item as Record<string, unknown>;
    const title =
      (typeof rec.title === "string" && rec.title) ||
      (typeof rec.label === "string" && rec.label) ||
      (typeof rec.name === "string" && rec.name) ||
      "";
    const subtitle = typeof rec.subtitle === "string" ? rec.subtitle : "";
    const badge = typeof rec.badge === "string" ? rec.badge : "";
    const parts = [sanitizeExportText(title)];
    if (badge.trim()) parts.push(`[${sanitizeExportText(badge)}]`);
    if (subtitle.trim()) parts.push(`— ${sanitizeExportText(subtitle)}`);
    return parts.filter(Boolean).join(" ");
  }
  return "";
}

function formatTimestamp(raw: string | null | undefined): string {
  if (!raw) return "";
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return sanitizeExportText(raw);
  return d.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

/**
 * 将后端 AgentRunItem 列表按时间正序转换为 Markdown 轮次输入。
 */
export function buildRoundsFromAgentRuns(runs: readonly AgentRunItem[]): AgentMarkdownRound[] {
  const ordered = [...runs].sort((a, b) => {
    const ta = Date.parse(a.createdAt || "") || 0;
    const tb = Date.parse(b.createdAt || "") || 0;
    return ta - tb;
  });

  return ordered.map((run) => ({
    runId: run.id,
    inputMessage: run.inputMessage,
    assistantOutput: run.finalOutput,
    createdAt: run.createdAt,
    status: run.status,
    resultCards: run.resultCards,
    citations: run.citations,
  }));
}

/**
 * 按时间顺序生成结构化会话 Markdown，包含会话标题、角色视角、每轮提问、
 * 结构化结果摘要、引用来源与助教回复正文，并自动脱敏敏感字段。
 */
export function buildSessionMarkdown(input: AgentSessionMarkdownInput): string {
  const title = sanitizeExportText(input.title) || "AI 助教对话记录";
  const exportedAt = input.exportedAt ?? new Date();
  const lines: string[] = [];

  lines.push(`# ${title}`);
  lines.push("");
  lines.push(`- **角色视角**：${ROLE_DISPLAY_LABEL[input.role] ?? input.role}`);
  if (input.sectionLabel?.trim()) {
    lines.push(`- **所在场景**：${sanitizeExportText(input.sectionLabel)}`);
  }
  if (input.classNameLabel?.trim()) {
    lines.push(`- **关联班级**：${sanitizeExportText(input.classNameLabel)}`);
  }
  if (input.studentName?.trim()) {
    lines.push(
      `- **${input.role === "parent" ? "关注子女" : "关注学生"}**：${sanitizeExportText(input.studentName)}`,
    );
  }
  lines.push(`- **导出时间**：${formatTimestamp(exportedAt.toISOString())}`);
  lines.push("");

  if (input.rounds.length === 0) {
    lines.push("> 暂无可导出的对话内容。");
    return `${lines.join("\n")}\n`;
  }

  input.rounds.forEach((round, index) => {
    const roundTime = formatTimestamp(round.createdAt);
    lines.push("---");
    lines.push("");
    lines.push(roundTime ? `## 第 ${index + 1} 轮（${roundTime}）` : `## 第 ${index + 1} 轮`);
    lines.push("");

    const promptText = sanitizeExportText(round.inputMessage);
    lines.push("### 提问");
    lines.push("");
    lines.push(promptText || "（无文本提问）");
    lines.push("");

    const cards = round.resultCards ?? [];
    if (cards.length > 0) {
      lines.push("### 结构化结果摘要");
      lines.push("");
      for (const card of cards) {
        const cardTitle = sanitizeExportText(card.title || card.name || "结构化结果卡片");
        const cardSummary = sanitizeExportText(card.summary || card.description);
        lines.push(`- **${cardTitle}**${cardSummary ? `：${cardSummary}` : ""}`);
        const metrics = normalizeCardMetrics(card.metrics);
        if (metrics.length > 0) {
          const metricText = metrics
            .map((m) => {
              const unit = m.unit ? ` ${sanitizeExportText(m.unit)}` : "";
              return `${sanitizeExportText(m.label)}：${sanitizeExportText(String(m.value ?? "—"))}${unit}`;
            })
            .join(" | ");
          lines.push(`  - 指标：${metricText}`);
        }
        const items = Array.isArray(card.items) ? card.items.slice(0, 10) : [];
        for (const item of items) {
          const formatted = formatCardItemLine(item);
          if (formatted) {
            lines.push(`  - ${formatted}`);
          }
        }
      }
      lines.push("");
    }

    const citations = round.citations ?? [];
    if (citations.length > 0) {
      lines.push("### 引用来源");
      lines.push("");
      const seen = new Set<string>();
      for (const c of citations) {
        const label = sanitizeExportText(c.label);
        if (!label) continue;
        const key = `${c.entityType}:${c.entityId}:${label}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const sub = c.sublabel ? `（${sanitizeExportText(c.sublabel)}）` : "";
        lines.push(`- ${label}${sub}`);
      }
      lines.push("");
    }

    const replyText = sanitizeExportText(round.assistantOutput);
    lines.push("### 助教回复");
    lines.push("");
    lines.push(replyText || "（尚无正文回复）");
    lines.push("");
  });

  return `${lines.join("\n").trimEnd()}\n`;
}

/**
 * 生成安全的本地 `.md` 文件名。
 */
export function buildSafeMarkdownFilename(title: string | null | undefined, now = new Date()): string {
  const cleaned = sanitizeExportText(title)
    .replace(/[\\/:*?"<>|\r\n\t]+/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48);
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
  return `${cleaned || "trieduos-ai-session"}-${stamp}.md`;
}

/**
 * 触发浏览器下载 `.md` 文件。
 */
export function downloadMarkdownFile(filename: string, content: string): boolean {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return false;
  }
  const safeName = filename.endsWith(".md") ? filename : `${filename}.md`;
  const blob = new Blob([content], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = safeName;
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1000);
  return true;
}
