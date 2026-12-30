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
	baseHandler
	svc *service.TextbookService
}

func NewTextbookHandler(svc *service.TextbookService, authenticator *auth.Authenticator, isProd bool) *TextbookHandler {
	return &TextbookHandler{
		baseHandler: newBaseHandler(authenticator, isProd),
		svc:         svc,
	}
}

func (h *TextbookHandler) RegisterRoutes(api *gin.RouterGroup) {
	anyAuth := h.authenticator.RequireAuth()
	teacherOrAdmin := h.authenticator.RequireAuth("teacher", "admin")
	adminOnly := h.authenticator.RequireAuth("admin")
	studentOnly := h.authenticator.RequireAuth("student")

	// Regional Textbooks & Bindings
	api.GET("/textbooks/regions", anyAuth, h.listRegions)
	api.GET("/textbooks/workbench", anyAuth, h.listWorkbenchTextbooks)
	api.POST("/textbooks/workbench", anyAuth, h.addWorkbenchTextbooks)
	api.DELETE("/textbooks/workbench/:textbookId", anyAuth, h.removeWorkbenchTextbook)
	api.GET("/textbooks/bindings", anyAuth, h.listBindings)
	api.POST("/textbooks/bindings", teacherOrAdmin, h.upsertBinding)
	api.DELETE("/textbooks/bindings/:id", teacherOrAdmin, h.deleteBinding)
	api.GET("/textbooks", anyAuth, h.listTextbooks)
	api.POST("/textbooks/custom", teacherOrAdmin, h.createCustomTextbook)
	api.DELETE("/textbooks/custom/:id", teacherOrAdmin, h.deleteCustomTextbook)
	api.GET("/textbooks/:id", anyAuth, h.getTextbookDetail)
	api.PATCH("/textbooks/:id/chapters", teacherOrAdmin, h.updateTextbookChapters)
	api.GET("/textbooks/:id/pdf", anyAuth, h.serveTextbookPDF)
	api.HEAD("/textbooks/:id/pdf", anyAuth, h.serveTextbookPDF)
	api.POST("/textbooks/:id/open-reader", anyAuth, h.openTextbookReader)

	// Student Textbook Reading Progress & Bookmarks
	api.GET("/student/textbooks/:id/progress", studentOnly, h.getStudentTextbookProgress)
	api.PUT("/student/textbooks/:textbookId/chapters/:chapterId/progress", studentOnly, h.upsertStudentChapterProgress)

	// Knowledge Graph DAG + BKT & License-Gated OER Bank
	api.GET("/student/knowledge-graph", studentOnly, h.getStudentKnowledgeGraph)
	api.POST("/knowledge-graph/edges", adminOnly, h.createKnowledgeEdge)
	api.GET("/oer/sources", anyAuth, h.listOERSources)
	api.POST("/oer/import", adminOnly, h.importOERSource)
	api.GET("/oer/questions", anyAuth, h.listOERQuestions)
	api.POST("/oer/questions/:id/attempt", studentOnly, h.attemptOERQuestion)

	// BYOD Documents & PDF Annotations
	api.GET("/documents", anyAuth, h.listDocuments)
	api.POST("/documents/parse", teacherOrAdmin, h.parseDocument)
	api.POST("/documents/reparse", teacherOrAdmin, h.reparseDocument)
	api.GET("/documents/:id", anyAuth, h.getDocumentDetail)
	api.GET("/documents/:id/chunks", anyAuth, h.listDocumentChunks)
	api.DELETE("/documents/:id", teacherOrAdmin, h.deleteDocument)
	api.POST("/documents/:id/annotations", anyAuth, h.createAnnotation)
	api.PATCH("/documents/:id/annotations/:annotationId", anyAuth, h.updateAnnotation)
	api.DELETE("/documents/:id/annotations/:annotationId", anyAuth, h.deleteAnnotation)
}

func (h *TextbookHandler) guardSandboxRead(c *gin.Context) (isSandbox bool, aborted bool) {
	user := h.currentUser(c)
	if user == nil || !user.IsSandbox {
		return false, false
	}
	if strings.TrimSpace(user.SchoolID) != auth.SandboxSchoolID {
		h.writeError(c, apierror.Forbidden("SANDBOX_TENANT_FORBIDDEN", "Sandbox session cannot access non-sandbox school resources"))
		return true, true
	}
	return true, false
}

