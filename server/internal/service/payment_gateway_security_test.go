package service

import (
	"context"
	"crypto"
	"crypto/hmac"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/pem"
	"fmt"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
)

func computeTestHMAC(secret, payload string) string {
	mac := hmac.New(sha256.New, []byte(secret))
	_, _ = mac.Write([]byte(payload))
	return hex.EncodeToString(mac.Sum(nil))
}

func generateTestRSAKeyPair(t *testing.T) (*rsa.PrivateKey, string, string) {
	t.Helper()
	privKey, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatalf("rsa.GenerateKey failed: %v", err)
	}
	privPEM := string(pem.EncodeToMemory(&pem.Block{
		Type:  "RSA PRIVATE KEY",
		Bytes: x509.MarshalPKCS1PrivateKey(privKey),
	}))
	pubBytes, err := x509.MarshalPKIXPublicKey(&privKey.PublicKey)
	if err != nil {
		t.Fatalf("x509.MarshalPKIXPublicKey failed: %v", err)
	}
	pubPEM := string(pem.EncodeToMemory(&pem.Block{
		Type:  "PUBLIC KEY",
		Bytes: pubBytes,
	}))
	return privKey, privPEM, pubPEM
}

func TestNewPaymentGatewayFromConfig_FailClosedWithoutWebhookSecret(t *testing.T) {
	const jwtSecret = "super-sensitive-jwt-secret-must-never-be-reused"
	const legacyHardcodedSecret = "trieduos-billing-webhook-dev-secret"

	gw := NewPaymentGatewayFromConfig(config.BillingConfig{
		Provider:            "",
		AllowSandboxGateway: true,
		WebhookSecret:       "",
	}, jwtSecret, false)

	mockGW, ok := gw.(*MockSignedPaymentGateway)
	if !ok {
		t.Fatalf("expected *MockSignedPaymentGateway, got %T", gw)
	}
	now := time.Date(2027, 1, 1, 12, 0, 0, 0, time.UTC)
	mockGW.SetClock(func() time.Time { return now })

	if sig := mockGW.SignWebhook("ORD-1", "trd_1", 9900); sig != "" {
		t.Fatalf("expected empty signature when WebhookSecret is unset, got %q", sig)
	}

	ts := now.Unix()
	payload := fmt.Sprintf("%d.%s|%s|%d", ts, "ORD-1", "trd_1", 9900)
	for _, forgedSecret := range []string{jwtSecret, legacyHardcodedSecret, ""} {
		forgedSig := fmt.Sprintf("t=%d,v1=%s", ts, computeTestHMAC(forgedSecret, payload))
		if mockGW.VerifyWebhookSignature("ORD-1", "trd_1", 9900, forgedSig) {
			t.Fatalf("expected fail-closed rejection for forged secret %q", forgedSecret)
		}
	}

	// 验证 HandlePaymentWebhook 返回 403 INVALID_WEBHOOK_SIGNATURE
	store := newStubBillingStore()
	svc := NewBillingService(store, gw)
	forgedJWTSig := fmt.Sprintf("t=%d,v1=%s", ts, computeTestHMAC(jwtSecret, payload))
	_, err := svc.HandlePaymentWebhook(context.Background(), gw.ProviderName(), PaymentWebhookInput{
		OrderNo:         "ORD-1",
		ProviderTradeNo: "trd_1",
		AmountCents:     9900,
		Signature:       forgedJWTSig,
	})
	appErr, isAppErr := err.(*apierror.AppError)
	if !isAppErr || appErr.Status != 403 || appErr.Code != "INVALID_WEBHOOK_SIGNATURE" {
		t.Fatalf("expected 403 INVALID_WEBHOOK_SIGNATURE, got %v", err)
	}
}

