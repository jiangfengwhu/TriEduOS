package repository

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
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

	batchRes, err := repo.RecordErrorBatch(ctx, inputs)
	if err != nil {
		t.Fatalf("RecordErrorBatch failed: %v", err)
	}
	if len(batchRes) != 3 || batchRes[0].GroupID == "" || batchRes[0].GroupID != batchRes[1].GroupID || batchRes[2].GroupID == "" || batchRes[2].GroupID == batchRes[0].GroupID {
		t.Fatalf("unexpected returned batch results: %+v", batchRes)
	}
	if !batchRes[0].IsNew || batchRes[0].Reopened || batchRes[1].IsNew || !batchRes[2].IsNew || batchRes[2].Reopened {
		t.Fatalf("expected IsNew=true on first occurrence of each new fingerprint, got %+v", batchRes)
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
	secondRes, err := repo.RecordErrorBatch(ctx, []RecordErrorInput{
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
	})
	if err != nil {
		t.Fatalf("second RecordErrorBatch failed: %v", err)
	}
	for i, r := range secondRes {
		if r.IsNew || r.Reopened {
			t.Fatalf("expected existing open group batch item %d to have IsNew=false Reopened=false, got %+v", i, r)
		}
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
	sysRes, err := repo.RecordError(ctx, RecordErrorInput{
		SchoolID: "", Fingerprint: sysFP, Source: "frontend", ErrorType: "LoginCrash",
		NormalizedMessage: "login failed", Message: "login failed", Route: "/login",
		ReleaseVersion: "rel_2026_1", Role: "anonymous", EventID: "evt_triage_" + suffix + "_sys",
		SampleEvent: true, OccurredAt: now,
	})
	if err != nil || sysRes.GroupID == "" || !sysRes.IsNew || sysRes.Reopened {
		t.Fatalf("RecordError(system): res=%+v err=%v", sysRes, err)
	}
	aRes, err := repo.RecordError(ctx, RecordErrorInput{
		SchoolID: schoolA, Fingerprint: aFP, Source: "backend", ErrorType: "TimeoutError",
		NormalizedMessage: "timeout", Message: "timeout", Route: "/api/classes",
		ReleaseVersion: "rel_2026_1", Role: "teacher", EventID: "evt_triage_" + suffix + "_a",
		RequestID: "req_" + suffix + "_a", SampleEvent: true, OccurredAt: now.Add(time.Second),
	})
	if err != nil || aRes.GroupID == "" || !aRes.IsNew || aRes.Reopened {
		t.Fatalf("RecordError(schoolA): res=%+v err=%v", aRes, err)
	}
	aGID := aRes.GroupID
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

	// Same release: must remain resolved and report IsNew=false, Reopened=false
	sameRelRes, err := repo.RecordError(ctx, RecordErrorInput{
		SchoolID: schoolA, Fingerprint: aFP, Source: "backend", ErrorType: "TimeoutError",
		NormalizedMessage: "timeout", Message: "timeout same release", Route: "/api/classes",
		ReleaseVersion: "rel_2026_1", Role: "teacher", SampleEvent: false, OccurredAt: now.Add(4 * time.Second),
	})
	if err != nil || sameRelRes.IsNew || sameRelRes.Reopened {
		t.Fatalf("RecordError(same release): res=%+v err=%v", sameRelRes, err)
	}
	sameRelGrp, err := repo.GetErrorGroupByID(ctx, aGID)
	if err != nil || sameRelGrp == nil || sameRelGrp.Status != ErrorGroupStatusResolved {
		t.Fatalf("expected group to stay resolved on same release, got %+v err=%v", sameRelGrp, err)
	}

	// New release: must auto-reopen to open, clear resolved metadata, and report IsNew=false, Reopened=true
	reopenRes, err := repo.RecordError(ctx, RecordErrorInput{
		SchoolID: schoolA, Fingerprint: aFP, Source: "backend", ErrorType: "TimeoutError",
		NormalizedMessage: "timeout", Message: "timeout new release", Route: "/api/classes",
		ReleaseVersion: "rel_2026_2", Role: "teacher", SampleEvent: false, OccurredAt: now.Add(5 * time.Second),
	})
	if err != nil || reopenRes.IsNew || !reopenRes.Reopened {
		t.Fatalf("RecordError(new release): expected IsNew=false Reopened=true, got res=%+v err=%v", reopenRes, err)
	}
	reopenedGrp, err := repo.GetErrorGroupByID(ctx, aGID)
	if err != nil || reopenedGrp == nil || reopenedGrp.Status != ErrorGroupStatusOpen || reopenedGrp.ResolvedAt != "" || reopenedGrp.ResolvedInRelease != "" {
		t.Fatalf("expected group to auto-reopen on new release, got %+v err=%v", reopenedGrp, err)
	}
}

func openIsolatedObsTestPool(t *testing.T, ctx context.Context, prefix string) (*pgxpool.Pool, string) {
	t.Helper()
	dsn := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping PostgreSQL integration test")
	}

	adminPool, err := db.OpenPostgres(ctx, db.PoolConfig{URL: dsn, MaxConns: 2, MinConns: 1})
	if err != nil {
		t.Fatalf("OpenPostgres(admin): %v", err)
	}
	t.Cleanup(func() { adminPool.Close() })

	schemaName := fmt.Sprintf("test_%s_%d", prefix, time.Now().UTC().UnixNano())
	if _, err := adminPool.Exec(ctx, fmt.Sprintf(`CREATE SCHEMA "%s"`, schemaName)); err != nil {
		t.Fatalf("CREATE SCHEMA %s: %v", schemaName, err)
	}
	t.Cleanup(func() {
		cleanCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		_, _ = adminPool.Exec(cleanCtx, fmt.Sprintf(`DROP SCHEMA IF EXISTS "%s" CASCADE`, schemaName))
	})

	pool, err := db.OpenPostgres(ctx, db.PoolConfig{
		URL:        dsn,
		MaxConns:   8,
		MinConns:   1,
		SearchPath: schemaName,
	})
	if err != nil {
		t.Fatalf("OpenPostgres(isolated): %v", err)
	}
	t.Cleanup(func() { pool.Close() })

	if _, err := db.RunMigrations(ctx, pool, filepath.Join("..", "..", "migrations")); err != nil {
		t.Fatalf("RunMigrations: %v", err)
	}
	return pool, schemaName
}

