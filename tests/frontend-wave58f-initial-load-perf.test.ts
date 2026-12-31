import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";

import { API_ERROR_CODE_SET } from "@shared/error-codes";
import type { AuthUser } from "@shared/types";
import { zhCN } from "@/i18n/dictionaries/zh-CN";
import { en } from "@/i18n/dictionaries/en";
import { SandboxProvider } from "@/context/SandboxContext";
import { ThemeProvider } from "@/theme/context";
import { InkDefs, InkProvider, InkTiles } from "@/lib/ink/react";
import { scheduleIdle } from "@/lib/ink/react/idle";
import { PaperDefs } from "@/lib/ink/paper/defs";
import {
  GRAIN_KINDS,
  GRAIN_TILES,
  PAPER_TILES,
  svgMaskDefs,
  svgPatternDefs,
  textureCssVars,
  type PaperTileName,
} from "@/lib/ink/textures";
import { AppShell } from "@/features/shell/AppShell";
import { ShellCommandPalette } from "@/features/shell/ShellCommandPalette";
import { resolveManualChunk } from "../vite.config";

const ROOT = resolve(process.cwd());
const CLIENT_DIR = resolve(ROOT, "src/client");
const PUBLIC_TEXTURES_DIR = resolve(ROOT, "public/ink-textures");

function makeUser(role: AuthUser["role"] = "teacher"): AuthUser {
  return {
    id: `u_${role}_wave58f`,
    schoolId: "sch_wave58f",
    role,
    displayName: "测试教师",
    displayNameEn: "Test Teacher",
    email: "teacher@trieduos.local",
    preferredLocale: "zh-CN",
  };
}

