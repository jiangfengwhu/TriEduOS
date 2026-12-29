package repository

import (
	"context"
	"encoding/json"
	"fmt"
	"testing"
	"time"
)

func strPtr(v string) *string {
	return &v
}

func TestDedupeUpsertTermReportCardDrafts(t *testing.T) {
	t.Run("empty and single", func(t *testing.T) {
		if got := dedupeUpsertTermReportCardDrafts(nil); len(got) != 0 {
			t.Fatalf("expected empty slice, got %d", len(got))
		}
		single := []UpsertTermReportCardDraft{{ClassID: "c1", StudentUserID: "s1", TermName: "2026秋"}}
		got := dedupeUpsertTermReportCardDrafts(single)
		if len(got) != 1 || got[0].StudentUserID != "s1" {
			t.Fatalf("unexpected single result: %+v", got)
		}
	})

	t.Run("duplicate key keeps last draft and preserves order", func(t *testing.T) {
		input := []UpsertTermReportCardDraft{
			{
				ClassID: "cls_1", StudentUserID: "stu_1", TermName: "2026秋",
				TermType: "midterm", SnapshotJSON: []byte(`{"v":1}`),
			},
			{
				ClassID: "cls_1", StudentUserID: "stu_2", TermName: "2026秋",
				TermType: "midterm", SnapshotJSON: []byte(`{"v":1}`),
			},
			{
				ClassID: "cls_1", StudentUserID: "stu_1", TermName: "2026秋",
				TermType: "final", PeriodStart: strPtr("2026-09-01"), SnapshotJSON: []byte(`{"v":2}`),
			},
			{
				// Same student, different term name -> must NOT collide
				ClassID: "cls_1", StudentUserID: "stu_1", TermName: "2026春",
				TermType: "final", SnapshotJSON: []byte(`{"v":3}`),
			},
		}

		got := dedupeUpsertTermReportCardDrafts(input)
		if len(got) != 3 {
			t.Fatalf("expected 3 deduplicated drafts, got %d", len(got))
		}
		if got[0].StudentUserID != "stu_1" || got[0].TermName != "2026秋" || got[0].TermType != "final" || string(got[0].SnapshotJSON) != `{"v":2}` {
			t.Fatalf("expected last draft to win for (cls_1, stu_1, 2026秋), got %+v", got[0])
		}
		if got[0].PeriodStart == nil || *got[0].PeriodStart != "2026-09-01" {
			t.Fatalf("expected PeriodStart from last draft, got %+v", got[0].PeriodStart)
		}
		if got[1].StudentUserID != "stu_2" {
			t.Fatalf("expected stu_2 at index 1, got %+v", got[1])
		}
		if got[2].StudentUserID != "stu_1" || got[2].TermName != "2026春" {
			t.Fatalf("expected distinct term name preserved at index 2, got %+v", got[2])
		}
	})
}

