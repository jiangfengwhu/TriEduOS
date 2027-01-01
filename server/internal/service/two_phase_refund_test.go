package service

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

// recordingGateway 用于追踪外部退款网关调用次数、透传的幂等键并按需注入故障或同步栅栏。
type recordingGateway struct {
	*MockSignedPaymentGateway
	mu            sync.Mutex
	refundCalls   int
	idemKeys      []string
	onRefundHook  func(orderNo, tradeNo string, amountCents int, reason, idempotencyKey string) (*PaymentRefundResult, error)
}

func newRecordingGateway() *recordingGateway {
	return &recordingGateway{
		MockSignedPaymentGateway: NewMockSignedPaymentGateway("two-phase-test-secret"),
	}
}

func (g *recordingGateway) RefundPayment(ctx context.Context, orderNo, tradeNo string, amountCents int, reason, idempotencyKey string) (*PaymentRefundResult, error) {
	g.mu.Lock()
	g.refundCalls++
	g.idemKeys = append(g.idemKeys, idempotencyKey)
	hook := g.onRefundHook
	g.mu.Unlock()
	if hook != nil {
		return hook(orderNo, tradeNo, amountCents, reason, idempotencyKey)
	}
	return g.MockSignedPaymentGateway.RefundPayment(ctx, orderNo, tradeNo, amountCents, reason, idempotencyKey)
}

func (g *recordingGateway) Calls() int {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.refundCalls
}

func (g *recordingGateway) IdempotencyKeys() []string {
	g.mu.Lock()
	defer g.mu.Unlock()
	cp := make([]string, len(g.idemKeys))
	copy(cp, g.idemKeys)
	return cp
}

// raceAwareBillingStore 在 stubBillingStore 基础上模拟真实行锁互斥：
// ReserveFamilyAIPackTokens 严格仅查询 status == 'active' 的加量包并记录活跃预占；
// BeginFamilyAIPackRefund 在锁内校验无活跃预占后推进至 refund_pending；
// 支持按需注入 CompleteBillingOrderRefund 瞬时数据库故障。
type raceAwareBillingStore struct {
	*stubBillingStore
	reservations          map[string]time.Time // reservationID -> expiresAt
	failCompleteOrderOnce atomic.Bool
	completeOrderErr      error
}

func newRaceAwareBillingStore() *raceAwareBillingStore {
	return &raceAwareBillingStore{
		stubBillingStore: newStubBillingStore(),
		reservations:     make(map[string]time.Time),
	}
}

func (s *raceAwareBillingStore) BeginFamilyAIPackRefund(ctx context.Context, in repository.BeginFamilyAIPackRefundInput) (*repository.FamilyAIPack, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := in.RequestedAt.UTC()
	if now.IsZero() {
		now = time.Now().UTC()
	}
	p, ok := s.familyPacks[in.PackID]
	if !ok || p.SchoolID != in.SchoolID || p.ParentUserID != in.ParentUserID {
		return nil, apierror.NotFound("ORDER_NOT_FOUND", "not found")
	}
	switch p.Status {
	case "refunded":
		return nil, apierror.Conflict("ORDER_ALREADY_REFUNDED", "already refunded")
	case "refund_pending":
		return nil, apierror.Conflict("FAMILY_PACK_REFUND_IN_PROGRESS", "refund in progress")
	case "active":
	default:
		return nil, apierror.Conflict("FAMILY_PACK_REFUND_NOT_ALLOWED", "not active")
	}
	if p.UsedTokens > 0 {
		return nil, apierror.Conflict("FAMILY_PACK_ALREADY_USED", "already used")
	}
	if in.RefundWindow > 0 && p.PaidAt != nil {
		if paidAt, err := time.Parse(time.RFC3339, *p.PaidAt); err == nil && now.Sub(paidAt) > in.RefundWindow {
			return nil, apierror.Conflict("REFUND_WINDOW_EXPIRED", "refund window expired")
		}
	}
	for _, exp := range s.reservations {
		if exp.After(now) {
			return nil, apierror.Conflict("FAMILY_PACK_REFUND_NOT_ALLOWED", "当前存在进行中的 AI 对话额度预占，请稍后再申请原路退款")
		}
	}
	idemKey := strings.TrimSpace(p.RefundIdempotencyKey)
	if idemKey == "" {
		idemKey = strings.TrimSpace(in.RefundIdempotencyKey)
	}
	if idemKey == "" {
		idemKey = "rfnd_fpk_" + strings.TrimSpace(p.OrderNo)
	}
	reqAt := now.Format(time.RFC3339)
	p.Status = "refund_pending"
	p.RefundReason = in.RefundReason
	p.RefundIdempotencyKey = idemKey
	p.RefundRequestedAt = &reqAt
	s.familyPacks[in.PackID] = p
	cp := p
	return &cp, nil
}

