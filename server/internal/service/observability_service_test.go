package service

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

type memObservabilityStore struct {
	mu            sync.Mutex
	groups        map[string]*repository.ObservabilityErrorGroup
	events        []repository.ObservabilityErrorEvent
	cleaned       int
	lastBatchSize int
	panicOnRecord bool
}

func newMemObservabilityStore() *memObservabilityStore {
	return &memObservabilityStore{
		groups: make(map[string]*repository.ObservabilityErrorGroup),
	}
}

func (m *memObservabilityStore) RecordError(_ context.Context, in repository.RecordErrorInput) (repository.RecordErrorResult, error) {
	if m.panicOnRecord {
		panic("simulated store panic with sk-1234567890abcdef")
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	key := in.SchoolID + "|" + in.Fingerprint
	g, ok := m.groups[key]
	isNew := !ok
	reopened := false
	if !ok {
		g = &repository.ObservabilityErrorGroup{
			ID:                "egrp_" + in.SchoolID + "_" + in.Fingerprint[:8],
			SchoolID:          in.SchoolID,
			Fingerprint:       in.Fingerprint,
			Source:            in.Source,
			ErrorType:         in.ErrorType,
			NormalizedMessage: in.NormalizedMessage,
			SampleMessage:     in.Message,
			SampleStack:       in.Stack,
			Route:             in.Route,
			ReleaseVersion:    in.ReleaseVersion,
			StatusCode:        in.HTTPStatus,
			AffectedRoles:     []string{in.Role},
			OccurrenceCount:   1,
			Status:            repository.ErrorGroupStatusOpen,
			FirstSeenAt:       repository.FormatISO(in.OccurredAt),
			LastSeenAt:        repository.FormatISO(in.OccurredAt),
		}
		m.groups[key] = g
	} else {
		g.OccurrenceCount++
		g.LastSeenAt = repository.FormatISO(in.OccurredAt)
		if in.ReleaseVersion != "" {
			g.ReleaseVersion = in.ReleaseVersion
		}
		if g.Status == repository.ErrorGroupStatusResolved &&
			(g.ResolvedInRelease == "" || in.ReleaseVersion == "" || in.ReleaseVersion != g.ResolvedInRelease) {
			g.Status = repository.ErrorGroupStatusOpen
			g.ResolvedAt = ""
			g.ResolvedBy = ""
			g.ResolvedInRelease = ""
			reopened = true
		}
	}
	if in.SampleEvent {
		m.events = append(m.events, repository.ObservabilityErrorEvent{
			ID:             "eevt_test",
			SchoolID:       in.SchoolID,
			GroupID:        g.ID,
			EventID:        in.EventID,
			RequestID:      in.RequestID,
			Source:         in.Source,
			ErrorType:      in.ErrorType,
			Message:        in.Message,
			Stack:          in.Stack,
			Route:          in.Route,
			ReleaseVersion: in.ReleaseVersion,
			Role:           in.Role,
			HTTPStatus:     in.HTTPStatus,
			Metadata:       in.Metadata,
			CreatedAt:      repository.FormatISO(in.OccurredAt),
		})
	}
	return repository.RecordErrorResult{GroupID: g.ID, IsNew: isNew, Reopened: reopened}, nil
}

func (m *memObservabilityStore) ListErrorGroups(_ context.Context, filter repository.ErrorGroupFilter) ([]repository.ObservabilityErrorGroup, int64, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]repository.ObservabilityErrorGroup, 0, len(m.groups))
	for _, g := range m.groups {
		if filter.Scope == repository.ErrorScopeSystem && g.SchoolID != "" {
			continue
		} else if filter.Scope == repository.ErrorScopeAll {
			if filter.SchoolID != "" && g.SchoolID != filter.SchoolID && g.SchoolID != "" {
				continue
			}
		} else if filter.SchoolID != "" && g.SchoolID != filter.SchoolID {
			continue
		}
		if filter.Status != "" && filter.Status != "all" && g.Status != filter.Status {
			continue
		}
		out = append(out, *g)
	}
	return out, int64(len(out)), nil
}

func (m *memObservabilityStore) SummarizeErrorGroups(ctx context.Context, filter repository.ErrorGroupFilter) (repository.ErrorGroupSummary, error) {
	groups, _, err := m.ListErrorGroups(ctx, filter)
	if err != nil {
		return repository.ErrorGroupSummary{}, err
	}
	var summary repository.ErrorGroupSummary
	for _, g := range groups {
		summary.TotalGroups++
		summary.TotalOccurrences += g.OccurrenceCount
		if strings.EqualFold(g.Source, "frontend") || strings.EqualFold(g.Source, "client") {
			summary.FrontendGroups++
		} else if g.Source != "" {
			summary.BackendGroups++
		}
		if g.ReleaseVersion != "" && summary.LatestRelease == "" {
			summary.LatestRelease = g.ReleaseVersion
		}
	}
	return summary, nil
}

func (m *memObservabilityStore) GetErrorGroupByID(_ context.Context, groupID string) (*repository.ObservabilityErrorGroup, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, g := range m.groups {
		if g.ID == groupID {
			cp := *g
			return &cp, nil
		}
	}
	return nil, nil
}

func (m *memObservabilityStore) UpdateErrorGroupStatus(_ context.Context, groupID, status, resolvedBy, resolvedInRelease string, resolvedAt *time.Time) (*repository.ObservabilityErrorGroup, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, g := range m.groups {
		if g.ID == groupID {
			g.Status = status
			g.ResolvedBy = resolvedBy
			g.ResolvedInRelease = resolvedInRelease
			if resolvedAt != nil {
				g.ResolvedAt = repository.FormatISO(*resolvedAt)
			} else {
				g.ResolvedAt = ""
			}
			cp := *g
			return &cp, nil
		}
	}
	return nil, nil
}

func (m *memObservabilityStore) ListErrorEvents(_ context.Context, filter repository.ErrorEventFilter) ([]repository.ObservabilityErrorEvent, int64, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]repository.ObservabilityErrorEvent, 0, len(m.events))
	for _, ev := range m.events {
		if filter.Scope == repository.ErrorScopeSystem && ev.SchoolID != "" {
			continue
		} else if filter.Scope == repository.ErrorScopeAll {
			if filter.SchoolID != "" && ev.SchoolID != filter.SchoolID && ev.SchoolID != "" {
				continue
			}
		} else if filter.SchoolID != "" && ev.SchoolID != filter.SchoolID {
			continue
		}
		if filter.EventID != "" && ev.EventID != filter.EventID {
			continue
		}
		if filter.RequestID != "" && ev.RequestID != filter.RequestID {
			continue
		}
		if filter.GroupID != "" && ev.GroupID != filter.GroupID {
			continue
		}
		out = append(out, ev)
	}
	return out, int64(len(out)), nil
}

func (m *memObservabilityStore) CleanupExpired(_ context.Context, _, _ time.Time, batchSize int) (repository.CleanupResult, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.cleaned++
	m.lastBatchSize = batchSize
	return repository.CleanupResult{DeletedEvents: 12000, DeletedGroups: 4}, nil
}

func TestObservabilityServiceFingerprintAndRedaction(t *testing.T) {
	store := newMemObservabilityStore()
	svc := NewObservabilityService(store, ObservabilityOptions{
		IPPerMinute:      100,
		FPPerMinute:      10,
		CleanupBatchSize: 1000,
		CleanupBudget:    5 * time.Second,
	})
	t.Cleanup(func() { _ = svc.Shutdown(context.Background()) })

	// Two messages differing only in dynamic IDs must normalize to the same fingerprint
	n1 := NormalizeErrorMessage("Failed loading student 123456 at 550e8400-e29b-41d4-a716-446655440000")
	n2 := NormalizeErrorMessage("Failed loading student 987654 at 11111111-2222-3333-4444-555555555555")
	if n1 != n2 {
		t.Fatalf("expected identical normalized messages, got %q vs %q", n1, n2)
	}

	res, err := svc.IngestClientErrorsWithActor(context.Background(), "127.0.0.1", "", "teacher", "sch_1", "req-abc-123", []ClientErrorPayload{
		{
			EventID:        "evt_1",
			ErrorType:      "TypeError",
			Message:        `Cannot read property of alice@school.edu phone 13800138000 Bearer secret_jwt_token {"password":"json-secret"} 学号：20260108`,
			Stack:          "at TextbookPanel (app.js:10:2) apiKey=sk-secretkey1234567890",
			Route:          "/teacher/textbooks?token=abc123&tab=library",
			ReleaseVersion: "v1.2.3",
			Metadata: map[string]any{
				"password":     "plain-password",
				"student_name": "张小明",
				"tab":          "textbooks",
			},
		},
	})
	if err != nil {
		t.Fatalf("IngestClientErrorsWithActor failed: %v", err)
	}
	if res.Accepted != 1 || res.Dropped != 0 {
		t.Fatalf("expected accepted=1 dropped=0, got %+v", res)
	}

	events, total, err := svc.ListErrorEvents(context.Background(), repository.ErrorEventFilter{SchoolID: "sch_1", EventID: "evt_1"})
	if err != nil || total != 1 || len(events) != 1 {
		t.Fatalf("expected 1 stored event for sch_1/evt_1, got total=%d len=%d err=%v", total, len(events), err)
	}
	ev := events[0]
	if ev.RequestID != "" {
		t.Fatalf("expected empty requestId when client payload omitted requestId, got %q", ev.RequestID)
	}
	for _, leaked := range []string{"alice@school.edu", "13800138000", "secret_jwt_token", "sk-secretkey1234567890", "abc123", "plain-password", "json-secret", "20260108", "张小明"} {
		if strings.Contains(ev.Message, leaked) || strings.Contains(ev.Stack, leaked) || strings.Contains(ev.Route, leaked) {
			t.Fatalf("sensitive string %q leaked in stored event: %+v", leaked, ev)
		}
	}
	if ev.Metadata["password"] != "[REDACTED]" || ev.Metadata["student_name"] != "[REDACTED]" {
		t.Fatalf("expected metadata secrets/PII redacted, got %+v", ev.Metadata)
	}

	cleanupRes, err := svc.RunCleanupOnce(context.Background())
	if err != nil || cleanupRes.DeletedEvents != 12000 || cleanupRes.DeletedGroups != 4 {
		t.Fatalf("unexpected cleanup result: %+v err=%v", cleanupRes, err)
	}
	if store.lastBatchSize != 1000 {
		t.Fatalf("expected configured cleanup batchSize=1000, got %d", store.lastBatchSize)
	}
}

