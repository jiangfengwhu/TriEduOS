package handler

import (
	"fmt"
	"net/http"
	"net/url"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

type AssignmentHandler struct {
	baseHandler
	svc           *service.AssignmentService
	idempotencyMW gin.HandlerFunc
}

func NewAssignmentHandler(svc *service.AssignmentService, authenticator *auth.Authenticator, isProd bool) *AssignmentHandler {
	return &AssignmentHandler{
		baseHandler: newBaseHandler(authenticator, isProd),
		svc:         svc,
	}
}

func (h *AssignmentHandler) SetIdempotencyMiddleware(mw gin.HandlerFunc) {
	h.idempotencyMW = mw
}

func (h *AssignmentHandler) withIdempotency(authMW gin.HandlerFunc, target gin.HandlerFunc) []gin.HandlerFunc {
	if h.idempotencyMW != nil {
		return []gin.HandlerFunc{authMW, h.idempotencyMW, target}
	}
	return []gin.HandlerFunc{authMW, target}
}

func (h *AssignmentHandler) RegisterRoutes(api *gin.RouterGroup) {
	anyAuth := h.authenticator.RequireAuth()
	teacherOrAdmin := h.authenticator.RequireAuth("teacher", "admin")
	studentOnly := h.authenticator.RequireAuth("student")

	// Workspace Dashboard
	api.GET("/workspace/:role", anyAuth, h.getWorkspace)

	// Lesson Plans
	api.GET("/teacher/lesson-plans", teacherOrAdmin, h.listLessonPlans)
	api.GET("/teacher/lesson-plans/pacing", teacherOrAdmin, h.getLessonPlanPacing)
	api.POST("/teacher/lesson-plans", teacherOrAdmin, h.createLessonPlan)
	api.POST("/teacher/lesson-plans/:id/clone", teacherOrAdmin, h.cloneLessonPlan)
	api.PUT("/teacher/lesson-plans/:id", teacherOrAdmin, h.updateLessonPlan)
	api.DELETE("/teacher/lesson-plans/:id", teacherOrAdmin, h.deleteLessonPlan)

	// Assignments & Distribution
	api.GET("/classes/:classId/assignments", anyAuth, h.listClassAssignments)
	api.POST("/classes/:classId/assignments", teacherOrAdmin, h.createClassAssignment)
	api.GET("/assignments/:assignmentId", anyAuth, h.getAssignmentDetail)
	api.POST("/assignments/:assignmentId/clone", teacherOrAdmin, h.cloneAssignment)
	api.POST("/assignments/:assignmentId/remind-missing", teacherOrAdmin, h.remindMissing)
	api.POST("/assignments/:assignmentId/release-answers", teacherOrAdmin, h.releaseAnswers)
	api.POST("/assignments/:assignmentId/release-grades", teacherOrAdmin, h.releaseGrades)
	api.POST("/assignments/:assignmentId/regrade/preview", teacherOrAdmin, h.previewRegrade)
	api.POST("/assignments/:assignmentId/regrade", teacherOrAdmin, h.executeRegrade)
	api.GET("/assignments/:assignmentId/extensions", teacherOrAdmin, h.listAssignmentExtensions)
	api.PUT("/assignments/:assignmentId/extensions", teacherOrAdmin, h.upsertAssignmentExtensions)
	api.DELETE("/assignments/:assignmentId/extensions", teacherOrAdmin, h.revokeAssignmentExtensions)
	api.DELETE("/assignments/:assignmentId/extensions/:studentId", teacherOrAdmin, h.revokeAssignmentExtensionByStudent)
	api.PUT("/assignments/:assignmentId", teacherOrAdmin, h.updateAssignment)
	api.DELETE("/assignments/:assignmentId", teacherOrAdmin, h.deleteAssignment)

	// Submissions, Timed Attempts, Drafts, Grading, Return & Gradebook
	api.GET("/assignments/:assignmentId/submissions", teacherOrAdmin, h.listSubmissions)
	api.POST("/assignments/:assignmentId/start", studentOnly, h.startAttempt)
	api.PUT("/assignments/:assignmentId/draft", studentOnly, h.saveDraft)
	api.POST("/assignments/:assignmentId/submit", h.withIdempotency(studentOnly, h.submitAssignment)...)
	api.POST("/student/assignments/:assignmentId/unsubmit", studentOnly, h.unsubmitAssignment)
	api.PUT("/submissions/:submissionId/grade", h.withIdempotency(teacherOrAdmin, h.gradeSubmission)...)
	api.PUT("/assignments/:assignmentId/questions/:questionId/scores", h.withIdempotency(teacherOrAdmin, h.batchGradeQuestionScores)...)
	api.PUT("/submissions/:submissionId/release", teacherOrAdmin, h.setSubmissionGradeRelease)
	api.GET("/submissions/:submissionId/versions", anyAuth, h.listSubmissionVersions)
	api.POST("/submissions/:submissionId/return", teacherOrAdmin, h.returnSubmission)
	api.GET("/classes/:classId/gradebook", teacherOrAdmin, h.getClassGradebook)
	api.GET("/classes/:classId/gradebook/export", teacherOrAdmin, h.exportClassGradebookCSV)
	api.PUT("/classes/:classId/assignments/:assignmentId/students/:studentId/grade", h.withIdempotency(teacherOrAdmin, h.upsertGradebookCell)...)
	api.POST("/classes/:classId/assignments/:assignmentId/batch-grade", teacherOrAdmin, h.batchGradeAssignmentColumn)
	api.POST("/classes/:classId/gradebook/import/preview", teacherOrAdmin, h.previewGradebookCSVImport)
	api.POST("/classes/:classId/gradebook/import/commit", teacherOrAdmin, h.commitGradebookCSVImport)

	// Student Hub, Assignments & Progress
	api.GET("/student/hub", studentOnly, h.getStudentHub)
	api.GET("/student/assignments", studentOnly, h.listStudentAssignments)
	api.GET("/student/progress", studentOnly, h.getStudentProgress)
}

func (h *AssignmentHandler) getWorkspace(c *gin.Context) {
	user := h.currentUser(c)
	role := c.Param("role")
	if role != "teacher" && role != "student" && role != "parent" && role != "admin" {
		h.writeError(c, apierror.BadRequest("VALIDATION_ERROR", "Invalid workspace role"))
		return
	}
	if user.Role != "admin" && user.Role != role {
		h.writeError(c, apierror.Forbidden("FORBIDDEN", "Not authorized to access this role workspace"))
		return
	}
	selectedStudentID := strings.TrimSpace(c.Query("studentId"))
	res, err := h.svc.GetWorkspaceDashboard(c.Request.Context(), user, role, selectedStudentID)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *AssignmentHandler) listLessonPlans(c *gin.Context) {
	user := h.currentUser(c)
	items, err := h.svc.ListLessonPlans(c.Request.Context(), user, c.Query("classId"), c.Query("scope"))
	h.writeJSON(c, http.StatusOK, gin.H{"lessonPlans": items}, err)
}

func (h *AssignmentHandler) getLessonPlanPacing(c *gin.Context) {
	user := h.currentUser(c)
	res, err := h.svc.GetLessonPlanPacing(c.Request.Context(), user, c.Query("classId"), c.Query("textbookId"))
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *AssignmentHandler) cloneLessonPlan(c *gin.Context) {
	user := h.currentUser(c)
	var in service.CloneLessonPlanInput
	if !h.bindJSON(c, &in, true) {
		return
	}
	cloned, err := h.svc.CloneLessonPlan(c.Request.Context(), user, c.Param("id"), in)
	h.writeJSON(c, http.StatusCreated, gin.H{"lessonPlan": cloned}, err)
}

func (h *AssignmentHandler) createLessonPlan(c *gin.Context) {
	user := h.currentUser(c)
	var in service.LessonPlanInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	lp, err := h.svc.CreateLessonPlan(c.Request.Context(), user, in)
	h.writeJSON(c, http.StatusCreated, gin.H{"lessonPlan": lp}, err)
}

func (h *AssignmentHandler) updateLessonPlan(c *gin.Context) {
	user := h.currentUser(c)
	var in service.LessonPlanInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	lp, err := h.svc.UpdateLessonPlan(c.Request.Context(), user, c.Param("id"), in)
	h.writeJSON(c, http.StatusOK, gin.H{"lessonPlan": lp}, err)
}

func (h *AssignmentHandler) deleteLessonPlan(c *gin.Context) {
	user := h.currentUser(c)
	err := h.svc.DeleteLessonPlan(c.Request.Context(), user, c.Param("id"))
	h.writeJSON(c, http.StatusOK, gin.H{"deleted": true}, err)
}

func (h *AssignmentHandler) listClassAssignments(c *gin.Context) {
	user := h.currentUser(c)
	items, err := h.svc.ListClassAssignments(c.Request.Context(), user, c.Param("classId"))
	h.writeJSON(c, http.StatusOK, gin.H{"assignments": items}, err)
}

func (h *AssignmentHandler) getAssignmentDetail(c *gin.Context) {
	user := h.currentUser(c)
	item, err := h.svc.GetAssignmentDetail(c.Request.Context(), user, c.Param("assignmentId"))
	h.writeJSON(c, http.StatusOK, gin.H{"assignment": item}, err)
}

func (h *AssignmentHandler) createClassAssignment(c *gin.Context) {
	user := h.currentUser(c)
	var in service.CreateAssignmentInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	primary, all, err := h.svc.CreateClassAssignment(c.Request.Context(), user, c.Param("classId"), in)
	h.writeJSON(c, http.StatusCreated, gin.H{"assignment": primary, "assignments": all}, err)
}

func (h *AssignmentHandler) cloneAssignment(c *gin.Context) {
	user := h.currentUser(c)
	var in struct {
		TargetClassIDs []string `json:"targetClassIds"`
		DueAt          string   `json:"dueAt"`
		PublishAt      *string  `json:"publishAt"`
		Status         string   `json:"status"`
	}
	if !h.bindJSON(c, &in, false) {
		return
	}
	cloned, err := h.svc.CloneAssignment(c.Request.Context(), user, c.Param("assignmentId"), in.TargetClassIDs, in.DueAt, in.PublishAt, in.Status)
	h.writeJSON(c, http.StatusCreated, gin.H{"assignments": cloned}, err)
}

func (h *AssignmentHandler) remindMissing(c *gin.Context) {
	user := h.currentUser(c)
	var in struct {
		StudentIDs []string `json:"studentIds"`
	}
	if !h.bindJSON(c, &in, true) {
		return
	}
	res, err := h.svc.RemindMissingStudents(c.Request.Context(), user, c.Param("assignmentId"), in.StudentIDs)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *AssignmentHandler) releaseAnswers(c *gin.Context) {
	user := h.currentUser(c)
	updated, err := h.svc.ReleaseAssignmentAnswers(c.Request.Context(), user, c.Param("assignmentId"))
	h.writeJSON(c, http.StatusOK, gin.H{"assignment": updated}, err)
}

func (h *AssignmentHandler) releaseGrades(c *gin.Context) {
	user := h.currentUser(c)
	res, err := h.svc.ReleaseAssignmentGrades(c.Request.Context(), user, c.Param("assignmentId"))
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *AssignmentHandler) previewRegrade(c *gin.Context) {
	user := h.currentUser(c)
	res, err := h.svc.PreviewRegradeAssignment(c.Request.Context(), user, c.Param("assignmentId"))
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *AssignmentHandler) executeRegrade(c *gin.Context) {
	user := h.currentUser(c)
	res, err := h.svc.ExecuteRegradeAssignment(c.Request.Context(), user, c.Param("assignmentId"))
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *AssignmentHandler) listAssignmentExtensions(c *gin.Context) {
	user := h.currentUser(c)
	res, err := h.svc.ListAssignmentExtensions(c.Request.Context(), user, c.Param("assignmentId"))
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *AssignmentHandler) upsertAssignmentExtensions(c *gin.Context) {
	user := h.currentUser(c)
	var in service.UpsertAssignmentExtensionsInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	res, err := h.svc.UpsertAssignmentExtensions(c.Request.Context(), user, c.Param("assignmentId"), in)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *AssignmentHandler) revokeAssignmentExtensions(c *gin.Context) {
	user := h.currentUser(c)
	var in service.RevokeAssignmentExtensionsInput
	if !h.bindJSON(c, &in, true) {
		return
	}
	studentIDs := in.StudentIDs
	if len(studentIDs) == 0 {
		if qID := strings.TrimSpace(c.Query("studentId")); qID != "" {
			studentIDs = []string{qID}
		}
	}
	res, err := h.svc.RevokeAssignmentExtensions(c.Request.Context(), user, c.Param("assignmentId"), studentIDs)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *AssignmentHandler) revokeAssignmentExtensionByStudent(c *gin.Context) {
	user := h.currentUser(c)
	res, err := h.svc.RevokeAssignmentExtensions(
		c.Request.Context(),
		user,
		c.Param("assignmentId"),
		[]string{c.Param("studentId")},
	)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *AssignmentHandler) saveDraft(c *gin.Context) {
	user := h.currentUser(c)
	var in service.CloudDraftInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	res, err := h.svc.SaveSubmissionDraft(c.Request.Context(), user, c.Param("assignmentId"), in)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *AssignmentHandler) updateAssignment(c *gin.Context) {
	user := h.currentUser(c)
	var in service.CreateAssignmentInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	updated, err := h.svc.UpdateAssignment(c.Request.Context(), user, c.Param("assignmentId"), in)
	h.writeJSON(c, http.StatusOK, gin.H{"assignment": updated}, err)
}

func (h *AssignmentHandler) deleteAssignment(c *gin.Context) {
	user := h.currentUser(c)
	err := h.svc.DeleteAssignment(c.Request.Context(), user, c.Param("assignmentId"))
	h.writeJSON(c, http.StatusOK, gin.H{"deleted": true}, err)
}

func (h *AssignmentHandler) listSubmissions(c *gin.Context) {
	user := h.currentUser(c)
	res, err := h.svc.ListAssignmentSubmissions(c.Request.Context(), user, c.Param("assignmentId"))
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *AssignmentHandler) startAttempt(c *gin.Context) {
	user := h.currentUser(c)
	res, err := h.svc.StartAssignmentAttempt(c.Request.Context(), user, c.Param("assignmentId"))
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *AssignmentHandler) submitAssignment(c *gin.Context) {
	user := h.currentUser(c)
	var in service.SubmitAssignmentInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	sub, err := h.svc.SubmitAssignment(c.Request.Context(), user, c.Param("assignmentId"), in)
	h.writeJSON(c, http.StatusOK, gin.H{"submission": sub}, err)
}

func (h *AssignmentHandler) unsubmitAssignment(c *gin.Context) {
	user := h.currentUser(c)
	sub, err := h.svc.UnsubmitAssignment(c.Request.Context(), user, c.Param("assignmentId"))
	h.writeJSON(c, http.StatusOK, gin.H{"submission": sub}, err)
}

func (h *AssignmentHandler) gradeSubmission(c *gin.Context) {
	user := h.currentUser(c)
	var in service.GradeSubmissionInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	sub, err := h.svc.GradeSubmission(c.Request.Context(), user, c.Param("submissionId"), in)
	h.writeJSON(c, http.StatusOK, gin.H{"submission": sub}, err)
}

func (h *AssignmentHandler) batchGradeQuestionScores(c *gin.Context) {
	user := h.currentUser(c)
	var in service.BatchGradeQuestionScoresInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	res, err := h.svc.BatchGradeQuestionScores(
		c.Request.Context(),
		user,
		c.Param("assignmentId"),
		c.Param("questionId"),
		in,
	)
	h.writeJSON(c, http.StatusOK, res, err)
}

func resolveSubmissionGradeReleaseInput(release *bool, status *string) (bool, error) {
	if release != nil {
		return *release, nil
	}
	if status != nil {
		switch strings.ToLower(strings.TrimSpace(*status)) {
		case "released":
			return true, nil
		case "draft":
			return false, nil
		default:
			return false, apierror.BadRequest("VALIDATION_ERROR", "status 仅支持 released 或 draft")
		}
	}
	return false, apierror.BadRequest("VALIDATION_ERROR", "请提供 release（布尔值）或 status（released/draft）参数")
}

func (h *AssignmentHandler) setSubmissionGradeRelease(c *gin.Context) {
	user := h.currentUser(c)
	var in struct {
		Release *bool   `json:"release"`
		Status  *string `json:"status"`
	}
	if !h.bindJSON(c, &in, false) {
		return
	}
	release, err := resolveSubmissionGradeReleaseInput(in.Release, in.Status)
	if err != nil {
		h.writeError(c, err)
		return
	}
	sub, err := h.svc.SetSubmissionGradeRelease(c.Request.Context(), user, c.Param("submissionId"), release)
	h.writeJSON(c, http.StatusOK, gin.H{"submission": sub}, err)
}

func (h *AssignmentHandler) listSubmissionVersions(c *gin.Context) {
	user := h.currentUser(c)
	res, err := h.svc.ListSubmissionVersions(c.Request.Context(), user, c.Param("submissionId"))
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *AssignmentHandler) returnSubmission(c *gin.Context) {
	user := h.currentUser(c)
	var in struct {
		Reason string `json:"reason"`
	}
	if !h.bindJSON(c, &in, true) {
		return
	}
	sub, err := h.svc.ReturnSubmission(c.Request.Context(), user, c.Param("submissionId"), in.Reason)
	h.writeJSON(c, http.StatusOK, gin.H{"submission": sub}, err)
}

func (h *AssignmentHandler) getClassGradebook(c *gin.Context) {
	user := h.currentUser(c)
	res, err := h.svc.GetClassGradebook(c.Request.Context(), user, c.Param("classId"))
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *AssignmentHandler) exportClassGradebookCSV(c *gin.Context) {
	user := h.currentUser(c)
	filename, data, err := h.svc.ExportClassGradebookCSV(c.Request.Context(), user, c.Param("classId"))
	if err != nil {
		h.writeError(c, err)
		return
	}
	c.Header("Content-Type", "text/csv; charset=utf-8")
	c.Header("Content-Disposition", fmt.Sprintf(`attachment; filename="class-gradebook.csv"; filename*=UTF-8''%s`, url.PathEscape(filename)))
	c.Header("X-Content-Type-Options", "nosniff")
	c.Data(http.StatusOK, "text/csv; charset=utf-8", data)
}

func (h *AssignmentHandler) upsertGradebookCell(c *gin.Context) {
	user := h.currentUser(c)
	var in service.UpsertGradebookCellInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	res, err := h.svc.UpsertGradebookCell(
		c.Request.Context(),
		user,
		c.Param("classId"),
		c.Param("assignmentId"),
		c.Param("studentId"),
		in,
	)
	h.writeJSON(c, http.StatusOK, gin.H{"cell": res}, err)
}

func (h *AssignmentHandler) batchGradeAssignmentColumn(c *gin.Context) {
	user := h.currentUser(c)
	var in service.BatchGradeAssignmentInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	res, err := h.svc.BatchGradeAssignmentColumn(
		c.Request.Context(),
		user,
		c.Param("classId"),
		c.Param("assignmentId"),
		in,
	)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *AssignmentHandler) previewGradebookCSVImport(c *gin.Context) {
	user := h.currentUser(c)
	var in service.GradebookCSVImportInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	res, err := h.svc.PreviewGradebookCSVImport(c.Request.Context(), user, c.Param("classId"), in)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *AssignmentHandler) commitGradebookCSVImport(c *gin.Context) {
	user := h.currentUser(c)
	var in service.GradebookCSVImportInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	res, err := h.svc.CommitGradebookCSVImport(c.Request.Context(), user, c.Param("classId"), in)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *AssignmentHandler) getStudentHub(c *gin.Context) {
	user := h.currentUser(c)
	res, err := h.svc.GetStudentHub(c.Request.Context(), user, extractRequestTimezone(c))
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *AssignmentHandler) listStudentAssignments(c *gin.Context) {
	user := h.currentUser(c)
	items, err := h.svc.ListStudentAssignments(c.Request.Context(), user)
	h.writeJSON(c, http.StatusOK, gin.H{"assignments": items}, err)
}

func (h *AssignmentHandler) getStudentProgress(c *gin.Context) {
	user := h.currentUser(c)
	res, err := h.svc.GetStudentProgress(c.Request.Context(), user)
	h.writeJSON(c, http.StatusOK, res, err)
}
