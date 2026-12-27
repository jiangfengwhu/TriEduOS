package service

import (
	"strings"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

func TestValidateParentEncouragementInput(t *testing.T) {
	t.Run("accepts valid behavior_log and assignment reactions", func(t *testing.T) {
		for _, targetType := range []string{"behavior_log", "assignment"} {
			for _, reaction := range []string{"flower", "heart", "clap"} {
				tt, tid, rt, note, err := ValidateParentEncouragementInput(CreateParentEncouragementInput{
					TargetType:   " " + targetType + " ",
					TargetID:     " target_123 ",
					ReactionType: " " + reaction + " ",
					Note:         " 今天真棒，继续保持！ ",
				})
				if err != nil {
					t.Fatalf("expected valid input (%s/%s) to pass, got err=%v", targetType, reaction, err)
				}
				if tt != targetType || tid != "target_123" || rt != reaction || note != "今天真棒，继续保持！" {
					t.Fatalf("unexpected normalized values: %q %q %q %q", tt, tid, rt, note)
				}
			}
		}
	})

	t.Run("accepts exactly 80 CJK runes and rejects 81 runes", func(t *testing.T) {
		note80 := strings.Repeat("棒", MaxParentEncouragementNoteRunes)
		if _, _, _, _, err := ValidateParentEncouragementInput(CreateParentEncouragementInput{
			TargetType:   "behavior_log",
			TargetID:     "cbl_1",
			ReactionType: "flower",
			Note:         note80,
		}); err != nil {
			t.Fatalf("expected 80-rune note to pass, got err=%v", err)
		}

		note81 := strings.Repeat("棒", MaxParentEncouragementNoteRunes+1)
		if _, _, _, _, err := ValidateParentEncouragementInput(CreateParentEncouragementInput{
			TargetType:   "behavior_log",
			TargetID:     "cbl_1",
			ReactionType: "flower",
			Note:         note81,
		}); err == nil {
			t.Fatalf("expected 81-rune note to fail validation")
		}
	})

	t.Run("rejects invalid targetType, reactionType, and empty targetId", func(t *testing.T) {
		cases := []CreateParentEncouragementInput{
			{TargetType: "attendance", TargetID: "att_1", ReactionType: "flower"},
			{TargetType: "behavior_log", TargetID: "   ", ReactionType: "flower"},
			{TargetType: "behavior_log", TargetID: "cbl_1", ReactionType: "trophy"},
		}
		for _, tc := range cases {
			if _, _, _, _, err := ValidateParentEncouragementInput(tc); err == nil {
				t.Fatalf("expected invalid input %+v to fail validation", tc)
			}
		}
	})
}

func TestBuildEncouragementSummary(t *testing.T) {
	items := []repository.ParentEncouragement{
		{ID: "enc_1", ParentUserID: "par_1", ParentName: "张伟", ReactionType: "flower", Note: "认真思考的样子最闪光"},
		{ID: "enc_2", ParentUserID: "par_1", ParentName: "张伟", ReactionType: "heart", Note: ""},
		{ID: "enc_3", ParentUserID: "par_2", ParentName: "李芳", ReactionType: "flower", Note: "继续加油！"},
		{ID: "enc_4", ParentUserID: "par_2", ParentName: "李芳", ReactionType: "clap", Note: ""},
	}

	summary := repository.BuildEncouragementSummary(items, "par_1")
	if summary.TotalCount != 4 || summary.FlowerCount != 2 || summary.HeartCount != 1 || summary.ClapCount != 1 {
		t.Fatalf("unexpected counts: %+v", summary)
	}
	if summary.MyReactions["flower"] != "enc_1" || summary.MyReactions["heart"] != "enc_2" {
		t.Fatalf("unexpected myReactions for par_1: %+v", summary.MyReactions)
	}
	if _, exists := summary.MyReactions["clap"]; exists {
		t.Fatalf("par_1 should not have clap in myReactions")
	}
	if summary.MyNote != "认真思考的样子最闪光" {
		t.Fatalf("unexpected myNote: %q", summary.MyNote)
	}
	if len(summary.RecentNotes) != 2 {
		t.Fatalf("expected 2 recent notes with non-empty text, got %d", len(summary.RecentNotes))
	}
}

func TestBuildParentEncouragementNotification(t *testing.T) {
	parent := &auth.AuthUser{
		ID:            "par_1",
		SchoolID:      "sch_1",
		Role:          "parent",
		DisplayName:   "张妈妈",
		DisplayNameEn: "Ms. Zhang",
	}

	notif := BuildParentEncouragementNotification(
		parent,
		"stu_1",
		"behavior_log",
		"cbl_highlight_42",
		"flower",
		"今天主动发言真勇敢，继续保持这份自信！",
	)

	if notif.SchoolID != "sch_1" || notif.UserID != "stu_1" {
		t.Fatalf("unexpected school/user routing: %+v", notif)
	}
	if notif.Role != "student" || notif.Category != "message" || notif.Severity != "info" {
		t.Fatalf("unexpected role/category/severity: role=%q cat=%q sev=%q", notif.Role, notif.Category, notif.Severity)
	}
	if notif.TargetView != "overview" {
		t.Fatalf("expected TargetView=overview, got %q", notif.TargetView)
	}
	if notif.TargetEntityID == nil || *notif.TargetEntityID != "cbl_highlight_42" {
		t.Fatalf("expected TargetEntityID=cbl_highlight_42, got %v", notif.TargetEntityID)
	}
	if !strings.Contains(notif.Title, "张妈妈") || !strings.Contains(notif.Title, "小红花") {
		t.Fatalf("unexpected zh title: %q", notif.Title)
	}
	if !strings.Contains(notif.TitleEn, "Ms. Zhang") || !strings.Contains(notif.TitleEn, "Flower") {
		t.Fatalf("unexpected en title: %q", notif.TitleEn)
	}
	if !strings.Contains(notif.Body, "课堂闪光点") || !strings.Contains(notif.Body, "今天主动发言真勇敢") {
		t.Fatalf("unexpected zh body: %q", notif.Body)
	}
	if !strings.Contains(notif.BodyEn, "classroom highlight") || !strings.Contains(notif.BodyEn, "今天主动发言真勇敢") {
		t.Fatalf("unexpected en body: %q", notif.BodyEn)
	}

	// Assignment target + heart reaction + fallback parent name
	asgNotif := BuildParentEncouragementNotification(
		&auth.AuthUser{ID: "par_2", SchoolID: "sch_1", Role: "parent"},
		"stu_1",
		"assignment",
		"asg_9",
		"heart",
		"",
	)
	if !strings.Contains(asgNotif.Title, "家长") || !strings.Contains(asgNotif.Title, "爱心") {
		t.Fatalf("unexpected fallback zh title: %q", asgNotif.Title)
	}
	if !strings.Contains(asgNotif.TitleEn, "Parent") || !strings.Contains(asgNotif.TitleEn, "Heart") {
		t.Fatalf("unexpected fallback en title: %q", asgNotif.TitleEn)
	}
	if !strings.Contains(asgNotif.Body, "作业表现") || !strings.Contains(asgNotif.BodyEn, "assignment work") {
		t.Fatalf("unexpected assignment target body: zh=%q en=%q", asgNotif.Body, asgNotif.BodyEn)
	}
}

func TestBehaviorService_EncouragementNotifThrottle(t *testing.T) {
	svc := NewBehaviorService(nil, nil, nil, nil)
	svc.encouragementNotifCooldown = 10 * time.Minute

	base := time.Date(2026, 12, 27, 8, 0, 0, 0, time.UTC)

	// 1st encouragement from par_1 on cbl_1 -> allowed
	if !svc.shouldDispatchEncouragementNotification("par_1", "stu_1", "behavior_log", "cbl_1", base) {
		t.Fatalf("expected first notification to be allowed")
	}
	// Rapid edit / 2nd reaction by same parent on same target within 2 minutes -> throttled
	if svc.shouldDispatchEncouragementNotification("par_1", "stu_1", "behavior_log", "cbl_1", base.Add(2*time.Minute)) {
		t.Fatalf("expected duplicate notification within cooldown to be throttled")
	}
	// Different parent on same target -> allowed
	if !svc.shouldDispatchEncouragementNotification("par_2", "stu_1", "behavior_log", "cbl_1", base.Add(2*time.Minute)) {
		t.Fatalf("expected different parent on same target to be allowed")
	}
	// Same parent on different target -> allowed
	if !svc.shouldDispatchEncouragementNotification("par_1", "stu_1", "behavior_log", "cbl_2", base.Add(2*time.Minute)) {
		t.Fatalf("expected same parent on different target to be allowed")
	}
	// Same parent on same target after cooldown -> allowed again
	if !svc.shouldDispatchEncouragementNotification("par_1", "stu_1", "behavior_log", "cbl_1", base.Add(11*time.Minute)) {
		t.Fatalf("expected notification after cooldown to be allowed")
	}
}

func TestParseWeeklyChecklistProgress(t *testing.T) {
	completed, total, rate := repository.ParseWeeklyChecklistProgress(
		`["tip-0","tip-1","tip-1"," "]`,
		`["每天朗读10分钟","复习错题2道","整理数学笔记","提前预习"]`,
	)
	if completed != 2 || total != 4 || rate != 50.0 {
		t.Fatalf("expected 2/4 (50%%), got %d/%d (%.1f%%)", completed, total, rate)
	}

	// Clamps completed count to total tips when extra stale IDs exist
	c2, t2, r2 := repository.ParseWeeklyChecklistProgress(`["a","b","c"]`, `["tip1","tip2"]`)
	if c2 != 2 || t2 != 2 || r2 != 100.0 {
		t.Fatalf("expected clamped 2/2 (100%%), got %d/%d (%.1f%%)", c2, t2, r2)
	}

	// Malformed JSON degrades safely to zeros
	c3, t3, r3 := repository.ParseWeeklyChecklistProgress("{bad", "{bad")
	if c3 != 0 || t3 != 0 || r3 != 0 {
		t.Fatalf("expected zeroed result for malformed JSON, got %d/%d (%.1f%%)", c3, t3, r3)
	}
}
