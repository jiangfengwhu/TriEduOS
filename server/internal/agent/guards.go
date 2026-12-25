package agent

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

// GuardError represents an RBAC, multi-tenant, or validation guard failure inside an Agent tool.
type GuardError struct {
	Status  int
	Code    string
	Message string
	Details map[string]any
}

func (e *GuardError) Error() string {
	return e.Message
}

func NewGuardError(status int, code, message string, details ...map[string]any) *GuardError {
	var d map[string]any
	if len(details) > 0 {
		d = details[0]
	}
	return &GuardError{Status: status, Code: code, Message: message, Details: d}
}

func ExtractErrorInfo(err error) (status int, code string, message string) {
	if err == nil {
		return http.StatusOK, "", ""
	}
	var ge *GuardError
	if errors.As(err, &ge) {
		return ge.Status, ge.Code, ge.Message
	}
	var ae *apierror.AppError
	if errors.As(err, &ae) {
		return ae.Status, ae.Code, ae.Message
	}
	return http.StatusInternalServerError, "INTERNAL_ERROR", err.Error()
}

// AssertToolRole verifies server-authenticated user role against the tool's allowed roles.
func AssertToolRole(user *auth.AuthUser, allowedRoles []string) (*auth.AuthUser, error) {
	if user == nil || strings.TrimSpace(user.ID) == "" || strings.TrimSpace(user.Role) == "" {
		return nil, NewGuardError(http.StatusUnauthorized, "UNAUTHORIZED", "Authentication required to invoke agent tools")
	}
	if len(allowedRoles) == 0 {
		return user, nil
	}
	for _, r := range allowedRoles {
		if r == user.Role {
			return user, nil
		}
	}
	return nil, NewGuardError(
		http.StatusForbidden,
		"FORBIDDEN",
		fmt.Sprintf(`Role %q is not authorized to invoke this tool`, user.Role),
		map[string]any{"role": user.Role, "allowedRoles": allowedRoles},
	)
}

// AssertSameSchool enforces strict fail-closed multi-tenant schoolId isolation across all roles.
func AssertSameSchool(user *auth.AuthUser, targetSchoolID, resourceLabel string) error {
	if user == nil || strings.TrimSpace(user.ID) == "" {
		return NewGuardError(
			http.StatusUnauthorized,
			"UNAUTHORIZED",
			"Authentication required to verify tenant access",
		)
	}
	userSchool := strings.TrimSpace(user.SchoolID)
	targetSchool := strings.TrimSpace(targetSchoolID)
	if userSchool == "" || targetSchool == "" || targetSchool != userSchool {
		return NewGuardError(
			http.StatusForbidden,
			"FORBIDDEN",
			fmt.Sprintf("Cross-school access denied for %s", resourceLabel),
		)
	}
	return nil
}

type classRecord struct {
	ID                string
	SchoolID          string
	ClassName         string
	HomeroomTeacherID *string
}

func AssertClassInSchool(ctx context.Context, execCtx *ToolExecutionContext, classID string) (classRecord, error) {
	if execCtx.Services == nil || execCtx.Services.Pool == nil {
		return classRecord{}, NewGuardError(http.StatusServiceUnavailable, "DB_UNAVAILABLE", "Database pool is not available")
	}
	var rec classRecord
	err := execCtx.Services.Pool.QueryRow(ctx, `
		SELECT id, school_id, class_name, homeroom_teacher_id
		FROM grades_classes
		WHERE id = $1
		LIMIT 1`, classID).Scan(&rec.ID, &rec.SchoolID, &rec.ClassName, &rec.HomeroomTeacherID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return classRecord{}, NewGuardError(http.StatusNotFound, "CLASS_NOT_FOUND", fmt.Sprintf(`Class %q was not found`, classID))
		}
		return classRecord{}, err
	}
	if err := AssertSameSchool(execCtx.User, rec.SchoolID, fmt.Sprintf(`class %q`, classID)); err != nil {
		return classRecord{}, err
	}
	return rec, nil
}

