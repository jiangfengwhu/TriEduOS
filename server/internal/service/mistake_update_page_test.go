package service

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

func TestNullableInt_UnmarshalJSON(t *testing.T) {
	t.Run("omitted field leaves Set false", func(t *testing.T) {
		var in UpdateMistakeInput
		if err := json.Unmarshal([]byte(`{"notes":"ok"}`), &in); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}
		if in.SourcePage.Set || in.SourcePage.Value != nil {
			t.Fatalf("expected omitted SourcePage to be unset, got %+v", in.SourcePage)
		}
	})

	t.Run("positive integer sets Value", func(t *testing.T) {
		var in UpdateMistakeInput
		if err := json.Unmarshal([]byte(`{"sourcePage":42}`), &in); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}
		if !in.SourcePage.Set || in.SourcePage.Value == nil || *in.SourcePage.Value != 42 {
			t.Fatalf("expected SourcePage=42, got %+v", in.SourcePage)
		}
	})

	for _, raw := range []string{`{"sourcePage":null}`, `{"sourcePage":""}`, `{"sourcePage":0}`, `{"sourcePage":-3}`} {
		t.Run("clears on "+raw, func(t *testing.T) {
			var in UpdateMistakeInput
			if err := json.Unmarshal([]byte(raw), &in); err != nil {
				t.Fatalf("unmarshal %s: %v", raw, err)
			}
			if !in.SourcePage.Set || in.SourcePage.Value != nil {
				t.Fatalf("expected Set=true, Value=nil for %s, got %+v", raw, in.SourcePage)
			}
		})
	}
}

func TestMergeMistakeUpdate_SourcePageLifecycle(t *testing.T) {
	tbID := "tb_math_9a"
	chID := "ch_math_9a_1"
	origPage := 18
	existing := repository.MistakeRow{
		Subject:        "数学",
		KnowledgePoint: "一元二次方程",
		QuestionText:   "解方程 x^2 - 4 = 0",
		Difficulty:     "medium",
		MasteryStatus:  "unmastered",
		TextbookID:     &tbID,
		ChapterID:      &chID,
		SourcePage:     &origPage,
	}

	t.Run("omitted sourcePage preserves existing page", func(t *testing.T) {
		var in UpdateMistakeInput
		if err := json.Unmarshal([]byte(`{"notes":"已复盘"}`), &in); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}
		merged := mergeMistakeUpdate(existing, in)
		if merged.SourcePage == nil || *merged.SourcePage != 18 {
			t.Fatalf("expected preserved SourcePage=18, got %v", merged.SourcePage)
		}
	})

	t.Run("explicit positive sourcePage updates page", func(t *testing.T) {
		var in UpdateMistakeInput
		if err := json.Unmarshal([]byte(`{"sourcePage":35}`), &in); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}
		merged := mergeMistakeUpdate(existing, in)
		if merged.SourcePage == nil || *merged.SourcePage != 35 {
			t.Fatalf("expected updated SourcePage=35, got %v", merged.SourcePage)
		}
	})

	t.Run("explicit null sourcePage clears page while keeping textbook", func(t *testing.T) {
		var in UpdateMistakeInput
		if err := json.Unmarshal([]byte(`{"sourcePage":null}`), &in); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}
		merged := mergeMistakeUpdate(existing, in)
		if merged.SourcePage != nil {
			t.Fatalf("expected cleared SourcePage=nil, got %v", *merged.SourcePage)
		}
		if merged.TextbookID == nil || *merged.TextbookID != tbID {
			t.Fatalf("expected TextbookID preserved, got %v", merged.TextbookID)
		}
	})

	t.Run("clearing textbookId cascades to clear chapterId and sourcePage", func(t *testing.T) {
		var in UpdateMistakeInput
		if err := json.Unmarshal([]byte(`{"textbookId":null}`), &in); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}
		merged := mergeMistakeUpdate(existing, in)
		if merged.TextbookID != nil || merged.ChapterID != nil || merged.SourcePage != nil {
			t.Fatalf("expected textbookId, chapterId, sourcePage all nil, got tb=%v ch=%v page=%v",
				merged.TextbookID, merged.ChapterID, merged.SourcePage)
		}
	})
}

func TestMaskTextbookContextSummary_MasksContentExcerpts(t *testing.T) {
	pii := NewPIISanitizer()
	pii.RegisterStudentName("张小明", "Xiaoming Zhang")
	pii.RegisterEmail("xiaoming@school.edu.cn")
	pii.RegisterPhone("13800138000")

	tb := &ai.TextbookContextSummary{
		TitleZh:        "校本数学讲义",
		ChapterTitleZh: "第1章 二次函数",
		ContentExcerpts: []string{
			"[第12页 · 例题] 学生张小明联系邮箱 xiaoming@school.edu.cn 电话 13800138000 求解抛物线顶点。",
		},
	}

	masked := maskTextbookContextSummary(pii, tb)
	if masked == nil || len(masked.ContentExcerpts) != 1 {
		t.Fatalf("expected 1 masked excerpt, got %+v", masked)
	}
	got := masked.ContentExcerpts[0]
	for _, secret := range []string{"张小明", "xiaoming@school.edu.cn", "13800138000"} {
		if strings.Contains(got, secret) {
			t.Fatalf("expected PII %q to be masked in ContentExcerpts, got %q", secret, got)
		}
	}
	if !strings.Contains(got, "求解抛物线顶点") {
		t.Fatalf("expected educational content preserved, got %q", got)
	}
}