func TestObservabilityRepository_CleanupExpired_Postgres(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()

	pool, _ := openIsolatedObsTestPool(t, ctx, "obs_cleanup")
	repo := NewObservabilityRepository(pool)

	now := time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)
	eventCutoff := now.AddDate(0, 0, -30)
	groupCutoff := now.AddDate(0, 0, -90)

	// Seed 5 stale groups (>90d) with sampled events, 3 recent groups with expired events (45d), and 2 fresh groups (1d)
	for i := range 5 {
		if _, err := repo.RecordError(ctx, RecordErrorInput{
			SchoolID: "sch_clean", Fingerprint: fmt.Sprintf("fp_stale_grp_%d", i), Source: "frontend",
			ErrorType: "OldError", NormalizedMessage: "old", Message: "old", Route: "/old",
			Role: "student", EventID: fmt.Sprintf("evt_stale_%d", i), SampleEvent: true,
			OccurredAt: now.AddDate(0, 0, -100-i),
		}); err != nil {
			t.Fatalf("seed stale group %d: %v", i, err)
		}
	}
	for i := range 3 {
		// Group has both an expired event (45d) and a fresh event (1d) so group stays alive while old event is pruned
		if _, err := repo.RecordError(ctx, RecordErrorInput{
			SchoolID: "sch_clean", Fingerprint: fmt.Sprintf("fp_mixed_grp_%d", i), Source: "backend",
			ErrorType: "MixedError", NormalizedMessage: "mixed", Message: "mixed old", Route: "/mixed",
			Role: "teacher", EventID: fmt.Sprintf("evt_mixed_old_%d", i), SampleEvent: true,
			OccurredAt: now.AddDate(0, 0, -45),
		}); err != nil {
			t.Fatalf("seed mixed old %d: %v", i, err)
		}
		if _, err := repo.RecordError(ctx, RecordErrorInput{
			SchoolID: "sch_clean", Fingerprint: fmt.Sprintf("fp_mixed_grp_%d", i), Source: "backend",
			ErrorType: "MixedError", NormalizedMessage: "mixed", Message: "mixed new", Route: "/mixed",
			Role: "teacher", EventID: fmt.Sprintf("evt_mixed_new_%d", i), SampleEvent: true,
			OccurredAt: now.AddDate(0, 0, -1),
		}); err != nil {
			t.Fatalf("seed mixed new %d: %v", i, err)
		}
	}
	for i := range 2 {
		if _, err := repo.RecordError(ctx, RecordErrorInput{
			SchoolID: "sch_clean", Fingerprint: fmt.Sprintf("fp_fresh_grp_%d", i), Source: "frontend",
			ErrorType: "FreshError", NormalizedMessage: "fresh", Message: "fresh", Route: "/fresh",
			Role: "student", EventID: fmt.Sprintf("evt_fresh_%d", i), SampleEvent: true,
			OccurredAt: now.AddDate(0, 0, -2),
		}); err != nil {
			t.Fatalf("seed fresh group %d: %v", i, err)
		}
	}

	// Batched deletion with small batchSize=2 exercises multi-iteration loops
	res, err := repo.CleanupExpired(ctx, eventCutoff, groupCutoff, 2)
	if err != nil {
		t.Fatalf("CleanupExpired failed: %v", err)
	}
	if res.DeletedEvents != 8 || res.DeletedGroups != 5 {
		t.Fatalf("expected DeletedEvents=8 DeletedGroups=5, got %+v", res)
	}

	// Verify remaining groups (3 mixed + 2 fresh = 5) and remaining events (3 mixed_new + 2 fresh = 5)
	_, remGroups, err := repo.ListErrorGroups(ctx, ErrorGroupFilter{SchoolID: "sch_clean"})
	if err != nil || remGroups != 5 {
		t.Fatalf("expected 5 remaining groups, got %d (err=%v)", remGroups, err)
	}
	_, remEvents, err := repo.ListErrorEvents(ctx, ErrorEventFilter{SchoolID: "sch_clean"})
	if err != nil || remEvents != 5 {
		t.Fatalf("expected 5 remaining events, got %d (err=%v)", remEvents, err)
	}

	// Verify context cancellation stops CleanupExpired immediately with context.Canceled
	canceledCtx, cancelNow := context.WithCancel(ctx)
	cancelNow()
	if _, err := repo.CleanupExpired(canceledCtx, eventCutoff, groupCutoff, 2); !errors.Is(err, context.Canceled) {
		t.Fatalf("expected context.Canceled from CleanupExpired, got %v", err)
	}
}