func TestObservabilityServiceAdaptiveSamplingAndVersionFallback(t *testing.T) {
	store := newMemObservabilityStore()
	svc := NewObservabilityService(store, ObservabilityOptions{
		IPPerMinute:          1000,
		FPPerMinute:          1000,
		SamplingWindow:       time.Minute,
		SamplingBurst:        3,
		SamplingInterval:     10,
		SamplingMaxPerWindow: 5,
	})
	t.Cleanup(func() { _ = svc.Shutdown(context.Background()) })

	// Burst 30 identical backend errors with empty ReleaseVersion
	for range 30 {
		svc.RecordBackendError(context.Background(), observability.ServerErrorRecord{
			SchoolID:   "sch_a",
			RequestID:  "req-burst",
			ErrorType:  "DBTimeout",
			Message:    "database timeout on query",
			Route:      "/api/classes",
			Role:       "teacher",
			HTTPStatus: 500,
		})
	}

	// Wait for async backendWorker to drain
	if err := svc.Shutdown(context.Background()); err != nil {
		t.Fatalf("Shutdown failed: %v", err)
	}

	groups, total, err := svc.ListErrorGroups(context.Background(), repository.ErrorGroupFilter{SchoolID: "sch_a"})
	if err != nil || total != 1 || len(groups) != 1 {
		t.Fatalf("expected 1 group for sch_a, got total=%d err=%v", total, err)
	}
	if groups[0].OccurrenceCount != 30 {
		t.Fatalf("expected OccurrenceCount=30, got %d", groups[0].OccurrenceCount)
	}
	if groups[0].ReleaseVersion == "" {
		t.Fatalf("expected non-empty fallback ReleaseVersion")
	}

	// Only burst(3) + interval hits (at 13, 23) = 5 sampled events persisted instead of 30
	events, evTotal, err := svc.ListErrorEvents(context.Background(), repository.ErrorEventFilter{SchoolID: "sch_a"})
	if err != nil {
		t.Fatalf("ListErrorEvents failed: %v", err)
	}
	if evTotal != 5 || len(events) != 5 {
		t.Fatalf("expected 5 sampled events out of 30 occurrences, got %d", evTotal)
	}

	// Cross-school detail lookup must return 404
	if _, err := svc.GetErrorGroupDetailScoped(context.Background(), "sch_b", false, groups[0].ID, 10, 0); err == nil {
		t.Fatalf("expected cross-school GetErrorGroupDetailScoped to return error")
	}
	detail, err := svc.GetErrorGroupDetailScoped(context.Background(), "sch_a", false, groups[0].ID, 10, 0)
	if err != nil || detail == nil || detail.Group.ID != groups[0].ID {
		t.Fatalf("expected same-school GetErrorGroupDetailScoped to succeed, got detail=%+v err=%v", detail, err)
	}
}

func TestLogGuardrailAuditOutputsRedactedStructuredJSON(t *testing.T) {
	var buf bytes.Buffer
	observability.InitLogger("production", "info", &buf)

	ctx := observability.WithRequestID(context.Background(), "req-guardrail-555")
	logGuardrailAudit(ctx, "usr_1", "student", SafetyCategoryInjection, "flagged_submission_injection", "token=secret123 student_name=张小明")

	line := strings.TrimSpace(buf.String())
	if line == "" {
		t.Fatal("expected structured JSON log line from logGuardrailAudit")
	}
	var parsed map[string]any
	if err := json.Unmarshal([]byte(line), &parsed); err != nil {
		t.Fatalf("expected valid JSON output, got %v (raw=%s)", err, line)
	}
	if parsed["msg"] != "ai_guardrail_audit" {
		t.Fatalf("expected msg=ai_guardrail_audit, got %v", parsed["msg"])
	}
	if parsed["request_id"] != "req-guardrail-555" || parsed["trace_id"] != "req-guardrail-555" {
		t.Fatalf("expected request_id/trace_id propagated, got %+v", parsed)
	}
	if strings.Contains(line, "secret123") || strings.Contains(line, "张小明") {
		t.Fatalf("expected sensitive detail redacted, got: %s", line)
	}
}

func TestBackendWorkerAndMeteringWorkerPanicRecovery(t *testing.T) {
	var buf bytes.Buffer
	observability.InitLogger("production", "info", &buf)

	// 1. backendWorker panic recovers cleanly and wg.Done executes so Shutdown returns promptly
	panicStore := newMemObservabilityStore()
	panicStore.panicOnRecord = true
	obsSvc := NewObservabilityService(panicStore, ObservabilityOptions{})
	obsSvc.RecordBackendError(context.Background(), observability.ServerErrorRecord{
		ErrorType: "TestPanic",
		Message:   "trigger worker panic",
	})

	shutCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := obsSvc.Shutdown(shutCtx); err != nil {
		t.Fatalf("expected ObservabilityService.Shutdown to succeed after worker panic recovery: %v", err)
	}

	// 2. AIMeteringService worker panic recovers cleanly and closes doneCh so Shutdown returns promptly
	meteringSvc := NewAIMeteringService(&panicMeteringStore{})
	meteringSvc.UsageHook()(context.Background(), ai.UsageEvent{SchoolID: "sch_1", Endpoint: "/api/ai/chat"})
	mCtx, mCancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer mCancel()
	if err := meteringSvc.Shutdown(mCtx); err != nil {
		t.Fatalf("expected AIMeteringService.Shutdown to succeed after worker panic recovery: %v", err)
	}
}

type panicMeteringStore struct {
	repository.AIMeteringStore
}

func (p *panicMeteringStore) RecordUsageEvent(_ context.Context, _ ai.UsageEvent) error {
	panic("simulated metering store panic")
}

type batchCountingObsStore struct {
	*memObservabilityStore
	singleCalls atomic.Int32
	batchCalls  atomic.Int32
}

func (b *batchCountingObsStore) RecordError(ctx context.Context, in repository.RecordErrorInput) (repository.RecordErrorResult, error) {
	b.singleCalls.Add(1)
	return b.memObservabilityStore.RecordError(ctx, in)
}

func (b *batchCountingObsStore) RecordErrorBatch(ctx context.Context, inputs []repository.RecordErrorInput) ([]repository.RecordErrorResult, error) {
	b.batchCalls.Add(1)
	results := make([]repository.RecordErrorResult, len(inputs))
	for i, in := range inputs {
		res, err := b.memObservabilityStore.RecordError(ctx, in)
		if err != nil {
			return results, err
		}
		results[i] = res
	}
	return results, nil
}

func TestObservabilityServiceIngestClientErrorsUsesBatchStore(t *testing.T) {
	store := &batchCountingObsStore{memObservabilityStore: newMemObservabilityStore()}
	svc := NewObservabilityService(store, ObservabilityOptions{
		IPPerMinute:          1000,
		FPPerMinute:          1000,
		SamplingWindow:       time.Minute,
		SamplingBurst:        2,
		SamplingInterval:     10,
		SamplingMaxPerWindow: 5,
	})
	t.Cleanup(func() { _ = svc.Shutdown(context.Background()) })

	payloads := make([]ClientErrorPayload, 0, 15)
	for i := range 15 {
		payloads = append(payloads, ClientErrorPayload{
			EventID:   fmt.Sprintf("evt_%d", i),
			ErrorType: "TypeError",
			Message:   fmt.Sprintf("Cannot read property foo on item %d", i%3),
			Route:     "/student/hub",
		})
	}

	res, err := svc.IngestClientErrorsWithActor(context.Background(), "10.0.0.1", "", "student", "sch_batch", "req-batch-1", payloads)
	if err != nil {
		t.Fatalf("IngestClientErrorsWithActor failed: %v", err)
	}
	if res.Accepted != 15 || res.Dropped != 0 {
		t.Fatalf("expected accepted=15 dropped=0, got %+v", res)
	}
	if store.batchCalls.Load() != 1 {
		t.Fatalf("expected exactly 1 RecordErrorBatch call for 15 events, got %d", store.batchCalls.Load())
	}
	if store.singleCalls.Load() != 0 {
		t.Fatalf("expected 0 single RecordError calls when batch store is supported, got %d", store.singleCalls.Load())
	}
}

func TestEventSamplerFullCapacityO1LRUEvictionAndConcurrency(t *testing.T) {
	es := newEventSampler(time.Minute, 3, 10, 10)
	es.maxKeys = 32
	baseNow := time.Date(2026, 12, 25, 14, 0, 0, 0, time.UTC)

	// Flood 200 distinct active keys concurrently within the same window
	var wg sync.WaitGroup
	for g := range 8 {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			for i := range 50 {
				key := fmt.Sprintf("frontend:sch1:fp_%d_%d", id, i)
				_ = es.ShouldSample(key, baseNow.Add(time.Duration(i)*time.Millisecond))
			}
		}(g)
	}
	wg.Wait()

	es.mu.Lock()
	mapLen := len(es.entries)
	lruLen := es.lru.Len()
	es.mu.Unlock()

	if mapLen > es.maxKeys {
		t.Fatalf("expected eventSampler entries <= %d, got %d", es.maxKeys, mapLen)
	}
	if mapLen != lruLen {
		t.Fatalf("expected map size (%d) == lru size (%d)", mapLen, lruLen)
	}
}

type blockingObservabilityStore struct {
	*memObservabilityStore
	blockCh      chan struct{}
	cleanupDone  atomic.Int32
}

func (b *blockingObservabilityStore) RecordError(ctx context.Context, in repository.RecordErrorInput) (repository.RecordErrorResult, error) {
	select {
	case <-b.blockCh:
	case <-ctx.Done():
		return repository.RecordErrorResult{}, ctx.Err()
	}
	return b.memObservabilityStore.RecordError(ctx, in)
}

func (b *blockingObservabilityStore) CleanupExpired(ctx context.Context, eventBefore, groupBefore time.Time, batchSize int) (repository.CleanupResult, error) {
	b.cleanupDone.Add(1)
	return b.memObservabilityStore.CleanupExpired(ctx, eventBefore, groupBefore, batchSize)
}

type serviceSpyRecorder struct {
	mu      sync.Mutex
	records []observability.ServerErrorRecord
	notify  chan struct{}
}

func (s *serviceSpyRecorder) RecordBackendError(_ context.Context, rec observability.ServerErrorRecord) {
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

func (s *serviceSpyRecorder) snapshot() []observability.ServerErrorRecord {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]observability.ServerErrorRecord, len(s.records))
	copy(out, s.records)
	return out
}

type serviceSyncBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *serviceSyncBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *serviceSyncBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

