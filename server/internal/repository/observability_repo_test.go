package repository

import (
	"context"
	"os"
	"slices"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
)

func TestObservabilityRepository_RecordErrorBatch_Postgres(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping PostgreSQL integration test")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatalf("pgxpool.New: %v", err)
	}
	defer pool.Close()

	if _, err := db.RunMigrations(ctx, pool, ""); err != nil {
		t.Fatalf("RunMigrations: %v", err)
	}

	schoolID := "sch_obs_batch_" + ai.RandomHex(4)
	defer func() {
		_, _ = pool.Exec(context.Background(), `DELETE FROM observability_error_events WHERE school_id = $1`, schoolID)
		_, _ = pool.Exec(context.Background(), `DELETE FROM observability_error_groups WHERE school_id = $1`, schoolID)
	}()

	repo := NewObservabilityRepository(pool)
	t1 := time.Date(2026, 12, 25, 10, 0, 0, 0, time.UTC)
	t2 := t1.Add(5 * time.Second)
	status500 := 500

	inputs := []RecordErrorInput{
		{
			SchoolID: schoolID, Fingerprint: "fp_dup_001", Source: "frontend",
			ErrorType: "TypeError", NormalizedMessage: "cannot read x", Message: "cannot read x #1",
			Stack: "at A.tsx:10", Route: "/student/hub", ReleaseVersion: "v1.0.0",
			Role: "student", EventID: "e1", RequestID: "req_batch_1", SampleEvent: true, OccurredAt: t1,
		},
		{
			SchoolID: schoolID, Fingerprint: "fp_dup_001", Source: "frontend",
			ErrorType: "TypeError", NormalizedMessage: "cannot read x", Message: "cannot read x #2",
			Stack: "", Route: "/student/hub", ReleaseVersion: "v1.0.1",
			Role: "teacher", EventID: "e2", RequestID: "req_batch_1", HTTPStatus: &status500, SampleEvent: false, OccurredAt: t2,
		},
		{
			SchoolID: schoolID, Fingerprint: "fp_unique_002", Source: "frontend",
			ErrorType: "NetworkError", NormalizedMessage: "timeout", Message: "timeout on api",
			Route: "/teacher/classes", ReleaseVersion: "v1.0.1",
			Role: "teacher", EventID: "e3", RequestID: "req_batch_1", SampleEvent: true, OccurredAt: t2,
			Metadata: map[string]any{"retry": 2},
		},
	}

	groupIDs, err := repo.RecordErrorBatch(ctx, inputs)
	if err != nil {
		t.Fatalf("RecordErrorBatch failed: %v", err)
	}
	if len(groupIDs) != 3 || groupIDs[0] == "" || groupIDs[0] != groupIDs[1] || groupIDs[2] == "" || groupIDs[2] == groupIDs[0] {
		t.Fatalf("unexpected returned groupIDs: %+v", groupIDs)
	}

	groups, total, err := repo.ListErrorGroups(ctx, ErrorGroupFilter{SchoolID: schoolID})
	if err != nil || total != 2 || len(groups) != 2 {
		t.Fatalf("expected 2 groups, got total=%d len=%d err=%v", total, len(groups), err)
	}
	var dupGroup *ObservabilityErrorGroup
	for i := range groups {
		if groups[i].Fingerprint == "fp_dup_001" {
			dupGroup = &groups[i]
		}
	}
	if dupGroup == nil {
		t.Fatalf("missing fp_dup_001 group")
	}
	if dupGroup.OccurrenceCount != 2 {
		t.Fatalf("expected OccurrenceCount=2 for duplicate fingerprint in batch, got %d", dupGroup.OccurrenceCount)
	}
	if !slices.Contains(dupGroup.AffectedRoles, "student") || !slices.Contains(dupGroup.AffectedRoles, "teacher") {
		t.Fatalf("expected affectedRoles to contain student and teacher, got %+v", dupGroup.AffectedRoles)
	}
	if dupGroup.SampleStack != "at A.tsx:10" || dupGroup.ReleaseVersion != "v1.0.1" {
		t.Fatalf("expected non-empty stack preserved and latest releaseVersion kept, got %+v", dupGroup)
	}

	// Only 2 of 3 inputs had SampleEvent=true
	events, evTotal, err := repo.ListErrorEvents(ctx, ErrorEventFilter{SchoolID: schoolID})
	if err != nil || evTotal != 2 || len(events) != 2 {
		t.Fatalf("expected 2 sampled error events, got total=%d len=%d err=%v", evTotal, len(events), err)
	}

	// Second batch hitting the same fingerprint should increment occurrence_count to 3 and append parent role
	if _, err := repo.RecordErrorBatch(ctx, []RecordErrorInput{
		{
			SchoolID: schoolID, Fingerprint: "fp_dup_001", Source: "frontend",
			ErrorType: "TypeError", NormalizedMessage: "cannot read x", Message: "cannot read x #3",
			Route: "/student/hub", Role: "parent", EventID: "e4", RequestID: "req_batch_2", SampleEvent: true, OccurredAt: t2.Add(time.Second),
		},
		{
			SchoolID: schoolID, Fingerprint: "fp_unique_002", Source: "frontend",
			ErrorType: "NetworkError", NormalizedMessage: "timeout", Message: "timeout #2",
			Route: "/teacher/classes", Role: "teacher", EventID: "e5", RequestID: "req_batch_2", SampleEvent: false, OccurredAt: t2.Add(time.Second),
		},
	}); err != nil {
		t.Fatalf("second RecordErrorBatch failed: %v", err)
	}

	updated, err := repo.GetErrorGroupByID(ctx, dupGroup.ID)
	if err != nil || updated == nil || updated.OccurrenceCount != 3 {
		t.Fatalf("expected updated OccurrenceCount=3, got %+v err=%v", updated, err)
	}
	if !slices.Contains(updated.AffectedRoles, "parent") {
		t.Fatalf("expected parent merged into affectedRoles, got %+v", updated.AffectedRoles)
	}
}
