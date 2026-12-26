import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  applyDetachContextKey,
  buildAgentContextPayload,
  getEntityKey,
  removeTransientContextLayer,
  resolveOpenDrawerLaunch,
  shouldClearTransientOnTabChange,
  type AgentContextLayer,
} from "../src/client/lib/agent-store";

const ROOT = process.cwd();

function readSource(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

describe("Wave 28 Track 5: 跨角色提示词回退与瞬态/手动上下文层生命周期收敛", () => {
  describe("1. 跨角色提示词回退与学生端苏格拉底草稿隔离", () => {
    it("非学生角色（teacher/parent）传入 mode: socratic 或 socraticContext 时回退至 agent 模式并消费 initialPrompt", () => {
      const initialPrompt = "请结合《八年级数学上册》第 3 页摘录「一次函数图像是一条直线」帮我备课讲解。";

      for (const role of ["teacher", "parent"] as const) {
        const res = resolveOpenDrawerLaunch(role, {
          mode: "socratic",
          socraticContext: { initialPrompt },
        });
        expect(res.targetMode).toBe("agent");
        expect(res.shouldSetSocraticContext).toBe(false);
        expect(res.resolvedPrompt).toBe(initialPrompt);

        // 仅传 socraticContext 未显式传 mode 时同样回退为 agent 并承接 initialPrompt
        const implicitRes = resolveOpenDrawerLaunch(role, {
          socraticContext: { initialPrompt },
        });
        expect(implicitRes.targetMode).toBe("agent");
        expect(implicitRes.shouldSetSocraticContext).toBe(false);
        expect(implicitRes.resolvedPrompt).toBe(initialPrompt);

        // 显式顶层 prompt 优先级高于 socraticContext.initialPrompt
        const explicitRes = resolveOpenDrawerLaunch(role, {
          mode: "socratic",
          prompt: "显式顶层提示词",
          socraticContext: { initialPrompt },
        });
        expect(explicitRes.targetMode).toBe("agent");
        expect(explicitRes.resolvedPrompt).toBe("显式顶层提示词");
      }
    });

    it("学生角色保持 socratic 模式并保留草稿隔离守卫，不将 initialPrompt 回填至全局 Agent draftInput", () => {
      const res = resolveOpenDrawerLaunch("student", {
        mode: "socratic",
        socraticContext: { initialPrompt: "请引导我理解二次函数顶点式" },
      });
      expect(res.targetMode).toBe("socratic");
      expect(res.shouldSetSocraticContext).toBe(true);
      expect(res.resolvedPrompt).toBeUndefined();

      // 学生端普通 agent 模式仍正常消费 prompt
      const agentRes = resolveOpenDrawerLaunch("student", {
        mode: "agent",
        prompt: "总结本周作业",
      });
      expect(agentRes.targetMode).toBe("agent");
      expect(agentRes.shouldSetSocraticContext).toBe(false);
      expect(agentRes.resolvedPrompt).toBe("总结本周作业");
    });
  });

  describe("2. 瞬态层生命周期注销、去屏蔽与 focusEntity 跨页签保留", () => {
    it("removeTransientContextLayer 注销 __transient__ 并仅清理已失效的 focusedEntityKey", () => {
      const staleResult = removeTransientContextLayer(
        {
          __transient__: {
            entities: [{ type: "document", id: "doc_1", label: "讲义.pdf" }],
          },
          "teacher-workspace": {
            classId: "cls_1",
            entities: [{ type: "assignment", id: "asg_1", label: "周测" }],
          },
        },
        "document:doc_1",
      );
      expect(staleResult.removed).toBe(true);
      expect("__transient__" in staleResult.layers).toBe(false);
      expect(staleResult.focusedEntityKey).toBeNull();

      // 若 focusedEntityKey 仍存在于实时层中，则应保留
      const preservedResult = removeTransientContextLayer(
        {
          __transient__: {
            entities: [{ type: "document", id: "doc_1", label: "讲义.pdf（旧）" }],
          },
          "pdf-annotator": {
            entities: [{ type: "document", id: "doc_1", label: "讲义.pdf（实时）" }],
          },
        },
        "document:doc_1",
      );
      expect(preservedResult.removed).toBe(true);
      expect("__transient__" in preservedResult.layers).toBe(false);
      expect(preservedResult.focusedEntityKey).toBe("document:doc_1");
    });

    it("activeTab 切换时自动清理瞬态层，但 focusEntity 携带 targetTab 的跨页签跳转保留本次瞬态实体直至下一次切页", () => {
      // 1. 普通用户主动切页 -> 清理瞬态层
      const normalSwitch = shouldClearTransientOnTabChange({
        prevTab: "textbooks",
        nextTab: "classes",
        pendingFocusTab: null,
      });
      expect(normalSwitch).toEqual({
        shouldClear: true,
        nextPendingFocusTab: null,
      });

      // 2. focusEntity 触发从 overview 跳转至 grading -> 保留瞬态层并消费标记
      const focusJump = shouldClearTransientOnTabChange({
        prevTab: "overview",
        nextTab: "grading",
        pendingFocusTab: "grading",
      });
      expect(focusJump).toEqual({
        shouldClear: false,
        nextPendingFocusTab: null,
      });

      // 3. 随后用户从 grading 主动切换至 classes -> 清理瞬态层
      const subsequentSwitch = shouldClearTransientOnTabChange({
        prevTab: "grading",
        nextTab: "classes",
        pendingFocusTab: focusJump.nextPendingFocusTab,
      });
      expect(subsequentSwitch).toEqual({
        shouldClear: true,
        nextPendingFocusTab: null,
      });

      // 4. 同一页签未变化 -> 不清理
      const sameTab = shouldClearTransientOnTabChange({
        prevTab: "textbooks",
        nextTab: "textbooks",
        pendingFocusTab: null,
      });
      expect(sameTab).toEqual({
        shouldClear: false,
        nextPendingFocusTab: null,
      });
    });
  });

  describe("3. 手动引用拆除语义对齐与恢复全部不复活", () => {
    it("拆除仅存在于 __manual__ 层的实体时直接移除，不污染 detachedContextKeys，且 restoreAll 不复活", () => {
      const manualDoc = {
        type: "document" as const,
        id: "doc_manual_1",
        label: "期中复习资料.pdf",
        metadata: { manualAttached: true },
      };
      const initialLayers: Record<string, AgentContextLayer> = {
        __manual__: { entities: [manualDoc] },
      };

      const detached = applyDetachContextKey({
        key: getEntityKey(manualDoc),
        layers: initialLayers,
        detachedKeys: new Set(),
        role: "teacher",
      });

      expect(detached.layersChanged).toBe(true);
      expect("__manual__" in detached.layers).toBe(false);
      expect(detached.detachedChanged).toBe(false);
      expect(detached.detachedKeys.size).toBe(0);

      // 模拟点击「恢复全部」（清空 detachedKeys）：已删除的手动实体绝不复活
      const afterRestore = buildAgentContextPayload({
        role: "teacher",
        activeTab: "overview",
        layers: detached.layers,
        detachedKeys: new Set(),
      });
      expect(afterRestore.payload.entities).toBeUndefined();
      expect(afterRestore.allEntities).toHaveLength(0);
    });

    it("当 __manual__ 中有多个实体时仅过滤移除目标实体；若同键实体同时存在于实时层则同步加入 detachedContextKeys", () => {
      const doc1 = {
        type: "document" as const,
        id: "doc_1",
        label: "教材 A.pdf",
        metadata: { manualAttached: true },
      };
      const asg1 = {
        type: "assignment" as const,
        id: "asg_1",
        label: "一次函数周测",
        metadata: { manualAttached: true },
      };
      const layers: Record<string, AgentContextLayer> = {
        "pdf-annotator": {
          entities: [{ type: "document", id: "doc_1", label: "教材 A.pdf（实时）" }],
        },
        __manual__: {
          entities: [doc1, asg1],
        },
      };

      // 移除 doc_1：从 __manual__ 过滤掉，但因 pdf-annotator 仍有同键实体，需加入 detachedContextKeys
      const res1 = applyDetachContextKey({
        key: "document:doc_1",
        layers,
        detachedKeys: new Set(),
        role: "teacher",
      });
      expect(res1.layersChanged).toBe(true);
      expect(res1.layers.__manual__?.entities?.map((e) => getEntityKey(e))).toEqual([
        "assignment:asg_1",
      ]);
      expect(res1.detachedChanged).toBe(true);
      expect(res1.detachedKeys.has("document:doc_1")).toBe(true);

      // 恢复全部仅恢复实时层中的 doc_1（不带 manualAttached），不复活被删的手动覆盖
      const restored = buildAgentContextPayload({
        role: "teacher",
        activeTab: "textbooks",
        layers: res1.layers,
        detachedKeys: new Set(),
      });
      const restoredDoc = restored.payload.entities?.find((e) => e.id === "doc_1");
      expect(restoredDoc?.label).toBe("教材 A.pdf（实时）");
      expect(restoredDoc?.metadata?.manualAttached).toBeUndefined();
    });

    it("拆除实时层的 classId 或家长端 selectedChildId 时正常写入 detachedContextKeys", () => {
      const teacherClassDetach = applyDetachContextKey({
        key: "class:cls_8a",
        layers: {
          "teacher-workspace": { classId: "cls_8a", className: "初二（1）班" },
        },
        detachedKeys: new Set(),
        role: "teacher",
      });
      expect(teacherClassDetach.layersChanged).toBe(false);
      expect(teacherClassDetach.detachedChanged).toBe(true);
      expect(teacherClassDetach.detachedKeys.has("class:cls_8a")).toBe(true);

      const parentChildDetach = applyDetachContextKey({
        key: "student:stu_01",
        layers: {},
        detachedKeys: new Set(),
        role: "parent",
        selectedChildId: "stu_01",
      });
      expect(parentChildDetach.detachedChanged).toBe(true);
      expect(parentChildDetach.detachedKeys.has("student:stu_01")).toBe(true);
    });
  });

  describe("4. GlobalAgentProvider 源码生命周期契约检查", () => {
    it("正确接入 openDrawer 回退与去屏蔽、focusEntity 去屏蔽与跨页签保留、关闭/新会话/切页注销与 detachContextKey 对齐", () => {
      const providerSrc = readSource("src/client/agent/GlobalAgentProvider.tsx");

      // 跨角色回退 + 保留学生端草稿隔离守卫
      expect(providerSrc).toContain('options.mode !== "socratic" || roleRef.current === "student"');
      expect(providerSrc).toContain('targetMode !== "socratic"');
      expect(providerSrc).toContain("options?.socraticContext?.initialPrompt");

      // 瞬态层注销与去屏蔽
      expect(providerSrc).toContain('unregisterContextLayer("__transient__")');
      expect(providerSrc).toContain("clearDetachedEntityKey(getEntityKey(options.transientEntity))");
      expect(providerSrc).toContain("clearDetachedEntityKey(transientKey)");
      expect(providerSrc).toContain("pendingFocusEntityTabRef.current = action.targetTab");
      expect(providerSrc).toContain("shouldClearTransientOnTabChange(");

      // closeDrawer / toggleDrawer / startNewSession 均调用 clearTransientContextLayer
      const closeStart = providerSrc.indexOf("const closeDrawer = useCallback");
      const closeEnd = providerSrc.indexOf("const openFromNotification", closeStart);
      const drawerCloseBlock = providerSrc.slice(closeStart, closeEnd);
      expect(drawerCloseBlock).toContain("clearTransientContextLayer()");

      const startNewIdx = providerSrc.indexOf("const startNewSession = useCallback");
      const archiveIdx = providerSrc.indexOf("const archiveSession = useCallback", startNewIdx);
      expect(providerSrc.slice(startNewIdx, archiveIdx)).toContain("clearTransientContextLayer()");

      // detachContextKey 使用 applyDetachContextKey
      expect(providerSrc).toContain("applyDetachContextKey(");
    });
  });
});
