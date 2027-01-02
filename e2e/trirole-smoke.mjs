#!/usr/bin/env node
/**
 * TriEduOS Looseleaf 三端 17 入口 Playwright E2E 冒烟与 WCAG 2.1 AA 对比度审计脚本
 *
 * 严格对齐 src/client/lib/notification-router.ts 权威路由表：覆盖教师端（8 入口，含成绩册与校级运维台）、
 * 学生端（5 入口）、家长端（4 入口）共 17 个新版 Looseleaf 工作台入口，并独立验证历史别名重定向
 * （parent/textbooks -> parent/overview）与代表性新能力（三端全局命令面板、原生学科教具、站内 PDF 预览、二级子视图）：
 *   - 支持本地/CI 演示登录（npm run test:smoke）与线上真实账密模式（npm run test:smoke:live）；
 *   - 兼容未绑定孩子的线上家长冷启动账号（cold-start）；
 *   - 运行时门禁断言：0 pageerror、0 console.error、0 HTTP 5xx、0 ErrorBoundary、
 *     0 独立悬浮全局 AI 抽屉、0 页底嵌入式 InlineContextualAgentBar 残留、
 *     全角色顶栏全局个人助手（⌘J）入口常驻且跨页签不中断、移动端 390px 无横向溢出；
 *   - 对比度审计模式（--contrast-audit / --mode=all）：覆盖 light/dark 双主题与 1440×900 / 390×844 视口。
 *
 * 凭据安全红线：绝不在日志、报错信息或报告中打印任何明文邮箱或密码。
 */

import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { chromium } from "@playwright/test";

export const DEFAULT_LOCAL_BASE_URL = "http://127.0.0.1:8787";
export const DEFAULT_LIVE_BASE_URL = "https://eduos.297782.xyz";

export const DESKTOP_VIEWPORT = { width: 1440, height: 900 };
export const MOBILE_VIEWPORT = { width: 390, height: 844 };

export const CONTRAST_VIEWPORTS = [
  { id: "desktop", ...DESKTOP_VIEWPORT },
  { id: "mobile", ...MOBILE_VIEWPORT },
];
export const CONTRAST_THEMES = ["light", "dark"];

export const MOBILE_CONTRAST_TABS_BY_ROLE = {
  teacher: new Set([
    "overview",
    "classes",
    "lesson-prep",
    "assignments",
    "gradebook",
    "timetable",
    "messages",
    "system",
  ]),
  student: new Set(["overview", "assignments", "mistakes", "textbooks", "schedule"]),
  parent: new Set(["overview", "weekly-report", "timetable", "messages"]),
};

export const MOBILE_GUARDRAIL_TABS_BY_ROLE = {
  teacher: new Set([
    "overview",
    "classes",
    "lesson-prep",
    "assignments",
    "gradebook",
    "timetable",
    "messages",
    "system",
  ]),
  student: new Set(["overview", "assignments", "mistakes", "textbooks", "schedule"]),
  parent: new Set(["overview", "weekly-report", "timetable", "messages"]),
};

export const LEGACY_ROUTE_REDIRECTS = [
  {
    role: "parent",
    fromTab: "textbooks",
    expectedTab: "overview",
    workbenchTestId: "parent-workbench",
  },
];

export const REPRESENTATIVE_SUBJECT_TOOLS = [
  "periodic-table",
  "math-function-grapher",
  "circuit-lab",
];

export const REPRESENTATIVE_SUBVIEWS = [
  { id: "preferences", testId: "unified-preferences-drawer" },
  { id: "ai-automation-hub", testId: "ai-automation-hub-workspace" },
];

export const DETACHED_GLOBAL_AGENT_SELECTORS = [
  "[data-testid='global-agent-trigger']",
  "[data-testid='global-agent-dock']",
  "#global-agent-drawer",
  "[data-testid='student-tutor-drawer']",
];

export const GLOBAL_ASSISTANT_TRIGGER_SELECTOR = "[data-testid='app-shell-assistant-trigger']";
export const GLOBAL_ASSISTANT_PANEL_SELECTOR = "[data-testid='global-personal-assistant']";
export const GLOBAL_ASSISTANT_CAPSULE_SELECTOR = "[data-testid='global-assistant-context-capsule']";

