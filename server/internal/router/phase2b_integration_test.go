package router

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"testing"
	"time"
)

func decodeBody(t *testing.T, raw []byte) map[string]any {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal(raw, &m); err != nil {
		t.Fatalf("unmarshal response failed: %v\nbody: %s", err, string(raw))
	}
	return m
}

func (e *phase2AEnv) loginDemo(t *testing.T, email, _ string) (string, string) {
	t.Helper()
	role := "student"
	switch email {
	case "teacher@triedu.cn":
		role = "teacher"
	case "parent@triedu.cn":
		role = "parent"
	case "admin@triedu.cn":
		role = "admin"
	}
	rec := e.doJSON(http.MethodPost, "/api/auth/demo", map[string]any{
		"role": role,
	}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("demo login %s (%s) failed (%d): %s", email, role, rec.Code, rec.Body.String())
	}
	body := decodeBody(t, rec.Body.Bytes())
	tok, _ := body["token"].(string)
	user, _ := body["user"].(map[string]any)
	uid, _ := user["id"].(string)
	if tok == "" || uid == "" {
		t.Fatalf("missing token or user.id for %s", email)
	}
	return tok, uid
}

func TestPhase2B_Domain1_AssignmentsGradingAnswerKeyStrippingAndGradebook(t *testing.T) {
	env := setupPhase2AEnv(t)

	teacherTok, _ := env.loginDemo(t, "teacher@triedu.cn", "TriEdu2026!")
	studentTok, _ := env.loginDemo(t, "student@triedu.cn", "TriEdu2026!")

	// 1. Lesson Plan CRUD
	lpRec := env.doJSON(http.MethodPost, "/api/teacher/lesson-plans", map[string]any{
		"classId":         "cls_mid_8a",
		"stage":           "middle",
		"gradeLevel":      8,
		"subject":         "数学",
		"topic":           "勾股定理综合应用",
		"durationMinutes": 45,
		"objectives":      []string{"掌握勾股定理逆定理"},
	}, teacherTok)
	if lpRec.Code != http.StatusCreated {
		t.Fatalf("create lesson plan failed (%d): %s", lpRec.Code, lpRec.Body.String())
	}
	lpID := decodeBody(t, lpRec.Body.Bytes())["lessonPlan"].(map[string]any)["id"].(string)

	listLP := env.doJSON(http.MethodGet, "/api/teacher/lesson-plans?classId=cls_mid_8a", nil, teacherTok)
	if listLP.Code != http.StatusOK {
		t.Fatalf("list lesson plans failed: %d", listLP.Code)
	}

	updLP := env.doJSON(http.MethodPut, "/api/teacher/lesson-plans/"+lpID, map[string]any{
		"topic": "勾股定理进阶",
	}, teacherTok)
	if updLP.Code != http.StatusOK {
		t.Fatalf("update lesson plan failed (%d): %s", updLP.Code, updLP.Body.String())
	}

	// 2. Create mixed quiz assignment with answerKey + subjective question
	asgRec := env.doJSON(http.MethodPost, "/api/classes/cls_mid_8a/assignments", map[string]any{
		"titleZh":          "一次函数随堂测验",
		"titleEn":          "Linear Functions Quiz",
		"assignmentType":   "quiz",
		"maxScore":         100,
		"timeLimitMinutes": 30,
		"dueAt":            time.Now().UTC().Add(48 * time.Hour).Format(time.RFC3339),
		"questions": []map[string]any{
			{"id": "q1", "type": "single_choice", "prompt": "1+1=?", "options": []string{"A. 1", "B. 2"}, "answerKey": "B", "points": 50},
			{"id": "q2", "type": "short_answer", "prompt": "解释斜率 k 的意义", "answerKey": "表示直线倾斜程度", "points": 50},
		},
	}, teacherTok)
	if asgRec.Code != http.StatusCreated {
		t.Fatalf("create assignment failed (%d): %s", asgRec.Code, asgRec.Body.String())
	}
	asgID := decodeBody(t, asgRec.Body.Bytes())["assignment"].(map[string]any)["id"].(string)

	// 3. CRITICAL: Student fetching assignments BEFORE graded MUST NOT see answerKey!
	stuAsgsRec := env.doJSON(http.MethodGet, "/api/student/assignments", nil, studentTok)
	if stuAsgsRec.Code != http.StatusOK {
		t.Fatalf("student assignments failed: %d", stuAsgsRec.Code)
	}
	stuAsgs := decodeBody(t, stuAsgsRec.Body.Bytes())["assignments"].([]any)
	foundAsg := false
	for _, raw := range stuAsgs {
		m := raw.(map[string]any)
		if m["id"] == asgID {
			foundAsg = true
			qs := m["questions"].([]any)
			for _, qRaw := range qs {
				qm := qRaw.(map[string]any)
				if ak, ok := qm["answerKey"]; ok && ak != "" {
					t.Fatalf("SECURITY VIOLATION: answerKey leaked to student before graded: %+v", qm)
				}
			}
		}
	}
	if !foundAsg {
		t.Fatalf("newly created assignment %s not visible to enrolled student", asgID)
	}

	// 4. Student starts timed attempt, submits, teacher returns for revision, student resubmits, teacher grades
	startRec := env.doJSON(http.MethodPost, "/api/assignments/"+asgID+"/start", nil, studentTok)
	if startRec.Code != http.StatusOK {
		t.Fatalf("start attempt failed (%d): %s", startRec.Code, startRec.Body.String())
	}
	if decodeBody(t, startRec.Body.Bytes())["expiresAt"] == nil {
		t.Fatalf("expected expiresAt for timed quiz")
	}

	subRec := env.doJSON(http.MethodPost, "/api/assignments/"+asgID+"/submit", map[string]any{
		"content": "第一次作答",
		"answers": []map[string]any{
			{"questionId": "q1", "answer": "B"},
			{"questionId": "q2", "answer": "斜率代表变化率"},
		},
	}, studentTok)
	if subRec.Code != http.StatusOK {
		t.Fatalf("submit assignment failed (%d): %s", subRec.Code, subRec.Body.String())
	}
	subID := decodeBody(t, subRec.Body.Bytes())["submission"].(map[string]any)["id"].(string)

	// Teacher returns submission
	retRec := env.doJSON(http.MethodPost, "/api/submissions/"+subID+"/return", map[string]any{
		"reason": "请补充几何意义说明",
	}, teacherTok)
	if retRec.Code != http.StatusOK {
		t.Fatalf("return submission failed (%d): %s", retRec.Code, retRec.Body.String())
	}
	retBody := decodeBody(t, retRec.Body.Bytes())["submission"].(map[string]any)
	if retBody["status"] != "returned" || int(retBody["revisionCount"].(float64)) != 1 {
		t.Fatalf("unexpected returned submission state: %+v", retBody)
	}

	// Student resubmits
	resubRec := env.doJSON(http.MethodPost, "/api/assignments/"+asgID+"/submit", map[string]any{
		"content": "订正后作答：斜率 k 表示直线的倾斜程度",
		"answers": []map[string]any{
			{"questionId": "q1", "answer": "B"},
			{"questionId": "q2", "answer": "表示直线倾斜程度"},
		},
	}, studentTok)
	if resubRec.Code != http.StatusOK {
		t.Fatalf("resubmit failed (%d): %s", resubRec.Code, resubRec.Body.String())
	}

	// Teacher grades submission
	gradeRec := env.doJSON(http.MethodPut, "/api/submissions/"+subID+"/grade", map[string]any{
		"score":    92,
		"feedback": "订正非常准确！",
	}, teacherTok)
	if gradeRec.Code != http.StatusOK {
		t.Fatalf("grade submission failed (%d): %s", gradeRec.Code, gradeRec.Body.String())
	}

	// 5. After graded, student CAN see answerKey!
	stuAsgsAfter := env.doJSON(http.MethodGet, "/api/student/assignments", nil, studentTok)
	for _, raw := range decodeBody(t, stuAsgsAfter.Body.Bytes())["assignments"].([]any) {
		m := raw.(map[string]any)
		if m["id"] == asgID {
			q0 := m["questions"].([]any)[0].(map[string]any)
			if q0["answerKey"] != "B" {
				t.Fatalf("expected answerKey revealed after graded, got %+v", q0)
			}
		}
	}

	// 6. Pure objective quiz auto-grading
	autoRec := env.doJSON(http.MethodPost, "/api/classes/cls_mid_8a/assignments", map[string]any{
		"titleZh":        "纯客观题速测",
		"assignmentType": "quiz",
		"maxScore":       100,
		"dueAt":          time.Now().UTC().Add(24 * time.Hour).Format(time.RFC3339),
		"questions": []map[string]any{
			{"id": "o1", "type": "single_choice", "prompt": "2*3=?", "options": []string{"A. 5", "B. 6"}, "answerKey": "B", "points": 50},
			{"id": "o2", "type": "true_false", "prompt": "三角形内角和180度", "answerKey": "true", "points": 50},
		},
	}, teacherTok)
	autoAsgID := decodeBody(t, autoRec.Body.Bytes())["assignment"].(map[string]any)["id"].(string)
	autoSub := env.doJSON(http.MethodPost, "/api/assignments/"+autoAsgID+"/submit", map[string]any{
		"answers": []map[string]any{
			{"questionId": "o1", "answer": "B"},
			{"questionId": "o2", "answer": "正确"},
		},
	}, studentTok)
	autoSubBody := decodeBody(t, autoSub.Body.Bytes())["submission"].(map[string]any)
	if autoSubBody["status"] != "graded" || autoSubBody["score"].(float64) != 100 {
		t.Fatalf("expected auto-graded score 100, got %+v", autoSubBody)
	}

	// 7. Class gradebook & student hub/progress & workspace
	gbRec := env.doJSON(http.MethodGet, "/api/classes/cls_mid_8a/gradebook", nil, teacherTok)
	if gbRec.Code != http.StatusOK {
		t.Fatalf("gradebook failed (%d): %s", gbRec.Code, gbRec.Body.String())
	}
	hubRec := env.doJSON(http.MethodGet, "/api/student/hub", nil, studentTok)
	if hubRec.Code != http.StatusOK {
		t.Fatalf("student hub failed: %d", hubRec.Code)
	}
	wsRec := env.doJSON(http.MethodGet, "/api/workspace/teacher", nil, teacherTok)
	if wsRec.Code != http.StatusOK {
		t.Fatalf("workspace teacher failed: %d", wsRec.Code)
	}
	// Cross-role workspace forbidden
	wsForbidden := env.doJSON(http.MethodGet, "/api/workspace/teacher", nil, studentTok)
	if wsForbidden.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for student accessing teacher workspace, got %d", wsForbidden.Code)
	}

	// Clean up lesson plan
	delLP := env.doJSON(http.MethodDelete, "/api/teacher/lesson-plans/"+lpID, nil, teacherTok)
	if delLP.Code != http.StatusOK {
		t.Fatalf("delete lesson plan failed: %d", delLP.Code)
	}
}