func TestMockSignedPaymentGateway_TimestampWindowAndReplayProtection(t *testing.T) {
	baseTime := time.Date(2027, 1, 1, 12, 0, 0, 0, time.UTC)
	currentTime := baseTime

	gw := NewMockSignedPaymentGateway("explicit-sandbox-webhook-secret")
	gw.SetClock(func() time.Time { return currentTime })

	sig := gw.SignWebhook("ORD-MOCK-1", "trd_mock_1", 5000)
	if !strings.HasPrefix(sig, "t=") || !strings.Contains(sig, ",v1=") {
		t.Fatalf("expected timestamped signature format t=...,v1=..., got %q", sig)
	}

	// 当前时刻与边界窗口（±300s）内必须放行
	if !gw.VerifyWebhookSignature("ORD-MOCK-1", "trd_mock_1", 5000, sig) {
		t.Fatalf("expected fresh mock signature to verify")
	}
	currentTime = baseTime.Add(300 * time.Second)
	if !gw.VerifyWebhookSignature("ORD-MOCK-1", "trd_mock_1", 5000, sig) {
		t.Fatalf("expected mock signature at +300s boundary to verify")
	}
	currentTime = baseTime.Add(-300 * time.Second)
	if !gw.VerifyWebhookSignature("ORD-MOCK-1", "trd_mock_1", 5000, sig) {
		t.Fatalf("expected mock signature at -300s boundary to verify")
	}

	// 超过前后 300s 时间窗必须拒绝
	currentTime = baseTime.Add(301 * time.Second)
	if gw.VerifyWebhookSignature("ORD-MOCK-1", "trd_mock_1", 5000, sig) {
		t.Fatalf("expected expired mock signature (+301s) to be rejected")
	}
	currentTime = baseTime.Add(-301 * time.Second)
	if gw.VerifyWebhookSignature("ORD-MOCK-1", "trd_mock_1", 5000, sig) {
		t.Fatalf("expected future-skewed mock signature (-301s) to be rejected")
	}

	// 无时间戳静态 HMAC 必须拒绝
	currentTime = baseTime
	staticHMAC := computeTestHMAC("explicit-sandbox-webhook-secret", "ORD-MOCK-1|trd_mock_1|5000")
	if gw.VerifyWebhookSignature("ORD-MOCK-1", "trd_mock_1", 5000, staticHMAC) {
		t.Fatalf("expected timestamp-less static HMAC to be rejected")
	}

	// 通过 HandlePaymentWebhook 传入独立 Timestamp 字段 + 原始签名也应正常工作，篡改 Timestamp 必须拒绝
	store := newStubBillingStore()
	svc := NewBillingService(store, gw)
	admin := &auth.AuthUser{ID: "adm_1", SchoolID: "sch_1", Role: "admin", DisplayName: "测试管理员"}
	checkout, err := svc.CreateOnlineCheckoutOrder(context.Background(), admin, CreateSchoolCheckoutInput{
		PlanCode:     "campus_standard",
		BillingCycle: "annual",
		SeatCount:    300,
	})
	if err != nil {
		t.Fatalf("CreateOnlineCheckoutOrder failed: %v", err)
	}

	tsStr := strconv.FormatInt(baseTime.Unix(), 10)
	rawSig := computeTestHMAC("explicit-sandbox-webhook-secret", fmt.Sprintf("%s.%s|%s|%d", tsStr, checkout.Order.OrderNo, checkout.Session.ProviderTradeNo, checkout.Order.TotalCents))

	// 篡改 Timestamp 与签名内 t= 不一致 -> 403
	_, err = svc.HandlePaymentWebhook(context.Background(), gw.ProviderName(), PaymentWebhookInput{
		OrderNo:         checkout.Order.OrderNo,
		ProviderTradeNo: checkout.Session.ProviderTradeNo,
		AmountCents:     checkout.Order.TotalCents,
		Timestamp:       strconv.FormatInt(baseTime.Unix()+10, 10),
		Signature:       checkout.Session.Signature,
	})
	if appErr, ok := err.(*apierror.AppError); !ok || appErr.Status != 403 || appErr.Code != "INVALID_WEBHOOK_SIGNATURE" {
		t.Fatalf("expected 403 INVALID_WEBHOOK_SIGNATURE on mismatched timestamp, got %v", err)
	}

	// 合法独立 Timestamp + 原始签名 -> 成功激活
	res, err := svc.HandlePaymentWebhook(context.Background(), gw.ProviderName(), PaymentWebhookInput{
		OrderNo:         checkout.Order.OrderNo,
		ProviderTradeNo: checkout.Session.ProviderTradeNo,
		AmountCents:     checkout.Order.TotalCents,
		Timestamp:       tsStr,
		Signature:       rawSig,
	})
	if err != nil || res == nil || res.Order == nil || res.Order.Status != "paid" {
		t.Fatalf("expected valid timestamped webhook to activate order, err=%v res=%+v", err, res)
	}
}

