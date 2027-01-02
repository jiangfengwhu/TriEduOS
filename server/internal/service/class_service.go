package service

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/csv"
	"errors"
	"fmt"
	"log/slog"
	"math/big"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/textutil"
)

type classStudentPasswordStore interface {
	IsTeacherOfClass(ctx context.Context, user *auth.AuthUser, classID string) (bool, error)
	ResetClassStudentPassword(ctx context.Context, schoolID, classID, studentID string, cred auth.PasswordHashResult, now time.Time) (*repository.ResetClassStudentPasswordResult, error)
	InsertRosterAuditLog(ctx context.Context, schoolID, classID, actorID string, targetStudentID *string, action string, details map[string]any)
}

// ClassService handles class CRUD, invite codes, student enrollment,
// class roster management, batch CSV email import, and roster audit logs.
type ClassService struct {
	classRepo           *repository.ClassRepository
	studentPasswordRepo classStudentPasswordStore
	auditSvc            *AuditService
	seatGuard           *SchoolSeatGuardService
	claimCipher         *auth.ClaimCodeCipher
	now                 func() time.Time
}

func (s *ClassService) SetAuditService(auditSvc *AuditService) {
	s.auditSvc = auditSvc
}

func (s *ClassService) SetSeatGuardService(guard *SchoolSeatGuardService) {
	if s != nil {
		s.seatGuard = guard
	}
}

func (s *ClassService) SetClaimCodeCipher(cipher *auth.ClaimCodeCipher) {
	s.claimCipher = cipher
}

func (s *ClassService) SetStudentPasswordStore(store classStudentPasswordStore) {
	s.studentPasswordRepo = store
}

func NewClassService(classRepo *repository.ClassRepository) *ClassService {
	var pwStore classStudentPasswordStore
	if classRepo != nil {
		pwStore = classRepo
	}
	return &ClassService{
		classRepo:           classRepo,
		studentPasswordRepo: pwStore,
		now:                 func() time.Time { return time.Now().UTC() },
	}
}

type CreateClassInput struct {
	ClassName    string `json:"className"`
	ClassNameEn  string `json:"classNameEn"`
	GradeLevel   int    `json:"gradeLevel"`
	Stage        string `json:"stage"`
	Subject      string `json:"subject"`
	AcademicYear string `json:"academicYear"`
}

type UpdateInviteCodeInput struct {
	IsActive  *bool                   `json:"isActive"`
	MaxUses   apierror.OptionalInt    `json:"maxUses"`
	ExpiresAt apierror.OptionalString `json:"expiresAt"`
}

type JoinClassResult struct {
	SchoolClass     *repository.SchoolClassSummary
	AlreadyEnrolled bool
}

type BatchImportStudentRowInput struct {
	Row                int    `json:"row,omitempty"`
	Email              string `json:"email"`
	DisplayName        string `json:"displayName,omitempty"`
	StudentNo          string `json:"studentNo,omitempty"`
	ParentPhone        string `json:"parentPhone,omitempty"`
	AllowDuplicateName bool   `json:"allowDuplicateName,omitempty"`
}

type BatchImportRowError struct {
	Row    int    `json:"row"`
	Email  string `json:"email"`
	Reason string `json:"reason"`
}

type BatchImportStudentsResult struct {
	Added            []repository.ClassStudentSummary   `json:"added"`
	UnclaimedCreated []repository.ClassStudentSummary   `json:"unclaimedCreated,omitempty"`
	AlreadyEnrolled  []string                           `json:"alreadyEnrolled"`
	NotFound         []string                           `json:"notFound"`
	PreInvited       []repository.ClassStudentPreInvite `json:"preInvited"`
	Errors           []BatchImportRowError              `json:"errors"`
	TotalProcessed   int                                `json:"totalProcessed"`
}

func inferStageFromGrade(gradeLevel int) string {
	if gradeLevel <= 6 {
		return "elementary"
	}
	if gradeLevel <= 9 {
		return "middle"
	}
	return "high"
}

func (s *ClassService) EnsureTeacherOwnsClass(ctx context.Context, user *auth.AuthUser, classID string) error {
	owns, err := s.classRepo.IsTeacherOfClass(ctx, user, classID)
	if err != nil {
		return err
	}
	if !owns {
		return apierror.Forbidden("FORBIDDEN", "You do not manage this class")
	}
	return nil
}

func (s *ClassService) EnsureCanManageClassLifecycle(ctx context.Context, user *auth.AuthUser, classID string) error {
	role, err := s.classRepo.GetUserClassRole(ctx, user, classID)
	if err != nil {
		return err
	}
	if role != "homeroom" && role != "admin" {
		return apierror.Forbidden("FORBIDDEN", "Only the homeroom teacher or school admin can perform this class management action")
	}
	return nil
}

func (s *ClassService) ListClassesForUserWithStatus(ctx context.Context, user *auth.AuthUser, rawStatus string) ([]repository.SchoolClassSummary, error) {
	status := strings.ToLower(strings.TrimSpace(rawStatus))
	if status == "" {
		status = "active"
	}
	switch status {
	case "active", "archived", "all":
		return s.classRepo.ListClassesForUserByStatus(ctx, user, status)
	default:
		return nil, apierror.BadRequest("VALIDATION_ERROR", "status must be one of active, archived, or all")
	}
}

func (s *ClassService) CreateClass(ctx context.Context, teacher *auth.AuthUser, input CreateClassInput) (*repository.SchoolClassSummary, *repository.ClassInviteCodeInfo, error) {
	className := strings.TrimSpace(input.ClassName)
	if className == "" {
		return nil, nil, apierror.BadRequest("INVALID_CLASS_NAME", "Class name is required")
	}
	if input.GradeLevel < 1 || input.GradeLevel > 12 {
		return nil, nil, apierror.BadRequest("INVALID_GRADE", "Grade level must be an integer between 1 and 12")
	}

	stage := strings.TrimSpace(input.Stage)
	if stage != "elementary" && stage != "middle" && stage != "high" {
		stage = inferStageFromGrade(input.GradeLevel)
	}
	classNameEn := strings.TrimSpace(input.ClassNameEn)
	if classNameEn == "" {
		classNameEn = className
	}
	subject := strings.TrimSpace(input.Subject)
	academicYear := strings.TrimSpace(input.AcademicYear)
	if academicYear == "" {
		academicYear = "2025-2026"
	}

	code, err := auth.GenerateShareCode("CLS", 6)
	if err != nil {
		return nil, nil, err
	}

	return s.classRepo.CreateClassWithInvite(
		ctx,
		teacher.SchoolID,
		auth.NewID("cls", 8),
		stage,
		input.GradeLevel,
		className,
		classNameEn,
		subject,
		academicYear,
		teacher.ID,
		auth.NewID("inv", 10),
		code,
	)
}

func (s *ClassService) GetOrCreateClassInviteCode(ctx context.Context, teacher *auth.AuthUser, classID string) (*repository.ClassInviteCodeInfo, error) {
	if err := s.EnsureTeacherOwnsClass(ctx, teacher, classID); err != nil {
		return nil, err
	}
	existing, err := s.classRepo.FindLatestInviteCode(ctx, classID)
	if err != nil {
		return nil, err
	}
	if existing != nil {
		return existing, nil
	}
	return s.RotateClassInviteCode(ctx, teacher, classID)
}

func (s *ClassService) RotateClassInviteCode(ctx context.Context, teacher *auth.AuthUser, classID string) (*repository.ClassInviteCodeInfo, error) {
	if err := s.EnsureTeacherOwnsClass(ctx, teacher, classID); err != nil {
		return nil, err
	}
	if cls, err := s.classRepo.GetClassSummaryByID(ctx, classID); err != nil {
		return nil, err
	} else if cls != nil && cls.ArchivedAt != nil {
		return nil, apierror.BadRequest("CLASS_ARCHIVED", "Archived classes cannot rotate invite codes")
	}
	prevInvite, _ := s.classRepo.FindLatestInviteCode(ctx, classID)
	code, err := auth.GenerateShareCode("CLS", 6)
	if err != nil {
		return nil, err
	}
	rotated, err := s.classRepo.RotateInviteCode(ctx, classID, auth.NewID("inv", 10), code, teacher.ID)
	if err != nil {
		return nil, err
	}
	if s.auditSvc != nil {
		beforeSnap := map[string]any{"classId": classID}
		if prevInvite != nil {
			beforeSnap["inviteId"] = prevInvite.ID
			beforeSnap["code"] = prevInvite.Code
			beforeSnap["isActive"] = prevInvite.IsActive
		}
		if err := s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:       teacher.SchoolID,
			ActorID:        teacher.ID,
			ActorRole:      teacher.Role,
			Action:         "class_roster.invite_rotated",
			ResourceType:   "class_invite_code",
			ResourceID:     classID,
			BeforeSnapshot: beforeSnap,
			AfterSnapshot: map[string]any{
				"classId":  classID,
				"inviteId": rotated.ID,
				"code":     rotated.Code,
				"isActive": rotated.IsActive,
			},
		}); err != nil {
			return nil, err
		}
	}
	return rotated, nil
}

