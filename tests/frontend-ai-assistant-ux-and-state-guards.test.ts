import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { AgentWorkflowItem } from "../src/shared/types";
import { ApiError } from "../src/client/lib/api";
import { classifyAIError } from "../src/client/lib/ai-error-presenter";
import { classifyLessonAIError } from "../src/client/lib/lesson-plan-ai";
import {
  clearMemoryAISettings,
  createDefaultAISettings,
  loadClientAISettings,
  saveClientAISettings,
} from "../src/client/lib/ai-settings";
import { matchTeacherWorkflowForScope } from "../src/client/features/teacher/TeacherAgentWorkflowsPanel";
import { GlobalPersonalAssistant } from "../src/client/features/agent/GlobalPersonalAssistant";
import { SandboxProvider } from "../src/client/context/SandboxContext";
import { ThemeProvider } from "../src/client/theme/context";

function readClient(relPath: string): string {
  return readFileSync(resolve(process.cwd(), "src/client", relPath), "utf8");
}

function makeMockStorage(store: Map<string, string>): Storage {
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

function withMockBrowserStorage(
  fn: (stores: { session: Map<string, string>; local: Map<string, string> }) => void,
): void {
  const session = new Map<string, string>();
  const local = new Map<string, string>();
  const originalWindow = globalThis.window;
  Object.defineProperty(globalThis, "window", {
    value: {
      sessionStorage: makeMockStorage(session),
      localStorage: makeMockStorage(local),
    },
    configurable: true,
    writable: true,
  });
  try {
    clearMemoryAISettings();
    fn({ session, local });
  } finally {
    clearMemoryAISettings();
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      Object.defineProperty(globalThis, "window", {
        value: originalWindow,
        configurable: true,
        writable: true,
      });
    }
  }
}

function makeWorkflow(overrides: Partial<AgentWorkflowItem>): AgentWorkflowItem {
  return {
    id: "wf-1",
    schoolId: "school-1",
    userId: "teacher-1",
    role: "teacher",
    studentId: null,
    classId: null,
    name: "每日未交作业汇总",
    templateType: "teacher_daily_missing_homework",
    cronExpr: "0 17 * * 1-5",
    timezone: "Asia/Shanghai",
    customPrompt: "",
    enabled: true,
    nextRunAt: null,
    lastRunAt: null,
    lastRunStatus: null,
    lastRunId: null,
    lastSessionId: null,
    lastErrorMessage: null,
    createdAt: "2026-12-27T00:00:00Z",
    updatedAt: "2026-12-27T00:00:00Z",
    ...overrides,
  };
}

