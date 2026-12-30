package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
	"github.com/jiangfengwhu/TriEduOS/server/internal/storage"
)

func assertJSONNonEmptyString(t *testing.T, obj map[string]any, key, label string) string {
	t.Helper()
	raw, exists := obj[key]
	if !exists || raw == nil {
		t.Fatalf("%s: expected non-empty string field %q, got missing/null", label, key)
	}
	val, ok := raw.(string)
	if !ok || strings.TrimSpace(val) == "" {
		t.Fatalf("%s: expected non-empty string field %q, got %T (%v)", label, key, raw, raw)
	}
	return val
}

func assertJSONNonNullArray(t *testing.T, obj map[string]any, key, label string) []any {
	t.Helper()
	raw, exists := obj[key]
	if !exists || raw == nil {
		t.Fatalf("%s: expected non-null JSON array field %q, got missing/null", label, key)
	}
	arr, ok := raw.([]any)
	if !ok {
		t.Fatalf("%s: expected JSON array field %q, got %T", label, key, raw)
	}
	return arr
}

func assertTextbookItemContract(t *testing.T, item map[string]any, label string) {
	t.Helper()
	for _, field := range []string{
		"id",
		"regionCode",
		"regionNameZh",
		"regionNameEn",
		"stage",
		"schoolSystem",
		"semester",
		"subjectCode",
		"subjectZh",
		"titleZh",
		"titleEn",
		"editionName",
		"publisher",
	} {
		assertJSONNonEmptyString(t, item, field, label)
	}
	if grade, ok := item["gradeLevel"].(float64); !ok || grade <= 0 {
		t.Fatalf("%s: expected positive numeric gradeLevel, got %T (%v)", label, item["gradeLevel"], item["gradeLevel"])
	}
}

func assertTextbookChapterTreeContract(t *testing.T, ch map[string]any, label string) {
	t.Helper()
	id := assertJSONNonEmptyString(t, ch, "id", label)
	assertJSONNonEmptyString(t, ch, "textbookId", label+"("+id+")")
	assertJSONNonEmptyString(t, ch, "nodeType", label+"("+id+")")
	assertJSONNonEmptyString(t, ch, "code", label+"("+id+")")
	assertJSONNonEmptyString(t, ch, "titleZh", label+"("+id+")")

	if rawKP, exists := ch["keyPoints"]; exists && rawKP != nil {
		if _, ok := rawKP.([]any); !ok {
			t.Fatalf("%s(%s): expected keyPoints to be JSON array, got %T", label, id, rawKP)
		}
	}

	if rawChildren, exists := ch["children"]; exists && rawChildren != nil {
		children, ok := rawChildren.([]any)
		if !ok {
			t.Fatalf("%s(%s): expected children to be JSON array, got %T", label, id, rawChildren)
		}
		for idx, childRaw := range children {
			child, ok := childRaw.(map[string]any)
			if !ok {
				t.Fatalf("%s(%s).children[%d]: expected object, got %T", label, id, idx, childRaw)
			}
			assertTextbookChapterTreeContract(t, child, fmt.Sprintf("%s(%s).children[%d]", label, id, idx))
		}
	}
}

func assertWorkspaceResponseContract(t *testing.T, body map[string]any, expectedRole string) {
	t.Helper()
	label := fmt.Sprintf("workspace[%s]", expectedRole)

	if gotRole := assertJSONNonEmptyString(t, body, "role", label); gotRole != expectedRole {
		t.Fatalf("%s: expected role=%q, got %q", label, expectedRole, gotRole)
	}
	assertJSONNonEmptyString(t, body, "dataSource", label)

	school, ok := body["school"].(map[string]any)
	if !ok || school == nil {
		t.Fatalf("%s: expected non-null school object, got %T", label, body["school"])
	}
	assertJSONNonEmptyString(t, school, "name", label+".school")
	assertJSONNonEmptyString(t, school, "code", label+".school")

	currentUser, ok := body["currentUser"].(map[string]any)
	if !ok || currentUser == nil {
		t.Fatalf("%s: expected non-null currentUser object, got %T", label, body["currentUser"])
	}
	assertJSONNonEmptyString(t, currentUser, "id", label+".currentUser")
	assertJSONNonEmptyString(t, currentUser, "displayName", label+".currentUser")
	assertJSONNonEmptyString(t, currentUser, "displayNameEn", label+".currentUser")

	stats, ok := body["stats"].(map[string]any)
	if !ok || stats == nil {
		t.Fatalf("%s: expected non-null stats object, got %T", label, body["stats"])
	}
	for _, k := range []string{"primaryCount", "secondaryCount", "quaternaryCount"} {
		if _, ok := stats[k].(float64); !ok {
			t.Fatalf("%s.stats: expected numeric %q, got %T (%v)", label, k, stats[k], stats[k])
		}
	}
	assertJSONNonEmptyString(t, stats, "tertiaryValue", label+".stats")

	for _, arrKey := range []string{
		"classes",
		"courses",
		"assignments",
		"attendance",
		"announcements",
		"messages",
		"materials",
	} {
		assertJSONNonNullArray(t, body, arrKey, label)
	}
}