func TestObservabilityRepository_ConcurrentRecordErrorBatch_Postgres(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()

	pool, _ := openIsolatedObsTestPool(t, ctx, "obs_conc")
	repo := NewObservabilityRepository(pool)

	const workers = 8
	const batchesPerWorker = 5
	fps := []string{"fp_conc_01", "fp_conc_02", "fp_conc_03", "fp_conc_04"}
	roles := []string{"student", "teacher", "parent", "admin"}

	var wg sync.WaitGroup
	errCh := make(chan error, workers*batchesPerWorker)

	for w := range workers {
		wg.Add(1)
		go func(workerID int) {
			defer wg.Done()
			for b := range batchesPerWorker {
				// Deliberately vary input ordering across workers to exercise deterministic sort deadlock prevention
				batch := make([]RecordErrorInput, 0, len(fps))
				for idx := range len(fps) {
					fpIdx := (idx + workerID + b) % len(fps)
					batch = append(batch, RecordErrorInput{
						SchoolID:          "sch_conc",
						Fingerprint:       fps[fpIdx],
						Source:            "frontend",
						ErrorType:         "ConcurrentError",
						NormalizedMessage: "concurrent failure",
						Message:           fmt.Sprintf("worker %d batch %d", workerID, b),
						Route:             "/teacher/classes",
						ReleaseVersion:    "v1.0.0",
						Role:              roles[(workerID+fpIdx)%len(roles)],
						EventID:           fmt.Sprintf("evt_c_%d_%d_%d", workerID, b, fpIdx),
						SampleEvent:       true,
						OccurredAt:        time.Now().UTC(),
					})
				}
				if _, err := repo.RecordErrorBatch(ctx, batch); err != nil {
					errCh <- fmt.Errorf("worker %d batch %d: %w", workerID, b, err)
					return
				}
			}
		}(w)
	}
	wg.Wait()
	close(errCh)

	for err := range errCh {
		t.Fatalf("concurrent RecordErrorBatch failed (possible deadlock): %v", err)
	}

	groups, total, err := repo.ListErrorGroups(ctx, ErrorGroupFilter{SchoolID: "sch_conc"})
	if err != nil || total != int64(len(fps)) {
		t.Fatalf("expected %d groups, got total=%d err=%v", len(fps), total, err)
	}
	wantCount := int64(workers * batchesPerWorker)
	for _, g := range groups {
		if g.OccurrenceCount != wantCount {
			t.Fatalf("group %s expected occurrence_count=%d, got %d", g.Fingerprint, wantCount, g.OccurrenceCount)
		}
		if len(g.AffectedRoles) != len(roles) {
			t.Fatalf("group %s expected %d affected roles, got %+v", g.Fingerprint, len(roles), g.AffectedRoles)
		}
	}
}

