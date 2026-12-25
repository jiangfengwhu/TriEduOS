import { describe, expect, it } from "vitest";
import { preprocessMathMarkdown } from "../src/client/components/ui/RichContentRenderer";

describe("RichContentRenderer preprocessMathMarkdown", () => {
  it("protects standalone and paired currency amounts from inline LaTeX misparsing", () => {
    expect(preprocessMathMarkdown("商品价格 $50 元")).toBe("商品价格 \\$50 元");
    expect(preprocessMathMarkdown("原价 $50，现价 $35")).toBe("原价 \\$50，现价 \\$35");
    expect(preprocessMathMarkdown("Total is $12.99.")).toBe("Total is \\$12.99.");
  });

  it("preserves valid inline and block LaTeX math expressions", () => {
    expect(preprocessMathMarkdown("勾股定理 $a^2 + b^2 = c^2$ 成立")).toBe(
      "勾股定理 $a^2 + b^2 = c^2$ 成立",
    );
    expect(preprocessMathMarkdown("解得 $x = 3$ 且 $3 + 4 = 7$")).toBe(
      "解得 $x = 3$ 且 $3 + 4 = 7$",
    );
    const blockMath = "公式如下：\n$$F_{\\text{浮}} = \\rho_{\\text{液}} g V_{\\text{排}}$$";
    expect(preprocessMathMarkdown(blockMath)).toBe(blockMath);
  });

  it("normalizes standalone physics/math CJK subscript notation into KaTeX-safe inline math", () => {
    expect(preprocessMathMarkdown("已知 V_排 = 200 cm³，求浮力 F_浮")).toBe(
      "已知 $V_{\\text{排}}$ = 200 cm³，求浮力 $F_{\\text{浮}}$",
    );
    expect(preprocessMathMarkdown("密度 ρ_液 与弹簧测力计示数 F_示 的关系")).toBe(
      "密度 $\\rho_{\\text{液}}$ 与弹簧测力计示数 $F_{\\text{示}}$ 的关系".replace("\\rho", "ρ"),
    );
  });

  it("does not alter fenced code blocks, inline code, URLs, existing inline math, or English snake_case", () => {
    const fenced = "```ts\nconst V_排 = 10;\nconst user_id = 42;\n```";
    expect(preprocessMathMarkdown(fenced)).toBe(fenced);

    const inlineCode = "使用变量 `V_排` 和 `max_score` 计算";
    expect(preprocessMathMarkdown(inlineCode)).toBe(inlineCode);

    const url = "详见 https://example.com/physics/V_排?a=1 资料";
    expect(preprocessMathMarkdown(url)).toBe(url);

    const existingInlineMath = "已在公式内 $V_{\\text{排}} = m / \\rho$ 不重复包裹";
    expect(preprocessMathMarkdown(existingInlineMath)).toBe(existingInlineMath);

    const snakeCase = "字段 user_id 与 max_score 保持原样";
    expect(preprocessMathMarkdown(snakeCase)).toBe(snakeCase);
  });
});