func (s *ClassService) UpdateClassInviteCode(ctx context.Context, teacher *auth.AuthUser, classID string, input UpdateInviteCodeInput) (*repository.ClassInviteCodeInfo, error) {
	if err := s.EnsureTeacherOwnsClass(ctx, teacher, classID); err != nil {
		return nil, err
	}
	if cls, err := s.classRepo.GetClassSummaryByID(ctx, classID); err != nil {
		return nil, err
	} else if cls != nil && cls.ArchivedAt != nil {
		return nil, apierror.BadRequest("CLASS_ARCHIVED", "Archived classes cannot update invite codes")
	}

	if input.MaxUses.Set && !input.MaxUses.Null {
		if input.MaxUses.Value < 1 || input.MaxUses.Value > 10000 {
			return nil, apierror.BadRequest("VALIDATION_ERROR", "maxUses must be a positive integer (1..10000) or null")
		}
	}

	var parsedExpiresAt *time.Time
	expiresUpdated := false
	if input.ExpiresAt.Set {
		expiresUpdated = true
		if !input.ExpiresAt.Null && strings.TrimSpace(input.ExpiresAt.Value) != "" {
			parsed, err := parseISO8601(strings.TrimSpace(input.ExpiresAt.Value))
			if err != nil {
				return nil, apierror.BadRequest("VALIDATION_ERROR", "expiresAt must be a valid ISO-8601 timestamp or null")
			}
			t := parsed.UTC()
			parsedExpiresAt = &t
		}
	}

	current, err := s.GetOrCreateClassInviteCode(ctx, teacher, classID)
	if err != nil {
		return nil, err
	}

	nextIsActive := current.IsActive
	if input.IsActive != nil {
		nextIsActive = *input.IsActive
	}

	nextMaxUses := current.MaxUses
	if input.MaxUses.Set {
		if input.MaxUses.Null {
			nextMaxUses = nil
		} else {
			v := input.MaxUses.Value
			nextMaxUses = &v
		}
	}

	var nextExpiresAt *time.Time
	if expiresUpdated {
		nextExpiresAt = parsedExpiresAt
	} else if current.ExpiresAt != nil {
		if t, err := parseISO8601(*current.ExpiresAt); err == nil {
			u := t.UTC()
			nextExpiresAt = &u
		}
	}

	if err := s.classRepo.UpdateInviteCode(ctx, current.ID, nextIsActive, nextMaxUses, nextExpiresAt); err != nil {
		return nil, err
	}

	nextExpiresStr := repository.FormatISOPtr(nextExpiresAt)
	s.classRepo.InsertRosterAuditLog(ctx, teacher.SchoolID, classID, teacher.ID, nil, "invite_updated", map[string]any{
		"inviteId":  current.ID,
		"code":      current.Code,
		"isActive":  nextIsActive,
		"maxUses":   nextMaxUses,
		"expiresAt": nextExpiresStr,
	})
	if s.auditSvc != nil {
		if err := s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     teacher.SchoolID,
			ActorID:      teacher.ID,
			ActorRole:    teacher.Role,
			Action:       "class_roster.invite_updated",
			ResourceType: "class_invite_code",
			ResourceID:   classID,
			BeforeSnapshot: map[string]any{
				"inviteId":  current.ID,
				"code":      current.Code,
				"isActive":  current.IsActive,
				"maxUses":   current.MaxUses,
				"expiresAt": current.ExpiresAt,
			},
			AfterSnapshot: map[string]any{
				"inviteId":  current.ID,
				"code":      current.Code,
				"isActive":  nextIsActive,
				"maxUses":   nextMaxUses,
				"expiresAt": nextExpiresStr,
			},
		}); err != nil {
			return nil, err
		}
	}

	updated := *current
	updated.IsActive = nextIsActive
	updated.MaxUses = nextMaxUses
	updated.ExpiresAt = nextExpiresStr
	return &updated, nil
}

func (s *ClassService) JoinClassByCode(ctx context.Context, student *auth.AuthUser, rawCode string) (*JoinClassResult, error) {
	code := strings.ToUpper(strings.TrimSpace(rawCode))
	if code == "" {
		return nil, apierror.BadRequest("INVALID_CODE", "Invite code is required")
	}
	if student == nil || strings.TrimSpace(student.SchoolID) == "" {
		return nil, apierror.NotFound("INVALID_INVITE_CODE", "Invite code is invalid or expired")
	}

	invite, err := s.classRepo.FindActiveInviteByCode(ctx, code)
	if err != nil {
		return nil, err
	}
	if invite == nil {
		if archived, aErr := s.classRepo.IsInviteCodeForArchivedClass(ctx, code, student.SchoolID); aErr == nil && archived {
			return nil, apierror.BadRequest("CLASS_ARCHIVED", "This class has been archived and is no longer accepting new enrollments")
		}
		return nil, apierror.NotFound("INVALID_INVITE_CODE", "Invite code is invalid or expired")
	}
	if strings.TrimSpace(invite.SchoolID) == "" || invite.SchoolID != student.SchoolID {
		return nil, apierror.NotFound("INVALID_INVITE_CODE", "Invite code is invalid or expired")
	}
	if invite.ClassArchived {
		return nil, apierror.BadRequest("CLASS_ARCHIVED", "This class has been archived and is no longer accepting new enrollments")
	}
	if invite.ExpiresAt != nil && !invite.ExpiresAt.After(s.now()) {
		return nil, apierror.BadRequest("INVITE_EXPIRED", "Invite code has expired")
	}
	if invite.MaxUses != nil && invite.UseCount >= *invite.MaxUses {
		return nil, apierror.BadRequest("INVITE_LIMIT_REACHED", "Invite code usage limit reached")
	}

	var alreadyEnrolled bool
	enrollFn := func() error {
		var eErr error
		alreadyEnrolled, eErr = s.classRepo.EnrollStudentByInvite(ctx, auth.NewID("enr", 10), invite.ClassID, student.ID, invite.ID, code)
		if eErr != nil {
			if errors.Is(eErr, repository.ErrCrossSchoolEnrollment) {
				return apierror.NotFound("INVALID_INVITE_CODE", "Invite code is invalid or expired")
			}
			return eErr
		}
		return nil
	}
	if s.seatGuard != nil {
		enrolledSet, _ := s.classRepo.ListEnrolledStudentIDs(ctx, invite.ClassID)
		if _, exists := enrolledSet[student.ID]; !exists {
			// 已注册学生通过邀请码加班不新增 users 席位，仅在锁外校验套餐未过期/暂停，不竞争学校级席位写锁。
			if err := s.seatGuard.CheckPlanActive(ctx, student.SchoolID); err != nil {
				return nil, err
			}
		}
	}
	if err := enrollFn(); err != nil {
		return nil, err
	}

	cls, err := s.classRepo.GetClassSummaryByID(ctx, invite.ClassID)
	if err != nil {
		return nil, err
	}
	if cls == nil {
		return nil, apierror.NotFound("CLASS_NOT_FOUND", "Class not found")
	}

	return &JoinClassResult{
		SchoolClass:     cls,
		AlreadyEnrolled: alreadyEnrolled,
	}, nil
}

func (s *ClassService) ListClassStudents(ctx context.Context, user *auth.AuthUser, classID string) ([]repository.ClassStudentSummary, error) {
	role, err := s.classRepo.GetUserClassRole(ctx, user, classID)
	if err != nil {
		return nil, err
	}
	if !repository.CanClassRolePerform(role, repository.ClassActionRead) {
		return nil, apierror.Forbidden("FORBIDDEN", "You do not manage this class")
	}
	students, err := s.classRepo.ListClassStudents(ctx, classID)
	if err != nil {
		return nil, err
	}
	if role == repository.ClassRoleSubstitute {
		sanitized := make([]repository.ClassStudentSummary, len(students))
		for i, st := range students {
			sanitized[i] = repository.ClassStudentSummary{
				StudentID:     st.StudentID,
				DisplayName:   st.DisplayName,
				DisplayNameEn: st.DisplayNameEn,
				StudentNo:     st.StudentNo,
				Status:        st.Status,
				EnrolledAt:    st.EnrolledAt,
			}
		}
		return sanitized, nil
	}
	return students, nil
}

