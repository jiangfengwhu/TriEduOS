package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

func openTestPG16Pool(t *testing.T) (*pgxpool.Pool, string) {
	t.Helper()
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping PostgreSQL 16 integration test")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatalf("pgxpool.New: %v", err)
	}
	t.Cleanup(pool.Close)

	if _, err := db.RunMigrations(ctx, pool, filepath.Join("..", "..", "migrations")); err != nil {
		t.Fatalf("RunMigrations: %v", err)
	}

	var schoolID string
	if err := pool.QueryRow(ctx, `SELECT id FROM schools LIMIT 1`).Scan(&schoolID); err != nil {
		t.Fatalf("load seeded school: %v", err)
	}
	return pool, schoolID
}

func createIsolatedTestStudent(t *testing.T, pool *pgxpool.Pool, schoolID, prefix string) *auth.AuthUser {
	t.Helper()
	ctx := context.Background()
	stuID := auth.NewID("usr", 10)
	email := fmt.Sprintf("%s_%s@trieduos.test", prefix, stuID)
	if _, err := pool.Exec(
		ctx,
		`INSERT INTO users (id, school_id, email, display_name, display_name_en, role, status)
		 VALUES ($1, $2, $3, '完整性测试生', 'Integrity Test Student', 'student', 'active')`,
		stuID, schoolID, email,
	); err != nil {
		t.Fatalf("insert test student: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `DELETE FROM users WHERE id = $1`, stuID)
	})
	return &auth.AuthUser{ID: stuID, SchoolID: schoolID, Role: "student"}
}