// TestContractSmoke_JSONSchemas verifies critical response struct JSON contracts
// (including regionNameZh, chapter id, and workspace required keys) without requiring a database.
func TestContractSmoke_JSONSchemas(t *testing.T) {
	t.Run("TextbookCatalogAndBindingContract", func(t *testing.T) {
		tb := repository.TextbookItem{
			ID:                   "tb_math_8a_pep",
			RegionCode:           "national",
			RegionNameZh:         "全国统编/通用",
			RegionNameEn:         "National Standard",
			Stage:                "middle",
			SchoolSystem:         "6-3",
			GradeLevel:           8,
			Semester:             "上册",
			SemesterEn:           "Semester 1",
			SubjectCode:          "math",
			SubjectZh:            "数学",
			SubjectEn:            "Mathematics",
			TitleZh:              "义务教育教科书·数学八年级上册",
			TitleEn:              "Mathematics Grade 8 Semester 1",
			EditionName:          "人教版",
			Publisher:            "人民教育出版社",
			RevisionYear:         2024,
			CurriculumStandardZh: "义务教育数学课程标准（2022年版）",
			CurriculumStandardEn: "Compulsory Education Math Standards (2022)",
			ChapterCount:         12,
		}

		rawItem, err := json.Marshal(tb)
		if err != nil {
			t.Fatalf("marshal TextbookItem: %v", err)
		}
		var itemMap map[string]any
		if err := json.Unmarshal(rawItem, &itemMap); err != nil {
			t.Fatalf("unmarshal TextbookItem: %v", err)
		}
		assertTextbookItemContract(t, itemMap, "TextbookItem")

		binding := repository.TextbookBinding{
			ID:          "ctb_contract_01",
			SchoolID:    "sch_01",
			ClassID:     "cls_mid_8a",
			ClassName:   "八年级(1)班",
			ClassNameEn: "Grade 8 Class 1",
			Stage:       "middle",
			SubjectCode: "math",
			SubjectZh:   "数学",
			TextbookID:  tb.ID,
			TitleZh:     tb.TitleZh,
			TitleEn:     tb.TitleEn,
			RegionCode:  tb.RegionCode,
			EditionName: tb.EditionName,
			Publisher:   tb.Publisher,
			GradeLevel:  tb.GradeLevel,
			Semester:    tb.Semester,
			Textbook:    tb,
		}
		rawBinding, err := json.Marshal(binding)
		if err != nil {
			t.Fatalf("marshal TextbookBinding: %v", err)
		}
		var bindingMap map[string]any
		if err := json.Unmarshal(rawBinding, &bindingMap); err != nil {
			t.Fatalf("unmarshal TextbookBinding: %v", err)
		}
		assertJSONNonEmptyString(t, bindingMap, "id", "TextbookBinding")
		assertJSONNonEmptyString(t, bindingMap, "stage", "TextbookBinding")
		nested, ok := bindingMap["textbook"].(map[string]any)
		if !ok || nested == nil {
			t.Fatalf("TextbookBinding: expected nested textbook object, got %T", bindingMap["textbook"])
		}
		assertTextbookItemContract(t, nested, "TextbookBinding.textbook")
	})

	t.Run("LessonChapterTreeContract", func(t *testing.T) {
		parentID := "ch_root_01"
		root := repository.TextbookChapter{
			ID:                 parentID,
			TextbookID:         "tb_math_8a_pep",
			SortOrder:          1,
			NodeType:           "unit",
			Code:               "第11章",
			TitleZh:            "三角形",
			TitleEn:            "Triangles",
			LearningObjectives: "理解三角形内角和与边角关系",
			KeyPoints:          []string{"三角形三边关系", "内角和定理"},
			Children: []repository.TextbookChapter{
				{
					ID:                 "ch_sec_01",
					TextbookID:         "tb_math_8a_pep",
					ParentID:           &parentID,
					SortOrder:          1,
					NodeType:           "section",
					Code:               "11.1",
					TitleZh:            "与三角形有关的线段",
					TitleEn:            "Segments Related to Triangles",
					LearningObjectives: "掌握高、中线、角平分线",
					KeyPoints:          []string{"三角形的高", "中线与重心"},
				},
			},
		}

		raw, err := json.Marshal(root)
		if err != nil {
			t.Fatalf("marshal TextbookChapter: %v", err)
		}
		var chMap map[string]any
		if err := json.Unmarshal(raw, &chMap); err != nil {
			t.Fatalf("unmarshal TextbookChapter: %v", err)
		}
		assertTextbookChapterTreeContract(t, chMap, "TextbookChapter")
	})

	t.Run("WorkspaceDashboardContract", func(t *testing.T) {
		resp := service.WorkspaceDashboardResponse{
			Role:       "teacher",
			DataSource: "postgres",
			School: service.WorkspaceSchool{
				ID:     "sch_01",
				Name:   "星辰实验学校",
				NameEn: "Starlight School",
				Code:   "STARLIGHT-K12",
			},
			CurrentUser: service.WorkspaceCurrentUser{
				ID:            "usr_teacher_01",
				DisplayName:   "林梅老师",
				DisplayNameEn: "Ms. Mei Lin",
			},
			Stats: service.WorkspaceStats{
				PrimaryCount:    3,
				SecondaryCount:  12,
				TertiaryValue:   "96%",
				QuaternaryCount: 4,
			},
			Classes:       make([]repository.SchoolClassSummary, 0),
			Courses:       make([]service.WorkspaceCourseItem, 0),
			Assignments:   make([]service.WorkspaceAssignmentItem, 0),
			Attendance:    make([]repository.AttendanceItem, 0),
			Announcements: make([]service.WorkspaceAnnouncementItem, 0),
			Messages:      make([]service.WorkspaceMessageItem, 0),
			Materials:     make([]storage.ObjectSummary, 0),
		}

		raw, err := json.Marshal(resp)
		if err != nil {
			t.Fatalf("marshal WorkspaceDashboardResponse: %v", err)
		}
		var wsMap map[string]any
		if err := json.Unmarshal(raw, &wsMap); err != nil {
			t.Fatalf("unmarshal WorkspaceDashboardResponse: %v", err)
		}
		assertWorkspaceResponseContract(t, wsMap, "teacher")
	})
}