func (s *ClassService) RemoveStudentFromClass(ctx context.Context, user *auth.AuthUser, classID, studentID string) error {
	if err := s.EnsureTeacherOwnsClass(ctx, user, classID); err != nil {
		return err
	}
	found, fallbackClassID, err := s.classRepo.RemoveStudentFromClass(ctx, classID, studentID)
	if err != nil {
		return err
	}
	if !found {
		return apierror.NotFound("STUDENT_NOT_IN_CLASS", "Student is not enrolled in this class")
	}

	target := studentID
	s.classRepo.InsertRosterAuditLog(ctx, user.SchoolID, classID, user.ID, &target, "student_removed", map[string]any{
		"fallbackClassId": fallbackClassID,
	})
	if s.auditSvc != nil {
		if err := s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     user.SchoolID,
			ActorID:      user.ID,
			ActorRole:    user.Role,
			Action:       "class_roster.student_removed",
			ResourceType: "class_roster",
			ResourceID:   classID + ":" + studentID,
			BeforeSnapshot: map[string]any{
				"classId":   classID,
				"studentId": studentID,
				"enrolled":  true,
			},
			AfterSnapshot: map[string]any{
				"classId":         classID,
				"studentId":       studentID,
				"enrolled":        false,
				"fallbackClassId": fallbackClassID,
			},
		}); err != nil {
			return err
		}
	}
	return nil
}

func (s *ClassService) ListClassPreInvites(ctx context.Context, user *auth.AuthUser, classID string) ([]repository.ClassStudentPreInvite, error) {
	if err := s.EnsureTeacherOwnsClass(ctx, user, classID); err != nil {
		return nil, err
	}
	return s.classRepo.ListClassPreInvites(ctx, classID)
}

func (s *ClassService) RevokeClassPreInvite(ctx context.Context, user *auth.AuthUser, classID, preInviteID string) error {
	if err := s.EnsureTeacherOwnsClass(ctx, user, classID); err != nil {
		return err
	}
	revoked, err := s.classRepo.RevokeClassPreInvite(ctx, classID, preInviteID)
	if err != nil {
		return err
	}
	if !revoked {
		return apierror.NotFound("PRE_INVITE_NOT_FOUND", "Pending pre-invite not found")
	}
	s.classRepo.InsertRosterAuditLog(ctx, user.SchoolID, classID, user.ID, nil, "pre_invite_revoked", map[string]any{
		"preInviteId": preInviteID,
	})
	return nil
}

func (s *ClassService) BatchImportClassStudents(ctx context.Context, user *auth.AuthUser, classID string, rawEmails []string) (*BatchImportStudentsResult, error) {
	items := make([]BatchImportStudentRowInput, 0, len(rawEmails))
	for i, email := range rawEmails {
		items = append(items, BatchImportStudentRowInput{
			Row:   i + 1,
			Email: email,
		})
	}
	return s.BatchImportClassStudentRows(ctx, user, classID, items)
}

