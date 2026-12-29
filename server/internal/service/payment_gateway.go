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
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
)

// ==================== 可插拔真实支付网关适配层 ====================

type PaymentCheckoutSession struct {
	Provider        string `json:"provider"`
	ProviderTradeNo string `json:"providerTradeNo"`
	CheckoutURL     string `json:"checkoutUrl,omitempty"`
	Signature       string `json:"signature,omitempty"`
	Mode            string `json:"mode,omitempty"` // "live" | "sandbox"
}

type PaymentRefundResult struct {
	Provider        string `json:"provider"`
	GatewayRefundID string `json:"gatewayRefundId"`
	AmountCents     int    `json:"amountCents"`
	Status          string `json:"status"` // "succeeded" | "pending"
}

type PaymentOrderStatus struct {
	Provider        string `json:"provider"`
	OrderNo         string `json:"orderNo"`
	ProviderTradeNo string `json:"providerTradeNo,omitempty"`
	Status          string `json:"status"` // "pending" | "paid" | "refunded" | "cancelled"
	AmountCents     int    `json:"amountCents,omitempty"`
}

type PaymentGatewayMeta struct {
	Provider              string `json:"provider"`
	IsSandbox             bool   `json:"isSandbox"`
	OnlineCheckoutEnabled bool   `json:"onlineCheckoutEnabled"`
}

// PaymentGateway 抽象可插拔支付通道（支持 Stripe、Alipay 与沙盒 HMAC 签名网关）。
type PaymentGateway interface {
	ProviderName() string
	IsSandbox() bool
	IsConfigured() bool
	CreateCheckout(ctx context.Context, orderNo string, amountCents int, currency, subject string) (*PaymentCheckoutSession, error)
	VerifyWebhookSignature(orderNo, tradeNo string, amountCents int, signature string) bool
	SignWebhook(orderNo, tradeNo string, amountCents int) string
	RefundPayment(ctx context.Context, orderNo, tradeNo string, amountCents int, reason string) (*PaymentRefundResult, error)
	QueryOrderStatus(ctx context.Context, orderNo, tradeNo string) (*PaymentOrderStatus, error)
}

// NewPaymentGatewayFromConfig 根据环境配置注入真实支付网关或沙盒网关。
// 生产环境若未配置真实支付密钥且未显式允许沙盒，则返回 UnconfiguredProductionGateway，
// 拒绝自动成单并引导管理员通过「对公采购报价单」流程完成采购。
func NewPaymentGatewayFromConfig(cfg config.BillingConfig, jwtSecret string, isProd bool) PaymentGateway {
	provider := strings.ToLower(strings.TrimSpace(cfg.Provider))
	returnBase := strings.TrimRight(strings.TrimSpace(cfg.ReturnBaseURL), "/")

	switch provider {
	case "stripe":
		if strings.TrimSpace(cfg.StripeSecretKey) != "" && strings.TrimSpace(cfg.StripeWebhookSecret) != "" {
			return NewStripePaymentGateway(StripeGatewayConfig{
				SecretKey:     cfg.StripeSecretKey,
				WebhookSecret: cfg.StripeWebhookSecret,
				APIBaseURL:    cfg.StripeAPIBaseURL,
				ReturnBaseURL: returnBase,
			})
		}
		if isProd && !cfg.AllowSandboxGateway {
			return NewUnconfiguredProductionGateway()
		}
	case "alipay":
		if strings.TrimSpace(cfg.AlipayAppID) != "" && strings.TrimSpace(cfg.AlipayPrivateKey) != "" {
			return NewAlipayPaymentGateway(AlipayGatewayConfig{
				AppID:         cfg.AlipayAppID,
				PrivateKey:    cfg.AlipayPrivateKey,
				PublicKey:     cfg.AlipayPublicKey,
				GatewayURL:    cfg.AlipayGatewayURL,
				ReturnBaseURL: returnBase,
			})
		}
		if isProd && !cfg.AllowSandboxGateway {
			return NewUnconfiguredProductionGateway()
		}
	case "":
		// 未显式指定 provider 时，若配置了 Stripe 或 Alipay 真实密钥则优先启用
		if strings.TrimSpace(cfg.StripeSecretKey) != "" && strings.TrimSpace(cfg.StripeWebhookSecret) != "" {
			return NewStripePaymentGateway(StripeGatewayConfig{
				SecretKey:     cfg.StripeSecretKey,
				WebhookSecret: cfg.StripeWebhookSecret,
				APIBaseURL:    cfg.StripeAPIBaseURL,
				ReturnBaseURL: returnBase,
			})
		}
		if strings.TrimSpace(cfg.AlipayAppID) != "" && strings.TrimSpace(cfg.AlipayPrivateKey) != "" {
			return NewAlipayPaymentGateway(AlipayGatewayConfig{
				AppID:         cfg.AlipayAppID,
				PrivateKey:    cfg.AlipayPrivateKey,
				PublicKey:     cfg.AlipayPublicKey,
				GatewayURL:    cfg.AlipayGatewayURL,
				ReturnBaseURL: returnBase,
			})
		}
	}

	if isProd && !cfg.AllowSandboxGateway {
		return NewUnconfiguredProductionGateway()
	}

	secret := strings.TrimSpace(cfg.WebhookSecret)
	if secret == "" {
		secret = strings.TrimSpace(jwtSecret)
	}
	gw := NewMockSignedPaymentGateway(secret)
	if returnBase != "" {
		gw.returnBaseURL = returnBase
	}
	return gw
}

