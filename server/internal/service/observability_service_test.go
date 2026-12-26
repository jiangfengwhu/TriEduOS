package service

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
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

func (m *memObservabilityStore) RecordError(_ context.Context, in repository.RecordErrorInput) (string, error) {
	if m.panicOnRecord {
		panic("simulated store panic with sk-1234567890abcdef")
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	key := in.SchoolID + "|" + in.Fingerprint
	g, ok := m.groups[key]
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
	return g.ID, nil
}

func (m *memObservabilityStore) ListErrorGroups(_ context.Context, filter repository.ErrorGroupFilter) ([]repository.ObservabilityErrorGroup, int64, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]repository.ObservabilityErrorGroup, 0, len(m.groups))
	for _, g := range m.groups {
		if filter.Scope == repository.ErrorScopeSystem && g.SchoolID != "" {
			continue
		} else if filter.Scope == repository.ErrorScopeAll {
			if g.SchoolID != filter.SchoolID && g.SchoolID != "" {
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
			if ev.SchoolID != filter.SchoolID && ev.SchoolID != "" {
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

	res, err := svc.IngestClientErrors(context.Background(), "127.0.0.1", "teacher", "sch_1", "req-abc-123", []ClientErrorPayload{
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
		t.Fatalf("IngestClientErrors failed: %v", err)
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
	if _, err := svc.GetErrorGroupDetail(context.Background(), "sch_b", groups[0].ID, 10); err == nil {
		t.Fatalf("expected cross-school GetErrorGroupDetail to return error")
	}
	detail, err := svc.GetErrorGroupDetail(context.Background(), "sch_a", groups[0].ID, 10)
	if err != nil || detail == nil || detail.Group.ID != groups[0].ID {
		t.Fatalf("expected same-school GetErrorGroupDetail to succeed, got detail=%+v err=%v", detail, err)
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

func (b *batchCountingObsStore) RecordError(ctx context.Context, in repository.RecordErrorInput) (string, error) {
	b.singleCalls.Add(1)
	return b.memObservabilityStore.RecordError(ctx, in)
}

func (b *batchCountingObsStore) RecordErrorBatch(ctx context.Context, inputs []repository.RecordErrorInput) ([]string, error) {
	b.batchCalls.Add(1)
	ids := make([]string, len(inputs))
	for i, in := range inputs {
		gid, err := b.memObservabilityStore.RecordError(ctx, in)
		if err != nil {
			return ids, err
		}
		ids[i] = gid
	}
	return ids, nil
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

	res, err := svc.IngestClientErrors(context.Background(), "10.0.0.1", "student", "sch_batch", "req-batch-1", payloads)
	if err != nil {
		t.Fatalf("IngestClientErrors failed: %v", err)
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

func (b *blockingObservabilityStore) RecordError(ctx context.Context, in repository.RecordErrorInput) (string, error) {
	select {
	case <-b.blockCh:
	case <-ctx.Done():
		return "", ctx.Err()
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
	valRes, err := svc.IngestClientErrors(context.Background(), "10.0.0.1", "student", "sch_1", "req-val-1", []ClientErrorPayload{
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
	rlRes, err := svc.IngestClientErrors(context.Background(), "10.0.0.2", "student", "sch_1", "req-rl-1", []ClientErrorPayload{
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