func (s *raceAwareBillingStore) ReserveFamilyAIPackTokens(_ context.Context, in repository.ReserveFamilyAIPackInput) (string, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := in.Now.UTC()
	if now.IsZero() {
		now = time.Now().UTC()
	}
	var activeRemaining int64
	for _, p := range s.familyPacks {
		// 严格仅查询 status == 'active'，彻底排除 refund_pending / refunded
		if p.SchoolID == in.SchoolID && p.Status == "active" && p.TotalTokens > p.UsedTokens {
			activeRemaining += p.TotalTokens - p.UsedTokens
		}
	}
	if activeRemaining <= 0 {
		return "", false, nil
	}
	s.seq++
	resID := fmt.Sprintf("fpres_%d", s.seq)
	ttl := in.TTL
	if ttl <= 0 {
		ttl = 3 * time.Minute
	}
	s.reservations[resID] = now.Add(ttl)
	return resID, true, nil
}

func (s *raceAwareBillingStore) ReleaseFamilyAIPackReservation(_ context.Context, reservationID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.reservations, reservationID)
	return nil
}

func (s *raceAwareBillingStore) CompleteBillingOrderRefund(ctx context.Context, in repository.RefundBillingOrderInput) (*repository.RefundBillingOrderResult, error) {
	if s.failCompleteOrderOnce.CompareAndSwap(true, false) {
		if s.completeOrderErr != nil {
			return nil, s.completeOrderErr
		}
		return nil, apierror.Internal("simulated database outage during refund commit")
	}
	return s.stubBillingStore.CompleteBillingOrderRefund(ctx, in)
}