func (s *ClassService) BatchImportClassStudentRows(ctx context.Context, user *auth.AuthUser, classID string, rawItems []BatchImportStudentRowInput) (*BatchImportStudentsResult, error) {
	if err := s.EnsureTeacherOwnsClass(ctx, user, classID); err != nil {
		return nil, err
	}
	if len(rawItems) == 0 {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "items must be a non-empty array")
	}
	if len(rawItems) > 1000 {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "Batch import supports at most 1000 rows per request")
	}

	type cleanEmailRow struct {
		row         int
		email       string
		displayName string
		studentNo   string
		parentPhone string
	}
	type cleanNoEmailRow struct {
		row                int
		displayName        string
		studentNo          string
		parentPhone        string
		allowDuplicateName bool
	}

	seenEmails := make(map[string]struct{}, len(rawItems))
	seenStudentNos := make(map[string]struct{}, len(rawItems))
	bareNameCounts := make(map[string]int)
	normalizedEmails := make([]string, 0, len(rawItems))
	normalizedStudentNos := make([]string, 0, len(rawItems))
	emailRows := make([]cleanEmailRow, 0, len(rawItems))
	noEmailRows := make([]cleanNoEmailRow, 0)
	rowErrors := make([]BatchImportRowError, 0)

	// First pass: count bare-name rows (no email, no studentNo, no parentPhone) to detect duplicate-name risk.
	for _, raw := range rawItems {
		cleanEmail := strings.ToLower(strings.TrimSpace(raw.Email))
		name := strings.TrimSpace(raw.DisplayName)
		stuNo := strings.TrimSpace(raw.StudentNo)
		parentPhone := strings.TrimSpace(raw.ParentPhone)
		if cleanEmail == "" && stuNo == "" && parentPhone == "" && name != "" {
			bareNameCounts[name]++
		}
	}

	for idx, raw := range rawItems {
		rowNum := raw.Row
		if rowNum <= 0 {
			rowNum = idx + 1
		}
		cleanEmail := strings.ToLower(strings.TrimSpace(raw.Email))
		name := strings.TrimSpace(raw.DisplayName)
		stuNo := strings.TrimSpace(raw.StudentNo)
		parentPhone := strings.TrimSpace(raw.ParentPhone)

		if cleanEmail == "" && name == "" {
			continue
		}

		// Path A: Row has an email -> match existing same-school student or create unclaimed placeholder account.
		if cleanEmail != "" {
			if !emailRegex.MatchString(cleanEmail) {
				rowErrors = append(rowErrors, BatchImportRowError{
					Row:    rowNum,
					Email:  strings.TrimSpace(raw.Email),
					Reason: "INVALID_EMAIL",
				})
				continue
			}
			if parentPhone != "" && !phoneRegex.MatchString(parentPhone) {
				rowErrors = append(rowErrors, BatchImportRowError{
					Row:    rowNum,
					Email:  strings.TrimSpace(raw.Email),
					Reason: "INVALID_PHONE",
				})
				continue
			}
			if _, dup := seenEmails[cleanEmail]; dup {
				continue
			}
			seenEmails[cleanEmail] = struct{}{}
			normalizedEmails = append(normalizedEmails, cleanEmail)
			emailRows = append(emailRows, cleanEmailRow{
				row:         rowNum,
				email:       cleanEmail,
				displayName: name,
				studentNo:   stuNo,
				parentPhone: parentPhone,
			})
			continue
		}

		// Path B: Email-less K12 row (displayName required; optional studentNo & parentPhone).
		if parentPhone != "" && !phoneRegex.MatchString(parentPhone) {
			rowErrors = append(rowErrors, BatchImportRowError{
				Row:    rowNum,
				Email:  name,
				Reason: "INVALID_PHONE",
			})
			continue
		}
		if stuNo != "" {
			if _, dup := seenStudentNos[stuNo]; dup {
				rowErrors = append(rowErrors, BatchImportRowError{
					Row:    rowNum,
					Email:  stuNo,
					Reason: "DUPLICATE_STUDENT_NO",
				})
				continue
			}
			seenStudentNos[stuNo] = struct{}{}
			normalizedStudentNos = append(normalizedStudentNos, stuNo)
		} else if parentPhone == "" && bareNameCounts[name] > 1 && !raw.AllowDuplicateName {
			rowErrors = append(rowErrors, BatchImportRowError{
				Row:    rowNum,
				Email:  name,
				Reason: "DUPLICATE_NAME_CONFIRM_REQUIRED",
			})
			continue
		}

		noEmailRows = append(noEmailRows, cleanNoEmailRow{
			row:                rowNum,
			displayName:        name,
			studentNo:          stuNo,
			parentPhone:        parentPhone,
			allowDuplicateName: raw.AllowDuplicateName,
		})
	}

	if len(emailRows) == 0 && len(noEmailRows) == 0 && len(rowErrors) == 0 {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "No valid student rows provided")
	}

	userByEmail := make(map[string]repository.MatchedStudentRow)
	if len(normalizedEmails) > 0 {
		matchedRows, err := s.classRepo.FindSchoolStudentsByEmails(ctx, user.SchoolID, normalizedEmails)
		if err != nil {
			return nil, err
		}
		for _, row := range matchedRows {
			userByEmail[strings.ToLower(row.Email)] = row
		}
	}

	userByStudentNo := make(map[string]repository.MatchedStudentRow)
	if len(normalizedStudentNos) > 0 {
		matchedRows, err := s.classRepo.FindSchoolStudentsByStudentNos(ctx, user.SchoolID, normalizedStudentNos)
		if err != nil {
			return nil, err
		}
		for _, row := range matchedRows {
			if row.StudentNo != "" {
				userByStudentNo[row.StudentNo] = row
			}
		}
	}

	enrolledSet, err := s.classRepo.ListEnrolledStudentIDs(ctx, classID)
	if err != nil {
		return nil, err
	}

	added := make([]repository.ClassStudentSummary, 0)
	unclaimedCreated := make([]repository.ClassStudentSummary, 0)
	alreadyEnrolled := make([]string, 0)
	notFound := make([]string, 0)
	preInviteInputs := make([]repository.PreInviteUpsertItem, 0)
	toInsertIDs := make([]string, 0)
	unclaimedToCreate := make([]repository.UnclaimedStudentImportRow, 0)
	nowISO := repository.FormatISO(s.now())

	unregisteredEmailRows := make([]cleanEmailRow, 0)
	unregisteredEmails := make([]string, 0)
	for _, item := range emailRows {
		matched, ok := userByEmail[item.email]
		if !ok {
			unregisteredEmailRows = append(unregisteredEmailRows, item)
			unregisteredEmails = append(unregisteredEmails, item.email)
			continue
		}
		if _, exists := enrolledSet[matched.ID]; exists {
			alreadyEnrolled = append(alreadyEnrolled, item.email)
			continue
		}
		enrolledSet[matched.ID] = struct{}{}
		toInsertIDs = append(toInsertIDs, matched.ID)
		added = append(added, repository.ClassStudentSummary{
			StudentID:     matched.ID,
			DisplayName:   matched.DisplayName,
			DisplayNameEn: matched.DisplayNameEn,
			Email:         matched.Email,
			StudentNo:     matched.StudentNo,
			Status:        matched.Status,
			ParentPhone:   matched.ParentPhone,
			EnrolledAt:    nowISO,
		})
	}

	if len(unregisteredEmailRows) > 0 {
		existingGlobalEmails, err := s.classRepo.FindExistingEmails(ctx, unregisteredEmails)
		if err != nil {
			return nil, err
		}
		for _, item := range unregisteredEmailRows {
			if _, conflict := existingGlobalEmails[item.email]; conflict {
				rowErrors = append(rowErrors, BatchImportRowError{
					Row:    item.row,
					Email:  item.email,
					Reason: "EMAIL_CONFLICT",
				})
				continue
			}
			displayName := strings.TrimSpace(item.displayName)
			if displayName == "" {
				if at := strings.Index(item.email, "@"); at > 0 {
					displayName = item.email[:at]
				} else {
					displayName = item.email
				}
			}
			userID := auth.NewID("usr_student", 8)
			claimCode, err := auth.GenerateStudentClaimCode()
			if err != nil {
				return nil, err
			}
			claimCodeHash := auth.HashStudentClaimCode(claimCode)
			var claimCodeCiphertext string
			if s.claimCipher != nil {
				ct, encErr := s.claimCipher.Encrypt(claimCode)
				if encErr != nil {
					return nil, encErr
				}
				claimCodeCiphertext = ct
			}
			claimCodeExpiresAt := s.now().Add(studentClaimCodeTTL)
			unclaimedToCreate = append(unclaimedToCreate, repository.UnclaimedStudentImportRow{
				UserID:               userID,
				ProfileID:            auth.NewID("prf", 10),
				EnrollmentID:         auth.NewID("enr", 10),
				Email:                item.email,
				DisplayName:          displayName,
				DisplayNameEn:        displayName,
				StudentNo:            item.studentNo,
				ParentPhone:          item.parentPhone,
				ClaimCodeID:          auth.NewID("scc", 10),
				ClaimCodeHash:        claimCodeHash,
				ClaimCodeCiphertext:  claimCodeCiphertext,
				ClaimCodeExpiresAt:   claimCodeExpiresAt,
				ClaimCodeMaxAttempts: studentClaimCodeMaxAttempts,
				ClaimCodeCreatedBy:   user.ID,
			})
			summary := repository.ClassStudentSummary{
				StudentID:          userID,
				DisplayName:        displayName,
				DisplayNameEn:      displayName,
				Email:              item.email,
				StudentNo:          item.studentNo,
				Status:             "unclaimed",
				ParentPhone:        item.parentPhone,
				EnrolledAt:         nowISO,
				ClaimCode:          claimCode,
				ClaimCodeExpiresAt: claimCodeExpiresAt.UTC().Format(time.RFC3339),
			}
			enrolledSet[userID] = struct{}{}
			added = append(added, summary)
			unclaimedCreated = append(unclaimedCreated, summary)
		}
	}

	for _, item := range noEmailRows {
		if item.studentNo != "" {
			if matched, ok := userByStudentNo[item.studentNo]; ok {
				if _, exists := enrolledSet[matched.ID]; exists {
					alreadyEnrolled = append(alreadyEnrolled, item.studentNo)
					continue
				}
				enrolledSet[matched.ID] = struct{}{}
				toInsertIDs = append(toInsertIDs, matched.ID)
				added = append(added, repository.ClassStudentSummary{
					StudentID:     matched.ID,
					DisplayName:   matched.DisplayName,
					DisplayNameEn: matched.DisplayNameEn,
					Email:         matched.Email,
					StudentNo:     matched.StudentNo,
					Status:        matched.Status,
					ParentPhone:   matched.ParentPhone,
					EnrolledAt:    nowISO,
				})
				continue
			}
		}

		// Create a new unclaimed placeholder student account and enroll into class.
		userID := auth.NewID("usr_student", 8)
		placeholderEmail := fmt.Sprintf("unclaimed+%s@placeholder.trieduos.local", userID)
		claimCode, err := auth.GenerateStudentClaimCode()
		if err != nil {
			return nil, err
		}
		claimCodeHash := auth.HashStudentClaimCode(claimCode)
		var claimCodeCiphertext string
		if s.claimCipher != nil {
			ct, encErr := s.claimCipher.Encrypt(claimCode)
			if encErr != nil {
				return nil, encErr
			}
			claimCodeCiphertext = ct
		}
		claimCodeExpiresAt := s.now().Add(studentClaimCodeTTL)
		unclaimedToCreate = append(unclaimedToCreate, repository.UnclaimedStudentImportRow{
			UserID:               userID,
			ProfileID:            auth.NewID("prf", 10),
			EnrollmentID:         auth.NewID("enr", 10),
			Email:                placeholderEmail,
			DisplayName:          item.displayName,
			DisplayNameEn:        item.displayName,
			StudentNo:            item.studentNo,
			ParentPhone:          item.parentPhone,
			ClaimCodeID:          auth.NewID("scc", 10),
			ClaimCodeHash:        claimCodeHash,
			ClaimCodeCiphertext:  claimCodeCiphertext,
			ClaimCodeExpiresAt:   claimCodeExpiresAt,
			ClaimCodeMaxAttempts: studentClaimCodeMaxAttempts,
			ClaimCodeCreatedBy:   user.ID,
		})
		summary := repository.ClassStudentSummary{
			StudentID:          userID,
			DisplayName:        item.displayName,
			DisplayNameEn:      item.displayName,
			Email:              placeholderEmail,
			StudentNo:          item.studentNo,
			Status:             "unclaimed",
			ParentPhone:        item.parentPhone,
			EnrolledAt:         nowISO,
			ClaimCode:          claimCode,
			ClaimCodeExpiresAt: claimCodeExpiresAt.UTC().Format(time.RFC3339),
		}
		enrolledSet[userID] = struct{}{}
		added = append(added, summary)
		unclaimedCreated = append(unclaimedCreated, summary)
	}

	// 仅对实际新增 users 席位的 CreateUnclaimedStudentsAndEnroll 持有咨询锁事务；
	// 不新增席位的 BatchEnrollStudents 与 UpsertClassPreInvites 在锁外执行，避免阻塞同校其他操作。
	if len(unclaimedToCreate) > 0 {
		if s.seatGuard != nil {
			if err := s.seatGuard.WithSchoolSeatLockTx(ctx, user.SchoolID, len(unclaimedToCreate), func(tx pgx.Tx) error {
				if tx != nil {
					return s.classRepo.CreateUnclaimedStudentsAndEnrollTx(ctx, tx, user.SchoolID, classID, unclaimedToCreate)
				}
				return s.classRepo.CreateUnclaimedStudentsAndEnroll(ctx, user.SchoolID, classID, unclaimedToCreate)
			}); err != nil {
				return nil, err
			}
		} else if err := s.classRepo.CreateUnclaimedStudentsAndEnroll(ctx, user.SchoolID, classID, unclaimedToCreate); err != nil {
			return nil, err
		}
	} else if s.seatGuard != nil && (len(preInviteInputs) > 0 || len(toInsertIDs) > 0) {
		if err := s.seatGuard.CheckPlanActive(ctx, user.SchoolID); err != nil {
			return nil, err
		}
	}

	if err := s.classRepo.BatchEnrollStudents(ctx, classID, toInsertIDs); err != nil {
		return nil, err
	}
	preInvited, err := s.classRepo.UpsertClassPreInvites(ctx, user.SchoolID, classID, user.ID, preInviteInputs)
	if err != nil {
		return nil, err
	}

	totalProcessed := len(emailRows) + len(noEmailRows) + len(rowErrors)
	s.classRepo.InsertRosterAuditLog(ctx, user.SchoolID, classID, user.ID, nil, "batch_imported", map[string]any{
		"totalProcessed":        totalProcessed,
		"addedCount":            len(added),
		"unclaimedCreatedCount": len(unclaimedCreated),
		"alreadyEnrolledCount":  len(alreadyEnrolled),
		"notFoundCount":         len(notFound),
		"preInvitedCount":       len(preInvited),
		"errorCount":            len(rowErrors),
	})
	if s.auditSvc != nil {
		if err := s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     user.SchoolID,
			ActorID:      user.ID,
			ActorRole:    user.Role,
			Action:       "class_roster.batch_imported",
			ResourceType: "class_roster",
			ResourceID:   classID,
			BeforeSnapshot: map[string]any{
				"classId":        classID,
				"requestedCount": totalProcessed,
			},
			AfterSnapshot: map[string]any{
				"classId":               classID,
				"totalProcessed":        totalProcessed,
				"addedCount":            len(added),
				"unclaimedCreatedCount": len(unclaimedCreated),
				"addedStudentIds":       toInsertIDs,
				"alreadyEnrolledCount":  len(alreadyEnrolled),
				"notFoundCount":         len(notFound),
				"preInvitedCount":       len(preInvited),
				"errorCount":            len(rowErrors),
			},
		}); err != nil {
			return nil, err
		}
	}

	return &BatchImportStudentsResult{
		Added:            added,
		UnclaimedCreated: unclaimedCreated,
		AlreadyEnrolled:  alreadyEnrolled,
		NotFound:         notFound,
		PreInvited:       preInvited,
		Errors:           rowErrors,
		TotalProcessed:   totalProcessed,
	}, nil
}

