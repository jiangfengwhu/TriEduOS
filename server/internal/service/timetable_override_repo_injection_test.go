package service

import (
	"context"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

func TestAssignmentService_TimetableRepositoryInjectionAndDegradation(t *testing.T) {
	t.Run("nil receiver safety", func(t *testing.T) {
		var nilSvc *AssignmentService
		nilSvc.SetTimetableRepository(repository.NewTimetableRepository(nil))
		if got := nilSvc.timetableRepository(); got != nil {
			t.Fatalf("expected nil timetableRepository on nil service, got %v", got)
		}
	})

	t.Run("explicit injection takes precedence", func(t *testing.T) {
		asgSvc := NewAssignmentService(
			repository.NewAssignmentRepository(nil),
			repository.NewClassRepository(nil),
			repository.NewCommunicationRepository(nil),
			nil,
		)
		if got := asgSvc.timetableRepository(); got != nil {
			t.Fatalf("expected nil timetableRepository when pool is nil and ttRepo unset, got %v", got)
		}

		ttRepo := repository.NewTimetableRepository(nil)
		asgSvc.SetTimetableRepository(ttRepo)
		if got := asgSvc.timetableRepository(); got != ttRepo {
			t.Fatalf("expected injected ttRepo pointer %p, got %p", ttRepo, got)
		}
	})

	t.Run("queryStudentTimetableOverrides degrades to non-nil empty slice", func(t *testing.T) {
		ctx := context.Background()
		now := time.Date(2026, 4, 10, 10, 0, 0, 0, time.UTC)

		asgSvc := NewAssignmentService(
			repository.NewAssignmentRepository(nil),
			repository.NewClassRepository(nil),
			repository.NewCommunicationRepository(nil),
			nil,
		)
		// Empty classIDs
		gotEmpty := asgSvc.queryStudentTimetableOverrides(ctx, nil, now)
		if gotEmpty == nil || len(gotEmpty) != 0 {
			t.Fatalf("expected non-nil empty slice for empty classIDs, got %#v", gotEmpty)
		}
		// Nil ttRepo and nil repo pool
		gotNilPool := asgSvc.queryStudentTimetableOverrides(ctx, []string{"cls_1"}, now)
		if gotNilPool == nil || len(gotNilPool) != 0 {
			t.Fatalf("expected non-nil empty slice when ttRepo is nil, got %#v", gotNilPool)
		}
		// Injected ttRepo with nil pool -> ListDateOverridesByClasses returns error -> degrades to non-nil empty slice
		asgSvc.SetTimetableRepository(repository.NewTimetableRepository(nil))
		gotErrDegrade := asgSvc.queryStudentTimetableOverrides(ctx, []string{"cls_1"}, now)
		if gotErrDegrade == nil || len(gotErrDegrade) != 0 {
			t.Fatalf("expected non-nil empty slice on repository error, got %#v", gotErrDegrade)
		}
	})
}

func TestCommunicationService_TimetableRepositoryInjection(t *testing.T) {
	var nilSvc *CommunicationService
	nilSvc.SetTimetableRepository(repository.NewTimetableRepository(nil))
	if got := nilSvc.timetableRepository(); got != nil {
		t.Fatalf("expected nil timetableRepository on nil service, got %v", got)
	}

	commSvc := NewCommunicationService(
		repository.NewCommunicationRepository(nil),
		repository.NewClassRepository(nil),
		repository.NewAuthRepository(nil),
	)
	if got := commSvc.timetableRepository(); got != nil {
		t.Fatalf("expected nil timetableRepository when pool is nil and ttRepo unset, got %v", got)
	}

	ttRepo := repository.NewTimetableRepository(nil)
	commSvc.SetTimetableRepository(ttRepo)
	if got := commSvc.timetableRepository(); got != ttRepo {
		t.Fatalf("expected injected ttRepo pointer %p, got %p", ttRepo, got)
	}
}
