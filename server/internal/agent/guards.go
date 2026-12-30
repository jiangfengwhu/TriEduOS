package agent

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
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
	if ge, ok := errors.AsType[*GuardError](err); ok {
		return ge.Status, ge.Code, ge.Message
	}
	if ae, ok := errors.AsType[*apierror.AppError](err); ok {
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
	if slices.Contains(allowedRoles, user.Role) {
		return user, nil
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
	if execCtx == nil || execCtx.Services == nil || execCtx.Services.Pool == nil {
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
	if execCtx == nil {
		return NewGuardError(http.StatusUnauthorized, "UNAUTHORIZED", "Authentication required to invoke agent tools")
	}
	if _, err := AssertToolRole(execCtx.User, []string{"teacher", "admin"}); err != nil {
		return err
	}
	if _, err := AssertClassInSchool(ctx, execCtx, classID); err != nil {
		return err
	}
	if execCtx.User.Role == "admin" {
		return nil
	}
	if execCtx.Services == nil || execCtx.Services.ClassSvc == nil {
		return NewGuardError(http.StatusServiceUnavailable, "SERVICE_UNAVAILABLE", "Class service is not available")
	}
	if err := execCtx.Services.ClassSvc.EnsureTeacherOwnsClass(ctx, execCtx.User, classID); err != nil {
		return NewGuardError(http.StatusForbidden, "FORBIDDEN", "You do not manage this class", map[string]any{"classId": classID})
	}
	return nil
}

// AssertTeacherOwnsClasses 批量校验教师或管理员对一组班级的归属管理权限（O(1) 数据库查询）。
// 严格遵循 fail-closed 原则：校验班级存在性、同校隔离，且临时当日代课教师（ClassRoleSubstitute）不得放行。
func AssertTeacherOwnsClasses(ctx context.Context, execCtx *ToolExecutionContext, classIDs []string) error {
	if execCtx == nil {
		return NewGuardError(http.StatusUnauthorized, "UNAUTHORIZED", "Authentication required to invoke agent tools")
	}
	if _, err := AssertToolRole(execCtx.User, []string{"teacher", "admin"}); err != nil {
		return err
	}
	if execCtx.Services == nil || execCtx.Services.Pool == nil {
		return NewGuardError(http.StatusServiceUnavailable, "DB_UNAVAILABLE", "Database pool is not available")
	}

	uniqueIDs := make([]string, 0, len(classIDs))
	seen := make(map[string]struct{}, len(classIDs))
	for _, cid := range classIDs {
		cid = strings.TrimSpace(cid)
		if cid == "" {
			continue
		}
		if _, ok := seen[cid]; !ok {
			seen[cid] = struct{}{}
			uniqueIDs = append(uniqueIDs, cid)
		}
	}
	if len(uniqueIDs) == 0 {
		return nil
	}

	rows, err := execCtx.Services.Pool.Query(
		ctx,
		`SELECT id, school_id FROM grades_classes WHERE id = ANY($1::text[])`,
		uniqueIDs,
	)
	if err != nil {
		return err
	}
	schoolByClassID := make(map[string]string, len(uniqueIDs))
	for rows.Next() {
		var cid, schoolID string
		if scanErr := rows.Scan(&cid, &schoolID); scanErr != nil {
			rows.Close()
			return scanErr
		}
		schoolByClassID[cid] = schoolID
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return err
	}
	rows.Close()

	for _, cid := range uniqueIDs {
		schoolID, ok := schoolByClassID[cid]
		if !ok {
			return NewGuardError(http.StatusNotFound, "CLASS_NOT_FOUND", fmt.Sprintf(`Class %q was not found`, cid))
		}
		if err := AssertSameSchool(execCtx.User, schoolID, fmt.Sprintf(`class %q`, cid)); err != nil {
			return err
		}
	}
	if execCtx.User.Role == "admin" {
		return nil
	}

	roles, err := repository.NewClassAccessScope(execCtx.Services.Pool).ListTeacherClassRoles(ctx, execCtx.User, uniqueIDs)
	if err != nil {
		return err
	}
	for _, cid := range uniqueIDs {
		role := roles[cid]
		if role == "" || role == repository.ClassRoleSubstitute {
			return NewGuardError(http.StatusForbidden, "FORBIDDEN", "You do not manage this class", map[string]any{"classId": cid})
		}
	}
	return nil
}

// AssertTeacherClassAction 按领域层 ClassAccessScope 与 CanClassRolePerform 权限矩阵
// 校验教师或管理员是否具备目标班级的指定操作能力（如当日代课教师的考勤/课堂行为记分权限）。
// 遵循 fail-closed 原则：数据库查询异常显式返回错误，未知角色或动作一律拒绝。
func AssertTeacherClassAction(ctx context.Context, execCtx *ToolExecutionContext, classID string, action repository.ClassAction) error {
	if execCtx == nil {
		return NewGuardError(http.StatusUnauthorized, "UNAUTHORIZED", "Authentication required to invoke agent tools")
	}
	if _, err := AssertToolRole(execCtx.User, []string{"teacher", "admin"}); err != nil {
		return err
	}
	if _, err := AssertClassInSchool(ctx, execCtx, classID); err != nil {
		return err
	}
	roles, err := repository.NewClassAccessScope(execCtx.Services.Pool).ListTeacherClassRoles(ctx, execCtx.User, []string{classID})
	if err != nil {
		return err
	}
	return assertTeacherClassRoleForAction(roles[classID], classID, action)
}

func assertTeacherClassRoleForAction(role, classID string, action repository.ClassAction) error {
	if repository.CanClassRolePerform(role, action) {
		return nil
	}
	return NewGuardError(
		http.StatusForbidden,
		"FORBIDDEN",
		"You do not have permission to perform this action on this class",
		map[string]any{"classId": classID, "action": string(action)},
	)
}

func AssertCanReadClass(ctx context.Context, execCtx *ToolExecutionContext, classID string) error {
	if _, err := AssertClassInSchool(ctx, execCtx, classID); err != nil {
		return err
	}
	switch execCtx.User.Role {
	case "admin":
		return nil
	case "teacher":
		// 统一通过 ClassAccessScope 联合判定班主任、class_teachers、subjects_courses 与 class_timetable_slots，
		// 数据库查询异常显式上报，不再静默吞错。
		allowed, err := repository.NewClassAccessScope(execCtx.Services.Pool).CanTeacherReadClass(ctx, execCtx.User, classID, true)
		if err != nil {
			return err
		}
		if allowed {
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
	if err != nil {
		return err
	}
	if !enrolled {
		return NewGuardError(http.StatusForbidden, "FORBIDDEN", "Student is not enrolled in this class", map[string]any{"classId": classID})
	}
	return nil
}

func AssertParentLinkedToChild(ctx context.Context, execCtx *ToolExecutionContext, studentID string) error {
	if execCtx == nil {
		return NewGuardError(http.StatusUnauthorized, "UNAUTHORIZED", "Authentication required to invoke agent tools")
	}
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
	if execCtx == nil || execCtx.Services == nil || execCtx.Services.TextbookRepo == nil {
		return NewGuardError(http.StatusServiceUnavailable, "DB_UNAVAILABLE", "Database pool is not available")
	}
	doc, err := execCtx.Services.TextbookRepo.GetDocumentByID(ctx, documentID)
	if err != nil {
		return err
	}
	if doc == nil {
		return NewGuardError(http.StatusNotFound, "NOT_FOUND", fmt.Sprintf(`Document %q was not found`, documentID))
	}
	return assertCanAccessDocumentRecord(ctx, execCtx, doc, documentID, AssertCanReadClass)
}

func assertCanAccessDocumentRecord(
	ctx context.Context,
	execCtx *ToolExecutionContext,
	doc *repository.TextbookDocumentItem,
	documentID string,
	checkClassRead func(context.Context, *ToolExecutionContext, string) error,
) error {
	if err := AssertSameSchool(execCtx.User, doc.SchoolID, fmt.Sprintf(`document %q`, documentID)); err != nil {
		return err
	}
	if execCtx.User.Role == "admin" || doc.UploaderID == execCtx.User.ID {
		return nil
	}
	classID := ""
	if doc.ClassID != nil {
		classID = strings.TrimSpace(*doc.ClassID)
	}
	if classID == "" {
		if doc.SourceType == "courseware" && execCtx.User.Role != "teacher" {
			return NewGuardError(
				http.StatusForbidden,
				"FORBIDDEN",
				"You do not have permission to access this document",
				map[string]any{"documentId": documentID},
			)
		}
		return nil
	}
	if err := checkClassRead(ctx, execCtx, classID); err != nil {
		if ge, ok := errors.AsType[*GuardError](err); ok && (ge.Status == http.StatusForbidden || ge.Status == http.StatusNotFound) {
			return NewGuardError(
				http.StatusForbidden,
				"FORBIDDEN",
				"You do not have permission to access this document",
				map[string]any{"documentId": documentID},
			)
		}
		return err
	}
	return nil
}

// AssertStudentTargetAccess resolves and authorizes a target student AuthUser for cross-role read tools.
func AssertStudentTargetAccess(ctx context.Context, execCtx *ToolExecutionContext, targetStudentID string) (*auth.AuthUser, error) {
	if execCtx == nil || execCtx.User == nil {
		return nil, NewGuardError(http.StatusUnauthorized, "UNAUTHORIZED", "Authentication required to invoke agent tools")
	}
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
		if execCtx.Services.Pool == nil {
			return nil, NewGuardError(http.StatusServiceUnavailable, "DB_UNAVAILABLE", "Database pool is not available")
		}
		// 统一复用 ClassAccessScope 教师-学生关系校验，放行本班协作者并显式上报数据库错误。
		allowed, err := repository.NewClassAccessScope(execCtx.Services.Pool).IsTeacherOfStudentInSchool(
			ctx,
			execCtx.User.SchoolID,
			execCtx.User.ID,
			trimmed,
		)
		if err != nil {
			return nil, err
		}
		if !allowed {
			return nil, NewGuardError(http.StatusForbidden, "FORBIDDEN", "You can only view knowledge graphs of students enrolled in your classes")
		}
	}
	return student, nil
}