export const DARK_DIALOG_PROBES_BY_ENTRY = {
  "teacher/overview": [
    {
      id: "account-security",
      openSteps: [
        '[data-testid="app-shell-account-menu"]',
        '[data-testid="app-shell-open-preferences"]',
        '[data-testid="preferences-tab-security"]',
      ],
      waitSelector: '[role="dialog"]',
    },
    {
      id: "global-assistant-drawer",
      openSteps: [GLOBAL_ASSISTANT_TRIGGER_SELECTOR],
      waitSelector: GLOBAL_ASSISTANT_PANEL_SELECTOR,
    },
    {
      id: "global-assistant-expanded",
      openSteps: [
        GLOBAL_ASSISTANT_TRIGGER_SELECTOR,
        '[data-testid="global-assistant-expand-toggle"]',
      ],
      waitSelector: GLOBAL_ASSISTANT_PANEL_SELECTOR,
    },
  ],
  "teacher/classes": [
    {
      id: "teacher-import-students",
      openSteps: ['[data-testid="teacher-import-students-btn"]'],
      waitSelector: '[data-testid="teacher-import-students-dialog"]',
    },
  ],
  "teacher/lesson-prep": [
    {
      id: "custom-textbook-wizard",
      openSteps: [
        '[data-testid="lesson-prep-library-btn"]',
        '[data-testid="lesson-textbook-upload-btn"]',
      ],
      waitSelector: '[role="dialog"]',
    },
  ],
  "teacher/assignments": [
    {
      id: "paper-scan-archive",
      openSteps: [
        '[data-testid="grading-more-tools-btn"]',
        '[data-testid="open-paper-scan-archive-btn"]',
      ],
      waitSelector: '[role="dialog"]',
    },
  ],
  "student/mistakes": [
    {
      id: "printable-worksheet",
      openSteps: ['[data-testid="student-print-worksheet-btn"]'],
      waitSelector: '[role="dialog"]',
    },
  ],
  "parent/overview": [
    {
      id: "parent-account-security",
      openSteps: [
        '[data-testid="app-shell-account-menu"]',
        '[data-testid="app-shell-open-preferences"]',
        '[data-testid="preferences-tab-security"]',
      ],
      waitSelector: '[role="dialog"]',
    },
    {
      id: "parent-printable-worksheet",
      openSteps: ['[data-testid="parent-print-mistakes-worksheet-btn"]'],
      waitSelector: '[role="dialog"]',
    },
  ],
  "parent/weekly-report": [
    {
      id: "parent-weekly-auto-settings",
      openSteps: ['[data-testid="weekly-report-auto-settings-trigger"]'],
      waitSelector: '[role="dialog"]',
    },
  ],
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
    workbenchTestId: "teacher-workbench",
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
      { id: "assignments", labelZh: "作业与成绩", labelEn: "Assignments & Grades" },
      {
        id: "gradebook",
        labelZh: "成绩册与分析",
        labelEn: "Gradebook & Analytics",
        parentTabId: "assignments",
        subNavSelector: '[data-testid="teacher-subnav-gradebook"]',
      },
      { id: "timetable", labelZh: "课表与考勤", labelEn: "Timetable & Attendance" },
      { id: "messages", labelZh: "家校书信", labelEn: "Home-School Messages" },
      {
        id: "system",
        labelZh: "校级运维与AI治理",
        labelEn: "School Ops & AI Governance",
        adminOnly: true,
      },
    ],
  },
  {
    role: "student",
    roleLabel: "学生端",
    workbenchTestId: "student-workbench",
    demoTestId: "auth-demo-student",
    demoButtonPattern: /陈同学|演示学生|Demo Student/i,
    credentialEnv: {
      email: "SMOKE_STUDENT_EMAIL",
      password: "SMOKE_STUDENT_PASSWORD",
    },
    navItems: [
      { id: "overview", labelZh: "学习书桌", labelEn: "Study Desk" },
      { id: "assignments", labelZh: "活页作业", labelEn: "Assignments" },
      { id: "mistakes", labelZh: "错题与学情", labelEn: "Mistakes & Mastery" },
      { id: "textbooks", labelZh: "教材阅读台", labelEn: "Textbooks Reader" },
      { id: "schedule", labelZh: "课表与公告", labelEn: "Schedule & Notices" },
    ],
  },
  {
    role: "parent",
    roleLabel: "家长端",
    workbenchTestId: "parent-workbench",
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
    return { ok: true, format: "3-line", credentials, errorMessage: null };
  }

  for (let i = 0; i < TRI_ROLE_ENTRIES.length; i += 1) {
    const roleSpec = TRI_ROLE_ENTRIES[i];
    const email = lines[i * 2];
    const password = lines[i * 2 + 1];
    if (!BASIC_EMAIL_PATTERN.test(email)) {
      return {
        ok: false,
        format: null,
        credentials: null,
        errorMessage: buildSmokeAccountFormatError(
          `第 ${i * 2 + 1} 行（${roleSpec.roleLabel}邮箱）格式无效。`,
        ),
      };
    }
    if (!password || password.length === 0) {
      return {
        ok: false,
        format: null,
        credentials: null,
        errorMessage: buildSmokeAccountFormatError(
          `第 ${i * 2 + 2} 行（${roleSpec.roleLabel}密码）为空。`,
        ),
      };
    }
    credentials[roleSpec.role] = { email, password };
  }

  return { ok: true, format: "6-line", credentials, errorMessage: null };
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
      roleAuthMap[roleSpec.role] = { mode: "credentials", email, password };
      continue;
    }

    if (hasEmail || hasPassword) {
      if (!hasEmail) missingEnvVars.push(emailKey);
      if (!hasPassword) missingEnvVars.push(passwordKey);
      roleAuthMap[roleSpec.role] = { mode: "credentials", email, password };
      continue;
    }

    if (parsedSmokeAccount?.ok) {
      const creds = parsedSmokeAccount.credentials[roleSpec.role];
      roleAuthMap[roleSpec.role] = {
        mode: "credentials",
        email: creds.email,
        password: creds.password,
      };
      continue;
    }

    if (isLive) {
      missingEnvVars.push(emailKey, passwordKey);
      roleAuthMap[roleSpec.role] = { mode: "credentials", email: "", password: "" };
    } else {
      roleAuthMap[roleSpec.role] = { mode: "demo" };
    }
  }

  if (missingEnvVars.length > 0) {
    const reason = isLive
      ? "处于 --live 实机冒烟模式（生产环境已关闭免密演示登录），必须提供完整的三端邮箱+密码凭据环境变量（或配置单个 SMOKE_ACCOUNT）。"
      : "检测到部分角色仅配置了邮箱或密码中的一项，请补全缺失的配对环境变量（或同时留空以回退本地免密演示登录）。";
    return {
      ok: false,
      isLive,
      missingEnvVars,
      roleAuthMap,
      errorMessage: [
        `[smoke] 缺少必需的冒烟账号凭据环境变量：${missingEnvVars.join(", ")}`,
        reason,
        "请在运行环境或 GitHub Actions Secrets 中配置以下任一方式：",
        "  方式一（推荐）：配置单个 SMOKE_ACCOUNT（3 行：每行邮箱+密码，或 6 行：邮箱与密码逐行交替，依次为教师、学生、家长）",
        "  方式二（兼容）：配置 6 个独立环境变量：SMOKE_TEACHER_EMAIL/PASSWORD、SMOKE_STUDENT_EMAIL/PASSWORD、SMOKE_PARENT_EMAIL/PASSWORD",
      ].join("\n"),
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

function parseBooleanEnv(raw) {
  if (raw === undefined || raw === null) return null;
  const normalized = String(raw).trim().toLowerCase();
  if (!normalized) return null;
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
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

  return { mode, checkContrast, failOnContrast };
}

export function computeSmokeExitCode(summary, gateMode = { failOnContrast: false }) {
  const runtimeFailed = Number(summary?.runtimeFailed ?? summary?.failed ?? 0);
  if (runtimeFailed > 0) return 1;
  if (gateMode?.failOnContrast) {
    const contrastFailed = Number(
      summary?.contrastEntriesFailed ?? summary?.contrastChecksFailed ?? 0,
    );
    const contrastUnparseable = Number(summary?.contrastUnparseableColorCount ?? 0);
    if (contrastFailed > 0 || contrastUnparseable > 0) return 1;
  }
  return 0;
}

export function buildMarkdownSummary(report) {
  const summary = report?.summary ?? {};
  const entries = Array.isArray(report?.entries) ? report.entries : [];
  const checkContrast = Boolean(summary.checkContrast ?? report?.checkContrast);
  const failOnContrast = Boolean(summary.failOnContrast ?? report?.failOnContrast);
  const runtimeTotal = Number(summary.runtimeTotal ?? entries.filter((e) => e.role !== "auth").length);
  const runtimePassed = Number(
    summary.runtimePassed ?? entries.filter((e) => e.role !== "auth" && (e.runtimePassed ?? e.passed)).length,
  );
  const runtimeFailed = Number(summary.runtimeFailed ?? Math.max(0, runtimeTotal - runtimePassed));
  const runtimePassRate =
    summary.runtimePassRate ??
    (runtimeTotal > 0 ? Number(((runtimePassed / runtimeTotal) * 100).toFixed(1)) : 0);

  const exitCode = computeSmokeExitCode(summary, { failOnContrast });
  const statusIcon = exitCode === 0 ? "✅" : "❌";
  const durationSec = ((Number(report?.durationMs ?? 0)) / 1000).toFixed(2);

  const totalEntriesCount = TRI_ROLE_ENTRIES.reduce((sum, r) => sum + r.navItems.length, 0);
  const lines = [
    `## ${statusIcon} TriEduOS 三端 ${totalEntriesCount} 入口巡检报告`,
    "",
    `- **目标地址**：\`${report?.baseUrl ?? ""}\``,
    `- **门禁模式**：\`${summary.mode ?? report?.mode ?? "availability"}\`（contrast=${checkContrast ? "on" : "off"}, failOnContrast=${failOnContrast ? "on" : "off"}）`,
    `- **运行时可用性通过率**：**${runtimePassed}/${runtimeTotal} (${runtimePassRate}%)**`,
    `- **总耗时**：${durationSec}s`,
  ];

  if (checkContrast) {
    const cTotal = Number(summary.contrastEntriesTotal ?? 0);
    const cPassed = Number(summary.contrastEntriesPassed ?? 0);
    const cViolations = Number(summary.contrastViolationsTotal ?? 0);
    const cUnparseable = Number(summary.contrastUnparseableColorCount ?? 0);
    const unparseableSuffix = cUnparseable > 0 ? `，${cUnparseable} 个不可解析颜色` : "";
    lines.push(
      `- **WCAG 2.1 AA 对比度审计**：${cPassed}/${cTotal} 入口达标（共 ${cViolations} 条违规${unparseableSuffix}）`,
    );
  }

  lines.push(
    "",
    "| 角色 | 入口 | 运行时 | 对比度 | 耗时 | 备注 |",
    "|---|---|---|---|---|---|",
  );

  for (const e of entries) {
    const rtOk = e.runtimePassed ?? e.passed;
    const rtCell = rtOk ? "✅" : "❌";
    const ctCell = !checkContrast ? "—" : e.contrastPassed === false ? "⚠️" : "✅";
    const notes = [];
    if (e.navigationError) notes.push(String(e.navigationError).slice(0, 80));
    if (e.pageErrors?.length) notes.push(`pageerror(${e.pageErrors.length})`);
    if (e.consoleErrors?.length) notes.push(`console.error(${e.consoleErrors.length})`);
    if (e.http5xx?.length) notes.push(`5xx(${e.http5xx.length})`);
    if (e.errorBoundaryTriggered) notes.push("ErrorBoundary");
    lines.push(
      `| ${e.roleLabel ?? e.role} | \`${e.tabId}\` ${e.label ?? ""} | ${rtCell} | ${ctCell} | ${e.durationMs ?? 0}ms | ${notes.join("; ") || "OK"} |`,
    );
  }

  const runtimeFailedEntries = entries.filter(
    (e) => e.role !== "auth" && !(e.runtimePassed ?? e.passed),
  );
  if (runtimeFailedEntries.length > 0) {
    lines.push("", "### 运行时可用性失败详情");
    for (const f of runtimeFailedEntries) {
      lines.push(`- **${f.roleLabel} / ${f.label} (\`${f.tabId}\`)**`);
      if (f.navigationError) lines.push(`  - 导航/断言异常：${f.navigationError}`);
      if (f.pageErrors?.length) lines.push(`  - pageerror：${f.pageErrors.slice(0, 3).join(" | ")}`);
      if (f.consoleErrors?.length) {
        lines.push(`  - console.error：${f.consoleErrors.slice(0, 3).join(" | ")}`);
      }
      if (f.http5xx?.length) {
        lines.push(
          `  - HTTP 5xx：${f.http5xx.slice(0, 3).map((x) => `${x.status} ${x.method} ${x.url}`).join(" | ")}`,
        );
      }
      if (f.errorBoundaryTriggered) {
        lines.push(`  - ErrorBoundary UI：命中 ${(f.errorBoundarySignatures || []).join("、")}`);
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
        lines.push(
          `  - 对比度不足（${cv.viewport}/${cv.theme}）：\`${cv.text}\` 实测 ${cv.ratio}:1 < ${cv.threshold}:1（fg=${cv.fg}, bg=${cv.bg}）`,
        );
      }
      if (f.screenshotPath) lines.push(`  - 审计截图：\`${f.screenshotPath}\``);
    }
  }

  lines.push("");
  const capabilityProbes = Array.isArray(report?.capabilityProbes) ? report.capabilityProbes : [];
  if (capabilityProbes.length > 0) {
    lines.push(
      "",
      "### 扩展能力与历史路由重定向抽检",
      "",
      "| 角色 | 抽检项 | 结果 | 耗时 | 备注 |",
      "|---|---|---|---|---|",
    );
    for (const p of capabilityProbes) {
      const icon = p.skipped ? "⏭️" : p.passed ? "✅" : "❌";
      lines.push(
        `| ${p.roleLabel ?? p.role} | \`${p.id}\` ${p.label ?? ""} | ${icon} | ${p.durationMs ?? 0}ms | ${p.detail || (p.passed ? "OK" : "FAILED")} |`,
      );
    }
  }

  return lines.join("\n");
}

function parsePositiveInt(raw, fallback) {
  const n = Number.parseInt(String(raw ?? ""), 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function parseNonNegativeInt(raw, fallback) {
  const n = Number.parseInt(String(raw ?? ""), 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function resolveBaseUrl(argv, env) {
  const isLiveFlag = argv.includes("--live");
  const fromEnv = String(env.SMOKE_BASE_URL ?? "").trim();
  const raw = fromEnv || (isLiveFlag ? DEFAULT_LIVE_BASE_URL : DEFAULT_LOCAL_BASE_URL);
  return raw.replace(/\/+$/, "");
}

function resolveChromiumLaunchOptions(env) {
  const launchOptions = {
    headless: true,
    args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"],
  };

  const explicit = String(env.SMOKE_EXECUTABLE_PATH ?? "").trim();
  if (explicit && existsSync(explicit)) {
    launchOptions.executablePath = explicit;
    return launchOptions;
  }

  try {
    const pwExec = chromium.executablePath();
    if (pwExec && existsSync(pwExec)) {
      return launchOptions;
    }
  } catch {
    // fallback to system google-chrome
  }

  if (existsSync("/usr/bin/google-chrome")) {
    launchOptions.executablePath = "/usr/bin/google-chrome";
  }
  return launchOptions;
}

function isTransientNetworkError(err) {
  if (err && typeof err === "object" && err.nonTransient) return false;
  const msg = String(err?.message ?? err ?? "");
  return /net::ERR_|ECONNRESET|ECONNREFUSED|ETIMEDOUT|Timeout|Navigation failed because page was closed|Target page, context or browser has been closed/i.test(
    msg,
  );
}

async function waitForSettle(page, settleMs) {
  await page.waitForLoadState("networkidle", { timeout: 6000 }).catch(() => {});
  await page.waitForTimeout(settleMs);
}

async function applyPageTheme(page, theme) {
  await page.evaluate(async (nextTheme) => {
    document.documentElement.dataset.theme = nextTheme;
    document.documentElement.classList.toggle("dark", nextTheme === "dark");
    try {
      window.localStorage.setItem("trieduos.theme", nextTheme);
    } catch {
      // ignore storage restrictions
    }
    // Wait for running CSS color/background transitions to settle so contrast audit samples final theme tokens.
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const running = typeof document.getAnimations === "function"
      ? document.getAnimations().filter((a) => a.playState === "running")
      : [];
    if (running.length > 0) {
      await Promise.race([
        Promise.allSettled(running.map((a) => a.finished)),
        new Promise((r) => setTimeout(r, 450)),
      ]);
      await new Promise((r) => requestAnimationFrame(r));
    }
  }, theme);
  await page.waitForTimeout(250);
}

async function detectErrorBoundaryUI(page) {
  const bodyText = await page
    .locator("body")
    .innerText({ timeout: 5000 })
    .catch(() => "");
  const matched = ERROR_BOUNDARY_SIGNATURES.filter((sig) => bodyText.includes(sig));
  return { triggered: matched.length > 0, matchedSignatures: matched };
}

async function auditInlineContextualAI(page) {
  return page
    .evaluate(
      ({ detachedSelectors, triggerSelector }) => {
        const foundDetached = detachedSelectors.filter((sel) => Boolean(document.querySelector(sel)));
        const inlineCount = document.querySelectorAll("[data-inline-contextual-ai='true']").length;
        const assistantTriggerPresent = Boolean(document.querySelector(triggerSelector));
        return {
          detachedSelectorsFound: foundDetached,
          inlineAiCount: inlineCount,
          assistantTriggerPresent,
          passed: foundDetached.length === 0 && inlineCount === 0 && assistantTriggerPresent,
        };
      },
      {
        detachedSelectors: DETACHED_GLOBAL_AGENT_SELECTORS,
        triggerSelector: GLOBAL_ASSISTANT_TRIGGER_SELECTOR,
      },
    )
    .catch(() => ({
      detachedSelectorsFound: [],
      inlineAiCount: 0,
      assistantTriggerPresent: false,
      passed: false,
    }));
}

async function auditGlobalAssistantContinuity(page, roleSpec, timeoutMs, settleMs) {
  // 若上一入口以弹窗/抽屉形态打开（例如家长端只读教材抽屉），先按 Escape 关闭以免遮挡侧边栏导航点击
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const openOverlay = page.locator('[data-slot="dialog-overlay"][data-state="open"]').first();
    if (!(await openOverlay.isVisible().catch(() => false))) break;
    await page.keyboard.press("Escape").catch(() => {});
    await page.waitForTimeout(200);
  }

  const trigger = page.locator(GLOBAL_ASSISTANT_TRIGGER_SELECTOR).first();
  await trigger.waitFor({ state: "visible", timeout: timeoutMs });

  // 通过快捷键 Ctrl+J 打开全局个人助手宽屏工作区
  await page.keyboard.press("Control+j");
  const panel = page.locator(`${GLOBAL_ASSISTANT_PANEL_SELECTOR}[data-state='open']`).first();
  await panel.waitFor({ state: "visible", timeout: timeoutMs });

  const capsuleBefore = await page
    .locator(GLOBAL_ASSISTANT_CAPSULE_SELECTOR)
    .first()
    .innerText({ timeout: 4000 })
    .catch(() => "");

  // 切换至另一个页签验证全宽覆盖层联动：点击导航自动收起助手工作区以免遮挡目标页签，
  // 随后再次按 Ctrl+J 重新唤起并验证上下文胶囊同步更新
  const targetItem = roleSpec.navItems[0];
  if (targetItem) {
    const navBtn = page.locator(`[data-testid="nav-item-${roleSpec.role}-${targetItem.id}"]`).first();
    if (await navBtn.isVisible().catch(() => false)) {
      await navBtn.click();
      await waitForSettle(page, Math.min(settleMs, 600));
    }
  }

  const closedOnNav =
    (await page
      .locator(`${GLOBAL_ASSISTANT_PANEL_SELECTOR}[data-state='open']`)
      .count()
      .catch(() => 1)) === 0;

  // 切页后再次按 Ctrl+J 重新唤起面板，验证跨页签连续性与上下文胶囊更新
  await page.keyboard.press("Control+j");
  const reopened = await panel
    .waitFor({ state: "visible", timeout: timeoutMs })
    .then(() => true)
    .catch(() => false);

  const capsuleAfter = await page
    .locator(GLOBAL_ASSISTANT_CAPSULE_SELECTOR)
    .first()
    .innerText({ timeout: 4000 })
    .catch(() => "");

  // 再次按下 Ctrl+J 关闭面板
  await page.keyboard.press("Control+j");
  await page.waitForTimeout(160);
  const closedState = await page
    .locator(`${GLOBAL_ASSISTANT_PANEL_SELECTOR}[data-state='open']`)
    .count()
    .catch(() => 1);

  return {
    passed:
      closedOnNav &&
      reopened &&
      closedState === 0 &&
      Boolean(capsuleBefore) &&
      Boolean(capsuleAfter),
    closedOnNav,
    reopened,
    closed: closedState === 0,
    capsuleBefore,
    capsuleAfter,
  };
}

/**
 * 减弱动效（prefers-reduced-motion: reduce）护栏校验：
 * - 验证媒体查询匹配、根元素 scroll-behavior 降级为 auto；
 * - 验证桌面端全局 AI 助手抽屉在关闭态保持 aria-hidden="true" 与 inert 且不触发横向溢出；
 * - 验证减弱动效模式下过渡时长收口（transition-duration 为 0s 或 <= 10ms）。
 */
export async function auditReducedMotionCompliance(page, _roleSpec, _timeoutMs) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.waitForTimeout(120);
  try {
    const metrics = await page.evaluate((panelSelector) => {
      const mediaMatches = Boolean(
        window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches,
      );
      const rootStyle = window.getComputedStyle(document.documentElement);
      const scrollBehavior = rootStyle.scrollBehavior || "auto";
      const aside = document.querySelector(panelSelector);
      let assistantClosedAccessible = true;
      let transitionCollapsed = true;

      if (aside) {
        const state = aside.getAttribute("data-state");
        const ariaHidden = aside.getAttribute("aria-hidden");
        const isInert = Boolean(aside.inert) || aside.hasAttribute("inert");
        const asideStyle = window.getComputedStyle(aside);
        const rawDurations = (asideStyle.transitionDuration || "0s")
          .split(",")
          .map((d) => d.trim());
        transitionCollapsed = rawDurations.every((d) => {
          if (d.endsWith("ms")) return Number.parseFloat(d) <= 10;
          if (d.endsWith("s")) return Number.parseFloat(d) <= 0.01;
          return true;
        });
        if (state === "closed") {
          assistantClosedAccessible = ariaHidden === "true" && isInert;
        }
      }

      const noHorizontalOverflow =
        document.documentElement.scrollWidth <= window.innerWidth + 2;

      return {
        mediaMatches,
        scrollBehavior,
        assistantClosedAccessible,
        transitionCollapsed,
        noHorizontalOverflow,
      };
    }, GLOBAL_ASSISTANT_PANEL_SELECTOR);

    const passed =
      metrics.mediaMatches &&
      metrics.scrollBehavior === "auto" &&
      metrics.assistantClosedAccessible &&
      metrics.transitionCollapsed &&
      metrics.noHorizontalOverflow;

    return { passed, ...metrics };
  } finally {
    await page.emulateMedia({ reducedMotion: "no-preference" }).catch(() => {});
  }
}

async function auditMobileLayout(page, role, tabId) {
  if (!MOBILE_GUARDRAIL_TABS_BY_ROLE[role]?.has(tabId)) {
    return { checked: false, passed: true, violations: [] };
  }

  const violations = [];
  await page.setViewportSize(MOBILE_VIEWPORT);
  await page.waitForTimeout(160);

  try {
    for (const theme of CONTRAST_THEMES) {
      await applyPageTheme(page, theme);
      const metrics = await page.evaluate(
        ({ activeRole, activeTab }) => {
          const scrollWidth = document.documentElement.scrollWidth;
          const innerWidth = window.innerWidth;
          const header = document.querySelector("header[data-testid='app-shell-header']");
          const buttons = [];
          if (header) {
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
          }

          const classBarViolations = [];
          if (activeRole === "teacher") {
            const classTrigger = document.querySelector(
              "[data-testid='class-context-select-trigger'], [aria-label='切换当前授课班级']",
            );
            if (classTrigger) {
              const triggerStyle = window.getComputedStyle(classTrigger);
              const triggerRect = classTrigger.getBoundingClientRect();
              if (
                triggerStyle.display !== "none" &&
                triggerStyle.visibility !== "hidden" &&
                triggerRect.width > 1 &&
                triggerRect.height > 1
              ) {
                const classValue = classTrigger.querySelector("[data-slot='select-value']");
                if (classValue) {
                  if (
                    classValue.scrollWidth > classValue.clientWidth + 1 ||
                    classValue.scrollHeight > classValue.clientHeight + 2
                  ) {
                    classBarViolations.push(
                      `390px ClassContextBar text clipped on ${activeRole}/${activeTab}: scroll=${classValue.scrollWidth}x${classValue.scrollHeight} > client=${classValue.clientWidth}x${classValue.clientHeight}`,
                    );
                  }
                  const classIcon = classTrigger.querySelector("[data-slot='select-icon']");
                  if (classIcon) {
                    const vr = classValue.getBoundingClientRect();
                    const ir = classIcon.getBoundingClientRect();
                    if (vr.right > ir.left + 1) {
                      classBarViolations.push(
                        `390px ClassContextBar value overlaps icon on ${activeRole}/${activeTab}: value.right=${Math.round(vr.right)} > icon.left=${Math.round(ir.left)}`,
                      );
                    }
                  }
                }
              }
            }
          }

          const getEffectiveTouchSize = (el) => {
            const rect = el.getBoundingClientRect();
            let width = rect.width;
            let height = rect.height;
            const after = window.getComputedStyle(el, "::after");
            if (after && after.content && after.content !== "none" && after.position === "absolute") {
              const top = Number.parseFloat(after.top);
              const bottom = Number.parseFloat(after.bottom);
              const left = Number.parseFloat(after.left);
              const right = Number.parseFloat(after.right);
              if (Number.isFinite(top) && Number.isFinite(bottom) && top < 0 && bottom < 0) {
                height = Math.max(height, rect.height - top - bottom);
              }
              if (Number.isFinite(left) && Number.isFinite(right) && left < 0 && right < 0) {
                width = Math.max(width, rect.width - left - right);
              }
            }
            return { width, height };
          };

          const touchTargetSpecs = [
            { selector: "[data-testid='class-context-select-trigger']", minH: 44, minW: 44 },
            { selector: "[data-testid='teacher-tutor-review-trigger']", minH: 44, minW: 44 },
            { selector: "[data-testid='teacher-toolkit-trigger']", minH: 44, minW: 44 },
            { selector: "[data-testid='teacher-subnav-assignments']", minH: 44, minW: 44 },
            { selector: "[data-testid='teacher-subnav-gradebook']", minH: 44, minW: 44 },
            { selector: "[data-testid='app-shell-sandbox-banner'] button", minH: 44, minW: 44 },
            { selector: "[data-testid='student-overview-join-class-btn']", minH: 44, minW: 44 },
            { selector: "[data-testid='student-overview-workflows-btn']", minH: 44, minW: 44 },
            { selector: "[data-testid='student-overview-subject-tools-btn']", minH: 44, minW: 44 },
            { selector: "[data-testid='student-assignments-mode-list']", minH: 44, minW: 44 },
            { selector: "[data-testid='student-assignments-mode-calendar']", minH: 44, minW: 44 },
            { selector: "[data-testid='mistakes-launch-tutor-btn']", minH: 44, minW: 44 },
            { selector: "[data-testid='mistakes-new-card-btn']", minH: 44, minW: 44 },
            { selector: "[data-testid='mistakes-more-tools-btn']", minH: 44, minW: 44 },
            { selector: "[data-testid='bookshelf-upload-pdf-btn']", minH: 44, minW: 44 },
            { selector: "[data-testid='open-add-textbook-dialog-btn']", minH: 44, minW: 44 },
            { selector: "[data-testid='global-assistant-more-menu-trigger']", minH: 44, minW: 44 },
            { selector: "[data-testid='global-assistant-close']", minH: 44, minW: 44 },
          ];

          const touchViolations = [];
          for (const spec of touchTargetSpecs) {
            for (const el of document.querySelectorAll(spec.selector)) {
              const st = window.getComputedStyle(el);
              if (st.display === "none" || st.visibility === "hidden" || Number(st.opacity) < 0.05) {
                continue;
              }
              const rect = el.getBoundingClientRect();
              if (rect.width <= 1 || rect.height <= 1) continue;
              const eff = getEffectiveTouchSize(el);
              if (eff.height < spec.minH - 0.5 || eff.width < spec.minW - 0.5) {
                const label =
                  el.getAttribute("data-testid") ||
                  el.getAttribute("aria-label") ||
                  el.textContent?.trim().slice(0, 20) ||
                  spec.selector;
                touchViolations.push(
                  `390px touch target < ${spec.minW}x${spec.minH}px on ${activeRole}/${activeTab}: ${label} is ${Math.round(eff.width)}x${Math.round(eff.height)}px`,
                );
              }
            }
          }

          return { scrollWidth, innerWidth, buttons, classBarViolations, touchViolations };
        },
        { activeRole: role, activeTab: tabId },
      );

      if (metrics.scrollWidth > metrics.innerWidth) {
        violations.push(
          `390px horizontal overflow on ${role}/${tabId} (${theme}): scrollWidth=${metrics.scrollWidth} > innerWidth=${metrics.innerWidth}`,
        );
      }
      for (const msg of metrics.classBarViolations) {
        violations.push(`${msg} (${theme})`);
      }
      for (const msg of metrics.touchViolations) {
        violations.push(`${msg} (${theme})`);
      }
      for (let i = 0; i < metrics.buttons.length; i += 1) {
        for (let j = i + 1; j < metrics.buttons.length; j += 1) {
          const a = metrics.buttons[i];
          const b = metrics.buttons[j];
          const overlapW = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
          const overlapH = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
          if (overlapW > 0.5 && overlapH > 0.5) {
            violations.push(
              `390px header button overlap on ${role}/${tabId} (${theme}): ${a.id} overlaps ${b.id}`,
            );
          }
        }
      }
    }

    // Teacher mobile overview: verify CommandDialog adaptive height (<= 82dvh), search input, and 44x44px close button
    if (role === "teacher" && tabId === "overview") {
      await applyPageTheme(page, "light");
      const cmdBtn = page.locator("[data-testid='app-shell-command-trigger']").first();
      if (await cmdBtn.isVisible().catch(() => false)) {
        await cmdBtn.click();
        const dialog = page.locator("[data-slot='dialog-content']").first();
        await dialog.waitFor({ state: "visible", timeout: 4000 }).catch(() => {});
        const cmdMetrics = await page.evaluate(() => {
          const dlg = document.querySelector("[data-slot='dialog-content']");
          const closeBtn = dlg?.querySelector("[data-slot='dialog-close']");
          const cmdInput = dlg?.querySelector("input[cmdk-input]");
          if (!dlg) return { found: false };
          const dlgRect = dlg.getBoundingClientRect();
          const closeRect = closeBtn ? closeBtn.getBoundingClientRect() : null;
          return {
            found: true,
            height: dlgRect.height,
            viewportHeight: window.innerHeight,
            closeVisible: Boolean(closeRect && closeRect.width > 0 && closeRect.height > 0),
            closeWidth: closeRect ? closeRect.width : 0,
            closeHeight: closeRect ? closeRect.height : 0,
            hasCmdInput: Boolean(cmdInput),
          };
        });
        if (cmdMetrics.found) {
          if (cmdMetrics.height > cmdMetrics.viewportHeight * 0.84) {
            violations.push(
              `390px CommandDialog height too tall on ${role}/overview: ${Math.round(cmdMetrics.height)}px > 82% of ${cmdMetrics.viewportHeight}px`,
            );
          }
          if (!cmdMetrics.closeVisible) {
            violations.push(`390px CommandDialog close button is not visible on ${role}/overview`);
          } else if (cmdMetrics.closeWidth < 43.5 || cmdMetrics.closeHeight < 43.5) {
            violations.push(
              `390px CommandDialog close button touch target < 44x44px: ${Math.round(cmdMetrics.closeWidth)}x${Math.round(cmdMetrics.closeHeight)}px`,
            );
          }
          if (!cmdMetrics.hasCmdInput) {
            violations.push(`390px CommandDialog missing input[cmdk-input] on ${role}/overview`);
          }
        }
        await page.keyboard.press("Escape").catch(() => {});
        await page.waitForTimeout(160);
      }
    }
  } finally {
    await page.setViewportSize(DESKTOP_VIEWPORT);
    await applyPageTheme(page, "light");
  }

  return { checked: true, passed: violations.length === 0, violations };
}

async function auditDesktopLayout(page, role, tabId) {
  const violations = await page.evaluate(
    ({ activeRole, activeTab }) => {
      const errs = [];
      // 1. Root sidebar-wrapper must propagate data-role
      const wrapper = document.querySelector("[data-slot='sidebar-wrapper']");
      if (wrapper && wrapper.getAttribute("data-role") !== activeRole) {
        errs.push(`sidebar-wrapper data-role mismatch: expected ${activeRole}, got ${wrapper.getAttribute("data-role")}`);
      }

      // 2. Student views must keep a single topbar <h1>
      if (activeRole === "student") {
        const h1Count = document.querySelectorAll("h1").length;
        if (h1Count !== 1) {
          errs.push(`student/${activeTab} expected exactly 1 <h1>, found ${h1Count}`);
        }
      }

      // 3. Paper clip fasteners must not overlap top-right buttons or seals
      const clips = document.querySelectorAll("[data-slot='paper'] > svg[data-slot='fastener'][data-kind='clip']");
      for (const clip of clips) {
        const paper = clip.parentElement;
        if (!paper) continue;
        const cr = clip.getBoundingClientRect();
        if (cr.width <= 0 || cr.height <= 0) continue;
        const targets = paper.querySelectorAll("button, [data-slot='seal']");
        for (const el of targets) {
          const er = el.getBoundingClientRect();
          if (er.width <= 0 || er.height <= 0) continue;
          const overlapW = Math.max(0, Math.min(cr.right, er.right) - Math.max(cr.left, er.left));
          const overlapH = Math.max(0, Math.min(cr.bottom, er.bottom) - Math.max(cr.top, er.top));
          if (overlapW > 2 && overlapH > 2) {
            errs.push(`clip fastener overlaps control (${el.textContent?.trim().slice(0, 20) || el.tagName}) on ${activeRole}/${activeTab}`);
          }
        }
      }

      // 4. Teacher lesson prep subject input & ClassContextBar trigger must not clip text
      if (activeRole === "teacher" && activeTab === "lesson-prep") {
        const subjectInput = document.querySelector("#lp-subject");
        if (subjectInput && subjectInput.scrollWidth > subjectInput.clientWidth + 2) {
          errs.push(`teacher/lesson-prep #lp-subject text clipped: scrollWidth=${subjectInput.scrollWidth} > clientWidth=${subjectInput.clientWidth}`);
        }
        const classTrigger = document.querySelector("[aria-label='切换当前授课班级']");
        if (classTrigger) {
          // SelectTrigger hosts a Looseleaf useInk SVG overlay with pad=12px that intentionally bleeds
          // past clientWidth, so check the inner [data-slot='select-value'] text box for real clipping.
          const classValue = classTrigger.querySelector("[data-slot='select-value']");
          if (classValue) {
            if (
              classValue.scrollWidth > classValue.clientWidth + 2 ||
              classValue.scrollHeight > classValue.clientHeight + 2
            ) {
              errs.push(
                `teacher/lesson-prep ClassContextBar trigger clipped: scroll=${classValue.scrollWidth}x${classValue.scrollHeight} > client=${classValue.clientWidth}x${classValue.clientHeight}`,
              );
            }
            const classIcon = classTrigger.querySelector("[data-slot='select-icon']");
            if (classIcon) {
              const vr = classValue.getBoundingClientRect();
              const ir = classIcon.getBoundingClientRect();
              if (vr.right > ir.left + 1) {
                errs.push(
                  `teacher/lesson-prep ClassContextBar value overlaps icon: value.right=${Math.round(vr.right)} > icon.left=${Math.round(ir.left)}`,
                );
              }
            }
          }
        }
      }

      return errs;
    },
    { activeRole: role, activeTab: tabId },
  );

  return { passed: violations.length === 0, violations };
}

async function runContrastAuditOnPage(page, viewportId, theme) {
  return page.evaluate(
    ({ viewport, activeTheme }) => {
      const canvas = document.createElement("canvas");
      canvas.width = 1;
      canvas.height = 1;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });

      let unparseableColorCount = 0;

      const parseColorToRgba = (cssColor) => {
        const raw = typeof cssColor === "string" ? cssColor.trim() : "";
        if (!raw) return null;
        const lower = raw.toLowerCase();
        if (lower === "transparent" || lower === "none") return null;
        if (!ctx) {
          unparseableColorCount += 1;
          return null;
        }
        ctx.fillStyle = "#010203";
        const beforeA = ctx.fillStyle;
        ctx.fillStyle = raw;
        const afterA = ctx.fillStyle;
        if (afterA === beforeA) {
          ctx.fillStyle = "#040506";
          const beforeB = ctx.fillStyle;
          ctx.fillStyle = raw;
          const afterB = ctx.fillStyle;
          if (afterB === beforeB) {
            unparseableColorCount += 1;
            return null;
          }
        }
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = raw;
        ctx.fillRect(0, 0, 1, 1);
        const d = ctx.getImageData(0, 0, 1, 1).data;
        return { r: d[0], g: d[1], b: d[2], a: d[3] / 255 };
      };

      const compositeOver = (fg, bg) => {
        const a = fg.a + bg.a * (1 - fg.a);
        if (a <= 0) return { r: 255, g: 255, b: 255, a: 1 };
        return {
          r: (fg.r * fg.a + bg.r * bg.a * (1 - fg.a)) / a,
          g: (fg.g * fg.a + bg.g * bg.a * (1 - fg.a)) / a,
          b: (fg.b * fg.a + bg.b * bg.a * (1 - fg.a)) / a,
          a,
        };
      };

      const luminance = ({ r, g, b }) => {
        const lin = (c) => {
          const s = c / 255;
          return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
        };
        return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
      };

      const contrastRatio = (fg, bg) => {
        const l1 = luminance(fg);
        const l2 = luminance(bg);
        const hi = Math.max(l1, l2);
        const lo = Math.min(l1, l2);
        return (hi + 0.05) / (lo + 0.05);
      };

      const sampleInkSvgFillLayers = (hostEl) => {
        const found = [];
        for (const child of hostEl.children) {
          if (child.tagName.toLowerCase() !== "svg" || !child.hasAttribute("data-ink")) continue;
          const svgStyle = window.getComputedStyle(child);
          if (svgStyle.display === "none" || svgStyle.visibility === "hidden") continue;
          const svgOpacity = Number.parseFloat(svgStyle.opacity);
          const baseOpacity = Number.isFinite(svgOpacity) ? svgOpacity : 1;
          if (baseOpacity <= 0.02) continue;

          const fillGroups = child.querySelectorAll("[data-part='fill']");
          for (const group of fillGroups) {
            let groupOpacity = baseOpacity;
            let hidden = false;
            let node = group;
            while (node && node !== child) {
              const gStyle = window.getComputedStyle(node);
              if (gStyle.display === "none" || gStyle.visibility === "hidden") {
                hidden = true;
                break;
              }
              const gOp = Number.parseFloat(gStyle.opacity);
              if (Number.isFinite(gOp)) groupOpacity *= gOp;
              if (groupOpacity <= 0.02) {
                hidden = true;
                break;
              }
              node = node.parentElement;
            }
            if (hidden) continue;

            const shapes = group.querySelectorAll("path, rect, polygon, circle, ellipse");
            for (const shape of shapes) {
              const shapeStyle = window.getComputedStyle(shape);
              if (shapeStyle.display === "none" || shapeStyle.visibility === "hidden") continue;
              const attrFill = (shape.getAttribute("fill") || "").trim();
              if (attrFill && /^url\(/i.test(attrFill)) continue;
              const useAttrLiteral =
                attrFill.length > 0 &&
                !/^var\(/i.test(attrFill) &&
                attrFill.toLowerCase() !== "currentcolor";
              const rawFill = useAttrLiteral ? attrFill : (shapeStyle.fill || attrFill);
              if (!rawFill || /^url\(/i.test(rawFill)) continue;
              const fillRgba = parseColorToRgba(rawFill);
              if (!fillRgba) continue;
              const fillOpacity = Number.parseFloat(
                shapeStyle.fillOpacity ?? shape.getAttribute("fill-opacity") ?? "1",
              );
              const shapeOpacity = Number.parseFloat(shapeStyle.opacity ?? "1");
              const effAlpha =
                fillRgba.a *
                (Number.isFinite(fillOpacity) ? fillOpacity : 1) *
                (Number.isFinite(shapeOpacity) ? shapeOpacity : 1) *
                groupOpacity;
              if (effAlpha > 0.02) {
                found.push({
                  r: fillRgba.r,
                  g: fillRgba.g,
                  b: fillRgba.b,
                  a: Math.min(1, effAlpha),
                });
              }
            }
          }
        }
        return found;
      };

      const samplePseudoBeforeLayer = (hostEl) => {
        const beforeStyle = window.getComputedStyle(hostEl, "::before");
        if (
          !beforeStyle ||
          !beforeStyle.content ||
          beforeStyle.content === "none" ||
          beforeStyle.display === "none" ||
          beforeStyle.visibility === "hidden"
        ) {
          return null;
        }
        const beforeOpacity = Number.parseFloat(beforeStyle.opacity);
        const effOpacity = Number.isFinite(beforeOpacity) ? beforeOpacity : 1;
        if (effOpacity <= 0.02) return null;

        const hostRect = hostEl.getBoundingClientRect();
        if (hostRect.width > 0 && hostRect.height > 0) {
          const bw = Number.parseFloat(beforeStyle.width);
          const bh = Number.parseFloat(beforeStyle.height);
          if (
            Number.isFinite(bw) &&
            Number.isFinite(bh) &&
            (bw < hostRect.width * 0.5 || bh < hostRect.height * 0.5)
          ) {
            return null;
          }
        }

        const parsed = parseColorToRgba(beforeStyle.backgroundColor);
        if (!parsed) return null;
        const a = Math.min(1, parsed.a * effOpacity);
        return a > 0.02 ? { r: parsed.r, g: parsed.g, b: parsed.b, a } : null;
      };

      const samplePaperFaceLayer = (hostEl) => {
        for (const child of hostEl.children) {
          if (child.getAttribute("data-slot") !== "paper-face") continue;
          const faceStyle = window.getComputedStyle(child);
          if (faceStyle.display === "none" || faceStyle.visibility === "hidden") continue;
          const faceOpacity = Number.parseFloat(faceStyle.opacity);
          const effOpacity = Number.isFinite(faceOpacity) ? faceOpacity : 1;
          if (effOpacity <= 0.02) continue;
          const parsed = parseColorToRgba(faceStyle.backgroundColor);
          if (!parsed) continue;
          const a = Math.min(1, parsed.a * effOpacity);
          if (a > 0.02) return { r: parsed.r, g: parsed.g, b: parsed.b, a };
        }
        return null;
      };

      const resolveBg = (el) => {
        const layers = [];
        let cur = el;
        while (cur && cur.nodeType === 1) {
          const bg = window.getComputedStyle(cur).backgroundColor;
          const parsed = parseColorToRgba(bg);
          if (parsed && parsed.a > 0.02) {
            layers.push(parsed);
            if (parsed.a >= 0.99) break;
          } else {
            let opaqueHit = false;
            const inkLayers = sampleInkSvgFillLayers(cur);
            for (let i = inkLayers.length - 1; i >= 0; i -= 1) {
              layers.push(inkLayers[i]);
              if (inkLayers[i].a >= 0.99) {
                opaqueHit = true;
                break;
              }
            }
            if (opaqueHit) break;

            const beforeLayer = samplePseudoBeforeLayer(cur);
            if (beforeLayer) {
              layers.push(beforeLayer);
              if (beforeLayer.a >= 0.99) break;
            } else {
              const faceLayer = samplePaperFaceLayer(cur);
              if (faceLayer) {
                layers.push(faceLayer);
                if (faceLayer.a >= 0.99) break;
              }
            }
          }
          cur = cur.parentElement;
        }
        let acc = activeTheme === "dark"
          ? { r: 23, g: 26, b: 25, a: 1 }
          : { r: 248, g: 245, b: 238, a: 1 };
        for (let i = layers.length - 1; i >= 0; i -= 1) {
          acc = compositeOver(layers[i], acc);
        }
        return acc;
      };

      const violations = [];
      let checked = 0;
      const candidates = document.querySelectorAll(
        "h1, h2, h3, h4, p, button, a, label, [role='tab'], [data-slot='badge']",
      );

      for (const el of candidates) {
        if (checked >= 120) break;
        const text = (el.textContent || "").replace(/\s+/g, " ").trim();
        if (!text || text.length > 80) continue;
        if (el.closest("[aria-hidden='true'], svg")) continue;
        const st = window.getComputedStyle(el);
        if (st.display === "none" || st.visibility === "hidden" || Number(st.opacity) < 0.2) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width < 4 || rect.height < 4 || rect.bottom < 0 || rect.top > window.innerHeight) {
          continue;
        }
        const fgRaw = parseColorToRgba(st.color);
        if (!fgRaw || fgRaw.a < 0.2) continue;
        const bg = resolveBg(el);
        const fg = fgRaw.a < 0.99 ? compositeOver(fgRaw, bg) : fgRaw;
        const ratio = contrastRatio(fg, bg);
        const fontSize = Number.parseFloat(st.fontSize) || 14;
        const fontWeight = Number.parseInt(st.fontWeight, 10) || 400;
        const isLarge = fontSize >= 24 || (fontSize >= 18.66 && fontWeight >= 700);
        const threshold = isLarge ? 3.0 : 4.5;
        checked += 1;

        if (ratio < threshold) {
          violations.push({
            viewport,
            theme: activeTheme,
            text: text.slice(0, 48),
            ratio: Number(ratio.toFixed(2)),
            threshold,
            fg: st.color,
            bg: `rgb(${Math.round(bg.r)}, ${Math.round(bg.g)}, ${Math.round(bg.b)})`,
          });
        }
      }

      return {
        viewport,
        theme: activeTheme,
        checkedCount: checked,
        unparseableColorCount,
        passed: violations.length === 0 && unparseableColorCount === 0,
        violations: violations.slice(0, 15),
      };
    },
    { viewport: viewportId, activeTheme: theme },
  );
}

async function loginRole(page, baseUrl, roleSpec, roleAuth, timeoutMs, settleMs) {
  await page.goto(baseUrl, { waitUntil: "domcontentloaded", timeout: timeoutMs });
  await waitForSettle(page, Math.min(settleMs, 800));

  if (roleAuth.mode === "credentials") {
    const idInput = page.locator('[data-testid="auth-login-identifier-input"], form input[name="identifier"]').first();
    const pwdInput = page.locator('[data-testid="auth-login-password-input"], form input[type="password"]').first();
    const submitBtn = page.locator('[data-testid="auth-login-submit"], form button[type="submit"]').first();

    await idInput.waitFor({ state: "visible", timeout: timeoutMs });
    await idInput.fill(roleAuth.email);
    await pwdInput.fill(roleAuth.password);
    await submitBtn.click();
  } else {
    const demoBtn = page.locator(`[data-testid="${roleSpec.demoTestId}"]`).first();
    const hasDemo = await demoBtn.isVisible().catch(() => false);
    if (!hasDemo) {
      const toggle = page.locator('[data-testid="auth-demo-accounts-toggle"]').first();
      if (await toggle.isVisible().catch(() => false)) {
        await toggle.click();
      }
    }
    const demoReady = await demoBtn
      .waitFor({ state: "visible", timeout: Math.min(timeoutMs, 8000) })
      .then(() => true)
      .catch(() => false);
    if (!demoReady) {
      const sessionInfo = await page
        .evaluate(async () => {
          try {
            const res = await fetch("/api/auth/session", { credentials: "include" });
            return await res.json();
          } catch {
            return null;
          }
        })
        .catch(() => null);
      const demoFlag = sessionInfo?.capabilities?.demoLoginEnabled;
      const err = new Error(
        demoFlag === false
          ? `Demo login button [data-testid="${roleSpec.demoTestId}"] is hidden because server capabilities.demoLoginEnabled=false; pass --live with SMOKE_ACCOUNT credentials or enable demo login on the test server.`
          : `Demo login button [data-testid="${roleSpec.demoTestId}"] did not become visible within timeout.`,
      );
      if (demoFlag === false) err.nonTransient = true;
      throw err;
    }
    await demoBtn.click();
  }

  await page
    .locator(`[data-testid="${roleSpec.workbenchTestId}"], [data-testid="app-shell-desktop-nav"]`)
    .first()
    .waitFor({ state: "visible", timeout: timeoutMs });
  await waitForSettle(page, settleMs);
}

async function runDarkDialogContrastProbes({ page, role, tabId, settleMs }) {
  const probes = DARK_DIALOG_PROBES_BY_ENTRY[`${role}/${tabId}`] ?? [];
  if (probes.length === 0) return [];

  const results = [];
  for (const probe of probes) {
    let opened = false;
    let anyStepClicked = false;
    try {
      const firstTrigger = page.locator(probe.openSteps[0]).first();
      const firstVisible = await firstTrigger
        .waitFor({ state: "visible", timeout: 1500 })
        .then(() => true)
        .catch(() => false);
      if (!firstVisible) continue;

      for (const selector of probe.openSteps) {
        const el = page.locator(selector).first();
        const visible = await el
          .waitFor({ state: "visible", timeout: 2000 })
          .then(() => true)
          .catch(() => false);
        if (!visible) {
          opened = false;
          break;
        }
        await el.click();
        anyStepClicked = true;
        opened = true;
      }

      if (!opened) continue;

      const targetVisible = await page
        .locator(probe.waitSelector)
        .first()
        .waitFor({ state: "visible", timeout: 3000 })
        .then(() => true)
        .catch(() => false);
      if (!targetVisible) continue;

      await waitForSettle(page, Math.min(settleMs, 400));
      results.push(await runContrastAuditOnPage(page, `desktop:dialog:${probe.id}`, "dark"));
    } finally {
      if (anyStepClicked) {
        await page.keyboard.press("Escape").catch(() => {});
        await page.waitForTimeout(200);
        const stillOpen = await page
          .locator(probe.waitSelector)
          .first()
          .isVisible()
          .catch(() => false);
        if (stillOpen) {
          await page.keyboard.press("Escape").catch(() => {});
          await page.waitForTimeout(200);
        }
        const assistantStillOpen = await page
          .locator(`${GLOBAL_ASSISTANT_PANEL_SELECTOR}[data-state='open']`)
          .count()
          .catch(() => 0);
        if (assistantStillOpen > 0) {
          await page.keyboard.press("Control+j").catch(() => {});
          await page.waitForTimeout(200);
        }
      }
    }
  }
  return results;
}

async function inspectSingleEntry({
  page,
  baseUrl,
  roleSpec,
  item,
  isInitialTab,
  timeoutMs,
  settleMs,
  screenshotsDir,
  checkContrast,
  failOnContrast,
}) {
  const startedAt = Date.now();
  const pageErrors = [];
  const consoleErrors = [];
  const http5xx = [];
  let navigationError = null;

  const onPageError = (err) => pageErrors.push(err?.stack || err?.message || String(err));
  const onConsole = (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  };
  const onResponse = (res) => {
    if (res.status() >= 500) {
      http5xx.push({ status: res.status(), method: res.request().method(), url: res.url() });
    }
  };

  page.on("pageerror", onPageError);
  page.on("console", onConsole);
  page.on("response", onResponse);

  try {
    if (!isInitialTab) {
      if (item.subNavSelector) {
        const subBtn = page.locator(item.subNavSelector).first();
        const subVisible = await subBtn.isVisible().catch(() => false);
        if (!subVisible && item.parentTabId) {
          const parentBtn = page
            .locator(`[data-testid="nav-item-${roleSpec.role}-${item.parentTabId}"]`)
            .first();
          await parentBtn.waitFor({ state: "visible", timeout: timeoutMs });
          await parentBtn.click();
          await waitForSettle(page, settleMs);
        }
        await subBtn.waitFor({ state: "visible", timeout: timeoutMs });
        await subBtn.click();
        await waitForSettle(page, settleMs);
      } else if (item.adminOnly || item.optionalNav) {
        const navBtn = page.locator(`[data-testid="nav-item-${roleSpec.role}-${item.id}"]`).first();
        const hasOptionalNav = await navBtn
          .waitFor({ state: "visible", timeout: Math.min(timeoutMs, 1500) })
          .then(() => true)
          .catch(() => false);
        if (hasOptionalNav) {
          await navBtn.click();
          await waitForSettle(page, settleMs);
        } else {
          // 非管理员账号或可选页签深链回退：校验规范化路由与目标工作台特征元素可见
          const targetUrl = `${String(baseUrl || "").replace(/\/+$/, "")}/#/${roleSpec.role}/${item.id}`;
          await page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: timeoutMs });
          await waitForSettle(page, settleMs);
          const routeCheck = await page.evaluate(
            ({ expectedRole, expectedTab, workbenchTestId }) => {
              const rawRoute = `${window.location.hash || ""}${window.location.pathname || ""}`;
              const allowedDirect = `/${expectedRole}/${expectedTab}`;
              const allowedFallback = `/${expectedRole}/overview`;
              const routeNormalized =
                rawRoute.includes(allowedDirect) || rawRoute.includes(allowedFallback);
              const wb = document.querySelector(`[data-testid="${workbenchTestId}"]`);
              const wbVisible = Boolean(wb && wb.getBoundingClientRect().height > 0);
              return { rawRoute, routeNormalized, wbVisible };
            },
            {
              expectedRole: roleSpec.role,
              expectedTab: item.id,
              workbenchTestId: roleSpec.workbenchTestId,
            },
          );
          if (!routeCheck.routeNormalized) {
            navigationError = `Deep-link fallback on ${roleSpec.role}/${item.id} did not normalize route: ${routeCheck.rawRoute}`;
          } else if (!routeCheck.wbVisible) {
            navigationError = `Deep-link fallback on ${roleSpec.role}/${item.id} missing visible workbench [${roleSpec.workbenchTestId}]`;
          }
        }
      } else {
        const navBtn = page.locator(`[data-testid="nav-item-${roleSpec.role}-${item.id}"]`).first();
        await navBtn.waitFor({ state: "visible", timeout: timeoutMs });
        await navBtn.click();
        await waitForSettle(page, settleMs);
      }
    }

    const eb = await detectErrorBoundaryUI(page);
    const inlineAiAudit = await auditInlineContextualAI(page);
    if (inlineAiAudit.detachedSelectorsFound.length > 0) {
      navigationError = `Detached global AI drawer found: ${inlineAiAudit.detachedSelectorsFound.join(", ")}`;
    } else if (inlineAiAudit.inlineAiCount > 0) {
      navigationError = `Expected 0 inline contextual AI bars on ${roleSpec.role}/${item.id} but found ${inlineAiAudit.inlineAiCount}`;
    } else if (!inlineAiAudit.assistantTriggerPresent) {
      navigationError = `Missing topbar Global Personal Assistant trigger on ${roleSpec.role}/${item.id}`;
    }

    const desktopAudit = await auditDesktopLayout(page, roleSpec.role, item.id);
    if (!navigationError && !desktopAudit.passed) {
      navigationError = desktopAudit.violations.join("; ");
    }

    const mobileAudit = await auditMobileLayout(page, roleSpec.role, item.id);
    if (!navigationError && !mobileAudit.passed) {
      navigationError = mobileAudit.violations.join("; ");
    }

    const contrastChecks = [];
    if (checkContrast) {
      const viewportsToAudit = MOBILE_CONTRAST_TABS_BY_ROLE[roleSpec.role]?.has(item.id)
        ? CONTRAST_VIEWPORTS
        : [CONTRAST_VIEWPORTS[0]];

      for (const vp of viewportsToAudit) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        for (const theme of CONTRAST_THEMES) {
          await applyPageTheme(page, theme);
          contrastChecks.push(await runContrastAuditOnPage(page, vp.id, theme));
        }
      }
      await page.setViewportSize(DESKTOP_VIEWPORT);
      await applyPageTheme(page, "dark");
      const dialogContrastChecks = await runDarkDialogContrastProbes({
        page,
        role: roleSpec.role,
        tabId: item.id,
        settleMs,
      });
      contrastChecks.push(...dialogContrastChecks);
      await applyPageTheme(page, "light");
    }

    const contrastViolations = contrastChecks.flatMap((c) => c.violations);
    const contrastUnparseableCount = contrastChecks.reduce(
      (sum, c) => sum + Number(c.unparseableColorCount ?? 0),
      0,
    );
    const contrastPassed = contrastViolations.length === 0 && contrastUnparseableCount === 0;
    const runtimePassed =
      !navigationError &&
      pageErrors.length === 0 &&
      consoleErrors.length === 0 &&
      http5xx.length === 0 &&
      !eb.triggered;
    const passed = runtimePassed && (!failOnContrast || contrastPassed);

    let screenshotPath = null;
    if (!passed || (checkContrast && !contrastPassed)) {
      mkdirSync(screenshotsDir, { recursive: true });
      screenshotPath = join(screenshotsDir, `${roleSpec.role}-${item.id}.png`);
      await page.screenshot({ path: screenshotPath, fullPage: true }).catch(() => {});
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
      errorBoundaryTriggered: eb.triggered,
      errorBoundarySignatures: eb.matchedSignatures,
      inlineAiAudit,
      mobileAudit,
      contrastChecks,
      contrastViolations,
      screenshotPath,
    };
  } catch (err) {
    mkdirSync(screenshotsDir, { recursive: true });
    const screenshotPath = join(screenshotsDir, `${roleSpec.role}-${item.id}.png`);
    await page.screenshot({ path: screenshotPath, fullPage: true }).catch(() => {});
    return {
      role: roleSpec.role,
      roleLabel: roleSpec.roleLabel,
      tabId: item.id,
      label: item.labelZh,
      labelEn: item.labelEn,
      passed: false,
      runtimePassed: false,
      contrastPassed: true,
      durationMs: Date.now() - startedAt,
      navigationError: err?.message || String(err),
      pageErrors,
      consoleErrors,
      http5xx,
      errorBoundaryTriggered: false,
      errorBoundarySignatures: [],
      inlineAiAudit: null,
      mobileAudit: null,
      contrastChecks: [],
      contrastViolations: [],
      screenshotPath,
    };
  } finally {
    page.off("pageerror", onPageError);
    page.off("console", onConsole);
    page.off("response", onResponse);
  }
}

async function inspectAuthContrast({ browser, baseUrl, timeoutMs, settleMs, screenshotsDir }) {
  const context = await browser.newContext({ viewport: DESKTOP_VIEWPORT, locale: "zh-CN" });
  const page = await context.newPage();
  const results = [];
  let screenshotPath = null;
  try {
    await page.goto(baseUrl, { waitUntil: "domcontentloaded", timeout: timeoutMs });
    await waitForSettle(page, Math.min(settleMs, 800));
    for (const vp of CONTRAST_VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      for (const theme of CONTRAST_THEMES) {
        await applyPageTheme(page, theme);
        results.push(await runContrastAuditOnPage(page, vp.id, theme));
      }
    }
    if (results.some((r) => !r.passed)) {
      mkdirSync(screenshotsDir, { recursive: true });
      screenshotPath = join(screenshotsDir, "auth-screen.png");
      await page.setViewportSize(DESKTOP_VIEWPORT);
      await applyPageTheme(page, "light");
      await page.screenshot({ path: screenshotPath, fullPage: true }).catch(() => {});
    }
  } finally {
    await context.close().catch(() => {});
  }
  return { results, screenshotPath };
}

async function runProbeWithErrorCapture(page, roleSpec, id, label, fn) {
  const startedAt = Date.now();
  const pageErrors = [];
  const consoleErrors = [];
  const onPageError = (err) => pageErrors.push(err?.message || String(err));
  const onConsole = (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  };
  page.on("pageerror", onPageError);
  page.on("console", onConsole);
  try {
    const res = await fn();
    const eb = await detectErrorBoundaryUI(page);
    const runtimeOk = pageErrors.length === 0 && consoleErrors.length === 0 && !eb.triggered;
    const passed = Boolean(res.skipped) || (Boolean(res.passed) && runtimeOk);
    const extraErrs = [];
    if (pageErrors.length > 0) extraErrs.push(`pageerror(${pageErrors.length})`);
    if (consoleErrors.length > 0) extraErrs.push(`console.error(${consoleErrors.length})`);
    if (eb.triggered) extraErrs.push("ErrorBoundary");
    const detail = [res.detail, ...extraErrs].filter(Boolean).join("; ");
    return {
      role: roleSpec.role,
      roleLabel: roleSpec.roleLabel,
      id,
      label,
      passed,
      skipped: Boolean(res.skipped),
      durationMs: Date.now() - startedAt,
      detail: detail || (passed ? "OK" : "FAILED"),
    };
  } catch (err) {
    return {
      role: roleSpec.role,
      roleLabel: roleSpec.roleLabel,
      id,
      label,
      passed: false,
      skipped: false,
      durationMs: Date.now() - startedAt,
      detail: err?.message || String(err),
    };
  } finally {
    page.off("pageerror", onPageError);
    page.off("console", onConsole);
  }
}

async function auditCommandPaletteForRole(page, roleSpec, timeoutMs) {
  return runProbeWithErrorCapture(page, roleSpec, "command-palette", "全局命令面板打开与搜索", async () => {
    await page.setViewportSize(DESKTOP_VIEWPORT);
    const cmdBtn = page.locator("[data-testid='app-shell-command-trigger']").first();
    // 教师/管理员端保留顶栏 ⌘K 命令面板；学生/家长端顶栏按 #668 规范收回 ⌘K 触发器
    if (roleSpec.role !== "teacher") {
      const visible = await cmdBtn.isVisible().catch(() => false);
      return {
        passed: !visible,
        detail: !visible
          ? `${roleSpec.role} 端顶栏按规范未挂载 ⌘K 触发器`
          : `${roleSpec.role} 端顶栏不应展示 ⌘K 触发器`,
      };
    }
    await cmdBtn.waitFor({ state: "visible", timeout: Math.min(timeoutMs, 6000) });
    await cmdBtn.click();
    const cmdInput = page.locator("[data-slot='dialog-content'] input[cmdk-input]").first();
    await cmdInput.waitFor({ state: "visible", timeout: Math.min(timeoutMs, 5000) });
    await cmdInput.fill("偏好设置");
    await page.waitForTimeout(200);
    const prefItem = page.locator("[data-testid='command-palette-open-preferences']").first();
    const itemVisible = await prefItem.isVisible().catch(() => false);
    const anyCmdItemVisible =
      itemVisible ||
      (await page.locator("[data-slot='dialog-content'] [cmdk-item]").first().isVisible().catch(() => false));
    await page.keyboard.press("Escape").catch(() => {});
    await page.waitForTimeout(160);
    return {
      passed: anyCmdItemVisible,
      detail: anyCmdItemVisible
        ? `搜索「偏好设置」命中命令项（prefItem=${itemVisible}）`
        : "命令面板搜索「偏好设置」未渲染任何可选项",
    };
  });
}

async function auditRepresentativeSubviews(page, baseUrl, roleSpec, timeoutMs, settleMs) {
  const probes = [];
  const normalizedBase = String(baseUrl || "").replace(/\/+$/, "");
  for (const subview of REPRESENTATIVE_SUBVIEWS) {
    const probe = await runProbeWithErrorCapture(
      page,
      roleSpec,
      `subview-${subview.id}`,
      `高频二级主工作区 (${subview.id})`,
      async () => {
        const targetUrl = `${normalizedBase}/#/${roleSpec.role}/overview?subview=${encodeURIComponent(subview.id)}`;
        await page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: timeoutMs });
        await waitForSettle(page, Math.min(settleMs, 600));
        const container = page.locator(`[data-testid="${subview.testId}"]`).first();
        const visible = await container
          .waitFor({ state: "visible", timeout: Math.min(timeoutMs, 6000) })
          .then(() => true)
          .catch(() => false);
        await page.keyboard.press("Escape").catch(() => {});
        return {
          passed: visible,
          detail: visible
            ? `二级子视图 ${subview.id} (${subview.testId}) 渲染正常`
            : `未能渲染二级子视图 ${subview.id} (${subview.testId})`,
        };
      },
    );
    probes.push(probe);
  }
  await page.goto(`${normalizedBase}/#/${roleSpec.role}/overview`, {
    waitUntil: "domcontentloaded",
    timeout: timeoutMs,
  });
  await waitForSettle(page, Math.min(settleMs, 500));
  return probes;
}

