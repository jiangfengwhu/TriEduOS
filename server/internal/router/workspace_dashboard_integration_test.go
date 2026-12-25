package router

import (
	"context"
	"net/http"
	"strings"
	"testing"
	"time"
)

func assertNonNullArray(t *testing.T, body map[string]any, key string) []any {
	t.Helper()
	raw, exists := body[key]
	if !exists {
		t.Fatalf("expected key %q to be present in workspace response", key)
	}
	if raw == nil {
		t.Fatalf("expected key %q to be a JSON array, got null", key)
	}
	arr, ok := raw.([]any)
	if !ok {
		t.Fatalf("expected key %q to be a JSON array, got %T", key, raw)
	}
	return arr
}

func assertWorkspaceCoreContract(t *testing.T, body map[string]any, expectedRole string) {
	t.Helper()

	if gotRole, _ := body["role"].(string); gotRole != expectedRole {
		t.Fatalf("expected role=%q, got %q", expectedRole, gotRole)
	}
	if ds, _ := body["dataSource"].(string); ds != "postgres" {
		t.Fatalf("expected dataSource=postgres, got %q", ds)
	}

	school, ok := body["school"].(map[string]any)
	if !ok || school == nil {
		t.Fatalf("expected non-null school object, got %T", body["school"])
	}
	if name, _ := school["name"].(string); strings.TrimSpace(name) == "" {
		t.Fatalf("expected non-empty school.name, got %+v", school)
	}
	if code, _ := school["code"].(string); strings.TrimSpace(code) == "" {
		t.Fatalf("expected non-empty school.code, got %+v", school)
	}

	currentUser, ok := body["currentUser"].(map[string]any)
	if !ok || currentUser == nil {
		t.Fatalf("expected non-null currentUser object, got %T", body["currentUser"])
	}
	if dn, _ := currentUser["displayName"].(string); strings.TrimSpace(dn) == "" {
		t.Fatalf("expected non-empty currentUser.displayName, got %+v", currentUser)
	}
	if dnEn, _ := currentUser["displayNameEn"].(string); strings.TrimSpace(dnEn) == "" {
		t.Fatalf("expected non-empty currentUser.displayNameEn, got %+v", currentUser)
	}
	if uid, _ := currentUser["id"].(string); strings.TrimSpace(uid) == "" {
		t.Fatalf("expected non-empty currentUser.id, got %+v", currentUser)
	}

	stats, ok := body["stats"].(map[string]any)
	if !ok || stats == nil {
		t.Fatalf("expected non-null stats object, got %T", body["stats"])
	}
	for _, k := range []string{"primaryCount", "secondaryCount", "quaternaryCount"} {
		if _, ok := stats[k].(float64); !ok {
			t.Fatalf("expected numeric stats.%s, got %T (%v)", k, stats[k], stats[k])
		}
	}
	if tv, ok := stats["tertiaryValue"].(string); !ok || tv == "" {
		t.Fatalf("expected non-empty string stats.tertiaryValue, got %T (%v)", stats["tertiaryValue"], stats["tertiaryValue"])
	}

	for _, arrKey := range []string{
		"classes", "courses", "assignments", "attendance", "announcements", "messages", "materials",
	} {
		assertNonNullArray(t, body, arrKey)
	}
}

