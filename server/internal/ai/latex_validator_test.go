package ai

import (
	"strings"
	"testing"
)

func TestExtractLaTeXBlocks_SkipsCodeBlocksAndCurrency(t *testing.T) {
	text := "商品价格是 $50，请运行如下脚本：\n```bash\necho $HOME\nawk '{print $1}'\n```\n行内代码 `$PATH` 不应误报，真正公式是 $a^2 + b^2 = c^2$ 和 \\(x + y = 3\\)。"
	blocks, issues := ExtractLaTeXBlocks(text)
	if len(issues) != 0 {
		t.Fatalf("expected zero delimiter issues for code-block/currency text, got %+v", issues)
	}
	if len(blocks) != 2 {
		t.Fatalf("expected 2 math blocks, got %d (%+v)", len(blocks), blocks)
	}
	if blocks[0].Body != "a^2 + b^2 = c^2" || blocks[1].Body != "x + y = 3" {
		t.Fatalf("unexpected extracted blocks: %+v", blocks)
	}
}

func TestValidateAndRepairLaTeX_RepairsBracketDelimitersWithoutDollar(t *testing.T) {
	inInline := `设方程为 \(x^2 - 5x + 6 = 0`
	fixedInline, repaired := ValidateAndRepairLaTeX(inInline)
	if !repaired {
		t.Fatalf("expected unclosed \\( to be repaired even when text has no '$'")
	}
	if !strings.HasSuffix(fixedInline, `\)`) {
		t.Fatalf("expected repaired inline bracket math to end with \\), got %q", fixedInline)
	}
	if HasUnbalancedLaTeX(fixedInline) {
		t.Fatalf("repaired inline bracket math still unbalanced: %q", fixedInline)
	}

	inDisplay := `推导如下：\[\frac{a+b}{2}`
	fixedDisplay, repairedDisplay := ValidateAndRepairLaTeX(inDisplay)
	if !repairedDisplay {
		t.Fatalf("expected unclosed \\[ to be repaired even when text has no '$'")
	}
	if !strings.HasSuffix(fixedDisplay, `\]`) {
		t.Fatalf("expected repaired display bracket math to end with \\], got %q", fixedDisplay)
	}
	if HasUnbalancedLaTeX(fixedDisplay) {
		t.Fatalf("repaired display bracket math still unbalanced: %q", fixedDisplay)
	}

	// Code block with unclosed \( must remain untouched.
	inCode := "```\n\\(x + 1\n```"
	fixedCode, repairedCode := ValidateAndRepairLaTeX(inCode)
	if repairedCode || fixedCode != inCode {
		t.Fatalf("expected code block content untouched, got repaired=%v text=%q", repairedCode, fixedCode)
	}
}
