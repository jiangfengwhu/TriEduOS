package router

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

type secTestActor struct {
	ID       string
	Email    string
	Password string
	Role     string
	SchoolID string
	Token    string
}

type secTestFixture struct {
	env *phase2AEnv

	schoolA string
	schoolB string

	adminA         secTestActor
	teacherA1      secTestActor
	teacherA2      secTestActor
	studentA1      secTestActor
	studentA2      secTestActor
	parentA1       secTestActor
	parentUnlinked secTestActor

	adminB    secTestActor
	teacherB1 secTestActor
	studentB1 secTestActor

	classA1 string
	classA2 string
	classB1 string

	asgA1      string
	subA1      string
	asgB1      string
	subB1      string
	annA1      string
	annB1      string
	leaveA1    string
	reportA1   string
	questionA1 string
	docA1      string
}

func secDecodeJSON(t *testing.T, rec *httptest.ResponseRecorder, dst any) {
	t.Helper()
	if err := json.Unmarshal(rec.Body.Bytes(), dst); err != nil {
		t.Fatalf("decode JSON failed (%v): body=%s", err, rec.Body.String())
	}
}

func secLogin(env *phase2AEnv, email, password string) string {
	env.t.Helper()
	rec := env.doJSON(http.MethodPost, "/api/auth/login", map[string]any{
		"email":    email,
		"password": password,
	}, "")
	if rec.Code != http.StatusOK {
		env.t.Fatalf("login %s failed: %d %s", email, rec.Code, rec.Body.String())
	}
	var out struct {
		Token string `json:"token"`
	}
	secDecodeJSON(env.t, rec, &out)
	if out.Token == "" {
		env.t.Fatalf("login %s returned empty token", email)
	}
	return out.Token
}

func seedSecUser(t *testing.T, env *phase2AEnv, id, schoolID, email, password, role, displayName string) secTestActor {
	t.Helper()
	ctx := context.Background()
	cred, err := auth.HashPassword(password)
	if err != nil {
		t.Fatalf("hash password for %s: %v", email, err)
	}
	if _, err := env.pool.Exec(ctx,
		`INSERT INTO users (id, school_id, role, display_name, display_name_en, email, status)
		 VALUES ($1, $2, $3, $4, $4, $5, 'active')`,
		id, schoolID, role, displayName, email,
	); err != nil {
		t.Fatalf("insert user %s: %v", id, err)
	}
	if _, err := env.pool.Exec(ctx,
		`INSERT INTO user_credentials (user_id, password_hash, password_salt, iterations)
		 VALUES ($1, $2, $3, $4)`,
		id, cred.Hash, cred.Salt, cred.Iterations,
	); err != nil {
		t.Fatalf("insert credentials %s: %v", id, err)
	}

	token := secLogin(env, email, password)
	return secTestActor{
		ID:       id,
		Email:    email,
		Password: password,
		Role:     role,
		SchoolID: schoolID,
		Token:    token,
	}
}

func doJSONWithHeaders(env *phase2AEnv, method, path string, body any, token string, headers map[string]string) *httptest.ResponseRecorder {
	env.t.Helper()
	var reader io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			env.t.Fatalf("marshal body: %v", err)
		}
		reader = bytes.NewReader(raw)
	}
	req := httptest.NewRequest(method, path, reader)
	req.RemoteAddr = "198.51.100.25:43210"
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	env.engine.ServeHTTP(rec, req)
	return rec
}