// ==================== 1. 开发/测试沙盒签名网关 ====================

type MockSignedPaymentGateway struct {
	provider      string
	secret        string
	returnBaseURL string
}

func NewMockSignedPaymentGateway(secret string) *MockSignedPaymentGateway {
	sec := strings.TrimSpace(secret)
	if sec == "" {
		sec = "trieduos-billing-webhook-dev-secret"
	}
	return &MockSignedPaymentGateway{
		provider:      "mock_gateway",
		secret:        sec,
		returnBaseURL: "",
	}
}

func (g *MockSignedPaymentGateway) ProviderName() string { return g.provider }
func (g *MockSignedPaymentGateway) IsSandbox() bool      { return true }
func (g *MockSignedPaymentGateway) IsConfigured() bool   { return true }

func (g *MockSignedPaymentGateway) SignWebhook(orderNo, tradeNo string, amountCents int) string {
	mac := hmac.New(sha256.New, []byte(g.secret))
	_, _ = fmt.Fprintf(mac, "%s|%s|%d", strings.TrimSpace(orderNo), strings.TrimSpace(tradeNo), amountCents)
	return hex.EncodeToString(mac.Sum(nil))
}

func (g *MockSignedPaymentGateway) VerifyWebhookSignature(orderNo, tradeNo string, amountCents int, signature string) bool {
	expected := g.SignWebhook(orderNo, tradeNo, amountCents)
	return hmac.Equal([]byte(expected), []byte(strings.TrimSpace(signature)))
}

func (g *MockSignedPaymentGateway) CreateCheckout(_ context.Context, orderNo string, amountCents int, _, _ string) (*PaymentCheckoutSession, error) {
	tradeNo := "trd_" + ai.RandomHex(6)
	base := g.returnBaseURL
	if base == "" {
		base = "/billing/sandbox-checkout"
	} else {
		base = base + "/billing/sandbox-checkout"
	}
	checkoutURL := fmt.Sprintf("%s?orderNo=%s&tradeNo=%s&amountCents=%d", base, url.QueryEscape(orderNo), url.QueryEscape(tradeNo), amountCents)
	return &PaymentCheckoutSession{
		Provider:        g.provider,
		ProviderTradeNo: tradeNo,
		CheckoutURL:     checkoutURL,
		Signature:       g.SignWebhook(orderNo, tradeNo, amountCents),
		Mode:            "sandbox",
	}, nil
}

func (g *MockSignedPaymentGateway) RefundPayment(_ context.Context, orderNo, _ string, amountCents int, _ string) (*PaymentRefundResult, error) {
	mac := hmac.New(sha256.New, []byte(g.secret))
	_, _ = fmt.Fprintf(mac, "refund|%s|%d", strings.TrimSpace(orderNo), amountCents)
	digest := hex.EncodeToString(mac.Sum(nil))
	return &PaymentRefundResult{
		Provider:        g.provider,
		GatewayRefundID: "rfnd_mock_" + digest[:12],
		AmountCents:     amountCents,
		Status:          "succeeded",
	}, nil
}

func (g *MockSignedPaymentGateway) QueryOrderStatus(_ context.Context, orderNo, tradeNo string) (*PaymentOrderStatus, error) {
	return &PaymentOrderStatus{
		Provider:        g.provider,
		OrderNo:         orderNo,
		ProviderTradeNo: tradeNo,
		Status:          "pending",
	}, nil
}

