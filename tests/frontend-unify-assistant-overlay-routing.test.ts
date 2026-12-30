import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(process.cwd());

function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

describe("助手覆盖层关闭联动、AI 自动化中心统一路由与重复容器清理回归测试", () => {
  it("1. AppShell 在打开偏好设置、帮助中心、自动化中心、全局事件与切页时统一收起助手覆盖层并互斥二级视图", () => {
    const appShellSrc = readClient("features/shell/AppShell.tsx");

    expect(appShellSrc).toContain("setOpen: setAssistantOpen");

    // openHelpFeedback
    const helpFn = appShellSrc.match(/const openHelpFeedback = useCallback\([\s\S]*?\n {2}\);/)?.[0] ?? "";
    expect(helpFn).toContain("setAssistantOpen(false)");
    expect(helpFn).toContain("setPreferencesOpen(false)");
    expect(helpFn).toContain("setAutomationHubOpen(false)");

    // openPreferencesCenter
    const prefsFn = appShellSrc.match(/const openPreferencesCenter = useCallback\([\s\S]*?\n {2}\);/)?.[0] ?? "";
    expect(prefsFn).toContain("setAssistantOpen(false)");
    expect(prefsFn).toContain("setHelpOpen(false)");
    expect(prefsFn).toContain("setAutomationHubOpen(false)");

    // openAutomationHub
    const hubFn = appShellSrc.match(/const openAutomationHub = useCallback\([\s\S]*?\n {2}\);/)?.[0] ?? "";
    expect(hubFn).toContain("setAssistantOpen(false)");
    expect(hubFn).toContain("setPreferencesOpen(false)");
    expect(hubFn).toContain("setHelpOpen(false)");
    expect(hubFn).toContain("setAutomationHubHasOpened(true)");

    // handleSelectNavTab
    const navFn = appShellSrc.match(/const handleSelectNavTab = useCallback\([\s\S]*?\n {2}\);/)?.[0] ?? "";
    expect(navFn).toContain("setAssistantOpen(false)");
    expect(navFn).toContain("setAutomationHubOpen(false)");
    expect(navFn).toContain("setHelpOpen(false)");
    expect(navFn).toContain("setPreferencesOpen(false)");

    // 不再在 main 中用 automationHubOpen 替换 children，统一交由 WorkspacePageView Portal 挂载
    expect(appShellSrc).toContain('<div className={hasActiveSubView ? "hidden" : "contents"}>{children}</div>');
    expect(appShellSrc).toContain("automationHubHasOpened || automationHubOpen");
  });

  it("2. AIAutomationHubWorkspace 接入 WorkspacePageView 标准二级路由体系并同步 subview/subtab", () => {
    const hubSrc = readClient("features/shell/AIAutomationHubWorkspace.tsx");

    expect(hubSrc).toContain('import { WorkspacePageView } from "./WorkspaceRouteContext"');
    expect(hubSrc).toContain("<WorkspacePageView");
    expect(hubSrc).toContain('subviewId="ai-automation-hub"');
    expect(hubSrc).toContain("subtab={resolvedSubtab}");
    expect(hubSrc).toContain('data-testid="ai-automation-hub-workspace"');
    expect(hubSrc).toContain('data-layout-mode="workspace"');
    expect(hubSrc).not.toContain("同步至侧栏");
  });

  it("3. GlobalPersonalAssistant 内部跳转前先调用 onClose()，且不再挂载重复的 LazyFamilyAIPackDialog", () => {
    const assistantSrc = readClient("features/agent/GlobalPersonalAssistant.tsx");

    const byokFn = assistantSrc.match(/const openByokRecovery = useCallback\([\s\S]*?\n {2}\);/)?.[0] ?? "";
    expect(byokFn).toMatch(/onClose\(\);[\s\S]*openAISettingsModal\("personal"\)/);

    const hubFn = assistantSrc.match(/const openAutomationHubCenter = useCallback\([\s\S]*?\n {2}\);/)?.[0] ?? "";
    expect(hubFn).toMatch(/onClose\(\);[\s\S]*openAIAutomationHub\(/);

    const instFn = assistantSrc.match(/const openInstructionsManager = useCallback\([\s\S]*?\n {2}\);/)?.[0] ?? "";
    expect(instFn).toMatch(/onClose\(\);[\s\S]*openAISettingsModal\("personal"\)/);

    const familyFn = assistantSrc.match(/const handleOpenFamilyPackDialog = useCallback\([\s\S]*?\n {2}\);/)?.[0] ?? "";
    expect(familyFn).toMatch(/onClose\(\);[\s\S]*requestOpenFamilyAIPackDialog\(/);

    expect(assistantSrc).not.toContain("LazyFamilyAIPackDialog");
    expect(assistantSrc).not.toContain("familyPackDialogOpen");
  });

  it("4. StudentWorkbench 将 student-open-workflows 路由至 openAIAutomationHub 并清除重复 StudentWorkflowsSheet 容器", () => {
    const studentSrc = readClient("features/workspaces/StudentWorkbench.tsx");
    const sheetSrc = readClient("features/student/StudentWorkflowsSheet.tsx");

    expect(studentSrc).not.toContain("StudentWorkflowsSheet");
    expect(studentSrc).not.toContain("workflowsSheetOpen");
    expect(studentSrc).toContain('openAIAutomationHub({ section: "student-rhythm", isExamLocked: examLocked })');
    // 保留 StudentWorkflowsContent 供 AIAutomationHubWorkspace 复用
    expect(sheetSrc).toContain("export function StudentWorkflowsContent");
  });

  it("5. 全站目标文件消除将全局个人助手或苏格拉底导学称为右侧栏/侧栏的过时文案", () => {
    const filesToCheck = [
      "features/shell/ShellCommandPalette.tsx",
      "App.tsx",
      "features/shell/UnifiedPreferencesDrawer.tsx",
      "features/workspaces/StudentWorkbench.tsx",
      "features/shell/AIAutomationHubWorkspace.tsx",
      "features/student/StudentAssignmentsView.tsx",
      "lib/prompt-registry.ts",
      "features/shell/help-content.ts",
      "features/shell/PersonalAISettingsDialog.tsx",
      "features/auth/AuthScreen.tsx",
    ];

    const outdatedPattern =
      /右侧全局个人助手|右侧全局 AI 助手|右侧全局助手|右侧 AI 导学助手|右侧「苏格拉底|右侧苏格拉底|同步至侧栏|展开右侧助手|活页右侧展开/;

    for (const file of filesToCheck) {
      const content = readClient(file);
      expect(content, `${file} 仍包含过时的右侧栏/侧栏文案`).not.toMatch(outdatedPattern);
    }
  });
});
