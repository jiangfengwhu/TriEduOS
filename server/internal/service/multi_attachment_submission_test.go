package service

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/storage"
)

//go:fix inline
func strPtr(s string) *string { return new(s) }

func TestValidateSubmissionAttachmentKeys_MultiDedupeLimitSecurityAndFallback(t *testing.T) {
	ctx := context.Background()
	student1 := &auth.AuthUser{ID: "stu_1", Role: "student", SchoolID: "sch_a"}
	student2 := &auth.AuthUser{ID: "stu_2", Role: "student", SchoolID: "sch_a"}

	stu1Page1 := "schools/sch_a/homework/stu_1/page1.png"
	stu1Page2 := "schools/sch_a/homework/stu_1/page2.png"
	stu1Page3 := "schools/sch_a/homework/stu_1/page3.pdf"
	stu2Foreign := "schools/sch_a/homework/stu_2/foreign.png"
	wrongCategory := "schools/sch_a/lesson-materials/stu_1/slides.pdf"

	finder := &fakeAttachmentBindingFinder{
		bindings: map[string][]repository.AttachmentBinding{
			stu2Foreign: {
				{
					EntityType:  repository.AttachmentEntitySubmission,
					EntityID:    "sub_other",
					OwnerUserID: student2.ID,
					SchoolID:    "sch_a",
				},
			},
		},
	}
	svc := &AssignmentService{attachmentFinder: finder}

	t.Run("multi-attachment preserves order and deduplicates", func(t *testing.T) {
		keys, primary, err := svc.validateSubmissionAttachmentKeys(
			ctx,
			student1,
			"",
			new(stu1Page3), // ignored when AttachmentKeys is non-empty
			[]string{"  " + stu1Page1 + " ", stu1Page2, stu1Page1, "", stu1Page3},
		)
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if len(keys) != 3 {
			t.Fatalf("expected 3 deduplicated keys, got %d (%v)", len(keys), keys)
		}
		if keys[0] != stu1Page1 || keys[1] != stu1Page2 || keys[2] != stu1Page3 {
			t.Fatalf("unexpected order: %v", keys)
		}
		if primary == nil || *primary != stu1Page1 {
			t.Fatalf("expected primary key %q, got %v", stu1Page1, primary)
		}
	})

	t.Run("legacy single attachmentKey fallback when attachmentKeys is omitted", func(t *testing.T) {
		keys, primary, err := svc.validateSubmissionAttachmentKeys(
			ctx,
			student1,
			"",
			new(" "+stu1Page2+" "),
			nil,
		)
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if len(keys) != 1 || keys[0] != stu1Page2 {
			t.Fatalf("expected single fallback key [%q], got %v", stu1Page2, keys)
		}
		if primary == nil || *primary != stu1Page2 {
			t.Fatalf("expected primary key %q, got %v", stu1Page2, primary)
		}
	})

	t.Run("empty input returns empty slice and nil primary", func(t *testing.T) {
		keys, primary, err := svc.validateSubmissionAttachmentKeys(ctx, student1, "", nil, []string{})
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if len(keys) != 0 || primary != nil {
			t.Fatalf("expected empty result, got keys=%v primary=%v", keys, primary)
		}
	})

	t.Run("rejects more than MaxSubmissionAttachments unique keys", func(t *testing.T) {
		tooMany := make([]string, 0, MaxSubmissionAttachments+1)
		for i := 1; i <= MaxSubmissionAttachments+1; i++ {
			tooMany = append(tooMany, fmt.Sprintf("schools/sch_a/homework/stu_1/p%02d.png", i))
		}
		_, _, err := svc.validateSubmissionAttachmentKeys(ctx, student1, "", nil, tooMany)
		if err == nil {
			t.Fatalf("expected error when exceeding %d attachments", MaxSubmissionAttachments)
		}
		var ae *apierror.AppError
		if !errors.As(err, &ae) || ae.Status != http.StatusBadRequest {
			t.Fatalf("expected 400 apierror, got %v", err)
		}
	})

	t.Run("rejects foreign student attachment key in array", func(t *testing.T) {
		_, _, err := svc.validateSubmissionAttachmentKeys(
			ctx,
			student1,
			"",
			nil,
			[]string{stu1Page1, stu2Foreign},
		)
		if err == nil {
			t.Fatalf("expected foreign key rejection")
		}
	})

	t.Run("rejects non-homework category key in array", func(t *testing.T) {
		_, _, err := svc.validateSubmissionAttachmentKeys(
			ctx,
			student1,
			"",
			nil,
			[]string{stu1Page1, wrongCategory},
		)
		if err == nil {
			t.Fatalf("expected wrong category rejection")
		}
	})
}