type contractSmokeEnv struct {
	t        *testing.T
	engine   *gin.Engine
	pool     *pgxpool.Pool
	authRepo *repository.AuthRepository
}

func setupContractSmokeEnv(t *testing.T) *contractSmokeEnv {
	t.Helper()
	testDSN := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if testDSN == "" {
		t.Skip("TEST_DATABASE_URL is not set; skipping PostgreSQL 16 handler contract smoke test")
	}

	gin.SetMode(gin.TestMode)
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	adminPool, err := db.OpenPostgres(ctx, db.PoolConfig{URL: testDSN, MaxConns: 2, MinConns: 1})
	if err != nil {
		t.Fatalf("OpenPostgres(admin) failed: %v", err)
	}
	t.Cleanup(func() { adminPool.Close() })

	schemaName := fmt.Sprintf("test_contract_%d", time.Now().UTC().UnixNano())
	if _, err := adminPool.Exec(ctx, fmt.Sprintf(`CREATE SCHEMA "%s"`, schemaName)); err != nil {
		t.Fatalf("create isolated schema %s: %v", schemaName, err)
	}
	t.Cleanup(func() {
		cleanupCtx, cleanupCancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cleanupCancel()
		_, _ = adminPool.Exec(cleanupCtx, fmt.Sprintf(`DROP SCHEMA IF EXISTS "%s" CASCADE`, schemaName))
	})

	pool, err := db.OpenPostgres(ctx, db.PoolConfig{
		URL:        testDSN,
		MaxConns:   8,
		MinConns:   1,
		SearchPath: schemaName,
	})
	if err != nil {
		t.Fatalf("OpenPostgres(isolated) failed: %v", err)
	}
	t.Cleanup(func() { pool.Close() })

	migrationsDir := filepath.Join("..", "..", "migrations")
	if _, err := db.RunMigrations(ctx, pool, migrationsDir); err != nil {
		t.Fatalf("RunMigrations failed: %v", err)
	}

	localStore, err := storage.NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatalf("NewLocalStorage failed: %v", err)
	}

	sessionStore := auth.NewPostgresSessionStore(pool)
	authenticator := auth.NewAuthenticator("trieduos_session", sessionStore)

	authRepo := repository.NewAuthRepository(pool)
	classRepo := repository.NewClassRepository(pool)
	commRepo := repository.NewCommunicationRepository(pool)
	textbookRepo := repository.NewTextbookRepository(pool)
	asgRepo := repository.NewAssignmentRepository(pool)
	obsRepo := repository.NewObservabilityRepository(pool)
	auditRepo := repository.NewAuditRepository(pool)

	authSvc := service.NewAuthService(authRepo, classRepo)
	textbookSvc := service.NewTextbookService(textbookRepo, classRepo, localStore)
	asgSvc := service.NewAssignmentService(asgRepo, classRepo, commRepo, localStore)
	obsSvc := service.NewObservabilityService(obsRepo, service.ObservabilityOptions{
		IPPerMinute: 120,
		FPPerMinute: 2,
	})
	auditSvc := service.NewAuditService(auditRepo)
	t.Cleanup(func() { _ = obsSvc.Shutdown(context.Background()) })

	authHandler := NewAuthHandler(authSvc, authenticator, false, &stubMailer{configured: false, provider: "none"}, "http://127.0.0.1:8787", nil)
	textbookHandler := NewTextbookHandler(textbookSvc, authenticator, false)
	asgHandler := NewAssignmentHandler(asgSvc, authenticator, false)
	obsHandler := NewObservabilityHandler(obsSvc, authenticator, false)
	obsHandler.SetSystemScopeAccess(false, []string{"admin-contract@school.edu"}, []string{"usr_admin_contract_01"})
	obsHandler.SetAuditService(auditSvc)

	engine := gin.New()
	engine.Use(observability.RequestIDMiddleware(), gin.Recovery())
	api := engine.Group("/api")
	authHandler.RegisterRoutes(api)
	textbookHandler.RegisterRoutes(api)
	asgHandler.RegisterRoutes(api)
	obsHandler.RegisterRoutes(api)

	return &contractSmokeEnv{
		t:        t,
		engine:   engine,
		pool:     pool,
		authRepo: authRepo,
	}
}