func TestObservabilityRepository_RecordErrorBatch_TransactionRollback_Postgres(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()

	pool, _ := openIsolatedObsTestPool(t, ctx, "obs_tx")
	repo := NewObservabilityRepository(pool)

	// Install a trigger in the isolated test schema that fails Step 2 (event insert) for event_id = 'evt_inject_fail'
	if _, err := pool.Exec(ctx, `
		CREATE OR REPLACE FUNCTION fail_injected_obs_event() RETURNS trigger AS $$
		BEGIN
			IF NEW.event_id = 'evt_inject_fail' THEN
				RAISE EXCEPTION 'injected event insert failure';
			END IF;
			RETURN NEW;
		END;
		$$ LANGUAGE plpgsql;

		CREATE TRIGGER trg_fail_injected_obs_event
		BEFORE INSERT ON observability_error_events
		FOR EACH ROW EXECUTE FUNCTION fail_injected_obs_event();
	`); err != nil {
		t.Fatalf("install failure injection trigger: %v", err)
	}

	// Seed an initial group with occurrence_count = 1
	seedRes, err := repo.RecordError(ctx, RecordErrorInput{
		SchoolID: "sch_tx", Fingerprint: "fp_tx_existing", Source: "frontend",
		ErrorType: "TypeError", NormalizedMessage: "existing", Message: "existing",
		Route: "/student/hub", Role: "student", EventID: "evt_seed_ok", SampleEvent: true,
		OccurredAt: time.Now().UTC(),
	})
	if err != nil || seedRes.GroupID == "" {
		t.Fatalf("seed initial group failed: res=%+v err=%v", seedRes, err)
	}
	seedGID := seedRes.GroupID

	// Batch updates existing group AND creates a brand-new group, then fails in Step 2 (event insert)
	_, err = repo.RecordErrorBatch(ctx, []RecordErrorInput{
		{
			SchoolID: "sch_tx", Fingerprint: "fp_tx_existing", Source: "frontend",
			ErrorType: "TypeError", NormalizedMessage: "existing", Message: "should rollback",
			Route: "/student/hub", Role: "teacher", EventID: "evt_batch_ok_1", SampleEvent: true,
			OccurredAt: time.Now().UTC(),
		},
		{
			SchoolID: "sch_tx", Fingerprint: "fp_tx_new_should_rollback", Source: "frontend",
			ErrorType: "RangeError", NormalizedMessage: "new", Message: "should rollback",
			Route: "/student/hub", Role: "teacher", EventID: "evt_inject_fail", SampleEvent: true,
			OccurredAt: time.Now().UTC(),
		},
	})
	if err == nil {
		t.Fatal("expected RecordErrorBatch to fail when event insert trigger raises exception")
	}

	// Verify Step 1 was completely rolled back: existing group still has occurrence_count=1 and only role 'student'
	existing, err := repo.GetErrorGroupByID(ctx, seedGID)
	if err != nil || existing == nil {
		t.Fatalf("GetErrorGroupByID failed: %v", err)
	}
	if existing.OccurrenceCount != 1 {
		t.Fatalf("expected occurrence_count to remain 1 after rollback, got %d", existing.OccurrenceCount)
	}
	if slices.Contains(existing.AffectedRoles, "teacher") {
		t.Fatalf("expected teacher role rolled back from affected_roles, got %+v", existing.AffectedRoles)
	}
	// Verify new group was NOT committed
	groups, total, err := repo.ListErrorGroups(ctx, ErrorGroupFilter{SchoolID: "sch_tx"})
	if err != nil || total != 1 || len(groups) != 1 {
		t.Fatalf("expected only 1 group after rollback, got total=%d groups=%+v err=%v", total, groups, err)
	}
}

