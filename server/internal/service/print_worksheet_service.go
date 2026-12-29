package service

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

type PrintWorksheetService struct {
	repo       *repository.PaperScanWorksheetRepository
	classRepo  *repository.ClassRepository
	mistakeSvc *MistakeService
}

func NewPrintWorksheetService(
	repo *repository.PaperScanWorksheetRepository,
	classRepo *repository.ClassRepository,
	mistakeSvc *MistakeService,
) *PrintWorksheetService {
	return &PrintWorksheetService{
		repo:       repo,
		classRepo:  classRepo,
		mistakeSvc: mistakeSvc,
	}
}

// ==================== Parent Read-Only Child Mistakes ====================

type ParentChildMistakesResult struct {
	StudentID   string           `json:"studentId"`
	StudentName string           `json:"studentName"`
	StudentNo   string           `json:"studentNo"`
	Mistakes    []map[string]any `json:"mistakes"`
	Total       int              `json:"total"`
}

func (s *PrintWorksheetService) ListParentChildMistakes(
	ctx context.Context,
	parent *auth.AuthUser,
	studentID string,
	filter repository.MistakeFilter,
) (*ParentChildMistakesResult, error) {
	if parent == nil || parent.Role != "parent" {
		return nil, apierror.Forbidden("FORBIDDEN", "Only parents can access this endpoint")
	}
	sid := strings.TrimSpace(studentID)
	if sid == "" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "studentId is required")
	}
	linked, err := s.repo.IsParentLinkedToStudentInSchool(ctx, parent.SchoolID, parent.ID, sid)
	if err != nil {
		return nil, err
	}
	if !linked {
		return nil, apierror.Forbidden("FORBIDDEN", "You are not linked to this student")
	}

	studentName, studentNo, err := s.repo.GetStudentBasicInfo(ctx, parent.SchoolID, sid)
	if err != nil {
		return nil, err
	}
	if filter.Limit <= 0 || filter.Limit > 100 {
		filter.Limit = 50
	}
	syntheticStudent := &auth.AuthUser{
		ID:       sid,
		SchoolID: parent.SchoolID,
		Role:     "student",
	}
	page, err := s.mistakeSvc.ListMistakesPage(ctx, syntheticStudent, filter)
	if err != nil {
		return nil, err
	}
	return &ParentChildMistakesResult{
		StudentID:   sid,
		StudentName: studentName,
		StudentNo:   studentNo,
		Mistakes:    page.Mistakes,
		Total:       page.Total,
	}, nil
}

// ==================== Print Worksheet Batches ====================

type CreatePrintWorksheetInput struct {
	ScopeType          string                                  `json:"scopeType"`
	ClassID            string                                  `json:"classId,omitempty"`
	StudentUserID      string                                  `json:"studentUserId,omitempty"`
	Title              string                                  `json:"title"`
	IncludeAnswerSheet *bool                                   `json:"includeAnswerSheet,omitempty"`
	BlankHeightMM      int                                     `json:"blankHeightMm,omitempty"`
	MistakeIDs         []string                                `json:"mistakeIds,omitempty"`
	Items              []repository.PrintWorksheetItemSnapshot `json:"items"`
}

func generatePrintBatchCode() string {
	var b [2]byte
	_, _ = rand.Read(b[:])
	return "PW-" + time.Now().UTC().Format("20060102") + "-" + strings.ToUpper(hex.EncodeToString(b[:]))
}