// ==================== 2. 生产未配置密钥保护网关（降级引导对公采购） ====================

type UnconfiguredProductionGateway struct{}

func NewUnconfiguredProductionGateway() *UnconfiguredProductionGateway {
	return &UnconfiguredProductionGateway{}
}

func (g *UnconfiguredProductionGateway) ProviderName() string { return "unconfigured" }
func (g *UnconfiguredProductionGateway) IsSandbox() bool      { return false }
func (g *UnconfiguredProductionGateway) IsConfigured() bool   { return false }

func (g *UnconfiguredProductionGateway) CreateCheckout(_ context.Context, _ string, _ int, _, _ string) (*PaymentCheckoutSession, error) {
	return nil, apierror.ServiceUnavailable(
		"ONLINE_PAYMENT_UNAVAILABLE",
		"生产环境尚未配置在线支付通道密钥，已拒绝自动成单；请使用「对公采购报价单」流程完成采购或联系平台运维配置 Stripe/支付宝密钥。",
	)
}

func (g *UnconfiguredProductionGateway) SignWebhook(_, _ string, _ int) string { return "" }
func (g *UnconfiguredProductionGateway) VerifyWebhookSignature(_, _ string, _ int, _ string) bool {
	return false
}

func (g *UnconfiguredProductionGateway) RefundPayment(_ context.Context, _, _ string, _ int, _ string) (*PaymentRefundResult, error) {
	return nil, apierror.ServiceUnavailable("ONLINE_PAYMENT_UNAVAILABLE", "在线支付通道未配置，无法调用网关退款接口")
}

func (g *UnconfiguredProductionGateway) QueryOrderStatus(_ context.Context, _, _ string) (*PaymentOrderStatus, error) {
	return nil, apierror.ServiceUnavailable("ONLINE_PAYMENT_UNAVAILABLE", "在线支付通道未配置，无法查询订单状态")
}

// ==================== 3. Stripe 托管收银台适配器 ====================

type StripeGatewayConfig struct {
	SecretKey     string
	WebhookSecret string
	APIBaseURL    string
	ReturnBaseURL string
	HTTPClient    *http.Client
}

type StripePaymentGateway struct {
	secretKey     string
	webhookSecret string
	apiBaseURL    string
	returnBaseURL string
	httpClient    *http.Client
}

func NewStripePaymentGateway(cfg StripeGatewayConfig) *StripePaymentGateway {
	baseURL := strings.TrimRight(strings.TrimSpace(cfg.APIBaseURL), "/")
	if baseURL == "" {
		baseURL = "https://api.stripe.com"
	}
	returnBase := strings.TrimRight(strings.TrimSpace(cfg.ReturnBaseURL), "/")
	if returnBase == "" {
		returnBase = "https://eduos.297782.xyz"
	}
	client := cfg.HTTPClient
	if client == nil {
		client = &http.Client{Timeout: 12 * time.Second}
	}
	return &StripePaymentGateway{
		secretKey:     strings.TrimSpace(cfg.SecretKey),
		webhookSecret: strings.TrimSpace(cfg.WebhookSecret),
		apiBaseURL:    baseURL,
		returnBaseURL: returnBase,
		httpClient:    client,
	}
}

func (g *StripePaymentGateway) ProviderName() string { return "stripe" }
func (g *StripePaymentGateway) IsSandbox() bool      { return false }
func (g *StripePaymentGateway) IsConfigured() bool {
	return g.secretKey != "" && g.webhookSecret != ""
}

func (g *StripePaymentGateway) SignWebhook(orderNo, tradeNo string, amountCents int) string {
	mac := hmac.New(sha256.New, []byte(g.webhookSecret))
	_, _ = fmt.Fprintf(mac, "%s|%s|%d", strings.TrimSpace(orderNo), strings.TrimSpace(tradeNo), amountCents)
	return hex.EncodeToString(mac.Sum(nil))
}

