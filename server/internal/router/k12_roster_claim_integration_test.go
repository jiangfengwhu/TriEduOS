package router

import (
	"context"
	"fmt"
	"net/http"
	"testing"
)

func TestK12Roster_UnclaimedImport_ParentPhoneBinding_AndStudentClaim(t *testing.T) {
	env := setupPhase2AEnv(t)

	// 1. Register teacher
	_, teacherToken, _ := env.registerUser("k12.teacher@trieduos.edu", "SecurePass123!", "陈班主任", "teacher")

	// 2. Teacher creates a class and fetches joinCode
	createClassRec := env.doJSON(http.MethodPost, "/api/classes", map[string]any{
		"className":    "初一(5)班",
		"classNameEn":  "Grade 7 Class 5",
		"gradeLevel":   7,
		"subject":      "数学",
		"academicYear": "2026-2027",
	}, teacherToken)
	if createClassRec.Code != http.StatusCreated {
		t.Fatalf("create class failed: %d %s", createClassRec.Code, createClassRec.Body.String())
	}
	createClassBody := decodeJSONMap(t, createClassRec)
	classObj := createClassBody["class"].(map[string]any)
	classID := classObj["id"].(string)
	joinCode := createClassBody["inviteCode"].(map[string]any)["code"].(string)
	if joinCode == "" {
		t.Fatalf("expected non-empty class joinCode")
	}

	// 3. Batch import 250 email-less students (> 200 legacy cap, <= 1000 new cap)
	// Ensure the isolated test school has enough seat capacity in school_plans for 250+ students.
	if _, err := env.pool.Exec(context.Background(), `
		INSERT INTO school_plans (school_id, plan_code, plan_name, max_seats, status)
		VALUES ('sch_triedu_01', 'campus_pro', '校园专业版', 1000, 'active')
		ON CONFLICT (school_id) DO UPDATE
		SET plan_code = EXCLUDED.plan_code,
		    plan_name = EXCLUDED.plan_name,
		    max_seats = EXCLUDED.max_seats,
		    status = EXCLUDED.status
	`); err != nil {
		t.Fatalf("upgrade test school_plans max_seats failed: %v", err)
	}
	items := make([]map[string]any, 0, 250)
	for i := 1; i <= 250; i++ {
		items = append(items, map[string]any{
			"row":         i + 1,
			"displayName": fmt.Sprintf("学生%03d", i),
			"studentNo":   fmt.Sprintf("202605%03d", i),
			"parentPhone": fmt.Sprintf("1380013%04d", i),
		})
	}
	importRec := env.doJSON(http.MethodPost, "/api/classes/"+classID+"/students/import", map[string]any{
		"items": items,
	}, teacherToken)
	if importRec.Code != http.StatusOK {
		t.Fatalf("batch import 250 email-less students failed: %d %s", importRec.Code, importRec.Body.String())
	}
	importData := decodeJSONMap(t, importRec)
	createdUnclaimed := importData["unclaimedCreated"].([]any)
	if len(createdUnclaimed) != 250 {
		t.Fatalf("expected 250 unclaimedCreated, got %d body=%s", len(createdUnclaimed), importRec.Body.String())
	}

	// 4. Re-importing same studentNo is idempotent (alreadyEnrolled)
	reimportRec := env.doJSON(http.MethodPost, "/api/classes/"+classID+"/students/import", map[string]any{
		"items": []map[string]any{
			{"row": 2, "displayName": "学生001", "studentNo": "202605001"},
		},
	}, teacherToken)
	if reimportRec.Code != http.StatusOK {
		t.Fatalf("reimport failed: %d %s", reimportRec.Code, reimportRec.Body.String())
	}
	if len(decodeJSONMap(t, reimportRec)["alreadyEnrolled"].([]any)) != 1 {
		t.Fatalf("expected 1 alreadyEnrolled on duplicate studentNo reimport, got %s", reimportRec.Body.String())
	}

	// 5. Bare-name duplicate without allowDuplicateName is blocked at row level with DUPLICATE_NAME_CONFIRM_REQUIRED
	bareDupRec := env.doJSON(http.MethodPost, "/api/classes/"+classID+"/students/import", map[string]any{
		"items": []map[string]any{
			{"row": 2, "displayName": "同名同学"},
			{"row": 3, "displayName": "同名同学"},
		},
	}, teacherToken)
	if bareDupRec.Code != http.StatusOK {
		t.Fatalf("expected 200 with row-level errors for unconfirmed bare-name duplicate, got %d %s", bareDupRec.Code, bareDupRec.Body.String())
	}
	bareDupBody := decodeJSONMap(t, bareDupRec)
	bareDupErrors := bareDupBody["errors"].([]any)
	if len(bareDupErrors) != 2 || bareDupErrors[0].(map[string]any)["reason"].(string) != "DUPLICATE_NAME_CONFIRM_REQUIRED" {
		t.Fatalf("expected 2 DUPLICATE_NAME_CONFIRM_REQUIRED row errors, got %s", bareDupRec.Body.String())
	}

	// With allowDuplicateName=true, both bare-name students are created
	bareDupConfirmRec := env.doJSON(http.MethodPost, "/api/classes/"+classID+"/students/import", map[string]any{
		"items": []map[string]any{
			{"row": 2, "displayName": "同名同学", "allowDuplicateName": true},
			{"row": 3, "displayName": "同名同学", "allowDuplicateName": true},
		},
	}, teacherToken)
	if bareDupConfirmRec.Code != http.StatusOK {
		t.Fatalf("expected 200 for confirmed bare-name duplicate, got %d %s", bareDupConfirmRec.Code, bareDupConfirmRec.Body.String())
	}
	if len(decodeJSONMap(t, bareDupConfirmRec)["unclaimedCreated"].([]any)) != 2 {
		t.Fatalf("expected 2 unclaimedCreated for confirmed bare-name duplicates, got %s", bareDupConfirmRec.Body.String())
	}

	// 6. Batch generate parent link codes includes unclaimed students on Day 1
	batchLinksRec := env.doJSON(http.MethodPost, "/api/classes/"+classID+"/parent-links/batch", map[string]any{
		"maxUses": 2,
	}, teacherToken)
	if batchLinksRec.Code != http.StatusOK {
		t.Fatalf("batch parent links failed: %d %s", batchLinksRec.Code, batchLinksRec.Body.String())
	}
	linkItems := decodeJSONMap(t, batchLinksRec)["items"].([]any)
	if len(linkItems) != 252 {
		t.Fatalf("expected 252 parent link items (250 + 2), got %d", len(linkItems))
	}

	var stu001LinkCode string
	for _, raw := range linkItems {
		item := raw.(map[string]any)
		if item["displayName"].(string) == "学生001" {
			stu001LinkCode = item["code"].(string)
			if status, _ := item["accountStatus"].(string); status != "unclaimed" {
				t.Fatalf("expected accountStatus=unclaimed for 学生001, got %q", status)
			}
			break
		}
	}
	if stu001LinkCode == "" {
		t.Fatalf("could not find parent link code for 学生001")
	}

	// 7. Parent registers with phone + password + linkCode (NO email) and binds to unclaimed 学生001
	parentRegRec := env.doJSON(http.MethodPost, "/api/auth/register-parent-phone", map[string]any{
		"phone":        "13912345678",
		"password":     "ParentPass123!",
		"displayName":  "学生001妈妈",
		"linkCode":     stu001LinkCode,
		"relationship": "mother",
	}, "")
	if parentRegRec.Code != http.StatusCreated {
		t.Fatalf("parent phone register failed: %d %s", parentRegRec.Code, parentRegRec.Body.String())
	}
	parentRegData := decodeJSONMap(t, parentRegRec)
	parentToken := parentRegData["token"].(string)
	if parentToken == "" {
		t.Fatalf("expected parent session token")
	}

	// Parent can log in again with phone + password
	parentLoginRec := env.doJSON(http.MethodPost, "/api/auth/login", map[string]any{
		"phone":    "13912345678",
		"password": "ParentPass123!",
	}, "")
	if parentLoginRec.Code != http.StatusOK {
		t.Fatalf("parent phone login failed: %d %s", parentLoginRec.Code, parentLoginRec.Body.String())
	}

	// 8. Verify per-student claim codes were auto-generated on roster import and are distinct
	stu001ClaimCode := ""
	stu001ID := ""
	stu002ClaimCode := ""
	stu002ID := ""
	for _, raw := range createdUnclaimed {
		item := raw.(map[string]any)
		switch item["displayName"].(string) {
		case "学生001":
			stu001ClaimCode, _ = item["claimCode"].(string)
			stu001ID, _ = item["studentId"].(string)
		case "学生002":
			stu002ClaimCode, _ = item["claimCode"].(string)
			stu002ID, _ = item["studentId"].(string)
		}
	}
	if stu001ClaimCode == "" || stu002ClaimCode == "" {
		t.Fatalf("expected auto-generated claimCode on unclaimedCreated items")
	}
	if stu001ClaimCode == stu002ClaimCode {
		t.Fatalf("expected distinct claim codes per student, got duplicate %q", stu001ClaimCode)
	}

	// 8b. Verify missing/wrong claim code is rejected with unified 401 CLAIM_VERIFICATION_FAILED
	assertClaimFailed := func(label string, payload map[string]any) {
		t.Helper()
		rec := env.doJSON(http.MethodPost, "/api/auth/claim-student", payload, "")
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("%s: expected 401, got %d %s", label, rec.Code, rec.Body.String())
		}
		errCode := decodeJSONMap(t, rec)["error"].(map[string]any)["code"].(string)
		if errCode != "CLAIM_VERIFICATION_FAILED" {
			t.Fatalf("%s: expected CLAIM_VERIFICATION_FAILED, got %q", label, errCode)
		}
	}

	assertClaimFailed("missing claimCode", map[string]any{
		"joinCode":    joinCode,
		"displayName": "学生001",
		"studentNo":   "202605001",
		"password":    "StudentClaim123!",
	})
	assertClaimFailed("invalid joinCode", map[string]any{
		"joinCode":    "CLS-INVALID",
		"displayName": "学生001",
		"studentNo":   "202605001",
		"claimCode":   stu001ClaimCode,
		"password":    "StudentClaim123!",
	})
	assertClaimFailed("invalid schoolCode", map[string]any{
		"schoolCode":  "SCH-INVALID",
		"displayName": "学生001",
		"studentNo":   "202605001",
		"claimCode":   stu001ClaimCode,
		"password":    "StudentClaim123!",
	})
	assertClaimFailed("non-existent student", map[string]any{
		"joinCode":    joinCode,
		"displayName": "不存在的学生",
		"studentNo":   "999999999",
		"claimCode":   stu001ClaimCode,
		"password":    "StudentClaim123!",
	})

	// 8c. Teacher rotates 学生002 claim code -> old code fails, new code works
	rotateRec := env.doJSON(http.MethodPost, "/api/classes/"+classID+"/students/"+stu002ID+"/claim-code/rotate", nil, teacherToken)
	if rotateRec.Code != http.StatusOK {
		t.Fatalf("rotate claim code failed: %d %s", rotateRec.Code, rotateRec.Body.String())
	}
	newStu002Code := decodeJSONMap(t, rotateRec)["claimCode"].(string)
	if newStu002Code == "" || newStu002Code == stu002ClaimCode {
		t.Fatalf("expected rotated claim code different from %q, got %q", stu002ClaimCode, newStu002Code)
	}
	assertClaimFailed("old rotated claimCode", map[string]any{
		"joinCode":    joinCode,
		"displayName": "学生002",
		"studentNo":   "202605002",
		"claimCode":   stu002ClaimCode,
		"password":    "StudentClaim123!",
	})

	// 8d. Student claims unclaimed placeholder account using joinCode + displayName + studentNo + claimCode + password
	claimRec := env.doJSON(http.MethodPost, "/api/auth/claim-student", map[string]any{
		"joinCode":    joinCode,
		"displayName": "学生001",
		"studentNo":   "202605001",
		"claimCode":   stu001ClaimCode,
		"password":    "StudentClaim123!",
	}, "")
	if claimRec.Code != http.StatusOK {
		t.Fatalf("student claim failed: %d %s", claimRec.Code, claimRec.Body.String())
	}
	claimData := decodeJSONMap(t, claimRec)
	claimedUser := claimData["user"].(map[string]any)
	studentToken := claimData["token"].(string)
	if studentToken == "" || claimedUser["displayName"].(string) != "学生001" || claimedUser["id"].(string) != stu001ID {
		t.Fatalf("unexpected claim response: %s", claimRec.Body.String())
	}

	// 9. Claiming the same student again returns unified 401 CLAIM_VERIFICATION_FAILED (no enumeration)
	assertClaimFailed("duplicate claim of active student", map[string]any{
		"joinCode":    joinCode,
		"displayName": "学生001",
		"studentNo":   "202605001",
		"claimCode":   stu001ClaimCode,
		"password":    "AnotherPass123!",
	})

	// 9b. Rotating claim code for already active 学生001 returns 409 STUDENT_ALREADY_CLAIMED
	rotateActiveRec := env.doJSON(http.MethodPost, "/api/classes/"+classID+"/students/"+stu001ID+"/claim-code/rotate", nil, teacherToken)
	if rotateActiveRec.Code != http.StatusConflict {
		t.Fatalf("expected 409 rotating claim code for active student, got %d %s", rotateActiveRec.Code, rotateActiveRec.Body.String())
	}

	// 9c. Batch issue claim codes skips active 学生001 and returns codes for unclaimed students
	batchClaimRec := env.doJSON(http.MethodPost, "/api/classes/"+classID+"/claim-codes/batch", map[string]any{
		"regenerate": false,
	}, teacherToken)
	if batchClaimRec.Code != http.StatusOK {
		t.Fatalf("batch issue claim codes failed: %d %s", batchClaimRec.Code, batchClaimRec.Body.String())
	}
	batchClaimItems := decodeJSONMap(t, batchClaimRec)["items"].([]any)
	if len(batchClaimItems) != 251 {
		t.Fatalf("expected 251 unclaimed claim code items (252 - 1 claimed), got %d", len(batchClaimItems))
	}

	// 10. Verify claimed student is still enrolled in the class and still linked to parent
	stuClassesRec := env.doJSON(http.MethodGet, "/api/classes", nil, studentToken)
	if stuClassesRec.Code != http.StatusOK {
		t.Fatalf("student list classes failed: %d %s", stuClassesRec.Code, stuClassesRec.Body.String())
	}
	stuClasses := decodeJSONMap(t, stuClassesRec)["classes"].([]any)
	if len(stuClasses) != 1 || stuClasses[0].(map[string]any)["id"].(string) != classID {
		t.Fatalf("expected claimed student to retain class enrollment %s, got %s", classID, stuClassesRec.Body.String())
	}

	parentChildrenRec := env.doJSON(http.MethodGet, "/api/parent/children", nil, parentToken)
	if parentChildrenRec.Code != http.StatusOK {
		t.Fatalf("parent list children failed: %d %s", parentChildrenRec.Code, parentChildrenRec.Body.String())
	}
	children := decodeJSONMap(t, parentChildrenRec)["children"].([]any)
	if len(children) != 1 || children[0].(map[string]any)["studentId"].(string) != claimedUser["id"].(string) {
		t.Fatalf("expected parent to remain linked to claimed student %s, got %s", claimedUser["id"], parentChildrenRec.Body.String())
	}

	// 11. Verify claim-student rate limiting triggers 429 RATE_LIMITED on repeated invalid attempts
	var got429 bool
	for range 12 {
		rec := env.doJSON(http.MethodPost, "/api/auth/claim-student", map[string]any{
			"joinCode":    joinCode,
			"displayName": "不存在的学生",
			"studentNo":   "00000000",
			"claimCode":   "AAAA-BBBB",
			"password":    "StudentClaim123!",
		}, "")
		if rec.Code == http.StatusTooManyRequests {
			got429 = true
			break
		}
	}
	if !got429 {
		t.Fatalf("expected claim-student endpoint to enforce rate limit and return 429")
	}
}
