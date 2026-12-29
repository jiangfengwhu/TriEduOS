package agent

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

func TestAssertTeacherClassAction_DefensiveAndRoleMatrix(t *testing.T) {
	t.Parallel()
	ctx := context.Background()

	t.Run("nil execCtx returns 401 UNAUTHORIZED", func(t *testing.T) {
		err := AssertTeacherClassAction(ctx, nil, "cls_1", repository.ClassActionAttendance)
		status, code, _ := ExtractErrorInfo(err)
		if status != http.StatusUnauthorized || code != "UNAUTHORIZED" {
			t.Fatalf("expected 401 UNAUTHORIZED, got status=%d code=%s err=%v", status, code, err)
		}
	})

	t.Run("non-teacher non-admin role returns 403 FORBIDDEN", func(t *testing.T) {
		for _, role := range []string{"student", "parent"} {
			err := AssertTeacherClassAction(ctx, &ToolExecutionContext{
				User: &auth.AuthUser{ID: "u_1", SchoolID: "sch_1", Role: role},
			}, "cls_1", repository.ClassActionBehavior)
			status, code, _ := ExtractErrorInfo(err)
			if status != http.StatusForbidden || code != "FORBIDDEN" {
				t.Fatalf("role %s: expected 403 FORBIDDEN, got status=%d code=%s err=%v", role, status, code, err)
			}
		}
	})

	t.Run("nil DB pool fails closed with 503 DB_UNAVAILABLE", func(t *testing.T) {
		err := AssertTeacherClassAction(ctx, &ToolExecutionContext{
			User:     &auth.AuthUser{ID: "t_1", SchoolID: "sch_1", Role: "teacher"},
			Services: &ServiceBundle{Pool: nil},
		}, "cls_1", repository.ClassActionAttendance)
		status, code, _ := ExtractErrorInfo(err)
		if status != http.StatusServiceUnavailable || code != "DB_UNAVAILABLE" {
			t.Fatalf("expected 503 DB_UNAVAILABLE, got status=%d code=%s err=%v", status, code, err)
		}
	})

	t.Run("role action matrix aligns with domain CanClassRolePerform", func(t *testing.T) {
		cases := []struct {
			role    string
			action  repository.ClassAction
			allowed bool
		}{
			{repository.ClassRoleAdmin, repository.ClassActionAttendance, true},
			{repository.ClassRoleAdmin, repository.ClassActionBehavior, true},
			{repository.ClassRoleHomeroom, repository.ClassActionAttendance, true},
			{repository.ClassRoleHomeroom, repository.ClassActionBehavior, true},
			{repository.ClassRoleSubjectTeacher, repository.ClassActionAttendance, true},
			{repository.ClassRoleSubjectTeacher, repository.ClassActionBehavior, true},
			{repository.ClassRoleAssistant, repository.ClassActionAttendance, true},
			{repository.ClassRoleAssistant, repository.ClassActionBehavior, true},
			// 当日代课教师允许考勤与课堂行为记分，禁止高敏管理、家校群发与课表写入
			{repository.ClassRoleSubstitute, repository.ClassActionAttendance, true},
			{repository.ClassRoleSubstitute, repository.ClassActionBehavior, true},
			{repository.ClassRoleSubstitute, repository.ClassActionCommunicate, false},
			{repository.ClassRoleSubstitute, repository.ClassActionAnnouncementManage, false},
			{repository.ClassRoleSubstitute, repository.ClassActionTimetableWrite, false},
			{repository.ClassRoleSubstitute, repository.ClassActionLifecycleManage, false},
			// fail-closed: 空角色、未知角色与未知动作一律拒绝
			{"", repository.ClassActionAttendance, false},
			{"unknown_role", repository.ClassActionBehavior, false},
			{repository.ClassRoleAdmin, repository.ClassAction("unknown_action"), false},
		}

		for _, tc := range cases {
			err := assertTeacherClassRoleForAction(tc.role, "cls_1", tc.action)
			if tc.allowed && err != nil {
				t.Errorf("role=%q action=%q should be allowed, got err=%v", tc.role, tc.action, err)
			}
			if !tc.allowed {
				status, code, _ := ExtractErrorInfo(err)
				if status != http.StatusForbidden || code != "FORBIDDEN" {
					t.Errorf("role=%q action=%q should be 403 FORBIDDEN, got status=%d code=%s err=%v", tc.role, tc.action, status, code, err)
				}
			}
		}
	})
}

