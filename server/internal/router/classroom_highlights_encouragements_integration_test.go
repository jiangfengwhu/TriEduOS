package router

import (
	"context"
	"net/http"
	"strings"
	"testing"
)

// TestClassroomHighlightsAndParentEncouragementLoop verifies:
// 1. AwardBehavior sets parent notification TargetEntityID to the concrete behavior_log ID (not classID).
// 2. GetChildHub merges positive classroom praises into timeline (type="praise") and classroomHighlights,
//    while strictly excluding needs_work records from praise highlights.
// 3. Linked parent can send idempotent encouragements (flower/heart/clap + <=80-char note), update note,
//    and revoke own encouragement; unbound outsider parent gets 403 Forbidden.
// 4. GET /api/student/encouragements returns ONLY the student's own positive praises & parent encouragements,
//    never leaking classmates' records or needs_work entries.
func TestClassroomHighlightsAndParentEncouragementLoop(t *testing.T) {
	env := setupPhase2AEnv(t)

	// Register teacher, two students, linked parent, and outsider parent
	_, teacherToken, _ := env.registerUser("teacher.highlights@trieduos.local", "TeacherPass123!", "李老师", "teacher")
	student1ID, student1Token, _ := env.registerUser("stu.hl1@trieduos.local", "StudentPass123!", "张宇涵", "student")
	student2ID, student2Token, _ := env.registerUser("stu.hl2@trieduos.local", "StudentPass123!", "王小乐", "student")
	parent1ID, parent1Token, _ := env.registerUser("par.hl1@trieduos.local", "ParentPass123!", "张伟", "parent")
	_, outsiderParentToken, _ := env.registerUser("par.hl2@trieduos.local", "ParentPass123!", "陈敏", "parent")

	// Create class and enroll both students
	clsRec := env.doJSON(http.MethodPost, "/api/classes", map[string]any{
		"className": "初二数学2班", "classNameEn": "Grade 8 Math 2", "gradeLevel": 8, "subject": "数学",
	}, teacherToken)
	if clsRec.Code != http.StatusCreated {
		t.Fatalf("create class failed: %d %s", clsRec.Code, clsRec.Body.String())
	}
	classID := decodeJSONMap(t, clsRec)["class"].(map[string]any)["id"].(string)

	impRec := env.doJSON(http.MethodPost, "/api/classes/"+classID+"/students/import", map[string]any{
		"emails": []string{"stu.hl1@trieduos.local", "stu.hl2@trieduos.local"},
	}, teacherToken)
	if impRec.Code != http.StatusOK {
		t.Fatalf("import students failed: %d %s", impRec.Code, impRec.Body.String())
	}

	// Link parent1 to student1
	linkCodeRec := env.doJSON(http.MethodPost, "/api/parent-links/codes", map[string]any{}, student1Token)
	if linkCodeRec.Code != http.StatusCreated && linkCodeRec.Code != http.StatusOK {
		t.Fatalf("create parent link code failed: %d %s", linkCodeRec.Code, linkCodeRec.Body.String())
	}
	linkCode := decodeJSONMap(t, linkCodeRec)["linkCode"].(map[string]any)["code"].(string)
	bindRec := env.doJSON(http.MethodPost, "/api/parent-links/redeem", map[string]any{
		"code": linkCode, "relationship": "father",
	}, parent1Token)
	if bindRec.Code != http.StatusOK && bindRec.Code != http.StatusCreated {
		t.Fatalf("link child failed: %d %s", bindRec.Code, bindRec.Body.String())
	}

	// 1. Teacher awards positive praise to student1 and student2, plus a needs_work note to student1
	praiseRec := env.doJSON(http.MethodPost, "/api/classes/"+classID+"/behavior/award", map[string]any{
		"studentUserIds": []string{student1ID},
		"labelZh":        "积极发言",
		"labelEn":        "Active Participation",
		"category":       "positive",
		"delta":          1,
		"comment":        "在几何证明环节主动上台分享解题思路，逻辑非常清晰。",
	}, teacherToken)
	if praiseRec.Code != http.StatusCreated {
		t.Fatalf("award positive praise failed: %d %s", praiseRec.Code, praiseRec.Body.String())
	}
	praiseLogs := decodeJSONMap(t, praiseRec)["logs"].([]any)
	praiseLogID := praiseLogs[0].(map[string]any)["id"].(string)

	// Award another student (must stay isolated from student1)
	otherPraiseRec := env.doJSON(http.MethodPost, "/api/classes/"+classID+"/behavior/award", map[string]any{
		"studentUserIds": []string{student2ID},
		"labelZh":        "小组协作",
		"labelEn":        "Great Teamwork",
		"category":       "positive",
		"delta":          2,
		"comment":        "帮助同伴完成实验记录",
	}, teacherToken)
	if otherPraiseRec.Code != http.StatusCreated {
		t.Fatalf("award student2 praise failed: %d %s", otherPraiseRec.Code, otherPraiseRec.Body.String())
	}
	otherLogID := decodeJSONMap(t, otherPraiseRec)["logs"].([]any)[0].(map[string]any)["id"].(string)

	// Award needs_work to student1 (must NOT appear in classroomHighlights or praise timeline)
	needsWorkRec := env.doJSON(http.MethodPost, "/api/classes/"+classID+"/behavior/award", map[string]any{
		"studentUserIds": []string{student1ID},
		"labelZh":        "需要专注",
		"labelEn":        "Needs Focus",
		"category":       "needs_work",
		"delta":          -1,
		"comment":        "课堂练习时略微走神",
	}, teacherToken)
	if needsWorkRec.Code != http.StatusCreated {
		t.Fatalf("award needs_work failed: %d %s", needsWorkRec.Code, needsWorkRec.Body.String())
	}
	needsWorkLogID := decodeJSONMap(t, needsWorkRec)["logs"].([]any)[0].(map[string]any)["id"].(string)

	// Verify notification TargetEntityID is the concrete behavior_log ID (not classID)
	var notifTargetEntityID string
	if err := env.pool.QueryRow(
		context.Background(),
		`SELECT COALESCE(target_entity_id, '') FROM notifications
		 WHERE user_id = $1 AND child_student_id = $2 AND title_en LIKE 'Classroom Praise%'
		 ORDER BY created_at DESC LIMIT 1`,
		parent1ID, student1ID,
	).Scan(&notifTargetEntityID); err != nil {
		t.Fatalf("query parent notification failed: %v", err)
	}
	if notifTargetEntityID != praiseLogID {
		t.Fatalf("expected notification target_entity_id=%q (behavior_log.id), got %q (classID=%q)", praiseLogID, notifTargetEntityID, classID)
	}

	// 2. Unbound outsider parent MUST get 403 Forbidden
	outsiderEnc := env.doJSON(http.MethodPost, "/api/parent/children/"+student1ID+"/encouragements", map[string]any{
		"targetType":   "behavior_log",
		"targetId":     praiseLogID,
		"reactionType": "flower",
		"note":         "未绑定家长越权尝试",
	}, outsiderParentToken)
	if outsiderEnc.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for outsider parent encouragement, got %d %s", outsiderEnc.Code, outsiderEnc.Body.String())
	}

	// Cannot encourage needs_work log or another student's log
	needsWorkEnc := env.doJSON(http.MethodPost, "/api/parent/children/"+student1ID+"/encouragements", map[string]any{
		"targetType":   "behavior_log",
		"targetId":     needsWorkLogID,
		"reactionType": "flower",
	}, parent1Token)
	if needsWorkEnc.Code != http.StatusNotFound {
		t.Fatalf("expected 404 when encouraging needs_work log, got %d", needsWorkEnc.Code)
	}
	otherStudentEnc := env.doJSON(http.MethodPost, "/api/parent/children/"+student1ID+"/encouragements", map[string]any{
		"targetType":   "behavior_log",
		"targetId":     otherLogID,
		"reactionType": "flower",
	}, parent1Token)
	if otherStudentEnc.Code != http.StatusNotFound {
		t.Fatalf("expected 404 when encouraging another student's log, got %d", otherStudentEnc.Code)
	}

	// Reject >80-rune note
	tooLongEnc := env.doJSON(http.MethodPost, "/api/parent/children/"+student1ID+"/encouragements", map[string]any{
		"targetType":   "behavior_log",
		"targetId":     praiseLogID,
		"reactionType": "flower",
		"note":         strings.Repeat("赞", 81),
	}, parent1Token)
	if tooLongEnc.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for 81-rune note, got %d", tooLongEnc.Code)
	}

	// 3. Linked parent sends flower -> idempotent repeat -> updates note
	enc1Rec := env.doJSON(http.MethodPost, "/api/parent/children/"+student1ID+"/encouragements", map[string]any{
		"targetType":   "behavior_log",
		"targetId":     praiseLogID,
		"reactionType": "flower",
		"note":         "今天真棒，继续保持！",
	}, parent1Token)
	if enc1Rec.Code != http.StatusOK {
		t.Fatalf("send flower failed: %d %s", enc1Rec.Code, enc1Rec.Body.String())
	}
	enc1Body := decodeJSONMap(t, enc1Rec)
	encID := enc1Body["encouragement"].(map[string]any)["id"].(string)
	if int(enc1Body["summary"].(map[string]any)["flowerCount"].(float64)) != 1 {
		t.Fatalf("expected flowerCount=1, got %+v", enc1Body["summary"])
	}

	// Repeat click with empty note stays idempotent (flowerCount still 1, note preserved)
	enc2Rec := env.doJSON(http.MethodPost, "/api/parent/children/"+student1ID+"/encouragements", map[string]any{
		"targetType":   "behavior_log",
		"targetId":     praiseLogID,
		"reactionType": "flower",
	}, parent1Token)
	if enc2Rec.Code != http.StatusOK {
		t.Fatalf("repeat flower failed: %d %s", enc2Rec.Code, enc2Rec.Body.String())
	}
	enc2Body := decodeJSONMap(t, enc2Rec)
	if enc2Body["encouragement"].(map[string]any)["id"].(string) != encID {
		t.Fatalf("expected idempotent encouragement id=%q, got %v", encID, enc2Body["encouragement"])
	}
	if enc2Body["encouragement"].(map[string]any)["note"].(string) != "今天真棒，继续保持！" {
		t.Fatalf("expected existing note to be preserved on empty repeat, got %v", enc2Body["encouragement"])
	}
	if int(enc2Body["summary"].(map[string]any)["flowerCount"].(float64)) != 1 {
		t.Fatalf("expected idempotent flowerCount=1, got %+v", enc2Body["summary"])
	}

	// Update note + add heart sticker
	heartRec := env.doJSON(http.MethodPost, "/api/parent/children/"+student1ID+"/encouragements", map[string]any{
		"targetType":   "behavior_log",
		"targetId":     praiseLogID,
		"reactionType": "heart",
		"note":         "认真思考的样子最闪光",
	}, parent1Token)
	if heartRec.Code != http.StatusOK {
		t.Fatalf("send heart failed: %d %s", heartRec.Code, heartRec.Body.String())
	}
	heartID := decodeJSONMap(t, heartRec)["encouragement"].(map[string]any)["id"].(string)

	// 4. Verify GetChildHub returns classroomHighlights & praise timeline without needs_work
	hubRec := env.doJSON(http.MethodGet, "/api/parent/children/"+student1ID+"/hub", nil, parent1Token)
	if hubRec.Code != http.StatusOK {
		t.Fatalf("get child hub failed: %d %s", hubRec.Code, hubRec.Body.String())
	}
	hubBody := decodeJSONMap(t, hubRec)
	highlights := hubBody["classroomHighlights"].(map[string]any)
	if int(highlights["weeklyPraiseCount"].(float64)) != 1 {
		t.Fatalf("expected weeklyPraiseCount=1 (excluding needs_work), got %+v", highlights)
	}
	if int(highlights["totalFlowerCount"].(float64)) != 1 {
		t.Fatalf("expected totalFlowerCount=1, got %+v", highlights)
	}
	hlItems := highlights["items"].([]any)
	if len(hlItems) != 1 || hlItems[0].(map[string]any)["id"].(string) != praiseLogID {
		t.Fatalf("expected only positive praiseLogID in highlights, got %+v", hlItems)
	}

	timeline := hubBody["timeline"].([]any)
	foundPraise := false
	for _, raw := range timeline {
		ev := raw.(map[string]any)
		if ev["type"] == "praise" {
			foundPraise = true
			if ev["behaviorLogId"] != praiseLogID {
				t.Fatalf("unexpected praise event in timeline: %+v", ev)
			}
			encSum := ev["encouragement"].(map[string]any)
			if int(encSum["flowerCount"].(float64)) != 1 || int(encSum["heartCount"].(float64)) != 1 {
				t.Fatalf("expected flowerCount=1, heartCount=1 in timeline praise event, got %+v", encSum)
			}
		}
		if ev["behaviorLogId"] == needsWorkLogID {
			t.Fatalf("needs_work log must NOT appear in praise timeline")
		}
	}
	if !foundPraise {
		t.Fatalf("expected type='praise' event in GetChildHub timeline")
	}

	// 5. Verify GET /api/student/encouragements returns ONLY student1's own praise & parent encouragements
	stu1EncRec := env.doJSON(http.MethodGet, "/api/student/encouragements", nil, student1Token)
	if stu1EncRec.Code != http.StatusOK {
		t.Fatalf("student1 encouragements failed: %d %s", stu1EncRec.Code, stu1EncRec.Body.String())
	}
	stu1Body := decodeJSONMap(t, stu1EncRec)
	if int(stu1Body["totalFlowerCount"].(float64)) != 1 || int(stu1Body["weeklyPraiseCount"].(float64)) != 1 {
		t.Fatalf("unexpected student1 encouragement totals: %+v", stu1Body)
	}
	stu1Highlights := stu1Body["highlights"].([]any)
	if len(stu1Highlights) != 1 || stu1Highlights[0].(map[string]any)["id"].(string) != praiseLogID {
		t.Fatalf("student1 should only see own positive praise, got %+v", stu1Highlights)
	}

	// Student2 must NOT see student1's praise or parent1's flowers
	stu2EncRec := env.doJSON(http.MethodGet, "/api/student/encouragements", nil, student2Token)
	if stu2EncRec.Code != http.StatusOK {
		t.Fatalf("student2 encouragements failed: %d %s", stu2EncRec.Code, stu2EncRec.Body.String())
	}
	stu2Body := decodeJSONMap(t, stu2EncRec)
	if int(stu2Body["totalFlowerCount"].(float64)) != 0 {
		t.Fatalf("student2 must not see student1's flowers, got %+v", stu2Body)
	}
	for _, raw := range stu2Body["highlights"].([]any) {
		if raw.(map[string]any)["id"].(string) == praiseLogID {
			t.Fatalf("student2 leaked student1's praise log")
		}
	}

	// 6. Outsider parent cannot delete parent1's encouragement (403); parent1 can delete own heart
	outsiderDel := env.doJSON(http.MethodDelete, "/api/parent/children/"+student1ID+"/encouragements/"+heartID, nil, outsiderParentToken)
	if outsiderDel.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for outsider parent deleting encouragement, got %d", outsiderDel.Code)
	}
	delRec := env.doJSON(http.MethodDelete, "/api/parent/children/"+student1ID+"/encouragements/"+heartID, nil, parent1Token)
	if delRec.Code != http.StatusOK {
		t.Fatalf("delete own encouragement failed: %d %s", delRec.Code, delRec.Body.String())
	}
	delBody := decodeJSONMap(t, delRec)
	if delBody["deleted"] != true || int(delBody["summary"].(map[string]any)["heartCount"].(float64)) != 0 {
		t.Fatalf("expected deleted=true and heartCount=0, got %+v", delBody)
	}
}