func parseISO8601(raw string) (time.Time, error) {
	if t, err := time.Parse(time.RFC3339Nano, raw); err == nil {
		return t, nil
	}
	return time.Parse(time.RFC3339, raw)
}

// ==================== Class Study Groups ====================

type StudyGroupInput struct {
	Name        string   `json:"name"`
	Tier        string   `json:"tier"`
	Description string   `json:"description"`
	StudentIDs  []string `json:"studentIds"`
}

func normalizeStudyGroupTier(raw string) (string, bool) {
	t := strings.ToLower(strings.TrimSpace(raw))
	if t == "" {
		return "custom", true
	}
	switch t {
	case "foundation", "standard", "challenge", "custom":
		return t, true
	default:
		return "", false
	}
}

func (s *ClassService) ListClassStudyGroups(ctx context.Context, user *auth.AuthUser, classID string) ([]repository.ClassStudyGroup, error) {
	if err := s.EnsureTeacherOwnsClass(ctx, user, classID); err != nil {
		return nil, err
	}
	return s.classRepo.ListClassStudyGroups(ctx, user.SchoolID, classID)
}

func (s *ClassService) CreateClassStudyGroup(ctx context.Context, user *auth.AuthUser, classID string, input StudyGroupInput) (*repository.ClassStudyGroup, error) {
	if err := s.EnsureTeacherOwnsClass(ctx, user, classID); err != nil {
		return nil, err
	}
	name := strings.TrimSpace(input.Name)
	if name == "" || len([]rune(name)) > 60 {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "Study group name must be between 1 and 60 characters")
	}
	tier, ok := normalizeStudyGroupTier(input.Tier)
	if !ok {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "Invalid study group tier; must be foundation, standard, challenge, or custom")
	}
	desc := strings.TrimSpace(input.Description)
	studentIDs := textutil.DedupeTrimmedStrings(input.StudentIDs)
	if len(studentIDs) > 0 {
		invalid, err := s.classRepo.FindInvalidClassStudentIDs(ctx, classID, studentIDs)
		if err != nil {
			return nil, apierror.Internal("Failed to validate study group members")
		}
		if len(invalid) > 0 {
			return nil, apierror.BadRequest("VALIDATION_ERROR", "Some students are not enrolled in this class")
		}
	}
	group, err := s.classRepo.CreateClassStudyGroup(ctx, user.SchoolID, classID, name, tier, desc, studentIDs, user.ID)
	if err != nil {
		return nil, apierror.Internal("Failed to create study group")
	}
	return group, nil
}

func (s *ClassService) UpdateClassStudyGroup(ctx context.Context, user *auth.AuthUser, classID, groupID string, input StudyGroupInput) (*repository.ClassStudyGroup, error) {
	if err := s.EnsureTeacherOwnsClass(ctx, user, classID); err != nil {
		return nil, err
	}
	existing, err := s.classRepo.GetClassStudyGroupByID(ctx, user.SchoolID, classID, groupID)
	if err != nil {
		return nil, apierror.Internal("Failed to load study group")
	}
	if existing == nil {
		return nil, apierror.NotFound("NOT_FOUND", "Study group not found")
	}
	name := existing.Name
	if strings.TrimSpace(input.Name) != "" {
		name = strings.TrimSpace(input.Name)
		if len([]rune(name)) > 60 {
			return nil, apierror.BadRequest("VALIDATION_ERROR", "Study group name must be at most 60 characters")
		}
	}
	tier := existing.Tier
	if strings.TrimSpace(input.Tier) != "" {
		var ok bool
		tier, ok = normalizeStudyGroupTier(input.Tier)
		if !ok {
			return nil, apierror.BadRequest("VALIDATION_ERROR", "Invalid study group tier; must be foundation, standard, challenge, or custom")
		}
	}
	desc := strings.TrimSpace(input.Description)
	studentIDs := existing.StudentIDs
	if input.StudentIDs != nil {
		studentIDs = textutil.DedupeTrimmedStrings(input.StudentIDs)
		if len(studentIDs) > 0 {
			invalid, err := s.classRepo.FindInvalidClassStudentIDs(ctx, classID, studentIDs)
			if err != nil {
				return nil, apierror.Internal("Failed to validate study group members")
			}
			if len(invalid) > 0 {
				return nil, apierror.BadRequest("VALIDATION_ERROR", "Some students are not enrolled in this class")
			}
		}
	}
	updated, err := s.classRepo.UpdateClassStudyGroup(ctx, user.SchoolID, classID, groupID, name, tier, desc, studentIDs)
	if err != nil {
		return nil, apierror.Internal("Failed to update study group")
	}
	if updated == nil {
		return nil, apierror.NotFound("NOT_FOUND", "Study group not found")
	}
	return updated, nil
}

func (s *ClassService) DeleteClassStudyGroup(ctx context.Context, user *auth.AuthUser, classID, groupID string) error {
	if err := s.EnsureTeacherOwnsClass(ctx, user, classID); err != nil {
		return err
	}
	deleted, err := s.classRepo.DeleteClassStudyGroup(ctx, user.SchoolID, classID, groupID)
	if err != nil {
		return apierror.Internal("Failed to delete study group")
	}
	if !deleted {
		return apierror.NotFound("NOT_FOUND", "Study group not found")
	}
	return nil
}

// ==================== Class Lifecycle & Collaborators ====================

type UpdateClassInput struct {
	ClassName    string `json:"className"`
	ClassNameEn  string `json:"classNameEn"`
	GradeLevel   int    `json:"gradeLevel"`
	Stage        string `json:"stage"`
	Subject      string `json:"subject"`
	AcademicYear string `json:"academicYear"`
}

