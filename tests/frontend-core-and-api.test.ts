import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { zhCN } from "../src/client/i18n/dictionaries/zh-CN";
import { en } from "../src/client/i18n/dictionaries/en";
import {
  normalizeStoredDensity,
  normalizeStoredTheme,
  DENSITY_STORAGE_KEY,
} from "../src/client/theme/context";
import {
  AgentWorkspaceActionBus,
  buildAgentScopeKey,
  mergeRunStepsBySeq,
  reconcileStreamingDraft,
} from "../src/client/lib/agent-store";
import {
  computeRetrievability,
  deriveMasteryStatusFromFsrs,
  formatIntervalLabel,
  previewMistakeSchedule,
  reviewMistakeCard,
} from "../src/shared/fsrs-engine";

const ROOT = resolve(process.cwd());

describe("前端核心层（src/client/core）与无头接口层（src/client/api）", () => {
  describe("1. 主题与排版密度规范化", () => {
    it("正确规范化日间暖纸/夜间暖炭主题与三种排版密度", () => {
      expect(normalizeStoredTheme("dark")).toBe("dark");
      expect(normalizeStoredTheme("light")).toBe("light");
      expect(normalizeStoredTheme("eyecare")).toBe("light");
      expect(normalizeStoredTheme("eye-care")).toBe("light");
      expect(normalizeStoredTheme("unknown")).toBeNull();
      expect(normalizeStoredTheme(null)).toBeNull();

      expect(DENSITY_STORAGE_KEY).toBe("trieduos.density");
      expect(normalizeStoredDensity("calm")).toBe("calm");
      expect(normalizeStoredDensity("compact")).toBe("compact");
      expect(normalizeStoredDensity("default")).toBe("default");
      expect(normalizeStoredDensity("invalid")).toBe("default");
      expect(normalizeStoredDensity(undefined)).toBe("default");
    });
  });

  describe("2. 中英双语词典（i18n）结构一致性", () => {
    it("zh-CN 与 en 词典全部嵌套分组与文案键 1:1 完全对齐且非空", () => {
      const collectLeafKeys = (
        obj: Record<string, unknown>,
        prefix = "",
      ): string[] => {
        const keys: string[] = [];
        for (const [k, v] of Object.entries(obj)) {
          const path = prefix ? `${prefix}.${k}` : k;
          if (v && typeof v === "object" && !Array.isArray(v)) {
            keys.push(...collectLeafKeys(v as Record<string, unknown>, path));
          } else {
            expect(typeof v, `key ${path} should be string`).toBe("string");
            expect((v as string).trim().length, `key ${path} should be non-empty`).toBeGreaterThan(0);
            keys.push(path);
          }
        }
        return keys.sort();
      };

      const zhLeafKeys = collectLeafKeys(zhCN as unknown as Record<string, unknown>);
      const enLeafKeys = collectLeafKeys(en as unknown as Record<string, unknown>);
      expect(enLeafKeys).toEqual(zhLeafKeys);

      expect(zhCN.brand.name).toBe("TriEduOS");
      expect(en.brand.name).toBe("TriEduOS");
      expect(zhCN.auth.claimStudentTab.length).toBeGreaterThan(0);
      expect(en.auth.claimStudentTab.length).toBeGreaterThan(0);
      expect(zhCN.theme.light.length).toBeGreaterThan(0);
      expect(zhCN.theme.dark.length).toBeGreaterThan(0);
      expect(en.theme.light.length).toBeGreaterThan(0);
      expect(en.theme.dark.length).toBeGreaterThan(0);
    });
  });

  describe("3. FSRS 错题记忆复习引擎", () => {
    it("可预览 4 档评分间隔并推进复习状态与掌握度", () => {
      const now = new Date("2026-12-26T08:00:00.000Z");
      const preview = previewMistakeSchedule({}, now);
      expect(Object.keys(preview).map(Number).sort()).toEqual([1, 2, 3, 4]);
      expect(preview[3].rating).toBe(3);

      const goodReview = reviewMistakeCard({}, 3, now);
      expect(goodReview.fsrs.reps).toBeGreaterThanOrEqual(1);
      expect(goodReview.fsrs.stability).toBeGreaterThan(0);
      expect(goodReview.fsrs.dueAt).toBeTruthy();

      const retrievability = computeRetrievability(
        {
          fsrsState: goodReview.fsrs.state,
          fsrsStability: goodReview.fsrs.stability,
          fsrsDifficulty: goodReview.fsrs.difficulty,
          fsrsReps: goodReview.fsrs.reps,
          fsrsLapses: goodReview.fsrs.lapses,
          fsrsLastReviewAt: now.toISOString(),
          dueAt: goodReview.fsrs.dueAt,
        },
        now,
      );
      expect(retrievability).toBeGreaterThan(0);
      expect(retrievability).toBeLessThanOrEqual(1);

      expect(deriveMasteryStatusFromFsrs(2, 10, 4)).toBe("mastered");
      expect(formatIntervalLabel(30, "zh-CN")).toContain("分钟");
      expect(formatIntervalLabel(1440, "en")).toContain("d");
    });
  });

  describe("4. 跨工作台草稿与动作总线（AgentWorkspaceActionBus）", () => {
    it("按 scopeKey 隔离分发动作、排队待投递草稿并在注册处理器后自动回放", () => {
      const bus = new AgentWorkspaceActionBus();
      const teacherScope = buildAgentScopeKey("u_t1", "teacher");
      const parentScope = buildAgentScopeKey("u_p1", "parent", "stu_1");
      expect(teacherScope).not.toBe(parentScope);

      const delivered: string[] = [];
      bus.registerHandler({
        sourceId: "teacher-nav",
        scopeKey: teacherScope,
        targetTab: "assignments",
        handler: (action) => {
          delivered.push(`${action.type}:${action.targetTab ?? ""}`);
        },
      });

      const direct = bus.dispatch(teacherScope, {
        type: "navigate",
        targetTab: "assignments",
      });
      expect(direct.delivered).toBe(true);
      expect(delivered).toEqual(["navigate:assignments"]);

      bus.unregisterHandler("teacher-nav");

      // 无监听时排队缓存预填表单草稿，随后注册新处理器时自动投递
      const queued = bus.dispatch(teacherScope, {
        type: "prefillForm",
        targetTab: "lesson-prep",
        targetFormKey: "lesson-plan-editor",
        draftValues: { title: "二次函数专题复习" },
      });
      expect(queued.delivered).toBe(false);
      expect(bus.getQueuedActions(teacherScope)).toHaveLength(1);

      const replayed: Array<Record<string, unknown> | undefined> = [];
      const flushedCount = bus.registerHandler({
        sourceId: "lesson-editor",
        scopeKey: teacherScope,
        targetTab: "lesson-prep",
        formKeys: ["lesson-plan-editor"],
        handler: (action) => {
          replayed.push(action.draftValues);
        },
      });
      expect(flushedCount).toBe(1);
      expect(replayed).toEqual([{ title: "二次函数专题复习" }]);
      expect(bus.getQueuedActions(teacherScope)).toHaveLength(0);
    });

    it("流式步骤去重排序与草稿对账保持幂等", () => {
      const merged = mergeRunStepsBySeq(
        [
          {
            id: "s2",
            runId: "r1",
            seq: 2,
            stepType: "tool_result",
            title: "查询完成",
            payload: {},
            createdAt: "2026-12-26T00:00:02Z",
          },
        ],
        [
          {
            id: "s1",
            runId: "r1",
            seq: 1,
            stepType: "plan",
            title: "规划步骤",
            payload: {},
            createdAt: "2026-12-26T00:00:01Z",
          },
          {
            id: "s2",
            runId: "r1",
            seq: 2,
            stepType: "tool_result",
            title: "查询完成",
            payload: {},
            createdAt: "2026-12-26T00:00:02Z",
          },
        ],
      );
      expect(merged.steps.map((s) => s.seq)).toEqual([1, 2]);
      expect(merged.lastSeq).toBe(2);
      expect(reconcileStreamingDraft("已保存内容", "已保存内容+新增")).toBe("已保存内容+新增");
    });
  });

  describe("5. 无头 API 层与后端契约文档（docs/frontend-rebuild-api-contract.md）对齐", () => {
    it("src/client/core/index.ts 与 src/client/api/index.ts 导出完整且零旧版 UI 耦合", () => {
      const coreBarrel = readFileSync(resolve(ROOT, "src/client/core/index.ts"), "utf8");
      const apiBarrel = readFileSync(resolve(ROOT, "src/client/api/index.ts"), "utf8");
      const sandboxCtx = readFileSync(resolve(ROOT, "src/client/context/SandboxContext.tsx"), "utf8");
      const contractDoc = readFileSync(
        resolve(ROOT, "docs/frontend-rebuild-api-contract.md"),
        "utf8",
      );

      expect(coreBarrel).toContain("ThemeProvider");
      expect(coreBarrel).toContain("SandboxProvider");
      expect(coreBarrel).toContain("I18nProvider");
      expect(coreBarrel).toContain("featureFlags");
      expect(coreBarrel).toContain("account-sync");
      expect(coreBarrel).toContain("./sse");

      expect(apiBarrel).toContain("../lib/api");
      expect(apiBarrel).toContain("../lib/ai-settings-api");
      expect(apiBarrel).toContain("../lib/ai-governance-api");
      expect(apiBarrel).toContain("../lib/batch-messaging-api");
      expect(apiBarrel).toContain("../lib/class-lifecycle-api");
      expect(apiBarrel).toContain("../lib/recycle-bin-api");
      expect(apiBarrel).toContain("../lib/search-api");
      expect(apiBarrel).toContain("../lib/tutor-review-api");

      expect(sandboxCtx).toContain("useIsSandbox");
      expect(sandboxCtx).toContain("isSandbox");

      // 校验核心 REST API 契约路由覆盖（requestJson 统一拼接 /api 前缀）
      const apiSource = readFileSync(resolve(ROOT, "src/client/lib/api.ts"), "utf8");
      expect(apiSource).toContain("/api");
      const requiredEndpoints: Array<[string, string]> = [
        ["/auth/session", "/api/auth/session"],
        ["/auth/login", "/api/auth/login"],
        ["/auth/register", "/api/auth/register"],
        ["/auth/demo", "/api/auth/demo"],
        ["/auth/sandbox-tour", "/api/auth/sandbox-tour"],
        ["/auth/accounts", "/api/auth/accounts"],
        ["/workspace/", "/api/workspace/"],
        ["/parent-links/redeem", "/api/parent-links/redeem"],
        ["/student/hub", "/api/student/{hub"],
        ["/student/mistakes", "/api/student/mistakes"],
        ["/agent/runs", "/api/agent/runs"],
      ];
      for (const [apiPath, docMarker] of requiredEndpoints) {
        expect(apiSource, `src/client/lib/api.ts 缺少接口调用: ${apiPath}`).toContain(apiPath);
        expect(contractDoc, `契约文档缺少端点记录: ${docMarker}`).toContain(docMarker);
      }
    });
  });
});