func TestObservabilityRepository_IndexExplainPlans_Postgres(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()

	pool, _ := openIsolatedObsTestPool(t, ctx, "obs_explain")
	repo := NewObservabilityRepository(pool)

	now := time.Now().UTC()
	for i := range 20 {
		if _, err := repo.RecordError(ctx, RecordErrorInput{
			SchoolID: "sch_exp", Fingerprint: fmt.Sprintf("fp_exp_%d", i), Source: "frontend",
			ErrorType: "TypeError", NormalizedMessage: "msg", Message: "msg",
			Route: fmt.Sprintf("/teacher/assignments/detail/%d", i), Role: "teacher",
			EventID: fmt.Sprintf("evt_exp_%d", i), SampleEvent: true,
			OccurredAt: now.Add(-time.Duration(i) * time.Hour),
		}); err != nil {
			t.Fatalf("seed explain row %d: %v", i, err)
		}
	}
	if _, err := pool.Exec(ctx, `ANALYZE observability_error_groups; ANALYZE observability_error_events;`); err != nil {
		t.Fatalf("ANALYZE: %v", err)
	}

	checkExplainUsesIndex := func(name, query string, args []any, wantIdx string) {
		t.Helper()
		tx, err := pool.Begin(ctx)
		if err != nil {
			t.Fatalf("%s begin: %v", name, err)
		}
		defer func() { _ = tx.Rollback(ctx) }()

		// Disable seqscan inside this read-only transaction so PostgreSQL demonstrates index usability even on 20 rows.
		if _, err := tx.Exec(ctx, `SET LOCAL enable_seqscan = off`); err != nil {
			t.Fatalf("%s SET LOCAL enable_seqscan: %v", name, err)
		}
		rows, err := tx.Query(ctx, "EXPLAIN (COSTS OFF) "+query, args...)
		if err != nil {
			t.Fatalf("%s EXPLAIN: %v", name, err)
		}
		defer rows.Close()

		var lines []string
		for rows.Next() {
			var line string
			if err := rows.Scan(&line); err != nil {
				t.Fatalf("%s scan plan: %v", name, err)
			}
			lines = append(lines, line)
		}
		plan := strings.Join(lines, "\n")
		if !strings.Contains(plan, wantIdx) {
			t.Fatalf("%s: expected EXPLAIN plan to use index %q, got:\n%s", name, wantIdx, plan)
		}
	}

	checkExplainUsesIndex(
		"CleanupExpired groups last_seen_at",
		`SELECT id FROM observability_error_groups WHERE last_seen_at < $1 ORDER BY last_seen_at ASC LIMIT $2`,
		[]any{now, 10},
		"idx_obs_error_groups_last_seen_at",
	)
	checkExplainUsesIndex(
		"ListErrorGroups route ILIKE",
		`SELECT id FROM observability_error_groups WHERE route ILIKE $1`,
		[]any{"%assignments%"},
		"idx_obs_error_groups_route_trgm",
	)
	checkExplainUsesIndex(
		"ListErrorEvents route ILIKE",
		`SELECT id FROM observability_error_events WHERE route ILIKE $1`,
		[]any{"%assignments%"},
		"idx_obs_error_events_route_trgm",
	)
	checkExplainUsesIndex(
		"ListErrorGroups affected_roles GIN",
		`SELECT id FROM observability_error_groups WHERE affected_roles @> ARRAY[$1]::text[]`,
		[]any{"teacher"},
		"idx_obs_error_groups_affected_roles_gin",
	)
}

