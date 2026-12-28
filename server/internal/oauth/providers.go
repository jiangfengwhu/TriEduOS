package oauth

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
)

const (
	defaultHTTPTimeout    = 10 * time.Second
	maxOAuthResponseBytes = 1 << 20 // 1 MiB
)

var (
	ErrProviderDisabled = errors.New("oauth provider is not configured")
	ErrNonceMismatch    = errors.New("oidc id_token nonce mismatch")
	ErrExchangeFailed   = errors.New("oauth token exchange failed")
	ErrUserInfoFailed   = errors.New("oauth userinfo fetch failed")
	ErrSubjectMissing   = errors.New("oauth provider response missing subject")
)

// Registry manages configured OIDC/OAuth2 providers in deterministic display order.
type Registry struct {
	callbackBaseURL string
	order           []string
	providers       map[string]Provider
}

// NewRegistry builds a provider registry from runtime OAuthConfig.
func NewRegistry(cfg config.OAuthConfig, httpClient *http.Client) *Registry {
	if httpClient == nil {
		httpClient = &http.Client{Timeout: defaultHTTPTimeout}
	}
	reg := &Registry{
		callbackBaseURL: strings.TrimRight(strings.TrimSpace(cfg.CallbackBaseURL), "/"),
		providers:       make(map[string]Provider),
	}

	if cfg.Google.IsConfigured() {
		reg.Register(newGoogleProvider(cfg.Google, httpClient))
	}
	if cfg.Microsoft.IsConfigured() {
		reg.Register(newMicrosoftProvider(cfg.Microsoft, httpClient))
	}
	if cfg.WeChat.IsConfigured() {
		reg.Register(newWeChatProvider(cfg.WeChat, httpClient))
	}
	if cfg.DingTalk.IsConfigured() {
		reg.Register(newDingTalkProvider(cfg.DingTalk, httpClient))
	}

	return reg
}

// Register adds or replaces a provider in the registry.
func (r *Registry) Register(p Provider) {
	if r == nil || p == nil {
		return
	}
	id := strings.ToLower(strings.TrimSpace(p.ID()))
	if id == "" {
		return
	}
	if _, exists := r.providers[id]; !exists {
		r.order = append(r.order, id)
	}
	r.providers[id] = p
}

// CallbackBaseURL returns the normalized base URL used to construct default redirect URIs.
func (r *Registry) CallbackBaseURL() string {
	if r == nil {
		return ""
	}
	return r.callbackBaseURL
}

// ListEnabled returns public metadata for all configured providers in deterministic order.
func (r *Registry) ListEnabled() []PublicProviderInfo {
	if r == nil || len(r.order) == 0 {
		return []PublicProviderInfo{}
	}
	out := make([]PublicProviderInfo, 0, len(r.order))
	for _, id := range r.order {
		if p, ok := r.providers[id]; ok {
			out = append(out, p.Info())
		}
	}
	return out
}

// Get returns a configured provider by ID.
func (r *Registry) Get(providerID string) (Provider, bool) {
	if r == nil {
		return nil, false
	}
	p, ok := r.providers[strings.ToLower(strings.TrimSpace(providerID))]
	return p, ok
}

// --- OIDC + PKCE Provider (Google & Microsoft) ---

type oidcProvider struct {
	id          string
	name        string
	displayName string
	clientID    string
	secret      string
	redirectURL string
	authURL     string
	tokenURL    string
	userInfoURL string
	scopes      string
	httpClient  *http.Client
}

func newGoogleProvider(cfg config.OAuthProviderConfig, client *http.Client) Provider {
	return &oidcProvider{
		id:          ProviderGoogle,
		name:        "Google",
		displayName: "Google 账号",
		clientID:    strings.TrimSpace(cfg.ClientID),
		secret:      strings.TrimSpace(cfg.ClientSecret),
		redirectURL: strings.TrimSpace(cfg.RedirectURL),
		authURL:     fallbackStr(cfg.AuthURL, "https://accounts.google.com/o/oauth2/v2/auth"),
		tokenURL:    fallbackStr(cfg.TokenURL, "https://oauth2.googleapis.com/token"),
		userInfoURL: fallbackStr(cfg.UserInfoURL, "https://openidconnect.googleapis.com/v1/userinfo"),
		scopes:      "openid email profile",
		httpClient:  client,
	}
}