func TestParseCloudDraftJSON_AttachmentKeysBackwardCompatibility(t *testing.T) {
	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)

	t.Run("legacy single attachmentKey populates attachmentKeys", func(t *testing.T) {
		raw := `{"answerText":"hello","quizAnswers":{},"attachmentKey":"schools/sch_a/homework/stu_1/p1.png","flaggedQuestionIds":[]}`
		parsed := parseCloudDraftJSON(&raw, &now)
		if parsed == nil {
			t.Fatalf("expected non-nil parsed draft")
		}
		if len(parsed.AttachmentKeys) != 1 || parsed.AttachmentKeys[0] != "schools/sch_a/homework/stu_1/p1.png" {
			t.Fatalf("expected fallback attachmentKeys, got %v", parsed.AttachmentKeys)
		}
		if parsed.AttachmentKey == nil || *parsed.AttachmentKey != "schools/sch_a/homework/stu_1/p1.png" {
			t.Fatalf("expected attachmentKey synced, got %v", parsed.AttachmentKey)
		}
	})

	t.Run("multi attachmentKeys deduplicates and syncs primary attachmentKey", func(t *testing.T) {
		raw := `{"answerText":"multi","attachmentKeys":["schools/sch_a/homework/stu_1/p2.png","schools/sch_a/homework/stu_1/p1.png","schools/sch_a/homework/stu_1/p2.png"]}`
		parsed := parseCloudDraftJSON(&raw, &now)
		if parsed == nil {
			t.Fatalf("expected non-nil parsed draft")
		}
		if len(parsed.AttachmentKeys) != 2 ||
			parsed.AttachmentKeys[0] != "schools/sch_a/homework/stu_1/p2.png" ||
			parsed.AttachmentKeys[1] != "schools/sch_a/homework/stu_1/p1.png" {
			t.Fatalf("unexpected attachmentKeys: %v", parsed.AttachmentKeys)
		}
		if parsed.AttachmentKey == nil || *parsed.AttachmentKey != "schools/sch_a/homework/stu_1/p2.png" {
			t.Fatalf("expected primary attachmentKey to equal first element, got %v", parsed.AttachmentKey)
		}
	})
}

