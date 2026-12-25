package handler

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

type AIHandler struct {
	svc           *service.AIService
	authenticator *auth.Authenticator
	isProd        bool
}

func NewAIHandler(svc *service.AIService, authenticator *auth.Authenticator, isProd bool) *AIHandler {
	return &AIHandler{
		svc:           svc,
		authenticator: authenticator,
		isProd:        isProd,
	}
}

func (h *AIHandler) RegisterRoutes(api *gin.RouterGroup) {
	optionalAuth := h.authenticator.OptionalAuth()
	teacherOrAdmin := h.authenticator.RequireAuth("teacher", "admin")
	studentOnly := h.authenticator.RequireAuth("student")
	parentOnly := h.authenticator.RequireAuth("parent")
	msgRoles := h.authenticator.RequireAuth("parent", "teacher", "admin")

	// Core AI provider discovery, connectivity check, and general chat (JSON + SSE)
	api.GET("/ai/providers", h.listProviders)
	api.POST("/ai/test", h.testConnection)
	api.POST("/ai/chat", optionalAuth, h.chat)

	// Teacher AI endpoints
	api.POST("/teacher/lesson-plans/generate", teacherOrAdmin, h.generateLessonPlan)
	api.POST("/teacher/assignments/generate", teacherOrAdmin, h.generateAssignment)
	api.POST("/submissions/:submissionId/ai-grade", teacherOrAdmin, h.aiGradeSubmission)

	// Student Mistake Photo Vision & Targeted Practice
	api.POST("/student/mistakes/recognize-photo", studentOnly, h.recognizeMistakePhoto)
	api.POST("/student/mistakes/:id/practice", studentOnly, h.generateMistakePractice)
	api.POST("/student/textbooks/:textbookId/chapters/:chapterId/practice", studentOnly, h.generateChapterPractice)

	// Student Socratic AI Tutor (CRUD + JSON/SSE message turn + Mastery Variant Self-Check)
	api.GET("/student/tutor/sessions", studentOnly, h.listTutorSessions)
	api.POST("/student/tutor/sessions", studentOnly, h.createTutorSession)
	api.GET("/student/tutor/sessions/:id", studentOnly, h.getTutorSessionDetail)
	api.POST("/student/tutor/sessions/:id/messages", studentOnly, h.sendTutorMessage)
	api.POST("/student/tutor/sessions/:id/mastery-check", studentOnly, h.createTutorMasteryCheck)
	api.POST("/student/tutor/sessions/:id/mastery-check/:practiceId/submit", studentOnly, h.submitTutorMasteryCheck)
	api.DELETE("/student/tutor/sessions/:id", studentOnly, h.deleteTutorSession)

	// Parent Weekly Report AI Generation & Home-School Message AI Translation
	api.POST("/parent/children/:studentId/reports/generate", parentOnly, h.generateParentWeeklyReport)
	api.POST("/messages/:messageId/translate", msgRoles, h.translateMessage)

	// Document OCR Page Recognition & Persistence
	api.POST("/documents/:id/ocr-page", teacherOrAdmin, h.submitDocumentOCRPage)
}

func wantsSSEStream(c *gin.Context, streamFlag bool) bool {
	if streamFlag {
		return true
	}
	return strings.Contains(strings.ToLower(c.GetHeader("Accept")), "text/event-stream")
}

type sseWriter struct {
	c       *gin.Context
	flusher http.Flusher
}

func beginSSE(c *gin.Context) *sseWriter {
	c.Header("Content-Type", "text/event-stream; charset=utf-8")
	c.Header("Cache-Control", "no-cache, no-transform")
	c.Header("Connection", "keep-alive")
	c.Header("X-Accel-Buffering", "no")
	c.Status(http.StatusOK)

	flusher, _ := c.Writer.(http.Flusher)
	if flusher != nil {
		flusher.Flush()
	}
	return &sseWriter{c: c, flusher: flusher}
}

func (w *sseWriter) send(event string, payload any) {
	if w.c.Request.Context().Err() != nil {
		return
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return
	}
	_, _ = fmt.Fprintf(w.c.Writer, "event: %s\ndata: %s\n\n", event, string(raw))
	if w.flusher != nil {
		w.flusher.Flush()
	}
}

// ==================== Core AI Handlers ====================

func (h *AIHandler) listProviders(c *gin.Context) {
	c.JSON(http.StatusOK, h.svc.ListProviders())
}

func (h *AIHandler) testConnection(c *gin.Context) {
	var in ai.TestConnectionRequest
	if err := apierror.BindJSON(c, &in, false); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	res, err := h.svc.TestConnection(c.Request.Context(), in)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	if !res.OK {
		errMsg := strings.TrimSpace(res.Error)
		if errMsg == "" {
			errMsg = "AI provider connection test failed"
		}
		apierror.WriteError(c, apierror.BadRequest("AI_CONNECTION_FAILED", errMsg), h.isProd)
		return
	}
	c.JSON(http.StatusOK, res)
}

func (h *AIHandler) chat(c *gin.Context) {
	var in ai.ChatRequest
	if err := apierror.BindJSON(c, &in, false); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}

	user, _ := auth.CurrentUser(c)
	prep, err := h.svc.PrepareChat(c.Request.Context(), user, in)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}

	if wantsSSEStream(c, in.Stream) {
		sse := beginSSE(c)
		resp, err := h.svc.ChatStream(c.Request.Context(), prep, func(delta string) {
			sse.send("delta", gin.H{"delta": delta})
		})
		if err != nil {
			sse.send("error", gin.H{"error": gin.H{
				"code":    "AI_ERROR",
				"message": ai.SanitizeSecret(err.Error(), in.APIKey),
			}})
			return
		}
		sse.send("done", resp)
		return
	}

	resp, err := h.svc.Chat(c.Request.Context(), prep)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, resp)
}