func (g *StripePaymentGateway) VerifyWebhookSignature(orderNo, tradeNo string, amountCents int, signature string) bool {
	if g.webhookSecret == "" {
		return false
	}
	sig := strings.TrimSpace(signature)
	if sig == "" {
		return false
	}
	// 支持 Stripe-Signature 头格式 (t=...,v1=...) 或标准 HMAC-SHA256 签名
	if strings.Contains(sig, "v1=") {
		parts := strings.Split(sig, ",")
		var ts, v1 string
		for _, p := range parts {
			kv := strings.SplitN(strings.TrimSpace(p), "=", 2)
			if len(kv) != 2 {
				continue
			}
			switch kv[0] {
			case "t":
				ts = kv[1]
			case "v1":
				v1 = kv[1]
			}
		}
		if ts != "" && v1 != "" {
			mac := hmac.New(sha256.New, []byte(g.webhookSecret))
			_, _ = fmt.Fprintf(mac, "%s.%s|%s|%d", ts, strings.TrimSpace(orderNo), strings.TrimSpace(tradeNo), amountCents)
			expected := hex.EncodeToString(mac.Sum(nil))
			if hmac.Equal([]byte(expected), []byte(v1)) {
				return true
			}
		}
	}
	expected := g.SignWebhook(orderNo, tradeNo, amountCents)
	return hmac.Equal([]byte(expected), []byte(sig))
}

