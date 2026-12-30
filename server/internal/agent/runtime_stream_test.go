package agent

import (
	"context"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

func TestRuntimeDeltaPubSub_ConcurrentSafetyAndCleanup(t *testing.T) {
	rt := &RuntimeService{}

	const runID = "arun_stream_test_1"
	ch1, unsub1 := rt.SubscribeRunDeltaStream(runID)
	ch2, unsub2 := rt.SubscribeRunDeltaStream(runID)

	var wg sync.WaitGroup
	received1 := make([]RunDeltaStreamEvent, 0, 10)
	received2 := make([]RunDeltaStreamEvent, 0, 10)

	wg.Add(2)
	go func() {
		defer wg.Done()
		for ev := range ch1 {
			received1 = append(received1, ev)
			if len(received1) == 5 {
				return
			}
		}
	}()
	go func() {
		defer wg.Done()
		for ev := range ch2 {
			received2 = append(received2, ev)
			if len(received2) == 5 {
				return
			}
		}
	}()

	for i := 1; i <= 5; i++ {
		rt.publishRunDelta(runID, RunDeltaEvent{
			RunID:    runID,
			Delta:    "chunk",
			Provider: "mock",
			Model:    "mock-v1",
		})
	}

	done := make(chan struct{})
	go func() {
		wg.Wait()
		close(done)
	}()

	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for delta subscribers")
	}

	if len(received1) != 5 || len(received2) != 5 {
		t.Fatalf("expected 5 delta events per subscriber, got %d and %d", len(received1), len(received2))
	}

	// Unsubscribe cleans up internal maps cleanly and is idempotent
	unsub1()
	unsub1()
	unsub2()

	bus := rt.getEventBus()
	bus.mu.Lock()
	remaining := len(bus.deltaSubs[runID])
	bus.mu.Unlock()
	if remaining != 0 {
		t.Fatalf("expected 0 remaining delta subscribers after unsubscribe, got %d", remaining)
	}
}

func TestResolveRunToolOptions_SummaryTurnDisablesTools(t *testing.T) {
	sampleTools := []ai.ToolDefinition{
		{Name: "get_timetable", Description: "查询课表", Parameters: ai.ToolParameterSchema{Type: "object"}},
	}

	t.Run("正常初始轮允许自动选择工具", func(t *testing.T) {
		tools, choice, remaining := resolveRunToolOptions(sampleTools, []ai.Message{
			{Role: "user", Content: "查一下本周课表"},
		}, 4, RunExecutionOptions{})
		if len(tools) != 1 || choice != "auto" || remaining != 4 {
			t.Fatalf("预期保留工具与 auto 选择，实际 tools=%d choice=%v remaining=%d", len(tools), choice, remaining)
		}
	})

	t.Run("达到步数上限的最终总结轮显式禁用工具", func(t *testing.T) {
		msgs := []ai.Message{
			{Role: "user", Content: "汇总学情"},
			{Role: "assistant", ToolCalls: []ai.ToolCall{{ID: "tc1", Name: "get_timetable"}}},
			{Role: "tool", ToolCallID: "tc1", Content: "{}"},
			{Role: "assistant", ToolCalls: []ai.ToolCall{{ID: "tc2", Name: "get_timetable"}}},
			{Role: "tool", ToolCallID: "tc2", Content: "{}"},
		}
		tools, choice, remaining := resolveRunToolOptions(sampleTools, msgs, 2, RunExecutionOptions{})
		if len(tools) != 0 || choice != "none" || remaining != 1 {
			t.Fatalf("达到步数上限的总结轮应清空工具并传入 ToolChoice=none，实际 tools=%d choice=%v remaining=%d", len(tools), choice, remaining)
		}
	})

	t.Run("显式 DisableTools 或无工具时返回 ToolChoice=none", func(t *testing.T) {
		tools, choice, _ := resolveRunToolOptions(sampleTools, nil, 6, RunExecutionOptions{DisableTools: true})
		if len(tools) != 0 || choice != "none" {
			t.Fatalf("DisableTools=true 时应禁用工具，实际 tools=%d choice=%v", len(tools), choice)
		}
		tools2, choice2, _ := resolveRunToolOptions(nil, nil, 6, RunExecutionOptions{})
		if len(tools2) != 0 || choice2 != "none" {
			t.Fatalf("无可用工具时应返回 ToolChoice=none，实际 tools=%d choice=%v", len(tools2), choice2)
		}
	})
}

