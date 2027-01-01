package service

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"math"
	"strings"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/textutil"
)

const (
	defaultAutoRemindInterval = 1 * time.Minute
	defaultAutoRemindBudget   = 30 * time.Second
	autoRemindMaxPerRun       = 100
	autoRemindBatchSize       = 25
)

// AutoRemindRunResult summarizes a single pass of the background assignment auto-reminder loop.
type AutoRemindRunResult struct {
	ScannedAssignments int
	ClaimedAssignments int
	RemindedStudents   int
	RemindedParents    int
}

func parseTargetIDsJSON(raw string) []string {
	if isTrivialJSONArray(raw) {
		return []string{}
	}
	var ids []string
	if err := json.Unmarshal([]byte(raw), &ids); err != nil || ids == nil {
		return []string{}
	}
	return textutil.DedupeTrimmedStrings(ids)
}

// targetStudentSet represents a pre-parsed set of targeted student IDs for an assignment.
// An empty set (len == 0) indicates a whole-class assignment visible to all enrolled students.
type targetStudentSet map[string]struct{}

func parseTargetStudentIDSet(raw string) targetStudentSet {
	targets := parseTargetIDsJSON(raw)
	if len(targets) == 0 {
		return nil
	}
	set := make(targetStudentSet, len(targets))
	for _, tid := range targets {
		set[tid] = struct{}{}
	}
	return set
}

// Contains reports whether the assignment is visible to studentID in O(1) time.
func (s targetStudentSet) Contains(studentID string) bool {
	if len(s) == 0 {
		return true
	}
	sid := strings.TrimSpace(studentID)
	if sid == "" {
		return false
	}
	_, ok := s[sid]
	return ok
}

// ContainsAny reports whether the assignment is visible to any student in studentIDs.
func (s targetStudentSet) ContainsAny(studentIDs []string) bool {
	if len(s) == 0 {
		return true
	}
	for _, sid := range studentIDs {
		if sid = strings.TrimSpace(sid); sid != "" {
			if _, ok := s[sid]; ok {
				return true
			}
		}
	}
	return false
}

func isAssignmentVisibleToStudent(targetStudentIDsJSON, studentID string) bool {
	return parseTargetStudentIDSet(targetStudentIDsJSON).Contains(studentID)
}

func isAssignmentVisibleToAnyStudent(targetStudentIDsJSON string, studentIDs []string) bool {
	return parseTargetStudentIDSet(targetStudentIDsJSON).ContainsAny(studentIDs)
}

func validateAndNormalizeLatePolicy(rawPolicy string, windowMinutes, deductPercent int) (string, int, int, error) {
	policy := strings.ToLower(strings.TrimSpace(rawPolicy))
	if policy == "" {
		policy = "allow"
	}
	switch policy {
	case "allow":
		return "allow", 0, 0, nil
	case "block":
		return "block", 0, 0, nil
	case "window":
		if windowMinutes <= 0 || windowMinutes > 60*24*30 {
			return "", 0, 0, apierror.BadRequest("VALIDATION_ERROR", "lateWindowMinutes must be between 1 and 43200 when latePolicy is 'window'")
		}
		return "window", windowMinutes, 0, nil
	case "deduct":
		if deductPercent <= 0 || deductPercent > 100 {
			return "", 0, 0, apierror.BadRequest("VALIDATION_ERROR", "lateDeductPercent must be between 1 and 100 when latePolicy is 'deduct'")
		}
		return "deduct", 0, deductPercent, nil
	default:
		return "", 0, 0, apierror.BadRequest("VALIDATION_ERROR", "Invalid latePolicy; must be allow, block, window, or deduct")
	}
}

func normalizeAutoRemindBeforeMinutes(val *int) (*int, error) {
	if val == nil || *val == 0 {
		return nil, nil
	}
	if *val < 5 || *val > 60*24*14 {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "autoRemindBeforeMinutes must be between 5 and 20160")
	}
	v := *val
	return &v, nil
}

func evaluateLateSubmissionPolicy(rec repository.AssignmentRecord, now time.Time) (bool, error) {
	if !now.After(rec.DueAt) {
		return false, nil
	}
	policy := strings.ToLower(strings.TrimSpace(rec.LatePolicy))
	if policy == "" {
		policy = "allow"
	}
	switch policy {
	case "block":
		return true, apierror.BadRequest("LATE_SUBMISSION_BLOCKED", "This assignment does not accept late submissions after the deadline")
	case "window":
		graceDeadline := rec.DueAt.Add(time.Duration(rec.LateWindowMinutes) * time.Minute)
		if now.After(graceDeadline) {
			return true, apierror.BadRequest("LATE_WINDOW_EXPIRED", "The late submission grace window for this assignment has expired")
		}
		return true, nil
	case "deduct", "allow":
		return true, nil
	default:
		return true, nil
	}
}