func TestTwoPhaseFamilyAIPackRefundVsReserveRace(t *testing.T) {
	now := time.Date(2026, 6, 20, 10, 0, 0, 0, time.UTC)
	parent := &auth.AuthUser{ID: "par_race_1", SchoolID: "sch_race_1", Role: "parent", DisplayName: "测试家长"}

	// 子测试 1：已有在途预占时，退款在阶段一即返回 409，绝不调用外部支付网关
	t.Run("active reservation blocks refund before gateway call", func(t *testing.T) {
		store := newRaceAwareBillingStore()
		gw := newRecordingGateway()
		svc := NewBillingService(store, gw)
		svc.SetClock(func() time.Time { return now })

		paidAt := now.Add(-1 * time.Hour).Format(time.RFC3339)
		store.familyPacks["fpk_res_1"] = repository.FamilyAIPack{
			ID:              "fpk_res_1",
			SchoolID:        "sch_race_1",
			ParentUserID:    "par_race_1",
			OrderNo:         "FAM-RACE-RES-1",
			TotalTokens:     200000,
			RemainingTokens: 200000,
			PriceCents:      990,
			Currency:        "CNY",
			PaymentProvider: "mock_gateway",
			ProviderTradeNo: "trd_res_1",
			Status:          "active",
			PaidAt:          &paidAt,
			ExpiresAt:       now.Add(30 * 24 * time.Hour).Format(time.RFC3339),
		}

		resID, allowed, err := svc.ReserveFamilyAIPackTokens(context.Background(), "sch_race_1", "stu_1", "student", "req_1", 1000, 3*time.Minute, now)
		if err != nil || !allowed || resID == "" {
			t.Fatalf("expected reservation allowed, got resID=%q allowed=%v err=%v", resID, allowed, err)
		}

		_, err = svc.RefundFamilyAIPack(context.Background(), parent, "fpk_res_1", RefundFamilyPackRequest{Reason: "并发测试"})
		if err == nil {
			t.Fatalf("expected 409 conflict when active reservation exists")
		}
		if appErr, ok := err.(*apierror.AppError); !ok || appErr.Status != http.StatusConflict {
			t.Fatalf("expected 409 AppError, got %v", err)
		}
		if gw.Calls() != 0 {
			t.Fatalf("expected 0 external gateway refund calls when blocked by reservation, got %d", gw.Calls())
		}
		if got := store.familyPacks["fpk_res_1"].Status; got != "active" {
			t.Fatalf("expected pack to remain active, got %q", got)
		}
	})

	// 子测试 2：进入 refund_pending 后（网关调用进行中），并发 ReserveFamilyAIPackTokens 必须严格排除该加量包
	t.Run("refund_pending excludes concurrent token reservation", func(t *testing.T) {
		store := newRaceAwareBillingStore()
		gw := newRecordingGateway()
		svc := NewBillingService(store, gw)
		svc.SetClock(func() time.Time { return now })

		paidAt := now.Add(-1 * time.Hour).Format(time.RFC3339)
		store.familyPacks["fpk_pending_1"] = repository.FamilyAIPack{
			ID:              "fpk_pending_1",
			SchoolID:        "sch_race_1",
			ParentUserID:    "par_race_1",
			OrderNo:         "FAM-RACE-PENDING-1",
			TotalTokens:     200000,
			RemainingTokens: 200000,
			PriceCents:      990,
			Currency:        "CNY",
			PaymentProvider: "mock_gateway",
			ProviderTradeNo: "trd_pending_1",
			Status:          "active",
			PaidAt:          &paidAt,
			ExpiresAt:       now.Add(30 * 24 * time.Hour).Format(time.RFC3339),
		}

		enteredGateway := make(chan struct{})
		releaseGateway := make(chan struct{})
		gw.onRefundHook = func(orderNo, tradeNo string, amountCents int, reason, idempotencyKey string) (*PaymentRefundResult, error) {
			close(enteredGateway)
			<-releaseGateway
			return gw.MockSignedPaymentGateway.RefundPayment(context.Background(), orderNo, tradeNo, amountCents, reason, idempotencyKey)
		}

		var refundErr error
		var refundedPack *repository.FamilyAIPack
		var wg sync.WaitGroup
		wg.Add(1)
		go func() {
			defer wg.Done()
			refundedPack, refundErr = svc.RefundFamilyAIPack(context.Background(), parent, "fpk_pending_1", RefundFamilyPackRequest{Reason: "冻结测试"})
		}()

		<-enteredGateway
		// 此时加量包处于 refund_pending，子女发起 AI 预占必须被彻底排除
		resID, allowed, err := svc.ReserveFamilyAIPackTokens(context.Background(), "sch_race_1", "stu_1", "student", "req_during_refund", 1000, 3*time.Minute, now)
		if err != nil || allowed || resID != "" {
			t.Fatalf("expected reservation to skip refund_pending pack, got resID=%q allowed=%v err=%v", resID, allowed, err)
		}

		close(releaseGateway)
		wg.Wait()
		if refundErr != nil || refundedPack == nil || refundedPack.Status != "refunded" {
			t.Fatalf("expected refund to succeed cleanly, got pack=%+v err=%v", refundedPack, refundErr)
		}
	})

	// 子测试 3：多轮并发竞态压测（-race），验证绝不出现「外部已退款但本地返回 409 且保持 active」
	t.Run("concurrent race never refunds externally while keeping pack active", func(t *testing.T) {
		for round := 0; round < 30; round++ {
			store := newRaceAwareBillingStore()
			gw := newRecordingGateway()
			svc := NewBillingService(store, gw)
			svc.SetClock(func() time.Time { return now })

			packID := fmt.Sprintf("fpk_stress_%d", round)
			paidAt := now.Add(-30 * time.Minute).Format(time.RFC3339)
			store.familyPacks[packID] = repository.FamilyAIPack{
				ID:              packID,
				SchoolID:        "sch_race_1",
				ParentUserID:    "par_race_1",
				OrderNo:         fmt.Sprintf("FAM-STRESS-%d", round),
				TotalTokens:     200000,
				RemainingTokens: 200000,
				PriceCents:      990,
				Currency:        "CNY",
				PaymentProvider: "mock_gateway",
				ProviderTradeNo: fmt.Sprintf("trd_stress_%d", round),
				Status:          "active",
				PaidAt:          &paidAt,
				ExpiresAt:       now.Add(30 * 24 * time.Hour).Format(time.RFC3339),
			}

			var wg sync.WaitGroup
			start := make(chan struct{})
			var refErr error
			var reserved atomic.Bool

			wg.Add(2)
			go func() {
				defer wg.Done()
				<-start
				_, refErr = svc.RefundFamilyAIPack(context.Background(), parent, packID, RefundFamilyPackRequest{Reason: "压测退款"})
			}()
			go func() {
				defer wg.Done()
				<-start
				_, ok, _ := svc.ReserveFamilyAIPackTokens(context.Background(), "sch_race_1", "stu_1", "student", fmt.Sprintf("req_%d", round), 500, 3*time.Minute, now)
				reserved.Store(ok)
			}()

			close(start)
			wg.Wait()

			finalStatus := store.familyPacks[packID].Status
			if gw.Calls() > 0 && finalStatus == "active" {
				t.Fatalf("round %d: CRITICAL split-brain! gateway called %d times but pack remained active (refErr=%v)", round, gw.Calls(), refErr)
			}
			if reserved.Load() && gw.Calls() > 0 {
				t.Fatalf("round %d: CRITICAL race! both reservation succeeded and external refund was called", round)
			}
			if refErr == nil && finalStatus != "refunded" {
				t.Fatalf("round %d: refund returned nil error but status=%q", round, finalStatus)
			}
		}
	})
}

