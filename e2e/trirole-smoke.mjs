#!/usr/bin/env node
/**
 * TriEduOS Tri-Role 18-Entry Zero-Error Read-Only Smoke Suite (Playwright Chromium)
 *
 * Inspects all 18 core sidebar entries across Teacher (7), Student (6), and Parent (5)
 * demo accounts in read-only mode, asserting:
 *   1. Zero uncaught `pageerror` exceptions
 *   2. Zero `console.error` logs (including `[TriEduOS ErrorBoundary]`)
 *   3. Zero HTTP 5xx responses
 *   4. No `ErrorBoundary` fallback UI rendered
 *
 * Environment variables:
 *   SMOKE_MODE               Gate mode: availability (default), contrast, or all
 *   SMOKE_CHECK_CONTRAST     "1" to run WCAG 2.1 AA contrast audit, "0" to skip (default: "0" in availability mode, "1" in contrast/all mode)
 *   SMOKE_FAIL_ON_CONTRAST   "1" to fail process exit code on contrast violations, "0" to keep contrast non-blocking (default: "0" in availability/all mode, "1" in contrast mode)
 *   SMOKE_BASE_URL           Target origin (default: http://127.0.0.1:8787, or https://eduos.297782.xyz with --live)
 *   SMOKE_OUTPUT_DIR         Output directory for JSON report & screenshots (default: e2e/artifacts)
 *   SMOKE_REPORT_PATH        Explicit JSON report path (default: <SMOKE_OUTPUT_DIR>/trirole-smoke-report.json)
 *   SMOKE_TIMEOUT_MS         Per-page/navigation timeout in ms (default: 25000)
 *   SMOKE_SETTLE_MS          Post-navigation settle wait in ms (default: 1200)
 *   SMOKE_RETRIES            Transient network error retry count (default: 1)
 *   SMOKE_EXECUTABLE_PATH    Optional explicit Chromium binary path
 *   SMOKE_ACCOUNT            Optional single secret containing all 3 roles' credentials (3 lines: email<sep>password per role, or 6 lines: alternating email/password for teacher, student, parent)
 *   SMOKE_TEACHER_EMAIL      Teacher smoke account email (required in --live mode unless SMOKE_ACCOUNT is set)
 *   SMOKE_TEACHER_PASSWORD   Teacher smoke account password (required in --live mode unless SMOKE_ACCOUNT is set)
 *   SMOKE_STUDENT_EMAIL      Student smoke account email (required in --live mode unless SMOKE_ACCOUNT is set)
 *   SMOKE_STUDENT_PASSWORD   Student smoke account password (required in --live mode unless SMOKE_ACCOUNT is set)
 *   SMOKE_PARENT_EMAIL       Parent smoke account email (required in --live mode unless SMOKE_ACCOUNT is set)
 *   SMOKE_PARENT_PASSWORD    Parent smoke account password (required in --live mode unless SMOKE_ACCOUNT is set)
 *   GITHUB_STEP_SUMMARY      When set, appends Markdown summary table for GitHub Actions Job Summary
 */