async function auditRepresentativeSubjectTools(page, roleSpec, timeoutMs, settleMs) {
  return runProbeWithErrorCapture(
    page,
    roleSpec,
    "native-subject-tools",
    `代表性原生学科教具 (${REPRESENTATIVE_SUBJECT_TOOLS.join("/")})`,
    async () => {
      await page.setViewportSize(DESKTOP_VIEWPORT);
      const cmdBtn = page.locator("[data-testid='app-shell-command-trigger']").first();
      await cmdBtn.waitFor({ state: "visible", timeout: Math.min(timeoutMs, 6000) });
      await cmdBtn.click();
      const cmdInput = page.locator("[data-slot='dialog-content'] input[cmdk-input]").first();
      await cmdInput.waitFor({ state: "visible", timeout: Math.min(timeoutMs, 5000) });
      await cmdInput.fill("课堂工具箱");
      await page.waitForTimeout(200);
      const toolkitCmd = page
        .locator("[data-testid='command-item-action-classroom-toolkit']")
        .first();
      await toolkitCmd.waitFor({ state: "visible", timeout: Math.min(timeoutMs, 5000) });
      await toolkitCmd.click();

      const toolkitDialog = page.locator("[data-testid='teacher-classroom-toolkit-dialog']").first();
      await toolkitDialog.waitFor({ state: "visible", timeout: Math.min(timeoutMs, 6000) });

      const firstToolId = REPRESENTATIVE_SUBJECT_TOOLS[0];
      const firstToolBtn = page.locator(`[data-testid="toolkit-subject-tool-${firstToolId}"]`).first();
      if (!(await firstToolBtn.isVisible().catch(() => false))) {
        const expandOthers = page.locator("[data-testid='toolkit-other-subject-tools-toggle']").first();
        if (await expandOthers.isVisible().catch(() => false)) {
          await expandOthers.click();
          await page.waitForTimeout(200);
        }
      }
      await firstToolBtn.waitFor({ state: "visible", timeout: Math.min(timeoutMs, 5000) });
      await firstToolBtn.click();

      const workbenchDialog = page.locator("[data-testid='teacher-subject-tool-workbench-dialog']").first();
      await workbenchDialog.waitFor({ state: "visible", timeout: Math.min(timeoutMs, 6000) });

      const mounted = [];
      for (const toolId of REPRESENTATIVE_SUBJECT_TOOLS) {
        const switchBtn = page.locator(`[data-testid="workbench-switch-tool-${toolId}"]`).first();
        if (await switchBtn.isVisible().catch(() => false)) {
          await switchBtn.click();
        }
        const host = page.locator(`[data-testid="subject-tool-host-${toolId}"]`).first();
        await host.waitFor({ state: "visible", timeout: Math.min(timeoutMs, 8000) });
        const loading = page.locator(`[data-testid="subject-tool-loading-${toolId}"]`).first();
        await loading.waitFor({ state: "detached", timeout: Math.min(timeoutMs, 8000) }).catch(() => {});
        await page.waitForTimeout(Math.min(settleMs, 250));
        const errCount = await page.locator(`[data-testid="subject-tool-error-${toolId}"]`).count();
        if (errCount > 0) {
          await page.keyboard.press("Escape").catch(() => {});
          return {
            passed: false,
            detail: `学科教具 ${toolId} 触发了 SubjectToolHost 错误边界`,
          };
        }
        mounted.push(toolId);
      }

      await page.keyboard.press("Escape").catch(() => {});
      await page.waitForTimeout(160);
      await page.keyboard.press("Escape").catch(() => {});
      await page.waitForTimeout(160);
      return {
        passed: mounted.length === REPRESENTATIVE_SUBJECT_TOOLS.length,
        detail: `零报错挂载 ${mounted.length}/${REPRESENTATIVE_SUBJECT_TOOLS.length}: ${mounted.join(", ")}`,
      };
    },
  );
}