func TestMultiAttachmentGrading_SkippedImageWarningsAndLocalizedFeedback(t *testing.T) {
	t.Cleanup(ai.EnableLoopbackForTest())

	pngBytes, _ := base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")
	aiSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.ReadAll(r.Body)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"{\"suggestedScore\":80,\"strengths\":[\"书写工整\"],\"weaknesses\":[],\"knowledgeGaps\":[],\"feedback\":\"已完成可见页面批改。\"}"}}]}`))
	}))
	defer aiSrv.Close()

	reg := ai.NewRegistry(config.AIConfig{
		DefaultProvider: string(ai.ProviderOpenAI),
		OpenAIAPIKey:    "sk-test-multi-img",
		OpenAIBaseURL:   aiSrv.URL,
	}, aiSrv.Client())
	teacher := &auth.AuthUser{ID: "tch_1", SchoolID: "sch_1", Role: "teacher"}

	cases := []struct {
		name             string
		locale           string
		wantFeedbackPart string
	}{
		{
			name:             "zh-CN warnings with PII-masked base filenames and feedback note",
			locale:           "zh-CN",
			wantFeedbackPart: "人工复核",
		},
		{
			name:             "en warnings with PII-masked base filenames and feedback note",
			locale:           "en",
			wantFeedbackPart: "review them manually",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			saveCalled := false
			svc := NewAIService(reg, nil, nil, nil, nil)
			// Use Get/Open via stubAttachmentStore with proper payloads for page1 (valid) and page3 (corrupt PNG magic + invalid body).
			corruptPNG := []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n', 0x00, 0x00, 0x00, 0x0d, 'B', 'A', 'D', '!'}
			svc.SetStorage(&stubAttachmentStore{
				headFn: func(_ context.Context, key string) (*storage.ObjectSummary, error) {
					switch key {
					case "schools/sch_1/homework/stu_1/page1_ok.png":
						return &storage.ObjectSummary{Key: key, Filename: "page1_ok.png", Size: int64(len(pngBytes)), ContentType: "image/png"}, nil
					case "schools/sch_1/homework/stu_1/张小明_page2_huge.png":
						return &storage.ObjectSummary{Key: key, Filename: "张小明_page2_huge.png", Size: maxSubmissionVisionImageBytes + 2048, ContentType: "image/png"}, nil
					case "schools/sch_1/homework/stu_1/13800138000_page3_corrupt.png":
						return &storage.ObjectSummary{Key: key, Filename: "13800138000_page3_corrupt.png", Size: int64(len(corruptPNG)), ContentType: "image/png"}, nil
					default:
						return nil, storage.ErrNotFound
					}
				},
				getFn: func(_ context.Context, key string) (*storage.ObjectData, error) {
					switch key {
					case "schools/sch_1/homework/stu_1/page1_ok.png":
						return &storage.ObjectData{Body: pngBytes, ContentType: "image/png", Filename: "page1_ok.png"}, nil
					case "schools/sch_1/homework/stu_1/13800138000_page3_corrupt.png":
						return &storage.ObjectData{Body: corruptPNG, ContentType: "image/png", Filename: "13800138000_page3_corrupt.png"}, nil
					default:
						return nil, storage.ErrNotFound
					}
				},
			})
			svc.classOwnershipChecker = func(context.Context, *auth.AuthUser, string) (bool, error) { return true, nil }
			svc.getSubmissionGradeContextFn = func(context.Context, string) (*repository.SubmissionGradeContext, error) {
				return &repository.SubmissionGradeContext{
					SubmissionID:      "sub_multi_img",
					AssignmentID:      "asg_1",
					ClassID:           "cls_1",
					SchoolID:          "sch_1",
					AssignmentTitleZh: "多页拍照作业",
					AssignmentTitleEn: "Multi-page Photo Homework",
					MaxScore:          100,
					StudentName:       "张小明",
					AttachmentKeys: []string{
						"schools/sch_1/homework/stu_1/page1_ok.png",
						"schools/sch_1/homework/stu_1/张小明_page2_huge.png",
						"schools/sch_1/homework/stu_1/13800138000_page3_corrupt.png",
						"schools/sch_1/homework/stu_1/page4_missing.png",
					},
				}, nil
			}
			svc.saveSubmissionAIGradeFn = func(context.Context, string, ai.AIGradeSuggestion) error {
				saveCalled = true
				return nil
			}

			res, err := svc.GenerateSubmissionAIGrade(context.Background(), teacher, "sub_multi_img", ai.RequestProviderConfig{
				Locale: tc.locale,
			})
			if err != nil {
				t.Fatalf("expected multi-page image grading with skipped pages to succeed, got err: %v", err)
			}
			if res.AnalyzedImageCount != 1 {
				t.Fatalf("expected AnalyzedImageCount=1, got %d", res.AnalyzedImageCount)
			}
			if len(res.AttachmentWarnings) != 3 {
				t.Fatalf("expected 3 AttachmentWarnings (huge, corrupt, missing), got %d: %v", len(res.AttachmentWarnings), res.AttachmentWarnings)
			}
			for _, w := range res.AttachmentWarnings {
				if strings.Contains(w, "schools/sch_1") {
					t.Fatalf("expected warning without storage prefix, got %q", w)
				}
				if strings.Contains(w, "张小明") || strings.Contains(w, "13800138000") {
					t.Fatalf("expected warning filename to be PII-masked, got %q", w)
				}
			}
			if !strings.Contains(res.Feedback, tc.wantFeedbackPart) {
				t.Fatalf("expected feedback to contain %q, got %q", tc.wantFeedbackPart, res.Feedback)
			}
			if !saveCalled {
				t.Fatalf("expected SaveSubmissionAIGrade to be called")
			}
		})
	}
}
