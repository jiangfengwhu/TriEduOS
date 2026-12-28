package repository

import (
	"context"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
)

func TestCanClassRolePerformMatrix(t *testing.T) {
	allActions := []ClassAction{
		ClassActionRead,
		ClassActionAssignmentRead,
		ClassActionAttendance,
		ClassActionBehavior,
		ClassActionCommunicate,
		ClassActionNotify,
		ClassActionAnnouncementManage,
		ClassActionTimetableWrite,
		ClassActionLifecycleManage,
	}

	// admin 与 homeroom 具备全部操作权限
	for _, role := range []string{ClassRoleAdmin, ClassRoleHomeroom} {
		for _, act := range allActions {
			if !CanClassRolePerform(role, act) {
				t.Errorf("期望角色 %q 具备操作权限 %q，实际返回 false", role, act)
			}
		}
		if CanClassRolePerform(role, ClassAction("unknown_action")) {
			t.Errorf("期望角色 %q 对未知操作 fail-closed 返回 false", role)
		}
	}

	// subject_teacher：除班级生命周期管理外其余操作均放行
	subjectExpected := map[ClassAction]bool{
		ClassActionRead:               true,
		ClassActionAssignmentRead:     true,
		ClassActionAttendance:         true,
		ClassActionBehavior:           true,
		ClassActionCommunicate:        true,
		ClassActionNotify:             true,
		ClassActionAnnouncementManage: true,
		ClassActionTimetableWrite:     true,
		ClassActionLifecycleManage:    false,
	}
	for act, want := range subjectExpected {
		if got := CanClassRolePerform(ClassRoleSubjectTeacher, act); got != want {
			t.Errorf("CanClassRolePerform(%q, %q) = %v, want %v", ClassRoleSubjectTeacher, act, got, want)
		}
	}

	// assistant：仅允许读取、作业只读、考勤、行为、家校沟通与通知接收，禁止公告管理、排课写入与生命周期管理
	assistantExpected := map[ClassAction]bool{
		ClassActionRead:               true,
		ClassActionAssignmentRead:     true,
		ClassActionAttendance:         true,
		ClassActionBehavior:           true,
		ClassActionCommunicate:        true,
		ClassActionNotify:             true,
		ClassActionAnnouncementManage: false,
		ClassActionTimetableWrite:     false,
		ClassActionLifecycleManage:    false,
	}
	for act, want := range assistantExpected {
		if got := CanClassRolePerform(ClassRoleAssistant, act); got != want {
			t.Errorf("CanClassRolePerform(%q, %q) = %v, want %v", ClassRoleAssistant, act, got, want)
		}
	}

	// substitute：当日最小必要权限（仅读取、已发布作业只读、考勤点名、课堂行为记分），严禁家校群发、公告管理、基础课表改写与班级生命周期管理
	substituteExpected := map[ClassAction]bool{
		ClassActionRead:               true,
		ClassActionAssignmentRead:     true,
		ClassActionAttendance:         true,
		ClassActionBehavior:           true,
		ClassActionCommunicate:        false,
		ClassActionNotify:             false,
		ClassActionAnnouncementManage: false,
		ClassActionTimetableWrite:     false,
		ClassActionLifecycleManage:    false,
	}
	for act, want := range substituteExpected {
		if got := CanClassRolePerform(ClassRoleSubstitute, act); got != want {
			t.Errorf("CanClassRolePerform(%q, %q) = %v, want %v", ClassRoleSubstitute, act, got, want)
		}
	}

	// 空角色、未知角色、非教师角色一律 fail-closed
	for _, role := range []string{"", " ", "student", "parent", "guest", "superadmin"} {
		for _, act := range allActions {
			if CanClassRolePerform(role, act) {
				t.Errorf("期望非法/空角色 %q 对操作 %q fail-closed 返回 false", role, act)
			}
		}
	}
}

