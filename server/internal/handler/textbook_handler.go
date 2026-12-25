package handler

import (
	"net/http"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

type TextbookHandler struct {
	svc           *service.TextbookService
	authenticator *auth.Authenticator
	isProd        bool
}

func NewTextbookHandler(svc *service.TextbookService, authenticator *auth.Authenticator, isProd bool) *TextbookHandler {
	return &TextbookHandler{svc: svc, authenticator: authenticator, isProd: isProd}
}

func (h *TextbookHandler) RegisterRoutes(api *gin.RouterGroup) {
	anyAuth := h.authenticator.RequireAuth()
	teacherOrAdmin := h.authenticator.RequireAuth("teacher", "admin")
	studentOnly := h.authenticator.RequireAuth("student")

	// Regional Textbooks & Bindings
	api.GET("/textbooks/regions", anyAuth, h.listRegions)
	api.GET("/textbooks/bindings", anyAuth, h.listBindings)
	api.POST("/textbooks/bindings", teacherOrAdmin, h.upsertBinding)
	api.DELETE("/textbooks/bindings/:id", teacherOrAdmin, h.deleteBinding)
	api.GET("/textbooks", anyAuth, h.listTextbooks)
	api.GET("/textbooks/:id", anyAuth, h.getTextbookDetail)

	// Student Textbook Reading Progress & Bookmarks
	api.GET("/student/textbooks/:id/progress", studentOnly, h.getStudentTextbookProgress)
	api.PUT("/student/textbooks/:textbookId/chapters/:chapterId/progress", studentOnly, h.upsertStudentChapterProgress)

	// Knowledge Graph DAG + BKT & License-Gated OER Bank
	api.GET("/student/knowledge-graph", studentOnly, h.getStudentKnowledgeGraph)
	api.POST("/knowledge-graph/edges", teacherOrAdmin, h.createKnowledgeEdge)
	api.GET("/oer/sources", anyAuth, h.listOERSources)
	api.POST("/oer/import", teacherOrAdmin, h.importOERSource)
	api.GET("/oer/questions", anyAuth, h.listOERQuestions)
	api.POST("/oer/questions/:id/attempt", studentOnly, h.attemptOERQuestion)

	// BYOD Documents & PDF Annotations
	api.GET("/documents", anyAuth, h.listDocuments)
	api.POST("/documents/parse", teacherOrAdmin, h.parseDocument)
	api.POST("/documents/reparse", teacherOrAdmin, h.reparseDocument)
	api.GET("/documents/:id", anyAuth, h.getDocumentDetail)
	api.DELETE("/documents/:id", teacherOrAdmin, h.deleteDocument)
	api.POST("/documents/:id/annotations", anyAuth, h.createAnnotation)
	api.DELETE("/documents/:id/annotations/:annotationId", anyAuth, h.deleteAnnotation)
}

func (h *TextbookHandler) listRegions(c *gin.Context) {
	regions, err := h.svc.ListRegions(c.Request.Context())
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, gin.H{"regions": regions})
}

func (h *TextbookHandler) listBindings(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	bindings, err := h.svc.ListBindings(c.Request.Context(), user, c.Query("classId"), c.Query("studentId"))
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, gin.H{"bindings": bindings})
}

func (h *TextbookHandler) upsertBinding(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in service.UpsertTextbookBindingInput
	if err := apierror.BindJSON(c, &in, false); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	binding, err := h.svc.UpsertBinding(c.Request.Context(), user, in)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusCreated, gin.H{"binding": binding})
}

func (h *TextbookHandler) deleteBinding(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	if err := h.svc.DeleteBinding(c.Request.Context(), user, c.Param("id")); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, gin.H{"deleted": true})
}

func (h *TextbookHandler) listTextbooks(c *gin.Context) {
	grade, _ := strconv.Atoi(c.Query("grade"))
	schoolSys := c.Query("school_system")
	if schoolSys == "" {
		schoolSys = c.Query("schoolSystem")
	}
	items, facets, err := h.svc.ListTextbooks(c.Request.Context(), repository.TextbookFilter{
		Region:       c.Query("region"),
		Stage:        c.Query("stage"),
		SchoolSystem: schoolSys,
		Grade:        grade,
		Semester:     c.Query("semester"),
		Subject:      c.Query("subject"),
		Publisher:    c.Query("publisher"),
		Q:            c.Query("q"),
	})
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, gin.H{"textbooks": items, "facets": facets})
}

