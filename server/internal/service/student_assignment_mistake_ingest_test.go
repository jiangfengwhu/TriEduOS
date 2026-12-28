package service

import (
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

func TestBuildStudentAssignmentItem_ImportedMistakeCountDraftIsolation(t *testing.T) {
	svc := &AssignmentService{}
	gradedStatus := "graded"
	draftRelease := GradeReleaseStatusDraft
	releasedStatus := GradeReleaseStatusReleased
	score := 78.0
	now := time.Date(2026, 12, 28, 10, 0, 0, 0, time.UTC)

	baseParams := StudentAssignmentRowParams{
		Assignment: repository.AssignmentRecord{
			ID:             "asg_auto_ingest_1",
			ClassID:        "cls_1",
			TitleZh:        "一元二次方程阶段测验",
			AssignmentType: "homework",
			MaxScore:       100,
			DueAt:          now.Add(24 * time.Hour),
		},
		Student: &auth.AuthUser{
			ID:       "usr_stu_1",
			SchoolID: "sch_1",
			Role:     "student",
		},
		ClassName:            "初三(1)班",
		SubmissionStatus:     &gradedStatus,
		Score:                &score,
		ImportedMistakeCount: 3,
		Now:                  now,
	}

	t.Run("hides importedMistakeCount while grade is draft pending release", func(t *testing.T) {
		p := baseParams
		p.GradeReleaseStatus = &draftRelease

		item := svc.BuildStudentAssignmentItem(p)
		if pending, ok := item["gradePendingRelease"].(bool); !ok || !pending {
			t.Fatalf("expected gradePendingRelease=true, got %#v", item["gradePendingRelease"])
		}
		if got, ok := item["importedMistakeCount"].(int); !ok || got != 0 {
			t.Fatalf("expected importedMistakeCount=0 when draft pending release, got %#v", item["importedMistakeCount"])
		}
	})

	t.Run("exposes importedMistakeCount once grade is released", func(t *testing.T) {
		p := baseParams
		p.GradeReleaseStatus = &releasedStatus

		item := svc.BuildStudentAssignmentItem(p)
		if pending, ok := item["gradePendingRelease"].(bool); !ok || pending {
			t.Fatalf("expected gradePendingRelease=false, got %#v", item["gradePendingRelease"])
		}
		if got, ok := item["importedMistakeCount"].(int); !ok || got != 3 {
			t.Fatalf("expected importedMistakeCount=3 when released, got %#v", item["importedMistakeCount"])
		}
	})
}