func TestObservabilityServiceQueueOverflowDropCounterAndRateLimitedWarn(t *testing.T) {
	logBuf := &serviceSyncBuffer{}
	observability.InitLogger("production", "info", logBuf)

	store := &blockingObservabilityStore{
		memObservabilityStore: newMemObservabilityStore(),
		blockCh:               make(chan struct{}),
	}
	svc := NewObservabilityService(store, ObservabilityOptions{})
	nowMu := sync.Mutex{}
	fakeNow := time.Date(2026, 12, 26, 10, 0, 0, 0, time.UTC)
	svc.now = func() time.Time {
		nowMu.Lock()
		defer nowMu.Unlock()
		return fakeNow
	}
	svc.dropWarnInterval = time.Minute
	t.Cleanup(func() {
		close(store.blockCh)
		_ = svc.Shutdown(context.Background())
	})

	// Send one item so worker blocks on store.RecordError, then saturate the 256-slot buffer + overflow 10 items.
	svc.RecordBackendError(context.Background(), observability.ServerErrorRecord{ErrorType: "SeedBlock", Message: "seed"})
	time.Sleep(20 * time.Millisecond)

	for i := range defaultObsQueueSize + 10 {
		svc.RecordBackendError(context.Background(), observability.ServerErrorRecord{
			ErrorType: "OverflowErr",
			Message:   fmt.Sprintf("overflow %d", i),
		})
	}

	dropped1 := svc.DroppedBackendErrors()
	if dropped1 < 10 {
		t.Fatalf("expected at least 10 dropped backend errors, got %d", dropped1)
	}
	warnCount1 := strings.Count(logBuf.String(), `"msg":"observability_backend_queue_dropped"`)
	if warnCount1 != 1 {
		t.Fatalf("expected rate-limited drop warning emitted exactly once within 1m window, got %d (logs=%s)", warnCount1, logBuf.String())
	}

	// Advance clock past dropWarnInterval and trigger another overflow -> second WARN should emit.
	nowMu.Lock()
	fakeNow = fakeNow.Add(61 * time.Second)
	nowMu.Unlock()

	svc.RecordBackendError(context.Background(), observability.ServerErrorRecord{
		ErrorType: "OverflowErr",
		Message:   "overflow after interval",
	})
	if svc.DroppedBackendErrors() != dropped1+1 {
		t.Fatalf("expected dropped count to increment to %d, got %d", dropped1+1, svc.DroppedBackendErrors())
	}
	warnCount2 := strings.Count(logBuf.String(), `"msg":"observability_backend_queue_dropped"`)
	if warnCount2 != 2 {
		t.Fatalf("expected second drop warning after interval elapsed, got %d", warnCount2)
	}
}

func TestObservabilityServiceCleanupLoopTrackedByShutdown(t *testing.T) {
	store := &blockingObservabilityStore{
		memObservabilityStore: newMemObservabilityStore(),
		blockCh:               make(chan struct{}),
	}
	close(store.blockCh)

	svc := NewObservabilityService(store, ObservabilityOptions{})
	// Pass a non-canceled background context; Shutdown must still stop the cleanup loop cleanly via stopCh.
	svc.StartCleanupLoop(context.Background(), 15*time.Millisecond)

	time.Sleep(40 * time.Millisecond)
	if store.cleanupDone.Load() == 0 {
		t.Fatal("expected cleanup loop to run at least once before Shutdown")
	}

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := svc.Shutdown(shutdownCtx); err != nil {
		t.Fatalf("expected Shutdown to stop tracked cleanup loop cleanly, got: %v", err)
	}
}

type obsTestPanicMeteringStore struct {
	repository.AIMeteringStore
}

func (obsTestPanicMeteringStore) RecordUsageEvent(_ context.Context, _ ai.UsageEvent) error {
	panic("simulated metering store panic")
}

func TestBusinessSafeGoErrorRecorderInjection(t *testing.T) {
	t.Run("AIMeteringService worker panic recorded", func(t *testing.T) {
		spy := &serviceSpyRecorder{notify: make(chan struct{}, 1)}
		svc := NewAIMeteringService(obsTestPanicMeteringStore{})
		svc.SetErrorRecorder(spy)
		t.Cleanup(func() { _ = svc.Shutdown(context.Background()) })

		svc.UsageHook()(context.Background(), ai.UsageEvent{SchoolID: "sch_1", UserID: "u_1"})

		select {
		case <-spy.notify:
		case <-time.After(2 * time.Second):
			t.Fatal("expected ai_metering_worker panic to be recorded via injected ErrorRecorder")
		}
		records := spy.snapshot()
		if len(records) != 1 || records[0].Route != "goroutine/ai_metering_worker" {
			t.Fatalf("unexpected metering panic record: %+v", records)
		}
	})

	t.Run("TextbookService warmup panic recorded", func(t *testing.T) {
		spy := &serviceSpyRecorder{notify: make(chan struct{}, 1)}
		// Passing store=nil triggers a nil-pointer panic inside textbook-pdf-warmup goroutine
		// when calling s.store.Head(warmCtx, cacheKey), verifying SafeGo + ErrorRecorder closure.
		svc := NewTextbookService(nil, nil, nil)
		svc.SetErrorRecorder(spy)

		warmupCtx := observability.WithRequestID(context.Background(), "req-warmup-panic-1")
		svc.triggerTextbookPDFWarmup(warmupCtx, "tb_1", "schools/sch_1/textbooks/tb_1.pdf", "https://example.com/a.pdf", "a.pdf")

		select {
		case <-spy.notify:
		case <-time.After(2 * time.Second):
			t.Fatal("expected textbook-pdf-warmup panic to be recorded via injected ErrorRecorder")
		}
		records := spy.snapshot()
		if len(records) != 1 || records[0].Route != "goroutine/textbook-pdf-warmup" || records[0].RequestID != "req-warmup-panic-1" {
			t.Fatalf("unexpected textbook warmup panic record: %+v", records)
		}
	})
}

