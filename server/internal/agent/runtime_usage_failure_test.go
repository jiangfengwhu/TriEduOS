package agent

import (
	"context"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
)

type recordingUsageQuerier struct {
	sql  string
	args []any
}

func (q *recordingUsageQuerier) Exec(_ context.Context, sql string, arguments ...any) (pgconn.CommandTag, error) {
	q.sql = sql
	q.args = append([]any(nil), arguments...)
	return pgconn.CommandTag{}, nil
}

func (q *recordingUsageQuerier) QueryRow(_ context.Context, _ string, _ ...any) pgx.Row {
	return nil
}

func TestPersistRunUsageMetrics_UpdatesTokensTTFTLatencyAndLLMCallsCount(t *testing.T) {
	t.Run("persists accumulated failure usage metrics accurately", func(t *testing.T) {
		q := &recordingUsageQuerier{}
		usage := ai.UsageMetrics{
			PromptTokens:     320,
			CompletionTokens: 85,
			TotalTokens:      405,
			TTFTMs:           142,
			LLMCallsCount:    2,
		}
		if err := persistRunUsageMetrics(context.Background(), q, "agrun_fail_01", usage, 1890); err != nil {
			t.Fatalf("persistRunUsageMetrics returned error: %v", err)
		}
		for _, col := range []string{"prompt_tokens", "completion_tokens", "total_tokens", "ttft_ms", "latency_ms", "llm_calls_count"} {
			if !strings.Contains(q.sql, col) {
				t.Fatalf("expected SQL to update %q, got:\n%s", col, q.sql)
			}
		}
		if len(q.args) != 7 {
			t.Fatalf("expected 7 SQL args, got %d: %+v", len(q.args), q.args)
		}
		if q.args[0] != 320 || q.args[1] != 85 || q.args[2] != 405 || q.args[3] != int64(142) || q.args[4] != int64(1890) || q.args[5] != 2 || q.args[6] != "agrun_fail_01" {
			t.Fatalf("unexpected SQL args: %+v", q.args)
		}
	})

	t.Run("floors zero LLMCallsCount to 1", func(t *testing.T) {
		q := &recordingUsageQuerier{}
		if err := persistRunUsageMetrics(context.Background(), q, "agrun_fail_02", ai.UsageMetrics{}, 50); err != nil {
			t.Fatalf("persistRunUsageMetrics returned error: %v", err)
		}
		if len(q.args) != 7 || q.args[5] != 1 {
			t.Fatalf("expected llm_calls_count arg to be floored to 1, got %+v", q.args)
		}
	})
}