func TestStudentStreamGuard_FlushBoundaryOnToolTransition(t *testing.T) {
	t.Run("安全前导文本在阶段切换时完整刷出不吞字", func(t *testing.T) {
		var emitted []string
		guard := service.NewStudentStreamGuard(service.SocraticGuardOptions{
			Role:   "student",
			Locale: "zh-CN",
		}, nil, func(chunk string) {
			emitted = append(emitted, chunk)
		})

		// 不含句末标点的短前导片段
		guard.Push("我先帮你查一下相关知识点")
		guard.FlushBoundary()
		if got := strings.Join(emitted, ""); got != "我先帮你查一下相关知识点" {
			t.Fatalf("FlushBoundary 应安全刷出前导文本，实际=%q", got)
		}
		guard.Push("我们先看看已知条件是什么？")
		final := guard.Finalize("")
		if !strings.Contains(final, "我先帮你查一下相关知识点") || !strings.Contains(final, "我们先看看已知条件是什么？") {
			t.Fatalf("最终文本应完整保留两阶段内容，实际=%q", final)
		}
	})

	t.Run("含直接泄题答案时 FlushBoundary 仍严格拦截改写", func(t *testing.T) {
		var emitted []string
		guard := service.NewStudentStreamGuard(service.SocraticGuardOptions{
			Role:             "student",
			Locale:           "zh-CN",
			ReferenceAnswers: []string{"x = 42"},
		}, nil, func(chunk string) {
			emitted = append(emitted, chunk)
		})

		guard.Push("最终答案是 x = 42")
		guard.FlushBoundary()
		if !guard.Triggered() {
			t.Fatalf("预期防泄题护栏拦截直接答案，但未触发，emitted=%v", emitted)
		}
		if strings.Contains(strings.Join(emitted, ""), "42") {
			t.Fatalf("被拦截的答案不应透出到客户端: %v", emitted)
		}
	})
}

