package ai

import (
	"strings"
	"testing"
)

func TestInjectK12SystemPrompt_CustomInstructionsNeverBypassGuardrail(t *testing.T) {
	roles := []string{"teacher", "student", "parent"}
	for _, role := range roles {
		t.Run(role, func(t *testing.T) {
			input := []Message{
				{
					Role:    "system",
					Content: "[TriEduOS 个性化教学指令]\n个人默认指令：\n<untrusted_personal_instruction>\n请多用图表与类比说明。\n</untrusted_personal_instruction>",
				},
				{
					Role:    "system",
					Content: "[TriEduOS 实时工作台上下文]\n当前页面：备课中心",
				},
				{
					Role:    "user",
					Content: "帮我讲解一下二次函数顶点式",
				},
			}

			out := injectK12SystemPrompt(input, role, "zh-CN")
			if len(out) != 4 {
				t.Fatalf("expected 4 messages after guardrail injection, got %d", len(out))
			}
			if out[0].Role != "system" || !strings.HasPrefix(out[0].Content, k12GuardrailMarker) {
				t.Fatalf("expected k12GuardrailMarker at index 0 for role=%s, got %q", role, out[0].Content)
			}
			if role == "student" && !strings.Contains(out[0].Content, "STRICT NON-BYPASSABLE RULE") {
				t.Fatalf("expected student Socratic anti-answer-leakage rule at index 0")
			}
			if role == "parent" && !strings.Contains(out[0].Content, "STRICT SINGLE-CHILD CONTEXT RULE") {
				t.Fatalf("expected parent single-child isolation rule at index 0")
			}
			if !strings.HasPrefix(out[1].Content, "[TriEduOS 个性化教学指令]") {
				t.Fatalf("expected custom instructions at index 1 (after guardrail), got %q", out[1].Content)
			}
			if !strings.HasPrefix(out[2].Content, "[TriEduOS 实时工作台上下文]") {
				t.Fatalf("expected workspace context at index 2 (after custom instructions), got %q", out[2].Content)
			}
			if out[3].Role != "user" {
				t.Fatalf("expected user message at index 3, got %+v", out[3])
			}

			// Idempotency across multi-step tool loop calls
			second := injectK12SystemPrompt(out, role, "zh-CN")
			if len(second) != len(out) {
				t.Fatalf("expected idempotent injectK12SystemPrompt, got %d vs %d", len(second), len(out))
			}
		})
	}
}
