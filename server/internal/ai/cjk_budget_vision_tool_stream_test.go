package ai

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
)

func TestEstimateTokens_CJKMixedAndEnglish(t *testing.T) {
	if got := EstimateTokens(""); got != 0 {
		t.Fatalf("空字符串估算应为 0，实际为 %d", got)
	}

	// 纯中文：100 个汉字应估算为 100 tokens，消除旧版 ~29 tokens 的 3.5 倍低估
	zhText := strings.Repeat("二次函数顶点坐标公式推导", 10) // 120 汉字
	zhTokens := EstimateTokens(zhText)
	if zhTokens < 100 || zhTokens > 140 {
		t.Fatalf("纯中文 120 字估算应在 [100, 140] 安全区间，实际为 %d", zhTokens)
	}

	// 纯英文：保持约 chars / 3.5 的轻量级估算
	enText := "Solve the quadratic equation x^2 - 4x + 3 = 0 step by step." // 59 ASCII chars -> ceil(59/3.5)=17
	enTokens := EstimateTokens(enText)
	if enTokens != 17 {
		t.Fatalf("纯英文估算期望 17，实际为 %d", enTokens)
	}

	// 中英混排 + 全角标点：9 汉字 + 2 全角标点 + 21 ASCII -> ceil(11 + 6) = 17
	mixed := "求函数（y = x^2 - 4x + 3）的顶点坐标"
	mixedTokens := EstimateTokens(mixed)
	if mixedTokens < 15 || mixedTokens > 22 {
		t.Fatalf("中英混排估算异常，期望在 [15, 22]，实际为 %d", mixedTokens)
	}
}

func TestTruncateMessageTextHeadTail_StrictTokenConvergence(t *testing.T) {
	cases := []struct {
		name string
		text string
	}{
		{
			name: "纯中文长教案",
			text: strings.Repeat("本节课通过探究二次函数图像平移规律引导学生掌握顶点式推导过程。", 40),
		},
		{
			name: "头尾中文中段英文极端混排",
			text: strings.Repeat("高密度中文开头段落", 40) + strings.Repeat("english middle padding words ", 120) + strings.Repeat("高密度中文结尾总结", 40),
		},
		{
			name: "纯英文长文本",
			text: strings.Repeat("Quadratic functions and parabola vertex derivation examples. ", 80),
		},
	}

	budgets := []int{300, 120, 50, 20, 10, 5, 1, 0}
	for _, tc := range cases {
		for _, budget := range budgets {
			out := truncateMessageTextHeadTail(tc.text, budget)
			gotTokens := EstimateTokens(out)
			if gotTokens > budget {
				t.Fatalf("[%s] budget=%d: 截断后估算 Token=%d 超过预算上限 (out=%q)", tc.name, budget, gotTokens, out)
			}
			if budget >= 50 && !strings.Contains(out, "truncated") {
				t.Fatalf("[%s] budget=%d: 预期包含截断提示标记，实际为 %q", tc.name, budget, out)
			}
		}
	}
}

func TestEstimatePromptTokens_AlignedWithContextBudgetForImages(t *testing.T) {
	msgText := Message{Role: "user", Content: "请分析这道几何题的辅助线作法"}
	msgWithImg := Message{
		Role:         "user",
		Content:      "请分析这道几何题的辅助线作法",
		ImageDataURL: testSamplePNGDataURL,
	}

	basePrompt := EstimatePromptTokens([]Message{msgText})
	imgPrompt := EstimatePromptTokens([]Message{msgWithImg})
	if imgPrompt-basePrompt != EstimatedImageTokens {
		t.Fatalf("EstimatePromptTokens 应为图片计入 %d tokens，实际差值为 %d", EstimatedImageTokens, imgPrompt-basePrompt)
	}

	// 与 context_budget.go 的 estimateSingleMessageTokens 口径对齐（仅相差每条消息固定 4 tokens 帧开销）
	singleTokens := estimateSingleMessageTokens(msgWithImg)
	if singleTokens != imgPrompt+4 {
		t.Fatalf("estimateSingleMessageTokens (%d) 与 EstimatePromptTokens+4 (%d) 口径不一致", singleTokens, imgPrompt+4)
	}
}