describe("Wave 58F: 首屏纹理静态化空闲异步加载与 AppShell / 命令面板按需懒加载", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    delete (globalThis as { window?: unknown }).window;
  });

  describe("1. 自托管静态 WebP/PNG 纹理资源与轻量元数据", () => {
    it("12 张纹理已解包为自托管静态 WebP 及 PNG 回退文件，且生成模块不含 Base64 字符串", () => {
      const grainGen = readFileSync(resolve(CLIENT_DIR, "lib/ink/textures.generated.ts"), "utf8");
      const paperGen = readFileSync(resolve(CLIENT_DIR, "lib/ink/textures-paper.generated.ts"), "utf8");

      expect(grainGen).not.toContain("data:image/");
      expect(paperGen).not.toContain("data:image/");

      let totalWebpBytes = 0;
      for (const kind of GRAIN_KINDS) {
        const tile = GRAIN_TILES[kind];
        expect(tile.uri).toBe(`/ink-textures/grain-${kind}.webp`);
        expect(tile.fallbackUri).toBe(`/ink-textures/grain-${kind}.png`);
        const webpPath = resolve(PUBLIC_TEXTURES_DIR, `grain-${kind}.webp`);
        const pngPath = resolve(PUBLIC_TEXTURES_DIR, `grain-${kind}.png`);
        expect(existsSync(webpPath), `缺少 WebP 纹理: ${webpPath}`).toBe(true);
        expect(existsSync(pngPath), `缺少 PNG 回退纹理: ${pngPath}`).toBe(true);
        totalWebpBytes += statSync(webpPath).size;
      }

      const paperNames = Object.keys(PAPER_TILES) as PaperTileName[];
      expect(paperNames).toHaveLength(7);
      for (const name of paperNames) {
        const tile = PAPER_TILES[name];
        expect(tile.uri).toBe(`/ink-textures/paper-${name}.webp`);
        expect(tile.fallbackUri).toBe(`/ink-textures/paper-${name}.png`);
        const webpPath = resolve(PUBLIC_TEXTURES_DIR, `paper-${name}.webp`);
        const pngPath = resolve(PUBLIC_TEXTURES_DIR, `paper-${name}.png`);
        expect(existsSync(webpPath), `缺少 WebP 纸纹: ${webpPath}`).toBe(true);
        expect(existsSync(pngPath), `缺少 PNG 回退纸纹: ${pngPath}`).toBe(true);
        totalWebpBytes += statSync(webpPath).size;
      }

      // 12 张静态 WebP 总体积显著低于原 272,119 B Base64 PNG 内联字符串
      expect(totalWebpBytes).toBeLessThan(220_000);

      // SVG 蒙版、SVG 图案与 CSS 变量均指向自托管路径，且保留 PR #336 的 bbox 蒙版优化
      const maskDefs = svgMaskDefs();
      expect(maskDefs).toContain('href="/ink-textures/grain-felt.webp"');
      expect(maskDefs).toContain('x="-0.15" y="-0.15" width="1.3" height="1.3"');
      expect(maskDefs).not.toContain('maskUnits="userSpaceOnUse"');

      const patternDefs = svgPatternDefs({ tiles: ["relief", "linen"] });
      expect(patternDefs).toContain('href="/ink-textures/paper-relief.webp"');
      expect(patternDefs).toContain('href="/ink-textures/paper-linen.webp"');

      const cssVars = textureCssVars(["relief", "linen"]);
      expect(cssVars).toContain("--ll-tex-relief:url(/ink-textures/paper-relief.webp)");
      expect(cssVars).toContain("--ll-tex-linen:url(/ink-textures/paper-linen.webp)");
    });
  });

  describe("2. 纹理空闲异步注入与 booting 阶段零闪烁降级", () => {
    it("InkProvider 在 suspendTextures 或 deferTextures 初始态不注入 <svg data-ll-defs> 与 <style>，就绪后正常注入", () => {
      const suspendedHtml = renderToStaticMarkup(
        React.createElement(
          InkProvider,
          { defs: true, textures: true, deferTextures: true, suspendTextures: true },
          React.createElement(InkTiles, { tiles: ["linen"] }),
          React.createElement(PaperDefs, null),
          React.createElement("div", null, "booting"),
        ),
      );
      expect(suspendedHtml).not.toContain("data-ll-defs");
      expect(suspendedHtml).not.toContain("data-ll-paper-defs");
      expect(suspendedHtml).not.toContain("--ll-tex-relief");
      expect(suspendedHtml).not.toContain("--ll-tex-linen");

      const deferredInitialHtml = renderToStaticMarkup(
        React.createElement(
          InkProvider,
          { defs: true, textures: true, deferTextures: true, suspendTextures: false },
          React.createElement(InkTiles, { tiles: ["linen"] }),
          React.createElement("div", null, "auth"),
        ),
      );
      expect(deferredInitialHtml).not.toContain("data-ll-defs");
      expect(deferredInitialHtml).not.toContain("--ll-tex-relief");

      const immediateHtml = renderToStaticMarkup(
        React.createElement(
          InkProvider,
          { defs: true, textures: true, deferTextures: false, suspendTextures: false },
          React.createElement(InkTiles, { tiles: ["linen"] }),
          React.createElement("div", null, "ready"),
        ),
      );
      expect(immediateHtml).toContain("data-ll-defs");
      expect(immediateHtml).toContain("/ink-textures/grain-felt.webp");
      expect(immediateHtml).toContain("--ll-tex-relief:url(/ink-textures/paper-relief.webp)");
      // managedAllTiles 去重保护：linen 变量仅输出一次
      expect(immediateHtml.match(/--ll-tex-linen:/g)?.length).toBe(1);
    });

    it("InkDefs 与 PaperDefs 独立传入 defer={true} 时首帧跳过注入", () => {
      const html = renderToStaticMarkup(
        React.createElement(
          React.Fragment,
          null,
          React.createElement(InkDefs, { defer: true }),
          React.createElement(PaperDefs, { defer: true }),
        ),
      );
      expect(html).toBe("");
    });

    it("scheduleIdle 优先使用 requestIdleCallback，不支持时自动降级为 setTimeout 且支持取消", () => {
      const idleCallbacks: Array<() => void> = [];
      const cancelIdleSpy = vi.fn();
      const requestIdleSpy = vi.fn((cb: () => void) => {
        idleCallbacks.push(cb);
        return 42;
      });
      Object.defineProperty(globalThis, "window", {
        value: {
          requestIdleCallback: requestIdleSpy,
          cancelIdleCallback: cancelIdleSpy,
        },
        configurable: true,
        writable: true,
      });

      const onReady = vi.fn();
      const cancel1 = scheduleIdle(onReady, 1200);
      expect(requestIdleSpy).toHaveBeenCalledTimes(1);
      expect(onReady).not.toHaveBeenCalled();
      idleCallbacks[0]?.();
      expect(onReady).toHaveBeenCalledTimes(1);
      cancel1();
      expect(cancelIdleSpy).toHaveBeenCalledWith(42);

      // 降级为 setTimeout 路径
      vi.useFakeTimers();
      Object.defineProperty(globalThis, "window", {
        value: {},
        configurable: true,
        writable: true,
      });
      const onFallbackReady = vi.fn();
      const cancel2 = scheduleIdle(onFallbackReady);
      expect(onFallbackReady).not.toHaveBeenCalled();
      vi.advanceTimersByTime(10);
      expect(onFallbackReady).toHaveBeenCalledTimes(1);
      cancel2();

      // 取消后不再触发
      const onCancelled = vi.fn();
      const cancel3 = scheduleIdle(onCancelled);
      cancel3();
      vi.advanceTimersByTime(10);
      expect(onCancelled).not.toHaveBeenCalled();
      vi.useRealTimers();
    });
  });

  describe("3. 懒加载 AppShell、按需挂载 ShellCommandPalette 与懒加载 Mascot", () => {
    it("App.tsx 仅在已登录态通过 React.lazy 加载 AppShell，未登录/启动态不静态导入 AppShell", () => {
      const appSrc = readFileSync(resolve(CLIENT_DIR, "App.tsx"), "utf8");

      // 仅从纯类型模块导入类型，禁止静态值导入 AppShell
      expect(appSrc).toContain('import type { ShellCommandGroup, ShellNavItem } from "@/features/shell/types"');
      expect(appSrc).not.toMatch(/import\s+\{[^}]*\bAppShell\b[^}]*\}\s+from\s+["']@\/features\/shell\/AppShell["']/);
      expect(appSrc).toMatch(/const\s+AppShell\s*=\s*lazy\(/);
      expect(appSrc).toContain("<Suspense fallback={<ShellFallback />}>");
      // 纹理与 SVG 蒙版在初始化阶段静态提前注入，不再在 booting 结束后延迟批量插入引发样式重算尖峰
      expect(appSrc).not.toContain("deferTextures");
      expect(appSrc).not.toContain("suspendTextures={booting}");
    });

    it("AppShell 初始未打开命令面板时不加载 ShellCommandPalette / command.tsx，同时保留 ⌘K 快捷键监听", () => {
      const shellSrc = readFileSync(resolve(CLIENT_DIR, "features/shell/AppShell.tsx"), "utf8");
      const commandSrc = readFileSync(resolve(CLIENT_DIR, "components/ui/command.tsx"), "utf8");

      // AppShell 顶层不再静态导入 @/components/ui/command
      expect(shellSrc).not.toContain('@/components/ui/command');
      expect(shellSrc).toMatch(/const\s+ShellCommandPalette\s*=\s*lazy\(/);
      expect(shellSrc).toContain('if (key === "k")');
      expect(shellSrc).toContain("setCommandHasOpened(true)");
      expect(shellSrc).toContain("{commandHasOpened || commandOpen ? (");

      // command.tsx 中 Mascot 改为按需懒加载
      expect(commandSrc).not.toMatch(/import\s+\{\s*Mascot\s*\}\s+from\s+["']@\/components\/ui\/mascot["']/);
      expect(commandSrc).toMatch(/const\s+LazyMascot\s*=\s*React\.lazy\(/);

      // SSR 渲染 AppShell（默认 commandOpen=false）：不渲染命令面板 DOM，但保留 ⌘K 触发按钮
      const html = renderToStaticMarkup(
        React.createElement(ThemeProvider, {
          children: React.createElement(SandboxProvider, {
            isSandbox: false,
            onUpgradeToAuth: () => {},
            children: React.createElement(AppShell, {
              user: makeUser("teacher"),
              role: "teacher",
              schoolName: "三元示范学校",
              navItems: [{ id: "overview", label: "教学书桌", icon: null }],
              activeTab: "overview",
              onSelectTab: () => {},
              savedAccounts: [],
              onSwitchAccount: () => {},
              onRemoveSavedAccount: () => {},
              onLogout: () => {},
              onLogoutAll: () => {},
              children: React.createElement("div", null, "main"),
            }),
          }),
        }),
      );
      expect(html).toContain('data-testid="app-shell-command-trigger"');
      expect(html).not.toContain('data-slot="command"');
      expect(html).not.toContain('data-slot="command-input"');
      expect(html).not.toContain("未找到匹配的活页命令");
    });

    it("ShellCommandPalette 独立渲染时完整保留导航、排版偏好、自定义命令组与 AI 动作契约", () => {
      const paletteSrc = readFileSync(resolve(CLIENT_DIR, "features/shell/ShellCommandPalette.tsx"), "utf8");
      expect(paletteSrc).toContain("CommandDialog");
      expect(paletteSrc).toContain("活页导航");
      expect(paletteSrc).toContain("纸面与排版偏好");
      expect(paletteSrc).toContain("全局个人助手");
      expect(paletteSrc).toContain("onSelectTab(item.id)");
      expect(paletteSrc).toContain("onSetTheme(");
      expect(paletteSrc).toContain("onSetDensity(");
      expect(typeof ShellCommandPalette).toBe("function");
    });
  });

  describe("4. Vite 手动分包解耦校验", () => {
    it("移除 ink-textures 与全量 vendor-radix / icons-vendor 宽泛合包规则，仅保留基础 Radix 工具于 react-vendor", () => {
      expect(resolveManualChunk("/app/src/client/lib/ink/textures.generated.ts")).toBeUndefined();
      expect(resolveManualChunk("/app/src/client/lib/ink/textures-paper.generated.ts")).toBeUndefined();

      expect(resolveManualChunk("/app/node_modules/cmdk/dist/index.mjs")).toBe("vendor-cmdk");
      expect(resolveManualChunk("/app/node_modules/sonner/dist/index.mjs")).toBe("vendor-sonner");

      expect(resolveManualChunk("/app/node_modules/@radix-ui/react-slot/dist/index.mjs")).toBe("react-vendor");
      expect(resolveManualChunk("/app/node_modules/@radix-ui/react-compose-refs/dist/index.mjs")).toBe("react-vendor");
      expect(resolveManualChunk("/app/node_modules/@radix-ui/utils/dist/index.mjs")).toBe("react-vendor");
      expect(resolveManualChunk("/app/node_modules/@radix-ui/react-primitive/dist/index.mjs")).toBe("react-vendor");
      expect(resolveManualChunk("/app/node_modules/@radix-ui/react-separator/dist/index.mjs")).toBe("react-vendor");
      expect(resolveManualChunk("/app/node_modules/@radix-ui/react-dialog/dist/index.mjs")).toBeUndefined();
      expect(resolveManualChunk("/app/node_modules/@radix-ui/react-alert-dialog/dist/index.mjs")).toBeUndefined();
      expect(resolveManualChunk("/app/node_modules/@floating-ui/react-dom/dist/floating-ui.react-dom.mjs")).toBeUndefined();
      expect(resolveManualChunk("/app/node_modules/lucide-react/dist/esm/icons/book-open.js")).toBeUndefined();
      expect(resolveManualChunk("/app/src/client/i18n/dictionaries/zh-CN.ts")).toBe("i18n-zh");
    });

    it("将 Vite 预加载辅助模块与 commonjsHelpers 固定至 react-vendor，且保持 pptxgenjs 独立按需分包", () => {
      expect(resolveManualChunk("\0vite/preload-helper.js")).toBe("react-vendor");
      expect(resolveManualChunk("vite/preload-helper.js")).toBe("react-vendor");
      expect(resolveManualChunk("\0commonjsHelpers.js")).toBe("react-vendor");
      expect(resolveManualChunk("/app/node_modules/pptxgenjs/dist/pptxgen.es.js")).toBe("vendor-pptxgenjs");
    });

    it("WorkspaceRouteContext 按需懒加载离开确认弹窗并切断首屏 @radix-ui/react-alert-dialog 静态导入边", () => {
      const ctxSrc = readFileSync(resolve(CLIENT_DIR, "features/shell/WorkspaceRouteContext.tsx"), "utf8");
      const dialogSrc = readFileSync(resolve(CLIENT_DIR, "features/shell/WorkspaceDirtyLeaveDialog.tsx"), "utf8");

      expect(ctxSrc).not.toContain("@/components/ui/alert-dialog");
      expect(ctxSrc).toMatch(/const\s+WorkspaceDirtyLeaveDialog\s*=\s*lazy\(/);
      expect(ctxSrc).toContain('import("./WorkspaceDirtyLeaveDialog")');
      expect(ctxSrc).toContain("<Suspense fallback={null}>");

      expect(dialogSrc).toContain("@/components/ui/alert-dialog");
      expect(dialogSrc).toContain('data-testid="workspace-dirty-leave-dialog"');
      expect(dialogSrc).toContain('data-testid="workspace-dirty-leave-cancel"');
      expect(dialogSrc).toContain('data-testid="workspace-dirty-leave-confirm"');
    });

    it("生产构建产物 dist/client/index.html 首屏预加载清单不含 vendor-radix/icons-vendor 且总 gzip 显著低于 281.37 KB 基线", () => {
      const indexHtmlPath = resolve(ROOT, "dist/client/index.html");
      const assetsDir = resolve(ROOT, "dist/client/assets");
      if (!existsSync(indexHtmlPath) || !existsSync(assetsDir)) {
        return;
      }

      const html = readFileSync(indexHtmlPath, "utf8");
      const initialAssetRefs: string[] = [];
      for (const match of html.matchAll(/<script\b[^>]*\bsrc=["']([^"']+\.js)["'][^>]*>/gi)) {
        if (match[1].includes("/assets/")) initialAssetRefs.push(match[1]);
      }
      for (const match of html.matchAll(/<link\b[^>]*\brel=["']modulepreload["'][^>]*\bhref=["']([^"']+\.js)["'][^>]*>/gi)) {
        initialAssetRefs.push(match[1]);
      }

      expect(initialAssetRefs.length).toBeGreaterThan(0);
      for (const ref of initialAssetRefs) {
        const name = basename(ref);
        expect(name, `首屏不应预加载全量 vendor-radix: ${ref}`).not.toMatch(/^vendor-radix(?:[.-]|$)/);
        expect(name, `首屏不应预加载全量 icons-vendor: ${ref}`).not.toMatch(/^icons-vendor(?:[.-]|$)/);
      }

      const uniqueFiles = [...new Set(initialAssetRefs.map((ref) => basename(ref)))];
      let totalGzipBytes = 0;
      for (const fileName of uniqueFiles) {
        const content = readFileSync(resolve(assetsDir, fileName));
        totalGzipBytes += gzipSync(content).length;
      }

      // 基线为 281.37 KB gzip；改造后应显著低于 240 KB gzip
      expect(totalGzipBytes / 1024).toBeLessThan(240);
    });
  });

  describe("5. 国际化词典零死键守卫与双语键集一致性（Wave 66D）", () => {
    function collectLeafKeys(obj: Record<string, unknown>, prefix = ""): string[] {
      const keys: string[] = [];
      for (const [k, v] of Object.entries(obj)) {
        const nextPath = prefix ? `${prefix}.${k}` : k;
        if (v && typeof v === "object" && !Array.isArray(v)) {
          keys.push(...collectLeafKeys(v as Record<string, unknown>, nextPath));
        } else {
          expect(typeof v, `i18n key ${nextPath} should be a string`).toBe("string");
          expect((v as string).trim().length, `i18n key ${nextPath} should be non-empty`).toBeGreaterThan(0);
          keys.push(nextPath);
        }
      }
      return keys.sort();
    }

    function walkClientSourceFiles(dir: string, acc: string[] = []): string[] {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const fullPath = join(dir, entry.name);
        if (entry.isDirectory()) {
          walkClientSourceFiles(fullPath, acc);
        } else if (/\.(ts|tsx)$/.test(entry.name)) {
          acc.push(fullPath);
        }
      }
      return acc;
    }

    it("zh-CN 与 en 词典键集完全一致，且 src/client 中不存在零引用死键（白名单保护 API_ERROR_CODE_SET）", () => {
      const zhLeafKeys = collectLeafKeys(zhCN as unknown as Record<string, unknown>);
      const enLeafKeys = collectLeafKeys(en as unknown as Record<string, unknown>);
      expect(enLeafKeys).toEqual(zhLeafKeys);

      const leafKeySet = new Set(zhLeafKeys);
      const referencedKeys = new Set<string>();

      // 白名单保护由 src/client/lib/errors.ts 通过 t.errors[error.code] 动态索引的错误码键
      for (const code of API_ERROR_CODE_SET) {
        const errorKey = `errors.${code}`;
        expect(leafKeySet.has(errorKey), `缺少受保护错误码键: ${errorKey}`).toBe(true);
        referencedKeys.add(errorKey);
      }

      const dictionariesDir = resolve(CLIENT_DIR, "i18n/dictionaries");
      const typesFile = resolve(CLIENT_DIR, "i18n/types.ts");
      const sourceFiles = walkClientSourceFiles(CLIENT_DIR).filter(
        (file) => !file.startsWith(dictionariesDir) && file !== typesFile,
      );

      for (const file of sourceFiles) {
        const sourceText = readFileSync(file, "utf8");
        const sf = ts.createSourceFile(file, sourceText, ts.ScriptTarget.Latest, true);
        const visit = (node: ts.Node) => {
          if (
            (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
            !ts.isPropertyAccessExpression(node.parent) &&
            !ts.isElementAccessExpression(node.parent)
          ) {
            const parts: string[] = [];
            let cur: ts.Expression = node;
            let hasDynamic = false;
            while (ts.isPropertyAccessExpression(cur) || ts.isElementAccessExpression(cur)) {
              if (ts.isPropertyAccessExpression(cur)) {
                parts.unshift(cur.name.text);
              } else if (ts.isStringLiteral(cur.argumentExpression)) {
                parts.unshift(cur.argumentExpression.text);
              } else {
                hasDynamic = true;
                break;
              }
              cur = cur.expression;
            }
            if (
              !hasDynamic &&
              ts.isIdentifier(cur) &&
              (cur.text === "t" || cur.text === "dictionary" || cur.text === "zhCN" || cur.text === "en")
            ) {
              const candidate = parts.join(".");
              if (leafKeySet.has(candidate)) {
                referencedKeys.add(candidate);
              }
            }
          }
          ts.forEachChild(node, visit);
        };
        visit(sf);
      }

      const deadKeys = zhLeafKeys.filter((key) => !referencedKeys.has(key));
      expect(deadKeys, `检测到零引用国际化死键: ${deadKeys.join(", ")}`).toEqual([]);
    });
  });
});
