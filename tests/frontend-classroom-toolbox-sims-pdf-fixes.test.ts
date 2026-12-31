import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  buildPrioritizedPdfSearchOrder,
  formatPdfTotalPagesLabel,
} from "@/features/shared/document-preview-utils";
import InAppPdfViewer from "@/features/shared/InAppPdfViewer";
import CircuitLabPlugin from "@/features/subject-tools/plugins/circuit-lab/CircuitLabPlugin";
import FunctionGrapherPlugin from "@/features/subject-tools/plugins/function-grapher/FunctionGrapherPlugin";
import GeometryFunctionBoardPlugin from "@/features/subject-tools/plugins/geometry-function-board/GeometryFunctionBoardPlugin";
import { GEOMETRY_BOARD_PRESETS } from "@/features/subject-tools/plugins/geometry-function-board/presets";
import PhysicsMechanicsLabPlugin from "@/features/subject-tools/plugins/physics-mechanics-lab/PhysicsMechanicsLabPlugin";
import PhysicsOpticsLabPlugin from "@/features/subject-tools/plugins/physics-optics-lab/PhysicsOpticsLabPlugin";
import {
  createDefaultCircuitLabState,
  createDefaultPhysicsOpticsLabState,
  deserializeCircuitLabState,
  deserializePhysicsOpticsLabState,
} from "@/features/subject-tools";

const ROOT = resolve(process.cwd());
const CLIENT_DIR = resolve(ROOT, "src/client");

function readClient(relPath: string): string {
  return readFileSync(resolve(CLIENT_DIR, relPath), "utf8");
}

function collectPluginFiles(dir: string): string[] {
  const out: string[] = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...collectPluginFiles(full));
    } else if (entry.endsWith(".tsx")) {
      out.push(full);
    }
  }
  return out;
}

