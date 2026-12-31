package ai

import (
	"context"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
)

func TestWithCallMetaAndRegistryEmitUsagePropagatesFamilyPackFields(t *testing.T) {
	ctx := WithCallMeta(context.Background(), CallMeta{
		SchoolID: "sch_1",
		UserID:   "par_1",
		Role:     "parent",
		Endpoint: "/api/ai/chat",
	})
	ctx = WithCallMeta(ctx, CallMeta{
		FamilyPackBilled:        true,
		FamilyPackReservationID: "fpres_abc123",
	})

	meta := CallMetaFromContext(ctx)
	if meta.SchoolID != "sch_1" || meta.UserID != "par_1" || meta.Role != "parent" {
		t.Fatalf("expected existing CallMeta fields preserved, got %+v", meta)
	}
	if !meta.FamilyPackBilled || meta.FamilyPackReservationID != "fpres_abc123" {
		t.Fatalf("expected family pack fields merged, got %+v", meta)
	}

	var captured UsageEvent
	reg := NewRegistryWithOptions(config.AIConfig{DefaultProvider: "mock"}, nil, RegistryOptions{
		UsageHook: func(_ context.Context, ev UsageEvent) {
			captured = ev
		},
	})
	reg.emitUsage(ctx, UsageEvent{
		Provider:    ProviderOpenAI,
		KeySource:   KeySourcePlatform,
		TotalTokens: 1234,
	})

	if !captured.FamilyPackBilled {
		t.Fatalf("expected UsageEvent.FamilyPackBilled=true, got false")
	}
	if captured.FamilyPackReservationID != "fpres_abc123" {
		t.Fatalf("expected UsageEvent.FamilyPackReservationID=%q, got %q", "fpres_abc123", captured.FamilyPackReservationID)
	}
}