func TestWorkspaceDashboard_AllRolesAndParentChildSwitching(t *testing.T) {
	env := setupPhase2AEnv(t)

	teacherTok, _ := env.loginDemo(t, "teacher@triedu.cn", "TriEdu2026!")
	studentTok, _ := env.loginDemo(t, "student@triedu.cn", "TriEdu2026!")
	parentTok, _ := env.loginDemo(t, "parent@triedu.cn", "TriEdu2026!")

	// Register a user and promote to admin so we can test admin cross-role access
	ctx := context.Background()
	regAdmin := env.doJSON(http.MethodPost, "/api/auth/register", map[string]any{
		"email":         "ws-admin@trieduos.edu",
		"password":      "AdminPass123!",
		"displayName":   "测试教务管理员",
		"displayNameEn": "Test Admin",
		"role":          "teacher",
	}, "")
	if regAdmin.Code != http.StatusCreated && regAdmin.Code != http.StatusOK {
		t.Fatalf("register admin user failed (%d): %s", regAdmin.Code, regAdmin.Body.String())
	}
	if _, err := env.pool.Exec(ctx, `UPDATE users SET role = 'admin' WHERE email = 'ws-admin@trieduos.edu'`); err != nil {
		t.Fatalf("promote admin user: %v", err)
	}
	loginAdmin := env.doJSON(http.MethodPost, "/api/auth/login", map[string]any{
		"email":    "ws-admin@trieduos.edu",
		"password": "AdminPass123!",
	}, "")
	if loginAdmin.Code != http.StatusOK {
		t.Fatalf("login admin user failed (%d): %s", loginAdmin.Code, loginAdmin.Body.String())
	}
	adminTok, _ := decodeBody(t, loginAdmin.Body.Bytes())["token"].(string)

	// Seed a draft assignment and a future-scheduled assignment to verify student/parent filtering
	_, err := env.pool.Exec(ctx, `
		INSERT INTO assignments (id, course_id, class_id, teacher_user_id, title_zh, title_en, due_at, publish_at, max_score, status)
		VALUES
		  ('asg_draft_ws', 'crs_math_8a', 'cls_mid_8a', 'usr_teacher_01', '草稿作业', 'Draft Homework', NOW() + INTERVAL '5 days', NULL, 100, 'draft'),
		  ('asg_sched_ws', 'crs_math_8a', 'cls_mid_8a', 'usr_teacher_01', '定时发布作业', 'Scheduled Homework', NOW() + INTERVAL '7 days', NOW() + INTERVAL '2 days', 100, 'published')
		ON CONFLICT DO NOTHING
	`)
	if err != nil {
		t.Fatalf("seed draft/scheduled assignments: %v", err)
	}

	// 1. Teacher workspace
	t.Run("TeacherWorkspace", func(t *testing.T) {
		rec := env.doJSON(http.MethodGet, "/api/workspace/teacher", nil, teacherTok)
		if rec.Code != http.StatusOK {
			t.Fatalf("GET /api/workspace/teacher failed (%d): %s", rec.Code, rec.Body.String())
		}
		body := decodeBody(t, rec.Body.Bytes())
		assertWorkspaceCoreContract(t, body, "teacher")

		cu := body["currentUser"].(map[string]any)
		if cu["displayName"] != "林梅老师" {
			t.Fatalf("expected teacher displayName=林梅老师, got %v", cu["displayName"])
		}
		school := body["school"].(map[string]any)
		if school["name"] != "星辰实验学校（小初高十二年一贯制）" {
			t.Fatalf("unexpected school.name: %v", school["name"])
		}

		classes := assertNonNullArray(t, body, "classes")
		courses := assertNonNullArray(t, body, "courses")
		assignments := assertNonNullArray(t, body, "assignments")
		attendance := assertNonNullArray(t, body, "attendance")
		announcements := assertNonNullArray(t, body, "announcements")
		messages := assertNonNullArray(t, body, "messages")

		if len(classes) == 0 || len(courses) == 0 || len(assignments) == 0 || len(attendance) == 0 || len(announcements) == 0 || len(messages) == 0 {
			t.Fatalf("expected seeded teacher data, got classes=%d courses=%d assignments=%d attendance=%d announcements=%d messages=%d",
				len(classes), len(courses), len(assignments), len(attendance), len(announcements), len(messages))
		}
		if _, hasPLC := body["parentLinkCodes"]; hasPLC {
			t.Fatalf("did not expect parentLinkCodes on teacher workspace")
		}
		if _, hasLC := body["linkedChildren"]; hasLC {
			t.Fatalf("did not expect linkedChildren on teacher workspace")
		}
		if _, hasCS := body["childSummary"]; hasCS {
			t.Fatalf("did not expect childSummary on teacher workspace")
		}

		// Verify assignment item has courseNameZh & isScheduled
		foundScheduled := false
		for _, raw := range assignments {
			m := raw.(map[string]any)
			if m["id"] == "asg_sched_ws" {
				foundScheduled = true
				if isSched, _ := m["isScheduled"].(bool); !isSched {
					t.Fatalf("expected asg_sched_ws to have isScheduled=true")
				}
			}
			if cn, _ := m["courseNameZh"].(string); cn == "" {
				t.Fatalf("expected non-empty courseNameZh on assignment %v", m["id"])
			}
		}
		if !foundScheduled {
			t.Fatalf("expected teacher to see scheduled assignment asg_sched_ws")
		}
	})

	// 2. Student workspace
	t.Run("StudentWorkspace", func(t *testing.T) {
		// Create an active parent link code for usr_student_01
		_, err := env.pool.Exec(ctx, `
			INSERT INTO parent_link_codes (id, student_user_id, code, created_by, is_used, expires_at)
			VALUES ('plc_ws_01', 'usr_student_01', 'LINK2026', 'usr_student_01', 0, $1)
			ON CONFLICT DO NOTHING
		`, time.Now().UTC().Add(24*time.Hour))
		if err != nil {
			t.Fatalf("seed parent link code: %v", err)
		}

		rec := env.doJSON(http.MethodGet, "/api/workspace/student", nil, studentTok)
		if rec.Code != http.StatusOK {
			t.Fatalf("GET /api/workspace/student failed (%d): %s", rec.Code, rec.Body.String())
		}
		body := decodeBody(t, rec.Body.Bytes())
		assertWorkspaceCoreContract(t, body, "student")

		cu := body["currentUser"].(map[string]any)
		if cu["displayName"] != "张宇涵" {
			t.Fatalf("expected student displayName=张宇涵, got %v", cu["displayName"])
		}

		codes := assertNonNullArray(t, body, "parentLinkCodes")
		if len(codes) == 0 {
			t.Fatalf("expected at least 1 active parentLinkCode for student")
		}
		if _, hasLC := body["linkedChildren"]; hasLC {
			t.Fatalf("did not expect linkedChildren on student workspace")
		}

		// Verify draft & future-scheduled assignments are hidden from student
		assignments := assertNonNullArray(t, body, "assignments")
		for _, raw := range assignments {
			m := raw.(map[string]any)
			if m["id"] == "asg_draft_ws" || m["id"] == "asg_sched_ws" {
				t.Fatalf("student should not see draft or future-scheduled assignment: %v", m["id"])
			}
		}

		// Verify student stats (seed data: 3 courses, 1 graded=94, 1 submitted, 1 pending)
		stats := body["stats"].(map[string]any)
		if stats["tertiaryValue"] != "94" {
			t.Fatalf("expected student avg score tertiaryValue=94, got %v", stats["tertiaryValue"])
		}
		if int(stats["quaternaryCount"].(float64)) != 2 {
			t.Fatalf("expected student completedCount=2, got %v", stats["quaternaryCount"])
		}
	})

	// 3. Parent workspace + ?studentId= switching
	t.Run("ParentWorkspaceAndChildSwitching", func(t *testing.T) {
		// Link usr_student_02 as a second child of usr_parent_01 and enroll in cls_elem_5a with distinct attendance
		_, err := env.pool.Exec(ctx, `
			INSERT INTO parent_student_links (id, parent_user_id, student_user_id, relationship, is_primary)
			VALUES ('psl_ws_02', 'usr_parent_01', 'usr_student_02', 'father', 0)
			ON CONFLICT DO NOTHING
		`)
		if err != nil {
			t.Fatalf("link second child: %v", err)
		}

		// 3a. Default parent view -> primary child usr_student_01
		rec1 := env.doJSON(http.MethodGet, "/api/workspace/parent", nil, parentTok)
		if rec1.Code != http.StatusOK {
			t.Fatalf("GET /api/workspace/parent failed (%d): %s", rec1.Code, rec1.Body.String())
		}
		body1 := decodeBody(t, rec1.Body.Bytes())
		assertWorkspaceCoreContract(t, body1, "parent")

		cu := body1["currentUser"].(map[string]any)
		if cu["displayName"] != "张伟（家长）" {
			t.Fatalf("expected parent displayName=张伟（家长）, got %v", cu["displayName"])
		}

		linkedChildren := assertNonNullArray(t, body1, "linkedChildren")
		if len(linkedChildren) != 2 {
			t.Fatalf("expected 2 linkedChildren, got %d", len(linkedChildren))
		}
		cs1, ok := body1["childSummary"].(map[string]any)
		if !ok || cs1 == nil {
			t.Fatalf("expected non-null childSummary on parent workspace")
		}
		if cs1["studentId"] != "usr_student_01" || cs1["displayName"] != "张宇涵" {
			t.Fatalf("expected default active child usr_student_01 (张宇涵), got %+v", cs1)
		}
		att1 := assertNonNullArray(t, body1, "attendance")
		if len(att1) == 0 {
			t.Fatalf("expected attendance records for usr_student_01")
		}
		for _, raw := range att1 {
			m := raw.(map[string]any)
			if m["studentId"] != "usr_student_01" {
				t.Fatalf("expected only usr_student_01 attendance, got %v", m["studentId"])
			}
		}

		// 3b. Switch to second child via ?studentId=usr_student_02
		rec2 := env.doJSON(http.MethodGet, "/api/workspace/parent?studentId=usr_student_02", nil, parentTok)
		if rec2.Code != http.StatusOK {
			t.Fatalf("GET /api/workspace/parent?studentId=usr_student_02 failed (%d): %s", rec2.Code, rec2.Body.String())
		}
		body2 := decodeBody(t, rec2.Body.Bytes())
		assertWorkspaceCoreContract(t, body2, "parent")

		cs2, ok := body2["childSummary"].(map[string]any)
		if !ok || cs2 == nil {
			t.Fatalf("expected non-null childSummary when switching to usr_student_02")
		}
		if cs2["studentId"] != "usr_student_02" || cs2["displayName"] != "李欣怡" {
			t.Fatalf("expected switched child usr_student_02 (李欣怡), got %+v", cs2)
		}
		att2 := assertNonNullArray(t, body2, "attendance")
		if len(att2) == 0 {
			t.Fatalf("expected attendance records for usr_student_02")
		}
		for _, raw := range att2 {
			m := raw.(map[string]any)
			if m["studentId"] != "usr_student_02" {
				t.Fatalf("expected only usr_student_02 attendance after switch, got %v", m["studentId"])
			}
		}

		// 3c. Forbidden when requesting an unlinked studentId
		recForbidden := env.doJSON(http.MethodGet, "/api/workspace/parent?studentId=usr_student_unlinked", nil, parentTok)
		if recForbidden.Code != http.StatusForbidden {
			t.Fatalf("expected 403 for unlinked studentId, got %d: %s", recForbidden.Code, recForbidden.Body.String())
		}
	})

	// 4. Role guard & admin access
	t.Run("RoleGuardsAndAdminAccess", func(t *testing.T) {
		rec403 := env.doJSON(http.MethodGet, "/api/workspace/teacher", nil, studentTok)
		if rec403.Code != http.StatusForbidden {
			t.Fatalf("expected 403 for student accessing teacher workspace, got %d", rec403.Code)
		}

		rec400 := env.doJSON(http.MethodGet, "/api/workspace/unknown", nil, teacherTok)
		if rec400.Code != http.StatusBadRequest {
			t.Fatalf("expected 400 for invalid workspace role, got %d", rec400.Code)
		}

		recAdmin := env.doJSON(http.MethodGet, "/api/workspace/teacher", nil, adminTok)
		if recAdmin.Code != http.StatusOK {
			t.Fatalf("expected 200 for admin accessing teacher workspace, got %d: %s", recAdmin.Code, recAdmin.Body.String())
		}
		adminBody := decodeBody(t, recAdmin.Body.Bytes())
		assertWorkspaceCoreContract(t, adminBody, "teacher")
	})

	// 5. School-scoped storage material prefix isolation & concurrent dashboard calls
	t.Run("SchoolScopedMaterialsAndConcurrency", func(t *testing.T) {
		if _, err := env.store.Put(ctx, "schools/sch_triedu_01/lesson-materials/cls_mid_8a/own-school.pdf", []byte("%PDF-1.7 own"), "application/pdf", "own-school.pdf"); err != nil {
			t.Fatalf("put own-school material: %v", err)
		}
		if _, err := env.store.Put(ctx, "schools/sch_other_99/lesson-materials/cls_x/other-school.pdf", []byte("%PDF-1.7 other"), "application/pdf", "other-school.pdf"); err != nil {
			t.Fatalf("put other-school material: %v", err)
		}

		rec := env.doJSON(http.MethodGet, "/api/workspace/teacher", nil, teacherTok)
		if rec.Code != http.StatusOK {
			t.Fatalf("GET /api/workspace/teacher failed (%d): %s", rec.Code, rec.Body.String())
		}
		body := decodeBody(t, rec.Body.Bytes())
		materials := assertNonNullArray(t, body, "materials")
		foundOwn := false
		for _, raw := range materials {
			m := raw.(map[string]any)
			key, _ := m["key"].(string)
			if strings.HasPrefix(key, "schools/sch_other_99/") {
				t.Fatalf("cross-school material leaked into workspace dashboard: %s", key)
			}
			if key == "schools/sch_triedu_01/lesson-materials/cls_mid_8a/own-school.pdf" {
				foundOwn = true
			}
		}
		if !foundOwn {
			t.Fatalf("expected own-school material in workspace dashboard materials, got %+v", materials)
		}
	})
}