func (h *TextbookHandler) listRegions(c *gin.Context) {
	user := h.currentUser(c)
	schoolID := ""
	if user != nil {
		schoolID = user.SchoolID
	}
	regions, err := h.svc.ListRegionsForSchool(c.Request.Context(), schoolID)
	h.writeJSON(c, http.StatusOK, gin.H{"regions": regions}, err)
}

func (h *TextbookHandler) listWorkbenchTextbooks(c *gin.Context) {
	if isSandbox, aborted := h.guardSandboxRead(c); aborted {
		return
	} else if isSandbox {
		c.JSON(http.StatusOK, gin.H{"items": []any{}, "total": 0})
		return
	}
	user := h.currentUser(c)
	items, err := h.svc.ListWorkbenchTextbooks(c.Request.Context(), user, c.Query("studentId"))
	h.writeJSON(c, http.StatusOK, gin.H{"items": items, "total": len(items)}, err)
}

func (h *TextbookHandler) addWorkbenchTextbooks(c *gin.Context) {
	user := h.currentUser(c)
	var in service.AddWorkbenchTextbooksInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	added, err := h.svc.AddWorkbenchTextbooks(c.Request.Context(), user, in)
	var first any
	if len(added) > 0 {
		first = added[0]
	}
	h.writeJSON(c, http.StatusCreated, gin.H{"added": added, "item": first}, err)
}

func (h *TextbookHandler) removeWorkbenchTextbook(c *gin.Context) {
	user := h.currentUser(c)
	tid := c.Param("textbookId")
	err := h.svc.RemoveWorkbenchTextbook(c.Request.Context(), user, tid)
	h.writeJSON(c, http.StatusOK, gin.H{"deleted": true, "textbookId": tid}, err)
}

func (h *TextbookHandler) listBindings(c *gin.Context) {
	if isSandbox, aborted := h.guardSandboxRead(c); aborted {
		return
	} else if isSandbox {
		c.JSON(http.StatusOK, gin.H{"bindings": []any{}})
		return
	}
	user := h.currentUser(c)
	bindings, err := h.svc.ListBindings(c.Request.Context(), user, c.Query("classId"), c.Query("studentId"))
	h.writeJSON(c, http.StatusOK, gin.H{"bindings": bindings}, err)
}

func (h *TextbookHandler) upsertBinding(c *gin.Context) {
	user := h.currentUser(c)
	var in service.UpsertTextbookBindingInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	binding, err := h.svc.UpsertBinding(c.Request.Context(), user, in)
	h.writeJSON(c, http.StatusCreated, gin.H{"binding": binding}, err)
}

func (h *TextbookHandler) deleteBinding(c *gin.Context) {
	user := h.currentUser(c)
	err := h.svc.DeleteBinding(c.Request.Context(), user, c.Param("id"))
	h.writeJSON(c, http.StatusOK, gin.H{"deleted": true}, err)
}

func (h *TextbookHandler) listTextbooks(c *gin.Context) {
	if isSandbox, aborted := h.guardSandboxRead(c); aborted {
		return
	} else if isSandbox {
		c.JSON(http.StatusOK, gin.H{"textbooks": []any{}, "facets": gin.H{}})
		return
	}
	grade := parseIntQuery(c, "grade", 0)
	schoolSys := c.Query("school_system")
	if schoolSys == "" {
		schoolSys = c.Query("schoolSystem")
	}
	var hasPDF *bool
	if rawHasPDF := strings.TrimSpace(c.Query("hasPdf")); rawHasPDF != "" {
		v := strings.EqualFold(rawHasPDF, "true") || rawHasPDF == "1"
		hasPDF = &v
	}
	user := h.currentUser(c)
	schoolID := ""
	if user != nil {
		schoolID = user.SchoolID
	}
	items, facets, err := h.svc.ListTextbooks(c.Request.Context(), repository.TextbookFilter{
		SchoolID:     schoolID,
		Region:       c.Query("region"),
		Stage:        c.Query("stage"),
		SchoolSystem: schoolSys,
		Grade:        grade,
		Semester:     c.Query("semester"),
		Subject:      c.Query("subject"),
		Publisher:    c.Query("publisher"),
		Q:            c.Query("q"),
		HasPDF:       hasPDF,
	})
	h.writeJSON(c, http.StatusOK, gin.H{"textbooks": items, "facets": facets}, err)
}

