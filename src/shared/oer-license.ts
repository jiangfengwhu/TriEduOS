import type { MistakeDifficulty } from "./types";

/**
 * Commercial-friendly OER content license allowlist.
 * Strictly distinguishes dataset CONTENT license from repository CODE license.
 * Blocks CC-BY-NC-SA 4.0 (e.g., C-Eval, CMMLU), GPL, AGPL, and unknown licenses.
 */
export const APPROVED_OER_CONTENT_LICENSES = [
  "MIT",
  "Apache-2.0",
  "CC-BY-4.0",
  "BSD-3-Clause",
  "CC0-1.0",
] as const;

const APPROVED_SET = new Set(APPROVED_OER_CONTENT_LICENSES.map((l) => l.toUpperCase()));

const BLOCKED_SOURCE_PATTERNS = [
  /c-?eval/i,
  /cmmlu/i,
  /hkust-nlp\/ceval/i,
  /haonan-li\/cmmlu/i,
];

const BLOCKED_LICENSE_PATTERNS = [
  /NC/i, // Non-Commercial (CC-BY-NC, CC-BY-NC-SA, etc.)
  /AGPL/i,
  /GPL/i,
  /LGPL/i,
  /PROPRIETARY/i,
  /ALL[\s_-]*RIGHTS[\s_-]*RESERVED/i,
];

export interface OerLicenseCheckInput {
  name: string;
  repoUrl?: string;
  codeLicense: string;
  contentLicense: string;
}

export interface OerLicenseCheckResult {
  allowed: boolean;
  normalizedContentLicense: string;
  reason: string;
}

export function validateOerSourceLicense(input: OerLicenseCheckInput): OerLicenseCheckResult {
  const name = (input.name || "").trim();
  const repoUrl = (input.repoUrl || "").trim();
  const contentLicense = (input.contentLicense || "").trim();
  const upperContent = contentLicense.toUpperCase();

  for (const pattern of BLOCKED_SOURCE_PATTERNS) {
    if (pattern.test(name) || pattern.test(repoUrl)) {
      return {
        allowed: false,
        normalizedContentLicense: contentLicense || "UNKNOWN",
        reason: `Dataset "${name || repoUrl}" is on the compliance blocklist (non-commercial CC-BY-NC-SA 4.0 content is prohibited for commercial K12 deployment).`,
      };
    }
  }

  if (!contentLicense) {
    return {
      allowed: false,
      normalizedContentLicense: "UNKNOWN",
      reason: "Dataset contentLicense is required and must be verified independently of repository codeLicense.",
    };
  }

  for (const pattern of BLOCKED_LICENSE_PATTERNS) {
    if (pattern.test(contentLicense)) {
      return {
        allowed: false,
        normalizedContentLicense: contentLicense,
        reason: `Content license "${contentLicense}" is prohibited (non-commercial or copyleft). Only MIT, Apache-2.0, CC-BY-4.0, BSD-3-Clause, or CC0-1.0 are allowed.`,
      };
    }
  }

  if (!APPROVED_SET.has(upperContent)) {
    return {
      allowed: false,
      normalizedContentLicense: contentLicense,
      reason: `Content license "${contentLicense}" is not in the approved OER allowlist (${APPROVED_OER_CONTENT_LICENSES.join(", ")}).`,
    };
  }

  return {
    allowed: true,
    normalizedContentLicense:
      APPROVED_OER_CONTENT_LICENSES.find((l) => l.toUpperCase() === upperContent) ?? contentLicense,
    reason: "Approved commercial-friendly OER content license.",
  };
}

export interface RawTalScq5kRecord {
  qid?: string | number;
  problem?: string;
  questionText?: string;
  answer_option_list?: Array<Array<{ aoVal?: string; content?: string }>> | string[];
  options?: string[];
  answer_value?: string;
  answerKey?: string;
  answer_analysis?: string[];
  explanation?: string;
  difficulty?: number | string;
  knowledge_point_routes?: string[];
  subjectCode?: string;
  locale?: "zh-CN" | "en";
}

export interface NormalizedOerQuestionInput {
  externalId: string;
  subjectCode: string;
  difficulty: MistakeDifficulty;
  questionText: string;
  options: string[];
  answerKey: string;
  explanation: string;
  knowledgePointRoutes: string[];
  locale: "zh-CN" | "en";
}

function normalizeTalDifficulty(raw: number | string | undefined): MistakeDifficulty {
  if (raw === "easy" || raw === "medium" || raw === "hard") return raw;
  const num = Number(raw);
  if (Number.isFinite(num)) {
    if (num <= 1) return "easy";
    if (num >= 3) return "hard";
    return "medium";
  }
  return "medium";
}

export function parseTalScq5kRecord(
  raw: RawTalScq5kRecord,
  index = 0,
): NormalizedOerQuestionInput | null {
  const questionText = (raw.problem ?? raw.questionText ?? "").trim();
  if (!questionText) return null;

  let options: string[] = [];
  if (Array.isArray(raw.options) && raw.options.length > 0) {
    options = raw.options.map((o) => String(o).trim()).filter(Boolean);
  } else if (Array.isArray(raw.answer_option_list)) {
    const first = raw.answer_option_list[0];
    if (Array.isArray(first)) {
      options = first
        .map((item) => {
          const val = (item?.aoVal ?? "").trim();
          const content = (item?.content ?? "").trim();
          return val ? `${val}. ${content}` : content;
        })
        .filter(Boolean);
    } else {
      options = (raw.answer_option_list as string[]).map((o) => String(o).trim()).filter(Boolean);
    }
  }

  const answerKey = (raw.answer_value ?? raw.answerKey ?? "").trim();
  const explanation = Array.isArray(raw.answer_analysis)
    ? raw.answer_analysis.join("\n").trim()
    : (raw.explanation ?? "").trim();
  const knowledgePointRoutes = Array.isArray(raw.knowledge_point_routes)
    ? raw.knowledge_point_routes.map((r) => String(r).trim()).filter(Boolean)
    : [];

  return {
    externalId: String(raw.qid ?? `TAL-${index + 1}`),
    subjectCode: (raw.subjectCode ?? "math").trim() || "math",
    difficulty: normalizeTalDifficulty(raw.difficulty),
    questionText,
    options,
    answerKey,
    explanation,
    knowledgePointRoutes,
    locale: raw.locale === "en" ? "en" : "zh-CN",
  };
}
