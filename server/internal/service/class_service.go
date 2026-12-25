package service

import (
	"context"
	"strings"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

// ClassService handles class CRUD, invite codes, student enrollment,
// class roster management, batch CSV email import, and roster audit logs.
type ClassService struct {
	classRepo *repository.ClassRepository
	auditSvc  *AuditService
	now       func() time.Time
}

func (s *ClassService) SetAuditService(auditSvc *AuditService) {
	s.auditSvc = auditSvc
}

func NewClassService(classRepo *repository.ClassRepository) *ClassService {
	return &ClassService{
		classRepo: classRepo,
		now:       func() time.Time { return time.Now().UTC() },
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
	Row         int    `json:"row,omitempty"`
	Email       string `json:"email"`
	DisplayName string `json:"displayName,omitempty"`
}

type BatchImportRowError struct {
	Row    int    `json:"row"`
	Email  string `json:"email"`
	Reason string `json:"reason"`
}

type BatchImportStudentsResult struct {
	Added           []repository.ClassStudentSummary   `json:"added"`
	AlreadyEnrolled []string                           `json:"alreadyEnrolled"`
	NotFound        []string                           `json:"notFound"`
	PreInvited      []repository.ClassStudentPreInvite `json:"preInvited"`
	Errors          []BatchImportRowError              `json:"errors"`
	TotalProcessed  int                                `json:"totalProcessed"`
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

func (s *ClassService) ListClassesForUser(ctx context.Context, user *auth.AuthUser) ([]repository.SchoolClassSummary, error) {
	return s.classRepo.ListClassesForUser(ctx, user)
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

	invite, err := s.classRepo.FindActiveInviteByCode(ctx, code)
	if err != nil {
		return nil, err
	}
	if invite == nil {
		return nil, apierror.NotFound("INVALID_INVITE_CODE", "Invite code is invalid or expired")
	}
	if invite.ExpiresAt != nil && !invite.ExpiresAt.After(s.now()) {
		return nil, apierror.BadRequest("INVITE_EXPIRED", "Invite code has expired")
	}
	if invite.MaxUses != nil && invite.UseCount >= *invite.MaxUses {
		return nil, apierror.BadRequest("INVITE_LIMIT_REACHED", "Invite code usage limit reached")
	}

	alreadyEnrolled, err := s.classRepo.EnrollStudentByInvite(ctx, auth.NewID("enr", 10), invite.ClassID, student.ID, invite.ID, code)
	if err != nil {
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
	if err := s.EnsureTeacherOwnsClass(ctx, user, classID); err != nil {
		return nil, err
	}
	return s.classRepo.ListClassStudents(ctx, classID)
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
		return nil, apierror.BadRequest("VALIDATION_ERROR", "emails must be a non-empty array")
	}
	if len(rawItems) > 200 {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "Batch import supports at most 200 rows per request")
	}

	type cleanRow struct {
		row         int
		email       string
		displayName string
	}
	seen := make(map[string]struct{}, len(rawItems))
	normalized := make([]string, 0, len(rawItems))
	cleanRows := make([]cleanRow, 0, len(rawItems))
	rowErrors := make([]BatchImportRowError, 0)

	for idx, raw := range rawItems {
		rowNum := raw.Row
		if rowNum <= 0 {
			rowNum = idx + 1
		}
		clean := strings.ToLower(strings.TrimSpace(raw.Email))
		name := strings.TrimSpace(raw.DisplayName)
		if clean == "" {
			continue
		}
		if !emailRegex.MatchString(clean) {
			rowErrors = append(rowErrors, BatchImportRowError{
				Row:    rowNum,
				Email:  strings.TrimSpace(raw.Email),
				Reason: "INVALID_EMAIL",
			})
			continue
		}
		if _, dup := seen[clean]; dup {
			continue
		}
		seen[clean] = struct{}{}
		normalized = append(normalized, clean)
		cleanRows = append(cleanRows, cleanRow{
			row:         rowNum,
			email:       clean,
			displayName: name,
		})
	}
	if len(normalized) == 0 && len(rowErrors) == 0 {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "No valid emails provided")
	}

	userByEmail := make(map[string]repository.MatchedStudentRow)
	if len(normalized) > 0 {
		matchedRows, err := s.classRepo.FindSchoolStudentsByEmails(ctx, user.SchoolID, normalized)
		if err != nil {
			return nil, err
		}
		for _, row := range matchedRows {
			userByEmail[strings.ToLower(row.Email)] = row
		}
	}

	enrolledSet, err := s.classRepo.ListEnrolledStudentIDs(ctx, classID)
	if err != nil {
		return nil, err
	}

	added := make([]repository.ClassStudentSummary, 0)
	alreadyEnrolled := make([]string, 0)
	notFound := make([]string, 0)
	preInviteInputs := make([]repository.PreInviteUpsertItem, 0)
	toInsertIDs := make([]string, 0)
	nowISO := repository.FormatISO(s.now())

	for _, item := range cleanRows {
		matched, ok := userByEmail[item.email]
		if !ok {
			notFound = append(notFound, item.email)
			preInviteInputs = append(preInviteInputs, repository.PreInviteUpsertItem{
				Email:       item.email,
				DisplayName: item.displayName,
			})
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
			EnrolledAt:    nowISO,
		})
	}

	if err := s.classRepo.BatchEnrollStudents(ctx, classID, toInsertIDs); err != nil {
		return nil, err
	}

	preInvited, err := s.classRepo.UpsertClassPreInvites(ctx, user.SchoolID, classID, user.ID, preInviteInputs)
	if err != nil {
		return nil, err
	}

	totalProcessed := len(normalized) + len(rowErrors)
	s.classRepo.InsertRosterAuditLog(ctx, user.SchoolID, classID, user.ID, nil, "batch_imported", map[string]any{
		"totalProcessed":       totalProcessed,
		"addedCount":           len(added),
		"alreadyEnrolledCount": len(alreadyEnrolled),
		"notFoundCount":        len(notFound),
		"preInvitedCount":      len(preInvited),
		"errorCount":           len(rowErrors),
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
				"classId":              classID,
				"totalProcessed":       totalProcessed,
				"addedCount":           len(added),
				"addedStudentIds":      toInsertIDs,
				"alreadyEnrolledCount": len(alreadyEnrolled),
				"notFoundCount":        len(notFound),
				"preInvitedCount":      len(preInvited),
				"errorCount":           len(rowErrors),
			},
		}); err != nil {
			return nil, err
		}
	}

	return &BatchImportStudentsResult{
		Added:           added,
		AlreadyEnrolled: alreadyEnrolled,
		NotFound:        notFound,
		PreInvited:      preInvited,
		Errors:          rowErrors,
		TotalProcessed:  totalProcessed,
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

func dedupeTrimmedIDs(ids []string) []string {
	out := make([]string, 0, len(ids))
	seen := make(map[string]struct{}, len(ids))
	for _, id := range ids {
		trimmed := strings.TrimSpace(id)
		if trimmed == "" {
			continue
		}
		if _, ok := seen[trimmed]; !ok {
			seen[trimmed] = struct{}{}
			out = append(out, trimmed)
		}
	}
	return out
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
	studentIDs := dedupeTrimmedIDs(input.StudentIDs)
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
		studentIDs = dedupeTrimmedIDs(input.StudentIDs)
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

