package handler

import (
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

// SearchHandler 提供受鉴权保护的跨实体全局搜索接口 GET /api/search。
type SearchHandler struct {
	baseHandler
	store repository.SearchStore
}

// NewSearchHandler 构造全局搜索 HTTP 处理器。
func NewSearchHandler(
	store repository.SearchStore,
	authenticator *auth.Authenticator,
	isProduction bool,
) *SearchHandler {
	return &SearchHandler{
		baseHandler: newBaseHandler(authenticator, isProduction),
		store:       store,
	}
}

// RegisterRoutes 在 /api 路由组注册全局搜索端点。
func (h *SearchHandler) RegisterRoutes(api *gin.RouterGroup) {
	api.GET("/search", h.authenticator.RequireAuth("teacher", "student", "parent", "admin"), h.Search)
}

// Search 处理 GET /api/search?q=<keyword>&limit=<n>&types=<comma-separated>&studentId=<id> 请求。
func (h *SearchHandler) Search(c *gin.Context) {
	user := h.currentUser(c)
	if user == nil {
		h.writeError(c, apierror.New(http.StatusUnauthorized, "UNAUTHORIZED", "Authentication required"))
		return
	}
	if user.IsSandbox {
		if strings.TrimSpace(user.SchoolID) != auth.SandboxSchoolID {
			h.writeError(c, apierror.Forbidden("SANDBOX_TENANT_FORBIDDEN", "Sandbox session cannot access non-sandbox school resources"))
			return
		}
		h.writeError(c, apierror.Forbidden("SANDBOX_READ_ONLY", "Global search is unavailable in read-only sandbox mode"))
		return
	}

	rawQuery := strings.TrimSpace(c.Query("q"))
	if utf8.RuneCountInString(rawQuery) > repository.MaxSearchQueryLength {
		h.writeError(c, apierror.New(
			http.StatusBadRequest,
			"INVALID_INPUT",
			"Search query exceeds maximum length of 100 characters",
		))
		return
	}

	rawLimit := parseIntQuery(c, "limit", repository.DefaultSearchLimit)
	limit := repository.NormalizeSearchLimit(rawLimit)
	studentID := strings.TrimSpace(c.Query("studentId"))

	var entityTypes []repository.SearchEntityType
	if rawTypes := strings.TrimSpace(c.Query("types")); rawTypes != "" {
		parts := strings.Split(rawTypes, ",")
		seen := make(map[repository.SearchEntityType]struct{}, len(parts))
		for _, part := range parts {
			et := repository.SearchEntityType(strings.TrimSpace(part))
			if et == "" {
				continue
			}
			if _, valid := repository.ValidSearchEntityTypes[et]; !valid {
				h.writeError(c, apierror.New(
					http.StatusBadRequest,
					"INVALID_INPUT",
					"Unsupported search entity type: "+string(et),
				))
				return
			}
			if _, dup := seen[et]; !dup {
				seen[et] = struct{}{}
				entityTypes = append(entityTypes, et)
			}
		}
	}

	// 空关键词直接返回空分组结果，避免无效数据库查询
	if rawQuery == "" {
		c.JSON(http.StatusOK, &repository.SearchResponse{
			Query:      "",
			Limit:      limit,
			Total:      0,
			Groups:     []repository.SearchResultGroup{},
			Items:      []repository.SearchResultItem{},
			DurationMs: 0,
		})
		return
	}

	if h.store == nil {
		h.writeError(c, apierror.New(http.StatusServiceUnavailable, "SERVICE_UNAVAILABLE", "Search service is not configured"))
		return
	}

	resp, err := h.store.Search(c.Request.Context(), user, repository.SearchParams{
		Query:     rawQuery,
		Limit:     limit,
		Types:     entityTypes,
		StudentID: studentID,
	})
	h.writeJSON(c, http.StatusOK, resp, err)
}