func computeLatePenalty(rawScore float64, rec repository.AssignmentRecord, isLate bool) (float64, float64) {
	if !isLate || strings.ToLower(strings.TrimSpace(rec.LatePolicy)) != "deduct" || rec.LateDeductPercent <= 0 {
		return rawScore, 0
	}
	penalty := math.Round(rawScore*float64(rec.LateDeductPercent)/100.0*10) / 10
	if penalty < 0 {
		penalty = 0
	}
	finalScore := math.Round((rawScore-penalty)*10) / 10
	if finalScore < 0 {
		finalScore = 0
	}
	return finalScore, penalty
}

func validateTargetScope(rawScope string, groupCount, studentCount int) (string, error) {
	scope := strings.ToLower(strings.TrimSpace(rawScope))
	switch scope {
	case "":
		return "", nil
	case "all":
		return "all", nil
	case "groups":
		if groupCount == 0 {
			return "", apierror.BadRequest("VALIDATION_ERROR", "At least one target study group must be selected when targetScope is 'groups'")
		}
		return "groups", nil
	case "students":
		if studentCount == 0 {
			return "", apierror.BadRequest("VALIDATION_ERROR", "At least one target student must be selected when targetScope is 'students'")
		}
		return "students", nil
	default:
		return "", apierror.BadRequest("VALIDATION_ERROR", "Invalid targetScope; must be all, groups, or students")
	}
}

// resolveAssignmentTargetsForClass resolves the union of targetGroupIds and targetStudentIds
// for a given class. When targetScope is explicitly "groups" or "students", empty targets
// return 400 VALIDATION_ERROR. When targetScope is omitted (legacy callers), empty inputs
// continue to resolve as a whole-class assignment.
func (s *AssignmentService) resolveAssignmentTargetsForClass(
	ctx context.Context,
	classID string,
	targetScope string,
	targetGroupIDs []string,
	targetStudentIDs []string,
) (resolvedStudentIDs []string, normalizedGroupIDs []string, err error) {
	normGroups := textutil.DedupeTrimmedStrings(targetGroupIDs)
	normStudents := textutil.DedupeTrimmedStrings(targetStudentIDs)
	scope, err := validateTargetScope(targetScope, len(normGroups), len(normStudents))
	if err != nil {
		return nil, nil, err
	}
	if scope == "all" {
		return []string{}, []string{}, nil
	}
	if len(normGroups) == 0 && len(normStudents) == 0 {
		return []string{}, []string{}, nil
	}

	union := make([]string, 0, len(normStudents))
	seen := make(map[string]struct{}, len(normStudents))

	if len(normGroups) > 0 {
		groups, err := s.classRepo.ListStudyGroupsByIDs(ctx, classID, normGroups)
		if err != nil {
			return nil, nil, apierror.Internal("Failed to resolve target study groups")
		}
		if len(groups) != len(normGroups) {
			return nil, nil, apierror.BadRequest("VALIDATION_ERROR", "One or more target study groups do not belong to this class")
		}
		for _, g := range groups {
			for _, sid := range g.StudentIDs {
				sid = strings.TrimSpace(sid)
				if sid == "" {
					continue
				}
				if _, ok := seen[sid]; !ok {
					seen[sid] = struct{}{}
					union = append(union, sid)
				}
			}
		}
	}

	for _, sid := range normStudents {
		if _, ok := seen[sid]; !ok {
			seen[sid] = struct{}{}
			union = append(union, sid)
		}
	}

	if len(union) == 0 {
		return nil, nil, apierror.BadRequest("VALIDATION_ERROR", "Targeted assignment must resolve to at least one enrolled student")
	}

	invalid, err := s.classRepo.FindInvalidClassStudentIDs(ctx, classID, union)
	if err != nil {
		return nil, nil, apierror.Internal("Failed to validate targeted students")
	}
	if len(invalid) > 0 {
		return nil, nil, apierror.BadRequest("VALIDATION_ERROR", "One or more targeted students are not enrolled in this class")
	}

	return union, normGroups, nil
}

