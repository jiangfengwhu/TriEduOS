import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/core", () => ({
  useIsSandbox: () => false,
}));

vi.mock("@/components/ui/sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  },
}));

vi.mock("@/api", () => ({
  listRecycleBin: vi.fn(async () => ({ items: [], counts: { all: 0, assignment: 0, lesson_plan: 0, announcement: 0, textbook_document: 0 }, retentionDays: 30 })),
  restoreRecycleBinItem: vi.fn(),
  permanentDeleteRecycleBinItem: vi.fn(),
  purgeExpiredRecycleBin: vi.fn(),
}));

import {
  createLatestAsyncRequestGuard,
  getAsyncErrorMessage,
} from "../src/client/lib/use-latest-async-request";
import {
  VALID_WORKSPACE_REFRESH_DOMAINS,
} from "../src/client/lib/agent-store";
import {
  WorkbenchAsyncState,
  WorkbenchErrorState,
} from "../src/client/features/shared/workbench-primitives";
import {
  ENTITY_TYPE_LABELS,
  TeacherRecycleBinPanel,
  resolveRefreshDomainsForEntityType,
} from "../src/client/features/teacher/TeacherRecycleBinPanel";

const ROOT = resolve(process.cwd());

function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

function readServer(relPath: string): string {
  return readFileSync(resolve(ROOT, "server", relPath), "utf8");
}

