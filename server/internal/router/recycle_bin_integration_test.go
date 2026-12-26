package router

import (
	"context"
	"net/http"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

func TestSoftDeleteRecycleBin_EndToEnd(t *testing.T) {
	env := setupPhase2AEnv(t)
	ctx := context.Background()

	// 1. Seed users: owner teacher, another teacher in same school, student, school admin, and cross-school teacher.
	ownerID, ownerToken, _ := env.registerUser("rb.owner@trieduos.edu", "SecurePass123!", "王老师", "teacher")
	_, otherTeacherToken, _ := env.registerUser("rb.other@trieduos.edu", "SecurePass123!", "李老师", "teacher")
	stuID, stuToken, _ := env.registerUser("rb.student@trieduos.edu", "SecurePass123!", "小明", "student")
	adminActor := seedSecUser(t, env, "usr_rb_admin", auth.DefaultSchoolID, "rb.admin@trieduos.edu", "SecurePass123!", "admin", "教务管理员")
	adminToken := adminActor.Token

	otherSchoolID := "sch_rb_other"
	if _, err := env.pool.Exec(ctx, `
		INSERT INTO schools (id, name, name_en, code)
		VALUES ($1, '他校实验中学', 'Other School', 'OTHRB')
	`, otherSchoolID); err != nil {
		t.Fatalf("insert other school: %v", err)
	}
	otherSchoolTeacher := seedSecUser(t, env, "usr_rb_other_school_teacher", otherSchoolID, "rb.other.school@other.edu", "SecurePass123!", "teacher", "外校老师")

	// 2. Owner teacher creates class and student joins.
	clsRec := env.doJSON(http.MethodPost, "/api/classes", map[string]any{
		"className":    "八年级(2)班",
		"classNameEn":  "Grade 8 Class 2",
		"gradeLevel":   8,
		"subject":      "数学",
		"academicYear": "2025-2026",
	}, ownerToken)
	if clsRec.Code != http.StatusCreated {
		t.Fatalf("create class failed: %d %s", clsRec.Code, clsRec.Body.String())
	}
	clsBody := decodeJSONMap(t, clsRec)
	classID := clsBody["class"].(map[string]any)["id"].(string)
	inviteCode := clsBody["inviteCode"].(map[string]any)["code"].(string)

	if joinRec := env.doJSON(http.MethodPost, "/api/classes/join", map[string]any{"code": inviteCode}, stuToken); joinRec.Code != http.StatusOK {
		t.Fatalf("student join failed: %d %s", joinRec.Code, joinRec.Body.String())
	}

	// 3. Create an assignment, student submits, teacher grades it (score=92, feedback="很棒").
	dueAt := time.Now().UTC().Add(48 * time.Hour).Format(time.RFC3339)
	asgRec := env.doJSON(http.MethodPost, "/api/classes/"+classID+"/assignments", map[string]any{
		"titleZh":       "勾股定理单元测试",
		"titleEn":       "Pythagorean Unit Quiz",
		"descriptionZh": "完成全部计算题",
		"dueAt":         dueAt,
		"maxScore":      100,
		"status":        "published",
	}, ownerToken)
	if asgRec.Code != http.StatusCreated {
		t.Fatalf("create assignment failed: %d %s", asgRec.Code, asgRec.Body.String())
	}
	asgID := decodeJSONMap(t, asgRec)["assignment"].(map[string]any)["id"].(string)

	subRec := env.doJSON(http.MethodPost, "/api/assignments/"+asgID+"/submit", map[string]any{
		"content": "a^2 + b^2 = c^2",
	}, stuToken)
	if subRec.Code != http.StatusOK && subRec.Code != http.StatusCreated {
		t.Fatalf("student submit failed: %d %s", subRec.Code, subRec.Body.String())
	}
	subID := decodeJSONMap(t, subRec)["submission"].(map[string]any)["id"].(string)

	gradeRec := env.doJSON(http.MethodPut, "/api/submissions/"+subID+"/grade", map[string]any{
		"score":    92,
		"feedback": "解题步骤规范，继续保持！",
	}, ownerToken)
	if gradeRec.Code != http.StatusOK {
		t.Fatalf("grade submission failed: %d %s", gradeRec.Code, gradeRec.Body.String())
	}

	// 4. Create a lesson plan, an announcement, and a textbook document.
	lpRec := env.doJSON(http.MethodPost, "/api/teacher/lesson-plans", map[string]any{
		"classId":         classID,
		"stage":           "middle",
		"gradeLevel":      8,
		"subject":         "数学",
		"topic":           "勾股定理精讲教案",
		"durationMinutes": 45,
	}, ownerToken)
	if lpRec.Code != http.StatusCreated {
		t.Fatalf("create lesson plan failed: %d %s", lpRec.Code, lpRec.Body.String())
	}
	lpID := decodeJSONMap(t, lpRec)["lessonPlan"].(map[string]any)["id"].(string)

	annRec := env.doJSON(http.MethodPost, "/api/announcements", map[string]any{
		"classId":  classID,
		"titleZh":  "周五数学测验通知",
		"titleEn":  "Friday Math Quiz Notice",
		"bodyZh":   "请带好直尺与圆规",
		"bodyEn":   "Please bring ruler and compass",
		"audience": "all",
		"priority": "important",
	}, ownerToken)
	if annRec.Code != http.StatusCreated {
		t.Fatalf("create announcement failed: %d %s", annRec.Code, annRec.Body.String())
	}
	annID := decodeJSONMap(t, annRec)["announcement"].(map[string]any)["id"].(string)

	docID := "doc_rb_test_01"
	r2Key := "schools/" + auth.DefaultSchoolID + "/lesson-materials/" + ownerID + "/pythagorean.pdf"
	if _, err := env.pool.Exec(ctx, `
		INSERT INTO textbook_documents (
			id, school_id, uploader_user_id, class_id, r2_key, filename, mime_type, file_size, source_type, parse_status
		) VALUES ($1, $2, $3, $4, $5, '勾股定理课件.pdf', 'application/pdf', 2048, 'courseware', 'ready')
	`, docID, auth.DefaultSchoolID, ownerID, classID, r2Key); err != nil {
		t.Fatalf("seed textbook_document: %v", err)
	}

	// 5. Soft-delete all four assets via standard DELETE endpoints.
	for _, tc := range []struct {
		name string
		path string
	}{
		{"assignment", "/api/assignments/" + asgID},
		{"lesson_plan", "/api/teacher/lesson-plans/" + lpID},
		{"announcement", "/api/announcements/" + annID},
		{"document", "/api/documents/" + docID},
	} {
		rec := env.doJSON(http.MethodDelete, tc.path, nil, ownerToken)
		if rec.Code != http.StatusOK {
			t.Fatalf("soft-delete %s failed: %d %s", tc.name, rec.Code, rec.Body.String())
		}
	}

	// 6. Verify none of the soft-deleted records appear in active lists, student view, or search.
	stuAsgList := decodeJSONMap(t, env.doJSON(http.MethodGet, "/api/student/assignments", nil, stuToken))
	if arr, ok := stuAsgList["assignments"].([]any); ok && len(arr) != 0 {
		t.Fatalf("expected 0 active student assignments after soft delete, got %d", len(arr))
	}
	teacherAsgList := decodeJSONMap(t, env.doJSON(http.MethodGet, "/api/classes/"+classID+"/assignments", nil, ownerToken))
	if arr, ok := teacherAsgList["assignments"].([]any); ok && len(arr) != 0 {
		t.Fatalf("expected 0 active teacher assignments after soft delete, got %d", len(arr))
	}
	lpList := decodeJSONMap(t, env.doJSON(http.MethodGet, "/api/teacher/lesson-plans?classId="+classID, nil, ownerToken))
	if arr, ok := lpList["lessonPlans"].([]any); ok && len(arr) != 0 {
		t.Fatalf("expected 0 active lesson plans after soft delete, got %d", len(arr))
	}
	annList := decodeJSONMap(t, env.doJSON(http.MethodGet, "/api/announcements?classId="+classID, nil, ownerToken))
	if arr, ok := annList["announcements"].([]any); ok {
		for _, raw := range arr {
			if m, ok := raw.(map[string]any); ok && m["id"] == annID {
				t.Fatalf("soft-deleted announcement %s should not appear in /api/announcements", annID)
			}
		}
	}
	docList := decodeJSONMap(t, env.doJSON(http.MethodGet, "/api/documents", nil, ownerToken))
	if arr, ok := docList["documents"].([]any); ok {
		for _, raw := range arr {
			if m, ok := raw.(map[string]any); ok && m["id"] == docID {
				t.Fatalf("soft-deleted document %s should not appear in /api/documents", docID)
			}
		}
	}

	// Verify student submission row is still intact in DB (not cascade-deleted).
	var subScore float64
	var subFeedback string
	if err := env.pool.QueryRow(ctx, `SELECT score, feedback FROM submissions WHERE id = $1 AND student_user_id = $2`, subID, stuID).Scan(&subScore, &subFeedback); err != nil {
		t.Fatalf("expected submission to remain intact after assignment soft delete: %v", err)
	}
	if subScore != 92 || subFeedback != "解题步骤规范，继续保持！" {
		t.Fatalf("unexpected submission data after soft delete: score=%v feedback=%q", subScore, subFeedback)
	}

	// 7. Verify RBAC & multi-tenant isolation on recycle bin endpoints.
	if r := env.doJSON(http.MethodGet, "/api/recycle-bin", nil, stuToken); r.Code != http.StatusForbidden {
		t.Fatalf("expected student to get 403 on recycle bin, got %d", r.Code)
	}
	if r := env.doJSON(http.MethodPost, "/api/recycle-bin/assignment/"+asgID+"/restore", nil, otherTeacherToken); r.Code != http.StatusForbidden {
		t.Fatalf("expected non-owner teacher to get 403 restoring assignment, got %d", r.Code)
	}
	if r := env.doJSON(http.MethodPost, "/api/recycle-bin/assignment/"+asgID+"/restore", nil, otherSchoolTeacher.Token); r.Code != http.StatusForbidden {
		t.Fatalf("expected cross-school teacher to get 403 restoring assignment, got %d", r.Code)
	}
	if r := env.doJSON(http.MethodDelete, "/api/recycle-bin/lesson_plan/"+lpID, nil, otherTeacherToken); r.Code != http.StatusForbidden {
		t.Fatalf("expected non-owner teacher to get 403 permanently deleting lesson plan, got %d", r.Code)
	}

	// 8. Owner teacher lists recycle bin -> sees all 4 items with remainingDays == 30.
	rbRec := env.doJSON(http.MethodGet, "/api/recycle-bin", nil, ownerToken)
	if rbRec.Code != http.StatusOK {
		t.Fatalf("list recycle bin failed: %d %s", rbRec.Code, rbRec.Body.String())
	}
	rbBody := decodeJSONMap(t, rbRec)
	rbItems := rbBody["items"].([]any)
	if len(rbItems) != 4 {
		t.Fatalf("expected 4 items in owner recycle bin, got %d", len(rbItems))
	}
	counts := rbBody["counts"].(map[string]any)
	if int(counts["all"].(float64)) != 4 || int(counts["assignment"].(float64)) != 1 {
		t.Fatalf("unexpected recycle bin counts: %+v", counts)
	}

	// Type filter test
	rbAsgRec := env.doJSON(http.MethodGet, "/api/recycle-bin?entityType=assignment", nil, ownerToken)
	if rbAsgRec.Code != http.StatusOK {
		t.Fatalf("filter recycle bin by assignment failed: %d", rbAsgRec.Code)
	}
	rbAsgItems := decodeJSONMap(t, rbAsgRec)["items"].([]any)
	if len(rbAsgItems) != 1 {
		t.Fatalf("expected 1 assignment in filtered recycle bin, got %d", len(rbAsgItems))
	}
	firstAsgItem := rbAsgItems[0].(map[string]any)
	if int(firstAsgItem["remainingDays"].(float64)) != 30 {
		t.Fatalf("expected remainingDays=30, got %v", firstAsgItem["remainingDays"])
	}

	// 9. Restore the assignment and verify it reappears with intact student submission & grade!
	restoreRec := env.doJSON(http.MethodPost, "/api/recycle-bin/assignment/"+asgID+"/restore", nil, ownerToken)
	if restoreRec.Code != http.StatusOK {
		t.Fatalf("restore assignment failed: %d %s", restoreRec.Code, restoreRec.Body.String())
	}

	stuAsgAfter := decodeJSONMap(t, env.doJSON(http.MethodGet, "/api/student/assignments", nil, stuToken))
	asgArr := stuAsgAfter["assignments"].([]any)
	if len(asgArr) != 1 {
		t.Fatalf("expected 1 student assignment after restore, got %d", len(asgArr))
	}
	restoredAsg := asgArr[0].(map[string]any)
	if restoredAsg["id"] != asgID {
		t.Fatalf("expected restored assignment id %s, got %v", asgID, restoredAsg["id"])
	}
	if restoredAsg["score"] != float64(92) {
		t.Fatalf("expected restored submission score 92, got %v", restoredAsg["score"])
	}
	if restoredAsg["feedback"] != "解题步骤规范，继续保持！" {
		t.Fatalf("expected restored submission feedback preserved, got %v", restoredAsg["feedback"])
	}

	// 10. Permanently delete lesson plan -> verify physically removed from DB.
	permRec := env.doJSON(http.MethodDelete, "/api/recycle-bin/lesson_plan/"+lpID, nil, ownerToken)
	if permRec.Code != http.StatusOK {
		t.Fatalf("permanent delete lesson plan failed: %d %s", permRec.Code, permRec.Body.String())
	}
	var lpCount int
	if err := env.pool.QueryRow(ctx, `SELECT COUNT(*) FROM lesson_plans WHERE id = $1`, lpID).Scan(&lpCount); err != nil {
		t.Fatalf("query lesson_plans count: %v", err)
	}
	if lpCount != 0 {
		t.Fatalf("expected permanently deleted lesson plan to be removed from DB, got count=%d", lpCount)
	}

	// 11. Verify 30-day TTL purge: backdate announcement to 31 days ago, keep document at 29 days ago.
	if _, err := env.pool.Exec(ctx, `UPDATE announcements SET deleted_at = NOW() - INTERVAL '31 days' WHERE id = $1`, annID); err != nil {
		t.Fatalf("backdate announcement: %v", err)
	}
	if _, err := env.pool.Exec(ctx, `UPDATE textbook_documents SET deleted_at = NOW() - INTERVAL '29 days' WHERE id = $1`, docID); err != nil {
		t.Fatalf("backdate document: %v", err)
	}

	// Teacher cannot trigger admin purge
	if r := env.doJSON(http.MethodPost, "/api/recycle-bin/purge-expired", nil, ownerToken); r.Code != http.StatusForbidden {
		t.Fatalf("expected teacher to get 403 on purge-expired, got %d", r.Code)
	}
	// Admin triggers purge-expired
	purgeRec := env.doJSON(http.MethodPost, "/api/recycle-bin/purge-expired", nil, adminToken)
	if purgeRec.Code != http.StatusOK {
		t.Fatalf("admin purge-expired failed: %d %s", purgeRec.Code, purgeRec.Body.String())
	}
	purgeBody := decodeJSONMap(t, purgeRec)
	if int(purgeBody["announcements"].(float64)) != 1 || int(purgeBody["textbookDocuments"].(float64)) != 0 {
		t.Fatalf("expected 1 expired announcement purged and 0 documents purged, got %+v", purgeBody)
	}

	var annExists, docExists int
	_ = env.pool.QueryRow(ctx, `SELECT COUNT(*) FROM announcements WHERE id = $1`, annID).Scan(&annExists)
	_ = env.pool.QueryRow(ctx, `SELECT COUNT(*) FROM textbook_documents WHERE id = $1`, docID).Scan(&docExists)
	if annExists != 0 || docExists != 1 {
		t.Fatalf("expected annExists=0 docExists=1 after TTL purge, got ann=%d doc=%d", annExists, docExists)
	}
}
