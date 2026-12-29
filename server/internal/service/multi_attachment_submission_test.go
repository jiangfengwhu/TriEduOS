package service

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

func strPtr(s string) *string { return &s }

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
			strPtr(stu1Page3), // ignored when AttachmentKeys is non-empty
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
			strPtr(" "+stu1Page2+" "),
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
