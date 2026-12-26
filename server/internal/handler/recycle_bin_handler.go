package handler

import (
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

type RecycleBinHandler struct {
	baseHandler
	svc *service.RecycleBinService
}

func NewRecycleBinHandler(svc *service.RecycleBinService, authenticator *auth.Authenticator, isProd bool) *RecycleBinHandler {
	return &RecycleBinHandler{
		baseHandler: newBaseHandler(authenticator, isProd),
		svc:         svc,
	}
}

func (h *RecycleBinHandler) RegisterRoutes(api *gin.RouterGroup) {
	teacherOrAdmin := h.authenticator.RequireAuth("teacher", "admin")
	adminOnly := h.authenticator.RequireAuth("admin")

	rb := api.Group("/recycle-bin")
	rb.GET("", teacherOrAdmin, h.listItems)
	rb.POST("/:entityType/:id/restore", teacherOrAdmin, h.restoreItem)
	rb.DELETE("/:entityType/:id", teacherOrAdmin, h.permanentDeleteItem)
	rb.POST("/purge-expired", adminOnly, h.purgeExpired)
}

func (h *RecycleBinHandler) listItems(c *gin.Context) {
	user := h.currentUser(c)
	entityType := c.Query("entityType")
	res, err := h.svc.ListItems(c.Request.Context(), user, entityType)
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *RecycleBinHandler) restoreItem(c *gin.Context) {
	user := h.currentUser(c)
	res, err := h.svc.RestoreItem(c.Request.Context(), user, c.Param("entityType"), c.Param("id"))
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *RecycleBinHandler) permanentDeleteItem(c *gin.Context) {
	user := h.currentUser(c)
	res, err := h.svc.PermanentDeleteItem(c.Request.Context(), user, c.Param("entityType"), c.Param("id"))
	h.writeJSON(c, http.StatusOK, res, err)
}

func (h *RecycleBinHandler) purgeExpired(c *gin.Context) {
	user := h.currentUser(c)
	res, err := h.svc.PurgeExpiredForAdmin(c.Request.Context(), user)
	h.writeJSON(c, http.StatusOK, res, err)
}