func TestValidateAcknowledgeParentAnnouncementScope(t *testing.T) {
	t.Parallel()
	ctx := context.Background()

	clsA := "cls_child_a"
	clsB := "cls_child_b"
	childA := "stu_child_a"

	t.Run("bound child A enrolled in class A succeeds without calling AssertCanReadClass", func(t *testing.T) {
		enrolledCalled := false
		canReadCalled := false
		err := validateAcknowledgeParentAnnouncementScope(
			ctx, "sch_1", &clsA, "parents", "sch_1", childA,
			func(_ context.Context, classID, studentID string) error {
				enrolledCalled = true
				if classID != clsA || studentID != childA {
					t.Fatalf("unexpected args: classID=%s studentID=%s", classID, studentID)
				}
				return nil
			},
			func(_ context.Context, _ string) error {
				canReadCalled = true
				return nil
			},
		)
		if err != nil {
			t.Fatalf("expected nil error, got %v", err)
		}
		if !enrolledCalled {
			t.Fatalf("expected AssertStudentEnrolledInClass to be called")
		}
		if canReadCalled {
			t.Fatalf("AssertCanReadClass must not be called when bound studentId is present")
		}
	})

	t.Run("bound child A tampered to class B announcement returns 403 FORBIDDEN", func(t *testing.T) {
		canReadCalled := false
		err := validateAcknowledgeParentAnnouncementScope(
			ctx, "sch_1", &clsB, "parents", "sch_1", childA,
			func(_ context.Context, classID, studentID string) error {
				if classID == clsB && studentID == childA {
					return NewGuardError(http.StatusForbidden, "FORBIDDEN", "Student is not enrolled in this class")
				}
				return nil
			},
			func(_ context.Context, _ string) error {
				canReadCalled = true
				return nil
			},
		)
		status, code, _ := ExtractErrorInfo(err)
		if status != http.StatusForbidden || code != "FORBIDDEN" {
			t.Fatalf("expected 403 FORBIDDEN, got status=%d code=%s err=%v", status, code, err)
		}
		if canReadCalled {
			t.Fatalf("must not fall back to AssertCanReadClass when bound studentId is present")
		}
	})

	t.Run("bound child A with school-wide all/parents announcement succeeds", func(t *testing.T) {
		for _, aud := range []string{"all", "parents"} {
			err := validateAcknowledgeParentAnnouncementScope(
				ctx, "sch_1", nil, aud, "sch_1", childA,
				func(_ context.Context, _, _ string) error {
					t.Fatalf("school-wide announcement should not check class enrollment")
					return nil
				},
				func(_ context.Context, _ string) error {
					t.Fatalf("school-wide announcement should not check class read")
					return nil
				},
			)
			if err != nil {
				t.Fatalf("audience=%q: expected nil error, got %v", aud, err)
			}
		}
	})

	t.Run("school-wide non-parent audience returns 403 FORBIDDEN", func(t *testing.T) {
		for _, aud := range []string{"teachers", "students", ""} {
			err := validateAcknowledgeParentAnnouncementScope(
				ctx, "sch_1", nil, aud, "sch_1", childA,
				func(_ context.Context, _, _ string) error { return nil },
				func(_ context.Context, _ string) error { return nil },
			)
			status, code, _ := ExtractErrorInfo(err)
			if status != http.StatusForbidden || code != "FORBIDDEN" {
				t.Fatalf("audience=%q: expected 403 FORBIDDEN, got status=%d code=%s err=%v", aud, status, code, err)
			}
		}
	})

	t.Run("cross-school announcement returns 403 FORBIDDEN", func(t *testing.T) {
		err := validateAcknowledgeParentAnnouncementScope(
			ctx, "sch_other", &clsA, "parents", "sch_1", childA,
			func(_ context.Context, _, _ string) error { return nil },
			func(_ context.Context, _ string) error { return nil },
		)
		status, code, _ := ExtractErrorInfo(err)
		if status != http.StatusForbidden || code != "FORBIDDEN" {
			t.Fatalf("expected 403 FORBIDDEN for cross-school announcement, got status=%d code=%s err=%v", status, code, err)
		}
	})

	t.Run("unbound session falls back to AssertCanReadClass for class announcement", func(t *testing.T) {
		canReadCalled := false
		err := validateAcknowledgeParentAnnouncementScope(
			ctx, "sch_1", &clsA, "parents", "sch_1", "",
			func(_ context.Context, _, _ string) error {
				t.Fatalf("checkStudentEnrolled should not be called when boundStudentID is empty")
				return nil
			},
			func(_ context.Context, classID string) error {
				canReadCalled = true
				if classID != clsA {
					t.Fatalf("expected classID=%s, got %s", clsA, classID)
				}
				return nil
			},
		)
		if err != nil {
			t.Fatalf("expected nil error, got %v", err)
		}
		if !canReadCalled {
			t.Fatalf("expected AssertCanReadClass to be called when boundStudentID is empty")
		}
	})

	t.Run("DB error from checkStudentEnrolled propagates fail-closed", func(t *testing.T) {
		dbErr := errors.New("connection reset by peer")
		err := validateAcknowledgeParentAnnouncementScope(
			ctx, "sch_1", &clsA, "parents", "sch_1", childA,
			func(_ context.Context, _, _ string) error { return dbErr },
			func(_ context.Context, _ string) error { return nil },
		)
		if !errors.Is(err, dbErr) {
			t.Fatalf("expected explicit DB error propagation, got %v", err)
		}
	})
}

