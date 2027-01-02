package service

import (
	"context"
	"fmt"
	"log/slog"
	"math"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/textutil"
)

// EffectiveDueDate represents the resolved deadline for a specific student on an assignment.
type EffectiveDueDate struct {
	OriginalDueAt    time.Time
	EffectiveDueAt   time.Time
	IsExtended       bool
	WaiveLatePenalty bool
	Reason           string
	GrantedBy        string
	UpdatedAt        *time.Time
}

// ResolveEffectiveDueDate is the single source of truth for resolving a student's effective due date
// from the assignment's global dueAt and an optional per-student override record.
func ResolveEffectiveDueDate(globalDueAt time.Time, override *repository.AssignmentDueOverrideRecord) EffectiveDueDate {
	eff := EffectiveDueDate{
		OriginalDueAt:  globalDueAt,
		EffectiveDueAt: globalDueAt,
		IsExtended:     false,
	}
	if override != nil && !override.ExtendedDueAt.IsZero() {
		updated := override.UpdatedAt
		eff.EffectiveDueAt = override.ExtendedDueAt
		eff.IsExtended = true
		eff.WaiveLatePenalty = override.WaiveLatePenalty
		eff.Reason = strings.TrimSpace(override.Reason)
		eff.GrantedBy = override.GrantedBy
		eff.UpdatedAt = &updated
	}
	return eff
}

// resolveStudentEffectiveDueDate queries the DB override for (assignmentID, studentID) and resolves it.
func (s *AssignmentService) resolveStudentEffectiveDueDate(
	ctx context.Context,
	rec repository.AssignmentRecord,
	studentID string,
) EffectiveDueDate {
	if s == nil || s.repo == nil || strings.TrimSpace(studentID) == "" {
		return ResolveEffectiveDueDate(rec.DueAt, nil)
	}
	override, err := s.repo.GetAssignmentDueOverride(ctx, rec.ID, studentID)
	if err != nil {
		return ResolveEffectiveDueDate(rec.DueAt, nil)
	}
	return ResolveEffectiveDueDate(rec.DueAt, override)
}

// evaluateLateSubmissionPolicyForStudent evaluates whether a submission at `now` is allowed and/or late,
// honoring any per-student due date override.
func evaluateLateSubmissionPolicyForStudent(
	rec repository.AssignmentRecord,
	eff EffectiveDueDate,
	now time.Time,
) (bool, error) {
	if !eff.IsExtended {
		return evaluateLateSubmissionPolicy(rec, now)
	}
	if !now.After(eff.EffectiveDueAt) {
		if eff.WaiveLatePenalty || !now.After(rec.DueAt) {
			return false, nil
		}
		// Extended without waiving late penalty: allow submission past global dueAt,
		// but mark as late so deduct policy can still apply if configured.
		return true, nil
	}
	recWithEffectiveDue := rec
	recWithEffectiveDue.DueAt = eff.EffectiveDueAt
	return evaluateLateSubmissionPolicy(recWithEffectiveDue, now)
}

// computeLatePenaltyForStudent calculates late penalty with per-student effective due date semantics.
func computeLatePenaltyForStudent(
	rawScore float64,
	rec repository.AssignmentRecord,
	isLate bool,
	eff EffectiveDueDate,
) (float64, float64) {
	if !isLate {
		return rawScore, 0
	}
	return computeLatePenalty(rawScore, rec, isLate)
}

func validateStartAttemptPolicyWithDue(rec repository.AssignmentRecord, eff EffectiveDueDate, now time.Time) error {
	if rec.Status == "closed" {
		return apierror.BadRequest("ASSIGNMENT_CLOSED", "This assignment is closed")
	}
	if rec.Status == "draft" || (rec.PublishAt != nil && rec.PublishAt.After(now)) {
		return apierror.Forbidden("FORBIDDEN", "This assignment is not yet published")
	}
	if _, lateErr := evaluateLateSubmissionPolicyForStudent(rec, eff, now); lateErr != nil {
		return lateErr
	}
	return nil
}