func (g *StripePaymentGateway) CreateCheckout(ctx context.Context, orderNo string, amountCents int, currency, subject string) (*PaymentCheckoutSession, error) {
	if !g.IsConfigured() {
		return nil, apierror.ServiceUnavailable("ONLINE_PAYMENT_UNAVAILABLE", "Stripe 支付密钥未配置")
	}
	cur := strings.ToLower(strings.TrimSpace(currency))
	if cur == "" {
		cur = "cny"
	}
	form := url.Values{}
	form.Set("mode", "payment")
	form.Set("client_reference_id", orderNo)
	form.Set("success_url", fmt.Sprintf("%s?billing_checkout=success&order_no=%s", g.returnBaseURL, url.QueryEscape(orderNo)))
	form.Set("cancel_url", fmt.Sprintf("%s?billing_checkout=cancelled&order_no=%s", g.returnBaseURL, url.QueryEscape(orderNo)))
	form.Set("line_items[0][quantity]", "1")
	form.Set("line_items[0][price_data][currency]", cur)
	form.Set("line_items[0][price_data][unit_amount]", strconv.Itoa(amountCents))
	form.Set("line_items[0][price_data][product_data][name]", strings.TrimSpace(subject))
	form.Set("metadata[order_no]", orderNo)

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, g.apiBaseURL+"/v1/checkout/sessions", strings.NewReader(form.Encode()))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+g.secretKey)
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Idempotency-Key", "checkout_"+orderNo)

	resp, err := g.httpClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("stripe checkout request failed: %w", err)
	}
	defer resp.Body.Close()

	body, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("stripe checkout returned status %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}

	var parsed struct {
		ID  string `json:"id"`
		URL string `json:"url"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil || strings.TrimSpace(parsed.ID) == "" || strings.TrimSpace(parsed.URL) == "" {
		return nil, fmt.Errorf("stripe checkout response missing id or url")
	}

	return &PaymentCheckoutSession{
		Provider:        g.ProviderName(),
		ProviderTradeNo: parsed.ID,
		CheckoutURL:     parsed.URL,
		Mode:            "live",
	}, nil
}

func (g *StripePaymentGateway) RefundPayment(ctx context.Context, orderNo, tradeNo string, amountCents int, reason string) (*PaymentRefundResult, error) {
	if !g.IsConfigured() {
		return nil, apierror.ServiceUnavailable("ONLINE_PAYMENT_UNAVAILABLE", "Stripe 支付密钥未配置")
	}
	form := url.Values{}
	if strings.HasPrefix(tradeNo, "pi_") {
		form.Set("payment_intent", tradeNo)
	} else {
		form.Set("charge", tradeNo)
	}
	if amountCents > 0 {
		form.Set("amount", strconv.Itoa(amountCents))
	}
	form.Set("reason", "requested_by_customer")
	form.Set("metadata[order_no]", orderNo)
	if strings.TrimSpace(reason) != "" {
		form.Set("metadata[refund_reason]", strings.TrimSpace(reason))
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, g.apiBaseURL+"/v1/refunds", strings.NewReader(form.Encode()))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+g.secretKey)
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Idempotency-Key", "refund_"+orderNo)

	resp, err := g.httpClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("stripe refund request failed: %w", err)
	}
	defer resp.Body.Close()

	body, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("stripe refund returned status %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}

	var parsed struct {
		ID     string `json:"id"`
		Status string `json:"status"`
		Amount int    `json:"amount"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil || strings.TrimSpace(parsed.ID) == "" {
		return nil, fmt.Errorf("stripe refund response missing id")
	}
	status := parsed.Status
	if status == "" {
		status = "succeeded"
	}
	amt := parsed.Amount
	if amt <= 0 {
		amt = amountCents
	}
	return &PaymentRefundResult{
		Provider:        g.ProviderName(),
		GatewayRefundID: parsed.ID,
		AmountCents:     amt,
		Status:          status,
	}, nil
}

func (g *StripePaymentGateway) QueryOrderStatus(ctx context.Context, orderNo, tradeNo string) (*PaymentOrderStatus, error) {
	if !g.IsConfigured() {
		return nil, apierror.ServiceUnavailable("ONLINE_PAYMENT_UNAVAILABLE", "Stripe 支付密钥未配置")
	}
	if strings.TrimSpace(tradeNo) == "" {
		return &PaymentOrderStatus{Provider: g.ProviderName(), OrderNo: orderNo, Status: "pending"}, nil
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, g.apiBaseURL+"/v1/checkout/sessions/"+url.PathEscape(tradeNo), nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+g.secretKey)

	resp, err := g.httpClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("stripe query session failed: %w", err)
	}
	defer resp.Body.Close()

	body, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("stripe query session returned status %d", resp.StatusCode)
	}
	var parsed struct {
		ID            string `json:"id"`
		PaymentStatus string `json:"payment_status"`
		Status        string `json:"status"`
		AmountTotal   int    `json:"amount_total"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil {
		return nil, err
	}
	st := "pending"
	if parsed.PaymentStatus == "paid" {
		st = "paid"
	} else if parsed.Status == "expired" {
		st = "cancelled"
	}
	return &PaymentOrderStatus{
		Provider:        g.ProviderName(),
		OrderNo:         orderNo,
		ProviderTradeNo: parsed.ID,
		Status:          st,
		AmountCents:     parsed.AmountTotal,
	}, nil
}

// ==================== 4. Alipay（支付宝）托管收银台适配器 ====================

type AlipayGatewayConfig struct {
	AppID         string
	PrivateKey    string
	PublicKey     string
	GatewayURL    string
	ReturnBaseURL string
	HTTPClient    *http.Client
}

type AlipayPaymentGateway struct {
	appID         string
	privateKey    string
	publicKey     string
	gatewayURL    string
	returnBaseURL string
	httpClient    *http.Client
}

func NewAlipayPaymentGateway(cfg AlipayGatewayConfig) *AlipayPaymentGateway {
	gwURL := strings.TrimSpace(cfg.GatewayURL)
	if gwURL == "" {
		gwURL = "https://openapi.alipay.com/gateway.do"
	}
	returnBase := strings.TrimRight(strings.TrimSpace(cfg.ReturnBaseURL), "/")
	if returnBase == "" {
		returnBase = "https://eduos.297782.xyz"
	}
	client := cfg.HTTPClient
	if client == nil {
		client = &http.Client{Timeout: 12 * time.Second}
	}
	pub := strings.TrimSpace(cfg.PublicKey)
	if pub == "" {
		pub = strings.TrimSpace(cfg.PrivateKey)
	}
	return &AlipayPaymentGateway{
		appID:         strings.TrimSpace(cfg.AppID),
		privateKey:    strings.TrimSpace(cfg.PrivateKey),
		publicKey:     pub,
		gatewayURL:    gwURL,
		returnBaseURL: returnBase,
		httpClient:    client,
	}
}

func (g *AlipayPaymentGateway) ProviderName() string { return "alipay" }
func (g *AlipayPaymentGateway) IsSandbox() bool      { return false }
func (g *AlipayPaymentGateway) IsConfigured() bool {
	return g.appID != "" && g.privateKey != ""
}

func (g *AlipayPaymentGateway) signContent(content string) string {
	// 若配置了标准 RSA PEM 私钥则使用 RSA-SHA256，否则使用 HMAC-SHA256 兼容签名
	if block, _ := pem.Decode([]byte(g.privateKey)); block != nil {
		var rsaKey *rsa.PrivateKey
		if k, err := x509.ParsePKCS1PrivateKey(block.Bytes); err == nil {
			rsaKey = k
		} else if kAny, err := x509.ParsePKCS8PrivateKey(block.Bytes); err == nil {
			if k2, ok := kAny.(*rsa.PrivateKey); ok {
				rsaKey = k2
			}
		}
		if rsaKey != nil {
			sum := sha256.Sum256([]byte(content))
			if sig, err := rsa.SignPKCS1v15(rand.Reader, rsaKey, crypto.SHA256, sum[:]); err == nil {
				return base64.StdEncoding.EncodeToString(sig)
			}
		}
	}
	mac := hmac.New(sha256.New, []byte(g.privateKey))
	_, _ = mac.Write([]byte(content))
	return hex.EncodeToString(mac.Sum(nil))
}

func (g *AlipayPaymentGateway) SignWebhook(orderNo, tradeNo string, amountCents int) string {
	payload := fmt.Sprintf("%s|%s|%d", strings.TrimSpace(orderNo), strings.TrimSpace(tradeNo), amountCents)
	if block, _ := pem.Decode([]byte(g.publicKey)); block != nil {
		return g.signContent(payload)
	}
	mac := hmac.New(sha256.New, []byte(g.publicKey))
	_, _ = mac.Write([]byte(payload))
	return hex.EncodeToString(mac.Sum(nil))
}

func (g *AlipayPaymentGateway) VerifyWebhookSignature(orderNo, tradeNo string, amountCents int, signature string) bool {
	if g.publicKey == "" || strings.TrimSpace(signature) == "" {
		return false
	}
	payload := fmt.Sprintf("%s|%s|%d", strings.TrimSpace(orderNo), strings.TrimSpace(tradeNo), amountCents)
	if block, _ := pem.Decode([]byte(g.publicKey)); block != nil {
		if pubAny, err := x509.ParsePKIXPublicKey(block.Bytes); err == nil {
			if rsaPub, ok := pubAny.(*rsa.PublicKey); ok {
				sigBytes, decErr := base64.StdEncoding.DecodeString(strings.TrimSpace(signature))
				if decErr == nil {
					sum := sha256.Sum256([]byte(payload))
					return rsa.VerifyPKCS1v15(rsaPub, crypto.SHA256, sum[:], sigBytes) == nil
				}
			}
		}
	}
	expected := g.SignWebhook(orderNo, tradeNo, amountCents)
	return hmac.Equal([]byte(expected), []byte(strings.TrimSpace(signature)))
}

func buildSortedAlipaySignString(params url.Values) string {
	keys := make([]string, 0, len(params))
	for k := range params {
		if k == "sign" || strings.TrimSpace(params.Get(k)) == "" {
			continue
		}
		keys = append(keys, k)
	}
	sort.Strings(keys)
	parts := make([]string, 0, len(keys))
	for _, k := range keys {
		parts = append(parts, k+"="+params.Get(k))
	}
	return strings.Join(parts, "&")
}

func (g *AlipayPaymentGateway) CreateCheckout(_ context.Context, orderNo string, amountCents int, _, subject string) (*PaymentCheckoutSession, error) {
	if !g.IsConfigured() {
		return nil, apierror.ServiceUnavailable("ONLINE_PAYMENT_UNAVAILABLE", "支付宝商户密钥未配置")
	}
	bizContentBytes, _ := json.Marshal(map[string]any{
		"out_trade_no": orderNo,
		"product_code": "FAST_INSTANT_TRADE_PAY",
		"total_amount": fmt.Sprintf("%.2f", float64(amountCents)/100.0),
		"subject":      strings.TrimSpace(subject),
	})

	params := url.Values{}
	params.Set("app_id", g.appID)
	params.Set("method", "alipay.trade.page.pay")
	params.Set("format", "JSON")
	params.Set("charset", "utf-8")
	params.Set("sign_type", "RSA2")
	params.Set("timestamp", time.Now().UTC().Format("2006-01-02 15:04:05"))
	params.Set("version", "1.0")
	params.Set("return_url", fmt.Sprintf("%s?billing_checkout=success&order_no=%s", g.returnBaseURL, url.QueryEscape(orderNo)))
	params.Set("notify_url", fmt.Sprintf("%s/api/billing/webhook/alipay", g.returnBaseURL))
	params.Set("biz_content", string(bizContentBytes))
	params.Set("sign", g.signContent(buildSortedAlipaySignString(params)))

	tradeNo := "ali_" + ai.RandomHex(6)
	checkoutURL := g.gatewayURL + "?" + params.Encode()
	return &PaymentCheckoutSession{
		Provider:        g.ProviderName(),
		ProviderTradeNo: tradeNo,
		CheckoutURL:     checkoutURL,
		Mode:            "live",
	}, nil
}

func (g *AlipayPaymentGateway) RefundPayment(ctx context.Context, orderNo, tradeNo string, amountCents int, reason string) (*PaymentRefundResult, error) {
	if !g.IsConfigured() {
		return nil, apierror.ServiceUnavailable("ONLINE_PAYMENT_UNAVAILABLE", "支付宝商户密钥未配置")
	}
	outRequestNo := "RFND-" + orderNo
	bizContentBytes, _ := json.Marshal(map[string]any{
		"out_trade_no":   orderNo,
		"trade_no":       tradeNo,
		"refund_amount":  fmt.Sprintf("%.2f", float64(amountCents)/100.0),
		"refund_reason":  strings.TrimSpace(reason),
		"out_request_no": outRequestNo,
	})
	params := url.Values{}
	params.Set("app_id", g.appID)
	params.Set("method", "alipay.trade.refund")
	params.Set("format", "JSON")
	params.Set("charset", "utf-8")
	params.Set("sign_type", "RSA2")
	params.Set("timestamp", time.Now().UTC().Format("2006-01-02 15:04:05"))
	params.Set("version", "1.0")
	params.Set("biz_content", string(bizContentBytes))
	params.Set("sign", g.signContent(buildSortedAlipaySignString(params)))

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, g.gatewayURL, strings.NewReader(params.Encode()))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")

	resp, err := g.httpClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("alipay refund request failed: %w", err)
	}
	defer resp.Body.Close()

	body, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("alipay refund returned status %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}
	var parsed struct {
		Response struct {
			Code    string `json:"code"`
			Msg     string `json:"msg"`
			TradeNo string `json:"trade_no"`
		} `json:"alipay_trade_refund_response"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil {
		return nil, fmt.Errorf("alipay refund invalid response")
	}
	if parsed.Response.Code != "" && parsed.Response.Code != "10000" {
		return nil, fmt.Errorf("alipay refund rejected: %s (%s)", parsed.Response.Msg, parsed.Response.Code)
	}
	return &PaymentRefundResult{
		Provider:        g.ProviderName(),
		GatewayRefundID: outRequestNo,
		AmountCents:     amountCents,
		Status:          "succeeded",
	}, nil
}

