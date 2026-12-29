package service

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

type stubSeatPlanStore struct {
	mu    sync.Mutex
	plans map[string]repository.SchoolPlan
	seats map[string]int64
}

func (s *stubSeatPlanStore) GetSchoolPlan(_ context.Context, schoolID string) (*repository.SchoolPlan, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	p, ok := s.plans[schoolID]
	if !ok {
		return nil, nil
	}
	cp := p
	return &cp, nil
}

func (s *stubSeatPlanStore) CountSchoolActiveSeats(_ context.Context, schoolID string) (int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.seats[schoolID], nil
}

func TestSchoolSeatGuard_SeatLimitAndTrialExpiry(t *testing.T) {
	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	past := now.Add(-24 * time.Hour).Format(time.RFC3339)
	future := now.Add(7 * 24 * time.Hour).Format(time.RFC3339)

	store := &stubSeatPlanStore{
		plans: map[string]repository.SchoolPlan{
			"sch_full": {
				SchoolID: "sch_full",
				PlanCode: "campus_standard",
				PlanName: "智慧校园标准版",
				MaxSeats: 100,
				Status:   "active",
			},
			"sch_trial_expired": {
				SchoolID:    "sch_trial_expired",
				PlanCode:    "trial",
				PlanName:    "校园试用版",
				MaxSeats:    200,
				Status:      "trialing",
				TrialEndsAt: &past,
			},
			"sch_trial_active": {
				SchoolID:    "sch_trial_active",
				PlanCode:    "trial",
				PlanName:    "校园试用版",
				MaxSeats:    100,
				Status:      "trialing",
				TrialEndsAt: &future,
			},
		},
		seats: map[string]int64{
			"sch_full":          100,
			"sch_trial_expired": 12,
			"sch_trial_active":  88,
		},
	}

	guard := NewSchoolSeatGuardService(store)
	guard.SetClock(func() time.Time { return now })

	// 1. 席位已满 -> 返回 409 SEAT_LIMIT_EXCEEDED 且附带结构化席位详情
	err := guard.CheckSeatAvailability(context.Background(), "sch_full", 3)
	appErr, ok := errors.AsType[*apierror.AppError](err)
	if !ok || appErr.Status != http.StatusConflict || appErr.Code != "SEAT_LIMIT_EXCEEDED" {
		t.Fatalf("expected 409 SEAT_LIMIT_EXCEEDED, got %v", err)
	}
	if appErr.Details["activeSeats"] != int64(100) || appErr.Details["maxSeats"] != 100 || appErr.Details["deficitSeats"] != int64(3) {
		t.Fatalf("unexpected seat limit details: %+v", appErr.Details)
	}

	// 2. 试用期已过 -> 返回 403 PLAN_EXPIRED
	err = guard.CheckSeatAvailability(context.Background(), "sch_trial_expired", 1)
	appErr, ok = errors.AsType[*apierror.AppError](err)
	if !ok || appErr.Status != http.StatusForbidden || appErr.Code != "PLAN_EXPIRED" {
		t.Fatalf("expected 403 PLAN_EXPIRED, got %v", err)
	}

	// 3. 活跃席位 >= 85% 时 dryRun 预览返回温和预警与剩余席位
	preview, err := guard.PreviewSeatCapacity(context.Background(), "sch_trial_active", 5)
	if err != nil {
		t.Fatalf("PreviewSeatCapacity failed: %v", err)
	}
	if !preview.NearLimitWarn || preview.WouldExceed || preview.RemainingSeats != 12 {
		t.Fatalf("unexpected preview: %+v", preview)
	}

	// 4. dryRun 预览超限时提前返回差额
	previewExceed, err := guard.PreviewSeatCapacity(context.Background(), "sch_trial_active", 20)
	if err != nil {
		t.Fatalf("PreviewSeatCapacity exceed failed: %v", err)
	}
	if !previewExceed.WouldExceed || previewExceed.DeficitSeats != 8 {
		t.Fatalf("expected wouldExceed=true deficit=8, got %+v", previewExceed)
	}
}