func (e *contractSmokeEnv) doJSON(method, path string, payload any, token string) *httptest.ResponseRecorder {
	return e.doJSONWithHeaders(method, path, payload, token, nil)
}

func (e *contractSmokeEnv) doJSONWithHeaders(method, path string, payload any, token string, headers map[string]string) *httptest.ResponseRecorder {
	e.t.Helper()
	var body io.Reader
	if payload != nil {
		raw, err := json.Marshal(payload)
		if err != nil {
			e.t.Fatalf("marshal request payload: %v", err)
		}
		body = bytes.NewReader(raw)
	}
	req := httptest.NewRequest(method, path, body)
	if payload != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	e.engine.ServeHTTP(rec, req)
	return rec
}

func (e *contractSmokeEnv) decodeJSON(raw []byte) map[string]any {
	e.t.Helper()
	var m map[string]any
	if err := json.Unmarshal(raw, &m); err != nil {
		e.t.Fatalf("failed to decode JSON response: %v\nraw: %s", err, string(raw))
	}
	return m
}

func (e *contractSmokeEnv) loginDemoRole(role string) string {
	e.t.Helper()
	rec := e.doJSON(http.MethodPost, "/api/auth/demo", map[string]any{"role": role}, "")
	if rec.Code != http.StatusOK {
		e.t.Fatalf("demo login for role %q failed (%d): %s", role, rec.Code, rec.Body.String())
	}
	body := e.decodeJSON(rec.Body.Bytes())
	tok := assertJSONNonEmptyString(e.t, body, "token", "demoLogin("+role+")")
	return tok
}