func TestObservabilityServiceIngestDropClassification(t *testing.T) {
	store := newMemObservabilityStore()
	svc := NewObservabilityService(store, ObservabilityOptions{
		IPPerMinute: 100,
		FPPerMinute: 1,
	})
	t.Cleanup(func() { _ = svc.Shutdown(context.Background()) })

	// 1. All-invalid batch counts as ValidationDropped, not RateLimitDropped
	valRes, err := svc.IngestClientErrorsWithActor(context.Background(), "10.0.0.1", "", "student", "sch_1", "req-val-1", []ClientErrorPayload{
		{},
		{ErrorType: "   ", Message: "  "},
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if valRes.Accepted != 0 || valRes.Dropped != 2 || valRes.ValidationDropped != 2 || valRes.RateLimitDropped != 0 {
		t.Fatalf("expected ValidationDropped=2 RateLimitDropped=0, got %+v", valRes)
	}

	// 2. First valid event accepted, second identical event rate-limited
	rlRes, err := svc.IngestClientErrorsWithActor(context.Background(), "10.0.0.2", "", "student", "sch_1", "req-rl-1", []ClientErrorPayload{
		{ErrorType: "TypeError", Message: "boom"},
		{ErrorType: "TypeError", Message: "boom"},
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if rlRes.Accepted != 1 || rlRes.Dropped != 1 || rlRes.ValidationDropped != 0 || rlRes.RateLimitDropped != 1 {
		t.Fatalf("expected Accepted=1 RateLimitDropped=1, got %+v", rlRes)
	}
}

func TestNormalizeRouteAndMessageAndStackTopFrame(t *testing.T) {
	// 1. Route normalization: query params, fragments, UUIDs, prefixed resource IDs (short/long/base36), pure numeric IDs
	r1 := NormalizeRoute("/teacher/classes/cls_a1b2c3d4/assignments/550e8400-e29b-41d4-a716-446655440000/submissions/42?page=2&sort=desc#top")
	r2 := NormalizeRoute("https://eduos.297782.xyz/teacher/classes/assignment_k9x2m8p1q/assignments/11111111-2222-3333-4444-555555555555/submissions/999?tab=review")
	wantRoute := "/teacher/classes/:id/assignments/:uuid/submissions/:id"
	if r1 != wantRoute || r2 != wantRoute {
		t.Fatalf("expected normalized route %q, got r1=%q r2=%q", wantRoute, r1, r2)
	}
	// Static snake_case route segments must not be collapsed into :id
	if got := NormalizeRoute("/teacher/lesson_plans/k12_roster/error_groups"); got != "/teacher/lesson_plans/k12_roster/error_groups" {
		t.Fatalf("expected static snake_case route preserved, got %q", got)
	}

	// 2. Message normalization: ISO8601 timestamps, IPv4, 1-3 digit numbers, long-prefix base36 IDs, UUIDs
	m1 := NormalizeErrorMessage("Timeout at 2026-12-26T23:43:09.123Z from 192.168.1.10 on assignment_k9x2m8p1q attempt 3 (code 504) uuid 550e8400-e29b-41d4-a716-446655440000")
	m2 := NormalizeErrorMessage("Timeout at 2026-01-02T08:05:01+08:00 from 10.0.42.99 on submission_9z8y7x6w5 attempt 12 (code 502) uuid 11111111-2222-3333-4444-555555555555")
	if m1 != m2 {
		t.Fatalf("expected identical normalized messages, got:\n  m1=%q\n  m2=%q", m1, m2)
	}
	if !strings.Contains(m1, "<ts>") || !strings.Contains(m1, "<ip>") || !strings.Contains(m1, "<id>") || !strings.Contains(m1, "<num>") || !strings.Contains(m1, "<uuid>") {
		t.Fatalf("expected all placeholder categories in normalized message, got %q", m1)
	}

	// 3. Stack top frame extraction: skips vendor/runtime noise and normalizes Vite build hashes
	jsStackA := strings.Join([]string{
		"TypeError: Cannot read properties of undefined (reading 'id')",
		"    at renderWithHooks (https://eduos.example.com/node_modules/react-dom/cjs/react-dom.production.min.js:100:20)",
		"    at AssignmentDetail (https://eduos.example.com/assets/AssignmentDetail-a1b2c3d4.js:42:18)",
		"    at App (https://eduos.example.com/assets/index-deadbeef.js:10:5)",
	}, "\n")
	jsStackASameBuildDiffHash := strings.Join([]string{
		"TypeError: Cannot read properties of undefined (reading 'id')",
		"    at AssignmentDetail (https://eduos.example.com/assets/AssignmentDetail-99887766.js:51:9)",
	}, "\n")
	jsStackB := strings.Join([]string{
		"TypeError: Cannot read properties of undefined (reading 'id')",
		"    at GradeBookPanel (https://eduos.example.com/assets/GradeBookPanel-a1b2c3d4.js:19:7)",
	}, "\n")

	if fA1, fA2 := ExtractStackTopFrame(jsStackA), ExtractStackTopFrame(jsStackASameBuildDiffHash); fA1 != fA2 || fA1 != "AssignmentDetail@assets/AssignmentDetail.js" {
		t.Fatalf("expected identical normalized JS business top frame, got %q vs %q", fA1, fA2)
	}
	if fB := ExtractStackTopFrame(jsStackB); fB != "GradeBookPanel@assets/GradeBookPanel.js" {
		t.Fatalf("unexpected JS top frame B: %q", fB)
	}

	goStack := strings.Join([]string{
		"goroutine 42 [running]:",
		"runtime/debug.Stack()",
		"\t/usr/local/go/src/runtime/debug/stack.go:24 +0x5e",
		"runtime.gopanic({0x1234, 0xc0001234})",
		"\t/usr/local/go/src/runtime/panic.go:770 +0x132",
		"github.com/jiangfengwhu/TriEduOS/server/internal/handler.(*ClassHandler).Create(0xc0001234, 0xc0005678)",
		"\t/app/TriEduOS/server/internal/handler/class_handler.go:112 +0x2a0",
	}, "\n")
	if got := ExtractStackTopFrame(goStack); got != "github.com/jiangfengwhu/TriEduOS/server/internal/handler.(*ClassHandler).Create" {
		t.Fatalf("unexpected Go business top frame: %q", got)
	}

	// 4. ComputeFingerprint: converges dynamic route/message, separates distinct top frames, falls back when stack is empty
	fpDynamic1 := ComputeFingerprint("frontend", "TypeError", m1, r1, jsStackA)
	fpDynamic2 := ComputeFingerprint("frontend", "TypeError", m2, r2, jsStackASameBuildDiffHash)
	if fpDynamic1 != fpDynamic2 {
		t.Fatalf("expected equivalent dynamic errors with same top frame to share fingerprint: %q vs %q", fpDynamic1, fpDynamic2)
	}
	fpDiffFrame := ComputeFingerprint("frontend", "TypeError", m1, r1, jsStackB)
	if fpDiffFrame == fpDynamic1 {
		t.Fatalf("expected different stack top frames on same route to produce distinct fingerprints")
	}
	fpNoStack1 := ComputeFingerprint("frontend", "TypeError", m1, r1)
	fpNoStack2 := ComputeFingerprint("frontend", "TypeError", m1, r1, "")
	if fpNoStack1 != fpNoStack2 || fpNoStack1 == fpDynamic1 {
		t.Fatalf("expected empty stack fallback consistency and separation from stacked fingerprint")
	}
}

func TestObservabilityServiceNATMultiDimensionalRateLimiting(t *testing.T) {
	store := newMemObservabilityStore()
	svc := NewObservabilityService(store, ObservabilityOptions{
		IPPerMinute:     1,
		UserPerMinute:   2,
		SchoolPerMinute: 3,
		FPPerMinute:     1,
	})
	t.Cleanup(func() { _ = svc.Shutdown(context.Background()) })

	natIP := "203.0.113.55"

	// Two authenticated users behind the same campus NAT IP have independent user & (school, user, fp) buckets
	if !svc.AllowClientRequest(natIP, "sch_campus", "usr_student_1") {
		t.Fatal("expected first request for usr_student_1 to be allowed")
	}
	if !svc.AllowClientRequest(natIP, "sch_campus", "usr_student_2") {
		t.Fatal("expected first request for usr_student_2 behind same NAT IP to be allowed")
	}
	if !svc.AllowClientRequest(natIP, "sch_campus", "usr_student_1") {
		t.Fatal("expected second request for usr_student_1 to be allowed")
	}
	// 4th request for sch_campus exceeds SchoolPerMinute=3 aggregate cap even for a fresh user
	if svc.AllowClientRequest(natIP, "sch_campus", "usr_student_3") {
		t.Fatal("expected per-school aggregate cap (3/min) to block 4th request in sch_campus")
	}
	// Another school behind the same NAT IP is unaffected
	if !svc.AllowClientRequest(natIP, "sch_other", "usr_other_1") {
		t.Fatal("expected another school behind same NAT IP to be allowed")
	}

	// Anonymous traffic on the same IP still uses strict IPPerMinute=1
	if !svc.AllowClientRequest(natIP, "", "") {
		t.Fatal("expected first anonymous request on NAT IP to be allowed")
	}
	if svc.AllowClientRequest(natIP, "", "") {
		t.Fatal("expected second anonymous request on NAT IP to be rate-limited")
	}

	// Fingerprint rate limiting isolates authenticated users behind the same NAT IP
	ev := []ClientErrorPayload{{ErrorType: "TypeError", Message: "same error", Route: "/student/hub"}}
	r1, err := svc.IngestClientErrorsWithActor(context.Background(), natIP, "usr_student_1", "student", "sch_campus", "req-nat-1", ev)
	if err != nil || r1.Accepted != 1 {
		t.Fatalf("expected usr_student_1 event accepted, got res=%+v err=%v", r1, err)
	}
	r2, err := svc.IngestClientErrorsWithActor(context.Background(), natIP, "usr_student_2", "student", "sch_campus", "req-nat-2", ev)
	if err != nil || r2.Accepted != 1 {
		t.Fatalf("expected usr_student_2 same-fingerprint event behind same NAT IP accepted, got res=%+v err=%v", r2, err)
	}
	// Repeat by usr_student_1 exceeds FPPerMinute=1
	r1Repeat, err := svc.IngestClientErrorsWithActor(context.Background(), natIP, "usr_student_1", "student", "sch_campus", "req-nat-3", ev)
	if err != nil || r1Repeat.Accepted != 0 || r1Repeat.RateLimitDropped != 1 {
		t.Fatalf("expected repeat by usr_student_1 rate-limited, got res=%+v err=%v", r1Repeat, err)
	}
}

type failingBatchObsStore struct {
	*memObservabilityStore
	batchErr error
}

func (f *failingBatchObsStore) RecordErrorBatch(_ context.Context, _ []repository.RecordErrorInput) ([]repository.RecordErrorResult, error) {
	return nil, f.batchErr
}

func TestObservabilityServiceIngestPropagatesStoreErrors(t *testing.T) {
	cases := []struct {
		name       string
		storeErr   error
		wantStatus int
		wantCode   string
	}{
		{
			name:       "deadline exceeded maps to 503",
			storeErr:   context.DeadlineExceeded,
			wantStatus: http.StatusServiceUnavailable,
			wantCode:   "TELEMETRY_STORAGE_UNAVAILABLE",
		},
		{
			name:       "pg connection exception maps to 503",
			storeErr:   &pgconn.PgError{Code: "08006", Message: "connection failure"},
			wantStatus: http.StatusServiceUnavailable,
			wantCode:   "TELEMETRY_STORAGE_UNAVAILABLE",
		},
		{
			name:       "generic db error maps to 500",
			storeErr:   errors.New("constraint violation on events insert"),
			wantStatus: http.StatusInternalServerError,
			wantCode:   "INTERNAL_ERROR",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			store := &failingBatchObsStore{
				memObservabilityStore: newMemObservabilityStore(),
				batchErr:              tc.storeErr,
			}
			svc := NewObservabilityService(store, ObservabilityOptions{IPPerMinute: 100, FPPerMinute: 100})
			t.Cleanup(func() { _ = svc.Shutdown(context.Background()) })

			_, err := svc.IngestClientErrorsWithActor(context.Background(), "10.0.0.1", "usr_1", "teacher", "sch_1", "req-err-1", []ClientErrorPayload{
				{ErrorType: "TypeError", Message: "boom", Route: "/teacher/classes"},
			})
			if err == nil {
				t.Fatalf("expected error from IngestClientErrorsWithActor, got nil")
			}
			appErr, ok := errors.AsType[*apierror.AppError](err)
			if !ok {
				t.Fatalf("expected *apierror.AppError, got %T (%v)", err, err)
			}
			if appErr.Status != tc.wantStatus || appErr.Code != tc.wantCode {
				t.Fatalf("expected status=%d code=%q, got status=%d code=%q", tc.wantStatus, tc.wantCode, appErr.Status, appErr.Code)
			}
		})
	}
}

func TestObservabilityServiceFailClosedTenantIsolation(t *testing.T) {
	store := newMemObservabilityStore()
	svc := NewObservabilityService(store, ObservabilityOptions{IPPerMinute: 100, FPPerMinute: 100})
	t.Cleanup(func() { _ = svc.Shutdown(context.Background()) })

	sch1Res, err := store.RecordError(context.Background(), repository.RecordErrorInput{
		SchoolID: "sch_1", Fingerprint: "fp_tenant_iso_1", Source: "backend", ErrorType: "DBError",
		NormalizedMessage: "db error", Message: "db error", Route: "/api/classes",
		ReleaseVersion: "v1.0.0", Role: "teacher", SampleEvent: true, OccurredAt: time.Now().UTC(),
	})
	if err != nil {
		t.Fatalf("seed sch_1 group: %v", err)
	}
	sch1GID := sch1Res.GroupID
	sysRes, err := store.RecordError(context.Background(), repository.RecordErrorInput{
		SchoolID: "", Fingerprint: "fp_sys_iso_1", Source: "frontend", ErrorType: "LoginError",
		NormalizedMessage: "login error", Message: "login error", Route: "/login",
		ReleaseVersion: "v1.0.0", Role: "anonymous", SampleEvent: true, OccurredAt: time.Now().UTC(),
	})
	if err != nil {
		t.Fatalf("seed system group: %v", err)
	}
	sysGID := sysRes.GroupID

	// Empty schoolID under school/default scope must fail-closed (return empty, never full table)
	groups, total, err := svc.ListErrorGroups(context.Background(), repository.ErrorGroupFilter{Scope: repository.ErrorScopeSchool, SchoolID: ""})
	if err != nil || total != 0 || len(groups) != 0 {
		t.Fatalf("expected fail-closed empty list for school scope with empty schoolID, got total=%d len=%d err=%v", total, len(groups), err)
	}
	summary, err := svc.SummarizeErrorGroups(context.Background(), repository.ErrorGroupFilter{Scope: "", SchoolID: ""})
	if err != nil || summary.TotalGroups != 0 {
		t.Fatalf("expected fail-closed zero summary for empty schoolID, got %+v err=%v", summary, err)
	}
	events, evTotal, err := svc.ListErrorEvents(context.Background(), repository.ErrorEventFilter{Scope: repository.ErrorScopeSchool, SchoolID: ""})
	if err != nil || evTotal != 0 || len(events) != 0 {
		t.Fatalf("expected fail-closed empty events for empty schoolID, got total=%d len=%d err=%v", evTotal, len(events), err)
	}

	// Empty schoolID with allowSystemScope=false must still fail-closed with 404 on tenant group
	if _, err := svc.GetErrorGroupDetailScoped(context.Background(), "", false, sch1GID, 10, 0); err == nil {
		t.Fatalf("expected 404 for non-whitelisted school-less admin inspecting tenant group")
	} else if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Status != http.StatusNotFound {
		t.Fatalf("expected 404 AppError, got %v", err)
	}
	if _, _, err := svc.UpdateErrorGroupStatus(context.Background(), "", false, sch1GID, repository.ErrorGroupStatusResolved, "usr_ops", "v1.0.1"); err == nil {
		t.Fatalf("expected 404 for non-whitelisted school-less admin updating tenant group")
	} else if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Status != http.StatusNotFound {
		t.Fatalf("expected 404 AppError, got %v", err)
	}

	// Bound-school whitelisted admin (sch_2) must still get 404 on another school's (sch_1) group
	if _, err := svc.GetErrorGroupDetailScoped(context.Background(), "sch_2", true, sch1GID, 10, 0); err == nil {
		t.Fatalf("expected 404 for bound-school admin inspecting another school's group")
	} else if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Status != http.StatusNotFound {
		t.Fatalf("expected 404 AppError, got %v", err)
	}
	if _, _, err := svc.UpdateErrorGroupStatus(context.Background(), "sch_2", true, sch1GID, repository.ErrorGroupStatusResolved, "usr_ops", "v1.0.1"); err == nil {
		t.Fatalf("expected 404 for bound-school admin updating another school's group")
	} else if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Status != http.StatusNotFound {
		t.Fatalf("expected 404 AppError, got %v", err)
	}

	// Pure platform super-admin (schoolID="" && allowSystemScope=true) can inspect & update both system and tenant groups
	if detail, err := svc.GetErrorGroupDetailScoped(context.Background(), "", true, sysGID, 10, 0); err != nil || detail == nil || detail.Group.ID != sysGID {
		t.Fatalf("expected system group detail for platform admin, got detail=%+v err=%v", detail, err)
	}
	if detail, err := svc.GetErrorGroupDetailScoped(context.Background(), "", true, sch1GID, 10, 0); err != nil || detail == nil || detail.Group.ID != sch1GID {
		t.Fatalf("expected tenant group detail for pure platform super-admin, got detail=%+v err=%v", detail, err)
	}
	if _, updated, err := svc.UpdateErrorGroupStatus(context.Background(), "", true, sch1GID, repository.ErrorGroupStatusResolved, "usr_ops", "v1.0.1"); err != nil || updated == nil || updated.Status != repository.ErrorGroupStatusResolved || updated.SchoolID != "sch_1" {
		t.Fatalf("expected pure platform super-admin to resolve tenant group, got updated=%+v err=%v", updated, err)
	}
}

func TestObservabilityServiceWebhookAlerting(t *testing.T) {
	restoreLoopback := ai.EnableLoopbackForTest()
	defer restoreLoopback()

	t.Run("unconfigured webhook is graceful no-op", func(t *testing.T) {
		store := newMemObservabilityStore()
		svc := NewObservabilityService(store, ObservabilityOptions{
			AlertConfig: &ObservabilityAlertConfig{WebhookURL: ""},
		})
		t.Cleanup(func() { _ = svc.Shutdown(context.Background()) })
		if svc.alerter.enabled() {
			t.Fatalf("expected alerter to be disabled when WebhookURL is empty")
		}
		svc.RecordBackendError(context.Background(), observability.ServerErrorRecord{
			ErrorType:  "InternalError",
			Message:    "noop test",
			HTTPStatus: 500,
			SchoolID:   "sch_1",
		})
	})

	t.Run("triggers new_error_group, cooldown dedup, reopened_error_group, 5xx_spike, queue_drop with HMAC and redaction", func(t *testing.T) {
		var mu sync.Mutex
		var received []ObservabilityAlertPayload
		var signatures []string
		var rawBodies [][]byte

		secret := "test-webhook-secret-2026"
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			body, _ := io.ReadAll(r.Body)
			var payload ObservabilityAlertPayload
			_ = json.Unmarshal(body, &payload)
			mu.Lock()
			received = append(received, payload)
			signatures = append(signatures, r.Header.Get("X-TriEduOS-Signature"))
			rawBodies = append(rawBodies, body)
			mu.Unlock()
			w.WriteHeader(http.StatusOK)
		}))
		defer srv.Close()

		store := newMemObservabilityStore()
		svc := NewObservabilityService(store, ObservabilityOptions{
			IPPerMinute: 100,
			FPPerMinute: 100,
			AlertConfig: &ObservabilityAlertConfig{
				WebhookURL:           srv.URL,
				WebhookSecret:        secret,
				Cooldown:             10 * time.Minute,
				ServerErrorWindow:    5 * time.Minute,
				ServerErrorThreshold: 3,
				DropThreshold:        2,
				HTTPTimeout:          2 * time.Second,
				Environment:          "test",
			},
			AlertHTTPClient: srv.Client(),
		})

		// 1. Trigger new_error_group + 5xx_spike (3 backend 500 errors of same fingerprint)
		// Same fingerprint must only fire new_error_group ONCE (cooldown dedup), and 5xx_spike ONCE on the 3rd error.
		for range 4 {
			svc.RecordBackendError(context.Background(), observability.ServerErrorRecord{
				ErrorType:      "DatabaseError",
				Message:        "failed for alice@school.edu phone 13800138000 Bearer secret_jwt_token apiKey=sk-secretkey1234567890",
				Route:          "/api/v1/classes?token=secret123",
				ReleaseVersion: "rel_1",
				HTTPStatus:     500,
				SchoolID:       "sch_alert",
			})
		}

		// Wait for backend worker to persist group so we can resolve it
		deadline := time.Now().Add(2 * time.Second)
		var groupID string
		for time.Now().Before(deadline) {
			groups, _, _ := svc.ListErrorGroups(context.Background(), repository.ErrorGroupFilter{SchoolID: "sch_alert"})
			if len(groups) == 1 {
				groupID = groups[0].ID
				break
			}
			time.Sleep(10 * time.Millisecond)
		}
		if groupID == "" {
			t.Fatalf("expected backend error group to be persisted")
		}

		// 2. Resolve the group in rel_1, then send the same error in rel_2 -> triggers reopened_error_group
		if _, _, err := svc.UpdateErrorGroupStatus(context.Background(), "sch_alert", false, groupID, repository.ErrorGroupStatusResolved, "usr_admin", "rel_1"); err != nil {
			t.Fatalf("UpdateErrorGroupStatus resolved: %v", err)
		}
		svc.RecordBackendError(context.Background(), observability.ServerErrorRecord{
			ErrorType:      "DatabaseError",
			Message:        "failed for alice@school.edu phone 13800138000 Bearer secret_jwt_token apiKey=sk-secretkey1234567890",
			Route:          "/api/v1/classes?token=secret123",
			ReleaseVersion: "rel_2",
			HTTPStatus:     500,
			SchoolID:       "sch_alert",
		})

		// 3. Simulate queue drop reaching DropThreshold=2
		svc.alerter.observeQueueDrop(2, defaultObsQueueSize)

		// Flush all queued alerts cleanly via Shutdown
		if err := svc.Shutdown(context.Background()); err != nil {
			t.Fatalf("Shutdown: %v", err)
		}

		mu.Lock()
		defer mu.Unlock()
		counts := map[string]int{}
		for i, p := range received {
			counts[p.AlertType]++
			// Verify HMAC-SHA256 signature
			mac := hmac.New(sha256.New, []byte(secret))
			mac.Write(rawBodies[i])
			wantSig := "sha256=" + hex.EncodeToString(mac.Sum(nil))
			if signatures[i] != wantSig {
				t.Fatalf("alert %d (%s): signature mismatch got=%q want=%q", i, p.AlertType, signatures[i], wantSig)
			}
			// Verify strict PII/secret redaction
			bodyStr := string(rawBodies[i])
			for _, leaked := range []string{"alice@school.edu", "13800138000", "secret_jwt_token", "sk-secretkey1234567890", "secret123"} {
				if strings.Contains(bodyStr, leaked) {
					t.Fatalf("alert %s leaked sensitive string %q: %s", p.AlertType, leaked, bodyStr)
				}
			}
		}

		if counts["new_error_group"] != 1 {
			t.Fatalf("expected exactly 1 new_error_group alert (cooldown dedup), got %+v", counts)
		}
		if counts["5xx_spike"] != 1 {
			t.Fatalf("expected exactly 1 5xx_spike alert (cooldown dedup), got %+v", counts)
		}
		if counts["reopened_error_group"] != 1 {
			t.Fatalf("expected exactly 1 reopened_error_group alert, got %+v", counts)
		}
		if counts["queue_drop"] != 1 {
			t.Fatalf("expected exactly 1 queue_drop alert, got %+v", counts)
		}
	})

	t.Run("failing webhook does not block RecordBackendError", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusInternalServerError)
		}))
		defer srv.Close()

		store := newMemObservabilityStore()
		svc := NewObservabilityService(store, ObservabilityOptions{
			AlertConfig: &ObservabilityAlertConfig{
				WebhookURL:  srv.URL,
				HTTPTimeout: 1 * time.Second,
				Environment: "test",
			},
			AlertHTTPClient: srv.Client(),
		})
		start := time.Now()
		svc.RecordBackendError(context.Background(), observability.ServerErrorRecord{
			ErrorType:  "UpstreamError",
			Message:    "boom",
			HTTPStatus: 502,
			SchoolID:   "sch_1",
		})
		if elapsed := time.Since(start); elapsed > 300*time.Millisecond {
			t.Fatalf("RecordBackendError took too long (%v); alerting must be async", elapsed)
		}
		if err := svc.Shutdown(context.Background()); err != nil {
			t.Fatalf("Shutdown: %v", err)
		}
	})
}