func TestSchoolSeatGuard_ConcurrentLockPreventsOversell(t *testing.T) {
	store := &stubSeatPlanStore{
		plans: map[string]repository.SchoolPlan{
			"sch_race": {
				SchoolID: "sch_race",
				PlanCode: "campus_standard",
				PlanName: "智慧校园标准版",
				MaxSeats: 10,
				Status:   "active",
			},
		},
		seats: map[string]int64{
			"sch_race": 7,
		},
	}
	guard := NewSchoolSeatGuardService(store)

	var succeeded atomic.Int32
	var rejected atomic.Int32
	var wg sync.WaitGroup
	for range 5 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			err := guard.WithSchoolSeatLock(context.Background(), "sch_race", 2, func() error {
				time.Sleep(5 * time.Millisecond)
				store.mu.Lock()
				store.seats["sch_race"] += 2
				store.mu.Unlock()
				return nil
			})
			if err == nil {
				succeeded.Add(1)
			} else {
				rejected.Add(1)
			}
		}()
	}
	wg.Wait()

	// 初始 7 席位，上限 10，每次请求 2 席位 -> 严格只有 1 次成功，4 次被拦截
	if succeeded.Load() != 1 || rejected.Load() != 4 {
		t.Fatalf("expected 1 success and 4 rejections, got succeeded=%d rejected=%d seats=%d", succeeded.Load(), rejected.Load(), store.seats["sch_race"])
	}
}

func TestSchoolSeatGuard_CheckPlanActive(t *testing.T) {
	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	past := now.Add(-time.Hour).Format(time.RFC3339)

	store := &stubSeatPlanStore{
		plans: map[string]repository.SchoolPlan{
			"sch_full_active": {
				SchoolID: "sch_full_active",
				PlanCode: "campus_standard",
				PlanName: "智慧校园标准版",
				MaxSeats: 50,
				Status:   "active",
			},
			"sch_suspended": {
				SchoolID: "sch_suspended",
				PlanCode: "campus_standard",
				PlanName: "智慧校园标准版",
				MaxSeats: 50,
				Status:   "suspended",
			},
			"sch_expired": {
				SchoolID:    "sch_expired",
				PlanCode:    "trial",
				PlanName:    "校园试用版",
				MaxSeats:    50,
				Status:      "trialing",
				TrialEndsAt: &past,
			},
		},
		seats: map[string]int64{
			"sch_full_active": 50,
			"sch_suspended":   10,
			"sch_expired":     10,
		},
	}

	guard := NewSchoolSeatGuardService(store)
	guard.SetClock(func() time.Time { return now })

	// 席位已满但套餐有效 -> CheckPlanActive 放行（适用于不新增席位的学生加班）
	if err := guard.CheckPlanActive(context.Background(), "sch_full_active"); err != nil {
		t.Fatalf("expected CheckPlanActive to allow full active school, got %v", err)
	}

	// 套餐暂停 -> 403 PLAN_EXPIRED
	err := guard.CheckPlanActive(context.Background(), "sch_suspended")
	appErr, ok := errors.AsType[*apierror.AppError](err)
	if !ok || appErr.Status != http.StatusForbidden || appErr.Code != "PLAN_EXPIRED" {
		t.Fatalf("expected 403 PLAN_EXPIRED for suspended plan, got %v", err)
	}

	// 试用期过期 -> 403 PLAN_EXPIRED
	err = guard.CheckPlanActive(context.Background(), "sch_expired")
	appErr, ok = errors.AsType[*apierror.AppError](err)
	if !ok || appErr.Status != http.StatusForbidden || appErr.Code != "PLAN_EXPIRED" {
		t.Fatalf("expected 403 PLAN_EXPIRED for expired trial, got %v", err)
	}
}