import { existsSync, mkdirSync, writeFileSync, appendFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { chromium } from "@playwright/test";

export const DEFAULT_LOCAL_BASE_URL = "http://127.0.0.1:8787";
export const DEFAULT_LIVE_BASE_URL = "https://eduos.297782.xyz";
export const DESKTOP_NAV_SELECTOR =
  "nav[data-testid='app-shell-desktop-nav'], aside nav, header nav[data-testid='parent-desktop-nav']";
export const LOGIN_IDENTIFIER_SELECTOR = [
  'form input[data-testid="auth-login-identifier-input"]',
  'form input[name="identifier"]',
  'form input[name="email"]',
  'form input[autocomplete="username"]',
  'form input[type="email"]',
  'form input[type="text"]',
].join(", ");
export const LOGIN_PASSWORD_SELECTOR = [
  'form input[data-testid="auth-login-password-input"]',
  'form input[name="password"]',
  'form input[type="password"]',
  'form input[autocomplete="current-password"]',
].join(", ");
export const LOGIN_SUBMIT_SELECTOR = [
  'form button[data-testid="auth-login-submit"]',
  'form button[type="submit"]',
].join(", ");
export const CONTRAST_VIEWPORTS = [
  { id: "desktop", width: 1440, height: 900 },
  { id: "mobile", width: 390, height: 844 },
];
export const CONTRAST_THEMES = ["light", "dark"];
export const MOBILE_CONTRAST_TABS_BY_ROLE = {
  teacher: new Set(["overview", "lesson-prep"]),
  student: new Set(["overview", "assignments", "mistakes"]),
  parent: new Set(["overview", "weekly-report"]),
};

export const MOBILE_LAYOUT_VIEWPORT = { width: 390, height: 844 };

export const MOBILE_GUARDRAIL_TABS_BY_ROLE = {
  teacher: new Set(["overview"]),
  student: new Set(["overview", "textbooks"]),
  parent: new Set(["overview", "weekly-report"]),
};

export const DETACHED_GLOBAL_AGENT_SELECTORS = [
  "[data-testid='global-agent-trigger']",
  "[data-testid='global-agent-dock']",
  "#global-agent-drawer",
];

export const INLINE_AI_EXPECTED_TABS_BY_ROLE = {
  teacher: new Set(["overview", "classes", "assignments", "messages"]),
  student: new Set(["overview", "assignments", "mistakes"]),
  parent: new Set(["overview"]),
};

export const ERROR_BOUNDARY_SIGNATURES = [
  "页面渲染遇到一点小问题",
  "已自动隔离本次异常",
  "Something went wrong",
  "This error was safely isolated",
];

export const TRI_ROLE_ENTRIES = [
  {
    role: "teacher",
    roleLabel: "教师端",
    demoTestId: "auth-demo-teacher",
    demoButtonPattern: /林老师|演示教师|Demo Teacher/i,
    credentialEnv: {
      email: "SMOKE_TEACHER_EMAIL",
      password: "SMOKE_TEACHER_PASSWORD",
    },
    navItems: [
      { id: "overview", labelZh: "教学书桌", labelEn: "Teaching Desk" },
      { id: "classes", labelZh: "班级花名册", labelEn: "Class Roster" },
      { id: "lesson-prep", labelZh: "活页备课", labelEn: "Lesson Prep" },
      { id: "assignments", labelZh: "作业与批改", labelEn: "Assignments & Grading" },
      { id: "gradebook", labelZh: "教务成绩册", labelEn: "Gradebook" },
      { id: "timetable", labelZh: "课表与考勤", labelEn: "Timetable & Attendance" },
      { id: "toolkit", labelZh: "课堂工具箱", labelEn: "Classroom Toolkit" },
      { id: "messages", labelZh: "家校书信", labelEn: "Home-School Messages" },
      { id: "system", labelZh: "回收站与AI设置", labelEn: "Recycle Bin & AI Settings" },
    ],
  },
  {
    role: "student",
    roleLabel: "学生端",
    demoTestId: "auth-demo-student",
    demoButtonPattern: /陈同学|演示学生|Demo Student/i,
    credentialEnv: {
      email: "SMOKE_STUDENT_EMAIL",
      password: "SMOKE_STUDENT_PASSWORD",
    },
    navItems: [
      { id: "overview", labelZh: "学习书桌", labelEn: "Study Desk" },
      { id: "assignments", labelZh: "活页作业", labelEn: "Assignments" },
      { id: "mistakes", labelZh: "错题活页本", labelEn: "Mistake Notebook" },
      { id: "knowledge-graph", labelZh: "知识图谱", labelEn: "Knowledge Graph" },
      { id: "tutor", labelZh: "苏格拉底助教", labelEn: "Socratic AI Tutor" },
      { id: "textbooks", labelZh: "教材阅读台", labelEn: "Textbooks Reader" },
      { id: "schedule", labelZh: "课表与公告", labelEn: "Schedule & Notices" },
    ],
  },
  {
    role: "parent",
    roleLabel: "家长端",
    demoTestId: "auth-demo-parent",
    demoButtonPattern: /陈家长|演示家长|Demo Parent/i,
    credentialEnv: {
      email: "SMOKE_PARENT_EMAIL",
      password: "SMOKE_PARENT_PASSWORD",
    },
    navItems: [
      { id: "overview", labelZh: "伴学手账", labelEn: "Companion Journal" },
      { id: "weekly-report", labelZh: "成长周报", labelEn: "Weekly Report" },
      { id: "timetable", labelZh: "课表与通知", labelEn: "Timetable & Notices" },
      { id: "messages", labelZh: "家校信箱", labelEn: "Home-School Inbox" },
    ],
  },
];

export const SMOKE_CREDENTIAL_ENV_VARS = TRI_ROLE_ENTRIES.flatMap((r) => [
  r.credentialEnv.email,
  r.credentialEnv.password,
]);

const BASIC_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+$/;
const THREE_LINE_CREDENTIAL_PATTERN = /^([^\s:,]+)(?:[\t ]+|:[\t ]*|,[\t ]*)(.+)$/;

function buildSmokeAccountFormatError(detail) {
  return [
    `[smoke] SMOKE_ACCOUNT 格式不合法：${detail}`,
    "支持以下两种格式（按教师、学生、家长顺序，自动忽略空行与 \\r）：",
    "  1) 3 行格式：每行一个角色，使用空格、制表符、英文冒号(:)或逗号(,)分隔邮箱与密码",
    "  2) 6 行格式：依次为教师邮箱、教师密码、学生邮箱、学生密码、家长邮箱、家长密码",
    "（为保护凭据安全，错误日志不会输出任何账密原文。）",
  ].join("\n");
}

export function parseSmokeAccount(raw) {
  const normalized = String(raw ?? "").replace(/\r\n?/g, "\n");
  const lines = normalized
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  if (lines.length !== 3 && lines.length !== 6) {
    return {
      ok: false,
      format: null,
      credentials: null,
      errorMessage: buildSmokeAccountFormatError(
        `实际解析到 ${lines.length} 行非空内容，必须为 3 行（每行邮箱+密码）或 6 行（邮箱与密码逐行交替）。`,
      ),
    };
  }

  const credentials = {};

  if (lines.length === 3) {
    for (let i = 0; i < TRI_ROLE_ENTRIES.length; i += 1) {
      const roleSpec = TRI_ROLE_ENTRIES[i];
      const match = THREE_LINE_CREDENTIAL_PATTERN.exec(lines[i]);
      if (!match) {
        return {
          ok: false,
          format: null,
          credentials: null,
          errorMessage: buildSmokeAccountFormatError(
            `第 ${i + 1} 行（${roleSpec.roleLabel}）缺少有效分隔符或缺少邮箱/密码。`,
          ),
        };
      }

      const email = match[1].trim();
      const password = match[2];
      if (!BASIC_EMAIL_PATTERN.test(email)) {
        return {
          ok: false,
          format: null,
          credentials: null,
          errorMessage: buildSmokeAccountFormatError(
            `第 ${i + 1} 行（${roleSpec.roleLabel}）邮箱格式无效。`,
          ),
        };
      }
      if (password.trim().length === 0) {
        return {
          ok: false,
          format: null,
          credentials: null,
          errorMessage: buildSmokeAccountFormatError(
            `第 ${i + 1} 行（${roleSpec.roleLabel}）缺少密码。`,
          ),
        };
      }

      credentials[roleSpec.role] = { email, password };
    }

    return {
      ok: true,
      format: "3-line",
      credentials,
      errorMessage: null,
    };
  }

  for (let i = 0; i < TRI_ROLE_ENTRIES.length; i += 1) {
    const roleSpec = TRI_ROLE_ENTRIES[i];
    const emailLineNo = i * 2 + 1;
    const passwordLineNo = i * 2 + 2;
    const email = lines[i * 2];
    const password = lines[i * 2 + 1];

    if (!BASIC_EMAIL_PATTERN.test(email)) {
      return {
        ok: false,
        format: null,
        credentials: null,
        errorMessage: buildSmokeAccountFormatError(
          `第 ${emailLineNo} 行（${roleSpec.roleLabel}邮箱）格式无效。`,
        ),
      };
    }
    if (password.length === 0) {
      return {
        ok: false,
        format: null,
        credentials: null,
        errorMessage: buildSmokeAccountFormatError(
          `第 ${passwordLineNo} 行（${roleSpec.roleLabel}密码）为空。`,
        ),
      };
    }

    credentials[roleSpec.role] = { email, password };
  }

  return {
    ok: true,
    format: "6-line",
    credentials,
    errorMessage: null,
  };
}

export function resolveRoleAuthPlan(argv = [], env = {}) {
  const isLive = argv.includes("--live");
  const missingEnvVars = [];
  const roleAuthMap = {};

  const individualByRole = {};
  let allSixIndividualPresent = true;
  for (const roleSpec of TRI_ROLE_ENTRIES) {
    const emailKey = roleSpec.credentialEnv.email;
    const passwordKey = roleSpec.credentialEnv.password;
    const email = String(env[emailKey] ?? "").trim();
    const password = String(env[passwordKey] ?? "");
    const hasEmail = email.length > 0;
    const hasPassword = password.trim().length > 0;
    if (!hasEmail || !hasPassword) {
      allSixIndividualPresent = false;
    }
    individualByRole[roleSpec.role] = {
      emailKey,
      passwordKey,
      email,
      password,
      hasEmail,
      hasPassword,
    };
  }

  const rawSmokeAccount = String(env.SMOKE_ACCOUNT ?? "");
  const hasSmokeAccount = rawSmokeAccount.trim().length > 0;
  let parsedSmokeAccount = null;

  if (!allSixIndividualPresent && hasSmokeAccount) {
    parsedSmokeAccount = parseSmokeAccount(rawSmokeAccount);
    if (!parsedSmokeAccount.ok) {
      for (const roleSpec of TRI_ROLE_ENTRIES) {
        roleAuthMap[roleSpec.role] = { mode: "credentials", email: "", password: "" };
      }
      return {
        ok: false,
        isLive,
        missingEnvVars: [],
        roleAuthMap,
        errorMessage: parsedSmokeAccount.errorMessage,
      };
    }
  }

  for (const roleSpec of TRI_ROLE_ENTRIES) {
    const { emailKey, passwordKey, email, password, hasEmail, hasPassword } =
      individualByRole[roleSpec.role];

    if (hasEmail && hasPassword) {
      roleAuthMap[roleSpec.role] = {
        mode: "credentials",
        email,
        password,
      };
      continue;
    }

    if (hasEmail || hasPassword) {
      if (!hasEmail) missingEnvVars.push(emailKey);
      if (!hasPassword) missingEnvVars.push(passwordKey);
      roleAuthMap[roleSpec.role] = {
        mode: "credentials",
        email,
        password,
      };
      continue;
    }

    if (parsedSmokeAccount?.ok) {
      const accountCreds = parsedSmokeAccount.credentials[roleSpec.role];
      roleAuthMap[roleSpec.role] = {
        mode: "credentials",
        email: accountCreds.email,
        password: accountCreds.password,
      };
      continue;
    }

    if (isLive) {
      missingEnvVars.push(emailKey, passwordKey);
      roleAuthMap[roleSpec.role] = {
        mode: "credentials",
        email: "",
        password: "",
      };
    } else {
      roleAuthMap[roleSpec.role] = {
        mode: "demo",
      };
    }
  }

  if (missingEnvVars.length > 0) {
    const reason = isLive
      ? "处于 --live 实机冒烟模式（生产环境已关闭免密演示登录），必须提供完整的三端邮箱+密码凭据环境变量（或配置单个 SMOKE_ACCOUNT）。"
      : "检测到部分角色仅配置了邮箱或密码中的一项，请补全缺失的配对环境变量（或同时留空以回退本地免密演示登录）。";
    const errorMessage = [
      `[smoke] 缺少必需的冒烟账号凭据环境变量：${missingEnvVars.join(", ")}`,
      reason,
      "请在运行环境或 GitHub Actions Secrets 中配置以下任一方式：",
      "  方式一（推荐）：配置单个 SMOKE_ACCOUNT（3 行：每行邮箱+密码，或 6 行：邮箱与密码逐行交替，依次为教师、学生、家长）",
      "  方式二（兼容）：配置以下 6 个独立环境变量：",
      "    - SMOKE_TEACHER_EMAIL / SMOKE_TEACHER_PASSWORD（教师端测试账号）",
      "    - SMOKE_STUDENT_EMAIL / SMOKE_STUDENT_PASSWORD（学生端测试账号）",
      "    - SMOKE_PARENT_EMAIL / SMOKE_PARENT_PASSWORD（家长端测试账号）",
    ].join("\n");

    return {
      ok: false,
      isLive,
      missingEnvVars,
      roleAuthMap,
      errorMessage,
    };
  }

  return {
    ok: true,
    isLive,
    missingEnvVars: [],
    roleAuthMap,
    errorMessage: null,
  };
}

function parsePositiveInt(raw, fallback) {
  const n = Number.parseInt(String(raw ?? ""), 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function parseNonNegativeInt(raw, fallback) {
  const n = Number.parseInt(String(raw ?? ""), 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function isTransientNetworkError(err) {
  if (err && typeof err === "object" && err.nonTransient) {
    return false;
  }
  const msg = String(err?.message ?? err ?? "");
  return /net::ERR_|ECONNRESET|ECONNREFUSED|ETIMEDOUT|Timeout|Navigation failed because page was closed|Target page, context or browser has been closed/i.test(
    msg,
  );
}

function parseBooleanEnv(raw) {
  if (raw === undefined || raw === null) return null;
  const normalized = String(raw).trim().toLowerCase();
  if (normalized === "" ) return null;
  if (normalized === "1" || normalized === "true" || normalized === "yes" || normalized === "on") {
    return true;
  }
  if (normalized === "0" || normalized === "false" || normalized === "no" || normalized === "off") {
    return false;
  }
  return null;
}

export function resolveSmokeGateMode(argv = [], env = {}) {
  let mode = null;

  for (const arg of argv) {
    if (arg === "--availability-only") {
      mode = "availability";
    } else if (arg === "--contrast-audit" || arg === "--contrast") {
      mode = "contrast";
    } else if (arg === "--with-contrast") {
      mode = "all";
    } else if (arg.startsWith("--mode=")) {
      const candidate = arg.slice("--mode=".length).trim().toLowerCase();
      if (candidate === "availability" || candidate === "contrast" || candidate === "all") {
        mode = candidate;
      }
    }
  }

  if (!mode) {
    const envMode = String(env.SMOKE_MODE ?? "").trim().toLowerCase();
    if (envMode === "availability" || envMode === "contrast" || envMode === "all") {
      mode = envMode;
    }
  }

  const checkContrastOverride = parseBooleanEnv(env.SMOKE_CHECK_CONTRAST);
  const failOnContrastOverride = parseBooleanEnv(env.SMOKE_FAIL_ON_CONTRAST);

  if (!mode) {
    if (checkContrastOverride === true && failOnContrastOverride === true) {
      mode = "contrast";
    } else if (checkContrastOverride === true) {
      mode = "all";
    } else {
      mode = "availability";
    }
  }

  const defaultCheckContrast = mode !== "availability";
  const defaultFailOnContrast = mode === "contrast";

  const checkContrast =
    checkContrastOverride !== null ? checkContrastOverride : defaultCheckContrast;
  const failOnContrast = checkContrast
    ? failOnContrastOverride !== null
      ? failOnContrastOverride
      : defaultFailOnContrast
    : false;

  return {
    mode,
    checkContrast,
    failOnContrast,
  };
}

export function computeSmokeExitCode(summary, gateMode = { failOnContrast: false }) {
  const runtimeFailed = Number(summary?.runtimeFailed ?? summary?.failed ?? 0);
  if (runtimeFailed > 0) {
    return 1;
  }
  if (gateMode?.failOnContrast) {
    const contrastFailed = Number(
      summary?.contrastEntriesFailed ?? summary?.contrastChecksFailed ?? 0,
    );
    if (contrastFailed > 0) {
      return 1;
    }
  }
  return 0;
}

function resolveBaseUrl(argv, env) {
  const isLiveFlag = argv.includes("--live");
  const fromEnv = (env.SMOKE_BASE_URL ?? "").trim();
  const raw = fromEnv || (isLiveFlag ? DEFAULT_LIVE_BASE_URL : DEFAULT_LOCAL_BASE_URL);
  return raw.replace(/\/+$/, "");
}

function resolveChromiumLaunchOptions(env) {
  const launchOptions = {
    headless: true,
    args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"],
  };

  const explicit = (env.SMOKE_EXECUTABLE_PATH ?? "").trim();
  if (explicit && existsSync(explicit)) {
    launchOptions.executablePath = explicit;
    return launchOptions;
  }

  // Prefer Playwright-managed Chromium; fallback to system google-chrome if Playwright binary is absent
  try {
    const pwExec = chromium.executablePath();
    if (pwExec && existsSync(pwExec)) {
      return launchOptions;
    }
  } catch {
    // ignore and fallback
  }

  if (existsSync("/usr/bin/google-chrome")) {
    launchOptions.executablePath = "/usr/bin/google-chrome";
  }
  return launchOptions;
}

async function detectErrorBoundaryUI(page) {
  const bodyText = await page
    .locator("body")
    .innerText({ timeout: 5000 })
    .catch(() => "");
  const matched = ERROR_BOUNDARY_SIGNATURES.filter((sig) => bodyText.includes(sig));
  return {
    triggered: matched.length > 0,
    matchedSignatures: matched,
  };
}

async function auditInlineContextualAI(page, role, tabId) {
  const expectedInline = Boolean(INLINE_AI_EXPECTED_TABS_BY_ROLE[role]?.has(tabId));
  if (expectedInline) {
    await page
      .locator(
        "[data-inline-contextual-ai='true'], [data-testid='timed-quiz-ai-locked-banner'], [data-testid='exam-ai-locked-badge']",
      )
      .first()
      .waitFor({ state: "attached", timeout: 4000 })
      .catch(() => {});
  }
  return page
    .evaluate(
      ({ detachedSelectors, expectInline }) => {
        const foundDetached = detachedSelectors.filter((sel) => Boolean(document.querySelector(sel)));
        const inlineCount = document.querySelectorAll("[data-inline-contextual-ai='true']").length;
        const examLocked = Boolean(
          document.querySelector("[data-testid='timed-quiz-ai-locked-banner']") ||
            document.querySelector("[data-testid='exam-ai-locked-badge']"),
        );
        return {
          detachedSelectorsFound: foundDetached,
          inlineAiCount: inlineCount,
          expectedInline: expectInline,
          passed: foundDetached.length === 0 && (!expectInline || examLocked || inlineCount > 0),
        };
      },
      { detachedSelectors: DETACHED_GLOBAL_AGENT_SELECTORS, expectInline: expectedInline },
    )
    .catch(() => ({
      detachedSelectorsFound: [],
      inlineAiCount: 0,
      expectedInline,
      passed: true,
    }));
}

export function computeBoundingBoxOverlap(a, b) {
  if (!a || !b) {
    return { overlapWidth: 0, overlapHeight: 0, overlaps: false };
  }
  const overlapWidth = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
  const overlapHeight = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  return {
    overlapWidth: Number(overlapWidth.toFixed(2)),
    overlapHeight: Number(overlapHeight.toFixed(2)),
    overlaps: overlapWidth > 0.5 && overlapHeight > 0.5,
  };
}

export function parseRgbChannels(raw) {
  if (!raw) return null;
  const match = String(raw)
    .trim()
    .match(/^rgba?\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)(?:\s*,\s*([0-9.]+))?\s*\)$/i);
  if (!match) return null;
  return {
    r: Math.max(0, Math.min(255, Number(match[1]))),
    g: Math.max(0, Math.min(255, Number(match[2]))),
    b: Math.max(0, Math.min(255, Number(match[3]))),
    a: match[4] !== undefined ? Math.max(0, Math.min(1, Number(match[4]))) : 1,
  };
}

export function computeRelativeLuminance(rgb) {
  if (!rgb) return 0;
  const toLinear = (channel) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLinear(rgb.r) + 0.7152 * toLinear(rgb.g) + 0.0722 * toLinear(rgb.b);
}

export function isHighBrightnessDarkSvgFill(rawFill, tagName = "") {
  const rgb = parseRgbChannels(rawFill);
  if (!rgb || rgb.a < 0.05) return false;
  const lum = computeRelativeLuminance(rgb);
  if (String(tagName).toLowerCase() === "rect") {
    return lum >= 0.25;
  }
  return lum >= 0.78;
}

export async function auditMobileLayoutGuardrails(page, role, tabId) {
  const targetTabs = MOBILE_GUARDRAIL_TABS_BY_ROLE[role];
  if (!targetTabs || !targetTabs.has(tabId)) {
    return { checked: false, passed: true, violations: [] };
  }

  const violations = [];
  const themesToCheck = role === "student" && tabId === "overview" ? ["dark"] : ["light", "dark"];

  await page.setViewportSize(MOBILE_LAYOUT_VIEWPORT);
  await page.waitForTimeout(140);

  try {
    for (const theme of themesToCheck) {
      await applyPageTheme(page, theme);

      if (
        (role === "teacher" && tabId === "overview") ||
        (role === "student" && tabId === "textbooks")
      ) {
        const overflow = await page.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
        }));
        if (overflow.scrollWidth > overflow.innerWidth) {
          violations.push(
            `390px horizontal overflow on ${role}/${tabId} (${theme}): scrollWidth=${overflow.scrollWidth} > innerWidth=${overflow.innerWidth}`,
          );
        }
      }

      if (role === "parent" && (tabId === "overview" || tabId === "weekly-report")) {
        const headerAudit = await page.evaluate(() => {
          const scrollWidth = document.documentElement.scrollWidth;
          const innerWidth = window.innerWidth;
          const header = document.querySelector(
            "header[data-testid='app-shell-header'], header[data-testid='parent-workbench-header']",
          );
          if (!header) {
            return { scrollWidth, innerWidth, headerFound: false, buttons: [] };
          }
          const buttons = [];
          for (const btn of header.querySelectorAll("button")) {
            const st = window.getComputedStyle(btn);
            if (st.display === "none" || st.visibility === "hidden" || Number(st.opacity) < 0.05) {
              continue;
            }
            const rect = btn.getBoundingClientRect();
            if (rect.width <= 1 || rect.height <= 1) continue;
            buttons.push({
              id: btn.getAttribute("data-testid") || btn.getAttribute("aria-label") || "button",
              left: rect.left,
              top: rect.top,
              right: rect.right,
              bottom: rect.bottom,
            });
          }
          return { scrollWidth, innerWidth, headerFound: true, buttons };
        });

        if (headerAudit.scrollWidth > headerAudit.innerWidth) {
          violations.push(
            `390px horizontal overflow on parent/${tabId} (${theme}): scrollWidth=${headerAudit.scrollWidth} > innerWidth=${headerAudit.innerWidth}`,
          );
        }
        if (headerAudit.headerFound) {
          for (let i = 0; i < headerAudit.buttons.length; i += 1) {
            for (let j = i + 1; j < headerAudit.buttons.length; j += 1) {
              const a = headerAudit.buttons[i];
              const b = headerAudit.buttons[j];
              const box = computeBoundingBoxOverlap(a, b);
              if (box.overlaps) {
                violations.push(
                  `390px header button overlap on parent/${tabId} (${theme}): ${a.id} overlaps ${b.id} by ${box.overlapWidth}x${box.overlapHeight}px`,
                );
              }
            }
          }
        }
      }

      if (role === "student" && tabId === "overview" && theme === "dark") {
        const svgFills = await page.evaluate(() => {
          const svg = document.querySelector("svg[data-subject-theme]");
          if (!svg) return { found: false, subjectTheme: null, shapes: [] };
          const shapes = [];
          for (const el of svg.querySelectorAll("rect, path, circle, polygon")) {
            const fill = window.getComputedStyle(el).fill;
            if (!fill || fill === "none" || fill === "transparent") continue;
            shapes.push({
              tag: el.tagName.toLowerCase(),
              fill,
            });
          }
          return {
            found: true,
            subjectTheme: svg.getAttribute("data-subject-theme"),
            shapes,
          };
        });

        if (svgFills.found) {
          for (const shape of svgFills.shapes) {
            if (isHighBrightnessDarkSvgFill(shape.fill, shape.tag)) {
              violations.push(
                `Dark mode glare fill in StudentHeroMathVisual (${svgFills.subjectTheme}): <${shape.tag}> fill=${shape.fill}`,
              );
            }
          }
        }
      }
    }
  } finally {
    await page.setViewportSize({ width: 1440, height: 900 });
    await applyPageTheme(page, "light");
  }

  return {
    checked: true,
    passed: violations.length === 0,
    violations,
  };
}

