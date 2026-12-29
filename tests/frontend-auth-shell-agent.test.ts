import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { AgentRunItem, AgentRunStatus } from "@shared/types";
import {
  buildRunTerminalNotificationKey,
  detectNewlyTerminalRuns,
  isAssistantNotifiableTerminalStatus,
} from "../src/client/features/agent/GlobalAssistantContext";
import {
  buildRoundsFromAgentRuns,
  buildSafeMarkdownFilename,
  buildSessionMarkdown,
  sanitizeExportText,
} from "../src/client/lib/agent-markdown-export";

const ROOT = resolve(process.cwd());
const FEATURES_DIR = resolve(ROOT, "src/client/features");

function readFeature(relPath: string): string {
  return readFileSync(resolve(FEATURES_DIR, relPath), "utf8");
}

function readFeatureDir(relDir: string): string {
  const dirPath = resolve(FEATURES_DIR, relDir);
  return readdirSync(dirPath)
    .filter((name) => name.endsWith(".ts") || name.endsWith(".tsx"))
    .sort()
    .map((name) => readFileSync(resolve(dirPath, name), "utf8"))
    .join("\n");
}

describe("新版认证页（AuthScreen）、全局外壳（AppShell）与嵌入式 Agent 体系", () => {
  it("AuthScreen 覆盖登录、注册、演示账号与 30 秒只读沙盒的全部语义 data-testid", () => {
    const src = readFeatureDir("auth");

    const requiredTestIds = [
      'data-testid="auth-screen"',
      'data-testid="auth-theme-toggle"',
      'data-testid="auth-login-identifier-input"',
      'data-testid="auth-login-password-input"',
      'data-testid="auth-login-submit"',
      'data-testid="auth-demo-folder"',
      'data-testid="auth-demo-accounts-toggle"',
      'data-testid="auth-demo-teacher"',
      'data-testid="auth-demo-student"',
      'data-testid="auth-demo-parent"',
      'data-testid="auth-sandbox-teacher"',
      'data-testid="auth-sandbox-student"',
      'data-testid="auth-sandbox-parent"',
    ];
    for (const id of requiredTestIds) {
      expect(src, `AuthScreen 缺少语义标识: ${id}`).toContain(id);
    }

    expect(src).toContain("loginAccount");
    expect(src).toContain("registerAccount");
    expect(src).toContain("loginDemoAccount");
    expect(src).toContain("startSandboxTour");
    expect(src).toContain("只读体验模式");
    expect(src).toContain("PeelCorner");
    expect(src).toContain("Notebook");
  });

  it("AppShell 提供侧边活页导航、统一偏好设置中心（密度与双主题切换）、按角色隔离顶栏、⌘K 快捷命令与全局个人 AI 设置", () => {
    const src = readFeature("shell/AppShell.tsx");
    const prefsSrc = readFeature("shell/UnifiedPreferencesDrawer.tsx");

    const requiredTestIds = [
      'data-testid="app-shell-sidebar"',
      'data-testid="app-shell-desktop-nav"',
      "data-testid={`nav-item-${role}-${item.id}`}",
      'data-testid="app-shell-account-menu"',
      'data-testid="app-shell-open-preferences"',
      'data-testid="app-shell-header"',
      'data-testid="app-shell-assistant-trigger"',
      'data-testid="app-shell-command-trigger"',
      'data-testid="app-shell-main"',
    ];
    for (const id of requiredTestIds) {
      expect(src, `AppShell 缺少语义标识: ${id}`).toContain(id);
    }

    // 主题切换与排版密度统一收口至 UnifiedPreferencesDrawer，⌘K 保持命令对称
    const paletteSrc = readFeature("shell/ShellCommandPalette.tsx");
    expect(prefsSrc).not.toContain('data-testid="app-shell-theme-toggle"');
    expect(prefsSrc).toContain('data-testid="preferences-theme-light"');
    expect(prefsSrc).toContain('data-testid="preferences-theme-dark"');
    expect(prefsSrc).toContain('value: "calm"');
    expect(prefsSrc).toContain('value: "default"');
    expect(prefsSrc).toContain('value: "compact"');
    expect(prefsSrc).toContain("PersonalAISettingsPanel");
    expect(src).toContain("UnifiedPreferencesDrawer");
    expect(src).toContain("ShellCommandPalette");
    expect(paletteSrc).toContain("CommandDialog");
    expect(src).toContain("GlobalAssistantProvider");
    expect(src).toContain("GlobalPersonalAssistant");
    expect(src).toContain("⌘J");
    expect(src).toContain('openPreferencesCenter("ai")');
    expect(src).toContain("OPEN_AI_SETTINGS_EVENT");
    expect(src).toContain("只读体验模式");
    // Wave 56B：下线空转功能开关抽屉与侧栏重复书桌偏好组
    expect(src).not.toContain('data-testid="app-shell-flags-trigger"');
    expect(src).not.toContain("useFeatureFlags");
    expect(src).not.toContain("backdrop-blur");
  });

  it("PersonalAISettingsDialog 支持多模型 BYOK 配置、按账号隔离保存与沙盒写操作拦截", () => {
    const src = readFeature("shell/PersonalAISettingsDialog.tsx");
    expect(src).toContain("loadClientAISettings");
    expect(src).toContain("saveClientAISettings");
    expect(src).toContain("fetchMyAIQuota");
    expect(src).toContain("testAIConnection");
    expect(src).toContain("useIsSandbox");
    expect(src).toContain("openai");
    expect(src).toContain("gemini");
    expect(src).toContain("anthropic");
    expect(src).toContain("custom");
  });

  it("GlobalPersonalAssistant、AgentGenUICards、AgentHitlActionCard 与 AgentExecutionTrace 协同完整", () => {
    const assistantSrc = readFeature("agent/GlobalPersonalAssistant.tsx");
    const cardsSrc = readFeature("agent/AgentGenUICards.tsx");
    const hitlSrc = readFeature("agent/AgentHitlActionCard.tsx");
    const traceSrc = readFeature("agent/AgentExecutionTrace.tsx");

    expect(assistantSrc).toContain('data-testid="global-personal-assistant"');
    expect(assistantSrc).toContain('data-testid="global-assistant-context-capsule"');
    expect(assistantSrc).not.toContain('data-inline-contextual-ai="true"');
    expect(assistantSrc).toContain("SANDBOX_READ_ONLY");
    expect(assistantSrc).toContain("createAgentRunApi");
    expect(assistantSrc).toContain("streamAgentRunEventsApi");
    expect(assistantSrc).toContain("streamContextualAIChat");
    expect(assistantSrc).toContain("AgentExecutionTrace");
    expect(assistantSrc).toContain("AgentGenUICards");
    expect(assistantSrc).toContain("AgentHitlActionCard");
    expect(assistantSrc).toContain("PromptInput");

    expect(cardsSrc).toContain('data-agent-genui-cards="true"');
    expect(cardsSrc).toContain("StickyNote");
    expect(cardsSrc).toContain("IndexCard");

    expect(hitlSrc).toContain('data-agent-hitl-card="true"');
    expect(hitlSrc).toContain("confirmAgentActionApi");
    expect(hitlSrc).toContain("cancelAgentActionApi");
    expect(hitlSrc).toContain("只读体验模式");
    expect(hitlSrc).toContain("AlertDialog");

    expect(traceSrc).toContain('data-agent-execution-trace="true"');
    expect(traceSrc).toContain("Progress");
    expect(traceSrc).toContain("Collapsible");
  });

  it("AI 助教四大核心组件具备完整无障碍 ARIA 实时朗读属性（role/aria-live/aria-busy）", () => {
    const assistantSrc = readFeature("agent/GlobalPersonalAssistant.tsx");
    const traceSrc = readFeature("agent/AgentExecutionTrace.tsx");
    const cardsSrc = readFeature("agent/AgentGenUICards.tsx");
    const hitlSrc = readFeature("agent/AgentHitlActionCard.tsx");

    expect(assistantSrc).toContain('role="log"');
    expect(assistantSrc).toContain('aria-live="polite"');
    expect(assistantSrc).toContain('aria-relevant="additions text"');
    expect(assistantSrc).toContain('aria-busy={status === "streaming"}');
    expect(assistantSrc).toContain('aria-live="polite" data-agent-hitl-list="true"');
    expect(assistantSrc).toContain('role="alert"');

    expect(traceSrc).toContain('role="status"');
    expect(traceSrc).toContain('aria-live="polite"');
    expect(traceSrc).toContain("aria-busy={isRunning}");

    expect(cardsSrc).toContain('aria-live="polite"');

    expect(hitlSrc).toContain('role="region"');
    expect(hitlSrc).toContain('aria-live="polite"');
    expect(hitlSrc).toContain("aria-busy={busy}");
  });

  it("GlobalAssistantContext 与 GlobalPersonalAssistant 支持后台轻量同步、非阻塞完成提醒、历史导出与编辑重发且遵守 Looseleaf 规范", () => {
    const contextSrc = readFeature("agent/GlobalAssistantContext.tsx");
    const assistantSrc = readFeature("agent/GlobalPersonalAssistant.tsx");

    // 后台状态同步、可见性暂停、作用域隔离与角标状态
    expect(contextSrc).toContain("runningCount");
    expect(contextSrc).toContain("pendingActionCount");
    expect(contextSrc).toContain("unreadCompletionCount");
    expect(contextSrc).toContain("visibilitychange");
    expect(contextSrc).toContain("document.hidden");
    expect(contextSrc).toContain("buildAgentScopeKey");
    expect(contextSrc).toContain("listAgentRunsApi");
    expect(contextSrc).toContain("listAgentPendingActionsApi");
    expect(contextSrc).toContain("toast.success");
    expect(contextSrc).toContain("toast.warning");
    expect(contextSrc).toContain("toast.error");
    expect(contextSrc).toContain("openWithFocusTarget");

    // 头部与历史会话 Markdown 导出 + 单条编辑重发
    expect(assistantSrc).toContain('data-testid="global-assistant-export-md"');
    expect(assistantSrc).toContain('data-testid="global-assistant-history-toggle"');
    expect(assistantSrc).toContain('data-testid="global-assistant-history-export-md"');
    expect(assistantSrc).toContain('data-testid="assistant-edit-resend-btn"');
    expect(assistantSrc).toContain("编辑并重发");
    expect(assistantSrc).toContain("pausedRunIdOnCloseRef");
    expect(assistantSrc).toContain("loadSessionById");

    // 严禁 Looseleaf 禁止样式
    for (const src of [contextSrc, assistantSrc]) {
      expect(src).not.toContain("fixed inset-0");
      expect(src).not.toContain("backdrop-blur");
      expect(src).not.toContain("transition-all");
      expect(src).not.toMatch(/\bslate-\d+/);
    }
  });

  it("detectNewlyTerminalRuns 仅对从活跃态跃迁至终态且未提醒过的运行触发一次提醒", () => {
    expect(isAssistantNotifiableTerminalStatus("completed")).toBe(true);
    expect(isAssistantNotifiableTerminalStatus("awaiting_confirmation")).toBe(true);
    expect(isAssistantNotifiableTerminalStatus("failed")).toBe(true);
    expect(isAssistantNotifiableTerminalStatus("timed_out")).toBe(true);
    expect(isAssistantNotifiableTerminalStatus("running")).toBe(false);
    expect(isAssistantNotifiableTerminalStatus("cancelled")).toBe(false);

    const makeRun = (id: string, status: AgentRunStatus): AgentRunItem => ({
      id,
      sessionId: "agses_1",
      schoolId: "sch_1",
      userId: "u_1",
      role: "teacher",
      studentId: null,
      status,
      provider: "mock",
      model: "mock",
      locale: "zh-CN",
      inputMessage: "帮我分析本班期中成绩",
      finalOutput: "已完成分析",
      resultCards: [],
      errorCode: null,
      errorMessage: null,
      lastSeq: 5,
      heartbeatAt: "2026-12-27T00:00:00Z",
      timeoutAt: "2026-12-27T00:05:00Z",
      startedAt: "2026-12-27T00:00:00Z",
      completedAt: "2026-12-27T00:01:00Z",
      createdAt: "2026-12-27T00:00:00Z",
      updatedAt: "2026-12-27T00:01:00Z",
    });

    const prevMap = new Map<string, AgentRunStatus>([
      ["run_done", "running"],
      ["run_already_done", "completed"],
      ["run_hitl", "queued"],
    ]);
    const trackedActive = new Set<string>(["run_tracked_fail"]);
    const notified = new Set<string>([buildRunTerminalNotificationKey("run_already_notified", "completed")]);

    const runs: AgentRunItem[] = [
      makeRun("run_done", "completed"),
      makeRun("run_already_done", "completed"),
      makeRun("run_hitl", "awaiting_confirmation"),
      makeRun("run_tracked_fail", "failed"),
      makeRun("run_already_notified", "completed"),
      makeRun("run_still_running", "running"),
    ];

    const triggered = detectNewlyTerminalRuns(runs, prevMap, trackedActive, notified);
    expect(triggered.map((r) => r.id)).toEqual(["run_done", "run_hitl", "run_tracked_fail"]);
  });

  it("agent-markdown-export 按时间顺序导出会话、结构化卡片与引用来源并自动脱敏敏感令牌", () => {
    const redacted = sanitizeExportText(
      "使用 sk-proj-abc1234567890xyz 与 Bearer eyJhbGciOiJIUzI1NiJ9.abcdef12345 以及 apiKey=secret_999",
    );
    expect(redacted).not.toContain("sk-proj-abc1234567890xyz");
    expect(redacted).not.toContain("eyJhbGciOiJIUzI1NiJ9");
    expect(redacted).not.toContain("secret_999");
    expect(redacted).toContain("[REDACTED_KEY]");
    expect(redacted).toContain("Bearer [REDACTED_TOKEN]");

    const rounds = buildRoundsFromAgentRuns([
      {
        id: "run_2",
        sessionId: "agses_1",
        schoolId: "sch_1",
        userId: "t_1",
        role: "teacher",
        studentId: null,
        status: "completed",
        provider: "mock",
        model: "mock",
        locale: "zh-CN",
        inputMessage: "第二轮追问：生成讲评建议",
        finalOutput: "建议先讲第 12 题。",
        resultCards: [],
        createdAt: "2026-12-27T10:05:00Z",
        updatedAt: "2026-12-27T10:05:10Z",
        startedAt: "2026-12-27T10:05:00Z",
        completedAt: "2026-12-27T10:05:10Z",
        heartbeatAt: "2026-12-27T10:05:10Z",
        timeoutAt: "2026-12-27T10:10:00Z",
        errorCode: null,
        errorMessage: null,
        lastSeq: 2,
      },
      {
        id: "run_1",
        sessionId: "agses_1",
        schoolId: "sch_1",
        userId: "t_1",
        role: "teacher",
        studentId: null,
        status: "completed",
        provider: "mock",
        model: "mock",
        locale: "zh-CN",
        inputMessage: "第一轮提问：分析高一1班作业情况",
        finalOutput: "已汇总作业情况，token=super_secret_val 不应泄漏。",
        resultCards: [
          {
            cardId: "card_1",
            title: "班级作业统计",
            summary: "已提交 28/30 人",
            metrics: [{ label: "提交率", value: "93%", unit: "" }],
            items: [{ title: "函数单调性薄弱", badge: "高频错题" }],
          },
        ],
        citations: [
          {
            citationId: "cit_1",
            entityType: "assignment",
            entityId: "asg_1",
            label: "高一数学第3周作业",
            sublabel: "高一1班",
          },
        ],
        createdAt: "2026-12-27T10:00:00Z",
        updatedAt: "2026-12-27T10:00:10Z",
        startedAt: "2026-12-27T10:00:00Z",
        completedAt: "2026-12-27T10:00:10Z",
        heartbeatAt: "2026-12-27T10:00:10Z",
        timeoutAt: "2026-12-27T10:05:00Z",
        errorCode: null,
        errorMessage: null,
        lastSeq: 1,
      },
    ]);

    const md = buildSessionMarkdown({
      title: "期中作业分析 / 高一1班",
      role: "teacher",
      sectionLabel: "作业与批改",
      classNameLabel: "高一1班",
      exportedAt: new Date("2026-12-27T10:10:00Z"),
      rounds,
    });

    expect(md).toContain("# 期中作业分析 / 高一1班");
    expect(md).toContain("教师视角");
    expect(md).toContain("班级作业统计");
    expect(md).toContain("高一数学第3周作业");
    expect(md).not.toContain("super_secret_val");
    // 确认按时间正序排列（第一轮在第二轮之前）
    expect(md.indexOf("第一轮提问")).toBeLessThan(md.indexOf("第二轮追问"));

    const filename = buildSafeMarkdownFilename("期中/作业:分析?*测试", new Date("2026-12-27T10:10:00Z"));
    expect(filename.endsWith(".md")).toBe(true);
    expect(filename).not.toMatch(/[\\/:*?"<>|]/);
  });
});
