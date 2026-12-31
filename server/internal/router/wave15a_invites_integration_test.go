package router

import (
	"context"
	"net/http"
	"testing"
)

func TestWave15A_PreInvitesAutoEnroll_MultiGuardianReuse_AndBatchParentLinks(t *testing.T) {
	env := setupPhase2AEnv(t)

	// 1. Register teacher, other teacher, and one already-registered student
	teacherID, teacherToken, _ := env.registerUser("w15a.teacher@trieduos.edu", "SecurePass123!", "李老师", "teacher")
	_, otherTeacherToken, _ := env.registerUser("w15a.other.teacher@trieduos.edu", "SecurePass123!", "王老师", "teacher")
	_, existingStuToken, _ := env.registerUser("w15a.existing@trieduos.edu", "SecurePass123!", "已注册同学", "student")

	// 2. Teacher creates a class
	createClassRec := env.doJSON(http.MethodPost, "/api/classes", map[string]any{
		"className":    "初二(3)班",
		"classNameEn":  "Grade 8 Class 3",
		"gradeLevel":   8,
		"subject":      "数学",
		"academicYear": "2026-2027",
	}, teacherToken)
	if createClassRec.Code != http.StatusCreated {
		t.Fatalf("create class failed: %d %s", createClassRec.Code, createClassRec.Body.String())
	}
	classID := decodeJSONMap(t, createClassRec)["class"].(map[string]any)["id"].(string)

	// 3. Batch import with mixed rows: existing student, unregistered students (unclaimed placeholder), invalid email
	importRec := env.doJSON(http.MethodPost, "/api/classes/"+classID+"/students/import", map[string]any{
		"items": []map[string]any{
			{"row": 2, "email": "w15a.existing@trieduos.edu", "displayName": "已注册同学"},
			{"row": 3, "email": "w15a.pending@trieduos.edu", "displayName": "待激活同学"},
			{"row": 4, "email": "w15a.revoke@trieduos.edu", "displayName": "待撤销同学"},
			{"row": 5, "email": "not-an-email", "displayName": "格式错误"},
		},
	}, teacherToken)
	if importRec.Code != http.StatusOK {
		t.Fatalf("batch import failed: %d %s", importRec.Code, importRec.Body.String())
	}
	importData := decodeJSONMap(t, importRec)
	added := importData["added"].([]any)
	unclaimedCreated := importData["unclaimedCreated"].([]any)
	preInvited := importData["preInvited"].([]any)
	rowErrors := importData["errors"].([]any)
	if len(added) != 3 || len(unclaimedCreated) != 2 || len(preInvited) != 0 || len(rowErrors) != 1 {
		t.Fatalf("unexpected import counts: added=%d unclaimedCreated=%d preInvited=%d errors=%d body=%s",
			len(added), len(unclaimedCreated), len(preInvited), len(rowErrors), importRec.Body.String())
	}
	var revokeStudentID string
	for _, raw := range unclaimedCreated {
		m := raw.(map[string]any)
		if m["email"].(string) == "w15a.revoke@trieduos.edu" {
			revokeStudentID = m["studentId"].(string)
		}
	}
	if revokeStudentID == "" {
		t.Fatalf("could not find unclaimed studentId for w15a.revoke@trieduos.edu")
	}

	// 4. Re-importing same rows is idempotent (both existing and unclaimed student -> alreadyEnrolled)
	importAgainRec := env.doJSON(http.MethodPost, "/api/classes/"+classID+"/students/import", map[string]any{
		"items": []map[string]any{
			{"row": 2, "email": "w15a.existing@trieduos.edu"},
			{"row": 3, "email": "w15a.pending@trieduos.edu", "displayName": "待激活同学"},
		},
	}, teacherToken)
	if importAgainRec.Code != http.StatusOK {
		t.Fatalf("second batch import failed: %d %s", importAgainRec.Code, importAgainRec.Body.String())
	}
	importAgainData := decodeJSONMap(t, importAgainRec)
	if len(importAgainData["alreadyEnrolled"].([]any)) != 2 {
		t.Fatalf("expected 2 alreadyEnrolled, got %v", importAgainData["alreadyEnrolled"])
	}

	// 5a. Remove the unwanted unclaimed student from class roster (other teacher -> 403, owner teacher -> 200)
	if r := env.doJSON(http.MethodDelete, "/api/classes/"+classID+"/students/"+revokeStudentID, nil, otherTeacherToken); r.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for other teacher removing unclaimed student, got %d", r.Code)
	}
	if r := env.doJSON(http.MethodDelete, "/api/classes/"+classID+"/students/"+revokeStudentID, nil, teacherToken); r.Code != http.StatusOK {
		t.Fatalf("remove unclaimed student failed: %d %s", r.Code, r.Body.String())
	}

	// 5b. Legacy class_student_pre_invites listing & revocation RBAC still work for historical rows
	if _, err := env.pool.Exec(context.Background(), `
		INSERT INTO class_student_pre_invites (id, school_id, class_id, email, display_name, created_by, status)
		VALUES ('pre_w15a_legacy_1', 'sch_triedu_01', $1, 'w15a.legacy.revoke@trieduos.edu', '历史预邀请', $2, 'pending')
	`, classID, teacherID); err != nil {
		t.Fatalf("seed legacy pre-invite failed: %v", err)
	}
	listPreRec := env.doJSON(http.MethodGet, "/api/classes/"+classID+"/pre-invites", nil, teacherToken)
	if listPreRec.Code != http.StatusOK {
		t.Fatalf("list pre-invites failed: %d %s", listPreRec.Code, listPreRec.Body.String())
	}
	preList := decodeJSONMap(t, listPreRec)["preInvites"].([]any)
	if len(preList) != 1 {
		t.Fatalf("expected 1 legacy pending pre-invite, got %d", len(preList))
	}
	revokeID := preList[0].(map[string]any)["id"].(string)
	// Other teacher cannot revoke
	if r := env.doJSON(http.MethodDelete, "/api/classes/"+classID+"/pre-invites/"+revokeID, nil, otherTeacherToken); r.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for other teacher revoking pre-invite, got %d", r.Code)
	}
	if r := env.doJSON(http.MethodDelete, "/api/classes/"+classID+"/pre-invites/"+revokeID, nil, teacherToken); r.Code != http.StatusOK {
		t.Fatalf("revoke pre-invite failed: %d %s", r.Code, r.Body.String())
	}

	// 6. Unregistered student registers with imported email -> automatically claims unclaimed account & stays enrolled
	_, _, _ = env.registerUser("w15a.pending@trieduos.edu", "SecurePass123!", "待激活同学", "student")

	studentsRec := env.doJSON(http.MethodGet, "/api/classes/"+classID+"/students", nil, teacherToken)
	if studentsRec.Code != http.StatusOK {
		t.Fatalf("list class students failed: %d %s", studentsRec.Code, studentsRec.Body.String())
	}
	students := decodeJSONMap(t, studentsRec)["students"].([]any)
	if len(students) != 2 {
		t.Fatalf("expected 2 enrolled students after unclaimed email claim, got %d: %s", len(students), studentsRec.Body.String())
	}
	for _, raw := range students {
		m := raw.(map[string]any)
		if m["status"].(string) != "active" {
			t.Fatalf("expected all enrolled students to be active after claim, got %+v", m)
		}
	}

	// Pending pre-invites should now be 0
	listPreAfter := env.doJSON(http.MethodGet, "/api/classes/"+classID+"/pre-invites", nil, teacherToken)
	if len(decodeJSONMap(t, listPreAfter)["preInvites"].([]any)) != 0 {
		t.Fatalf("expected 0 pending pre-invites after registration, got %s", listPreAfter.Body.String())
	}

	// 7. Batch generate parent link codes (maxUses: 2)
	// Unauthorized roles rejected
	if r := env.doJSON(http.MethodPost, "/api/classes/"+classID+"/parent-links/batch", map[string]any{"maxUses": 2}, existingStuToken); r.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for student calling batch parent links, got %d", r.Code)
	}
	if r := env.doJSON(http.MethodPost, "/api/classes/"+classID+"/parent-links/batch", map[string]any{"maxUses": 2}, otherTeacherToken); r.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for non-owner teacher calling batch parent links, got %d", r.Code)
	}

	batchRec := env.doJSON(http.MethodPost, "/api/classes/"+classID+"/parent-links/batch", map[string]any{"maxUses": 2}, teacherToken)
	if batchRec.Code != http.StatusOK {
		t.Fatalf("batch parent links failed: %d %s", batchRec.Code, batchRec.Body.String())
	}
	batchData := decodeJSONMap(t, batchRec)
	items := batchData["items"].([]any)
	if len(items) != 2 {
		t.Fatalf("expected 2 batch parent link items, got %d", len(items))
	}
	firstItem := items[0].(map[string]any)
	sharedCode := firstItem["code"].(string)
	if int(firstItem["maxUses"].(float64)) != 2 || int(firstItem["remainingUses"].(float64)) != 2 || firstItem["reused"].(bool) {
		t.Fatalf("unexpected first batch item: %+v", firstItem)
	}

	// Calling batch again with same maxUses reuses existing active codes
	batchReuseRec := env.doJSON(http.MethodPost, "/api/classes/"+classID+"/parent-links/batch", map[string]any{"maxUses": 2}, teacherToken)
	if batchReuseRec.Code != http.StatusOK {
		t.Fatalf("batch reuse failed: %d %s", batchReuseRec.Code, batchReuseRec.Body.String())
	}
	reuseItems := decodeJSONMap(t, batchReuseRec)["items"].([]any)
	if !reuseItems[0].(map[string]any)["reused"].(bool) || reuseItems[0].(map[string]any)["code"].(string) != sharedCode {
		t.Fatalf("expected reused=true and same code %s, got %+v", sharedCode, reuseItems[0])
	}

	// 8. Multi-guardian redemption (maxUses = 2):
	// Parent 1 redeems -> ok
	// Parent 1 redeems again -> idempotent ok (does not burn 2nd slot)
	// Parent 2 redeems -> ok
	// Parent 3 redeems -> 400 LINK_CODE_LIMIT_REACHED
	_, parent1, _ := env.registerUser("w15a.parent1@trieduos.edu", "SecurePass123!", "家长甲", "parent")
	_, parent2, _ := env.registerUser("w15a.parent2@trieduos.edu", "SecurePass123!", "家长乙", "parent")
	_, parent3, _ := env.registerUser("w15a.parent3@trieduos.edu", "SecurePass123!", "家长丙", "parent")

	if r := env.doJSON(http.MethodPost, "/api/parent-links/redeem", map[string]any{"code": sharedCode, "relationship": "mother"}, parent1); r.Code != http.StatusOK {
		t.Fatalf("parent 1 redeem failed: %d %s", r.Code, r.Body.String())
	}
	if r := env.doJSON(http.MethodPost, "/api/parent-links/redeem", map[string]any{"code": sharedCode, "relationship": "mother"}, parent1); r.Code != http.StatusOK {
		t.Fatalf("parent 1 idempotent re-redeem failed: %d %s", r.Code, r.Body.String())
	}
	if r := env.doJSON(http.MethodPost, "/api/parent-links/redeem", map[string]any{"code": sharedCode, "relationship": "father"}, parent2); r.Code != http.StatusOK {
		t.Fatalf("parent 2 redeem failed: %d %s", r.Code, r.Body.String())
	}
	p3Rec := env.doJSON(http.MethodPost, "/api/parent-links/redeem", map[string]any{"code": sharedCode, "relationship": "guardian"}, parent3)
	if p3Rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 LINK_CODE_LIMIT_REACHED for 3rd parent, got %d %s", p3Rec.Code, p3Rec.Body.String())
	}
	p3Err := decodeJSONMap(t, p3Rec)["error"].(map[string]any)["code"].(string)
	if p3Err != "LINK_CODE_LIMIT_REACHED" {
		t.Fatalf("expected error code LINK_CODE_LIMIT_REACHED, got %q", p3Err)
	}
}
