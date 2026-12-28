package handler

import (
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

func (h *AIHandler) requireCustomInstructionsSvc(c *gin.Context) *service.AICustomInstructionsService {
	if h == nil || h.customInstructionsSvc == nil {
		h.writeError(c, apierror.Internal("自定义指令与提示词服务尚未就绪"))
		return nil
	}
	return h.customInstructionsSvc
}

func (h *AIHandler) listCustomInstructions(c *gin.Context) {
	svc := h.requireCustomInstructionsSvc(c)
	if svc == nil {
		return
	}
	user := h.currentUser(c)
	res, err := svc.ListInstructions(c.Request.Context(), user)
	if err != nil {
		h.writeError(c, err)
		return
	}
	c.JSON(http.StatusOK, res)
}

func (h *AIHandler) upsertPersonalInstruction(c *gin.Context) {
	svc := h.requireCustomInstructionsSvc(c)
	if svc == nil {
		return
	}
	var req service.UpsertInstructionRequest
	if !h.bindJSON(c, &req, false) {
		return
	}
	user := h.currentUser(c)
	item, err := svc.SavePersonalInstruction(c.Request.Context(), user, req)
	if err != nil {
		h.writeError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"instruction": item})
}

func (h *AIHandler) deletePersonalInstruction(c *gin.Context) {
	svc := h.requireCustomInstructionsSvc(c)
	if svc == nil {
		return
	}
	user := h.currentUser(c)
	deleted, err := svc.DeletePersonalInstruction(c.Request.Context(), user)
	if err != nil {
		h.writeError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"deleted": deleted})
}

func (h *AIHandler) upsertClassInstruction(c *gin.Context) {
	svc := h.requireCustomInstructionsSvc(c)
	if svc == nil {
		return
	}
	var req service.UpsertInstructionRequest
	if !h.bindJSON(c, &req, false) {
		return
	}
	user := h.currentUser(c)
	classID := strings.TrimSpace(c.Param("classId"))
	item, err := svc.SaveClassInstruction(c.Request.Context(), user, classID, req)
	if err != nil {
		h.writeError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"instruction": item})
}

func (h *AIHandler) deleteClassInstruction(c *gin.Context) {
	svc := h.requireCustomInstructionsSvc(c)
	if svc == nil {
		return
	}
	user := h.currentUser(c)
	classID := strings.TrimSpace(c.Param("classId"))
	deleted, err := svc.DeleteClassInstruction(c.Request.Context(), user, classID)
	if err != nil {
		h.writeError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"deleted": deleted})
}

func (h *AIHandler) listPromptTemplates(c *gin.Context) {
	svc := h.requireCustomInstructionsSvc(c)
	if svc == nil {
		return
	}
	user := h.currentUser(c)
	items, err := svc.ListPromptTemplates(c.Request.Context(), user)
	if err != nil {
		h.writeError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"items": items})
}

func (h *AIHandler) createPromptTemplate(c *gin.Context) {
	svc := h.requireCustomInstructionsSvc(c)
	if svc == nil {
		return
	}
	var req service.SavePromptTemplateRequest
	if !h.bindJSON(c, &req, false) {
		return
	}
	user := h.currentUser(c)
	item, err := svc.CreatePromptTemplate(c.Request.Context(), user, req)
	if err != nil {
		h.writeError(c, err)
		return
	}
	c.JSON(http.StatusCreated, gin.H{"template": item})
}

func (h *AIHandler) updatePromptTemplate(c *gin.Context) {
	svc := h.requireCustomInstructionsSvc(c)
	if svc == nil {
		return
	}
	var req service.SavePromptTemplateRequest
	if !h.bindJSON(c, &req, false) {
		return
	}
	user := h.currentUser(c)
	id := strings.TrimSpace(c.Param("id"))
	item, err := svc.UpdatePromptTemplate(c.Request.Context(), user, id, req)
	if err != nil {
		h.writeError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"template": item})
}

func (h *AIHandler) deletePromptTemplate(c *gin.Context) {
	svc := h.requireCustomInstructionsSvc(c)
	if svc == nil {
		return
	}
	user := h.currentUser(c)
	id := strings.TrimSpace(c.Param("id"))
	deleted, err := svc.DeletePromptTemplate(c.Request.Context(), user, id)
	if err != nil {
		h.writeError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"deleted": deleted})
}

func (h *AIHandler) recordPromptTemplateUse(c *gin.Context) {
	svc := h.requireCustomInstructionsSvc(c)
	if svc == nil {
		return
	}
	user := h.currentUser(c)
	id := strings.TrimSpace(c.Param("id"))
	item, err := svc.RecordPromptTemplateUse(c.Request.Context(), user, id)
	if err != nil {
		h.writeError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"template": item})
}