func TestSchoolSeatGuard_FallbackLock_ContextCancelAndTimeoutNoLeak(t *testing.T) {
	store := &stubSeatPlanStore{
		plans: map[string]repository.SchoolPlan{
			"sch_fb": {
				SchoolID: "sch_fb",
				PlanCode: "campus_standard",
				PlanName: "智慧校园标准版",
				MaxSeats: 100,
				Status:   "active",
			},
		},
		seats: map[string]int64{"sch_fb": 1},
	}

	guard := NewSchoolSeatGuardService(store)
	guard.SetLockTimeout(120 * time.Millisecond)

	baseGoroutines := runtime.NumGoroutine()

	locked := make(chan struct{})
	release := make(chan struct{})
	holderDone := make(chan error, 1)
	go func() {
		holderDone <- guard.WithSchoolSeatLock(context.Background(), "sch_fb", 1, func() error {
			close(locked)
			<-release
			return nil
		})
	}()
	<-locked

	// 1. 等待方取消 ctx -> 立即返回 context.Canceled
	cancelCtx, cancel := context.WithCancel(context.Background())
	cancelDone := make(chan error, 1)
	go func() {
		cancelDone <- guard.WithSchoolSeatLock(cancelCtx, "sch_fb", 1, func() error {
			return nil
		})
	}()
	time.Sleep(20 * time.Millisecond)
	cancel()
	select {
	case err := <-cancelDone:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("expected context.Canceled, got %v", err)
		}
	case <-time.After(time.Second):
		t.Fatalf("waiter did not return promptly after ctx cancellation")
	}

	// 2. 等待方触发 lockTimeout -> 返回 503 SEAT_LOCK_TIMEOUT
	start := time.Now()
	err := guard.WithSchoolSeatLock(context.Background(), "sch_fb", 1, func() error {
		return nil
	})
	elapsed := time.Since(start)
	appErr, ok := errors.AsType[*apierror.AppError](err)
	if !ok || appErr.Status != http.StatusServiceUnavailable || appErr.Code != "SEAT_LOCK_TIMEOUT" {
		t.Fatalf("expected 503 SEAT_LOCK_TIMEOUT, got %v", err)
	}
	if elapsed > time.Second {
		t.Fatalf("lock timeout took too long: %v", elapsed)
	}

	// 3. 释放持锁方 -> 锁表应已回收且无 goroutine 泄漏
	close(release)
	if hErr := <-holderDone; hErr != nil {
		t.Fatalf("holder failed: %v", hErr)
	}

	guard.fallbackMu.Lock()
	remainingLocks := len(guard.fallbackLocks)
	guard.fallbackMu.Unlock()
	if remainingLocks != 0 {
		t.Fatalf("expected fallback lock map to be empty after release, got %d", remainingLocks)
	}

	// 允许运行时调度回收已退出的 goroutine
	time.Sleep(20 * time.Millisecond)
	if after := runtime.NumGoroutine(); after > baseGoroutines+2 {
		t.Fatalf("potential goroutine leak: before=%d after=%d", baseGoroutines, after)
	}
}

func openSeatGuardTestPool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	dsn := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping PostgreSQL 16 seat guard integration test")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatalf("pgxpool.New: %v", err)
	}
	t.Cleanup(func() { pool.Close() })

	migDir := filepath.Join("..", "..", "migrations")
	if _, err := db.RunMigrations(ctx, pool, migDir); err != nil {
		t.Fatalf("RunMigrations: %v", err)
	}
	return pool
}

func cleanupSeatGuardTestSchool(t *testing.T, pool *pgxpool.Pool, schoolID string) {
	t.Helper()
	t.Cleanup(func() {
		cCtx, cCancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cCancel()
		_, _ = pool.Exec(cCtx, `DELETE FROM student_claim_codes WHERE school_id = $1`, schoolID)
		_, _ = pool.Exec(cCtx, `DELETE FROM class_student_pre_invites WHERE school_id = $1`, schoolID)
		_, _ = pool.Exec(cCtx, `DELETE FROM class_roster_audit_logs WHERE school_id = $1`, schoolID)
		_, _ = pool.Exec(cCtx, `DELETE FROM class_invite_codes WHERE class_id IN (SELECT id FROM grades_classes WHERE school_id = $1)`, schoolID)
		_, _ = pool.Exec(cCtx, `DELETE FROM class_enrollments WHERE class_id IN (SELECT id FROM grades_classes WHERE school_id = $1)`, schoolID)
		_, _ = pool.Exec(cCtx, `DELETE FROM teacher_activation_tokens WHERE school_id = $1`, schoolID)
		_, _ = pool.Exec(cCtx, `DELETE FROM role_profiles WHERE school_id = $1`, schoolID)
		_, _ = pool.Exec(cCtx, `DELETE FROM grades_classes WHERE school_id = $1`, schoolID)
		_, _ = pool.Exec(cCtx, `DELETE FROM school_plans WHERE school_id = $1`, schoolID)
		_, _ = pool.Exec(cCtx, `DELETE FROM users WHERE school_id = $1`, schoolID)
		_, _ = pool.Exec(cCtx, `DELETE FROM schools WHERE id = $1`, schoolID)
	})
}