async function waitForSettle(page, settleMs) {
  await page.waitForLoadState("networkidle", { timeout: 6000 }).catch(() => {});
  await page.waitForTimeout(settleMs);
}

export async function applyPageTheme(page, theme) {
  await page.evaluate((nextTheme) => {
    document.documentElement.dataset.theme = nextTheme;
    document.documentElement.classList.toggle("dark", nextTheme === "dark");
    try {
      window.localStorage.setItem("trieduos.theme", nextTheme);
    } catch {
      // ignore storage restrictions
    }
  }, theme);
  await page.waitForTimeout(260);
}

export function isTransparentCssColor(raw) {
  if (!raw) return true;
  const trimmed = String(raw).trim().toLowerCase();
  if (!trimmed || trimmed === "transparent" || trimmed === "none") return true;
  if (/^rgba\(\s*0(?:\.0+)?\s*,\s*0(?:\.0+)?\s*,\s*0(?:\.0+)?\s*,\s*0(?:\.0+)?\s*\)$/.test(trimmed)) {
    return true;
  }
  if (/^(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^)]*\/\s*0(?:\.0+)?%?\s*\)$/.test(trimmed)) {
    return true;
  }
  return false;
}

export function extractGradientColorStops(backgroundImage) {
  if (!backgroundImage || !String(backgroundImage).includes("gradient(")) {
    return [];
  }
  const matches = String(backgroundImage).match(
    /(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^)]+\)|#[0-9a-fA-F]{3,8}\b/gi,
  );
  return matches ? matches.map((s) => s.trim()) : [];
}