func setupSecurityIDORFixture(t *testing.T) *secTestFixture {
	t.Helper()
	env := setupPhase2AEnv(t)
	ctx := context.Background()

	f := &secTestFixture{
		env:     env,
		schoolA: "sch_sec_alpha",
		schoolB: "sch_sec_beta",
	}

	for _, sc := range []struct {
		id, name, nameEn, code string
	}{
		{f.schoolA, "星辰实验中学", "Starlight Experimental School", "SEC_ALPHA"},
		{f.schoolB, "明德外国语学校", "Mingde Foreign Language School", "SEC_BETA"},
	} {
		if _, err := env.pool.Exec(ctx,
			`INSERT INTO schools (id, name, name_en, code) VALUES ($1, $2, $3, $4)`,
			sc.id, sc.name, sc.nameEn, sc.code,
		); err != nil {
			t.Fatalf("insert school %s: %v", sc.id, err)
		}
	}

	f.adminA = seedSecUser(t, env, "usr_sec_admin_a", f.schoolA, "admin.a@sec.test", "AdminA123!", "admin", "校管甲")
	f.teacherA1 = seedSecUser(t, env, "usr_sec_teacher_a1", f.schoolA, "teacher.a1@sec.test", "TeacherA1!", "teacher", "张老师")
	f.teacherA2 = seedSecUser(t, env, "usr_sec_teacher_a2", f.schoolA, "teacher.a2@sec.test", "TeacherA2!", "teacher", "李老师")
	f.studentA1 = seedSecUser(t, env, "usr_sec_student_a1", f.schoolA, "student.a1@sec.test", "StudentA1!", "student", "学生甲一")
	f.studentA2 = seedSecUser(t, env, "usr_sec_student_a2", f.schoolA, "student.a2@sec.test", "StudentA2!", "student", "学生甲二")
	f.parentA1 = seedSecUser(t, env, "usr_sec_parent_a1", f.schoolA, "parent.a1@sec.test", "ParentA1!", "parent", "家长甲一")
	f.parentUnlinked = seedSecUser(t, env, "usr_sec_parent_unlinked", f.schoolA, "parent.unlinked@sec.test", "ParentUn1!", "parent", "未绑定家长")

	f.adminB = seedSecUser(t, env, "usr_sec_admin_b", f.schoolB, "admin.b@sec.test", "AdminB123!", "admin", "校管乙")
	f.teacherB1 = seedSecUser(t, env, "usr_sec_teacher_b1", f.schoolB, "teacher.b1@sec.test", "TeacherB1!", "teacher", "王老师")
	f.studentB1 = seedSecUser(t, env, "usr_sec_student_b1", f.schoolB, "student.b1@sec.test", "StudentB1!", "student", "学生乙一")

	// Create classes via API so invite codes exist.
	createClass := func(teacher secTestActor, name string) string {
		rec := env.doJSON(http.MethodPost, "/api/classes", map[string]any{
			"className":    name,
			"classNameEn":  name,
			"gradeLevel":   7,
			"stage":        "middle",
			"subject":      "math",
			"academicYear": "2025-2026",
		}, teacher.Token)
		if rec.Code != http.StatusCreated {
			t.Fatalf("create class %s failed: %d %s", name, rec.Code, rec.Body.String())
		}
		var out struct {
			Class struct {
				ID string `json:"id"`
			} `json:"class"`
		}
		secDecodeJSON(t, rec, &out)
		return out.Class.ID
	}

	f.classA1 = createClass(f.teacherA1, "初一(1)班")
	f.classA2 = createClass(f.teacherA2, "初一(2)班")
	f.classB1 = createClass(f.teacherB1, "乙校初一(1)班")

	seedCourse := func(id, schoolID, classID, teacherID, code string) {
		if _, err := env.pool.Exec(ctx,
			`INSERT INTO subjects_courses (id, school_id, class_id, teacher_user_id, code, name_zh, name_en, stage)
			 VALUES ($1, $2, $3, $4, $5, '数学', 'Math', 'middle')`,
			id, schoolID, classID, teacherID, code,
		); err != nil {
			t.Fatalf("insert course %s: %v", id, err)
		}
	}
	seedCourse("crs_sec_a1", f.schoolA, f.classA1, f.teacherA1.ID, "MATH-A1")
	seedCourse("crs_sec_a2", f.schoolA, f.classA2, f.teacherA2.ID, "MATH-A2")
	seedCourse("crs_sec_b1", f.schoolB, f.classB1, f.teacherB1.ID, "MATH-B1")

	// Enroll students into their respective classes.
	enroll := func(classID, studentID string) {
		if _, err := env.pool.Exec(ctx,
			`INSERT INTO class_enrollments (id, class_id, student_user_id) VALUES ($1, $2, $3)`,
			"enr_"+classID+"_"+studentID, classID, studentID,
		); err != nil {
			t.Fatalf("enroll %s into %s: %v", studentID, classID, err)
		}
	}
	enroll(f.classA1, f.studentA1.ID)
	enroll(f.classA2, f.studentA2.ID)
	enroll(f.classB1, f.studentB1.ID)

	// Link parentA1 -> studentA1 via API (also exercises parent_link.bind audit).
	codeRec := env.doJSON(http.MethodPost, "/api/parent-links/codes", map[string]any{}, f.studentA1.Token)
	if codeRec.Code != http.StatusCreated {
		t.Fatalf("create parent link code failed: %d %s", codeRec.Code, codeRec.Body.String())
	}
	var codeOut struct {
		LinkCode struct {
			Code string `json:"code"`
		} `json:"linkCode"`
	}
	secDecodeJSON(t, codeRec, &codeOut)

	redeemRec := doJSONWithHeaders(env, http.MethodPost, "/api/parent-links/redeem", map[string]any{
		"code":         codeOut.LinkCode.Code,
		"relationship": "mother",
	}, f.parentA1.Token, map[string]string{
		"X-Request-ID": "req-bind-a1",
		"User-Agent":   "SecIDORTest/1.0",
	})
	if redeemRec.Code != http.StatusOK && redeemRec.Code != http.StatusCreated {
		t.Fatalf("redeem parent link code failed: %d %s", redeemRec.Code, redeemRec.Body.String())
	}

	// Create assignments & submissions in School A and School B.
	createAsg := func(teacher secTestActor, classID, title string) string {
		rec := env.doJSON(http.MethodPost, "/api/classes/"+classID+"/assignments", map[string]any{
			"titleZh":  title,
			"titleEn":  title,
			"maxScore": 100,
			"status":   "published",
			"dueAt":    time.Now().UTC().Add(48 * time.Hour).Format(time.RFC3339),
		}, teacher.Token)
		if rec.Code != http.StatusCreated {
			t.Fatalf("create assignment %s failed: %d %s", title, rec.Code, rec.Body.String())
		}
		var out struct {
			Assignment struct {
				ID string `json:"id"`
			} `json:"assignment"`
		}
		secDecodeJSON(t, rec, &out)
		return out.Assignment.ID
	}

	submitAsg := func(student secTestActor, asgID, content string) string {
		rec := env.doJSON(http.MethodPost, "/api/assignments/"+asgID+"/submit", map[string]any{
			"content": content,
		}, student.Token)
		if rec.Code != http.StatusOK && rec.Code != http.StatusCreated {
			t.Fatalf("submit assignment %s failed: %d %s", asgID, rec.Code, rec.Body.String())
		}
		var out struct {
			Submission struct {
				ID string `json:"id"`
			} `json:"submission"`
		}
		secDecodeJSON(t, rec, &out)
		return out.Submission.ID
	}

	f.asgA1 = createAsg(f.teacherA1, f.classA1, "一元一次方程作业")
	f.subA1 = submitAsg(f.studentA1, f.asgA1, "x = 5")
	f.asgB1 = createAsg(f.teacherB1, f.classB1, "乙校数学测验")
	f.subB1 = submitAsg(f.studentB1, f.asgB1, "y = 10")

	// Create announcements in School A and School B.
	createAnn := func(teacher secTestActor, classID, title string) string {
		rec := env.doJSON(http.MethodPost, "/api/announcements", map[string]any{
			"classId":  classID,
			"audience": "all",
			"titleZh":  title,
			"titleEn":  title,
			"bodyZh":   "请按时完成",
			"bodyEn":   "Please complete on time",
			"priority": "normal",
		}, teacher.Token)
		if rec.Code != http.StatusCreated {
			t.Fatalf("create announcement %s failed: %d %s", title, rec.Code, rec.Body.String())
		}
		var out struct {
			Announcement struct {
				ID string `json:"id"`
			} `json:"announcement"`
		}
		secDecodeJSON(t, rec, &out)
		return out.Announcement.ID
	}
	f.annA1 = createAnn(f.teacherA1, f.classA1, "甲班期中通知")
	f.annB1 = createAnn(f.teacherB1, f.classB1, "乙班期中通知")

	// Create a leave request for studentA1 by parentA1.
	leaveRec := env.doJSON(http.MethodPost, "/api/parent/children/"+f.studentA1.ID+"/leave-requests", map[string]any{
		"classId":   f.classA1,
		"leaveType": "sick",
		"startDate": time.Now().UTC().Add(24 * time.Hour).Format("2006-01-02"),
		"endDate":   time.Now().UTC().Add(24 * time.Hour).Format("2006-01-02"),
		"reason":    "感冒发烧请假一天",
	}, f.parentA1.Token)
	if leaveRec.Code != http.StatusCreated {
		t.Fatalf("create leave request failed: %d %s", leaveRec.Code, leaveRec.Body.String())
	}
	var leaveOut struct {
		LeaveRequest struct {
			ID string `json:"id"`
		} `json:"leaveRequest"`
	}
	secDecodeJSON(t, leaveRec, &leaveOut)
	f.leaveA1 = leaveOut.LeaveRequest.ID

	// Seed a weekly report for studentA1.
	f.reportA1 = "rep_sec_a1"
	if _, err := env.pool.Exec(ctx,
		`INSERT INTO parent_weekly_reports (id, school_id, student_user_id, parent_user_id, locale, week_start, week_end, title, summary, metrics_snapshot_json)
		 VALUES ($1, $2, $3, $4, 'zh-CN', '2026-03-02', '2026-03-08', '第1周学习周报', '本周表现良好', '{}')`,
		f.reportA1, f.schoolA, f.studentA1.ID, f.parentA1.ID,
	); err != nil {
		t.Fatalf("insert weekly report: %v", err)
	}

	// Create a school question in School A.
	qRec := env.doJSON(http.MethodPost, "/api/teacher/question-bank", map[string]any{
		"subjectCode":  "math",
		"gradeLevel":   7,
		"questionType": "short-answer",
		"difficulty":   "medium",
		"prompt":       "解方程 2x + 3 = 11",
		"answerKey":    "x = 4",
	}, f.teacherA1.Token)
	if qRec.Code != http.StatusCreated {
		t.Fatalf("create school question failed: %d %s", qRec.Code, qRec.Body.String())
	}
	var qOut struct {
		Question struct {
			ID string `json:"id"`
		} `json:"question"`
	}
	secDecodeJSON(t, qRec, &qOut)
	f.questionA1 = qOut.Question.ID

	// Seed a textbook document in School A owned by teacherA1.
	f.docA1 = "doc_sec_a1"
	if _, err := env.pool.Exec(ctx,
		`INSERT INTO textbook_documents (id, school_id, uploader_user_id, class_id, r2_key, filename, mime_type, file_size, source_type, parse_status)
		 VALUES ($1, $2, $3, $4, $5, 'chapter1_math.pdf', 'application/pdf', 2048, 'courseware', 'ready')`,
		f.docA1, f.schoolA, f.teacherA1.ID, f.classA1, "documents/sch_sec_alpha/chapter1_math.pdf",
	); err != nil {
		t.Fatalf("insert textbook_document: %v", err)
	}

	return f
}