func TestSubstituteAlignedGuards_ContractAndFailClosed(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	reg := NewDefaultToolRegistry()
	teacher := &auth.AuthUser{ID: "t_1", SchoolID: "sch_1", Role: "teacher"}
	parent := &auth.AuthUser{ID: "p_1", SchoolID: "sch_1", Role: "parent"}

	// 1. Attendance & Behavior tools fail closed when DB pool is nil and reject non-teacher roles
	for _, tc := range []struct {
		name string
		args map[string]any
	}{
		{"record_class_attendance", map[string]any{"classId": "cls_1"}},
		{"get_class_behavior_summary", map[string]any{"classId": "cls_1"}},
		{"award_class_behavior", map[string]any{"classId": "cls_1", "studentUserIds": []any{"stu_1"}, "labelZh": "积极发言", "category": "positive", "delta": 2}},
		{"get_student_profile_360", map[string]any{"classId": "cls_1", "studentId": "stu_1"}},
		{"get_class_mistakes_analytics", map[string]any{"classId": "cls_1"}},
	} {
		parentRes := reg.Execute(ctx, tc.name, tc.args, ToolExecuteOptions{User: parent, Confirmed: true})
		if parentRes.OK || parentRes.Audit.ErrorCode != "FORBIDDEN" {
			t.Fatalf("parent calling %s: expected FORBIDDEN, got %+v", tc.name, parentRes)
		}
		teacherRes := reg.Execute(ctx, tc.name, tc.args, ToolExecuteOptions{User: teacher, Confirmed: true})
		if teacherRes.OK || teacherRes.Audit.ErrorCode != "DB_UNAVAILABLE" {
			t.Fatalf("teacher calling %s without DB pool: expected DB_UNAVAILABLE, got %+v", tc.name, teacherRes)
		}
	}

	// 2. Verify workflow class access checks do not pass includeTimetableSlots=true
	for _, path := range []string{"workflows.go", "workflows_scheduler.go"} {
		raw, err := os.ReadFile(path)
		if err != nil {
			t.Fatalf("failed to read %s: %v", path, err)
		}
		if strings.Contains(string(raw), "CanTeacherReadClass(ctx, user, trimmed, true)") ||
			strings.Contains(string(raw), "CanTeacherReadClass(ctx, owner, classID, true)") {
			t.Fatalf("%s must not call CanTeacherReadClass with includeTimetableSlots=true", path)
		}
	}
}

