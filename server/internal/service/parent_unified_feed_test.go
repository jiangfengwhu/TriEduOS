package service

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

func TestIsBelowGradeThreshold_阈值与除零边界(t *testing.T) {
	if isBelowGradeThreshold(50, 0, 80) {
		t.Fatal("maxScore=0 时应安全返回 false，禁止除零")
	}
	if isBelowGradeThreshold(50, -5, 80) {
		t.Fatal("maxScore<0 时应安全返回 false")
	}
	if isBelowGradeThreshold(50, 100, 0) {
		t.Fatal("threshold=0 时应返回 false")
	}
	if !isBelowGradeThreshold(36, 50, 80) {
		t.Fatal("36/50（72%）低于阈值 80，应返回 true")
	}
	if isBelowGradeThreshold(40, 50, 80) {
		t.Fatal("40/50（80%）等于阈值 80，应返回 false")
	}
	if isBelowGradeThreshold(85, 100, 80) {
		t.Fatal("85/100（85%）高于阈值 80，应返回 false")
	}
}

func TestGetUnifiedParentFeed_非家长角色鉴权拦截(t *testing.T) {
	svc := NewCommunicationService(repository.NewCommunicationRepository(nil), nil, nil)
	for _, role := range []string{"student", "teacher", "admin"} {
		_, err := svc.GetUnifiedParentFeed(context.Background(), &auth.AuthUser{
			ID:       "usr_non_parent",
			SchoolID: "sch_1",
			Role:     role,
		})
		if err == nil {
			t.Fatalf("角色 %s 访问 GetUnifiedParentFeed 应被拒绝", role)
		}
	}
}

