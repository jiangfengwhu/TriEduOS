package router

import (
	"context"
	"net/http"
	"strings"
	"testing"
	"time"
)

// TestClassCommentsAndQAE2E 验证作业公开答疑、提交私密评论、公告追问、班级答疑区、
// 评论开关管控、跨班/同班他人越权隔离、站内通知联动与软删除审计留痕。
func TestClassCommentsAndQAE2E(t *testing.T) {
	env := setupPhase2AEnv(t)

	teacherID, teacherToken, _ := env.registerUser("teacher.cmt@trieduos.local", "TeacherPass123!", "陈老师", "teacher")
	_, student1Token, _ := env.registerUser("stu1.cmt@trieduos.local", "StudentPass123!", "林一鸣", "student")
	_, student2Token, _ := env.registerUser("stu2.cmt@trieduos.local", "StudentPass123!", "周雨晴", "student")
	_, outsiderStuToken, _ := env.registerUser("stu3.cmt@trieduos.local", "StudentPass123!", "吴明远", "student")
	_, parent1Token, _ := env.registerUser("par1.cmt@trieduos.local", "ParentPass123!", "林建国", "parent")

	// 创建两个班级：classA（student1、student2）、classB（outsiderStu）
	clsARec := env.doJSON(http.MethodPost, "/api/classes", map[string]any{
		"className": "初二数学A班", "classNameEn": "Grade 8 Math A", "gradeLevel": 8, "subject": "数学",
	}, teacherToken)
	if clsARec.Code != http.StatusCreated {
		t.Fatalf("create classA failed: %d %s", clsARec.Code, clsARec.Body.String())
	}
	classAID := decodeJSONMap(t, clsARec)["class"].(map[string]any)["id"].(string)

	clsBRec := env.doJSON(http.MethodPost, "/api/classes", map[string]any{
		"className": "初二数学B班", "classNameEn": "Grade 8 Math B", "gradeLevel": 8, "subject": "数学",
	}, teacherToken)
	if clsBRec.Code != http.StatusCreated {
		t.Fatalf("create classB failed: %d %s", clsBRec.Code, clsBRec.Body.String())
	}
	classBID := decodeJSONMap(t, clsBRec)["class"].(map[string]any)["id"].(string)

	if rec := env.doJSON(http.MethodPost, "/api/classes/"+classAID+"/students/import", map[string]any{
		"emails": []string{"stu1.cmt@trieduos.local", "stu2.cmt@trieduos.local"},
	}, teacherToken); rec.Code != http.StatusOK {
		t.Fatalf("import classA students failed: %d %s", rec.Code, rec.Body.String())
	}
	if rec := env.doJSON(http.MethodPost, "/api/classes/"+classBID+"/students/import", map[string]any{
		"emails": []string{"stu3.cmt@trieduos.local"},
	}, teacherToken); rec.Code != http.StatusOK {
		t.Fatalf("import classB students failed: %d %s", rec.Code, rec.Body.String())
	}

	// 绑定 parent1 -> student1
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

	// 1. 发布作业（默认 allowComments=true）
	asgRec := env.doJSON(http.MethodPost, "/api/classes/"+classAID+"/assignments", map[string]any{
		"titleZh":       "一元二次方程专题练习",
		"descriptionZh": "完成教材第 12 页 1-5 题",
		"dueAt":         time.Now().UTC().Add(48 * time.Hour).Format(time.RFC3339),
		"maxScore":      100,
		"status":        "published",
	}, teacherToken)
	if asgRec.Code != http.StatusCreated {
		t.Fatalf("create assignment failed: %d %s", asgRec.Code, asgRec.Body.String())
	}
	assignmentID := decodeJSONMap(t, asgRec)["assignment"].(map[string]any)["id"].(string)

	// 验收标准 1：本班学生发布公开评论，同班学生与教师可见，跨班学生 403，家长只读
	pubPost := env.doJSON(http.MethodPost, "/api/assignments/"+assignmentID+"/comments", map[string]any{
		"body": "老师请问第 3 题是否需要保留根号形式？",
	}, student1Token)
	if pubPost.Code != http.StatusCreated {
		t.Fatalf("student1 post assignment comment failed: %d %s", pubPost.Code, pubPost.Body.String())
	}
	pubCommentID := decodeJSONMap(t, pubPost)["comment"].(map[string]any)["id"].(string)

	if stu2List := env.doJSON(http.MethodGet, "/api/assignments/"+assignmentID+"/comments", nil, student2Token); stu2List.Code != http.StatusOK {
		t.Fatalf("same-class student2 should read assignment comments: %d %s", stu2List.Code, stu2List.Body.String())
	} else {
		cmts := decodeJSONMap(t, stu2List)["comments"].([]any)
		if len(cmts) != 1 {
			t.Fatalf("expected 1 public comment, got %d", len(cmts))
		}
	}

	if outsiderList := env.doJSON(http.MethodGet, "/api/assignments/"+assignmentID+"/comments", nil, outsiderStuToken); outsiderList.Code != http.StatusForbidden {
		t.Fatalf("cross-class student must get 403 on assignment comments, got %d", outsiderList.Code)
	}
	if parentRead := env.doJSON(http.MethodGet, "/api/assignments/"+assignmentID+"/comments", nil, parent1Token); parentRead.Code != http.StatusOK {
		t.Fatalf("linked parent should read assignment public comments: %d", parentRead.Code)
	}
	if parentWrite := env.doJSON(http.MethodPost, "/api/assignments/"+assignmentID+"/comments", map[string]any{
		"body": "家长尝试代答",
	}, parent1Token); parentWrite.Code != http.StatusForbidden {
		t.Fatalf("parent must be read-only on assignment comments, got %d", parentWrite.Code)
	}

	// 验收标准 2：学生提交作业后，与教师完成两轮私密评论往来；同班其他学生 403
	subRec := env.doJSON(http.MethodPost, "/api/assignments/"+assignmentID+"/submit", map[string]any{
		"content": "已完成全部 5 题，详见作答步骤。",
	}, student1Token)
	if subRec.Code != http.StatusOK && subRec.Code != http.StatusCreated {
		t.Fatalf("student1 submit failed: %d %s", subRec.Code, subRec.Body.String())
	}
	submissionID := decodeJSONMap(t, subRec)["submission"].(map[string]any)["id"].(string)

	if r1 := env.doJSON(http.MethodPost, "/api/submissions/"+submissionID+"/comments", map[string]any{
		"body": "老师您好，我对第 4 题扣分原因还有一点疑问。",
	}, student1Token); r1.Code != http.StatusCreated {
		t.Fatalf("student1 private comment round 1 failed: %d %s", r1.Code, r1.Body.String())
	}
	if r2 := env.doJSON(http.MethodPost, "/api/submissions/"+submissionID+"/comments", map[string]any{
		"body": "第 4 题判别式漏写了等于零的情况，订正后可以补加过程分。",
	}, teacherToken); r2.Code != http.StatusCreated {
		t.Fatalf("teacher private reply round 1 failed: %d %s", r2.Code, r2.Body.String())
	}
	if r3 := env.doJSON(http.MethodPost, "/api/submissions/"+submissionID+"/comments", map[string]any{
		"body": "明白了老师，我马上订正！",
	}, student1Token); r3.Code != http.StatusCreated {
		t.Fatalf("student1 private comment round 2 failed: %d %s", r3.Code, r3.Body.String())
	}
	if stu2Priv := env.doJSON(http.MethodGet, "/api/submissions/"+submissionID+"/comments", nil, student2Token); stu2Priv.Code != http.StatusForbidden {
		t.Fatalf("same-class other student must get 403 on private submission comments, got %d", stu2Priv.Code)
	}
	if parPrivWrite := env.doJSON(http.MethodPost, "/api/submissions/"+submissionID+"/comments", map[string]any{
		"body": "家长尝试发送私密评论",
	}, parent1Token); parPrivWrite.Code != http.StatusForbidden {
		t.Fatalf("parent must be read-only on private submission comments, got %d", parPrivWrite.Code)
	}

	// 验收标准 4：教师回复私密评论后，学生站内通知中心出现未读提醒并携带 assignment targetView/targetEntityId
	notifRec := env.doJSON(http.MethodGet, "/api/notifications?unreadOnly=1", nil, student1Token)
	if notifRec.Code != http.StatusOK {
		t.Fatalf("list student1 notifications failed: %d", notifRec.Code)
	}
	notifs := decodeJSONMap(t, notifRec)["notifications"].([]any)
	foundPrivNotif := false
	for _, raw := range notifs {
		n := raw.(map[string]any)
		if n["category"] == "assignment" && n["targetView"] == "assignments" && n["targetEntityId"] == assignmentID {
			if title, ok := n["title"].(string); ok && strings.Contains(title, "私密留言") {
				foundPrivNotif = true
				break
			}
		}
	}
	if !foundPrivNotif {
		t.Fatalf("expected student1 unread notification for teacher private reply pointing to assignment %s, got %+v", assignmentID, notifs)
	}

	// 验收标准 3：教师关闭作业和公告的 allowComments 后，学生/家长写入返回 403 COMMENTS_DISABLED
	if toggleAsg := env.doJSON(http.MethodPatch, "/api/assignments/"+assignmentID+"/comments-setting", map[string]any{
		"allowComments": false,
	}, teacherToken); toggleAsg.Code != http.StatusOK {
		t.Fatalf("disable assignment comments failed: %d %s", toggleAsg.Code, toggleAsg.Body.String())
	}
	if blockedAsg := env.doJSON(http.MethodPost, "/api/assignments/"+assignmentID+"/comments", map[string]any{
		"body": "关闭后尝试发帖",
	}, student1Token); blockedAsg.Code != http.StatusForbidden || !strings.Contains(blockedAsg.Body.String(), "COMMENTS_DISABLED") {
		t.Fatalf("expected 403 COMMENTS_DISABLED after closing assignment comments, got %d %s", blockedAsg.Code, blockedAsg.Body.String())
	}

	// 班级公告评论 + 开关管控
	annRec := env.doJSON(http.MethodPost, "/api/announcements", map[string]any{
		"classId":       classAID,
		"titleZh":       "周五研学活动通知",
		"bodyZh":        "请携带水杯与笔记本",
		"audience":      "all",
		"priority":      "important",
		"allowComments": true,
	}, teacherToken)
	if annRec.Code != http.StatusCreated {
		t.Fatalf("create announcement failed: %d %s", annRec.Code, annRec.Body.String())
	}
	annID := decodeJSONMap(t, annRec)["announcement"].(map[string]any)["id"].(string)

	if parAnnPost := env.doJSON(http.MethodPost, "/api/announcements/"+annID+"/comments", map[string]any{
		"body": "请问集合地点是在校门口还是教学楼前？",
	}, parent1Token); parAnnPost.Code != http.StatusCreated {
		t.Fatalf("parent post announcement comment failed: %d %s", parAnnPost.Code, parAnnPost.Body.String())
	}
	if closeAnn := env.doJSON(http.MethodPatch, "/api/announcements/"+annID, map[string]any{
		"allowComments": false,
	}, teacherToken); closeAnn.Code != http.StatusOK {
		t.Fatalf("disable announcement comments failed: %d %s", closeAnn.Code, closeAnn.Body.String())
	}
	if blockedAnn := env.doJSON(http.MethodPost, "/api/announcements/"+annID+"/comments", map[string]any{
		"body": "关闭后追问",
	}, parent1Token); blockedAnn.Code != http.StatusForbidden || !strings.Contains(blockedAnn.Body.String(), "COMMENTS_DISABLED") {
		t.Fatalf("expected 403 COMMENTS_DISABLED on closed announcement, got %d %s", blockedAnn.Code, blockedAnn.Body.String())
	}

	// 验收标准 5：教师置顶/已解决与软删除评论，列表立即隐藏且数据库保留 deleted_at/deleted_by
	if modRec := env.doJSON(http.MethodPatch, "/api/comments/"+pubCommentID, map[string]any{
		"isPinned":   true,
		"isResolved": true,
	}, teacherToken); modRec.Code != http.StatusOK {
		t.Fatalf("moderate comment failed: %d %s", modRec.Code, modRec.Body.String())
	}
	if delRec := env.doJSON(http.MethodDelete, "/api/comments/"+pubCommentID, nil, teacherToken); delRec.Code != http.StatusOK {
		t.Fatalf("soft delete comment failed: %d %s", delRec.Code, delRec.Body.String())
	}
	afterDelList := env.doJSON(http.MethodGet, "/api/assignments/"+assignmentID+"/comments", nil, student2Token)
	if len(decodeJSONMap(t, afterDelList)["comments"].([]any)) != 0 {
		t.Fatalf("expected deleted comment to disappear from list")
	}
	var deletedBy string
	var hasDeletedAt bool
	if err := env.pool.QueryRow(
		context.Background(),
		`SELECT deleted_at IS NOT NULL, COALESCE(deleted_by, '') FROM class_comments WHERE id = $1`,
		pubCommentID,
	).Scan(&hasDeletedAt, &deletedBy); err != nil || !hasDeletedAt || deletedBy != teacherID {
		t.Fatalf("expected soft delete audit fields in DB (hasDeletedAt=%v, deletedBy=%q, err=%v)", hasDeletedAt, deletedBy, err)
	}

	// 班级答疑讨论区（class_qa）端到端验证
	if qaPost := env.doJSON(http.MethodPost, "/api/classes/"+classAID+"/qa-comments", map[string]any{
		"body": "本周月考范围包含二次函数吗？",
	}, student1Token); qaPost.Code != http.StatusCreated {
		t.Fatalf("class QA post failed: %d %s", qaPost.Code, qaPost.Body.String())
	}
	if qaOutsider := env.doJSON(http.MethodGet, "/api/classes/"+classAID+"/qa-comments", nil, outsiderStuToken); qaOutsider.Code != http.StatusForbidden {
		t.Fatalf("cross-class student must get 403 on class QA, got %d", qaOutsider.Code)
	}
}
