package router

import (
	"bytes"
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

func TestWave20B_ClassCollaboratorsLifecycleAndCSVExport(t *testing.T) {
	env := setupPhase2AEnv(t)
	ctx := context.Background()

	// 1. Register homeroom teacher, same-school subject teacher, same-school assistant,
	//    two students, and one admin (same school).
	homeroomID, homeroomToken, _ := env.registerUser("w20b.homeroom@trieduos.edu", "SecurePass123!", "班主任张老师", "teacher")
	subjectTeacherID, subjectTeacherToken, _ := env.registerUser("w20b.math@trieduos.edu", "SecurePass123!", "数学李老师", "teacher")
	assistantID, assistantToken, _ := env.registerUser("w20b.ta@trieduos.edu", "SecurePass123!", "助教王老师", "teacher")
	stu1ID, stu1Token, _ := env.registerUser("w20b.stu1@trieduos.edu", "SecurePass123!", "=SUM(1,2)同学", "student")
	_, stu2Token, _ := env.registerUser("w20b.stu2@trieduos.edu", "SecurePass123!", "正常同学", "student")
	adminActor := seedSecUser(t, env, "usr_w20b_admin", auth.DefaultSchoolID, "w20b.admin@trieduos.edu", "SecurePass123!", "admin", "教务主任")
	adminToken := adminActor.Token

	// Also insert a cross-school teacher to verify strict school_id isolation.
	otherSchoolID := "sch_w20b_other"
	otherTeacherID := "usr_w20b_other_teacher"
	if _, err := env.pool.Exec(ctx, `
		INSERT INTO schools (id, name, name_en, code)
		VALUES ($1, '他校实验中学', 'Other School', 'OTH20B')
	`, otherSchoolID); err != nil {
		t.Fatalf("insert other school: %v", err)
	}
	if _, err := env.pool.Exec(ctx, `
		INSERT INTO users (id, school_id, email, display_name, display_name_en, role, status)
		VALUES ($1, $2, 'other.teacher@other.edu', '外校老师', 'Other Teacher', 'teacher', 'active')
	`, otherTeacherID, otherSchoolID); err != nil {
		t.Fatalf("insert other school teacher: %v", err)
	}

	// 2. Homeroom teacher creates class + student 1 joins + create a study group.
	createRec := env.doJSON(http.MethodPost, "/api/classes", map[string]any{
		"className":    "七年级(1)班",
		"classNameEn":  "Grade 7 Class 1",
		"gradeLevel":   7,
		"subject":      "语文",
		"academicYear": "2025-2026",
	}, homeroomToken)
	if createRec.Code != http.StatusCreated {
		t.Fatalf("create class failed: %d %s", createRec.Code, createRec.Body.String())
	}
	createBody := decodeJSONMap(t, createRec)
	classID := createBody["class"].(map[string]any)["id"].(string)
	inviteCode := createBody["inviteCode"].(map[string]any)["code"].(string)

	if joinRec := env.doJSON(http.MethodPost, "/api/classes/join", map[string]any{"code": inviteCode}, stu1Token); joinRec.Code != http.StatusOK {
		t.Fatalf("student 1 join failed: %d %s", joinRec.Code, joinRec.Body.String())
	}
	if grpRec := env.doJSON(http.MethodPost, "/api/classes/"+classID+"/study-groups", map[string]any{
		"name":       "培优小组",
		"tier":       "challenge",
		"studentIds": []string{stu1ID},
	}, homeroomToken); grpRec.Code != http.StatusCreated {
		t.Fatalf("create study group failed: %d %s", grpRec.Code, grpRec.Body.String())
	}

	// 3. Before adding collaborator: subject teacher cannot list students or view class.
	if r := env.doJSON(http.MethodGet, "/api/classes/"+classID+"/students", nil, subjectTeacherToken); r.Code != http.StatusForbidden {
		t.Fatalf("expected 403 before collaborator added, got %d", r.Code)
	}

	// 4. Cross-school isolation: homeroom teacher cannot add teacher from another school.
	if r := env.doJSON(http.MethodPost, "/api/classes/"+classID+"/teachers", map[string]any{
		"teacherUserId": otherTeacherID,
		"role":          "subject_teacher",
		"subjectLabel":  "物理",
	}, homeroomToken); r.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for cross-school collaborator, got %d %s", r.Code, r.Body.String())
	}

	// 5. Add same-school subject_teacher and assistant.
	addSubj := env.doJSON(http.MethodPost, "/api/classes/"+classID+"/teachers", map[string]any{
		"email":        "w20b.math@trieduos.edu",
		"role":         "subject_teacher",
		"subjectLabel": "数学",
	}, homeroomToken)
	if addSubj.Code != http.StatusCreated {
		t.Fatalf("add subject teacher failed: %d %s", addSubj.Code, addSubj.Body.String())
	}
	addTA := env.doJSON(http.MethodPost, "/api/classes/"+classID+"/teachers", map[string]any{
		"teacherUserId": assistantID,
		"role":          "assistant",
		"subjectLabel":  "班务助教",
	}, homeroomToken)
	if addTA.Code != http.StatusCreated {
		t.Fatalf("add assistant failed: %d %s", addTA.Code, addTA.Body.String())
	}

	// 6. Collaborator now sees class in GET /api/classes, can view students, and IsTeacherOfStudent == true.
	subjClasses := decodeJSONMap(t, env.doJSON(http.MethodGet, "/api/classes", nil, subjectTeacherToken))["classes"].([]any)
	if len(subjClasses) != 1 || subjClasses[0].(map[string]any)["id"].(string) != classID {
		t.Fatalf("expected subject teacher to see class %s, got %v", classID, subjClasses)
	}
	if r := env.doJSON(http.MethodGet, "/api/classes/"+classID+"/students", nil, subjectTeacherToken); r.Code != http.StatusOK {
		t.Fatalf("expected subject teacher to read students, got %d %s", r.Code, r.Body.String())
	}
	classRepo := repository.NewClassRepository(env.pool)
	isTeacherOfStu, err := classRepo.IsTeacherOfStudent(ctx, &auth.AuthUser{
		ID:       subjectTeacherID,
		SchoolID: "sch_triedu_01",
		Role:     "teacher",
	}, stu1ID)
	if err != nil || !isTeacherOfStu {
		t.Fatalf("expected IsTeacherOfStudent=true for collaborator, got (%v, %v)", isTeacherOfStu, err)
	}

	// 7. Permission guardrails: subject_teacher & assistant get 403 on edit/archive/restore/promote/add/remove homeroom.
	if r := env.doJSON(http.MethodPatch, "/api/classes/"+classID, map[string]any{
		"className": "无权修改", "gradeLevel": 7, "academicYear": "2025-2026",
	}, subjectTeacherToken); r.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for subject teacher editing class, got %d", r.Code)
	}
	if r := env.doJSON(http.MethodPost, "/api/classes/"+classID+"/archive", map[string]any{}, subjectTeacherToken); r.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for subject teacher archiving class, got %d", r.Code)
	}
	if r := env.doJSON(http.MethodDelete, "/api/classes/"+classID+"/teachers/"+homeroomID, nil, subjectTeacherToken); r.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for subject teacher removing homeroom, got %d", r.Code)
	}
	if r := env.doJSON(http.MethodPost, "/api/classes/"+classID+"/promote", map[string]any{
		"className": "八年级(1)班", "gradeLevel": 8,
	}, assistantToken); r.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for assistant promoting class, got %d", r.Code)
	}
	// Even homeroom/admin cannot remove the homeroom teacher.
	if r := env.doJSON(http.MethodDelete, "/api/classes/"+classID+"/teachers/"+homeroomID, nil, adminToken); r.Code != http.StatusForbidden {
		t.Fatalf("expected 403 when admin tries to remove homeroom teacher, got %d", r.Code)
	}

	// 8. Subject teacher CAN export roster CSV with UTF-8 BOM and formula-injection escaping.
	exportRec := env.doJSON(http.MethodGet, "/api/classes/"+classID+"/students/export", nil, subjectTeacherToken)
	if exportRec.Code != http.StatusOK {
		t.Fatalf("CSV export failed: %d %s", exportRec.Code, exportRec.Body.String())
	}
	csvBytes := exportRec.Body.Bytes()
	if !bytes.HasPrefix(csvBytes, []byte{0xEF, 0xBB, 0xBF}) {
		t.Fatalf("expected UTF-8 BOM prefix on exported CSV")
	}
	if !strings.Contains(string(csvBytes), "'=SUM(1,2)同学") {
		t.Fatalf("expected formula injection payload to be escaped in CSV, got: %s", string(csvBytes))
	}

	// 9. Homeroom teacher edits class and removes assistant collaborator.
	if r := env.doJSON(http.MethodPatch, "/api/classes/"+classID, map[string]any{
		"className":    "七年级(1)班·实验班",
		"classNameEn":  "Grade 7 Class 1 Honors",
		"gradeLevel":   7,
		"subject":      "语文",
		"academicYear": "2025-2026",
	}, homeroomToken); r.Code != http.StatusOK {
		t.Fatalf("edit class failed: %d %s", r.Code, r.Body.String())
	}
	if r := env.doJSON(http.MethodDelete, "/api/classes/"+classID+"/teachers/"+assistantID, nil, homeroomToken); r.Code != http.StatusOK {
		t.Fatalf("remove assistant failed: %d %s", r.Code, r.Body.String())
	}

	// 10. Archive class -> deactivates invite code -> blocks POST /api/classes/join -> hidden from active list -> visible in archived list -> restore works.
	if r := env.doJSON(http.MethodPost, "/api/classes/"+classID+"/archive", map[string]any{}, homeroomToken); r.Code != http.StatusOK {
		t.Fatalf("archive class failed: %d %s", r.Code, r.Body.String())
	}
	if joinBlocked := env.doJSON(http.MethodPost, "/api/classes/join", map[string]any{"code": inviteCode}, stu2Token); joinBlocked.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 when joining archived class, got %d %s", joinBlocked.Code, joinBlocked.Body.String())
	}
	activeClasses := decodeJSONMap(t, env.doJSON(http.MethodGet, "/api/classes?status=active", nil, homeroomToken))["classes"].([]any)
	if len(activeClasses) != 0 {
		t.Fatalf("expected archived class to be hidden from active list, got %d", len(activeClasses))
	}
	archivedClasses := decodeJSONMap(t, env.doJSON(http.MethodGet, "/api/classes?status=archived", nil, homeroomToken))["classes"].([]any)
	if len(archivedClasses) != 1 {
		t.Fatalf("expected 1 archived class, got %d", len(archivedClasses))
	}
	if r := env.doJSON(http.MethodPost, "/api/classes/"+classID+"/restore", map[string]any{}, adminToken); r.Code != http.StatusOK {
		t.Fatalf("admin restore class failed: %d %s", r.Code, r.Body.String())
	}

	// 11. Single-transaction promote class -> copies students + study groups + archives source class + records promoted_from_class_id.
	promoteRec := env.doJSON(http.MethodPost, "/api/classes/"+classID+"/promote", map[string]any{
		"className":          "八年级(1)班",
		"classNameEn":        "Grade 8 Class 1",
		"gradeLevel":         8,
		"academicYear":       "2026-2027",
		"copyStudyGroups":    true,
		"archiveSourceClass": true,
	}, homeroomToken)
	if promoteRec.Code != http.StatusCreated {
		t.Fatalf("promote class failed: %d %s", promoteRec.Code, promoteRec.Body.String())
	}
	promoteData := decodeJSONMap(t, promoteRec)
	newClass := promoteData["class"].(map[string]any)
	newClassID := newClass["id"].(string)
	if newClass["promotedFromClassId"].(string) != classID {
		t.Fatalf("expected promotedFromClassId=%s, got %v", classID, newClass["promotedFromClassId"])
	}
	if int(promoteData["copiedStudents"].(float64)) != 1 || int(promoteData["copiedStudyGroups"].(float64)) != 1 {
		t.Fatalf("expected 1 copied student and 1 copied study group, got %v", promoteData)
	}
	if promoteData["sourceArchived"].(bool) != true {
		t.Fatalf("expected sourceArchived=true")
	}

	// Verify new class has student 1 and cloned study group.
	newRoster := decodeJSONMap(t, env.doJSON(http.MethodGet, "/api/classes/"+newClassID+"/students", nil, homeroomToken))["students"].([]any)
	if len(newRoster) != 1 {
		t.Fatalf("expected 1 student in promoted class, got %d", len(newRoster))
	}
	newGroups := decodeJSONMap(t, env.doJSON(http.MethodGet, "/api/classes/"+newClassID+"/study-groups", nil, homeroomToken))["studyGroups"].([]any)
	if len(newGroups) != 1 {
		t.Fatalf("expected 1 cloned study group in promoted class, got %d", len(newGroups))
	}

	// 12. Verify security audit logs recorded sensitive lifecycle actions.
	var auditCount int
	if err := env.pool.QueryRow(ctx, `
		SELECT COUNT(*)::int
		FROM security_audit_logs
		WHERE action IN ('class.updated', 'class.archived', 'class.restored', 'class.promoted', 'class.teacher_added', 'class.teacher_removed', 'class_roster.exported')
	`).Scan(&auditCount); err != nil {
		t.Fatalf("query security_audit_logs: %v", err)
	}
	if auditCount < 7 {
		t.Fatalf("expected at least 7 lifecycle audit records, got %d", auditCount)
	}
}
