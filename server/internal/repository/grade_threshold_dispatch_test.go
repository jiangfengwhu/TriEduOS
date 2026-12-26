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

	t.Run("低于阈值时升级为 warning 并附加中英文低分预警前缀", func(t *testing.T) {
		in := NotificationInput{
			Category:        "grade",
			Severity:        "info",
			Title:           "孩子成绩更新：数学测验（36/50 分）",
			TitleEn:         "Grade Update: Math Quiz (36/50)",
			NormalizedScore: &score72,
		}
		got := applyGradeThresholdAlert(in, userNotifPrefRow{enableGrade: 1, gradeThreshold: 80})
		if got.Severity != "warning" {
			t.Fatalf("低于阈值应升级为 warning，实际为 %q", got.Severity)
		}
		if !strings.HasPrefix(got.Title, lowScoreAlertPrefixZh) {
			t.Fatalf("中文标题缺少低分预警前缀：%q", got.Title)
		}
		if !strings.HasPrefix(got.TitleEn, lowScoreAlertPrefixEn) {
			t.Fatalf("英文标题缺少低分预警前缀：%q", got.TitleEn)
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
	// 3) parentQuietID: 开启成绩通知，阈值 80，全天免打扰（00:00-23:59）
	if _, err := pool.Exec(ctx,
		`INSERT INTO notification_preferences (user_id, enable_grade_alerts, grade_threshold, quiet_hours_start, quiet_hours_end)
		 VALUES ($1, 1, 80, NULL, NULL),
		        ($2, 0, 80, NULL, NULL),
		        ($3, 1, 80, '00:00', '23:59')`,
		parentAlertID, parentDisabledID, parentQuietID,
	); err != nil {
		t.Fatalf("insert notification_preferences: %v", err)
	}

	score72 := ComputeNormalizedScorePercent(36, 50) // 72% < 80
	score85 := ComputeNormalizedScorePercent(85, 100)
	scoreZeroMax := ComputeNormalizedScorePercent(10, 0) // nil，防除零

	DispatchNotifications(ctx, pool, []NotificationInput{
		{
			SchoolID: schoolID, UserID: parentAlertID, Role: "parent",
			Category: "grade", Severity: "info",
			Title: "孩子成绩更新：单元测验（36/50 分）", TitleEn: "Grade Update: Unit Quiz (36/50)",
			Body: "低分测试", BodyEn: "Low score test", NormalizedScore: score72,
		},
		{
			SchoolID: schoolID, UserID: parentAlertID, Role: "parent",
			Category: "grade", Severity: "info",
			Title: "孩子成绩更新：阶段测验（85/100 分）", TitleEn: "Grade Update: Stage Quiz (85/100)",
			Body: "高分测试", BodyEn: "High score test", NormalizedScore: score85,
		},
		{
			SchoolID: schoolID, UserID: parentAlertID, Role: "parent",
			Category: "grade", Severity: "info",
			Title: "孩子成绩更新：无满分项（10/0 分）", TitleEn: "Grade Update: Zero Max (10/0)",
			Body: "除零防护", BodyEn: "Divide by zero guard", NormalizedScore: scoreZeroMax,
		},
		{
			SchoolID: schoolID, UserID: parentDisabledID, Role: "parent",
			Category: "grade", Severity: "info",
			Title: "孩子成绩更新：已关闭开关（50/100 分）", TitleEn: "Grade Update: Disabled (50/100)",
			Body: "不应派发", BodyEn: "Should skip", NormalizedScore: score72,
		},
		{
			SchoolID: schoolID, UserID: parentQuietID, Role: "parent",
			Category: "grade", Severity: "info",
			Title: "孩子成绩更新：免打扰低分（36/50 分）", TitleEn: "Grade Update: Quiet Low (36/50)",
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

	// 校验 parentQuietID：免打扰时段内仍升级为 warning，但 is_silent=1
	var quietSev, quietTitle string
	var quietSilent int
	if err := pool.QueryRow(ctx, `SELECT severity, title, is_silent FROM notifications WHERE user_id = $1 LIMIT 1`, parentQuietID).Scan(&quietSev, &quietTitle, &quietSilent); err != nil {
		t.Fatalf("query parentQuietID notification: %v", err)
	}
	if quietSev != "warning" || !strings.HasPrefix(quietTitle, lowScoreAlertPrefixZh) || quietSilent != 1 {
		t.Fatalf("免打扰时段低分通知期望 severity=warning, prefix=【低分预警】, is_silent=1，实际 sev=%q title=%q silent=%d", quietSev, quietTitle, quietSilent)
	}
}