func TestPhase2B_Domain2_MistakesFSRSAndPractice(t *testing.T) {
	env := setupPhase2AEnv(t)
	studentTok, _ := env.loginDemo(t, "student@triedu.cn", "TriEdu2026!")

	// 1. Create mistake
	cRec := env.doJSON(http.MethodPost, "/api/student/mistakes", map[string]any{
		"subject":        "数学",
		"knowledgePoint": "一次函数",
		"questionText":   "求 y=2x-4 与 x 轴交点",
		"studentAnswer":  "(0, -4)",
		"correctAnswer":  "(2, 0)",
		"errorReason":    "混淆了 x 轴和 y 轴截距",
		"difficulty":     "medium",
	}, studentTok)
	if cRec.Code != http.StatusCreated {
		t.Fatalf("create mistake failed (%d): %s", cRec.Code, cRec.Body.String())
	}
	mistakeID := decodeBody(t, cRec.Body.Bytes())["mistake"].(map[string]any)["id"].(string)

	// 2. Due queue includes new mistake with schedulePreview
	dueRec := env.doJSON(http.MethodGet, "/api/student/mistakes/due", nil, studentTok)
	if dueRec.Code != http.StatusOK {
		t.Fatalf("due mistakes failed (%d): %s", dueRec.Code, dueRec.Body.String())
	}
	if int(decodeBody(t, dueRec.Body.Bytes())["totalDue"].(float64)) < 1 {
		t.Fatalf("expected >=1 due mistake")
	}

	// 3. FSRS Review with Good (3) -> creates mistake_review_logs entry and advances FSRS state
	revRec := env.doJSON(http.MethodPost, "/api/student/mistakes/"+mistakeID+"/review", map[string]any{
		"rating":    3,
		"elapsedMs": 4200,
	}, studentTok)
	if revRec.Code != http.StatusOK {
		t.Fatalf("review mistake failed (%d): %s", revRec.Code, revRec.Body.String())
	}
	revBody := decodeBody(t, revRec.Body.Bytes())
	fsrs := revBody["mistake"].(map[string]any)["fsrs"].(map[string]any)
	if int(fsrs["reps"].(float64)) != 1 {
		t.Fatalf("expected fsrs reps=1, got %+v", fsrs)
	}

	// 4. Filter mistakes by q
	listRec := env.doJSON(http.MethodGet, "/api/student/mistakes?q=截距", nil, studentTok)
	if listRec.Code != http.StatusOK || len(decodeBody(t, listRec.Body.Bytes())["mistakes"].([]any)) < 1 {
		t.Fatalf("search mistakes failed (%d): %s", listRec.Code, listRec.Body.String())
	}

	// 5. Delete mistake
	delRec := env.doJSON(http.MethodDelete, "/api/student/mistakes/"+mistakeID, nil, studentTok)
	if delRec.Code != http.StatusOK {
		t.Fatalf("delete mistake failed: %d", delRec.Code)
	}
}