func TestBuildReactPromptMessages_PreservesImageDataURL(t *testing.T) {
	tools := []ToolDefinition{
		{
			Name:        "search_knowledge",
			Description: "检索知识点",
			Parameters:  ToolParameterSchema{Type: "object"},
		},
	}
	msgs := []Message{
		{Role: "system", Content: "你是 K12 助教"},
		{Role: "user", Content: "请看这道拍照题目并帮我检索知识点", ImageDataURL: testSamplePNGDataURL},
		{Role: "assistant", Content: "我来先查一下相关知识点"},
	}

	converted := BuildReactPromptMessages(msgs, tools, "auto")
	foundUserWithImage := false
	for _, m := range converted {
		if m.Role == "user" && strings.Contains(m.Content, "拍照题目") {
			if m.ImageDataURL != testSamplePNGDataURL {
				t.Fatalf("ReAct 降级消息丢失 ImageDataURL: got=%q want=%q", m.ImageDataURL, testSamplePNGDataURL)
			}
			foundUserWithImage = true
		}
	}
	if !foundUserWithImage {
		t.Fatalf("未在转换后的 ReAct 消息中找到带图用户消息: %+v", converted)
	}
}

func TestCheckVisionSupport_BYOKTextOnlyBlockedAndCustomGatewayAllowed(t *testing.T) {
	ctx := context.Background()
	reg := NewRegistry(config.AIConfig{DefaultProvider: string(ProviderMock)}, nil)

	t.Run("拦截已知纯文本 BYOK 模型", func(t *testing.T) {
		textOnlyModels := []string{
			"deepseek-chat",
			"deepseek-reasoner",
			"deepseek/deepseek-r1",
			"gpt-3.5-turbo",
			"qwen-max",
			"qwen2.5-72b-instruct",
			"glm-4-flash",
		}
		for _, m := range textOnlyModels {
			err := reg.CheckVisionSupport(ctx, "", "sk-byok-key", "https://api.deepseek.com/v1", m)
			if err == nil {
				t.Fatalf("预期拦截已知纯文本 BYOK 模型 %q，但返回 nil", m)
			}
			if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Code != "VISION_NOT_SUPPORTED" {
				t.Fatalf("模型 %q 预期返回 VISION_NOT_SUPPORTED，实际为 %v", m, err)
			}
		}
	})

	t.Run("默认 Provider 配置为纯文本模型时内联 BYOK 亦拦截", func(t *testing.T) {
		textReg := NewRegistry(config.AIConfig{
			DefaultProvider: "openai",
			OpenAIModel:     "gpt-3.5-turbo",
		}, nil)
		if err := textReg.CheckVisionSupport(ctx, "", "sk-inline-byok", ""); err == nil {
			t.Fatalf("预期默认模型为 gpt-3.5-turbo 时拦截识图请求")
		}
	})

	t.Run("放行未知自定义多模态网关与已知多模态模型", func(t *testing.T) {
		allowedCases := []struct {
			provider ProviderID
			baseURL  string
			model    string
		}{
			{"", "https://vlm-gateway.example.com/v1", ""},
			{"", "https://vlm-gateway.example.com/v1", "my-custom-vlm-7b"},
			{ProviderCustom, "https://vlm-gateway.example.com/v1", "qwen-vl-max"},
			{"", "https://api.example.com/v1", "deepseek-vl2"},
			{"", "https://api.example.com/v1", "glm-4v-plus"},
			{ProviderOpenAI, "", "gpt-4o-mini"},
		}
		for _, tc := range allowedCases {
			if err := reg.CheckVisionSupport(ctx, tc.provider, "sk-byok-key", tc.baseURL, tc.model); err != nil {
				t.Fatalf("预期放行多模态/未知自定义网关 (%+v)，但返回错误: %v", tc, err)
			}
		}
	})
}

