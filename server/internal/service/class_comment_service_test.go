package service

import (
	"strings"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/textutil"
)

func TestValidateCommentBody(t *testing.T) {
	t.Run("拒绝纯空白内容", func(t *testing.T) {
		if _, err := ValidateCommentBody("   \n\t  "); err == nil {
			t.Fatalf("expected error for blank comment body")
		}
	})

	t.Run("接受首尾裁剪后的正常中文与符号", func(t *testing.T) {
		got, err := ValidateCommentBody("  老师请问第 3 题的单位需要换算成米吗？  ")
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if got != "老师请问第 3 题的单位需要换算成米吗？" {
			t.Fatalf("unexpected trimmed body: %q", got)
		}
	})

	t.Run("恰好 1000 个中文字符通过，1001 个字符被拒绝", func(t *testing.T) {
		exact := strings.Repeat("题", MaxClassCommentRunes)
		if got, err := ValidateCommentBody(exact); err != nil || len([]rune(got)) != MaxClassCommentRunes {
			t.Fatalf("expected 1000 runes to pass, got err=%v len=%d", err, len([]rune(got)))
		}
		over := strings.Repeat("题", MaxClassCommentRunes+1)
		if _, err := ValidateCommentBody(over); err == nil {
			t.Fatalf("expected 1001 runes to fail validation")
		}
	})
}

func TestCanDeleteClassComment(t *testing.T) {
	student := &auth.AuthUser{ID: "usr_stu_1", Role: "student"}
	otherStudent := &auth.AuthUser{ID: "usr_stu_2", Role: "student"}
	teacher := &auth.AuthUser{ID: "usr_tea_1", Role: "teacher"}

	if !CanDeleteClassComment(student, "usr_stu_1", false) {
		t.Fatalf("expected author to delete own comment")
	}
	if CanDeleteClassComment(otherStudent, "usr_stu_1", false) {
		t.Fatalf("expected other student not to delete someone else's comment")
	}
	if !CanDeleteClassComment(teacher, "usr_stu_1", true) {
		t.Fatalf("expected class manager teacher to delete student comment")
	}
	if CanDeleteClassComment(nil, "usr_stu_1", false) {
		t.Fatalf("expected nil user not to delete comment")
	}
}

func TestTruncateCommentPreview(t *testing.T) {
	short := textutil.TruncateRunesAppendEllipsis(strings.TrimSpace("短评语"), 10)
	if short != "短评语" {
		t.Fatalf("expected short string unchanged, got %q", short)
	}
	long := textutil.TruncateRunesAppendEllipsis(strings.TrimSpace(strings.Repeat("字", 80)), 60)
	if len([]rune(long)) != 61 || !strings.HasSuffix(long, "…") {
		t.Fatalf("expected 60 runes + ellipsis, got %q", long)
	}
}

func TestAnnouncementCommentTargetView(t *testing.T) {
	cases := []struct {
		role string
		want string
	}{
		{role: "parent", want: "timetable"},
		{role: "teacher", want: "messages"},
		{role: "admin", want: "messages"},
		{role: "student", want: "schedule"},
		{role: "", want: "schedule"},
	}
	for _, tc := range cases {
		if got := announcementCommentTargetView(tc.role); got != tc.want {
			t.Fatalf("announcementCommentTargetView(%q) = %q, want %q", tc.role, got, tc.want)
		}
	}
}

func TestResolveListCommentsOptions(t *testing.T) {
	def := resolveListCommentsOptions(nil)
	if def.Limit != 200 || def.Offset != 0 || def.Before != "" {
		t.Fatalf("unexpected default options: %+v", def)
	}
	custom := resolveListCommentsOptions([]repository.ListCommentsOptions{{Limit: 30, Offset: -5, Before: "  2026-12-27T10:00:00Z|cmt_1  "}})
	if custom.Limit != 30 || custom.Offset != 0 || custom.Before != "2026-12-27T10:00:00Z|cmt_1" {
		t.Fatalf("unexpected normalized custom options: %+v", custom)
	}
}