export async function auditPageContrast(page, options = {}) {
  const maxViolations = options.maxViolations ?? 20;
  return page.evaluate((limit) => {
    const colorCanvas = document.createElement("canvas");
    colorCanvas.width = 1;
    colorCanvas.height = 1;
    const colorCtx = colorCanvas.getContext("2d", { willReadFrequently: true });

    const isTransparentValue = (raw) => {
      if (!raw) return true;
      const trimmed = String(raw).trim().toLowerCase();
      if (!trimmed || trimmed === "transparent" || trimmed === "none") return true;
      if (/^rgba\(\s*0(?:\.0+)?\s*,\s*0(?:\.0+)?\s*,\s*0(?:\.0+)?\s*,\s*0(?:\.0+)?\s*\)$/.test(trimmed)) {
        return true;
      }
      if (/^(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^)]*\/\s*0(?:\.0+)?%?\s*\)$/.test(trimmed)) {
        return true;
      }
      return false;
    };

    const parseCssColor = (raw) => {
      if (!raw) return null;
      const trimmed = String(raw).trim();
      if (!trimmed) return null;
      if (trimmed.toLowerCase() === "transparent") {
        return { r: 0, g: 0, b: 0, a: 0 };
      }

      const rgbaMatch = trimmed.match(
        /^rgba?\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)(?:\s*,\s*([0-9.]+))?\s*\)$/i,
      );
      if (rgbaMatch) {
        return {
          r: Math.max(0, Math.min(255, Number(rgbaMatch[1]))),
          g: Math.max(0, Math.min(255, Number(rgbaMatch[2]))),
          b: Math.max(0, Math.min(255, Number(rgbaMatch[3]))),
          a: rgbaMatch[4] !== undefined ? Math.max(0, Math.min(1, Number(rgbaMatch[4]))) : 1,
        };
      }

      if (!colorCtx) return null;
      const supported =
        typeof CSS !== "undefined" && typeof CSS.supports === "function"
          ? CSS.supports("color", trimmed)
          : false;
      if (!supported) return null;

      try {
        colorCtx.clearRect(0, 0, 1, 1);
        colorCtx.fillStyle = "#000000";
        colorCtx.fillStyle = trimmed;
        colorCtx.fillRect(0, 0, 1, 1);
        const [r, g, b, aByte] = colorCtx.getImageData(0, 0, 1, 1).data;
        return { r, g, b, a: aByte / 255 };
      } catch {
        return null;
      }
    };

    const composite = (fg, bg) => {
      const a = fg.a;
      return {
        r: Math.round(fg.r * a + bg.r * (1 - a)),
        g: Math.round(fg.g * a + bg.g * (1 - a)),
        b: Math.round(fg.b * a + bg.b * (1 - a)),
        a: 1,
      };
    };

    const toLinear = (channel) => {
      const c = channel / 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    };

    const luminance = (c) =>
      0.2126 * toLinear(c.r) + 0.7152 * toLinear(c.g) + 0.0722 * toLinear(c.b);

    const contrastRatio = (c1, c2) => {
      const l1 = luminance(c1);
      const l2 = luminance(c2);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };

    const defaultCanvas =
      document.documentElement.dataset.theme === "dark" ||
      document.documentElement.classList.contains("dark")
        ? { r: 23, g: 26, b: 25, a: 1 }
        : { r: 248, g: 245, b: 238, a: 1 };

    const isHiddenAncestor = (el) => {
      let cur = el;
      while (cur && cur.nodeType === 1) {
        if (cur.getAttribute("aria-hidden") === "true") return true;
        if (cur.hasAttribute("disabled") || cur.getAttribute("aria-disabled") === "true") return true;
        const st = window.getComputedStyle(cur);
        if (st.display === "none" || st.visibility === "hidden" || Number(st.opacity) < 0.05) {
          return true;
        }
        cur = cur.parentElement;
      }
      return false;
    };

    const resolveEffectiveBg = (el) => {
      const layers = [];
      const unparseable = [];
      let cur = el;
      while (cur && cur.nodeType === 1) {
        const st = window.getComputedStyle(cur);
        const rawBg = st.backgroundColor;
        let opaqueReached = false;
        if (rawBg && !isTransparentValue(rawBg)) {
          const bg = parseCssColor(rawBg);
          if (!bg) {
            unparseable.push({
              property: "backgroundColor",
              rawValue: rawBg,
              elementTag: cur.tagName.toLowerCase(),
            });
          } else if (bg.a > 0) {
            layers.push(bg);
            if (bg.a >= 0.999) {
              opaqueReached = true;
            }
          }
        } else if (cur.hasAttribute("data-ink-host")) {
          // Looseleaf paints paper & ink button/badge surfaces via sibling
          // <span data-slot="paper-face"> or <svg data-ink> inside [data-ink-host].
          let inkColor = null;
          for (const child of cur.children) {
            if (
              child.tagName === "SPAN" &&
              child.getAttribute("data-slot") === "paper-face" &&
              !child.getAttribute("data-layer")
            ) {
              const faceSt = window.getComputedStyle(child);
              if (faceSt.display !== "none" && faceSt.visibility !== "hidden" && Number(faceSt.opacity) >= 0.05) {
                const faceBg = faceSt.backgroundColor;
                if (faceBg && !isTransparentValue(faceBg)) {
                  const parsed = parseCssColor(faceBg);
                  if (parsed && parsed.a > 0) {
                    inkColor = { ...parsed, a: parsed.a * (Number(faceSt.opacity) || 1) };
                    break;
                  }
                }
              }
            }
          }
          if (!inkColor) {
            for (const child of cur.children) {
              if (child.tagName.toLowerCase() === "svg" && child.hasAttribute("data-ink")) {
                const restGroup =
                  child.querySelector('g[data-layer="rest"]') ||
                  child.querySelector("g:not([data-layer])") ||
                  child;
                const shapes = restGroup.querySelectorAll("path, rect, polygon");
                for (const shape of shapes) {
                  const rawFillAttr = (shape.getAttribute("fill") || "").trim().toLowerCase();
                  if (!rawFillAttr || rawFillAttr === "none" || rawFillAttr === "transparent" || rawFillAttr.startsWith("url(")) {
                    continue;
                  }
                  const shapeSt = window.getComputedStyle(shape);
                  const fill = shapeSt.fill;
                  if (!fill || fill === "none" || fill.startsWith("url(") || isTransparentValue(fill)) {
                    continue;
                  }
                  const parsed = parseCssColor(fill);
                  if (parsed && parsed.a > 0) {
                    const fillOpacity = Number.parseFloat(shapeSt.fillOpacity);
                    const effAlpha = parsed.a * (Number.isFinite(fillOpacity) ? fillOpacity : 1);
                    if (effAlpha >= 0.05) {
                      inkColor = { ...parsed, a: effAlpha };
                      break;
                    }
                  }
                }
                if (inkColor) break;
              }
            }
          }
          if (inkColor) {
            layers.push(inkColor);
            if (inkColor.a >= 0.999) {
              opaqueReached = true;
            }
          }
        } else if (st.backgroundImage && st.backgroundImage.includes("gradient(")) {
          const stops = st.backgroundImage.match(
            /(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^)]+\)|#[0-9a-fA-F]{3,8}\b/gi,
          );
          if (stops && stops.length > 0) {
            for (const stop of stops) {
              if (isTransparentValue(stop)) continue;
              const stopColor = parseCssColor(stop);
              if (!stopColor) {
                unparseable.push({
                  property: "backgroundImage",
                  rawValue: stop,
                  elementTag: cur.tagName.toLowerCase(),
                });
                continue;
              }
              if (stopColor.a > 0) {
                layers.push(stopColor);
                if (stopColor.a >= 0.999) {
                  opaqueReached = true;
                }
                break;
              }
            }
          }
        }
        if (opaqueReached) break;
        cur = cur.parentElement;
      }
      let acc = defaultCanvas;
      for (let i = layers.length - 1; i >= 0; i -= 1) {
        acc = composite(layers[i], acc);
      }
      return { color: acc, unparseable };
    };

    const violations = [];
    const unparseableColors = [];
    let unparseableColorCount = 0;
    let checkedCount = 0;

    const allElements = document.querySelectorAll("body *");
    for (const el of allElements) {
      const tag = el.tagName;
      if (
        tag === "SCRIPT" ||
        tag === "STYLE" ||
        tag === "NOSCRIPT" ||
        tag === "SVG" ||
        tag === "PATH" ||
        el.closest("svg")
      ) {
        continue;
      }

      let directText = "";
      for (const node of el.childNodes) {
        if (node.nodeType === 3) {
          directText += node.nodeValue || "";
        }
      }
      const trimmed = directText.replace(/\s+/g, " ").trim();
      if (!trimmed) continue;

      if (isHiddenAncestor(el)) continue;

      const rect = el.getBoundingClientRect();
      if (rect.width <= 1 || rect.height <= 1) continue;
      if (rect.bottom < 0 || rect.right < 0) continue;

      const st = window.getComputedStyle(el);
      const fontSize = Number.parseFloat(st.fontSize) || 14;
      if (fontSize < 1) continue;

      const fontWeight = Number.parseInt(st.fontWeight, 10) || 400;
      const isLargeText = fontSize >= 24 || (fontSize >= 18.66 && fontWeight >= 700);
      const threshold = isLargeText ? 3.0 : 4.5;

      const fgRaw = parseCssColor(st.color);
      if (!fgRaw) {
        unparseableColorCount += 1;
        if (unparseableColors.length < limit) {
          unparseableColors.push({
            text: trimmed.slice(0, 60),
            tag: tag.toLowerCase(),
            property: "color",
            rawValue: String(st.color ?? ""),
          });
        }
        if (violations.length < limit) {
          violations.push({
            text: trimmed.slice(0, 60),
            tag: tag.toLowerCase(),
            ratio: 0,
            threshold,
            fg: String(st.color ?? ""),
            bg: "",
            fontSize: Number(fontSize.toFixed(1)),
            reason: "unparseable-color",
          });
        }
        continue;
      }
      if (fgRaw.a < 0.05) continue;

      const bgResolved = resolveEffectiveBg(el);
      if (bgResolved.unparseable.length > 0) {
        unparseableColorCount += 1;
        const firstBad = bgResolved.unparseable[0];
        if (unparseableColors.length < limit) {
          unparseableColors.push({
            text: trimmed.slice(0, 60),
            tag: tag.toLowerCase(),
            property: firstBad.property,
            rawValue: firstBad.rawValue,
          });
        }
        if (violations.length < limit) {
          violations.push({
            text: trimmed.slice(0, 60),
            tag: tag.toLowerCase(),
            ratio: 0,
            threshold,
            fg: `rgb(${fgRaw.r}, ${fgRaw.g}, ${fgRaw.b})`,
            bg: firstBad.rawValue,
            fontSize: Number(fontSize.toFixed(1)),
            reason: "unparseable-background-color",
          });
        }
        continue;
      }

      const bg = bgResolved.color;
      const fg = composite({ ...fgRaw, a: fgRaw.a * (Number(st.opacity) || 1) }, bg);
      const ratio = contrastRatio(fg, bg);

      checkedCount += 1;
      if (ratio + 0.01 < threshold) {
        if (violations.length < limit) {
          violations.push({
            text: trimmed.slice(0, 60),
            tag: tag.toLowerCase(),
            ratio: Number(ratio.toFixed(2)),
            threshold,
            fg: `rgb(${fg.r}, ${fg.g}, ${fg.b})`,
            bg: `rgb(${bg.r}, ${bg.g}, ${bg.b})`,
            fontSize: Number(fontSize.toFixed(1)),
          });
        }
      }
    }

    return {
      checkedCount,
      violationCount: violations.length,
      unparseableColorCount,
      unparseableColors,
      violations,
    };
  }, maxViolations);
}