func (h *TextbookHandler) createCustomTextbook(c *gin.Context) {
	user := h.currentUser(c)
	var in service.CreateCustomTextbookInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	res, err := h.svc.CreateCustomTextbook(c.Request.Context(), user, in)
	h.writeJSON(c, http.StatusCreated, res, err)
}

func (h *TextbookHandler) updateTextbookChapters(c *gin.Context) {
	user := h.currentUser(c)
	var in service.UpdateTextbookChaptersInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	res, err := h.svc.UpdateTextbookChapters(c.Request.Context(), user, c.Param("id"), in)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *TextbookHandler) deleteCustomTextbook(c *gin.Context) {
	user := h.currentUser(c)
	tid := c.Param("id")
	err := h.svc.DeleteCustomTextbook(c.Request.Context(), user, tid)
	h.writeJSON(c, http.StatusOK, gin.H{"deleted": true, "id": tid}, err)
}

func (h *TextbookHandler) getTextbookDetail(c *gin.Context) {
	if isSandbox, aborted := h.guardSandboxRead(c); aborted {
		return
	} else if isSandbox {
		h.writeError(c, apierror.Forbidden("SANDBOX_READ_ONLY", "Sandbox session cannot access production textbook details"))
		return
	}
	user := h.currentUser(c)
	schoolID := ""
	if user != nil {
		schoolID = user.SchoolID
	}
	detail, err := h.svc.GetTextbookDetailForSchool(c.Request.Context(), schoolID, c.Param("id"))
	h.writeJSON(c, http.StatusOK, detail, err)
}

func (h *TextbookHandler) serveTextbookPDF(c *gin.Context) {
	if isSandbox, aborted := h.guardSandboxRead(c); aborted {
		return
	} else if isSandbox {
		h.writeError(c, apierror.Forbidden("SANDBOX_READ_ONLY", "Sandbox session cannot download production textbook PDFs"))
		return
	}
	user := h.currentUser(c)
	schoolID := ""
	if user != nil {
		schoolID = user.SchoolID
	}
	if err := h.svc.ServeTextbookPDFForSchool(c.Request.Context(), c.Writer, c.Request, schoolID, c.Param("id")); err != nil {
		h.writeError(c, err)
	}
}

func (h *TextbookHandler) openTextbookReader(c *gin.Context) {
	user := h.currentUser(c)
	opts, err := parseDocumentDetailOptions(c)
	if err != nil {
		h.writeError(c, err)
		return
	}
	detail, err := h.svc.OpenBuiltinTextbookReaderWithOptions(c.Request.Context(), user, c.Param("id"), opts)
	h.writeJSON(c, http.StatusOK, detail, err)
}

func (h *TextbookHandler) getStudentTextbookProgress(c *gin.Context) {
	user := h.currentUser(c)
	res, err := h.svc.GetStudentTextbookProgress(c.Request.Context(), user, c.Param("id"))
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *TextbookHandler) upsertStudentChapterProgress(c *gin.Context) {
	user := h.currentUser(c)
	var in service.UpsertChapterProgressInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	prog, err := h.svc.UpsertStudentChapterProgress(c.Request.Context(), user, c.Param("textbookId"), c.Param("chapterId"), in)
	h.writeJSON(c, http.StatusOK, gin.H{"progress": prog}, err)
}

