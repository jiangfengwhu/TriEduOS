package repository

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
)

func TestComputeNormalizedScorePercent_除零防护与非百分制折算(t *testing.T) {
	if got := ComputeNormalizedScorePercent(80, 0); got != nil {
		t.Fatalf("maxScore=0 时应返回 nil 防止除零，实际得到 %v", *got)
	}
	if got := ComputeNormalizedScorePercent(80, -10); got != nil {
		t.Fatalf("maxScore<0 时应返回 nil 防止除零，实际得到 %v", *got)
	}
	got50 := ComputeNormalizedScorePercent(36, 50)
	if got50 == nil || *got50 != 72 {
		t.Fatalf("36/50 折合百分制应为 72，实际得到 %v", got50)
	}
	got100 := ComputeNormalizedScorePercent(85, 100)
	if got100 == nil || *got100 != 85 {
		t.Fatalf("85/100 折合百分制应为 85，实际得到 %v", got100)
	}
}

func TestApplyGradeThresholdAlert_成绩预警阈值判定(t *testing.T) {
	score72 := 72.0
	score80 := 80.0
	score85 := 85.0

	t.Run("学生与教师角色低于阈值时升级为 warning 并附加中英文低分预警前缀", func(t *testing.T) {
		for _, role := range []string{"student", "teacher"} {
			in := NotificationInput{
				Role:            role,
				Category:        "grade",
				Severity:        "info",
				Title:           "作业已批改：数学测验（36/50 分）",
				TitleEn:         "Assignment Graded: Math Quiz (36/50)",
				NormalizedScore: &score72,
			}
			got := applyGradeThresholdAlert(in, userNotifPrefRow{enableGrade: 1, gradeThreshold: 80})
			if got.Severity != "warning" {
				t.Fatalf("role=%s 低于阈值应升级为 warning，实际为 %q", role, got.Severity)
			}
			if !strings.HasPrefix(got.Title, lowScoreAlertPrefixZh) {
				t.Fatalf("role=%s 中文标题缺少低分预警前缀：%q", role, got.Title)
			}
			if !strings.HasPrefix(got.TitleEn, lowScoreAlertPrefixEn) {
				t.Fatalf("role=%s 英文标题缺少低分预警前缀：%q", role, got.TitleEn)
			}
		}
	})

	t.Run("家长角色低于阈值时禁止拼接低分预警前缀且保持 info 温和级别", func(t *testing.T) {
		in := NotificationInput{
			Role:            "parent",
			Category:        "grade",
			Severity:        "info",
			Title:           "孩子成长陪伴提醒：数学测验 发现可巩固方向",
			TitleEn:         "Growth Companion Note: Math Quiz — Focus Area Spotted",
			NormalizedScore: &score72,
		}
		got := applyGradeThresholdAlert(in, userNotifPrefRow{enableGrade: 1, gradeThreshold: 80})
		if got.Severity != "info" {
			t.Fatalf("家长角色低于阈值应保持 info，实际为 %q", got.Severity)
		}
		if strings.HasPrefix(got.Title, lowScoreAlertPrefixZh) || strings.Contains(got.Title, lowScoreAlertPrefixZh) {
			t.Fatalf("家长角色不应拼接中文低分预警前缀：%q", got.Title)
		}
		if strings.HasPrefix(got.TitleEn, lowScoreAlertPrefixEn) || strings.Contains(got.TitleEn, lowScoreAlertPrefixEn) {
			t.Fatalf("家长角色不应拼接英文低分预警前缀：%q", got.TitleEn)
		}
	})

	t.Run("等于或高于阈值时保持 info 且不加前缀", func(t *testing.T) {
		for _, sc := range []*float64{&score80, &score85} {
			in := NotificationInput{
				Category:        "grade",
				Severity:        "info",
				Title:           "孩子成绩更新：数学测验",
				TitleEn:         "Grade Update: Math Quiz",
				NormalizedScore: sc,
			}
			got := applyGradeThresholdAlert(in, userNotifPrefRow{enableGrade: 1, gradeThreshold: 80})
			if got.Severity != "info" {
				t.Fatalf("分数 %.1f 不低于阈值 80，应保持 info，实际为 %q", *sc, got.Severity)
			}
			if strings.HasPrefix(got.Title, lowScoreAlertPrefixZh) {
				t.Fatalf("不低于阈值时不应附加预警前缀：%q", got.Title)
			}
		}
	})

	t.Run("阈值为 0 或缺少折合分数或非成绩分类时跳过预警", func(t *testing.T) {
		cases := []struct {
			name string
			in   NotificationInput
			pref userNotifPrefRow
		}{
			{
				name: "grade_threshold 为 0",
				in:   NotificationInput{Category: "grade", Severity: "info", Title: "成绩", NormalizedScore: &score72},
				pref: userNotifPrefRow{enableGrade: 1, gradeThreshold: 0},
			},
			{
				name: "NormalizedScore 为 nil（如 maxScore<=0）",
				in:   NotificationInput{Category: "grade", Severity: "info", Title: "成绩", NormalizedScore: nil},
				pref: userNotifPrefRow{enableGrade: 1, gradeThreshold: 80},
			},
			{
				name: "非 grade 分类",
				in:   NotificationInput{Category: "announcement", Severity: "info", Title: "公告", NormalizedScore: &score72},
				pref: userNotifPrefRow{enableAnnouncement: 1, gradeThreshold: 80},
			},
		}
		for _, tc := range cases {
			got := applyGradeThresholdAlert(tc.in, tc.pref)
			if got.Severity != "info" {
				t.Fatalf("%s: 期望保持 info，实际为 %q", tc.name, got.Severity)
			}
			if strings.HasPrefix(got.Title, lowScoreAlertPrefixZh) {
				t.Fatalf("%s: 不应附加预警前缀，实际标题 %q", tc.name, got.Title)
			}
		}
	})
}