func TestBuildErrorGroupWhereFailClosed(t *testing.T) {
	whereDefault, argsDefault := buildErrorGroupWhere(ErrorGroupFilter{Scope: "", SchoolID: ""})
	if !strings.Contains(whereDefault, "1 = 0") || len(argsDefault) != 0 {
		t.Fatalf("expected fail-closed 1 = 0 for empty scope+schoolID, got where=%q args=%v", whereDefault, argsDefault)
	}

	whereSchoolEmpty, argsSchoolEmpty := buildErrorGroupWhere(ErrorGroupFilter{Scope: ErrorScopeSchool, SchoolID: ""})
	if !strings.Contains(whereSchoolEmpty, "1 = 0") || len(argsSchoolEmpty) != 0 {
		t.Fatalf("expected fail-closed 1 = 0 for school scope with empty schoolID, got where=%q args=%v", whereSchoolEmpty, argsSchoolEmpty)
	}

	whereSystem, _ := buildErrorGroupWhere(ErrorGroupFilter{Scope: ErrorScopeSystem, SchoolID: ""})
	if !strings.Contains(whereSystem, "school_id = ''") {
		t.Fatalf("expected school_id = '' for system scope, got where=%q", whereSystem)
	}

	whereSchoolBound, argsSchoolBound := buildErrorGroupWhere(ErrorGroupFilter{Scope: ErrorScopeSchool, SchoolID: "sch_1"})
	if !strings.Contains(whereSchoolBound, "school_id = $1") || len(argsSchoolBound) != 1 || argsSchoolBound[0] != "sch_1" {
		t.Fatalf("expected school_id = $1 for bound school scope, got where=%q args=%v", whereSchoolBound, argsSchoolBound)
	}

	whereAllPlatform, argsAllPlatform := buildErrorGroupWhere(ErrorGroupFilter{Scope: ErrorScopeAll, SchoolID: ""})
	if whereAllPlatform != "" || len(argsAllPlatform) != 0 {
		t.Fatalf("expected unrestricted where clause for pure platform super-admin scope=all, got where=%q args=%v", whereAllPlatform, argsAllPlatform)
	}

	whereAllBound, argsAllBound := buildErrorGroupWhere(ErrorGroupFilter{Scope: ErrorScopeAll, SchoolID: "sch_1"})
	if !strings.Contains(whereAllBound, "(school_id = $1 OR school_id = '')") || len(argsAllBound) != 1 || argsAllBound[0] != "sch_1" {
		t.Fatalf("expected (school_id = $1 OR school_id = '') for bound admin scope=all, got where=%q args=%v", whereAllBound, argsAllBound)
	}
}