async function auditInAppPdfPreview(page, roleSpec, timeoutMs, settleMs) {
  return runProbeWithErrorCapture(page, roleSpec, "in-app-pdf-preview", "站内 PDF 预览弹窗打开与关闭", async () => {
    const textbooksNav = page.locator(`[data-testid="nav-item-${roleSpec.role}-textbooks"]`).first();
    if (await textbooksNav.isVisible().catch(() => false)) {
      await textbooksNav.click();
      await waitForSettle(page, Math.min(settleMs, 700));
    }
    const openPdfBtn = page.locator("[data-testid='student-textbook-open-pdf-btn']").first();
    const hasPdfBtn = await openPdfBtn
      .waitFor({ state: "visible", timeout: Math.min(timeoutMs, 3000) })
      .then(() => true)
      .catch(() => false);
    if (!hasPdfBtn) {
      return {
        passed: true,
        skipped: true,
        detail: "当前演示/线上账号暂无带 PDF 附件的教材，安全跳过",
      };
    }
    await openPdfBtn.click();
    const pdfDialog = page.locator("[data-testid='student-textbook-pdf-preview-dialog']").first();
    const opened = await pdfDialog
      .waitFor({ state: "visible", timeout: Math.min(timeoutMs, 6000) })
      .then(() => true)
      .catch(() => false);
    if (!opened) {
      return { passed: false, detail: "点击教材 PDF 预览按钮后未打开 student-textbook-pdf-preview-dialog" };
    }
    await page.waitForTimeout(250);
    await page.keyboard.press("Escape").catch(() => {});
    const closed = await pdfDialog
      .waitFor({ state: "hidden", timeout: 4000 })
      .then(() => true)
      .catch(() => false);
    return {
      passed: opened && closed,
      detail: closed ? "站内 PDF 预览弹窗打开与关闭正常" : "站内 PDF 预览弹窗按 Escape 后未能关闭",
    };
  });
}