func TestDispatchNotifications_GradeThresholdAndQuietHours_PG(t *testing.T) {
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

	suffix := fmt.Sprintf("gth_%d", time.Now().UnixNano())
	schoolID := "sch_" + suffix
	parentAlertID := "usr_pa_" + suffix
	parentDisabledID := "usr_pd_" + suffix
	parentQuietID := "usr_pq_" + suffix

	t.Cleanup(func() {
		cCtx, cCancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cCancel()
		uids := []string{parentAlertID, parentDisabledID, parentQuietID}
		_, _ = pool.Exec(cCtx, `DELETE FROM notifications WHERE user_id = ANY($1)`, uids)
		_, _ = pool.Exec(cCtx, `DELETE FROM notification_preferences WHERE user_id = ANY($1)`, uids)
		_, _ = pool.Exec(cCtx, `DELETE FROM users WHERE id = ANY($1)`, uids)
		_, _ = pool.Exec(cCtx, `DELETE FROM schools WHERE id = $1`, schoolID)
	})

	if _, err := pool.Exec(ctx, `INSERT INTO schools (id, code, name, name_en) VALUES ($1, $2, '预警实验学校', 'Alert Lab School')`, schoolID, "code_"+suffix); err != nil {
		t.Fatalf("insert school: %v", err)
	}
	for _, uid := range []string{parentAlertID, parentDisabledID, parentQuietID} {
		if _, err := pool.Exec(ctx,
			`INSERT INTO users (id, school_id, email, display_name, display_name_en, role) VALUES ($1, $2, $3, '测试家长', 'Test Parent', 'parent')`,
			uid, schoolID, uid+"@test.edu",
		); err != nil {
			t.Fatalf("insert user %s: %v", uid, err)
		}
	}

	// 1) parentAlertID: 开启成绩通知，阈值 80，无免打扰
	// 2) parentDisabledID: 关闭成绩通知，阈值 80
	// 3) parentQuietID: 开启成绩通知，阈值 80，以当前校历时区时间为中心的前后 2 小时免打扰（避免 23:59 边界抖动）
	nowCST := time.Now().In(loadSchoolLocation(DefaultSchoolTimezone))
	activeQuietStart := nowCST.Add(-2 * time.Hour).Format("15:04")
	activeQuietEnd := nowCST.Add(2 * time.Hour).Format("15:04")
	if _, err := pool.Exec(ctx,
		`INSERT INTO notification_preferences (user_id, enable_grade_alerts, grade_threshold, quiet_hours_start, quiet_hours_end)
		 VALUES ($1, 1, 80, NULL, NULL),
		        ($2, 0, 80, NULL, NULL),
		        ($3, 1, 80, $4, $5)`,
		parentAlertID, parentDisabledID, parentQuietID, activeQuietStart, activeQuietEnd,
	); err != nil {
		t.Fatalf("insert notification_preferences: %v", err)
	}

	score72 := ComputeNormalizedScorePercent(36, 50) // 72% < 80
	score85 := ComputeNormalizedScorePercent(85, 100)
	scoreZeroMax := ComputeNormalizedScorePercent(10, 0) // nil，防除零

	DispatchNotifications(ctx, pool, []NotificationInput{
		{
			SchoolID: schoolID, UserID: parentAlertID, Role: "student",
			Category: "grade", Severity: "info",
			Title: "作业成绩更新：单元测验（36/50 分）", TitleEn: "Grade Update: Unit Quiz (36/50)",
			Body: "低分测试", BodyEn: "Low score test", NormalizedScore: score72,
		},
		{
			SchoolID: schoolID, UserID: parentAlertID, Role: "student",
			Category: "grade", Severity: "info",
			Title: "作业成绩更新：阶段测验（85/100 分）", TitleEn: "Grade Update: Stage Quiz (85/100)",
			Body: "高分测试", BodyEn: "High score test", NormalizedScore: score85,
		},
		{
			SchoolID: schoolID, UserID: parentAlertID, Role: "student",
			Category: "grade", Severity: "info",
			Title: "作业成绩更新：无满分项（10/0 分）", TitleEn: "Grade Update: Zero Max (10/0)",
			Body: "除零防护", BodyEn: "Divide by zero guard", NormalizedScore: scoreZeroMax,
		},
		{
			SchoolID: schoolID, UserID: parentDisabledID, Role: "parent",
			Category: "grade", Severity: "info",
			Title: "孩子成长陪伴提醒：已关闭开关", TitleEn: "Growth Companion Note: Disabled",
			Body: "不应派发", BodyEn: "Should skip", NormalizedScore: score72,
		},
		{
			SchoolID: schoolID, UserID: parentQuietID, Role: "parent",
			Category: "grade", Severity: "info",
			Title: "孩子成长陪伴提醒：免打扰低分", TitleEn: "Growth Companion Note: Quiet Low",
			Body: "免打扰测试", BodyEn: "Quiet test", NormalizedScore: score72,
		},
	})

	// 校验 parentAlertID：应有 3 条通知，36/50 为 warning 且带前缀，85/100 与 10/0 为 info 且不带前缀
	rows, err := pool.Query(ctx,
		`SELECT severity, title, title_en, is_silent FROM notifications WHERE user_id = $1`,
		parentAlertID,
	)
	if err != nil {
		t.Fatalf("query parentAlertID notifications: %v", err)
	}
	defer rows.Close()

	alertCount := 0
	warningFound, highScoreFound, zeroMaxFound := false, false, false
	for rows.Next() {
		var sev, title, titleEn string
		var isSilent int
		if err := rows.Scan(&sev, &title, &titleEn, &isSilent); err != nil {
			t.Fatalf("scan notification: %v", err)
		}
		alertCount++
		switch {
		case strings.Contains(title, "36/50"):
			warningFound = true
			if sev != "warning" {
				t.Fatalf("36/50（72%%）低于阈值 80，期望 severity=warning，实际=%q", sev)
			}
			if !strings.HasPrefix(title, lowScoreAlertPrefixZh) || !strings.HasPrefix(titleEn, lowScoreAlertPrefixEn) {
				t.Fatalf("36/50 标题应包含中英文低分预警前缀，实际 zh=%q en=%q", title, titleEn)
			}
		case strings.Contains(title, "85/100"):
			highScoreFound = true
			if sev != "info" || strings.HasPrefix(title, lowScoreAlertPrefixZh) {
				t.Fatalf("85/100 高于阈值 80，应保持 info 且无预警前缀，实际 sev=%q title=%q", sev, title)
			}
		case strings.Contains(title, "10/0"):
			zeroMaxFound = true
			if sev != "info" || strings.HasPrefix(title, lowScoreAlertPrefixZh) {
				t.Fatalf("maxScore=0 应跳过阈值判定并保持 info，实际 sev=%q title=%q", sev, title)
			}
		}
	}
	if alertCount != 3 || !warningFound || !highScoreFound || !zeroMaxFound {
		t.Fatalf("parentAlertID 通知数量或匹配异常：count=%d warn=%v high=%v zeroMax=%v", alertCount, warningFound, highScoreFound, zeroMaxFound)
	}

	// 校验 parentDisabledID：关闭成绩开关时不得派发任何通知
	var disabledCount int
	if err := pool.QueryRow(ctx, `SELECT COUNT(*) FROM notifications WHERE user_id = $1`, parentDisabledID).Scan(&disabledCount); err != nil {
		t.Fatalf("query parentDisabledID count: %v", err)
	}
	if disabledCount != 0 {
		t.Fatalf("enable_grade_alerts=0 时不应派发通知，实际=%d", disabledCount)
	}

	// 校验 parentQuietID：家长角色免打扰时段内保持 info、无低分预警前缀，且 is_silent=1
	var quietSev, quietTitle string
	var quietSilent int
	if err := pool.QueryRow(ctx, `SELECT severity, title, is_silent FROM notifications WHERE user_id = $1 LIMIT 1`, parentQuietID).Scan(&quietSev, &quietTitle, &quietSilent); err != nil {
		t.Fatalf("query parentQuietID notification: %v", err)
	}
	if quietSev != "info" || strings.HasPrefix(quietTitle, lowScoreAlertPrefixZh) || quietSilent != 1 {
		t.Fatalf("家长免打扰时段低分通知期望 severity=info, 无低分预警前缀, is_silent=1，实际 sev=%q title=%q silent=%d", quietSev, quietTitle, quietSilent)
	}
}