func TestObservabilityAlerterFrontendIsolationAndNoCriticalEscalation(t *testing.T) {
	restoreLoopback := ai.EnableLoopbackForTest()
	defer restoreLoopback()

	t.Run("anonymous frontend events with forged httpStatus 500 persist to store without firing webhook alerts", func(t *testing.T) {
		var mu sync.Mutex
		var received []ObservabilityAlertPayload

		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			body, _ := io.ReadAll(r.Body)
			var p ObservabilityAlertPayload
			_ = json.Unmarshal(body, &p)
			mu.Lock()
			received = append(received, p)
			mu.Unlock()
			w.WriteHeader(http.StatusOK)
		}))
		defer srv.Close()

		store := newMemObservabilityStore()
		svc := NewObservabilityService(store, ObservabilityOptions{
			IPPerMinute:         100,
			FPPerMinute:         100,
			AnonEventsPerMinute: 100,
			AlertConfig: &ObservabilityAlertConfig{
				WebhookURL:           srv.URL,
				Cooldown:             10 * time.Minute,
				ClientErrorWindow:    5 * time.Minute,
				ClientErrorThreshold: 1,
				HTTPTimeout:          2 * time.Second,
				Environment:          "test",
			},
			AlertHTTPClient: srv.Client(),
		})

		status500 := 500
		for i := range 5 {
			res, err := svc.IngestClientErrorsWithActor(
				context.Background(),
				"198.51.100.9",
				"",
				"anonymous",
				"",
				fmt.Sprintf("req-anon-500-%d", i),
				[]ClientErrorPayload{{
					ErrorType:  "TypeError",
					Message:    fmt.Sprintf("forged anonymous crash %d", i),
					Route:      "/login",
					HTTPStatus: &status500,
				}},
			)
			if err != nil || res.Accepted != 1 {
				t.Fatalf("expected anonymous event %d persisted for diagnostics, got res=%+v err=%v", i, res, err)
			}
		}

		// Also verify direct alerter.observeError with anonymous frontend event & HTTPStatus=500 triggers zero alerts.
		svc.alerter.observeError(repository.RecordErrorInput{
			SchoolID:    "",
			Fingerprint: "fp_anon_direct_500",
			Source:      "frontend",
			ErrorType:   "FakeFatal",
			Message:     "spoofed 500",
			Role:        "anonymous",
			HTTPStatus:  &status500,
			OccurredAt:  time.Now().UTC(),
		}, repository.RecordErrorResult{IsNew: true})

		if err := svc.Shutdown(context.Background()); err != nil {
			t.Fatalf("Shutdown: %v", err)
		}

		mu.Lock()
		defer mu.Unlock()
		if len(received) != 0 {
			t.Fatalf("expected 0 webhook alerts for anonymous frontend events, got %d: %+v", len(received), received)
		}
		if len(store.groups) == 0 {
			t.Fatalf("expected anonymous frontend events to still be stored for admin diagnostics")
		}
	})

	t.Run("authenticated frontend events with httpStatus 500 only emit warning after aggregate threshold", func(t *testing.T) {
		var mu sync.Mutex
		var received []ObservabilityAlertPayload

		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			body, _ := io.ReadAll(r.Body)
			var p ObservabilityAlertPayload
			_ = json.Unmarshal(body, &p)
			mu.Lock()
			received = append(received, p)
			mu.Unlock()
			w.WriteHeader(http.StatusOK)
		}))
		defer srv.Close()

		store := newMemObservabilityStore()
		svc := NewObservabilityService(store, ObservabilityOptions{
			IPPerMinute:         100,
			UserPerMinute:       100,
			FPPerMinute:         100,
			UserEventsPerMinute: 100,
			AlertConfig: &ObservabilityAlertConfig{
				WebhookURL:           srv.URL,
				Cooldown:             10 * time.Minute,
				ClientErrorWindow:    5 * time.Minute,
				ClientErrorThreshold: 3,
				HTTPTimeout:          2 * time.Second,
				Environment:          "test",
			},
			AlertHTTPClient: srv.Client(),
		})

		status500 := 500
		ev := []ClientErrorPayload{{
			ErrorType:  "ChunkLoadError",
			Message:    "failed to load module",
			Route:      "/teacher/classes",
			HTTPStatus: &status500,
		}}

		// Send 4 identical authenticated frontend events (threshold = 3)
		for i := range 4 {
			res, err := svc.IngestClientErrorsWithActor(
				context.Background(),
				"198.51.100.10",
				"usr_teacher_1",
				"teacher",
				"sch_1",
				fmt.Sprintf("req-auth-fe-%d", i),
				ev,
			)
			if err != nil || res.Accepted != 1 {
				t.Fatalf("event %d ingest failed: res=%+v err=%v", i, res, err)
			}
		}

		if err := svc.Shutdown(context.Background()); err != nil {
			t.Fatalf("Shutdown: %v", err)
		}

		mu.Lock()
		defer mu.Unlock()
		if len(received) != 1 {
			t.Fatalf("expected exactly 1 aggregated client warning alert, got %d: %+v", len(received), received)
		}
		if received[0].Severity != "warning" {
			t.Fatalf("expected frontend alert severity=warning (never critical), got %q", received[0].Severity)
		}
		if received[0].AlertType != "client_error_spike" || received[0].Source != "frontend" {
			t.Fatalf("unexpected frontend alert payload: %+v", received[0])
		}
	})
}