describe("课堂工具箱 / 7 款内置学科教具 / 站内 PDF 阅读器第 3 轮缺陷修复回归测试", () => {
  describe("1. 课堂工具箱与学科教具单层互斥弹窗 + 路由切换自动关闭", () => {
    it("TeacherClassroomToolkitSheet 与 TeacherWorkbench 采用平级互斥弹窗，启动学科教具时自动关闭工具箱弹窗", () => {
      const toolkitSrc = readClient("features/teacher/TeacherClassroomToolkit.tsx");
      const workbenchSrc = readClient("features/workspaces/TeacherWorkbench.tsx");
      const previewDialogSrc = readClient("features/shared/InAppDocumentPreviewDialog.tsx");
      const hookSrc = readClient("hooks/use-close-on-route-change.ts");

      // 路由监听 Hook 同时监听 hashchange 与 popstate
      expect(hookSrc).toContain('window.addEventListener("hashchange"');
      expect(hookSrc).toContain('window.addEventListener("popstate"');

      // 启动具体学科教具时先收起工具箱弹窗，避免双层 [role="dialog"] 叠压
      expect(toolkitSrc).toContain("onOpenChange(false);");
      expect(toolkitSrc).toContain("open={open && activeSubjectToolId === null}");
      expect(toolkitSrc).toContain("useCloseOnRouteChange");

      // TeacherWorkbench 在切换 activeTab 或快捷命令直接启动学科教具时关闭工具箱弹窗
      expect(workbenchSrc).toContain("setToolkitSheetOpen(false);");
      expect(workbenchSrc).toContain("setActiveSubjectToolId(toolId);");
      expect(workbenchSrc).toContain("prevActiveTabRef");

      // 站内 PDF/文档预览弹窗同样监听路由变化自动关闭
      expect(previewDialogSrc).toContain("useCloseOnRouteChange");
    });
  });

  describe("2. 站内 PDF 阅读器加载期总页数显示与当前页优先分片检索", () => {
    it("总页数未加载完成时显示 —（如 10 / — 页），加载完成后显示真实页数", () => {
      expect(formatPdfTotalPagesLabel(null)).toBe("—");
      expect(formatPdfTotalPagesLabel(undefined)).toBe("—");
      expect(formatPdfTotalPagesLabel(0)).toBe("—");
      expect(formatPdfTotalPagesLabel(186)).toBe("186");

      const html = renderToStaticMarkup(
        React.createElement(InAppPdfViewer, {
          url: "/api/textbooks/demo/pdf",
          initialPage: 10,
        }),
      );
      expect(html).toContain('value="10"');
      expect(html).toContain("/ — 页");
      expect(html).not.toContain("/ 1 页");
    });

    it("buildPrioritizedPdfSearchOrder 优先检索当前页，再覆盖全部其余页面且无遗漏重复", () => {
      expect(buildPrioritizedPdfSearchOrder(10, 186)[0]).toBe(10);
      expect(buildPrioritizedPdfSearchOrder(10, 186)).toHaveLength(186);
      expect(new Set(buildPrioritizedPdfSearchOrder(10, 186)).size).toBe(186);
      expect(buildPrioritizedPdfSearchOrder(1, 5)).toEqual([1, 2, 3, 4, 5]);
      expect(buildPrioritizedPdfSearchOrder(3, 5)).toEqual([3, 1, 2, 4, 5]);
      expect(buildPrioritizedPdfSearchOrder(99, 5)).toEqual([5, 1, 2, 3, 4]);
      expect(buildPrioritizedPdfSearchOrder(1, 0)).toEqual([]);

      const viewerSrc = readClient("features/shared/InAppPdfViewer.tsx");
      expect(viewerSrc).toContain("buildPrioritizedPdfSearchOrder");
      expect(viewerSrc).toContain('data-testid="in-app-pdf-search-progress"');
      expect(viewerSrc).toContain('data-testid="in-app-pdf-search-cancel-btn"');
      expect(viewerSrc).toContain("搜索中");
      expect(viewerSrc).toContain("searchSessionRef");
    });
  });

  describe("3. 7 款内置学科仿真实验台全面去除穿透文字的 index-card 红线横线纸", () => {
    it("subject-tools/plugins 目录下所有插件零 stock=\"index-card\" 用法", () => {
      const pluginFiles = collectPluginFiles(resolve(CLIENT_DIR, "features/subject-tools/plugins"));
      expect(pluginFiles.length).toBeGreaterThanOrEqual(7);
      const offenders: string[] = [];
      for (const file of pluginFiles) {
        const src = readFileSync(file, "utf8");
        if (/stock=["']index-card["']/.test(src)) {
          offenders.push(file);
        }
      }
      expect(offenders).toEqual([]);
    });
  });

  describe("4. 物理力学、物理光学与电路仿真 SVG 标注分离与防压线描边", () => {
    it("物理力学斜面 SVG：质量标签与中心受力箭头分离，倾角标注位于地面下方并附描边底板", () => {
      const html = renderToStaticMarkup(
        React.createElement(PhysicsMechanicsLabPlugin, {
          theme: "light",
          subject: "物理",
          mode: "interactive",
        }),
      );
      expect(html).toContain('data-testid="mechanics-incline-mass-label"');
      expect(html).toContain('data-testid="mechanics-incline-angle-label"');
      expect(html).toContain("paint-order:stroke");
      expect(html).toContain("4.0kg");
      expect(html).toContain("θ = 30°");
    });

    it("物理光学折射 SVG：θ₁、θᵣ、θ₂ 标注动态偏移至光线外侧并附描边底板", () => {
      const refractionState = deserializePhysicsOpticsLabState({
        ...createDefaultPhysicsOpticsLabState(),
        activeTab: "refraction",
        refraction: { incidentAngleDeg: 35, n1: 1.0, n2: 1.5 },
      });
      const html = renderToStaticMarkup(
        React.createElement(PhysicsOpticsLabPlugin, {
          theme: "light",
          subject: "物理",
          mode: "interactive",
          initialState: refractionState,
        }),
      );
      expect(html).toContain('data-testid="optics-theta1-label"');
      expect(html).toContain('data-testid="optics-thetar-label"');
      expect(html).toContain('data-testid="optics-theta2-label"');
      expect(html).toContain("paint-order:stroke");
    });

    it("交直流电路仿真 AC 模式：电源电压频率标签移至电源圆圈右侧且与左侧竖直导线分离", () => {
      const acState = deserializeCircuitLabState({
        ...createDefaultCircuitLabState("series"),
        sourceMode: "ac",
        voltageV: 9,
        acFrequencyHz: 50,
      });
      const html = renderToStaticMarkup(
        React.createElement(CircuitLabPlugin, {
          theme: "light",
          subject: "物理",
          mode: "interactive",
          initialState: acState,
        }),
      );
      expect(html).toContain('data-testid="circuit-ac-source-label"');
      expect(html).toContain('x="36"');
      expect(html).toContain("9.0V / 50Hz");
      expect(html).toContain("paint-order:stroke");
    });
  });

  describe("5. 几何与函数动态画板预设模式状态栏 & 函数绘图科学计算器可视性", () => {
    it("几何与函数动态画板在二次/一次/三角函数预设下显示函数预设模式与解析式，而非对象数 0", () => {
      for (const presetId of ["quadratic", "linear", "trigonometric"] as const) {
        const preset = GEOMETRY_BOARD_PRESETS.find((p) => p.id === presetId);
        expect(preset).toBeDefined();
        const html = renderToStaticMarkup(
          React.createElement(GeometryFunctionBoardPlugin, {
            theme: "light",
            subject: "数学",
            mode: "interactive",
            initialState: preset!.buildState(),
          }),
        );
        expect(html).toContain('data-testid="geo-canvas-status-bar"');
        expect(html).toContain(`函数预设模式（${preset!.labelZh}）`);
        expect(html).not.toContain("对象数 0");
      }
    });

    it("函数绘图与科学计算器采用紧凑坐标系画布并提供清晰的展开/收起按钮与无横线科学计算器面板", () => {
      const html = renderToStaticMarkup(
        React.createElement(FunctionGrapherPlugin, {
          theme: "light",
          subject: "数学",
          mode: "interactive",
        }),
      );
      expect(html).toContain('viewBox="0 0 680 360"');
      expect(html).toContain('data-testid="fg-toggle-scicalc-btn"');
      expect(html).toContain('data-testid="fg-scicalc-panel"');
      expect(html).toContain('data-rules="none"');
    });
  });
});