func TestPrepareDispatchedNotifications_无持久化偏好时按默认75分阈值触发预警(t *testing.T) {
	now := time.Date(2026, 12, 26, 10, 0, 0, 0, time.UTC)
	score74 := 74.0
	score75 := 75.0
	score80 := 80.0
	score88 := 88.0
	quietStart := "00:00"
	quietEnd := "23:59"

	prefsByUser := map[string]userNotifPrefRow{
		// 自定义阈值 85
		"usr_custom_85": {
			enableGrade:        1,
			gradeThreshold:     85,
			enableAssignment:   1,
			enableAnnouncement: 1,
			enableAttendance:   1,
			enableMessage:      1,
			enableAgent:        1,
		},
		// 关闭成绩提醒
		"usr_disabled": {
			enableGrade:        0,
			gradeThreshold:     75,
			enableAssignment:   1,
			enableAnnouncement: 1,
			enableAttendance:   1,
			enableMessage:      1,
			enableAgent:        1,
		},
		// 开启免打扰
		"usr_quiet": {
			enableGrade:        1,
			gradeThreshold:     75,
			enableAssignment:   1,
			enableAnnouncement: 1,
			enableAttendance:   1,
			enableMessage:      1,
			enableAgent:        1,
			quietStart:         &quietStart,
			quietEnd:           &quietEnd,
		},
	}

	items := []NotificationInput{
		// 未入库偏好用户：74 分 < 默认 75 分 -> 升级 warning 并加中英文前缀
		{
			UserID: "usr_default_new", Category: "grade", Severity: "info",
			Title: "孩子成绩更新：单元测验（74/100）", TitleEn: "Grade Update: Unit Quiz (74/100)",
			NormalizedScore: &score74,
		},
		// 未入库偏好用户：75 分 == 默认 75 分 -> 保持 info 无前缀
		{
			UserID: "usr_default_new", Category: "grade", Severity: "info",
			Title: "孩子成绩更新：随堂测验（75/100）", TitleEn: "Grade Update: Class Quiz (75/100)",
			NormalizedScore: &score75,
		},
		// 未入库偏好用户：88 分 > 默认 75 分 -> 保持 info 无前缀
		{
			UserID: "usr_default_new", Category: "grade", Severity: "info",
			Title: "孩子成绩更新：期中测验（88/100）", TitleEn: "Grade Update: Midterm (88/100)",
			NormalizedScore: &score88,
		},
		// 自定义阈值 85：80 分 < 85 -> 升级 warning
		{
			UserID: "usr_custom_85", Category: "grade", Severity: "info",
			Title: "孩子成绩更新：数学测验（80/100）", TitleEn: "Grade Update: Math Quiz (80/100)",
			NormalizedScore: &score80,
		},
		// 关闭成绩提醒：不应派发
		{
			UserID: "usr_disabled", Category: "grade", Severity: "info",
			Title: "孩子成绩更新：应被过滤（74/100）", TitleEn: "Grade Update: Filtered (74/100)",
			NormalizedScore: &score74,
		},
		// 免打扰用户：74 分 < 75 -> 升级 warning 且 isSilent=1
		{
			UserID: "usr_quiet", Category: "grade", Severity: "info",
			Title: "孩子成绩更新：静默预警（74/100）", TitleEn: "Grade Update: Quiet Alert (74/100)",
			NormalizedScore: &score74,
		},
	}

	got := prepareDispatchedNotifications(items, prefsByUser, now)
	if len(got) != 5 {
		t.Fatalf("期望派发 5 条通知（关闭开关用户被过滤），实际=%d", len(got))
	}

	// 1) 未保存偏好用户 74 分 -> 默认 75 分触发预警
	if got[0].item.Severity != "warning" ||
		!strings.HasPrefix(got[0].item.Title, lowScoreAlertPrefixZh) ||
		!strings.HasPrefix(got[0].item.TitleEn, lowScoreAlertPrefixEn) ||
		got[0].isSilent != 0 {
		t.Fatalf("未保存偏好用户 74 分应按默认 75 分触发 warning+前缀且非静默，实际=%+v", got[0])
	}

	// 2) 未保存偏好用户 75 分 -> 不触发预警
	if got[1].item.Severity != "info" ||
		strings.HasPrefix(got[1].item.Title, lowScoreAlertPrefixZh) ||
		strings.HasPrefix(got[1].item.TitleEn, lowScoreAlertPrefixEn) {
		t.Fatalf("未保存偏好用户 75 分不应触发预警，实际=%+v", got[1])
	}

	// 3) 未保存偏好用户 88 分 -> 不触发预警
	if got[2].item.Severity != "info" || strings.HasPrefix(got[2].item.Title, lowScoreAlertPrefixZh) {
		t.Fatalf("未保存偏好用户 88 分不应触发预警，实际=%+v", got[2])
	}

	// 4) 自定义阈值 85 用户 80 分 -> 触发预警
	if got[3].item.Severity != "warning" || !strings.HasPrefix(got[3].item.Title, lowScoreAlertPrefixZh) {
		t.Fatalf("自定义阈值 85 用户 80 分应触发预警，实际=%+v", got[3])
	}

	// 5) 免打扰用户 74 分 -> 触发预警且静默
	if got[4].item.Severity != "warning" || got[4].isSilent != 1 {
		t.Fatalf("免打扰用户 74 分应触发 warning 且 isSilent=1，实际=%+v", got[4])
	}
}