func TestObservabilityAlerterPriorityIsolationUnderFrontendFlood(t *testing.T) {
	restoreLoopback := ai.EnableLoopbackForTest()
	defer restoreLoopback()

	gate := make(chan struct{})
	firstEntered := make(chan struct{}, 1)

	var mu sync.Mutex
	var received []ObservabilityAlertPayload

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		var p ObservabilityAlertPayload
		_ = json.Unmarshal(body, &p)
		select {
		case firstEntered <- struct{}{}:
			<-gate
		default:
		}
		mu.Lock()
		received = append(received, p)
		mu.Unlock()
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()

	store := newMemObservabilityStore()
	svc := NewObservabilityService(store, ObservabilityOptions{
		AlertConfig: &ObservabilityAlertConfig{
			WebhookURL:           srv.URL,
			Cooldown:             10 * time.Minute,
			ServerErrorWindow:    5 * time.Minute,
			ServerErrorThreshold: 50,
			ClientErrorWindow:    5 * time.Minute,
			ClientErrorThreshold: 1,
			HTTPTimeout:          5 * time.Second,
			Environment:          "test",
		},
		AlertHTTPClient: srv.Client(),
	})

	status500 := 500
	// Trigger one client alert so the worker enters HTTP send and blocks on gate.
	svc.alerter.observeError(repository.RecordErrorInput{
		SchoolID:    "sch_flood",
		Fingerprint: "fp_fe_gate",
		Source:      "frontend",
		ErrorType:   "ClientFlood",
		Message:     "gate client error",
		Role:        "student",
		HTTPStatus:  &status500,
		OccurredAt:  time.Now().UTC(),
	}, repository.RecordErrorResult{IsNew: true})
	<-firstEntered

	// Flood far more unique frontend fingerprints than clientAlertCh capacity (32).
	for i := range defaultObsClientAlertQueueSize + 40 {
		svc.alerter.observeError(repository.RecordErrorInput{
			SchoolID:    "sch_flood",
			Fingerprint: fmt.Sprintf("fp_fe_flood_%d", i),
			Source:      "frontend",
			ErrorType:   "ClientFlood",
			Message:     fmt.Sprintf("flood error %d", i),
			Role:        "student",
			HTTPStatus:  &status500,
			OccurredAt:  time.Now().UTC(),
		}, repository.RecordErrorResult{IsNew: true})
	}

	// Now enqueue 10 genuine backend 5xx/panic alerts while clientAlertCh is completely saturated.
	const backendAlerts = 10
	for i := range backendAlerts {
		svc.alerter.observeError(repository.RecordErrorInput{
			SchoolID:    "sch_prod",
			Fingerprint: fmt.Sprintf("fp_be_panic_%d", i),
			Source:      "backend",
			ErrorType:   "RecoveredPanic",
			Message:     fmt.Sprintf("panic %d", i),
			Role:        "teacher",
			HTTPStatus:  &status500,
			OccurredAt:  time.Now().UTC(),
		}, repository.RecordErrorResult{IsNew: true})
	}

	// Unblock webhook and drain cleanly.
	close(gate)
	if err := svc.Shutdown(context.Background()); err != nil {
		t.Fatalf("Shutdown: %v", err)
	}

	if dropped := svc.alerter.droppedAlerts.Load(); dropped != 0 {
		t.Fatalf("expected 0 dropped backend alerts under frontend flood, got %d", dropped)
	}
	if droppedClient := svc.alerter.droppedClientAlerts.Load(); droppedClient == 0 {
		t.Fatalf("expected saturated clientAlertCh to drop overflow client alerts")
	}

	mu.Lock()
	defer mu.Unlock()
	backendCount := 0
	// After the initial gated client alert (index 0), the next backendAlerts deliveries must all be backend critical alerts.
	for idx, p := range received {
		if p.Source == "backend" {
			backendCount++
			if p.Severity != "critical" {
				t.Fatalf("expected backend alert severity=critical, got %+v", p)
			}
			if idx > backendAlerts {
				t.Fatalf("expected backend alerts prioritized before queued client alerts, saw backend alert at index %d", idx)
			}
		} else if p.Severity == "critical" {
			t.Fatalf("frontend alert must never be critical: %+v", p)
		}
	}
	if backendCount != backendAlerts {
		t.Fatalf("expected all %d backend alerts delivered, got %d", backendAlerts, backendCount)
	}
}

func TestObservabilityAlerterBoundedLRUEvictionAndDomainIsolation(t *testing.T) {
	restoreLoopback := ai.EnableLoopbackForTest()
	defer restoreLoopback()

	baseNow := time.Date(2026, 12, 27, 10, 0, 0, 0, time.UTC)
	stopCh := make(chan struct{})
	alerter := newObservabilityAlerter(ObservabilityAlertConfig{
		WebhookURL:           "http://127.0.0.1:1/unused",
		Cooldown:             15 * time.Minute,
		ClientErrorWindow:    5 * time.Minute,
		ClientErrorThreshold: 1,
		Environment:          "test",
	}, nil, func() time.Time { return baseNow }, stopCh)

	// Shrink backend caches to small capacity to verify strict single-oldest LRU eviction (no clear()).
	alerter.backendCooldowns = newBoundedLRU[time.Time](3)
	alerter.clientCooldowns = newBoundedLRU[time.Time](3)
	alerter.clientErrWindows = newBoundedLRU[[]time.Time](3)

	// 1. Insert k1, k2, k3 into backendCooldowns; access k1 (making k2 the LRU tail); insert k4.
	alerter.mu.Lock()
	if !alerter.allowCooldownLocked(alerter.backendCooldowns, "k1", baseNow) {
		t.Fatal("expected k1 allowed")
	}
	if !alerter.allowCooldownLocked(alerter.backendCooldowns, "k2", baseNow) {
		t.Fatal("expected k2 allowed")
	}
	if !alerter.allowCooldownLocked(alerter.backendCooldowns, "k3", baseNow) {
		t.Fatal("expected k3 allowed")
	}
	// Touch k1 (blocked by cooldown, moves k1 to MRU front; k2 is now oldest LRU tail)
	if alerter.allowCooldownLocked(alerter.backendCooldowns, "k1", baseNow.Add(time.Second)) {
		t.Fatal("expected k1 suppressed by cooldown")
	}
	// Insert k4 -> must evict ONLY k2, preserving k1 and k3!
	if !alerter.allowCooldownLocked(alerter.backendCooldowns, "k4", baseNow.Add(2*time.Second)) {
		t.Fatal("expected k4 allowed")
	}
	if alerter.backendCooldowns.len() != 3 {
		t.Fatalf("expected backendCooldowns len=3, got %d", alerter.backendCooldowns.len())
	}
	if _, ok := alerter.backendCooldowns.peek("k2"); ok {
		t.Fatal("expected oldest entry k2 to be evicted by LRU")
	}
	for _, kept := range []string{"k1", "k3", "k4"} {
		if _, ok := alerter.backendCooldowns.peek(kept); !ok {
			t.Fatalf("expected %q to remain in backendCooldowns (must not clear table)", kept)
		}
	}
	alerter.mu.Unlock()

	// 2. High-cardinality frontend errors must never evict backend cooldown entries.
	status500 := 500
	alerter.observeError(repository.RecordErrorInput{
		SchoolID:    "sch_1",
		Fingerprint: "fp_be_keep",
		Source:      "backend",
		ErrorType:   "DBError",
		Message:     "backend error",
		HTTPStatus:  &status500,
	}, repository.RecordErrorResult{IsNew: true})
	// Drain initial backend alert
	<-alerter.backendAlertCh

	// Flood 50 unique authenticated frontend fingerprints.
	for i := range 50 {
		alerter.observeError(repository.RecordErrorInput{
			SchoolID:    "sch_1",
			Fingerprint: fmt.Sprintf("fp_fe_high_card_%d", i),
			Source:      "frontend",
			ErrorType:   "ClientNoise",
			Message:     "noise",
			Role:        "student",
			HTTPStatus:  &status500,
		}, repository.RecordErrorResult{IsNew: true})
	}

	// Re-observing fp_be_keep (even with IsNew=true) must still be deduplicated by backendCooldowns.
	alerter.observeError(repository.RecordErrorInput{
		SchoolID:    "sch_1",
		Fingerprint: "fp_be_keep",
		Source:      "backend",
		ErrorType:   "DBError",
		Message:     "backend error",
		HTTPStatus:  &status500,
	}, repository.RecordErrorResult{IsNew: true})
	select {
	case unexpected := <-alerter.backendAlertCh:
		t.Fatalf("expected backend cooldown preserved across frontend flood, got alert: %+v", unexpected)
	default:
	}
}

