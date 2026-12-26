package service

import (
	"context"
	"net/http"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

func TestTimetableEnsureTeacherOwnsClasses_FailClosed(t *testing.T) {
	svc := NewTimetableService(repository.NewTimetableRepository(nil), repository.NewClassRepository(nil))
	ctx := context.Background()

	assertAPIErrorStatus(t, svc.ensureTeacherOwnsClasses(ctx, nil, []string{"cls_1"}), http.StatusForbidden, "nil 用户拦截")
	assertAPIErrorStatus(t, svc.ensureTeacherOwnsClasses(ctx, &auth.AuthUser{ID: "t1", Role: "teacher"}, []string{"cls_1"}), http.StatusForbidden, "空 SchoolID 拦截")
	assertAPIErrorStatus(t, svc.ensureTeacherOwnsClasses(ctx, &auth.AuthUser{ID: "s1", Role: "student", SchoolID: "sch_1"}, []string{"cls_1"}), http.StatusForbidden, "非教师角色拦截")
}

func TestClassCollaboratorCrossModuleServices_PGIntegration(t *testing.T) {
	dsn := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if dsn == "" {
		t.Skip("未设置 TEST_DATABASE_URL，跳过 PostgreSQL 16 跨服务协作者回归测试")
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

	suffix := auth.NewID("w22s", 6)
	schoolA := "sch_sa_" + suffix
	schoolB := "sch_sb_" + suffix
	classA := "cls_sa_" + suffix

	homeroomID := "t_shr_" + suffix
	subjectTeacherID := "t_ssub_" + suffix
	assistantID := "t_sast_" + suffix
	otherTeacherID := "t_soth_" + suffix
	crossSchoolTeacherID := "t_sxb_" + suffix
	studentID := "stu_s_" + suffix
	parentID := "par_s_" + suffix
	announcementID := "ann_s_" + suffix

	mustExec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("SQL 执行失败: %v\nSQL: %s", err, sql)
		}
	}

	mustExec(`INSERT INTO schools (id, name, name_en, code) VALUES ($1, $2, $3, $4)`, schoolA, "服务测试学校A", "Service Test School A", "SCH-SA-"+suffix)
	mustExec(`INSERT INTO schools (id, name, name_en, code) VALUES ($1, $2, $3, $4)`, schoolB, "服务测试学校B", "Service Test School B", "SCH-SB-"+suffix)

	t.Cleanup(func() {
		cleanCtx, cleanCancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cleanCancel()
		// 先清理引用 users(id) ON DELETE RESTRICT 的公告记录，再级联删除 schools
		_, _ = pool.Exec(cleanCtx, `DELETE FROM announcements WHERE school_id = ANY($1)`, []string{schoolA, schoolB})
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
	insertUser(subjectTeacherID, schoolA, "teacher", "物理教师_"+suffix)
	insertUser(assistantID, schoolA, "teacher", "助教_"+suffix)
	insertUser(otherTeacherID, schoolA, "teacher", "非本班教师_"+suffix)
	insertUser(crossSchoolTeacherID, schoolB, "teacher", "外校教师_"+suffix)
	insertUser(studentID, schoolA, "student", "学生_"+suffix)
	insertUser(parentID, schoolA, "parent", "家长_"+suffix)

	mustExec(
		`INSERT INTO grades_classes (id, school_id, stage, grade_level, class_name, class_name_en, subject, academic_year, homeroom_teacher_id)
		 VALUES ($1, $2, 'high', 11, '高二1班', 'Grade 11 Class 1', '数学', '2025-2026', $3)`,
		classA, schoolA, homeroomID,
	)
	mustExec(
		`INSERT INTO class_teachers (id, class_id, teacher_user_id, role, subject_label, added_by)
		 VALUES ($1, $2, $3, 'homeroom', '数学', $3)`,
		"ct_shr_"+suffix, classA, homeroomID,
	)
	mustExec(
		`INSERT INTO class_teachers (id, class_id, teacher_user_id, role, subject_label, added_by)
		 VALUES ($1, $2, $3, 'subject_teacher', '物理', $4)`,
		"ct_ssub_"+suffix, classA, subjectTeacherID, homeroomID,
	)
	mustExec(
		`INSERT INTO class_teachers (id, class_id, teacher_user_id, role, subject_label, added_by)
		 VALUES ($1, $2, $3, 'assistant', '', $4)`,
		"ct_sast_"+suffix, classA, assistantID, homeroomID,
	)
	mustExec(`INSERT INTO class_enrollments (id, class_id, student_user_id) VALUES ($1, $2, $3)`, "enr_s_"+suffix, classA, studentID)
	mustExec(`INSERT INTO parent_student_links (id, parent_user_id, student_user_id, relationship, is_primary) VALUES ($1, $2, $3, 'father', 1)`, "psl_s_"+suffix, parentID, studentID)
	mustExec(
		`INSERT INTO announcements (id, school_id, class_id, author_user_id, title_zh, title_en, body_zh, body_en, audience, priority, is_pinned, published_at)
		 VALUES ($1, $2, $3, $4, '初始标题', 'Init Title', '初始正文', 'Init Body', 'all', 'normal', 0, NOW())`,
		announcementID, schoolA, classA, homeroomID,
	)

	classRepo := repository.NewClassRepository(pool)
	authRepo := repository.NewAuthRepository(pool)
	commRepo := repository.NewCommunicationRepository(pool)
	ttRepo := repository.NewTimetableRepository(pool)
	attRepo := repository.NewAttendanceRepository(pool)

	commSvc := NewCommunicationService(commRepo, classRepo, authRepo)
	ttSvc := NewTimetableService(ttRepo, classRepo)
	attSvc := NewAttendanceService(attRepo, classRepo, authRepo)

	mkUser := func(id, schoolID, role string) *auth.AuthUser {
		return &auth.AuthUser{ID: id, SchoolID: schoolID, Role: role}
	}
	uHomeroom := mkUser(homeroomID, schoolA, "teacher")
	uSubject := mkUser(subjectTeacherID, schoolA, "teacher")
	uAssistant := mkUser(assistantID, schoolA, "teacher")
	uOther := mkUser(otherTeacherID, schoolA, "teacher")
	uCrossSchool := mkUser(crossSchoolTeacherID, schoolB, "teacher")
	uParent := mkUser(parentID, schoolA, "parent")

	// 1. 家校一对一私信（SendDirectMessage）：班主任、学科教师、助教均放行；非本班与跨校拦截 403
	for _, sender := range []*auth.AuthUser{uHomeroom, uSubject, uAssistant} {
		if _, err := commSvc.SendDirectMessage(ctx, sender, DirectMessageInput{
			RecipientID: studentID,
			StudentID:   &studentID,
			Subject:     "学习反馈",
			Body:        "请按时完成物理实验报告",
		}); err != nil {
			t.Errorf("协作者 %s 向本班学生发私信应成功，实际错误: %v", sender.ID, err)
		}
		if _, err := commSvc.SendDirectMessage(ctx, sender, DirectMessageInput{
			RecipientID: parentID,
			StudentID:   &studentID,
			Subject:     "家校沟通",
			Body:        "近期课堂表现良好",
		}); err != nil {
			t.Errorf("协作者 %s 向本班家长发私信应成功，实际错误: %v", sender.ID, err)
		}
	}
	for _, sender := range []*auth.AuthUser{uOther, uCrossSchool} {
		_, err := commSvc.SendDirectMessage(ctx, sender, DirectMessageInput{
			RecipientID: parentID,
			StudentID:   &studentID,
			Subject:     "越权测试",
			Body:        "不应放行",
		})
		assertAPIErrorStatus(t, err, http.StatusForbidden, "非本班/跨校教师私信拦截_"+sender.ID)
	}

	// 2. 班级公告协作管理（UpdateAnnouncement）：班主任与学科教师放行，助教/非本班/跨校拦截 403
	newTitle := "更新后的公告标题"
	for _, actor := range []*auth.AuthUser{uHomeroom, uSubject} {
		if _, err := commSvc.UpdateAnnouncement(ctx, actor, announcementID, UpdateAnnouncementInput{TitleZh: &newTitle}); err != nil {
			t.Errorf("角色 %s 协作编辑班级公告应成功，实际错误: %v", actor.ID, err)
		}
	}
	for _, actor := range []*auth.AuthUser{uAssistant, uOther, uCrossSchool} {
		_, err := commSvc.UpdateAnnouncement(ctx, actor, announcementID, UpdateAnnouncementInput{TitleZh: &newTitle})
		assertAPIErrorStatus(t, err, http.StatusForbidden, "公告管理分级拦截_"+actor.ID)
	}

	// 3. 批量排课保存（BulkSaveTimetableSlots）：班主任与学科教师放行，助教/非本班/跨校拦截 403
	makeBulkReq := func(startTime, endTime, subject string) TimetableBulkSaveInput {
		return TimetableBulkSaveInput{
			ReplaceClassIDs: []string{classA},
			Slots: []BulkTimetableSlotItem{
				{
					ClassID:       classA,
					TeacherUserID: subjectTeacherID,
					DayOfWeek:     "Mon",
					PeriodLabel:   "第1节",
					StartTime:     startTime,
					EndTime:       endTime,
					Subject:       subject,
					Room:          "物理实验室A",
				},
			},
		}
	}
	if _, err := ttSvc.BulkSaveTimetableSlots(ctx, uHomeroom, makeBulkReq("08:00", "08:45", "数学")); err != nil {
		t.Errorf("班主任批量排课应成功，实际错误: %v", err)
	}
	if _, err := ttSvc.BulkSaveTimetableSlots(ctx, uSubject, makeBulkReq("08:55", "09:40", "物理")); err != nil {
		t.Errorf("学科教师协作者批量排课应成功，实际错误: %v", err)
	}
	_, astErr := ttSvc.BulkSaveTimetableSlots(ctx, uAssistant, makeBulkReq("10:00", "10:45", "自习"))
	assertAPIErrorStatus(t, astErr, http.StatusForbidden, "助教越权批量排课拦截")
	_, othErr := ttSvc.BulkSaveTimetableSlots(ctx, uOther, makeBulkReq("10:00", "10:45", "语文"))
	assertAPIErrorStatus(t, othErr, http.StatusForbidden, "非本班教师批量排课拦截")
	_, xbErr := ttSvc.BulkSaveTimetableSlots(ctx, uCrossSchool, makeBulkReq("10:00", "10:45", "英语"))
	assertAPIErrorStatus(t, xbErr, http.StatusForbidden, "跨校教师批量排课拦截")

	// 4. 家长提交请假申请：验证班主任、学科教师、助教均收到待审批通知
	leaveDate := time.Now().UTC().AddDate(0, 0, 2).Format("2006-01-02")
	lr, err := attSvc.CreateParentLeaveRequest(ctx, uParent, studentID, CreateLeaveRequestInput{
		ClassID:      classA,
		LeaveType:    "sick",
		DurationSlot: "full_day",
		StartDate:    leaveDate,
		EndDate:      leaveDate,
		Reason:       "发烧就医请假一天",
	})
	if err != nil {
		t.Fatalf("CreateParentLeaveRequest 失败: %v", err)
	}

	rows, err := pool.Query(
		ctx,
		`SELECT user_id FROM notifications WHERE school_id = $1 AND target_entity_id = $2`,
		schoolA, lr.ID,
	)
	if err != nil {
		t.Fatalf("查询请假通知失败: %v", err)
	}
	defer rows.Close()
	notifiedUsers := make([]string, 0)
	for rows.Next() {
		var uid string
		if err := rows.Scan(&uid); err == nil {
			notifiedUsers = append(notifiedUsers, uid)
		}
	}
	for _, wantUID := range []string{homeroomID, subjectTeacherID, assistantID} {
		if !slices.Contains(notifiedUsers, wantUID) {
			t.Errorf("请假待审批通知遗漏协作者 %s，实际通知名单: %v", wantUID, notifiedUsers)
		}
	}
	for _, forbidUID := range []string{otherTeacherID, crossSchoolTeacherID} {
		if slices.Contains(notifiedUsers, forbidUID) {
			t.Errorf("请假待审批通知不应派发给非本班/外校教师 %s，实际通知名单: %v", forbidUID, notifiedUsers)
		}
	}
}
