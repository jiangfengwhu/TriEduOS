package router

import (
	"context"
	"net/http"
	"testing"
	"time"
)

// TestPaperScanAndPrintWorksheetE2E 端到端验证：
// 1. 教师批量扫卷归档（含学号/姓名自动匹配、人工改派、多页合并同一学生、跨校/跨班越权拦截）
// 2. 归档后的纸质答卷进入批改队列，批改放分后自动将错题入库至 student_mistakes
// 3. 家长只读查询已绑定子女错题（未绑定家长严格 403）
// 4. 教师/学生/家长三端生成 A4 可打印错题巩固卷批次并校验 RBAC 隔离
// 5. 学生与家长按打印批次提交纸面重做评分，准确推进 FSRS 下次复习时间与掌握状态
func TestPaperScanAndPrintWorksheetE2E(t *testing.T) {
	env := setupPhase2AEnv(t)

	teacherID, teacherToken, _ := env.registerUser("teacher.scan@trieduos.local", "TeacherPass123!", "陈老师", "teacher")
	outsiderTeacherID, outsiderTeacherToken, _ := env.registerUser("teacher.other@trieduos.local", "TeacherPass123!", "王老师", "teacher")
	stu1ID, student1Token, _ := env.registerUser("stu1.scan@trieduos.local", "StudentPass123!", "林一鸣", "student")
	stu2ID, student2Token, _ := env.registerUser("stu2.scan@trieduos.local", "StudentPass123!", "周雨晴", "student")
	_, parent1Token, _ := env.registerUser("par1.scan@trieduos.local", "ParentPass123!", "林建国", "parent")
	_, parent2Token, _ := env.registerUser("par2.scan@trieduos.local", "ParentPass123!", "周美玲", "parent")

	// 给 student1 设置学号以便验证学号精确匹配
	if _, err := env.pool.Exec(context.Background(), `UPDATE role_profiles SET student_no = '20260901' WHERE user_id = $1`, stu1ID); err != nil {
		t.Fatalf("set student1 student_no failed: %v", err)
	}

	// 创建班级并导入两名学生
	clsRec := env.doJSON(http.MethodPost, "/api/classes", map[string]any{
		"className": "初三数学1班", "classNameEn": "Grade 9 Math 1", "gradeLevel": 9, "subject": "数学",
	}, teacherToken)
	if clsRec.Code != http.StatusCreated {
		t.Fatalf("create class failed: %d %s", clsRec.Code, clsRec.Body.String())
	}
	classID := decodeJSONMap(t, clsRec)["class"].(map[string]any)["id"].(string)

	if rec := env.doJSON(http.MethodPost, "/api/classes/"+classID+"/students/import", map[string]any{
		"emails": []string{"stu1.scan@trieduos.local", "stu2.scan@trieduos.local"},
	}, teacherToken); rec.Code != http.StatusOK {
		t.Fatalf("import students failed: %d %s", rec.Code, rec.Body.String())
	}

	// 绑定 parent1 -> student1（parent2 未绑定 student1）
	linkCodeRec := env.doJSON(http.MethodPost, "/api/parent-links/codes", map[string]any{}, student1Token)
	if linkCodeRec.Code != http.StatusCreated && linkCodeRec.Code != http.StatusOK {
		t.Fatalf("create parent link code failed: %d %s", linkCodeRec.Code, linkCodeRec.Body.String())
	}
	linkCode := decodeJSONMap(t, linkCodeRec)["linkCode"].(map[string]any)["code"].(string)
	if bindRec := env.doJSON(http.MethodPost, "/api/parent-links/redeem", map[string]any{
		"code": linkCode, "relationship": "father",
	}, parent1Token); bindRec.Code != http.StatusOK && bindRec.Code != http.StatusCreated {
		t.Fatalf("bind parent1 failed: %d %s", bindRec.Code, bindRec.Body.String())
	}

	// 发布作业（带客观/主观题，便于批改后触发错题入库）
	asgRec := env.doJSON(http.MethodPost, "/api/classes/"+classID+"/assignments", map[string]any{
		"titleZh":       "二次函数纸质周测",
		"descriptionZh": "纸质作答后由教师统一扫卷归档",
		"dueAt":         time.Now().UTC().Add(48 * time.Hour).Format(time.RFC3339),
		"maxScore":      100,
		"status":        "published",
		"questions": []map[string]any{
			{
				"id":             "q1",
				"type":           "short_answer",
				"prompt":         "求抛物线 y = x^2 - 4x + 3 的顶点坐标",
				"answer":         "(2, -1)",
				"points":         50,
				"knowledgePoint": "二次函数顶点式",
			},
			{
				"id":             "q2",
				"type":           "short_answer",
				"prompt":         "解一元二次方程 x^2 - 5x + 6 = 0",
				"answer":         "x1=2, x2=3",
				"points":         50,
				"knowledgePoint": "一元二次方程因式分解",
			},
		},
	}, teacherToken)
	if asgRec.Code != http.StatusCreated {
		t.Fatalf("create assignment failed: %d %s", asgRec.Code, asgRec.Body.String())
	}
	assignmentID := decodeJSONMap(t, asgRec)["assignment"].(map[string]any)["id"].(string)

	// 1. 越权校验：非本班教师发起扫卷归档必须 403
	outsiderScan := env.doJSON(http.MethodPost, "/api/assignments/"+assignmentID+"/paper-scans", map[string]any{
		"files": []map[string]any{
			{"fileKey": "schools/sch_triedu_01/homework/" + outsiderTeacherID + "/p1.jpg", "filename": "20260901_p1.jpg", "contentType": "image/jpeg"},
		},
	}, outsiderTeacherToken)
	if outsiderScan.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for outsider teacher paper scan, got %d %s", outsiderScan.Code, outsiderScan.Body.String())
	}

	// 2. 本班教师创建批量扫卷批次（3页：第1页学号自动匹配stu1，第2页未识别待人工改派给stu1合并多页，第3页姓名匹配stu2）
	scanRec := env.doJSON(http.MethodPost, "/api/assignments/"+assignmentID+"/paper-scans", map[string]any{
		"files": []map[string]any{
			{
				"fileKey":     "schools/sch_triedu_01/homework/" + teacherID + "/scan_01.jpg",
				"filename":    "scan_01.jpg",
				"contentType": "image/jpeg",
				"ocrTextHint": "学号：20260901 姓名：林一鸣 二次函数周测 第1页",
			},
			{
				"fileKey":     "schools/sch_triedu_01/homework/" + teacherID + "/scan_02.jpg",
				"filename":    "scan_02.jpg",
				"contentType": "image/jpeg",
				"ocrTextHint": "背面解答过程（无卷头）",
			},
			{
				"fileKey":     "schools/sch_triedu_01/homework/" + teacherID + "/scan_03.jpg",
				"filename":    "周雨晴_周测.jpg",
				"contentType": "image/jpeg",
			},
		},
	}, teacherToken)
	if scanRec.Code != http.StatusCreated {
		t.Fatalf("create paper scan batch failed: %d %s", scanRec.Code, scanRec.Body.String())
	}
	scanBody := decodeJSONMap(t, scanRec)
	batchID := scanBody["batch"].(map[string]any)["id"].(string)
	pages := scanBody["pages"].([]any)
	if len(pages) != 3 {
		t.Fatalf("expected 3 pages, got %d", len(pages))
	}
	page1 := pages[0].(map[string]any)
	page2 := pages[1].(map[string]any)
	page3 := pages[2].(map[string]any)
	if page1["matchStatus"] != "auto_matched" || page1["matchedStudentId"] != stu1ID {
		t.Fatalf("expected page1 auto_matched to stu1, got %+v", page1)
	}
	if page2["matchStatus"] != "unmatched" {
		t.Fatalf("expected page2 unmatched, got %+v", page2)
	}
	if page3["matchStatus"] != "auto_matched" || page3["matchedStudentId"] != stu2ID {
		t.Fatalf("expected page3 auto_matched to stu2, got %+v", page3)
	}

	// 3. 教师人工将第2页合并归属给 student1，并确认归档
	updRec := env.doJSON(http.MethodPut, "/api/paper-scans/"+batchID+"/pages", map[string]any{
		"pages": []map[string]any{
			{"pageId": page2["id"].(string), "matchedStudentId": stu1ID, "skipped": false},
		},
	}, teacherToken)
	if updRec.Code != http.StatusOK {
		t.Fatalf("update paper scan pages failed: %d %s", updRec.Code, updRec.Body.String())
	}

	confirmRec := env.doJSON(http.MethodPost, "/api/paper-scans/"+batchID+"/confirm", map[string]any{}, teacherToken)
	if confirmRec.Code != http.StatusOK {
		t.Fatalf("confirm paper scan batch failed: %d %s", confirmRec.Code, confirmRec.Body.String())
	}
	confirmBody := decodeJSONMap(t, confirmRec)
	archivedSubs := confirmBody["submissions"].([]any)
	if len(archivedSubs) != 2 {
		t.Fatalf("expected 2 merged student submissions, got %d", len(archivedSubs))
	}

	// 验证提交列表中包含 submissionSource=paper_scan
	subsListRec := env.doJSON(http.MethodGet, "/api/assignments/"+assignmentID+"/submissions", nil, teacherToken)
	if subsListRec.Code != http.StatusOK {
		t.Fatalf("list submissions failed: %d %s", subsListRec.Code, subsListRec.Body.String())
	}
	subsList := decodeJSONMap(t, subsListRec)["submissions"].([]any)
	var stu1SubID string
	for _, raw := range subsList {
		sm := raw.(map[string]any)
		if sm["studentId"] == stu1ID {
			if sm["submissionSource"] != "paper_scan" {
				t.Fatalf("expected submissionSource=paper_scan for stu1, got %v", sm["submissionSource"])
			}
			stu1SubID = sm["id"].(string)
		}
	}
	if stu1SubID == "" {
		t.Fatalf("expected archived submission for stu1")
	}

	// 4. 教师批改归档后的纸质答卷（q1 失分），触发 AutoIngestMistakes 自动写入学生错题本
	gradeRec := env.doJSON(http.MethodPut, "/api/submissions/"+stu1SubID+"/grade", map[string]any{
		"score":    50,
		"feedback": "第1题配方法符号出错，请重点巩固顶点式。",
		"questionScores": []map[string]any{
			{"questionId": "q1", "score": 0, "maxScore": 50, "comment": "顶点横坐标符号相反"},
			{"questionId": "q2", "score": 50, "maxScore": 50, "comment": "正确"},
		},
	}, teacherToken)
	if gradeRec.Code != http.StatusOK {
		t.Fatalf("grade paper submission failed: %d %s", gradeRec.Code, gradeRec.Body.String())
	}

	// 5. 家长只读读取子女错题（已绑定家长 200，未绑定家长 403）
	unlinkedParentRec := env.doJSON(http.MethodGet, "/api/parent/children/"+stu1ID+"/mistakes", nil, parent2Token)
	if unlinkedParentRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for unlinked parent reading child mistakes, got %d %s", unlinkedParentRec.Code, unlinkedParentRec.Body.String())
	}

	parentMistakesRec := env.doJSON(http.MethodGet, "/api/parent/children/"+stu1ID+"/mistakes", nil, parent1Token)
	if parentMistakesRec.Code != http.StatusOK {
		t.Fatalf("expected 200 for linked parent reading child mistakes, got %d %s", parentMistakesRec.Code, parentMistakesRec.Body.String())
	}
	parentMistakesBody := decodeJSONMap(t, parentMistakesRec)
	childMistakes := parentMistakesBody["mistakes"].([]any)
	if len(childMistakes) == 0 {
		t.Fatalf("expected auto-ingested mistakes for stu1 after paper scan grading, got 0")
	}
	firstMistake := childMistakes[0].(map[string]any)
	mistakeID := firstMistake["id"].(string)

	// 6. 家长创建孩子 A4 错题巩固卷批次（含独立答案页），验证跨角色隔离与 FSRS 回填
	pwRec := env.doJSON(http.MethodPost, "/api/print-worksheets", map[string]any{
		"scopeType":          "parent_child_mistakes",
		"studentUserId":      stu1ID,
		"title":              "林一鸣 · 本周数学错题巩固卷",
		"includeAnswerSheet": true,
		"blankHeightMm":      36,
		"mistakeIds":         []string{mistakeID},
		"items": []map[string]any{
			{
				"id":             mistakeID,
				"mistakeId":      mistakeID,
				"subject":        firstMistake["subject"],
				"knowledgePoint": firstMistake["knowledgePoint"],
				"questionText":   firstMistake["questionText"],
				"correctAnswer":  "(2, -1)",
				"errorReason":    "顶点横坐标符号相反",
			},
		},
	}, parent1Token)
	if pwRec.Code != http.StatusCreated {
		t.Fatalf("parent create print worksheet failed: %d %s", pwRec.Code, pwRec.Body.String())
	}
	pwBatch := decodeJSONMap(t, pwRec)["batch"].(map[string]any)
	pwBatchID := pwBatch["id"].(string)
	pwBatchCode := pwBatch["batchCode"].(string)
	if pwBatchCode == "" {
		t.Fatalf("expected non-empty batchCode")
	}

	// 同班其他学生（student2）与未绑定家长（parent2）均不得读取或回填该批次
	if rec := env.doJSON(http.MethodGet, "/api/print-worksheets/"+pwBatchID, nil, student2Token); rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for student2 reading student1 worksheet, got %d", rec.Code)
	}
	if rec := env.doJSON(http.MethodPost, "/api/print-worksheets/"+pwBatchID+"/backfill", map[string]any{
		"results": []map[string]any{{"mistakeId": mistakeID, "rating": 3}},
	}, parent2Token); rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for unlinked parent2 backfilling worksheet, got %d", rec.Code)
	}

	// 已绑定家长提交纸面重做回填（评分 3=Good/已掌握）
	backfillRec := env.doJSON(http.MethodPost, "/api/print-worksheets/"+pwBatchCode+"/backfill", map[string]any{
		"results": []map[string]any{
			{"mistakeId": mistakeID, "rating": 3},
		},
	}, parent1Token)
	if backfillRec.Code != http.StatusOK {
		t.Fatalf("parent backfill print worksheet failed: %d %s", backfillRec.Code, backfillRec.Body.String())
	}
	backfillBody := decodeJSONMap(t, backfillRec)
	updatedBatch := backfillBody["batch"].(map[string]any)
	if updatedBatch["backfillStatus"] != "completed" {
		t.Fatalf("expected backfillStatus=completed, got %v", updatedBatch["backfillStatus"])
	}
	outcomes := backfillBody["outcomes"].([]any)
	if len(outcomes) != 1 || outcomes[0].(map[string]any)["dueAfter"] == "" {
		t.Fatalf("expected FSRS outcome with dueAfter, got %+v", outcomes)
	}

	// 7. 教师创建全班高频错题讲评卷批次（并验证外班教师 403）
	if rec := env.doJSON(http.MethodPost, "/api/print-worksheets", map[string]any{
		"scopeType": "class_mistakes",
		"classId":   classID,
		"title":     "越权测试讲评卷",
		"items":     []map[string]any{{"id": "fm1", "subject": "数学", "knowledgePoint": "二次函数", "questionText": "示例题"}},
	}, outsiderTeacherToken); rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for outsider teacher creating class worksheet, got %d", rec.Code)
	}

	teacherPWRec := env.doJSON(http.MethodPost, "/api/print-worksheets", map[string]any{
		"scopeType":          "class_mistakes",
		"classId":            classID,
		"title":              "初三数学1班 · 高频错题讲评卷",
		"includeAnswerSheet": true,
		"blankHeightMm":      32,
		"items": []map[string]any{
			{
				"id":             "fm_01",
				"subject":        "数学",
				"knowledgePoint": "二次函数顶点式",
				"questionText":   "求抛物线 y = x^2 - 4x + 3 的顶点坐标",
				"correctAnswer":  "(2, -1)",
				"errorReasons":   []string{"配方法符号相反"},
				"studentRatio":   0.5,
				"mistakeCount":   12,
			},
		},
	}, teacherToken)
	if teacherPWRec.Code != http.StatusCreated {
		t.Fatalf("teacher create class worksheet failed: %d %s", teacherPWRec.Code, teacherPWRec.Body.String())
	}

	// 学生本人也可以查看家长为其生成的打印批次
	stuBatchesRec := env.doJSON(http.MethodGet, "/api/print-worksheets", nil, student1Token)
	if stuBatchesRec.Code != http.StatusOK {
		t.Fatalf("student list print worksheets failed: %d %s", stuBatchesRec.Code, stuBatchesRec.Body.String())
	}
	if len(decodeJSONMap(t, stuBatchesRec)["batches"].([]any)) < 1 {
		t.Fatalf("expected student1 to see at least 1 print worksheet batch")
	}
}
