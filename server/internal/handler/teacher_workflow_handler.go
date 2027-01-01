package handler

import (
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

type TeacherWorkflowHandler struct {
	baseHandler
	svc      *service.TeacherWorkflowService
	auditSvc *service.AuditService
}

func NewTeacherWorkflowHandler(svc *service.TeacherWorkflowService, authenticator *auth.Authenticator, isProd bool) *TeacherWorkflowHandler {
	return &TeacherWorkflowHandler{
		baseHandler: newBaseHandler(authenticator, isProd),
		svc:         svc,
	}
}

func (h *TeacherWorkflowHandler) SetAuditService(auditSvc *service.AuditService) {
	h.auditSvc = auditSvc
}

func (h *TeacherWorkflowHandler) RegisterRoutes(api *gin.RouterGroup) {
	teacherOrAdmin := h.authenticator.RequireAuth("teacher", "admin")

	// School Question Bank
	api.GET("/teacher/question-bank", teacherOrAdmin, h.listSchoolQuestions)
	api.POST("/teacher/question-bank", teacherOrAdmin, h.createSchoolQuestion)
	api.PUT("/teacher/question-bank/:id", teacherOrAdmin, h.updateSchoolQuestion)
	api.DELETE("/teacher/question-bank/:id", teacherOrAdmin, h.deleteSchoolQuestion)
	api.POST("/teacher/question-bank/from-assignment", teacherOrAdmin, h.collectFromAssignment)

	// Teacher Personal Quick Comment Bank
	api.GET("/teacher/comment-templates", teacherOrAdmin, h.listCommentTemplates)
	api.POST("/teacher/comment-templates", teacherOrAdmin, h.createCommentTemplate)
	api.PUT("/teacher/comment-templates/:id", teacherOrAdmin, h.updateCommentTemplate)
	api.DELETE("/teacher/comment-templates/:id", teacherOrAdmin, h.deleteCommentTemplate)

	// 多档位量规模板库（个人 & 校本共享）
	api.GET("/teacher/rubric-templates", teacherOrAdmin, h.listRubricTemplates)
	api.POST("/teacher/rubric-templates", teacherOrAdmin, h.createRubricTemplate)
	api.PUT("/teacher/rubric-templates/:id", teacherOrAdmin, h.updateRubricTemplate)
	api.DELETE("/teacher/rubric-templates/:id", teacherOrAdmin, h.deleteRubricTemplate)
	api.POST("/teacher/rubric-templates/from-assignment", teacherOrAdmin, h.collectRubricFromAssignment)

	// 家校沟通快捷回复模板库（个人 & 校本共享）
	api.GET("/teacher/message-templates", teacherOrAdmin, h.listMessageTemplates)
	api.POST("/teacher/message-templates", teacherOrAdmin, h.createMessageTemplate)
	api.PUT("/teacher/message-templates/:id", teacherOrAdmin, h.updateMessageTemplate)
	api.DELETE("/teacher/message-templates/:id", teacherOrAdmin, h.deleteMessageTemplate)

	// Class Gradebook Weights
	api.GET("/classes/:classId/gradebook/weights", teacherOrAdmin, h.getClassGradebookWeights)
	api.PUT("/classes/:classId/gradebook/weights", teacherOrAdmin, h.updateClassGradebookWeights)

	// Assignment Per-Question Analytics
	api.GET("/assignments/:assignmentId/question-analytics", teacherOrAdmin, h.getAssignmentQuestionAnalytics)

	// Student 360 Learning Profile (Teacher/Admin with strict class ownership + enrollment check)
	api.GET("/classes/:classId/students/:studentId/profile360", teacherOrAdmin, h.getStudentProfile360)

	// 全班错题与 BKT 薄弱点聚合分析（严格校验授课教师与校级隔离）
	api.GET("/classes/:classId/mistakes/analytics", teacherOrAdmin, h.getClassMistakesAnalytics)
}

func (h *TeacherWorkflowHandler) listSchoolQuestions(c *gin.Context) {
	user := h.currentUser(c)
	items, err := h.svc.ListSchoolQuestions(c.Request.Context(), user, repository.SchoolQuestionFilter{
		SubjectCode:    c.Query("subjectCode"),
		Difficulty:     c.Query("difficulty"),
		QuestionType:   c.Query("questionType"),
		KnowledgePoint: c.Query("knowledgePoint"),
		Q:              c.Query("q"),
	})
	h.writeJSON(c, http.StatusOK, gin.H{"questions": items}, err)
}

func (h *TeacherWorkflowHandler) createSchoolQuestion(c *gin.Context) {
	user := h.currentUser(c)
	var in service.SchoolQuestionInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	item, err := h.svc.CreateSchoolQuestion(c.Request.Context(), user, in)
	h.writeJSON(c, http.StatusCreated, gin.H{"question": item}, err)
}

func (h *TeacherWorkflowHandler) updateSchoolQuestion(c *gin.Context) {
	user := h.currentUser(c)
	var in service.SchoolQuestionInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	item, err := h.svc.UpdateSchoolQuestion(c.Request.Context(), user, c.Param("id"), in)
	h.writeJSON(c, http.StatusOK, gin.H{"question": item}, err)
}

func (h *TeacherWorkflowHandler) deleteSchoolQuestion(c *gin.Context) {
	user := h.currentUser(c)
	ctx := c.Request.Context()
	questionID := c.Param("id")
	var beforeSnap map[string]any
	if h.auditSvc != nil {
		beforeSnap = h.auditSvc.LoadSchoolQuestionSnapshot(ctx, questionID)
	}
	if err := h.svc.DeleteSchoolQuestion(ctx, user, questionID); err != nil {
		h.writeError(c, err)
		return
	}
	if h.auditSvc != nil && user != nil {
		if err := h.auditSvc.Record(ctx, service.AuditRecordInput{
			SchoolID:       user.SchoolID,
			ActorID:        user.ID,
			ActorRole:      user.Role,
			Action:         "question_bank.delete",
			ResourceType:   "school_question",
			ResourceID:     questionID,
			BeforeSnapshot: beforeSnap,
			AfterSnapshot:  map[string]any{"deleted": true},
		}); err != nil {
			h.writeError(c, err)
			return
		}
	}
	c.JSON(http.StatusOK, gin.H{"deleted": true})
}

func (h *TeacherWorkflowHandler) collectFromAssignment(c *gin.Context) {
	user := h.currentUser(c)
	var in service.CollectFromAssignmentInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	items, err := h.svc.CollectQuestionsFromAssignment(c.Request.Context(), user, in)
	h.writeJSON(c, http.StatusCreated, gin.H{"questions": items, "count": len(items)}, err)
}

func (h *TeacherWorkflowHandler) listCommentTemplates(c *gin.Context) {
	user := h.currentUser(c)
	items, err := h.svc.ListCommentTemplates(c.Request.Context(), user)
	h.writeJSON(c, http.StatusOK, gin.H{"templates": items}, err)
}

func (h *TeacherWorkflowHandler) createCommentTemplate(c *gin.Context) {
	user := h.currentUser(c)
	var in service.CommentTemplateInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	item, err := h.svc.CreateCommentTemplate(c.Request.Context(), user, in)
	h.writeJSON(c, http.StatusCreated, gin.H{"template": item}, err)
}

func (h *TeacherWorkflowHandler) updateCommentTemplate(c *gin.Context) {
	user := h.currentUser(c)
	var in service.CommentTemplateInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	item, err := h.svc.UpdateCommentTemplate(c.Request.Context(), user, c.Param("id"), in)
	h.writeJSON(c, http.StatusOK, gin.H{"template": item}, err)
}

func (h *TeacherWorkflowHandler) deleteCommentTemplate(c *gin.Context) {
	user := h.currentUser(c)
	ctx := c.Request.Context()
	templateID := c.Param("id")
	var beforeSnap map[string]any
	if h.auditSvc != nil {
		beforeSnap = h.auditSvc.LoadCommentTemplateSnapshot(ctx, templateID)
	}
	if err := h.svc.DeleteCommentTemplate(ctx, user, templateID); err != nil {
		h.writeError(c, err)
		return
	}
	if h.auditSvc != nil && user != nil {
		if err := h.auditSvc.Record(ctx, service.AuditRecordInput{
			SchoolID:       user.SchoolID,
			ActorID:        user.ID,
			ActorRole:      user.Role,
			Action:         "comment_template.delete",
			ResourceType:   "comment_template",
			ResourceID:     templateID,
			BeforeSnapshot: beforeSnap,
			AfterSnapshot:  map[string]any{"deleted": true},
		}); err != nil {
			h.writeError(c, err)
			return
		}
	}
	c.JSON(http.StatusOK, gin.H{"deleted": true})
}

func (h *TeacherWorkflowHandler) listRubricTemplates(c *gin.Context) {
	user := h.currentUser(c)
	items, err := h.svc.ListRubricTemplates(c.Request.Context(), user, repository.RubricTemplateFilter{
		Scope:       c.Query("scope"),
		SubjectCode: c.Query("subjectCode"),
		Q:           c.Query("q"),
	})
	h.writeJSON(c, http.StatusOK, gin.H{"templates": items}, err)
}

func (h *TeacherWorkflowHandler) createRubricTemplate(c *gin.Context) {
	user := h.currentUser(c)
	var in service.RubricTemplateInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	item, err := h.svc.CreateRubricTemplate(c.Request.Context(), user, in)
	h.writeJSON(c, http.StatusCreated, gin.H{"template": item}, err)
}

func (h *TeacherWorkflowHandler) updateRubricTemplate(c *gin.Context) {
	user := h.currentUser(c)
	var in service.RubricTemplateInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	item, err := h.svc.UpdateRubricTemplate(c.Request.Context(), user, c.Param("id"), in)
	h.writeJSON(c, http.StatusOK, gin.H{"template": item}, err)
}

func (h *TeacherWorkflowHandler) deleteRubricTemplate(c *gin.Context) {
	user := h.currentUser(c)
	ctx := c.Request.Context()
	templateID := c.Param("id")
	if err := h.svc.DeleteRubricTemplate(ctx, user, templateID); err != nil {
		h.writeError(c, err)
		return
	}
	if h.auditSvc != nil && user != nil {
		if err := h.auditSvc.Record(ctx, service.AuditRecordInput{
			SchoolID:      user.SchoolID,
			ActorID:       user.ID,
			ActorRole:     user.Role,
			Action:        "rubric_template.delete",
			ResourceType:  "rubric_template",
			ResourceID:    templateID,
			AfterSnapshot: map[string]any{"deleted": true},
		}); err != nil {
			h.writeError(c, err)
			return
		}
	}
	c.JSON(http.StatusOK, gin.H{"deleted": true})
}

func (h *TeacherWorkflowHandler) collectRubricFromAssignment(c *gin.Context) {
	user := h.currentUser(c)
	var in service.CollectRubricFromAssignmentInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	item, err := h.svc.CollectRubricFromAssignment(c.Request.Context(), user, in)
	h.writeJSON(c, http.StatusCreated, gin.H{"template": item}, err)
}

func (h *TeacherWorkflowHandler) listMessageTemplates(c *gin.Context) {
	user := h.currentUser(c)
	items, err := h.svc.ListMessageTemplates(c.Request.Context(), user, repository.TeacherMessageTemplateFilter{
		Scope:    c.Query("scope"),
		Category: c.Query("category"),
		Q:        c.Query("q"),
	})
	h.writeJSON(c, http.StatusOK, gin.H{"templates": items}, err)
}

func (h *TeacherWorkflowHandler) createMessageTemplate(c *gin.Context) {
	user := h.currentUser(c)
	var in service.MessageTemplateInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	item, err := h.svc.CreateMessageTemplate(c.Request.Context(), user, in)
	h.writeJSON(c, http.StatusCreated, gin.H{"template": item}, err)
}

func (h *TeacherWorkflowHandler) updateMessageTemplate(c *gin.Context) {
	user := h.currentUser(c)
	var in service.MessageTemplateInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	item, err := h.svc.UpdateMessageTemplate(c.Request.Context(), user, c.Param("id"), in)
	h.writeJSON(c, http.StatusOK, gin.H{"template": item}, err)
}

func (h *TeacherWorkflowHandler) deleteMessageTemplate(c *gin.Context) {
	user := h.currentUser(c)
	ctx := c.Request.Context()
	templateID := c.Param("id")
	deletedItem, err := h.svc.DeleteMessageTemplate(ctx, user, templateID)
	if err != nil {
		h.writeError(c, err)
		return
	}
	if h.auditSvc != nil && user != nil {
		var beforeSnap map[string]any
		if deletedItem != nil {
			beforeSnap = map[string]any{
				"id":            deletedItem.ID,
				"schoolId":      deletedItem.SchoolID,
				"creatorUserId": deletedItem.CreatorUserID,
				"scope":         deletedItem.Scope,
				"category":      deletedItem.Category,
				"title":         deletedItem.Title,
			}
		}
		if err := h.auditSvc.Record(ctx, service.AuditRecordInput{
			SchoolID:       user.SchoolID,
			ActorID:        user.ID,
			ActorRole:      user.Role,
			Action:         "message_template.delete",
			ResourceType:   "teacher_message_template",
			ResourceID:     templateID,
			BeforeSnapshot: beforeSnap,
			AfterSnapshot:  map[string]any{"deleted": true},
		}); err != nil {
			h.writeError(c, err)
			return
		}
	}
	c.JSON(http.StatusOK, gin.H{"deleted": true})
}

func (h *TeacherWorkflowHandler) getClassGradebookWeights(c *gin.Context) {
	user := h.currentUser(c)
	res, err := h.svc.GetClassGradebookWeights(c.Request.Context(), user, c.Param("classId"))
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *TeacherWorkflowHandler) updateClassGradebookWeights(c *gin.Context) {
	user := h.currentUser(c)
	ctx := c.Request.Context()
	classID := c.Param("classId")
	var in service.UpdateGradebookWeightsInput
	if !h.bindJSON(c, &in, false) {
		return
	}
	var beforeSnap map[string]any
	if h.auditSvc != nil {
		if beforeRec, beforeErr := h.svc.GetClassGradebookWeights(ctx, user, classID); beforeErr == nil && beforeRec != nil {
			beforeSnap = map[string]any{
				"configured":            beforeRec.Configured,
				"weights":               beforeRec.Weights,
				"missingCategoryPolicy": beforeRec.MissingCategoryPolicy,
				"dropLowestRules":       beforeRec.DropLowestRules,
			}
		}
	}
	res, err := h.svc.UpdateClassGradebookWeights(ctx, user, classID, in)
	if err != nil {
		h.writeError(c, err)
		return
	}
	if h.auditSvc != nil && user != nil {
		afterSnap := map[string]any{
			"weights":               in.Weights,
			"missingCategoryPolicy": in.MissingCategoryPolicy,
			"dropLowestRules":       in.DropLowestRules,
		}
		if res != nil {
			afterSnap["configured"] = res.Configured
			afterSnap["weights"] = res.Weights
			afterSnap["missingCategoryPolicy"] = res.MissingCategoryPolicy
			afterSnap["dropLowestRules"] = res.DropLowestRules
		}
		if err := h.auditSvc.Record(ctx, service.AuditRecordInput{
			SchoolID:       user.SchoolID,
			ActorID:        user.ID,
			ActorRole:      user.Role,
			Action:         "gradebook_weights.update",
			ResourceType:   "class_gradebook_weights",
			ResourceID:     classID,
			BeforeSnapshot: beforeSnap,
			AfterSnapshot:  afterSnap,
		}); err != nil {
			h.writeError(c, err)
			return
		}
	}
	c.JSON(http.StatusOK, res)
}

func (h *TeacherWorkflowHandler) getAssignmentQuestionAnalytics(c *gin.Context) {
	user := h.currentUser(c)
	res, err := h.svc.GetAssignmentQuestionAnalytics(c.Request.Context(), user, c.Param("assignmentId"))
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *TeacherWorkflowHandler) getStudentProfile360(c *gin.Context) {
	user := h.currentUser(c)
	res, err := h.svc.GetStudentProfile360(c.Request.Context(), user, c.Param("classId"), c.Param("studentId"))
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *TeacherWorkflowHandler) getClassMistakesAnalytics(c *gin.Context) {
	user := h.currentUser(c)
	filter := service.ClassMistakesAnalyticsFilter{
		TextbookID: strings.TrimSpace(c.Query("textbookId")),
		ChapterID:  strings.TrimSpace(c.Query("chapterId")),
		Subject:    strings.TrimSpace(c.Query("subject")),
	}
	if rawDays := strings.TrimSpace(c.Query("days")); rawDays != "" {
		if d, err := strconv.Atoi(rawDays); err == nil && d > 0 {
			filter.Days = d
		}
	}
	if rawLimit := strings.TrimSpace(c.Query("limit")); rawLimit != "" {
		if l, err := strconv.Atoi(rawLimit); err == nil && l > 0 {
			filter.Limit = l
		}
	}
	if rawSince := strings.TrimSpace(c.Query("since")); rawSince != "" {
		if ts, err := time.Parse(time.RFC3339, rawSince); err == nil {
			filter.Since = &ts
		} else if tsDate, err2 := time.Parse("2006-01-02", rawSince); err2 == nil {
			filter.Since = &tsDate
		}
	}
	res, err := h.svc.GetClassMistakesAnalytics(c.Request.Context(), user, c.Param("classId"), filter)
	h.writeJSON(c, http.StatusOK, res, err)
}