// listParentLinkedStudentsInClass returns the student IDs linked to a parent who are enrolled in classID.
func (s *AssignmentService) listParentLinkedStudentsInClass(ctx context.Context, parentID, classID string) ([]string, error) {
	rows, err := s.repo.Pool().Query(
		ctx,
		`SELECT psl.student_user_id
		 FROM parent_student_links psl
		 JOIN class_enrollments ce ON ce.student_user_id = psl.student_user_id
		 WHERE psl.parent_user_id = $1 AND ce.class_id = $2`,
		parentID, classID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]string, 0)
	for rows.Next() {
		var sid string
		if rows.Scan(&sid) == nil {
			out = append(out, sid)
		}
	}
	return out, rows.Err()
}

// GetAssignmentDetail returns assignment details with strict targeting visibility checks.
func (s *AssignmentService) GetAssignmentDetail(ctx context.Context, user *auth.AuthUser, assignmentID string) (map[string]any, error) {
	rec, err := s.repo.GetAssignmentByID(ctx, assignmentID)
	if err != nil {
		return nil, err
	}
	canRead, err := s.classRepo.CanReadClass(ctx, user, rec.ClassID)
	if err != nil || !canRead {
		return nil, apierror.Forbidden("FORBIDDEN", "You do not have access to this assignment")
	}
	if user.Role == "student" {
		if rec.Status == "draft" || (rec.PublishAt != nil && rec.PublishAt.After(time.Now().UTC())) {
			return nil, apierror.Forbidden("FORBIDDEN", "This assignment is not yet published")
		}
		if !isAssignmentVisibleToStudent(rec.TargetStudentIDsJSON, user.ID) {
			return nil, apierror.Forbidden("FORBIDDEN", "This assignment is not assigned to you")
		}
	} else if user.Role == "parent" {
		if rec.Status == "draft" || (rec.PublishAt != nil && rec.PublishAt.After(time.Now().UTC())) {
			return nil, apierror.Forbidden("FORBIDDEN", "This assignment is not yet published")
		}
		childIDs, err := s.listParentLinkedStudentsInClass(ctx, user.ID, rec.ClassID)
		if err != nil || !isAssignmentVisibleToAnyStudent(rec.TargetStudentIDsJSON, childIDs) {
			return nil, apierror.Forbidden("FORBIDDEN", "This assignment is not assigned to your linked student")
		}
	}

	subStatus := ""
	var (
		gradeReleaseStatus string
		isLate             bool
		startedAt          *time.Time
		draftAnswersJSON   *string
		draftUpdatedAt     *time.Time
		timedOut           *bool
		exceededSec        *int
		timeoutReason      *string
	)
	if user.Role == "student" {
		if err := s.repo.Pool().QueryRow(
			ctx,
			`SELECT status, COALESCE(grade_release_status, 'released'), COALESCE(is_late, FALSE),
			        started_at, draft_answers_json, draft_updated_at, timed_out, time_limit_exceeded_seconds, timeout_reason
			 FROM submissions WHERE assignment_id = $1 AND student_user_id = $2 LIMIT 1`,
			assignmentID, user.ID,
		).Scan(&subStatus, &gradeReleaseStatus, &isLate, &startedAt, &draftAnswersJSON, &draftUpdatedAt, &timedOut, &exceededSec, &timeoutReason); err == nil {
			subStatus, _ = EffectiveStatusForStudentOrParent(subStatus, gradeReleaseStatus, isLate)
		}
	}
	res := s.formatAssignmentForUserWithAttempt(*rec, user, subStatus, startedAt)
	if user.Role == "student" {
		eff := s.resolveStudentEffectiveDueDate(ctx, *rec, user.ID)
		res["dueAt"] = repository.FormatISO(eff.EffectiveDueAt)
		res["effectiveDueAt"] = repository.FormatISO(eff.EffectiveDueAt)
		res["originalDueAt"] = repository.FormatISO(eff.OriginalDueAt)
		res["isExtended"] = eff.IsExtended
		if eff.IsExtended {
			res["extensionReason"] = eff.Reason
			res["waiveLatePenalty"] = eff.WaiveLatePenalty
		}
		res["startedAt"] = repository.FormatISOPtr(startedAt)
		res["cloudDraft"] = parseCloudDraftJSON(draftAnswersJSON, draftUpdatedAt)
		res["draftUpdatedAt"] = repository.FormatISOPtr(draftUpdatedAt)
		res["timedOut"] = timedOut != nil && *timedOut
		if exceededSec != nil {
			res["timeLimitExceededSeconds"] = *exceededSec
		} else {
			res["timeLimitExceededSeconds"] = 0
		}
		res["timeoutReason"] = timeoutReason
	}
	return res, nil
}