func AssertTeacherOwnsClass(ctx context.Context, execCtx *ToolExecutionContext, classID string) error {
	if _, err := AssertToolRole(execCtx.User, []string{"teacher", "admin"}); err != nil {
		return err
	}
	if _, err := AssertClassInSchool(ctx, execCtx, classID); err != nil {
		return err
	}
	if execCtx.User.Role == "admin" {
		return nil
	}
	if err := execCtx.Services.ClassSvc.EnsureTeacherOwnsClass(ctx, execCtx.User, classID); err != nil {
		return NewGuardError(http.StatusForbidden, "FORBIDDEN", "You do not manage this class", map[string]any{"classId": classID})
	}
	return nil
}

func AssertCanReadClass(ctx context.Context, execCtx *ToolExecutionContext, classID string) error {
	rec, err := AssertClassInSchool(ctx, execCtx, classID)
	if err != nil {
		return err
	}
	switch execCtx.User.Role {
	case "admin":
		return nil
	case "teacher":
		if rec.HomeroomTeacherID != nil && *rec.HomeroomTeacherID == execCtx.User.ID {
			return nil
		}
		var exists bool
		_ = execCtx.Services.Pool.QueryRow(ctx, `
			SELECT EXISTS(
				SELECT 1 FROM courses WHERE class_id = $1 AND teacher_user_id = $2
				UNION
				SELECT 1 FROM timetable_slots WHERE class_id = $1 AND teacher_user_id = $2
			)`, classID, execCtx.User.ID).Scan(&exists)
		if exists {
			return nil
		}
		return NewGuardError(http.StatusForbidden, "FORBIDDEN", "You are not authorized to access this class", map[string]any{"classId": classID})
	case "student":
		return AssertStudentEnrolledInClass(ctx, execCtx, classID, execCtx.User.ID)
	case "parent":
		var linked bool
		err := execCtx.Services.Pool.QueryRow(ctx, `
			SELECT EXISTS(
				SELECT 1 FROM parent_student_links psl
				JOIN class_enrollments ce ON ce.student_user_id = psl.student_user_id
				WHERE psl.parent_user_id = $1 AND ce.class_id = $2
			)`, execCtx.User.ID, classID).Scan(&linked)
		if err != nil || !linked {
			return NewGuardError(http.StatusForbidden, "FORBIDDEN", "You are not authorized to access this class", map[string]any{"classId": classID})
		}
		return nil
	default:
		return NewGuardError(http.StatusForbidden, "FORBIDDEN", "You are not authorized to access this class")
	}
}

func AssertStudentEnrolledInClass(ctx context.Context, execCtx *ToolExecutionContext, classID, studentID string) error {
	if _, err := AssertClassInSchool(ctx, execCtx, classID); err != nil {
		return err
	}
	if studentID == "" {
		studentID = execCtx.User.ID
	}
	var enrolled bool
	err := execCtx.Services.Pool.QueryRow(ctx, `
		SELECT EXISTS(
			SELECT 1 FROM class_enrollments WHERE class_id = $1 AND student_user_id = $2
		)`, classID, studentID).Scan(&enrolled)
	if err != nil || !enrolled {
		return NewGuardError(http.StatusForbidden, "FORBIDDEN", "Student is not enrolled in this class", map[string]any{"classId": classID})
	}
	return nil
}

func AssertParentLinkedToChild(ctx context.Context, execCtx *ToolExecutionContext, studentID string) error {
	if _, err := AssertToolRole(execCtx.User, []string{"parent"}); err != nil {
		return err
	}
	if execCtx.Services == nil || execCtx.Services.Pool == nil {
		return NewGuardError(http.StatusServiceUnavailable, "DB_UNAVAILABLE", "Database pool is not available")
	}
	var studentSchoolID string
	err := execCtx.Services.Pool.QueryRow(ctx, `
		SELECT u.school_id
		FROM parent_student_links psl
		JOIN users u ON u.id = psl.student_user_id
		WHERE psl.parent_user_id = $1 AND psl.student_user_id = $2
		LIMIT 1`, execCtx.User.ID, studentID).Scan(&studentSchoolID)
	if err != nil {
		return NewGuardError(http.StatusForbidden, "FORBIDDEN", "You are not linked to this student", map[string]any{"studentId": studentID})
	}
	return AssertSameSchool(execCtx.User, studentSchoolID, fmt.Sprintf(`student %q`, studentID))
}

