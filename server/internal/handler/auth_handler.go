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
	enableDemoLogin       bool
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

// SetRateLimiters overrides the default auth rate-limit middlewares (useful for tests).
func (h *AuthHandler) SetRateLimiters(rl *middleware.AuthRateLimiters) {
	if h != nil && rl != nil {
		h.rateLimiters = rl
	}
}

func (h *AuthHandler) RegisterRoutes(api *gin.RouterGroup) {
	rl := h.rateLimiters
	if rl == nil {
		rl = middleware.NewDefaultAuthRateLimiters()
	}

	// Auth & Sessions
	api.POST("/auth/register", rl.Register, h.Register)
	api.POST("/auth/login", rl.Login, h.Login)
	api.POST("/auth/demo", h.LoginDemo)
	api.POST("/auth/logout", h.Logout)
	api.GET("/auth/me", h.authenticator.RequireAuth(), h.Me)
	api.GET("/auth/session", h.authenticator.OptionalAuth(), h.Session)
	api.GET("/auth/recovery-status", h.RecoveryStatus)
	api.POST("/auth/forgot-password", rl.ForgotPassword, h.ForgotPassword)
	api.POST("/auth/reset-password", rl.ResetPassword, h.ResetPassword)
	api.POST("/auth/admin/students/:studentId/reset-token", h.authenticator.RequireAuth("teacher", "admin"), h.IssueStudentResetToken)
	api.POST("/auth/change-password", h.authenticator.RequireAuth(), rl.ChangePassword, h.ChangePassword)
	api.PATCH("/auth/profile", h.authenticator.RequireAuth(), h.UpdateProfile)
	api.GET("/auth/sessions", h.authenticator.RequireAuth(), h.ListSessions)
	api.POST("/auth/sessions/revoke-all", h.authenticator.RequireAuth(), h.RevokeAllSessions)

	// Parent-Student Link Codes & Multi-Child Management
	api.POST("/parent-links/codes", h.authenticator.RequireAuth("student", "teacher", "admin"), h.CreateParentLinkCode)
	api.GET("/parent-links/codes", h.authenticator.RequireAuth("student", "teacher", "admin"), h.ListParentLinkCodes)
	api.POST("/parent-links/redeem", h.authenticator.RequireAuth("parent"), rl.RedeemParent, h.RedeemParentLinkCode)
	api.POST("/classes/:classId/parent-links/batch", h.authenticator.RequireAuth("teacher", "admin"), h.BatchGenerateClassParentLinks)
	api.GET("/parent/children", h.authenticator.RequireAuth("parent"), h.ListLinkedChildren)
	api.PATCH("/parent/children/:studentId", h.authenticator.RequireAuth("parent"), h.UpdateChildRelationship)
	api.DELETE("/parent/children/:studentId", h.authenticator.RequireAuth("parent"), h.UnlinkChild)
}

func (h *AuthHandler) Register(c *gin.Context) {
	var body service.RegisterInput
	if !h.bindJSON(c, &body, false) {
		return
	}
	user, token, err := h.authSvc.Register(c.Request.Context(), body)
	if err != nil {
		h.writeError(c, err)
		return
	}
	c.Header("Set-Cookie", auth.BuildSessionCookie(h.authenticator.CookieName(), token, c.Request))
	c.JSON(http.StatusCreated, gin.H{"user": user, "token": token})
}

func (h *AuthHandler) Login(c *gin.Context) {
	var body service.LoginInput
	if !h.bindJSON(c, &body, false) {
		return
	}
	user, token, err := h.authSvc.Login(c.Request.Context(), body)
	if err != nil {
		h.writeError(c, err)
		return
	}
	c.Header("Set-Cookie", auth.BuildSessionCookie(h.authenticator.CookieName(), token, c.Request))
	c.JSON(http.StatusOK, gin.H{"user": user, "token": token})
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
	user, token, err := h.authSvc.LoginDemo(c.Request.Context(), body.Role)
	if err != nil {
		h.writeError(c, err)
		return
	}
	c.Header("Set-Cookie", auth.BuildSessionCookie(h.authenticator.CookieName(), token, c.Request))
	c.JSON(http.StatusOK, gin.H{"user": user, "token": token})
}

func (h *AuthHandler) Logout(c *gin.Context) {
	token := h.authenticator.ExtractToken(c.Request)
	if token != "" {
		_ = h.authSvc.RevokeSession(c.Request.Context(), token)
	}
	c.Header("Set-Cookie", auth.BuildClearSessionCookie(h.authenticator.CookieName(), c.Request))
	c.JSON(http.StatusOK, gin.H{"ok": true})
}

func (h *AuthHandler) Me(c *gin.Context) {
	user := h.currentUser(c)
	c.JSON(http.StatusOK, gin.H{"user": user})
}

func (h *AuthHandler) Session(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	user := h.currentUser(c)
	if user == nil {
		c.JSON(http.StatusOK, gin.H{
			"authenticated": false,
			"user":          nil,
		})
		return
	}
	c.JSON(http.StatusOK, gin.H{
		"authenticated": true,
		"user":          user,
	})
}

func (h *AuthHandler) isEmailResetAvailable() bool {
	return (h.mailer != nil && h.mailer.IsConfigured()) || h.onPasswordResetIssued != nil
}

func (h *AuthHandler) RecoveryStatus(c *gin.Context) {
	c.JSON(http.StatusOK, gin.H{
		"emailResetEnabled": h.isEmailResetAvailable(),
		"demoLoginEnabled":  h.enableDemoLogin,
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
	if !h.bindJSON(c, &body, false) {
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
	if !h.bindJSON(c, &body, false) {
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
