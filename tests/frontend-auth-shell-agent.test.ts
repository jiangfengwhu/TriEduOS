import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(process.cwd());
const FEATURES_DIR = resolve(ROOT, "src/client/features");

function readFeature(relPath: string): string {
  return readFileSync(resolve(FEATURES_DIR, relPath), "utf8");
}

describe("新版认证页（AuthScreen）、全局外壳（AppShell）与嵌入式 Agent 体系", () => {
  it("AuthScreen 覆盖登录、注册、演示账号与 30 秒只读沙盒的全部语义 data-testid", () => {
    const src = readFeature("auth/AuthScreen.tsx");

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
    expect(src).toContain("SANDBOX_READ_ONLY");
    expect(src).toContain("PeelCorner");
    expect(src).toContain("Notebook");
  });

  it("AppShell 提供侧边活页导航、账号菜单密度与双主题切换、按角色隔离顶栏、⌘K 快捷命令与全局个人 AI 设置", () => {
    const src = readFeature("shell/AppShell.tsx");

    const requiredTestIds = [
      'data-testid="app-shell-sidebar"',
      'data-testid="app-shell-desktop-nav"',
      "data-testid={`nav-item-${role}-${item.id}`}",
      'data-testid="app-shell-account-menu"',
      'data-testid="app-shell-header"',
      'data-testid="app-shell-assistant-trigger"',
      'data-testid="app-shell-command-trigger"',
      'data-testid="app-shell-theme-toggle"',
      'data-testid="app-shell-main"',
    ];
    for (const id of requiredTestIds) {
      expect(src, `AppShell 缺少语义标识: ${id}`).toContain(id);
    }

    // 排版密度、快捷键（⌘K / ⌘J）、只读沙盒横幅、全局个人助手、全局个人 AI 弹窗与事件监听
    const paletteSrc = readFeature("shell/ShellCommandPalette.tsx");
    expect(src).toContain('value: "calm"');
    expect(src).toContain('value: "default"');
    expect(src).toContain('value: "compact"');
    expect(src).toContain("ShellCommandPalette");
    expect(paletteSrc).toContain("CommandDialog");
    expect(src).toContain("GlobalAssistantProvider");
    expect(src).toContain("GlobalPersonalAssistant");
    expect(src).toContain("⌘J");
    expect(src).toContain("PersonalAISettingsDialog");
    expect(src).toContain("OPEN_AI_SETTINGS_EVENT");
    expect(src).toContain("SANDBOX_READ_ONLY");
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
    expect(hitlSrc).toContain("SANDBOX_READ_ONLY");
    expect(hitlSrc).toContain("AlertDialog");

    expect(traceSrc).toContain('data-agent-execution-trace="true"');
    expect(traceSrc).toContain("Progress");
    expect(traceSrc).toContain("Collapsible");
  });
});
