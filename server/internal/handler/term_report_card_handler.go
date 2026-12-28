package handler

import (
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

// TermReportCardHandler exposes HTTP endpoints for term report cards across teacher, parent, and student roles.
type TermReportCardHandler struct {
	baseHandler
	svc *service.TermReportCardService
}

// NewTermReportCardHandler constructs a TermReportCardHandler.
func NewTermReportCardHandler(svc *service.TermReportCardService, authenticator *auth.Authenticator, isProd bool) *TermReportCardHandler {
	return &TermReportCardHandler{
		baseHandler: newBaseHandler(authenticator, isProd),
		svc:         svc,
	}
}

// RegisterRoutes mounts teacher/admin, parent, and student term report card endpoints.
func (h *TermReportCardHandler) RegisterRoutes(api *gin.RouterGroup) {
	teacherOrAdmin := h.authenticator.RequireAuth("teacher", "admin")
	parentOnly := h.authenticator.RequireAuth("parent")
	studentOnly := h.authenticator.RequireAuth("student")

	// Teacher / Admin report card management
	api.GET("/classes/:classId/report-cards", teacherOrAdmin, h.listClassReportCards)
	api.POST("/classes/:classId/report-cards/generate", teacherOrAdmin, h.generateClassReportCards)
	api.PUT("/classes/:classId/report-cards/:cardId", teacherOrAdmin, h.updateReportCardComment)
	api.POST("/classes/:classId/report-cards/:cardId/ai-draft", teacherOrAdmin, h.draftReportCardCommentAI)
	api.POST("/classes/:classId/report-cards/publish", teacherOrAdmin, h.publishReportCards)
	api.POST("/classes/:classId/report-cards/:cardId/recall", teacherOrAdmin, h.recallReportCard)

	// Parent read-only archive + acknowledgement receipt
	api.GET("/parent/children/:studentId/report-cards", parentOnly, h.listParentChildReportCards)
	api.POST("/parent/children/:studentId/report-cards/:cardId/acknowledge", parentOnly, h.acknowledgeParentReportCard)

	// Student read-only archive
	api.GET("/student/report-cards", studentOnly, h.listStudentOwnReportCards)
}

func (h *TermReportCardHandler) listClassReportCards(c *gin.Context) {
	user := h.currentUser(c)
	res, err := h.svc.ListClassReportCards(c.Request.Context(), user, c.Param("classId"), c.Query("termName"))
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *TermReportCardHandler) generateClassReportCards(c *gin.Context) {
	user := h.currentUser(c)
	var in service.GenerateTermReportCardsInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	res, err := h.svc.GenerateClassReportCards(c.Request.Context(), user, c.Param("classId"), in)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *TermReportCardHandler) updateReportCardComment(c *gin.Context) {
	user := h.currentUser(c)
	var in service.UpdateTermReportCardCommentInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	card, err := h.svc.UpdateReportCardComment(c.Request.Context(), user, c.Param("classId"), c.Param("cardId"), in)
	h.writeJSON(c, http.StatusOK, gin.H{"reportCard": card}, err)
}

func (h *TermReportCardHandler) draftReportCardCommentAI(c *gin.Context) {
	user := h.currentUser(c)
	draft, err := h.svc.DraftReportCardCommentAI(c.Request.Context(), user, c.Param("classId"), c.Param("cardId"))
	h.writeJSON(c, http.StatusOK, gin.H{"draft": draft}, err)
}

func (h *TermReportCardHandler) publishReportCards(c *gin.Context) {
	user := h.currentUser(c)
	var in service.PublishTermReportCardsInput
	if !h.bindJSON(c, &in, true) {
		return
	}
	res, err := h.svc.PublishReportCards(c.Request.Context(), user, c.Param("classId"), in)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *TermReportCardHandler) recallReportCard(c *gin.Context) {
	user := h.currentUser(c)
	card, err := h.svc.RecallReportCard(c.Request.Context(), user, c.Param("classId"), c.Param("cardId"))
	h.writeJSON(c, http.StatusOK, gin.H{"reportCard": card}, err)
}

func (h *TermReportCardHandler) listParentChildReportCards(c *gin.Context) {
	user := h.currentUser(c)
	cards, err := h.svc.ListParentChildReportCards(c.Request.Context(), user, c.Param("studentId"))
	h.writeJSON(c, http.StatusOK, gin.H{"reportCards": cards}, err)
}

func (h *TermReportCardHandler) acknowledgeParentReportCard(c *gin.Context) {
	user := h.currentUser(c)
	card, err := h.svc.AcknowledgeParentReportCard(c.Request.Context(), user, c.Param("studentId"), c.Param("cardId"))
	h.writeJSON(c, http.StatusOK, gin.H{"reportCard": card}, err)
}

func (h *TermReportCardHandler) listStudentOwnReportCards(c *gin.Context) {
	user := h.currentUser(c)
	cards, err := h.svc.ListStudentOwnReportCards(c.Request.Context(), user)
	h.writeJSON(c, http.StatusOK, gin.H{"reportCards": cards}, err)
}
