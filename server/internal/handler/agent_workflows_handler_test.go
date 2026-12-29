package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/agent"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

func setupWorkflowTestRouter(t *testing.T, user *auth.AuthUser) *gin.Engine {
	t.Helper()
	gin.SetMode(gin.TestMode)
	rt := agent.NewRuntimeService(nil, nil, nil)
	t.Cleanup(func() { _ = rt.Shutdown(context.Background()) })

	h := NewAgentHandler(rt, nil, false)
	engine := gin.New()
	g := engine.Group("/api/agent", func(c *gin.Context) {
		c.Set("auth_user", user)
		c.Next()
	})
	g.GET("/workflows/templates", h.listWorkflowTemplates)
	g.GET("/workflows", h.listWorkflows)
	g.POST("/workflows", h.createWorkflow)
	g.PATCH("/workflows/:workflowId", h.updateWorkflow)
	g.POST("/workflows/:workflowId/toggle", h.toggleWorkflow)
	g.DELETE("/workflows/:workflowId", h.deleteWorkflow)
	g.GET("/workflows/:workflowId/runs", h.listWorkflowRuns)
	g.POST("/workflows/:workflowId/trigger", h.triggerWorkflowNow)
	return engine
}

func TestAgentWorkflowsHandler_TemplatesByRole(t *testing.T) {
	teacherEngine := setupWorkflowTestRouter(t, &auth.AuthUser{ID: "t1", SchoolID: "s1", Role: "teacher"})
	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/agent/workflows/templates", nil)
	teacherEngine.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200 for teacher templates, got %d: %s", w.Code, w.Body.String())
	}
	var resp struct {
		Templates []agent.WorkflowTemplateInfo `json:"templates"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode response failed: %v", err)
	}
	if len(resp.Templates) != 2 {
		t.Fatalf("expected 2 templates for teacher, got %d", len(resp.Templates))
	}

	studentEngine := setupWorkflowTestRouter(t, &auth.AuthUser{ID: "st1", SchoolID: "s1", Role: "student"})
	w2 := httptest.NewRecorder()
	req2 := httptest.NewRequest(http.MethodGet, "/api/agent/workflows/templates", nil)
	studentEngine.ServeHTTP(w2, req2)
	if w2.Code != http.StatusOK {
		t.Fatalf("expected 200 for student templates, got %d: %s", w2.Code, w2.Body.String())
	}
	var studentResp struct {
		Templates []agent.WorkflowTemplateInfo `json:"templates"`
	}
	if err := json.Unmarshal(w2.Body.Bytes(), &studentResp); err != nil {
		t.Fatalf("decode student response failed: %v", err)
	}
	if len(studentResp.Templates) != 1 || studentResp.Templates[0].TemplateType != agent.TemplateStudentWeeklyReviewBrief {
		t.Fatalf("expected 1 student_weekly_review_brief template for student, got %+v", studentResp.Templates)
	}
}

func TestAgentWorkflowsHandler_CreateValidation(t *testing.T) {
	parentEngine := setupWorkflowTestRouter(t, &auth.AuthUser{ID: "p1", SchoolID: "s1", Role: "parent"})
	body := bytes.NewBufferString(`{"templateType":"parent_weekly_growth_brief"}`)
	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/agent/workflows", body)
	req.Header.Set("Content-Type", "application/json")
	parentEngine.ServeHTTP(w, req)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 when parent omits studentId, got %d: %s", w.Code, w.Body.String())
	}

	studentEngine := setupWorkflowTestRouter(t, &auth.AuthUser{ID: "st1", SchoolID: "s1", Role: "student"})
	// 学生尝试传入他人 studentId 必须被 403 拒绝
	wOther := httptest.NewRecorder()
	reqOther := httptest.NewRequest(http.MethodPost, "/api/agent/workflows", bytes.NewBufferString(`{"templateType":"student_weekly_review_brief","studentId":"st2"}`))
	reqOther.Header.Set("Content-Type", "application/json")
	studentEngine.ServeHTTP(wOther, reqOther)
	if wOther.Code != http.StatusForbidden {
		t.Fatalf("expected 403 when student passes other studentId, got %d: %s", wOther.Code, wOther.Body.String())
	}

	// 学生尝试传入 classId 必须被 400 拒绝
	wClass := httptest.NewRecorder()
	reqClass := httptest.NewRequest(http.MethodPost, "/api/agent/workflows", bytes.NewBufferString(`{"templateType":"custom_prompt","name":"晚间复盘","customPrompt":"整理今日错题","classId":"cls_1"}`))
	reqClass.Header.Set("Content-Type", "application/json")
	studentEngine.ServeHTTP(wClass, reqClass)
	if wClass.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 when student passes classId, got %d: %s", wClass.Code, wClass.Body.String())
	}
}
