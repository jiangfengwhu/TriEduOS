package service

import (
	"context"
	"fmt"
	"strings"
	"sync"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
)

func TestPIISanitizer_DeterministicMaskAndRestore(t *testing.T) {
	pii := NewPIISanitizer()
	pii.RegisterStudentName("张宇涵", "Zhang Yuhan")
	pii.RegisterParentName("张伟")
	pii.RegisterClassName("八年级1班")

	raw := "学生张宇涵（Zhang Yuhan）在八年级1班，家长张伟，手机号13812345678，身份证号11010520100307123X，邮箱zhang.yuhan@trieduos.edu，学号：20260108。再次确认张宇涵手机号13812345678。"
	masked := pii.Mask(raw)

	for _, secret := range []string{"张宇涵", "Zhang Yuhan", "张伟", "八年级1班", "13812345678", "11010520100307123X", "zhang.yuhan@trieduos.edu", "20260108"} {
		if strings.Contains(masked, secret) {
			t.Fatalf("PII %q leaked into masked output: %s", secret, masked)
		}
	}

	// Deterministic: repeated occurrences map to the same placeholder.
	if strings.Count(masked, "[STUDENT_1]") != 2 {
		t.Fatalf("expected deterministic placeholder [STUDENT_1] twice, got: %s", masked)
	}
	if strings.Count(masked, "[PHONE_1]") != 2 {
		t.Fatalf("expected deterministic placeholder [PHONE_1] twice, got: %s", masked)
	}

	restored := pii.Restore(masked)
	if restored != raw {
		t.Fatalf("expected lossless restore.\nwant: %s\ngot:  %s", raw, restored)
	}
}

func TestPIIStreamRestorer_HandlesSplitPlaceholders(t *testing.T) {
	pii := NewPIISanitizer()
	pii.RegisterStudentName("张宇涵")
	pii.RegisterClassName("八年级1班")

	restorer := NewPIIStreamRestorer(pii)
	chunks := []string{
		"你好，[STU",
		"DENT_1] 同学！你所在",
		"的 [CLASS_",
		"1] 本周表现",
		"很棒。",
	}
	var out strings.Builder
	for _, c := range chunks {
		out.WriteString(restorer.Push(c))
	}
	out.WriteString(restorer.Flush())

	want := "你好，张宇涵 同学！你所在的 八年级1班 本周表现很棒。"
	if out.String() != want {
		t.Fatalf("stream restore mismatch.\nwant: %s\ngot:  %s", want, out.String())
	}
}

func TestPIISanitizer_RestoresStructuredAIResults(t *testing.T) {
	pii := NewPIISanitizer()
	pii.RegisterStudentName("张宇涵")
	pii.RegisterClassName("八年级1班")

	grade := pii.RestoreAIGradeSuggestion(ai.AIGradeSuggestion{
		Feedback:      "[STUDENT_1] 解题步骤清晰",
		Strengths:     []string{"[STUDENT_1] 公式运用准确"},
		Weaknesses:    []string{"[STUDENT_1] 符号检查需加强"},
		KnowledgeGaps: []string{"一元二次方程"},
		RubricScores: []ai.AIRubricScoreSuggestion{
			{Criterion: "推导", Comment: "[STUDENT_1] 逻辑严谨"},
		},
	})
	if !strings.Contains(grade.Feedback, "张宇涵") || !strings.Contains(grade.Strengths[0], "张宇涵") || !strings.Contains(grade.RubricScores[0].Comment, "张宇涵") {
		t.Fatalf("expected PII restored in AIGradeSuggestion, got %+v", grade)
	}

	report := pii.RestoreWeeklyReportResult(ai.ParentWeeklyReportAIResult{
		Title:      "[STUDENT_1] 本周学情周报",
		Summary:    "[STUDENT_1] 在 [CLASS_1] 表现稳步提升",
		Highlights: []string{"[STUDENT_1] 按时提交全部作业"},
		ParentActionItems: []ai.ParentWeeklyActionItem{
			{Title: "陪伴 [STUDENT_1] 复盘错题", OpeningScript: "我们和 [STUDENT_1] 一起每天复盘 10 分钟"},
		},
	})
	if !strings.Contains(report.Title, "张宇涵") || !strings.Contains(report.Summary, "八年级1班") || !strings.Contains(report.ParentActionItems[0].Title, "张宇涵") {
		t.Fatalf("expected PII restored in ParentWeeklyReportAIResult, got %+v", report)
	}
}

func TestPrepareChat_MasksOutboundPII(t *testing.T) {
	reg := ai.NewRegistry(config.AIConfig{DefaultProvider: "mock"}, nil)
	svc := NewAIService(reg, nil, nil, nil, nil)
	student := &auth.AuthUser{
		ID:          "stu_pii_1",
		Role:        "student",
		DisplayName: "林小雨",
		Email:       "lin.xiaoyu@trieduos.edu",
		Phone:       "13987654321",
	}

	prep, err := svc.PrepareChat(context.Background(), student, ai.ChatRequest{
		Role:   "student",
		Locale: "zh-CN",
		Messages: []ai.Message{
			{Role: "user", Content: "我是林小雨，学号：20260912，手机号13987654321，邮箱lin.xiaoyu@trieduos.edu，请帮我讲一下勾股定理。"},
		},
	})
	if err != nil {
		t.Fatalf("PrepareChat failed: %v", err)
	}
	for _, m := range prep.Request.Messages {
		for _, secret := range []string{"林小雨", "20260912", "13987654321", "lin.xiaoyu@trieduos.edu"} {
			if strings.Contains(m.Content, secret) {
				t.Fatalf("outbound message leaked raw PII %q: %s", secret, m.Content)
			}
		}
	}
}

func TestPIISanitizer_RegisterBatchAndConcurrentRace(t *testing.T) {
	pii := NewPIISanitizer()
	pii.RegisterBatch(PIIEntityBatch{
		StudentNames: []string{"张宇涵", "李思哲"},
		ParentNames:  []string{"张伟", "李梅"},
		ClassNames:   []string{"八年级(1)班"},
	})

	const workers = 8
	const iters = 50
	var wg sync.WaitGroup
	wg.Add(workers * 2)

	for w := 0; w < workers; w++ {
		workerID := w
		go func() {
			defer wg.Done()
			for i := 0; i < iters; i++ {
				stu := fmt.Sprintf("学生_%d_%d", workerID, i)
				par := fmt.Sprintf("家长_%d_%d", workerID, i)
				pii.RegisterBatch(PIIEntityBatch{
					StudentNames: []string{stu},
					ParentNames:  []string{par},
				})
				raw := fmt.Sprintf("%s 的家长是 %s，在八年级(1)班，电话 13800138000", stu, par)
				masked := pii.Mask(raw)
				if strings.Contains(masked, stu) || strings.Contains(masked, par) || strings.Contains(masked, "13800138000") {
					t.Errorf("PII leaked under concurrent Mask: %s", masked)
				}
			}
		}()
		go func() {
			defer wg.Done()
			for i := 0; i < iters; i++ {
				restorer := NewPIIStreamRestorer(pii)
				var b strings.Builder
				b.WriteString(restorer.Push("通知 [STU"))
				b.WriteString(restorer.Push("DENT_1] 与家长 [PARENT_1]"))
				b.WriteString(restorer.Flush())
				got := b.String()
				if !strings.Contains(got, "张宇涵") || !strings.Contains(got, "张伟") {
					t.Errorf("concurrent stream restore failed: %s", got)
				}
				_ = pii.RestoreSlice([]string{"[STUDENT_2]", "[CLASS_1]"})
			}
		}()
	}
	wg.Wait()
}