async function inspectAuthContrast({ browser, baseUrl, timeoutMs, settleMs, screenshotsDir }) {
  const results = [];
  let screenshotPath = null;
  for (const vp of CONTRAST_VIEWPORTS) {
    const context = await browser.newContext({
      viewport: { width: vp.width, height: vp.height },
      locale: "zh-CN",
    });
    const page = await context.newPage();
    try {
      await page.goto(baseUrl, { waitUntil: "domcontentloaded", timeout: timeoutMs });
      await waitForSettle(page, Math.min(settleMs, 800));
      for (const theme of CONTRAST_THEMES) {
        await applyPageTheme(page, theme);
        const audit = await auditPageContrast(page);
        const passed = audit.violationCount === 0 && (audit.unparseableColorCount ?? 0) === 0;
        if (!passed && !screenshotPath && screenshotsDir) {
          mkdirSync(screenshotsDir, { recursive: true });
          const candidatePath = join(screenshotsDir, `auth-screen-${vp.id}-${theme}.png`);
          await page
            .screenshot({ path: candidatePath, fullPage: true, timeout: 10000 })
            .then(() => {
              screenshotPath = candidatePath;
            })
            .catch(() => {});
        }
        results.push({
          scope: "auth",
          role: "auth",
          roleLabel: "登录页",
          tabId: "login",
          label: "登录与身份认证",
          viewport: vp.id,
          theme,
          passed,
          checkedCount: audit.checkedCount,
          unparseableColorCount: audit.unparseableColorCount ?? 0,
          unparseableColors: audit.unparseableColors ?? [],
          violations: audit.violations,
        });
      }
    } catch (err) {
      for (const theme of CONTRAST_THEMES) {
        results.push({
          scope: "auth",
          role: "auth",
          roleLabel: "登录页",
          tabId: "login",
          label: "登录与身份认证",
          viewport: vp.id,
          theme,
          passed: false,
          checkedCount: 0,
          violations: [
            {
              text: err?.message || String(err),
              tag: "error",
              ratio: 0,
              threshold: 4.5,
              fg: "",
              bg: "",
              fontSize: 0,
            },
          ],
        });
      }
    } finally {
      await context.close().catch(() => {});
    }
  }
  return { results, screenshotPath };
}

export async function loginDemoRole(page, baseUrl, roleSpec, timeoutMs, settleMs) {
  await page.goto(baseUrl, { waitUntil: "domcontentloaded", timeout: timeoutMs });
  const demoToggle = page.getByTestId("auth-demo-accounts-toggle");
  const demoBtnByTestId = roleSpec.demoTestId ? page.getByTestId(roleSpec.demoTestId) : null;
  const demoBtnByRole = page.getByRole("button", { name: roleSpec.demoButtonPattern }).first();
  const demoBtn = demoBtnByTestId ? demoBtnByTestId.or(demoBtnByRole).first() : demoBtnByRole;

  // Wait for React AuthScreen to mount and render either the standalone demo button
  // or the collapsed demo-accounts disclosure toggle.
  await demoBtn.or(demoToggle).first().waitFor({ state: "visible", timeout: timeoutMs });

  if (
    !(await demoBtn.isVisible().catch(() => false)) &&
    (await demoToggle.isVisible().catch(() => false))
  ) {
    await demoToggle.click({ timeout: timeoutMs }).catch(async (err) => {
      if (!(await demoBtn.isVisible().catch(() => false))) {
        throw err;
      }
    });
  }

  await demoBtn.waitFor({ state: "visible", timeout: timeoutMs });
  await demoBtn.click();

  // Wait for desktop navigation (sidebar or parent topbar) to render
  const desktopNav = page.locator(DESKTOP_NAV_SELECTOR).first();
  await desktopNav.waitFor({ state: "visible", timeout: timeoutMs });
  await waitForSettle(page, settleMs);
}