describe("AI 助手体验与状态护栏回归测试", () => {
  describe("1. classifyAIError 角色与场景感知错误分层", () => {
    it("备课场景教师触发额度耗尽时提示保留教案并允许自备 Key", () => {
      const err = new ApiError(429, "今日 AI 调用次数已达上限", "AI_DAILY_QUOTA_EXCEEDED");
      const info = classifyAIError(err, {
        role: "teacher",
        scenario: "lesson_plan",
      });
      expect(info.offerPersonalKey).toBe(true);
      expect(info.isQuotaExceeded).toBe(true);
      expect(info.message).toContain("已有教案内容未受影响");
    });

    it("家校消息场景教师触发额度耗尽时不出现“教案”错位文案，且保留自备 Key 选项", () => {
      const err = new ApiError(429, "今日 AI 调用次数已达上限", "AI_DAILY_QUOTA_EXCEEDED");
      const info = classifyAIError(err, {
        role: "teacher",
        scenario: "parent_message",
      });
      expect(info.offerPersonalKey).toBe(true);
      expect(info.message).toContain("当前消息内容已完整保留");
      expect(info.message).not.toContain("教案");
    });

    it("学生与家长角色在任何错误下均不引导配置个人 API Key，也不出现“教案”", () => {
      const quotaErr = new ApiError(429, "今日 AI 调用次数已达上限", "AI_DAILY_QUOTA_EXCEEDED");
      const studentQuota = classifyAIError(quotaErr, {
        role: "student",
        scenario: "textbook_analysis",
      });
      expect(studentQuota.offerPersonalKey).toBe(false);
      expect(studentQuota.offerFamilyPack).not.toBe(true);
      expect(studentQuota.isQuotaExceeded).toBe(true);
      expect(studentQuota.message).not.toContain("教案");
      expect(studentQuota.message).not.toContain("API Key");
      expect(studentQuota.message).not.toContain("加量包");

      const authErr = new ApiError(401, "Unauthorized", "UNAUTHORIZED");
      const parentAuth = classifyAIError(authErr, {
        role: "parent",
        scenario: "leave_reason",
      });
      expect(parentAuth.offerPersonalKey).toBe(false);
      expect(parentAuth.offerFamilyPack).not.toBe(true);
      expect(parentAuth.message).not.toContain("教案");
      expect(parentAuth.message).not.toContain("API Key");
    });

    it("家长角色触发学校每日额度耗尽时返回家庭 AI 加量包一键入口，鉴权失败与限流时不误导加购", () => {
      const quotaErr = new ApiError(429, "今日 AI 调用次数已达上限", "AI_DAILY_QUOTA_EXCEEDED");
      const parentZh = classifyAIError(quotaErr, {
        role: "parent",
        scenario: "parent_message",
        locale: "zh-CN",
      });
      expect(parentZh.offerPersonalKey).toBe(false);
      expect(parentZh.offerFamilyPack).toBe(true);
      expect(parentZh.isQuotaExceeded).toBe(true);
      expect(parentZh.actionLabel).toBe("购买家庭 AI 加量包");
      expect(parentZh.message).toContain("购买家庭 AI 加量包");
      expect(parentZh.message).toContain("当前消息内容已完整保留");
      expect(parentZh.message).not.toContain("教案");
      expect(parentZh.message).not.toContain("API Key");

      const parentEn = classifyAIError(quotaErr, {
        role: "parent",
        scenario: "leave_reason",
        locale: "en",
      });
      expect(parentEn.offerPersonalKey).toBe(false);
      expect(parentEn.offerFamilyPack).toBe(true);
      expect(parentEn.isQuotaExceeded).toBe(true);
      expect(parentEn.actionLabel).toBe("Buy Family AI Pack");
      expect(parentEn.message).toContain("buy a Family AI Pack");
      expect(parentEn.message).toContain("Your current leave note has been preserved.");

      const forbiddenErr = new ApiError(403, "Forbidden", "FORBIDDEN");
      const parentForbidden = classifyAIError(forbiddenErr, {
        role: "parent",
        scenario: "parent_message",
      });
      expect(parentForbidden.offerPersonalKey).toBe(false);
      expect(parentForbidden.offerFamilyPack).not.toBe(true);
      expect(parentForbidden.isAuthError).toBe(true);

      const rateLimitErr = new ApiError(429, "Too Many Requests", "RATE_LIMITED");
      const parentRateLimited = classifyAIError(rateLimitErr, {
        role: "parent",
        scenario: "parent_message",
      });
      expect(parentRateLimited.offerPersonalKey).toBe(false);
      expect(parentRateLimited.offerFamilyPack).not.toBe(true);
      expect(parentRateLimited.isRateLimited).toBe(true);
    });

    it("管理员在私信场景遇到 403 时提供鉴权指引且不含教案文案", () => {
      const err = new ApiError(403, "Forbidden", "FORBIDDEN");
      const adminAuth = classifyAIError(err, {
        role: "admin",
        scenario: "direct_message",
      });
      expect(adminAuth.offerPersonalKey).toBe(true);
      expect(adminAuth.isAuthError).toBe(true);
      expect(adminAuth.message).toContain("当前消息内容已完整保留");
      expect(adminAuth.message).not.toContain("教案");
    });

    it("classifyLessonAIError 保持向后兼容并委托给 classifyAIError", () => {
      const info = classifyLessonAIError(new Error("429 rate limit exceeded"), "zh-CN");
      expect(info.message).toContain("已有教案内容未受影响");
      expect(info.offerPersonalKey).toBe(false);
    });
  });

  describe("2. loadClientAISettings 严格按 userId 隔离", () => {
    it("未传或空白 userId 时直接返回默认配置，不读取全局无作用域 Key", () => {
      withMockBrowserStorage(({ session }) => {
        const legacySettings = createDefaultAISettings();
        legacySettings.providers.openai.apiKey = "sk-legacy-leak";
        session.set("trieduos_ai_settings_v1", JSON.stringify(legacySettings));

        expect(loadClientAISettings()).toEqual(createDefaultAISettings());
        expect(loadClientAISettings("   ")).toEqual(createDefaultAISettings());
      });
    });

    it("不同 userId 的个人 AI 密钥严格隔离", () => {
      withMockBrowserStorage(() => {
        const teacherASettings = createDefaultAISettings();
        teacherASettings.providers.openai.apiKey = "sk-teacher-a";
        saveClientAISettings(teacherASettings, "teacher-a");

        expect(loadClientAISettings("teacher-a").providers.openai.apiKey).toBe("sk-teacher-a");
        expect(loadClientAISettings("teacher-b").providers.openai.apiKey).toBe("");
        expect(loadClientAISettings("student-1").providers.openai.apiKey).toBe("");
      });
    });
  });

  describe("3. 全局个人助手单层滚动、动态顶栏高度、移动端 Sheet 与管理员配额指引", () => {
    it("AppShell 响应 personal/instructions 路由、同步 --app-shell-header-height 并传递真实 userRole", () => {
      const shellSrc = readClient("features/shell/AppShell.tsx");
      const errorsSrc = readClient("lib/errors.ts");

      expect(shellSrc).toContain('if (tab === "personal" || tab === "instructions")');
      expect(shellSrc).toContain('openPreferencesCenter("ai")');
      expect(shellSrc).toContain("initialSection={preferencesSection}");
      expect(shellSrc).toContain("sectionRequestId={preferencesRequestId}");
      expect(shellSrc).toContain("--app-shell-header-height");
      expect(shellSrc).toContain("ResizeObserver");
      expect(shellSrc).toContain("userRole={user.role}");

      expect(errorsSrc).not.toContain("pendingAISettingsTab");
      expect(errorsSrc).not.toContain("consumePendingAISettingsTab");
    });

    it("GlobalPersonalAssistant 采用单层 MessageScroller、桌面动态偏移、移动端居中 Dialog 与管理员配额分支", () => {
      const src = readClient("features/agent/GlobalPersonalAssistant.tsx");
      expect(src).toContain("MessageScroller");
      expect(src).toContain("AssistantStreamAutoScroll");
      expect(src).toContain("var(--app-shell-header-height,53px)");
      expect(src).not.toContain('from "@/components/ui/sheet"');
      expect(src).toContain('data-layout-mode="workspace"');
      expect(src).toContain("inline-ai-admin-quota-btn");
      expect(src).toContain("showAdminManageCta");

      // SSR 渲染管理员视图验证不报错
      const html = renderToStaticMarkup(
        createElement(ThemeProvider, {
          children: createElement(SandboxProvider, {
            isSandbox: true,
            onUpgradeToAuth: () => {},
            children: createElement(GlobalPersonalAssistant, {
              open: true,
              onClose: () => {},
              role: "teacher",
              userRole: "admin",
              sectionLabel: "校长管理台",
            }),
          }),
        }),
      );
      expect(html).toContain('data-testid="global-personal-assistant"');
    });
  });

  describe("4. 课本伴读结构化骨架、行内辅助状态护栏与考试锁恢复", () => {
    it("TextbookInlineAnalysisCard 禁止渲染原始 JSON 流，提供 Skeleton 进度与停止按钮并使用学生错误分层", () => {
      const src = readClient("features/student/TextbookInlineAnalysisCard.tsx");
      expect(src).not.toContain("rawStream");
      expect(src).not.toContain("openAISettingsModal");
      expect(src).toContain("Skeleton");
      expect(src).toContain('data-testid="textbook-analysis-stop"');
      expect(src).toContain("classifyAIError");
      expect(src).toContain('role: "student"');
      expect(src).toContain('scenario: "textbook_analysis"');
      expect(src).toContain("loadClientAISettings(effectiveUserId)");
    });

    it("InlineTextAssistTrigger 隔离 userId、采用非阻断 toast 配置动作并在手工编辑后自动收起撤销条", () => {
      const src = readClient("features/agent/InlineTextAssistTrigger.tsx");
      expect(src).toContain("loadClientAISettings(effectiveUserId)");
      expect(src).toContain("classifyAIError");
      expect(src).toContain("lastGeneratedValueRef");
      expect(src).toContain("toast.error");
      expect(src).not.toContain('openAISettingsModal("personal");\n        }');
    });

    it("InlineStructuredDraftShell 在考试锁解除、丢弃或点击重新检测时重置 lockedByError", () => {
      const src = readClient("features/agent/InlineStructuredDraftShell.tsx");
      expect(src).toContain("if (prevExamLockedRef.current && !examLocked && lockedByError)");
      expect(src).toContain("setLockedByError(false)");
      expect(src).toContain("recheck-retry");
      expect(src).toContain("重新检测并重试");
    });
  });

  describe("5. 助手轻量侧栏收口与指令/模板内联二次确认护栏", () => {
    it("GlobalPersonalAssistant 收口为轻量对话与聚合状态栏，PersonalAISettingsDialog 直达全宽 AI 自动化与指令中心", () => {
      const assistantSrc = readClient("features/agent/GlobalPersonalAssistant.tsx");
      const dialogSrc = readClient("features/shell/PersonalAISettingsDialog.tsx");
      expect(assistantSrc).not.toContain('data-testid="assistant-subview-bar"');
      expect(assistantSrc).toContain('data-testid="global-assistant-status-summary"');
      expect(assistantSrc).toContain('data-testid="global-assistant-more-menu-trigger"');
      expect(assistantSrc).toContain('data-testid="global-assistant-open-automation-hub"');
      expect(dialogSrc).toContain("ai-dialog-go-assistant-instructions");
      expect(dialogSrc).toContain("ai-dialog-k12-friendly-status");
      expect(dialogSrc).toContain('openAIAutomationHub({ section: "instructions" })');
    });

    it("AIInstructionsAndPromptsTab 具备切换班级未保存内联拦截与模板删除内联确认（零嵌套 AlertDialog）", () => {
      const src = readClient("features/shell/AIInstructionsAndPromptsTab.tsx");
      expect(src).toContain("isClassDirty");
      expect(src).toContain("isPersonalDirty");
      expect(src).toContain("ai-class-switch-dirty-inline");
      expect(src).toContain("ai-delete-template-inline-confirm");
      expect(src).toContain("ai-delete-template-confirm-btn");
      expect(src).not.toContain("AlertDialog");
    });
  });

  describe("6. 教师智能体工作流严格班级作用域匹配与实时历史刷新", () => {
    it("matchTeacherWorkflowForScope 严格按 classId 精确匹配，绝不跨班兜底", () => {
      const workflows: AgentWorkflowItem[] = [
        makeWorkflow({
          id: "wf-a",
          templateType: "teacher_weekly_weakness_brief",
          classId: "class-a",
        }),
        makeWorkflow({
          id: "wf-global",
          templateType: "teacher_weekly_weakness_brief",
          classId: null,
        }),
      ];

      expect(
        matchTeacherWorkflowForScope(workflows, "teacher_weekly_weakness_brief", "class-a")?.id,
      ).toBe("wf-a");
      expect(
        matchTeacherWorkflowForScope(workflows, "teacher_weekly_weakness_brief", "class-b"),
      ).toBeNull();
      expect(
        matchTeacherWorkflowForScope(workflows, "teacher_weekly_weakness_brief", "__all_classes__")
          ?.id,
      ).toBe("wf-global");
      expect(
        matchTeacherWorkflowForScope(
          [
            makeWorkflow({
              id: "wf-a",
              templateType: "teacher_weekly_weakness_brief",
              classId: "class-a",
            }),
          ],
          "teacher_weekly_weakness_brief",
          "__all_classes__",
        ),
      ).toBeNull();
    });

    it("TeacherAgentWorkflowsPanel 每次展开运行历史强制拉取最新记录并提供手动刷新按钮", () => {
      const src = readClient("features/teacher/TeacherAgentWorkflowsPanel.tsx");
      expect(src).toContain("matchTeacherWorkflowForScope");
      expect(src).toContain("teacher-workflow-history-refreshing-");
      expect(src).toContain("刷新记录");
    });
  });
});