describe("统一异步防护原语、回收站权限对齐与显式错误态治理", () => {
  describe("1. 共享异步竞态防护原语 (createLatestAsyncRequestGuard / getAsyncErrorMessage)", () => {
    it("新请求发起时自动中止旧 AbortSignal 并使旧代数失效，确保乱序慢响应被丢弃", () => {
      const guard = createLatestAsyncRequestGuard();

      const first = guard.begin();
      expect(first.seq).toBe(1);
      expect(first.signal.aborted).toBe(false);
      expect(first.isCurrent()).toBe(true);
      expect(guard.isCurrent(first.seq)).toBe(true);

      const second = guard.begin();
      expect(second.seq).toBe(2);
      expect(first.signal.aborted).toBe(true);
      expect(first.isCurrent()).toBe(false);
      expect(guard.isCurrent(first.seq)).toBe(false);
      expect(second.signal.aborted).toBe(false);
      expect(second.isCurrent()).toBe(true);
      expect(guard.getCurrentSeq()).toBe(2);

      guard.cancel();
      expect(second.signal.aborted).toBe(true);
      expect(second.isCurrent()).toBe(false);
      expect(guard.isCurrent(second.seq)).toBe(false);
    });

    it("getAsyncErrorMessage 优先提取有效错误信息，空值或未知对象回退中文提示", () => {
      expect(getAsyncErrorMessage(new Error("接口 500 异常"), "默认失败")).toBe("接口 500 异常");
      expect(getAsyncErrorMessage("网络已断开", "默认失败")).toBe("网络已断开");
      expect(getAsyncErrorMessage(new Error("   "), "默认失败")).toBe("默认失败");
      expect(getAsyncErrorMessage(null, "默认失败")).toBe("默认失败");
    });
  });

  describe("2. 公共三态错误重试组件 (WorkbenchErrorState / WorkbenchAsyncState)", () => {
    it("WorkbenchErrorState 支持完整卡片态与紧凑内联态，展示中文错误与重试按钮", () => {
      const fullHtml = renderToStaticMarkup(
        createElement(WorkbenchErrorState, {
          title: "回收站记录加载失败",
          error: "服务端返回 500",
          onRetry: () => undefined,
          testId: "err-full",
          retryTestId: "retry-full",
        }),
      );
      expect(fullHtml).toContain('role="alert"');
      expect(fullHtml).toContain('data-testid="err-full"');
      expect(fullHtml).toContain('data-testid="retry-full"');
      expect(fullHtml).toContain("回收站记录加载失败");
      expect(fullHtml).toContain("服务端返回 500");
      expect(fullHtml).toContain("重新加载");

      const compactHtml = renderToStaticMarkup(
        createElement(WorkbenchErrorState, {
          compact: true,
          title: "邀请码获取失败",
          error: "请求超时",
          onRetry: () => undefined,
          retryLabel: "重试获取",
          testId: "err-compact",
          retryTestId: "retry-compact",
        }),
      );
      expect(compactHtml).toContain('role="alert"');
      expect(compactHtml).toContain('data-testid="err-compact"');
      expect(compactHtml).toContain("邀请码获取失败");
      expect(compactHtml).toContain("请求超时");
      expect(compactHtml).toContain("重试获取");
    });

    it("WorkbenchAsyncState 严格区分加载中、失败可重试、真实空态与正常内容", () => {
      const loadingHtml = renderToStaticMarkup(
        createElement(
          WorkbenchAsyncState,
          { loading: true, loadingLabel: "正在加载数据..." },
          createElement("div", null, "内容"),
        ),
      );
      expect(loadingHtml).toContain("正在加载数据...");
      expect(loadingHtml).not.toContain("内容");

      const errorHtml = renderToStaticMarkup(
        createElement(
          WorkbenchAsyncState,
          {
            loading: false,
            error: "网络中断",
            isEmpty: true,
            onRetry: () => undefined,
            emptyFallback: createElement("div", null, "空态"),
          },
          createElement("div", null, "内容"),
        ),
      );
      expect(errorHtml).toContain("网络中断");
      expect(errorHtml).not.toContain("空态");

      const emptyHtml = renderToStaticMarkup(
        createElement(
          WorkbenchAsyncState,
          {
            loading: false,
            error: null,
            isEmpty: true,
            emptyFallback: createElement("div", null, "真实空态"),
          },
          createElement("div", null, "内容"),
        ),
      );
      expect(emptyHtml).toContain("真实空态");
      expect(emptyHtml).not.toContain("内容");
    });
  });

  describe("3. 回收站权限对齐、textbook_document 分类与域级联动刷新", () => {
    it("普通教师默认不渲染「清理过期项」按钮，仅 canPurgeExpired=true 的管理员可见", () => {
      const teacherWorkspaceHtml = renderToStaticMarkup(
        createElement(TeacherRecycleBinPanel, { active: false }),
      );
      expect(teacherWorkspaceHtml).not.toContain('data-testid="recycle-bin-purge-expired-btn"');
      expect(teacherWorkspaceHtml).not.toContain("清理过期项");

      const teacherSettingsHtml = renderToStaticMarkup(
        createElement(TeacherRecycleBinPanel, { active: false, showHeader: true }),
      );
      expect(teacherSettingsHtml).not.toContain('data-testid="recycle-bin-purge-expired-btn"');
      expect(teacherSettingsHtml).not.toContain("清理过期项");

      const adminWorkspaceHtml = renderToStaticMarkup(
        createElement(TeacherRecycleBinPanel, { active: false, canPurgeExpired: true }),
      );
      expect(adminWorkspaceHtml).toContain('data-testid="recycle-bin-purge-expired-btn"');
      expect(adminWorkspaceHtml).toContain("清理过期项");

      const adminSettingsHtml = renderToStaticMarkup(
        createElement(TeacherRecycleBinPanel, {
          active: false,
          showHeader: true,
          canPurgeExpired: true,
        }),
      );
      expect(adminSettingsHtml).toContain('data-testid="recycle-bin-purge-expired-btn"');
    });

    it("补齐 textbook_document 分类与计数页签，并扩展 classes / textbook_documents 刷新域", () => {
      expect(ENTITY_TYPE_LABELS.textbook_document).toBe("教材文档");
      expect(VALID_WORKSPACE_REFRESH_DOMAINS.has("classes")).toBe(true);
      expect(VALID_WORKSPACE_REFRESH_DOMAINS.has("textbook_documents")).toBe(true);

      expect(resolveRefreshDomainsForEntityType("class")).toEqual(["classes", "recycle_bin"]);
      expect(resolveRefreshDomainsForEntityType("textbook_document")).toEqual([
        "textbook_documents",
        "recycle_bin",
      ]);

      const html = renderToStaticMarkup(
        createElement(TeacherRecycleBinPanel, { active: false }),
      );
      expect(html).toContain('data-testid="recycle-filter-all"');
      expect(html).toContain('data-testid="recycle-filter-lesson_plan"');
      expect(html).toContain('data-testid="recycle-filter-assignment"');
      expect(html).toContain('data-testid="recycle-filter-announcement"');
      expect(html).toContain('data-testid="recycle-filter-class"');
      expect(html).toContain('data-testid="recycle-filter-textbook_document"');
      expect(html).toContain("教材文档 (0)");
    });

    it("TeacherWorkbench 与 TeacherSystemSettingsView 显式透传 isAdmin，且后端 admin 鉴权未被放松", () => {
      const workbenchSrc = readClient("features/workspaces/TeacherWorkbench.tsx");
      const settingsSrc = readClient("features/teacher/TeacherSystemSettingsView.tsx");
      const classesSrc = readClient("features/teacher/TeacherClassesView.tsx");
      const lessonPrepSrc = readClient("features/teacher/TeacherLessonPrepView.tsx");
      const recycleSrc = readClient("features/teacher/TeacherRecycleBinPanel.tsx");
      const backendHandlerSrc = readServer("internal/handler/recycle_bin_handler.go");

      expect(workbenchSrc).toContain("canPurgeExpired={isAdmin}");
      expect(workbenchSrc).toContain('useAgentWorkspaceRefresh(["classes"]');
      expect(settingsSrc).toContain("canPurgeExpired={isAdmin}");
      expect(classesSrc).toContain('["classes"]');
      expect(lessonPrepSrc).toContain('"textbook_documents"');
      expect(recycleSrc).toContain('testId="recycle-bin-error-state"');
      expect(recycleSrc).toContain('retryTestId="recycle-bin-retry-btn"');
      expect(backendHandlerSrc).toContain('RequireAuth("admin")');
    });
  });

  describe("4. 教师核心视图去假数据、显式错误态与切班/切人防串台", () => {
    it("TeacherClassesView 彻底移除 TRIEDU-901 假码并为邀请码/360°画像/协管名录接入竞态防护与错误重试态", () => {
      const classesSrc = readClient("features/teacher/TeacherClassesView.tsx");

      expect(classesSrc).not.toContain("TRIEDU-901");
      expect(classesSrc).toContain("useLatestAsyncRequest");
      expect(classesSrc).toContain('testId="class-invite-error-state"');
      expect(classesSrc).toContain('retryTestId="class-invite-retry-btn"');
      expect(classesSrc).toContain('testId="profile360-error-state"');
      expect(classesSrc).toContain('retryTestId="profile360-retry-btn"');
      expect(classesSrc).toContain('testId="school-teachers-error-state"');
      expect(classesSrc).toContain('testId="co-teachers-error-state"');
    });

    it("TeacherClassroomToolkit 彻底移除 DEFAULT_DEMO_NAMES，切班立即重置状态并区分失败态与空名单态", () => {
      const toolkitSrc = readClient("features/teacher/TeacherClassroomToolkit.tsx");

      expect(toolkitSrc).not.toContain("DEFAULT_DEMO_NAMES");
      expect(toolkitSrc).not.toContain("林星辰");
      expect(toolkitSrc).not.toContain("周子墨");
      expect(toolkitSrc).toContain("useLatestAsyncRequest");
      expect(toolkitSrc).toContain("classDataRequest.cancel()");
      expect(toolkitSrc).toContain("setPickedStudent(null)");
      expect(toolkitSrc).toContain("setPickedHistory([])");
      expect(toolkitSrc).toContain("setGroups([])");
      expect(toolkitSrc).toContain('testId="toolkit-roster-error-state"');
      expect(toolkitSrc).toContain('retryTestId="toolkit-roster-retry-btn"');
      expect(toolkitSrc).toContain('data-testid="toolkit-roster-empty-state"');
    });

    it("TeacherGradebookView 非静默拉取失败展示中文错误态与一键重试按钮", () => {
      const gradebookSrc = readClient("features/teacher/TeacherGradebookView.tsx");

      expect(gradebookSrc).toContain("setLoadError");
      expect(gradebookSrc).toContain('testId="gradebook-error-state"');
      expect(gradebookSrc).toContain('retryTestId="gradebook-retry-btn"');
      expect(gradebookSrc).toContain("成绩册加载失败");
    });
  });

  describe("5. 学生端作业草稿保存与多页上传防跨题串台", () => {
    it("StudentAssignmentsView 绑定目标作业 ID 与会话令牌，切题立即中止上传并阻断过期回写", () => {
      const studentSrc = readClient("features/student/StudentAssignmentsView.tsx");

      expect(studentSrc).toContain("assignmentSessionRef");
      expect(studentSrc).toContain("uploadAbortControllerRef");
      expect(studentSrc).toContain("isStillActiveSession");
      expect(studentSrc).toContain("signal: controller.signal");
      expect(studentSrc).toContain("uploadAbortControllerRef.current?.abort()");
    });
  });
});
