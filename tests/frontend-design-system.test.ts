import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Paper } from "../src/client/components/ui/paper";
import { Notebook } from "../src/client/components/ui/notebook";
import {
  CompanionOverviewCard,
  StudentProfile360Card,
} from "../src/client/features/agent/cards/ParentCompanionAgentCards";
import { rulesLayer } from "../src/client/lib/ink/paper/stocks";

const ROOT = resolve(process.cwd());
const CLIENT_DIR = resolve(ROOT, "src/client");
const UI_DIR = resolve(CLIENT_DIR, "components/ui");
const INK_DIR = resolve(CLIENT_DIR, "lib/ink");
const STYLES_DIR = resolve(CLIENT_DIR, "styles");

function collectFiles(dir: string, exts: string[]): string[] {
  const results: string[] = [];
  if (!existsSync(dir)) return results;
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      results.push(...collectFiles(full, exts));
    } else if (exts.some((ext) => entry.endsWith(ext))) {
      results.push(full);
    }
  }
  return results;
}

describe("Looseleaf 设计系统完整性与零红线静态门禁", () => {
  it("包含完整的 63 个生产可达 Looseleaf UI 组件与核心纸墨原语（含 ScrollCueContainer 与 RichMarkdownMath）", () => {
    const uiFiles = readdirSync(UI_DIR)
      .filter((f) => f.endsWith(".tsx"))
      .sort();

    expect(uiFiles.length).toBe(63);

    const requiredPrimitives = [
      "alert.tsx",
      "alert-dialog.tsx",
      "avatar.tsx",
      "badge.tsx",
      "bubble.tsx",
      "button.tsx",
      "callout.tsx",
      "collapsible.tsx",
      "command.tsx",
      "desk.tsx",
      "dialog.tsx",
      "doodle.tsx",
      "dropdown-menu.tsx",
      "empty.tsx",
      "highlight.tsx",
      "index-card.tsx",
      "input.tsx",
      "label.tsx",
      "message-scroller.tsx",
      "notebook.tsx",
      "paper.tsx",
      "peel-corner.tsx",
      "progress.tsx",
      "prompt-input.tsx",
      "reveal.tsx",
      "scroll-cue-container.tsx",
      "seal.tsx",
      "select.tsx",
      "separator.tsx",
      "sheet.tsx",
      "sidebar.tsx",
      "skeleton.tsx",
      "sonner.tsx",
      "stamp.tsx",
      "sticky-note.tsx",
      "switch.tsx",
      "tabs.tsx",
      "tally.tsx",
      "textarea.tsx",
      "tooltip.tsx",
    ];
    for (const file of requiredPrimitives) {
      expect(uiFiles, `缺少关键 Looseleaf 组件: ${file}`).toContain(file);
    }
  });

  it("完整保留 <svg data-ink> 手绘墨线引擎与材质生成模块", () => {
    const requiredInkModules = [
      "index.ts",
      "builder.ts",
      "paint.ts",
      "pen.ts",
      "pens.ts",
      "shapes.ts",
      "fills.ts",
      "geom.ts",
      "noise.ts",
      "rng.ts",
      "textures.ts",
      "types.ts",
    ];
    for (const mod of requiredInkModules) {
      expect(existsSync(join(INK_DIR, mod)), `缺少 ink 引擎模块: ${mod}`).toBe(true);
    }

    const inkHook = readFileSync(resolve(CLIENT_DIR, "hooks/use-mark-ink.tsx"), "utf8");
    expect(inkHook).toContain("data-ink");
  });

  it("正确配置 looseleaf.css、fonts.css 与 tri-edu-theme.css 日间暖纸/夜间暖炭双主题", () => {
    const looseleafCss = readFileSync(join(STYLES_DIR, "looseleaf.css"), "utf8");
    const fontsCss = readFileSync(join(STYLES_DIR, "fonts.css"), "utf8");
    const themeCss = readFileSync(join(STYLES_DIR, "tri-edu-theme.css"), "utf8");

    expect(looseleafCss).toContain('@import "tailwindcss"');
    expect(looseleafCss).toContain('@import "./fonts.css"');
    expect(looseleafCss).toContain("--ll-desk:");
    expect(looseleafCss).toContain("--ll-paper:");
    expect(looseleafCss).toContain("--ll-ink:");
    expect(looseleafCss).toContain('@custom-variant dark');
    expect(looseleafCss).toContain('@custom-variant calm');
    expect(looseleafCss).toContain('@custom-variant compact');

    expect(fontsCss).toContain("Kevin Sans");
    expect(existsSync(join(STYLES_DIR, "fonts/KevinSans-Regular.woff2"))).toBe(true);
    expect(existsSync(join(STYLES_DIR, "fonts/KevinSans-Bold.woff2"))).toBe(true);

    // 双主题与中文回退字体栈 + PDF 纯白纸面隔离
    expect(themeCss).toContain("--font-hand:");
    expect(themeCss).toContain("PingFang SC");
    expect(themeCss).toContain('[data-theme="dark"]');
    expect(themeCss).toContain(".dark");
    expect(themeCss).toContain('[data-theme="dark"] [data-ll-scope]');
    expect(themeCss).toContain(".dark [data-ll-scope]");
    expect(themeCss).toContain("--ll-desk: #171a19");
    expect(themeCss).toContain("--ll-paper: #22201d");
    expect(themeCss).toContain("--ll-ink: #f3ede2");
    expect(themeCss).toContain("--primary-foreground: #1b1714");
    expect(themeCss).toContain("--destructive-foreground: #1b1714");
    expect(themeCss).toContain("--sidebar-primary-foreground: #1b1714");
    expect(themeCss).toContain(".pdf-page-surface");

    // 暗色模式下 [data-ll-scope] 严禁被 looseleaf.css 的浅色作用域重声明覆盖前景色令牌
    expect(looseleafCss).toContain('[data-theme]:not([data-theme="dark"])');
    expect(looseleafCss).toContain(
      '[data-ll-scope]:not(:where([data-theme="dark"], .dark, [data-theme="dark"] *, .dark *))',
    );
  });

  it("全站 src/client 零红线静态门禁：禁止 glass-panel、backdrop-blur、bg-gradient-to-* 与悬浮全局 AI 抽屉残留", () => {
    const sourceFiles = collectFiles(CLIENT_DIR, [".ts", ".tsx", ".css"]);
    const forbiddenPatterns: Array<{ name: string; regex: RegExp }> = [
      { name: "glass-panel", regex: /\bglass-panel\b/ },
      { name: "backdrop-blur", regex: /\bbackdrop-blur(?:-[a-z0-9[\]]+)?\b/ },
      { name: "bg-gradient-to-*", regex: /\bbg-gradient-to-[a-z]+\b/ },
      { name: "#global-agent-drawer", regex: /#global-agent-drawer|id=["']global-agent-drawer["']/ },
      { name: "global-agent-trigger", regex: /global-agent-trigger/ },
      { name: "global-agent-dock", regex: /global-agent-dock/ },
      { name: "student-tutor-drawer", regex: /student-tutor-drawer|StudentTutorDrawer/ },
      { name: "data-inline-contextual-ai", regex: /data-inline-contextual-ai/ },
    ];

    const violations: string[] = [];
    for (const file of sourceFiles) {
      const content = readFileSync(file, "utf8");
      const rel = file.slice(ROOT.length + 1);
      for (const rule of forbiddenPatterns) {
        if (rule.regex.test(content)) {
          violations.push(`${rel} 命中禁止模式 [${rule.name}]`);
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it("三端分角色矿石色令牌覆盖日间与夜间双模式，且 AppShell 与 Stamp 正确透传角色墨色", () => {
    const themeCss = readFileSync(join(STYLES_DIR, "tri-edu-theme.css"), "utf8");
    const appShellSrc = readFileSync(resolve(CLIENT_DIR, "features/shell/AppShell.tsx"), "utf8");
    const stampTypesSrc = readFileSync(resolve(INK_DIR, "art/types.ts"), "utf8");
    const rubberStampSrc = readFileSync(resolve(INK_DIR, "art/rubber-stamp.ts"), "utf8");

    for (const role of ["teacher", "student", "parent"] as const) {
      expect(themeCss, `缺少日间角色规则 [data-role="${role}"]`).toContain(`[data-role="${role}"]`);
      expect(themeCss, `缺少暗黑角色规则 [data-theme="dark"] [data-role="${role}"]`).toContain(
        `[data-theme="dark"] [data-role="${role}"]`,
      );
      expect(themeCss, `缺少暗黑角色规则 .dark [data-role="${role}"]`).toContain(
        `.dark [data-role="${role}"]`,
      );
    }

    expect(themeCss).toContain(".ll-command-scroll-fade");
    expect(appShellSrc).toContain("<SidebarProvider data-role={role}>");
    expect(appShellSrc).toContain('teacher: "ink-you"');
    expect(appShellSrc).toContain('student: "green"');
    expect(appShellSrc).toContain('parent: "marker"');
    expect(stampTypesSrc).toContain("'marker'");
    expect(rubberStampSrc).toContain("marker: 'marker'");
  });

  it("学生端全部视图收敛为单一级标题：主内容区零内页 <h1> 回归", () => {
    const studentDir = resolve(CLIENT_DIR, "features/student");
    const studentFiles = collectFiles(studentDir, [".tsx"]);
    expect(studentFiles.length).toBeGreaterThanOrEqual(7);

    const violations: string[] = [];
    for (const file of studentFiles) {
      const content = readFileSync(file, "utf8");
      if (/<h1\b/.test(content)) {
        violations.push(file.slice(ROOT.length + 1));
      }
    }

    expect(violations, `学生端视图存在重复内页 <h1>: ${violations.join(", ")}`).toEqual([]);
  });

  it("全站 TSX 暗黑模式不安全配色静态门禁：拦截未配对暗黑语义的 bg-ink/bg-green+text-white 与浅色 amber 类名", () => {
    const findDarkUnsafeColorViolations = (content: string, label: string): string[] => {
      const hits: string[] = [];
      const lines = content.split(/\r?\n/);
      lines.forEach((line, idx) => {
        const lineNo = idx + 1;
        const hasDarkFgOrBg = /\bdark:(?:text|bg)-/.test(line);
        const hasDarkBg = /\bdark:bg-/.test(line);
        const hasDarkText = /\bdark:text-/.test(line);

        if (
          /(?:\bbg-ink(?:\/\d+)?\b[^\n"'`]*\btext-white\b|\btext-white\b[^\n"'`]*\bbg-ink(?:\/\d+)?\b)/.test(
            line,
          ) &&
          !hasDarkFgOrBg
        ) {
          hits.push(`${label}:${lineNo} 未配对暗黑语义的 bg-ink + text-white`);
        }

        if (
          /(?:\bbg-green(?:\/\d+)?\b[^\n"'`]*\btext-white\b|\btext-white\b[^\n"'`]*\bbg-green(?:\/\d+)?\b)/.test(
            line,
          ) &&
          !hasDarkFgOrBg
        ) {
          hits.push(`${label}:${lineNo} 未配对暗黑语义的 bg-green + text-white`);
        }

        if (/\bbg-amber-50(?:\/\d+)?\b/.test(line) && !hasDarkBg) {
          hits.push(`${label}:${lineNo} 缺少 dark:bg-* 变体的 bg-amber-50`);
        }

        if (/\btext-amber-[6789]00\b/.test(line) && !hasDarkText) {
          hits.push(`${label}:${lineNo} 缺少 dark:text-* 变体的 text-amber-[6789]00`);
        }
      });
      return hits;
    };

    // 门禁自检：确认危险写法会被准确拦截，语义令牌与显式 dark: 变体放行
    expect(
      findDarkUnsafeColorViolations('<span className="bg-ink text-white">P1</span>', "self-test")
        .length,
    ).toBe(1);
    expect(
      findDarkUnsafeColorViolations('<Badge className="bg-green text-xs text-white">当前</Badge>', "self-test")
        .length,
    ).toBe(1);
    expect(
      findDarkUnsafeColorViolations('<div className="bg-amber-50/70 text-amber-800" />', "self-test")
        .length,
    ).toBe(2);
    expect(
      findDarkUnsafeColorViolations(
        '<span className="bg-ink text-paper" /><div className="bg-amber-50/70 text-amber-800 dark:bg-amber-950/35 dark:text-amber-200" />',
        "self-test",
      ),
    ).toEqual([]);

    const tsxFiles = collectFiles(CLIENT_DIR, [".tsx"]);
    const violations: string[] = [];
    for (const file of tsxFiles) {
      const content = readFileSync(file, "utf8");
      const rel = file.slice(ROOT.length + 1);
      violations.push(...findDarkUnsafeColorViolations(content, rel));
    }

    expect(
      violations,
      `检测到暗黑模式不安全配色写法:\n${violations.join("\n")}`,
    ).toEqual([]);
  });

  it("暗黑模式显式置空纸张纤维纹理变量并保留柔和炭纸光照，浅色模式纹理不受影响", () => {
    const themeCss = readFileSync(join(STYLES_DIR, "tri-edu-theme.css"), "utf8");
    const lightBlockMatch = themeCss.match(/:root,\s*\[data-theme="light"\]\s*\{([\s\S]*?)\}/);
    expect(lightBlockMatch).not.toBeNull();
    expect(lightBlockMatch?.[1]).not.toContain("--ll-tex-");

    const darkBlockMatch = themeCss.match(
      /:root\[data-theme="dark"\],\s*:root\.dark,\s*\[data-theme="dark"\],\s*\.dark,\s*\[data-theme="dark"\]\s*\[data-ll-scope\],\s*\.dark\s*\[data-ll-scope\]\s*\{([\s\S]*?)\}/,
    );
    expect(darkBlockMatch).not.toBeNull();
    const darkBlock = darkBlockMatch?.[1] ?? "";

    for (const token of [
      "--ll-tex-fibre: none;",
      "--ll-tex-relief: none;",
      "--ll-tex-slip: none;",
      "--ll-tex-kraft: none;",
      "--ll-tex-cloud: none;",
      "--ll-tex-mottle: none;",
      "--ll-tex-linen: none;",
      "--ll-tex-paper: none;",
      "--ll-tex-paper-size: 100% 100%;",
      "--ll-paper-light:",
    ]) {
      expect(darkBlock, `暗黑主题缺少纹理抑制/光照令牌: ${token}`).toContain(token);
    }
  });

  it("横线纸（rules=\"ruled\"）输出 data-rules、具备桌面端 56px 安全内边距与移动端红边线隐藏，且兼容 Notebook", () => {
    const themeCss = readFileSync(join(STYLES_DIR, "tri-edu-theme.css"), "utf8");

    const ruledLayer = rulesLayer("ruled");
    expect(ruledLayer).not.toBeNull();
    expect(ruledLayer?.geo.margin).toBe(44);
    expect(ruledLayer?.style.backgroundImage).toContain("var(--ll-ruled-margin-line,");
    expect(ruledLayer?.style.backgroundImage).toContain("var(--ll-rule-red)");
    expect(ruledLayer?.style.backgroundImage).toContain("var(--ll-rule-blue)");

    const calmRuledLayer = rulesLayer("ruled", { calm: true });
    expect(calmRuledLayer).not.toBeNull();
    expect(calmRuledLayer?.geo.margin).toBeUndefined();
    expect(calmRuledLayer?.style.backgroundImage).not.toContain("--ll-ruled-margin-line");

    const ruledHtml = renderToStaticMarkup(
      React.createElement(Paper, { stock: "paper", rules: "ruled", className: "p-5" }, "横线纸正文"),
    );
    expect(ruledHtml).toContain('data-slot="paper"');
    expect(ruledHtml).toContain('data-rules="ruled"');
    expect(ruledHtml).toContain('data-slot="paper-rules"');

    const plainHtml = renderToStaticMarkup(
      React.createElement(Paper, { stock: "paper", className: "p-5" }, "普通纸正文"),
    );
    expect(plainHtml).toContain('data-rules="none"');

    const notebookHtml = renderToStaticMarkup(
      React.createElement(Notebook, { binding: "none", pages: 0 }, "笔记本正文"),
    );
    expect(notebookHtml).toContain('data-slot="notebook"');
    expect(notebookHtml).toContain('data-rules="ruled"');
    expect(notebookHtml).toContain("ps-14");

    // 桌面端安全左内边距（3.5rem = 56px，排除 calm 与自带 ps-14 的 notebook）
    expect(themeCss).toContain("@media (min-width: 640px)");
    expect(themeCss).toContain(
      '.ll-paper[data-rules="ruled"]:not([data-slot="notebook"]):not(:where([data-density="calm"], [data-density="calm"] *))',
    );
    expect(themeCss).toContain("padding-inline-start: var(--ll-ruled-safe-ps, 3.5rem);");

    // 移动端（< 640px）隐藏非 notebook 横线纸红边线
    expect(themeCss).toContain("@media (max-width: 639px)");
    expect(themeCss).toContain(
      '.ll-paper[data-rules="ruled"]:not([data-slot="notebook"]) > [data-slot="paper-rules"]',
    );
    expect(themeCss).toContain("--ll-ruled-margin-line: none;");
  });

  it("AnnouncementFormCard 已提交徽章使用双主题语义色 text-green 而非硬编码 text-emerald-700", () => {
    const src = readFileSync(
      resolve(CLIENT_DIR, "features/shared/AnnouncementFormCard.tsx"),
      "utf8",
    );
    expect(src).not.toContain("text-emerald-700");
    expect(src).toContain('<Badge variant="secondary" className="text-xs text-green">');
  });

  it("家长端全量纸面底纹与语义色值静态门禁：禁止不对齐横线/隐式索引卡底纹及硬编码 Tailwind 调色板类", () => {
    const extractJsxOpeningTags = (
      content: string,
      tagName: string,
    ): Array<{ tag: string; lineNo: number }> => {
      const tags: Array<{ tag: string; lineNo: number }> = [];
      const openRe = new RegExp(`<${tagName}(?=[\\s/>])`, "g");
      let match: RegExpExecArray | null;
      while ((match = openRe.exec(content)) !== null) {
        const start = match.index;
        let i = start + tagName.length + 1;
        let braceDepth = 0;
        let quote: '"' | "'" | "`" | null = null;
        while (i < content.length) {
          const ch = content[i];
          if (quote) {
            if (ch === "\\") {
              i += 2;
              continue;
            }
            if (ch === quote) quote = null;
          } else {
            if (ch === '"' || ch === "'" || ch === "`") {
              quote = ch;
            } else if (ch === "{") {
              braceDepth += 1;
            } else if (ch === "}") {
              braceDepth = Math.max(0, braceDepth - 1);
            } else if (ch === ">" && braceDepth === 0) {
              const lineNo = content.slice(0, start).split(/\r?\n/).length;
              tags.push({ tag: content.slice(start, i + 1), lineNo });
              break;
            }
          }
          i += 1;
        }
      }
      return tags;
    };

    const FORBIDDEN_RULES_RE =
      /\brules\s*=\s*(?:"(ruled|ruled-hand|index|pad|ledger)"|'(ruled|ruled-hand|index|pad|ledger)'|\{\s*["'](ruled|ruled-hand|index|pad|ledger)["']\s*\})/;
    const EXPLICIT_RULES_NONE_RE = /\brules\s*=\s*(?:"none"|'none'|\{\s*["']none["']\s*\})/;
    const INDEX_CARD_STOCK_RE = /\bstock\s*=\s*(?:"index-card"|'index-card'|\{\s*["']index-card["']\s*\})/;
    const RAW_TAILWIND_PALETTE_RE =
      /(?:^|[\s"'`])((?:[a-z0-9-]+:)*(?:bg|text|border|ring|from|to|via|fill|stroke|divide|outline|decoration|accent|caret|shadow)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(?:50|100|200|300|400|500|600|700|800|900|950)(?:\/\d{1,3})?)\b/g;

    const findParentDesignViolations = (content: string, label: string): string[] => {
      const hits: string[] = [];

      for (const { tag, lineNo } of extractJsxOpeningTags(content, "Paper")) {
        const forbiddenRuleMatch = tag.match(FORBIDDEN_RULES_RE);
        if (forbiddenRuleMatch) {
          const ruleVal = forbiddenRuleMatch[1] ?? forbiddenRuleMatch[2] ?? forbiddenRuleMatch[3];
          hits.push(`${label}:${lineNo} <Paper> 禁止使用横线底纹 rules="${ruleVal}"`);
        }
        if (INDEX_CARD_STOCK_RE.test(tag) && !EXPLICIT_RULES_NONE_RE.test(tag)) {
          hits.push(`${label}:${lineNo} <Paper stock="index-card"> 未显式声明 rules="none"`);
        }
      }

      for (const { tag, lineNo } of extractJsxOpeningTags(content, "IndexCard")) {
        if (!EXPLICIT_RULES_NONE_RE.test(tag)) {
          hits.push(`${label}:${lineNo} <IndexCard> 未显式声明 rules="none"（默认带红蓝横线）`);
        }
      }

      const lines = content.split(/\r?\n/);
      lines.forEach((line, idx) => {
        const lineNo = idx + 1;
        RAW_TAILWIND_PALETTE_RE.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = RAW_TAILWIND_PALETTE_RE.exec(line)) !== null) {
          hits.push(`${label}:${lineNo} 禁止硬编码 Tailwind 原始调色板类 "${m[1]}"`);
        }
      });

      return hits;
    };

    // 门禁自检：确认注入违规示例时可准确拦截，合法 Looseleaf 语义写法放行
    expect(
      findParentDesignViolations(
        '<Paper stock="paper" rules="ruled" className="p-4" />',
        "self-test",
      ).length,
    ).toBe(1);
    expect(
      findParentDesignViolations(
        '<Paper stock="paper" rules="ledger" className="p-4" />',
        "self-test",
      ).length,
    ).toBe(1);
    expect(
      findParentDesignViolations(
        '<Paper stock="index-card" seed="x" className="p-4" />',
        "self-test",
      ).length,
    ).toBe(1);
    expect(
      findParentDesignViolations(
        '<IndexCard seed="x" hole className="p-4" />',
        "self-test",
      ).length,
    ).toBe(1);
    expect(
      findParentDesignViolations(
        '<Badge className="border-amber-300/80 bg-rose-50 text-emerald-700 dark:bg-amber-950/50 dark:text-rose-200" />',
        "self-test",
      ).length,
    ).toBe(5);
    expect(
      findParentDesignViolations(
        [
          '<Paper stock="paper" rules="none" seed="ok" className="p-4">',
          '<IndexCard seed="ok" rules="none" hole />',
          '<Badge className="border-hi-deep/45 bg-sticky-yellow/45 text-ink" />',
          '<Badge className="border-red/45 bg-sticky-pink/45 text-red" />',
          '<Moon className="text-orange-text" /><p className="text-ink-soft" />',
          "</Paper>",
        ].join("\n"),
        "self-test",
      ),
    ).toEqual([]);

    const parentFiles = [
      ...collectFiles(resolve(CLIENT_DIR, "features/parent"), [".ts", ".tsx"]),
      resolve(CLIENT_DIR, "features/workspaces/ParentWorkbench.tsx"),
      resolve(CLIENT_DIR, "features/agent/cards/ParentCompanionAgentCards.tsx"),
    ];
    expect(parentFiles.length).toBeGreaterThanOrEqual(10);

    const violations: string[] = [];
    for (const file of parentFiles) {
      const content = readFileSync(file, "utf8");
      const rel = file.slice(ROOT.length + 1);
      violations.push(...findParentDesignViolations(content, rel));
    }

    expect(
      violations,
      `家长端检测到不对齐横线纸面或硬编码 Tailwind 调色板类:\n${violations.join("\n")}`,
    ).toEqual([]);

    // 运行时 SSR 校验：AI 伴学卡片容器输出 data-rules="none"
    const baseCardProps = {
      card: {
        id: "c1",
        type: "student_profile_360",
        title: "学情画像",
        summary: "近期表现稳定",
        uiPayload: { studentName: "张宇涵", childName: "张宇涵" },
      },
      cardId: "c1",
      title: "学情画像",
      summary: "近期表现稳定",
      metrics: [],
      sources: [],
      actions: [],
      followUps: [],
      invokingActionId: null,
      onCardAction: () => {},
      onFollowUp: () => {},
    };
    const profileHtml = renderToStaticMarkup(
      React.createElement(StudentProfile360Card, baseCardProps),
    );
    expect(profileHtml).toMatch(
      /<div[^>]*data-slot="paper"[^>]*data-rules="none"[^>]*data-genui-component="student_profile_360"/,
    );

    const overviewHtml = renderToStaticMarkup(
      React.createElement(CompanionOverviewCard, {
        ...baseCardProps,
        card: { ...baseCardProps.card, type: "companion_overview" },
      }),
    );
    expect(overviewHtml).toMatch(
      /<div[^>]*data-slot="paper"[^>]*data-rules="none"[^>]*data-genui-component="companion_overview"/,
    );
  });
});