type PromoteClassInput struct {
	ClassName          string `json:"className"`
	ClassNameEn        string `json:"classNameEn"`
	GradeLevel         int    `json:"gradeLevel"`
	Stage              string `json:"stage"`
	Subject            string `json:"subject"`
	AcademicYear       string `json:"academicYear"`
	CopyStudyGroups    *bool  `json:"copyStudyGroups"`
	ArchiveSourceClass *bool  `json:"archiveSourceClass"`
}

type PromoteClassResult struct {
	NewClass          *repository.SchoolClassSummary  `json:"class"`
	InviteCode        *repository.ClassInviteCodeInfo `json:"inviteCode"`
	CopiedStudents    int                             `json:"copiedStudents"`
	CopiedStudyGroups int                             `json:"copiedStudyGroups"`
	SourceArchived    bool                            `json:"sourceArchived"`
}

type AddClassTeacherInput struct {
	TeacherUserID string `json:"teacherUserId"`
	Email         string `json:"email"`
	Role          string `json:"role"`
	SubjectLabel  string `json:"subjectLabel"`
}

func IncrementAcademicYear(raw string) string {
	trimmed := strings.TrimSpace(raw)
	parts := strings.Split(trimmed, "-")
	if len(parts) == 2 {
		startYear, err1 := strconv.Atoi(strings.TrimSpace(parts[0]))
		endYear, err2 := strconv.Atoi(strings.TrimSpace(parts[1]))
		if err1 == nil && err2 == nil && startYear >= 2000 && endYear == startYear+1 {
			return fmt.Sprintf("%d-%d", startYear+1, endYear+1)
		}
	}
	nowYear := time.Now().UTC().Year()
	return fmt.Sprintf("%d-%d", nowYear, nowYear+1)
}

func (s *ClassService) UpdateClass(ctx context.Context, user *auth.AuthUser, classID string, input UpdateClassInput) (*repository.SchoolClassSummary, error) {
	if err := s.EnsureCanManageClassLifecycle(ctx, user, classID); err != nil {
		return nil, err
	}
	before, err := s.classRepo.GetClassSummaryByID(ctx, classID)
	if err != nil {
		return nil, err
	}
	if before == nil {
		return nil, apierror.NotFound("CLASS_NOT_FOUND", "Class not found")
	}

	className := strings.TrimSpace(input.ClassName)
	if className == "" {
		return nil, apierror.BadRequest("INVALID_CLASS_NAME", "Class name is required")
	}
	gradeLevel := input.GradeLevel
	if gradeLevel == 0 {
		gradeLevel = before.GradeLevel
	}
	if gradeLevel < 1 || gradeLevel > 12 {
		return nil, apierror.BadRequest("INVALID_GRADE", "Grade level must be an integer between 1 and 12")
	}
	stage := strings.TrimSpace(input.Stage)
	if stage != "elementary" && stage != "middle" && stage != "high" {
		stage = inferStageFromGrade(gradeLevel)
	}
	classNameEn := strings.TrimSpace(input.ClassNameEn)
	if classNameEn == "" {
		classNameEn = className
	}
	subject := strings.TrimSpace(input.Subject)
	academicYear := strings.TrimSpace(input.AcademicYear)
	if academicYear == "" {
		academicYear = before.AcademicYear
	}

	updated, err := s.classRepo.UpdateClass(ctx, user.SchoolID, classID, stage, gradeLevel, className, classNameEn, subject, academicYear)
	if err != nil {
		return nil, err
	}
	if updated == nil {
		return nil, apierror.NotFound("CLASS_NOT_FOUND", "Class not found")
	}

	if s.auditSvc != nil {
		if err := s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     user.SchoolID,
			ActorID:      user.ID,
			ActorRole:    user.Role,
			Action:       "class.updated",
			ResourceType: "class",
			ResourceID:   classID,
			BeforeSnapshot: map[string]any{
				"className":    before.ClassName,
				"classNameEn":  before.ClassNameEn,
				"gradeLevel":   before.GradeLevel,
				"stage":        before.Stage,
				"subject":      before.Subject,
				"academicYear": before.AcademicYear,
			},
			AfterSnapshot: map[string]any{
				"className":    updated.ClassName,
				"classNameEn":  updated.ClassNameEn,
				"gradeLevel":   updated.GradeLevel,
				"stage":        updated.Stage,
				"subject":      updated.Subject,
				"academicYear": updated.AcademicYear,
			},
		}); err != nil {
			return nil, err
		}
	}
	return updated, nil
}

func (s *ClassService) ArchiveClass(ctx context.Context, user *auth.AuthUser, classID string) (*repository.SchoolClassSummary, error) {
	if err := s.EnsureCanManageClassLifecycle(ctx, user, classID); err != nil {
		return nil, err
	}
	before, err := s.classRepo.GetClassSummaryByID(ctx, classID)
	if err != nil {
		return nil, err
	}
	if before == nil {
		return nil, apierror.NotFound("CLASS_NOT_FOUND", "Class not found")
	}

	archived, err := s.classRepo.ArchiveClass(ctx, user.SchoolID, classID, user.ID)
	if err != nil {
		return nil, err
	}
	if archived == nil {
		return nil, apierror.NotFound("CLASS_NOT_FOUND", "Class not found")
	}

	if s.auditSvc != nil {
		if err := s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     user.SchoolID,
			ActorID:      user.ID,
			ActorRole:    user.Role,
			Action:       "class.archived",
			ResourceType: "class",
			ResourceID:   classID,
			BeforeSnapshot: map[string]any{
				"classId":    classID,
				"archivedAt": before.ArchivedAt,
				"inviteCode": before.InviteCode,
			},
			AfterSnapshot: map[string]any{
				"classId":    classID,
				"archivedAt": archived.ArchivedAt,
				"archivedBy": archived.ArchivedBy,
				"inviteCode": archived.InviteCode,
			},
		}); err != nil {
			return nil, err
		}
	}
	return archived, nil
}

func (s *ClassService) RestoreClass(ctx context.Context, user *auth.AuthUser, classID string) (*repository.SchoolClassSummary, error) {
	if err := s.EnsureCanManageClassLifecycle(ctx, user, classID); err != nil {
		return nil, err
	}
	before, err := s.classRepo.GetClassSummaryByID(ctx, classID)
	if err != nil {
		return nil, err
	}
	if before == nil {
		return nil, apierror.NotFound("CLASS_NOT_FOUND", "Class not found")
	}

	restored, err := s.classRepo.RestoreClass(ctx, user.SchoolID, classID)
	if err != nil {
		return nil, err
	}
	if restored == nil {
		return nil, apierror.NotFound("CLASS_NOT_FOUND", "Class not found")
	}

	if s.auditSvc != nil {
		if err := s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     user.SchoolID,
			ActorID:      user.ID,
			ActorRole:    user.Role,
			Action:       "class.restored",
			ResourceType: "class",
			ResourceID:   classID,
			BeforeSnapshot: map[string]any{
				"classId":    classID,
				"archivedAt": before.ArchivedAt,
				"archivedBy": before.ArchivedBy,
			},
			AfterSnapshot: map[string]any{
				"classId":    classID,
				"archivedAt": restored.ArchivedAt,
			},
		}); err != nil {
			return nil, err
		}
	}
	return restored, nil
}