// buildAssignmentReminderNotifications builds dual-channel in-app notification payloads
// for missing students (role='student') and their linked parents (role='parent' with child_student_id).
func buildAssignmentReminderNotifications(
	schoolID string,
	assignmentID string,
	titleZh string,
	titleEn string,
	missingStudentIDs []string,
	studentNameByID map[string]repository.StudentDisplayName,
	parentLinksByStudent map[string][]string,
	isAuto bool,
) (notifs []repository.NotificationInput, remindedStudents int, remindedParents int, skippedWithoutParent int) {
	if len(missingStudentIDs) == 0 {
		return nil, 0, 0, 0
	}
	displayTitleEn := strings.TrimSpace(titleEn)
	if displayTitleEn == "" {
		displayTitleEn = titleZh
	}

	aid := assignmentID
	notifs = make([]repository.NotificationInput, 0, len(missingStudentIDs)*2)
	for _, sid := range missingStudentIDs {
		studentTitleZh := "作业催交提醒：" + titleZh
		studentTitleEn := "Assignment Reminder: " + displayTitleEn
		studentBodyZh := "老师提醒您尽快完成并提交作业《" + titleZh + "》。"
		studentBodyEn := "Your teacher reminds you to complete and submit \"" + displayTitleEn + "\"."
		if isAuto {
			studentTitleZh = "作业即将截止提醒：" + titleZh
			studentTitleEn = "Upcoming Deadline Reminder: " + displayTitleEn
			studentBodyZh = "作业《" + titleZh + "》即将截止，请抓紧时间完成并提交。"
			studentBodyEn = "Assignment \"" + displayTitleEn + "\" is due soon. Please complete and submit it on time."
		}

		notifs = append(notifs, repository.NotificationInput{
			SchoolID:       schoolID,
			UserID:         sid,
			Role:           "student",
			Category:       "assignment",
			Severity:       "warning",
			Title:          studentTitleZh,
			TitleEn:        studentTitleEn,
			Body:           studentBodyZh,
			BodyEn:         studentBodyEn,
			TargetView:     "assignments",
			TargetEntityID: &aid,
		})
		remindedStudents++

		parents := parentLinksByStudent[sid]
		if len(parents) == 0 {
			skippedWithoutParent++
			continue
		}
		stuName := studentNameByID[sid]
		if stuName.Zh == "" {
			stuName.Zh = "孩子"
			stuName.En = "Your child"
		} else if strings.TrimSpace(stuName.En) == "" {
			stuName.En = stuName.Zh
		}
		for _, pid := range parents {
			childID := sid
			parentTitleZh := fmt.Sprintf("作业催交提醒（%s）：%s", stuName.Zh, titleZh)
			parentTitleEn := fmt.Sprintf("Assignment Reminder (%s): %s", stuName.En, displayTitleEn)
			parentBodyZh := fmt.Sprintf("老师提醒：%s 尚未提交作业《%s》，请协助督促按时完成。", stuName.Zh, titleZh)
			parentBodyEn := fmt.Sprintf("Reminder: %s has not yet submitted \"%s\". Please help follow up.", stuName.En, displayTitleEn)
			if isAuto {
				parentTitleZh = fmt.Sprintf("作业临期提醒（%s）：%s", stuName.Zh, titleZh)
				parentTitleEn = fmt.Sprintf("Upcoming Deadline (%s): %s", stuName.En, displayTitleEn)
				parentBodyZh = fmt.Sprintf("作业《%s》即将截止，%s 尚未提交，请及时关注并提醒孩子完成。", titleZh, stuName.Zh)
				parentBodyEn = fmt.Sprintf("\"%s\" is due soon and %s has not submitted yet. Please check in.", displayTitleEn, stuName.En)
			}
			notifs = append(notifs, repository.NotificationInput{
				SchoolID:       schoolID,
				UserID:         pid,
				Role:           "parent",
				Category:       "assignment",
				Severity:       "warning",
				Title:          parentTitleZh,
				TitleEn:        parentTitleEn,
				Body:           parentBodyZh,
				BodyEn:         parentBodyEn,
				TargetView:     "overview",
				TargetEntityID: &aid,
				ChildStudentID: &childID,
			})
			remindedParents++
		}
	}
	return notifs, remindedStudents, remindedParents, skippedWithoutParent
}