async function loginWithCredentials(page, baseUrl, roleSpec, credentials, timeoutMs, settleMs) {
  await page.goto(baseUrl, { waitUntil: "domcontentloaded", timeout: timeoutMs });

  const identifierInput = page.locator(LOGIN_IDENTIFIER_SELECTOR).first();
  const passwordInput = page.locator(LOGIN_PASSWORD_SELECTOR).first();
  const submitBtn = page.locator(LOGIN_SUBMIT_SELECTOR).first();

  await identifierInput.waitFor({ state: "visible", timeout: timeoutMs });
  await passwordInput.waitFor({ state: "visible", timeout: timeoutMs });
  await submitBtn.waitFor({ state: "visible", timeout: timeoutMs });

  await identifierInput.fill(credentials.email);
  await passwordInput.fill(credentials.password);
  await submitBtn.click();

  const desktopNav = page.locator(DESKTOP_NAV_SELECTOR).first();
  const formAlert = page.locator('form [role="alert"]').first();

  const navPromise = desktopNav
    .waitFor({ state: "visible", timeout: timeoutMs })
    .then(() => ({ ok: true }));
  const alertPromise = formAlert
    .waitFor({ state: "visible", timeout: timeoutMs })
    .then(async () => {
      const alertText = (await formAlert.innerText().catch(() => "")).trim();
      return { ok: false, alertText };
    })
    .catch(() => new Promise(() => {}));

  // Avoid unhandled rejection if formAlert wins first and the browser context is closed immediately
  navPromise.catch(() => {});

  const outcome = await Promise.race([navPromise, alertPromise]);

  if (!outcome.ok) {
    const authErr = new Error(
      `标准邮箱+密码登录失败（role=${roleSpec.role}, email=${credentials.email}）：${outcome.alertText || "认证被拒绝"}`,
    );
    authErr.nonTransient = true;
    throw authErr;
  }

  await waitForSettle(page, settleMs);
}

async function loginRole(page, baseUrl, roleSpec, roleAuth, timeoutMs, settleMs) {
  if (roleAuth?.mode === "credentials") {
    await loginWithCredentials(page, baseUrl, roleSpec, roleAuth, timeoutMs, settleMs);
    return;
  }
  await loginDemoRole(page, baseUrl, roleSpec, timeoutMs, settleMs);
}

async function inspectSingleEntry({
  page,
  roleSpec,
  item,
  isInitialTab,
  timeoutMs,
  settleMs,
  screenshotsDir,
  checkContrast = false,
  failOnContrast = false,
}) {
  const startedAt = Date.now();
  const pageErrors = [];
  const consoleErrors = [];
  const http5xx = [];
  let navigationError = null;
  const contrastChecks = [];

  const onPageError = (err) => {
    pageErrors.push(err?.stack || err?.message || String(err));
  };
  const onConsole = (msg) => {
    if (msg.type() === "error") {
      consoleErrors.push(msg.text());
    }
  };
  const onResponse = (res) => {
    const status = res.status();
    if (status >= 500) {
      http5xx.push({
        status,
        method: res.request().method(),
        url: res.url(),
      });
    }
  };

  page.on("pageerror", onPageError);
  page.on("console", onConsole);
  page.on("response", onResponse);

  let errorBoundary = { triggered: false, matchedSignatures: [] };
  let screenshotPath = null;

  try {
    const navScope = page.locator(DESKTOP_NAV_SELECTOR).first();
    const navBtnByTestId = navScope.getByTestId(`nav-item-${roleSpec.role}-${item.id}`);
    const navBtnByText = navScope
      .locator("button")
      .filter({ hasText: new RegExp(`${item.labelZh}|${item.labelEn}`, "i") })
      .first();
    const navBtn = navBtnByTestId.or(navBtnByText).first();

    await navBtn.waitFor({ state: "visible", timeout: timeoutMs });
    if (!isInitialTab) {
      await navBtn.click({ timeout: timeoutMs });
      await waitForSettle(page, settleMs);
    } else {
      await waitForSettle(page, Math.min(settleMs, 800));
    }

    errorBoundary = await detectErrorBoundaryUI(page);
    const inlineAiAudit = await auditInlineContextualAI(page, roleSpec.role, item.id);
    if (!inlineAiAudit.passed) {
      if (inlineAiAudit.detachedSelectorsFound.length > 0) {
        navigationError = `Detached global AI elements still mounted: ${inlineAiAudit.detachedSelectorsFound.join(", ")}`;
      } else {
        navigationError = `Expected inline contextual AI bar on ${roleSpec.role}/${item.id} but found 0`;
      }
    }

    if (!errorBoundary.triggered && navigationError === null) {
      const mobileGuardrail = await auditMobileLayoutGuardrails(page, roleSpec.role, item.id);
      if (!mobileGuardrail.passed) {
        navigationError = mobileGuardrail.violations.join("; ");
      }
    }

    if (checkContrast && !errorBoundary.triggered) {
      const mobileTabs = MOBILE_CONTRAST_TABS_BY_ROLE[roleSpec.role];
      const viewportsToCheck =
        mobileTabs && mobileTabs.has(item.id) ? CONTRAST_VIEWPORTS : [CONTRAST_VIEWPORTS[0]];

      for (const vp of viewportsToCheck) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await page.waitForTimeout(120);
        for (const theme of CONTRAST_THEMES) {
          await applyPageTheme(page, theme);
          const audit = await auditPageContrast(page);
          contrastChecks.push({
            scope: "workspace",
            role: roleSpec.role,
            roleLabel: roleSpec.roleLabel,
            tabId: item.id,
            label: item.labelZh,
            viewport: vp.id,
            theme,
            passed: audit.violationCount === 0 && (audit.unparseableColorCount ?? 0) === 0,
            checkedCount: audit.checkedCount,
            unparseableColorCount: audit.unparseableColorCount ?? 0,
            unparseableColors: audit.unparseableColors ?? [],
            violations: audit.violations,
          });
        }
      }

      // Restore desktop light baseline before navigating to next tab
      await page.setViewportSize({ width: 1440, height: 900 });
      await applyPageTheme(page, "light");
    }
  } catch (err) {
    navigationError = err?.message || String(err);
  } finally {
    page.off("pageerror", onPageError);
    page.off("console", onConsole);
    page.off("response", onResponse);
  }

  const contrastViolations = contrastChecks.flatMap((c) =>
    c.violations.map((v) => ({
      viewport: c.viewport,
      theme: c.theme,
      ...v,
    })),
  );
  const contrastUnparseableColorCount = contrastChecks.reduce(
    (sum, c) => sum + Number(c.unparseableColorCount ?? 0),
    0,
  );

  const runtimePassed =
    navigationError === null &&
    pageErrors.length === 0 &&
    consoleErrors.length === 0 &&
    http5xx.length === 0 &&
    !errorBoundary.triggered;
  const contrastPassed = contrastViolations.length === 0 && contrastUnparseableColorCount === 0;
  const passed = runtimePassed && (!failOnContrast || contrastPassed);

  if (!runtimePassed || (checkContrast && !contrastPassed)) {
    mkdirSync(screenshotsDir, { recursive: true });
    screenshotPath = join(screenshotsDir, `${roleSpec.role}-${item.id}.png`);
    await page
      .screenshot({ path: screenshotPath, fullPage: true, timeout: 10000 })
      .catch(() => {
        screenshotPath = null;
      });
  }

  return {
    role: roleSpec.role,
    roleLabel: roleSpec.roleLabel,
    tabId: item.id,
    label: item.labelZh,
    labelEn: item.labelEn,
    passed,
    runtimePassed,
    contrastPassed,
    durationMs: Date.now() - startedAt,
    navigationError,
    pageErrors,
    consoleErrors,
    http5xx,
    errorBoundaryTriggered: errorBoundary.triggered,
    errorBoundarySignatures: errorBoundary.matchedSignatures,
    contrastChecks,
    contrastViolations,
    screenshotPath,
  };
}