func TestMultiChildParentConfirmAction_AnnouncementScopeIsolation_PGIntegration(t *testing.T) {
	pool := openAgentTestDB(t)
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	suffix := auth.NewID("mcann", 6)
	schoolID := "sch_mc_" + suffix
	parentID := "par_mc_" + suffix
	teacherID := "tch_mc_" + suffix
	childAID := "stu_mca_" + suffix
	childBID := "stu_mcb_" + suffix
	classAID := "cls_mca_" + suffix
	classBID := "cls_mcb_" + suffix
	annClassA := "ann_mca_" + suffix
	annClassB := "ann_mcb_" + suffix
	annSchool := "ann_mcs_" + suffix

	mustExec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("SQL failed: %v\nSQL: %s", err, sql)
		}
	}

	mustExec(`INSERT INTO schools (id, name, name_en, code) VALUES ($1, $2, $3, $4)`, schoolID, "多子女确认测试校", "MultiChild Test School", "SCH-MC-"+suffix)
	t.Cleanup(func() {
		cleanCtx, cleanCancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cleanCancel()
		_, _ = pool.Exec(cleanCtx, `DELETE FROM schools WHERE id = $1`, schoolID)
	})

	insertUser := func(id, role, name string) {
		mustExec(
			`INSERT INTO users (id, school_id, email, role, display_name, display_name_en, status)
			 VALUES ($1, $2, $3, $4, $5, $5, 'active')`,
			id, schoolID, id+"@test.local", role, name,
		)
	}
	insertUser(parentID, "parent", "双胞胎家长_"+suffix)
	insertUser(teacherID, "teacher", "班主任_"+suffix)
	insertUser(childAID, "student", "大宝_"+suffix)
	insertUser(childBID, "student", "二宝_"+suffix)

	mustExec(`INSERT INTO grades_classes (id, school_id, stage, grade_level, class_name, class_name_en, subject, academic_year, homeroom_teacher_id) VALUES ($1, $2, 'middle', 7, '七年级1班', 'G7C1', '数学', '2025-2026', $3)`, classAID, schoolID, teacherID)
	mustExec(`INSERT INTO grades_classes (id, school_id, stage, grade_level, class_name, class_name_en, subject, academic_year, homeroom_teacher_id) VALUES ($1, $2, 'middle', 8, '八年级2班', 'G8C2', '数学', '2025-2026', $3)`, classBID, schoolID, teacherID)
	mustExec(`INSERT INTO class_enrollments (id, class_id, student_user_id) VALUES ($1, $2, $3)`, "enr_a_"+suffix, classAID, childAID)
	mustExec(`INSERT INTO class_enrollments (id, class_id, student_user_id) VALUES ($1, $2, $3)`, "enr_b_"+suffix, classBID, childBID)
	mustExec(`INSERT INTO parent_student_links (id, parent_user_id, student_user_id, relationship) VALUES ($1, $2, $3, 'guardian')`, "psl_a_"+suffix, parentID, childAID)
	mustExec(`INSERT INTO parent_student_links (id, parent_user_id, student_user_id, relationship) VALUES ($1, $2, $3, 'guardian')`, "psl_b_"+suffix, parentID, childBID)

	mustExec(`INSERT INTO announcements (id, school_id, class_id, author_user_id, title_zh, title_en, body_zh, body_en, audience, priority) VALUES ($1, $2, $3, $4, '七年级1班通知', 'G7C1 Notice', '正文A', 'Body A', 'parents', 'normal')`, annClassA, schoolID, classAID, teacherID)
	mustExec(`INSERT INTO announcements (id, school_id, class_id, author_user_id, title_zh, title_en, body_zh, body_en, audience, priority) VALUES ($1, $2, $3, $4, '八年级2班通知', 'G8C2 Notice', '正文B', 'Body B', 'parents', 'normal')`, annClassB, schoolID, classBID, teacherID)
	mustExec(`INSERT INTO announcements (id, school_id, class_id, author_user_id, title_zh, title_en, body_zh, body_en, audience, priority) VALUES ($1, $2, NULL, $3, '全校家长通知', 'School Notice', '正文全校', 'Body School', 'parents', 'normal')`, annSchool, schoolID, teacherID)

	authRepo := repository.NewAuthRepository(pool)
	classRepo := repository.NewClassRepository(pool)
	commRepo := repository.NewCommunicationRepository(pool)
	commSvc := service.NewCommunicationService(commRepo, classRepo, authRepo)

	bundle := &ServiceBundle{
		Pool:      pool,
		AuthRepo:  authRepo,
		ClassRepo: classRepo,
		CommRepo:  commRepo,
		CommSvc:   commSvc,
	}
	aiReg := ai.NewRegistry(config.AIConfig{DefaultProvider: "mock"}, nil)
	rt := NewRuntimeService(aiReg, NewDefaultToolRegistry(), bundle)
	t.Cleanup(func() {
		shutCtx, shutCancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer shutCancel()
		_ = rt.Shutdown(shutCtx)
	})

	parentUser := &auth.AuthUser{ID: parentID, SchoolID: schoolID, Role: "parent", DisplayName: "双胞胎家长"}
	created, err := rt.CreateRun(ctx, parentUser, CreateRunRequest{
		Message:   "帮我签收大宝班级的公告",
		StudentID: &childAID,
	})
	if err != nil {
		t.Fatalf("CreateRun failed: %v", err)
	}

	insertPendingAck := func(actionID, initialAnnID string) {
		t.Helper()
		snapJSON, _ := json.Marshal(map[string]any{"announcementId": initialAnnID})
		editJSON, _ := json.Marshal([]EditableField{{Name: "announcementId", Label: "目标公告", Type: "string"}})
		now := time.Now().UTC()
		mustExec(`
			INSERT INTO agent_pending_actions (
				id, run_id, session_id, step_seq, school_id, actor_user_id, actor_role,
				tool_name, tool_call_id, risk_level, title, summary, impact_summary,
				params_snapshot_json, editable_fields_json, idempotency_key, status,
				expires_at, created_at, updated_at
			) VALUES (
				$1, $2, $3, 2, $4, $5, 'parent',
				'acknowledge_parent_announcement', $6, 'write', '确认公告回执', '确认已读回执', '提交公告回执',
				$7, $8, $9, 'pending',
				$10, $11, $11
			)`,
			actionID, created.Run.ID, created.Session.ID, schoolID, parentID,
			"tc_"+actionID, string(snapJSON), string(editJSON), "idem_"+actionID,
			now.Add(10*time.Minute), now,
		)
	}

	// 1. 篡改 announcementId 为子女 B 所在班级的公告 -> 403 拒绝落库并记录 validation_failed 审计日志
	actTamper := "act_mc_tamper_" + suffix
	insertPendingAck(actTamper, annClassA)
	_, err = rt.ConfirmAction(ctx, parentUser, actTamper, ConfirmActionRequest{
		EditedParams: map[string]any{"announcementId": annClassB},
	})
	if err == nil {
		t.Fatalf("expected ConfirmAction to block cross-child announcementId tampering")
	}
	status, code, _ := ExtractErrorInfo(err)
	if status != http.StatusForbidden && status != http.StatusConflict {
		t.Fatalf("expected 403 or 409 for cross-child announcement tampering, got status=%d code=%s err=%v", status, code, err)
	}

	// 确认回执未写入数据库
	var receiptCount int
	if err := pool.QueryRow(ctx, `SELECT COUNT(*) FROM announcement_receipts WHERE announcement_id = $1 AND user_id = $2`, annClassB, parentID).Scan(&receiptCount); err != nil {
		t.Fatalf("query announcement_receipts failed: %v", err)
	}
	if receiptCount != 0 {
		t.Fatalf("expected 0 receipts for child B class announcement, got %d", receiptCount)
	}

	// 确认写入了 validation_failed 审计日志
	auditLogs, err := rt.ListAuditLogs(ctx, parentUser, created.Run.ID, actTamper, 10)
	if err != nil {
		t.Fatalf("ListAuditLogs failed: %v", err)
	}
	foundValidationFailed := false
	for _, al := range auditLogs {
		if al.Decision == "validation_failed" {
			foundValidationFailed = true
			break
		}
	}
	if !foundValidationFailed {
		t.Fatalf("expected validation_failed audit log for blocked confirmation, got %+v", auditLogs)
	}

	// 2. 正常确认子女 A 班级公告 -> 成功写入回执
	outcomeA, err := rt.ConfirmAction(ctx, parentUser, actTamper, ConfirmActionRequest{})
	if err != nil {
		t.Fatalf("expected ConfirmAction for child A class announcement to succeed, got %v", err)
	}
	if outcomeA.Action.Status != "executed" {
		t.Fatalf("expected executed status for child A announcement, got %s", outcomeA.Action.Status)
	}

	// 3. 在子女 A 会话中正常确认面向家长的全校公告 -> 成功写入回执
	actSchool := "act_mc_school_" + suffix
	insertPendingAck(actSchool, annSchool)
	outcomeSchool, err := rt.ConfirmAction(ctx, parentUser, actSchool, ConfirmActionRequest{})
	if err != nil {
		t.Fatalf("expected ConfirmAction for school-wide parent announcement to succeed, got %v", err)
	}
	if outcomeSchool.Action.Status != "executed" {
		t.Fatalf("expected executed status for school-wide announcement, got %s", outcomeSchool.Action.Status)
	}
}