// ==================== Teacher AI Handlers ====================

func (h *AIHandler) generateLessonPlan(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in ai.GenerateLessonPlanInput
	if err := apierror.BindJSON(c, &in, false); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	res, err := h.svc.GenerateLessonPlan(c.Request.Context(), user, in)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, res)
}

func (h *AIHandler) generateAssignment(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in ai.GenerateAssignmentInput
	if err := apierror.BindJSON(c, &in, false); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	res, err := h.svc.GenerateAssignment(c.Request.Context(), user, in)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, res)
}

func (h *AIHandler) aiGradeSubmission(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in ai.RequestProviderConfig
	if err := apierror.BindJSON(c, &in, true); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	suggestion, err := h.svc.GenerateSubmissionAIGrade(c.Request.Context(), user, c.Param("submissionId"), in)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, gin.H{"suggestion": suggestion})
}

// ==================== Student Mistake & Practice AI Handlers ====================

func (h *AIHandler) recognizeMistakePhoto(c *gin.Context) {
	var in ai.RecognizeMistakePhotoInput
	if err := apierror.BindJSON(c, &in, false); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	res := h.svc.RecognizeMistakePhoto(c.Request.Context(), in)
	c.JSON(http.StatusOK, res)
}

func (h *AIHandler) generateMistakePractice(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in service.GeneratePracticeRequest
	if err := apierror.BindJSON(c, &in, true); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	res, err := h.svc.GenerateMistakePractice(c.Request.Context(), user, c.Param("id"), in)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusCreated, res)
}

func (h *AIHandler) generateChapterPractice(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in service.GeneratePracticeRequest
	if err := apierror.BindJSON(c, &in, true); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	res, err := h.svc.GenerateChapterPractice(c.Request.Context(), user, c.Param("textbookId"), c.Param("chapterId"), in)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusCreated, res)
}

// ==================== Student Socratic Tutor Handlers ====================

func (h *AIHandler) listTutorSessions(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	sessions, err := h.svc.ListTutorSessions(c.Request.Context(), user)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, gin.H{"sessions": sessions})
}

func (h *AIHandler) createTutorSession(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in service.CreateTutorSessionInput
	if err := apierror.BindJSON(c, &in, true); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	detail, err := h.svc.CreateTutorSession(c.Request.Context(), user, in)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusCreated, detail)
}

func (h *AIHandler) getTutorSessionDetail(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	detail, err := h.svc.GetTutorSessionDetail(c.Request.Context(), user, c.Param("id"))
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, detail)
}

func (h *AIHandler) sendTutorMessage(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in service.SendTutorMessageInput
	if err := apierror.BindJSON(c, &in, false); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}

	turn, err := h.svc.PrepareTutorTurn(c.Request.Context(), user, c.Param("id"), in)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}

	if wantsSSEStream(c, in.Stream) {
		sse := beginSSE(c)
		resp, err := h.svc.SendTutorMessageStream(c.Request.Context(), user, turn, func(delta string) {
			sse.send("delta", gin.H{"delta": delta})
		})
		if err != nil {
			sse.send("error", gin.H{"error": gin.H{
				"code":    "AI_ERROR",
				"message": ai.SanitizeSecret(err.Error(), in.APIKey),
			}})
			return
		}
		sse.send("done", resp)
		return
	}

	resp, err := h.svc.SendTutorMessage(c.Request.Context(), user, turn)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusCreated, resp)
}

func (h *AIHandler) deleteTutorSession(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	if err := h.svc.DeleteTutorSession(c.Request.Context(), user, c.Param("id")); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, gin.H{"deleted": true})
}

func (h *AIHandler) createTutorMasteryCheck(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in service.TutorMasteryCheckRequest
	if err := apierror.BindJSON(c, &in, true); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	res, err := h.svc.GenerateTutorMasteryCheck(c.Request.Context(), user, c.Param("id"), in)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusCreated, res)
}

func (h *AIHandler) submitTutorMasteryCheck(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in service.SubmitTutorMasteryCheckRequest
	if err := apierror.BindJSON(c, &in, false); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	res, err := h.svc.SubmitTutorMasteryCheck(c.Request.Context(), user, c.Param("id"), c.Param("practiceId"), in)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, res)
}

// ==================== Parent & Messaging AI Handlers ====================

func (h *AIHandler) generateParentWeeklyReport(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in service.GenerateWeeklyReportInput
	if err := apierror.BindJSON(c, &in, true); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	report, err := h.svc.GenerateParentWeeklyReport(c.Request.Context(), user, c.Param("studentId"), in)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusCreated, gin.H{"report": report})
}

func (h *AIHandler) translateMessage(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in service.TranslateMessageInput
	if err := apierror.BindJSON(c, &in, false); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	res, err := h.svc.TranslateMessage(c.Request.Context(), user, c.Param("messageId"), in)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, res)
}

// ==================== Document OCR Handler ====================

func (h *AIHandler) submitDocumentOCRPage(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in service.SubmitOCRPageInput
	if err := apierror.BindJSON(c, &in, false); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	detail, err := h.svc.SubmitDocumentOCRPage(c.Request.Context(), user, c.Param("id"), in)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, detail)
}