func assertStatus403(t *testing.T, label string, rec *httptest.ResponseRecorder) {
	t.Helper()
	if rec.Code != http.StatusForbidden {
		t.Fatalf("[%s] expected 403 Forbidden, got %d body=%s", label, rec.Code, rec.Body.String())
	}
}

func TestSecurityIDORAndAuditRegressionSuite(t *testing.T) {
	f := setupSecurityIDORFixture(t)
	env := f.env

	// =========================================================================
	// Scenario 1: 学生跨人作答与成绩防越权 (Student Cross-Student IDOR)
	// =========================================================================
	t.Run("Scenario1_StudentCrossStudentIDOR", func(t *testing.T) {
		// studentA2 cannot read classA1 assignments or start/submit studentA1's class assignment.
		assertStatus403(t, "studentA2 list classA1 assignments",
			env.doJSON(http.MethodGet, "/api/classes/"+f.classA1+"/assignments", nil, f.studentA2.Token))
		assertStatus403(t, "studentA2 start classA1 assignment",
			env.doJSON(http.MethodPost, "/api/assignments/"+f.asgA1+"/start", map[string]any{}, f.studentA2.Token))
		assertStatus403(t, "studentA2 submit classA1 assignment",
			env.doJSON(http.MethodPost, "/api/assignments/"+f.asgA1+"/submit", map[string]any{"content": "hacked"}, f.studentA2.Token))

		// studentA2 cannot view submissions list, grade, or return studentA1's submission.
		assertStatus403(t, "studentA2 list submissions",
			env.doJSON(http.MethodGet, "/api/assignments/"+f.asgA1+"/submissions", nil, f.studentA2.Token))
		assertStatus403(t, "studentA2 grade studentA1 submission",
			env.doJSON(http.MethodPut, "/api/submissions/"+f.subA1+"/grade", map[string]any{"score": 100}, f.studentA2.Token))
		assertStatus403(t, "studentA2 return studentA1 submission",
			env.doJSON(http.MethodPost, "/api/submissions/"+f.subA1+"/return", map[string]any{"reason": "recheck"}, f.studentA2.Token))

		// studentA2 cannot import mistakes from studentA1's submission (anti-enumeration 404 or 403).
		impMistakeRec := env.doJSON(http.MethodPost, "/api/student/mistakes/import-from-submission", map[string]any{"submissionId": f.subA1}, f.studentA2.Token)
		if impMistakeRec.Code != http.StatusForbidden && impMistakeRec.Code != http.StatusNotFound {
			t.Fatalf("[studentA2 import mistakes from studentA1 submission] expected 403/404, got %d body=%s", impMistakeRec.Code, impMistakeRec.Body.String())
		}
		// studentA2 cannot acknowledge classA1's announcement or view classA1 gradebook.
		assertStatus403(t, "studentA2 acknowledge classA1 announcement",
			env.doJSON(http.MethodPost, "/api/announcements/"+f.annA1+"/acknowledge", nil, f.studentA2.Token))
		assertStatus403(t, "studentA2 view classA1 gradebook",
			env.doJSON(http.MethodGet, "/api/classes/"+f.classA1+"/gradebook", nil, f.studentA2.Token))

		// studentA2 cannot access studentA1's 360 profile or parent link codes.
		assertStatus403(t, "studentA2 read studentA1 profile360",
			env.doJSON(http.MethodGet, "/api/classes/"+f.classA1+"/students/"+f.studentA1.ID+"/profile360", nil, f.studentA2.Token))
		assertStatus403(t, "studentA2 create parent link code for studentA1",
			env.doJSON(http.MethodPost, "/api/parent-links/codes", map[string]any{"studentId": f.studentA1.ID}, f.studentA2.Token))
		assertStatus403(t, "studentA2 list studentA1 parent link codes",
			env.doJSON(http.MethodGet, "/api/parent-links/codes?studentId="+f.studentA1.ID, nil, f.studentA2.Token))
	})

	// =========================================================================
	// Scenario 2: 家长未绑定子女防越权 (Unlinked Parent IDOR)
	// =========================================================================
	t.Run("Scenario2_UnlinkedParentIDOR", func(t *testing.T) {
		sid := f.studentA1.ID
		assertStatus403(t, "unlinked parent child overview",
			env.doJSON(http.MethodGet, "/api/parent/children/"+sid+"/overview", nil, f.parentUnlinked.Token))
		assertStatus403(t, "unlinked parent child hub",
			env.doJSON(http.MethodGet, "/api/parent/children/"+sid+"/hub", nil, f.parentUnlinked.Token))
		assertStatus403(t, "unlinked parent list weekly reports",
			env.doJSON(http.MethodGet, "/api/parent/children/"+sid+"/reports", nil, f.parentUnlinked.Token))
		assertStatus403(t, "unlinked parent get weekly report",
			env.doJSON(http.MethodGet, "/api/parent/children/"+sid+"/reports/"+f.reportA1, nil, f.parentUnlinked.Token))
		assertStatus403(t, "unlinked parent list leave requests",
			env.doJSON(http.MethodGet, "/api/parent/children/"+sid+"/leave-requests", nil, f.parentUnlinked.Token))
		assertStatus403(t, "unlinked parent create leave request",
			env.doJSON(http.MethodPost, "/api/parent/children/"+sid+"/leave-requests", map[string]any{
				"classId":   f.classA1,
				"leaveType": "personal",
				"startDate": time.Now().UTC().Add(48 * time.Hour).Format("2006-01-02"),
				"endDate":   time.Now().UTC().Add(48 * time.Hour).Format("2006-01-02"),
				"reason":    "unauthorized",
			}, f.parentUnlinked.Token))
		assertStatus403(t, "unlinked parent cancel leave request",
			env.doJSON(http.MethodPatch, "/api/parent/children/"+sid+"/leave-requests/"+f.leaveA1+"/cancel", nil, f.parentUnlinked.Token))
		assertStatus403(t, "unlinked parent list message threads",
			env.doJSON(http.MethodGet, "/api/parent/children/"+sid+"/threads", nil, f.parentUnlinked.Token))
		assertStatus403(t, "unlinked parent read thread messages",
			env.doJSON(http.MethodGet, "/api/parent/children/"+sid+"/threads/"+f.teacherA1.ID+"/messages", nil, f.parentUnlinked.Token))
		assertStatus403(t, "unlinked parent send thread message",
			env.doJSON(http.MethodPost, "/api/parent/children/"+sid+"/threads/"+f.teacherA1.ID+"/messages", map[string]any{
				"body": "unauthorized parent message",
			}, f.parentUnlinked.Token))
		assertStatus403(t, "unlinked parent update relationship",
			env.doJSON(http.MethodPatch, "/api/parent/children/"+sid, map[string]any{"relationship": "father"}, f.parentUnlinked.Token))
		assertStatus403(t, "unlinked parent unlink child",
			env.doJSON(http.MethodDelete, "/api/parent/children/"+sid, nil, f.parentUnlinked.Token))
	})

	// =========================================================================
	// Scenario 3: 教师非所授班级与跨校防越权 (Teacher Cross-Class & Cross-School IDOR)
	// =========================================================================
	t.Run("Scenario3_TeacherCrossClassAndCrossSchoolIDOR", func(t *testing.T) {
		attackers := []struct {
			name  string
			actor secTestActor
		}{
			{"sameSchoolOtherClassTeacherA2", f.teacherA2},
			{"crossSchoolTeacherB1", f.teacherB1},
		}

		for _, atk := range attackers {
			t.Run(atk.name, func(t *testing.T) {
				tok := atk.actor.Token
				// Roster & invite code
				assertStatus403(t, "list classA1 students",
					env.doJSON(http.MethodGet, "/api/classes/"+f.classA1+"/students", nil, tok))
				assertStatus403(t, "remove studentA1 from classA1",
					env.doJSON(http.MethodDelete, "/api/classes/"+f.classA1+"/students/"+f.studentA1.ID, nil, tok))
				assertStatus403(t, "batch import into classA1",
					env.doJSON(http.MethodPost, "/api/classes/"+f.classA1+"/students/import", map[string]any{
						"emails": []string{f.studentA2.Email},
					}, tok))
				assertStatus403(t, "rotate classA1 invite code",
					env.doJSON(http.MethodPost, "/api/classes/"+f.classA1+"/invite-code/rotate", nil, tok))
				assertStatus403(t, "update classA1 invite code",
					env.doJSON(http.MethodPatch, "/api/classes/"+f.classA1+"/invite-code", map[string]any{"isActive": false}, tok))

				// Grading & assignments
				assertStatus403(t, "grade studentA1 submission",
					env.doJSON(http.MethodPut, "/api/submissions/"+f.subA1+"/grade", map[string]any{"score": 60, "feedback": "bad"}, tok))
				assertStatus403(t, "return studentA1 submission",
					env.doJSON(http.MethodPost, "/api/submissions/"+f.subA1+"/return", map[string]any{"reason": "bad"}, tok))
				assertStatus403(t, "delete classA1 assignment",
					env.doJSON(http.MethodDelete, "/api/assignments/"+f.asgA1, nil, tok))

				// Attendance & leave approval
				assertStatus403(t, "read classA1 attendance",
					env.doJSON(http.MethodGet, "/api/classes/"+f.classA1+"/attendance?date=2026-03-05", nil, tok))
				assertStatus403(t, "bulk upsert classA1 attendance",
					env.doJSON(http.MethodPost, "/api/classes/"+f.classA1+"/attendance/bulk", map[string]any{
						"date":    "2026-03-05",
						"records": []map[string]any{{"studentUserId": f.studentA1.ID, "status": "absent"}},
					}, tok))
				assertStatus403(t, "list classA1 leave requests",
					env.doJSON(http.MethodGet, "/api/classes/"+f.classA1+"/leave-requests", nil, tok))
				assertStatus403(t, "review classA1 leave request",
					env.doJSON(http.MethodPatch, "/api/classes/"+f.classA1+"/leave-requests/"+f.leaveA1+"/review", map[string]any{
						"status": "approved",
					}, tok))

				// Announcements, gradebook weights, profile360, password reset, question bank, document
				assertStatus403(t, "delete classA1 announcement",
					env.doJSON(http.MethodDelete, "/api/announcements/"+f.annA1, nil, tok))
				assertStatus403(t, "read classA1 gradebook weights",
					env.doJSON(http.MethodGet, "/api/classes/"+f.classA1+"/gradebook/weights", nil, tok))
				assertStatus403(t, "update classA1 gradebook weights",
					env.doJSON(http.MethodPut, "/api/classes/"+f.classA1+"/gradebook/weights", map[string]any{
						"weights": map[string]float64{"homework": 100},
					}, tok))
				assertStatus403(t, "read studentA1 profile360",
					env.doJSON(http.MethodGet, "/api/classes/"+f.classA1+"/students/"+f.studentA1.ID+"/profile360", nil, tok))
				assertStatus403(t, "issue reset token for studentA1",
					env.doJSON(http.MethodPost, "/api/auth/admin/students/"+f.studentA1.ID+"/reset-token", nil, tok))
				assertStatus403(t, "delete teacherA1 question bank item",
					env.doJSON(http.MethodDelete, "/api/teacher/question-bank/"+f.questionA1, nil, tok))
				assertStatus403(t, "delete teacherA1 document",
					env.doJSON(http.MethodDelete, "/api/documents/"+f.docA1, nil, tok))
			})
		}
	})

	// =========================================================================
	// Scenario 4: 敏感管理、跨校租户隔离与高危写操作审计落库校验
	// =========================================================================
	t.Run("Scenario4_AdminIsolationAndAuditLogPersistence", func(t *testing.T) {
		// 4.1 Non-admin roles cannot access GET /api/admin/audit-logs.
		assertStatus403(t, "studentA1 access audit-logs",
			env.doJSON(http.MethodGet, "/api/admin/audit-logs", nil, f.studentA1.Token))
		assertStatus403(t, "parentA1 access audit-logs",
			env.doJSON(http.MethodGet, "/api/admin/audit-logs", nil, f.parentA1.Token))
		assertStatus403(t, "teacherA1 access audit-logs",
			env.doJSON(http.MethodGet, "/api/admin/audit-logs", nil, f.teacherA1.Token))

		// 4.2 School A admin cannot read or mutate School B's classes, students, grades, or announcements.
		assertStatus403(t, "adminA list schoolB class students",
			env.doJSON(http.MethodGet, "/api/classes/"+f.classB1+"/students", nil, f.adminA.Token))
		assertStatus403(t, "adminA issue reset token for schoolB student",
			env.doJSON(http.MethodPost, "/api/auth/admin/students/"+f.studentB1.ID+"/reset-token", nil, f.adminA.Token))
		assertStatus403(t, "adminA grade schoolB submission",
			env.doJSON(http.MethodPut, "/api/submissions/"+f.subB1+"/grade", map[string]any{"score": 50}, f.adminA.Token))
		assertStatus403(t, "adminA delete schoolB announcement",
			env.doJSON(http.MethodDelete, "/api/announcements/"+f.annB1, nil, f.adminA.Token))

		// 4.3 Perform high-risk write operations in School A (and one in School B) and verify audit persistence.
		auditHeaders := func(reqID string) map[string]string {
			return map[string]string{
				"X-Request-ID": reqID,
				"User-Agent":   "SecAuditVerify/2.0",
			}
		}

		// (a) Teacher grading twice to verify before/after score & feedback snapshots.
		gradeRec1 := doJSONWithHeaders(env, http.MethodPut, "/api/submissions/"+f.subA1+"/grade", map[string]any{
			"score":    82,
			"feedback": "初次批改：步骤完整",
		}, f.teacherA1.Token, auditHeaders("req-grade-1"))
		if gradeRec1.Code != http.StatusOK {
			t.Fatalf("first grade failed: %d %s", gradeRec1.Code, gradeRec1.Body.String())
		}
		gradeRec2 := doJSONWithHeaders(env, http.MethodPut, "/api/submissions/"+f.subA1+"/grade", map[string]any{
			"score":    95,
			"feedback": "复核提分：附加题正确",
		}, f.teacherA1.Token, auditHeaders("req-grade-2"))
		if gradeRec2.Code != http.StatusOK {
			t.Fatalf("second grade failed: %d %s", gradeRec2.Code, gradeRec2.Body.String())
		}

		// Also grade in School B to verify cross-school audit isolation.
		gradeBRec := doJSONWithHeaders(env, http.MethodPut, "/api/submissions/"+f.subB1+"/grade", map[string]any{
			"score":    88,
			"feedback": "乙校批改",
		}, f.teacherB1.Token, auditHeaders("req-grade-b1"))
		if gradeBRec.Code != http.StatusOK {
			t.Fatalf("schoolB grade failed: %d %s", gradeBRec.Code, gradeBRec.Body.String())
		}

		// (b) Delegated student password reset token + ResetPassword + ChangePassword + ForgotPassword.
		issueRec := doJSONWithHeaders(env, http.MethodPost, "/api/auth/admin/students/"+f.studentA1.ID+"/reset-token", nil, f.teacherA1.Token, auditHeaders("req-issue-rst"))
		if issueRec.Code != http.StatusCreated && issueRec.Code != http.StatusOK {
			t.Fatalf("issue student reset token failed: %d %s", issueRec.Code, issueRec.Body.String())
		}
		var issuedOut struct {
			Token string `json:"token"`
		}
		secDecodeJSON(t, issueRec, &issuedOut)
		if issuedOut.Token == "" {
			t.Fatalf("expected non-empty issued reset token")
		}

		newPass1 := "ResetPassA1#2026"
		resetRec := doJSONWithHeaders(env, http.MethodPost, "/api/auth/reset-password", map[string]any{
			"token":       issuedOut.Token,
			"newPassword": newPass1,
		}, "", auditHeaders("req-reset-pwd"))
		if resetRec.Code != http.StatusOK {
			t.Fatalf("reset password failed: %d %s", resetRec.Code, resetRec.Body.String())
		}

		// Re-login with newPass1 and call ChangePassword.
		f.studentA1.Token = secLogin(env, f.studentA1.Email, newPass1)
		newPass2 := "ChangedPassA1#2026"
		changeRec := doJSONWithHeaders(env, http.MethodPost, "/api/auth/change-password", map[string]any{
			"currentPassword": newPass1,
			"newPassword":     newPass2,
		}, f.studentA1.Token, auditHeaders("req-change-pwd"))
		if changeRec.Code != http.StatusOK {
			t.Fatalf("change password failed: %d %s", changeRec.Code, changeRec.Body.String())
		}

		// Trigger ForgotPassword for studentA1.
		forgotRec := doJSONWithHeaders(env, http.MethodPost, "/api/auth/forgot-password", map[string]any{
			"email": f.studentA1.Email,
		}, "", auditHeaders("req-forgot-pwd"))
		if forgotRec.Code != http.StatusOK {
			t.Fatalf("forgot password failed: %d %s", forgotRec.Code, forgotRec.Body.String())
		}

		// (c) Parent-child relationship update & unlink (bind already executed in fixture setup).
		updRelRec := doJSONWithHeaders(env, http.MethodPatch, "/api/parent/children/"+f.studentA1.ID, map[string]any{
			"relationship": "guardian",
		}, f.parentA1.Token, auditHeaders("req-upd-rel"))
		if updRelRec.Code != http.StatusOK {
			t.Fatalf("update parent relationship failed: %d %s", updRelRec.Code, updRelRec.Body.String())
		}
		unlinkRec := doJSONWithHeaders(env, http.MethodDelete, "/api/parent/children/"+f.studentA1.ID, nil, f.parentA1.Token, auditHeaders("req-unlink"))
		if unlinkRec.Code != http.StatusOK {
			t.Fatalf("unlink parent child failed: %d %s", unlinkRec.Code, unlinkRec.Body.String())
		}

		// (d) Class invite update, rotate, batch import, student removal.
		updInvRec := doJSONWithHeaders(env, http.MethodPatch, "/api/classes/"+f.classA1+"/invite-code", map[string]any{
			"maxUses": 30,
		}, f.teacherA1.Token, auditHeaders("req-upd-inv"))
		if updInvRec.Code != http.StatusOK {
			t.Fatalf("update invite code failed: %d %s", updInvRec.Code, updInvRec.Body.String())
		}
		rotInvRec := doJSONWithHeaders(env, http.MethodPost, "/api/classes/"+f.classA1+"/invite-code/rotate", nil, f.teacherA1.Token, auditHeaders("req-rot-inv"))
		if rotInvRec.Code != http.StatusOK {
			t.Fatalf("rotate invite code failed: %d %s", rotInvRec.Code, rotInvRec.Body.String())
		}
		impRec := doJSONWithHeaders(env, http.MethodPost, "/api/classes/"+f.classA1+"/students/import", map[string]any{
			"emails": []string{f.studentA2.Email},
		}, f.teacherA1.Token, auditHeaders("req-batch-imp"))
		if impRec.Code != http.StatusOK {
			t.Fatalf("batch import students failed: %d %s", impRec.Code, impRec.Body.String())
		}
		remRec := doJSONWithHeaders(env, http.MethodDelete, "/api/classes/"+f.classA1+"/students/"+f.studentA2.ID, nil, f.teacherA1.Token, auditHeaders("req-rem-stu"))
		if remRec.Code != http.StatusOK {
			t.Fatalf("remove student failed: %d %s", remRec.Code, remRec.Body.String())
		}

		// (e) Destructive deletions: announcement, question bank, document, assignment.
		delAnnRec := doJSONWithHeaders(env, http.MethodDelete, "/api/announcements/"+f.annA1, nil, f.teacherA1.Token, auditHeaders("req-del-ann"))
		if delAnnRec.Code != http.StatusOK {
			t.Fatalf("delete announcement failed: %d %s", delAnnRec.Code, delAnnRec.Body.String())
		}
		delQRec := doJSONWithHeaders(env, http.MethodDelete, "/api/teacher/question-bank/"+f.questionA1, nil, f.teacherA1.Token, auditHeaders("req-del-q"))
		if delQRec.Code != http.StatusOK {
			t.Fatalf("delete question bank failed: %d %s", delQRec.Code, delQRec.Body.String())
		}
		delDocRec := doJSONWithHeaders(env, http.MethodDelete, "/api/documents/"+f.docA1, nil, f.teacherA1.Token, auditHeaders("req-del-doc"))
		if delDocRec.Code != http.StatusOK {
			t.Fatalf("delete document failed: %d %s", delDocRec.Code, delDocRec.Body.String())
		}
		delAsgRec := doJSONWithHeaders(env, http.MethodDelete, "/api/assignments/"+f.asgA1, nil, f.teacherA1.Token, auditHeaders("req-del-asg"))
		if delAsgRec.Code != http.StatusOK {
			t.Fatalf("delete assignment failed: %d %s", delAsgRec.Code, delAsgRec.Body.String())
		}

		// (f) School AI settings upsert (create + update) & delete.
		schoolAISecret := "sk-audit-school-a-secret-987654321"
		aiSetRec1 := doJSONWithHeaders(env, http.MethodPut, "/api/school/ai-settings", map[string]any{
			"provider":  "openai",
			"baseUrl":   "",
			"model":     "gpt-4o-mini",
			"apiKey":    schoolAISecret,
			"isEnabled": true,
		}, f.adminA.Token, auditHeaders("req-school-ai-upsert-1"))
		if aiSetRec1.Code != http.StatusOK {
			t.Fatalf("school AI settings upsert #1 failed: %d %s", aiSetRec1.Code, aiSetRec1.Body.String())
		}
		aiSetRec2 := doJSONWithHeaders(env, http.MethodPut, "/api/school/ai-settings", map[string]any{
			"provider":  "openai",
			"baseUrl":   "",
			"model":     "gpt-4.1-mini",
			"isEnabled": true,
		}, f.adminA.Token, auditHeaders("req-school-ai-upsert-2"))
		if aiSetRec2.Code != http.StatusOK {
			t.Fatalf("school AI settings upsert #2 failed: %d %s", aiSetRec2.Code, aiSetRec2.Body.String())
		}
		aiDelRec := doJSONWithHeaders(env, http.MethodDelete, "/api/school/ai-settings", nil, f.adminA.Token, auditHeaders("req-school-ai-delete"))
		if aiDelRec.Code != http.StatusOK {
			t.Fatalf("school AI settings delete failed: %d %s", aiDelRec.Code, aiDelRec.Body.String())
		}

		// (g) AI role quota policy upsert (create + update) & delete.
		quotaRec1 := doJSONWithHeaders(env, http.MethodPut, "/api/admin/ai/quotas", map[string]any{
			"role":            "student",
			"dailyTokenLimit": 50000,
			"rpmLimit":        20,
			"maxConcurrent":   3,
			"enabled":         true,
		}, f.adminA.Token, auditHeaders("req-ai-quota-upsert-1"))
		if quotaRec1.Code != http.StatusOK {
			t.Fatalf("AI quota upsert #1 failed: %d %s", quotaRec1.Code, quotaRec1.Body.String())
		}
		quotaRec2 := doJSONWithHeaders(env, http.MethodPut, "/api/admin/ai/quotas", map[string]any{
			"role":            "student",
			"dailyTokenLimit": 80000,
			"rpmLimit":        35,
			"maxConcurrent":   5,
			"enabled":         true,
		}, f.adminA.Token, auditHeaders("req-ai-quota-upsert-2"))
		if quotaRec2.Code != http.StatusOK {
			t.Fatalf("AI quota upsert #2 failed: %d %s", quotaRec2.Code, quotaRec2.Body.String())
		}
		quotaDelRec := doJSONWithHeaders(env, http.MethodDelete, "/api/admin/ai/quotas/student", nil, f.adminA.Token, auditHeaders("req-ai-quota-delete"))
		if quotaDelRec.Code != http.StatusOK {
			t.Fatalf("AI quota delete failed: %d %s", quotaDelRec.Code, quotaDelRec.Body.String())
		}

		// (h) Single-student parent link code & class batch parent link codes.
		singleLinkRec := doJSONWithHeaders(env, http.MethodPost, "/api/parent-links/codes", map[string]any{
			"studentId": f.studentA1.ID,
			"maxUses":   2,
		}, f.teacherA1.Token, auditHeaders("req-parent-link-code"))
		if singleLinkRec.Code != http.StatusCreated {
			t.Fatalf("create parent link code failed: %d %s", singleLinkRec.Code, singleLinkRec.Body.String())
		}
		var singleLinkOut struct {
			LinkCode struct {
				ID   string `json:"id"`
				Code string `json:"code"`
			} `json:"linkCode"`
		}
		secDecodeJSON(t, singleLinkRec, &singleLinkOut)
		if singleLinkOut.LinkCode.Code == "" {
			t.Fatalf("expected non-empty single parent link code")
		}

		batchLinkRec := doJSONWithHeaders(env, http.MethodPost, "/api/classes/"+f.classA1+"/parent-links/batch", map[string]any{
			"maxUses": 2,
		}, f.teacherA1.Token, auditHeaders("req-parent-link-batch"))
		if batchLinkRec.Code != http.StatusOK && batchLinkRec.Code != http.StatusCreated {
			t.Fatalf("batch generate class parent links failed: %d %s", batchLinkRec.Code, batchLinkRec.Body.String())
		}
		var batchLinkOut struct {
			Items []struct {
				Code string `json:"code"`
			} `json:"items"`
		}
		secDecodeJSON(t, batchLinkRec, &batchLinkOut)

		// (i) Multi-account switch (active session + fallback without active session) & revoke-all sessions.
		jar := map[string]*http.Cookie{}
		doWithJar := func(method, path string, body any, headers map[string]string, cookies []*http.Cookie) *httptest.ResponseRecorder {
			var reader io.Reader
			if body != nil {
				raw, err := json.Marshal(body)
				if err != nil {
					t.Fatalf("marshal body: %v", err)
				}
				reader = bytes.NewReader(raw)
			}
			req := httptest.NewRequest(method, path, reader)
			req.RemoteAddr = "198.51.100.25:43210"
			if body != nil {
				req.Header.Set("Content-Type", "application/json")
			}
			for k, v := range headers {
				req.Header.Set(k, v)
			}
			for _, ck := range cookies {
				req.AddCookie(ck)
			}
			rec := httptest.NewRecorder()
			env.engine.ServeHTTP(rec, req)
			return rec
		}
		jarCookies := func() []*http.Cookie {
			out := make([]*http.Cookie, 0, len(jar))
			for _, ck := range jar {
				out = append(out, ck)
			}
			return out
		}
		updateJar := func(rec *httptest.ResponseRecorder) {
			for _, ck := range rec.Result().Cookies() {
				if ck.MaxAge < 0 || (ck.MaxAge == 0 && ck.Value == "") {
					delete(jar, ck.Name)
				} else {
					jar[ck.Name] = ck
				}
			}
		}

		loginJar1 := doWithJar(http.MethodPost, "/api/auth/login", map[string]any{
			"email":    f.teacherA1.Email,
			"password": f.teacherA1.Password,
		}, nil, jarCookies())
		if loginJar1.Code != http.StatusOK {
			t.Fatalf("jar login teacherA1 failed: %d %s", loginJar1.Code, loginJar1.Body.String())
		}
		updateJar(loginJar1)
		var loginTok1 struct {
			Token string `json:"token"`
		}
		secDecodeJSON(t, loginJar1, &loginTok1)

		loginJar2 := doWithJar(http.MethodPost, "/api/auth/login", map[string]any{
			"email":    f.teacherA2.Email,
			"password": f.teacherA2.Password,
		}, nil, jarCookies())
		if loginJar2.Code != http.StatusOK {
			t.Fatalf("jar login teacherA2 failed: %d %s", loginJar2.Code, loginJar2.Body.String())
		}
		updateJar(loginJar2)
		var loginTok2 struct {
			Token string `json:"token"`
		}
		secDecodeJSON(t, loginJar2, &loginTok2)

		var vaultCookieVal string
		if vc := jar[auth.DefaultAccountVaultCookieName]; vc != nil {
			vaultCookieVal = vc.Value
		}

		switchRec1 := doWithJar(http.MethodPost, "/api/auth/accounts/switch", map[string]any{
			"userId": f.teacherA1.ID,
		}, auditHeaders("req-switch-acct-1"), jarCookies())
		if switchRec1.Code != http.StatusOK {
			t.Fatalf("switch account #1 failed: %d %s", switchRec1.Code, switchRec1.Body.String())
		}
		updateJar(switchRec1)

		// Fallback switch: send only account vault cookie (simulating missing/expired active session).
		var vaultOnly []*http.Cookie
		if vc := jar[auth.DefaultAccountVaultCookieName]; vc != nil {
			vaultOnly = append(vaultOnly, vc)
		}
		switchRecFallback := doWithJar(http.MethodPost, "/api/auth/accounts/switch", map[string]any{
			"userId": f.teacherA2.ID,
		}, auditHeaders("req-switch-acct-fallback"), vaultOnly)
		if switchRecFallback.Code != http.StatusOK {
			t.Fatalf("switch account fallback failed: %d %s", switchRecFallback.Code, switchRecFallback.Body.String())
		}

		revokeAllRec := doJSONWithHeaders(env, http.MethodPost, "/api/auth/sessions/revoke-all", map[string]any{
			"keepCurrent": true,
		}, f.teacherA2.Token, auditHeaders("req-revoke-all"))
		if revokeAllRec.Code != http.StatusOK {
			t.Fatalf("revoke all sessions failed: %d %s", revokeAllRec.Code, revokeAllRec.Body.String())
		}

		// (j) Class gradebook weights update twice to verify before/after snapshots.
		gbWeightsRec1 := doJSONWithHeaders(env, http.MethodPut, "/api/classes/"+f.classA1+"/gradebook/weights", map[string]any{
			"weights": map[string]float64{
				"homework": 40,
				"quiz":     30,
				"final":    30,
			},
			"missingCategoryPolicy": "normalize",
		}, f.teacherA1.Token, auditHeaders("req-gb-weights-1"))
		if gbWeightsRec1.Code != http.StatusOK {
			t.Fatalf("gradebook weights update #1 failed: %d %s", gbWeightsRec1.Code, gbWeightsRec1.Body.String())
		}
		gbWeightsRec2 := doJSONWithHeaders(env, http.MethodPut, "/api/classes/"+f.classA1+"/gradebook/weights", map[string]any{
			"weights": map[string]float64{
				"homework": 30,
				"quiz":     20,
				"final":    50,
			},
			"missingCategoryPolicy": "zero",
		}, f.teacherA1.Token, auditHeaders("req-gb-weights-2"))
		if gbWeightsRec2.Code != http.StatusOK {
			t.Fatalf("gradebook weights update #2 failed: %d %s", gbWeightsRec2.Code, gbWeightsRec2.Body.String())
		}

		// 4.4 Query GET /api/admin/audit-logs as adminA and verify every expected action & sanitized snapshot.
		type auditLogItem struct {
			ID             string         `json:"id"`
			SchoolID       string         `json:"schoolId"`
			ActorID        string         `json:"actorId"`
			ActorRole      string         `json:"actorRole"`
			Action         string         `json:"action"`
			ResourceType   string         `json:"resourceType"`
			ResourceID     string         `json:"resourceId"`
			BeforeSnapshot map[string]any `json:"beforeSnapshot"`
			AfterSnapshot  map[string]any `json:"afterSnapshot"`
			IPAddress      string         `json:"ipAddress"`
			UserAgent      string         `json:"userAgent"`
			RequestID      string         `json:"requestId"`
			CreatedAt      string         `json:"createdAt"`
		}
		type auditListResp struct {
			Logs   []auditLogItem `json:"logs"`
			Total  int64          `json:"total"`
			Limit  int            `json:"limit"`
			Offset int            `json:"offset"`
		}

		queryAudit := func(admin secTestActor, query string) auditListResp {
			rec := env.doJSON(http.MethodGet, "/api/admin/audit-logs"+query, nil, admin.Token)
			if rec.Code != http.StatusOK {
				t.Fatalf("GET /api/admin/audit-logs%s failed: %d %s", query, rec.Code, rec.Body.String())
			}
			var out auditListResp
			secDecodeJSON(t, rec, &out)
			return out
		}

		allA := queryAudit(f.adminA, "?limit=100")
		if len(allA.Logs) == 0 {
			t.Fatalf("expected non-empty audit logs for School A")
		}

		actionsSeen := make(map[string][]auditLogItem)
		rawSecrets := []string{
			issuedOut.Token,
			newPass1,
			newPass2,
			f.studentA1.Password,
			schoolAISecret,
			singleLinkOut.LinkCode.Code,
			loginTok1.Token,
			loginTok2.Token,
			vaultCookieVal,
			f.teacherA2.Token,
		}
		for _, item := range batchLinkOut.Items {
			if item.Code != "" {
				rawSecrets = append(rawSecrets, item.Code)
			}
		}
		for _, item := range allA.Logs {
			if item.SchoolID != f.schoolA {
				t.Fatalf("tenant leak: adminA received log for school %q (id=%s)", item.SchoolID, item.ID)
			}
			actionsSeen[item.Action] = append(actionsSeen[item.Action], item)

			// Verify zero secret leakage in snapshots.
			blob, _ := json.Marshal(map[string]any{
				"before": item.BeforeSnapshot,
				"after":  item.AfterSnapshot,
			})
			blobStr := string(blob)
			for _, sec := range rawSecrets {
				if sec != "" && strings.Contains(blobStr, sec) {
					t.Fatalf("secret leaked into audit log %s (%s): %s", item.ID, item.Action, blobStr)
				}
			}
		}

		requiredActions := []string{
			"assignment.grade_submission",
			"auth.issue_student_password_reset_token",
			"auth.password_reset",
			"auth.password_change",
			"auth.forgot_password",
			"auth.revoke_all_sessions",
			"auth.switch_account",
			"parent_link.create_code",
			"parent_link.batch_generate",
			"parent_link.bind",
			"parent_link.update_relationship",
			"parent_link.unlink",
			"class_roster.invite_updated",
			"class_roster.invite_rotated",
			"class_roster.batch_imported",
			"class_roster.student_removed",
			"announcement.delete",
			"question_bank.delete",
			"document.delete",
			"assignment.delete",
			"school.ai_settings.update",
			"school.ai_settings.delete",
			"ai_quota.upsert",
			"ai_quota.delete",
			"gradebook_weights.update",
		}
		for _, act := range requiredActions {
			if len(actionsSeen[act]) == 0 {
				t.Fatalf("missing expected security audit log action %q", act)
			}
		}

		findByRequestID := func(action, reqID string) auditLogItem {
			for _, item := range actionsSeen[action] {
				if item.RequestID == reqID {
					if item.IPAddress == "" || item.UserAgent != "SecAuditVerify/2.0" {
						t.Fatalf("expected IP & UserAgent for %s (%s), got ip=%q ua=%q", action, reqID, item.IPAddress, item.UserAgent)
					}
					return item
				}
			}
			t.Fatalf("did not find audit record action=%q request_id=%q", action, reqID)
			return auditLogItem{}
		}

		// Verify school AI settings update & delete snapshots + metadata.
		aiUpd2 := findByRequestID("school.ai_settings.update", "req-school-ai-upsert-2")
		if aiUpd2.BeforeSnapshot["model"] != "gpt-4o-mini" || aiUpd2.AfterSnapshot["model"] != "gpt-4.1-mini" || aiUpd2.AfterSnapshot["key_configured"] != true {
			t.Fatalf("unexpected school.ai_settings.update snapshot: before=%v after=%v", aiUpd2.BeforeSnapshot, aiUpd2.AfterSnapshot)
		}
		aiDel := findByRequestID("school.ai_settings.delete", "req-school-ai-delete")
		if aiDel.BeforeSnapshot["model"] != "gpt-4.1-mini" || aiDel.AfterSnapshot["deleted"] != true {
			t.Fatalf("unexpected school.ai_settings.delete snapshot: before=%v after=%v", aiDel.BeforeSnapshot, aiDel.AfterSnapshot)
		}

		// Verify AI quota upsert & delete snapshots (dailyLimit survives SanitizeAuditSnapshot).
		quotaUpd2 := findByRequestID("ai_quota.upsert", "req-ai-quota-upsert-2")
		if quotaUpd2.ResourceType != "ai_quota_policy" || quotaUpd2.ResourceID != f.schoolA+":student" {
			t.Fatalf("unexpected ai_quota.upsert resource: type=%q id=%q", quotaUpd2.ResourceType, quotaUpd2.ResourceID)
		}
		if fmt.Sprint(quotaUpd2.BeforeSnapshot["dailyLimit"]) != "50000" || fmt.Sprint(quotaUpd2.AfterSnapshot["dailyLimit"]) != "80000" {
			t.Fatalf("expected ai_quota dailyLimit before=50000 after=80000, got before=%v after=%v", quotaUpd2.BeforeSnapshot, quotaUpd2.AfterSnapshot)
		}
		quotaDel := findByRequestID("ai_quota.delete", "req-ai-quota-delete")
		if fmt.Sprint(quotaDel.BeforeSnapshot["dailyLimit"]) != "80000" || quotaDel.AfterSnapshot["deleted"] != true {
			t.Fatalf("unexpected ai_quota.delete snapshot: before=%v after=%v", quotaDel.BeforeSnapshot, quotaDel.AfterSnapshot)
		}

		// Verify single & batch parent link generation snapshots.
		singleLinkLog := findByRequestID("parent_link.create_code", "req-parent-link-code")
		if singleLinkLog.ResourceID != singleLinkOut.LinkCode.ID || singleLinkLog.AfterSnapshot["studentUserId"] != f.studentA1.ID || fmt.Sprint(singleLinkLog.AfterSnapshot["maxUses"]) != "2" {
			t.Fatalf("unexpected parent_link.create_code log: %+v", singleLinkLog)
		}
		batchLinkLog := findByRequestID("parent_link.batch_generate", "req-parent-link-batch")
		if batchLinkLog.ResourceID != f.classA1 || fmt.Sprint(batchLinkLog.AfterSnapshot["totalCount"]) != "1" || fmt.Sprint(batchLinkLog.AfterSnapshot["reusedCount"]) != "1" {
			t.Fatalf("unexpected parent_link.batch_generate log: %+v", batchLinkLog)
		}

		// Verify multi-account switch (active + fallback) and revoke-all sessions.
		switchLog1 := findByRequestID("auth.switch_account", "req-switch-acct-1")
		if switchLog1.ActorID != f.teacherA2.ID || switchLog1.ResourceID != f.teacherA1.ID || switchLog1.AfterSnapshot["fromUserId"] != f.teacherA2.ID || switchLog1.AfterSnapshot["toUserId"] != f.teacherA1.ID {
			t.Fatalf("unexpected auth.switch_account log #1: %+v", switchLog1)
		}
		switchLogFallback := findByRequestID("auth.switch_account", "req-switch-acct-fallback")
		if switchLogFallback.ActorID != f.teacherA2.ID || switchLogFallback.ResourceID != f.teacherA2.ID || switchLogFallback.AfterSnapshot["fromUserId"] != "" || switchLogFallback.AfterSnapshot["toUserId"] != f.teacherA2.ID {
			t.Fatalf("unexpected auth.switch_account fallback log: %+v", switchLogFallback)
		}
		revokeAllLog := findByRequestID("auth.revoke_all_sessions", "req-revoke-all")
		if revokeAllLog.ActorID != f.teacherA2.ID || revokeAllLog.AfterSnapshot["keepCurrent"] != true || fmt.Sprint(revokeAllLog.AfterSnapshot["revokedAt"]) == "" {
			t.Fatalf("unexpected auth.revoke_all_sessions log: %+v", revokeAllLog)
		}

		// Verify class gradebook weights before/after snapshots.
		gbLog2 := findByRequestID("gradebook_weights.update", "req-gb-weights-2")
		if gbLog2.ResourceType != "class_gradebook_weights" || gbLog2.ResourceID != f.classA1 {
			t.Fatalf("unexpected gradebook_weights.update resource: type=%q id=%q", gbLog2.ResourceType, gbLog2.ResourceID)
		}
		if gbLog2.BeforeSnapshot["missingCategoryPolicy"] != "normalize" || gbLog2.AfterSnapshot["missingCategoryPolicy"] != "zero" {
			t.Fatalf("unexpected gradebook_weights.update snapshot: before=%v after=%v", gbLog2.BeforeSnapshot, gbLog2.AfterSnapshot)
		}

		// Verify grade_submission re-grade captured exact before=82 -> after=95 + IP/UA/RequestID.
		var foundRegrade bool
		for _, item := range actionsSeen["assignment.grade_submission"] {
			if item.RequestID == "req-grade-2" {
				foundRegrade = true
				if fmt.Sprint(item.BeforeSnapshot["score"]) != "82" || fmt.Sprint(item.AfterSnapshot["score"]) != "95" {
					t.Fatalf("expected grade before=82 after=95, got before=%v after=%v", item.BeforeSnapshot["score"], item.AfterSnapshot["score"])
				}
				if item.IPAddress == "" || item.UserAgent != "SecAuditVerify/2.0" {
					t.Fatalf("expected IP & UserAgent recorded, got ip=%q ua=%q", item.IPAddress, item.UserAgent)
				}
			}
		}
		if !foundRegrade {
			t.Fatalf("did not find re-grade audit record with request_id=req-grade-2")
		}

		// Verify parent_link.update_relationship captured before=mother -> after=guardian.
		updRelLog := actionsSeen["parent_link.update_relationship"][0]
		if updRelLog.BeforeSnapshot["relationship"] != "mother" || updRelLog.AfterSnapshot["relationship"] != "guardian" {
			t.Fatalf("unexpected relationship snapshot: before=%v after=%v", updRelLog.BeforeSnapshot, updRelLog.AfterSnapshot)
		}

		// Verify destructive deletion snapshots preserved identifying metadata.
		if actionsSeen["announcement.delete"][0].BeforeSnapshot["titleZh"] != "甲班期中通知" {
			t.Fatalf("unexpected announcement.delete beforeSnapshot: %v", actionsSeen["announcement.delete"][0].BeforeSnapshot)
		}
		if actionsSeen["document.delete"][0].BeforeSnapshot["filename"] != "chapter1_math.pdf" {
			t.Fatalf("unexpected document.delete beforeSnapshot: %v", actionsSeen["document.delete"][0].BeforeSnapshot)
		}
		if actionsSeen["assignment.delete"][0].BeforeSnapshot["titleZh"] != "一元一次方程作业" {
			t.Fatalf("unexpected assignment.delete beforeSnapshot: %v", actionsSeen["assignment.delete"][0].BeforeSnapshot)
		}

		// 4.5 Verify query filters (action, actor_id, resource_type, resource_id, time range, pagination).
		now := time.Now().UTC()
		filtered := queryAudit(f.adminA, fmt.Sprintf(
			"?action=assignment.grade_submission&actor_id=%s&resource_type=submission&resource_id=%s&from=%s&to=%s&limit=1&offset=0",
			url.QueryEscape(f.teacherA1.ID),
			url.QueryEscape(f.subA1),
			url.QueryEscape(now.Add(-10*time.Minute).Format(time.RFC3339)),
			url.QueryEscape(now.Add(10*time.Minute).Format(time.RFC3339)),
		))
		if filtered.Total != 2 || len(filtered.Logs) != 1 {
			t.Fatalf("expected total=2 len=1 for paginated grade filter, got total=%d len=%d", filtered.Total, len(filtered.Logs))
		}

		// 4.6 Verify School B admin only sees School B logs (strict cross-school isolation).
		allB := queryAudit(f.adminB, "?limit=100")
		if len(allB.Logs) != 1 {
			t.Fatalf("expected exactly 1 audit log for School B, got %d", len(allB.Logs))
		}
		if allB.Logs[0].SchoolID != f.schoolB || allB.Logs[0].ResourceID != f.subB1 {
			t.Fatalf("unexpected School B audit log: %+v", allB.Logs[0])
		}
	})
}