export function buildMarkdownSummary(report) {
  const { summary, baseUrl, durationMs, entries } = report;
  const gateMode = summary.mode || "availability";
  const failOnContrast = Boolean(summary.failOnContrast);
  const checkContrast = Boolean(summary.checkContrast);
  const exitCode = computeSmokeExitCode(summary, { failOnContrast });
  const statusIcon = exitCode === 0 ? "✅" : "❌";
  const modeLabelMap = {
    availability: "仅可用性门禁（零运行时错误）",
    contrast: "WCAG 2.1 AA 对比度审计",
    all: "全量巡检（可用性阻断 + 对比度报告）",
  };
  const modeLabel = modeLabelMap[gateMode] || gateMode;
  const runtimeTotal = summary.runtimeTotal ?? summary.total;
  const runtimePassed = summary.runtimePassed ?? summary.passed;
  const runtimePassRate = summary.runtimePassRate ?? summary.passRate;

  const lines = [
    `## ${statusIcon} TriEduOS 三端 18 入口巡检报告`,
    "",
    `- **执行模式**：${modeLabel}（\`mode=${gateMode}\`, \`checkContrast=${checkContrast}\`, \`failOnContrast=${failOnContrast}\`）`,
    `- **目标地址**：\`${baseUrl}\``,
    `- **运行时可用性通过率**：**${runtimePassed}/${runtimeTotal} (${runtimePassRate}%)**`,
  ];

  if (checkContrast) {
    const contrastEntriesTotal = summary.contrastEntriesTotal ?? 0;
    const contrastEntriesPassed = summary.contrastEntriesPassed ?? 0;
    const contrastViolationsTotal = summary.contrastViolationsTotal ?? 0;
    lines.push(
      `- **WCAG 2.1 AA 对比度通过率**：**${contrastEntriesPassed}/${contrastEntriesTotal}**（检查项 ${summary.contrastChecksPassed ?? 0}/${summary.contrastChecksTotal ?? 0}，违规明细 ${contrastViolationsTotal} 条）`,
    );
  }

  lines.push(
    `- **总耗时**：${(durationMs / 1000).toFixed(2)}s`,
    `- **执行时间**：${report.startedAt}`,
    "",
    "| 角色 | 入口 | 可用性 | 耗时 (ms) | pageerror | console.error | HTTP 5xx | ErrorBoundary | WCAG AA 违规 |",
    "| --- | --- | :---: | ---: | ---: | ---: | ---: | :---: | ---: |",
  );

  for (const e of entries) {
    const entryRuntimePassed = e.runtimePassed ?? e.passed;
    const badge = entryRuntimePassed ? "✅ 通过" : "❌ 失败";
    const eb = e.errorBoundaryTriggered ? "⚠️ 触发" : "0";
    const wcagFailCount = Array.isArray(e.contrastViolations) ? e.contrastViolations.length : 0;
    const wcagCell = checkContrast ? (wcagFailCount > 0 ? `⚠️ ${wcagFailCount}` : "0") : "-";
    lines.push(
      `| ${e.roleLabel} | ${e.label} (\`${e.tabId}\`) | ${badge} | ${e.durationMs} | ${e.pageErrors.length} | ${e.consoleErrors.length} | ${e.http5xx.length} | ${eb} | ${wcagCell} |`,
    );
  }

  const runtimeFailedEntries = entries.filter((e) => !(e.runtimePassed ?? e.passed));
  if (runtimeFailedEntries.length > 0) {
    lines.push("", "### 运行时可用性失败详情");
    for (const f of runtimeFailedEntries) {
      lines.push(`- **${f.roleLabel} / ${f.label} (\`${f.tabId}\`)**`);
      if (f.navigationError) lines.push(`  - 导航异常：\`${f.navigationError}\``);
      for (const pe of f.pageErrors) lines.push(`  - pageerror：\`${pe.split("\n")[0]}\``);
      for (const ce of f.consoleErrors) lines.push(`  - console.error：\`${ce.slice(0, 240)}\``);
      for (const h of f.http5xx) lines.push(`  - HTTP ${h.status}：\`${h.method} ${h.url}\``);
      if (f.errorBoundaryTriggered) {
        lines.push(`  - ErrorBoundary UI：命中 ${f.errorBoundarySignatures.join("、")}`);
      }
      if (f.screenshotPath) lines.push(`  - 失败截图：\`${f.screenshotPath}\``);
    }
  }

  const contrastFailedEntries = entries.filter(
    (e) => Array.isArray(e.contrastViolations) && e.contrastViolations.length > 0,
  );
  if (checkContrast && contrastFailedEntries.length > 0) {
    lines.push("", "### WCAG 2.1 AA 视觉对比度违规详情");
    for (const f of contrastFailedEntries) {
      lines.push(`- **${f.roleLabel} / ${f.label} (\`${f.tabId}\`)**（共 ${f.contrastViolations.length} 条）`);
      for (const cv of f.contrastViolations.slice(0, 5)) {
        if (cv.reason === "unparseable-color" || cv.reason === "unparseable-background-color") {
          lines.push(
            `  - 色彩解析失败（${cv.viewport}/${cv.theme}，${cv.reason}）：\`${cv.text}\`（fg=${cv.fg}, bg=${cv.bg}）`,
          );
        } else {
          lines.push(
            `  - 对比度不足（${cv.viewport}/${cv.theme}）：\`${cv.text}\` 实测 ${cv.ratio}:1 < ${cv.threshold}:1（fg=${cv.fg}, bg=${cv.bg}）`,
          );
        }
      }
      if (f.screenshotPath) lines.push(`  - 审计截图：\`${f.screenshotPath}\``);
    }
  }

  lines.push("");
  return lines.join("\n");
}

async function runRoleWithRetry({
  browser,
  baseUrl,
  roleSpec,
  roleAuth,
  timeoutMs,
  settleMs,
  retries,
  screenshotsDir,
  checkContrast = false,
  failOnContrast = false,
}) {
  let attempt = 0;
  let lastEntries = [];

  while (attempt <= retries) {
    attempt += 1;
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      locale: "zh-CN",
    });
    const page = await context.newPage();

    const loginPageErrors = [];
    const loginConsoleErrors = [];
    const loginHttp5xx = [];

    const onLoginPageError = (err) => loginPageErrors.push(err?.stack || err?.message || String(err));
    const onLoginConsole = (msg) => {
      if (msg.type() === "error") loginConsoleErrors.push(msg.text());
    };
    const onLoginResponse = (res) => {
      if (res.status() >= 500) {
        loginHttp5xx.push({ status: res.status(), method: res.request().method(), url: res.url() });
      }
    };

    try {
      page.on("pageerror", onLoginPageError);
      page.on("console", onLoginConsole);
      page.on("response", onLoginResponse);

      await loginRole(page, baseUrl, roleSpec, roleAuth, timeoutMs, settleMs);

      page.off("pageerror", onLoginPageError);
      page.off("console", onLoginConsole);
      page.off("response", onLoginResponse);

      const entries = [];
      let transientOnlyFailure = false;

      for (let i = 0; i < roleSpec.navItems.length; i += 1) {
        const item = roleSpec.navItems[i];
        const result = await inspectSingleEntry({
          page,
          roleSpec,
          item,
          isInitialTab: i === 0,
          timeoutMs,
          settleMs,
          screenshotsDir,
          checkContrast,
          failOnContrast,
        });

        // Attach any login-phase errors to the initial overview entry so nothing is silently lost
        if (i === 0 && (loginPageErrors.length || loginConsoleErrors.length || loginHttp5xx.length)) {
          result.pageErrors.unshift(...loginPageErrors);
          result.consoleErrors.unshift(...loginConsoleErrors);
          result.http5xx.unshift(...loginHttp5xx);
          result.runtimePassed = false;
          result.passed = false;
        }

        entries.push(result);

        if (
          !result.runtimePassed &&
          result.navigationError &&
          isTransientNetworkError(result.navigationError) &&
          result.pageErrors.length === 0 &&
          result.consoleErrors.length === 0 &&
          result.http5xx.length === 0 &&
          !result.errorBoundaryTriggered
        ) {
          transientOnlyFailure = true;
        }
      }

      lastEntries = entries;
      const hasRealFailure = entries.some(
        (e) =>
          !e.runtimePassed &&
          (e.pageErrors.length > 0 ||
            e.consoleErrors.length > 0 ||
            e.http5xx.length > 0 ||
            e.errorBoundaryTriggered ||
            (e.navigationError && !isTransientNetworkError(e.navigationError))),
      );

      await context.close();

      if (!transientOnlyFailure || hasRealFailure || attempt > retries) {
        return entries;
      }

      console.warn(
        `[smoke] Transient network error on role=${roleSpec.role} (attempt ${attempt}/${retries + 1}); retrying once...`,
      );
    } catch (err) {
      await context.close().catch(() => {});
      if (isTransientNetworkError(err) && attempt <= retries) {
        console.warn(
          `[smoke] Transient login/network error on role=${roleSpec.role} (attempt ${attempt}/${retries + 1}): ${err?.message || err}`,
        );
        continue;
      }

      // Record fatal login failure across all entries of this role
      const errMsg = err?.message || String(err);
      return roleSpec.navItems.map((item) => ({
        role: roleSpec.role,
        roleLabel: roleSpec.roleLabel,
        tabId: item.id,
        label: item.labelZh,
        labelEn: item.labelEn,
        passed: false,
        runtimePassed: false,
        contrastPassed: true,
        durationMs: 0,
        navigationError: `Login/bootstrap failed: ${errMsg}`,
        pageErrors: [...loginPageErrors],
        consoleErrors: [...loginConsoleErrors],
        http5xx: [...loginHttp5xx],
        errorBoundaryTriggered: false,
        errorBoundarySignatures: [],
        contrastChecks: [],
        contrastViolations: [],
        screenshotPath: null,
      }));
    }
  }

  return lastEntries;
}