// TestContractSmoke_LivePostgresEndpoints validates textbook catalog, lesson chapters,
// bindings, and tri-role workspace API response contracts against a live PostgreSQL 16 database.
func TestContractSmoke_LivePostgresEndpoints(t *testing.T) {
	env := setupContractSmokeEnv(t)

	teacherTok := env.loginDemoRole("teacher")
	studentTok := env.loginDemoRole("student")
	parentTok := env.loginDemoRole("parent")

	// 1. Textbook regions & catalog contract (explicitly guards regionNameZh and core metadata)
	var firstTextbookID string
	t.Run("TextbookRegionsAndCatalog", func(t *testing.T) {
		regRec := env.doJSON(http.MethodGet, "/api/textbooks/regions", nil, teacherTok)
		if regRec.Code != http.StatusOK {
			t.Fatalf("GET /api/textbooks/regions failed (%d): %s", regRec.Code, regRec.Body.String())
		}
		regBody := env.decodeJSON(regRec.Body.Bytes())
		regions := assertJSONNonNullArray(t, regBody, "regions", "GET /api/textbooks/regions")
		if len(regions) == 0 {
			t.Fatalf("expected seeded curriculum regions, got 0")
		}
		for i, raw := range regions {
			rObj, ok := raw.(map[string]any)
			if !ok {
				t.Fatalf("regions[%d]: expected object, got %T", i, raw)
			}
			assertJSONNonEmptyString(t, rObj, "code", fmt.Sprintf("regions[%d]", i))
			assertJSONNonEmptyString(t, rObj, "nameZh", fmt.Sprintf("regions[%d]", i))
			assertJSONNonEmptyString(t, rObj, "nameEn", fmt.Sprintf("regions[%d]", i))
		}

		tbRec := env.doJSON(http.MethodGet, "/api/textbooks", nil, teacherTok)
		if tbRec.Code != http.StatusOK {
			t.Fatalf("GET /api/textbooks failed (%d): %s", tbRec.Code, tbRec.Body.String())
		}
		tbBody := env.decodeJSON(tbRec.Body.Bytes())
		textbooks := assertJSONNonNullArray(t, tbBody, "textbooks", "GET /api/textbooks")
		if len(textbooks) == 0 {
			t.Fatalf("expected seeded textbooks in catalog, got 0")
		}
		var fallbackTextbookID string
		for i, raw := range textbooks {
			tbObj, ok := raw.(map[string]any)
			if !ok {
				t.Fatalf("textbooks[%d]: expected object, got %T", i, raw)
			}
			assertTextbookItemContract(t, tbObj, fmt.Sprintf("textbooks[%d]", i))
			id := tbObj["id"].(string)
			if i == 0 {
				fallbackTextbookID = id
			}
			if firstTextbookID == "" {
				if cnt, ok := tbObj["chapterCount"].(float64); ok && cnt > 0 {
					firstTextbookID = id
				}
			}
		}
		if firstTextbookID == "" {
			firstTextbookID = fallbackTextbookID
		}
	})

	// 2. Textbook detail & lesson chapters contract (explicitly guards chapter id and nested tree)
	t.Run("TextbookDetailAndChapters", func(t *testing.T) {
		if firstTextbookID == "" {
			t.Fatalf("missing firstTextbookID from catalog step")
		}
		detRec := env.doJSON(http.MethodGet, "/api/textbooks/"+firstTextbookID, nil, teacherTok)
		if detRec.Code != http.StatusOK {
			t.Fatalf("GET /api/textbooks/%s failed (%d): %s", firstTextbookID, detRec.Code, detRec.Body.String())
		}
		detBody := env.decodeJSON(detRec.Body.Bytes())
		tbObj, ok := detBody["textbook"].(map[string]any)
		if !ok || tbObj == nil {
			t.Fatalf("GET /api/textbooks/%s: expected non-null textbook object", firstTextbookID)
		}
		assertTextbookItemContract(t, tbObj, "textbookDetail.textbook")

		chapters := assertJSONNonNullArray(t, detBody, "chapters", "textbookDetail")
		if len(chapters) == 0 {
			t.Fatalf("GET /api/textbooks/%s: expected seeded chapters, got 0", firstTextbookID)
		}
		for i, raw := range chapters {
			chObj, ok := raw.(map[string]any)
			if !ok {
				t.Fatalf("chapters[%d]: expected object, got %T", i, raw)
			}
			assertTextbookChapterTreeContract(t, chObj, fmt.Sprintf("chapters[%d]", i))
		}
	})

	// 3. Textbook bindings & teacher lesson plans contract across roles
	t.Run("TextbookBindingsAndLessonPlans", func(t *testing.T) {
		for role, tok := range map[string]string{
			"teacher": teacherTok,
			"student": studentTok,
			"parent":  parentTok,
		} {
			rec := env.doJSON(http.MethodGet, "/api/textbooks/bindings", nil, tok)
			if rec.Code != http.StatusOK {
				t.Fatalf("GET /api/textbooks/bindings (%s) failed (%d): %s", role, rec.Code, rec.Body.String())
			}
			body := env.decodeJSON(rec.Body.Bytes())
			bindings := assertJSONNonNullArray(t, body, "bindings", "bindings("+role+")")
			for i, raw := range bindings {
				bObj, ok := raw.(map[string]any)
				if !ok {
					t.Fatalf("bindings(%s)[%d]: expected object, got %T", role, i, raw)
				}
				assertJSONNonEmptyString(t, bObj, "id", fmt.Sprintf("bindings(%s)[%d]", role, i))
				assertJSONNonEmptyString(t, bObj, "stage", fmt.Sprintf("bindings(%s)[%d]", role, i))
				nested, ok := bObj["textbook"].(map[string]any)
				if !ok || nested == nil {
					t.Fatalf("bindings(%s)[%d]: expected nested textbook object", role, i)
				}
				assertTextbookItemContract(t, nested, fmt.Sprintf("bindings(%s)[%d].textbook", role, i))
			}
		}

		lpRec := env.doJSON(http.MethodGet, "/api/teacher/lesson-plans", nil, teacherTok)
		if lpRec.Code != http.StatusOK {
			t.Fatalf("GET /api/teacher/lesson-plans failed (%d): %s", lpRec.Code, lpRec.Body.String())
		}
		lpBody := env.decodeJSON(lpRec.Body.Bytes())
		assertJSONNonNullArray(t, lpBody, "lessonPlans", "GET /api/teacher/lesson-plans")
	})

	// 4. Tri-role workspace dashboard contract
	t.Run("TriRoleWorkspaces", func(t *testing.T) {
		roleTokens := []struct {
			role  string
			token string
		}{
			{role: "teacher", token: teacherTok},
			{role: "student", token: studentTok},
			{role: "parent", token: parentTok},
		}
		for _, tc := range roleTokens {
			rec := env.doJSON(http.MethodGet, "/api/workspace/"+tc.role, nil, tc.token)
			if rec.Code != http.StatusOK {
				t.Fatalf("GET /api/workspace/%s failed (%d): %s", tc.role, rec.Code, rec.Body.String())
			}
			body := env.decodeJSON(rec.Body.Bytes())
			assertWorkspaceResponseContract(t, body, tc.role)
			if tc.role == "parent" {
				children := assertJSONNonNullArray(t, body, "linkedChildren", "workspace[parent]")
				if len(children) == 0 {
					t.Fatalf("workspace[parent]: expected seeded linkedChildren, got 0")
				}
			}
		}
	})

	// 5. Observability telemetry ingestion, admin diagnostics RBAC, and X-Request-ID / error.requestId contract
	t.Run("ObservabilityTelemetryAndAdminContract", func(t *testing.T) {
		ctx := context.Background()
		schoolID, err := env.authRepo.EnsureDefaultSchool(ctx)
		if err != nil {
			t.Fatalf("EnsureDefaultSchool failed: %v", err)
		}
		cred, err := auth.HashPassword("AdminSmokePass123!")
		if err != nil {
			t.Fatalf("HashPassword failed: %v", err)
		}
		adminUser := auth.AuthUser{
			ID:              "usr_admin_contract_01",
			SchoolID:        schoolID,
			Email:           "admin-contract@school.edu",
			DisplayName:     "契约测试管理员",
			DisplayNameEn:   "Contract Admin",
			Role:            "admin",
			PreferredLocale: "zh-CN",
		}
		if err := env.authRepo.CreateUserWithCredentials(ctx, adminUser, "prf_admin_contract_01", cred); err != nil {
			t.Fatalf("seed admin user failed: %v", err)
		}
		loginRec := env.doJSON(http.MethodPost, "/api/auth/login", map[string]any{
			"email":    adminUser.Email,
			"password": "AdminSmokePass123!",
		}, "")
		if loginRec.Code != http.StatusOK {
			t.Fatalf("admin login failed (%d): %s", loginRec.Code, loginRec.Body.String())
		}
		adminTok := assertJSONNonEmptyString(t, env.decodeJSON(loginRec.Body.Bytes()), "token", "adminLogin")

		assertErrorRequestIDContract := func(rec *httptest.ResponseRecorder, wantStatus int, wantCode string, wantReqID string, label string) {
			t.Helper()
			if rec.Code != wantStatus {
				t.Fatalf("%s: expected HTTP %d, got %d body=%s", label, wantStatus, rec.Code, rec.Body.String())
			}
			headerReqID := strings.TrimSpace(rec.Header().Get(observability.RequestIDHeader))
			if headerReqID == "" {
				t.Fatalf("%s: expected non-empty %s header", label, observability.RequestIDHeader)
			}
			if wantReqID != "" && headerReqID != wantReqID {
				t.Fatalf("%s: expected %s=%q, got %q", label, observability.RequestIDHeader, wantReqID, headerReqID)
			}
			body := env.decodeJSON(rec.Body.Bytes())
			errObj, ok := body["error"].(map[string]any)
			if !ok || errObj == nil {
				t.Fatalf("%s: expected error object, got %+v", label, body)
			}
			if gotCode := assertJSONNonEmptyString(t, errObj, "code", label+".error"); gotCode != wantCode {
				t.Fatalf("%s: expected error.code=%q, got %q", label, wantCode, gotCode)
			}
			gotReqID := assertJSONNonEmptyString(t, errObj, "requestId", label+".error")
			if gotReqID != headerReqID {
				t.Fatalf("%s: expected error.requestId=%q to match header %s=%q", label, gotReqID, observability.RequestIDHeader, headerReqID)
			}
		}

		// 5a. Single event ingestion -> 202
		singleRec := env.doJSONWithHeaders(http.MethodPost, "/api/v1/telemetry/client-errors", map[string]any{
			"eventId":        "evt_contract_single_1",
			"errorType":      "TypeError",
			"message":        "Contract smoke single error",
			"route":          "/teacher/dashboard",
			"releaseVersion": "v2026.12.26",
		}, teacherTok, map[string]string{
			observability.RequestIDHeader: "req-contract-single-001",
		})
		if singleRec.Code != http.StatusAccepted {
			t.Fatalf("single telemetry ingest failed (%d): %s", singleRec.Code, singleRec.Body.String())
		}
		if got := singleRec.Header().Get(observability.RequestIDHeader); got != "req-contract-single-001" {
			t.Fatalf("expected echoed X-Request-ID, got %q", got)
		}
		singleBody := env.decodeJSON(singleRec.Body.Bytes())
		if singleBody["accepted"] != float64(1) || singleBody["dropped"] != float64(0) {
			t.Fatalf("unexpected single ingest body: %+v", singleBody)
		}

		// 5b. Batch ingestion -> 202
		batchRec := env.doJSON(http.MethodPost, "/api/v1/telemetry/client-errors", map[string]any{
			"events": []map[string]any{
				{
					"eventId":        "evt_contract_batch_1",
					"errorType":      "ReferenceError",
					"message":        "Contract smoke batch error A",
					"route":          "/student/assignments",
					"releaseVersion": "v2026.12.26",
				},
				{
					"eventId":        "evt_contract_batch_2",
					"errorType":      "RangeError",
					"message":        "Contract smoke batch error B",
					"route":          "/student/assignments",
					"releaseVersion": "v2026.12.26",
				},
			},
		}, studentTok)
		if batchRec.Code != http.StatusAccepted {
			t.Fatalf("batch telemetry ingest failed (%d): %s", batchRec.Code, batchRec.Body.String())
		}
		batchBody := env.decodeJSON(batchRec.Body.Bytes())
		if batchBody["accepted"] != float64(2) || batchBody["dropped"] != float64(0) {
			t.Fatalf("unexpected batch ingest body: %+v", batchBody)
		}

		// 5c. All-invalid batch -> 400 INVALID_TELEMETRY_PAYLOAD with matching X-Request-ID and error.requestId
		invalidBatchRec := env.doJSONWithHeaders(http.MethodPost, "/api/v1/telemetry/client-errors", map[string]any{
			"events": []map[string]any{
				{},
				{"errorType": "  ", "message": ""},
			},
		}, teacherTok, map[string]string{
			observability.RequestIDHeader: "req-contract-invalid-001",
		})
		assertErrorRequestIDContract(invalidBatchRec, http.StatusBadRequest, "INVALID_TELEMETRY_PAYLOAD", "req-contract-invalid-001", "invalidBatch")

		// 5d. Fingerprint rate limit -> 429 TELEMETRY_RATE_LIMITED with generated X-Request-ID matching error.requestId
		rlPayload := map[string]any{
			"events": []map[string]any{
				{"errorType": "RateLimitTestError", "message": "duplicate fingerprint event", "route": "/rate-limit"},
			},
		}
		for i := range 2 {
			okRec := env.doJSON(http.MethodPost, "/api/v1/telemetry/client-errors", rlPayload, teacherTok)
			if okRec.Code != http.StatusAccepted {
				t.Fatalf("rate-limit warmup %d expected 202, got %d body=%s", i, okRec.Code, okRec.Body.String())
			}
		}
		rlRec := env.doJSON(http.MethodPost, "/api/v1/telemetry/client-errors", rlPayload, teacherTok)
		assertErrorRequestIDContract(rlRec, http.StatusTooManyRequests, "TELEMETRY_RATE_LIMITED", "", "rateLimitedBatch")

		// 5e. Non-admin access to /api/v1/observability/errors/* -> 403 with consistent requestId
		for role, tok := range map[string]string{"teacher": teacherTok, "student": studentTok} {
			forbidRec := env.doJSONWithHeaders(http.MethodGet, "/api/v1/observability/errors/groups", nil, tok, map[string]string{
				observability.RequestIDHeader: "req-contract-forbid-" + role,
			})
			assertErrorRequestIDContract(forbidRec, http.StatusForbidden, "FORBIDDEN", "req-contract-forbid-"+role, "nonAdminGroups("+role+")")
		}

		// 5f. Admin queries /groups, /groups/:groupId, and /events -> 200 with expected contract schema
		groupsRec := env.doJSON(http.MethodGet, "/api/v1/observability/errors/groups", nil, adminTok)
		if groupsRec.Code != http.StatusOK {
			t.Fatalf("admin GET /groups failed (%d): %s", groupsRec.Code, groupsRec.Body.String())
		}
		groupsBody := env.decodeJSON(groupsRec.Body.Bytes())
		groups := assertJSONNonNullArray(t, groupsBody, "groups", "GET /api/v1/observability/errors/groups")
		if len(groups) == 0 {
			t.Fatalf("expected at least 1 persisted error group, got 0")
		}
		if _, ok := groupsBody["summary"].(map[string]any); !ok {
			t.Fatalf("expected summary object in /groups response, got %T", groupsBody["summary"])
		}
		firstGroup, ok := groups[0].(map[string]any)
		if !ok {
			t.Fatalf("expected group object, got %T", groups[0])
		}
		firstGroupID := assertJSONNonEmptyString(t, firstGroup, "id", "groups[0]")

		detailRec := env.doJSON(http.MethodGet, "/api/v1/observability/errors/groups/"+firstGroupID, nil, adminTok)
		if detailRec.Code != http.StatusOK {
			t.Fatalf("admin GET /groups/%s failed (%d): %s", firstGroupID, detailRec.Code, detailRec.Body.String())
		}
		detailBody := env.decodeJSON(detailRec.Body.Bytes())
		if _, ok := detailBody["group"].(map[string]any); !ok {
			t.Fatalf("expected group object in detail response, got %T", detailBody["group"])
		}
		assertJSONNonNullArray(t, detailBody, "events", "GET /api/v1/observability/errors/groups/:groupId")

		eventsRec := env.doJSON(http.MethodGet, "/api/v1/observability/errors/events?eventId=evt_contract_single_1", nil, adminTok)
		if eventsRec.Code != http.StatusOK {
			t.Fatalf("admin GET /events failed (%d): %s", eventsRec.Code, eventsRec.Body.String())
		}
		eventsBody := env.decodeJSON(eventsRec.Body.Bytes())
		events := assertJSONNonNullArray(t, eventsBody, "events", "GET /api/v1/observability/errors/events")
		if len(events) != 1 {
			t.Fatalf("expected 1 matching event for evt_contract_single_1, got %d", len(events))
		}

		// 5g. PATCH /api/v1/observability/errors/groups/:groupId contract:
		// non-admin 403, invalid status 400, valid status transitions (open -> resolved -> ignored -> open) 200 + persistence + audit logs.
		patchPath := "/api/v1/observability/errors/groups/" + firstGroupID
		for role, tok := range map[string]string{"teacher": teacherTok, "student": studentTok} {
			forbidPatchRec := env.doJSONWithHeaders(http.MethodPatch, patchPath, map[string]any{
				"status": "resolved",
			}, tok, map[string]string{
				observability.RequestIDHeader: "req-contract-patch-forbid-" + role,
			})
			assertErrorRequestIDContract(
				forbidPatchRec,
				http.StatusForbidden,
				"FORBIDDEN",
				"req-contract-patch-forbid-"+role,
				"nonAdminPatchGroup("+role+")",
			)
		}

		invalidStatusRec := env.doJSONWithHeaders(http.MethodPatch, patchPath, map[string]any{
			"status": "invalid_status",
		}, adminTok, map[string]string{
			observability.RequestIDHeader: "req-contract-patch-invalid-status",
		})
		assertErrorRequestIDContract(
			invalidStatusRec,
			http.StatusBadRequest,
			"INVALID_STATUS",
			"req-contract-patch-invalid-status",
			"adminPatchGroupInvalidStatus",
		)

		transitions := []struct {
			status            string
			resolvedInRelease string
		}{
			{status: repository.ErrorGroupStatusResolved, resolvedInRelease: "v2026.12.28"},
			{status: repository.ErrorGroupStatusIgnored},
			{status: repository.ErrorGroupStatusOpen},
		}
		for _, tc := range transitions {
			payload := map[string]any{"status": tc.status}
			if tc.resolvedInRelease != "" {
				payload["resolvedInRelease"] = tc.resolvedInRelease
			}
			patchRec := env.doJSON(http.MethodPatch, patchPath, payload, adminTok)
			if patchRec.Code != http.StatusOK {
				t.Fatalf("admin PATCH %s status=%s failed (%d): %s", patchPath, tc.status, patchRec.Code, patchRec.Body.String())
			}
			patchBody := env.decodeJSON(patchRec.Body.Bytes())
			patchedGroup, ok := patchBody["group"].(map[string]any)
			if !ok {
				t.Fatalf("PATCH %s status=%s: expected group object, got %T", patchPath, tc.status, patchBody["group"])
			}
			if got := assertJSONNonEmptyString(t, patchedGroup, "status", "PATCH group("+tc.status+")"); got != tc.status {
				t.Fatalf("PATCH %s: expected status=%q, got %q", patchPath, tc.status, got)
			}
			if tc.resolvedInRelease != "" {
				if gotRel := assertJSONNonEmptyString(t, patchedGroup, "resolvedInRelease", "PATCH group("+tc.status+")"); gotRel != tc.resolvedInRelease {
					t.Fatalf("PATCH %s: expected resolvedInRelease=%q, got %q", patchPath, tc.resolvedInRelease, gotRel)
				}
				assertJSONNonEmptyString(t, patchedGroup, "resolvedBy", "PATCH group("+tc.status+")")
			}

			// Verify persisted status via subsequent GET
			verifyRec := env.doJSON(http.MethodGet, patchPath, nil, adminTok)
			if verifyRec.Code != http.StatusOK {
				t.Fatalf("GET %s after PATCH status=%s failed (%d): %s", patchPath, tc.status, verifyRec.Code, verifyRec.Body.String())
			}
			verifyBody := env.decodeJSON(verifyRec.Body.Bytes())
			persistedGroup, ok := verifyBody["group"].(map[string]any)
			if !ok {
				t.Fatalf("GET %s after PATCH: expected group object, got %T", patchPath, verifyBody["group"])
			}
			if got := assertJSONNonEmptyString(t, persistedGroup, "status", "GET persisted group("+tc.status+")"); got != tc.status {
				t.Fatalf("GET %s after PATCH: expected persisted status=%q, got %q", patchPath, tc.status, got)
			}
		}

		// Verify audit logs were persisted for all 3 error group status updates
		var auditCount int
		if err := env.pool.QueryRow(
			context.Background(),
			`SELECT COUNT(*) FROM security_audit_logs
			 WHERE action = 'observability.error_group.status_update'
			   AND resource_type = 'observability_error_group'
			   AND resource_id = $1`,
			firstGroupID,
		).Scan(&auditCount); err != nil {
			t.Fatalf("query observability status update audit logs failed: %v", err)
		}
		if auditCount < len(transitions) {
			t.Fatalf("expected at least %d audit log rows for observability.error_group.status_update on %s, got %d", len(transitions), firstGroupID, auditCount)
		}
	})
}
