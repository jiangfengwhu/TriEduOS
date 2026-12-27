package service

import (
	"strings"
	"testing"
)

func TestBuildParentLowAnxietyGradeNotification_AllBandsAndFallbacks(t *testing.T) {
	t.Run("低分带知识点与评语时输出温和标题与三段式伴学建议且无裸分和低分预警", func(t *testing.T) {
		got := BuildParentLowAnxietyGradeNotification(ParentGradeNotificationInput{
			EventKind:       "graded",
			TitleZh:         "二次函数单元测验",
			TitleEn:         "Quadratic Functions Quiz",
			Score:           52,
			MaxScore:        100,
			Feedback:        "计算步骤有进步，顶点式配方再巩固一下",
			KnowledgePoints: []string{"二次函数顶点式", "配方法", "二次函数顶点式"},
			Subject:         "数学",
		})
		if strings.Contains(got.TitleZh, "【低分预警】") || strings.Contains(got.TitleZh, "52/100") {
			t.Fatalf("家长中文标题不应包含低分预警或裸分冲击：%q", got.TitleZh)
		}
		if strings.Contains(got.TitleEn, "[Low Score Alert]") || strings.Contains(got.TitleEn, "52/100") {
			t.Fatalf("家长英文标题不应包含低分预警或裸分冲击：%q", got.TitleEn)
		}
		for _, want := range []string{"亮点肯定：", "关注知识点：二次函数顶点式、配方法", "老师寄语：", "家庭微建议："} {
			if !strings.Contains(got.BodyZh, want) {
				t.Fatalf("家长中文正文缺少 %q，实际=%q", want, got.BodyZh)
			}
		}
		for _, want := range []string{"Highlight:", "Focus concept: 二次函数顶点式, 配方法", "Teacher note:", "Home micro-tip:"} {
			if !strings.Contains(got.BodyEn, want) {
				t.Fatalf("家长英文正文缺少 %q，实际=%q", want, got.BodyEn)
			}
		}
	})

	t.Run("高分无知识点时仍输出亮点肯定与小老师微建议", func(t *testing.T) {
		got := BuildParentLowAnxietyGradeNotification(ParentGradeNotificationInput{
			EventKind: "released",
			TitleZh:   "英语阅读理解",
			TitleEn:   "English Reading",
			Score:     94,
			MaxScore:  100,
			Subject:   "英语",
		})
		if !strings.Contains(got.TitleZh, "表现亮眼") {
			t.Fatalf("高分标题应呈现正向鼓励，实际=%q", got.TitleZh)
		}
		if !strings.Contains(got.BodyZh, "亮点肯定：") || !strings.Contains(got.BodyZh, "关注方向：") || !strings.Contains(got.BodyZh, "家庭微建议：") {
			t.Fatalf("高分正文缺少三段式结构：%q", got.BodyZh)
		}
	})

	t.Run("maxScore<=0 时安全降级不除零且输出完整温和建议", func(t *testing.T) {
		got := BuildParentLowAnxietyGradeNotification(ParentGradeNotificationInput{
			EventKind: "recorded",
			TitleZh:   "实验报告",
			Score:     0,
			MaxScore:  0,
		})
		if got.TitleZh == "" || got.TitleEn == "" || !strings.Contains(got.BodyZh, "家庭微建议：") || !strings.Contains(got.BodyEn, "Home micro-tip:") {
			t.Fatalf("maxScore=0 兜底文案不完整：%+v", got)
		}
	})
}

func TestFormatAttendanceNotificationCopy_GentleParentCheckIn(t *testing.T) {
	withPeriod := formatAttendanceNotificationCopy(
		"2026-12-25",
		"第1节",
		"absent",
		"林思远",
		"Siyuan Lin",
		"初二(1)班",
		"未到班",
		"Not in class",
	)
	if strings.Contains(withPeriod.ParentTitleZh, "考勤异常") || !strings.Contains(withPeriod.ParentTitleZh, "出勤核实提醒") {
		t.Fatalf("带节次家长标题应使用温和核实语气，实际=%q", withPeriod.ParentTitleZh)
	}
	if !strings.Contains(withPeriod.ParentTitleEn, "Attendance Check-in") {
		t.Fatalf("带节次家长英文标题应使用 Attendance Check-in，实际=%q", withPeriod.ParentTitleEn)
	}
	if !strings.Contains(withPeriod.ParentBodyZh, "请假说明") || !strings.Contains(withPeriod.ParentBodyZh, "联系班主任") {
		t.Fatalf("带节次家长正文应包含补假与联系班主任指引，实际=%q", withPeriod.ParentBodyZh)
	}
	if !strings.Contains(withPeriod.ParentBodyEn, "leave note") || !strings.Contains(withPeriod.ParentBodyEn, "homeroom teacher") {
		t.Fatalf("带节次家长英文正文应包含补假与联系班主任指引，实际=%q", withPeriod.ParentBodyEn)
	}

	daily := formatAttendanceNotificationCopy(
		"2026-12-25",
		"",
		"absent",
		"林思远",
		"Siyuan Lin",
		"初二(1)班",
		"",
		"",
	)
	if strings.Contains(daily.ParentTitleZh, "考勤异常") || !strings.Contains(daily.ParentTitleZh, "出勤核实提醒") {
		t.Fatalf("按日家长标题应使用温和核实语气，实际=%q", daily.ParentTitleZh)
	}
	if !strings.Contains(daily.ParentBodyZh, "请假说明") || !strings.Contains(daily.ParentBodyZh, "联系班主任") {
		t.Fatalf("按日家长正文应包含补假与联系班主任指引，实际=%q", daily.ParentBodyZh)
	}
}