func TestTeacherClassAccessPredicateSQL(t *testing.T) {
	pred := TeacherClassAccessPredicate("gc", "$2", "$1", false)
	for _, want := range []string{
		"gc.school_id = $1",
		"gc.homeroom_teacher_id = $2",
		"EXISTS (SELECT 1 FROM class_teachers ct WHERE ct.class_id = gc.id AND ct.teacher_user_id = $2)",
		"EXISTS (SELECT 1 FROM subjects_courses sc WHERE sc.class_id = gc.id AND sc.school_id = $1 AND sc.teacher_user_id = $2)",
	} {
		if !strings.Contains(pred, want) {
			t.Errorf("谓词缺少预期片段 %q，实际 SQL: %s", want, pred)
		}
	}
	if strings.Contains(pred, "class_timetable_slots") {
		t.Errorf("includeTimetableSlots=false 时不应包含 class_timetable_slots: %s", pred)
	}
	if strings.Contains(pred, "FROM courses ") || strings.Contains(pred, "FROM timetable_slots ") {
		t.Errorf("谓词严禁引用不存在的 courses 或 timetable_slots 表: %s", pred)
	}

	predWithTT := TeacherClassAccessPredicate("gc", "$3", "$2", true)
	if !strings.Contains(predWithTT, "EXISTS (SELECT 1 FROM class_timetable_slots cts WHERE cts.class_id = gc.id AND cts.school_id = $2 AND cts.teacher_user_id = $3)") {
		t.Errorf("includeTimetableSlots=true 时应包含 class_timetable_slots 联查: %s", predWithTT)
	}

	existsPred := TeacherClassIDExistsPredicate("a.class_id", "$1", "$2", false)
	if !strings.Contains(existsPred, "EXISTS (SELECT 1 FROM grades_classes gc_scope WHERE gc_scope.id = a.class_id") {
		t.Errorf("TeacherClassIDExistsPredicate 缺少外层 EXISTS 包装: %s", existsPred)
	}
	if !strings.Contains(existsPred, "gc_scope.school_id = $2") {
		t.Errorf("TeacherClassIDExistsPredicate 必须绑定 school_id: %s", existsPred)
	}
}

func TestClassAccessScopeFailClosedEmptyInputs(t *testing.T) {
	scope := NewClassAccessScope(nil)
	ctx := context.Background()

	// nil 用户或缺少 SchoolID 时应直接 fail-closed，无需触达数据库连接池
	if ids, err := scope.ListAccessibleClassIDs(ctx, nil, false); err != nil || len(ids) != 0 {
		t.Fatalf("nil 用户应返回空列表且无错误，实际 ids=%v err=%v", ids, err)
	}
	if ids, err := scope.ListAccessibleClassIDs(ctx, &auth.AuthUser{ID: "u1", Role: "teacher"}, false); err != nil || len(ids) != 0 {
		t.Fatalf("空 SchoolID 应 fail-closed 返回空列表，实际 ids=%v err=%v", ids, err)
	}
	if roles, err := scope.ListTeacherClassRoles(ctx, &auth.AuthUser{ID: "u1", Role: "teacher", SchoolID: "sch1"}, nil); err != nil || len(roles) != 0 {
		t.Fatalf("空 classIDs 应返回空映射，实际 roles=%v err=%v", roles, err)
	}
	if allowed, err := scope.CanTeacherReadClass(ctx, &auth.AuthUser{ID: "u1", Role: "teacher"}, "cls1", true); err != nil || allowed {
		t.Fatalf("空 SchoolID 应返回 false，实际 allowed=%v err=%v", allowed, err)
	}
	if ok, err := scope.IsTeacherOfStudentInSchool(ctx, "", "t1", "s1"); err != nil || ok {
		t.Fatalf("空 schoolID 应 fail-closed 返回 false，实际 ok=%v err=%v", ok, err)
	}
	if ok, err := scope.IsTeacherOfParentInSchool(ctx, "sch1", "", "p1", nil); err != nil || ok {
		t.Fatalf("空 teacherID 应 fail-closed 返回 false，实际 ok=%v err=%v", ok, err)
	}
}

