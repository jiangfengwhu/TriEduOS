package repository

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"
)

func TestNormalizeUniqueEmails(t *testing.T) {
	got := normalizeUniqueEmails([]string{
		" Alice@School.EDU ",
		"",
		"   ",
		"alice@school.edu",
		"bob@school.edu",
		"BOB@school.edu",
	})
	if len(got) != 2 || got[0] != "alice@school.edu" || got[1] != "bob@school.edu" {
		t.Fatalf("unexpected normalized emails: %+v", got)
	}
}

func TestStaffRepository_EmptyBatchFastPaths(t *testing.T) {
	repo := NewStaffRepository(nil)

	existing, err := repo.FindExistingEmails(context.Background(), nil)
	if err != nil {
		t.Fatalf("FindExistingEmails(nil) unexpected error: %v", err)
	}
	if len(existing) != 0 {
		t.Fatalf("expected empty map, got %+v", existing)
	}

	if err := repo.ProvisionTeachersBatchWithInvites(context.Background(), nil, time.Now().UTC()); err != nil {
		t.Fatalf("ProvisionTeachersBatchWithInvites(nil) unexpected error: %v", err)
	}
}

func TestStaffRepository_BatchFindAndProvision200Teachers(t *testing.T) {
	pool, tracer := openTracedTestPool(t)
	ctx := context.Background()
	repo := NewStaffRepository(pool)
	now := time.Now().UTC().Truncate(time.Second)

	const batchSize = 200
	recs := make([]StaffProvisionRecord, batchSize)
	emails := make([]string, batchSize)
	for i := range batchSize {
		email := fmt.Sprintf("batch_teacher_%03d@test.edu", i)
		emails[i] = email
		recs[i] = StaffProvisionRecord{
			UserID:          fmt.Sprintf("usr_batch_%03d", i),
			ProfileID:       fmt.Sprintf("prf_batch_%03d", i),
			SchoolID:        "sch_triedu_01",
			Email:           email,
			Phone:           fmt.Sprintf("1380013%04d", i),
			DisplayName:     fmt.Sprintf("批量教师%03d", i),
			DisplayNameEn:   fmt.Sprintf("Batch Teacher %03d", i),
			PreferredLocale: "zh-CN",
			EmployeeNo:      fmt.Sprintf("BT%04d", i),
			Subjects:        []string{"数学", "物理"},
			TokenID:         fmt.Sprintf("tat_batch_%03d", i),
			TokenHash:       fmt.Sprintf("hash_batch_%03d", i),
			InvitedBy:       "",
			ExpiresAt:       now.Add(72 * time.Hour),
		}
	}

	// 1. Batch email lookup for 200 emails must execute exactly 1 SQL query.
	tracer.Reset()
	existingBefore, err := repo.FindExistingEmails(ctx, emails)
	if err != nil {
		t.Fatalf("FindExistingEmails before insert failed: %v", err)
	}
	if len(existingBefore) != 0 {
		t.Fatalf("expected 0 existing emails before insert, got %d", len(existingBefore))
	}
	if q := tracer.Count(); q != 1 {
		t.Fatalf("expected exactly 1 SQL query for 200-email FindExistingEmails, got %d", q)
	}

	// 2. Batch provision for 200 teachers must execute in a single transaction:
	// BEGIN + 3 UNNEST INSERTs (users, role_profiles, teacher_activation_tokens) + COMMIT = 5 queries.
	tracer.Reset()
	if err := repo.ProvisionTeachersBatchWithInvites(ctx, recs, now); err != nil {
		t.Fatalf("ProvisionTeachersBatchWithInvites failed: %v", err)
	}
	if q := tracer.Count(); q != 5 {
		t.Fatalf("expected 5 SQL statements (BEGIN + 3 UNNEST INSERTs + COMMIT), got %d", q)
	}

	// Verify all 200 rows exist across all 3 tables.
	var userCount, profileCount, tokenCount int
	if err := pool.QueryRow(ctx, `SELECT COUNT(*) FROM users WHERE id LIKE 'usr_batch_%'`).Scan(&userCount); err != nil {
		t.Fatalf("count users: %v", err)
	}
	if err := pool.QueryRow(ctx, `SELECT COUNT(*) FROM role_profiles WHERE id LIKE 'prf_batch_%'`).Scan(&profileCount); err != nil {
		t.Fatalf("count role_profiles: %v", err)
	}
	if err := pool.QueryRow(ctx, `SELECT COUNT(*) FROM teacher_activation_tokens WHERE id LIKE 'tat_batch_%'`).Scan(&tokenCount); err != nil {
		t.Fatalf("count teacher_activation_tokens: %v", err)
	}
	if userCount != batchSize || profileCount != batchSize || tokenCount != batchSize {
		t.Fatalf("expected %d rows in all 3 tables, got users=%d profiles=%d tokens=%d",
			batchSize, userCount, profileCount, tokenCount)
	}

	// 3. Re-checking all 200 emails (with mixed case) must find all 200 in 1 query.
	mixedCaseEmails := make([]string, batchSize)
	for i, e := range emails {
		mixedCaseEmails[i] = " " + fmt.Sprintf("BATCH_TEACHER_%03d@TEST.EDU", i) + " "
		_ = e
	}
	tracer.Reset()
	existingAfter, err := repo.FindExistingEmails(ctx, mixedCaseEmails)
	if err != nil {
		t.Fatalf("FindExistingEmails after insert failed: %v", err)
	}
	if len(existingAfter) != batchSize {
		t.Fatalf("expected %d existing emails after insert, got %d", batchSize, len(existingAfter))
	}
	if q := tracer.Count(); q != 1 {
		t.Fatalf("expected exactly 1 SQL query for case-insensitive FindExistingEmails, got %d", q)
	}

	// 4. Atomic rollback on unique email conflict: 1 new + 1 conflicting email must roll back both.
	conflictRecs := []StaffProvisionRecord{
		{
			UserID:          "usr_rollback_new",
			ProfileID:       "prf_rollback_new",
			SchoolID:        "sch_triedu_01",
			Email:           "brand_new_rollback@test.edu",
			DisplayName:     "回滚测试",
			DisplayNameEn:   "Rollback Test",
			PreferredLocale: "zh-CN",
			TokenID:         "tat_rollback_new",
			TokenHash:       "hash_rollback_new",
			ExpiresAt:       now.Add(72 * time.Hour),
		},
		{
			UserID:          "usr_rollback_dup",
			ProfileID:       "prf_rollback_dup",
			SchoolID:        "sch_triedu_01",
			Email:           "batch_teacher_000@test.edu", // already exists
			DisplayName:     "冲突测试",
			DisplayNameEn:   "Conflict Test",
			PreferredLocale: "zh-CN",
			TokenID:         "tat_rollback_dup",
			TokenHash:       "hash_rollback_dup",
			ExpiresAt:       now.Add(72 * time.Hour),
		},
	}
	err = repo.ProvisionTeachersBatchWithInvites(ctx, conflictRecs, now)
	if !errors.Is(err, ErrBatchEmailConflict) {
		t.Fatalf("expected ErrBatchEmailConflict on duplicate email, got %v", err)
	}
	var rolledBackExists bool
	if err := pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM users WHERE id = 'usr_rollback_new')`).Scan(&rolledBackExists); err != nil {
		t.Fatalf("check rollback user: %v", err)
	}
	if rolledBackExists {
		t.Fatalf("expected atomic transaction rollback; usr_rollback_new should not exist")
	}
}