func (s *ClassService) PromoteClass(ctx context.Context, user *auth.AuthUser, classID string, input PromoteClassInput) (*PromoteClassResult, error) {
	if err := s.EnsureCanManageClassLifecycle(ctx, user, classID); err != nil {
		return nil, err
	}
	source, err := s.classRepo.GetClassSummaryByID(ctx, classID)
	if err != nil {
		return nil, err
	}
	if source == nil {
		return nil, apierror.NotFound("CLASS_NOT_FOUND", "Class not found")
	}

	gradeLevel := input.GradeLevel
	if gradeLevel == 0 {
		gradeLevel = min(source.GradeLevel+1, 12)
	}
	if gradeLevel < 1 || gradeLevel > 12 {
		return nil, apierror.BadRequest("INVALID_GRADE", "Grade level must be an integer between 1 and 12")
	}

	stage := strings.TrimSpace(input.Stage)
	if stage != "elementary" && stage != "middle" && stage != "high" {
		stage = inferStageFromGrade(gradeLevel)
	}

	className := strings.TrimSpace(input.ClassName)
	if className == "" {
		return nil, apierror.BadRequest("INVALID_CLASS_NAME", "New class name is required")
	}
	classNameEn := strings.TrimSpace(input.ClassNameEn)
	if classNameEn == "" {
		classNameEn = className
	}
	subject := strings.TrimSpace(input.Subject)
	if subject == "" {
		subject = source.Subject
	}
	academicYear := strings.TrimSpace(input.AcademicYear)
	if academicYear == "" {
		academicYear = IncrementAcademicYear(source.AcademicYear)
	}

	copyStudyGroups := true
	if input.CopyStudyGroups != nil {
		copyStudyGroups = *input.CopyStudyGroups
	}
	archiveSource := true
	if input.ArchiveSourceClass != nil {
		archiveSource = *input.ArchiveSourceClass
	}

	code, err := auth.GenerateShareCode("CLS", 6)
	if err != nil {
		return nil, err
	}

	repoRes, err := s.classRepo.PromoteClass(ctx, repository.PromoteClassRepoParams{
		SchoolID:           user.SchoolID,
		SourceClassID:      classID,
		NewClassID:         auth.NewID("cls", 8),
		NewInviteID:        auth.NewID("inv", 10),
		NewInviteCode:      code,
		Stage:              stage,
		GradeLevel:         gradeLevel,
		ClassName:          className,
		ClassNameEn:        classNameEn,
		Subject:            subject,
		AcademicYear:       academicYear,
		ActorID:            user.ID,
		CopyStudyGroups:    copyStudyGroups,
		ArchiveSourceClass: archiveSource,
	})
	if err != nil {
		return nil, err
	}
	if repoRes == nil {
		return nil, apierror.NotFound("CLASS_NOT_FOUND", "Class not found")
	}

	if s.auditSvc != nil {
		if err := s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     user.SchoolID,
			ActorID:      user.ID,
			ActorRole:    user.Role,
			Action:       "class.promoted",
			ResourceType: "class",
			ResourceID:   classID,
			BeforeSnapshot: map[string]any{
				"sourceClassId": classID,
				"className":     source.ClassName,
				"gradeLevel":    source.GradeLevel,
				"academicYear":  source.AcademicYear,
				"studentCount":  source.StudentCount,
			},
			AfterSnapshot: map[string]any{
				"newClassId":        repoRes.NewClass.ID,
				"className":         repoRes.NewClass.ClassName,
				"gradeLevel":        repoRes.NewClass.GradeLevel,
				"academicYear":      repoRes.NewClass.AcademicYear,
				"copiedStudents":    repoRes.CopiedStudents,
				"copiedStudyGroups": repoRes.CopiedStudyGroups,
				"sourceArchived":    repoRes.SourceArchived,
			},
		}); err != nil {
			return nil, err
		}
	}

	return &PromoteClassResult{
		NewClass:          repoRes.NewClass,
		InviteCode:        repoRes.InviteCode,
		CopiedStudents:    repoRes.CopiedStudents,
		CopiedStudyGroups: repoRes.CopiedStudyGroups,
		SourceArchived:    repoRes.SourceArchived,
	}, nil
}

func (s *ClassService) ListClassTeachers(ctx context.Context, user *auth.AuthUser, classID string) ([]repository.ClassTeacherSummary, error) {
	if err := s.EnsureTeacherOwnsClass(ctx, user, classID); err != nil {
		return nil, err
	}
	return s.classRepo.ListClassTeachers(ctx, classID)
}

func (s *ClassService) AddClassTeacher(ctx context.Context, user *auth.AuthUser, classID string, input AddClassTeacherInput) (*repository.ClassTeacherSummary, error) {
	if err := s.EnsureCanManageClassLifecycle(ctx, user, classID); err != nil {
		return nil, err
	}

	teacherUserID := strings.TrimSpace(input.TeacherUserID)
	lowerEmail := strings.ToLower(strings.TrimSpace(input.Email))
	if teacherUserID == "" && lowerEmail == "" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "teacherUserId or email is required")
	}

	role := strings.ToLower(strings.TrimSpace(input.Role))
	if role == "" {
		role = "subject_teacher"
	}
	if role != "subject_teacher" && role != "assistant" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "Collaborator role must be subject_teacher or assistant")
	}

	subjectLabel := strings.TrimSpace(input.SubjectLabel)
	if len([]rune(subjectLabel)) > 40 {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "subjectLabel must be at most 40 characters")
	}

	cls, err := s.classRepo.GetClassSummaryByID(ctx, classID)
	if err != nil {
		return nil, err
	}
	if cls == nil {
		return nil, apierror.NotFound("CLASS_NOT_FOUND", "Class not found")
	}

	target, err := s.classRepo.FindTeacherByIDOrEmail(ctx, teacherUserID, lowerEmail)
	if err != nil {
		return nil, err
	}
	if target == nil {
		return nil, apierror.NotFound("TEACHER_NOT_FOUND", "Teacher account not found")
	}
	if target.SchoolID != user.SchoolID {
		return nil, apierror.Forbidden("FORBIDDEN", "Cannot add a teacher from another school")
	}
	if target.Role != "teacher" && target.Role != "admin" {
		return nil, apierror.BadRequest("INVALID_TEACHER_ROLE", "Target user must be a teacher or school admin")
	}
	if target.Status != "active" {
		return nil, apierror.BadRequest("TEACHER_INACTIVE", "Target teacher account is not active")
	}
	if target.ID == cls.HomeroomTeacherID {
		return nil, apierror.BadRequest("CANNOT_MODIFY_HOMEROOM", "Homeroom teacher role cannot be overwritten as a collaborator")
	}

	added, err := s.classRepo.AddClassTeacher(ctx, classID, target.ID, role, subjectLabel, user.ID)
	if err != nil {
		return nil, err
	}

	if s.auditSvc != nil {
		if err := s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     user.SchoolID,
			ActorID:      user.ID,
			ActorRole:    user.Role,
			Action:       "class.teacher_added",
			ResourceType: "class_teacher",
			ResourceID:   classID + ":" + added.TeacherUserID,
			BeforeSnapshot: map[string]any{
				"classId":       classID,
				"teacherUserId": added.TeacherUserID,
			},
			AfterSnapshot: map[string]any{
				"classId":       classID,
				"teacherUserId": added.TeacherUserID,
				"role":          added.Role,
				"subjectLabel":  added.SubjectLabel,
			},
		}); err != nil {
			return nil, err
		}
	}
	return added, nil
}

func (s *ClassService) RemoveClassTeacher(ctx context.Context, user *auth.AuthUser, classID, teacherID string) error {
	if err := s.EnsureCanManageClassLifecycle(ctx, user, classID); err != nil {
		return err
	}
	cls, err := s.classRepo.GetClassSummaryByID(ctx, classID)
	if err != nil {
		return err
	}
	if cls == nil {
		return apierror.NotFound("CLASS_NOT_FOUND", "Class not found")
	}
	if teacherID == cls.HomeroomTeacherID {
		return apierror.Forbidden("FORBIDDEN", "Homeroom teacher cannot be removed from the class")
	}

	removed, err := s.classRepo.RemoveClassTeacher(ctx, classID, teacherID)
	if err != nil {
		return err
	}
	if !removed {
		return apierror.NotFound("TEACHER_NOT_IN_CLASS", "Collaborator teacher not found in this class")
	}

	if s.auditSvc != nil {
		if err := s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     user.SchoolID,
			ActorID:      user.ID,
			ActorRole:    user.Role,
			Action:       "class.teacher_removed",
			ResourceType: "class_teacher",
			ResourceID:   classID + ":" + teacherID,
			BeforeSnapshot: map[string]any{
				"classId":       classID,
				"teacherUserId": teacherID,
			},
			AfterSnapshot: map[string]any{
				"classId":       classID,
				"teacherUserId": teacherID,
				"removed":       true,
			},
		}); err != nil {
			return err
		}
	}
	return nil
}

// SanitizeCSVCell neutralizes CSV formula injection payloads (=, +, -, @, tab, CR)
// even when preceded by leading spaces, so Excel/Sheets opens exported rosters safely.
func SanitizeCSVCell(raw string) string {
	if raw == "" {
		return ""
	}
	if raw[0] == '\t' || raw[0] == '\r' || raw[0] == '\n' {
		return "'" + raw
	}
	trimmed := strings.TrimLeft(raw, " ")
	if len(trimmed) > 0 {
		switch trimmed[0] {
		case '=', '+', '-', '@', '\t', '\r', '\n':
			return "'" + raw
		}
	}
	return raw
}