func TestClassAccessScopeAndRepositories_PGIntegration(t *testing.T) {
	dsn := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if dsn == "" {
		t.Skip("未设置 TEST_DATABASE_URL，跳过 PostgreSQL 16 跨仓储协作者集成测试")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatalf("连接测试数据库失败: %v", err)
	}
	t.Cleanup(pool.Close)

	if _, err := db.RunMigrations(ctx, pool, ""); err != nil {
		t.Fatalf("执行数据库迁移失败: %v", err)
	}

	suffix := auth.NewID("w22r", 6)
	schoolA := "sch_a_" + suffix
	schoolB := "sch_b_" + suffix
	classA := "cls_a_" + suffix
	classOtherA := "cls_oa_" + suffix

	homeroomID := "t_hr_" + suffix
	subjectTeacherID := "t_sub_" + suffix
	assistantID := "t_ast_" + suffix
	legacyCourseTeacherID := "t_leg_" + suffix
	otherTeacherID := "t_oth_" + suffix
	crossSchoolTeacherID := "t_xb_" + suffix
	studentID := "stu_" + suffix
	parentID := "par_" + suffix
	courseID := "crs_" + suffix
	assignmentID := "asg_" + suffix
	announcementID := "ann_" + suffix
	searchToken := "W22ScopeToken" + suffix

	mustExec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("SQL 执行失败: %v\nSQL: %s", err, sql)
		}
	}

	// 初始化两所学校与 5 类教师 + 存量课程教师 + 学生 + 家长
	mustExec(`INSERT INTO schools (id, name, name_en, code) VALUES ($1, $2, $3, $4)`, schoolA, "测试学校A", "Test School A", "SCH-A-"+suffix)
	mustExec(`INSERT INTO schools (id, name, name_en, code) VALUES ($1, $2, $3, $4)`, schoolB, "测试学校B", "Test School B", "SCH-B-"+suffix)

	t.Cleanup(func() {
		cleanCtx, cleanCancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cleanCancel()
		// 先清理引用 users(id) ON DELETE RESTRICT 的子表记录，再级联删除 schools
		_, _ = pool.Exec(cleanCtx, `DELETE FROM assignments WHERE class_id = ANY($1)`, []string{classA, classOtherA})
		_, _ = pool.Exec(cleanCtx, `DELETE FROM announcements WHERE school_id = ANY($1)`, []string{schoolA, schoolB})
		_, _ = pool.Exec(cleanCtx, `DELETE FROM subjects_courses WHERE school_id = ANY($1)`, []string{schoolA, schoolB})
		if _, err := pool.Exec(cleanCtx, `DELETE FROM schools WHERE id = ANY($1)`, []string{schoolA, schoolB}); err != nil {
			t.Logf("清理测试学校失败: %v", err)
		}
	})

	insertUser := func(id, schoolID, role, name string) {
		mustExec(
			`INSERT INTO users (id, school_id, email, role, display_name, display_name_en, status)
			 VALUES ($1, $2, $3, $4, $5, $5, 'active')`,
			id, schoolID, id+"@test.local", role, name,
		)
	}
	insertUser(homeroomID, schoolA, "teacher", "班主任_"+suffix)
	insertUser(subjectTeacherID, schoolA, "teacher", "物理协作者_"+suffix)
	insertUser(assistantID, schoolA, "teacher", "助教协作者_"+suffix)
	insertUser(legacyCourseTeacherID, schoolA, "teacher", "存量课程教师_"+suffix)
	insertUser(otherTeacherID, schoolA, "teacher", "非本班教师_"+suffix)
	insertUser(crossSchoolTeacherID, schoolB, "teacher", "外校教师_"+suffix)
	insertUser(studentID, schoolA, "student", "学生_"+searchToken)
	insertUser(parentID, schoolA, "parent", "家长_"+suffix)

	mustExec(
		`INSERT INTO grades_classes (id, school_id, stage, grade_level, class_name, class_name_en, subject, academic_year, homeroom_teacher_id)
		 VALUES ($1, $2, 'high', 11, $3, $3, '数学', '2025-2026', $4)`,
		classA, schoolA, "高二1班_"+searchToken, homeroomID,
	)
	mustExec(
		`INSERT INTO grades_classes (id, school_id, stage, grade_level, class_name, class_name_en, subject, academic_year, homeroom_teacher_id)
		 VALUES ($1, $2, 'high', 11, $3, $3, '语文', '2025-2026', $4)`,
		classOtherA, schoolA, "高二2班_"+suffix, otherTeacherID,
	)

	// 登记 class_teachers：subject_teacher 与 assistant 均无 subjects_courses 记录
	mustExec(
		`INSERT INTO class_teachers (id, class_id, teacher_user_id, role, subject_label, added_by)
		 VALUES ($1, $2, $3, 'homeroom', '数学', $3)`,
		"ct_hr_"+suffix, classA, homeroomID,
	)
	mustExec(
		`INSERT INTO class_teachers (id, class_id, teacher_user_id, role, subject_label, added_by)
		 VALUES ($1, $2, $3, 'subject_teacher', '物理', $4)`,
		"ct_sub_"+suffix, classA, subjectTeacherID, homeroomID,
	)
	mustExec(
		`INSERT INTO class_teachers (id, class_id, teacher_user_id, role, subject_label, added_by)
		 VALUES ($1, $2, $3, 'assistant', '', $4)`,
		"ct_ast_"+suffix, classA, assistantID, homeroomID,
	)

	// 存量 subjects_courses 仅关联 legacyCourseTeacherID
	mustExec(
		`INSERT INTO subjects_courses (id, school_id, class_id, teacher_user_id, code, name_zh, name_en, stage)
		 VALUES ($1, $2, $3, $4, 'CHEM101', '化学', 'Chemistry', 'high')`,
		courseID, schoolA, classA, legacyCourseTeacherID,
	)

	// 学生入班 + 家长绑定 + 班级作业 + 班级公告
	mustExec(`INSERT INTO class_enrollments (id, class_id, student_user_id) VALUES ($1, $2, $3)`, "enr_"+suffix, classA, studentID)
	mustExec(`INSERT INTO parent_student_links (id, parent_user_id, student_user_id, relationship, is_primary) VALUES ($1, $2, $3, 'mother', 1)`, "psl_"+suffix, parentID, studentID)
	mustExec(
		`INSERT INTO assignments (id, course_id, class_id, teacher_user_id, title_zh, title_en, description_zh, description_en, due_at, status)
		 VALUES ($1, $2, $3, $4, $5, $5, '作业说明', 'desc', NOW() + INTERVAL '3 days', 'published')`,
		assignmentID, courseID, classA, homeroomID, "电磁感应作业_"+searchToken,
	)
	mustExec(
		`INSERT INTO announcements (id, school_id, class_id, author_user_id, title_zh, title_en, body_zh, body_en, audience, priority, is_pinned, published_at)
		 VALUES ($1, $2, $3, $4, $5, $5, '期中家长会通知', 'notice', 'all', 'normal', 0, NOW())`,
		announcementID, schoolA, classA, homeroomID, "班级公告_"+searchToken,
	)

	mkTeacher := func(id, schoolID string) *auth.AuthUser {
		return &auth.AuthUser{ID: id, SchoolID: schoolID, Role: "teacher"}
	}
	uHomeroom := mkTeacher(homeroomID, schoolA)
	uSubject := mkTeacher(subjectTeacherID, schoolA)
	uAssistant := mkTeacher(assistantID, schoolA)
	uLegacy := mkTeacher(legacyCourseTeacherID, schoolA)
	uOther := mkTeacher(otherTeacherID, schoolA)
	uCrossSchool := mkTeacher(crossSchoolTeacherID, schoolB)

	classRepo := NewClassRepository(pool)
	commRepo := NewCommunicationRepository(pool)
	ttRepo := NewTimetableRepository(pool)
	attRepo := NewAttendanceRepository(pool)
	searchRepo := NewSearchRepository(pool)

	// 1. 验证 ListTeacherClassRoles 批量角色解析与跨校隔离
	for _, tc := range []struct {
		name     string
		user     *auth.AuthUser
		wantRole string
	}{
		{"homeroom", uHomeroom, ClassRoleHomeroom},
		{"subject_teacher", uSubject, ClassRoleSubjectTeacher},
		{"assistant", uAssistant, ClassRoleAssistant},
		{"legacy_course_teacher", uLegacy, ClassRoleSubjectTeacher},
		{"other_teacher", uOther, ""},
		{"cross_school_teacher", uCrossSchool, ""},
	} {
		roles, err := classRepo.ListTeacherClassRoles(ctx, tc.user, []string{classA})
		if err != nil {
			t.Fatalf("ListTeacherClassRoles(%s) 失败: %v", tc.name, err)
		}
		if got := roles[classA]; got != tc.wantRole {
			t.Errorf("ListTeacherClassRoles(%s)[classA] = %q, want %q", tc.name, got, tc.wantRole)
		}
	}

	// 2. 验证 ListClassCollaboratorTeacherIDs 与 AttendanceRepository.ListClassTeacherIDsInSchool
	collabIDs, err := attRepo.ListClassTeacherIDsInSchool(ctx, schoolA, classA)
	if err != nil {
		t.Fatalf("ListClassTeacherIDsInSchool 失败: %v", err)
	}
	for _, wantID := range []string{homeroomID, subjectTeacherID, assistantID, legacyCourseTeacherID} {
		if !slices.Contains(collabIDs, wantID) {
			t.Errorf("请假通知教师集合缺少 %q，实际: %v", wantID, collabIDs)
		}
	}
	for _, forbidID := range []string{otherTeacherID, crossSchoolTeacherID} {
		if slices.Contains(collabIDs, forbidID) {
			t.Errorf("请假通知教师集合不应包含 %q，实际: %v", forbidID, collabIDs)
		}
	}
	crossCollabIDs, err := attRepo.ListClassTeacherIDsInSchool(ctx, schoolB, classA)
	if err != nil || len(crossCollabIDs) != 0 {
		t.Errorf("跨校调用 ListClassTeacherIDsInSchool 应返回空列表，实际 ids=%v err=%v", crossCollabIDs, err)
	}

	// 3. 验证 CommunicationRepository：家校线程、批量群发上下文、家长可见教师、班级公告列表
	for _, u := range []*auth.AuthUser{uHomeroom, uSubject, uAssistant, uLegacy} {
		threads, err := commRepo.ListTeacherThreads(ctx, u, "")
		if err != nil {
			t.Fatalf("ListTeacherThreads(%s) 失败: %v", u.ID, err)
		}
		if len(threads.Contacts) == 0 || threads.Contacts[0].ParentID != parentID {
			t.Errorf("教师 %s 应看到本班家长 %s，实际 contacts=%+v", u.ID, parentID, threads.Contacts)
		}

		batchCtx, err := commRepo.LoadTeacherBatchRecipientContext(ctx, u, []string{studentID}, []string{parentID})
		if err != nil {
			t.Fatalf("LoadTeacherBatchRecipientContext(%s) 失败: %v", u.ID, err)
		}
		if len(batchCtx.StudentClasses[studentID]) == 0 {
			t.Errorf("教师 %s 批量群发上下文应包含学生 %s 的班级关系", u.ID, studentID)
		}

		anns, err := commRepo.ListAnnouncements(ctx, u, "")
		if err != nil {
			t.Fatalf("ListAnnouncements(%s) 失败: %v", u.ID, err)
		}
		foundAnn := false
		for _, a := range anns {
			if a.ID == announcementID {
				foundAnn = true
				break
			}
		}
		if !foundAnn {
			t.Errorf("教师 %s 未传 classID 时应能看到协作班级公告 %s", u.ID, announcementID)
		}
	}

	for _, u := range []*auth.AuthUser{uOther, uCrossSchool} {
		threads, err := commRepo.ListTeacherThreads(ctx, u, classA)
		if err != nil {
			t.Fatalf("ListTeacherThreads(%s) 失败: %v", u.ID, err)
		}
		if len(threads.Contacts) != 0 {
			t.Errorf("无权教师 %s 不应看到班级 %s 的家长联系人", u.ID, classA)
		}
		batchCtx, err := commRepo.LoadTeacherBatchRecipientContext(ctx, u, []string{studentID}, []string{parentID})
		if err != nil {
			t.Fatalf("LoadTeacherBatchRecipientContext(%s) 失败: %v", u.ID, err)
		}
		if len(batchCtx.StudentClasses[studentID]) != 0 {
			t.Errorf("无权教师 %s 不应在批量群发上下文中匹配到学生 %s", u.ID, studentID)
		}
		anns, err := commRepo.ListAnnouncements(ctx, u, "")
		if err != nil {
			t.Fatalf("ListAnnouncements(%s) 失败: %v", u.ID, err)
		}
		for _, a := range anns {
			if a.ID == announcementID {
				t.Errorf("无权教师 %s 不应看到班级公告 %s", u.ID, announcementID)
			}
		}
	}

	eligibleTeachers, err := commRepo.GetEligibleTeachersForStudent(ctx, studentID)
	if err != nil {
		t.Fatalf("GetEligibleTeachersForStudent 失败: %v", err)
	}
	eligibleByID := make(map[string]HomeSchoolContactTeacher, len(eligibleTeachers))
	for _, et := range eligibleTeachers {
		eligibleByID[et.TeacherID] = et
	}
	for _, wantID := range []string{homeroomID, subjectTeacherID, assistantID, legacyCourseTeacherID} {
		if _, ok := eligibleByID[wantID]; !ok {
			t.Errorf("家长端可见教师列表缺少 %s，实际: %+v", wantID, eligibleTeachers)
		}
	}
	if !slices.Contains(eligibleByID[subjectTeacherID].Subjects, "物理") {
		t.Errorf("家长端物理协作者应包含学科标签「物理」，实际: %+v", eligibleByID[subjectTeacherID].Subjects)
	}

	// 4. 验证 TimetableRepository.ListOwnedClassIDs（仅 homeroom / subject_teacher / legacy 放行，assistant 与非本班拦截）
	for _, tc := range []struct {
		id   string
		want bool
	}{
		{homeroomID, true},
		{subjectTeacherID, true},
		{legacyCourseTeacherID, true},
		{assistantID, false},
		{otherTeacherID, false},
		{crossSchoolTeacherID, false},
	} {
		owned, err := ttRepo.ListOwnedClassIDs(ctx, tc.id, []string{classA})
		if err != nil {
			t.Fatalf("ListOwnedClassIDs(%s) 失败: %v", tc.id, err)
		}
		if got := slices.Contains(owned, classA); got != tc.want {
			t.Errorf("ListOwnedClassIDs(%s) contains classA = %v, want %v", tc.id, got, tc.want)
		}
	}

	// 5. 验证 SearchRepository 全局搜索四类实体（class / assignment / announcement / student）
	for _, u := range []*auth.AuthUser{uHomeroom, uSubject, uAssistant, uLegacy} {
		resp, err := searchRepo.Search(ctx, u, SearchParams{Query: searchToken, Limit: 10})
		if err != nil {
			t.Fatalf("Search(%s) 失败: %v", u.ID, err)
		}
		foundTypes := make(map[SearchEntityType]bool)
		for _, g := range resp.Groups {
			if len(g.Items) > 0 {
				foundTypes[g.EntityType] = true
			}
		}
		for _, wantType := range []SearchEntityType{
			SearchEntityClass,
			SearchEntityAssignment,
			SearchEntityAnnouncement,
			SearchEntityStudent,
		} {
			if !foundTypes[wantType] {
				t.Errorf("协作者 %s 全局搜索未命中实体类型 %q，返回分组: %+v", u.ID, wantType, resp.Groups)
			}
		}
	}
	for _, u := range []*auth.AuthUser{uOther, uCrossSchool} {
		resp, err := searchRepo.Search(ctx, u, SearchParams{Query: searchToken, Limit: 10})
		if err != nil {
			t.Fatalf("Search(%s) 失败: %v", u.ID, err)
		}
		if resp.Total != 0 {
			t.Errorf("无权/跨校教师 %s 不应搜索到协作班级实体，实际 Total=%d groups=%+v", u.ID, resp.Total, resp.Groups)
		}
	}
}