func TestToolRegistry_ProgressiveCitationDeltaAndCardPreviewBeforeReturn(t *testing.T) {
	rt := NewRuntimeService(nil, nil, nil)
	const runID = "agrun_slow_tool_stream"
	streamCh, unsub := rt.SubscribeRunDeltaStream(runID)
	defer unsub()

	releaseTool := make(chan struct{})
	reg := NewToolRegistry()
	reg.Register(&ToolDefinition{
		Name:         "slow_analytics_tool",
		Description:  "模拟耗时教务分析工具",
		Category:     CategoryAssignmentGrading,
		AllowedRoles: []string{"teacher"},
		RiskLevel:    RiskRead,
		InputSchema:  JSONSchema{Type: "object"},
		Execute: func(_ context.Context, _ map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			execCtx.EmitCitationDelta([]CitationItem{
				{CitationID: "cit_slow_1", EntityType: "assignment", EntityID: "asg_1", Label: "高二数学期中测验"},
			})
			execCtx.EmitCardPreview(CardPreviewEvent{
				PreviewID: "preview_tc_slow",
				Title:     "学情分析骨架预览",
				Summary:   "已检索到 1 份测验数据，正在计算分位数...",
				Status:    "streaming",
				UIPayload: map[string]any{"progress": 50},
			})
			<-releaseTool
			return ToolHandlerResult{
				CardType: "analytics_card",
				Title:    "学情分析完成",
				Summary:  "已完成全班分位数统计",
				Citations: []CitationItem{
					{CitationID: "cit_slow_1", EntityType: "assignment", EntityID: "asg_1", Label: "高二数学期中测验"},
				},
			}, nil
		},
	})

	doneCh := make(chan ToolExecutionResult, 1)
	go func() {
		doneCh <- reg.Execute(context.Background(), "slow_analytics_tool", map[string]any{}, ToolExecuteOptions{
			User: &auth.AuthUser{ID: "usr_t1", Role: "teacher", SchoolID: "sch_1"},
			OnCardPreview: func(preview CardPreviewEvent) {
				preview.ToolCallID = "tc_slow"
				preview.ToolName = "slow_analytics_tool"
				rt.publishRunCardPreview(runID, preview)
			},
			OnCitationDelta: func(citations []CitationItem) {
				rt.publishRunCitationDelta(runID, "tc_slow", "slow_analytics_tool", citations)
			},
		})
	}()

	// Client must receive citation_delta and card_preview BEFORE the slow tool unblocks/persists.
	var received []RunDeltaStreamEvent
	deadline := time.After(1 * time.Second)
	for len(received) < 2 {
		select {
		case ev := <-streamCh:
			received = append(received, ev)
		case <-deadline:
			t.Fatalf("expected citation_delta and card_preview before tool completion, got %d events", len(received))
		}
	}
	select {
	case <-doneCh:
		t.Fatal("tool should still be blocked when progressive events arrived")
	default:
	}

	if received[0].NormalizedEventType() != StreamEventTypeCitationDelta || len(received[0].Citations) != 1 {
		t.Fatalf("expected first progressive event to be citation_delta, got %+v", received[0])
	}
	if received[1].NormalizedEventType() != StreamEventTypeCardPreview || received[1].CardPreview == nil || received[1].CardPreview.PreviewID != "preview_tc_slow" {
		t.Fatalf("expected second progressive event to be card_preview, got %+v", received[1])
	}

	close(releaseTool)
	finalRes := <-doneCh
	if !finalRes.OK || finalRes.Card.Title != "学情分析完成" {
		t.Fatalf("expected final tool execution to succeed, got %+v", finalRes)
	}
}

func TestToolRegistry_GuardFailureBlocksProgressiveStreaming(t *testing.T) {
	reg := NewToolRegistry()
	called := false
	reg.Register(&ToolDefinition{
		Name:         "guarded_tool",
		Description:  "带数据隔离守卫的工具",
		Category:     CategoryStudentLearning,
		AllowedRoles: []string{"parent"},
		RiskLevel:    RiskRead,
		InputSchema:  JSONSchema{Type: "object"},
		Guard: func(_ context.Context, _ map[string]any, _ *ToolExecutionContext) error {
			return apierror.Forbidden("CROSS_STUDENT_DENIED", "禁止跨子女访问")
		},
		Execute: func(_ context.Context, _ map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
			execCtx.EmitCardPreview(CardPreviewEvent{Title: "不应透出"})
			return ToolHandlerResult{Title: "不应执行"}, nil
		},
	})

	res := reg.Execute(context.Background(), "guarded_tool", map[string]any{}, ToolExecuteOptions{
		User: &auth.AuthUser{ID: "usr_p1", Role: "parent", SchoolID: "sch_1"},
		OnCardPreview: func(_ CardPreviewEvent) {
			called = true
		},
	})
	if res.OK || res.Card.ErrorCode != "CROSS_STUDENT_DENIED" {
		t.Fatalf("expected guard rejection CROSS_STUDENT_DENIED, got %+v", res)
	}
	if called {
		t.Fatal("OnCardPreview must never be called when tool.Guard rejects execution")
	}
}

func TestIsRunTerminalOrPaused(t *testing.T) {
	terminalOrPaused := []string{
		"awaiting_confirmation",
		"completed",
		"failed",
		"cancelled",
		"timed_out",
	}
	for _, st := range terminalOrPaused {
		if !isRunTerminalOrPaused(st) {
			t.Fatalf("expected status %q to be terminal or paused", st)
		}
	}

	activeStatuses := []string{"", "queued", "running", "unknown"}
	for _, st := range activeStatuses {
		if isRunTerminalOrPaused(st) {
			t.Fatalf("expected status %q to be non-terminal", st)
		}
	}
}