func (s *PrintWorksheetService) CreatePrintWorksheetBatch(
	ctx context.Context,
	user *auth.AuthUser,
	in CreatePrintWorksheetInput,
) (*repository.PrintWorksheetBatchRecord, error) {
	if user == nil {
		return nil, apierror.Unauthorized("UNAUTHORIZED", "Authentication required")
	}
	if len(in.Items) == 0 {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "At least one question item is required to create a printable worksheet")
	}
	if len(in.Items) > 60 {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "A single worksheet can contain at most 60 questions")
	}

	title := strings.TrimSpace(in.Title)
	if title == "" {
		title = "错题巩固练习卷"
	}
	includeAnswer := true
	if in.IncludeAnswerSheet != nil {
		includeAnswer = *in.IncludeAnswerSheet
	}
	blankMM := in.BlankHeightMM
	if blankMM < 16 {
		blankMM = 32
	}
	if blankMM > 80 {
		blankMM = 80
	}

	scopeType := strings.TrimSpace(in.ScopeType)
	var classIDPtr *string
	var studentIDPtr *string

	switch user.Role {
	case "teacher", "admin":
		if scopeType != "class_mistakes" && scopeType != "assignment_blank" {
			scopeType = "class_mistakes"
		}
		cid := strings.TrimSpace(in.ClassID)
		if cid == "" {
			return nil, apierror.BadRequest("VALIDATION_ERROR", "classId is required for teacher worksheets")
		}
		ok, err := s.classRepo.CanTeacherReadClass(ctx, user, cid, true)
		if err != nil {
			return nil, apierror.Internal("Failed to verify class authorization")
		}
		if !ok {
			return nil, apierror.Forbidden("FORBIDDEN", "Not authorized to create worksheet for this class")
		}
		classIDPtr = &cid

	case "student":
		scopeType = "student_mistakes"
		sid := user.ID
		studentIDPtr = &sid

	case "parent":
		scopeType = "parent_child_mistakes"
		sid := strings.TrimSpace(in.StudentUserID)
		if sid == "" {
			return nil, apierror.BadRequest("VALIDATION_ERROR", "studentUserId is required for parent worksheets")
		}
		linked, err := s.repo.IsParentLinkedToStudentInSchool(ctx, user.SchoolID, user.ID, sid)
		if err != nil {
			return nil, err
		}
		if !linked {
			return nil, apierror.Forbidden("FORBIDDEN", "You are not linked to this student")
		}
		studentIDPtr = &sid

	default:
		return nil, apierror.Forbidden("FORBIDDEN", "Unsupported role for print worksheets")
	}

	// Collect and verify mistakeIds ownership for student / parent scopes.
	mistakeIDSet := make(map[string]struct{})
	mistakeIDs := make([]string, 0, len(in.Items))
	for _, mid := range in.MistakeIDs {
		mid = strings.TrimSpace(mid)
		if mid != "" {
			if _, seen := mistakeIDSet[mid]; !seen {
				mistakeIDSet[mid] = struct{}{}
				mistakeIDs = append(mistakeIDs, mid)
			}
		}
	}
	for _, item := range in.Items {
		mid := strings.TrimSpace(item.MistakeID)
		if mid != "" {
			if _, seen := mistakeIDSet[mid]; !seen {
				mistakeIDSet[mid] = struct{}{}
				mistakeIDs = append(mistakeIDs, mid)
			}
		}
	}

	if studentIDPtr != nil && len(mistakeIDs) > 0 {
		owned, err := s.repo.VerifyMistakeIDsOwnedByStudent(ctx, *studentIDPtr, mistakeIDs)
		if err != nil {
			return nil, err
		}
		if len(owned) != len(mistakeIDs) {
			return nil, apierror.Forbidden("FORBIDDEN", "One or more mistake IDs do not belong to the target student")
		}
	}

	rec := repository.PrintWorksheetBatchRecord{
		ID:                 auth.NewID("pwb", 10),
		BatchCode:          generatePrintBatchCode(),
		SchoolID:           user.SchoolID,
		CreatorUserID:      user.ID,
		CreatorRole:        user.Role,
		ScopeType:          scopeType,
		ClassID:            classIDPtr,
		StudentUserID:      studentIDPtr,
		Title:              title,
		IncludeAnswerSheet: includeAnswer,
		BlankHeightMM:      blankMM,
		MistakeIDs:         mistakeIDs,
		Items:              in.Items,
		BackfillStatus:     "pending",
		BackfilledCount:    0,
	}
	return s.repo.CreatePrintWorksheetBatch(ctx, rec)
}