func TestDispatchNotifications_DefaultPreferencesFallback_PG(t *testing.T) {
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

	suffix := fmt.Sprintf("defpref_%d", time.Now().UnixNano())
	schoolID := "sch_" + suffix
	parentNoPrefID := "usr_nopref_" + suffix

	t.Cleanup(func() {
		cCtx, cCancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cCancel()
		_, _ = pool.Exec(cCtx, `DELETE FROM notifications WHERE user_id = $1`, parentNoPrefID)
		_, _ = pool.Exec(cCtx, `DELETE FROM users WHERE id = $1`, parentNoPrefID)
		_, _ = pool.Exec(cCtx, `DELETE FROM schools WHERE id = $1`, schoolID)
	})

	if _, err := pool.Exec(ctx, `INSERT INTO schools (id, code, name, name_en) VALUES ($1, $2, '默认偏好学校', 'Default Pref School')`, schoolID, "code_"+suffix); err != nil {
		t.Fatalf("insert school: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO users (id, school_id, email, display_name, display_name_en, role) VALUES ($1, $2, $3, '新家长', 'New Parent', 'parent')`,
		parentNoPrefID, schoolID, parentNoPrefID+"@test.edu",
	); err != nil {
		t.Fatalf("insert user: %v", err)
	}

	// 注意：不向 notification_preferences 写入任何行，验证回退 DefaultNotificationPreferences (75)
	score70 := ComputeNormalizedScorePercent(35, 50) // 70% < 75
	score75 := ComputeNormalizedScorePercent(75, 100)

	DispatchNotifications(ctx, pool, []NotificationInput{
		{
			SchoolID: schoolID, UserID: parentNoPrefID, Role: "student",
			Category: "grade", Severity: "info",
			Title: "作业成绩更新：数学测验（35/50 分）", TitleEn: "Grade Update: Math Quiz (35/50)",
			Body: "低分测试", BodyEn: "Low score", NormalizedScore: score70,
		},
		{
			SchoolID: schoolID, UserID: parentNoPrefID, Role: "student",
			Category: "grade", Severity: "info",
			Title: "作业成绩更新：语文测验（75/100 分）", TitleEn: "Grade Update: Chinese Quiz (75/100)",
			Body: "达标测试", BodyEn: "At threshold", NormalizedScore: score75,
		},
	})

	rows, err := pool.Query(ctx, `SELECT severity, title, title_en, is_silent FROM notifications WHERE user_id = $1`, parentNoPrefID)
	if err != nil {
		t.Fatalf("query notifications: %v", err)
	}
	defer rows.Close()

	count := 0
	for rows.Next() {
		var sev, title, titleEn string
		var isSilent int
		if err := rows.Scan(&sev, &title, &titleEn, &isSilent); err != nil {
			t.Fatalf("scan: %v", err)
		}
		count++
		if strings.Contains(title, "35/50") {
			if sev != "warning" || !strings.HasPrefix(title, lowScoreAlertPrefixZh) || !strings.HasPrefix(titleEn, lowScoreAlertPrefixEn) || isSilent != 0 {
				t.Fatalf("无偏好行用户 35/50(70%%) 应按默认 75 分升级 warning 并带前缀，实际 sev=%q title=%q titleEn=%q silent=%d", sev, title, titleEn, isSilent)
			}
		} else if strings.Contains(title, "75/100") {
			if sev != "info" || strings.HasPrefix(title, lowScoreAlertPrefixZh) {
				t.Fatalf("无偏好行用户 75/100 应保持 info 且无前缀，实际 sev=%q title=%q", sev, title)
			}
		}
	}
	if count != 2 {
		t.Fatalf("期望写入 2 条通知，实际=%d", count)
	}
}