func TestSubstituteTeacherPermissionMatrix_PGIntegration(t *testing.T) {
	pool := openAgentTestDB(t)
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	suffix := auth.NewID("subm", 6)
	schoolID := "sch_subm_" + suffix
	homeroomID := "t_subm_hr_" + suffix
	subTeacherID := "t_subm_sub_" + suffix
	studentID := "stu_subm_" + suffix
	classID := "cls_subm_" + suffix
	overrideID := "tdo_subm_" + suffix

	mustExec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("SQL failed: %v\nSQL: %s", err, sql)
		}
	}

	mustExec(`INSERT INTO schools (id, name, name_en, code) VALUES ($1, $2, $3, $4)`, schoolID, "代课权限测试校", "Sub Matrix School", "SCH-SUBM-"+suffix)
	t.Cleanup(func() {
		cleanCtx, cleanCancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cleanCancel()
		_, _ = pool.Exec(cleanCtx, `DELETE FROM schools WHERE id = $1`, schoolID)
	})

	insertUser := func(id, role, name string) {
		mustExec(
			`INSERT INTO users (id, school_id, email, role, display_name, display_name_en, status)
			 VALUES ($1, $2, $3, $4, $5, $5, 'active')`,
			id, schoolID, id+"@test.local", role, name,
		)
	}
	insertUser(homeroomID, "teacher", "班主任_"+suffix)
	insertUser(subTeacherID, "teacher", "代课教师_"+suffix)
	insertUser(studentID, "student", "学生_"+suffix)

	mustExec(`INSERT INTO grades_classes (id, school_id, stage, grade_level, class_name, class_name_en, subject, academic_year, homeroom_teacher_id) VALUES ($1, $2, 'high', 10, '高一3班', 'G10C3', '数学', '2025-2026', $3)`, classID, schoolID, homeroomID)
	mustExec(`INSERT INTO class_enrollments (id, class_id, student_user_id) VALUES ($1, $2, $3)`, "enr_subm_"+suffix, classID, studentID)

	classRepo := repository.NewClassRepository(pool)
	todayStr, err := classRepo.GetSchoolTodayDate(ctx, schoolID)
	if err != nil {
		t.Fatalf("GetSchoolTodayDate failed: %v", err)
	}
	mustExec(
		`INSERT INTO timetable_date_overrides (id, school_id, class_id, base_slot_id, override_date, override_type, teacher_user_id, period_label, start_time, end_time, subject, room, reason, created_by)
		 VALUES ($1, $2, $3, NULL, $4, 'substitute', $5, '第2节', '09:00', '09:45', '数学', '302', '临时病假代课', $6)`,
		overrideID, schoolID, classID, todayStr, subTeacherID, homeroomID,
	)

	authRepo := repository.NewAuthRepository(pool)
	classSvc := service.NewClassService(classRepo)
	bundle := &ServiceBundle{
		Pool:      pool,
		AuthRepo:  authRepo,
		ClassRepo: classRepo,
		ClassSvc:  classSvc,
	}
	subUser := &auth.AuthUser{ID: subTeacherID, SchoolID: schoolID, Role: "teacher", DisplayName: "代课教师"}
	subExecCtx := &ToolExecutionContext{User: subUser, Services: bundle}

	reg := NewDefaultToolRegistry()

	// 1. 当日有效代课教师：考勤与课堂行为工具守卫均放行
	if err := reg.Get("record_class_attendance").Guard(ctx, map[string]any{"classId": classID}, subExecCtx); err != nil {
		t.Fatalf("substitute teacher should pass record_class_attendance guard today, got %v", err)
	}
	if err := reg.Get("get_class_behavior_summary").Guard(ctx, map[string]any{"classId": classID}, subExecCtx); err != nil {
		t.Fatalf("substitute teacher should pass get_class_behavior_summary guard today, got %v", err)
	}
	if err := reg.Get("award_class_behavior").Guard(ctx, map[string]any{
		"classId":        classID,
		"studentUserIds": []any{studentID},
		"labelZh":        "积极发言",
	}, subExecCtx); err != nil {
		t.Fatalf("substitute teacher should pass award_class_behavior guard today, got %v", err)
	}

	// 2. 当日有效代课教师：学情分析工具守卫前置拦截 403
	for _, tc := range []struct {
		name string
		args map[string]any
	}{
		{"get_student_profile_360", map[string]any{"classId": classID, "studentId": studentID}},
		{"get_class_mistakes_analytics", map[string]any{"classId": classID}},
	} {
		err := reg.Get(tc.name).Guard(ctx, tc.args, subExecCtx)
		status, code, _ := ExtractErrorInfo(err)
		if status != http.StatusForbidden || code != "FORBIDDEN" {
			t.Fatalf("substitute teacher calling %s guard should return 403 FORBIDDEN, got status=%d code=%s err=%v", tc.name, status, code, err)
		}
	}

	// 3. 当日有效代课教师：创建班级定时工作流被拒绝 403
	aiReg := ai.NewRegistry(config.AIConfig{DefaultProvider: "mock"}, nil)
	rt := NewRuntimeService(aiReg, reg, bundle)
	t.Cleanup(func() {
		shutCtx, shutCancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer shutCancel()
		_ = rt.Shutdown(shutCtx)
	})
	if _, err := rt.verifyWorkflowClassAccess(ctx, subUser, &classID); err == nil {
		t.Fatalf("substitute teacher must be rejected by verifyWorkflowClassAccess")
	} else {
		status, code, _ := ExtractErrorInfo(err)
		if status != http.StatusForbidden || code != "FORBIDDEN" {
			t.Fatalf("expected 403 FORBIDDEN from verifyWorkflowClassAccess, got status=%d code=%s err=%v", status, code, err)
		}
	}

	// 4. 后台调度器复核：非持久化班级教师（代课教师）的班级定时工作流必须被拒绝（CanTeacherReadClass(..., false) == false）
	allowedPersistent, err := repository.NewClassAccessScope(pool).CanTeacherReadClass(ctx, subUser, classID, false)
	if err != nil {
		t.Fatalf("CanTeacherReadClass(false) failed: %v", err)
	}
	if allowedPersistent {
		t.Fatalf("expected CanTeacherReadClass(..., false) to reject temporary substitute teacher")
	}

	// 5. 撤销代课记录后，考勤与行为工具守卫立即返回 403
	mustExec(`DELETE FROM timetable_date_overrides WHERE id = $1`, overrideID)
	for _, tc := range []struct {
		name string
		args map[string]any
	}{
		{"record_class_attendance", map[string]any{"classId": classID}},
		{"get_class_behavior_summary", map[string]any{"classId": classID}},
		{"award_class_behavior", map[string]any{"classId": classID, "studentUserIds": []any{studentID}, "labelZh": "积极发言"}},
	} {
		err := reg.Get(tc.name).Guard(ctx, tc.args, subExecCtx)
		status, code, _ := ExtractErrorInfo(err)
		if status != http.StatusForbidden || code != "FORBIDDEN" {
			t.Fatalf("after substitute revoke, %s guard should return 403 FORBIDDEN, got status=%d code=%s err=%v", tc.name, status, code, err)
		}
	}
}
