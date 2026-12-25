package service

import (
	"context"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

type memObservabilityStore struct {
	mu      sync.Mutex
	groups  map[string]*repository.ObservabilityErrorGroup
	events  []repository.ObservabilityErrorEvent
	cleaned int
}

func newMemObservabilityStore() *memObservabilityStore {
	return &memObservabilityStore{
		groups: make(map[string]*repository.ObservabilityErrorGroup),
	}
}

func (m *memObservabilityStore) RecordError(_ context.Context, in repository.RecordErrorInput) (string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	g, ok := m.groups[in.Fingerprint]
	if !ok {
		g = &repository.ObservabilityErrorGroup{
			ID:                "egrp_" + in.Fingerprint[:8],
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
			FirstSeenAt:       repository.FormatISO(in.OccurredAt),
			LastSeenAt:        repository.FormatISO(in.OccurredAt),
		}
		m.groups[in.Fingerprint] = g
	} else {
		g.OccurrenceCount++
		g.LastSeenAt = repository.FormatISO(in.OccurredAt)
	}
	if in.SampleEvent {
		m.events = append(m.events, repository.ObservabilityErrorEvent{
			ID:             "eevt_test",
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

func (m *memObservabilityStore) ListErrorGroups(_ context.Context, _ repository.ErrorGroupFilter) ([]repository.ObservabilityErrorGroup, int64, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]repository.ObservabilityErrorGroup, 0, len(m.groups))
	for _, g := range m.groups {
		out = append(out, *g)
	}
	return out, int64(len(out)), nil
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

func (m *memObservabilityStore) ListErrorEvents(_ context.Context, filter repository.ErrorEventFilter) ([]repository.ObservabilityErrorEvent, int64, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]repository.ObservabilityErrorEvent, 0, len(m.events))
	for _, ev := range m.events {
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

func (m *memObservabilityStore) CleanupExpired(_ context.Context, _, _ time.Time, _ int) (repository.CleanupResult, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.cleaned++
	return repository.CleanupResult{DeletedEvents: 3, DeletedGroups: 1}, nil
}

func TestObservabilityServiceFingerprintAndRedaction(t *testing.T) {
	store := newMemObservabilityStore()
	svc := NewObservabilityService(store, ObservabilityOptions{IPPerMinute: 100, FPPerMinute: 10})
	t.Cleanup(func() { _ = svc.Shutdown(context.Background()) })

	// Two messages differing only in dynamic IDs must normalize to the same fingerprint
	n1 := NormalizeErrorMessage("Failed loading student 123456 at 550e8400-e29b-41d4-a716-446655440000")
	n2 := NormalizeErrorMessage("Failed loading student 987654 at 11111111-2222-3333-4444-555555555555")
	if n1 != n2 {
		t.Fatalf("expected identical normalized messages, got %q vs %q", n1, n2)
	}

	res, err := svc.IngestClientErrors(context.Background(), "127.0.0.1", "teacher", "req-abc-123", []ClientErrorPayload{
		{
			EventID:        "evt_1",
			ErrorType:      "TypeError",
			Message:        "Cannot read property of alice@school.edu phone 13800138000 Bearer secret_jwt_token",
			Stack:          "at TextbookPanel (app.js:10:2) apiKey=sk-secretkey1234567890",
			Route:          "/teacher/textbooks?token=abc123&tab=library",
			ReleaseVersion: "v1.2.3",
			Metadata: map[string]any{
				"password": "plain-password",
				"tab":      "textbooks",
			},
		},
	})
	if err != nil {
		t.Fatalf("IngestClientErrors failed: %v", err)
	}
	if res.Accepted != 1 || res.Dropped != 0 {
		t.Fatalf("expected accepted=1 dropped=0, got %+v", res)
	}

	events, total, err := svc.ListErrorEvents(context.Background(), repository.ErrorEventFilter{RequestID: "req-abc-123"})
	if err != nil || total != 1 || len(events) != 1 {
		t.Fatalf("expected 1 stored event for req-abc-123, got total=%d len=%d err=%v", total, len(events), err)
	}
	ev := events[0]
	for _, leaked := range []string{"alice@school.edu", "13800138000", "secret_jwt_token", "sk-secretkey1234567890", "abc123", "plain-password"} {
		if strings.Contains(ev.Message, leaked) || strings.Contains(ev.Stack, leaked) || strings.Contains(ev.Route, leaked) {
			t.Fatalf("sensitive string %q leaked in stored event: %+v", leaked, ev)
		}
	}
	if ev.Metadata["password"] != "[REDACTED]" {
		t.Fatalf("expected metadata password redacted, got %v", ev.Metadata["password"])
	}

	cleanupRes, err := svc.RunCleanupOnce(context.Background())
	if err != nil || cleanupRes.DeletedEvents != 3 || cleanupRes.DeletedGroups != 1 {
		t.Fatalf("unexpected cleanup result: %+v err=%v", cleanupRes, err)
	}
}