func TestTermReportCardRepository_UpsertDraftBatch_UnnestPostgresIntegration(t *testing.T) {
	pool, tracer := openTracedTestPool(t)
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	repo := NewTermReportCardRepository(pool)
	schoolID := "sch_triedu_01"
	classID := "cls_mid_8a"
	teacherID := "usr_teacher_01"
	termName := "2026年秋季学期 · 批量UNNEST校验"

	// Seed 50 students to verify 1-query bulk UNNEST write at class scale.
	studentIDs := seedExtraStudents(t, ctx, pool, "stu_trc_unnest", 50)

	// 1. Initial batch insert of 50 students: mix of valid dates, nil dates, and whitespace-only dates.
	initialDrafts := make([]UpsertTermReportCardDraft, 0, len(studentIDs))
	for i, sid := range studentIDs {
		var pStart, pEnd *string
		switch i % 3 {
		case 0:
			pStart = strPtr("2026-09-01")
			pEnd = strPtr("2027-01-20")
		case 1:
			pStart = nil
			pEnd = nil
		case 2:
			pStart = strPtr("   ")
			pEnd = strPtr("\t")
		}
		initialDrafts = append(initialDrafts, UpsertTermReportCardDraft{
			SchoolID:        schoolID,
			ClassID:         classID,
			StudentUserID:   sid,
			TermName:        termName,
			TermType:        "midterm",
			PeriodStart:     pStart,
			PeriodEnd:       pEnd,
			SnapshotJSON:    []byte(fmt.Sprintf(`{"version":1,"idx":%d}`, i)),
			CreatedByUserID: teacherID,
		})
	}

	tracer.Reset()
	updated, skipped, err := repo.UpsertDraftBatch(ctx, initialDrafts)
	if err != nil {
		t.Fatalf("initial UpsertDraftBatch(50) failed: %v", err)
	}
	if qCount := tracer.Count(); qCount != 1 {
		t.Fatalf("expected exactly 1 SQL statement for 50-student UpsertDraftBatch, got %d", qCount)
	}
	if updated != 50 || skipped != 0 {
		t.Fatalf("expected updated=50 skipped=0, got updated=%d skipped=%d", updated, skipped)
	}

	cardsAfterInsert, err := repo.ListByClass(ctx, schoolID, classID, termName)
	if err != nil {
		t.Fatalf("ListByClass after insert failed: %v", err)
	}
	if len(cardsAfterInsert) != 50 {
		t.Fatalf("expected 50 report cards, got %d", len(cardsAfterInsert))
	}

	byStudent := make(map[string]TermReportCardRecord, len(cardsAfterInsert))
	for _, c := range cardsAfterInsert {
		byStudent[c.StudentUserID] = c
	}

	// Verify NULL vs valid date semantics.
	if c0 := byStudent[studentIDs[0]]; c0.PeriodStart == nil || *c0.PeriodStart != "2026-09-01" || c0.PeriodEnd == nil || *c0.PeriodEnd != "2027-01-20" {
		t.Fatalf("expected valid dates for student 0, got start=%v end=%v", c0.PeriodStart, c0.PeriodEnd)
	}
	if c1 := byStudent[studentIDs[1]]; c1.PeriodStart != nil || c1.PeriodEnd != nil {
		t.Fatalf("expected NULL dates for student 1, got start=%v end=%v", c1.PeriodStart, c1.PeriodEnd)
	}
	if c2 := byStudent[studentIDs[2]]; c2.PeriodStart != nil || c2.PeriodEnd != nil {
		t.Fatalf("expected whitespace dates normalized to NULL for student 2, got start=%v end=%v", c2.PeriodStart, c2.PeriodEnd)
	}

	// 2. Publish first 5 students' report cards and record their frozen state.
	publishedIDs := make([]string, 0, 5)
	for i := range 5 {
		publishedIDs = append(publishedIDs, byStudent[studentIDs[i]].ID)
	}
	if _, err := repo.PublishBatch(ctx, schoolID, classID, publishedIDs, teacherID); err != nil {
		t.Fatalf("PublishBatch failed: %v", err)
	}
	publishedBefore, err := repo.GetByID(ctx, publishedIDs[0])
	if err != nil || publishedBefore == nil {
		t.Fatalf("GetByID publishedBefore failed: %v", err)
	}

	// Sleep briefly so NOW() advances if updated_at were erroneously mutated.
	time.Sleep(25 * time.Millisecond)

	// 3. Re-upsert all 50 students PLUS duplicate keys inside the same batch:
	//    - Published 5 must be skipped and completely immutable (snapshot, term_type, dates, updated_at).
	//    - Remaining 45 drafts must be updated.
	//    - Duplicate entries for studentIDs[10] and studentIDs[0] (published) must deduplicate cleanly with last draft winning.
	secondTeacherID := "usr_admin_01"
	refreshDrafts := make([]UpsertTermReportCardDraft, 0, len(studentIDs)+3)
	for i, sid := range studentIDs {
		refreshDrafts = append(refreshDrafts, UpsertTermReportCardDraft{
			SchoolID:        schoolID,
			ClassID:         classID,
			StudentUserID:   sid,
			TermName:        termName,
			TermType:        "final",
			PeriodStart:     strPtr("2026-09-02"),
			PeriodEnd:       strPtr("2027-01-25"),
			SnapshotJSON:    []byte(fmt.Sprintf(`{"version":2,"idx":%d}`, i)),
			CreatedByUserID: secondTeacherID,
		})
	}
	// Duplicate key for draft student 10 (last draft should win: version=3, NULL dates)
	refreshDrafts = append(refreshDrafts, UpsertTermReportCardDraft{
		SchoolID:        schoolID,
		ClassID:         classID,
		StudentUserID:   studentIDs[10],
		TermName:        termName,
		TermType:        "custom",
		PeriodStart:     nil,
		PeriodEnd:       nil,
		SnapshotJSON:    []byte(`{"version":3,"deduped":true}`),
		CreatedByUserID: secondTeacherID,
	})
	// Duplicate key for published student 0 (must still be skipped and immutable)
	refreshDrafts = append(refreshDrafts, UpsertTermReportCardDraft{
		SchoolID:        schoolID,
		ClassID:         classID,
		StudentUserID:   studentIDs[0],
		TermName:        termName,
		TermType:        "custom",
		PeriodStart:     strPtr("2026-10-01"),
		PeriodEnd:       strPtr("2026-12-31"),
		SnapshotJSON:    []byte(`{"version":999,"tampered":true}`),
		CreatedByUserID: secondTeacherID,
	})

	tracer.Reset()
	updated2, skipped2, err := repo.UpsertDraftBatch(ctx, refreshDrafts)
	if err != nil {
		t.Fatalf("refresh UpsertDraftBatch with duplicates failed: %v", err)
	}
	if qCount := tracer.Count(); qCount != 1 {
		t.Fatalf("expected exactly 1 SQL statement on refresh UpsertDraftBatch, got %d", qCount)
	}
	if updated2 != 45 || skipped2 != 5 {
		t.Fatalf("expected updated=45 skipped=5, got updated=%d skipped=%d", updated2, skipped2)
	}

	// Verify published card 0 was completely untouched.
	publishedAfter, err := repo.GetByID(ctx, publishedIDs[0])
	if err != nil || publishedAfter == nil {
		t.Fatalf("GetByID publishedAfter failed: %v", err)
	}
	if publishedAfter.Status != "published" {
		t.Fatalf("expected status=published, got %q", publishedAfter.Status)
	}
	if publishedAfter.TermType != publishedBefore.TermType {
		t.Fatalf("published term_type mutated: before=%q after=%q", publishedBefore.TermType, publishedAfter.TermType)
	}
	if string(publishedAfter.Snapshot) != string(publishedBefore.Snapshot) {
		t.Fatalf("published snapshot mutated: before=%s after=%s", publishedBefore.Snapshot, publishedAfter.Snapshot)
	}
	if publishedAfter.UpdatedAt != publishedBefore.UpdatedAt {
		t.Fatalf("published updated_at mutated: before=%s after=%s", publishedBefore.UpdatedAt, publishedAfter.UpdatedAt)
	}
	if publishedAfter.PeriodStart == nil || *publishedAfter.PeriodStart != "2026-09-01" {
		t.Fatalf("published period_start mutated: got %v", publishedAfter.PeriodStart)
	}

	// Verify deduplicated draft student 10 has version=3 and NULL dates (last draft won).
	cardsAfterRefresh, err := repo.ListByClass(ctx, schoolID, classID, termName)
	if err != nil {
		t.Fatalf("ListByClass after refresh failed: %v", err)
	}
	byStudentRefresh := make(map[string]TermReportCardRecord, len(cardsAfterRefresh))
	for _, c := range cardsAfterRefresh {
		byStudentRefresh[c.StudentUserID] = c
	}

	c10 := byStudentRefresh[studentIDs[10]]
	if c10.TermType != "custom" {
		t.Fatalf("expected deduped student 10 term_type=custom, got %q", c10.TermType)
	}
	if c10.PeriodStart != nil || c10.PeriodEnd != nil {
		t.Fatalf("expected deduped student 10 dates to be NULL, got start=%v end=%v", c10.PeriodStart, c10.PeriodEnd)
	}
	var snap10 map[string]any
	if err := json.Unmarshal(c10.Snapshot, &snap10); err != nil {
		t.Fatalf("unmarshal student 10 snapshot failed: %v", err)
	}
	if snap10["version"] != float64(3) || snap10["deduped"] != true {
		t.Fatalf("expected last duplicate draft snapshot for student 10, got %s", string(c10.Snapshot))
	}

	// Verify regular updated draft student 11 got version=2 and updated dates.
	c11 := byStudentRefresh[studentIDs[11]]
	if c11.TermType != "final" || c11.PeriodStart == nil || *c11.PeriodStart != "2026-09-02" {
		t.Fatalf("expected updated draft for student 11, got termType=%q start=%v", c11.TermType, c11.PeriodStart)
	}
	var snap11 map[string]any
	if err := json.Unmarshal(c11.Snapshot, &snap11); err != nil {
		t.Fatalf("unmarshal student 11 snapshot failed: %v", err)
	}
	if snap11["version"] != float64(2) || snap11["idx"] != float64(11) {
		t.Fatalf("expected version 2 snapshot for student 11, got %s", string(c11.Snapshot))
	}
}