func TestObservabilityServiceAnonymousAndSessionEventQuotaRateLimiting(t *testing.T) {
	store := newMemObservabilityStore()
	svc := NewObservabilityService(store, ObservabilityOptions{
		IPPerMinute:         100,
		UserPerMinute:       100,
		FPPerMinute:         100,
		AnonEventsPerMinute: 6,
		UserEventsPerMinute: 8,
		MaxAnonBatchEvents:  4,
	})
	t.Cleanup(func() { _ = svc.Shutdown(context.Background()) })

	// 1. Anonymous batch larger than MaxAnonBatchEvents (4) returns 429 TELEMETRY_RATE_LIMITED
	bigAnon := make([]ClientErrorPayload, 5)
	for i := range bigAnon {
		bigAnon[i] = ClientErrorPayload{ErrorType: "TypeError", Message: fmt.Sprintf("anon batch %d", i)}
	}
	if _, err := svc.IngestClientErrorsWithActor(context.Background(), "203.0.113.70", "", "anonymous", "", "req-1", bigAnon); err == nil {
		t.Fatal("expected 429 for anonymous batch exceeding MaxAnonBatchEvents")
	} else if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Status != http.StatusTooManyRequests || appErr.Code != "TELEMETRY_RATE_LIMITED" {
		t.Fatalf("expected 429 TELEMETRY_RATE_LIMITED, got %v", err)
	}

	// 2. Anonymous cumulative event quota (6/min): 4 accepted, next 3 rejected with 429 TELEMETRY_RATE_LIMITED
	batch4 := bigAnon[:4]
	if res, err := svc.IngestClientErrorsWithActor(context.Background(), "203.0.113.71", "", "anonymous", "", "req-2", batch4); err != nil || res.Accepted != 4 {
		t.Fatalf("expected first 4 anonymous events accepted, got res=%+v err=%v", res, err)
	}
	if _, err := svc.IngestClientErrorsWithActor(context.Background(), "203.0.113.71", "", "anonymous", "", "req-3", bigAnon[:3]); err == nil {
		t.Fatal("expected 429 when anonymous cumulative event quota exceeded")
	} else if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Status != http.StatusTooManyRequests || appErr.Code != "TELEMETRY_RATE_LIMITED" {
		t.Fatalf("expected 429 TELEMETRY_RATE_LIMITED, got %v", err)
	}

	// 3. Authenticated user behind same NAT IP has independent user event quota (8/min)
	natIP := "203.0.113.71"
	if res, err := svc.IngestClientErrorsWithActor(context.Background(), natIP, "usr_1", "student", "sch_1", "req-u1-1", bigAnon); err != nil || res.Accepted != 5 {
		t.Fatalf("expected authenticated usr_1 batch of 5 accepted behind exhausted anon IP, got res=%+v err=%v", res, err)
	}
	// Another 5 events for usr_1 exceeds UserEventsPerMinute=8 -> 429 TELEMETRY_RATE_LIMITED
	if _, err := svc.IngestClientErrorsWithActor(context.Background(), natIP, "usr_1", "student", "sch_1", "req-u1-2", bigAnon); err == nil {
		t.Fatal("expected 429 when authenticated user event quota exceeded")
	} else if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Status != http.StatusTooManyRequests || appErr.Code != "TELEMETRY_RATE_LIMITED" {
		t.Fatalf("expected 429 TELEMETRY_RATE_LIMITED, got %v", err)
	}
	// Distinct authenticated user usr_2 behind the same NAT IP is unaffected
	if res, err := svc.IngestClientErrorsWithActor(context.Background(), natIP, "usr_2", "teacher", "sch_1", "req-u2-1", bigAnon); err != nil || res.Accepted != 5 {
		t.Fatalf("expected distinct authenticated usr_2 unaffected behind same NAT IP, got res=%+v err=%v", res, err)
	}
}

func TestObservabilityAlerterWebhookSSRFAndRedirectBlocking(t *testing.T) {
	t.Run("rejects unsafe webhook URLs at initialization and send", func(t *testing.T) {
		cases := []struct {
			name string
			url  string
			env  string
		}{
			{name: "http in production", url: "http://alerts.example.com/hook", env: "production"},
			{name: "loopback in production", url: "https://127.0.0.1/hook", env: "production"},
			{name: "loopback without test opt-in", url: "http://127.0.0.1:8080/hook", env: "development"},
			{name: "private RFC1918 IP", url: "https://10.0.0.1/hook", env: "development"},
			{name: "cloud metadata IP", url: "http://169.254.169.254/latest/meta-data", env: "development"},
		}
		for _, tc := range cases {
			t.Run(tc.name, func(t *testing.T) {
				alerter := newObservabilityAlerter(ObservabilityAlertConfig{
					WebhookURL:  tc.url,
					Environment: tc.env,
				}, nil, nil, nil)
				if alerter.enabled() {
					t.Fatalf("expected webhook %q (env=%s) to be rejected at init", tc.url, tc.env)
				}
				// Even if cfg.WebhookURL were mutated directly, send() must re-validate and refuse.
				alerter.cfg.WebhookURL = tc.url
				alerter.send(context.Background(), ObservabilityAlertPayload{
					AlertType: "new_error_group",
					Severity:  "critical",
					Summary:   "ssrf probe",
				})
			})
		}
	})

	t.Run("blocks 302 redirect and never leaks HMAC signature to redirect target", func(t *testing.T) {
		restoreLoopback := ai.EnableLoopbackForTest()
		defer restoreLoopback()

		var redirectTargetHits atomic.Int32
		var leakedSignature atomic.Bool
		targetSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			redirectTargetHits.Add(1)
			if r.Header.Get("X-TriEduOS-Signature") != "" {
				leakedSignature.Store(true)
			}
			w.WriteHeader(http.StatusOK)
		}))
		defer targetSrv.Close()

		var webhookHits atomic.Int32
		redirectSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			webhookHits.Add(1)
			http.Redirect(w, r, targetSrv.URL+"/steal", http.StatusFound)
		}))
		defer redirectSrv.Close()

		store := newMemObservabilityStore()
		svc := NewObservabilityService(store, ObservabilityOptions{
			AlertConfig: &ObservabilityAlertConfig{
				WebhookURL:           redirectSrv.URL,
				WebhookSecret:        "top-secret-hmac-key",
				Cooldown:             time.Minute,
				ServerErrorWindow:    time.Minute,
				ServerErrorThreshold: 50,
				HTTPTimeout:          3 * time.Second,
				Environment:          "test",
			},
			AlertHTTPClient: redirectSrv.Client(),
		})

		svc.RecordBackendError(context.Background(), observability.ServerErrorRecord{
			SchoolID:   "sch_1",
			ErrorType:  "RecoveredPanic",
			Message:    "panic triggering webhook",
			HTTPStatus: 500,
		})
		if err := svc.Shutdown(context.Background()); err != nil {
			t.Fatalf("Shutdown: %v", err)
		}

		if webhookHits.Load() == 0 {
			t.Fatalf("expected initial webhook server to be hit")
		}
		if redirectTargetHits.Load() != 0 {
			t.Fatalf("expected 302 redirect target to NEVER be requested, got %d hits", redirectTargetHits.Load())
		}
		if leakedSignature.Load() {
			t.Fatalf("X-TriEduOS-Signature must never leak to redirect target")
		}
	})
}

func TestObservabilityServiceDBAnchoredRestartAndReopenAlerts(t *testing.T) {
	restoreLoopback := ai.EnableLoopbackForTest()
	defer restoreLoopback()

	var mu sync.Mutex
	var received []ObservabilityAlertPayload
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		var p ObservabilityAlertPayload
		_ = json.Unmarshal(body, &p)
		mu.Lock()
		received = append(received, p)
		mu.Unlock()
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()

	sharedStore := newMemObservabilityStore()
	newSvc := func() *ObservabilityService {
		return NewObservabilityService(sharedStore, ObservabilityOptions{
			AlertConfig: &ObservabilityAlertConfig{
				WebhookURL:           srv.URL,
				Cooldown:             15 * time.Minute,
				ServerErrorWindow:    5 * time.Minute,
				ServerErrorThreshold: 50,
				HTTPTimeout:          3 * time.Second,
				Environment:          "test",
			},
			AlertHTTPClient: srv.Client(),
		})
	}

	// Instance 1: first occurrence creates group (DB IsNew=true) -> triggers new_error_group.
	svc1 := newSvc()
	svc1.RecordBackendError(context.Background(), observability.ServerErrorRecord{
		SchoolID:       "sch_restart",
		ErrorType:      "DatabaseError",
		Message:        "connection reset",
		Route:          "/api/lessons",
		ReleaseVersion: "rel_1",
		HTTPStatus:     500,
	})
	if err := svc1.Shutdown(context.Background()); err != nil {
		t.Fatalf("svc1 Shutdown: %v", err)
	}

	mu.Lock()
	if len(received) != 1 || received[0].AlertType != "new_error_group" {
		t.Fatalf("expected 1 new_error_group from svc1, got %+v", received)
	}
	received = nil
	mu.Unlock()

	// Instance 2 (simulating process restart with empty memory):
	// Same open error group occurs again -> DB returns IsNew=false, Reopened=false -> NO alert storm!
	svc2 := newSvc()
	svc2.RecordBackendError(context.Background(), observability.ServerErrorRecord{
		SchoolID:       "sch_restart",
		ErrorType:      "DatabaseError",
		Message:        "connection reset",
		Route:          "/api/lessons",
		ReleaseVersion: "rel_1",
		HTTPStatus:     500,
	})
	if err := svc2.Shutdown(context.Background()); err != nil {
		t.Fatalf("svc2 Shutdown: %v", err)
	}

	mu.Lock()
	if len(received) != 0 {
		t.Fatalf("expected 0 alerts after restart for existing open group, got %+v", received)
	}
	mu.Unlock()

	// Resolve the group in DB, then start Instance 3 (another restart) and trigger error in rel_2 ->
	// DB returns Reopened=true -> triggers reopened_error_group without relying on in-memory cache!
	sharedStore.mu.Lock()
	var groupID string
	for _, g := range sharedStore.groups {
		groupID = g.ID
	}
	sharedStore.mu.Unlock()
	if groupID == "" {
		t.Fatal("expected group to exist in sharedStore")
	}

	svc3 := newSvc()
	if _, _, err := svc3.UpdateErrorGroupStatus(context.Background(), "sch_restart", true, groupID, "resolved", "admin_1", "rel_1"); err != nil {
		t.Fatalf("UpdateErrorGroupStatus: %v", err)
	}
	svc3.RecordBackendError(context.Background(), observability.ServerErrorRecord{
		SchoolID:       "sch_restart",
		ErrorType:      "DatabaseError",
		Message:        "connection reset",
		Route:          "/api/lessons",
		ReleaseVersion: "rel_2",
		HTTPStatus:     500,
	})
	if err := svc3.Shutdown(context.Background()); err != nil {
		t.Fatalf("svc3 Shutdown: %v", err)
	}

	mu.Lock()
	defer mu.Unlock()
	if len(received) != 1 || received[0].AlertType != "reopened_error_group" {
		t.Fatalf("expected 1 reopened_error_group from svc3 after DB reopen, got %+v", received)
	}
}