func TestPhase2B_Domain3_TextbooksDocumentsKGCycleAndOER(t *testing.T) {
	env := setupPhase2AEnv(t)
	teacherTok, teacherID := env.loginDemo(t, "teacher@triedu.cn", "TriEdu2026!")
	studentTok, _ := env.loginDemo(t, "student@triedu.cn", "TriEdu2026!")

	// 1. Regions & Textbooks catalog
	regRec := env.doJSON(http.MethodGet, "/api/textbooks/regions", nil, teacherTok)
	if regRec.Code != http.StatusOK || len(decodeBody(t, regRec.Body.Bytes())["regions"].([]any)) == 0 {
		t.Fatalf("regions failed (%d): %s", regRec.Code, regRec.Body.String())
	}
	tbRec := env.doJSON(http.MethodGet, "/api/textbooks?region=beijing", nil, teacherTok)
	if tbRec.Code != http.StatusOK {
		t.Fatalf("list textbooks failed (%d): %s", tbRec.Code, tbRec.Body.String())
	}
	tbs := decodeBody(t, tbRec.Body.Bytes())["textbooks"].([]any)
	if len(tbs) > 0 {
		tbID := tbs[0].(map[string]any)["id"].(string)
		detRec := env.doJSON(http.MethodGet, "/api/textbooks/"+tbID, nil, studentTok)
		if detRec.Code != http.StatusOK {
			t.Fatalf("textbook detail failed: %d", detRec.Code)
		}
		flatCh := decodeBody(t, detRec.Body.Bytes())["flatChapters"].([]any)
		if len(flatCh) > 0 {
			chID := flatCh[0].(map[string]any)["id"].(string)
			progUpd := env.doJSON(http.MethodPut, fmt.Sprintf("/api/student/textbooks/%s/chapters/%s/progress", tbID, chID), map[string]any{
				"status":       "mastered",
				"isBookmarked": true,
			}, studentTok)
			if progUpd.Code != http.StatusOK {
				t.Fatalf("update chapter progress failed (%d): %s", progUpd.Code, progUpd.Body.String())
			}
			progGet := env.doJSON(http.MethodGet, fmt.Sprintf("/api/student/textbooks/%s/progress", tbID), nil, studentTok)
			if progGet.Code != http.StatusOK {
				t.Fatalf("get textbook progress failed: %d", progGet.Code)
			}
		}
	}

	// 2. Knowledge Graph DAG & Cycle Detection (403 for teacher, 400 DAG_CYCLE_DETECTED for admin)
	_, adminTok, _ := env.registerUser("admin-phase2b-kg@triedu.cn", "TriEdu2026!", "系统管理员", "admin")
	kgRec := env.doJSON(http.MethodGet, "/api/student/knowledge-graph", nil, studentTok)
	if kgRec.Code != http.StatusOK {
		t.Fatalf("get knowledge graph failed (%d): %s", kgRec.Code, kgRec.Body.String())
	}
	kgBody := decodeBody(t, kgRec.Body.Bytes())
	edges := kgBody["edges"].([]any)
	if len(edges) > 0 {
		// Regular teacher MUST be rejected with 403 on global knowledge graph writes
		e0 := edges[0].(map[string]any)
		teacherKGRec := env.doJSON(http.MethodPost, "/api/knowledge-graph/edges", map[string]any{
			"sourceNodeId": e0["targetNodeId"],
			"targetNodeId": e0["sourceNodeId"],
			"relationType": "prerequisite",
		}, teacherTok)
		if teacherKGRec.Code != http.StatusForbidden {
			t.Fatalf("expected 403 FORBIDDEN for teacher POST /api/knowledge-graph/edges, got %d: %s", teacherKGRec.Code, teacherKGRec.Body.String())
		}

		// Reversing an existing prerequisite edge as admin MUST trigger 400 DAG_CYCLE_DETECTED
		cycRec := env.doJSON(http.MethodPost, "/api/knowledge-graph/edges", map[string]any{
			"sourceNodeId": e0["targetNodeId"],
			"targetNodeId": e0["sourceNodeId"],
			"relationType": "prerequisite",
		}, adminTok)
		if cycRec.Code != http.StatusBadRequest {
			t.Fatalf("expected 400 DAG_CYCLE_DETECTED, got %d: %s", cycRec.Code, cycRec.Body.String())
		}
		errObj := decodeBody(t, cycRec.Body.Bytes())["error"].(map[string]any)
		if errObj["code"] != "DAG_CYCLE_DETECTED" {
			t.Fatalf("expected DAG_CYCLE_DETECTED code, got %+v", errObj)
		}
	}

	// 3. OER License Gate: teacher rejected with 403; admin CC-BY-NC rejected (400), CC-BY-4.0 approved (201)
	teacherOER := env.doJSON(http.MethodPost, "/api/oer/import", map[string]any{
		"name":           "Teacher Unauthorized Bank",
		"codeLicense":    "MIT",
		"contentLicense": "CC-BY-4.0",
		"records":        []any{},
	}, teacherTok)
	if teacherOER.Code != http.StatusForbidden {
		t.Fatalf("expected 403 FORBIDDEN for teacher POST /api/oer/import, got %d: %s", teacherOER.Code, teacherOER.Body.String())
	}

	badOER := env.doJSON(http.MethodPost, "/api/oer/import", map[string]any{
		"name":           "Restricted Bank",
		"contentLicense": "CC-BY-NC-4.0",
		"records":        []any{},
	}, adminTok)
	if badOER.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 LICENSE_REJECTED for CC-BY-NC, got %d", badOER.Code)
	}
	goodOER := env.doJSON(http.MethodPost, "/api/oer/import", map[string]any{
		"name":           "Open Math CC-BY",
		"codeLicense":    "MIT",
		"contentLicense": "CC-BY-4.0",
		"subjectCode":    "math",
		"records": []map[string]any{
			{"problem": "3 + 5 = ?", "answer_option_list": []string{"6", "7", "8", "9"}, "answer_value": "C"},
		},
	}, adminTok)
	if goodOER.Code != http.StatusCreated {
		t.Fatalf("expected 201 for CC-BY-4.0 OER import, got %d: %s", goodOER.Code, goodOER.Body.String())
	}

	// 4. BYOD Document Parse + PDF Annotations RBAC
	docRec := env.doJSON(http.MethodPost, "/api/documents/parse", map[string]any{
		"r2Key":      "schools/sch_triedu_01/textbook-docs/" + teacherID + "/unit1.pdf",
		"filename":   "unit1.pdf",
		"mimeType":   "application/pdf",
		"sourceType": "textbook",
		"preparsedChunks": []map[string]any{
			{"pageNumber": 1, "heading": "第一章", "content": "一次函数基础知识"},
		},
	}, teacherTok)
	if docRec.Code != http.StatusCreated {
		t.Fatalf("parse document failed (%d): %s", docRec.Code, docRec.Body.String())
	}
	docID := decodeBody(t, docRec.Body.Bytes())["document"].(map[string]any)["id"].(string)

	// Student creates annotation, teacher cannot delete student's annotation (non-admin), student can
	annRec := env.doJSON(http.MethodPost, "/api/documents/"+docID+"/annotations", map[string]any{
		"pageNumber":    1,
		"highlightText": "一次函数",
		"noteContent":   "重点记忆斜率公式",
		"color":         "yellow",
	}, studentTok)
	if annRec.Code != http.StatusCreated {
		t.Fatalf("create annotation failed (%d): %s", annRec.Code, annRec.Body.String())
	}
	annID := decodeBody(t, annRec.Body.Bytes())["annotation"].(map[string]any)["id"].(string)

	delForbidden := env.doJSON(http.MethodDelete, fmt.Sprintf("/api/documents/%s/annotations/%s", docID, annID), nil, teacherTok)
	if delForbidden.Code != http.StatusForbidden {
		t.Fatalf("expected 403 when non-owner teacher deletes student annotation, got %d", delForbidden.Code)
	}
	delOK := env.doJSON(http.MethodDelete, fmt.Sprintf("/api/documents/%s/annotations/%s", docID, annID), nil, studentTok)
	if delOK.Code != http.StatusOK {
		t.Fatalf("expected 200 when student deletes own annotation, got %d", delOK.Code)
	}
}

