package service

import (
	"context"
	"errors"
	"net/http"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

func TestSandboxWorkspaceDashboardInMemoryFallback(t *testing.T) {
	svc := &AssignmentService{}

	t.Run("teacher sandbox returns isolated in-memory snapshot with consistent stats", func(t *testing.T) {
		teacher := auth.SandboxUsersByRole["teacher"]
		dash, err := svc.GetWorkspaceDashboard(context.Background(), &teacher, "teacher", "")
		if err != nil {
			t.Fatalf("GetWorkspaceDashboard(teacher sandbox) failed: %v", err)
		}
		if dash.School.ID != auth.SandboxSchoolID {
			t.Fatalf("expected school ID %q, got %q", auth.SandboxSchoolID, dash.School.ID)
		}
		if dash.DataSource != "seed-fallback" {
			t.Fatalf("expected dataSource seed-fallback, got %q", dash.DataSource)
		}
		if dash.CurrentUser.ID != teacher.ID || dash.CurrentUser.DisplayName != teacher.DisplayName {
			t.Fatalf("expected sandbox teacher identity %+v, got %+v", teacher, dash.CurrentUser)
		}
		if len(dash.Classes) == 0 || len(dash.Assignments) == 0 || len(dash.Attendance) == 0 {
			t.Fatalf("expected non-empty sandbox classes/assignments/attendance, got classes=%d assignments=%d attendance=%d",
				len(dash.Classes), len(dash.Assignments), len(dash.Attendance))
		}
		if dash.Stats.PrimaryCount != len(dash.Classes) {
			t.Fatalf("expected PrimaryCount=%d, got %d", len(dash.Classes), dash.Stats.PrimaryCount)
		}
		if dash.Stats.SecondaryCount != len(dash.Assignments) {
			t.Fatalf("expected SecondaryCount=%d, got %d", len(dash.Assignments), dash.Stats.SecondaryCount)
		}
		if dash.Stats.TertiaryValue != "80%" {
			t.Fatalf("expected computed attendance rate 80%% (4/5 present), got %q", dash.Stats.TertiaryValue)
		}
		if dash.Stats.QuaternaryCount != len(dash.Announcements) {
			t.Fatalf("expected QuaternaryCount=%d, got %d", len(dash.Announcements), dash.Stats.QuaternaryCount)
		}
	})

	t.Run("student sandbox returns isolated snapshot with student stats", func(t *testing.T) {
		student := auth.SandboxUsersByRole["student"]
		dash, err := svc.GetWorkspaceDashboard(context.Background(), &student, "student", "")
		if err != nil {
			t.Fatalf("GetWorkspaceDashboard(student sandbox) failed: %v", err)
		}
		if dash.Role != "student" || dash.School.ID != auth.SandboxSchoolID {
			t.Fatalf("unexpected student sandbox role/school: role=%q school=%q", dash.Role, dash.School.ID)
		}
		if dash.CurrentUser.DisplayName != student.DisplayName {
			t.Fatalf("expected student displayName %q, got %q", student.DisplayName, dash.CurrentUser.DisplayName)
		}
		if dash.ParentLinkCodes == nil {
			t.Fatalf("expected non-nil ParentLinkCodes pointer for student sandbox")
		}
		if dash.Stats.PrimaryCount != len(dash.Courses) || dash.Stats.TertiaryValue != "92" {
			t.Fatalf("unexpected student sandbox stats: %+v", dash.Stats)
		}
	})

	t.Run("parent sandbox returns child summary and enforces studentId isolation", func(t *testing.T) {
		parent := auth.SandboxUsersByRole["parent"]
		dash, err := svc.GetWorkspaceDashboard(context.Background(), &parent, "parent", "")
		if err != nil {
			t.Fatalf("GetWorkspaceDashboard(parent sandbox) failed: %v", err)
		}
		if dash.ChildSummary == nil || dash.LinkedChildren == nil || len(*dash.LinkedChildren) != 1 {
			t.Fatalf("expected parent sandbox child summary and 1 linked child, got summary=%+v linked=%+v",
				dash.ChildSummary, dash.LinkedChildren)
		}
		if dash.ChildSummary.StudentID != auth.SandboxUsersByRole["student"].ID {
			t.Fatalf("unexpected child studentId %q", dash.ChildSummary.StudentID)
		}

		// Requesting a non-sandbox student ID must be rejected with 403
		_, err = svc.GetWorkspaceDashboard(context.Background(), &parent, "parent", "usr_student_01")
		if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Status != http.StatusForbidden {
			t.Fatalf("expected 403 FORBIDDEN for unauthorized sandbox studentId, got %v", err)
		}
	})

	t.Run("sandbox user with non-sandbox school ID does not receive sandbox fallback", func(t *testing.T) {
		badSandbox := auth.SandboxUsersByRole["teacher"]
		badSandbox.SchoolID = auth.DefaultSchoolID
		if isSandboxTenantUser(&badSandbox) {
			t.Fatalf("expected isSandboxTenantUser to reject DefaultSchoolID")
		}
	})
}