func (h *TextbookHandler) getTextbookDetail(c *gin.Context) {
	detail, err := h.svc.GetTextbookDetail(c.Request.Context(), c.Param("id"))
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, detail)
}

func (h *TextbookHandler) getStudentTextbookProgress(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	res, err := h.svc.GetStudentTextbookProgress(c.Request.Context(), user, c.Param("id"))
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, res)
}

func (h *TextbookHandler) upsertStudentChapterProgress(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in service.UpsertChapterProgressInput
	if err := apierror.BindJSON(c, &in, false); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	prog, err := h.svc.UpsertStudentChapterProgress(c.Request.Context(), user, c.Param("textbookId"), c.Param("chapterId"), in)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, gin.H{"progress": prog})
}

func (h *TextbookHandler) getStudentKnowledgeGraph(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	res, err := h.svc.GetStudentKnowledgeGraph(c.Request.Context(), user, c.Query("subject"))
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, res)
}

func (h *TextbookHandler) createKnowledgeEdge(c *gin.Context) {
	var in service.CreateKnowledgeEdgeInput
	if err := apierror.BindJSON(c, &in, false); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	edge, err := h.svc.CreateKnowledgeEdge(c.Request.Context(), in)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusCreated, gin.H{"edge": edge})
}

func (h *TextbookHandler) listOERSources(c *gin.Context) {
	sources, err := h.svc.ListOERSources(c.Request.Context())
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, gin.H{"sources": sources})
}

func (h *TextbookHandler) importOERSource(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in service.ImportOERSourceInput
	if err := apierror.BindJSON(c, &in, false); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	res, err := h.svc.ImportOERSource(c.Request.Context(), user, in)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusCreated, res)
}

func (h *TextbookHandler) listOERQuestions(c *gin.Context) {
	subj := c.Query("subjectCode")
	if subj == "" {
		subj = c.Query("subject")
	}
	qs, err := h.svc.ListOERQuestions(c.Request.Context(), subj, c.Query("difficulty"), c.Query("knowledgeNodeId"))
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, gin.H{"questions": qs})
}

func (h *TextbookHandler) attemptOERQuestion(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in service.AttemptOERQuestionInput
	if err := apierror.BindJSON(c, &in, false); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	res, err := h.svc.AttemptOERQuestion(c.Request.Context(), user, c.Param("id"), in)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, res)
}

func (h *TextbookHandler) listDocuments(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var r2Keys []string
	if raw := strings.TrimSpace(c.Query("r2Keys")); raw != "" {
		for _, k := range strings.Split(raw, ",") {
			if t := strings.TrimSpace(k); t != "" {
				r2Keys = append(r2Keys, t)
			}
		}
	}
	docs, err := h.svc.ListDocuments(c.Request.Context(), user, c.Query("textbookId"), c.Query("chapterId"), c.Query("sourceType"), r2Keys)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, gin.H{"documents": docs})
}

func (h *TextbookHandler) parseDocument(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in service.ParseDocumentInput
	if err := apierror.BindJSON(c, &in, false); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	detail, err := h.svc.RegisterAndParseDocument(c.Request.Context(), user, in)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusCreated, detail)
}

func (h *TextbookHandler) reparseDocument(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in service.ParseDocumentInput
	if err := apierror.BindJSON(c, &in, false); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	detail, err := h.svc.RegisterAndParseDocument(c.Request.Context(), user, in)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, detail)
}

func (h *TextbookHandler) getDocumentDetail(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	detail, err := h.svc.GetDocumentDetail(c.Request.Context(), user, c.Param("id"))
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, detail)
}

func (h *TextbookHandler) deleteDocument(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	if err := h.svc.DeleteDocument(c.Request.Context(), user, c.Param("id")); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, gin.H{"deleted": true})
}

func (h *TextbookHandler) createAnnotation(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in service.CreateAnnotationInput
	if err := apierror.BindJSON(c, &in, false); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	ann, err := h.svc.CreateAnnotation(c.Request.Context(), user, c.Param("id"), in)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusCreated, gin.H{"annotation": ann})
}

func (h *TextbookHandler) deleteAnnotation(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	if err := h.svc.DeleteAnnotation(c.Request.Context(), user, c.Param("id"), c.Param("annotationId")); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, gin.H{"deleted": true})
}