func validateUnsubmitPolicyWithDue(
	rec repository.AssignmentRecord,
	eff EffectiveDueDate,
	submissionStatus string,
	startedAt *time.Time,
	now time.Time,
) error {
	if rec.Status == "closed" {
		return apierror.BadRequest("ASSIGNMENT_CLOSED", "Cannot unsubmit a closed assignment")
	}
	if submissionStatus == "graded" {
		return apierror.Conflict("ALREADY_GRADED", "Graded submissions cannot be unsubmitted")
	}
	if _, lateErr := evaluateLateSubmissionPolicyForStudent(rec, eff, now); lateErr != nil {
		return lateErr
	}
	if rec.TimeLimitMinutes != nil && *rec.TimeLimitMinutes > 0 && startedAt != nil {
		expiresAt := startedAt.Add(time.Duration(*rec.TimeLimitMinutes) * time.Minute)
		if !now.Before(expiresAt) {
			return apierror.BadRequest("TIMED_QUIZ_EXPIRED", "Cannot unsubmit a timed quiz after its time limit has expired")
		}
	}
	return nil
}

func validateExtensionDeadline(rec repository.AssignmentRecord, extendedDueAt time.Time, allowEarlierThanDueAt bool) error {
	if extendedDueAt.IsZero() {
		return apierror.BadRequest("VALIDATION_ERROR", "extendedDueAt 必须为有效的 ISO 8601 时间")
	}
	if rec.PublishAt != nil && extendedDueAt.Before(*rec.PublishAt) {
		return apierror.BadRequest("VALIDATION_ERROR", "个人延期截止时间不能早于作业发布时间")
	}
	if !allowEarlierThanDueAt && !extendedDueAt.After(rec.DueAt) {
		return apierror.BadRequest("VALIDATION_ERROR", "个人延期截止时间必须晚于作业全局截止时间")
	}
	return nil
}

type lateRecalculationResult struct {
	ShouldUpdate    bool
	NextStatus      string
	NextIsLate      bool
	NextScore       *float64
	NextLatePenalty float64
	RestoredPenalty float64
}

func recalculateLateSubmissionDecision(
	submittedAt *time.Time,
	isLate bool,
	status string,
	score *float64,
	latePenaltyApplied float64,
	maxScore int,
	extendedDueAt time.Time,
	waiveLatePenalty bool,
) lateRecalculationResult {
	res := lateRecalculationResult{
		ShouldUpdate:    false,
		NextStatus:      status,
		NextIsLate:      isLate,
		NextScore:       score,
		NextLatePenalty: latePenaltyApplied,
	}
	if submittedAt == nil || !waiveLatePenalty {
		return res
	}
	if submittedAt.After(extendedDueAt) {
		return res
	}
	if !isLate && status != "late" && latePenaltyApplied <= 0 {
		return res
	}
	res.ShouldUpdate = true
	res.NextIsLate = false
	if status == "late" {
		res.NextStatus = "submitted"
	}
	if latePenaltyApplied > 0 {
		res.RestoredPenalty = latePenaltyApplied
		res.NextLatePenalty = 0
		if score != nil {
			restored := math.Round((*score+latePenaltyApplied)*10) / 10
			if maxScore > 0 && restored > float64(maxScore) {
				restored = float64(maxScore)
			}
			res.NextScore = &restored
		}
	}
	return res
}

type UpsertAssignmentExtensionsInput struct {
	StudentIDs            []string `json:"studentIds"`
	ExtendedDueAt         string   `json:"extendedDueAt"`
	WaiveLatePenalty      *bool    `json:"waiveLatePenalty"`
	Reason                string   `json:"reason"`
	RecalculateSubmitted  bool     `json:"recalculateSubmitted"`
	AllowEarlierThanDueAt bool     `json:"allowEarlierThanDueAt"`
}

type RevokeAssignmentExtensionsInput struct {
	StudentIDs []string `json:"studentIds"`
}

type AssignmentExtensionItem struct {
	ID                 string   `json:"id"`
	AssignmentID       string   `json:"assignmentId"`
	StudentID          string   `json:"studentId"`
	StudentNo          string   `json:"studentNo,omitempty"`
	DisplayName        string   `json:"displayName"`
	DisplayNameEn      string   `json:"displayNameEn"`
	ExtendedDueAt      string   `json:"extendedDueAt"`
	WaiveLatePenalty   bool     `json:"waiveLatePenalty"`
	Reason             string   `json:"reason"`
	GrantedBy          string   `json:"grantedBy"`
	GrantedByName      string   `json:"grantedByName,omitempty"`
	SubmissionStatus   string   `json:"submissionStatus"`
	IsLate             bool     `json:"isLate"`
	LatePenaltyApplied float64  `json:"latePenaltyApplied"`
	SubmittedAt        *string  `json:"submittedAt,omitempty"`
	Score              *float64 `json:"score"`
	CreatedAt          string   `json:"createdAt"`
	UpdatedAt          string   `json:"updatedAt"`
}