func (s *PrintWorksheetService) ListPrintWorksheetBatches(
	ctx context.Context,
	user *auth.AuthUser,
	classID string,
	studentID string,
) ([]repository.PrintWorksheetBatchRecord, error) {
	if user == nil {
		return nil, apierror.Unauthorized("UNAUTHORIZED", "Authentication required")
	}
	switch user.Role {
	case "student":
		return s.repo.ListPrintWorksheetBatchesForStudent(ctx, user.SchoolID, user.ID, 30)
	case "parent":
		sid := strings.TrimSpace(studentID)
		if sid == "" {
			return nil, apierror.BadRequest("VALIDATION_ERROR", "studentId query parameter is required for parent role")
		}
		linked, err := s.repo.IsParentLinkedToStudentInSchool(ctx, user.SchoolID, user.ID, sid)
		if err != nil {
			return nil, err
		}
		if !linked {
			return nil, apierror.Forbidden("FORBIDDEN", "You are not linked to this student")
		}
		return s.repo.ListPrintWorksheetBatchesForStudent(ctx, user.SchoolID, sid, 30)
	case "teacher", "admin":
		cid := strings.TrimSpace(classID)
		if cid != "" && user.Role == "teacher" {
			ok, err := s.classRepo.CanTeacherReadClass(ctx, user, cid, true)
			if err != nil {
				return nil, apierror.Internal("Failed to verify class authorization")
			}
			if !ok {
				return nil, apierror.Forbidden("FORBIDDEN", "Not authorized to view worksheets for this class")
			}
		}
		return s.repo.ListPrintWorksheetBatchesForTeacher(ctx, user.SchoolID, user.ID, cid, user.Role == "admin", 30)
	default:
		return nil, apierror.Forbidden("FORBIDDEN", "Unsupported role")
	}
}

func (s *PrintWorksheetService) authorizeBatchAccess(ctx context.Context, user *auth.AuthUser, batch *repository.PrintWorksheetBatchRecord) error {
	if user == nil || batch == nil {
		return apierror.Forbidden("FORBIDDEN", "Access denied")
	}
	if batch.SchoolID != user.SchoolID {
		return apierror.Forbidden("FORBIDDEN", "Cross-school access denied")
	}
	switch user.Role {
	case "student":
		if batch.StudentUserID == nil || *batch.StudentUserID != user.ID {
			return apierror.Forbidden("FORBIDDEN", "Not authorized to access this worksheet batch")
		}
		return nil
	case "parent":
		if batch.StudentUserID == nil {
			return apierror.Forbidden("FORBIDDEN", "Not authorized to access this worksheet batch")
		}
		linked, err := s.repo.IsParentLinkedToStudentInSchool(ctx, user.SchoolID, user.ID, *batch.StudentUserID)
		if err != nil {
			return err
		}
		if !linked {
			return apierror.Forbidden("FORBIDDEN", "You are not linked to this student")
		}
		return nil
	case "teacher":
		if batch.CreatorUserID == user.ID {
			return nil
		}
		if batch.ClassID != nil && *batch.ClassID != "" {
			ok, err := s.classRepo.CanTeacherReadClass(ctx, user, *batch.ClassID, true)
			if err != nil {
				return apierror.Internal("Failed to verify class authorization")
			}
			if ok {
				return nil
			}
		}
		return apierror.Forbidden("FORBIDDEN", "Not authorized to access this worksheet batch")
	case "admin":
		return nil
	default:
		return apierror.Forbidden("FORBIDDEN", "Access denied")
	}
}

func (s *PrintWorksheetService) GetPrintWorksheetBatch(
	ctx context.Context,
	user *auth.AuthUser,
	batchIDOrCode string,
) (*repository.PrintWorksheetBatchRecord, error) {
	batch, err := s.repo.GetPrintWorksheetBatch(ctx, strings.TrimSpace(batchIDOrCode))
	if err != nil {
		return nil, err
	}
	if err := s.authorizeBatchAccess(ctx, user, batch); err != nil {
		return nil, err
	}
	return batch, nil
}

// ==================== FSRS Paper Redo Backfill ====================

type BackfillItemInput struct {
	MistakeID string `json:"mistakeId"`
	Rating    int    `json:"rating"` // 1=Again(仍不会), 2=Hard(模糊), 3=Good(已掌握), 4=Easy(很熟练)
}

type BackfillWorksheetInput struct {
	Results []BackfillItemInput `json:"results"`
}