func (h *TextbookHandler) getStudentKnowledgeGraph(c *gin.Context) {
	user := h.currentUser(c)
	gradeLevel := 0
	if rawGrade := strings.TrimSpace(c.Query("grade")); rawGrade != "" {
		if parsed, err := strconv.Atoi(rawGrade); err == nil && parsed > 0 {
			gradeLevel = parsed
		}
	}
	res, err := h.svc.GetStudentKnowledgeGraphWithOptions(c.Request.Context(), user.ID, service.KnowledgeGraphFilterOptions{
		SchoolID:   user.SchoolID,
		Subject:    c.Query("subject"),
		Stage:      c.Query("stage"),
		GradeLevel: gradeLevel,
	})
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *TextbookHandler) createKnowledgeEdge(c *gin.Context) {
	user := h.currentUser(c)
	var in service.CreateKnowledgeEdgeInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	edge, err := h.svc.CreateKnowledgeEdge(c.Request.Context(), user, in)
	h.writeJSON(c, http.StatusCreated, gin.H{"edge": edge}, err)
}

func (h *TextbookHandler) listOERSources(c *gin.Context) {
	sources, err := h.svc.ListOERSources(c.Request.Context())
	h.writeJSON(c, http.StatusOK, gin.H{"sources": sources}, err)
}

func (h *TextbookHandler) importOERSource(c *gin.Context) {
	user := h.currentUser(c)
	var in service.ImportOERSourceInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	res, err := h.svc.ImportOERSource(c.Request.Context(), user, in)
	h.writeJSON(c, http.StatusCreated, res, err)
}

func (h *TextbookHandler) listOERQuestions(c *gin.Context) {
	subj := c.Query("subjectCode")
	if subj == "" {
		subj = c.Query("subject")
	}
	qs, err := h.svc.ListOERQuestions(c.Request.Context(), subj, c.Query("difficulty"), c.Query("knowledgeNodeId"))
	h.writeJSON(c, http.StatusOK, gin.H{"questions": qs}, err)
}

func (h *TextbookHandler) attemptOERQuestion(c *gin.Context) {
	user := h.currentUser(c)
	var in service.AttemptOERQuestionInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	res, err := h.svc.AttemptOERQuestion(c.Request.Context(), user, c.Param("id"), in)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *TextbookHandler) listDocuments(c *gin.Context) {
	if isSandbox, aborted := h.guardSandboxRead(c); aborted {
		return
	} else if isSandbox {
		c.JSON(http.StatusOK, gin.H{"documents": []any{}})
		return
	}
	user := h.currentUser(c)
	var r2Keys []string
	if raw := strings.TrimSpace(c.Query("r2Keys")); raw != "" {
		for k := range strings.SplitSeq(raw, ",") {
			if t := strings.TrimSpace(k); t != "" {
				r2Keys = append(r2Keys, t)
			}
		}
	}
	docs, err := h.svc.ListDocuments(c.Request.Context(), user, c.Query("textbookId"), c.Query("chapterId"), c.Query("sourceType"), r2Keys)
	h.writeJSON(c, http.StatusOK, gin.H{"documents": docs}, err)
}

func (h *TextbookHandler) parseDocument(c *gin.Context) {
	user := h.currentUser(c)
	var in service.ParseDocumentInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	detail, err := h.svc.RegisterAndParseDocument(c.Request.Context(), user, in)
	h.writeJSON(c, http.StatusCreated, detail, err)
}

func (h *TextbookHandler) reparseDocument(c *gin.Context) {
	user := h.currentUser(c)
	var in service.ParseDocumentInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	detail, err := h.svc.RegisterAndParseDocument(c.Request.Context(), user, in)
	h.writeJSON(c, http.StatusOK, detail, err)
}

func parseOptionalNonNegativeInt(c *gin.Context, names ...string) (int, error) {
	for _, name := range names {
		raw := strings.TrimSpace(c.Query(name))
		if raw == "" {
			continue
		}
		v, err := strconv.Atoi(raw)
		if err != nil || v < 0 {
			return 0, apierror.BadRequest("VALIDATION_ERROR", "Invalid integer query parameter: "+name)
		}
		return v, nil
	}
	return 0, nil
}