func newMicrosoftProvider(cfg config.OAuthProviderConfig, client *http.Client) Provider {
	tenant := fallbackStr(cfg.Tenant, "common")
	return &oidcProvider{
		id:          ProviderMicrosoft,
		name:        "Microsoft",
		displayName: "Microsoft 账号",
		clientID:    strings.TrimSpace(cfg.ClientID),
		secret:      strings.TrimSpace(cfg.ClientSecret),
		redirectURL: strings.TrimSpace(cfg.RedirectURL),
		authURL:     fallbackStr(cfg.AuthURL, fmt.Sprintf("https://login.microsoftonline.com/%s/oauth2/v2.0/authorize", url.PathEscape(tenant))),
		tokenURL:    fallbackStr(cfg.TokenURL, fmt.Sprintf("https://login.microsoftonline.com/%s/oauth2/v2.0/token", url.PathEscape(tenant))),
		userInfoURL: fallbackStr(cfg.UserInfoURL, "https://graph.microsoft.com/oidc/userinfo"),
		scopes:      "openid email profile",
		httpClient:  client,
	}
}

func (p *oidcProvider) ID() string { return p.id }

func (p *oidcProvider) Info() PublicProviderInfo {
	return PublicProviderInfo{
		ID:          p.id,
		Name:        p.name,
		DisplayName: p.displayName,
		Protocol:    ProtocolOIDC,
		Enabled:     true,
	}
}

func (p *oidcProvider) RedirectURL(callbackBaseURL string) string {
	if p.redirectURL != "" {
		return p.redirectURL
	}
	base := strings.TrimRight(strings.TrimSpace(callbackBaseURL), "/")
	return fmt.Sprintf("%s/api/auth/oauth/%s/callback", base, p.id)
}

func (p *oidcProvider) BuildAuthURL(state, nonce, codeChallenge, redirectURL string) string {
	q := url.Values{}
	q.Set("client_id", p.clientID)
	q.Set("redirect_uri", redirectURL)
	q.Set("response_type", "code")
	q.Set("scope", p.scopes)
	q.Set("state", state)
	if nonce != "" {
		q.Set("nonce", nonce)
	}
	if codeChallenge != "" {
		q.Set("code_challenge", codeChallenge)
		q.Set("code_challenge_method", "S256")
	}
	return appendQuery(p.authURL, q)
}