func TestSubmitTutorMasteryCheck_OwnershipAndIdempotency_PG16(t *testing.T) {
	pool, schoolID := openTestPG16Pool(t)
	ctx := context.Background()
	student := createIsolatedTestStudent(t, pool, schoolID, "tutor_mc")

	var mathNodeID, mathNodeName string
	if err := pool.QueryRow(
		ctx,
		`SELECT id, name_zh FROM knowledge_nodes WHERE subject_code = 'math' LIMIT 1`,
	).Scan(&mathNodeID, &mathNodeName); err != nil {
		t.Fatalf("load seeded math knowledge node: %v", err)
	}
	var phyNodeID, phyNodeName string
	if err := pool.QueryRow(
		ctx,
		`SELECT id, name_zh FROM knowledge_nodes WHERE subject_code = 'physics' LIMIT 1`,
	).Scan(&phyNodeID, &phyNodeName); err != nil {
		t.Fatalf("load seeded physics knowledge node: %v", err)
	}

	sessA := auth.NewID("tut", 8)
	sessB := auth.NewID("tut", 8)
	for _, tc := range []struct {
		id, subj, kp string
	}{
		{sessA, "math", mathNodeName},
		{sessB, "physics", phyNodeName},
	} {
		if _, err := pool.Exec(
			ctx,
			`INSERT INTO student_tutor_sessions (id, school_id, student_user_id, title, subject, locale)
			 VALUES ($1, $2, $3, $4, $5, 'zh-CN')`,
			tc.id, schoolID, student.ID, tc.kp, tc.subj,
		); err != nil {
			t.Fatalf("insert tutor session %s: %v", tc.id, err)
		}
	}

	aiRepo := repository.NewAIRepository(pool)
	mistakeRepo := repository.NewMistakeRepository(pool)
	reg := ai.NewRegistry(config.AIConfig{DefaultProvider: "mock"}, nil)
	aiSvc := NewAIService(reg, aiRepo, nil, mistakeRepo, nil)

	// Helper to create a deterministic single-choice practice session bound to a tutor session (or nil).
	createMCPractice := func(tutorSessionID *string) *repository.PracticeSessionRow {
		t.Helper()
		saved, err := aiRepo.SavePracticeSession(ctx, repository.SavePracticeSessionInput{
			SchoolID:       schoolID,
			StudentUserID:  student.ID,
			TutorSessionID: tutorSessionID,
			Subject:        "math",
			KnowledgePoint: mathNodeName,
			Title:          "变式自测",
			Questions: []ai.PracticeQuestionItem{{
				ID:              "q1",
				Type:            "single_choice",
				Prompt:          "1 + 1 = ?",
				Options:         []string{"A. 1", "B. 2", "C. 3", "D. 4"},
				ReferenceAnswer: "B",
				Explanation:     "1+1=2",
				Points:          100,
			}},
			AIProvider: "mock",
			AIModel:    "mock-v1",
		})
		if err != nil {
			t.Fatalf("SavePracticeSession: %v", err)
		}
		return saved
	}

	// 1. Verify GenerateTutorMasteryCheck binds tutor_session_id in DB.
	genRes, err := aiSvc.GenerateTutorMasteryCheck(ctx, student, sessA, TutorMasteryCheckRequest{
		KnowledgePoint: mathNodeName,
	})
	if err != nil {
		t.Fatalf("GenerateTutorMasteryCheck: %v", err)
	}
	genPracticeID, _ := genRes.PracticeSession["id"].(string)
	if genPracticeID == "" {
		t.Fatalf("expected generated practiceSession.id")
	}
	genRow, err := mistakeRepo.GetPracticeSessionByID(ctx, genPracticeID)
	if err != nil {
		t.Fatalf("GetPracticeSessionByID(generated): %v", err)
	}
	if genRow.TutorSessionID == nil || *genRow.TutorSessionID != sessA {
		t.Fatalf("expected generated practice session to be bound to %s, got %v", sessA, genRow.TutorSessionID)
	}

	// 2. Cross-session attack: submit session A's practice under session B -> 403 PRACTICE_SESSION_MISMATCH, zero BKT writes.
	prcA := createMCPractice(&sessA)
	_, err = aiSvc.SubmitTutorMasteryCheck(ctx, student, sessB, prcA.ID, SubmitTutorMasteryCheckRequest{Answer: "B"})
	if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Status != http.StatusForbidden || apiErr.Code != "PRACTICE_SESSION_MISMATCH" {
		t.Fatalf("expected 403 PRACTICE_SESSION_MISMATCH for cross-session submit, got %v", err)
	}

	// 3. Unbound legacy practice (tutor_session_id IS NULL) -> 403 PRACTICE_SESSION_MISMATCH, zero BKT writes.
	prcLegacy := createMCPractice(nil)
	_, err = aiSvc.SubmitTutorMasteryCheck(ctx, student, sessA, prcLegacy.ID, SubmitTutorMasteryCheckRequest{Answer: "B"})
	if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Status != http.StatusForbidden || apiErr.Code != "PRACTICE_SESSION_MISMATCH" {
		t.Fatalf("expected 403 PRACTICE_SESSION_MISMATCH for unbound practice, got %v", err)
	}

	// Verify zero BKT rows exist for this student after rejected attempts.
	var masteryRows int
	if err := pool.QueryRow(ctx, `SELECT COUNT(*) FROM student_knowledge_mastery WHERE student_user_id = $1`, student.ID).Scan(&masteryRows); err != nil || masteryRows != 0 {
		t.Fatalf("expected 0 BKT mastery rows after rejected submits, got %d (err=%v)", masteryRows, err)
	}

	// 4. Serial replay on valid practice A: 1st updates BKT once; 2nd returns AlreadyCompleted=true with 0 BKT increment.
	firstRes, err := aiSvc.SubmitTutorMasteryCheck(ctx, student, sessA, prcA.ID, SubmitTutorMasteryCheckRequest{Answer: "B"})
	if err != nil {
		t.Fatalf("first SubmitTutorMasteryCheck: %v", err)
	}
	if !firstRes.IsCorrect || firstRes.AlreadyCompleted {
		t.Fatalf("expected first submit isCorrect=true alreadyCompleted=false, got %+v", firstRes)
	}
	if firstRes.BKTUpdate == nil || !firstRes.BKTUpdate.Matched {
		t.Fatalf("expected first submit to match BKT node, got %+v", firstRes.BKTUpdate)
	}

	var pKnowAfter1 float64
	var attemptsAfter1, correctAfter1 int
	if err := pool.QueryRow(
		ctx,
		`SELECT p_know, attempts, correct_count FROM student_knowledge_mastery WHERE student_user_id = $1 AND node_id = $2`,
		student.ID, mathNodeID,
	).Scan(&pKnowAfter1, &attemptsAfter1, &correctAfter1); err != nil {
		t.Fatalf("query mastery after 1st submit: %v", err)
	}
	if attemptsAfter1 != 1 || correctAfter1 != 1 {
		t.Fatalf("expected attempts=1 correct=1 after 1st submit, got attempts=%d correct=%d", attemptsAfter1, correctAfter1)
	}

	secondRes, err := aiSvc.SubmitTutorMasteryCheck(ctx, student, sessA, prcA.ID, SubmitTutorMasteryCheckRequest{Answer: "B"})
	if err != nil {
		t.Fatalf("second SubmitTutorMasteryCheck: %v", err)
	}
	if !secondRes.AlreadyCompleted || !secondRes.IsCorrect {
		t.Fatalf("expected second submit alreadyCompleted=true isCorrect=true, got %+v", secondRes)
	}

	var pKnowAfter2 float64
	var attemptsAfter2, correctAfter2 int
	if err := pool.QueryRow(
		ctx,
		`SELECT p_know, attempts, correct_count FROM student_knowledge_mastery WHERE student_user_id = $1 AND node_id = $2`,
		student.ID, mathNodeID,
	).Scan(&pKnowAfter2, &attemptsAfter2, &correctAfter2); err != nil {
		t.Fatalf("query mastery after 2nd submit: %v", err)
	}
	if attemptsAfter2 != 1 || correctAfter2 != 1 || pKnowAfter2 != pKnowAfter1 {
		t.Fatalf("replay mutated BKT! before=(%v,%d,%d) after=(%v,%d,%d)", pKnowAfter1, attemptsAfter1, correctAfter1, pKnowAfter2, attemptsAfter2, correctAfter2)
	}

	// Verify physics node was never polluted.
	var phyCount int
	if err := pool.QueryRow(ctx, `SELECT COUNT(*) FROM student_knowledge_mastery WHERE student_user_id = $1 AND node_id = $2`, student.ID, phyNodeID).Scan(&phyCount); err != nil || phyCount != 0 {
		t.Fatalf("expected 0 physics mastery rows, got %d (err=%v)", phyCount, err)
	}

	// 5. Concurrent replay on a fresh practice session under session A: 6 goroutines -> exactly 1 BKT increment.
	prcConcurrent := createMCPractice(&sessA)
	const workers = 6
	var wg sync.WaitGroup
	wg.Add(workers)
	errs := make(chan error, workers)
	freshCount := 0
	var mu sync.Mutex
	for range workers {
		go func() {
			defer wg.Done()
			res, submitErr := aiSvc.SubmitTutorMasteryCheck(ctx, student, sessA, prcConcurrent.ID, SubmitTutorMasteryCheckRequest{Answer: "B"})
			if submitErr != nil {
				errs <- submitErr
				return
			}
			if !res.AlreadyCompleted {
				mu.Lock()
				freshCount++
				mu.Unlock()
			}
		}()
	}
	wg.Wait()
	close(errs)
	for submitErr := range errs {
		t.Fatalf("concurrent SubmitTutorMasteryCheck failed: %v", submitErr)
	}
	if freshCount != 1 {
		t.Fatalf("expected exactly 1 fresh completion under concurrency, got %d", freshCount)
	}

	var attemptsAfterConc, idempCount int
	if err := pool.QueryRow(
		ctx,
		`SELECT attempts FROM student_knowledge_mastery WHERE student_user_id = $1 AND node_id = $2`,
		student.ID, mathNodeID,
	).Scan(&attemptsAfterConc); err != nil {
		t.Fatalf("query mastery after concurrent submit: %v", err)
	}
	if attemptsAfterConc != 2 {
		t.Fatalf("expected attempts=2 after concurrent submit, got %d", attemptsAfterConc)
	}
	if err := pool.QueryRow(
		ctx,
		`SELECT COUNT(*) FROM bkt_observation_idempotency WHERE student_user_id = $1 AND idempotency_key LIKE $2`,
		student.ID, "tutor_mastery_check:"+prcConcurrent.ID+":%",
	).Scan(&idempCount); err != nil || idempCount != 1 {
		t.Fatalf("expected 1 idempotency row for concurrent practice, got %d (err=%v)", idempCount, err)
	}
}

