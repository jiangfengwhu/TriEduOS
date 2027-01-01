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

type MistakeHandler struct {
	baseHandler
	svc           *service.MistakeService
	governor      *middleware.AIGovernor
	idempotencyMW gin.HandlerFunc
}

func NewMistakeHandler(svc *service.MistakeService, authenticator *auth.Authenticator, isProd bool) *MistakeHandler {
	return &MistakeHandler{
		baseHandler: newBaseHandler(authenticator, isProd),
		svc:         svc,
	}
}

// SetGovernor attaches the multi-dimensional AI quota & concurrency governance middleware.
func (h *MistakeHandler) SetGovernor(gov *middleware.AIGovernor) {
	if h == nil {
		return
	}
	h.governor = gov
}

// SetIdempotencyMiddleware attaches the shared Idempotency-Key deduplication middleware.
func (h *MistakeHandler) SetIdempotencyMiddleware(mw gin.HandlerFunc) {
	if h == nil {
		return
	}
	h.idempotencyMW = mw
}

func (h *MistakeHandler) withIdempotency(authMW gin.HandlerFunc, target gin.HandlerFunc) []gin.HandlerFunc {
	if h.idempotencyMW != nil {
		return []gin.HandlerFunc{authMW, h.idempotencyMW, target}
	}
	return []gin.HandlerFunc{authMW, target}
}

func (h *MistakeHandler) governMiddleware(endpoint string) gin.HandlerFunc {
	return func(c *gin.Context) {
		if h.governor != nil {
			h.governor.Middleware(endpoint)(c)
			return
		}
		c.Next()
	}
}

func (h *MistakeHandler) RegisterRoutes(api *gin.RouterGroup) {
	studentOnly := h.authenticator.RequireAuth("student")

	api.GET("/student/mistakes", studentOnly, h.listMistakes)
	api.GET("/student/mistakes/due", studentOnly, h.getDueMistakes)
	api.GET("/student/mistakes/review-stats", studentOnly, h.getReviewStats)
	api.POST("/student/mistakes", h.withIdempotency(studentOnly, h.createMistake)...)
	api.POST("/student/mistakes/import-from-submission", studentOnly, h.importFromSubmission)
	api.POST("/student/mistakes/:id/review", h.withIdempotency(studentOnly, h.reviewMistake)...)
	api.POST("/student/mistakes/:id/review/undo", studentOnly, h.undoReviewMistake)
	api.PUT("/student/mistakes/:id", studentOnly, h.updateMistake)
	api.DELETE("/student/mistakes/:id", studentOnly, h.deleteMistake)

	api.GET("/student/practice", studentOnly, h.listPractice)
	api.POST("/student/practice/:sessionId/submit", studentOnly, h.governMiddleware("student.practice.submit"), h.submitPractice)
}

func (h *MistakeHandler) listMistakes(c *gin.Context) {
	user := h.currentUser(c)
	dueParam := c.Query("dueOnly")
	page, err := h.svc.ListMistakesPage(c.Request.Context(), user, repository.MistakeFilter{
		Subject:       c.Query("subject"),
		MasteryStatus: c.Query("masteryStatus"),
		Difficulty:    c.Query("difficulty"),
		Q:             c.Query("q"),
		DueOnly:       dueParam == "1" || dueParam == "true",
		Limit:         parsePositiveIntQuery(c, "limit", 0),
		Offset:        parseNonNegativeIntQuery(c, "offset", 0),
		Cursor:        strings.TrimSpace(c.Query("cursor")),
	})
	h.writeJSON(c, http.StatusOK, page, err)
}

func extractRequestTimezone(c *gin.Context) string {
	if tz := c.Query("tz"); tz != "" {
		return tz
	}
	if tz := c.GetHeader("X-Timezone"); tz != "" {
		return tz
	}
	return c.GetHeader("X-Client-Timezone")
}

func (h *MistakeHandler) getDueMistakes(c *gin.Context) {
	user := h.currentUser(c)
	limit := parseIntQuery(c, "limit", 0)
	res, err := h.svc.GetDueMistakes(c.Request.Context(), user, limit, extractRequestTimezone(c))
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *MistakeHandler) getReviewStats(c *gin.Context) {
	user := h.currentUser(c)
	stats, err := h.svc.GetReviewStats(c.Request.Context(), user, extractRequestTimezone(c))
	h.writeJSON(c, http.StatusOK, stats, err)
}

func (h *MistakeHandler) createMistake(c *gin.Context) {
	user := h.currentUser(c)
	var in service.MistakeInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	item, err := h.svc.CreateMistake(c.Request.Context(), user, in)
	h.writeJSON(c, http.StatusCreated, gin.H{"mistake": item}, err)
}

func (h *MistakeHandler) importFromSubmission(c *gin.Context) {
	user := h.currentUser(c)
	var in service.ImportMistakeFromSubmissionInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	res, err := h.svc.ImportFromSubmission(c.Request.Context(), user, in)
	h.writeJSON(c, http.StatusCreated, res, err)
}

func (h *MistakeHandler) reviewMistake(c *gin.Context) {
	user := h.currentUser(c)
	var in struct {
		Rating    int    `json:"rating"`
		ElapsedMs *int   `json:"elapsedMs"`
		Source    string `json:"source"`
	}
	if !h.bindJSON(c, &in, false) {
		return
	}
	res, err := h.svc.ReviewMistake(c.Request.Context(), user, c.Param("id"), in.Rating, in.ElapsedMs, in.Source)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *MistakeHandler) undoReviewMistake(c *gin.Context) {
	user := h.currentUser(c)
	var in service.UndoReviewInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	res, err := h.svc.UndoReviewMistake(c.Request.Context(), user, c.Param("id"), in)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *MistakeHandler) updateMistake(c *gin.Context) {
	user := h.currentUser(c)
	var in service.UpdateMistakeInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	item, err := h.svc.UpdateMistake(c.Request.Context(), user, c.Param("id"), in)
	h.writeJSON(c, http.StatusOK, gin.H{"mistake": item}, err)
}

func (h *MistakeHandler) deleteMistake(c *gin.Context) {
	user := h.currentUser(c)
	err := h.svc.DeleteMistake(c.Request.Context(), user, c.Param("id"))
	h.writeJSON(c, http.StatusOK, gin.H{"deleted": true}, err)
}

func (h *MistakeHandler) listPractice(c *gin.Context) {
	user := h.currentUser(c)
	sessions, err := h.svc.ListPracticeSessions(c.Request.Context(), user, c.Query("mistakeId"))
	h.writeJSON(c, http.StatusOK, gin.H{"sessions": sessions}, err)
}

func (h *MistakeHandler) submitPractice(c *gin.Context) {
	user := h.currentUser(c)
	var in service.SubmitPracticeInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	res, err := h.svc.SubmitPracticeSession(c.Request.Context(), user, c.Param("sessionId"), in)
	h.writeJSON(c, http.StatusOK, res, err)
}
