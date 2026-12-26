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

func TestObservabilityRepository_ScopeTriageAutoReopenAndSummary_Postgres(t *testing.T) {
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

	suffix := ai.RandomHex(4)
	schoolA := "sch_obs_a_" + suffix
	schoolB := "sch_obs_b_" + suffix
	sysFP := "fp_sys_" + suffix
	aFP := "fp_a_" + suffix
	bFP := "fp_b_" + suffix
	defer func() {
		_, _ = pool.Exec(context.Background(), `DELETE FROM observability_error_events WHERE school_id IN ($1, $2) OR event_id LIKE $3`, schoolA, schoolB, "evt_triage_"+suffix+"%")
		_, _ = pool.Exec(context.Background(), `DELETE FROM observability_error_groups WHERE school_id IN ($1, $2) OR fingerprint = $3`, schoolA, schoolB, sysFP)
	}()

	repo := NewObservabilityRepository(pool)
	now := time.Now().UTC()

	// 1. Seed system (""), schoolA, schoolB errors
	sysGID, err := repo.RecordError(ctx, RecordErrorInput{
		SchoolID: "", Fingerprint: sysFP, Source: "frontend", ErrorType: "LoginCrash",
		NormalizedMessage: "login failed", Message: "login failed", Route: "/login",
		ReleaseVersion: "rel_2026_1", Role: "anonymous", EventID: "evt_triage_" + suffix + "_sys",
		SampleEvent: true, OccurredAt: now,
	})
	if err != nil || sysGID == "" {
		t.Fatalf("RecordError(system): gid=%q err=%v", sysGID, err)
	}
	aGID, err := repo.RecordError(ctx, RecordErrorInput{
		SchoolID: schoolA, Fingerprint: aFP, Source: "backend", ErrorType: "TimeoutError",
		NormalizedMessage: "timeout", Message: "timeout", Route: "/api/classes",
		ReleaseVersion: "rel_2026_1", Role: "teacher", EventID: "evt_triage_" + suffix + "_a",
		RequestID: "req_" + suffix + "_a", SampleEvent: true, OccurredAt: now.Add(time.Second),
	})
	if err != nil || aGID == "" {
		t.Fatalf("RecordError(schoolA): gid=%q err=%v", aGID, err)
	}
	if _, err := repo.RecordError(ctx, RecordErrorInput{
		SchoolID: schoolB, Fingerprint: bFP, Source: "backend", ErrorType: "OtherSchoolErr",
		NormalizedMessage: "other", Message: "other", Route: "/api/classes",
		ReleaseVersion: "rel_2026_1", Role: "teacher", EventID: "evt_triage_" + suffix + "_b",
		SampleEvent: true, OccurredAt: now.Add(2 * time.Second),
	}); err != nil {
		t.Fatalf("RecordError(schoolB): %v", err)
	}

	// 2. Scope=all for schoolA must include schoolA + system, and NEVER schoolB
	allGroups, allTotal, err := repo.ListErrorGroups(ctx, ErrorGroupFilter{
		SchoolID: schoolA, Scope: ErrorScopeAll, ReleaseVersion: "rel_2026_1", Limit: 1, Offset: 0,
	})
	if err != nil || allTotal < 2 || len(allGroups) != 1 {
		t.Fatalf("ListErrorGroups(scope=all, limit=1): total=%d len=%d err=%v", allTotal, len(allGroups), err)
	}
	for _, g := range allGroups {
		if g.SchoolID == schoolB {
			t.Fatalf("cross-school group leaked into scope=all: %+v", g)
		}
	}

	// 3. Full summary must reflect all matching groups even when limit=1
	summary, err := repo.SummarizeErrorGroups(ctx, ErrorGroupFilter{
		SchoolID: schoolA, Scope: ErrorScopeAll, ReleaseVersion: "rel_2026_1", Limit: 1,
	})
	if err != nil {
		t.Fatalf("SummarizeErrorGroups failed: %v", err)
	}
	if summary.TotalGroups < 2 || summary.FrontendGroups < 1 || summary.BackendGroups < 1 || summary.LatestRelease != "rel_2026_1" {
		t.Fatalf("unexpected SummarizeErrorGroups result: %+v", summary)
	}

	// 4. EventID lookup under scope=system
	sysEvents, sysEvTotal, err := repo.ListErrorEvents(ctx, ErrorEventFilter{
		SchoolID: schoolA, Scope: ErrorScopeSystem, EventID: "evt_triage_" + suffix + "_sys",
	})
	if err != nil || sysEvTotal != 1 || len(sysEvents) != 1 || sysEvents[0].RequestID != "" {
		t.Fatalf("expected 1 system event by eventId with empty requestId, got total=%d events=%+v err=%v", sysEvTotal, sysEvents, err)
	}

	// 5. Resolve schoolA group at rel_2026_1 -> same release occurrence stays resolved -> new release auto-reopens!
	resolvedTime := now.Add(3 * time.Second)
	resolvedGrp, err := repo.UpdateErrorGroupStatus(ctx, aGID, ErrorGroupStatusResolved, "usr_admin_a", "rel_2026_1", &resolvedTime)
	if err != nil || resolvedGrp == nil || resolvedGrp.Status != ErrorGroupStatusResolved || resolvedGrp.ResolvedInRelease != "rel_2026_1" {
		t.Fatalf("UpdateErrorGroupStatus(resolved) failed: grp=%+v err=%v", resolvedGrp, err)
	}

	// Same release: must remain resolved
	if _, err := repo.RecordError(ctx, RecordErrorInput{
		SchoolID: schoolA, Fingerprint: aFP, Source: "backend", ErrorType: "TimeoutError",
		NormalizedMessage: "timeout", Message: "timeout same release", Route: "/api/classes",
		ReleaseVersion: "rel_2026_1", Role: "teacher", SampleEvent: false, OccurredAt: now.Add(4 * time.Second),
	}); err != nil {
		t.Fatalf("RecordError(same release): %v", err)
	}
	sameRelGrp, err := repo.GetErrorGroupByID(ctx, aGID)
	if err != nil || sameRelGrp == nil || sameRelGrp.Status != ErrorGroupStatusResolved {
		t.Fatalf("expected group to stay resolved on same release, got %+v err=%v", sameRelGrp, err)
	}

	// New release: must auto-reopen to open and clear resolved metadata
	if _, err := repo.RecordError(ctx, RecordErrorInput{
		SchoolID: schoolA, Fingerprint: aFP, Source: "backend", ErrorType: "TimeoutError",
		NormalizedMessage: "timeout", Message: "timeout new release", Route: "/api/classes",
		ReleaseVersion: "rel_2026_2", Role: "teacher", SampleEvent: false, OccurredAt: now.Add(5 * time.Second),
	}); err != nil {
		t.Fatalf("RecordError(new release): %v", err)
	}
	reopenedGrp, err := repo.GetErrorGroupByID(ctx, aGID)
	if err != nil || reopenedGrp == nil || reopenedGrp.Status != ErrorGroupStatusOpen || reopenedGrp.ResolvedAt != "" || reopenedGrp.ResolvedInRelease != "" {
		t.Fatalf("expected group to auto-reopen on new release, got %+v err=%v", reopenedGrp, err)
	}
}