func TestAttemptOERQuestion_IdempotentBKT_PG16(t *testing.T) {
	pool, schoolID := openTestPG16Pool(t)
	ctx := context.Background()
	student := createIsolatedTestStudent(t, pool, schoolID, "oer_idemp")

	var qID, answerKey, nodeID string
	if err := pool.QueryRow(
		ctx,
		`SELECT id, answer_key, knowledge_node_id
		 FROM oer_questions
		 WHERE knowledge_node_id IS NOT NULL AND answer_key <> ''
		 LIMIT 1`,
	).Scan(&qID, &answerKey, &nodeID); err != nil {
		t.Fatalf("load seeded OER question: %v", err)
	}

	tbSvc := NewTextbookService(repository.NewTextbookRepository(pool), repository.NewClassRepository(pool), nil)

	res1, err := tbSvc.AttemptOERQuestion(ctx, student, qID, AttemptOERQuestionInput{Answer: answerKey})
	if err != nil {
		t.Fatalf("first AttemptOERQuestion: %v", err)
	}
	if res1["isCorrect"] != true || res1["answerKey"] != answerKey {
		t.Fatalf("unexpected 1st OER response: %+v", res1)
	}

	var pKnow1 float64
	var attempts1, correct1 int
	if err := pool.QueryRow(
		ctx,
		`SELECT p_know, attempts, correct_count FROM student_knowledge_mastery WHERE student_user_id = $1 AND node_id = $2`,
		student.ID, nodeID,
	).Scan(&pKnow1, &attempts1, &correct1); err != nil {
		t.Fatalf("query mastery after 1st OER attempt: %v", err)
	}
	if attempts1 != 1 || correct1 != 1 {
		t.Fatalf("expected attempts=1 correct=1 after 1st OER attempt, got (%d,%d)", attempts1, correct1)
	}

	// Second attempt on the exact same question must return answerKey & isCorrect=true, but NOT increment BKT.
	res2, err := tbSvc.AttemptOERQuestion(ctx, student, qID, AttemptOERQuestionInput{Answer: answerKey})
	if err != nil {
		t.Fatalf("second AttemptOERQuestion: %v", err)
	}
	if res2["isCorrect"] != true || res2["answerKey"] != answerKey {
		t.Fatalf("unexpected 2nd OER response: %+v", res2)
	}

	var pKnow2 float64
	var attempts2, correct2 int
	if err := pool.QueryRow(
		ctx,
		`SELECT p_know, attempts, correct_count FROM student_knowledge_mastery WHERE student_user_id = $1 AND node_id = $2`,
		student.ID, nodeID,
	).Scan(&pKnow2, &attempts2, &correct2); err != nil {
		t.Fatalf("query mastery after 2nd OER attempt: %v", err)
	}
	if attempts2 != 1 || correct2 != 1 || pKnow2 != pKnow1 {
		t.Fatalf("repeat OER attempt mutated BKT! before=(%v,%d,%d) after=(%v,%d,%d)", pKnow1, attempts1, correct1, pKnow2, attempts2, correct2)
	}
}