func (s *AssignmentService) canManageAssignmentExtensions(
	ctx context.Context,
	user *auth.AuthUser,
	classID string,
) (bool, error) {
	if user == nil {
		return false, nil
	}
	if user.Role != "teacher" && user.Role != "admin" {
		return false, nil
	}
	return s.classRepo.IsTeacherOfClass(ctx, user, classID)
}

// ListAssignmentExtensions returns all per-student due date overrides for an assignment along with class roster summary.
func (s *AssignmentService) ListAssignmentExtensions(
	ctx context.Context,
	user *auth.AuthUser,
	assignmentID string,
) (map[string]any, error) {
	rec, err := s.repo.GetAssignmentByID(ctx, assignmentID)
	if err != nil {
		return nil, err
	}
	ok, err := s.canManageAssignmentExtensions(ctx, user, rec.ClassID)
	if err != nil || !ok {
		return nil, apierror.Forbidden("FORBIDDEN", "您无权管理该作业的个性化延期设置")
	}

	rows, err := s.repo.Pool().Query(
		ctx,
		`SELECT ado.id, ado.assignment_id, ado.student_user_id,
		        COALESCE(u.student_no, ''), COALESCE(u.display_name, ''), COALESCE(u.display_name_en, ''),
		        ado.extended_due_at, COALESCE(ado.waive_late_penalty, TRUE), COALESCE(ado.reason, ''),
		        ado.granted_by, COALESCE(g.display_name, ''),
		        COALESCE(sub.status, 'pending'), COALESCE(sub.is_late, FALSE),
		        COALESCE(sub.late_penalty_applied, 0), sub.submitted_at, sub.score,
		        ado.created_at, ado.updated_at
		 FROM assignment_due_overrides ado
		 JOIN users u ON u.id = ado.student_user_id
		 LEFT JOIN users g ON g.id = ado.granted_by
		 LEFT JOIN submissions sub ON sub.assignment_id = ado.assignment_id AND sub.student_user_id = ado.student_user_id
		 WHERE ado.assignment_id = $1
		 ORDER BY ado.updated_at DESC, u.display_name ASC`,
		assignmentID,
	)
	if err != nil {
		return nil, apierror.Internal("Failed to load assignment extensions")
	}
	defer rows.Close()

	items := make([]AssignmentExtensionItem, 0)
	for rows.Next() {
		var (
			item              AssignmentExtensionItem
			extDue, createdAt time.Time
			updatedAt         time.Time
			submittedAt       *time.Time
		)
		if err := rows.Scan(
			&item.ID, &item.AssignmentID, &item.StudentID,
			&item.StudentNo, &item.DisplayName, &item.DisplayNameEn,
			&extDue, &item.WaiveLatePenalty, &item.Reason,
			&item.GrantedBy, &item.GrantedByName,
			&item.SubmissionStatus, &item.IsLate,
			&item.LatePenaltyApplied, &submittedAt, &item.Score,
			&createdAt, &updatedAt,
		); err != nil {
			continue
		}
		item.ExtendedDueAt = repository.FormatISO(extDue)
		item.SubmittedAt = repository.FormatISOPtr(submittedAt)
		item.CreatedAt = repository.FormatISO(createdAt)
		item.UpdatedAt = repository.FormatISO(updatedAt)
		items = append(items, item)
	}

	return map[string]any{
		"assignmentId":      rec.ID,
		"classId":           rec.ClassID,
		"titleZh":           rec.TitleZh,
		"titleEn":           rec.TitleEn,
		"dueAt":             repository.FormatISO(rec.DueAt),
		"publishAt":         repository.FormatISOPtr(rec.PublishAt),
		"latePolicy":        rec.LatePolicy,
		"lateWindowMinutes": rec.LateWindowMinutes,
		"lateDeductPercent": rec.LateDeductPercent,
		"extensions":        items,
	}, nil
}

