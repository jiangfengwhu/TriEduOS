package service

import (
	"cmp"
	"context"
	"encoding/csv"
	"errors"
	"fmt"
	"io"
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

// ==================== Idempotent Cell Grading & Excused ====================

type UpsertGradebookCellInput struct {
	Score        *float64 `json:"score"`
	Status       string   `json:"status"`
	Excused      *bool    `json:"excused"`
	ClearExcused bool     `json:"clearExcused"`
	Feedback     *string  `json:"feedback"`
	GradeNote    *string  `json:"gradeNote"`
	Notify       bool     `json:"notify"`
}

func (s *AssignmentService) isStudentEnrolledInClass(ctx context.Context, classID, studentID string) (bool, error) {
	var id string
	err := s.repo.Pool().QueryRow(
		ctx,
		`SELECT id FROM class_enrollments WHERE class_id = $1 AND student_user_id = $2 LIMIT 1`,
		classID, studentID,
	).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return true, nil
}

// UpsertGradebookCell idempotently creates or updates a student's gradebook cell for (classId, assignmentId, studentId)
// without requiring an existing online submission. Supports direct offline grading, excused (EX), and clearing excused.
func (s *AssignmentService) UpsertGradebookCell(
	ctx context.Context,
	teacher *auth.AuthUser,
	classID, assignmentID, studentID string,
	in UpsertGradebookCellInput,
) (map[string]any, error) {
	owns, err := s.classRepo.IsTeacherOfClass(ctx, teacher, classID)
	if err != nil || !owns {
		return nil, apierror.Forbidden("FORBIDDEN", "You do not manage this class")
	}

	asg, err := s.repo.GetAssignmentByID(ctx, assignmentID)
	if err != nil {
		return nil, err
	}
	if asg.ClassID != classID {
		return nil, apierror.Forbidden("FORBIDDEN", "Assignment does not belong to this class")
	}

	enrolled, err := s.isStudentEnrolledInClass(ctx, classID, studentID)
	if err != nil {
		return nil, apierror.Internal("Failed to verify class enrollment")
	}
	if !enrolled {
		return nil, apierror.Forbidden("FORBIDDEN", "Student is not enrolled in this class")
	}
	if !isAssignmentVisibleToStudent(asg.TargetStudentIDsJSON, studentID) {
		return nil, apierror.BadRequest("NOT_ASSIGNED", "Assignment is not assigned to this student")
	}

	// Determine target mode: excused | clear (pending/submitted) | graded
	normStatus := strings.ToLower(strings.TrimSpace(in.Status))
	wantExcused := normStatus == "excused" || (in.Excused != nil && *in.Excused)
	wantClear := in.ClearExcused || normStatus == "pending"

	if wantExcused && wantClear {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "Cannot set excused and clearExcused simultaneously")
	}
	if !wantExcused && !wantClear {
		if in.Score == nil {
			return nil, apierror.BadRequest("VALIDATION_ERROR", "score is required unless marking excused or clearing status")
		}
		if math.IsNaN(*in.Score) || math.IsInf(*in.Score, 0) || *in.Score < 0 || *in.Score > float64(asg.MaxScore) {
			return nil, apierror.BadRequest("INVALID_SCORE", fmt.Sprintf("Score must be between 0 and %d", asg.MaxScore))
		}
	}

	var fbPtr *string
	if in.Feedback != nil {
		trimmed := strings.TrimSpace(*in.Feedback)
		fbPtr = &trimmed
	}
	var notePtr *string
	if in.GradeNote != nil {
		trimmed := strings.TrimSpace(*in.GradeNote)
		notePtr = &trimmed
	}

	now := time.Now().UTC()
	gradeReleasePolicy := NormalizeGradeReleasePolicy(asg.GradeReleasePolicy)
	var (
		resultSubID         string
		resultStatus        string
		resultScore         *float64
		resultFeedback      *string
		resultNote          *string
		resultOffline       bool
		resultReleaseStatus string
		allowNotify         bool
	)

	if err := repository.WithTxInternal(
		ctx,
		s.repo.Pool(),
		"Failed to start transaction for gradebook cell upsert",
		"Failed to commit gradebook cell upsert",
		func(tx pgx.Tx) error {
			var (
				existingID            string
				existingStatus        string
				existingScore         *float64
				existingFeedback      *string
				existingNote          *string
				existingOffline       bool
				existingSubmitted     *time.Time
				existingReleaseStatus string
				hasExisting           bool
			)
			err := tx.QueryRow(
				ctx,
				`SELECT id, status, score, feedback, grade_note, COALESCE(is_offline_entry, FALSE), submitted_at, COALESCE(grade_release_status, 'released')
				 FROM submissions
				 WHERE assignment_id = $1 AND student_user_id = $2
				 LIMIT 1 FOR UPDATE`,
				assignmentID, studentID,
			).Scan(&existingID, &existingStatus, &existingScore, &existingFeedback, &existingNote, &existingOffline, &existingSubmitted, &existingReleaseStatus)
			if err == nil {
				hasExisting = true
			} else if !errors.Is(err, pgx.ErrNoRows) {
				return apierror.Internal("Failed to load existing submission")
			}

			beforeSnap := map[string]any{
				"classId":            classID,
				"assignmentId":       assignmentID,
				"studentUserId":      studentID,
				"existed":            hasExisting,
				"status":             existingStatus,
				"score":              existingScore,
				"feedback":           existingFeedback,
				"gradeNote":          existingNote,
				"isOfflineEntry":     existingOffline,
				"gradeReleaseStatus": existingReleaseStatus,
			}

			switch {
			case wantExcused:
				decision := DecideGradeReleaseForWrite(gradeReleasePolicy, "excused", teacher.ID, now)
				resultReleaseStatus = decision.ReleaseStatus
				allowNotify = decision.AllowNotify
				if hasExisting {
					resultSubID = existingID
					resultOffline = existingOffline || existingSubmitted == nil
					if _, err := tx.Exec(
						ctx,
						`UPDATE submissions
						 SET status = 'excused',
						     score = NULL,
						     feedback = COALESCE($1, feedback),
						     grade_note = COALESCE($2, grade_note),
						     is_offline_entry = $3,
						     graded_at = $4,
						     grade_release_status = $5,
						     grade_released_at = $6,
						     grade_released_by = $7
						 WHERE id = $8`,
						fbPtr, notePtr, resultOffline, now, decision.ReleaseStatus, decision.ReleasedAt, decision.ReleasedBy, existingID,
					); err != nil {
						return apierror.Internal("Failed to mark submission as excused")
					}
					resultFeedback = existingFeedback
					if fbPtr != nil {
						resultFeedback = fbPtr
					}
					resultNote = existingNote
					if notePtr != nil {
						resultNote = notePtr
					}
				} else {
					resultSubID = auth.NewID("sub", 10)
					resultOffline = true
					if _, err := tx.Exec(
						ctx,
						`INSERT INTO submissions (id, assignment_id, student_user_id, content, status, score, feedback, grade_note, is_offline_entry, graded_at, grade_release_status, grade_released_at, grade_released_by)
						 VALUES ($1, $2, $3, '', 'excused', NULL, $4, $5, TRUE, $6, $7, $8, $9)`,
						resultSubID, assignmentID, studentID, fbPtr, notePtr, now, decision.ReleaseStatus, decision.ReleasedAt, decision.ReleasedBy,
					); err != nil {
						return apierror.Internal("Failed to create excused submission")
					}
					resultFeedback = fbPtr
					resultNote = notePtr
				}
				resultStatus = "excused"
				resultScore = nil

			case wantClear:
				restoredStatus := "pending"
				if hasExisting && existingSubmitted != nil {
					restoredStatus = "submitted"
				}
				decision := DecideGradeReleaseForWrite(gradeReleasePolicy, restoredStatus, teacher.ID, now)
				resultReleaseStatus = decision.ReleaseStatus
				allowNotify = decision.AllowNotify
				if hasExisting {
					resultSubID = existingID
					resultStatus = restoredStatus
					resultScore = nil
					resultOffline = existingOffline
					resultFeedback = existingFeedback
					if fbPtr != nil {
						resultFeedback = fbPtr
					}
					resultNote = notePtr
					if _, err := tx.Exec(
						ctx,
						`UPDATE submissions
						 SET status = $1,
						     score = NULL,
						     feedback = COALESCE($2, feedback),
						     grade_note = $3,
						     graded_at = NULL,
						     grade_release_status = $4,
						     grade_released_at = $5,
						     grade_released_by = $6
						 WHERE id = $7`,
						restoredStatus, fbPtr, notePtr, decision.ReleaseStatus, decision.ReleasedAt, decision.ReleasedBy, existingID,
					); err != nil {
						return apierror.Internal("Failed to clear gradebook cell status")
					}
				} else {
					resultStatus = "pending"
					resultScore = nil
					resultNote = notePtr
				}

			default:
				scoreVal := round2(*in.Score)
				resultScore = &scoreVal
				resultStatus = "graded"
				decision := DecideGradeReleaseForWrite(gradeReleasePolicy, resultStatus, teacher.ID, now)
				resultReleaseStatus = decision.ReleaseStatus
				allowNotify = decision.AllowNotify
				if hasExisting {
					resultSubID = existingID
					resultOffline = existingOffline || existingSubmitted == nil
					if _, err := tx.Exec(
						ctx,
						`UPDATE submissions
						 SET status = 'graded',
						     score = $1,
						     feedback = COALESCE($2, feedback),
						     grade_note = COALESCE($3, grade_note),
						     is_offline_entry = $4,
						     graded_at = $5,
						     grade_release_status = $6,
						     grade_released_at = $7,
						     grade_released_by = $8
						 WHERE id = $9`,
						scoreVal, fbPtr, notePtr, resultOffline, now, decision.ReleaseStatus, decision.ReleasedAt, decision.ReleasedBy, existingID,
					); err != nil {
						return apierror.Internal("Failed to update gradebook cell")
					}
					resultFeedback = existingFeedback
					if fbPtr != nil {
						resultFeedback = fbPtr
					}
					resultNote = existingNote
					if notePtr != nil {
						resultNote = notePtr
					}
				} else {
					resultSubID = auth.NewID("sub", 10)
					resultOffline = true
					if _, err := tx.Exec(
						ctx,
						`INSERT INTO submissions (id, assignment_id, student_user_id, content, status, score, feedback, grade_note, is_offline_entry, graded_at, grade_release_status, grade_released_at, grade_released_by)
						 VALUES ($1, $2, $3, '', 'graded', $4, $5, $6, TRUE, $7, $8, $9, $10)`,
						resultSubID, assignmentID, studentID, scoreVal, fbPtr, notePtr, now, decision.ReleaseStatus, decision.ReleasedAt, decision.ReleasedBy,
					); err != nil {
						return apierror.Internal("Failed to create offline gradebook entry")
					}
					resultFeedback = fbPtr
					resultNote = notePtr
				}
			}

			if s.auditSvc != nil {
				resourceID := resultSubID
				if resourceID == "" {
					resourceID = assignmentID + ":" + studentID
				}
				if err := s.auditSvc.RecordTx(ctx, tx, AuditRecordInput{
					SchoolID:       teacher.SchoolID,
					ActorID:        teacher.ID,
					ActorRole:      teacher.Role,
					Action:         "gradebook.upsert_cell",
					ResourceType:   "submission",
					ResourceID:     resourceID,
					BeforeSnapshot: beforeSnap,
					AfterSnapshot: map[string]any{
						"classId":            classID,
						"assignmentId":       assignmentID,
						"studentUserId":      studentID,
						"status":             resultStatus,
						"score":              resultScore,
						"feedback":           resultFeedback,
						"gradeNote":          resultNote,
						"isOfflineEntry":     resultOffline,
						"gradeReleasePolicy": gradeReleasePolicy,
						"gradeReleaseStatus": resultReleaseStatus,
						"notify":             in.Notify && allowNotify,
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

	// Notification storm & manual-release protection: silent by default and blocked when grade is draft.
	if in.Notify && allowNotify && resultStatus == "graded" && resultScore != nil && resultSubID != "" {
		fbText := ""
		if resultFeedback != nil {
			fbText = *resultFeedback
		}
		normalizedScore := repository.ComputeNormalizedScorePercent(*resultScore, asg.MaxScore)
		subID := resultSubID
		sid := studentID
		notifs := []repository.NotificationInput{{
			SchoolID: teacher.SchoolID, UserID: studentID, Role: "student",
			Category: "grade", Severity: "info",
			Title:           fmt.Sprintf("成绩已录入：%s（%.0f/%d 分）", asg.TitleZh, *resultScore, asg.MaxScore),
			TitleEn:         fmt.Sprintf("Grade Recorded: %s (%.0f/%d)", asg.TitleEn, *resultScore, asg.MaxScore),
			Body:            fbText, BodyEn: fbText, TargetView: "assignments", TargetEntityID: &subID,
			NormalizedScore: normalizedScore,
		}}
		pRows, err := s.repo.Pool().Query(ctx, `SELECT parent_user_id FROM parent_student_links WHERE student_user_id = $1`, studentID)
		if err == nil {
			parentCopy := BuildParentLowAnxietyGradeNotification(ParentGradeNotificationInput{
				EventKind: "recorded",
				TitleZh:   asg.TitleZh,
				TitleEn:   asg.TitleEn,
				Score:     *resultScore,
				MaxScore:  asg.MaxScore,
				Feedback:  fbText,
			})
			for pRows.Next() {
				var pid string
				if pRows.Scan(&pid) == nil {
					notifs = append(notifs, repository.NotificationInput{
						SchoolID: teacher.SchoolID, UserID: pid, Role: "parent",
						Category: "grade", Severity: "info",
						Title:           parentCopy.TitleZh,
						TitleEn:         parentCopy.TitleEn,
						Body:            parentCopy.BodyZh,
						BodyEn:          parentCopy.BodyEn,
						TargetView:      "overview",
						TargetEntityID:  &subID,
						ChildStudentID:  &sid,
						NormalizedScore: normalizedScore,
					})
				}
			}
			pRows.Close()
		}
		repository.DispatchNotifications(ctx, s.repo.Pool(), notifs)
	}

	return map[string]any{
		"submissionId":       resultSubID,
		"assignmentId":       assignmentID,
		"studentId":          studentID,
		"status":             resultStatus,
		"score":              resultScore,
		"feedback":           resultFeedback,
		"gradeNote":          resultNote,
		"isOfflineEntry":     resultOffline,
		"gradeReleaseStatus": resultReleaseStatus,
		"isDraftGrade":       resultStatus == "graded" && !IsSubmissionGradeReleased(resultReleaseStatus),
	}, nil
}

// ==================== Assignment Column Batch Grading ====================

const (
	BatchGradeModeFillDefault        = "fill_default"
	BatchGradeModeZeroMissingOverdue = "zero_missing_overdue"
	BatchGradeModeExcuseMissing      = "excuse_missing"
)

type BatchGradeAssignmentInput struct {
	Mode             string   `json:"mode"`
	Score            *float64 `json:"score"`
	GradeNote        *string  `json:"gradeNote"`
	OverwriteGraded  bool     `json:"overwriteGraded"`
	OverwriteExcused bool     `json:"overwriteExcused"`
	Notify           bool     `json:"notify"`
}

func (s *AssignmentService) BatchGradeAssignmentColumn(
	ctx context.Context,
	teacher *auth.AuthUser,
	classID, assignmentID string,
	in BatchGradeAssignmentInput,
) (map[string]any, error) {
	owns, err := s.classRepo.IsTeacherOfClass(ctx, teacher, classID)
	if err != nil || !owns {
		return nil, apierror.Forbidden("FORBIDDEN", "You do not manage this class")
	}

	asg, err := s.repo.GetAssignmentByID(ctx, assignmentID)
	if err != nil {
		return nil, err
	}
	if asg.ClassID != classID {
		return nil, apierror.Forbidden("FORBIDDEN", "Assignment does not belong to this class")
	}

	mode := strings.TrimSpace(in.Mode)
	var targetScore *float64
	targetStatus := "graded"
	switch mode {
	case BatchGradeModeFillDefault:
		if in.Score == nil || math.IsNaN(*in.Score) || math.IsInf(*in.Score, 0) || *in.Score < 0 || *in.Score > float64(asg.MaxScore) {
			return nil, apierror.BadRequest("INVALID_SCORE", fmt.Sprintf("Default score must be between 0 and %d", asg.MaxScore))
		}
		v := round2(*in.Score)
		targetScore = &v
	case BatchGradeModeZeroMissingOverdue:
		v := 0.0
		targetScore = &v
	case BatchGradeModeExcuseMissing:
		targetStatus = "excused"
		targetScore = nil
	default:
		return nil, apierror.BadRequest("VALIDATION_ERROR", "mode must be 'fill_default', 'zero_missing_overdue', or 'excuse_missing'")
	}

	var notePtr *string
	if in.GradeNote != nil {
		trimmed := strings.TrimSpace(*in.GradeNote)
		if trimmed != "" {
			notePtr = &trimmed
		}
	}

	students, err := s.classRepo.ListClassStudents(ctx, classID)
	if err != nil {
		return nil, apierror.Internal("Failed to load class roster")
	}
	targetSet := parseTargetStudentIDSet(asg.TargetStudentIDsJSON)

	now := time.Now().UTC()
	gradeReleasePolicy := NormalizeGradeReleasePolicy(asg.GradeReleasePolicy)
	releaseDecision := DecideGradeReleaseForWrite(gradeReleasePolicy, targetStatus, teacher.ID, now)
	var (
		updatedIDs            []string
		skippedExcusedCount   int
		skippedGradedCount    int
		skippedSubmittedCount int
	)

	if err := repository.WithTxInternal(
		ctx,
		s.repo.Pool(),
		"Failed to start transaction for batch column grading",
		"Failed to commit batch column grading",
		func(tx pgx.Tx) error {
			existingByStudent := make(map[string]gradebookExistingSubmission)
			rows, err := tx.Query(
				ctx,
				`WITH locked_assignment AS MATERIALIZED (
				     SELECT pg_advisory_xact_lock(hashtextextended('gradebook_asg:' || $1::text, 0))
				 )
				 SELECT id, student_user_id, status, score, submitted_at
				 FROM submissions
				 WHERE assignment_id = $1
				   AND EXISTS (SELECT 1 FROM locked_assignment)
				 ORDER BY student_user_id ASC
				 FOR UPDATE`,
				assignmentID,
			)
			if err != nil {
				return apierror.Internal("Failed to load assignment submissions for batch update")
			}
			for rows.Next() {
				var ex gradebookExistingSubmission
				ex.AssignmentID = assignmentID
				if err := rows.Scan(&ex.ID, &ex.StudentID, &ex.Status, &ex.Score, &ex.SubmittedAt); err != nil {
					rows.Close()
					return apierror.Internal("Failed to scan assignment submissions for batch update")
				}
				existingByStudent[ex.StudentID] = ex
			}
			if err := rows.Err(); err != nil {
				rows.Close()
				return apierror.Internal("Failed to iterate assignment submissions for batch update")
			}
			rows.Close()

			seenStudents := make(map[string]struct{}, len(students))
			toUpdate := make([]batchColumnUpdateRow, 0, len(students))
			toInsert := make([]batchColumnInsertRow, 0, len(students))

			for _, stu := range students {
				if !targetSet.Contains(stu.StudentID) {
					continue
				}
				if _, dup := seenStudents[stu.StudentID]; dup {
					continue
				}
				seenStudents[stu.StudentID] = struct{}{}

				ex, hasEx := existingByStudent[stu.StudentID]
				if hasEx {
					if ex.Status == "excused" {
						if mode == BatchGradeModeExcuseMissing || !in.OverwriteExcused {
							skippedExcusedCount++
							continue
						}
					} else if ex.Status == "graded" || ex.Score != nil {
						if !in.OverwriteGraded {
							skippedGradedCount++
							continue
						}
					} else if ex.Status == "submitted" || ex.Status == "late" {
						if mode == BatchGradeModeZeroMissingOverdue || mode == BatchGradeModeExcuseMissing {
							skippedSubmittedCount++
							continue
						}
						// In fill_default, also skip already-submitted online work unless overwriteGraded is explicitly set.
						if !in.OverwriteGraded {
							skippedSubmittedCount++
							continue
						}
					}

					toUpdate = append(toUpdate, batchColumnUpdateRow{
						ID:             ex.ID,
						StudentID:      stu.StudentID,
						IsOfflineEntry: ex.SubmittedAt == nil,
					})
					updatedIDs = append(updatedIDs, stu.StudentID)
				} else {
					toInsert = append(toInsert, batchColumnInsertRow{
						ID:        auth.NewID("sub", 10),
						StudentID: stu.StudentID,
					})
					updatedIDs = append(updatedIDs, stu.StudentID)
				}
			}

			slices.SortFunc(toUpdate, func(a, b batchColumnUpdateRow) int {
				return cmp.Compare(a.StudentID, b.StudentID)
			})
			slices.SortFunc(toInsert, func(a, b batchColumnInsertRow) int {
				return cmp.Compare(a.StudentID, b.StudentID)
			})

			if err := execBatchColumnUpdates(ctx, tx, toUpdate, targetStatus, targetScore, notePtr, now, releaseDecision); err != nil {
				return apierror.Internal("Failed to update submission in batch grade")
			}
			if err := execBatchColumnInserts(ctx, tx, assignmentID, toInsert, targetStatus, targetScore, notePtr, now, releaseDecision); err != nil {
				return apierror.Internal("Failed to insert submission in batch grade")
			}

			if s.auditSvc != nil {
				if err := s.auditSvc.RecordTx(ctx, tx, AuditRecordInput{
					SchoolID:     teacher.SchoolID,
					ActorID:      teacher.ID,
					ActorRole:    teacher.Role,
					Action:       "gradebook.batch_grade_column",
					ResourceType: "assignment",
					ResourceID:   assignmentID,
					AfterSnapshot: map[string]any{
						"classId":               classID,
						"assignmentId":          assignmentID,
						"mode":                  mode,
						"score":                 targetScore,
						"gradeNote":             notePtr,
						"overwriteGraded":       in.OverwriteGraded,
						"overwriteExcused":      in.OverwriteExcused,
						"updatedCount":          len(updatedIDs),
						"skippedExcusedCount":   skippedExcusedCount,
						"skippedGradedCount":    skippedGradedCount,
						"skippedSubmittedCount": skippedSubmittedCount,
						"studentIds":            updatedIDs,
						"gradeReleasePolicy":    gradeReleasePolicy,
						"gradeReleaseStatus":    releaseDecision.ReleaseStatus,
						"notify":                in.Notify && releaseDecision.AllowNotify,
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

	return map[string]any{
		"assignmentId":          assignmentID,
		"classId":               classID,
		"mode":                  mode,
		"updatedCount":          len(updatedIDs),
		"skippedExcusedCount":   skippedExcusedCount,
		"skippedGradedCount":    skippedGradedCount,
		"skippedSubmittedCount": skippedSubmittedCount,
		"gradeReleasePolicy":    gradeReleasePolicy,
		"gradeReleaseStatus":    releaseDecision.ReleaseStatus,
	}, nil
}

// ==================== CSV Import Preview & Commit ====================

type GradebookCSVImportInput struct {
	CSVContent       string `json:"csvContent"`
	OverwriteGraded  *bool  `json:"overwriteGraded"`
	OverwriteExcused bool   `json:"overwriteExcused"`
	Notify           bool   `json:"notify"`
}

type CSVStudentMatcherEntry struct {
	StudentID     string
	DisplayName   string
	DisplayNameEn string
	Email         string
	StudentNo     string
}

type CSVAssignmentMatcherEntry struct {
	ID                 string
	TitleZh            string
	TitleEn            string
	MaxScore           int
	GradeReleasePolicy string
	Target             targetStudentSet
}

type CSVMatchedColumn struct {
	ColumnIndex  int    `json:"columnIndex"`
	Header       string `json:"header"`
	AssignmentID string `json:"assignmentId"`
	TitleZh      string `json:"titleZh"`
	TitleEn      string `json:"titleEn"`
	MaxScore     int    `json:"maxScore"`
}

type CSVUnmatchedRow struct {
	RowNumber  int    `json:"rowNumber"`
	Identifier string `json:"identifier"`
	Reason     string `json:"reason"`
}

type CSVCellWarning struct {
	RowNumber       int    `json:"rowNumber"`
	StudentID       string `json:"studentId"`
	StudentName     string `json:"studentName"`
	AssignmentID    string `json:"assignmentId"`
	AssignmentTitle string `json:"assignmentTitle"`
	RawValue        string `json:"rawValue"`
	MaxScore        int    `json:"maxScore"`
	Reason          string `json:"reason"`
}

type CSVParsedCellUpdate struct {
	RowNumber       int      `json:"rowNumber"`
	StudentID       string   `json:"studentId"`
	StudentName     string   `json:"studentName"`
	AssignmentID    string   `json:"assignmentId"`
	AssignmentTitle string   `json:"assignmentTitle"`
	Status          string   `json:"status"` // "graded" | "excused"
	Score           *float64 `json:"score"`
}

type GradebookCSVImportPreview struct {
	TotalRows          int                   `json:"totalRows"`
	MatchedStudents    int                   `json:"matchedStudents"`
	UnmatchedStudents  []CSVUnmatchedRow     `json:"unmatchedStudents"`
	MatchedColumns     []CSVMatchedColumn    `json:"matchedColumns"`
	UnmatchedColumns   []string              `json:"unmatchedColumns"`
	ValidCellCount     int                   `json:"validCellCount"`
	ExcusedCellCount   int                   `json:"excusedCellCount"`
	OutOfRangeWarnings []CSVCellWarning      `json:"outOfRangeWarnings"`
	PreviewItems       []CSVParsedCellUpdate `json:"previewItems"`
	allUpdates         []CSVParsedCellUpdate
}

var csvHeaderMaxScoreSuffixRe = regexp.MustCompile(`\s*[\(（]\s*/\s*\d+(?:\.\d+)?\s*[\)）]\s*$`)

func normalizeCSVHeader(raw string) string {
	s := strings.TrimSpace(strings.TrimPrefix(raw, "\uFEFF"))
	s = strings.TrimPrefix(s, "'")
	return strings.TrimSpace(s)
}

func isIgnoredSummaryHeader(h string) bool {
	lower := strings.ToLower(strings.TrimSpace(h))
	ignored := []string{
		"加权总评", "weighted total", "平均分", "average", "等权均分",
		"完成率", "completion", "掌握度", "mastery",
		"作业 (%)", "测验 (%)", "期中 (%)", "期末 (%)", "平时 (%)",
		"homework (%)", "quiz (%)", "midterm (%)", "final (%)", "participation (%)",
	}
	for _, kw := range ignored {
		if strings.HasPrefix(lower, kw) {
			return true
		}
	}
	return false
}

func isStudentIdentifierHeader(h string) (kind string, ok bool) {
	lower := strings.ToLower(strings.TrimSpace(h))
	switch lower {
	case "学号", "student no", "student_no", "student number", "studentno":
		return "student_no", true
	case "邮箱", "email", "e-mail", "电子邮箱":
		return "email", true
	case "学生id", "student id", "student_id", "studentid":
		return "student_id", true
	case "学生", "姓名", "学生姓名", "student", "name", "student name", "display_name":
		return "name", true
	default:
		return "", false
	}
}

func isCSVNoOpValue(v string) bool {
	lower := strings.ToLower(strings.TrimSpace(v))
	switch lower {
	case "", "-", "—", "--", "未布置", "not assigned", "已提交", "submitted", "迟交", "late", "待提交", "pending":
		return true
	default:
		return false
	}
}

func isCSVExcusedValue(v string) bool {
	lower := strings.ToLower(strings.TrimSpace(v))
	switch lower {
	case "ex", "excused", "免评", "请假免评":
		return true
	default:
		return false
	}
}

// ParseAndMatchGradebookCSV parses CSV content against class students and assignments without mutating DB.
func ParseAndMatchGradebookCSV(
	rawCSV string,
	students []CSVStudentMatcherEntry,
	assignments []CSVAssignmentMatcherEntry,
) (*GradebookCSVImportPreview, error) {
	trimmed := strings.TrimSpace(strings.TrimPrefix(rawCSV, "\uFEFF"))
	if trimmed == "" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "CSV content is empty")
	}

	reader := csv.NewReader(strings.NewReader(trimmed))
	reader.LazyQuotes = true
	reader.FieldsPerRecord = -1

	headers, err := reader.Read()
	if err != nil {
		if errors.Is(err, io.EOF) {
			return nil, apierror.BadRequest("VALIDATION_ERROR", "CSV header row is missing")
		}
		return nil, apierror.BadRequest("VALIDATION_ERROR", "Failed to parse CSV header: "+err.Error())
	}

	// Build student lookup maps
	byStudentNo := make(map[string]CSVStudentMatcherEntry)
	byEmail := make(map[string]CSVStudentMatcherEntry)
	byID := make(map[string]CSVStudentMatcherEntry)
	byName := make(map[string][]CSVStudentMatcherEntry)
	for _, st := range students {
		if no := strings.ToLower(strings.TrimSpace(st.StudentNo)); no != "" {
			byStudentNo[no] = st
		}
		if em := strings.ToLower(strings.TrimSpace(st.Email)); em != "" {
			byEmail[em] = st
		}
		if id := strings.ToLower(strings.TrimSpace(st.StudentID)); id != "" {
			byID[id] = st
		}
		if zh := strings.ToLower(strings.TrimSpace(st.DisplayName)); zh != "" {
			byName[zh] = append(byName[zh], st)
		}
		if en := strings.ToLower(strings.TrimSpace(st.DisplayNameEn)); en != "" && en != strings.ToLower(strings.TrimSpace(st.DisplayName)) {
			byName[en] = append(byName[en], st)
		}
	}

	// Build assignment lookup maps
	asgByKey := make(map[string]CSVAssignmentMatcherEntry)
	for _, a := range assignments {
		asgByKey[strings.ToLower(strings.TrimSpace(a.ID))] = a
		if zh := strings.ToLower(strings.TrimSpace(a.TitleZh)); zh != "" {
			asgByKey[zh] = a
		}
		if en := strings.ToLower(strings.TrimSpace(a.TitleEn)); en != "" {
			asgByKey[en] = a
		}
	}

	// Classify header columns
	studentCols := make(map[string]int) // kind -> colIdx
	matchedCols := make([]CSVMatchedColumn, 0)
	unmatchedCols := make([]string, 0)
	matchedAsgByCol := make(map[int]CSVAssignmentMatcherEntry)

	for idx, rawH := range headers {
		h := normalizeCSVHeader(rawH)
		if h == "" {
			continue
		}
		if kind, isStuCol := isStudentIdentifierHeader(h); isStuCol {
			if _, exists := studentCols[kind]; !exists {
				studentCols[kind] = idx
			}
			continue
		}
		if isIgnoredSummaryHeader(h) {
			continue
		}
		stripped := strings.TrimSpace(csvHeaderMaxScoreSuffixRe.ReplaceAllString(h, ""))
		if asg, ok := asgByKey[strings.ToLower(h)]; ok {
			matchedCols = append(matchedCols, CSVMatchedColumn{
				ColumnIndex:  idx,
				Header:       h,
				AssignmentID: asg.ID,
				TitleZh:      asg.TitleZh,
				TitleEn:      asg.TitleEn,
				MaxScore:     asg.MaxScore,
			})
			matchedAsgByCol[idx] = asg
		} else if asg, ok := asgByKey[strings.ToLower(stripped)]; ok {
			matchedCols = append(matchedCols, CSVMatchedColumn{
				ColumnIndex:  idx,
				Header:       h,
				AssignmentID: asg.ID,
				TitleZh:      asg.TitleZh,
				TitleEn:      asg.TitleEn,
				MaxScore:     asg.MaxScore,
			})
			matchedAsgByCol[idx] = asg
		} else {
			unmatchedCols = append(unmatchedCols, h)
		}
	}

	// Fallback: if no explicit student header found, assume column 0 is student identifier if not matched as assignment.
	if len(studentCols) == 0 && len(headers) > 0 {
		if _, isAsg := matchedAsgByCol[0]; !isAsg {
			studentCols["name"] = 0
		}
	}

	preview := &GradebookCSVImportPreview{
		UnmatchedStudents:  make([]CSVUnmatchedRow, 0),
		MatchedColumns:     matchedCols,
		UnmatchedColumns:   unmatchedCols,
		OutOfRangeWarnings: make([]CSVCellWarning, 0),
		PreviewItems:       make([]CSVParsedCellUpdate, 0),
		allUpdates:         make([]CSVParsedCellUpdate, 0),
	}

	getCell := func(row []string, idx int) string {
		if idx < 0 || idx >= len(row) {
			return ""
		}
		v := strings.TrimSpace(row[idx])
		v = strings.TrimPrefix(v, "'")
		return strings.TrimSpace(v)
	}

	rowNum := 1 // 1-indexed header; data starts at row 2
	for {
		record, err := reader.Read()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, apierror.BadRequest("VALIDATION_ERROR", fmt.Sprintf("Failed to parse CSV row %d: %v", rowNum+1, err))
		}
		rowNum++
		// Skip completely empty rows
		allEmpty := true
		for _, cell := range record {
			if strings.TrimSpace(cell) != "" {
				allEmpty = false
				break
			}
		}
		if allEmpty {
			continue
		}
		preview.TotalRows++

		// Match student: priority student_no -> email -> student_id -> name
		var matchedStu *CSVStudentMatcherEntry
		var identParts []string
		ambiguous := false

		if colIdx, ok := studentCols["student_no"]; ok {
			if val := getCell(record, colIdx); val != "" {
				identParts = append(identParts, val)
				if st, found := byStudentNo[strings.ToLower(val)]; found {
					stCopy := st
					matchedStu = &stCopy
				}
			}
		}
		if matchedStu == nil {
			if colIdx, ok := studentCols["email"]; ok {
				if val := getCell(record, colIdx); val != "" {
					identParts = append(identParts, val)
					if st, found := byEmail[strings.ToLower(val)]; found {
						stCopy := st
						matchedStu = &stCopy
					}
				}
			}
		}
		if matchedStu == nil {
			if colIdx, ok := studentCols["student_id"]; ok {
				if val := getCell(record, colIdx); val != "" {
					identParts = append(identParts, val)
					if st, found := byID[strings.ToLower(val)]; found {
						stCopy := st
						matchedStu = &stCopy
					}
				}
			}
		}
		if matchedStu == nil {
			if colIdx, ok := studentCols["name"]; ok {
				if val := getCell(record, colIdx); val != "" {
					identParts = append(identParts, val)
					low := strings.ToLower(val)
					// Also allow matching by student_no, email, or id placed in the generic first column.
					if st, found := byStudentNo[low]; found {
						stCopy := st
						matchedStu = &stCopy
					} else if st, found := byEmail[low]; found {
						stCopy := st
						matchedStu = &stCopy
					} else if st, found := byID[low]; found {
						stCopy := st
						matchedStu = &stCopy
					} else if candidates := byName[low]; len(candidates) == 1 {
						stCopy := candidates[0]
						matchedStu = &stCopy
					} else if len(candidates) > 1 {
						ambiguous = true
					}
				}
			}
		}

		if matchedStu == nil {
			reason := "student_not_found"
			if ambiguous {
				reason = "ambiguous_student_name"
			}
			ident := strings.Join(identParts, " / ")
			if ident == "" && len(record) > 0 {
				ident = strings.TrimSpace(record[0])
			}
			preview.UnmatchedStudents = append(preview.UnmatchedStudents, CSVUnmatchedRow{
				RowNumber:  rowNum,
				Identifier: ident,
				Reason:     reason,
			})
			continue
		}
		preview.MatchedStudents++

		for _, mc := range matchedCols {
			asg := matchedAsgByCol[mc.ColumnIndex]
			rawVal := getCell(record, mc.ColumnIndex)
			if isCSVNoOpValue(rawVal) {
				continue
			}
			if !asg.Target.Contains(matchedStu.StudentID) {
				preview.OutOfRangeWarnings = append(preview.OutOfRangeWarnings, CSVCellWarning{
					RowNumber:       rowNum,
					StudentID:       matchedStu.StudentID,
					StudentName:     matchedStu.DisplayName,
					AssignmentID:    asg.ID,
					AssignmentTitle: asg.TitleZh,
					RawValue:        rawVal,
					MaxScore:        asg.MaxScore,
					Reason:          "not_assigned",
				})
				continue
			}

			if isCSVExcusedValue(rawVal) {
				upd := CSVParsedCellUpdate{
					RowNumber:       rowNum,
					StudentID:       matchedStu.StudentID,
					StudentName:     matchedStu.DisplayName,
					AssignmentID:    asg.ID,
					AssignmentTitle: asg.TitleZh,
					Status:          "excused",
					Score:           nil,
				}
				preview.allUpdates = append(preview.allUpdates, upd)
				preview.ValidCellCount++
				preview.ExcusedCellCount++
				continue
			}

			scoreVal, parseErr := strconv.ParseFloat(rawVal, 64)
			if parseErr != nil || math.IsNaN(scoreVal) || math.IsInf(scoreVal, 0) {
				preview.OutOfRangeWarnings = append(preview.OutOfRangeWarnings, CSVCellWarning{
					RowNumber:       rowNum,
					StudentID:       matchedStu.StudentID,
					StudentName:     matchedStu.DisplayName,
					AssignmentID:    asg.ID,
					AssignmentTitle: asg.TitleZh,
					RawValue:        rawVal,
					MaxScore:        asg.MaxScore,
					Reason:          "invalid_number",
				})
				continue
			}
			if scoreVal < 0 || scoreVal > float64(asg.MaxScore) {
				preview.OutOfRangeWarnings = append(preview.OutOfRangeWarnings, CSVCellWarning{
					RowNumber:       rowNum,
					StudentID:       matchedStu.StudentID,
					StudentName:     matchedStu.DisplayName,
					AssignmentID:    asg.ID,
					AssignmentTitle: asg.TitleZh,
					RawValue:        rawVal,
					MaxScore:        asg.MaxScore,
					Reason:          "out_of_range",
				})
				continue
			}

			rounded := round2(scoreVal)
			upd := CSVParsedCellUpdate{
				RowNumber:       rowNum,
				StudentID:       matchedStu.StudentID,
				StudentName:     matchedStu.DisplayName,
				AssignmentID:    asg.ID,
				AssignmentTitle: asg.TitleZh,
				Status:          "graded",
				Score:           &rounded,
			}
			preview.allUpdates = append(preview.allUpdates, upd)
			preview.ValidCellCount++
		}
	}

	const maxPreviewItems = 50
	if len(preview.allUpdates) <= maxPreviewItems {
		preview.PreviewItems = append(preview.PreviewItems, preview.allUpdates...)
	} else {
		preview.PreviewItems = append(preview.PreviewItems, preview.allUpdates[:maxPreviewItems]...)
	}

	return preview, nil
}

func (s *AssignmentService) loadCSVImportContext(
	ctx context.Context,
	classID string,
) ([]CSVStudentMatcherEntry, []CSVAssignmentMatcherEntry, error) {
	rows, err := s.repo.Pool().Query(
		ctx,
		`SELECT ce.student_user_id, u.display_name, u.display_name_en, u.email, COALESCE(rp.student_no, '')
		 FROM class_enrollments ce
		 JOIN users u ON u.id = ce.student_user_id
		 LEFT JOIN role_profiles rp ON rp.user_id = ce.student_user_id AND rp.role = 'student'
		 WHERE ce.class_id = $1
		 ORDER BY u.display_name ASC`,
		classID,
	)
	if err != nil {
		return nil, nil, apierror.Internal("Failed to load class students for CSV import")
	}
	defer rows.Close()

	seenStu := make(map[string]struct{})
	students := make([]CSVStudentMatcherEntry, 0)
	for rows.Next() {
		var st CSVStudentMatcherEntry
		if rows.Scan(&st.StudentID, &st.DisplayName, &st.DisplayNameEn, &st.Email, &st.StudentNo) == nil {
			if _, dup := seenStu[st.StudentID]; !dup {
				seenStu[st.StudentID] = struct{}{}
				students = append(students, st)
			}
		}
	}

	aRows, err := s.repo.Pool().Query(
		ctx,
		`SELECT id, title_zh, title_en, max_score, target_student_ids_json, COALESCE(grade_release_policy, 'immediate')
		 FROM assignments
		 WHERE class_id = $1 AND deleted_at IS NULL AND status != 'draft'
		 ORDER BY due_at ASC`,
		classID,
	)
	if err != nil {
		return nil, nil, apierror.Internal("Failed to load class assignments for CSV import")
	}
	defer aRows.Close()

	assignments := make([]CSVAssignmentMatcherEntry, 0)
	for aRows.Next() {
		var a CSVAssignmentMatcherEntry
		var targetJSON, releasePolicy string
		if aRows.Scan(&a.ID, &a.TitleZh, &a.TitleEn, &a.MaxScore, &targetJSON, &releasePolicy) == nil {
			a.Target = parseTargetStudentIDSet(targetJSON)
			a.GradeReleasePolicy = NormalizeGradeReleasePolicy(releasePolicy)
			assignments = append(assignments, a)
		}
	}

	return students, assignments, nil
}

func (s *AssignmentService) PreviewGradebookCSVImport(
	ctx context.Context,
	teacher *auth.AuthUser,
	classID string,
	in GradebookCSVImportInput,
) (*GradebookCSVImportPreview, error) {
	owns, err := s.classRepo.IsTeacherOfClass(ctx, teacher, classID)
	if err != nil || !owns {
		return nil, apierror.Forbidden("FORBIDDEN", "You do not manage this class")
	}
	students, assignments, err := s.loadCSVImportContext(ctx, classID)
	if err != nil {
		return nil, err
	}
	return ParseAndMatchGradebookCSV(in.CSVContent, students, assignments)
}

func (s *AssignmentService) CommitGradebookCSVImport(
	ctx context.Context,
	teacher *auth.AuthUser,
	classID string,
	in GradebookCSVImportInput,
) (map[string]any, error) {
	owns, err := s.classRepo.IsTeacherOfClass(ctx, teacher, classID)
	if err != nil || !owns {
		return nil, apierror.Forbidden("FORBIDDEN", "You do not manage this class")
	}
	students, assignments, err := s.loadCSVImportContext(ctx, classID)
	if err != nil {
		return nil, err
	}
	preview, err := ParseAndMatchGradebookCSV(in.CSVContent, students, assignments)
	if err != nil {
		return nil, err
	}

	overwriteGraded := true
	if in.OverwriteGraded != nil {
		overwriteGraded = *in.OverwriteGraded
	}

	now := time.Now().UTC()
	policyByAsg := make(map[string]string, len(assignments))
	for _, a := range assignments {
		policyByAsg[a.ID] = NormalizeGradeReleasePolicy(a.GradeReleasePolicy)
	}
	sortedKeys := collectSortedGradebookKeys(preview.allUpdates)

	var stats csvGradebookCommitStats

	if err := repository.WithTxInternal(
		ctx,
		s.repo.Pool(),
		"Failed to start transaction for CSV gradebook import",
		"Failed to commit CSV gradebook import",
		func(tx pgx.Tx) error {
			existingByKey, err := preloadAndLockGradebookSubmissions(ctx, tx, sortedKeys)
			if err != nil {
				return apierror.Internal("Failed to check existing submission during CSV import")
			}

			toUpdate, toInsert, plannedStats := planCSVGradebookWrites(
				preview.allUpdates,
				sortedKeys,
				existingByKey,
				policyByAsg,
				teacher.ID,
				now,
				overwriteGraded,
				in.OverwriteExcused,
			)
			stats = plannedStats

			if err := execCSVGradebookBatchUpdates(ctx, tx, toUpdate, now); err != nil {
				return apierror.Internal("Failed to update submission during CSV import")
			}
			if err := execCSVGradebookBatchInserts(ctx, tx, toInsert, now); err != nil {
				return apierror.Internal("Failed to insert submission during CSV import")
			}

			summaryReleaseStatus := GradeReleaseStatusReleased
			if stats.GradedCount > 0 && stats.DraftGradedCount == stats.GradedCount {
				summaryReleaseStatus = GradeReleaseStatusDraft
			} else if stats.DraftGradedCount > 0 && stats.ReleasedGradedCount > 0 {
				summaryReleaseStatus = "mixed"
			}

			if s.auditSvc != nil {
				if err := s.auditSvc.RecordTx(ctx, tx, AuditRecordInput{
					SchoolID:     teacher.SchoolID,
					ActorID:      teacher.ID,
					ActorRole:    teacher.Role,
					Action:       "gradebook.csv_import",
					ResourceType: "class_gradebook",
					ResourceID:   classID,
					AfterSnapshot: map[string]any{
						"classId":               classID,
						"appliedCount":          stats.AppliedCount,
						"gradedCount":           stats.GradedCount,
						"draftGradedCount":      stats.DraftGradedCount,
						"releasedGradedCount":   stats.ReleasedGradedCount,
						"gradeReleaseStatus":    summaryReleaseStatus,
						"excusedCount":          stats.ExcusedCount,
						"skippedCount":          stats.SkippedCount,
						"outOfRangeSkipped":     len(preview.OutOfRangeWarnings),
						"unmatchedStudentCount": len(preview.UnmatchedStudents),
						"overwriteGraded":       overwriteGraded,
						"overwriteExcused":      in.OverwriteExcused,
						"notify":                in.Notify,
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

	summaryReleaseStatus := GradeReleaseStatusReleased
	if stats.GradedCount > 0 && stats.DraftGradedCount == stats.GradedCount {
		summaryReleaseStatus = GradeReleaseStatusDraft
	} else if stats.DraftGradedCount > 0 && stats.ReleasedGradedCount > 0 {
		summaryReleaseStatus = "mixed"
	}

	return map[string]any{
		"classId":                classID,
		"appliedCount":           stats.AppliedCount,
		"gradedCount":            stats.GradedCount,
		"draftGradedCount":       stats.DraftGradedCount,
		"releasedGradedCount":    stats.ReleasedGradedCount,
		"gradeReleaseStatus":     summaryReleaseStatus,
		"excusedCount":           stats.ExcusedCount,
		"skippedCount":           stats.SkippedCount,
		"outOfRangeSkippedCount": len(preview.OutOfRangeWarnings),
		"unmatchedStudentCount":  len(preview.UnmatchedStudents),
	}, nil
}

const gradebookBulkBatchSize = 1000

type gradebookSubmissionKey struct {
	AssignmentID string
	StudentID    string
}

type gradebookExistingSubmission struct {
	ID           string
	AssignmentID string
	StudentID    string
	Status       string
	Score        *float64
	SubmittedAt  *time.Time
}

type csvGradebookUpdateRow struct {
	ID                 string
	Status             string
	Score              *float64
	IsOfflineEntry     bool
	GradeReleaseStatus string
	GradeReleasedAt    *time.Time
	GradeReleasedBy    *string
}

type csvGradebookInsertRow struct {
	ID                 string
	AssignmentID       string
	StudentID          string
	Status             string
	Score              *float64
	GradeReleaseStatus string
	GradeReleasedAt    *time.Time
	GradeReleasedBy    *string
}

type csvGradebookCommitStats struct {
	AppliedCount        int
	GradedCount         int
	ExcusedCount        int
	SkippedCount        int
	DraftGradedCount    int
	ReleasedGradedCount int
}

type batchColumnUpdateRow struct {
	ID             string
	StudentID      string
	IsOfflineEntry bool
}

type batchColumnInsertRow struct {
	ID        string
	StudentID string
}

// collectSortedGradebookKeys deduplicates (assignment_id, student_user_id) keys from parsed CSV
// updates and orders them lexicographically for deterministic FOR UPDATE locking.
func collectSortedGradebookKeys(updates []CSVParsedCellUpdate) []gradebookSubmissionKey {
	if len(updates) == 0 {
		return nil
	}
	seen := make(map[gradebookSubmissionKey]struct{}, len(updates))
	keys := make([]gradebookSubmissionKey, 0, len(updates))
	for _, upd := range updates {
		k := gradebookSubmissionKey{
			AssignmentID: upd.AssignmentID,
			StudentID:    upd.StudentID,
		}
		if _, ok := seen[k]; ok {
			continue
		}
		seen[k] = struct{}{}
		keys = append(keys, k)
	}
	slices.SortFunc(keys, func(a, b gradebookSubmissionKey) int {
		return cmp.Or(
			cmp.Compare(a.AssignmentID, b.AssignmentID),
			cmp.Compare(a.StudentID, b.StudentID),
		)
	})
	return keys
}

type csvCellWorkingState struct {
	existedInDB    bool
	id             string
	status         string
	score          *float64
	submittedAt    *time.Time
	releaseStatus  string
	releasedAt     *time.Time
	releasedBy     *string
	dirty          bool
}

// planCSVGradebookWrites evaluates CSV updates in input order against preloaded submission rows,
// preserving exact serial overwrite/skip/counter semantics for duplicate cells while collapsing
// final persistence into deduplicated, deterministically ordered update and insert sets.
func planCSVGradebookWrites(
	updates []CSVParsedCellUpdate,
	sortedKeys []gradebookSubmissionKey,
	existingByKey map[gradebookSubmissionKey]gradebookExistingSubmission,
	policyByAsg map[string]string,
	teacherID string,
	now time.Time,
	overwriteGraded bool,
	overwriteExcused bool,
) ([]csvGradebookUpdateRow, []csvGradebookInsertRow, csvGradebookCommitStats) {
	var stats csvGradebookCommitStats
	if len(updates) == 0 {
		return nil, nil, stats
	}

	stateByKey := make(map[gradebookSubmissionKey]*csvCellWorkingState, len(sortedKeys))
	for key, ex := range existingByKey {
		stateByKey[key] = &csvCellWorkingState{
			existedInDB: true,
			id:          ex.ID,
			status:      ex.Status,
			score:       ex.Score,
			submittedAt: ex.SubmittedAt,
		}
	}

	for _, upd := range updates {
		key := gradebookSubmissionKey{
			AssignmentID: upd.AssignmentID,
			StudentID:    upd.StudentID,
		}
		decision := DecideGradeReleaseForWrite(policyByAsg[upd.AssignmentID], upd.Status, teacherID, now)

		cur, hasCur := stateByKey[key]
		if hasCur {
			if cur.status == "excused" && upd.Status != "excused" && !overwriteExcused {
				stats.SkippedCount++
				continue
			}
			if (cur.status == "graded" || cur.score != nil) && !overwriteGraded {
				stats.SkippedCount++
				continue
			}
			cur.status = upd.Status
			cur.score = upd.Score
			cur.releaseStatus = decision.ReleaseStatus
			cur.releasedAt = decision.ReleasedAt
			cur.releasedBy = decision.ReleasedBy
			cur.dirty = true
		} else {
			stateByKey[key] = &csvCellWorkingState{
				existedInDB:   false,
				status:        upd.Status,
				score:         upd.Score,
				releaseStatus: decision.ReleaseStatus,
				releasedAt:    decision.ReleasedAt,
				releasedBy:    decision.ReleasedBy,
				dirty:         true,
			}
		}

		stats.AppliedCount++
		if upd.Status == "excused" {
			stats.ExcusedCount++
		} else {
			stats.GradedCount++
			if decision.ReleaseStatus == GradeReleaseStatusDraft {
				stats.DraftGradedCount++
			} else {
				stats.ReleasedGradedCount++
			}
		}
	}

	toUpdate := make([]csvGradebookUpdateRow, 0)
	toInsert := make([]csvGradebookInsertRow, 0)
	for _, key := range sortedKeys {
		st, ok := stateByKey[key]
		if !ok || !st.dirty {
			continue
		}
		if st.existedInDB {
			toUpdate = append(toUpdate, csvGradebookUpdateRow{
				ID:                 st.id,
				Status:             st.status,
				Score:              st.score,
				IsOfflineEntry:     st.submittedAt == nil,
				GradeReleaseStatus: st.releaseStatus,
				GradeReleasedAt:    st.releasedAt,
				GradeReleasedBy:    st.releasedBy,
			})
		} else {
			toInsert = append(toInsert, csvGradebookInsertRow{
				ID:                 auth.NewID("sub", 10),
				AssignmentID:       key.AssignmentID,
				StudentID:          key.StudentID,
				Status:             st.status,
				Score:              st.score,
				GradeReleaseStatus: st.releaseStatus,
				GradeReleasedAt:    st.releasedAt,
				GradeReleasedBy:    st.releasedBy,
			})
		}
	}

	return toUpdate, toInsert, stats
}

func preloadAndLockGradebookSubmissions(
	ctx context.Context,
	tx pgx.Tx,
	sortedKeys []gradebookSubmissionKey,
) (map[gradebookSubmissionKey]gradebookExistingSubmission, error) {
	existingByKey := make(map[gradebookSubmissionKey]gradebookExistingSubmission, len(sortedKeys))
	if len(sortedKeys) == 0 {
		return existingByKey, nil
	}

	for start := 0; start < len(sortedKeys); start += gradebookBulkBatchSize {
		end := min(start+gradebookBulkBatchSize, len(sortedKeys))
		chunk := sortedKeys[start:end]

		asgIDs := make([]string, len(chunk))
		stuIDs := make([]string, len(chunk))
		for i, k := range chunk {
			asgIDs[i] = k.AssignmentID
			stuIDs[i] = k.StudentID
		}

		rows, err := tx.Query(
			ctx,
			`WITH locked_assignments AS MATERIALIZED (
			     SELECT pg_advisory_xact_lock(hashtextextended('gradebook_asg:' || a.assignment_id, 0))
			     FROM (
			         SELECT DISTINCT u.assignment_id
			         FROM UNNEST($1::text[]) AS u(assignment_id)
			         ORDER BY u.assignment_id ASC
			     ) a
			 )
			 SELECT s.id, s.assignment_id, s.student_user_id, s.status, s.score, s.submitted_at
			 FROM submissions s
			 JOIN UNNEST($1::text[], $2::text[]) AS k(assignment_id, student_user_id)
			   ON s.assignment_id = k.assignment_id AND s.student_user_id = k.student_user_id
			 WHERE EXISTS (SELECT 1 FROM locked_assignments)
			 ORDER BY s.assignment_id ASC, s.student_user_id ASC
			 FOR UPDATE OF s`,
			asgIDs, stuIDs,
		)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var ex gradebookExistingSubmission
			if err := rows.Scan(&ex.ID, &ex.AssignmentID, &ex.StudentID, &ex.Status, &ex.Score, &ex.SubmittedAt); err != nil {
				rows.Close()
				return nil, err
			}
			existingByKey[gradebookSubmissionKey{
				AssignmentID: ex.AssignmentID,
				StudentID:    ex.StudentID,
			}] = ex
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return nil, err
		}
		rows.Close()
	}

	return existingByKey, nil
}

func execCSVGradebookBatchUpdates(
	ctx context.Context,
	tx pgx.Tx,
	rows []csvGradebookUpdateRow,
	now time.Time,
) error {
	for start := 0; start < len(rows); start += gradebookBulkBatchSize {
		end := min(start+gradebookBulkBatchSize, len(rows))
		chunk := rows[start:end]

		ids := make([]string, len(chunk))
		statuses := make([]string, len(chunk))
		scores := make([]*float64, len(chunk))
		isOfflines := make([]bool, len(chunk))
		releaseStatuses := make([]string, len(chunk))
		releasedAts := make([]*time.Time, len(chunk))
		releasedBys := make([]*string, len(chunk))

		for i, item := range chunk {
			ids[i] = item.ID
			statuses[i] = item.Status
			scores[i] = item.Score
			isOfflines[i] = item.IsOfflineEntry
			releaseStatuses[i] = item.GradeReleaseStatus
			releasedAts[i] = item.GradeReleasedAt
			releasedBys[i] = item.GradeReleasedBy
		}

		if _, err := tx.Exec(
			ctx,
			`UPDATE submissions AS s
			 SET status = v.status,
			     score = v.score,
			     is_offline_entry = CASE WHEN s.is_offline_entry THEN TRUE ELSE v.is_offline_entry END,
			     graded_at = $1::timestamptz,
			     grade_release_status = v.grade_release_status,
			     grade_released_at = v.grade_released_at,
			     grade_released_by = v.grade_released_by
			 FROM UNNEST(
			     $2::text[],
			     $3::text[],
			     $4::double precision[],
			     $5::boolean[],
			     $6::text[],
			     $7::timestamptz[],
			     $8::text[]
			 ) AS v(id, status, score, is_offline_entry, grade_release_status, grade_released_at, grade_released_by)
			 WHERE s.id = v.id`,
			now, ids, statuses, scores, isOfflines, releaseStatuses, releasedAts, releasedBys,
		); err != nil {
			return err
		}
	}
	return nil
}

func execCSVGradebookBatchInserts(
	ctx context.Context,
	tx pgx.Tx,
	rows []csvGradebookInsertRow,
	now time.Time,
) error {
	for start := 0; start < len(rows); start += gradebookBulkBatchSize {
		end := min(start+gradebookBulkBatchSize, len(rows))
		chunk := rows[start:end]

		ids := make([]string, len(chunk))
		asgIDs := make([]string, len(chunk))
		stuIDs := make([]string, len(chunk))
		statuses := make([]string, len(chunk))
		scores := make([]*float64, len(chunk))
		releaseStatuses := make([]string, len(chunk))
		releasedAts := make([]*time.Time, len(chunk))
		releasedBys := make([]*string, len(chunk))

		for i, item := range chunk {
			ids[i] = item.ID
			asgIDs[i] = item.AssignmentID
			stuIDs[i] = item.StudentID
			statuses[i] = item.Status
			scores[i] = item.Score
			releaseStatuses[i] = item.GradeReleaseStatus
			releasedAts[i] = item.GradeReleasedAt
			releasedBys[i] = item.GradeReleasedBy
		}

		if _, err := tx.Exec(
			ctx,
			`INSERT INTO submissions (
			     id, assignment_id, student_user_id, content, status, score,
			     is_offline_entry, graded_at, grade_release_status, grade_released_at, grade_released_by
			 )
			 SELECT
			     v.id, v.assignment_id, v.student_user_id, '', v.status, v.score,
			     TRUE, $1::timestamptz, v.grade_release_status, v.grade_released_at, v.grade_released_by
			 FROM UNNEST(
			     $2::text[],
			     $3::text[],
			     $4::text[],
			     $5::text[],
			     $6::double precision[],
			     $7::text[],
			     $8::timestamptz[],
			     $9::text[]
			 ) AS v(id, assignment_id, student_user_id, status, score, grade_release_status, grade_released_at, grade_released_by)
			 ON CONFLICT (assignment_id, student_user_id) DO UPDATE SET
			     status = EXCLUDED.status,
			     score = EXCLUDED.score,
			     is_offline_entry = CASE WHEN submissions.is_offline_entry THEN TRUE ELSE (submissions.submitted_at IS NULL) END,
			     graded_at = EXCLUDED.graded_at,
			     grade_release_status = EXCLUDED.grade_release_status,
			     grade_released_at = EXCLUDED.grade_released_at,
			     grade_released_by = EXCLUDED.grade_released_by`,
			now, ids, asgIDs, stuIDs, statuses, scores, releaseStatuses, releasedAts, releasedBys,
		); err != nil {
			return err
		}
	}
	return nil
}

func execBatchColumnUpdates(
	ctx context.Context,
	tx pgx.Tx,
	rows []batchColumnUpdateRow,
	targetStatus string,
	targetScore *float64,
	notePtr *string,
	now time.Time,
	releaseDecision GradeReleaseWriteDecision,
) error {
	for start := 0; start < len(rows); start += gradebookBulkBatchSize {
		end := min(start+gradebookBulkBatchSize, len(rows))
		chunk := rows[start:end]

		ids := make([]string, len(chunk))
		isOfflines := make([]bool, len(chunk))
		for i, item := range chunk {
			ids[i] = item.ID
			isOfflines[i] = item.IsOfflineEntry
		}

		if _, err := tx.Exec(
			ctx,
			`UPDATE submissions AS s
			 SET status = $1::text,
			     score = $2::double precision,
			     grade_note = COALESCE($3::text, s.grade_note),
			     is_offline_entry = CASE WHEN s.is_offline_entry THEN TRUE ELSE v.is_offline_entry END,
			     graded_at = $4::timestamptz,
			     grade_release_status = $5::text,
			     grade_released_at = $6::timestamptz,
			     grade_released_by = $7::text
			 FROM UNNEST($8::text[], $9::boolean[]) AS v(id, is_offline_entry)
			 WHERE s.id = v.id`,
			targetStatus, targetScore, notePtr, now,
			releaseDecision.ReleaseStatus, releaseDecision.ReleasedAt, releaseDecision.ReleasedBy,
			ids, isOfflines,
		); err != nil {
			return err
		}
	}
	return nil
}

func execBatchColumnInserts(
	ctx context.Context,
	tx pgx.Tx,
	assignmentID string,
	rows []batchColumnInsertRow,
	targetStatus string,
	targetScore *float64,
	notePtr *string,
	now time.Time,
	releaseDecision GradeReleaseWriteDecision,
) error {
	for start := 0; start < len(rows); start += gradebookBulkBatchSize {
		end := min(start+gradebookBulkBatchSize, len(rows))
		chunk := rows[start:end]

		ids := make([]string, len(chunk))
		stuIDs := make([]string, len(chunk))
		for i, item := range chunk {
			ids[i] = item.ID
			stuIDs[i] = item.StudentID
		}

		if _, err := tx.Exec(
			ctx,
			`INSERT INTO submissions (
			     id, assignment_id, student_user_id, content, status, score,
			     grade_note, is_offline_entry, graded_at,
			     grade_release_status, grade_released_at, grade_released_by
			 )
			 SELECT
			     v.id, $1::text, v.student_user_id, '', $2::text, $3::double precision,
			     $4::text, TRUE, $5::timestamptz,
			     $6::text, $7::timestamptz, $8::text
			 FROM UNNEST($9::text[], $10::text[]) AS v(id, student_user_id)
			 ON CONFLICT (assignment_id, student_user_id) DO UPDATE SET
			     status = EXCLUDED.status,
			     score = EXCLUDED.score,
			     grade_note = COALESCE(EXCLUDED.grade_note, submissions.grade_note),
			     is_offline_entry = CASE WHEN submissions.is_offline_entry THEN TRUE ELSE (submissions.submitted_at IS NULL) END,
			     graded_at = EXCLUDED.graded_at,
			     grade_release_status = EXCLUDED.grade_release_status,
			     grade_released_at = EXCLUDED.grade_released_at,
			     grade_released_by = EXCLUDED.grade_released_by`,
			assignmentID, targetStatus, targetScore, notePtr, now,
			releaseDecision.ReleaseStatus, releaseDecision.ReleasedAt, releaseDecision.ReleasedBy,
			ids, stuIDs,
		); err != nil {
			return err
		}
	}
	return nil
}
