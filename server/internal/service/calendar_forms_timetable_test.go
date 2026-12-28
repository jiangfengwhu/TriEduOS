package service

import (
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

func TestNormalizeAnnouncementFormInput(t *testing.T) {
	t.Run("accepts valid collection form with single/multi choice and signature", func(t *testing.T) {
		input := &AnnouncementFormInput{
			FormType:         "collection",
			TitleZh:          "秋游意向收集",
			RequireSignature: true,
			Fields: []repository.AnnouncementFormField{
				{
					ID:       "attend",
					LabelZh:  "是否参加",
					Type:     "single_choice",
					Required: true,
					Options: []repository.AnnouncementFormOption{
						{ID: "yes", LabelZh: "参加"},
						{ID: "no", LabelZh: "不参加"},
					},
				},
				{
					ID:       "items",
					LabelZh:  "自带物品",
					Type:     "multi_choice",
					Required: false,
					Options: []repository.AnnouncementFormOption{
						{ID: "water", LabelZh: "水壶"},
						{ID: "coat", LabelZh: "雨衣"},
					},
				},
				{
					ID:       "note",
					LabelZh:  "过敏备注",
					Type:     "text",
					Required: false,
				},
			},
		}

		norm, err := normalizeAnnouncementFormInput("ann_1", "school_1", "默认标题", "Default", input)
		if err != nil {
			t.Fatalf("expected valid form spec, got error: %v", err)
		}
		if norm.FormType != "collection" {
			t.Fatalf("expected collection, got %s", norm.FormType)
		}
		if len(norm.Fields) != 3 {
			t.Fatalf("expected 3 fields, got %d", len(norm.Fields))
		}
		if len(norm.Fields[0].Options) != 2 {
			t.Fatalf("expected 2 options, got %v", norm.Fields[0].Options)
		}
	})

	t.Run("rejects choice field with fewer than 2 options", func(t *testing.T) {
		_, err := normalizeAnnouncementFormInput("ann_1", "school_1", "标题", "Title", &AnnouncementFormInput{
			FormType: "poll",
			Fields: []repository.AnnouncementFormField{
				{
					ID:      "f1",
					LabelZh: "投票项",
					Type:    "single_choice",
					Options: []repository.AnnouncementFormOption{
						{ID: "only", LabelZh: "仅一项"},
					},
				},
			},
		})
		if err == nil {
			t.Fatal("expected error for choice field with < 2 options")
		}
	})

	t.Run("rejects empty fields when signature is not required", func(t *testing.T) {
		_, err := normalizeAnnouncementFormInput("ann_1", "school_1", "标题", "Title", &AnnouncementFormInput{
			FormType:         "collection",
			RequireSignature: false,
			Fields:           nil,
		})
		if err == nil {
			t.Fatal("expected error for empty form without signature")
		}
	})

	t.Run("allows signoff-only form with no fields", func(t *testing.T) {
		norm, err := normalizeAnnouncementFormInput("ann_1", "school_1", "安全须知", "Safety", &AnnouncementFormInput{
			FormType:         "signoff",
			RequireSignature: true,
			Fields:           nil,
		})
		if err != nil {
			t.Fatalf("expected signoff-only form to pass, got %v", err)
		}
		if !norm.RequireSignature {
			t.Fatal("expected RequireSignature=true")
		}
	})
}

func TestNeutralizeCSVCell(t *testing.T) {
	cases := []struct {
		in   string
		want string
	}{
		{"普通文本", "普通文本"},
		{"=SUM(A1:A2)", "'=SUM(A1:A2)"},
		{"+1234", "'+1234"},
		{"-1234", "'-1234"},
		{"@cmd", "'@cmd"},
		{"", ""},
	}
	for _, tc := range cases {
		if got := neutralizeCSVCell(tc.in); got != tc.want {
			t.Fatalf("neutralizeCSVCell(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}
