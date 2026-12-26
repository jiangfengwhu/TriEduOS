package ai

import (
	"context"
	"fmt"
	"strings"
	"time"
)

// MockAIProvider provides a deterministic, zero-external-dependency local fallback AI engine.
type MockAIProvider struct{}

func NewMockAIProvider() *MockAIProvider {
	return &MockAIProvider{}
}

func (p *MockAIProvider) ID() ProviderID     { return ProviderMock }
func (p *MockAIProvider) Name() string       { return "TriEduOS Local Dev AI (Fallback)" }
func (p *MockAIProvider) Mode() string       { return "local-fallback" }
func (p *MockAIProvider) DefaultModel() string { return "triedu-k12-dev-v1" }
func (p *MockAIProvider) Capabilities() ProviderCapabilities {
	return ProviderCapabilities{
		Chat:             true,
		Streaming:        true,
		SystemPrompt:     true,
		MaxContextTokens: 8192,
		ToolCalling:      false,
		StructuredOutput: false,
		Vision:           false,
	}
}
func (p *MockAIProvider) IsConfigured() bool                       { return true }
func (p *MockAIProvider) IsConfiguredForRequest(_, _ string) bool  { return true }
func (p *MockAIProvider) GetStatus(isDefault bool) ProviderStatus {
	return buildProviderStatus(
		p,
		isDefault,
		"Always available for local development and safe fallback",
		"Always available for local development and safe fallback",
	)
}

func (p *MockAIProvider) Chat(_ context.Context, req ChatRequest) (InvocationResult, error) {
	locale := req.Locale
	if locale != "en" {
		locale = "zh-CN"
	}
	role := req.Role
	if role != "teacher" && role != "parent" {
		role = "student"
	}

	lastUser := ""
	for i := len(req.Messages) - 1; i >= 0; i-- {
		if req.Messages[i].Role == "user" {
			lastUser = strings.TrimSpace(req.Messages[i].Content)
			break
		}
	}

	model := strings.TrimSpace(req.Model)
	if model == "" {
		model = p.DefaultModel()
	}

	if len(req.Tools) > 0 && req.ToolChoice != "none" {
		plan := BuildMockReactPlanWithContext(req.Messages, req.Tools, req.ToolChoice, locale, req.AgentContext)
		res := buildInvocationResult(plan.Reply, model, req.Messages, 0, 0, 0, plan.ToolCalls, plan.FinishReason)
		res.UsedReactFallback = true
		return res, nil
	}

	reply := buildMockReply(lastUser, role, locale)
	return buildInvocationResult(reply, model, req.Messages, 0, 0, 0, nil, "stop"), nil
}

func (p *MockAIProvider) ChatStream(ctx context.Context, req ChatRequest, onDelta DeltaCallback) (InvocationResult, error) {
	streamStartedAt := time.Now()
	res, err := p.Chat(ctx, req)
	if err != nil {
		return InvocationResult{}, err
	}
	var ttftMs int64
	EmitTextInChunks(ctx, res.Reply, 24, func(chunk string) {
		if ttftMs == 0 && chunk != "" {
			ttftMs = elapsedTTFTMs(streamStartedAt)
		}
		if onDelta != nil {
			onDelta(chunk)
		}
	})
	res.TTFTMs = ttftMs
	res.IsEstimated = true
	return res, nil
}

func buildMockReply(prompt, role, locale string) string {
	topic := prompt
	if topic == "" {
		if locale == "en" {
			topic = "your K12 workflow"
		} else {
			topic = "课堂学习任务"
		}
	}

	if locale == "en" {
		switch role {
		case "teacher":
			return strings.Join([]string{
				"[TriEduOS Teacher Copilot — Dev Fallback]",
				fmt.Sprintf(`Lesson & Teaching Plan for: "%s"`, topic),
				"1. Learning Objective: Align core concepts with Grade 8 K12 curriculum standards.",
				"2. 45-Min Class Flow: Warm-up (5m) -> Guided Discovery (15m) -> Interactive Practice (15m) -> Exit Ticket & Reflection (10m).",
				"3. Differentiated Homework: Provide 2 foundational problems + 1 real-world extension prompt.",
			}, "\n")
		case "parent":
			return strings.Join([]string{
				"[TriEduOS Parent Insights — Dev Fallback]",
				fmt.Sprintf(`Guidance on: "%s"`, topic),
				"• Current Progress: Your child has strong momentum in Mathematics (94/100 on the latest unit) and steady attendance.",
				"• Home Support Tip: Spend 15 minutes reviewing worked examples together and encourage explaining the steps out loud.",
			}, "\n")
		default:
			return strings.Join([]string{
				"[TriEduOS AI Tutor — Dev Fallback]",
				fmt.Sprintf(`Great question about "%s"! Let's break it down step by step:`, topic),
				"1. Identify the known quantities and the goal of the problem.",
				"2. Write down the key formula or rule (e.g., y = kx + b for linear functions).",
				"3. Substitute values carefully and verify your result with a quick sanity check.",
				"Would you like a practice problem to test your understanding?",
			}, "\n")
		}
	}

	switch role {
	case "teacher":
		return strings.Join([]string{
			"【TriEduOS 教师备课助手 · 本地开发模式】",
			fmt.Sprintf("围绕「%s」生成的 45 分钟教学设计建议：", topic),
			"1. 教学目标：紧扣小初高新课标核心素养，突出概念建构与迁移应用。",
			"2. 课堂节奏：情境导入（5分钟）→ 探究推导（15分钟）→ 分层演练（15分钟）→ 课堂小结与随堂检测（10分钟）。",
			"3. 分层作业建议：基础巩固题 2 道 + 生活情境拓展题 1 道，可一键发布至班级作业中心。",
		}, "\n")
	case "parent":
		return strings.Join([]string{
			"【TriEduOS 家校成长助手 · 本地开发模式】",
			fmt.Sprintf("关于「%s」的伴学建议：", topic),
			"• 学情亮点：孩子近期数学测验表现优秀（94分），课堂参与度高。",
			"• 家庭陪伴建议：建议每天安排 15 分钟错题复盘，让孩子用“小老师”的方式复述解题思路，效果更佳。",
		}, "\n")
	default:
		return strings.Join([]string{
			"【TriEduOS AI 学习导师 · 本地开发模式】",
			fmt.Sprintf("很棒的问题！关于「%s」，我们按 3 步来拆解：", topic),
			"1. 审题定位：先圈出已知条件与最终要求解的目标量。",
			"2. 关联公式：回忆对应知识点（例如一次函数 y = kx + b 中斜率 k 与截距 b 的含义）。",
			"3. 代入验算：一步步代入计算，并将结果带回原题检验合理性。",
			"需要我为你出一道同类型的巩固练习题吗？",
		}, "\n")
	}
}