// TestSchoolSeatGuard_PG_MultiInstanceConcurrentPreventsOversell 验证多个独立 SchoolSeatGuardService 实例
// 模拟多副本并发执行批量学生导入与教师开通时，PostgreSQL 事务级咨询锁保证零超卖。
func TestSchoolSeatGuard_PG_MultiInstanceConcurrentPreventsOversell(t *testing.T) {
	pool := openSeatGuardTestPool(t)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	suffix := fmt.Sprintf("sg_race_%d", time.Now().UnixNano())
	schoolID := "sch_" + suffix
	adminID := "usr_admin_" + suffix
	teacherID := "usr_teacher_" + suffix
	classID := "cls_" + suffix
	cleanupSeatGuardTestSchool(t, pool, schoolID)

	if _, err := pool.Exec(ctx, `INSERT INTO schools (id, code, name, name_en) VALUES ($1, $2, '并发测试学校', 'Concurrency School')`, schoolID, "SG_"+suffix); err != nil {
		t.Fatalf("insert school: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO users (id, school_id, email, display_name, display_name_en, role) VALUES
		 ($1, $3, $1 || '@test.edu', '管理员', 'Admin', 'admin'),
		 ($2, $3, $2 || '@test.edu', '班主任', 'Teacher', 'teacher')`,
		adminID, teacherID, schoolID,
	); err != nil {
		t.Fatalf("insert seed users: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO grades_classes (id, school_id, stage, grade_level, class_name, class_name_en, subject, academic_year, homeroom_teacher_id)
		 VALUES ($1, $2, 'middle', 8, '八年级一班', 'Grade 8 Class 1', '数学', '2025-2026', $3)`,
		classID, schoolID, teacherID,
	); err != nil {
		t.Fatalf("insert class: %v", err)
	}

	// 学校上限 8 席位，已有 2 人，剩余 6 个席位。
	const maxSeats = 8
	aiRepoSeed := repository.NewAIRepository(pool)
	if _, err := aiRepoSeed.UpsertSchoolPlan(ctx, repository.UpsertSchoolPlanInput{
		SchoolID:               schoolID,
		PlanCode:               "campus_standard",
		PlanName:               "智慧校园标准版",
		MaxSeats:               maxSeats,
		DefaultDailyTokenLimit: 100000,
		Status:                 "active",
	}); err != nil {
		t.Fatalf("UpsertSchoolPlan: %v", err)
	}

	adminUser := &auth.AuthUser{ID: adminID, SchoolID: schoolID, Role: "admin"}
	teacherUser := &auth.AuthUser{ID: teacherID, SchoolID: schoolID, Role: "teacher"}

	// 模拟 4 个独立后端副本实例：
	// - 副本 1：批量导入 4 名新未认领学生
	// - 副本 2：批量 CSV 导入 4 名新教师
	// - 副本 3：单次开通 1 名新教师
	// - 副本 4：单次开通 1 名新教师
	// 总需求 4 + 4 + 1 + 1 = 10 > 剩余 6，最终 users 总数必须严格 <= 8。
	guard1 := NewSchoolSeatGuardService(repository.NewAIRepository(pool))
	classSvc1 := NewClassService(repository.NewClassRepository(pool))
	classSvc1.SetSeatGuardService(guard1)

	guard2 := NewSchoolSeatGuardService(repository.NewAIRepository(pool))
	staffSvc2 := NewStaffService(repository.NewStaffRepository(pool), nil, nil, "", "https://example.test")
	staffSvc2.SetSeatGuardService(guard2)

	guard3 := NewSchoolSeatGuardService(repository.NewAIRepository(pool))
	staffSvc3 := NewStaffService(repository.NewStaffRepository(pool), nil, nil, "", "https://example.test")
	staffSvc3.SetSeatGuardService(guard3)

	guard4 := NewSchoolSeatGuardService(repository.NewAIRepository(pool))
	staffSvc4 := NewStaffService(repository.NewStaffRepository(pool), nil, nil, "", "https://example.test")
	staffSvc4.SetSeatGuardService(guard4)

	startGate := make(chan struct{})
	errCh := make(chan error, 4)
	var wg sync.WaitGroup

	// 副本 1：批量学生导入 4 人
	wg.Add(1)
	go func() {
		defer wg.Done()
		<-startGate
		rows := make([]BatchImportStudentRowInput, 4)
		for i := range 4 {
			rows[i] = BatchImportStudentRowInput{
				DisplayName: fmt.Sprintf("新生%d", i+1),
				StudentNo:   fmt.Sprintf("S%s_%d", suffix, i+1),
			}
		}
		_, err := classSvc1.BatchImportClassStudentRows(ctx, teacherUser, classID, rows)
		errCh <- err
	}()

	// 副本 2：批量教师 CSV 导入 4 人
	wg.Add(1)
	go func() {
		defer wg.Done()
		<-startGate
		csvText := fmt.Sprintf(
			"display_name,email,employee_no\n"+
				"张老师1,t1_%s@test.edu,E1\n"+
				"张老师2,t2_%s@test.edu,E2\n"+
				"张老师3,t3_%s@test.edu,E3\n"+
				"张老师4,t4_%s@test.edu,E4\n",
			suffix, suffix, suffix, suffix,
		)
		_, err := staffSvc2.BatchImportTeachersCSV(ctx, adminUser, csvText, false, "https://example.test")
		errCh <- err
	}()

	// 副本 3 & 4：单教师开通各 1 人
	for idx, svc := range []*StaffService{staffSvc3, staffSvc4} {
		wg.Add(1)
		go func(i int, s *StaffService) {
			defer wg.Done()
			<-startGate
			_, err := s.ProvisionTeacher(ctx, adminUser, ProvisionTeacherInput{
				DisplayName: fmt.Sprintf("单开教师%d", i+1),
				Email:       fmt.Sprintf("single_%d_%s@test.edu", i+1, suffix),
			}, "https://example.test")
			errCh <- err
		}(idx, svc)
	}

	close(startGate)
	wg.Wait()
	close(errCh)

	var succeeded, limitExceeded int
	for err := range errCh {
		if err == nil {
			succeeded++
			continue
		}
		appErr, ok := errors.AsType[*apierror.AppError](err)
		if !ok || appErr.Status != http.StatusConflict || appErr.Code != "SEAT_LIMIT_EXCEEDED" {
			t.Fatalf("unexpected non-SEAT_LIMIT_EXCEEDED error during concurrent provisioning: %v", err)
		}
		limitExceeded++
	}

	finalSeats, err := aiRepoSeed.CountSchoolActiveSeats(ctx, schoolID)
	if err != nil {
		t.Fatalf("CountSchoolActiveSeats: %v", err)
	}
	if finalSeats > maxSeats {
		t.Fatalf("SEAT OVERSELL DETECTED: finalSeats=%d > maxSeats=%d (succeeded=%d, rejected=%d)", finalSeats, maxSeats, succeeded, limitExceeded)
	}
	if succeeded == 0 || limitExceeded == 0 {
		t.Fatalf("expected both successes and SEAT_LIMIT_EXCEEDED rejections, got succeeded=%d rejected=%d finalSeats=%d", succeeded, limitExceeded, finalSeats)
	}
}

// TestSchoolSeatGuard_PG_ContextCancelAndLockTimeoutNoLeak 验证 PostgreSQL 咨询锁等待方在
// ctx 取消或触发 SET LOCAL lock_timeout 时立即返回且无 goroutine 泄漏。
func TestSchoolSeatGuard_PG_ContextCancelAndLockTimeoutNoLeak(t *testing.T) {
	pool := openSeatGuardTestPool(t)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	suffix := fmt.Sprintf("sg_lock_%d", time.Now().UnixNano())
	schoolID := "sch_" + suffix
	cleanupSeatGuardTestSchool(t, pool, schoolID)

	if _, err := pool.Exec(ctx, `INSERT INTO schools (id, code, name, name_en) VALUES ($1, $2, '超时测试学校', 'Timeout School')`, schoolID, "SGT_"+suffix); err != nil {
		t.Fatalf("insert school: %v", err)
	}

	holderGuard := NewSchoolSeatGuardService(repository.NewAIRepository(pool))
	cancelGuard := NewSchoolSeatGuardService(repository.NewAIRepository(pool))
	timeoutGuard := NewSchoolSeatGuardService(repository.NewAIRepository(pool))
	timeoutGuard.SetLockTimeout(150 * time.Millisecond)

	baseGoroutines := runtime.NumGoroutine()

	locked := make(chan struct{})
	release := make(chan struct{})
	holderDone := make(chan error, 1)
	go func() {
		holderDone <- holderGuard.WithSchoolSeatLockTx(ctx, schoolID, 1, func(_ pgx.Tx) error {
			close(locked)
			<-release
			return nil
		})
	}()
	<-locked

	// 1. 等待方取消 ctx -> 立即返回 context.Canceled
	waitCancelCtx, waitCancel := context.WithCancel(ctx)
	cancelErrCh := make(chan error, 1)
	go func() {
		cancelErrCh <- cancelGuard.WithSchoolSeatLockTx(waitCancelCtx, schoolID, 1, func(_ pgx.Tx) error {
			return nil
		})
	}()
	time.Sleep(50 * time.Millisecond)
	waitCancel()
	select {
	case err := <-cancelErrCh:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("expected context.Canceled from PG advisory lock wait, got %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatalf("PG advisory lock waiter did not abort promptly on ctx cancel")
	}

	// 2. 等待方触发 SET LOCAL lock_timeout -> 返回 503 SEAT_LOCK_TIMEOUT
	start := time.Now()
	err := timeoutGuard.WithSchoolSeatLockTx(ctx, schoolID, 1, func(_ pgx.Tx) error {
		return nil
	})
	elapsed := time.Since(start)
	appErr, ok := errors.AsType[*apierror.AppError](err)
	if !ok || appErr.Status != http.StatusServiceUnavailable || appErr.Code != "SEAT_LOCK_TIMEOUT" {
		t.Fatalf("expected 503 SEAT_LOCK_TIMEOUT from PG lock_timeout, got %v", err)
	}
	if elapsed > 2*time.Second {
		t.Fatalf("PG lock_timeout waited too long: %v", elapsed)
	}

	// 3. 释放持锁事务后，新请求应立即成功
	close(release)
	if hErr := <-holderDone; hErr != nil {
		t.Fatalf("holder failed: %v", hErr)
	}
	if err := timeoutGuard.WithSchoolSeatLockTx(ctx, schoolID, 1, func(_ pgx.Tx) error {
		return nil
	}); err != nil {
		t.Fatalf("expected lock acquisition after holder released, got %v", err)
	}

	time.Sleep(30 * time.Millisecond)
	if after := runtime.NumGoroutine(); after > baseGoroutines+4 {
		t.Fatalf("potential goroutine leak after PG lock cancel/timeout: before=%d after=%d", baseGoroutines, after)
	}
}

// TestSchoolSeatGuard_PG_JoinClassByCodeNotBlockedByBatchImport 验证在批量导入持有学校席位咨询锁期间，
// 同校已注册学生通过邀请码加入班级不被阻塞，且套餐过期时仍正确返回 403 PLAN_EXPIRED。
func TestSchoolSeatGuard_PG_JoinClassByCodeNotBlockedByBatchImport(t *testing.T) {
	pool := openSeatGuardTestPool(t)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	suffix := fmt.Sprintf("sg_join_%d", time.Now().UnixNano())
	schoolID := "sch_" + suffix
	teacherID := "usr_t_" + suffix
	student1ID := "usr_s1_" + suffix
	student2ID := "usr_s2_" + suffix
	classID := "cls_" + suffix
	cleanupSeatGuardTestSchool(t, pool, schoolID)

	if _, err := pool.Exec(ctx, `INSERT INTO schools (id, code, name, name_en) VALUES ($1, $2, '加班非阻塞测试学校', 'NonBlocking Join School')`, schoolID, "SGJ_"+suffix); err != nil {
		t.Fatalf("insert school: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO users (id, school_id, email, display_name, display_name_en, role) VALUES
		 ($1, $4, $1 || '@test.edu', '王老师', 'Teacher Wang', 'teacher'),
		 ($2, $4, $2 || '@test.edu', '学生甲', 'Student A', 'student'),
		 ($3, $4, $3 || '@test.edu', '学生乙', 'Student B', 'student')`,
		teacherID, student1ID, student2ID, schoolID,
	); err != nil {
		t.Fatalf("insert users: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO grades_classes (id, school_id, stage, grade_level, class_name, class_name_en, subject, academic_year, homeroom_teacher_id)
		 VALUES ($1, $2, 'middle', 8, '八年级二班', 'Grade 8 Class 2', '语文', '2025-2026', $3)`,
		classID, schoolID, teacherID,
	); err != nil {
		t.Fatalf("insert class: %v", err)
	}

	aiRepo := repository.NewAIRepository(pool)
	// 故意将 max_seats 设为 3（与已有 3 人持平，100% 满席），验证已注册学生加班不新增席位仍可顺利入班。
	if _, err := aiRepo.UpsertSchoolPlan(ctx, repository.UpsertSchoolPlanInput{
		SchoolID:               schoolID,
		PlanCode:               "campus_standard",
		PlanName:               "智慧校园标准版",
		MaxSeats:               3,
		DefaultDailyTokenLimit: 100000,
		Status:                 "active",
	}); err != nil {
		t.Fatalf("UpsertSchoolPlan: %v", err)
	}

	classRepo := repository.NewClassRepository(pool)
	classSvc := NewClassService(classRepo)
	seatGuard := NewSchoolSeatGuardService(aiRepo)
	classSvc.SetSeatGuardService(seatGuard)

	inviteCode := fmt.Sprintf("JOIN%d", time.Now().UnixNano()%1000000)
	if _, err := pool.Exec(ctx,
		`INSERT INTO class_invite_codes (id, class_id, code, created_by, use_count, is_active)
		 VALUES ($1, $2, $3, $4, 0, 1)`,
		"inv_"+suffix, classID, inviteCode, teacherID,
	); err != nil {
		t.Fatalf("insert class_invite_codes: %v", err)
	}

	// 模拟批量导入长时间持有学校席位咨询锁
	holderGuard := NewSchoolSeatGuardService(repository.NewAIRepository(pool))
	locked := make(chan struct{})
	release := make(chan struct{})
	holderDone := make(chan error, 1)
	go func() {
		holderDone <- holderGuard.WithSchoolSeatLockTx(ctx, schoolID, 0, func(_ pgx.Tx) error {
			close(locked)
			<-release
			return nil
		})
	}()
	<-locked

	// 在批量导入持锁期间，同校已注册学生通过邀请码加班应立即完成（不被阻塞）
	joinDone := make(chan error, 1)
	go func() {
		_, err := classSvc.JoinClassByCode(ctx, &auth.AuthUser{
			ID:       student1ID,
			SchoolID: schoolID,
			Role:     "student",
		}, inviteCode)
		joinDone <- err
	}()

	select {
	case err := <-joinDone:
		if err != nil {
			close(release)
			t.Fatalf("JoinClassByCode failed while batch import held seat lock: %v", err)
		}
	case <-time.After(1500 * time.Millisecond):
		close(release)
		t.Fatalf("JoinClassByCode was blocked by concurrent batch import seat lock")
	}

	close(release)
	if hErr := <-holderDone; hErr != nil {
		t.Fatalf("holder failed: %v", hErr)
	}

	// 将学校套餐切换为 expired -> 未入班学生调用 JoinClassByCode 必须返回 403 PLAN_EXPIRED
	if _, err := aiRepo.UpsertSchoolPlan(ctx, repository.UpsertSchoolPlanInput{
		SchoolID:               schoolID,
		PlanCode:               "campus_standard",
		PlanName:               "智慧校园标准版",
		MaxSeats:               3,
		DefaultDailyTokenLimit: 100000,
		Status:                 "expired",
	}); err != nil {
		t.Fatalf("UpsertSchoolPlan expired: %v", err)
	}

	_, err := classSvc.JoinClassByCode(ctx, &auth.AuthUser{
		ID:       student2ID,
		SchoolID: schoolID,
		Role:     "student",
	}, inviteCode)
	appErr, ok := errors.AsType[*apierror.AppError](err)
	if !ok || appErr.Status != http.StatusForbidden || appErr.Code != "PLAN_EXPIRED" {
		t.Fatalf("expected 403 PLAN_EXPIRED for expired plan JoinClassByCode, got %v", err)
	}
}