func TestTwoPhaseSchoolOrderRefundDBCommitFailureAndReconciliation(t *testing.T) {
	baseNow := time.Date(2026, 6, 20, 12, 0, 0, 0, time.UTC)
	currentNow := baseNow
	store := newRaceAwareBillingStore()
	gw := newRecordingGateway()
	svc := NewBillingService(store, gw)
	svc.SetClock(func() time.Time { return currentNow })
	svc.SetRefundPendingStaleAfter(1 * time.Minute)

	admin := &auth.AuthUser{ID: "adm_1", SchoolID: "sch_1", Role: "admin", DisplayName: "张校长"}
	paidAt := baseNow.Add(-2 * time.Hour).Format(time.RFC3339)

	store.plans["sch_1"] = repository.SchoolPlan{
		SchoolID: "sch_1",
		PlanCode: "campus_standard",
		PlanName: "智慧校园标准版",
		MaxSeats: 600,
		Status:   "active",
	}
	store.orders["ord_commit_fail"] = repository.SchoolBillingOrder{
		ID:              "ord_commit_fail",
		SchoolID:        "sch_1",
		OrderNo:         "ORD-RECON-001",
		PlanCode:        "campus_standard",
		PlanName:        "智慧校园标准版",
		BillingCycle:    "monthly",
		SeatCount:       600,
		TotalCents:      720000,
		Currency:        "CNY",
		PaymentMethod:   "online",
		PaymentProvider: "stripe",
		ProviderTradeNo: "pi_recon_001",
		Status:          "paid",
		PaidAt:          &paidAt,
	}
	store.vouchers["ord_commit_fail"] = []repository.SchoolBillingVoucher{
		{ID: "vch_1", SchoolID: "sch_1", OrderID: "ord_commit_fail", VoucherNo: "VCH-001", Status: "issued"},
	}

	// 模拟网关退款成功，但终态落库发生瞬时数据库故障
	store.failCompleteOrderOnce.Store(true)

	_, err := svc.RefundBillingOrder(context.Background(), admin, "ord_commit_fail", RefundBillingOrderRequest{
		Reason: "财务核销退款",
	})
	if err == nil {
		t.Fatalf("expected DB commit failure error on first attempt")
	}

	// 验证：订单保留在 refund_pending，未回滚为 paid，且已持久化确定性幂等键
	pendingOrder := store.orders["ord_commit_fail"]
	if pendingOrder.Status != "refund_pending" {
		t.Fatalf("expected order status refund_pending after DB commit failure, got %q", pendingOrder.Status)
	}
	expectedIdemKey := "rfnd_ord_ORD-RECON-001"
	if pendingOrder.RefundIdempotencyKey != expectedIdemKey {
		t.Fatalf("expected persisted refund_idempotency_key=%q, got %q", expectedIdemKey, pendingOrder.RefundIdempotencyKey)
	}
	if gw.Calls() != 1 {
		t.Fatalf("expected 1 gateway call before commit failure, got %d", gw.Calls())
	}

	// 推进时钟超过超时阈值并执行后台补偿任务
	currentNow = baseNow.Add(3 * time.Minute)
	summary, err := svc.ProcessStalePendingRefunds(context.Background())
	if err != nil {
		t.Fatalf("ProcessStalePendingRefunds failed: %v", err)
	}
	if summary.CompletedOrders != 1 || summary.FailedAttempts != 0 {
		t.Fatalf("expected CompletedOrders=1 FailedAttempts=0, got %+v", summary)
	}

	// 验证：后台补偿复用同一幂等键，订单收敛为 refunded，电子凭证作废，套餐回退为 free
	keys := gw.IdempotencyKeys()
	if len(keys) != 2 || keys[0] != expectedIdemKey || keys[1] != expectedIdemKey {
		t.Fatalf("expected both gateway calls to reuse identical idempotency key %q, got %v", expectedIdemKey, keys)
	}
	finalOrder := store.orders["ord_commit_fail"]
	if finalOrder.Status != "refunded" || finalOrder.GatewayRefundID == "" {
		t.Fatalf("expected order refunded with gatewayRefundId, got %+v", finalOrder)
	}
	if store.vouchers["ord_commit_fail"][0].Status != "void" {
		t.Fatalf("expected voucher voided, got %q", store.vouchers["ord_commit_fail"][0].Status)
	}
	if store.plans["sch_1"].PlanCode != "free" {
		t.Fatalf("expected school plan rolled back to free, got %q", store.plans["sch_1"].PlanCode)
	}
}