func TestReviewAndUndoMistake_ServerSnapshotAndAtomicBKTRollback_PG16(t *testing.T) {
	pool, schoolID := openTestPG16Pool(t)
	ctx := context.Background()
	student := createIsolatedTestStudent(t, pool, schoolID, "undo_snap")

	var nodeID, nodeName string
	if err := pool.QueryRow(
		ctx,
		`SELECT id, name_zh FROM knowledge_nodes WHERE subject_code = 'math' LIMIT 1`,
	).Scan(&nodeID, &nodeName); err != nil {
		t.Fatalf("load seeded math knowledge node: %v", err)
	}

	mistakeID := auth.NewID("mst", 8)
	initDue := time.Now().UTC().Add(-2 * time.Hour).Truncate(time.Millisecond)
	initLastReview := time.Now().UTC().Add(-48 * time.Hour).Truncate(time.Millisecond)
	if _, err := pool.Exec(
		ctx,
		`INSERT INTO student_mistakes (
		   id, school_id, student_user_id, subject, knowledge_point, question_text,
		   difficulty, mastery_status, source_type, practice_count, last_practiced_at,
		   due_at, fsrs_state, fsrs_stability, fsrs_difficulty, fsrs_reps, fsrs_lapses,
		   fsrs_scheduled_days, fsrs_learning_steps, fsrs_last_review_at
		 ) VALUES (
		   $1, $2, $3, 'math', $4, '测试错题',
		   'medium', 'reviewing', 'manual', 2, $5,
		   $6, 2, 3.5, 5.2, 2, 1, 3, 0, $5
		 )`,
		mistakeID, schoolID, student.ID, nodeName, initLastReview, initDue,
	); err != nil {
		t.Fatalf("insert test mistake: %v", err)
	}

	repo := repository.NewMistakeRepository(pool)
	svc := NewMistakeService(repo)

	// 1. ReviewMistake(4) -> verify server snapshot persisted and BKT incremented.
	revRes, err := svc.ReviewMistake(ctx, student, mistakeID, FSRSRatingEasy, nil, "flashcard")
	if err != nil {
		t.Fatalf("ReviewMistake: %v", err)
	}
	revLog := revRes["reviewLog"].(map[string]any)
	logID := revLog["id"].(string)

	logRow, err := repo.GetReviewLogByID(ctx, logID)
	if err != nil {
		t.Fatalf("GetReviewLogByID: %v", err)
	}
	if logRow.PreviousSnapshotJSON == nil || *logRow.PreviousSnapshotJSON == "" {
		t.Fatalf("expected server-side previous_snapshot_json to be persisted")
	}
	if logRow.BKTIdempotencyKey == nil || *logRow.BKTIdempotencyKey == "" || logRow.BKTNodeID == nil || *logRow.BKTNodeID != nodeID {
		t.Fatalf("expected BKT rollback metadata to be backfilled, got key=%v node=%v", logRow.BKTIdempotencyKey, logRow.BKTNodeID)
	}

	var pKnowAfterRev float64
	var attemptsAfterRev, correctAfterRev int
	if err := pool.QueryRow(
		ctx,
		`SELECT p_know, attempts, correct_count FROM student_knowledge_mastery WHERE student_user_id = $1 AND node_id = $2`,
		student.ID, nodeID,
	).Scan(&pKnowAfterRev, &attemptsAfterRev, &correctAfterRev); err != nil {
		t.Fatalf("query BKT after review: %v", err)
	}
	initPKnow := CreateInitialBKTState().PKnow
	if attemptsAfterRev != 1 || correctAfterRev != 1 || pKnowAfterRev <= initPKnow {
		t.Fatalf("expected BKT to increase after Easy review, got pKnow=%v attempts=%d correct=%d", pKnowAfterRev, attemptsAfterRev, correctAfterRev)
	}

	// 2. UndoReviewMistake with forged client snapshot -> server MUST ignore client snapshot and restore true DB state + rollback BKT.
	forgedDue := time.Now().UTC().Add(365 * 24 * time.Hour).Format(time.RFC3339)
	if _, err := svc.UndoReviewMistake(ctx, student, mistakeID, UndoReviewInput{
		ReviewLogID: logID,
		PreviousSnapshot: PreviousFSRSSnapshot{
			DueAt:         &forgedDue,
			State:         FSRSStateReview,
			Stability:     9999.9,
			Difficulty:    1.0,
			Reps:          99,
			Lapses:        0,
			ScheduledDays: 365,
			MasteryStatus: "mastered",
			PracticeCount: 888,
		},
	}); err != nil {
		t.Fatalf("UndoReviewMistake: %v", err)
	}

	restored, err := repo.GetMistakeByID(ctx, mistakeID)
	if err != nil {
		t.Fatalf("GetMistakeByID after undo: %v", err)
	}
	if restored.MasteryStatus != "reviewing" ||
		restored.PracticeCount != 2 ||
		restored.FSRSState != 2 ||
		math.Abs(restored.FSRSStability-3.5) > 1e-6 ||
		math.Abs(restored.FSRSDifficulty-5.2) > 1e-6 ||
		restored.FSRSReps != 2 ||
		restored.FSRSLapses != 1 ||
		restored.FSRSScheduledDays != 3 {
		t.Fatalf("FSRS fields were not faithfully restored from server snapshot: %+v", restored)
	}

	var pKnowAfterUndo float64
	var attemptsAfterUndo, correctAfterUndo int
	if err := pool.QueryRow(
		ctx,
		`SELECT p_know, attempts, correct_count FROM student_knowledge_mastery WHERE student_user_id = $1 AND node_id = $2`,
		student.ID, nodeID,
	).Scan(&pKnowAfterUndo, &attemptsAfterUndo, &correctAfterUndo); err != nil {
		t.Fatalf("query BKT after undo: %v", err)
	}
	if math.Abs(pKnowAfterUndo-initPKnow) > 1e-6 || attemptsAfterUndo != 0 || correctAfterUndo != 0 {
		t.Fatalf("expected BKT rolled back to initial (%v, 0, 0), got (%v, %d, %d)", initPKnow, pKnowAfterUndo, attemptsAfterUndo, correctAfterUndo)
	}
	var idempRemaining int
	if err := pool.QueryRow(ctx, `SELECT COUNT(*) FROM bkt_observation_idempotency WHERE idempotency_key = $1`, *logRow.BKTIdempotencyKey).Scan(&idempRemaining); err != nil || idempRemaining != 0 {
		t.Fatalf("expected bkt_observation_idempotency row deleted on undo, got %d (err=%v)", idempRemaining, err)
	}

	// 3. Repeated Review(4) + Undo loop (5 rounds) must yield ZERO net BKT growth.
	for round := range 5 {
		r, rErr := svc.ReviewMistake(ctx, student, mistakeID, FSRSRatingEasy, nil, "flashcard")
		if rErr != nil {
			t.Fatalf("round %d ReviewMistake: %v", round, rErr)
		}
		lID := r["reviewLog"].(map[string]any)["id"].(string)
		if _, uErr := svc.UndoReviewMistake(ctx, student, mistakeID, UndoReviewInput{ReviewLogID: lID}); uErr != nil {
			t.Fatalf("round %d UndoReviewMistake: %v", round, uErr)
		}
	}
	if err := pool.QueryRow(
		ctx,
		`SELECT p_know, attempts, correct_count FROM student_knowledge_mastery WHERE student_user_id = $1 AND node_id = $2`,
		student.ID, nodeID,
	).Scan(&pKnowAfterUndo, &attemptsAfterUndo, &correctAfterUndo); err != nil {
		t.Fatalf("query BKT after loop: %v", err)
	}
	if math.Abs(pKnowAfterUndo-initPKnow) > 1e-6 || attemptsAfterUndo != 0 || correctAfterUndo != 0 {
		t.Fatalf("Review+Undo loop caused BKT drift: pKnow=%v attempts=%d correct=%d", pKnowAfterUndo, attemptsAfterUndo, correctAfterUndo)
	}

	// 4. Newer observation guard: Review -> newer BKT observation -> Undo must NOT overwrite newer p_know.
	rNewer, err := svc.ReviewMistake(ctx, student, mistakeID, FSRSRatingEasy, nil, "flashcard")
	if err != nil {
		t.Fatalf("ReviewMistake before newer obs: %v", err)
	}
	lIDNewer := rNewer["reviewLog"].(map[string]any)["id"].(string)
	newerObs, err := RecordKnowledgeObservation(ctx, pool, KnowledgeObservationInput{
		StudentID:      student.ID,
		SchoolID:       schoolID,
		NodeID:         nodeID,
		IdempotencyKey: "newer_obs_" + auth.NewID("t", 6),
		Source:         "practice_session",
		IsCorrect:      true,
	})
	if err != nil || newerObs == nil {
		t.Fatalf("RecordKnowledgeObservation(newer): %v", err)
	}
	if _, err := svc.UndoReviewMistake(ctx, student, mistakeID, UndoReviewInput{ReviewLogID: lIDNewer}); err != nil {
		t.Fatalf("UndoReviewMistake with newer obs: %v", err)
	}
	var pKnowGuard float64
	var attemptsGuard, correctGuard int
	if err := pool.QueryRow(
		ctx,
		`SELECT p_know, attempts, correct_count FROM student_knowledge_mastery WHERE student_user_id = $1 AND node_id = $2`,
		student.ID, nodeID,
	).Scan(&pKnowGuard, &attemptsGuard, &correctGuard); err != nil {
		t.Fatalf("query BKT after guarded undo: %v", err)
	}
	if math.Abs(pKnowGuard-newerObs.PKnow) > 1e-6 {
		t.Fatalf("expected newer p_know (%v) to be preserved on guarded undo, got %v", newerObs.PKnow, pKnowGuard)
	}
	if attemptsGuard != 1 || correctGuard != 1 {
		t.Fatalf("expected counters decremented to (1,1) on guarded undo, got (%d,%d)", attemptsGuard, correctGuard)
	}

	// 5. Legacy review log without previous_snapshot_json must be rejected with UNDO_SNAPSHOT_UNAVAILABLE.
	legacyLogID := auth.NewID("mrl", 8)
	if _, err := pool.Exec(
		ctx,
		`INSERT INTO mistake_review_logs (
		   id, mistake_id, student_user_id, school_id, rating,
		   state_before, state_after, stability_after, difficulty_after,
		   scheduled_days, due_after, source, reviewed_at, previous_snapshot_json
		 ) VALUES ($1, $2, $3, $4, 3, 2, 2, 4.0, 5.0, 4, NOW() + INTERVAL '4 days', 'flashcard', NOW(), NULL)`,
		legacyLogID, mistakeID, student.ID, schoolID,
	); err != nil {
		t.Fatalf("insert legacy review log: %v", err)
	}
	_, err = svc.UndoReviewMistake(ctx, student, mistakeID, UndoReviewInput{
		ReviewLogID: legacyLogID,
		PreviousSnapshot: PreviousFSRSSnapshot{
			MasteryStatus: "mastered",
			Stability:     500,
		},
	})
	if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Status != http.StatusBadRequest || apiErr.Code != "UNDO_SNAPSHOT_UNAVAILABLE" {
		t.Fatalf("expected 400 UNDO_SNAPSHOT_UNAVAILABLE for legacy log, got %v", err)
	}
}

