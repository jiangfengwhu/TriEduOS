package handler

import (
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

type AssignmentHandler struct {
	svc           *service.AssignmentService
	authenticator *auth.Authenticator
	isProd        bool
}

func NewAssignmentHandler(svc *service.AssignmentService, authenticator *auth.Authenticator, isProd bool) *AssignmentHandler {
	return &AssignmentHandler{svc: svc, authenticator: authenticator, isProd: isProd}
}

func (h *AssignmentHandler) RegisterRoutes(api *gin.RouterGroup) {
	anyAuth := h.authenticator.RequireAuth()
	teacherOrAdmin := h.authenticator.RequireAuth("teacher", "admin")
	studentOnly := h.authenticator.RequireAuth("student")

	// Workspace Dashboard
	api.GET("/workspace/:role", anyAuth, h.getWorkspace)

	// Lesson Plans
	api.GET("/teacher/lesson-plans", teacherOrAdmin, h.listLessonPlans)
	api.POST("/teacher/lesson-plans", teacherOrAdmin, h.createLessonPlan)
	api.PUT("/teacher/lesson-plans/:id", teacherOrAdmin, h.updateLessonPlan)
	api.DELETE("/teacher/lesson-plans/:id", teacherOrAdmin, h.deleteLessonPlan)

	// Assignments & Distribution
	api.GET("/classes/:classId/assignments", anyAuth, h.listClassAssignments)
	api.POST("/classes/:classId/assignments", teacherOrAdmin, h.createClassAssignment)
	api.POST("/assignments/:assignmentId/clone", teacherOrAdmin, h.cloneAssignment)
	api.POST("/assignments/:assignmentId/remind-missing", teacherOrAdmin, h.remindMissing)
	api.PUT("/assignments/:assignmentId", teacherOrAdmin, h.updateAssignment)
	api.DELETE("/assignments/:assignmentId", teacherOrAdmin, h.deleteAssignment)

	// Submissions, Timed Attempts, Grading, Return & Gradebook
	api.GET("/assignments/:assignmentId/submissions", teacherOrAdmin, h.listSubmissions)
	api.POST("/assignments/:assignmentId/start", studentOnly, h.startAttempt)
	api.POST("/assignments/:assignmentId/submit", studentOnly, h.submitAssignment)
	api.POST("/student/assignments/:assignmentId/unsubmit", studentOnly, h.unsubmitAssignment)
	api.PUT("/submissions/:submissionId/grade", teacherOrAdmin, h.gradeSubmission)
	api.POST("/submissions/:submissionId/return", teacherOrAdmin, h.returnSubmission)
	api.GET("/classes/:classId/gradebook", teacherOrAdmin, h.getClassGradebook)

	// Student Hub, Assignments & Progress
	api.GET("/student/hub", studentOnly, h.getStudentHub)
	api.GET("/student/assignments", studentOnly, h.listStudentAssignments)
	api.GET("/student/progress", studentOnly, h.getStudentProgress)
}

func (h *AssignmentHandler) getWorkspace(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	role := c.Param("role")
	if role != "teacher" && role != "student" && role != "parent" && role != "admin" {
		apierror.WriteError(c, apierror.BadRequest("VALIDATION_ERROR", "Invalid workspace role"), h.isProd)
		return
	}
	if user.Role != "admin" && user.Role != role {
		apierror.WriteError(c, apierror.Forbidden("FORBIDDEN", "Not authorized to access this role workspace"), h.isProd)
		return
	}
	selectedStudentID := strings.TrimSpace(c.Query("studentId"))
	res, err := h.svc.GetWorkspaceDashboard(c.Request.Context(), user, role, selectedStudentID)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, res)
}

func (h *AssignmentHandler) listLessonPlans(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	items, err := h.svc.ListLessonPlans(c.Request.Context(), user, c.Query("classId"))
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, gin.H{"lessonPlans": items})
}

func (h *AssignmentHandler) createLessonPlan(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in service.LessonPlanInput
	if err := apierror.BindJSON(c, &in, false); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	lp, err := h.svc.CreateLessonPlan(c.Request.Context(), user, in)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusCreated, gin.H{"lessonPlan": lp})
}

func (h *AssignmentHandler) updateLessonPlan(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in service.LessonPlanInput
	if err := apierror.BindJSON(c, &in, false); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	lp, err := h.svc.UpdateLessonPlan(c.Request.Context(), user, c.Param("id"), in)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, gin.H{"lessonPlan": lp})
}

