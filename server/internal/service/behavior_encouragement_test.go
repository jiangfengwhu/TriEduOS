package service

import (
	"strings"
	"testing"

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