func (g *AlipayPaymentGateway) QueryOrderStatus(ctx context.Context, orderNo, tradeNo string) (*PaymentOrderStatus, error) {
	if !g.IsConfigured() {
		return nil, apierror.ServiceUnavailable("ONLINE_PAYMENT_UNAVAILABLE", "支付宝商户密钥未配置")
	}
	bizContentBytes, _ := json.Marshal(map[string]any{
		"out_trade_no": orderNo,
		"trade_no":     tradeNo,
	})
	params := url.Values{}
	params.Set("app_id", g.appID)
	params.Set("method", "alipay.trade.query")
	params.Set("format", "JSON")
	params.Set("charset", "utf-8")
	params.Set("sign_type", "RSA2")
	params.Set("timestamp", time.Now().UTC().Format("2006-01-02 15:04:05"))
	params.Set("version", "1.0")
	params.Set("biz_content", string(bizContentBytes))
	params.Set("sign", g.signContent(buildSortedAlipaySignString(params)))

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, g.gatewayURL, strings.NewReader(params.Encode()))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")

	resp, err := g.httpClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("alipay query failed: %w", err)
	}
	defer resp.Body.Close()

	body, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("alipay query returned status %d", resp.StatusCode)
	}
	var parsed struct {
		Response struct {
			Code        string `json:"code"`
			TradeNo     string `json:"trade_no"`
			TradeStatus string `json:"trade_status"`
		} `json:"alipay_trade_query_response"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil {
		return nil, err
	}
	st := "pending"
	switch parsed.Response.TradeStatus {
	case "TRADE_SUCCESS", "TRADE_FINISHED":
		st = "paid"
	case "TRADE_CLOSED":
		st = "cancelled"
	}
	return &PaymentOrderStatus{
		Provider:        g.ProviderName(),
		OrderNo:         orderNo,
		ProviderTradeNo: parsed.Response.TradeNo,
		Status:          st,
	}, nil
}
