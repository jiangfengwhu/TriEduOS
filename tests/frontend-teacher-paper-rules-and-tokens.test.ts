import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { IndexCard } from "@/components/ui/index-card";

const TEACHER_DIR = resolve(process.cwd(), "src/client/features/teacher");

/**
 * 显式允许使用横线纸（rules="ruled" / "index"）的纯自由书写区白名单（相对 src/client/features/teacher/ 路径）。
 * 仅限严格等行高的纯正文书写容器，非书写区 UI 卡片严禁加入。
 */
const TEACHER_RULED_PAPER_WHITELIST: ReadonlySet<string> = new Set();

function collectTsxFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectTsxFiles(full));
    } else if (entry.isFile() && entry.name.endsWith(".tsx")) {
      out.push(full);
    }
  }
  return out.sort();
}

/**
 * 提取指定 JSX 标签的完整起始标签文本（支持属性中嵌套 `{...}` 表达式与字符串引号）。
 */
function extractOpeningTags(src: string, tagName: string): Array<{ tag: string; line: number }> {
  const results: Array<{ tag: string; line: number }> = [];
  const needle = new RegExp(`<${tagName}(?=[\\s/>])`, "g");
  let match: RegExpExecArray | null;
  while ((match = needle.exec(src)) !== null) {
    const start = match.index;
    const line = src.slice(0, start).split("\n").length;
    let i = start + tagName.length + 1;
    let braceDepth = 0;
    let quote: '"' | "'" | "`" | null = null;
    while (i < src.length) {
      const ch = src[i];
      if (quote) {
        if (ch === "\\") {
          i += 2;
          continue;
        }
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'" || ch === "`") {
        quote = ch;
      } else if (ch === "{") {
        braceDepth += 1;
      } else if (ch === "}") {
        braceDepth = Math.max(0, braceDepth - 1);
      } else if (ch === ">" && braceDepth === 0) {
        results.push({ tag: src.slice(start, i + 1), line });
        break;
      }
      i += 1;
    }
  }
  return results;
}

describe("Teacher Workspace Paper Rules & Semantic Color Token Static Gate", () => {
  const teacherFiles = collectTsxFiles(TEACHER_DIR);

  it("遍历 src/client/features/teacher/ 全部 .tsx 文件（非空防误配）", () => {
    expect(teacherFiles.length).toBeGreaterThanOrEqual(20);
  });

  it("禁止在教师端非白名单书写区使用 rules=\"ruled\"、rules=\"ledger\" 或 rules=\"index\"", () => {
    const forbiddenRulePattern = /\brules\s*=\s*["'](?:ruled|ledger|index)["']/g;
    const violations: string[] = [];

    for (const filePath of teacherFiles) {
      const rel = relative(TEACHER_DIR, filePath);
      if (TEACHER_RULED_PAPER_WHITELIST.has(rel)) continue;
      const src = readFileSync(filePath, "utf8");
      const lines = src.split("\n");
      lines.forEach((line, idx) => {
        if (forbiddenRulePattern.test(line)) {
          violations.push(`${rel}:${idx + 1} -> ${line.trim()}`);
        }
        forbiddenRulePattern.lastIndex = 0;
      });
    }

    expect(violations, `教师端非书写区发现禁用纸面规则:\n${violations.join("\n")}`).toEqual([]);
  });

  it("禁止在教师端通过 stock=\"index-card\"、stock=\"ledger\" 或 <FlipCardFront> 隐式渲染横线/账簿底纹", () => {
    const violations: string[] = [];

    for (const filePath of teacherFiles) {
      const rel = relative(TEACHER_DIR, filePath);
      if (TEACHER_RULED_PAPER_WHITELIST.has(rel)) continue;
      const src = readFileSync(filePath, "utf8");

      for (const { tag, line } of extractOpeningTags(src, "Paper")) {
        const hasIndexCardStock = /\bstock\s*=\s*["']index-card["']/.test(tag);
        const hasLedgerStock = /\bstock\s*=\s*["'](?:ledger|check|pad)["']/.test(tag);
        const hasExplicitNone = /\brules\s*=\s*["']none["']/.test(tag);
        if (hasLedgerStock) {
          violations.push(`${rel}:${line} <Paper> 禁止使用隐式账簿/横线纸材 (stock="ledger"/"check"/"pad")`);
        } else if (hasIndexCardStock && !hasExplicitNone) {
          violations.push(`${rel}:${line} <Paper stock="index-card"> 缺少显式 rules="none"`);
        }
      }

      for (const { tag, line } of extractOpeningTags(src, "FlipCardFront")) {
        const hasExplicitNone = /\brules\s*=\s*["']none["']/.test(tag);
        if (!hasExplicitNone) {
          violations.push(`${rel}:${line} <FlipCardFront> 默认使用 index-card，必须显式声明 rules="none"`);
        }
      }
    }

    expect(violations, `教师端发现隐式横线/账簿底纹泄漏:\n${violations.join("\n")}`).toEqual([]);
  });

  it("禁止在教师端组件中残留原生 Tailwind 状态色类名，统一使用 looseleaf.css 语义色彩令牌", () => {
    const hardcodedTailwindColorPattern =
      /\b(?:bg|text|border|ring)-(?:amber|emerald|rose|sky|blue)-\d{2,3}(?:\/\d{1,3})?\b/g;
    const violations: string[] = [];

    for (const filePath of teacherFiles) {
      const rel = relative(TEACHER_DIR, filePath);
      const src = readFileSync(filePath, "utf8");
      const lines = src.split("\n");
      lines.forEach((line, idx) => {
        const matches = line.match(hardcodedTailwindColorPattern);
        if (matches && matches.length > 0) {
          violations.push(`${rel}:${idx + 1} [${matches.join(", ")}] -> ${line.trim()}`);
        }
      });
    }

    expect(violations, `教师端发现原生 Tailwind 硬编码状态色:\n${violations.join("\n")}`).toEqual([]);
  });

  it("共享组件 IndexCard 默认收口为无横线规则（rules=\"none\"），显式传入 rules=\"index\" 仍可按需启用", () => {
    const defaultHtml = renderToStaticMarkup(
      createElement(IndexCard, { seed: "gate-default-clean" }, "无横线默认卡片"),
    );
    const explicitIndexHtml = renderToStaticMarkup(
      createElement(IndexCard, { seed: "gate-explicit-index", rules: "index" }, "显式索引卡横线"),
    );

    expect(defaultHtml).not.toContain('data-slot="paper-rules"');
    expect(explicitIndexHtml).toContain('data-slot="paper-rules"');
  });
});