// dispatchAssignmentReminderNotifications writes dual-channel in-app notifications
// to both missing students (role='student') and their linked parents (role='parent' with child_student_id).
func (s *AssignmentService) dispatchAssignmentReminderNotifications(
	ctx context.Context,
	schoolID string,
	assignmentID string,
	titleZh string,
	titleEn string,
	missingStudentIDs []string,
	isAuto bool,
) (remindedStudents int, remindedParents int, skippedWithoutParent int) {
	if len(missingStudentIDs) == 0 {
		return 0, 0, 0
	}

	// Fetch linked parents and student display names in batch queries.
	parentLinksByStudent := make(map[string][]string, len(missingStudentIDs))
	studentNameByID := make(map[string]repository.StudentDisplayName, len(missingStudentIDs))

	nameRows, err := s.repo.Pool().Query(
		ctx,
		`SELECT id, display_name, display_name_en FROM users WHERE id = ANY($1)`,
		missingStudentIDs,
	)
	if err == nil {
		for nameRows.Next() {
			var uid, nzh, nen string
			if nameRows.Scan(&uid, &nzh, &nen) == nil {
				if strings.TrimSpace(nen) == "" {
					nen = nzh
				}
				studentNameByID[uid] = repository.StudentDisplayName{Zh: nzh, En: nen}
			}
		}
		nameRows.Close()
	}

	linkRows, err := s.repo.Pool().Query(
		ctx,
		`SELECT student_user_id, parent_user_id
		 FROM parent_student_links
		 WHERE student_user_id = ANY($1)`,
		missingStudentIDs,
	)
	if err == nil {
		for linkRows.Next() {
			var sid, pid string
			if linkRows.Scan(&sid, &pid) == nil {
				parentLinksByStudent[sid] = append(parentLinksByStudent[sid], pid)
			}
		}
		linkRows.Close()
	}

	notifs, remindedStudents, remindedParents, skippedWithoutParent := buildAssignmentReminderNotifications(
		schoolID, assignmentID, titleZh, titleEn, missingStudentIDs, studentNameByID, parentLinksByStudent, isAuto,
	)
	repository.DispatchNotifications(ctx, s.repo.Pool(), notifs)
	return remindedStudents, remindedParents, skippedWithoutParent
}

