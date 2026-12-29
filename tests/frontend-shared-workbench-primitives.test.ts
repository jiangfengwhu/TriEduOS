import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentPendingActionItem } from "../src/shared/types";

const { mockUseIsSandbox, mockToastWarning } = vi.hoisted(() => ({
  mockUseIsSandbox: vi.fn<() => boolean>(() => false),
  mockToastWarning: vi.fn(),
}));

vi.mock("@/core", () => ({
  useIsSandbox: () => mockUseIsSandbox(),
}));

vi.mock("@/components/ui/sonner", () => ({
  toast: {
    warning: (...args: unknown[]) => mockToastWarning(...args),
  },
}));

import { formatShortMonthDayTime } from "../src/client/lib/datetime";
import {
  shouldRefreshOnAgentActionUpdate,
  useRoleSandboxWriteGuard,
  WorkbenchSectionSkeleton,
  type WorkbenchRoleLabel,
} from "../src/client/features/shared/workbench-primitives";

const ROOT = resolve(process.cwd());

function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

function makeAction(status: AgentPendingActionItem["status"]): AgentPendingActionItem {
  return {
    id: "act_1",
    runId: "run_1",
    sessionId: "sess_1",
    stepSeq: 1,
    schoolId: "sch_1",
    actorUserId: "usr_1",
    actorRole: "teacher",
    toolName: "create_assignment",
    toolCallId: "tc_1",
    riskLevel: "write",
    title: "发布作业",
    summary: "向初三(1)班发布作业",
    impactSummary: "影响 40 名学生",
    paramsSnapshot: {},
    editableFields: [],
    editedParams: null,
    idempotencyKey: "idem_1",
    status,
    expiresAt: "2026-04-02T10:00:00Z",
    decidedBy: null,
    decidedAt: null,
    confirmedAt: null,
    executedAt: null,
    result: null,
    errorMessage: null,
    createdAt: "2026-04-01T10:00:00Z",
    updatedAt: "2026-04-01T10:00:00Z",
  };
}

