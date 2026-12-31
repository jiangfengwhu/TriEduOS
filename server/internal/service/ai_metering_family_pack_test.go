package service

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

type noopMeteringStore struct{}

func (n *noopMeteringStore) RecordUsageEvent(_ context.Context, _ ai.UsageEvent) error { return nil }
func (n *noopMeteringStore) QueryUsageReport(_ context.Context, _ repository.AIUsageFilter) (*repository.AIUsageReport, error) {
	return nil, nil
}
func (n *noopMeteringStore) GetSchoolUsageSummary(_ context.Context, _ string, _, _ time.Time) (*repository.AIUsageSummary, error) {
	return nil, nil
}
func (n *noopMeteringStore) ListQuotaPolicies(_ context.Context, _ string) ([]repository.AIQuotaPolicy, error) {
	return nil, nil
}
func (n *noopMeteringStore) GetEffectiveQuotaPolicy(_ context.Context, _, _ string) (*repository.AIQuotaPolicy, error) {
	return nil, nil
}
func (n *noopMeteringStore) UpsertQuotaPolicy(_ context.Context, _ repository.UpsertAIQuotaPolicyInput) (*repository.AIQuotaPolicy, error) {
	return nil, nil
}
func (n *noopMeteringStore) DeleteQuotaPolicy(_ context.Context, _, _ string) error { return nil }
func (n *noopMeteringStore) GetDailyPlatformTokens(_ context.Context, _, _ string, _ time.Time) (int64, error) {
	return 0, nil
}
func (n *noopMeteringStore) GetTodaySchoolPlatformTokens(_ context.Context, _ string, _ time.Time) (int64, error) {
	return 0, nil
}

func TestAIMeteringServiceFamilyPackDeductOnlyForPlatformKeySource(t *testing.T) {
	svc := NewAIMeteringService(&noopMeteringStore{})
	defer func() { _ = svc.Shutdown(context.Background()) }()

	var mu sync.Mutex
	var deducted []ai.UsageEvent
	var deductedReqIDs []string
	var released []string
	var recordedErrors []observability.ServerErrorRecord

	svc.SetErrorRecorder(observability.ErrorRecorderFunc(func(_ context.Context, rec observability.ServerErrorRecord) {
		mu.Lock()
		recordedErrors = append(recordedErrors, rec)
		mu.Unlock()
	}))
	svc.SetFamilyPackDeductCallback(func(_ context.Context, ev ai.UsageEvent, requestID string) error {
		mu.Lock()
		deducted = append(deducted, ev)
		deductedReqIDs = append(deductedReqIDs, requestID)
		mu.Unlock()
		if requestID == "req_fail" {
			return errors.New("db transient error")
		}
		return nil
	})
	svc.SetFamilyPackReleaseCallback(func(_ context.Context, reservationID string) error {
		mu.Lock()
		released = append(released, reservationID)
		mu.Unlock()
		return nil
	})

	hook := svc.UsageHook()

	// 1. Platform + FamilyPackBilled + TotalTokens > 0 => must deduct
	hook(observability.WithRequestID(context.Background(), "req_platform_1"), ai.UsageEvent{
		SchoolID:                "sch_1",
		UserID:                  "stu_1",
		Role:                    "student",
		Endpoint:                "/api/ai/chat",
		KeySource:               ai.KeySourcePlatform,
		TotalTokens:             350,
		FamilyPackBilled:        true,
		FamilyPackReservationID: "fpres_1",
	})

	// 2. BYOK => must NOT deduct, must release reservation
	hook(observability.WithRequestID(context.Background(), "req_byok_1"), ai.UsageEvent{
		SchoolID:                "sch_1",
		UserID:                  "stu_1",
		Role:                    "student",
		Endpoint:                "/api/ai/chat",
		KeySource:               ai.KeySourceBYOK,
		TotalTokens:             500,
		FamilyPackBilled:        true,
		FamilyPackReservationID: "fpres_byok",
	})

	// 3. Mock => must NOT deduct, must release reservation
	hook(observability.WithRequestID(context.Background(), "req_mock_1"), ai.UsageEvent{
		SchoolID:                "sch_1",
		UserID:                  "stu_1",
		Role:                    "student",
		Endpoint:                "/api/ai/chat",
		KeySource:               ai.KeySourceMock,
		TotalTokens:             500,
		FamilyPackBilled:        true,
		FamilyPackReservationID: "fpres_mock",
	})

	// 4. Platform error returns FamilyPackDeductFailed backend error
	hook(observability.WithRequestID(context.Background(), "req_fail"), ai.UsageEvent{
		SchoolID:                "sch_1",
		UserID:                  "stu_1",
		Role:                    "student",
		Endpoint:                "/api/ai/chat",
		KeySource:               ai.KeySourcePlatform,
		TotalTokens:             200,
		FamilyPackBilled:        true,
		FamilyPackReservationID: "fpres_fail",
	})

	if err := svc.Flush(context.Background()); err != nil {
		t.Fatalf("Flush failed: %v", err)
	}

	mu.Lock()
	defer mu.Unlock()
	if len(deducted) != 2 {
		t.Fatalf("expected exactly 2 platform deductions, got %d", len(deducted))
	}
	if deductedReqIDs[0] != "req_platform_1" || deductedReqIDs[1] != "req_fail" {
		t.Fatalf("unexpected deducted requestIDs: %v", deductedReqIDs)
	}
	if len(released) != 2 || released[0] != "fpres_byok" || released[1] != "fpres_mock" {
		t.Fatalf("expected BYOK and Mock reservations released, got %v", released)
	}
	if len(recordedErrors) != 1 || recordedErrors[0].ErrorType != "FamilyPackDeductFailed" {
		t.Fatalf("expected 1 FamilyPackDeductFailed error recorded, got %+v", recordedErrors)
	}
}
