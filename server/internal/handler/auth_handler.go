package handler

import (
	"log/slog"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/mail"
	"github.com/jiangfengwhu/TriEduOS/server/internal/middleware"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

// AuthHandler serves /api/auth/*, /api/parent-links/*, and /api/parent/children*.
type AuthHandler struct {
	baseHandler
	authSvc               *service.AuthService
	oauthSvc              *service.OAuthService
	enableDemoLogin       bool
	enableSandboxTour     bool
	mailer                mail.Mailer
	appBaseURL            string
	onPasswordResetIssued func(email, token string)
	rateLimiters          *middleware.AuthRateLimiters
}

func NewAuthHandler(
	authSvc *service.AuthService,
	authenticator *auth.Authenticator,
	isProduction bool,
	mailer mail.Mailer,
	appBaseURL string,
	onPasswordResetIssued func(email, token string),
) *AuthHandler {
	return &AuthHandler{
		baseHandler:           newBaseHandler(authenticator, isProduction),
		authSvc:               authSvc,
		enableDemoLogin:       !isProduction,
		enableSandboxTour:     true,
		mailer:                mailer,
		appBaseURL:            strings.TrimRight(strings.TrimSpace(appBaseURL), "/"),
		onPasswordResetIssued: onPasswordResetIssued,
		rateLimiters:          middleware.NewDefaultAuthRateLimiters(),
	}
}

// SetDemoLoginEnabled overrides whether POST /api/auth/demo is permitted.
func (h *AuthHandler) SetDemoLoginEnabled(enabled bool) {
	if h != nil {
		h.enableDemoLogin = enabled
	}
}

// SetSandboxTourEnabled overrides whether POST /api/auth/sandbox-tour is permitted.
func (h *AuthHandler) SetSandboxTourEnabled(enabled bool) {
	if h != nil {
		h.enableSandboxTour = enabled
	}
}

// SetOAuthService attaches the configurable OIDC/OAuth2 SSO service.
func (h *AuthHandler) SetOAuthService(oauthSvc *service.OAuthService) {
	if h != nil {
		h.oauthSvc = oauthSvc
	}
}

func (h *AuthHandler) RegisterRoutes(api *gin.RouterGroup) {
	rl := h.rateLimiters
	if rl == nil {
		rl = middleware.NewDefaultAuthRateLimiters()
	}

	// Auth & Sessions
	api.POST("/auth/register", rl.Register, h.Register)
	api.POST("/auth/register-parent-phone", rl.Register, h.RegisterParentWithPhone)
	api.POST("/auth/claim-student", rl.ClaimAccount, h.ClaimStudentAccount)
	api.POST("/auth/login", rl.Login, h.Login)
	api.POST("/auth/refresh", rl.RefreshSession, h.RefreshSession)
	api.POST("/auth/demo", rl.Login, h.LoginDemo)
	api.POST("/auth/sandbox-tour", rl.Login, h.StartSandboxTour)
	api.POST("/auth/logout", h.Logout)
	api.POST("/auth/logout-all", h.LogoutAll)
	api.GET("/auth/accounts", h.authenticator.OptionalAuth(), h.ListSavedAccounts)
	api.POST("/auth/accounts/switch", h.SwitchAccount)
	api.DELETE("/auth/accounts/:userId", h.RemoveSavedAccount)
	api.GET("/auth/me", h.authenticator.RequireAuth(), h.Me)
	api.GET("/auth/session", h.authenticator.OptionalAuth(), h.Session)
	api.GET("/auth/recovery-status", h.RecoveryStatus)
	api.POST("/auth/forgot-password", rl.ForgotPassword, h.ForgotPassword)
	api.POST("/auth/reset-password", rl.ResetPassword, h.ResetPassword)
	api.POST("/auth/admin/students/:studentId/reset-token", h.authenticator.RequireAuth("teacher", "admin"), h.IssueStudentResetToken)
	api.POST("/auth/change-password", h.authenticator.RequireAuth(), rl.ChangePassword, h.ChangePassword)
	api.PATCH("/auth/profile", h.authenticator.RequireAuth(), h.UpdateProfile)
	api.GET("/auth/sessions", h.authenticator.RequireAuth(), h.ListSessions)
	api.DELETE("/auth/sessions/:sessionId", h.authenticator.RequireAuth(), h.RevokeSession)
	api.POST("/auth/sessions/:sessionId/revoke", h.authenticator.RequireAuth(), h.RevokeSession)
	api.POST("/auth/sessions/revoke-all", h.authenticator.RequireAuth(), h.RevokeAllSessions)

	// OIDC/OAuth2 SSO & External Identity Binding
	api.GET("/auth/oauth/providers", h.ListOAuthProviders)
	api.GET("/auth/oauth/:provider/start", h.authenticator.OptionalAuth(), h.StartOAuth)
	api.GET("/auth/oauth/:provider/callback", h.authenticator.OptionalAuth(), h.HandleOAuthCallback)
	api.GET("/auth/identities", h.authenticator.RequireAuth(), h.ListUserIdentities)
	api.POST("/auth/identities/:provider/bind/start", h.authenticator.RequireAuth(), h.StartOAuthBind)
	api.DELETE("/auth/identities/:provider", h.authenticator.RequireAuth(), h.UnbindUserIdentity)

	// Parent-Student Link Codes & Multi-Child Management
	api.POST("/parent-links/codes", h.authenticator.RequireAuth("student", "teacher", "admin"), h.CreateParentLinkCode)
	api.GET("/parent-links/codes", h.authenticator.RequireAuth("student", "teacher", "admin"), h.ListParentLinkCodes)
	api.POST("/parent-links/redeem", h.authenticator.RequireAuth("parent"), rl.RedeemParent, h.RedeemParentLinkCode)
	api.POST("/classes/:classId/parent-links/batch", h.authenticator.RequireAuth("teacher", "admin"), h.BatchGenerateClassParentLinks)
	api.POST("/classes/:classId/claim-codes/batch", h.authenticator.RequireAuth("teacher", "admin"), h.BatchIssueClassClaimCodes)
	api.POST("/classes/:classId/students/:studentId/claim-code/rotate", h.authenticator.RequireAuth("teacher", "admin"), h.RotateStudentClaimCode)
	api.GET("/parent/children", h.authenticator.RequireAuth("parent"), h.ListLinkedChildren)
	api.PATCH("/parent/children/:studentId", h.authenticator.RequireAuth("parent"), h.UpdateChildRelationship)
	api.DELETE("/parent/children/:studentId", h.authenticator.RequireAuth("parent"), h.UnlinkChild)
}

func (h *AuthHandler) readVaultWithCurrentSession(c *gin.Context) []auth.VaultEntry {
	entries := auth.ReadAccountVault(c.Request)
	activeToken := h.authenticator.ExtractToken(c.Request)
	if activeToken == "" {
		return entries
	}
	activeUser := h.currentUser(c)
	if activeUser == nil {
		if resolved, err := h.authenticator.AuthenticateToken(c.Request.Context(), activeToken); err == nil && resolved != nil {
			activeUser = resolved
		}
	}
	if activeUser != nil {
		if _, exists := auth.FindVaultEntry(entries, activeUser.ID); !exists {
			entries = auth.UpsertVaultEntry(entries, activeUser.ID, activeToken)
		}
	}
	return entries
}

func (h *AuthHandler) writeSessionAndVaultCookies(c *gin.Context, sessionCookie, vaultCookie string) {
	if sessionCookie != "" {
		c.Writer.Header().Add("Set-Cookie", sessionCookie)
	}
	if vaultCookie != "" {
		c.Writer.Header().Add("Set-Cookie", vaultCookie)
	}
}

func (h *AuthHandler) Register(c *gin.Context) {
	var body service.RegisterInput
	if !h.bindJSONWithLimit(c, &body, false, middleware.AuthJSONBodyLimitBytes) {
		return
	}
	existingVault := h.readVaultWithCurrentSession(c)
	user, token, err := h.authSvc.Register(c.Request.Context(), body)
	if err != nil {
		h.writeError(c, err)
		return
	}
	nextVault := auth.UpsertVaultEntry(existingVault, user.ID, token)
	h.writeSessionAndVaultCookies(
		c,
		auth.BuildSessionCookie(h.authenticator.CookieName(), token, c.Request),
		auth.BuildAccountVaultCookie(nextVault, c.Request),
	)
	c.JSON(http.StatusCreated, gin.H{"user": user, "token": token})
}

func (h *AuthHandler) RegisterParentWithPhone(c *gin.Context) {
	var body service.RegisterParentPhoneInput
	if !h.bindJSONWithLimit(c, &body, false, middleware.AuthJSONBodyLimitBytes) {
		return
	}
	existingVault := h.readVaultWithCurrentSession(c)
	user, token, linkedChild, err := h.authSvc.RegisterParentWithPhone(c.Request.Context(), body)
	if err != nil {
		h.writeError(c, err)
		return
	}
	nextVault := auth.UpsertVaultEntry(existingVault, user.ID, token)
	h.writeSessionAndVaultCookies(
		c,
		auth.BuildSessionCookie(h.authenticator.CookieName(), token, c.Request),
		auth.BuildAccountVaultCookie(nextVault, c.Request),
	)
	c.JSON(http.StatusCreated, gin.H{"user": user, "token": token, "child": linkedChild})
}

func (h *AuthHandler) ClaimStudentAccount(c *gin.Context) {
	var body service.ClaimStudentAccountInput
	if !h.bindJSONWithLimit(c, &body, false, middleware.AuthJSONBodyLimitBytes) {
		return
	}
	existingVault := h.readVaultWithCurrentSession(c)
	user, token, err := h.authSvc.ClaimStudentAccount(c.Request.Context(), body)
	if err != nil {
		h.writeError(c, err)
		return
	}
	nextVault := auth.UpsertVaultEntry(existingVault, user.ID, token)
	h.writeSessionAndVaultCookies(
		c,
		auth.BuildSessionCookie(h.authenticator.CookieName(), token, c.Request),
		auth.BuildAccountVaultCookie(nextVault, c.Request),
	)
	c.JSON(http.StatusOK, gin.H{"user": user, "token": token})
}

func (h *AuthHandler) Login(c *gin.Context) {
	var body service.LoginInput
	if !h.bindJSONWithLimit(c, &body, false, middleware.AuthJSONBodyLimitBytes) {
		return
	}
	existingVault := h.readVaultWithCurrentSession(c)
	user, token, err := h.authSvc.Login(c.Request.Context(), body)
	if err != nil {
		h.writeError(c, err)
		return
	}
	nextVault := auth.UpsertVaultEntry(existingVault, user.ID, token)
	h.writeSessionAndVaultCookies(
		c,
		auth.BuildSessionCookie(h.authenticator.CookieName(), token, c.Request),
		auth.BuildAccountVaultCookie(nextVault, c.Request),
	)
	c.JSON(http.StatusOK, gin.H{"user": user, "token": token})
}

func (h *AuthHandler) RefreshSession(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	rawToken := h.authenticator.ExtractToken(c.Request)
	if rawToken == "" {
		h.writeError(c, apierror.Unauthorized("UNAUTHORIZED", "Authentication required"))
		return
	}
	existingVault := auth.ReadAccountVault(c.Request)
	res, err := h.authSvc.RefreshSession(c.Request.Context(), rawToken)
	if err != nil {
		h.writeError(c, err)
		return
	}
	nextVault := auth.UpsertVaultEntry(existingVault, res.User.ID, rawToken)
	h.writeSessionAndVaultCookies(
		c,
		auth.BuildSessionCookieWithMaxAge(h.authenticator.CookieName(), rawToken, res.MaxAgeSeconds, c.Request),
		auth.BuildAccountVaultCookie(nextVault, c.Request),
	)
	c.JSON(http.StatusOK, res)
}

func (h *AuthHandler) LoginDemo(c *gin.Context) {
	if !h.enableDemoLogin {
		h.writeError(
			c,
			apierror.Forbidden("DEMO_LOGIN_DISABLED", "Demo login is disabled in this environment"),
		)
		return
	}
	var body struct {
		Role string `json:"role"`
	}
	if !h.bindJSON(c, &body, false) {
		return
	}
	existingVault := h.readVaultWithCurrentSession(c)
	user, token, err := h.authSvc.LoginDemo(c.Request.Context(), body.Role)
	if err != nil {
		h.writeError(c, err)
		return
	}
	nextVault := auth.UpsertVaultEntry(existingVault, user.ID, token)
	h.writeSessionAndVaultCookies(
		c,
		auth.BuildSessionCookie(h.authenticator.CookieName(), token, c.Request),
		auth.BuildAccountVaultCookie(nextVault, c.Request),
	)
	c.JSON(http.StatusOK, gin.H{"user": user, "token": token})
}

// StartSandboxTour issues a short-lived, strictly read-only guest sandbox token so visitors
// can explore the teacher/student/parent workspaces in 30 seconds without registration or DB writes.
func (h *AuthHandler) StartSandboxTour(c *gin.Context) {
	if !h.enableSandboxTour {
		h.writeError(
			c,
			apierror.Forbidden("SANDBOX_TOUR_DISABLED", "Sandbox tour is disabled in this environment"),
		)
		return
	}
	var body struct {
		Role string `json:"role"`
	}
	if !h.bindJSON(c, &body, true) {
		return
	}
	role := strings.ToLower(strings.TrimSpace(body.Role))
	if role == "" {
		role = "teacher"
	}
	switch role {
	case "teacher", "student", "parent":
	default:
		h.writeError(c, apierror.BadRequest("INVALID_ROLE", "Sandbox tour role must be teacher, student, or parent"))
		return
	}

	user, token, expiresIn, err := h.authenticator.IssueSandboxSession(role)
	if err != nil {
		h.writeError(c, apierror.Internal("Failed to start read-only sandbox session"))
		return
	}
	c.Writer.Header().Add("Set-Cookie", auth.BuildSessionCookie(h.authenticator.CookieName(), token, c.Request))
	c.JSON(http.StatusOK, gin.H{
		"user":             user,
		"token":            token,
		"readOnly":         true,
		"expiresInSeconds": expiresIn,
	})
}

func (h *AuthHandler) Logout(c *gin.Context) {
	var body struct {
		AutoSwitch bool `json:"autoSwitch"`
	}
	_ = apierror.BindJSON(c, &body, true)

	activeToken := h.authenticator.ExtractToken(c.Request)
	if strings.HasPrefix(activeToken, auth.SandboxTokenPrefix) {
		h.authenticator.RevokeSandboxSession(activeToken)
		c.Writer.Header().Add("Set-Cookie", auth.BuildClearSessionCookie(h.authenticator.CookieName(), c.Request))
		c.JSON(http.StatusOK, gin.H{
			"ok":       true,
			"accounts": []service.SavedAccountSummary{},
		})
		return
	}
	entries := auth.ReadAccountVault(c.Request)
	var currentUserID string
	if activeToken != "" {
		if resolved, err := h.authenticator.AuthenticateToken(c.Request.Context(), activeToken); err == nil && resolved != nil {
			currentUserID = resolved.ID
		}
		_ = h.authSvc.RevokeSession(c.Request.Context(), activeToken)
	}

	if currentUserID != "" {
		entries, _ = auth.RemoveVaultEntry(entries, currentUserID)
	} else if activeToken != "" {
		filtered := make([]auth.VaultEntry, 0, len(entries))
		for _, entry := range entries {
			if entry.Token != activeToken {
				filtered = append(filtered, entry)
			}
		}
		entries = filtered
	}

	var nextUser *auth.AuthUser
	var nextToken string
	if body.AutoSwitch && len(entries) > 0 {
		if u, tok, err := h.authSvc.ResolveFirstActiveAccount(c.Request.Context(), entries); err == nil && u != nil && tok != "" {
			nextUser = u
			nextToken = tok
		}
	}

	if nextUser != nil && nextToken != "" {
		h.writeSessionAndVaultCookies(
			c,
			auth.BuildSessionCookie(h.authenticator.CookieName(), nextToken, c.Request),
			auth.BuildAccountVaultCookie(entries, c.Request),
		)
		accountsResp, _ := h.authSvc.ListSavedAccounts(c.Request.Context(), entries, nextToken)
		var accounts []service.SavedAccountSummary
		if accountsResp != nil {
			accounts = accountsResp.Accounts
		}
		c.JSON(http.StatusOK, gin.H{"ok": true, "nextUser": nextUser, "accounts": accounts})
		return
	}

	h.writeSessionAndVaultCookies(
		c,
		auth.BuildClearSessionCookie(h.authenticator.CookieName(), c.Request),
		auth.BuildAccountVaultCookie(entries, c.Request),
	)
	c.JSON(http.StatusOK, gin.H{"ok": true, "nextUser": nil})
}

func (h *AuthHandler) LogoutAll(c *gin.Context) {
	entries := auth.ReadAccountVault(c.Request)
	tokens := make([]string, 0, len(entries)+1)
	if activeToken := h.authenticator.ExtractToken(c.Request); activeToken != "" {
		tokens = append(tokens, activeToken)
	}
	for _, entry := range entries {
		tokens = append(tokens, entry.Token)
	}
	_ = h.authSvc.RevokeSessionsByTokens(c.Request.Context(), tokens)

	h.writeSessionAndVaultCookies(
		c,
		auth.BuildClearSessionCookie(h.authenticator.CookieName(), c.Request),
		auth.BuildClearAccountVaultCookie(c.Request),
	)
	c.JSON(http.StatusOK, gin.H{"ok": true})
}

func (h *AuthHandler) ListSavedAccounts(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	entries := h.readVaultWithCurrentSession(c)
	activeToken := h.authenticator.ExtractToken(c.Request)
	res, err := h.authSvc.ListSavedAccounts(c.Request.Context(), entries, activeToken)
	if err != nil {
		h.writeError(c, err)
		return
	}
	c.JSON(http.StatusOK, res)
}

func (h *AuthHandler) SwitchAccount(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	var body struct {
		UserID string `json:"userId"`
	}
	if !h.bindJSON(c, &body, false) {
		return
	}
	ctx := c.Request.Context()
	var fromUser *auth.AuthUser
	if activeToken := h.authenticator.ExtractToken(c.Request); activeToken != "" {
		if resolved, authErr := h.authenticator.AuthenticateToken(ctx, activeToken); authErr == nil && resolved != nil {
			fromUser = resolved
		}
	}
	entries := h.readVaultWithCurrentSession(c)
	targetUser, targetToken, err := h.authSvc.ResolveSwitchAccount(ctx, entries, body.UserID)
	if err != nil {
		h.writeError(c, err)
		return
	}
	if err := h.authSvc.RecordAccountSwitch(ctx, fromUser, targetUser); err != nil {
		h.writeError(c, err)
		return
	}
	nextVault := auth.UpsertVaultEntry(entries, targetUser.ID, targetToken)
	h.writeSessionAndVaultCookies(
		c,
		auth.BuildSessionCookie(h.authenticator.CookieName(), targetToken, c.Request),
		auth.BuildAccountVaultCookie(nextVault, c.Request),
	)
	accountsResp, _ := h.authSvc.ListSavedAccounts(ctx, nextVault, targetToken)
	var accounts []service.SavedAccountSummary
	if accountsResp != nil {
		accounts = accountsResp.Accounts
	}
	c.JSON(http.StatusOK, gin.H{
		"user":     targetUser,
		"accounts": accounts,
	})
}

func (h *AuthHandler) RemoveSavedAccount(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	targetUserID := strings.TrimSpace(c.Param("userId"))
	if targetUserID == "" {
		h.writeError(c, apierror.BadRequest("VALIDATION_ERROR", "Target userId is required"))
		return
	}
	entries := h.readVaultWithCurrentSession(c)
	remaining, removed := auth.RemoveVaultEntry(entries, targetUserID)
	if removed == nil {
		h.writeError(c, apierror.NotFound("ACCOUNT_NOT_FOUND", "Target account is not saved in this browser"))
		return
	}

	activeToken := h.authenticator.ExtractToken(c.Request)
	removingCurrent := activeToken != "" && removed.Token == activeToken
	if !removingCurrent && activeToken != "" {
		if resolved, err := h.authenticator.AuthenticateToken(c.Request.Context(), activeToken); err == nil && resolved != nil && resolved.ID == targetUserID {
			removingCurrent = true
		}
	}

	_ = h.authSvc.RevokeSession(c.Request.Context(), removed.Token)

	if removingCurrent {
		nextUser, nextToken, _ := h.authSvc.ResolveFirstActiveAccount(c.Request.Context(), remaining)
		if nextUser != nil && nextToken != "" {
			h.writeSessionAndVaultCookies(
				c,
				auth.BuildSessionCookie(h.authenticator.CookieName(), nextToken, c.Request),
				auth.BuildAccountVaultCookie(remaining, c.Request),
			)
			accountsResp, _ := h.authSvc.ListSavedAccounts(c.Request.Context(), remaining, nextToken)
			var accounts []service.SavedAccountSummary
			if accountsResp != nil {
				accounts = accountsResp.Accounts
			}
			c.JSON(http.StatusOK, gin.H{
				"ok":             true,
				"removedUserId":  targetUserID,
				"switchedToUser": nextUser,
				"accounts":       accounts,
			})
			return
		}
		h.writeSessionAndVaultCookies(
			c,
			auth.BuildClearSessionCookie(h.authenticator.CookieName(), c.Request),
			auth.BuildAccountVaultCookie(remaining, c.Request),
		)
		c.JSON(http.StatusOK, gin.H{
			"ok":             true,
			"removedUserId":  targetUserID,
			"switchedToUser": nil,
			"accounts":       []service.SavedAccountSummary{},
		})
		return
	}

	h.writeSessionAndVaultCookies(
		c,
		"",
		auth.BuildAccountVaultCookie(remaining, c.Request),
	)
	accountsResp, _ := h.authSvc.ListSavedAccounts(c.Request.Context(), remaining, activeToken)
	var accounts []service.SavedAccountSummary
	if accountsResp != nil {
		accounts = accountsResp.Accounts
	}
	c.JSON(http.StatusOK, gin.H{
		"ok":            true,
		"removedUserId": targetUserID,
		"accounts":      accounts,
	})
}

func (h *AuthHandler) Me(c *gin.Context) {
	user := h.currentUser(c)
	c.JSON(http.StatusOK, gin.H{"user": user})
}

func (h *AuthHandler) Session(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	capabilities := gin.H{
		"demoLoginEnabled":   h.enableDemoLogin,
		"sandboxTourEnabled": h.enableSandboxTour,
	}
	user := h.currentUser(c)
	if user == nil {
		c.JSON(http.StatusOK, gin.H{
			"authenticated": false,
			"user":          nil,
			"capabilities":  capabilities,
		})
		return
	}
	c.JSON(http.StatusOK, gin.H{
		"authenticated": true,
		"user":          user,
		"capabilities":  capabilities,
	})
}

func (h *AuthHandler) isEmailResetAvailable() bool {
	return (h.mailer != nil && h.mailer.IsConfigured()) || h.onPasswordResetIssued != nil
}

func (h *AuthHandler) RecoveryStatus(c *gin.Context) {
	c.JSON(http.StatusOK, gin.H{
		"emailResetEnabled":  h.isEmailResetAvailable(),
		"demoLoginEnabled":   h.enableDemoLogin,
		"sandboxTourEnabled": h.enableSandboxTour,
	})
}

func (h *AuthHandler) ForgotPassword(c *gin.Context) {
	if !h.isEmailResetAvailable() {
		h.writeError(
			c,
			apierror.ServiceUnavailable(
				"MAIL_SERVICE_UNCONFIGURED",
				"Self-service email password recovery is currently unavailable. Please contact your teacher or school administrator for a reset token.",
			),
		)
		return
	}

	var body struct {
		Email string `json:"email"`
	}
	if !h.bindJSONWithLimit(c, &body, false, middleware.AuthJSONBodyLimitBytes) {
		return
	}

	clientIP := strings.TrimSpace(c.ClientIP())

	res, err := h.authSvc.RequestPasswordReset(c.Request.Context(), body.Email, clientIP)
	if err != nil {
		h.writeError(c, err)
		return
	}
	if res.Issued && res.Token != "" {
		if h.onPasswordResetIssued != nil {
			h.onPasswordResetIssued(res.Email, res.Token)
		}
		if h.mailer != nil && h.mailer.IsConfigured() {
			resetURL := mail.BuildResetURL(h.appBaseURL, res.Token)
			msg := mail.BuildPasswordResetMessage(mail.PasswordResetEmailParams{
				To:               res.Email,
				DisplayName:      res.DisplayName,
				Token:            res.Token,
				ResetURL:         resetURL,
				Locale:           res.PreferredLocale,
				ExpiresInMinutes: 30,
			})
			if sendErr := h.mailer.Send(c.Request.Context(), msg); sendErr != nil {
				slog.Default().LogAttrs(c.Request.Context(), slog.LevelWarn, "password_reset_mail_delivery_failed",
					slog.String("request_id", observability.RequestIDFromGin(c)),
					slog.String("provider", h.mailer.Provider()),
					slog.String("recipient", observability.RedactedPlaceholder),
					slog.String("error", observability.RedactString(sendErr.Error(), observability.DefaultMaxMsgBytes)),
				)
				h.writeError(
					c,
					apierror.ServiceUnavailable(
						"MAIL_DELIVERY_FAILED",
						"Failed to deliver password reset email. Please try again later or contact your teacher or school administrator.",
					),
				)
				return
			}
		}
	}
	// Uniform response to prevent account enumeration
	c.JSON(http.StatusOK, gin.H{"ok": true})
}

func (h *AuthHandler) IssueStudentResetToken(c *gin.Context) {
	actor := h.currentUser(c)
	studentID := c.Param("studentId")
	issued, err := h.authSvc.IssueStudentPasswordResetToken(c.Request.Context(), actor, studentID, h.appBaseURL)
	h.writeJSON(c, http.StatusCreated, issued, err)
}

func (h *AuthHandler) ResetPassword(c *gin.Context) {
	var body struct {
		Token       string `json:"token"`
		NewPassword string `json:"newPassword"`
	}
	if !h.bindJSONWithLimit(c, &body, false, middleware.AuthJSONBodyLimitBytes) {
		return
	}
	err := h.authSvc.ResetPassword(c.Request.Context(), body.Token, body.NewPassword)
	h.writeJSON(c, http.StatusOK, gin.H{"ok": true}, err)
}

func (h *AuthHandler) ChangePassword(c *gin.Context) {
	user := h.currentUser(c)
	var body struct {
		CurrentPassword string `json:"currentPassword"`
		NewPassword     string `json:"newPassword"`
	}
	if !h.bindJSON(c, &body, false) {
		return
	}
	currentToken := h.authenticator.ExtractToken(c.Request)
	err := h.authSvc.ChangePassword(c.Request.Context(), user, body.CurrentPassword, body.NewPassword, currentToken)
	h.writeJSON(c, http.StatusOK, gin.H{"ok": true}, err)
}

func (h *AuthHandler) UpdateProfile(c *gin.Context) {
	user := h.currentUser(c)
	var body service.UpdateProfileInput
	if !h.bindJSON(c, &body, false) {
		return
	}
	updated, err := h.authSvc.UpdateUserProfile(c.Request.Context(), user, body)
	h.writeJSON(c, http.StatusOK, gin.H{"user": updated}, err)
}

func (h *AuthHandler) ListSessions(c *gin.Context) {
	user := h.currentUser(c)
	currentToken := h.authenticator.ExtractToken(c.Request)
	res, err := h.authSvc.ListActiveSessions(c.Request.Context(), user, currentToken)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *AuthHandler) RevokeSession(c *gin.Context) {
	user := h.currentUser(c)
	sessionID := c.Param("sessionId")
	currentToken := h.authenticator.ExtractToken(c.Request)
	res, err := h.authSvc.RevokeSessionByID(c.Request.Context(), user, sessionID, currentToken)
	if err != nil {
		h.writeError(c, err)
		return
	}
	if res.IsCurrent {
		c.Header("Set-Cookie", auth.BuildClearSessionCookie(h.authenticator.CookieName(), c.Request))
	}
	c.JSON(http.StatusOK, gin.H{
		"ok":        true,
		"sessionId": res.SessionID,
		"isCurrent": res.IsCurrent,
	})
}

func (h *AuthHandler) RevokeAllSessions(c *gin.Context) {
	user := h.currentUser(c)
	var body struct {
		KeepCurrent bool `json:"keepCurrent"`
	}
	// Optional JSON body (ignore invalid/empty body just like src/worker/index.ts)
	_ = apierror.BindJSON(c, &body, true)

	currentToken := h.authenticator.ExtractToken(c.Request)
	if err := h.authSvc.RevokeAllUserSessions(c.Request.Context(), user, body.KeepCurrent, currentToken); err != nil {
		h.writeError(c, err)
		return
	}
	if !body.KeepCurrent {
		c.Header("Set-Cookie", auth.BuildClearSessionCookie(h.authenticator.CookieName(), c.Request))
	}
	c.JSON(http.StatusOK, gin.H{"ok": true, "keepCurrent": body.KeepCurrent})
}

func (h *AuthHandler) CreateParentLinkCode(c *gin.Context) {
	user := h.currentUser(c)
	var body struct {
		StudentID string `json:"studentId"`
		MaxUses   int    `json:"maxUses"`
	}
	if !h.bindJSON(c, &body, true) {
		return
	}
	linkCode, err := h.authSvc.CreateParentLinkCode(c.Request.Context(), user, body.StudentID, body.MaxUses)
	h.writeJSON(c, http.StatusCreated, gin.H{"linkCode": linkCode}, err)
}

func (h *AuthHandler) BatchGenerateClassParentLinks(c *gin.Context) {
	user := h.currentUser(c)
	var body struct {
		MaxUses int `json:"maxUses"`
	}
	if !h.bindJSON(c, &body, true) {
		return
	}
	res, err := h.authSvc.BatchGenerateClassParentLinks(c.Request.Context(), user, c.Param("classId"), body.MaxUses)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *AuthHandler) BatchIssueClassClaimCodes(c *gin.Context) {
	user := h.currentUser(c)
	var body struct {
		Regenerate bool `json:"regenerate"`
	}
	if !h.bindJSON(c, &body, true) {
		return
	}
	res, err := h.authSvc.BatchIssueClassClaimCodes(c.Request.Context(), user, c.Param("classId"), body.Regenerate)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *AuthHandler) RotateStudentClaimCode(c *gin.Context) {
	user := h.currentUser(c)
	res, err := h.authSvc.RotateStudentClaimCode(c.Request.Context(), user, c.Param("classId"), c.Param("studentId"))
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *AuthHandler) ListParentLinkCodes(c *gin.Context) {
	user := h.currentUser(c)
	studentID := c.Query("studentId")
	linkCodes, err := h.authSvc.ListParentLinkCodes(c.Request.Context(), user, studentID)
	h.writeJSON(c, http.StatusOK, gin.H{"linkCodes": linkCodes}, err)
}

func (h *AuthHandler) RedeemParentLinkCode(c *gin.Context) {
	user := h.currentUser(c)
	var body struct {
		Code         string `json:"code"`
		Relationship string `json:"relationship"`
	}
	if !h.bindJSON(c, &body, false) {
		return
	}
	child, err := h.authSvc.RedeemParentLinkCode(c.Request.Context(), user, body.Code, body.Relationship)
	h.writeJSON(c, http.StatusOK, gin.H{"child": child, "linked": true}, err)
}

func (h *AuthHandler) ListLinkedChildren(c *gin.Context) {
	user := h.currentUser(c)
	children, err := h.authSvc.ListLinkedChildren(c.Request.Context(), user)
	h.writeJSON(c, http.StatusOK, gin.H{"children": children}, err)
}

func (h *AuthHandler) UpdateChildRelationship(c *gin.Context) {
	user := h.currentUser(c)
	studentID := c.Param("studentId")
	var body struct {
		Relationship string `json:"relationship"`
	}
	if !h.bindJSON(c, &body, false) {
		return
	}
	err := h.authSvc.UpdateParentChildRelationship(c.Request.Context(), user, studentID, body.Relationship)
	h.writeJSON(c, http.StatusOK, gin.H{"studentId": studentID, "relationship": body.Relationship}, err)
}

func (h *AuthHandler) UnlinkChild(c *gin.Context) {
	user := h.currentUser(c)
	studentID := c.Param("studentId")
	err := h.authSvc.UnlinkParentChild(c.Request.Context(), user, studentID)
	h.writeJSON(c, http.StatusOK, gin.H{"unlinked": true, "studentId": studentID}, err)
}