func TestOpenAI_ToolStreamLeadingTextBufferingAndImmediateWithoutTools(t *testing.T) {
	t.Run("先输出前导过渡语再返回 tool_calls 时实时透传并通过结构化阶段事件分隔", func(t *testing.T) {
		var step atomic.Int32
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			n := step.Add(1)
			w.Header().Set("Content-Type", "text/event-stream")
			flusher, _ := w.(http.Flusher)
			if n == 1 {
				_, _ = fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"好的，我先帮您查询课表...\"}}]}\n\n")
				flusher.Flush()
				_, _ = fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call_1\",\"type\":\"function\",\"function\":{\"name\":\"get_timetable\",\"arguments\":\"{\\\"day\\\":\\\"Mon\\\"}\"}}]},\"finish_reason\":\"tool_calls\"}]}\n\n")
				flusher.Flush()
				_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
				flusher.Flush()
				return
			}
			_, _ = fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"周一第一节是\"}}]}\n\n")
			flusher.Flush()
			_, _ = fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"八年级数学。\"},\"finish_reason\":\"stop\"}]}\n\n")
			flusher.Flush()
			_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
			flusher.Flush()
		}))
		defer srv.Close()

		reg := NewRegistry(config.AIConfig{
			DefaultProvider: "openai",
			OpenAIAPIKey:    "sk-test",
			OpenAIBaseURL:   srv.URL,
			OpenAIModel:     "gpt-4o-mini",
		}, srv.Client())

		var leadingDeltas []string
		var finalDeltas []string
		sawTransition := false
		var transitionTools []ToolCall
		resp, err := reg.ChatWithToolsStream(context.Background(), ChatRequest{
			Provider:      ProviderOpenAI,
			AllowFallback: new(false),
			Messages:      []Message{{Role: "user", Content: "查一下周一课表"}},
			Tools:         []ToolDefinition{{Name: "get_timetable", Description: "查询课表", Parameters: ToolParameterSchema{Type: "object"}}},
		}, func(_ context.Context, tc ToolCall, _ int, _ string) (ToolExecutionOutcome, error) {
			if !sawTransition {
				t.Errorf("工具执行前应先收到 StreamStageToolTransition 结构化阶段事件")
			}
			if strings.Join(leadingDeltas, "") != "好的，我先帮您查询课表..." {
				t.Errorf("工具执行前应已实时透传前导思考文本，实际收到: %v", leadingDeltas)
			}
			return ToolExecutionOutcome{Output: "周一 08:00 八年级数学"}, nil
		}, func(delta string, meta StreamDeltaMeta) {
			if meta.Stage == StreamStageToolTransition {
				sawTransition = true
				transitionTools = meta.ToolCalls
				return
			}
			if !sawTransition {
				leadingDeltas = append(leadingDeltas, delta)
			} else {
				finalDeltas = append(finalDeltas, delta)
			}
		})
		if err != nil {
			t.Fatalf("ChatWithToolsStream 失败: %v", err)
		}
		if !sawTransition || len(transitionTools) != 1 || transitionTools[0].Name != "get_timetable" {
			t.Fatalf("结构化阶段事件异常: saw=%v tools=%+v", sawTransition, transitionTools)
		}
		if strings.Join(leadingDeltas, "") != "好的，我先帮您查询课表..." {
			t.Fatalf("前导文本异常: %v", leadingDeltas)
		}
		if strings.Join(finalDeltas, "") != "周一第一节是八年级数学。" || resp.Reply != "周一第一节是八年级数学。" {
			t.Fatalf("最终流式回复异常: finalDeltas=%q reply=%q", strings.Join(finalDeltas, ""), resp.Reply)
		}
	})

	t.Run("无文本输出前发生协议不支持错误时可同轮触发 ReAct 降级", func(t *testing.T) {
		var reactHits atomic.Int32
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			if _, hasTools := body["tools"]; hasTools {
				w.Header().Set("Content-Type", "text/event-stream")
				flusher, _ := w.(http.Flusher)
				_, _ = fmt.Fprint(w, "event: error\ndata: {\"error\":{\"message\":\"model does not support tools / function calling\"}}\n\n")
				flusher.Flush()
				return
			}
			reactHits.Add(1)
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"choices":[{"finish_reason":"stop","message":{"role":"assistant","content":"{\"type\":\"final\",\"reply\":\"ReAct 同轮降级成功\"}"}}]}`))
		}))
		defer srv.Close()

		reg := NewRegistry(config.AIConfig{
			DefaultProvider: "openai",
			OpenAIAPIKey:    "sk-test",
			OpenAIBaseURL:   srv.URL,
			OpenAIModel:     "compat-legacy",
		}, srv.Client())

		var deltas []string
		resp, err := reg.ChatWithToolsStream(context.Background(), ChatRequest{
			Provider:      ProviderOpenAI,
			AllowFallback: new(false),
			Messages:      []Message{{Role: "user", Content: "查课表"}},
			Tools:         []ToolDefinition{{Name: "get_timetable", Description: "查询课表", Parameters: ToolParameterSchema{Type: "object"}}},
		}, func(_ context.Context, _ ToolCall, _ int, _ string) (ToolExecutionOutcome, error) {
			return ToolExecutionOutcome{Output: "ok"}, nil
		}, func(delta string, _ StreamDeltaMeta) {
			if delta != "" {
				deltas = append(deltas, delta)
			}
		})
		if err != nil {
			t.Fatalf("预期同轮 ReAct 降级成功，实际报错: %v", err)
		}
		if reactHits.Load() != 1 {
			t.Fatalf("预期触发 1 次 ReAct 降级请求，实际为 %d", reactHits.Load())
		}
		if resp.Reply != "ReAct 同轮降级成功" || strings.Join(deltas, "") != "ReAct 同轮降级成功" {
			t.Fatalf("降级回复异常: reply=%q deltas=%v", resp.Reply, deltas)
		}
	})

	t.Run("产生有效输出前报错可触发跨厂商故障转移，已输出部分文本后禁止静默整段重试", func(t *testing.T) {
		badOpenAI := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/event-stream")
			flusher, _ := w.(http.Flusher)
			_, _ = fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"容我先想想...\"}}]}\n\n")
			flusher.Flush()
			_, _ = fmt.Fprint(w, "event: error\ndata: {\"error\":{\"message\":\"upstream overloaded\"}}\n\n")
			flusher.Flush()
		}))
		defer badOpenAI.Close()

		var backupHits atomic.Int32
		backupGemini := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			backupHits.Add(1)
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = fmt.Fprint(w, "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"Gemini 故障转移成功\"}]},\"finishReason\":\"STOP\"}]}\n\n")
		}))
		defer backupGemini.Close()

		reg := NewRegistryWithOptions(config.AIConfig{
			DefaultProvider: "openai",
			OpenAIAPIKey:    "sk-openai",
			OpenAIBaseURL:   badOpenAI.URL,
			GeminiAPIKey:    "gm-backup",
			GeminiBaseURL:   backupGemini.URL,
		}, badOpenAI.Client(), RegistryOptions{
			RetryPolicy:   &RetryPolicy{MaxRetries: 0, BaseBackoff: time.Millisecond, MaxBackoff: time.Millisecond},
			FallbackOrder: []ProviderID{ProviderGemini},
		})

		var deltas []string
		_, err := reg.ChatWithToolsStream(context.Background(), ChatRequest{
			Provider:      ProviderOpenAI,
			AllowFallback: new(true),
			Messages:      []Message{{Role: "user", Content: "分析一下学习进度"}},
			Tools:         []ToolDefinition{{Name: "get_stats", Description: "查询学情", Parameters: ToolParameterSchema{Type: "object"}}},
		}, func(_ context.Context, _ ToolCall, _ int, _ string) (ToolExecutionOutcome, error) {
			return ToolExecutionOutcome{Output: "ok"}, nil
		}, func(delta string, _ StreamDeltaMeta) {
			if delta != "" {
				deltas = append(deltas, delta)
			}
		})
		if err == nil {
			t.Fatalf("已向客户端输出部分文本后中途报错，应返回错误并禁止静默整段降级")
		}
		if backupHits.Load() != 0 {
			t.Fatalf("已输出部分文本后不应触发备选厂商整段重试，实际 backupHits=%d", backupHits.Load())
		}
		if strings.Join(deltas, "") != "容我先想想..." {
			t.Fatalf("流中断时应保留已实时输出的部分内容，实际=%v", deltas)
		}
	})

	t.Run("无工具定义或 ToolChoice=none 时保持即时逐帧发射", func(t *testing.T) {
		for _, tc := range []struct {
			name       string
			tools      []ToolDefinition
			toolChoice any
		}{
			{name: "无工具定义", tools: nil, toolChoice: nil},
			{name: "ToolChoice=none", tools: []ToolDefinition{{Name: "noop", Parameters: ToolParameterSchema{Type: "object"}}}, toolChoice: "none"},
		} {
			t.Run(tc.name, func(t *testing.T) {
				releaseSecondFrame := make(chan struct{})
				firstDeltaSeen := make(chan string, 1)

				srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					w.Header().Set("Content-Type", "text/event-stream")
					flusher, _ := w.(http.Flusher)
					_, _ = fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"首帧\"}}]}\n\n")
					flusher.Flush()
					select {
					case <-releaseSecondFrame:
					case <-time.After(2 * time.Second):
					}
					_, _ = fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"尾帧\"},\"finish_reason\":\"stop\"}]}\n\n")
					flusher.Flush()
					_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
					flusher.Flush()
				}))
				defer srv.Close()

				reg := NewRegistry(config.AIConfig{
					DefaultProvider: "openai",
					OpenAIAPIKey:    "sk-test",
					OpenAIBaseURL:   srv.URL,
				}, srv.Client())

				var all []string
				done := make(chan error, 1)
				go func() {
					_, err := reg.ChatStream(context.Background(), ChatRequest{
						Provider:      ProviderOpenAI,
						AllowFallback: new(false),
						Messages:      []Message{{Role: "user", Content: "hi"}},
						Tools:         tc.tools,
						ToolChoice:    tc.toolChoice,
					}, func(delta string, _ StreamDeltaMeta) {
						all = append(all, delta)
						if delta == "首帧" {
							select {
							case firstDeltaSeen <- delta:
							default:
							}
						}
					})
					done <- err
				}()

				// 必须在服务端发送第二帧之前即收到首帧，证明无缓冲即时发射
				select {
				case <-firstDeltaSeen:
					close(releaseSecondFrame)
				case <-time.After(1 * time.Second):
					close(releaseSecondFrame)
					t.Fatalf("[%s] 预期首帧在流结束前即时发射，但超时未收到", tc.name)
				}

				if err := <-done; err != nil {
					t.Fatalf("[%s] ChatStream 失败: %v", tc.name, err)
				}
				if strings.Join(all, "") != "首帧尾帧" {
					t.Fatalf("[%s] 汇总内容异常: %v", tc.name, all)
				}
			})
		}
	})
}

func TestAnthropic_ChatStreamToolUseAndUnifiedRegistryRouting(t *testing.T) {
	var step atomic.Int32
	var sawStreamFlags []bool

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		isStream, _ := body["stream"].(bool)
		sawStreamFlags = append(sawStreamFlags, isStream)

		n := step.Add(1)
		w.Header().Set("Content-Type", "text/event-stream")
		flusher, _ := w.(http.Flusher)
		if n == 1 {
			_, _ = fmt.Fprint(w, "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"usage\":{\"input_tokens\":40}}}\n\n")
			_, _ = fmt.Fprint(w, "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"text\",\"text\":\"\"}}\n\n")
			_, _ = fmt.Fprint(w, "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"我先查一下成绩\"}}\n\n")
			_, _ = fmt.Fprint(w, "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":1,\"content_block\":{\"type\":\"tool_use\",\"id\":\"toolu_01\",\"name\":\"get_grade\",\"input\":{}}}\n\n")
			_, _ = fmt.Fprint(w, "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":1,\"delta\":{\"type\":\"input_json_delta\",\"partial_json\":\"{\\\"studentId\\\":\"}}\n\n")
			_, _ = fmt.Fprint(w, "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":1,\"delta\":{\"type\":\"input_json_delta\",\"partial_json\":\"\\\"stu-9\\\"}\"}}\n\n")
			_, _ = fmt.Fprint(w, "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"tool_use\"},\"usage\":{\"output_tokens\":22}}\n\n")
			_, _ = fmt.Fprint(w, "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n")
			flusher.Flush()
			return
		}
		_, _ = fmt.Fprint(w, "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"usage\":{\"input_tokens\":60}}}\n\n")
		_, _ = fmt.Fprint(w, "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"数学成绩为 \"}}\n\n")
		_, _ = fmt.Fprint(w, "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"92 分。\"}}\n\n")
		_, _ = fmt.Fprint(w, "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"},\"usage\":{\"output_tokens\":10}}\n\n")
		_, _ = fmt.Fprint(w, "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n")
		flusher.Flush()
	}))
	defer srv.Close()

	reg := NewRegistry(config.AIConfig{
		DefaultProvider:  "anthropic",
		AnthropicAPIKey:  "sk-ant-test",
		AnthropicBaseURL: srv.URL,
		AnthropicModel:   "claude-3-5-sonnet-latest",
	}, srv.Client())

	var leadingDeltas, finalDeltas []string
	var sawTransition bool
	var capturedTC ToolCall
	resp, err := reg.ChatWithToolsStream(context.Background(), ChatRequest{
		Provider:      ProviderAnthropic,
		AllowFallback: new(false),
		Messages:      []Message{{Role: "user", Content: "查一下 stu-9 的成绩"}},
		Tools:         []ToolDefinition{{Name: "get_grade", Description: "查询成绩", Parameters: ToolParameterSchema{Type: "object"}}},
	}, func(_ context.Context, tc ToolCall, _ int, _ string) (ToolExecutionOutcome, error) {
		capturedTC = tc
		if !sawTransition {
			t.Errorf("Anthropic 工具调用前应发射 StreamStageToolTransition 阶段事件")
		}
		if strings.Join(leadingDeltas, "") != "我先查一下成绩" {
			t.Errorf("Anthropic 工具调用前导文本应实时透传，实际: %v", leadingDeltas)
		}
		return ToolExecutionOutcome{Output: `{"score":92}`}, nil
	}, func(delta string, meta StreamDeltaMeta) {
		if meta.Stage == StreamStageToolTransition {
			sawTransition = true
			return
		}
		if !sawTransition {
			leadingDeltas = append(leadingDeltas, delta)
		} else {
			finalDeltas = append(finalDeltas, delta)
		}
	})
	if err != nil {
		t.Fatalf("Anthropic ChatWithToolsStream 失败: %v", err)
	}
	if len(sawStreamFlags) != 2 || !sawStreamFlags[0] || !sawStreamFlags[1] {
		t.Fatalf("预期 Anthropic 工具轮次均走 stream=true，实际: %v", sawStreamFlags)
	}
	if capturedTC.ID != "toolu_01" || capturedTC.Name != "get_grade" || capturedTC.Arguments["studentId"] != "stu-9" {
		t.Fatalf("Anthropic 流式解析 ToolCall 异常: %+v", capturedTC)
	}
	if strings.Join(finalDeltas, "") != "数学成绩为 92 分。" || resp.Reply != "数学成绩为 92 分。" {
		t.Fatalf("Anthropic 最终回复异常: finalDeltas=%v reply=%q", finalDeltas, resp.Reply)
	}
}

func TestGemini_ChatStreamFunctionCallAnd400StructuredFallback(t *testing.T) {
	t.Run("流式解析 FunctionCall 并通过 registry 走流式路由", func(t *testing.T) {
		var step atomic.Int32
		var sawStreamPaths []string

		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			sawStreamPaths = append(sawStreamPaths, r.URL.Path+"?"+r.URL.RawQuery)
			n := step.Add(1)
			w.Header().Set("Content-Type", "text/event-stream")
			flusher, _ := w.(http.Flusher)
			if n == 1 {
				_, _ = fmt.Fprint(w, "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"准备查询错题\"}]}}]}\n\n")
				_, _ = fmt.Fprint(w, "data: {\"candidates\":[{\"content\":{\"parts\":[{\"functionCall\":{\"name\":\"list_mistakes\",\"args\":{\"subject\":\"数学\",\"limit\":3}}}]},\"finishReason\":\"STOP\"}],\"usageMetadata\":{\"promptTokenCount\":30,\"candidatesTokenCount\":12,\"totalTokenCount\":42}}\n\n")
				flusher.Flush()
				return
			}
			_, _ = fmt.Fprint(w, "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"近期共有 3 道\"}]}}]}\n\n")
			_, _ = fmt.Fprint(w, "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"数学错题。\"}]},\"finishReason\":\"STOP\"}]}\n\n")
			flusher.Flush()
		}))
		defer srv.Close()

		reg := NewRegistry(config.AIConfig{
			DefaultProvider: "gemini",
			GeminiAPIKey:    "gem-test",
			GeminiBaseURL:   srv.URL,
			GeminiModel:     "gemini-2.5-flash",
		}, srv.Client())

		var leadingDeltas, finalDeltas []string
		var sawTransition bool
		var capturedTC ToolCall
		resp, err := reg.ChatWithToolsStream(context.Background(), ChatRequest{
			Provider:      ProviderGemini,
			AllowFallback: new(false),
			Messages:      []Message{{Role: "user", Content: "查一下数学错题"}},
			Tools:         []ToolDefinition{{Name: "list_mistakes", Description: "查询错题", Parameters: ToolParameterSchema{Type: "object"}}},
		}, func(_ context.Context, tc ToolCall, _ int, _ string) (ToolExecutionOutcome, error) {
			capturedTC = tc
			if !sawTransition {
				t.Errorf("Gemini 工具调用前应发射 StreamStageToolTransition 阶段事件")
			}
			if strings.Join(leadingDeltas, "") != "准备查询错题" {
				t.Errorf("Gemini 工具调用前导文本应实时透传，实际: %v", leadingDeltas)
			}
			return ToolExecutionOutcome{Output: `{"count":3}`}, nil
		}, func(delta string, meta StreamDeltaMeta) {
			if meta.Stage == StreamStageToolTransition {
				sawTransition = true
				return
			}
			if !sawTransition {
				leadingDeltas = append(leadingDeltas, delta)
			} else {
				finalDeltas = append(finalDeltas, delta)
			}
		})
		if err != nil {
			t.Fatalf("Gemini ChatWithToolsStream 失败: %v", err)
		}
		if len(sawStreamPaths) != 2 {
			t.Fatalf("预期 2 次流式请求，实际 %d", len(sawStreamPaths))
		}
		for i, p := range sawStreamPaths {
			if !strings.Contains(p, ":streamGenerateContent") {
				t.Fatalf("第 %d 步未走 Gemini 流式端点: %s", i+1, p)
			}
		}
		if capturedTC.Name != "list_mistakes" || capturedTC.Arguments["subject"] != "数学" {
			t.Fatalf("Gemini 流式解析 FunctionCall 异常: %+v", capturedTC)
		}
		if strings.Join(finalDeltas, "") != "近期共有 3 道数学错题。" || resp.Reply != "近期共有 3 道数学错题。" {
			t.Fatalf("Gemini 最终回复异常: finalDeltas=%v reply=%q", finalDeltas, resp.Reply)
		}
	})

	t.Run("流式连接收到 400 且包含 responseMimeType/responseSchema 时自动剥离重试", func(t *testing.T) {
		var calls atomic.Int32
		var firstHadMime, firstHadSchema bool
		var secondHadMime, secondHadSchema bool

		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			n := calls.Add(1)
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			genCfg, _ := body["generationConfig"].(map[string]any)
			if n == 1 {
				_, firstHadMime = genCfg["responseMimeType"]
				_, firstHadSchema = genCfg["responseSchema"]
				w.WriteHeader(http.StatusBadRequest)
				_, _ = w.Write([]byte(`{"error":{"code":400,"message":"responseSchema is not supported on this endpoint"}}`))
				return
			}
			if genCfg != nil {
				_, secondHadMime = genCfg["responseMimeType"]
				_, secondHadSchema = genCfg["responseSchema"]
			}
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = fmt.Fprint(w, "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"{\\\"ok\\\":true}\"}]},\"finishReason\":\"STOP\"}]}\n\n")
		}))
		defer srv.Close()

		reg := NewRegistry(config.AIConfig{
			DefaultProvider: "gemini",
			GeminiAPIKey:    "gem-test",
			GeminiBaseURL:   srv.URL,
			GeminiModel:     "gemini-2.0-flash",
		}, srv.Client())

		var deltas []string
		resp, err := reg.ChatStream(context.Background(), ChatRequest{
			Provider:       ProviderGemini,
			AllowFallback:  new(false),
			ResponseFormat: "json_schema",
			JSONSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"ok": map[string]any{"type": "boolean"},
				},
			},
			Messages: []Message{{Role: "user", Content: "返回 JSON"}},
		}, func(delta string, _ StreamDeltaMeta) {
			deltas = append(deltas, delta)
		})
		if err != nil {
			t.Fatalf("预期 Gemini 流式 400 剥离重试成功，实际报错: %v", err)
		}
		if calls.Load() != 2 {
			t.Fatalf("预期共调用 2 次（首调 400 + 剥离重试 1 次），实际 %d 次", calls.Load())
		}
		if !firstHadMime || !firstHadSchema || secondHadMime || secondHadSchema {
			t.Fatalf("结构化参数剥离不符合预期: first=(%v,%v) second=(%v,%v)", firstHadMime, firstHadSchema, secondHadMime, secondHadSchema)
		}
		if resp.Reply != `{"ok":true}` || strings.Join(deltas, "") != `{"ok":true}` {
			t.Fatalf("重试后 SSE 消费结果异常: reply=%q deltas=%v", resp.Reply, deltas)
		}
	})
}