// UpsertAssignmentExtensions grants or updates due date extensions for one or more students on an assignment,
// optionally recalculating existing late submissions, recording an audit log, and notifying students in-app.
func (s *AssignmentService) UpsertAssignmentExtensions(
	ctx context.Context,
	user *auth.AuthUser,
	assignmentID string,
	in UpsertAssignmentExtensionsInput,
) (map[string]any, error) {
	rec, err := s.repo.GetAssignmentByID(ctx, assignmentID)
	if err != nil {
		return nil, err
	}
	ok, err := s.canManageAssignmentExtensions(ctx, user, rec.ClassID)
	if err != nil || !ok {
		return nil, apierror.Forbidden("FORBIDDEN", "您无权管理该作业的个性化延期设置")
	}

	studentIDs := textutil.DedupeTrimmedStrings(in.StudentIDs)
	if len(studentIDs) == 0 {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "请至少选择一位需要延期的学生")
	}
	if len(studentIDs) > 200 {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "单次最多为 200 位学生批量设置延期")
	}

	extendedDueAt := parseISOOrDefault(strings.TrimSpace(in.ExtendedDueAt), time.Time{})
	if extendedDueAt.IsZero() {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "extendedDueAt 必须为有效的 ISO 8601 时间")
	}
	if err := validateExtensionDeadline(*rec, extendedDueAt, in.AllowEarlierThanDueAt); err != nil {
		return nil, err
	}

	waiveLatePenalty := true
	if in.WaiveLatePenalty != nil {
		waiveLatePenalty = *in.WaiveLatePenalty
	}
	reason := strings.TrimSpace(in.Reason)
	if len([]rune(reason)) > 300 {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "延期原因不能超过 300 个字符")
	}

	// Verify all students belong to this class (and are targeted if assignment is targeted).
	enrolledStudents, err := s.classRepo.ListClassStudents(ctx, rec.ClassID)
	if err != nil {
		return nil, apierror.Internal("Failed to verify class enrollment")
	}
	enrolledSet := make(map[string]struct{}, len(enrolledStudents))
	for _, st := range enrolledStudents {
		enrolledSet[st.StudentID] = struct{}{}
	}
	targetSet := parseTargetStudentIDSet(rec.TargetStudentIDsJSON)
	for _, sid := range studentIDs {
		if _, enrolled := enrolledSet[sid]; !enrolled {
			return nil, apierror.BadRequest("VALIDATION_ERROR", "所选学生中存在非本班成员")
		}
		if !targetSet.Contains(sid) {
			return nil, apierror.BadRequest("VALIDATION_ERROR", "所选学生不在该分层作业的布置范围内")
		}
	}

	now := time.Now().UTC()
	recalculatedStudentIDs := make([]string, 0)
	restoredPenaltyTotal := 0.0

	if err := repository.WithTxInternal(
		ctx,
		s.repo.Pool(),
		"Failed to start transaction for assignment extensions",
		"Failed to commit assignment extensions",
		func(tx pgx.Tx) error {
			for _, sid := range studentIDs {
				if _, err := tx.Exec(
					ctx,
					`INSERT INTO assignment_due_overrides (
					   id, assignment_id, student_user_id, extended_due_at,
					   waive_late_penalty, reason, granted_by, created_at, updated_at
					 ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8)
					 ON CONFLICT (assignment_id, student_user_id) DO UPDATE SET
					   extended_due_at = EXCLUDED.extended_due_at,
					   waive_late_penalty = EXCLUDED.waive_late_penalty,
					   reason = EXCLUDED.reason,
					   granted_by = EXCLUDED.granted_by,
					   updated_at = EXCLUDED.updated_at`,
					auth.NewID("ado", 10), assignmentID, sid, extendedDueAt,
					waiveLatePenalty, reason, user.ID, now,
				); err != nil {
					return apierror.Internal("Failed to save assignment due override")
				}

				if in.RecalculateSubmitted {
					var (
						subID              string
						subStatus          string
						subIsLate          bool
						subLatePenalty     float64
						subScore           *float64
						subSubmittedAt     *time.Time
					)
					err := tx.QueryRow(
						ctx,
						`SELECT id, status, COALESCE(is_late, FALSE), COALESCE(late_penalty_applied, 0), score, submitted_at
						 FROM submissions
						 WHERE assignment_id = $1 AND student_user_id = $2
						 LIMIT 1`,
						assignmentID, sid,
					).Scan(&subID, &subStatus, &subIsLate, &subLatePenalty, &subScore, &subSubmittedAt)
					if err == nil {
						decision := recalculateLateSubmissionDecision(
							subSubmittedAt, subIsLate, subStatus, subScore, subLatePenalty,
							rec.MaxScore, extendedDueAt, waiveLatePenalty,
						)
						if decision.ShouldUpdate {
							if _, err := tx.Exec(
								ctx,
								`UPDATE submissions
								 SET status = $2,
								     is_late = $3,
								     score = $4,
								     late_penalty_applied = $5
								 WHERE id = $1`,
								subID, decision.NextStatus, decision.NextIsLate, decision.NextScore, decision.NextLatePenalty,
							); err != nil {
								return apierror.Internal("Failed to recalculate late submission")
							}
							recalculatedStudentIDs = append(recalculatedStudentIDs, sid)
							restoredPenaltyTotal = math.Round((restoredPenaltyTotal+decision.RestoredPenalty)*10) / 10
						}
					}
				}
			}

			if s.auditSvc != nil {
				if err := s.auditSvc.RecordTx(ctx, tx, AuditRecordInput{
					SchoolID:     user.SchoolID,
					ActorID:      user.ID,
					ActorRole:    user.Role,
					Action:       "assignment.extension.upsert",
					ResourceType: "assignment_due_override",
					ResourceID:   assignmentID,
					AfterSnapshot: map[string]any{
						"assignmentId":         assignmentID,
						"studentIds":           studentIDs,
						"extendedDueAt":        repository.FormatISO(extendedDueAt),
						"waiveLatePenalty":     waiveLatePenalty,
						"reason":               reason,
						"recalculateSubmitted": in.RecalculateSubmitted,
						"recalculatedCount":    len(recalculatedStudentIDs),
					},
				}); err != nil {
					return err
				}
			}
			return nil
		},
	); err != nil {
		return nil, err
	}

	// Dispatch in-app notifications to extended students and their linked parents (best-effort after commit).
	displayTitleEn := strings.TrimSpace(rec.TitleEn)
	if displayTitleEn == "" {
		displayTitleEn = rec.TitleZh
	}
	aid := rec.ID
	dueLabel := extendedDueAt.In(time.FixedZone("CST", 8*3600)).Format("01-02 15:04")
	reasonSuffixZh := ""
	reasonSuffixEn := ""
	if reason != "" {
		reasonSuffixZh = fmt.Sprintf("（原因：%s）", reason)
		reasonSuffixEn = fmt.Sprintf(" (Reason: %s)", reason)
	}
	notifs := make([]repository.NotificationInput, 0, len(studentIDs)*2)
	for _, sid := range studentIDs {
		notifs = append(notifs, repository.NotificationInput{
			SchoolID:       user.SchoolID,
			UserID:         sid,
			Role:           "student",
			Category:       "assignment",
			Severity:       "info",
			Title:          "老师已为您延期：" + rec.TitleZh,
			TitleEn:        "Deadline Extended: " + displayTitleEn,
			Body:           fmt.Sprintf("作业《%s》的个人截止时间已延长至 %s%s。", rec.TitleZh, dueLabel, reasonSuffixZh),
			BodyEn:         fmt.Sprintf("Your deadline for \"%s\" has been extended to %s%s.", displayTitleEn, extendedDueAt.UTC().Format("2006-01-02 15:04 UTC"), reasonSuffixEn),
			TargetView:     "assignments",
			TargetEntityID: &aid,
		})
	}
	if len(studentIDs) > 0 && s.repo != nil && s.repo.Pool() != nil {
		parentsByStudent, lookupErr := repository.ListLinkedParentIDsByStudents(ctx, s.repo.Pool(), studentIDs)
		if lookupErr != nil {
			slog.WarnContext(
				ctx,
				"best-effort assignment extension parent link batch lookup failed",
				"assignmentId", assignmentID,
				"studentCount", len(studentIDs),
				"error", lookupErr,
			)
		} else if len(parentsByStudent) > 0 {
			parentCopy := BuildParentLowAnxietyExtensionNotification(ParentExtensionNotificationInput{
				TitleZh:          rec.TitleZh,
				TitleEn:          displayTitleEn,
				ExtendedDueAt:    extendedDueAt,
				WaiveLatePenalty: waiveLatePenalty,
				Reason:           reason,
			})
			for _, sid := range studentIDs {
				linkedParents := parentsByStudent[sid]
				if len(linkedParents) == 0 {
					continue
				}
				sidCopy := sid
				for _, pid := range linkedParents {
					notifs = append(notifs, repository.NotificationInput{
						SchoolID:       user.SchoolID,
						UserID:         pid,
						Role:           "parent",
						Category:       "assignment",
						Severity:       "info",
						Title:          parentCopy.TitleZh,
						TitleEn:        parentCopy.TitleEn,
						Body:           parentCopy.BodyZh,
						BodyEn:         parentCopy.BodyEn,
						TargetView:     "overview",
						TargetEntityID: &aid,
						ChildStudentID: &sidCopy,
					})
				}
			}
		}
	}
	repository.DispatchNotifications(ctx, s.repo.Pool(), notifs)

	listRes, err := s.ListAssignmentExtensions(ctx, user, assignmentID)
	if err != nil {
		return nil, err
	}
	listRes["updatedCount"] = len(studentIDs)
	listRes["recalculatedCount"] = len(recalculatedStudentIDs)
	listRes["recalculatedStudentIds"] = recalculatedStudentIDs
	listRes["restoredPenaltyTotal"] = restoredPenaltyTotal
	return listRes, nil
}

