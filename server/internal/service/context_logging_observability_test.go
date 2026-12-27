package service

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

type obsTestSyncBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *obsTestSyncBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *obsTestSyncBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

type obsTestSpyRecorder struct {
	mu      sync.Mutex
	records []observability.ServerErrorRecord
	notify  chan struct{}
}

func (s *obsTestSpyRecorder) RecordBackendError(_ context.Context, rec observability.ServerErrorRecord) {
	s.mu.Lock()
	s.records = append(s.records, rec)
	s.mu.Unlock()
	if s.notify != nil {
		select {
		case s.notify <- struct{}{}:
		default:
		}
	}
}

func (s *obsTestSpyRecorder) snapshot() []observability.ServerErrorRecord {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]observability.ServerErrorRecord, len(s.records))
	copy(out, s.records)
	return out
}

func parseServiceJSONLogs(raw string) []map[string]any {
	var out []map[string]any
	for line := range strings.SplitSeq(raw, "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		var m map[string]any
		if json.Unmarshal([]byte(line), &m) == nil {
			out = append(out, m)
		}
	}
	return out
}

type ctxLogFailingMistakeIngestor struct {
	err error
}

func (f ctxLogFailingMistakeIngestor) AutoIngestMistakes(_ context.Context, _ AutoIngestMistakesInput) (AutoIngestMistakesResult, error) {
	return AutoIngestMistakesResult{}, f.err
}

type ctxLogFailingBatchMistakeIngestor struct {
	ctxLogFailingMistakeIngestor
}

func (f ctxLogFailingBatchMistakeIngestor) AutoIngestMistakesBatch(_ context.Context, _ []AutoIngestMistakesInput) (AutoIngestMistakesResult, error) {
	return AutoIngestMistakesResult{}, f.err
}

func TestMistakeAutoIngestBestEffort_PropagatesRequestIDAndTraceID(t *testing.T) {
	logBuf := &obsTestSyncBuffer{}
	observability.InitLogger("production", "info", logBuf)

	singleCtx := observability.WithRequestID(context.Background(), "req-mistake-single-1")
	AutoIngestMistakesBestEffort(singleCtx, ctxLogFailingMistakeIngestor{err: errors.New("db timeout")}, AutoIngestMistakesInput{
		StudentUserID: "usr_stu_1",
		SchoolID:      "sch_1",
		Items:         []AutoIngestMistakeItem{{QuestionText: "1+1=?"}},
	}, "submission_grade")

	batchCtx := observability.WithRequestID(context.Background(), "req-mistake-batch-1")
	AutoIngestMistakesBatchBestEffort(batchCtx, ctxLogFailingBatchMistakeIngestor{ctxLogFailingMistakeIngestor{err: errors.New("batch db timeout")}}, []AutoIngestMistakesInput{
		{
			StudentUserID: "usr_stu_1",
			SchoolID:      "sch_1",
			Items:         []AutoIngestMistakeItem{{QuestionText: "2+2=?"}},
		},
	}, "grade_release")

	entries := parseServiceJSONLogs(logBuf.String())
	var sawSingle, sawBatch bool
	for _, entry := range entries {
		if entry["msg"] == "best-effort mistake auto-ingest failed" {
			if entry["request_id"] == "req-mistake-single-1" && entry["trace_id"] == "req-mistake-single-1" {
				sawSingle = true
			}
		}
		if entry["msg"] == "best-effort batch mistake auto-ingest failed" {
			if entry["request_id"] == "req-mistake-batch-1" && entry["trace_id"] == "req-mistake-batch-1" {
				sawBatch = true
			}
		}
	}
	if !sawSingle || !sawBatch {
		t.Fatalf("expected both mistake auto-ingest warnings to include request_id and trace_id, got:\n%s", logBuf.String())
	}
}

type stubMeteringStore struct {
	repository.AIMeteringStore
	mu       sync.Mutex
	blockCh  chan struct{}
	writeErr error
}

func (s *stubMeteringStore) RecordUsageEvent(_ context.Context, _ ai.UsageEvent) error {
	if s.blockCh != nil {
		<-s.blockCh
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.writeErr
}

func TestAIMeteringService_DropAndPersistFailureCountersAndRateLimitedErrorRecorder(t *testing.T) {
	logBuf := &obsTestSyncBuffer{}
	observability.InitLogger("production", "info", logBuf)

	now := time.Date(2026, 12, 26, 10, 0, 0, 0, time.UTC)
	var nowMu sync.Mutex
	getNow := func() time.Time {
		nowMu.Lock()
		defer nowMu.Unlock()
		return now
	}

	// 1. Queue full drops increment DroppedCount and emit rate-limited ErrorRecorder entry.
	blockCh := make(chan struct{})
	store := &stubMeteringStore{
		blockCh:  blockCh,
		writeErr: errors.New("postgres write failed for sk-live-secret-1234567890"),
	}
	svc := &AIMeteringService{
		store:             store,
		now:               getNow,
		queue:             make(chan queuedUsageEvent, 1),
		flushCh:           make(chan chan struct{}),
		stopCh:            make(chan struct{}),
		doneCh:            make(chan struct{}),
		errorReportWindow: 10 * time.Minute,
	}
	spy := &obsTestSpyRecorder{notify: make(chan struct{}, 10)}
	svc.SetErrorRecorder(spy)
	observability.SafeGo(context.Background(), "ai_metering_worker_test", spy, svc.worker)
	t.Cleanup(func() {
		select {
		case <-blockCh:
		default:
			close(blockCh)
		}
		_ = svc.Shutdown(context.Background())
	})

	hook := svc.UsageHook()
	reqCtx := observability.WithRequestID(context.Background(), "req-meter-drop-1")

	// Enqueue enough events while worker is blocked so the 1-slot buffer overflows multiple times.
	for range 5 {
		hook(reqCtx, ai.UsageEvent{
			SchoolID: "sch_1",
			Endpoint: "ai.chat",
			Provider: ai.ProviderOpenAI,
		})
		time.Sleep(5 * time.Millisecond)
	}

	if svc.DroppedCount() < 2 {
		t.Fatalf("expected at least 2 dropped events on full queue, got %d", svc.DroppedCount())
	}

	// Unblock worker so queued events hit writeErr and increment PersistFailedCount.
	close(blockCh)
	if err := svc.Flush(context.Background()); err != nil {
		t.Fatalf("Flush failed: %v", err)
	}

	if svc.PersistFailedCount() < 1 {
		t.Fatalf("expected PersistFailedCount >= 1, got %d", svc.PersistFailedCount())
	}

	records := spy.snapshot()
	var dropRecs, persistRecs int
	for _, rec := range records {
		switch rec.ErrorType {
		case "AIMeteringQueueDropped":
			dropRecs++
		case "AIMeteringPersistFailed":
			persistRecs++
			if strings.Contains(rec.Message, "sk-live-secret-1234567890") {
				t.Fatalf("persisted metering error leaked secret: %+v", rec)
			}
		}
	}
	if dropRecs != 1 {
		t.Fatalf("expected rate-limited drop ErrorRecorder count = 1, got %d (records=%+v)", dropRecs, records)
	}
	if persistRecs != 1 {
		t.Fatalf("expected rate-limited persist_failed ErrorRecorder count = 1, got %d (records=%+v)", persistRecs, records)
	}
}