func TestTwoPhaseRefundGateway4xxRejectionAutoRollback(t *testing.T) {
	now := time.Date(2026, 6, 20, 14, 0, 0, 0, time.UTC)
	admin := &auth.AuthUser{ID: "adm_4xx", SchoolID: "sch_4xx", Role: "admin", DisplayName: "李校长"}
	parent := &auth.AuthUser{ID: "par_4xx", SchoolID: "sch_4xx", Role: "parent", DisplayName: "王家长"}
	paidAt := now.Add(-1 * time.Hour).Format(time.RFC3339)

	t.Run("school order 4xx rejection rolls back refund_pending to paid", func(t *testing.T) {
		store := newRaceAwareBillingStore()
		gw := newRecordingGateway()
		gw.onRefundHook = func(_, _ string, _ int, _, _ string) (*PaymentRefundResult, error) {
			return nil, &PaymentGatewayError{
				Provider:   "stripe",
				StatusCode: http.StatusBadRequest,
				Code:       "charge_already_refunded",
				Message:    "stripe 400 business rejection",
				Retryable:  false,
			}
		}
		svc := NewBillingService(store, gw)
		svc.SetClock(func() time.Time { return now })

		store.orders["ord_4xx"] = repository.SchoolBillingOrder{
			ID:              "ord_4xx",
			SchoolID:        "sch_4xx",
			OrderNo:         "ORD-4XX-001",
			PaymentMethod:   "online",
			PaymentProvider: "stripe",
			ProviderTradeNo: "pi_4xx_1",
			TotalCents:      12000,
			Currency:        "CNY",
			Status:          "paid",
			PaidAt:          &paidAt,
		}

		_, err := svc.RefundBillingOrder(context.Background(), admin, "ord_4xx", RefundBillingOrderRequest{Reason: "测试4xx回滚"})
		if err == nil {
			t.Fatalf("expected error on 4xx gateway rejection")
		}
		if appErr, ok := err.(*apierror.AppError); !ok || appErr.Code != "PAYMENT_GATEWAY_REFUND_REJECTED" {
			t.Fatalf("expected PAYMENT_GATEWAY_REFUND_REJECTED, got %v", err)
		}
		got := store.orders["ord_4xx"]
		if got.Status != "paid" {
			t.Fatalf("expected order auto-rolled back to paid, got %q", got.Status)
		}
		if got.RefundRequestedAt != nil || got.RefundIdempotencyKey != "" {
			t.Fatalf("expected refund_pending metadata cleared on rollback, got %+v", got)
		}
	})

	t.Run("family pack 4xx rejection rolls back refund_pending to active", func(t *testing.T) {
		store := newRaceAwareBillingStore()
		gw := newRecordingGateway()
		gw.onRefundHook = func(_, _ string, _ int, _, _ string) (*PaymentRefundResult, error) {
			return nil, &PaymentGatewayError{
				Provider:   "alipay",
				StatusCode: http.StatusOK,
				Code:       "40004",
				Message:    "alipay business rejected",
				Retryable:  false,
			}
		}
		svc := NewBillingService(store, gw)
		svc.SetClock(func() time.Time { return now })

		store.familyPacks["fpk_4xx"] = repository.FamilyAIPack{
			ID:              "fpk_4xx",
			SchoolID:        "sch_4xx",
			ParentUserID:    "par_4xx",
			OrderNo:         "FAM-4XX-001",
			TotalTokens:     200000,
			RemainingTokens: 200000,
			PriceCents:      990,
			Currency:        "CNY",
			PaymentProvider: "alipay",
			ProviderTradeNo: "ali_4xx_1",
			Status:          "active",
			PaidAt:          &paidAt,
			ExpiresAt:       now.Add(30 * 24 * time.Hour).Format(time.RFC3339),
		}

		_, err := svc.RefundFamilyAIPack(context.Background(), parent, "fpk_4xx", RefundFamilyPackRequest{Reason: "测试4xx回滚"})
		if err == nil {
			t.Fatalf("expected error on 4xx gateway rejection")
		}
		got := store.familyPacks["fpk_4xx"]
		if got.Status != "active" {
			t.Fatalf("expected family pack auto-rolled back to active, got %q", got.Status)
		}
		// 恢复为 active 后，子女可继续正常预占额度
		resID, allowed, rErr := svc.ReserveFamilyAIPackTokens(context.Background(), "sch_4xx", "stu_1", "student", "req_after_rollback", 1000, 3*time.Minute, now)
		if rErr != nil || !allowed || resID == "" {
			t.Fatalf("expected reservation allowed after rollback to active, got resID=%q allowed=%v err=%v", resID, allowed, rErr)
		}
	})

	t.Run("transient 503 timeout preserves refund_pending for background reconciliation", func(t *testing.T) {
		store := newRaceAwareBillingStore()
		gw := newRecordingGateway()
		gw.onRefundHook = func(_, _ string, _ int, _, _ string) (*PaymentRefundResult, error) {
			return nil, &PaymentGatewayError{
				Provider:   "stripe",
				StatusCode: http.StatusServiceUnavailable,
				Message:    "stripe 503 transient",
				Retryable:  true,
			}
		}
		svc := NewBillingService(store, gw)
		svc.SetClock(func() time.Time { return now })

		store.familyPacks["fpk_503"] = repository.FamilyAIPack{
			ID:              "fpk_503",
			SchoolID:        "sch_4xx",
			ParentUserID:    "par_4xx",
			OrderNo:         "FAM-503-001",
			TotalTokens:     200000,
			RemainingTokens: 200000,
			PriceCents:      990,
			Currency:        "CNY",
			PaymentProvider: "stripe",
			ProviderTradeNo: "pi_503_1",
			Status:          "active",
			PaidAt:          &paidAt,
			ExpiresAt:       now.Add(30 * 24 * time.Hour).Format(time.RFC3339),
		}

		_, err := svc.RefundFamilyAIPack(context.Background(), parent, "fpk_503", RefundFamilyPackRequest{Reason: "测试503保留中间态"})
		if err == nil {
			t.Fatalf("expected 503 error")
		}
		got := store.familyPacks["fpk_503"]
		if got.Status != "refund_pending" || got.RefundIdempotencyKey != "rfnd_fpk_FAM-503-001" {
			t.Fatalf("expected refund_pending preserved with deterministic key, got %+v", got)
		}
	})
}