// RevokeAssignmentExtensions revokes per-student extensions for one or more students.
// By design, revoking an extension NEVER silently rewrites already-graded scores.
func (s *AssignmentService) RevokeAssignmentExtensions(
	ctx context.Context,
	user *auth.AuthUser,
	assignmentID string,
	rawStudentIDs []string,
) (map[string]any, error) {
	rec, err := s.repo.GetAssignmentByID(ctx, assignmentID)
	if err != nil {
		return nil, err
	}
	ok, err := s.canManageAssignmentExtensions(ctx, user, rec.ClassID)
	if err != nil || !ok {
		return nil, apierror.Forbidden("FORBIDDEN", "您无权管理该作业的个性化延期设置")
	}

	studentIDs := textutil.DedupeTrimmedStrings(rawStudentIDs)
	if len(studentIDs) == 0 {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "请指定需要撤销延期的学生")
	}

	// Count existing graded submissions among revoked students so the UI can confirm grades were preserved.
	var preservedGradedCount int
	_ = s.repo.Pool().QueryRow(
		ctx,
		`SELECT COUNT(*)::int
		 FROM submissions
		 WHERE assignment_id = $1 AND student_user_id = ANY($2) AND status = 'graded'`,
		assignmentID, studentIDs,
	).Scan(&preservedGradedCount)

	var deletedCount int64
	if err := repository.WithTxInternal(
		ctx,
		s.repo.Pool(),
		"Failed to start transaction for revoking assignment extensions",
		"Failed to commit assignment extension revocation",
		func(tx pgx.Tx) error {
			tag, err := tx.Exec(
				ctx,
				`DELETE FROM assignment_due_overrides
				 WHERE assignment_id = $1 AND student_user_id = ANY($2)`,
				assignmentID, studentIDs,
			)
			if err != nil {
				return apierror.Internal("Failed to revoke assignment extension")
			}
			deletedCount = tag.RowsAffected()

			if s.auditSvc != nil && deletedCount > 0 {
				if err := s.auditSvc.RecordTx(ctx, tx, AuditRecordInput{
					SchoolID:     user.SchoolID,
					ActorID:      user.ID,
					ActorRole:    user.Role,
					Action:       "assignment.extension.revoke",
					ResourceType: "assignment_due_override",
					ResourceID:   assignmentID,
					AfterSnapshot: map[string]any{
						"assignmentId":         assignmentID,
						"studentIds":           studentIDs,
						"revokedCount":         deletedCount,
						"preservedGradedCount": preservedGradedCount,
					},
				}); err != nil {
					return err
				}
			}
			return nil
		},
	); err != nil {
		return nil, err
	}

	if deletedCount > 0 {
		displayTitleEn := strings.TrimSpace(rec.TitleEn)
		if displayTitleEn == "" {
			displayTitleEn = rec.TitleZh
		}
		aid := rec.ID
		notifs := make([]repository.NotificationInput, 0, len(studentIDs))
		for _, sid := range studentIDs {
			notifs = append(notifs, repository.NotificationInput{
				SchoolID:       user.SchoolID,
				UserID:         sid,
				Role:           "student",
				Category:       "assignment",
				Severity:       "info",
				Title:          "作业延期已撤销：" + rec.TitleZh,
				TitleEn:        "Deadline Extension Revoked: " + displayTitleEn,
				Body:           fmt.Sprintf("作业《%s》的个人延期设置已撤销，恢复按班级截止时间执行。", rec.TitleZh),
				BodyEn:         fmt.Sprintf("Your individual extension for \"%s\" has been revoked; the class deadline now applies.", displayTitleEn),
				TargetView:     "assignments",
				TargetEntityID: &aid,
			})
		}
		repository.DispatchNotifications(ctx, s.repo.Pool(), notifs)
	}

	listRes, err := s.ListAssignmentExtensions(ctx, user, assignmentID)
	if err != nil {
		return nil, err
	}
	listRes["revokedCount"] = deletedCount
	listRes["preservedGradedCount"] = preservedGradedCount
	return listRes, nil
}
