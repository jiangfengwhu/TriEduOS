package oauth

import "context"

const (
	ProviderGoogle    = "google"
	ProviderMicrosoft = "microsoft"
	ProviderWeChat    = "wechat"
	ProviderDingTalk  = "dingtalk"

	ProtocolOIDC   = "oidc"
	ProtocolOAuth2 = "oauth2"
)

// PublicProviderInfo describes an enabled OIDC/OAuth2 provider safe to expose to the frontend.
type PublicProviderInfo struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	DisplayName string `json:"displayName"`
	Protocol    string `json:"protocol"`
	Enabled     bool   `json:"enabled"`
}

// ExternalIdentity represents a normalized identity returned by an external OIDC/OAuth2 provider.
type ExternalIdentity struct {
	Provider      string
	Subject       string
	Email         string
	EmailVerified bool
	DisplayName   string
}

// Provider is the unified adapter interface for OIDC and OAuth2 identity providers.
type Provider interface {
	ID() string
	Info() PublicProviderInfo
	RedirectURL(callbackBaseURL string) string
	BuildAuthURL(state, nonce, codeChallenge, redirectURL string) string
	ExchangeAndFetchIdentity(ctx context.Context, code, codeVerifier, expectedNonce, redirectURL string) (*ExternalIdentity, error)
}
