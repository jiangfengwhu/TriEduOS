package handler

import (
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

// BehaviorHandler serves classroom behavior rules, awarding, class summary, and parent child behavior endpoints.
type BehaviorHandler struct {
	baseHandler
	behaviorSvc *service.BehaviorService
}

func NewBehaviorHandler(behaviorSvc *service.BehaviorService, authenticator *auth.Authenticator, isProduction bool) *BehaviorHandler {
	return &BehaviorHandler{
		baseHandler: newBaseHandler(authenticator, isProduction),
		behaviorSvc: behaviorSvc,
	}
}

func (h *BehaviorHandler) RegisterRoutes(api *gin.RouterGroup) {
	api.GET("/classes/:classId/behavior/rules", h.authenticator.RequireAuth("teacher", "admin"), h.ListRules)
	api.POST("/classes/:classId/behavior/rules", h.authenticator.RequireAuth("teacher", "admin"), h.CreateRule)
	api.DELETE("/classes/:classId/behavior/rules/:ruleId", h.authenticator.RequireAuth("teacher", "admin"), h.DeleteRule)
	api.GET("/classes/:classId/behavior/summary", h.authenticator.RequireAuth("teacher", "admin"), h.GetClassSummary)
	api.POST("/classes/:classId/behavior/award", h.authenticator.RequireAuth("teacher", "admin"), h.AwardBehavior)

	// Parent read-only endpoint strictly scoped to bound child
	api.GET("/parent/children/:studentId/behavior", h.authenticator.RequireAuth("parent"), h.ListParentChildBehavior)
	api.POST("/parent/children/:studentId/encouragements", h.authenticator.RequireAuth("parent"), h.CreateParentEncouragement)
	api.DELETE("/parent/children/:studentId/encouragements/:id", h.authenticator.RequireAuth("parent"), h.DeleteParentEncouragement)

	// Student read-only growth journal endpoint strictly scoped to authenticated student
	api.GET("/student/encouragements", h.authenticator.RequireAuth("student"), h.ListStudentEncouragements)
}

func (h *BehaviorHandler) ListRules(c *gin.Context) {
	user := h.currentUser(c)
	rules, err := h.behaviorSvc.ListRules(c.Request.Context(), user, c.Param("classId"))
	h.writeJSON(c, http.StatusOK, gin.H{"rules": rules}, err)
}

func (h *BehaviorHandler) CreateRule(c *gin.Context) {
	user := h.currentUser(c)
	var body service.CreateBehaviorRuleInput
	if !h.bindJSON(c, &body, false) {
		return
	}
	rule, err := h.behaviorSvc.CreateRule(c.Request.Context(), user, c.Param("classId"), body)
	h.writeJSON(c, http.StatusCreated, gin.H{"rule": rule}, err)
}

func (h *BehaviorHandler) DeleteRule(c *gin.Context) {
	user := h.currentUser(c)
	err := h.behaviorSvc.DeleteRule(c.Request.Context(), user, c.Param("classId"), c.Param("ruleId"))
	h.writeJSON(c, http.StatusOK, gin.H{"deleted": true}, err)
}

func (h *BehaviorHandler) GetClassSummary(c *gin.Context) {
	user := h.currentUser(c)
	limit := parseIntQuery(c, "limit", 50)
	res, err := h.behaviorSvc.GetClassSummary(c.Request.Context(), user, c.Param("classId"), limit)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *BehaviorHandler) AwardBehavior(c *gin.Context) {
	user := h.currentUser(c)
	var body service.AwardBehaviorInput
	if !h.bindJSON(c, &body, false) {
		return
	}
	logs, err := h.behaviorSvc.AwardBehavior(c.Request.Context(), user, c.Param("classId"), body)
	h.writeJSON(c, http.StatusCreated, gin.H{"logs": logs}, err)
}

func (h *BehaviorHandler) ListParentChildBehavior(c *gin.Context) {
	user := h.currentUser(c)
	limit := parseIntQuery(c, "limit", 30)
	res, err := h.behaviorSvc.ListParentChildBehavior(c.Request.Context(), user, c.Param("studentId"), limit)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *BehaviorHandler) CreateParentEncouragement(c *gin.Context) {
	user := h.currentUser(c)
	var body service.CreateParentEncouragementInput
	if !h.bindJSON(c, &body, false) {
		return
	}
	res, err := h.behaviorSvc.CreateOrUpdateParentEncouragement(c.Request.Context(), user, c.Param("studentId"), body)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *BehaviorHandler) DeleteParentEncouragement(c *gin.Context) {
	user := h.currentUser(c)
	res, err := h.behaviorSvc.DeleteParentEncouragement(c.Request.Context(), user, c.Param("studentId"), c.Param("id"))
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *BehaviorHandler) ListStudentEncouragements(c *gin.Context) {
	user := h.currentUser(c)
	limit := parseIntQuery(c, "limit", 20)
	res, err := h.behaviorSvc.ListStudentEncouragements(c.Request.Context(), user, limit)
	h.writeJSON(c, http.StatusOK, res, err)
}