func (p *oidcProvider) ExchangeAndFetchIdentity(
	ctx context.Context,
	code, codeVerifier, expectedNonce, redirectURL string,
) (*ExternalIdentity, error) {
	form := url.Values{}
	form.Set("grant_type", "authorization_code")
	form.Set("client_id", p.clientID)
	form.Set("client_secret", p.secret)
	form.Set("code", code)
	form.Set("redirect_uri", redirectURL)
	if codeVerifier != "" {
		form.Set("code_verifier", codeVerifier)
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, p.tokenURL, strings.NewReader(form.Encode()))
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrExchangeFailed, err)
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Accept", "application/json")

	var tokenResp struct {
		AccessToken string `json:"access_token"`
		IDToken     string `json:"id_token"`
		Error       string `json:"error"`
	}
	if err := doJSONRequest(p.httpClient, req, &tokenResp); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrExchangeFailed, err)
	}
	if tokenResp.Error != "" || (tokenResp.AccessToken == "" && tokenResp.IDToken == "") {
		return nil, ErrExchangeFailed
	}

	var idClaims struct {
		Sub           string `json:"sub"`
		Email         string `json:"email"`
		EmailVerified any    `json:"email_verified"`
		XmsEdov       any    `json:"xms_edov"`
		Name          string `json:"name"`
		Nonce         string `json:"nonce"`
	}
	if tokenResp.IDToken != "" {
		if err := decodeJWTPayload(tokenResp.IDToken, &idClaims); err != nil {
			return nil, fmt.Errorf("%w: invalid id_token payload", ErrExchangeFailed)
		}
		if expectedNonce != "" && idClaims.Nonce != expectedNonce {
			return nil, ErrNonceMismatch
		}
	}

	ident := &ExternalIdentity{
		Provider:      p.id,
		Subject:       strings.TrimSpace(idClaims.Sub),
		Email:         strings.ToLower(strings.TrimSpace(idClaims.Email)),
		EmailVerified: parseVerifiedFlag(idClaims.EmailVerified) || parseVerifiedFlag(idClaims.XmsEdov),
		DisplayName:   strings.TrimSpace(idClaims.Name),
	}

	if tokenResp.AccessToken != "" && p.userInfoURL != "" {
		uiReq, err := http.NewRequestWithContext(ctx, http.MethodGet, p.userInfoURL, nil)
		if err != nil {
			return nil, fmt.Errorf("%w: %v", ErrUserInfoFailed, err)
		}
		uiReq.Header.Set("Authorization", "Bearer "+tokenResp.AccessToken)
		uiReq.Header.Set("Accept", "application/json")

		var uiResp struct {
			Sub           string `json:"sub"`
			Email         string `json:"email"`
			EmailVerified any    `json:"email_verified"`
			Name          string `json:"name"`
		}
		if err := doJSONRequest(p.httpClient, uiReq, &uiResp); err == nil {
			if ident.Subject == "" && strings.TrimSpace(uiResp.Sub) != "" {
				ident.Subject = strings.TrimSpace(uiResp.Sub)
			}
			if ident.Email == "" && strings.TrimSpace(uiResp.Email) != "" {
				ident.Email = strings.ToLower(strings.TrimSpace(uiResp.Email))
			}
			if parseVerifiedFlag(uiResp.EmailVerified) {
				ident.EmailVerified = true
			}
			if ident.DisplayName == "" && strings.TrimSpace(uiResp.Name) != "" {
				ident.DisplayName = strings.TrimSpace(uiResp.Name)
			}
		} else if ident.Subject == "" {
			return nil, fmt.Errorf("%w: %v", ErrUserInfoFailed, err)
		}
	}

	if ident.Subject == "" {
		return nil, ErrSubjectMissing
	}
	return ident, nil
}

// --- WeChat Open Platform OAuth2 Provider ---

type weChatProvider struct {
	clientID    string
	secret      string
	redirectURL string
	authURL     string
	tokenURL    string
	userInfoURL string
	httpClient  *http.Client
}

func newWeChatProvider(cfg config.OAuthProviderConfig, client *http.Client) Provider {
	return &weChatProvider{
		clientID:    strings.TrimSpace(cfg.ClientID),
		secret:      strings.TrimSpace(cfg.ClientSecret),
		redirectURL: strings.TrimSpace(cfg.RedirectURL),
		authURL:     fallbackStr(cfg.AuthURL, "https://open.weixin.qq.com/connect/qrconnect"),
		tokenURL:    fallbackStr(cfg.TokenURL, "https://api.weixin.qq.com/sns/oauth2/access_token"),
		userInfoURL: fallbackStr(cfg.UserInfoURL, "https://api.weixin.qq.com/sns/userinfo"),
		httpClient:  client,
	}
}

func (p *weChatProvider) ID() string { return ProviderWeChat }

func (p *weChatProvider) Info() PublicProviderInfo {
	return PublicProviderInfo{
		ID:          ProviderWeChat,
		Name:        "WeChat",
		DisplayName: "微信登录",
		Protocol:    ProtocolOAuth2,
		Enabled:     true,
	}
}

func (p *weChatProvider) RedirectURL(callbackBaseURL string) string {
	if p.redirectURL != "" {
		return p.redirectURL
	}
	base := strings.TrimRight(strings.TrimSpace(callbackBaseURL), "/")
	return fmt.Sprintf("%s/api/auth/oauth/%s/callback", base, ProviderWeChat)
}

