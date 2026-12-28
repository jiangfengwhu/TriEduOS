package handler

import (
	"context"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/middleware"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

type paperScanBatchCreator interface {
	CreatePaperScanBatchWithGovRelease(
		ctx context.Context,
		user *auth.AuthUser,
		assignmentID string,
		in service.CreatePaperScanBatchInput,
		releaseGovSlot func(),
	) (*service.PaperScanBatchDetail, error)
}

type PaperScanWorksheetHandler struct {
	baseHandler
	paperScanSvc     *service.PaperScanService
	paperScanCreator paperScanBatchCreator
	worksheetSvc     *service.PrintWorksheetService
	governor         *middleware.AIGovernor
}

func NewPaperScanWorksheetHandler(
	paperScanSvc *service.PaperScanService,
	worksheetSvc *service.PrintWorksheetService,
	authenticator *auth.Authenticator,
	isProd bool,
) *PaperScanWorksheetHandler {
	return &PaperScanWorksheetHandler{
		baseHandler:      newBaseHandler(authenticator, isProd),
		paperScanSvc:     paperScanSvc,
		paperScanCreator: paperScanSvc,
		worksheetSvc:     worksheetSvc,
	}
}

func (h *PaperScanWorksheetHandler) SetGovernor(gov *middleware.AIGovernor) {
	if h == nil {
		return
	}
	h.governor = gov
}

func (h *PaperScanWorksheetHandler) governMiddlewareAsync(endpoint string) gin.HandlerFunc {
	return func(c *gin.Context) {
		if h.governor != nil {
			h.governor.MiddlewareAsync(endpoint)(c)
			return
		}
		c.Next()
	}
}

func (h *PaperScanWorksheetHandler) getPaperScanCreator() paperScanBatchCreator {
	if h.paperScanCreator != nil {
		return h.paperScanCreator
	}
	return h.paperScanSvc
}

func (h *PaperScanWorksheetHandler) RegisterRoutes(api *gin.RouterGroup) {
	anyAuth := h.authenticator.RequireAuth()
	teacherOrAdmin := h.authenticator.RequireAuth("teacher", "admin")
	parentOnly := h.authenticator.RequireAuth("parent")

	// Teacher Bulk Paper Scan Archive & OCR Matching
	api.POST("/assignments/:assignmentId/paper-scans", teacherOrAdmin, h.governMiddlewareAsync("teacher.paper_scan.batch"), h.createPaperScanBatch)
	api.GET("/assignments/:assignmentId/paper-scans", teacherOrAdmin, h.listPaperScanBatches)
	api.GET("/paper-scans/:batchId", teacherOrAdmin, h.getPaperScanBatch)
	api.PUT("/paper-scans/:batchId/pages", teacherOrAdmin, h.updatePaperScanBatchPages)
	api.POST("/paper-scans/:batchId/confirm", teacherOrAdmin, h.confirmPaperScanBatch)

	// Parent Read-Only Child Mistakes (strictly parent-student linked)
	api.GET("/parent/children/:studentId/mistakes", parentOnly, h.listParentChildMistakes)

	// Cross-Role Printable Mistake Worksheets & FSRS Paper Redo Backfill
	api.POST("/print-worksheets", anyAuth, h.createPrintWorksheet)
	api.GET("/print-worksheets", anyAuth, h.listPrintWorksheets)
	api.GET("/print-worksheets/:batchId", anyAuth, h.getPrintWorksheet)
	api.POST("/print-worksheets/:batchId/backfill", anyAuth, h.backfillPrintWorksheet)
}

func (h *PaperScanWorksheetHandler) createPaperScanBatch(c *gin.Context) {
	user := h.currentUser(c)
	var in service.CreatePaperScanBatchInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	releaseGovSlot := middleware.TakeAIGovernorRelease(c)
	res, err := h.getPaperScanCreator().CreatePaperScanBatchWithGovRelease(
		c.Request.Context(),
		user,
		c.Param("assignmentId"),
		in,
		releaseGovSlot,
	)
	h.writeJSON(c, http.StatusCreated, res, err)
}

func (h *PaperScanWorksheetHandler) listPaperScanBatches(c *gin.Context) {
	user := h.currentUser(c)
	batches, err := h.paperScanSvc.ListPaperScanBatches(c.Request.Context(), user, c.Param("assignmentId"))
	h.writeJSON(c, http.StatusOK, gin.H{"batches": batches}, err)
}

func (h *PaperScanWorksheetHandler) getPaperScanBatch(c *gin.Context) {
	user := h.currentUser(c)
	res, err := h.paperScanSvc.GetPaperScanBatch(c.Request.Context(), user, c.Param("batchId"))
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *PaperScanWorksheetHandler) updatePaperScanBatchPages(c *gin.Context) {
	user := h.currentUser(c)
	var in service.UpdatePaperScanPagesInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	res, err := h.paperScanSvc.UpdatePaperScanBatchPages(c.Request.Context(), user, c.Param("batchId"), in)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *PaperScanWorksheetHandler) confirmPaperScanBatch(c *gin.Context) {
	user := h.currentUser(c)
	var in service.ConfirmPaperScanBatchInput
	if !h.bindJSON(c, &in, true) {
		return
	}
	res, err := h.paperScanSvc.ConfirmPaperScanBatch(c.Request.Context(), user, c.Param("batchId"), in)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *PaperScanWorksheetHandler) listParentChildMistakes(c *gin.Context) {
	user := h.currentUser(c)
	dueParam := c.Query("dueOnly")
	res, err := h.worksheetSvc.ListParentChildMistakes(c.Request.Context(), user, c.Param("studentId"), repository.MistakeFilter{
		Subject:       c.Query("subject"),
		MasteryStatus: c.Query("masteryStatus"),
		Difficulty:    c.Query("difficulty"),
		Q:             c.Query("q"),
		DueOnly:       dueParam == "1" || dueParam == "true",
		Limit:         parsePositiveIntQuery(c, "limit", 50),
		Offset:        parseNonNegativeIntQuery(c, "offset", 0),
		Cursor:        strings.TrimSpace(c.Query("cursor")),
	})
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *PaperScanWorksheetHandler) createPrintWorksheet(c *gin.Context) {
	user := h.currentUser(c)
	var in service.CreatePrintWorksheetInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	batch, err := h.worksheetSvc.CreatePrintWorksheetBatch(c.Request.Context(), user, in)
	h.writeJSON(c, http.StatusCreated, gin.H{"batch": batch}, err)
}

func (h *PaperScanWorksheetHandler) listPrintWorksheets(c *gin.Context) {
	user := h.currentUser(c)
	batches, err := h.worksheetSvc.ListPrintWorksheetBatches(
		c.Request.Context(),
		user,
		c.Query("classId"),
		c.Query("studentId"),
	)
	h.writeJSON(c, http.StatusOK, gin.H{"batches": batches}, err)
}

func (h *PaperScanWorksheetHandler) getPrintWorksheet(c *gin.Context) {
	user := h.currentUser(c)
	batch, err := h.worksheetSvc.GetPrintWorksheetBatch(c.Request.Context(), user, c.Param("batchId"))
	h.writeJSON(c, http.StatusOK, gin.H{"batch": batch}, err)
}

func (h *PaperScanWorksheetHandler) backfillPrintWorksheet(c *gin.Context) {
	user := h.currentUser(c)
	var in service.BackfillWorksheetInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	res, err := h.worksheetSvc.BackfillPrintWorksheetBatch(c.Request.Context(), user, c.Param("batchId"), in)
	h.writeJSON(c, http.StatusOK, res, err)
}