func parseDocumentDetailOptions(c *gin.Context) (service.DocumentDetailOptions, error) {
	var opts service.DocumentDetailOptions
	rawInc := strings.TrimSpace(c.Query("include_chunks"))
	if rawInc == "" {
		rawInc = strings.TrimSpace(c.Query("includeChunks"))
	}
	if rawInc != "" {
		switch strings.ToLower(rawInc) {
		case "true", "1":
			v := true
			opts.IncludeChunks = &v
		case "false", "0":
			v := false
			opts.IncludeChunks = &v
		default:
			return service.DocumentDetailOptions{}, apierror.BadRequest("VALIDATION_ERROR", "Invalid boolean query parameter: include_chunks")
		}
	}
	var err error
	if opts.Page, err = parseOptionalNonNegativeInt(c, "page"); err != nil {
		return service.DocumentDetailOptions{}, err
	}
	if opts.PageStart, err = parseOptionalNonNegativeInt(c, "pageStart", "page_start"); err != nil {
		return service.DocumentDetailOptions{}, err
	}
	if opts.PageEnd, err = parseOptionalNonNegativeInt(c, "pageEnd", "page_end"); err != nil {
		return service.DocumentDetailOptions{}, err
	}
	if opts.Limit, err = parseOptionalNonNegativeInt(c, "limit"); err != nil {
		return service.DocumentDetailOptions{}, err
	}
	if opts.Offset, err = parseOptionalNonNegativeInt(c, "offset"); err != nil {
		return service.DocumentDetailOptions{}, err
	}
	return opts, nil
}

func (h *TextbookHandler) getDocumentDetail(c *gin.Context) {
	if isSandbox, aborted := h.guardSandboxRead(c); aborted {
		return
	} else if isSandbox {
		h.writeError(c, apierror.Forbidden("SANDBOX_READ_ONLY", "Sandbox session cannot access production documents"))
		return
	}
	user := h.currentUser(c)
	opts, err := parseDocumentDetailOptions(c)
	if err != nil {
		h.writeError(c, err)
		return
	}
	detail, err := h.svc.GetDocumentDetailWithOptions(c.Request.Context(), user, c.Param("id"), opts)
	h.writeJSON(c, http.StatusOK, detail, err)
}

func (h *TextbookHandler) listDocumentChunks(c *gin.Context) {
	if isSandbox, aborted := h.guardSandboxRead(c); aborted {
		return
	} else if isSandbox {
		h.writeError(c, apierror.Forbidden("SANDBOX_READ_ONLY", "Sandbox session cannot access production document chunks"))
		return
	}
	user := h.currentUser(c)
	opts, err := parseDocumentDetailOptions(c)
	if err != nil {
		h.writeError(c, err)
		return
	}
	res, err := h.svc.ListDocumentChunks(c.Request.Context(), user, c.Param("id"), repository.DocumentChunksQuery{
		Page:      opts.Page,
		PageStart: opts.PageStart,
		PageEnd:   opts.PageEnd,
		Limit:     opts.Limit,
		Offset:    opts.Offset,
	})
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *TextbookHandler) deleteDocument(c *gin.Context) {
	user := h.currentUser(c)
	err := h.svc.DeleteDocument(c.Request.Context(), user, c.Param("id"))
	h.writeJSON(c, http.StatusOK, gin.H{"deleted": true}, err)
}

func (h *TextbookHandler) createAnnotation(c *gin.Context) {
	user := h.currentUser(c)
	var in service.CreateAnnotationInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	ann, err := h.svc.CreateAnnotation(c.Request.Context(), user, c.Param("id"), in)
	h.writeJSON(c, http.StatusCreated, gin.H{"annotation": ann}, err)
}

func (h *TextbookHandler) updateAnnotation(c *gin.Context) {
	user := h.currentUser(c)
	var in service.UpdateAnnotationInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	ann, err := h.svc.UpdateAnnotation(c.Request.Context(), user, c.Param("id"), c.Param("annotationId"), in)
	h.writeJSON(c, http.StatusOK, gin.H{"annotation": ann}, err)
}

func (h *TextbookHandler) deleteAnnotation(c *gin.Context) {
	user := h.currentUser(c)
	err := h.svc.DeleteAnnotation(c.Request.Context(), user, c.Param("id"), c.Param("annotationId"))
	h.writeJSON(c, http.StatusOK, gin.H{"deleted": true}, err)
}