func (p *weChatProvider) BuildAuthURL(state, _, _, redirectURL string) string {
	q := url.Values{}
	q.Set("appid", p.clientID)
	q.Set("redirect_uri", redirectURL)
	q.Set("response_type", "code")
	q.Set("scope", "snsapi_login")
	q.Set("state", state)
	return appendQuery(p.authURL, q) + "#wechat_redirect"
}

func (p *weChatProvider) ExchangeAndFetchIdentity(
	ctx context.Context,
	code, _, _, _ string,
) (*ExternalIdentity, error) {
	q := url.Values{}
	q.Set("appid", p.clientID)
	q.Set("secret", p.secret)
	q.Set("code", code)
	q.Set("grant_type", "authorization_code")

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, appendQuery(p.tokenURL, q), nil)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrExchangeFailed, err)
	}
	var tokenResp struct {
		AccessToken string `json:"access_token"`
		OpenID      string `json:"openid"`
		UnionID     string `json:"unionid"`
		ErrCode     int    `json:"errcode"`
		ErrMsg      string `json:"errmsg"`
	}
	if err := doJSONRequest(p.httpClient, req, &tokenResp); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrExchangeFailed, err)
	}
	if tokenResp.ErrCode != 0 || tokenResp.AccessToken == "" {
		return nil, ErrExchangeFailed
	}

	subject := fallbackStr(tokenResp.UnionID, tokenResp.OpenID)
	displayName := ""
	if tokenResp.OpenID != "" && p.userInfoURL != "" {
		uq := url.Values{}
		uq.Set("access_token", tokenResp.AccessToken)
		uq.Set("openid", tokenResp.OpenID)
		uq.Set("lang", "zh_CN")
		uiReq, err := http.NewRequestWithContext(ctx, http.MethodGet, appendQuery(p.userInfoURL, uq), nil)
		if err == nil {
			var uiResp struct {
				OpenID   string `json:"openid"`
				UnionID  string `json:"unionid"`
				Nickname string `json:"nickname"`
				ErrCode  int    `json:"errcode"`
			}
			if err := doJSONRequest(p.httpClient, uiReq, &uiResp); err == nil && uiResp.ErrCode == 0 {
				if uiResp.UnionID != "" {
					subject = strings.TrimSpace(uiResp.UnionID)
				}
				displayName = strings.TrimSpace(uiResp.Nickname)
			}
		}
	}

	if subject == "" {
		return nil, ErrSubjectMissing
	}
	return &ExternalIdentity{
		Provider:      ProviderWeChat,
		Subject:       subject,
		Email:         "",
		EmailVerified: false, // WeChat does not assert verified email
		DisplayName:   displayName,
	}, nil
}

// --- DingTalk OAuth2 Provider ---

type dingTalkProvider struct {
	clientID    string
	secret      string
	redirectURL string
	authURL     string
	tokenURL    string
	userInfoURL string
	httpClient  *http.Client
}

func newDingTalkProvider(cfg config.OAuthProviderConfig, client *http.Client) Provider {
	return &dingTalkProvider{
		clientID:    strings.TrimSpace(cfg.ClientID),
		secret:      strings.TrimSpace(cfg.ClientSecret),
		redirectURL: strings.TrimSpace(cfg.RedirectURL),
		authURL:     fallbackStr(cfg.AuthURL, "https://login.dingtalk.com/oauth2/auth"),
		tokenURL:    fallbackStr(cfg.TokenURL, "https://api.dingtalk.com/v1.0/oauth2/userAccessToken"),
		userInfoURL: fallbackStr(cfg.UserInfoURL, "https://api.dingtalk.com/v1.0/contact/users/me"),
		httpClient:  client,
	}
}

func (p *dingTalkProvider) ID() string { return ProviderDingTalk }

func (p *dingTalkProvider) Info() PublicProviderInfo {
	return PublicProviderInfo{
		ID:          ProviderDingTalk,
		Name:        "DingTalk",
		DisplayName: "钉钉登录",
		Protocol:    ProtocolOAuth2,
		Enabled:     true,
	}
}

