package handler

import (
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/middleware"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

// StaffHandler serves school onboarding, teacher invite activation, and admin staff lifecycle endpoints.
type StaffHandler struct {
	baseHandler
	svc          *service.StaffService
	rateLimiters *middleware.AuthRateLimiters
}

func NewStaffHandler(
	svc *service.StaffService,
	authenticator *auth.Authenticator,
	isProd bool,
) *StaffHandler {
	return &StaffHandler{
		baseHandler:  newBaseHandler(authenticator, isProd),
		svc:          svc,
		rateLimiters: middleware.NewDefaultAuthRateLimiters(),
	}
}

func (h *StaffHandler) RegisterRoutes(api *gin.RouterGroup) {
	rl := h.rateLimiters
	if rl == nil {
		rl = middleware.NewDefaultAuthRateLimiters()
	}

	// First-time school onboarding (public until formal school is initialized)
	api.GET("/schools/onboarding-status", h.GetOnboardingStatus)
	api.POST("/schools/bootstrap", rl.SchoolBootstrap, h.BootstrapSchool)

	// Invited teacher activation (rate-limited, one-time fragment token)
	api.POST("/auth/teacher-activation/inspect", rl.TeacherActivate, h.InspectActivationToken)
	api.POST("/auth/teacher-activation/complete", rl.TeacherActivate, h.CompleteTeacherActivation)

	// School-isolated admin staff lifecycle management
	adminOnly := h.authenticator.RequireAuth("admin")
	api.GET("/admin/staff", adminOnly, h.ListStaff)
	api.POST("/admin/staff", adminOnly, h.ProvisionTeacher)
	api.POST("/admin/staff/import-csv", adminOnly, h.BatchImportTeachersCSV)
	api.POST("/admin/staff/:staffId/reissue-invite", adminOnly, h.ReissueInvite)
	api.POST("/admin/staff/:staffId/revoke-invite", adminOnly, h.RevokeInvite)
	api.GET("/admin/staff/:staffId/handover-preview", adminOnly, h.GetHandoverPreview)
	api.POST("/admin/staff/:staffId/offboard", adminOnly, h.OffboardTeacher)
	api.PATCH("/admin/staff/:staffId/role", adminOnly, h.UpdateStaffRole)
}

func (h *StaffHandler) requestOriginBaseURL(c *gin.Context) string {
	if c == nil || c.Request == nil {
		return ""
	}
	if origin := strings.TrimRight(strings.TrimSpace(c.GetHeader("Origin")), "/"); origin != "" {
		if strings.HasPrefix(origin, "http://") || strings.HasPrefix(origin, "https://") {
			return origin
		}
	}
	return ""
}

func (h *StaffHandler) writeSessionCookies(c *gin.Context, userID, token string) {
	existingVault := auth.ReadAccountVault(c.Request)
	nextVault := auth.UpsertVaultEntry(existingVault, userID, token)
	if sessionCookie := auth.BuildSessionCookie(h.authenticator.CookieName(), token, c.Request); sessionCookie != "" {
		c.Writer.Header().Add("Set-Cookie", sessionCookie)
	}
	if vaultCookie := auth.BuildAccountVaultCookie(nextVault, c.Request); vaultCookie != "" {
		c.Writer.Header().Add("Set-Cookie", vaultCookie)
	}
}

func (h *StaffHandler) GetOnboardingStatus(c *gin.Context) {
	status, err := h.svc.GetOnboardingStatus(c.Request.Context())
	h.writeJSON(c, http.StatusOK, status, err)
}

func (h *StaffHandler) BootstrapSchool(c *gin.Context) {
	var body service.BootstrapSchoolInput
	if !h.bindJSONWithLimit(c, &body, false, middleware.AuthJSONBodyLimitBytes) {
		return
	}
	res, token, err := h.svc.BootstrapSchool(c.Request.Context(), body)
	if err != nil {
		h.writeError(c, err)
		return
	}
	h.writeSessionCookies(c, res.User.ID, token)
	c.JSON(http.StatusCreated, gin.H{
		"school": res.School,
		"user":   res.User,
		"token":  token,
	})
}

func (h *StaffHandler) InspectActivationToken(c *gin.Context) {
	var body struct {
		Token string `json:"token"`
	}
	if !h.bindJSONWithLimit(c, &body, false, middleware.AuthJSONBodyLimitBytes) {
		return
	}
	preview, err := h.svc.InspectActivationToken(c.Request.Context(), body.Token)
	h.writeJSON(c, http.StatusOK, preview, err)
}

func (h *StaffHandler) CompleteTeacherActivation(c *gin.Context) {
	var body service.CompleteTeacherActivationInput
	if !h.bindJSONWithLimit(c, &body, false, middleware.AuthJSONBodyLimitBytes) {
		return
	}
	user, token, err := h.svc.ActivateTeacher(c.Request.Context(), body)
	if err != nil {
		h.writeError(c, err)
		return
	}
	h.writeSessionCookies(c, user.ID, token)
	c.JSON(http.StatusOK, gin.H{
		"user":  user,
		"token": token,
	})
}

func (h *StaffHandler) ListStaff(c *gin.Context) {
	admin := h.currentUser(c)
	filter := repository.StaffListFilter{
		Query:  strings.TrimSpace(c.Query("q")),
		Status: strings.TrimSpace(c.Query("status")),
		Role:   strings.TrimSpace(c.Query("role")),
		Limit:  parseQueryIntBounded(c.Query("limit"), 50, 1, 200),
		Offset: parseQueryIntBounded(c.Query("offset"), 0, 0, 100000),
	}
	res, err := h.svc.ListStaff(c.Request.Context(), admin, filter)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *StaffHandler) ProvisionTeacher(c *gin.Context) {
	admin := h.currentUser(c)
	var body service.ProvisionTeacherInput
	if !h.bindJSON(c, &body, false) {
		return
	}
	res, err := h.svc.ProvisionTeacher(c.Request.Context(), admin, body, h.requestOriginBaseURL(c))
	h.writeJSON(c, http.StatusCreated, res, err)
}

func (h *StaffHandler) BatchImportTeachersCSV(c *gin.Context) {
	admin := h.currentUser(c)
	var body struct {
		CSVText string `json:"csvText"`
		DryRun  bool   `json:"dryRun"`
	}
	if !h.bindJSON(c, &body, false) {
		return
	}
	res, err := h.svc.BatchImportTeachersCSV(c.Request.Context(), admin, body.CSVText, body.DryRun, h.requestOriginBaseURL(c))
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *StaffHandler) ReissueInvite(c *gin.Context) {
	admin := h.currentUser(c)
	res, err := h.svc.ReissueInvite(c.Request.Context(), admin, c.Param("staffId"), h.requestOriginBaseURL(c))
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *StaffHandler) RevokeInvite(c *gin.Context) {
	admin := h.currentUser(c)
	revoked, err := h.svc.RevokeInvite(c.Request.Context(), admin, c.Param("staffId"))
	h.writeJSON(c, http.StatusOK, gin.H{"revokedCount": revoked}, err)
}

func (h *StaffHandler) GetHandoverPreview(c *gin.Context) {
	admin := h.currentUser(c)
	preview, err := h.svc.GetHandoverPreview(c.Request.Context(), admin, c.Param("staffId"))
	h.writeJSON(c, http.StatusOK, preview, err)
}

func (h *StaffHandler) OffboardTeacher(c *gin.Context) {
	admin := h.currentUser(c)
	var body service.OffboardTeacherInput
	if !h.bindJSON(c, &body, true) {
		return
	}
	res, err := h.svc.OffboardTeacher(c.Request.Context(), admin, c.Param("staffId"), body)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *StaffHandler) UpdateStaffRole(c *gin.Context) {
	admin := h.currentUser(c)
	var body struct {
		Role string `json:"role"`
	}
	if !h.bindJSON(c, &body, false) {
		return
	}
	updated, err := h.svc.UpdateStaffRole(c.Request.Context(), admin, c.Param("staffId"), body.Role)
	h.writeJSON(c, http.StatusOK, gin.H{"staff": updated}, err)
}
