package repository

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
	embeddedmigrations "github.com/jiangfengwhu/TriEduOS/server/migrations"
)

func TestFamilyAIPackBillingClosurePG16(t *testing.T) {
	dsn := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping PostgreSQL 16 family AI pack billing closure test")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()

	adminPool, err := db.OpenPostgres(ctx, db.PoolConfig{URL: dsn, MaxConns: 2, MinConns: 1})
	if err != nil {
		t.Fatalf("OpenPostgres(admin) failed: %v", err)
	}
	defer adminPool.Close()

	schemaName := fmt.Sprintf("test_fpack_%d", time.Now().UTC().UnixNano())
	if _, err := adminPool.Exec(ctx, fmt.Sprintf(`CREATE SCHEMA "%s"`, schemaName)); err != nil {
		t.Fatalf("create isolated schema %s: %v", schemaName, err)
	}
	t.Cleanup(func() {
		cleanupCtx, cleanupCancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cleanupCancel()
		_, _ = adminPool.Exec(cleanupCtx, fmt.Sprintf(`DROP SCHEMA IF EXISTS "%s" CASCADE`, schemaName))
	})

	pool, err := db.OpenPostgres(ctx, db.PoolConfig{
		URL:        dsn,
		MaxConns:   24,
		MinConns:   2,
		SearchPath: schemaName,
	})
	if err != nil {
		t.Fatalf("OpenPostgres(schema=%s) failed: %v", schemaName, err)
	}
	defer pool.Close()

	if _, err := db.RunMigrationsFS(ctx, pool, embeddedmigrations.FS); err != nil {
		t.Fatalf("RunMigrationsFS failed: %v", err)
	}

	repo := NewBillingRepository(pool)
	now := time.Now().UTC().Truncate(time.Second)
	schoolID := "sch_triedu_01"
	parentID := "usr_parent_01"
	studentID := "usr_student_01"

	// 1. 单包扣减 + 多包按最早到期时间（FIFO）跨包扣减 + 耗尽自动置为 exhausted + request_id 幂等不双扣
	t.Run("FIFO cross-pack deduction, exhausted transition, and request_id idempotency", func(t *testing.T) {
		paidAt := now.Add(-1 * time.Hour)
		packEarly, err := repo.CreateFamilyAIPack(ctx, CreateFamilyAIPackInput{
			SchoolID:        schoolID,
			ParentUserID:    parentID,
			OrderNo:         "FAM-FIFO-EARLY-1",
			PackCode:        "family_boost_200k",
			PackName:        "先到期包",
			TotalTokens:     1000,
			PriceCents:      1990,
			Currency:        "CNY",
			PaymentProvider: "mock_gateway",
			ProviderTradeNo: "TRD-EARLY-1",
			Status:          "active",
			PaidAt:          &paidAt,
			ExpiresAt:       now.Add(10 * 24 * time.Hour),
		})
		if err != nil {
			t.Fatalf("create packEarly failed: %v", err)
		}
		packLate, err := repo.CreateFamilyAIPack(ctx, CreateFamilyAIPackInput{
			SchoolID:        schoolID,
			ParentUserID:    parentID,
			OrderNo:         "FAM-FIFO-LATE-2",
			PackCode:        "family_boost_200k",
			PackName:        "后到期包",
			TotalTokens:     5000,
			PriceCents:      1990,
			Currency:        "CNY",
			PaymentProvider: "mock_gateway",
			ProviderTradeNo: "TRD-LATE-2",
			Status:          "active",
			PaidAt:          &paidAt,
			ExpiresAt:       now.Add(30 * 24 * time.Hour),
		})
		if err != nil {
			t.Fatalf("create packLate failed: %v", err)
		}

		// 学生发起预占并消耗 1500 Token：应先扣光 packEarly(1000 -> exhausted)，再扣 packLate(500)
		resID, allowed, err := repo.ReserveFamilyAIPackTokens(ctx, ReserveFamilyAIPackInput{
			SchoolID:        schoolID,
			UserID:          studentID,
			UserRole:        "student",
			RequestID:       "req_fifo_1",
			EstimatedTokens: 2000,
			TTL:             2 * time.Minute,
			Now:             now,
		})
		if err != nil || !allowed || resID == "" {
			t.Fatalf("expected reservation allowed, got resID=%q allowed=%v err=%v", resID, allowed, err)
		}

		deducted, err := repo.DeductFamilyAIPackTokens(ctx, DeductFamilyAIPackInput{
			SchoolID:      schoolID,
			UserID:        studentID,
			UserRole:      "student",
			RequestID:     "req_fifo_1",
			Endpoint:      "/api/ai/chat",
			Tokens:        1500,
			ReservationID: resID,
			Now:           now,
		})
		if err != nil || deducted != 1500 {
			t.Fatalf("expected deducted=1500, got deducted=%d err=%v", deducted, err)
		}

		gotEarly, _ := repo.GetFamilyAIPackByID(ctx, schoolID, parentID, packEarly.ID)
		gotLate, _ := repo.GetFamilyAIPackByID(ctx, schoolID, parentID, packLate.ID)
		if gotEarly.Status != "exhausted" || gotEarly.UsedTokens != 1000 || gotEarly.RemainingTokens != 0 {
			t.Fatalf("expected packEarly exhausted with 1000 used, got %+v", gotEarly)
		}
		if gotLate.Status != "active" || gotLate.UsedTokens != 500 || gotLate.RemainingTokens != 4500 {
			t.Fatalf("expected packLate active with 500 used, got %+v", gotLate)
		}

		// 重复投递同一 request_id：幂等不双扣
		dupDeducted, err := repo.DeductFamilyAIPackTokens(ctx, DeductFamilyAIPackInput{
			SchoolID:  schoolID,
			UserID:    studentID,
			UserRole:  "student",
			RequestID: "req_fifo_1",
			Endpoint:  "/api/ai/chat",
			Tokens:    1500,
			Now:       now,
		})
		if err != nil || dupDeducted != 0 {
			t.Fatalf("expected duplicate request_id deducted=0, got %d err=%v", dupDeducted, err)
		}
		gotLateAfterDup, _ := repo.GetFamilyAIPackByID(ctx, schoolID, parentID, packLate.ID)
		if gotLateAfterDup.UsedTokens != 500 {
			t.Fatalf("expected packLate.UsedTokens unchanged at 500, got %d", gotLateAfterDup.UsedTokens)
		}

		// 已消耗任意 Token 的包必须拒绝退款（409 Conflict）
		_, err = repo.RefundFamilyAIPack(ctx, RefundFamilyAIPackInput{
			SchoolID:        schoolID,
			ParentUserID:    parentID,
			PackID:          packLate.ID,
			RefundReason:    "尝试已用退款",
			GatewayRefundID: "rf_used_1",
			RefundedAt:      now,
		})
		if err == nil {
			t.Fatalf("expected refund on used pack to fail")
		}
		if appErr, ok := err.(*apierror.AppError); !ok || appErr.Status != http.StatusConflict || appErr.Code != "FAMILY_PACK_REFUND_NOT_ALLOWED" {
			t.Fatalf("expected 409 FAMILY_PACK_REFUND_NOT_ALLOWED, got %v", err)
		}

		// 清理 packLate 避免干扰后续子测试
		_, _ = pool.Exec(ctx, `DELETE FROM family_ai_packs WHERE id IN ($1, $2)`, packEarly.ID, packLate.ID)
	})

	// 2. 退款回归测试：未使用且无预占可正常退款；存在在途预占时退款被 409 拦截；释放后可退款
	t.Run("unused pack refund succeeds, active reservation blocks refund with 409", func(t *testing.T) {
		paidAt := now.Add(-10 * time.Minute)
		pack, err := repo.CreateFamilyAIPack(ctx, CreateFamilyAIPackInput{
			SchoolID:        schoolID,
			ParentUserID:    parentID,
			OrderNo:         "FAM-REFUND-TEST-1",
			PackCode:        "family_boost_200k",
			PackName:        "退款校验包",
			TotalTokens:     10000,
			PriceCents:      1990,
			Currency:        "CNY",
			PaymentProvider: "mock_gateway",
			ProviderTradeNo: "TRD-REF-1",
			Status:          "active",
			PaidAt:          &paidAt,
			ExpiresAt:       now.Add(30 * 24 * time.Hour),
		})
		if err != nil {
			t.Fatalf("create pack failed: %v", err)
		}

		// 学生预占额度后，家长尝试退款必须返回 409 Conflict
		resID, allowed, err := repo.ReserveFamilyAIPackTokens(ctx, ReserveFamilyAIPackInput{
			SchoolID:        schoolID,
			UserID:          studentID,
			UserRole:        "student",
			RequestID:       "req_ref_block",
			EstimatedTokens: 4000,
			TTL:             2 * time.Minute,
			Now:             now,
		})
		if err != nil || !allowed {
			t.Fatalf("expected student reservation allowed, got allowed=%v err=%v", allowed, err)
		}

		_, err = repo.RefundFamilyAIPack(ctx, RefundFamilyAIPackInput{
			SchoolID:        schoolID,
			ParentUserID:    parentID,
			PackID:          pack.ID,
			RefundReason:    "使用中尝试套利退款",
			GatewayRefundID: "rf_blocked_1",
			RefundedAt:      now,
		})
		if err == nil {
			t.Fatalf("expected refund blocked during active student reservation")
		}
		if appErr, ok := err.(*apierror.AppError); !ok || appErr.Status != http.StatusConflict || appErr.Code != "FAMILY_PACK_REFUND_NOT_ALLOWED" {
			t.Fatalf("expected 409 FAMILY_PACK_REFUND_NOT_ALLOWED, got %v", err)
		}

		// 释放预占后，未消耗的包应正常完成全额退款
		if err := repo.ReleaseFamilyAIPackReservation(ctx, resID); err != nil {
			t.Fatalf("release reservation failed: %v", err)
		}
		refunded, err := repo.RefundFamilyAIPack(ctx, RefundFamilyAIPackInput{
			SchoolID:        schoolID,
			ParentUserID:    parentID,
			PackID:          pack.ID,
			RefundReason:    "未使用正常退款",
			GatewayRefundID: "rf_ok_1",
			RefundedAt:      now,
		})
		if err != nil || refunded == nil || refunded.Status != "refunded" {
			t.Fatalf("expected clean refund after release, got refunded=%+v err=%v", refunded, err)
		}
	})

	// 3. 20 并发压测：同一家庭 20 并发请求同时触发预占不超额，同时发起退款必被 409 拦截
	t.Run("20 concurrent reservations never exceed balance and block concurrent refund", func(t *testing.T) {
		paidAt := now.Add(-10 * time.Minute)
		pack, err := repo.CreateFamilyAIPack(ctx, CreateFamilyAIPackInput{
			SchoolID:        schoolID,
			ParentUserID:    parentID,
			OrderNo:         "FAM-CONC-TEST-1",
			PackCode:        "family_boost_200k",
			PackName:        "并发压测包",
			TotalTokens:     20000,
			PriceCents:      1990,
			Currency:        "CNY",
			PaymentProvider: "mock_gateway",
			ProviderTradeNo: "TRD-CONC-1",
			Status:          "active",
			PaidAt:          &paidAt,
			ExpiresAt:       now.Add(30 * 24 * time.Hour),
		})
		if err != nil {
			t.Fatalf("create concurrent test pack failed: %v", err)
		}

		const workers = 20
		const estPerReq = int64(4000) // 20000 / 4000 = 最多允许 5 个并发预占
		startGate := make(chan struct{})
		var wg sync.WaitGroup
		var allowedCount atomic.Int32
		var mu sync.Mutex
		var resIDs []string

		for i := range workers {
			wg.Add(1)
			go func(idx int) {
				defer wg.Done()
				<-startGate
				role := "student"
				uid := studentID
				if idx%2 == 0 {
					role = "parent"
					uid = parentID
				}
				resID, allowed, rErr := repo.ReserveFamilyAIPackTokens(ctx, ReserveFamilyAIPackInput{
					SchoolID:        schoolID,
					UserID:          uid,
					UserRole:        role,
					RequestID:       fmt.Sprintf("req_conc_%d", idx),
					EstimatedTokens: estPerReq,
					TTL:             2 * time.Minute,
					Now:             now,
				})
				if rErr != nil {
					t.Errorf("worker %d reserve error: %v", idx, rErr)
					return
				}
				if allowed {
					allowedCount.Add(1)
					mu.Lock()
					resIDs = append(resIDs, resID)
					mu.Unlock()
				}
			}(i)
		}
		close(startGate)
		wg.Wait()

		if got := allowedCount.Load(); got != 5 {
			t.Fatalf("expected exactly 5 reservations allowed for 20000/4000 budget, got %d", got)
		}

		// 在途预占满额期间发起退款必须被 409 拦截
		_, refErr := repo.RefundFamilyAIPack(ctx, RefundFamilyAIPackInput{
			SchoolID:        schoolID,
			ParentUserID:    parentID,
			PackID:          pack.ID,
			RefundReason:    "并发中尝试退款",
			GatewayRefundID: "rf_conc_block",
			RefundedAt:      now,
		})
		if refErr == nil {
			t.Fatalf("expected refund blocked during active concurrent reservations")
		}
		if appErr, ok := refErr.(*apierror.AppError); !ok || appErr.Status != http.StatusConflict {
			t.Fatalf("expected 409 Conflict, got %v", refErr)
		}

		// 依次核销 5 笔各 4000 Token -> 加量包自动流转 exhausted
		for i, rid := range resIDs {
			ded, dErr := repo.DeductFamilyAIPackTokens(ctx, DeductFamilyAIPackInput{
				SchoolID:      schoolID,
				UserID:        parentID,
				UserRole:      "parent",
				RequestID:     fmt.Sprintf("req_conc_settle_%d", i),
				Endpoint:      "/api/ai/chat",
				Tokens:        4000,
				ReservationID: rid,
				Now:           now,
			})
			if dErr != nil || ded != 4000 {
				t.Fatalf("settle %d failed: ded=%d err=%v", i, ded, dErr)
			}
		}

		finalPack, _ := repo.GetFamilyAIPackByID(ctx, schoolID, parentID, pack.ID)
		if finalPack.Status != "exhausted" || finalPack.UsedTokens != 20000 || finalPack.RemainingTokens != 0 {
			t.Fatalf("expected finalPack exhausted with 20000 used, got %+v", finalPack)
		}

		// 耗尽后再次预占应被拒绝
		_, allowedAfter, err := repo.ReserveFamilyAIPackTokens(ctx, ReserveFamilyAIPackInput{
			SchoolID:        schoolID,
			UserID:          studentID,
			UserRole:        "student",
			RequestID:       "req_after_exhausted",
			EstimatedTokens: 1000,
			TTL:             2 * time.Minute,
			Now:             now,
		})
		if err != nil || allowedAfter {
			t.Fatalf("expected reserve rejected after exhaustion, got allowed=%v err=%v", allowedAfter, err)
		}
	})

	// 4. 待支付订单原子取消与异步 Webhook 激活并发竞态校验
	t.Run("atomic cancel pending pack, reject non-pending or cross-parent, and webhook race safety", func(t *testing.T) {
		pendingPack, err := repo.CreateFamilyAIPack(ctx, CreateFamilyAIPackInput{
			SchoolID:        schoolID,
			ParentUserID:    parentID,
			OrderNo:         "FAM-CANCEL-TEST-1",
			PackCode:        "family_boost_200k",
			PackName:        "待取消测试包",
			TotalTokens:     200000,
			PriceCents:      1990,
			Currency:        "CNY",
			PaymentProvider: "stripe",
			ProviderTradeNo: "cs_cancel_1",
			CheckoutURL:     "https://checkout.stripe.com/c/pay/cs_cancel_1",
			Status:          "pending",
			ExpiresAt:       now.Add(30 * 24 * time.Hour),
		})
		if err != nil {
			t.Fatalf("create pendingPack failed: %v", err)
		}

		// 跨家长或跨学校取消必须返回 404 ORDER_NOT_FOUND
		if _, err := repo.CancelFamilyAIPack(ctx, schoolID, "usr_other_parent", pendingPack.ID); err == nil {
			t.Fatalf("expected cross-parent cancel to fail")
		} else if appErr, ok := err.(*apierror.AppError); !ok || appErr.Status != http.StatusNotFound || appErr.Code != "ORDER_NOT_FOUND" {
			t.Fatalf("expected 404 ORDER_NOT_FOUND, got %v", err)
		}

		// 正常取消 pending 订单 -> cancelled
		cancelled, err := repo.CancelFamilyAIPack(ctx, schoolID, parentID, pendingPack.ID)
		if err != nil || cancelled == nil || cancelled.Status != "cancelled" {
			t.Fatalf("expected pending pack cancelled, got pack=%+v err=%v", cancelled, err)
		}

		// 重复取消已取消订单返回 409 ORDER_CANCEL_NOT_ALLOWED
		if _, err := repo.CancelFamilyAIPack(ctx, schoolID, parentID, pendingPack.ID); err == nil {
			t.Fatalf("expected cancelling already cancelled pack to fail")
		} else if appErr, ok := err.(*apierror.AppError); !ok || appErr.Status != http.StatusConflict || appErr.Code != "ORDER_CANCEL_NOT_ALLOWED" {
			t.Fatalf("expected 409 ORDER_CANCEL_NOT_ALLOWED, got %v", err)
		}

		// 并发竞态：CancelFamilyAIPack 与 ActivateFamilyAIPack 同时执行，只能有一个胜出且无覆写
		racePack, err := repo.CreateFamilyAIPack(ctx, CreateFamilyAIPackInput{
			SchoolID:        schoolID,
			ParentUserID:    parentID,
			OrderNo:         "FAM-CANCEL-RACE-1",
			PackCode:        "family_boost_600k",
			PackName:        "并发竞态测试包",
			TotalTokens:     600000,
			PriceCents:      4900,
			Currency:        "CNY",
			PaymentProvider: "stripe",
			ProviderTradeNo: "cs_race_1",
			CheckoutURL:     "https://checkout.stripe.com/c/pay/cs_race_1",
			Status:          "pending",
			ExpiresAt:       now.Add(90 * 24 * time.Hour),
		})
		if err != nil {
			t.Fatalf("create racePack failed: %v", err)
		}

		startGate := make(chan struct{})
		var wg sync.WaitGroup
		var cancelErr, activateErr error
		wg.Add(2)
		go func() {
			defer wg.Done()
			<-startGate
			_, cancelErr = repo.CancelFamilyAIPack(ctx, schoolID, parentID, racePack.ID)
		}()
		go func() {
			defer wg.Done()
			<-startGate
			_, activateErr = repo.ActivateFamilyAIPack(ctx, ActivateFamilyAIPackInput{
				OrderNo:         racePack.OrderNo,
				ProviderTradeNo: "trd_race_win",
				PaidAt:          now,
				ExpiresAt:       now.Add(90 * 24 * time.Hour),
			})
		}()
		close(startGate)
		wg.Wait()

		if (cancelErr == nil) == (activateErr == nil) {
			t.Fatalf("expected exactly one winner in cancel vs activate race, got cancelErr=%v activateErr=%v", cancelErr, activateErr)
		}
		finalRace, err := repo.GetFamilyAIPackByID(ctx, schoolID, parentID, racePack.ID)
		if err != nil || finalRace == nil {
			t.Fatalf("GetFamilyAIPackByID failed: %v", err)
		}
		if cancelErr == nil && finalRace.Status != "cancelled" {
			t.Fatalf("expected status=cancelled when cancel won, got %q", finalRace.Status)
		}
		if activateErr == nil && finalRace.Status != "active" {
			t.Fatalf("expected status=active when activate won, got %q", finalRace.Status)
		}
	})
}