// BuildRosterCSV renders a UTF-8 BOM CSV with formula-injection protection.
func BuildRosterCSV(rows []repository.ClassStudentExportRow) ([]byte, error) {
	var buf bytes.Buffer
	// Write UTF-8 BOM for Excel Chinese character compatibility.
	buf.Write([]byte{0xEF, 0xBB, 0xBF})

	w := csv.NewWriter(&buf)
	header := []string{"学号", "中文姓名", "英文姓名", "邮箱", "入班时间", "家长绑定状态", "已绑定家长数"}
	if err := w.Write(header); err != nil {
		return nil, err
	}
	for _, r := range rows {
		parentStatus := "未绑定"
		if r.ParentLinkedCount > 0 {
			parentStatus = "已绑定"
		}
		record := []string{
			SanitizeCSVCell(r.StudentNo),
			SanitizeCSVCell(r.DisplayName),
			SanitizeCSVCell(r.DisplayNameEn),
			SanitizeCSVCell(r.Email),
			SanitizeCSVCell(r.EnrolledAt),
			parentStatus,
			strconv.Itoa(r.ParentLinkedCount),
		}
		if err := w.Write(record); err != nil {
			return nil, err
		}
	}
	w.Flush()
	if err := w.Error(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func (s *ClassService) ExportClassStudentsCSV(ctx context.Context, user *auth.AuthUser, classID string) (string, []byte, error) {
	if err := s.EnsureTeacherOwnsClass(ctx, user, classID); err != nil {
		return "", nil, err
	}
	cls, err := s.classRepo.GetClassSummaryByID(ctx, classID)
	if err != nil {
		return "", nil, err
	}
	if cls == nil {
		return "", nil, apierror.NotFound("CLASS_NOT_FOUND", "Class not found")
	}
	rows, err := s.classRepo.ListClassStudentsForExport(ctx, classID)
	if err != nil {
		return "", nil, err
	}
	data, err := BuildRosterCSV(rows)
	if err != nil {
		return "", nil, err
	}

	if s.auditSvc != nil {
		if err := s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     user.SchoolID,
			ActorID:      user.ID,
			ActorRole:    user.Role,
			Action:       "class_roster.exported",
			ResourceType: "class_roster",
			ResourceID:   classID,
			AfterSnapshot: map[string]any{
				"classId":      classID,
				"studentCount": len(rows),
				"format":       "csv",
			},
		}); err != nil {
			return "", nil, err
		}
	}

	safeName := strings.NewReplacer("/", "_", "\\", "_", "\"", "", "\r", "", "\n", "").Replace(strings.TrimSpace(cls.ClassName))
	if safeName == "" {
		safeName = classID
	}
	filename := fmt.Sprintf("%s-roster.csv", safeName)
	return filename, data, nil
}

// ResetClassStudentPasswordInput allows a teacher/admin to either specify a new password (>=8 chars)
// or omit it to auto-generate a readable temporary password for an email-less student.
type ResetClassStudentPasswordInput struct {
	NewPassword string `json:"newPassword,omitempty"`
}

// ResetClassStudentPasswordResponse returns the one-time temporary password and student metadata
// so the teacher can hand it to the student or print it on an account login card.
type ResetClassStudentPasswordResponse struct {
	StudentID         string `json:"studentId"`
	ClassID           string `json:"classId"`
	DisplayName       string `json:"displayName"`
	DisplayNameEn     string `json:"displayNameEn"`
	StudentNo         string `json:"studentNo,omitempty"`
	TemporaryPassword string `json:"temporaryPassword"`
	AccountActivated  bool   `json:"accountActivated"`
	ResetAt           string `json:"resetAt"`
}

const readableTempPasswordAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789"

func generateReadableTempPassword(length int) (string, error) {
	if length < 8 {
		length = 8
	}
	maxIdx := big.NewInt(int64(len(readableTempPasswordAlphabet)))
	out := make([]byte, length)
	for i := 0; i < length; i++ {
		n, err := rand.Int(rand.Reader, maxIdx)
		if err != nil {
			return "", err
		}
		out[i] = readableTempPasswordAlphabet[n.Int64()]
	}
	return string(out), nil
}

// ResetClassStudentPassword lets a teacher managing the target class (or same-school admin)
// directly reset a student's login password — essential for K12 email-less students who cannot
// receive password reset emails.
func (s *ClassService) ResetClassStudentPassword(
	ctx context.Context,
	actor *auth.AuthUser,
	classID, studentID string,
	input ResetClassStudentPasswordInput,
) (*ResetClassStudentPasswordResponse, error) {
	if actor == nil || (actor.Role != "teacher" && actor.Role != "admin") {
		return nil, apierror.Forbidden("FORBIDDEN", "Only teachers and school administrators can reset student passwords")
	}
	classID = strings.TrimSpace(classID)
	studentID = strings.TrimSpace(studentID)
	if classID == "" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "classId is required")
	}
	if studentID == "" {
		return nil, apierror.BadRequest("MISSING_STUDENT_ID", "studentId is required")
	}
	if auth.IsDemoUserID(studentID) {
		return nil, apierror.Forbidden("DEMO_ACCOUNT_RESTRICTED", "Demo accounts cannot reset passwords")
	}

	store := s.studentPasswordRepo
	if store == nil && s.classRepo != nil {
		store = s.classRepo
	}
	if store == nil {
		return nil, apierror.Internal("Class student password store unavailable")
	}

	owns, err := store.IsTeacherOfClass(ctx, actor, classID)
	if err != nil {
		return nil, err
	}
	if !owns {
		return nil, apierror.Forbidden("FORBIDDEN", "You do not manage this class")
	}

	newPassword := strings.TrimSpace(input.NewPassword)
	if newPassword == "" {
		generated, genErr := generateReadableTempPassword(8)
		if genErr != nil {
			return nil, genErr
		}
		newPassword = generated
	} else if len(newPassword) < 8 {
		return nil, apierror.BadRequest("WEAK_PASSWORD", "Password must be at least 8 characters long")
	}

	cred, err := auth.HashPassword(newPassword)
	if err != nil {
		return nil, err
	}

	now := s.now()
	res, err := store.ResetClassStudentPassword(ctx, actor.SchoolID, classID, studentID, cred, now)
	if err != nil {
		if errors.Is(err, repository.ErrStudentNotInClassOrSchool) {
			return nil, apierror.NotFound("STUDENT_NOT_IN_CLASS", "Student is not enrolled in this class")
		}
		return nil, err
	}

	target := studentID
	store.InsertRosterAuditLog(ctx, actor.SchoolID, classID, actor.ID, &target, "student_password_reset", map[string]any{
		"studentNoMasked":  MaskStudentNoForLog(res.StudentNo),
		"accountActivated": res.AccountActivated,
	})
	slog.Default().LogAttrs(ctx, slog.LevelInfo, "class_student_password_reset",
		slog.String("actor_id", actor.ID),
		slog.String("actor_role", actor.Role),
		slog.String("school_id", actor.SchoolID),
		slog.String("class_id", classID),
		slog.String("student_id", studentID),
		slog.String("student_no_masked", MaskStudentNoForLog(res.StudentNo)),
		slog.Bool("account_activated", res.AccountActivated),
	)
	if s.auditSvc != nil {
		if err := s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     actor.SchoolID,
			ActorID:      actor.ID,
			ActorRole:    actor.Role,
			Action:       "class_roster.student_password_reset",
			ResourceType: "user_account",
			ResourceID:   studentID,
			BeforeSnapshot: map[string]any{
				"classId":        classID,
				"studentId":      studentID,
				"previousStatus": res.PreviousStatus,
			},
			AfterSnapshot: map[string]any{
				"classId":          classID,
				"studentId":        studentID,
				"studentNoMasked":  MaskStudentNoForLog(res.StudentNo),
				"accountActivated": res.AccountActivated,
				"resetAt":          repository.FormatISO(now),
			},
		}); err != nil {
			return nil, err
		}
	}

	return &ResetClassStudentPasswordResponse{
		StudentID:         res.StudentID,
		ClassID:           classID,
		DisplayName:       res.DisplayName,
		DisplayNameEn:     res.DisplayNameEn,
		StudentNo:         res.StudentNo,
		TemporaryPassword: newPassword,
		AccountActivated:  res.AccountActivated,
		ResetAt:           repository.FormatISO(now),
	}, nil
}