func TestListStudentMistakes_PaginationAndCursorOver200_PG16(t *testing.T) {
	pool, schoolID := openTestPG16Pool(t)
	ctx := context.Background()
	student := createIsolatedTestStudent(t, pool, schoolID, "mistake_page")

	const totalMistakes = 215
	baseTime := time.Now().UTC().Add(-24 * time.Hour).Truncate(time.Second)

	for i := range totalMistakes {
		id := fmt.Sprintf("mst_pg_%03d_%s", i, auth.NewID("x", 4))
		// Include intentional timestamp ties (every 3 rows share updated_at) to verify tie-breaker cursor stability.
		updatedAt := baseTime.Add(time.Duration(i/3) * time.Second)
		createdAt := baseTime.Add(time.Duration(i) * time.Second)
		var dueAt *time.Time
		if i >= 10 {
			d := baseTime.Add(time.Duration(i-10) * time.Minute)
			dueAt = &d
		}
		if _, err := pool.Exec(
			ctx,
			`INSERT INTO student_mistakes (
			   id, school_id, student_user_id, subject, knowledge_point, question_text,
			   difficulty, mastery_status, source_type, practice_count, due_at, created_at, updated_at
			 ) VALUES ($1, $2, $3, '数学', '分页测试', $4, 'medium', 'unmastered', 'manual', 0, $5, $6, $7)`,
			id, schoolID, student.ID, "题干-"+id, dueAt, createdAt, updatedAt,
		); err != nil {
			t.Fatalf("insert mistake %d: %v", i, err)
		}
	}

	repo := repository.NewMistakeRepository(pool)
	svc := NewMistakeService(repo)

	// 1. Cursor pagination across all 215 records (default order, limit=50).
	cursorIDs := make([]string, 0, totalMistakes)
	seen := make(map[string]bool, totalMistakes)
	cursor := ""
	pages := 0
	for {
		page, err := svc.ListMistakesPage(ctx, student, repository.MistakeFilter{
			Limit:  50,
			Cursor: cursor,
		})
		if err != nil {
			t.Fatalf("ListMistakesPage(cursor page %d): %v", pages, err)
		}
		pages++
		if page.Total != totalMistakes {
			t.Fatalf("expected total=%d, got %d", totalMistakes, page.Total)
		}
		for _, item := range page.Mistakes {
			id := item["id"].(string)
			if seen[id] {
				t.Fatalf("duplicate mistake id %s across cursor pages", id)
			}
			seen[id] = true
			cursorIDs = append(cursorIDs, id)
		}
		if !page.HasMore {
			if page.NextCursor != "" {
				t.Fatalf("expected empty nextCursor when hasMore=false, got %q", page.NextCursor)
			}
			break
		}
		if page.NextCursor == "" {
			t.Fatalf("expected non-empty nextCursor when hasMore=true")
		}
		cursor = page.NextCursor
		if pages > 10 {
			t.Fatalf("pagination loop exceeded expected page count")
		}
	}
	if len(cursorIDs) != totalMistakes || pages != 5 {
		t.Fatalf("expected %d items across 5 pages, got %d items across %d pages", totalMistakes, len(cursorIDs), pages)
	}

	// 2. Offset pagination across all 215 records (limit=60) must yield identical sequence.
	offsetIDs := make([]string, 0, totalMistakes)
	for offset := 0; offset < totalMistakes; offset += 60 {
		page, err := svc.ListMistakesPage(ctx, student, repository.MistakeFilter{
			Limit:  60,
			Offset: offset,
		})
		if err != nil {
			t.Fatalf("ListMistakesPage(offset=%d): %v", offset, err)
		}
		for _, item := range page.Mistakes {
			offsetIDs = append(offsetIDs, item["id"].(string))
		}
	}
	if len(offsetIDs) != totalMistakes {
		t.Fatalf("expected %d items via offset pagination, got %d", totalMistakes, len(offsetIDs))
	}
	for i := range totalMistakes {
		if cursorIDs[i] != offsetIDs[i] {
			t.Fatalf("order mismatch at index %d: cursor=%s offset=%s", i, cursorIDs[i], offsetIDs[i])
		}
	}

	// 3. DueOnly cursor pagination across all 215 due records (10 NULL due_at + 205 non-NULL due_at).
	dueSeen := make(map[string]bool, totalMistakes)
	dueCursor := ""
	duePages := 0
	for {
		page, err := svc.ListMistakesPage(ctx, student, repository.MistakeFilter{
			DueOnly: true,
			Limit:   50,
			Cursor:  dueCursor,
		})
		if err != nil {
			t.Fatalf("ListMistakesPage(dueOnly page %d): %v", duePages, err)
		}
		duePages++
		if page.Total != totalMistakes {
			t.Fatalf("expected dueOnly total=%d, got %d", totalMistakes, page.Total)
		}
		for _, item := range page.Mistakes {
			id := item["id"].(string)
			if dueSeen[id] {
				t.Fatalf("duplicate due mistake id %s", id)
			}
			dueSeen[id] = true
		}
		if !page.HasMore {
			break
		}
		dueCursor = page.NextCursor
	}
	if len(dueSeen) != totalMistakes {
		t.Fatalf("expected %d unique due mistakes via cursor, got %d", totalMistakes, len(dueSeen))
	}

	// 4. Invalid cursor and mode-mismatched cursor return 400 INVALID_CURSOR.
	if _, err := svc.ListMistakesPage(ctx, student, repository.MistakeFilter{Cursor: "not-a-valid-cursor!!!"}); err == nil {
		t.Fatalf("expected INVALID_CURSOR for malformed cursor, got nil")
	} else if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Code != "INVALID_CURSOR" {
		t.Fatalf("expected INVALID_CURSOR for malformed cursor, got %v", err)
	}
	defaultPage1, err := svc.ListMistakesPage(ctx, student, repository.MistakeFilter{Limit: 10})
	if err != nil || defaultPage1.NextCursor == "" {
		t.Fatalf("expected page 1 cursor, err=%v", err)
	}
	if _, err := svc.ListMistakesPage(ctx, student, repository.MistakeFilter{DueOnly: true, Cursor: defaultPage1.NextCursor}); err == nil {
		t.Fatalf("expected INVALID_CURSOR for mode-mismatched cursor, got nil")
	} else if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Code != "INVALID_CURSOR" {
		t.Fatalf("expected INVALID_CURSOR for mode-mismatched cursor, got %v", err)
	}

	// 5. Verify JSON shape of MistakeListPage preserves top-level "mistakes" key alongside total/hasMore/nextCursor.
	rawJSON, err := json.Marshal(defaultPage1)
	if err != nil {
		t.Fatalf("marshal MistakeListPage: %v", err)
	}
	var payload map[string]any
	if err := json.Unmarshal(rawJSON, &payload); err != nil {
		t.Fatalf("unmarshal MistakeListPage: %v", err)
	}
	for _, key := range []string{"mistakes", "total", "hasMore", "nextCursor"} {
		if _, ok := payload[key]; !ok {
			t.Fatalf("expected top-level JSON key %q in MistakeListPage, got %s", key, string(rawJSON))
		}
	}
}