func TestGetUnifiedParentFeed_越权隔离公告去重与成绩阈值标记_PG(t *testing.T) {
	dsn := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL 未设置，跳过 PostgreSQL 集成测试")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatalf("pgxpool.New: %v", err)
	}
	defer pool.Close()

	migDir := filepath.Join("..", "..", "migrations")
	if _, err := db.RunMigrations(ctx, pool, migDir); err != nil {
		t.Fatalf("RunMigrations: %v", err)
	}

	suffix := fmt.Sprintf("puf_%d", time.Now().UnixNano())
	schoolID := "sch_" + suffix
	teacherID := "usr_t_" + suffix
	parentID := "usr_p_" + suffix
	childAID := "usr_ca_" + suffix
	childBID := "usr_cb_" + suffix
	strangerID := "usr_st_" + suffix
	class1ID := "cls1_" + suffix
	class2ID := "cls2_" + suffix
	course1ID := "crs1_" + suffix
	course2ID := "crs2_" + suffix
	asgLowID := "asg_low_" + suffix
	asgHighID := "asg_high_" + suffix
	asgTodoID := "asg_todo_" + suffix
	asgStrangerID := "asg_str_" + suffix
	annSchoolID := "ann_sch_" + suffix
	annClass1ID := "ann_c1_" + suffix

	t.Cleanup(func() {
		cCtx, cCancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cCancel()
		_, _ = pool.Exec(cCtx, `DELETE FROM announcements WHERE id = ANY($1)`, []string{annSchoolID, annClass1ID})
		_, _ = pool.Exec(cCtx, `DELETE FROM submissions WHERE assignment_id = ANY($1)`, []string{asgLowID, asgHighID, asgTodoID, asgStrangerID})
		_, _ = pool.Exec(cCtx, `DELETE FROM assignments WHERE id = ANY($1)`, []string{asgLowID, asgHighID, asgTodoID, asgStrangerID})
		_, _ = pool.Exec(cCtx, `DELETE FROM attendance_records WHERE student_user_id = ANY($1)`, []string{childAID, childBID, strangerID})
		_, _ = pool.Exec(cCtx, `DELETE FROM notification_preferences WHERE user_id = $1`, parentID)
		_, _ = pool.Exec(cCtx, `DELETE FROM subjects_courses WHERE id = ANY($1)`, []string{course1ID, course2ID})
		_, _ = pool.Exec(cCtx, `DELETE FROM parent_student_links WHERE parent_user_id = $1`, parentID)
		_, _ = pool.Exec(cCtx, `DELETE FROM class_enrollments WHERE class_id = ANY($1)`, []string{class1ID, class2ID})
		_, _ = pool.Exec(cCtx, `DELETE FROM grades_classes WHERE id = ANY($1)`, []string{class1ID, class2ID})
		_, _ = pool.Exec(cCtx, `DELETE FROM users WHERE id = ANY($1)`, []string{teacherID, parentID, childAID, childBID, strangerID})
		_, _ = pool.Exec(cCtx, `DELETE FROM schools WHERE id = $1`, schoolID)
	})

	if _, err := pool.Exec(ctx, `INSERT INTO schools (id, code, name, name_en) VALUES ($1, $2, '多孩实验学校', 'Multi Child School')`, schoolID, "code_"+suffix); err != nil {
		t.Fatalf("insert school: %v", err)
	}
	for _, u := range []struct{ id, role, zh, en string }{
		{teacherID, "teacher", "林老师", "Ms. Lin"},
		{parentID, "parent", "张爸爸", "Mr. Zhang"},
		{childAID, "student", "张宇涵", "Yuhan Zhang"},
		{childBID, "student", "张宇轩", "Yuxuan Zhang"},
		{strangerID, "student", "同班陌生学生", "Unlinked Classmate"},
	} {
		if _, err := pool.Exec(ctx,
			`INSERT INTO users (id, school_id, email, display_name, display_name_en, role) VALUES ($1, $2, $3, $4, $5, $6)`,
			u.id, schoolID, u.id+"@test.edu", u.zh, u.en, u.role,
		); err != nil {
			t.Fatalf("insert user %s: %v", u.id, err)
		}
	}

	if _, err := pool.Exec(ctx,
		`INSERT INTO grades_classes (id, school_id, stage, grade_level, class_name, class_name_en, subject, academic_year, homeroom_teacher_id)
		 VALUES ($1, $3, 'middle', 8, '八年级1班', 'Grade 8 Class 1', '数学', '2025-2026', $4),
		        ($2, $3, 'elementary', 5, '五年级2班', 'Grade 5 Class 2', '语文', '2025-2026', $4)`,
		class1ID, class2ID, schoolID, teacherID,
	); err != nil {
		t.Fatalf("insert classes: %v", err)
	}
	// childA 与 stranger 同在 class1，childB 在 class2
	if _, err := pool.Exec(ctx,
		`INSERT INTO class_enrollments (id, class_id, student_user_id)
		 VALUES ($1, $4, $6), ($2, $5, $7), ($3, $4, $8)`,
		"ce1_"+suffix, "ce2_"+suffix, "ce3_"+suffix, class1ID, class2ID, childAID, childBID, strangerID,
	); err != nil {
		t.Fatalf("insert enrollments: %v", err)
	}
	// parent 仅绑定 childA 与 childB，未绑定 stranger
	if _, err := pool.Exec(ctx,
		`INSERT INTO parent_student_links (id, parent_user_id, student_user_id, relationship)
		 VALUES ($1, $3, $4, 'father'), ($2, $3, $5, 'father')`,
		"psl1_"+suffix, "psl2_"+suffix, parentID, childAID, childBID,
	); err != nil {
		t.Fatalf("insert parent_student_links: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO subjects_courses (id, school_id, class_id, teacher_user_id, code, name_zh, name_en, stage)
		 VALUES ($1, $3, $4, $6, $7, '数学', 'Math', 'middle'),
		        ($2, $3, $5, $6, $8, '语文', 'Chinese', 'elementary')`,
		course1ID, course2ID, schoolID, class1ID, class2ID, teacherID, "M_"+suffix, "C_"+suffix,
	); err != nil {
		t.Fatalf("insert courses: %v", err)
	}

	// 配置家长成绩预警阈值为 80
	if _, err := pool.Exec(ctx,
		`INSERT INTO notification_preferences (user_id, enable_grade_alerts, grade_threshold) VALUES ($1, 1, 80)`,
		parentID,
	); err != nil {
		t.Fatalf("insert notification_preferences: %v", err)
	}

	now := time.Now().UTC()
	todayStr := now.Format("2006-01-02")

	// 插入考勤记录（含未绑定同班同学的缺勤记录，验证不越权泄露）
	if _, err := pool.Exec(ctx,
		`INSERT INTO attendance_records (id, class_id, student_user_id, record_date, status, note_zh, note_en, recorded_by)
		 VALUES ($1, $4, $6, $9, 'present', '', '', $10),
		        ($2, $5, $7, $9, 'late', '迟到5分钟', 'Late 5m', $10),
		        ($3, $4, $8, $9, 'absent', '陌生学生缺勤', 'Stranger absent', $10)`,
		"att1_"+suffix, "att2_"+suffix, "att3_"+suffix,
		class1ID, class2ID, childAID, childBID, strangerID, todayStr, teacherID,
	); err != nil {
		t.Fatalf("insert attendance_records: %v", err)
	}

	// 插入作业：
	// 1) asgLowID (class1, max=50): childA 得 36/50 (72% < 80%) -> 触发低分预警 rose + low_score
	// 2) asgHighID (class2, max=100): childB 得 85/100 (85% >= 80%) -> 保持 emerald，无 actionHint
	// 3) asgTodoID (class1, pending): childA 待完成作业
	// 4) asgStrangerID (class1, targeted strictly to strangerID): 不得出现在家长聚合流中
	if _, err := pool.Exec(ctx,
		`INSERT INTO assignments (id, class_id, course_id, teacher_user_id, title_zh, title_en, assignment_type, due_at, max_score, status, target_student_ids_json)
		 VALUES ($1, $5, $7, $9, '函数小测', 'Function Quiz', 'quiz', $10, 50, 'published', '[]'),
		        ($2, $6, $8, $9, '古诗默写', 'Poetry Quiz', 'quiz', $10, 100, 'published', '[]'),
		        ($3, $5, $7, $9, '今晚几何练习', 'Geometry Practice', 'homework', $11, 100, 'published', '[]'),
		        ($4, $5, $7, $9, '陌生人定向作业', 'Stranger Targeted', 'homework', $11, 100, 'published', $12)`,
		asgLowID, asgHighID, asgTodoID, asgStrangerID,
		class1ID, class2ID, course1ID, course2ID, teacherID,
		now.Add(-2*time.Hour), now.Add(4*time.Hour), fmt.Sprintf(`["%s"]`, strangerID),
	); err != nil {
		t.Fatalf("insert assignments: %v", err)
	}

	if _, err := pool.Exec(ctx,
		`INSERT INTO submissions (id, assignment_id, student_user_id, content, score, status, submitted_at, graded_at)
		 VALUES ($1, $4, $7, 'ans', 36, 'graded', $10, $10),
		        ($2, $5, $8, 'ans', 85, 'graded', $10, $10),
		        ($3, $6, $9, 'ans', 10, 'graded', $10, $10)`,
		"sub1_"+suffix, "sub2_"+suffix, "sub3_"+suffix,
		asgLowID, asgHighID, asgStrangerID, childAID, childBID, strangerID, now.Add(-1*time.Hour),
	); err != nil {
		t.Fatalf("insert submissions: %v", err)
	}

	// 插入 1 条全校公告（class_id IS NULL）+ 1 条 class1 班级公告
	if _, err := pool.Exec(ctx,
		`INSERT INTO announcements (id, school_id, class_id, author_user_id, title_zh, title_en, body_zh, body_en, audience, priority, published_at)
		 VALUES ($1, $3, NULL, $4, '全校秋季运动会通知', 'School Sports Day', '全校参加', 'All students', 'all', 'normal', $5),
		        ($2, $3, $6, $4, '八年级1班家长会', 'G8C1 Parent Meeting', '周五晚召开', 'Friday evening', 'parents', 'urgent', $5)`,
		annSchoolID, annClass1ID, schoolID, teacherID, now.Add(-30*time.Minute), class1ID,
	); err != nil {
		t.Fatalf("insert announcements: %v", err)
	}

	svc := NewCommunicationService(repository.NewCommunicationRepository(pool), nil, nil)
	parentUser := &auth.AuthUser{ID: parentID, SchoolID: schoolID, Role: "parent"}

	feed, err := svc.GetUnifiedParentFeed(ctx, parentUser)
	if err != nil {
		t.Fatalf("GetUnifiedParentFeed 失败: %v", err)
	}

	// 1. 校验子女列表严格为 2 人且无陌生学生
	children := feed["children"].([]map[string]any)
	if len(children) != 2 {
		t.Fatalf("期望返回 2 名绑定子女，实际=%d", len(children))
	}

	// 2. 校验全校公告去重（在 announcements 和 timeline 中均仅出现 1 次）
	anns := feed["announcements"].([]repository.AnnouncementItem)
	schoolAnnCount := 0
	for _, a := range anns {
		if a.ID == annSchoolID {
			schoolAnnCount++
		}
	}
	if schoolAnnCount != 1 {
		t.Fatalf("全校公告在 announcements 中应去重为 1 条，实际=%d", schoolAnnCount)
	}

	// 3. 校验时间线：无陌生学生数据、全校公告去重、元数据完整、36/50 标记 rose+low_score、85/100 保持 emerald
	timeline := feed["timeline"].([]map[string]any)
	tlSchoolAnnCount := 0
	foundLowScore, foundHighScore := false, false
	for _, ev := range timeline {
		if sid, _ := ev["studentId"].(string); sid == strangerID {
			t.Fatalf("越权泄露：时间线包含未绑定同班同学 %s 的数据", strangerID)
		}
		if title, _ := ev["titleZh"].(string); strings.Contains(title, "陌生人") {
			t.Fatalf("越权泄露：时间线包含未绑定学生的定向作业 %q", title)
		}
		if aid, _ := ev["announcementId"].(string); aid == annSchoolID {
			tlSchoolAnnCount++
		}
		if ev["type"] == "grade" {
			if ev["studentId"] == "" || ev["childName"] == "" || ev["className"] == "" {
				t.Fatalf("成绩时间线缺少子女/班级归属元数据: %+v", ev)
			}
			if ev["titleZh"] == "函数小测" {
				foundLowScore = true
				if ev["tone"] != "rose" || ev["actionHint"] != "low_score" {
					t.Fatalf("36/50 低于阈值 80，期望 tone=rose 且 actionHint=low_score，实际 tone=%v actionHint=%v", ev["tone"], ev["actionHint"])
				}
			}
			if ev["titleZh"] == "古诗默写" {
				foundHighScore = true
				if ev["tone"] != "emerald" || ev["actionHint"] != nil {
					t.Fatalf("85/100 高于阈值 80，期望 tone=emerald 且无 actionHint，实际 tone=%v actionHint=%v", ev["tone"], ev["actionHint"])
				}
			}
		}
	}
	if tlSchoolAnnCount != 1 {
		t.Fatalf("全校公告在 timeline 中应去重为 1 条，实际=%d", tlSchoolAnnCount)
	}
	if !foundLowScore || !foundHighScore {
		t.Fatalf("聚合时间线未找到预期的两条成绩动态: foundLowScore=%v foundHighScore=%v", foundLowScore, foundHighScore)
	}

	// 4. 校验今日待办作业不含陌生人定向作业且包含子女/班级归属
	todos := feed["todayTodoAssignments"].([]map[string]any)
	foundTodo := false
	for _, td := range todos {
		if td["studentId"] == strangerID || td["id"] == asgStrangerID {
			t.Fatalf("越权泄露：待办作业包含未绑定学生数据 %+v", td)
		}
		if td["id"] == asgTodoID && td["studentId"] == childAID {
			foundTodo = true
			if td["childName"] != "张宇涵" || td["className"] != "八年级1班" {
				t.Fatalf("待办作业缺少子女或班级名称：%v / %v", td["childName"], td["className"])
			}
		}
	}
	if !foundTodo {
		t.Fatalf("未在 todayTodoAssignments 中找到 childA 的待办作业 %s", asgTodoID)
	}

	// 5. 校验单孩 GetChildHub 同样执行 grade_threshold 标记
	hubA, err := svc.GetChildHub(ctx, parentUser, childAID)
	if err != nil {
		t.Fatalf("GetChildHub(childA) 失败: %v", err)
	}
	hubALowMarked := false
	for _, ev := range hubA["timeline"].([]map[string]any) {
		if ev["titleZh"] == "函数小测" {
			if ev["tone"] == "rose" && ev["actionHint"] == "low_score" {
				hubALowMarked = true
			}
		}
	}
	if !hubALowMarked {
		t.Fatal("GetChildHub 未将低于阈值 80 的 36/50 成绩标记为 tone=rose 与 actionHint=low_score")
	}

	hubB, err := svc.GetChildHub(ctx, parentUser, childBID)
	if err != nil {
		t.Fatalf("GetChildHub(childB) 失败: %v", err)
	}
	for _, ev := range hubB["timeline"].([]map[string]any) {
		if ev["titleZh"] == "古诗默写" {
			if ev["tone"] != "emerald" || ev["actionHint"] != nil {
				t.Fatalf("GetChildHub 对高于阈值的 85/100 成绩应保持 emerald 且无 actionHint，实际 tone=%v actionHint=%v", ev["tone"], ev["actionHint"])
			}
		}
	}
}