// RunAutoRemindOnce scans published assignments that have entered their auto_remind_before_minutes window
// in transactional sub-batches using FOR UPDATE OF a SKIP LOCKED, batch-preloads enrolled/submitted students,
// display names, and parent links, writes all dual-channel notifications in the same transaction, and marks
// auto_reminded_at = NOW() only right before commit so failures or timeouts roll back and retry safely.
func (s *AssignmentService) RunAutoRemindOnce(ctx context.Context) (AutoRemindRunResult, error) {
	var res AutoRemindRunResult
	if s == nil {
		return res, nil
	}
	runTx := s.autoRemindTxRunner
	if runTx == nil {
		if s.repo == nil || s.repo.Pool() == nil {
			return res, nil
		}
		runTx = s.repo.RunAutoRemindTx
	}

	for res.ScannedAssignments < autoRemindMaxPerRun {
		if err := ctx.Err(); err != nil {
			return res, err
		}
		limit := min(autoRemindBatchSize, autoRemindMaxPerRun-res.ScannedAssignments)
		var batchScanned, batchClaimed, batchRemStu, batchRemPar int

		err := runTx(ctx, func(tx repository.AutoRemindTx) error {
			candidates, err := tx.LockAutoRemindCandidates(ctx, limit)
			if err != nil {
				return err
			}
			batchScanned = len(candidates)
			if len(candidates) == 0 {
				return nil
			}

			assignmentIDs := make([]string, len(candidates))
			classIDSet := make(map[string]struct{}, len(candidates))
			classIDs := make([]string, 0, len(candidates))
			for i, c := range candidates {
				assignmentIDs[i] = c.ID
				if _, exists := classIDSet[c.ClassID]; !exists {
					classIDSet[c.ClassID] = struct{}{}
					classIDs = append(classIDs, c.ClassID)
				}
			}

			enrolledByClass, err := tx.ListEnrolledStudentsByClassIDs(ctx, classIDs)
			if err != nil {
				return err
			}
			submittedByAssign, err := tx.ListSubmittedStudentsByAssignmentIDs(ctx, assignmentIDs)
			if err != nil {
				return err
			}

			missingByAssign := make([][]string, len(candidates))
			missingStudentSet := make(map[string]struct{})
			allMissingStudentIDs := make([]string, 0)
			for i, c := range candidates {
				targetSet := parseTargetStudentIDSet(c.TargetStudentIDsJSON)
				submittedSet := submittedByAssign[c.ID]
				enrolled := enrolledByClass[c.ClassID]
				if len(enrolled) == 0 {
					continue
				}
				seenInAssign := make(map[string]struct{}, len(enrolled))
				missing := make([]string, 0, len(enrolled))
				for _, sid := range enrolled {
					if _, dup := seenInAssign[sid]; dup {
						continue
					}
					if _, done := submittedSet[sid]; done {
						continue
					}
					if !targetSet.Contains(sid) {
						continue
					}
					seenInAssign[sid] = struct{}{}
					missing = append(missing, sid)
					if _, exists := missingStudentSet[sid]; !exists {
						missingStudentSet[sid] = struct{}{}
						allMissingStudentIDs = append(allMissingStudentIDs, sid)
					}
				}
				missingByAssign[i] = missing
			}

			var (
				studentNameByID      map[string]repository.StudentDisplayName
				parentLinksByStudent map[string][]string
			)
			if len(allMissingStudentIDs) > 0 {
				studentNameByID, err = tx.ListStudentDisplayNames(ctx, allMissingStudentIDs)
				if err != nil {
					return err
				}
				parentLinksByStudent, err = tx.ListParentLinksByStudentIDs(ctx, allMissingStudentIDs)
				if err != nil {
					return err
				}
			}

			allNotifs := make([]repository.NotificationInput, 0, len(allMissingStudentIDs)*2)
			for i, c := range candidates {
				missing := missingByAssign[i]
				if len(missing) == 0 {
					continue
				}
				notifs, remStu, remPar, _ := buildAssignmentReminderNotifications(
					c.SchoolID, c.ID, c.TitleZh, c.TitleEn, missing, studentNameByID, parentLinksByStudent, true,
				)
				allNotifs = append(allNotifs, notifs...)
				batchRemStu += remStu
				batchRemPar += remPar
			}

			if len(allNotifs) > 0 {
				if err := tx.DispatchNotifications(ctx, allNotifs); err != nil {
					return err
				}
			}

			marked, err := tx.MarkAssignmentsAutoReminded(ctx, assignmentIDs)
			if err != nil {
				return err
			}
			batchClaimed = int(marked)
			return nil
		})
		if err != nil {
			return res, err
		}

		res.ScannedAssignments += batchScanned
		res.ClaimedAssignments += batchClaimed
		res.RemindedStudents += batchRemStu
		res.RemindedParents += batchRemPar

		if batchScanned < limit {
			break
		}
	}

	if res.ClaimedAssignments > 0 {
		slog.InfoContext(ctx, "assignment_auto_remind_completed",
			slog.Int("claimed_assignments", res.ClaimedAssignments),
			slog.Int("reminded_students", res.RemindedStudents),
			slog.Int("reminded_parents", res.RemindedParents),
		)
	}
	return res, nil
}

// StartAutoRemindLoop launches a periodic background ticker for upcoming assignment deadline reminders,
// bound to ctx's lifecycle for graceful shutdown.
func (s *AssignmentService) StartAutoRemindLoop(ctx context.Context, interval time.Duration) {
	if s == nil || s.repo == nil || s.repo.Pool() == nil {
		return
	}
	if interval <= 0 {
		interval = defaultAutoRemindInterval
	}
	s.bgWg.Add(1)
	observability.SafeGo(ctx, "assignment_auto_remind_loop", observability.ErrorRecorderFunc(func(errCtx context.Context, rec observability.ServerErrorRecord) {
		if r := s.getErrorRecorder(); r != nil {
			r.RecordBackendError(errCtx, rec)
		}
	}), func() {
		defer s.bgWg.Done()
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				runCtx, cancel := context.WithTimeout(ctx, defaultAutoRemindBudget)
				if _, err := s.RunAutoRemindOnce(runCtx); err != nil && ctx.Err() == nil {
					slog.WarnContext(ctx, "assignment_auto_remind_tick_failed", slog.String("error", err.Error()))
				}
				cancel()
			}
		}
	})
}

// Shutdown waits for background loops owned by AssignmentService to exit cleanly.
func (s *AssignmentService) Shutdown(ctx context.Context) error {
	if s == nil {
		return nil
	}
	done := make(chan struct{})
	go func() {
		s.bgWg.Wait()
		close(done)
	}()
	select {
	case <-done:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}