export async function runTriRoleSmoke(argv = process.argv.slice(2), env = process.env) {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(
      [
        "Usage: node e2e/trirole-smoke.mjs [--live] [--dry-run] [--availability-only|--contrast-audit|--mode=<availability|contrast|all>]",
        "",
        "Options:",
        "  --live                 Default SMOKE_BASE_URL to https://eduos.297782.xyz and require credential login",
        "  --dry-run              Print resolved configuration & 18 target entries without launching Chromium",
        "  --availability-only    Run runtime zero-error availability gate only (default)",
        "  --contrast-audit       Run WCAG 2.1 AA contrast audit and fail on contrast violations",
        "  --mode=<mode>          Explicit gate mode: availability | contrast | all",
        "",
        "Gate environment variables:",
        "  SMOKE_MODE             availability (default) | contrast | all",
        "  SMOKE_CHECK_CONTRAST   1 to run WCAG 2.1 AA contrast checks, 0 to skip",
        "  SMOKE_FAIL_ON_CONTRAST 1 to fail exit code on contrast violations, 0 to report only",
        "",
        "Credential environment variables (required in --live mode; optional in local/CI mode):",
        "  SMOKE_ACCOUNT (single secret: 3 lines 'email<sep>password' or 6 alternating lines for teacher/student/parent)",
        "  or 6 individual variables:",
        "  SMOKE_TEACHER_EMAIL / SMOKE_TEACHER_PASSWORD",
        "  SMOKE_STUDENT_EMAIL / SMOKE_STUDENT_PASSWORD",
        "  SMOKE_PARENT_EMAIL  / SMOKE_PARENT_PASSWORD",
      ].join("\n"),
    );
    return { exitCode: 0, report: null };
  }

  const baseUrl = resolveBaseUrl(argv, env);
  const authPlan = resolveRoleAuthPlan(argv, env);
  const gateMode = resolveSmokeGateMode(argv, env);
  const outputDir = resolve(env.SMOKE_OUTPUT_DIR || "e2e/artifacts");
  const reportPath = resolve(env.SMOKE_REPORT_PATH || join(outputDir, "trirole-smoke-report.json"));
  const screenshotsDir = join(outputDir, "screenshots");
  const timeoutMs = parsePositiveInt(env.SMOKE_TIMEOUT_MS, 25000);
  const settleMs = parsePositiveInt(env.SMOKE_SETTLE_MS, 1200);
  const retries = parseNonNegativeInt(env.SMOKE_RETRIES, 1);
  const { checkContrast, failOnContrast } = gateMode;

  if (argv.includes("--dry-run")) {
    const total = TRI_ROLE_ENTRIES.reduce((acc, r) => acc + r.navItems.length, 0);
    console.log(
      JSON.stringify(
        {
          mode: "dry-run",
          gateMode: gateMode.mode,
          checkContrast,
          failOnContrast,
          live: authPlan.isLive,
          baseUrl,
          outputDir,
          reportPath,
          timeoutMs,
          settleMs,
          retries,
          totalEntries: total,
          credentialsComplete: authPlan.ok,
          missingCredentialEnvVars: authPlan.missingEnvVars,
          roles: TRI_ROLE_ENTRIES.map((r) => ({
            role: r.role,
            authMode: authPlan.roleAuthMap[r.role].mode,
            count: r.navItems.length,
            entries: r.navItems.map((i) => `${i.id}:${i.labelZh}`),
          })),
        },
        null,
        2,
      ),
    );
    return { exitCode: 0, report: null };
  }

  if (!authPlan.ok) {
    console.error(authPlan.errorMessage);
    if (env.GITHUB_STEP_SUMMARY) {
      const summaryLines = [
        "## ❌ TriEduOS 三端 18 入口冒烟未执行：凭据配置校验失败",
        "",
        `- **目标地址**：\`${baseUrl}\``,
      ];
      if (authPlan.missingEnvVars.length > 0) {
        summaryLines.push(
          `- **缺失环境变量**：${authPlan.missingEnvVars.map((k) => `\`${k}\``).join("、")}`,
          "",
          "生产环境已关闭免密演示登录，请配置单个 `SMOKE_ACCOUNT` 或完整的 6 个 `SMOKE_*` Secrets/环境变量后重试。",
        );
      } else {
        summaryLines.push(
          "",
          "```text",
          authPlan.errorMessage,
          "```",
        );
      }
      summaryLines.push("");
      appendFileSync(env.GITHUB_STEP_SUMMARY, summaryLines.join("\n"), "utf8");
    }
    return { exitCode: 1, report: null };
  }

  const startedAt = new Date();
  const launchOptions = resolveChromiumLaunchOptions(env);
  console.log(
    `[smoke] Starting TriEduOS 18-entry smoke check against ${baseUrl} (mode=${gateMode.mode}, checkContrast=${checkContrast}, failOnContrast=${failOnContrast})`,
  );

  const browser = await chromium.launch(launchOptions);
  const allEntries = [];
  const authContrastChecks = [];

  try {
    if (checkContrast) {
      const { results: authResults, screenshotPath: authScreenshotPath } =
        await inspectAuthContrast({
          browser,
          baseUrl,
          timeoutMs,
          settleMs,
          screenshotsDir,
        });
      authContrastChecks.push(...authResults);
      const authContrastPassed = authResults.every((r) => r.passed);
      allEntries.push({
        role: "auth",
        roleLabel: "登录页",
        tabId: "auth-screen",
        label: "登录页双主题多视口 WCAG 2.1 AA",
        labelEn: "AuthScreen Dual-Theme Multi-Viewport WCAG 2.1 AA",
        passed: !failOnContrast || authContrastPassed,
        runtimePassed: true,
        contrastPassed: authContrastPassed,
        durationMs: 0,
        navigationError: null,
        pageErrors: [],
        consoleErrors: [],
        http5xx: [],
        errorBoundaryTriggered: false,
        errorBoundarySignatures: [],
        contrastChecks: authResults,
        contrastViolations: authResults.flatMap((c) =>
          c.violations.map((v) => ({
            viewport: c.viewport,
            theme: c.theme,
            ...v,
          })),
        ),
        screenshotPath: authScreenshotPath,
      });
    }

    for (const roleSpec of TRI_ROLE_ENTRIES) {
      const roleAuth = authPlan.roleAuthMap[roleSpec.role];
      console.log(
        `[smoke] Inspecting role=${roleSpec.role} (${roleSpec.roleLabel}, auth=${roleAuth.mode}, ${roleSpec.navItems.length} entries)...`,
      );
      const roleEntries = await runRoleWithRetry({
        browser,
        baseUrl,
        roleSpec,
        roleAuth,
        timeoutMs,
        settleMs,
        retries,
        screenshotsDir,
        checkContrast,
        failOnContrast,
      });
      for (const entry of roleEntries) {
        const icon = entry.runtimePassed ? (entry.passed ? "PASS" : "CONTRAST_FAIL") : "FAIL";
        const contrastFailCount = Array.isArray(entry.contrastViolations)
          ? entry.contrastViolations.length
          : 0;
        console.log(
          `  [${icon}] ${entry.role}/${entry.tabId} (${entry.label}) - ${entry.durationMs}ms` +
            (!entry.runtimePassed || contrastFailCount > 0
              ? ` | pageErrors=${entry.pageErrors.length} consoleErrors=${entry.consoleErrors.length} http5xx=${entry.http5xx.length} errorBoundary=${entry.errorBoundaryTriggered} contrastViolations=${contrastFailCount}`
              : ""),
        );
      }
      allEntries.push(...roleEntries);
    }
  } finally {
    await browser.close();
  }

  const finishedAt = new Date();
  const total = allEntries.length;
  const passed = allEntries.filter((e) => e.passed).length;
  const failed = total - passed;
  const passRate = total > 0 ? Number(((passed / total) * 100).toFixed(1)) : 0;

  const runtimeEntries = allEntries.filter((e) => e.role !== "auth");
  const runtimeTotal = runtimeEntries.length;
  const runtimePassed = runtimeEntries.filter((e) => e.runtimePassed).length;
  const runtimeFailed = runtimeTotal - runtimePassed;
  const runtimePassRate =
    runtimeTotal > 0 ? Number(((runtimePassed / runtimeTotal) * 100).toFixed(1)) : 0;

  const contrastEvaluatedEntries = checkContrast
    ? allEntries.filter((e) => Array.isArray(e.contrastChecks) && e.contrastChecks.length > 0)
    : [];
  const contrastEntriesTotal = contrastEvaluatedEntries.length;
  const contrastEntriesPassed = contrastEvaluatedEntries.filter((e) => e.contrastPassed).length;
  const contrastEntriesFailed = contrastEntriesTotal - contrastEntriesPassed;
  const contrastViolationsTotal = allEntries.reduce(
    (sum, e) => sum + (Array.isArray(e.contrastViolations) ? e.contrastViolations.length : 0),
    0,
  );

  const allContrastChecks = [
    ...authContrastChecks,
    ...allEntries
      .filter((e) => e.role !== "auth" && Array.isArray(e.contrastChecks))
      .flatMap((e) => e.contrastChecks),
  ];
  const contrastUnparseableColorCount = allContrastChecks.reduce(
    (sum, c) => sum + Number(c.unparseableColorCount ?? 0),
    0,
  );

  const report = {
    baseUrl,
    mode: gateMode.mode,
    checkContrast,
    failOnContrast,
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
    durationMs: finishedAt.getTime() - startedAt.getTime(),
    summary: {
      mode: gateMode.mode,
      checkContrast,
      failOnContrast,
      total,
      passed,
      failed,
      passRate,
      runtimeTotal,
      runtimePassed,
      runtimeFailed,
      runtimePassRate,
      contrastEntriesTotal,
      contrastEntriesPassed,
      contrastEntriesFailed,
      contrastViolationsTotal,
      contrastUnparseableColorCount,
      contrastChecksTotal: allContrastChecks.length,
      contrastChecksPassed: allContrastChecks.filter((c) => c.passed).length,
      contrastChecksFailed: allContrastChecks.filter((c) => !c.passed).length,
    },
    entries: allEntries,
  };

  const exitCode = computeSmokeExitCode(report.summary, gateMode);

  mkdirSync(dirname(reportPath), { recursive: true });
  writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  console.log(
    `[smoke] Completed (mode=${gateMode.mode}): runtime=${runtimePassed}/${runtimeTotal} (${runtimePassRate}%)` +
      (checkContrast
        ? `, contrastEntries=${contrastEntriesPassed}/${contrastEntriesTotal} (violations=${contrastViolationsTotal}, unparseable=${contrastUnparseableColorCount})`
        : "") +
      ` in ${(report.durationMs / 1000).toFixed(2)}s -> ${reportPath}`,
  );

  if (env.GITHUB_STEP_SUMMARY) {
    const md = buildMarkdownSummary(report);
    appendFileSync(env.GITHUB_STEP_SUMMARY, `${md}\n`, "utf8");
  }

  return { exitCode, report };
}

const isMainModule =
  typeof process !== "undefined" &&
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname);

if (isMainModule) {
  runTriRoleSmoke()
    .then(({ exitCode }) => {
      process.exit(exitCode);
    })
    .catch((err) => {
      console.error("[smoke] Fatal runner error:", err);
      process.exit(1);
    });
}