func AssertCanAccessDocument(ctx context.Context, execCtx *ToolExecutionContext, documentID string) error {
	if execCtx.Services == nil || execCtx.Services.TextbookRepo == nil {
		return NewGuardError(http.StatusServiceUnavailable, "DB_UNAVAILABLE", "Database pool is not available")
	}
	doc, err := execCtx.Services.TextbookRepo.GetDocumentByID(ctx, documentID)
	if err != nil {
		return err
	}
	if doc == nil {
		return NewGuardError(http.StatusNotFound, "NOT_FOUND", fmt.Sprintf(`Document %q was not found`, documentID))
	}
	if err := AssertSameSchool(execCtx.User, doc.SchoolID, fmt.Sprintf(`document %q`, documentID)); err != nil {
		return err
	}
	if doc.ClassID != nil && *doc.ClassID != "" && execCtx.User.Role != "admin" {
		if err := AssertCanReadClass(ctx, execCtx, *doc.ClassID); err != nil {
			if doc.UploaderID != execCtx.User.ID {
				return NewGuardError(http.StatusForbidden, "FORBIDDEN", "You do not have permission to access this document", map[string]any{"documentId": documentID})
			}
		}
	}
	return nil
}

// AssertStudentTargetAccess resolves and authorizes a target student AuthUser for cross-role read tools.
func AssertStudentTargetAccess(ctx context.Context, execCtx *ToolExecutionContext, targetStudentID string) (*auth.AuthUser, error) {
	trimmed := strings.TrimSpace(targetStudentID)
	if execCtx.User.Role == "student" {
		if trimmed != "" && trimmed != execCtx.User.ID {
			return nil, NewGuardError(http.StatusForbidden, "FORBIDDEN", "Students can only access their own learning records")
		}
		return execCtx.User, nil
	}
	if trimmed == "" {
		return nil, NewGuardError(http.StatusBadRequest, "VALIDATION_ERROR", "studentId is required when invoking this tool as a parent, teacher, or admin")
	}
	if execCtx.Services == nil || execCtx.Services.AuthRepo == nil {
		return nil, NewGuardError(http.StatusServiceUnavailable, "DB_UNAVAILABLE", "Database pool is not available")
	}
	student, err := execCtx.Services.AuthRepo.FindUserByID(ctx, trimmed)
	if err != nil {
		return nil, err
	}
	if student == nil || student.Role != "student" {
		return nil, NewGuardError(http.StatusNotFound, "NOT_FOUND", fmt.Sprintf(`Student %q was not found`, trimmed))
	}
	if err := AssertSameSchool(execCtx.User, student.SchoolID, fmt.Sprintf(`student %q`, trimmed)); err != nil {
		return nil, err
	}
	if execCtx.User.Role == "parent" {
		if err := AssertParentLinkedToChild(ctx, execCtx, trimmed); err != nil {
			return nil, err
		}
	} else if execCtx.User.Role == "teacher" {
		var enrolled bool
		err := execCtx.Services.Pool.QueryRow(ctx, `
			SELECT EXISTS(
				SELECT 1
				FROM class_enrollments ce
				JOIN grades_classes gc ON gc.id = ce.class_id
				WHERE ce.student_user_id = $1 AND gc.homeroom_teacher_id = $2 AND gc.school_id = $3
			)`, trimmed, execCtx.User.ID, execCtx.User.SchoolID).Scan(&enrolled)
		if err != nil || !enrolled {
			return nil, NewGuardError(http.StatusForbidden, "FORBIDDEN", "You can only view knowledge graphs of students enrolled in your classes")
		}
	}
	return student, nil
}