func TestStripePaymentGateway_TimestampWindowAndNoStaticFallback(t *testing.T) {
	baseTime := time.Date(2027, 1, 1, 12, 0, 0, 0, time.UTC)
	currentTime := baseTime

	gw := NewStripePaymentGateway(StripeGatewayConfig{
		SecretKey:        "sk_test_123",
		WebhookSecret:    "whsec_strict_test",
		WebhookTolerance: 5 * time.Minute,
		Now:              func() time.Time { return currentTime },
	})

	sig := gw.SignWebhook("ORD-STRIPE-1", "cs_123", 9900)
	if !strings.HasPrefix(sig, "t=") || !strings.Contains(sig, ",v1=") {
		t.Fatalf("expected Stripe signature format t=...,v1=..., got %q", sig)
	}
	if !gw.VerifyWebhookSignature("ORD-STRIPE-1", "cs_123", 9900, sig) {
		t.Fatalf("expected fresh Stripe signature to verify")
	}

	// 超过 5 分钟容忍窗口必须拒绝
	currentTime = baseTime.Add(301 * time.Second)
	if gw.VerifyWebhookSignature("ORD-STRIPE-1", "cs_123", 9900, sig) {
		t.Fatalf("expected expired Stripe signature (+301s) to be rejected")
	}
	currentTime = baseTime.Add(-301 * time.Second)
	if gw.VerifyWebhookSignature("ORD-STRIPE-1", "cs_123", 9900, sig) {
		t.Fatalf("expected future Stripe signature (-301s) to be rejected")
	}

	// 必须彻底拒绝无时间戳静态 HMAC 回退
	currentTime = baseTime
	staticHMAC := computeTestHMAC("whsec_strict_test", "ORD-STRIPE-1|cs_123|9900")
	if gw.VerifyWebhookSignature("ORD-STRIPE-1", "cs_123", 9900, staticHMAC) {
		t.Fatalf("expected Stripe to reject timestamp-less static HMAC")
	}
	if gw.VerifyWebhookSignature("ORD-STRIPE-1", "cs_123", 9900, "v1="+staticHMAC) {
		t.Fatalf("expected Stripe to reject v1 signature without t=")
	}
}