func (h *AssignmentHandler) deleteLessonPlan(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	if err := h.svc.DeleteLessonPlan(c.Request.Context(), user, c.Param("id")); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, gin.H{"deleted": true})
}

func (h *AssignmentHandler) listClassAssignments(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	items, err := h.svc.ListClassAssignments(c.Request.Context(), user, c.Param("classId"))
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, gin.H{"assignments": items})
}

func (h *AssignmentHandler) createClassAssignment(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in service.CreateAssignmentInput
	if err := apierror.BindJSON(c, &in, false); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	primary, all, err := h.svc.CreateClassAssignment(c.Request.Context(), user, c.Param("classId"), in)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusCreated, gin.H{"assignment": primary, "assignments": all})
}

func (h *AssignmentHandler) cloneAssignment(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in struct {
		TargetClassIDs []string `json:"targetClassIds"`
		DueAt          string   `json:"dueAt"`
		PublishAt      *string  `json:"publishAt"`
	}
	if err := apierror.BindJSON(c, &in, false); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	cloned, err := h.svc.CloneAssignment(c.Request.Context(), user, c.Param("assignmentId"), in.TargetClassIDs, in.DueAt, in.PublishAt)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusCreated, gin.H{"assignments": cloned})
}

func (h *AssignmentHandler) remindMissing(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in struct {
		StudentIDs []string `json:"studentIds"`
	}
	if err := apierror.BindJSON(c, &in, true); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	res, err := h.svc.RemindMissingStudents(c.Request.Context(), user, c.Param("assignmentId"), in.StudentIDs)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, res)
}

func (h *AssignmentHandler) updateAssignment(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in service.CreateAssignmentInput
	if err := apierror.BindJSON(c, &in, false); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	updated, err := h.svc.UpdateAssignment(c.Request.Context(), user, c.Param("assignmentId"), in)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, gin.H{"assignment": updated})
}

func (h *AssignmentHandler) deleteAssignment(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	if err := h.svc.DeleteAssignment(c.Request.Context(), user, c.Param("assignmentId")); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, gin.H{"deleted": true})
}

func (h *AssignmentHandler) listSubmissions(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	res, err := h.svc.ListAssignmentSubmissions(c.Request.Context(), user, c.Param("assignmentId"))
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, res)
}

func (h *AssignmentHandler) startAttempt(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	res, err := h.svc.StartAssignmentAttempt(c.Request.Context(), user, c.Param("assignmentId"))
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, res)
}

func (h *AssignmentHandler) submitAssignment(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in service.SubmitAssignmentInput
	if err := apierror.BindJSON(c, &in, false); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	sub, err := h.svc.SubmitAssignment(c.Request.Context(), user, c.Param("assignmentId"), in)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, gin.H{"submission": sub})
}

func (h *AssignmentHandler) unsubmitAssignment(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	sub, err := h.svc.UnsubmitAssignment(c.Request.Context(), user, c.Param("assignmentId"))
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, gin.H{"submission": sub})
}

func (h *AssignmentHandler) gradeSubmission(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in service.GradeSubmissionInput
	if err := apierror.BindJSON(c, &in, false); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	sub, err := h.svc.GradeSubmission(c.Request.Context(), user, c.Param("submissionId"), in)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, gin.H{"submission": sub})
}

func (h *AssignmentHandler) returnSubmission(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	var in struct {
		Reason string `json:"reason"`
	}
	if err := apierror.BindJSON(c, &in, true); err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	sub, err := h.svc.ReturnSubmission(c.Request.Context(), user, c.Param("submissionId"), in.Reason)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, gin.H{"submission": sub})
}

func (h *AssignmentHandler) getClassGradebook(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	res, err := h.svc.GetClassGradebook(c.Request.Context(), user, c.Param("classId"))
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, res)
}

func (h *AssignmentHandler) getStudentHub(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	res, err := h.svc.GetStudentHub(c.Request.Context(), user)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, res)
}

func (h *AssignmentHandler) listStudentAssignments(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	items, err := h.svc.ListStudentAssignments(c.Request.Context(), user)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, gin.H{"assignments": items})
}

func (h *AssignmentHandler) getStudentProgress(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	res, err := h.svc.GetStudentProgress(c.Request.Context(), user)
	if err != nil {
		apierror.WriteError(c, err, h.isProd)
		return
	}
	c.JSON(http.StatusOK, res)
}