describe("Shared Workbench Primitives & Short DateTime Formatter", () => {
  beforeEach(() => {
    mockUseIsSandbox.mockReset();
    mockUseIsSandbox.mockReturnValue(false);
    mockToastWarning.mockReset();
  });

  describe("formatShortMonthDayTime", () => {
    it("空值时使用默认或角色自定义回退文案", () => {
      expect(formatShortMonthDayTime(null)).toBe("未设置");
      expect(formatShortMonthDayTime(undefined)).toBe("未设置");
      expect(formatShortMonthDayTime("")).toBe("未设置");
      expect(formatShortMonthDayTime(null, "灵活安排")).toBe("灵活安排");
      expect(formatShortMonthDayTime(undefined, "近期")).toBe("近期");
    });

    it("合法日期输出 MM-DD HH:mm 格式且 YYYY-MM-DD 按本地日期解析", () => {
      const localDate = new Date(2026, 3, 5, 9, 7); // 2026-04-05 09:07 local
      expect(formatShortMonthDayTime(localDate.toISOString())).toBe("04-05 09:07");
      expect(formatShortMonthDayTime("2026-05-01")).toBe("05-01 00:00");
    });

    it("非法日期回退为截断后的前 16 个字符", () => {
      expect(formatShortMonthDayTime("not-a-valid-timestamp-string")).toBe("not-a-valid-time");
      expect(formatShortMonthDayTime("待定")).toBe("待定");
    });
  });

  describe("shouldRefreshOnAgentActionUpdate", () => {
    it("仅在 executed 或 confirmed 状态返回 true", () => {
      expect(shouldRefreshOnAgentActionUpdate(makeAction("executed"))).toBe(true);
      expect(shouldRefreshOnAgentActionUpdate(makeAction("confirmed"))).toBe(true);
      expect(shouldRefreshOnAgentActionUpdate(makeAction("pending"))).toBe(false);
      expect(shouldRefreshOnAgentActionUpdate(makeAction("rejected"))).toBe(false);
      expect(shouldRefreshOnAgentActionUpdate(makeAction("failed"))).toBe(false);
    });
  });

  describe("useRoleSandboxWriteGuard", () => {
    function invokeGuard(roleLabel: WorkbenchRoleLabel, actionLabel?: string): {
      isSandbox: boolean;
      allowed: boolean;
    } {
      let result: { isSandbox: boolean; allowed: boolean } = { isSandbox: false, allowed: false };
      function Harness() {
        const { isSandbox, guardWrite } = useRoleSandboxWriteGuard(roleLabel);
        result = { isSandbox, allowed: guardWrite(actionLabel) };
        return null;
      }
      renderToStaticMarkup(createElement(Harness));
      return result;
    }

    it("非沙盒模式放行写操作且不弹出 toast", () => {
      mockUseIsSandbox.mockReturnValue(false);
      const res = invokeGuard("教师", "发布作业");
      expect(res).toEqual({ isSandbox: false, allowed: true });
      expect(mockToastWarning).not.toHaveBeenCalled();
    });

    it.each<WorkbenchRoleLabel>(["教师", "学生", "家长"])(
      "沙盒模式下「%s」端统一使用「当前处于 30 秒只读体验模式」前缀并拦截写操作",
      (roleLabel) => {
        mockUseIsSandbox.mockReturnValue(true);
        const res = invokeGuard(roleLabel, "保存草稿");
        expect(res).toEqual({ isSandbox: true, allowed: false });
        expect(mockToastWarning).toHaveBeenCalledTimes(1);
        expect(mockToastWarning).toHaveBeenCalledWith(
          `当前处于 30 秒只读体验模式，已拦截「保存草稿」。请登录正式${roleLabel}账号后继续。`,
        );
      },
    );
  });

  describe("WorkbenchSectionSkeleton", () => {
    it("标题骨架宽度统一为 w-52 并按 rows 渲染卡片网格", () => {
      const html = renderToStaticMarkup(
        createElement(WorkbenchSectionSkeleton, { rows: 2, seed: "parent-skeleton-sheet" }),
      );
      expect(html).toContain("h-7 w-52");
      expect(html).not.toContain("w-56");
      const cardMatches = html.match(/rounded-sm border border-line-soft p-4/g) ?? [];
      expect(cardMatches).toHaveLength(2);
    });
  });

  describe("架构边界与去重清零校验", () => {
    it("三端 shared.tsx 不再包含 12 处旧重复定义", () => {
      const teacherShared = readClient("features/teacher/shared.tsx");
      const studentShared = readClient("features/student/shared.tsx");
      const parentShared = readClient("features/parent/shared.tsx");

      for (const token of [
        "shouldRefreshOnAgentActionUpdate",
        "useSandboxWriteGuard",
        "formatShortDate",
        "LooseleafSectionSkeleton",
      ]) {
        expect(teacherShared).not.toContain(token);
      }

      for (const token of [
        "shouldRefreshOnStudentActionUpdate",
        "useStudentSandboxWriteGuard",
        "formatShortDate",
        "StudentSectionSkeleton",
      ]) {
        expect(studentShared).not.toContain(token);
      }

      for (const token of [
        "shouldRefreshOnParentActionUpdate",
        "useParentSandboxWriteGuard",
        "formatParentDate",
        "ParentSectionSkeleton",
      ]) {
        expect(parentShared).not.toContain(token);
      }
    });

    it("workbench-primitives.tsx 遵守单向依赖边界，不反向导入任何角色目录", () => {
      const primitivesSrc = readClient("features/shared/workbench-primitives.tsx");
      expect(primitivesSrc).not.toMatch(/features\/(teacher|student|parent|ops|agent)\//);
    });

    it("ops 与 agent 模块不再从教师端或学生端 shared.tsx 导入这四组原语", () => {
      const opsSrc = readClient("features/ops/AdminObservabilityWorkbench.tsx");
      const assistantSrc = readClient("features/agent/GlobalPersonalAssistant.tsx");
      const tutorSrc = readClient("features/agent/useStudentSocraticTutor.ts");

      expect(opsSrc).not.toContain("@/features/teacher/shared");
      expect(assistantSrc).not.toContain("@/features/student/shared");
      expect(tutorSrc).not.toContain("useStudentSandboxWriteGuard");
      expect(tutorSrc).toContain("@/features/shared/workbench-primitives");
    });
  });
});
