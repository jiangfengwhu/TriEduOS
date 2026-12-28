package handler

import (
	"errors"
	"net/http"
	"net/url"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/oauth"
)

func (h *AuthHandler) ListOAuthProviders(c *gin.Context) {
	if h.oauthSvc == nil {
		c.JSON(http.StatusOK, gin.H{"providers": []oauth.PublicProviderInfo{}})
		return
	}
	c.JSON(http.StatusOK, gin.H{"providers": h.oauthSvc.ListEnabledProviders()})
}

func (h *AuthHandler) StartOAuth(c *gin.Context) {
	if h.oauthSvc == nil {
		h.writeError(c, apierror.NotFound("OAUTH_PROVIDER_DISABLED", "未配置任何第三方免登提供商"))
		return
	}
	provider := c.Param("provider")
	mode := c.DefaultQuery("mode", oauth.ModeLogin)
	returnTo := c.DefaultQuery("returnTo", "/")
	user := h.currentUser(c)

	res, err := h.oauthSvc.StartAuth(c.Request.Context(), provider, mode, user, returnTo)
	if err != nil {
		h.writeError(c, err)
		return
	}
	c.Writer.Header().Add("Set-Cookie", auth.BuildOAuthStateCookie(res.BindingToken, res.StateMaxAgeSeconds, c.Request))
	if strings.EqualFold(strings.TrimSpace(c.Query("format")), "json") {
		c.JSON(http.StatusOK, res)
		return
	}
	c.Redirect(http.StatusFound, res.AuthURL)
}

func (h *AuthHandler) StartOAuthBind(c *gin.Context) {
	if h.oauthSvc == nil {
		h.writeError(c, apierror.NotFound("OAUTH_PROVIDER_DISABLED", "未配置任何第三方免登提供商"))
		return
	}
	user := h.currentUser(c)
	provider := c.Param("provider")
	returnTo := c.DefaultQuery("returnTo", "/")

	res, err := h.oauthSvc.StartAuth(c.Request.Context(), provider, oauth.ModeBind, user, returnTo)
	if err != nil {
		h.writeError(c, err)
		return
	}
	c.Writer.Header().Add("Set-Cookie", auth.BuildOAuthStateCookie(res.BindingToken, res.StateMaxAgeSeconds, c.Request))
	c.JSON(http.StatusOK, res)
}

func (h *AuthHandler) HandleOAuthCallback(c *gin.Context) {
	provider := strings.ToLower(strings.TrimSpace(c.Param("provider")))
	wantJSON := strings.EqualFold(strings.TrimSpace(c.Query("format")), "json") ||
		strings.Contains(strings.ToLower(c.GetHeader("Accept")), "application/json")

	bindingToken := auth.ReadOAuthStateCookie(c.Request)
	c.Writer.Header().Add("Set-Cookie", auth.BuildClearOAuthStateCookie(c.Request))

	if errParam := strings.TrimSpace(c.Query("error")); errParam != "" {
		appErr := apierror.Unauthorized("OAUTH_ACCESS_DENIED", "您已取消第三方授权或提供商拒绝了登录请求")
		if wantJSON {
			h.writeError(c, appErr)
			return
		}
		c.Redirect(http.StatusFound, buildOAuthErrorRedirect("/", provider, appErr.Code))
		return
	}

	if h.oauthSvc == nil {
		appErr := apierror.NotFound("OAUTH_PROVIDER_DISABLED", "未配置第三方免登服务")
		if wantJSON {
			h.writeError(c, appErr)
			return
		}
		c.Redirect(http.StatusFound, buildOAuthErrorRedirect("/", provider, appErr.Code))
		return
	}

	code := c.Query("code")
	state := c.Query("state")
	currentUser := h.resolveCurrentSessionUser(c)
	res, err := h.oauthSvc.HandleCallback(c.Request.Context(), provider, code, state, bindingToken, currentUser)
	if err != nil {
		if wantJSON {
			h.writeError(c, err)
			return
		}
		errCode := "OAUTH_CALLBACK_FAILED"
		if appErr, ok := errors.AsType[*apierror.AppError](err); ok && appErr.Code != "" {
			errCode = appErr.Code
		}
		c.Redirect(http.StatusFound, buildOAuthErrorRedirect("/", provider, errCode))
		return
	}

	if res.Mode == oauth.ModeLogin && res.User != nil && res.Token != "" {
		existingVault := h.readVaultWithCurrentSession(c)
		nextVault := auth.UpsertVaultEntry(existingVault, res.User.ID, res.Token)
		h.writeSessionAndVaultCookies(
			c,
			auth.BuildSessionCookie(h.authenticator.CookieName(), res.Token, c.Request),
			auth.BuildAccountVaultCookie(nextVault, c.Request),
		)
	}

	if wantJSON {
		c.JSON(http.StatusOK, res)
		return
	}

	target := oauth.SanitizeReturnTo(res.ReturnTo)
	if res.Mode == oauth.ModeBind {
		target = appendOAuthQuery(target, "oauth_bound", res.Provider)
	}
	c.Redirect(http.StatusFound, target)
}

func (h *AuthHandler) ListUserIdentities(c *gin.Context) {
	user := h.currentUser(c)
	if h.oauthSvc == nil {
		c.JSON(http.StatusOK, gin.H{
			"identities":       []any{},
			"enabledProviders": []oauth.PublicProviderInfo{},
			"hasLocalPassword": true,
			"isDemo":           user != nil && (user.IsDemo || auth.IsDemoUserID(user.ID) || user.IsSandbox),
		})
		return
	}
	res, err := h.oauthSvc.ListUserIdentities(c.Request.Context(), user)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *AuthHandler) UnbindUserIdentity(c *gin.Context) {
	if h.oauthSvc == nil {
		h.writeError(c, apierror.NotFound("OAUTH_PROVIDER_DISABLED", "未配置第三方免登服务"))
		return
	}
	user := h.currentUser(c)
	provider := c.Param("provider")
	if err := h.oauthSvc.UnbindIdentity(c.Request.Context(), user, provider); err != nil {
		h.writeError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{
		"ok":       true,
		"provider": strings.ToLower(strings.TrimSpace(provider)),
	})
}

func (h *AuthHandler) resolveCurrentSessionUser(c *gin.Context) *auth.AuthUser {
	if user := h.currentUser(c); user != nil {
		return user
	}
	if h.authenticator == nil {
		return nil
	}
	token := h.authenticator.ExtractToken(c.Request)
	if token == "" {
		return nil
	}
	user, err := h.authenticator.AuthenticateToken(c.Request.Context(), token)
	if err != nil {
		return nil
	}
	return user
}

func buildOAuthErrorRedirect(basePath, provider, code string) string {
	target := appendOAuthQuery(oauth.SanitizeReturnTo(basePath), "oauth_error", code)
	if provider != "" {
		target = appendOAuthQuery(target, "oauth_provider", provider)
	}
	return target
}

func appendOAuthQuery(rawPath, key, val string) string {
	u, err := url.Parse(rawPath)
	if err != nil {
		return "/?" + url.QueryEscape(key) + "=" + url.QueryEscape(val)
	}
	q := u.Query()
	q.Set(key, val)
	u.RawQuery = q.Encode()
	return u.String()
}