func (p *dingTalkProvider) RedirectURL(callbackBaseURL string) string {
	if p.redirectURL != "" {
		return p.redirectURL
	}
	base := strings.TrimRight(strings.TrimSpace(callbackBaseURL), "/")
	return fmt.Sprintf("%s/api/auth/oauth/%s/callback", base, ProviderDingTalk)
}

func (p *dingTalkProvider) BuildAuthURL(state, _, _, redirectURL string) string {
	q := url.Values{}
	q.Set("client_id", p.clientID)
	q.Set("redirect_uri", redirectURL)
	q.Set("response_type", "code")
	q.Set("scope", "openid")
	q.Set("prompt", "consent")
	q.Set("state", state)
	return appendQuery(p.authURL, q)
}

func (p *dingTalkProvider) ExchangeAndFetchIdentity(
	ctx context.Context,
	code, _, _, _ string,
) (*ExternalIdentity, error) {
	payload, err := json.Marshal(map[string]string{
		"clientId":     p.clientID,
		"clientSecret": p.secret,
		"code":         code,
		"grantType":    "authorization_code",
	})
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrExchangeFailed, err)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, p.tokenURL, bytes.NewReader(payload))
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrExchangeFailed, err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")

	var tokenResp struct {
		AccessToken string `json:"accessToken"`
	}
	if err := doJSONRequest(p.httpClient, req, &tokenResp); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrExchangeFailed, err)
	}
	if strings.TrimSpace(tokenResp.AccessToken) == "" {
		return nil, ErrExchangeFailed
	}

	uiReq, err := http.NewRequestWithContext(ctx, http.MethodGet, p.userInfoURL, nil)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrUserInfoFailed, err)
	}
	uiReq.Header.Set("x-acs-dingtalk-access-token", tokenResp.AccessToken)
	uiReq.Header.Set("Accept", "application/json")

	var uiResp struct {
		UnionID       string `json:"unionId"`
		OpenID        string `json:"openId"`
		Nick          string `json:"nick"`
		Email         string `json:"email"`
		EmailVerified any    `json:"emailVerified"`
	}
	if err := doJSONRequest(p.httpClient, uiReq, &uiResp); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrUserInfoFailed, err)
	}
	subject := fallbackStr(uiResp.UnionID, uiResp.OpenID)
	if subject == "" {
		return nil, ErrSubjectMissing
	}
	return &ExternalIdentity{
		Provider:      ProviderDingTalk,
		Subject:       subject,
		Email:         strings.ToLower(strings.TrimSpace(uiResp.Email)),
		EmailVerified: parseVerifiedFlag(uiResp.EmailVerified),
		DisplayName:   strings.TrimSpace(uiResp.Nick),
	}, nil
}

// --- Helpers ---

func fallbackStr(v, def string) string {
	if trimmed := strings.TrimSpace(v); trimmed != "" {
		return trimmed
	}
	return def
}

func appendQuery(base string, q url.Values) string {
	sep := "?"
	if strings.Contains(base, "?") {
		sep = "&"
	}
	return base + sep + q.Encode()
}

func doJSONRequest(client *http.Client, req *http.Request, out any) error {
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, maxOAuthResponseBytes))
	if err != nil {
		return err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("upstream status %d", resp.StatusCode)
	}
	return json.Unmarshal(body, out)
}

func decodeJWTPayload(jwtToken string, dst any) error {
	parts := strings.Split(jwtToken, ".")
	if len(parts) < 2 {
		return errors.New("malformed jwt")
	}
	raw, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return err
	}
	return json.Unmarshal(raw, dst)
}

func parseVerifiedFlag(v any) bool {
	switch val := v.(type) {
	case bool:
		return val
	case string:
		return strings.EqualFold(strings.TrimSpace(val), "true") || strings.TrimSpace(val) == "1"
	case float64:
		return val == 1
	default:
		return false
	}
}