func TestStripeAndAlipayRefundIdempotencyKeyPassThrough(t *testing.T) {
	// 1. Stripe: 验证 Idempotency-Key 请求头严格透传确定性幂等键，且 400 vs 502 错误分类正确
	var stripeKeys []string
	var stripeMu sync.Mutex
	var stripeStatus atomic.Int32
	stripeStatus.Store(http.StatusOK)

	stripeSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/refunds" {
			stripeMu.Lock()
			stripeKeys = append(stripeKeys, r.Header.Get("Idempotency-Key"))
			stripeMu.Unlock()
			code := int(stripeStatus.Load())
			if code != http.StatusOK {
				w.WriteHeader(code)
				_, _ = w.Write([]byte(`{"error":{"message":"mock error"}}`))
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":     "re_idem_123",
				"status": "succeeded",
				"amount": 9900,
			})
			return
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	defer stripeSrv.Close()

	stripeGW := NewStripePaymentGateway(StripeGatewayConfig{
		SecretKey:     "sk_test_idem",
		WebhookSecret: "whsec_idem",
		APIBaseURL:    stripeSrv.URL,
	})
	res, err := stripeGW.RefundPayment(context.Background(), "ORD-S-1", "pi_s_1", 9900, "test", "rfnd_ord_ORD-S-1")
	if err != nil || res.GatewayRefundID != "re_idem_123" {
		t.Fatalf("Stripe RefundPayment failed: err=%v res=%+v", err, res)
	}
	stripeStatus.Store(http.StatusBadRequest)
	_, err400 := stripeGW.RefundPayment(context.Background(), "ORD-S-1", "pi_s_1", 9900, "test", "rfnd_ord_ORD-S-1")
	if !IsNonRetryableGatewayRejection(err400) {
		t.Fatalf("expected Stripe 400 to be classified as non-retryable rejection, got %v", err400)
	}
	stripeStatus.Store(http.StatusBadGateway)
	_, err502 := stripeGW.RefundPayment(context.Background(), "ORD-S-1", "pi_s_1", 9900, "test", "rfnd_ord_ORD-S-1")
	if err502 == nil || IsNonRetryableGatewayRejection(err502) {
		t.Fatalf("expected Stripe 502 to be classified as retryable, got %v", err502)
	}
	stripeMu.Lock()
	if len(stripeKeys) != 3 || stripeKeys[0] != "rfnd_ord_ORD-S-1" || stripeKeys[1] != "rfnd_ord_ORD-S-1" || stripeKeys[2] != "rfnd_ord_ORD-S-1" {
		t.Fatalf("expected all Stripe requests to carry Idempotency-Key=rfnd_ord_ORD-S-1, got %v", stripeKeys)
	}
	stripeMu.Unlock()

	// 2. Alipay: 验证 biz_content.out_request_no 严格透传确定性幂等键，且 40004 vs 20000 错误分类正确
	privKey, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatalf("rsa.GenerateKey failed: %v", err)
	}
	privPEM := pem.EncodeToMemory(&pem.Block{Type: "RSA PRIVATE KEY", Bytes: x509.MarshalPKCS1PrivateKey(privKey)})
	pubBytes, _ := x509.MarshalPKIXPublicKey(&privKey.PublicKey)
	pubPEM := pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: pubBytes})

	var alipayOutReqNos []string
	var alipayMu sync.Mutex
	var alipayRespCode atomic.Value
	alipayRespCode.Store("10000")

	alipaySrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		var biz map[string]any
		_ = json.Unmarshal([]byte(r.FormValue("biz_content")), &biz)
		alipayMu.Lock()
		if v, ok := biz["out_request_no"].(string); ok {
			alipayOutReqNos = append(alipayOutReqNos, v)
		}
		alipayMu.Unlock()

		code := alipayRespCode.Load().(string)
		_ = json.NewEncoder(w).Encode(map[string]any{
			"alipay_trade_refund_response": map[string]any{
				"code":     code,
				"msg":      "mock",
				"trade_no": "20260620001",
			},
		})
	}))
	defer alipaySrv.Close()

	alipayGW := NewAlipayPaymentGateway(AlipayGatewayConfig{
		AppID:      "2021000000000001",
		PrivateKey: string(privPEM),
		PublicKey:  string(pubPEM),
		GatewayURL: alipaySrv.URL,
	})
	aliRes, err := alipayGW.RefundPayment(context.Background(), "ORD-A-1", "20260620001", 12800, "test", "rfnd_fpk_ORD-A-1")
	if err != nil || aliRes.GatewayRefundID != "rfnd_fpk_ORD-A-1" {
		t.Fatalf("Alipay RefundPayment failed: err=%v res=%+v", err, aliRes)
	}
	alipayRespCode.Store("40004")
	_, aliErr40004 := alipayGW.RefundPayment(context.Background(), "ORD-A-1", "20260620001", 12800, "test", "rfnd_fpk_ORD-A-1")
	if !IsNonRetryableGatewayRejection(aliErr40004) {
		t.Fatalf("expected Alipay 40004 to be classified as non-retryable rejection, got %v", aliErr40004)
	}
	alipayRespCode.Store("20000")
	_, aliErr20000 := alipayGW.RefundPayment(context.Background(), "ORD-A-1", "20260620001", 12800, "test", "rfnd_fpk_ORD-A-1")
	if aliErr20000 == nil || IsNonRetryableGatewayRejection(aliErr20000) {
		t.Fatalf("expected Alipay 20000 to be classified as retryable, got %v", aliErr20000)
	}
	alipayMu.Lock()
	if len(alipayOutReqNos) != 3 || alipayOutReqNos[0] != "rfnd_fpk_ORD-A-1" || alipayOutReqNos[1] != "rfnd_fpk_ORD-A-1" || alipayOutReqNos[2] != "rfnd_fpk_ORD-A-1" {
		t.Fatalf("expected all Alipay requests to carry out_request_no=rfnd_fpk_ORD-A-1, got %v", alipayOutReqNos)
	}
	alipayMu.Unlock()
}