async function auditLegacyRouteRedirect(page, baseUrl, roleSpec, timeoutMs, settleMs) {
  const probes = [];
  const normalizedBase = String(baseUrl || "").replace(/\/+$/, "");
  for (const rule of LEGACY_ROUTE_REDIRECTS.filter((r) => r.role === roleSpec.role)) {
    const probe = await runProbeWithErrorCapture(
      page,
      roleSpec,
      `legacy-redirect-${rule.role}-${rule.fromTab}`,
      `历史别名重定向 (${rule.role}/${rule.fromTab} -> ${rule.role}/${rule.expectedTab})`,
      async () => {
        const legacyUrl = `${normalizedBase}/#/${rule.role}/${rule.fromTab}`;
        await page.goto(legacyUrl, { waitUntil: "domcontentloaded", timeout: timeoutMs });
        await waitForSettle(page, Math.min(settleMs, 700));
        const check = await page.evaluate(
          ({ expectedRole, expectedTab, fromTab, workbenchTestId }) => {
            const rawRoute = `${window.location.hash || ""}${window.location.pathname || ""}`;
            const normalizedToExpected =
              rawRoute.includes(`/${expectedRole}/${expectedTab}`) &&
              !rawRoute.includes(`/${expectedRole}/${fromTab}`);
            const wb = document.querySelector(`[data-testid="${workbenchTestId}"]`);
            const wbVisible = Boolean(wb && wb.getBoundingClientRect().height > 0);
            return { rawRoute, normalizedToExpected, wbVisible };
          },
          {
            expectedRole: rule.role,
            expectedTab: rule.expectedTab,
            fromTab: rule.fromTab,
            workbenchTestId: rule.workbenchTestId,
          },
        );
        return {
          passed: check.normalizedToExpected && check.wbVisible,
          detail:
            check.normalizedToExpected && check.wbVisible
              ? `已规范化重定向至 ${check.rawRoute}`
              : `重定向断言失败：route=${check.rawRoute}, wbVisible=${check.wbVisible}`,
        };
      },
    );
    probes.push(probe);
  }
  return probes;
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
  checkContrast,
  failOnContrast,
}) {
  let attempt = 0;
  let lastEntries = [];

  while (attempt <= retries) {
    attempt += 1;
    const context = await browser.newContext({ viewport: DESKTOP_VIEWPORT, locale: "zh-CN" });
    const page = await context.newPage();
    const loginPageErrors = [];
    const loginConsoleErrors = [];
    const loginHttp5xx = [];

    const onPageError = (err) => loginPageErrors.push(err?.stack || err?.message || String(err));
    const onConsole = (msg) => {
      if (msg.type() === "error") loginConsoleErrors.push(msg.text());
    };
    const onResponse = (res) => {
      if (res.status() >= 500) {
        loginHttp5xx.push({ status: res.status(), method: res.request().method(), url: res.url() });
      }
    };

    try {
      page.on("pageerror", onPageError);
      page.on("console", onConsole);
      page.on("response", onResponse);

      await loginRole(page, baseUrl, roleSpec, roleAuth, timeoutMs, settleMs);

      page.off("pageerror", onPageError);
      page.off("console", onConsole);
      page.off("response", onResponse);

      const entries = [];
      let transientOnlyFailure = false;
      for (let i = 0; i < roleSpec.navItems.length; i += 1) {
        const item = roleSpec.navItems[i];
        const result = await inspectSingleEntry({
          page,
          baseUrl,
          roleSpec,
          item,
          isInitialTab: i === 0,
          timeoutMs,
          settleMs,
          screenshotsDir,
          checkContrast,
          failOnContrast,
        });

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

      // 验证全局个人助手 ⌘J / Ctrl+J 唤起、跨页签连续性与关闭
      if (entries.length > 0 && entries[0].runtimePassed) {
        const continuity = await auditGlobalAssistantContinuity(
          page,
          roleSpec,
          timeoutMs,
          settleMs,
        ).catch((err) => ({
          passed: false,
          closedOnNav: false,
          reopened: false,
          closed: false,
          capsuleBefore: "",
          capsuleAfter: "",
          error: err?.message || String(err),
        }));
        entries[0].globalAssistantAudit = continuity;
        if (!continuity.passed) {
          entries[0].navigationError =
            entries[0].navigationError ||
            `Global Personal Assistant continuity check failed on ${roleSpec.role}: ${JSON.stringify(continuity)}`;
          entries[0].runtimePassed = false;
          entries[0].passed = false;
        }

        // 验证 prefers-reduced-motion: reduce 减弱动效护栏
        const reducedMotionAudit = await auditReducedMotionCompliance(
          page,
          roleSpec,
          timeoutMs,
        ).catch((err) => ({
          passed: false,
          mediaMatches: false,
          scrollBehavior: "unknown",
          assistantClosedAccessible: false,
          transitionCollapsed: false,
          noHorizontalOverflow: false,
          error: err?.message || String(err),
        }));
        entries[0].reducedMotionAudit = reducedMotionAudit;
        if (!reducedMotionAudit.passed) {
          entries[0].navigationError =
            entries[0].navigationError ||
            `Reduced-motion compliance check failed on ${roleSpec.role}: ${JSON.stringify(reducedMotionAudit)}`;
          entries[0].runtimePassed = false;
          entries[0].passed = false;
        }

        // 扩展能力与历史路由重定向抽检（仅在主入口全部健康且非纯对比度审计时执行，控制增量 < 60s）
        const roleCapabilityProbes = [];
        roleCapabilityProbes.push(await auditCommandPaletteForRole(page, roleSpec, timeoutMs));
        if (roleSpec.role === "teacher") {
          roleCapabilityProbes.push(
            await auditRepresentativeSubjectTools(page, roleSpec, timeoutMs, settleMs),
          );
          roleCapabilityProbes.push(
            ...(await auditRepresentativeSubviews(page, baseUrl, roleSpec, timeoutMs, settleMs)),
          );
        } else if (roleSpec.role === "student") {
          roleCapabilityProbes.push(
            await auditInAppPdfPreview(page, roleSpec, timeoutMs, settleMs),
          );
          roleCapabilityProbes.push(
            ...(await auditRepresentativeSubviews(page, baseUrl, roleSpec, timeoutMs, settleMs)),
          );
        } else if (roleSpec.role === "parent") {
          roleCapabilityProbes.push(
            ...(await auditLegacyRouteRedirect(page, baseUrl, roleSpec, timeoutMs, settleMs)),
          );
          roleCapabilityProbes.push(
            ...(await auditRepresentativeSubviews(page, baseUrl, roleSpec, timeoutMs, settleMs)),
          );
        }

        entries[0].capabilityProbes = roleCapabilityProbes;
        const failedProbes = roleCapabilityProbes.filter((p) => !p.skipped && !p.passed);
        if (failedProbes.length > 0) {
          entries[0].navigationError =
            entries[0].navigationError ||
            `Capability probes failed on ${roleSpec.role}: ${failedProbes.map((p) => `${p.id}(${p.detail})`).join("; ")}`;
          entries[0].runtimePassed = false;
          entries[0].passed = false;
        }
      }

      lastEntries = entries;
      await context.close();
      if (!transientOnlyFailure || attempt > retries) {
        return entries;
      }
      console.warn(
        `[smoke] Transient network error on role=${roleSpec.role} (attempt ${attempt}/${retries + 1}); retrying...`,
      );
    } catch (err) {
      await context.close().catch(() => {});
      if (isTransientNetworkError(err) && attempt <= retries) {
        console.warn(
          `[smoke] Transient login error on role=${roleSpec.role} (attempt ${attempt}/${retries + 1}): ${err?.message || err}`,
        );
        continue;
      }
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
        "  --dry-run              Print resolved configuration & 17 target entries without launching Chromium",
        "  --availability-only    Run runtime zero-error availability gate only (default)",
        "  --contrast-audit       Run WCAG 2.1 AA contrast audit and fail on contrast violations",
        "  --mode=<mode>          Explicit gate mode: availability | contrast | all",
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
    const totalEntries = TRI_ROLE_ENTRIES.reduce((acc, r) => acc + r.navItems.length, 0);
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
          totalEntries,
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
    const totalEntriesCount = TRI_ROLE_ENTRIES.reduce((acc, r) => acc + r.navItems.length, 0);
    if (env.GITHUB_STEP_SUMMARY) {
      appendFileSync(
        env.GITHUB_STEP_SUMMARY,
        `## ❌ TriEduOS 三端 ${totalEntriesCount} 入口冒烟未执行：凭据配置校验失败\n\n- **目标地址**：\`${baseUrl}\`\n\n\`\`\`text\n${authPlan.errorMessage}\n\`\`\`\n`,
        "utf8",
      );
    }
    return { exitCode: 1, report: null };
  }

  const startedAt = new Date();
  const launchOptions = resolveChromiumLaunchOptions(env);
  const totalEntriesCount = TRI_ROLE_ENTRIES.reduce((acc, r) => acc + r.navItems.length, 0);
  console.log(
    `[smoke] Starting TriEduOS ${totalEntriesCount}-entry Looseleaf smoke against ${baseUrl} (mode=${gateMode.mode}, checkContrast=${checkContrast}, failOnContrast=${failOnContrast})`,
  );

  const browser = await chromium.launch(launchOptions);
  const allEntries = [];
  const authContrastChecks = [];

  try {
    if (checkContrast) {
      const { results: authResults, screenshotPath: authScreenshotPath } =
        await inspectAuthContrast({ browser, baseUrl, timeoutMs, settleMs, screenshotsDir });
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
        contrastViolations: authResults.flatMap((c) => c.violations),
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
        console.log(`  [${icon}] ${entry.role}/${entry.tabId} (${entry.label}) - ${entry.durationMs}ms`);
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

  const capabilityProbes = allEntries.flatMap((e) =>
    Array.isArray(e.capabilityProbes) ? e.capabilityProbes : [],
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
      capabilityProbesTotal: capabilityProbes.length,
      capabilityProbesPassed: capabilityProbes.filter((p) => p.passed).length,
      capabilityProbesFailed: capabilityProbes.filter((p) => !p.skipped && !p.passed).length,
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
    capabilityProbes,
  };

  const exitCode = computeSmokeExitCode(report.summary, gateMode);
  mkdirSync(dirname(reportPath), { recursive: true });
  writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");

  console.log(
    `[smoke] Completed (mode=${gateMode.mode}): runtime=${runtimePassed}/${runtimeTotal} (${runtimePassRate}%) -> ${reportPath}`,
  );

  if (env.GITHUB_STEP_SUMMARY) {
    appendFileSync(env.GITHUB_STEP_SUMMARY, `${buildMarkdownSummary(report)}\n`, "utf8");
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
