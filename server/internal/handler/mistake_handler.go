package handler

import (
	"net/http"
	"strconv"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

type MistakeHandler struct {
	svc           *service.MistakeService
	authenticator *auth.Authenticator
	isProd        bool
}

func NewMistakeHandler(svc *service.MistakeService, authenticator *auth.Authenticator, isProd bool) *MistakeHandler {
	return &MistakeHandler{svc: svc, authenticator: authenticator, isProd: isProd}
}

func (h *MistakeHandler) RegisterRoutes(api *gin.RouterGroup) {
	studentOnly := h.authenticator.RequireAuth("student")

	api.GET("/student/mistakes", studentOnly, h.listMistakes)
	api.GET("/student/mistakes/due", studentOnly, h.getDueMistakes)
	api.GET("/student/mistakes/review-stats", studentOnly, h.getReviewStats)
	api.POST("/student/mistakes", studentOnly, h.createMistake)
	api.POST("/student/mistakes/import-from-submission", studentOnly, h.importFromSubmission)
	api.POST("/student/mistakes/:id/review", studentOnly, h.reviewMistake)
	api.POST("/student/mistakes/:id/review/undo", studentOnly, h.undoReviewMistake)
	api.PUT("/student/mistakes/:id", studentOnly, h.updateMistake)
	api.DELETE("/student/mistakes/:id", studentOnly, h.deleteMistake)

	api.GET("/student/practice", studentOnly, h.listPractice)
	api.POST("/student/practice/:sessionId/submit", studentOnly, h.submitPractice)
}

func (h *MistakeHandler) listMistakes(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	dueParam := c.Query("dueOnly")
	items, err := h.svc.ListMistakes(c.Request.Context(), user, repository.MistakeFilter{
		Subject:       c.Query("subject"),
		MasteryStatus: c.Query("masteryStatus"),
		Difficulty:    c.Query("difficulty"),
		Q:             c.Query("q"),
		DueOnly:       dueParam == "1" || dueParam == "true",
	})
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, gin.H{"mistakes": items})
}

func (h *MistakeHandler) getDueMistakes(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	limit, _ := strconv.Atoi(c.Query("limit"))
	res, err := h.svc.GetDueMistakes(c.Request.Context(), user, limit)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, res)
}

func (h *MistakeHandler) getReviewStats(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	stats, err := h.svc.GetReviewStats(c.Request.Context(), user)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, stats)
}

func (h *MistakeHandler) createMistake(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in service.MistakeInput
	if err := apierror.BindJSON(c, &in, false); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	item, err := h.svc.CreateMistake(c.Request.Context(), user, in)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusCreated, gin.H{"mistake": item})
}

func (h *MistakeHandler) importFromSubmission(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in service.ImportMistakeFromSubmissionInput
	if err := apierror.BindJSON(c, &in, false); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	res, err := h.svc.ImportFromSubmission(c.Request.Context(), user, in)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusCreated, res)
}

func (h *MistakeHandler) reviewMistake(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in struct {
		Rating    int    `json:"rating"`
		ElapsedMs *int   `json:"elapsedMs"`
		Source    string `json:"source"`
	}
	if err := apierror.BindJSON(c, &in, false); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	res, err := h.svc.ReviewMistake(c.Request.Context(), user, c.Param("id"), in.Rating, in.ElapsedMs, in.Source)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, res)
}

func (h *MistakeHandler) undoReviewMistake(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in service.UndoReviewInput
	if err := apierror.BindJSON(c, &in, false); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	res, err := h.svc.UndoReviewMistake(c.Request.Context(), user, c.Param("id"), in)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, res)
}

func (h *MistakeHandler) updateMistake(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in service.MistakeInput
	if err := apierror.BindJSON(c, &in, false); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	item, err := h.svc.UpdateMistake(c.Request.Context(), user, c.Param("id"), in)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, gin.H{"mistake": item})
}

func (h *MistakeHandler) deleteMistake(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	if err := h.svc.DeleteMistake(c.Request.Context(), user, c.Param("id")); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, gin.H{"deleted": true})
}

func (h *MistakeHandler) listPractice(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	sessions, err := h.svc.ListPracticeSessions(c.Request.Context(), user, c.Query("mistakeId"))
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, gin.H{"sessions": sessions})
}

func (h *MistakeHandler) submitPractice(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in service.SubmitPracticeInput
	if err := apierror.BindJSON(c, &in, false); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	res, err := h.svc.SubmitPracticeSession(c.Request.Context(), user, c.Param("sessionId"), in)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, res)
}