func TestPhase2B_Domain4_AnnouncementsRemindCooldownMessagingRecallAndParentHub(t *testing.T) {
	env := setupPhase2AEnv(t)
	teacherTok, teacherID := env.loginDemo(t, "teacher@triedu.cn", "TriEdu2026!")
	parentTok, _ := env.loginDemo(t, "parent@triedu.cn", "TriEdu2026!")
	_, studentID := env.loginDemo(t, "student@triedu.cn", "TriEdu2026!")

	// 1. Notification preferences
	prefRec := env.doJSON(http.MethodPut, "/api/notification-preferences", map[string]any{
		"gradeThreshold":  80,
		"quietHoursStart": "22:00",
		"quietHoursEnd":   "07:00",
	}, parentTok)
	if prefRec.Code != http.StatusOK {
		t.Fatalf("update notification prefs failed (%d): %s", prefRec.Code, prefRec.Body.String())
	}

	// 2. Announcement create -> remind unread -> 2nd remind hits 429 REMIND_COOLDOWN -> parent acknowledges
	annRec := env.doJSON(http.MethodPost, "/api/announcements", map[string]any{
		"classId":  "cls_mid_8a",
		"titleZh":  "期中家长会通知",
		"bodyZh":   "请各位家长周五下午参加班级期中家长会。",
		"audience": "all",
		"priority": "important",
	}, teacherTok)
	if annRec.Code != http.StatusCreated {
		t.Fatalf("create announcement failed (%d): %s", annRec.Code, annRec.Body.String())
	}
	annID := decodeBody(t, annRec.Body.Bytes())["announcement"].(map[string]any)["id"].(string)

	rem1 := env.doJSON(http.MethodPost, "/api/announcements/"+annID+"/remind", map[string]any{}, teacherTok)
	if rem1.Code != http.StatusOK {
		t.Fatalf("first remind failed (%d): %s", rem1.Code, rem1.Body.String())
	}
	rem2 := env.doJSON(http.MethodPost, "/api/announcements/"+annID+"/remind", map[string]any{}, teacherTok)
	if rem2.Code != http.StatusTooManyRequests {
		t.Fatalf("expected 429 REMIND_COOLDOWN on second remind, got %d: %s", rem2.Code, rem2.Body.String())
	}
	if decodeBody(t, rem2.Body.Bytes())["error"].(map[string]any)["code"] != "REMIND_COOLDOWN" {
		t.Fatalf("expected REMIND_COOLDOWN error code")
	}

	ackRec := env.doJSON(http.MethodPost, "/api/announcements/"+annID+"/acknowledge", nil, parentTok)
	if ackRec.Code != http.StatusOK {
		t.Fatalf("acknowledge announcement failed (%d): %s", ackRec.Code, ackRec.Body.String())
	}
	rcptRec := env.doJSON(http.MethodGet, "/api/announcements/"+annID+"/receipts", nil, teacherTok)
	if rcptRec.Code != http.StatusOK || int(decodeBody(t, rcptRec.Body.Bytes())["acknowledgedCount"].(float64)) < 1 {
		t.Fatalf("expected >=1 acknowledged receipt: %s", rcptRec.Body.String())
	}

	// 3. Home-School Messaging: parent sends -> teacher lists threads -> parent recalls within 2 min -> expired message returns 409 RECALL_WINDOW_EXPIRED
	sendRec := env.doJSON(http.MethodPost, fmt.Sprintf("/api/parent/children/%s/threads/%s/messages", studentID, teacherID), map[string]any{
		"subject": "关于作业",
		"body":    "老师您好，请问孩子今天的数学作业需要签字吗？",
	}, parentTok)
	if sendRec.Code != http.StatusCreated {
		t.Fatalf("send parent thread message failed (%d): %s", sendRec.Code, sendRec.Body.String())
	}
	msgID := decodeBody(t, sendRec.Body.Bytes())["message"].(map[string]any)["id"].(string)

	tThreads := env.doJSON(http.MethodGet, "/api/teacher/messages/threads", nil, teacherTok)
	if tThreads.Code != http.StatusOK {
		t.Fatalf("list teacher threads failed (%d): %s", tThreads.Code, tThreads.Body.String())
	}
	tThreadsBody := decodeBody(t, tThreads.Body.Bytes())
	if _, hasLegacy := tThreadsBody["threads"]; hasLegacy {
		t.Fatalf("teacher threads response must use 'contacts', not legacy 'threads': %s", tThreads.Body.String())
	}
	tContacts, ok := tThreadsBody["contacts"].([]any)
	if !ok || len(tContacts) == 0 {
		t.Fatalf("expected non-empty contacts array in teacher threads: %s", tThreads.Body.String())
	}
	firstContact, ok := tContacts[0].(map[string]any)
	if !ok || firstContact["parentId"] == nil || firstContact["studentId"] == nil || firstContact["unreadCount"] == nil {
		t.Fatalf("expected parentId/studentId/unreadCount in teacher thread contact: %s", tThreads.Body.String())
	}
	if int(tThreadsBody["totalUnread"].(float64)) < 1 {
		t.Fatalf("expected >=1 unread in teacher threads: %s", tThreads.Body.String())
	}

	pThreads := env.doJSON(http.MethodGet, fmt.Sprintf("/api/parent/children/%s/threads", studentID), nil, parentTok)
	if pThreads.Code != http.StatusOK {
		t.Fatalf("list parent threads failed (%d): %s", pThreads.Code, pThreads.Body.String())
	}
	pThreadsBody := decodeBody(t, pThreads.Body.Bytes())
	if pThreadsBody["childId"] != studentID {
		t.Fatalf("expected childId=%s in parent threads: %s", studentID, pThreads.Body.String())
	}
	pTeachers, ok := pThreadsBody["teachers"].([]any)
	if !ok || len(pTeachers) == 0 {
		t.Fatalf("expected non-empty teachers array in parent threads: %s", pThreads.Body.String())
	}
	firstTeacher, ok := pTeachers[0].(map[string]any)
	if !ok || firstTeacher["teacherId"] == nil || firstTeacher["displayName"] == nil || firstTeacher["unreadCount"] == nil {
		t.Fatalf("expected teacherId/displayName/unreadCount in parent thread teacher: %s", pThreads.Body.String())
	}

	// Recall within 2-min window succeeds
	recOK := env.doJSON(http.MethodDelete, "/api/messages/"+msgID+"/recall", nil, parentTok)
	if recOK.Code != http.StatusOK {
		t.Fatalf("recall message failed (%d): %s", recOK.Code, recOK.Body.String())
	}

	// Send another message, backdate created_at by 5 minutes in DB, and verify 409 RECALL_WINDOW_EXPIRED
	send2 := env.doJSON(http.MethodPost, fmt.Sprintf("/api/parent/children/%s/threads/%s/messages", studentID, teacherID), map[string]any{
		"body": "超时测试消息",
	}, parentTok)
	msg2ID := decodeBody(t, send2.Body.Bytes())["message"].(map[string]any)["id"].(string)
	_, err := env.pool.Exec(context.Background(), `UPDATE home_school_messages SET created_at = NOW() - INTERVAL '5 minutes' WHERE id = $1`, msg2ID)
	if err != nil {
		t.Fatalf("backdate message failed: %v", err)
	}
	recExpired := env.doJSON(http.MethodDelete, "/api/messages/"+msg2ID+"/recall", nil, parentTok)
	if recExpired.Code != http.StatusConflict {
		t.Fatalf("expected 409 RECALL_WINDOW_EXPIRED, got %d: %s", recExpired.Code, recExpired.Body.String())
	}
	if decodeBody(t, recExpired.Body.Bytes())["error"].(map[string]any)["code"] != "RECALL_WINDOW_EXPIRED" {
		t.Fatalf("expected RECALL_WINDOW_EXPIRED code")
	}

	// 4. Parent Child Overview, Hub & Weekly Reports + Unread Summary + Notifications
	ovRec := env.doJSON(http.MethodGet, fmt.Sprintf("/api/parent/children/%s/overview", studentID), nil, parentTok)
	if ovRec.Code != http.StatusOK {
		t.Fatalf("parent overview failed (%d): %s", ovRec.Code, ovRec.Body.String())
	}
	hubRec := env.doJSON(http.MethodGet, fmt.Sprintf("/api/parent/children/%s/hub", studentID), nil, parentTok)
	if hubRec.Code != http.StatusOK {
		t.Fatalf("parent child hub failed (%d): %s", hubRec.Code, hubRec.Body.String())
	}
	repRec := env.doJSON(http.MethodGet, fmt.Sprintf("/api/parent/children/%s/reports", studentID), nil, parentTok)
	if repRec.Code != http.StatusOK {
		t.Fatalf("parent weekly reports failed (%d): %s", repRec.Code, repRec.Body.String())
	}
	unrRec := env.doJSON(http.MethodGet, "/api/parent/unread-summary", nil, parentTok)
	if unrRec.Code != http.StatusOK {
		t.Fatalf("parent unread summary failed (%d): %s", unrRec.Code, unrRec.Body.String())
	}
	ntfRec := env.doJSON(http.MethodGet, "/api/notifications", nil, parentTok)
	if ntfRec.Code != http.StatusOK {
		t.Fatalf("notifications list failed (%d): %s", ntfRec.Code, ntfRec.Body.String())
	}
	readAll := env.doJSON(http.MethodPost, "/api/notifications/read-all", nil, parentTok)
	if readAll.Code != http.StatusOK {
		t.Fatalf("notifications read-all failed (%d): %s", readAll.Code, readAll.Body.String())
	}
}