func TestCorporatePOOrderRefundSingleTransactionNoGatewayCall(t *testing.T) {
	now := time.Date(2026, 6, 20, 15, 0, 0, 0, time.UTC)
	store := newRaceAwareBillingStore()
	gw := newRecordingGateway()
	gw.onRefundHook = func(_, _ string, _ int, _, _ string) (*PaymentRefundResult, error) {
		return nil, errors.New("gateway must not be called for corporate_po")
	}
	svc := NewBillingService(store, gw)
	svc.SetClock(func() time.Time { return now })

	admin := &auth.AuthUser{ID: "adm_po", SchoolID: "sch_po", Role: "admin", DisplayName: "对公校长"}
	paidAt := now.Add(-24 * time.Hour).Format(time.RFC3339)

	store.plans["sch_po"] = repository.SchoolPlan{
		SchoolID: "sch_po",
		PlanCode: "campus_pro",
		PlanName: "智慧校园旗舰版",
		MaxSeats: 2000,
		Status:   "active",
	}
	store.orders["ord_po_1"] = repository.SchoolBillingOrder{
		ID:            "ord_po_1",
		SchoolID:      "sch_po",
		OrderNo:       "ORD-PO-001",
		PaymentMethod: "corporate_po",
		TotalCents:    500000,
		Currency:      "CNY",
		Status:        "paid",
		PaidAt:        &paidAt,
	}

	res, err := svc.RefundBillingOrder(context.Background(), admin, "ord_po_1", RefundBillingOrderRequest{Reason: "对公协议撤销"})
	if err != nil {
		t.Fatalf("corporate_po refund failed: %v", err)
	}
	if gw.Calls() != 0 {
		t.Fatalf("expected 0 external gateway calls for corporate_po refund, got %d", gw.Calls())
	}
	if res.Order.Status != "refunded" || !strings.HasPrefix(res.Order.GatewayRefundID, "rfnd_po_") {
		t.Fatalf("expected refunded corporate_po order with rfnd_po_ id, got %+v", res.Order)
	}
	if res.Plan == nil || res.Plan.PlanCode != "free" {
		t.Fatalf("expected school plan rolled back to free, got %+v", res.Plan)
	}
}