type BackfillItemOutcome struct {
	MistakeID     string `json:"mistakeId"`
	Rating        int    `json:"rating"`
	MasteryStatus string `json:"masteryStatus"`
	DueAfter      string `json:"dueAfter"`
	ScheduledDays int    `json:"scheduledDays"`
}

type BackfillWorksheetResult struct {
	Batch    repository.PrintWorksheetBatchRecord `json:"batch"`
	Outcomes []BackfillItemOutcome                `json:"outcomes"`
}

func (s *PrintWorksheetService) BackfillPrintWorksheetBatch(
	ctx context.Context,
	user *auth.AuthUser,
	batchIDOrCode string,
	in BackfillWorksheetInput,
) (*BackfillWorksheetResult, error) {
	if user == nil || (user.Role != "student" && user.Role != "parent") {
		return nil, apierror.Forbidden("FORBIDDEN", "Only students or linked parents can backfill worksheet practice results")
	}
	if len(in.Results) == 0 {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "At least one question result is required")
	}
	batch, err := s.repo.GetPrintWorksheetBatch(ctx, strings.TrimSpace(batchIDOrCode))
	if err != nil {
		return nil, err
	}
	if err := s.authorizeBatchAccess(ctx, user, batch); err != nil {
		return nil, err
	}
	if batch.StudentUserID == nil || strings.TrimSpace(*batch.StudentUserID) == "" {
		return nil, apierror.BadRequest("NOT_BACKFILLABLE", "Class lecture worksheets do not have a single student owner for FSRS backfill")
	}
	targetStudentID := strings.TrimSpace(*batch.StudentUserID)

	allowedMistakes := make(map[string]struct{}, len(batch.MistakeIDs))
	for _, mid := range batch.MistakeIDs {
		allowedMistakes[mid] = struct{}{}
	}

	reviewItems := make([]BatchReviewMistakeItem, 0, len(in.Results))
	for _, item := range in.Results {
		mid := strings.TrimSpace(item.MistakeID)
		if mid == "" || item.Rating < 1 || item.Rating > 4 {
			return nil, apierror.BadRequest("VALIDATION_ERROR", "Each result must include a valid mistakeId and rating (1..4)")
		}
		if len(allowedMistakes) > 0 {
			if _, ok := allowedMistakes[mid]; !ok {
				return nil, apierror.Forbidden("FORBIDDEN", "Mistake ID is not part of this print worksheet batch")
			}
		}
		reviewItems = append(reviewItems, BatchReviewMistakeItem{
			MistakeID: mid,
			Rating:    item.Rating,
		})
	}

	totalExpected := len(batch.MistakeIDs)
	if totalExpected == 0 {
		totalExpected = len(batch.Items)
	}
	nextCount := batch.BackfilledCount + len(reviewItems)
	if totalExpected > 0 && nextCount > totalExpected {
		nextCount = totalExpected
	}
	nextStatus := "partial"
	if totalExpected > 0 && nextCount >= totalExpected {
		nextStatus = "completed"
	}

	var updatedBatch *repository.PrintWorksheetBatchRecord
	batchOutcomes, err := s.mistakeSvc.ReviewMistakesBatchForStudent(
		ctx,
		targetStudentID,
		batch.SchoolID,
		reviewItems,
		"paper_worksheet",
		func(ctx context.Context, tx pgx.Tx) error {
			rec, txErr := s.repo.UpdatePrintWorksheetBackfillStateTx(ctx, tx, batch.ID, nextStatus, nextCount)
			if txErr != nil {
				return txErr
			}
			updatedBatch = rec
			return nil
		},
	)
	if err != nil {
		return nil, err
	}

	outcomes := make([]BackfillItemOutcome, len(batchOutcomes))
	for i, o := range batchOutcomes {
		masteryStatus := o.MasteryStatus
		if masteryStatus == "" {
			masteryStatus = "reviewing"
		}
		outcomes[i] = BackfillItemOutcome{
			MistakeID:     o.MistakeID,
			Rating:        o.Rating,
			MasteryStatus: masteryStatus,
			DueAfter:      o.DueAfter,
			ScheduledDays: o.ScheduledDays,
		}
	}

	return &BackfillWorksheetResult{
		Batch:    *updatedBatch,
		Outcomes: outcomes,
	}, nil
}