func TestPhase2B_Domain5_SchoolTimetableFacetsAndFilters(t *testing.T) {
	env := setupPhase2AEnv(t)
	teacherTok, teacherID := env.loginDemo(t, "teacher@triedu.cn", "TriEdu2026!")

	// 1. Create slots via bulk save (exercises batch ownership check + ListSlotsByIDs post-save lookup)
	bulkRec := env.doJSON(http.MethodPost, "/api/school/timetable/bulk", map[string]any{
		"replaceClassIds": []string{"cls_mid_8a"},
		"slots": []map[string]any{
			{
				"classId":       "cls_mid_8a",
				"teacherUserId": teacherID,
				"dayOfWeek":     "Mon",
				"periodLabel":   "第1节",
				"startTime":     "08:00",
				"endTime":       "08:45",
				"subject":       "数学",
				"room":          "教学楼301",
			},
			{
				"classId":       "cls_mid_8a",
				"teacherUserId": teacherID,
				"dayOfWeek":     "Tue",
				"periodLabel":   "第2节",
				"startTime":     "08:55",
				"endTime":       "09:40",
				"subject":       "数学",
				"room":          "教学楼302",
			},
		},
	}, teacherTok)
	if bulkRec.Code != http.StatusCreated {
		t.Fatalf("bulk save timetable failed (%d): %s", bulkRec.Code, bulkRec.Body.String())
	}
	bulkBody := decodeBody(t, bulkRec.Body.Bytes())
	if int(bulkBody["savedCount"].(float64)) != 2 {
		t.Fatalf("expected savedCount=2, got %+v", bulkBody)
	}

	// 2. Unfiltered GET /api/school/timetable returns non-null slots, teachers, rooms arrays
	allRec := env.doJSON(http.MethodGet, "/api/school/timetable", nil, teacherTok)
	if allRec.Code != http.StatusOK {
		t.Fatalf("list school timetable failed (%d): %s", allRec.Code, allRec.Body.String())
	}
	allBody := decodeBody(t, allRec.Body.Bytes())
	slots, okSlots := allBody["slots"].([]any)
	teachers, okTeachers := allBody["teachers"].([]any)
	rooms, okRooms := allBody["rooms"].([]any)
	if !okSlots || !okTeachers || !okRooms {
		t.Fatalf("expected slots, teachers, rooms arrays in response: %s", allRec.Body.String())
	}
	if len(slots) < 2 || len(teachers) == 0 || len(rooms) < 2 {
		t.Fatalf("expected populated slots/teachers/rooms, got %s", allRec.Body.String())
	}

	// 3. Filter by teacherUserId
	byIDRec := env.doJSON(http.MethodGet, "/api/school/timetable?teacherUserId="+teacherID, nil, teacherTok)
	if byIDRec.Code != http.StatusOK {
		t.Fatalf("list school timetable by teacherUserId failed (%d): %s", byIDRec.Code, byIDRec.Body.String())
	}
	byIDBody := decodeBody(t, byIDRec.Body.Bytes())
	if len(byIDBody["slots"].([]any)) < 2 {
		t.Fatalf("expected >=2 slots for teacherUserId=%s, got %s", teacherID, byIDRec.Body.String())
	}

	// 4. Filter by teacherName (using first returned teacher label)
	firstTeacher, _ := teachers[0].(string)
	byNameRec := env.doJSON(http.MethodGet, "/api/school/timetable?teacherName="+firstTeacher, nil, teacherTok)
	if byNameRec.Code != http.StatusOK {
		t.Fatalf("list school timetable by teacherName failed (%d): %s", byNameRec.Code, byNameRec.Body.String())
	}
	byNameBody := decodeBody(t, byNameRec.Body.Bytes())
	if len(byNameBody["slots"].([]any)) == 0 {
		t.Fatalf("expected slots for teacherName=%s, got %s", firstTeacher, byNameRec.Body.String())
	}

	// 5. Filter yielding empty result still returns non-null [] arrays
	emptyRec := env.doJSON(http.MethodGet, "/api/school/timetable?teacherName=__nonexistent_teacher__", nil, teacherTok)
	if emptyRec.Code != http.StatusOK {
		t.Fatalf("empty school timetable query failed (%d): %s", emptyRec.Code, emptyRec.Body.String())
	}
	emptyBody := decodeBody(t, emptyRec.Body.Bytes())
	if _, ok := emptyBody["slots"].([]any); !ok {
		t.Fatalf("expected slots=[] on empty result, got %s", emptyRec.Body.String())
	}
	if _, ok := emptyBody["teachers"].([]any); !ok {
		t.Fatalf("expected teachers=[] on empty result, got %s", emptyRec.Body.String())
	}
	if _, ok := emptyBody["rooms"].([]any); !ok {
		t.Fatalf("expected rooms=[] on empty result, got %s", emptyRec.Body.String())
	}
}