func TestAlipayPaymentGateway_StrictPKIXRSAAndTimestampWindow(t *testing.T) {
	baseTime := time.Date(2027, 1, 1, 12, 0, 0, 0, time.UTC)
	currentTime := baseTime

	privKey, privPEM, pubPEM := generateTestRSAKeyPair(t)
	_, otherPrivPEM, _ := generateTestRSAKeyPair(t)

	// 1. 缺失 PublicKey 时绝不回退为 PrivateKey 或对称 HMAC
	gwMissingPub := NewAlipayPaymentGateway(AlipayGatewayConfig{
		AppID:      "2021000000000001",
		PrivateKey: privPEM,
		PublicKey:  "",
		Now:        func() time.Time { return currentTime },
	})
	ts := baseTime.Unix()
	signedPayload := fmt.Sprintf("%d.%s|%s|%d", ts, "ORD-ALI-1", "202701010001", 12800)
	rsaSig := gwMissingPub.SignWebhook("ORD-ALI-1", "202701010001", 12800)
	if gwMissingPub.VerifyWebhookSignature("ORD-ALI-1", "202701010001", 12800, rsaSig) {
		t.Fatalf("expected Alipay without PublicKey to fail closed for RSA signature")
	}
	hmacWithPriv := fmt.Sprintf("t=%d,v1=%s", ts, computeTestHMAC(privPEM, signedPayload))
	if gwMissingPub.VerifyWebhookSignature("ORD-ALI-1", "202701010001", 12800, hmacWithPriv) {
		t.Fatalf("expected Alipay without PublicKey to reject symmetric HMAC fallback")
	}

	// 2. PublicKey 为非法 PEM 或误配私钥 PEM 时，严格拒绝且不降级为对称 HMAC
	for _, badPub := range []string{"not-a-pem-secret", privPEM} {
		gwBadPub := NewAlipayPaymentGateway(AlipayGatewayConfig{
			AppID:      "2021000000000001",
			PrivateKey: privPEM,
			PublicKey:  badPub,
			Now:        func() time.Time { return currentTime },
		})
		forgedHMAC := fmt.Sprintf("t=%d,v1=%s", ts, computeTestHMAC(badPub, signedPayload))
		if gwBadPub.VerifyWebhookSignature("ORD-ALI-1", "202701010001", 12800, forgedHMAC) {
			t.Fatalf("expected Alipay with invalid PKIX public key to reject HMAC fallback")
		}
		if gwBadPub.VerifyWebhookSignature("ORD-ALI-1", "202701010001", 12800, rsaSig) {
			t.Fatalf("expected Alipay with invalid PKIX public key to reject RSA signature")
		}
	}

	// 3. 合法 PKIX RSA 公钥：校验时间窗 + 非对称验签 + 拒绝无时间戳 RSA 签名
	gwValid := NewAlipayPaymentGateway(AlipayGatewayConfig{
		AppID:            "2021000000000001",
		PrivateKey:       privPEM,
		PublicKey:        pubPEM,
		WebhookTolerance: 5 * time.Minute,
		Now:              func() time.Time { return currentTime },
	})
	validSig := gwValid.SignWebhook("ORD-ALI-1", "202701010001", 12800)
	if !strings.HasPrefix(validSig, "t=") || !strings.Contains(validSig, ",v1=") {
		t.Fatalf("expected timestamped Alipay RSA signature, got %q", validSig)
	}
	if !gwValid.VerifyWebhookSignature("ORD-ALI-1", "202701010001", 12800, validSig) {
		t.Fatalf("expected valid timestamped Alipay RSA signature to verify")
	}

	// 过期时间戳 (+301s) 必须拒绝
	currentTime = baseTime.Add(301 * time.Second)
	if gwValid.VerifyWebhookSignature("ORD-ALI-1", "202701010001", 12800, validSig) {
		t.Fatalf("expected expired Alipay signature (+301s) to be rejected")
	}

	// 无时间戳 RSA 签名必须拒绝
	currentTime = baseTime
	legacySum := sha256.Sum256([]byte("ORD-ALI-1|202701010001|12800"))
	legacyRSABytes, err := rsa.SignPKCS1v15(rand.Reader, privKey, crypto.SHA256, legacySum[:])
	if err != nil {
		t.Fatalf("rsa.SignPKCS1v15 failed: %v", err)
	}
	if gwValid.VerifyWebhookSignature("ORD-ALI-1", "202701010001", 12800, base64.StdEncoding.EncodeToString(legacyRSABytes)) {
		t.Fatalf("expected Alipay to reject timestamp-less RSA signature")
	}

	// 不同私钥签发的 RSA 签名必须拒绝
	gwOther := NewAlipayPaymentGateway(AlipayGatewayConfig{
		AppID:      "2021000000000001",
		PrivateKey: otherPrivPEM,
		PublicKey:  pubPEM,
		Now:        func() time.Time { return currentTime },
	})
	otherSig := gwOther.SignWebhook("ORD-ALI-1", "202701010001", 12800)
	if gwValid.VerifyWebhookSignature("ORD-ALI-1", "202701010001", 12800, otherSig) {
		t.Fatalf("expected Alipay to reject RSA signature from mismatched private key")
	}
}