func TestObservabilityServiceShutdownBoundedTimeoutNoGoroutineLeak(t *testing.T) {
	restoreLoopback := ai.EnableLoopbackForTest()
	defer restoreLoopback()

	reqStarted := make(chan struct{}, 1)
	reqCanceled := make(chan struct{}, 1)
	slowSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		select {
		case reqStarted <- struct{}{}:
		default:
		}
		select {
		case <-r.Context().Done():
			select {
			case reqCanceled <- struct{}{}:
			default:
			}
		case <-time.After(5 * time.Second):
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer slowSrv.Close()

	store := newMemObservabilityStore()
	svc := NewObservabilityService(store, ObservabilityOptions{
		AlertConfig: &ObservabilityAlertConfig{
			WebhookURL:           slowSrv.URL,
			Cooldown:             time.Minute,
			ServerErrorWindow:    time.Minute,
			ServerErrorThreshold: 50,
			HTTPTimeout:          5 * time.Second,
			Environment:          "test",
		},
		AlertHTTPClient: slowSrv.Client(),
	})

	svc.RecordBackendError(context.Background(), observability.ServerErrorRecord{
		SchoolID:   "sch_slow",
		ErrorType:  "RecoveredPanic",
		Message:    "slow webhook test",
		HTTPStatus: 500,
	})

	// Wait until the slow webhook request is in-flight.
	select {
	case <-reqStarted:
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for slow webhook request to start")
	}

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 120*time.Millisecond)
	defer cancel()
	start := time.Now()
	err := svc.Shutdown(shutdownCtx)
	elapsed := time.Since(start)

	if err != nil && !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("expected nil or context.DeadlineExceeded, got %v", err)
	}
	if elapsed > 800*time.Millisecond {
		t.Fatalf("Shutdown did not respect context timeout: elapsed=%v", elapsed)
	}

	// Verify the in-flight HTTP request was canceled so the alerter worker goroutine exits cleanly.
	select {
	case <-reqCanceled:
	case <-time.After(time.Second):
		t.Fatal("expected in-flight webhook request context to be canceled on shutdown timeout")
	}
}

func TestObservabilityAlerterRetryCooldownRollbackStatsAndGuidance(t *testing.T) {
	restoreLoopback := ai.EnableLoopbackForTest()
	defer restoreLoopback()

	t.Run("retries twice on 503/429 and delivers on 3rd attempt", func(t *testing.T) {
		var attempts atomic.Int32
		var lastPayload ObservabilityAlertPayload
		var mu sync.Mutex

		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			n := attempts.Add(1)
			body, _ := io.ReadAll(r.Body)
			if n == 1 {
				w.WriteHeader(http.StatusServiceUnavailable)
				return
			}
			if n == 2 {
				w.WriteHeader(http.StatusTooManyRequests)
				return
			}
			mu.Lock()
			_ = json.Unmarshal(body, &lastPayload)
			mu.Unlock()
			w.WriteHeader(http.StatusOK)
		}))
		defer srv.Close()

		alerter := newObservabilityAlerter(ObservabilityAlertConfig{
			WebhookURL:           srv.URL,
			Cooldown:             10 * time.Minute,
			ServerErrorWindow:    time.Minute,
			ServerErrorThreshold: 5,
			HTTPTimeout:          2 * time.Second,
			Environment:          "test",
			AllowLoopbackForTest: true,
		}, srv.Client(), nil, nil)
		alerter.retryBackoffs = []time.Duration{5 * time.Millisecond, 10 * time.Millisecond}

		alerter.observeError(repository.RecordErrorInput{
			SchoolID:    "sch_retry",
			Fingerprint: "fp_retry_ok",
			Source:      "backend",
			ErrorType:   "DatabaseError",
			Message:     "transient 503/429",
			Route:       "/api/test",
		}, repository.RecordErrorResult{GroupID: "grp_retry", IsNew: true})

		payload := <-alerter.backendAlertCh
		alerter.send(context.Background(), payload)

		if got := attempts.Load(); got != 3 {
			t.Fatalf("expected 3 attempts (2 retries + 1 success), got %d", got)
		}
		stats := alerter.AlertStats()
		if stats.SentAlerts != 1 || stats.FailedAlerts != 0 || stats.LastFailureAt != nil {
			t.Fatalf("unexpected alert stats after retry success: %+v", stats)
		}
		mu.Lock()
		guidance := lastPayload.Guidance
		mu.Unlock()
		if !strings.Contains(guidance, "/ops/observability") || strings.Contains(guidance, "AI 配额与系统诊断") {
			t.Fatalf("expected guidance to point to /ops/observability, got %q", guidance)
		}
	})

	t.Run("rolls back cooldown and increments failedAlerts when all retries fail", func(t *testing.T) {
		var attempts atomic.Int32
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			attempts.Add(1)
			_, _ = io.Copy(io.Discard, r.Body)
			w.WriteHeader(http.StatusInternalServerError)
		}))
		defer srv.Close()

		fixedNow := time.Date(2026, 12, 31, 10, 0, 0, 0, time.UTC)
		alerter := newObservabilityAlerter(ObservabilityAlertConfig{
			WebhookURL:           srv.URL,
			Cooldown:             15 * time.Minute,
			ServerErrorWindow:    time.Minute,
			ServerErrorThreshold: 5,
			HTTPTimeout:          2 * time.Second,
			Environment:          "test",
			AllowLoopbackForTest: true,
		}, srv.Client(), func() time.Time { return fixedNow }, nil)
		alerter.retryBackoffs = []time.Duration{5 * time.Millisecond, 10 * time.Millisecond}

		in := repository.RecordErrorInput{
			SchoolID:    "sch_fail",
			Fingerprint: "fp_fail_rb",
			Source:      "backend",
			ErrorType:   "TimeoutError",
			Message:     "downstream 500",
			Route:       "/api/fail",
		}
		alerter.observeError(in, repository.RecordErrorResult{GroupID: "grp_fail", IsNew: true})
		payload := <-alerter.backendAlertCh
		alerter.send(context.Background(), payload)

		if got := attempts.Load(); got != 3 {
			t.Fatalf("expected 3 attempts before final failure, got %d", got)
		}
		stats := alerter.AlertStats()
		if stats.SentAlerts != 0 || stats.FailedAlerts != 1 || stats.LastFailureAt == nil {
			t.Fatalf("expected failedAlerts=1 and non-nil LastFailureAt, got %+v", stats)
		}

		// Because cooldown was rolled back on final failure, the same alert can be re-enqueued immediately within cooldown.
		alerter.observeError(in, repository.RecordErrorResult{GroupID: "grp_fail", IsNew: true})
		select {
		case requeued := <-alerter.backendAlertCh:
			if requeued.Fingerprint != "fp_fail_rb" {
				t.Fatalf("unexpected requeued payload: %+v", requeued)
			}
		default:
			t.Fatal("expected cooldown rollback to allow immediate re-enqueue after delivery failure")
		}
	})

	t.Run("aborts retry backoff immediately on context cancellation", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			_, _ = io.Copy(io.Discard, r.Body)
			w.WriteHeader(http.StatusServiceUnavailable)
		}))
		defer srv.Close()

		alerter := newObservabilityAlerter(ObservabilityAlertConfig{
			WebhookURL:           srv.URL,
			Cooldown:             time.Minute,
			HTTPTimeout:          2 * time.Second,
			Environment:          "test",
			AllowLoopbackForTest: true,
		}, srv.Client(), nil, nil)
		alerter.retryBackoffs = []time.Duration{5 * time.Second, 10 * time.Second}

		ctx, cancel := context.WithTimeout(context.Background(), 80*time.Millisecond)
		defer cancel()
		start := time.Now()
		alerter.send(ctx, ObservabilityAlertPayload{
			AlertType:   "new_error_group",
			Severity:    "critical",
			Title:       "cancel test",
			cooldownKey: "new_error_group|sch_c|fp_c",
		})
		if elapsed := time.Since(start); elapsed > 600*time.Millisecond {
			t.Fatalf("expected send retry backoff to abort promptly on ctx cancel, elapsed=%v", elapsed)
		}
		if stats := alerter.AlertStats(); stats.FailedAlerts != 1 {
			t.Fatalf("expected failedAlerts=1 on canceled retry, got %+v", stats)
		}
	})

	t.Run("all 4 alert guidance strings reference /ops/observability", func(t *testing.T) {
		alerter := newObservabilityAlerter(ObservabilityAlertConfig{
			WebhookURL:           "https://hooks.example.com/alerts",
			Cooldown:             time.Minute,
			ServerErrorWindow:    time.Minute,
			ServerErrorThreshold: 1,
			ClientErrorWindow:    time.Minute,
			ClientErrorThreshold: 1,
			Environment:          "test",
		}, nil, nil, nil)

		status500 := 500
		alerter.observeError(repository.RecordErrorInput{
			SchoolID: "sch_g", Fingerprint: "fp_new", Source: "backend", ErrorType: "Err1", HTTPStatus: &status500,
		}, repository.RecordErrorResult{GroupID: "g1", IsNew: true})
		alerter.observeError(repository.RecordErrorInput{
			SchoolID: "sch_g", Fingerprint: "fp_reopen", Source: "backend", ErrorType: "Err2",
		}, repository.RecordErrorResult{GroupID: "g2", Reopened: true})
		alerter.observeError(repository.RecordErrorInput{
			SchoolID: "sch_g", Fingerprint: "fp_client", Source: "frontend", ErrorType: "Err3", Role: "teacher",
		}, repository.RecordErrorResult{GroupID: "g3", IsNew: true})

		seenTypes := map[string]string{}
		for len(alerter.backendAlertCh) > 0 {
			p := <-alerter.backendAlertCh
			seenTypes[p.AlertType] = p.Guidance
		}
		for len(alerter.clientAlertCh) > 0 {
			p := <-alerter.clientAlertCh
			seenTypes[p.AlertType] = p.Guidance
		}

		for _, alertType := range []string{"new_error_group", "reopened_error_group", "5xx_spike", "client_error_spike"} {
			g, ok := seenTypes[alertType]
			if !ok {
				t.Fatalf("expected alert type %q to be emitted", alertType)
			}
			if !strings.Contains(g, "/ops/observability") || strings.Contains(g, "AI 配额与系统诊断") {
				t.Fatalf("alert %q guidance should point to /ops/observability, got %q", alertType, g)
			}
		}
	})
}

