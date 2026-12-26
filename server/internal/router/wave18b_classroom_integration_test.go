package router

import (
	"context"
	"net/http"
	"testing"
)

func TestWave18B_PeriodAttendance_HalfDayLeave_Overrides_And_BehaviorPoints(t *testing.T) {
	env := setupPhase2AEnv(t)

	// 1. Register Teacher A, Teacher B, Student 1, Linked Parent, Outsider Parent
	teacherAID, teacherAToken, _ := env.registerUser("w18b_teacher_a@trieduos.edu", "Pass1234!", "林老师", "teacher")
	teacherBID, _, _ := env.registerUser("w18b_teacher_b@trieduos.edu", "Pass1234!", "王老师", "teacher")
	studentID, studentToken, _ := env.registerUser("w18b_student@trieduos.edu", "Pass1234!", "张同学", "student")
	parentID, parentToken, _ := env.registerUser("w18b_parent@trieduos.edu", "Pass1234!", "张家长", "parent")
	_, outsiderParentToken, _ := env.registerUser("w18b_outsider@trieduos.edu", "Pass1234!", "陌生家长", "parent")

	// Create two classes managed by Teacher A
	c1Rec := env.doJSON(http.MethodPost, "/api/classes", map[string]any{
		"className": "八年级(3)班", "gradeLevel": 8, "subject": "数学",
	}, teacherAToken)
	if c1Rec.Code != http.StatusCreated {
		t.Fatalf("create class 1 failed: %d %s", c1Rec.Code, c1Rec.Body.String())
	}
	cls1 := decodeJSONMap(t, c1Rec)["class"].(map[string]any)["id"].(string)

	c2Rec := env.doJSON(http.MethodPost, "/api/classes", map[string]any{
		"className": "八年级(4)班", "gradeLevel": 8, "subject": "物理",
	}, teacherAToken)
	if c2Rec.Code != http.StatusCreated {
		t.Fatalf("create class 2 failed: %d %s", c2Rec.Code, c2Rec.Body.String())
	}
	cls2 := decodeJSONMap(t, c2Rec)["class"].(map[string]any)["id"].(string)

	// Enroll student into cls1 and link parent
	imp := env.doJSON(http.MethodPost, "/api/classes/"+cls1+"/students/import", map[string]any{
		"emails": []string{"w18b_student@trieduos.edu"},
	}, teacherAToken)
	if imp.Code != http.StatusOK {
		t.Fatalf("import student failed: %d %s", imp.Code, imp.Body.String())
	}
	codeRec := env.doJSON(http.MethodPost, "/api/parent-links/codes", map[string]any{}, studentToken)
	linkCode := decodeJSONMap(t, codeRec)["linkCode"].(map[string]any)["code"].(string)
	if r := env.doJSON(http.MethodPost, "/api/parent-links/redeem", map[string]any{"code": linkCode}, parentToken); r.Code != http.StatusOK {
		t.Fatalf("redeem parent code failed: %d %s", r.Code, r.Body.String())
	}

	// 2. Verify GET /api/school/teachers returns both teachers
	teachersRec := env.doJSON(http.MethodGet, "/api/school/teachers", nil, teacherAToken)
	if teachersRec.Code != http.StatusOK {
		t.Fatalf("list school teachers failed: %d %s", teachersRec.Code, teachersRec.Body.String())
	}
	teachersList := decodeJSONMap(t, teachersRec)["teachers"].([]any)
	if len(teachersList) < 2 {
		t.Fatalf("expected at least 2 school teachers, got %d", len(teachersList))
	}

	// 3. Create Wednesday timetable slots for cls1: Morning (08:00-08:45) and Afternoon (14:00-14:45),
	//    and a Wednesday morning slot for cls2 taught by Teacher B (08:00-08:45, Room 302).
	//    Note: 2026-05-13 is a Wednesday; 2026-05-14 is a Thursday (no slots).
	sMorningRec := env.doJSON(http.MethodPost, "/api/classes/"+cls1+"/timetable", map[string]any{
		"dayOfWeek": "Wed", "periodLabel": "第1节", "startTime": "08:00", "endTime": "08:45",
		"subject": "语文", "room": "A-101", "teacherUserId": teacherAID,
	}, teacherAToken)
	if sMorningRec.Code != http.StatusCreated {
		t.Fatalf("create morning slot failed: %d %s", sMorningRec.Code, sMorningRec.Body.String())
	}
	slotMorningID := decodeJSONMap(t, sMorningRec)["slot"].(map[string]any)["id"].(string)

	sAfternoonRec := env.doJSON(http.MethodPost, "/api/classes/"+cls1+"/timetable", map[string]any{
		"dayOfWeek": "Wed", "periodLabel": "第5节", "startTime": "14:00", "endTime": "14:45",
		"subject": "数学", "room": "A-101", "teacherUserId": teacherAID,
	}, teacherAToken)
	if sAfternoonRec.Code != http.StatusCreated {
		t.Fatalf("create afternoon slot failed: %d %s", sAfternoonRec.Code, sAfternoonRec.Body.String())
	}
	slotAfternoonID := decodeJSONMap(t, sAfternoonRec)["slot"].(map[string]any)["id"].(string)

	sCls2Rec := env.doJSON(http.MethodPost, "/api/classes/"+cls2+"/timetable", map[string]any{
		"dayOfWeek": "Wed", "periodLabel": "第1节", "startTime": "08:00", "endTime": "08:45",
		"subject": "物理", "room": "B-302", "teacherUserId": teacherBID,
	}, teacherAToken)
	if sCls2Rec.Code != http.StatusCreated {
		t.Fatalf("create cls2 slot failed: %d %s", sCls2Rec.Code, sCls2Rec.Body.String())
	}

	// 4. Period-level attendance: mark Morning = present, Afternoon = present on 2026-05-13 without overwriting each other
	att1 := env.doJSON(http.MethodPost, "/api/classes/"+cls1+"/attendance/bulk", map[string]any{
		"recordDate":      "2026-05-13",
		"timetableSlotId": slotMorningID,
		"periodLabel":     "第1节",
		"records":         []map[string]any{{"studentUserId": studentID, "status": "present"}},
	}, teacherAToken)
	if att1.Code != http.StatusOK {
		t.Fatalf("period 1 attendance failed: %d %s", att1.Code, att1.Body.String())
	}
	att2 := env.doJSON(http.MethodPost, "/api/classes/"+cls1+"/attendance/bulk", map[string]any{
		"recordDate":      "2026-05-13",
		"timetableSlotId": slotAfternoonID,
		"periodLabel":     "第5节",
		"records":         []map[string]any{{"studentUserId": studentID, "status": "present"}},
	}, teacherAToken)
	if att2.Code != http.StatusOK {
		t.Fatalf("period 5 attendance failed: %d %s", att2.Code, att2.Body.String())
	}

	// Querying day overview (no timetableSlotId) returns BOTH period records
	dayAll := env.doJSON(http.MethodGet, "/api/classes/"+cls1+"/attendance?date=2026-05-13", nil, teacherAToken)
	if dayAll.Code != http.StatusOK {
		t.Fatalf("day attendance query failed: %d %s", dayAll.Code, dayAll.Body.String())
	}
	if recs := decodeJSONMap(t, dayAll)["records"].([]any); len(recs) != 2 {
		t.Fatalf("expected 2 independent period records on 2026-05-13, got %d: %s", len(recs), dayAll.Body.String())
	}

	// Querying specific timetableSlotId returns only 1 record
	dayMorning := env.doJSON(http.MethodGet, "/api/classes/"+cls1+"/attendance?date=2026-05-13&timetableSlotId="+slotMorningID, nil, teacherAToken)
	if recs := decodeJSONMap(t, dayMorning)["records"].([]any); len(recs) != 1 {
		t.Fatalf("expected 1 morning record, got %d", len(recs))
	}

	// 5. Half-day afternoon leave approval: only afternoon slot (>= 12:00) becomes excused; morning stays present; overwrittenPresentDays == 1
	leaveRec := env.doJSON(http.MethodPost, "/api/parent/children/"+studentID+"/leave-requests", map[string]any{
		"leaveType":    "sick",
		"durationSlot": "afternoon",
		"startDate":    "2026-05-13",
		"endDate":      "2026-05-13",
		"reason":       "下午复查",
	}, parentToken)
	if leaveRec.Code != http.StatusCreated {
		t.Fatalf("create afternoon leave failed: %d %s", leaveRec.Code, leaveRec.Body.String())
	}
	leaveID := decodeJSONMap(t, leaveRec)["leaveRequest"].(map[string]any)["id"].(string)

	reviewRec := env.doJSON(http.MethodPatch, "/api/classes/"+cls1+"/leave-requests/"+leaveID+"/review", map[string]any{
		"decision":   "approved",
		"reviewNote": "已批准下午请假",
	}, teacherAToken)
	if reviewRec.Code != http.StatusOK {
		t.Fatalf("review afternoon leave failed: %d %s", reviewRec.Code, reviewRec.Body.String())
	}
	reviewBody := decodeJSONMap(t, reviewRec)
	if int(reviewBody["overwrittenPresentDays"].(float64)) != 1 {
		t.Fatalf("expected overwrittenPresentDays=1 for afternoon overwrite, got %+v", reviewBody)
	}

	var morningStatus, afternoonStatus string
	if err := env.pool.QueryRow(context.Background(),
		`SELECT status FROM attendance_records WHERE class_id=$1 AND student_user_id=$2 AND record_date='2026-05-13' AND timetable_slot_id=$3`,
		cls1, studentID, slotMorningID,
	).Scan(&morningStatus); err != nil || morningStatus != "present" {
		t.Fatalf("expected morning slot to remain 'present', got %q (err=%v)", morningStatus, err)
	}
	if err := env.pool.QueryRow(context.Background(),
		`SELECT status FROM attendance_records WHERE class_id=$1 AND student_user_id=$2 AND record_date='2026-05-13' AND timetable_slot_id=$3`,
		cls1, studentID, slotAfternoonID,
	).Scan(&afternoonStatus); err != nil || afternoonStatus != "excused" {
		t.Fatalf("expected afternoon slot to become 'excused', got %q (err=%v)", afternoonStatus, err)
	}

	// 6. Temporary single-date timetable override & 3D conflict detection
	// 6a. Substituting cls1's Wed 08:00 slot with Teacher B (who teaches cls2 on Wed 08:00) MUST return 409 TIMETABLE_CONFLICT
	conflictOv := env.doJSON(http.MethodPost, "/api/classes/"+cls1+"/timetable/overrides", map[string]any{
		"baseSlotId":    slotMorningID,
		"overrideDate":  "2026-05-13",
		"overrideType":  "substitute",
		"teacherUserId": teacherBID,
		"reason":        "外出教研代课",
	}, teacherAToken)
	if conflictOv.Code != http.StatusConflict {
		t.Fatalf("expected 409 TIMETABLE_CONFLICT when substitute teacher is busy in base timetable, got %d: %s", conflictOv.Code, conflictOv.Body.String())
	}

	// 6b. Substituting cls1's Wed 14:00 slot with Teacher B (free at 14:00) succeeds (201)
	validOv := env.doJSON(http.MethodPost, "/api/classes/"+cls1+"/timetable/overrides", map[string]any{
		"baseSlotId":    slotAfternoonID,
		"overrideDate":  "2026-05-13",
		"overrideType":  "substitute",
		"teacherUserId": teacherBID,
		"room":          "A-105",
		"reason":        "教研代课",
	}, teacherAToken)
	if validOv.Code != http.StatusCreated {
		t.Fatalf("expected 201 for valid substitute override, got %d: %s", validOv.Code, validOv.Body.String())
	}
	overrideID := decodeJSONMap(t, validOv)["override"].(map[string]any)["id"].(string)

	// 6c. Creating a same-day override in cls2 at 14:00 using Room A-105 or Teacher B MUST conflict with the existing override (409)
	overrideVsOverride := env.doJSON(http.MethodPost, "/api/classes/"+cls2+"/timetable/overrides", map[string]any{
		"overrideDate":  "2026-05-13",
		"overrideType":  "reschedule",
		"teacherUserId": teacherBID,
		"startTime":     "14:00",
		"endTime":       "14:45",
		"subject":       "物理实验",
		"room":          "A-105",
		"reason":        "临时加课",
	}, teacherAToken)
	if overrideVsOverride.Code != http.StatusConflict {
		t.Fatalf("expected 409 TIMETABLE_CONFLICT against same-day override, got %d: %s", overrideVsOverride.Code, overrideVsOverride.Body.String())
	}

	// 6d. Weekly timetable query includes the override, and deleting the override removes it
	weekTT := env.doJSON(http.MethodGet, "/api/classes/"+cls1+"/timetable?weekStart=2026-05-11&weekEnd=2026-05-17", nil, teacherAToken)
	if weekTT.Code != http.StatusOK {
		t.Fatalf("weekly timetable query failed: %d %s", weekTT.Code, weekTT.Body.String())
	}
	if ovs := decodeJSONMap(t, weekTT)["overrides"].([]any); len(ovs) != 1 {
		t.Fatalf("expected 1 override in weekly query, got %d", len(ovs))
	}
	delOv := env.doJSON(http.MethodDelete, "/api/timetable/overrides/"+overrideID, nil, teacherAToken)
	if delOv.Code != http.StatusOK {
		t.Fatalf("delete override failed: %d %s", delOv.Code, delOv.Body.String())
	}

	// 7. Classroom Behavior Points: Rules CRUD, Awarding, Persistence, Parent Notification & RBAC Isolation
	rulesRec := env.doJSON(http.MethodGet, "/api/classes/"+cls1+"/behavior/rules", nil, teacherAToken)
	if rulesRec.Code != http.StatusOK {
		t.Fatalf("list behavior rules failed: %d %s", rulesRec.Code, rulesRec.Body.String())
	}
	rulesList := decodeJSONMap(t, rulesRec)["rules"].([]any)
	if len(rulesList) < 3 {
		t.Fatalf("expected seeded default behavior rules >= 3, got %d", len(rulesList))
	}
	firstRuleID := rulesList[0].(map[string]any)["id"].(string)

	customRuleRec := env.doJSON(http.MethodPost, "/api/classes/"+cls1+"/behavior/rules", map[string]any{
		"labelZh": "实验操作规范", "labelEn": "Lab Safety Star", "category": "positive", "defaultDelta": 3, "icon": "award",
	}, teacherAToken)
	if customRuleRec.Code != http.StatusCreated {
		t.Fatalf("create behavior rule failed: %d %s", customRuleRec.Code, customRuleRec.Body.String())
	}
	customRuleID := decodeJSONMap(t, customRuleRec)["rule"].(map[string]any)["id"].(string)

	// Award points using custom rule (+3) and default rule (+1)
	awardRec := env.doJSON(http.MethodPost, "/api/classes/"+cls1+"/behavior/award", map[string]any{
		"studentUserIds":  []string{studentID},
		"ruleId":          customRuleID,
		"timetableSlotId": slotMorningID,
		"comment":         "演示非常标准",
	}, teacherAToken)
	if awardRec.Code != http.StatusCreated {
		t.Fatalf("award behavior failed: %d %s", awardRec.Code, awardRec.Body.String())
	}
	_ = firstRuleID

	// Verify class summary reflects +3 points
	summaryRec := env.doJSON(http.MethodGet, "/api/classes/"+cls1+"/behavior/summary", nil, teacherAToken)
	if summaryRec.Code != http.StatusOK {
		t.Fatalf("behavior summary failed: %d %s", summaryRec.Code, summaryRec.Body.String())
	}
	summaryBody := decodeJSONMap(t, summaryRec)
	studentsSummary := summaryBody["students"].([]any)
	if len(studentsSummary) != 1 || int(studentsSummary[0].(map[string]any)["totalPoints"].(float64)) != 3 {
		t.Fatalf("expected student totalPoints=3 in class summary, got %+v", studentsSummary)
	}

	// Verify bilingual parent notification was persisted
	var notifTitleEn string
	if err := env.pool.QueryRow(context.Background(),
		`SELECT title_en FROM notifications WHERE user_id = $1 AND child_student_id = $2 AND title_en LIKE 'Classroom Praise%' ORDER BY created_at DESC LIMIT 1`,
		parentID, studentID,
	).Scan(&notifTitleEn); err != nil || notifTitleEn == "" {
		t.Fatalf("expected bilingual classroom behavior notification for linked parent, got %q (err=%v)", notifTitleEn, err)
	}

	// Linked parent can view bound child's behavior
	parentBehavior := env.doJSON(http.MethodGet, "/api/parent/children/"+studentID+"/behavior", nil, parentToken)
	if parentBehavior.Code != http.StatusOK {
		t.Fatalf("linked parent behavior query failed: %d %s", parentBehavior.Code, parentBehavior.Body.String())
	}
	if int(decodeJSONMap(t, parentBehavior)["totalPoints"].(float64)) != 3 {
		t.Fatalf("expected parent child behavior totalPoints=3, got %s", parentBehavior.Body.String())
	}

	// Outsider parent MUST receive 403 Forbidden
	outsiderBehavior := env.doJSON(http.MethodGet, "/api/parent/children/"+studentID+"/behavior", nil, outsiderParentToken)
	if outsiderBehavior.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for outsider parent reading child behavior, got %d", outsiderBehavior.Code)
	}

	// Parent MUST NOT be able to award behavior points
	parentAward := env.doJSON(http.MethodPost, "/api/classes/"+cls1+"/behavior/award", map[string]any{
		"studentUserIds": []string{studentID},
		"ruleId":         customRuleID,
	}, parentToken)
	if parentAward.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for parent attempting to award behavior points, got %d", parentAward.Code)
	}
}
