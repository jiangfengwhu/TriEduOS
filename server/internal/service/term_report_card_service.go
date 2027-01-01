package service

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"math"
	"strings"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

// TermReportCardSnapshot is the immutable academic & growth snapshot stored in snapshot_json.
type TermReportCardSnapshot struct {
	StudentName          string                           `json:"studentName"`
	StudentNameEn        string                           `json:"studentNameEn"`
	ClassName            string                           `json:"className"`
	ClassNameEn          string                           `json:"classNameEn"`
	Subject              string                           `json:"subject"`
	SchoolName           string                           `json:"schoolName"`
	WeightedAverageScore *float64                         `json:"weightedAverageScore"`
	EqualAverageScore    *float64                         `json:"equalAverageScore"`
	AveragePercent       *float64                         `json:"averagePercent"`
	MasteryLevel         string                           `json:"masteryLevel"`
	CategoryAverages     map[string]float64               `json:"categoryAverages"`
	EffectiveWeights     map[string]float64               `json:"effectiveWeights,omitempty"`
	CompletionRate       float64                          `json:"completionRate"`
	TotalAssignments     int                              `json:"totalAssignments"`
	SubmittedCount       int                              `json:"submittedCount"`
	GradedCount          int                              `json:"gradedCount"`
	ExcusedCount         int                              `json:"excusedCount"`
	ReturnedCount        int                              `json:"returnedCount"`
	AttendanceSummary    TermReportCardAttendanceSnapshot `json:"attendanceSummary"`
	BehaviorSummary      TermReportCardBehaviorSnapshot   `json:"behaviorSummary"`
	WeakKnowledgePoints  []string                         `json:"weakKnowledgePoints"`
	RecentScores         []TermReportCardScoreEntry       `json:"recentScores"`
	GeneratedAt          string                           `json:"generatedAt"`
}

// TermReportCardAttendanceSnapshot summarizes student attendance for the report period.
type TermReportCardAttendanceSnapshot struct {
	Present int     `json:"present"`
	Late    int     `json:"late"`
	Absent  int     `json:"absent"`
	Excused int     `json:"excused"`
	Total   int     `json:"total"`
	Rate    float64 `json:"rate"`
}

// TermReportCardBehaviorSnapshot summarizes classroom behavior records for the report period.
type TermReportCardBehaviorSnapshot struct {
	PositiveCount     int `json:"positiveCount"`
	NeedsSupportCount int `json:"needsSupportCount"`
	TotalPoints       int `json:"totalPoints"`
}

// TermReportCardScoreEntry represents one released assignment entry inside the snapshot.
type TermReportCardScoreEntry struct {
	AssignmentID       string   `json:"assignmentId"`
	TitleZh            string   `json:"titleZh"`
	TitleEn            string   `json:"titleEn"`
	AssignmentType     string   `json:"assignmentType"`
	MaxScore           int      `json:"maxScore"`
	Score              *float64 `json:"score"`
	Percent            *float64 `json:"percent"`
	Status             string   `json:"status"`
	IsLate             bool     `json:"isLate,omitempty"`
	LatePenaltyApplied float64  `json:"latePenaltyApplied,omitempty"`
}

// GenerateTermReportCardsInput controls batch or single-student draft generation.
type GenerateTermReportCardsInput struct {
	TermName    string  `json:"termName"`
	TermType    string  `json:"termType"`
	PeriodStart *string `json:"periodStart"`
	PeriodEnd   *string `json:"periodEnd"`
	StudentID   string  `json:"studentId"`
}

// UpdateTermReportCardCommentInput updates structured bilingual comments on a draft/recalled card.
type UpdateTermReportCardCommentInput struct {
	TeacherCommentZh    string `json:"teacherCommentZh"`
	TeacherCommentEn    string `json:"teacherCommentEn"`
	StrengthsZh         string `json:"strengthsZh"`
	GrowthSuggestionsZh string `json:"growthSuggestionsZh"`
}

// PublishTermReportCardsInput specifies card IDs to publish (or all non-published cards in a term).
type PublishTermReportCardsInput struct {
	CardIDs  []string `json:"cardIds"`
	TermName string   `json:"termName"`
}

// DraftTermReportCardCommentResult holds AI-generated or fallback structured comments.
type DraftTermReportCardCommentResult struct {
	TeacherCommentZh    string `json:"teacherCommentZh"`
	TeacherCommentEn    string `json:"teacherCommentEn"`
	StrengthsZh         string `json:"strengthsZh"`
	GrowthSuggestionsZh string `json:"growthSuggestionsZh"`
	Source              string `json:"source"`
}

type termReportCardCommentAckStore interface {
	GetByID(ctx context.Context, cardID string) (*repository.TermReportCardRecord, error)
	UpdateComment(
		ctx context.Context,
		schoolID, classID, cardID string,
		commentZh, commentEn, strengthsZh, growthSuggestionsZh, updatedBy string,
	) (*repository.TermReportCardRecord, error)
	IsParentLinkedToStudentInSchool(ctx context.Context, schoolID, parentUserID, studentUserID string) (bool, error)
	AcknowledgeByParent(ctx context.Context, schoolID, studentUserID, cardID, parentUserID string) (*repository.TermReportCardRecord, error)
}

type termReportCardClassAccess interface {
	IsTeacherOfClass(ctx context.Context, user *auth.AuthUser, classID string) (bool, error)
}

// TermReportCardService orchestrates generation, editing, AI drafting, publishing, recall, and parent/student access.
type TermReportCardService struct {
	repo            *repository.TermReportCardRepository
	commentAckStore termReportCardCommentAckStore
	classRepo       *repository.ClassRepository
	classAccess     termReportCardClassAccess
	asgSvc          *AssignmentService
	aiRegistry      *ai.Registry
	auditSvc        *AuditService
}

// NewTermReportCardService constructs a TermReportCardService.
func NewTermReportCardService(
	repo *repository.TermReportCardRepository,
	classRepo *repository.ClassRepository,
	asgSvc *AssignmentService,
	aiRegistry *ai.Registry,
) *TermReportCardService {
	s := &TermReportCardService{
		repo:       repo,
		classRepo:  classRepo,
		asgSvc:     asgSvc,
		aiRegistry: aiRegistry,
	}
	if repo != nil {
		s.commentAckStore = repo
	}
	if classRepo != nil {
		s.classAccess = classRepo
	}
	return s
}

func (s *TermReportCardService) getCommentAckStore() termReportCardCommentAckStore {
	if s == nil {
		return nil
	}
	if s.commentAckStore != nil {
		return s.commentAckStore
	}
	if s.repo != nil {
		return s.repo
	}
	return nil
}

func (s *TermReportCardService) getClassAccess() termReportCardClassAccess {
	if s == nil {
		return nil
	}
	if s.classAccess != nil {
		return s.classAccess
	}
	if s.classRepo != nil {
		return s.classRepo
	}
	return nil
}

// SetAuditService attaches optional security audit logging.
func (s *TermReportCardService) SetAuditService(auditSvc *AuditService) {
	s.auditSvc = auditSvc
}

func normalizeTermType(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "midterm", "final", "monthly", "custom":
		return strings.ToLower(strings.TrimSpace(raw))
	default:
		return "final"
	}
}

func normalizeOptionalDate(raw *string) (*string, error) {
	if raw == nil {
		return nil, nil
	}
	trimmed := strings.TrimSpace(*raw)
	if trimmed == "" {
		return nil, nil
	}
	if _, err := time.Parse("2006-01-02", trimmed); err != nil {
		return nil, apierror.BadRequest("INVALID_DATE", "Date must use YYYY-MM-DD format")
	}
	return &trimmed, nil
}

// ListClassReportCards lists all term report cards for a class managed by the teacher/admin.
func (s *TermReportCardService) ListClassReportCards(
	ctx context.Context,
	user *auth.AuthUser,
	classID, termName string,
) (map[string]any, error) {
	if user == nil || (user.Role != "teacher" && user.Role != "admin") {
		return nil, apierror.Forbidden("FORBIDDEN", "Only teachers and admins can manage term report cards")
	}
	owns, err := s.classRepo.IsTeacherOfClass(ctx, user, classID)
	if err != nil || !owns {
		s.recordForbiddenAudit(ctx, user, "term_report_card.list_denied", "class", classID)
		return nil, apierror.Forbidden("FORBIDDEN", "You do not manage this class")
	}
	cards, err := s.repo.ListByClass(ctx, user.SchoolID, classID, termName)
	if err != nil {
		return nil, apierror.Internal("Failed to load class term report cards")
	}
	summary := ComputeTermReportCardProgress(cards)
	return map[string]any{
		"classId":     classID,
		"termName":    strings.TrimSpace(termName),
		"reportCards": cards,
		"summary":     summary,
	}, nil
}

// ComputeTermReportCardProgress computes draft/published/recalled/acknowledged counts for teacher progress tracking.
func ComputeTermReportCardProgress(cards []repository.TermReportCardRecord) map[string]int {
	summary := map[string]int{
		"total":        len(cards),
		"draft":        0,
		"published":    0,
		"recalled":     0,
		"acknowledged": 0,
	}
	for _, c := range cards {
		switch c.Status {
		case "draft":
			summary["draft"]++
		case "published":
			summary["published"]++
			if c.ParentAcknowledgedAt != nil && strings.TrimSpace(*c.ParentAcknowledgedAt) != "" {
				summary["acknowledged"]++
			}
		case "recalled":
			summary["recalled"]++
		}
	}
	return summary
}

// GenerateClassReportCards creates or refreshes draft report cards by reusing GetClassGradebook
// (guaranteed same rules: excludes not_assigned, excused, publish_at > NOW(), and unreleased drafts)
// and batch-loading attendance, behavior, and weak knowledge points without N+1 queries.
func (s *TermReportCardService) GenerateClassReportCards(
	ctx context.Context,
	user *auth.AuthUser,
	classID string,
	in GenerateTermReportCardsInput,
) (map[string]any, error) {
	if user == nil || (user.Role != "teacher" && user.Role != "admin") {
		return nil, apierror.Forbidden("FORBIDDEN", "Only teachers and admins can generate term report cards")
	}
	owns, err := s.classRepo.IsTeacherOfClass(ctx, user, classID)
	if err != nil || !owns {
		s.recordForbiddenAudit(ctx, user, "term_report_card.generate_denied", "class", classID)
		return nil, apierror.Forbidden("FORBIDDEN", "You do not manage this class")
	}

	termName := strings.TrimSpace(in.TermName)
	if termName == "" {
		return nil, apierror.BadRequest("TERM_NAME_REQUIRED", "Term name is required")
	}
	if len([]rune(termName)) > 80 {
		return nil, apierror.BadRequest("TERM_NAME_TOO_LONG", "Term name must be at most 80 characters")
	}
	termType := normalizeTermType(in.TermType)
	periodStart, err := normalizeOptionalDate(in.PeriodStart)
	if err != nil {
		return nil, err
	}
	periodEnd, err := normalizeOptionalDate(in.PeriodEnd)
	if err != nil {
		return nil, err
	}

	// Reuse GetClassGradebook directly so report card metrics strictly match gradebook rules.
	gradebook, err := s.asgSvc.GetClassGradebook(ctx, user, classID)
	if err != nil {
		return nil, err
	}

	schoolID, schoolName, className, classNameEn, subject, err := s.repo.GetClassAndSchoolInfo(ctx, classID)
	if err != nil {
		return nil, apierror.NotFound("CLASS_NOT_FOUND", "Class not found")
	}
	if schoolID != user.SchoolID {
		s.recordForbiddenAudit(ctx, user, "term_report_card.cross_tenant_denied", "class", classID)
		return nil, apierror.Forbidden("FORBIDDEN", "Cross-tenant class access denied")
	}

	asgList, _ := gradebook["assignments"].([]gradebookAssignmentCol)
	studentRows, _ := gradebook["students"].([]map[string]any)
	targetStudentID := strings.TrimSpace(in.StudentID)

	filteredRows := make([]map[string]any, 0, len(studentRows))
	studentIDs := make([]string, 0, len(studentRows))
	for _, row := range studentRows {
		stuID, _ := row["studentId"].(string)
		if stuID == "" {
			continue
		}
		if targetStudentID != "" && stuID != targetStudentID {
			continue
		}
		filteredRows = append(filteredRows, row)
		studentIDs = append(studentIDs, stuID)
	}
	if len(filteredRows) == 0 {
		return nil, apierror.BadRequest("NO_TARGET_STUDENTS", "No matching enrolled students found in this class")
	}

	attMap, _ := s.repo.BatchLoadClassAttendanceSummary(ctx, classID, studentIDs, periodStart, periodEnd)
	behMap, _ := s.repo.BatchLoadClassBehaviorSummary(ctx, classID, studentIDs, periodStart, periodEnd)
	weakMap, _ := s.repo.BatchLoadStudentWeakKnowledgePoints(ctx, studentIDs)

	nowISO := time.Now().UTC().Format(time.RFC3339)
	drafts := make([]repository.UpsertTermReportCardDraft, 0, len(filteredRows))
	for _, row := range filteredRows {
		stuID, _ := row["studentId"].(string)
		snap := buildTermReportCardSnapshot(
			row,
			asgList,
			className,
			classNameEn,
			subject,
			schoolName,
			attMap[stuID],
			behMap[stuID],
			weakMap[stuID],
			nowISO,
		)
		snapBytes, marshalErr := json.Marshal(snap)
		if marshalErr != nil {
			return nil, apierror.Internal("Failed to serialize term report card snapshot")
		}
		drafts = append(drafts, repository.UpsertTermReportCardDraft{
			SchoolID:        schoolID,
			ClassID:         classID,
			StudentUserID:   stuID,
			TermName:        termName,
			TermType:        termType,
			PeriodStart:     periodStart,
			PeriodEnd:       periodEnd,
			SnapshotJSON:    snapBytes,
			CreatedByUserID: user.ID,
		})
	}

	updatedCount, skippedPublished, err := s.repo.UpsertDraftBatch(ctx, drafts)
	if err != nil {
		return nil, apierror.Internal("Failed to save term report card drafts")
	}

	cards, err := s.repo.ListByClass(ctx, schoolID, classID, termName)
	if err != nil {
		return nil, apierror.Internal("Failed to reload term report cards")
	}

	return map[string]any{
		"classId":          classID,
		"termName":         termName,
		"updatedCount":     updatedCount,
		"skippedPublished": skippedPublished,
		"reportCards":      cards,
		"summary":          ComputeTermReportCardProgress(cards),
	}, nil
}

// buildTermReportCardSnapshot converts a gradebook row plus batched 360° aggregates into a frozen snapshot.
// Unreleased draft scores are strictly excluded because gradebookCellData already masks them to Score=nil.
func buildTermReportCardSnapshot(
	row map[string]any,
	asgList []gradebookAssignmentCol,
	className, classNameEn, subject, schoolName string,
	att repository.ClassStudentAttendanceAggregate,
	beh repository.ClassStudentBehaviorAggregate,
	weakKPs []string,
	generatedAt string,
) TermReportCardSnapshot {
	stuName, _ := row["displayName"].(string)
	stuNameEn, _ := row["displayNameEn"].(string)
	weightedAvg, _ := row["weightedAverageScore"].(*float64)
	equalAvg, _ := row["equalAverageScore"].(*float64)
	avgPct, _ := row["averagePercent"].(*float64)
	masteryLevel, _ := row["masteryLevel"].(string)
	compRate, _ := row["completionRate"].(float64)
	totalAsgs, _ := row["totalAssignments"].(int)
	submittedCnt, _ := row["submittedCount"].(int)
	gradedCnt, _ := row["gradedCount"].(int)
	excusedCnt, _ := row["excusedCount"].(int)
	returnedCnt, _ := row["returnedCount"].(int)

	catAvgs := make(map[string]float64)
	if rawCats, ok := row["categoryAverages"].(map[string]float64); ok {
		for k, v := range rawCats {
			catAvgs[k] = v
		}
	}
	effWeights := make(map[string]float64)
	if rawW, ok := row["effectiveWeights"].(map[string]float64); ok {
		for k, v := range rawW {
			effWeights[k] = v
		}
	}

	attRate := 100.0
	if att.Total > 0 {
		attRate = round2((float64(att.Present+att.Late) / float64(att.Total)) * 100.0)
	}

	recentScores := make([]TermReportCardScoreEntry, 0, len(asgList))
	cells, _ := row["scores"].(map[string]any)
	for _, a := range asgList {
		rawCell, exists := cells[a.ID]
		if !exists {
			continue
		}
		switch c := rawCell.(type) {
		case gradebookCellData:
			if c.Status == "excused" || c.Status == "not_assigned" {
				continue
			}
			var scorePtr *float64
			var pctPtr *float64
			if c.Score != nil && !c.IsDraftGrade && IsSubmissionGradeReleased(c.GradeReleaseStatus) {
				v := *c.Score
				scorePtr = &v
				if a.MaxScore > 0 {
					p := round2((v / float64(a.MaxScore)) * 100.0)
					pctPtr = &p
				}
			}
			recentScores = append(recentScores, TermReportCardScoreEntry{
				AssignmentID:       a.ID,
				TitleZh:            a.TitleZh,
				TitleEn:            a.TitleEn,
				AssignmentType:     a.Type,
				MaxScore:           a.MaxScore,
				Score:              scorePtr,
				Percent:            pctPtr,
				Status:             c.Status,
				IsLate:             c.IsLate,
				LatePenaltyApplied: c.LatePenaltyApplied,
			})
		case map[string]any:
			st, _ := c["status"].(string)
			if st == "not_assigned" || st == "excused" {
				continue
			}
			recentScores = append(recentScores, TermReportCardScoreEntry{
				AssignmentID:   a.ID,
				TitleZh:        a.TitleZh,
				TitleEn:        a.TitleEn,
				AssignmentType: a.Type,
				MaxScore:       a.MaxScore,
				Status:         st,
			})
		}
	}
	if len(recentScores) > 12 {
		recentScores = recentScores[len(recentScores)-12:]
	}
	if weakKPs == nil {
		weakKPs = []string{}
	}

	return TermReportCardSnapshot{
		StudentName:          stuName,
		StudentNameEn:        stuNameEn,
		ClassName:            className,
		ClassNameEn:          classNameEn,
		Subject:              subject,
		SchoolName:           schoolName,
		WeightedAverageScore: weightedAvg,
		EqualAverageScore:    equalAvg,
		AveragePercent:       avgPct,
		MasteryLevel:         masteryLevel,
		CategoryAverages:     catAvgs,
		EffectiveWeights:     effWeights,
		CompletionRate:       compRate,
		TotalAssignments:     totalAsgs,
		SubmittedCount:       submittedCnt,
		GradedCount:          gradedCnt,
		ExcusedCount:         excusedCnt,
		ReturnedCount:        returnedCnt,
		AttendanceSummary: TermReportCardAttendanceSnapshot{
			Present: att.Present,
			Late:    att.Late,
			Absent:  att.Absent,
			Excused: att.Excused,
			Total:   att.Total,
			Rate:    attRate,
		},
		BehaviorSummary: TermReportCardBehaviorSnapshot{
			PositiveCount:     beh.PositiveCount,
			NeedsSupportCount: beh.NeedsSupportCount,
			TotalPoints:       beh.TotalPoints,
		},
		WeakKnowledgePoints: weakKPs,
		RecentScores:        recentScores,
		GeneratedAt:         generatedAt,
	}
}

// UpdateReportCardComment updates teacher comments on a draft or recalled report card.
func (s *TermReportCardService) UpdateReportCardComment(
	ctx context.Context,
	user *auth.AuthUser,
	classID, cardID string,
	in UpdateTermReportCardCommentInput,
) (*repository.TermReportCardRecord, error) {
	if user == nil || (user.Role != "teacher" && user.Role != "admin") {
		return nil, apierror.Forbidden("FORBIDDEN", "Only teachers and admins can edit term report cards")
	}
	owns, err := s.getClassAccess().IsTeacherOfClass(ctx, user, classID)
	if err != nil || !owns {
		s.recordForbiddenAudit(ctx, user, "term_report_card.update_denied", "term_report_card", cardID)
		return nil, apierror.Forbidden("FORBIDDEN", "You do not manage this class")
	}
	store := s.getCommentAckStore()
	existing, err := store.GetByID(ctx, cardID)
	if err != nil {
		return nil, apierror.Internal("Failed to load term report card")
	}
	if existing == nil || existing.SchoolID != user.SchoolID || existing.ClassID != classID {
		return nil, apierror.NotFound("REPORT_CARD_NOT_FOUND", "Term report card not found")
	}
	if existing.Status == "published" {
		return nil, apierror.Conflict("REPORT_CARD_PUBLISHED", "Published report cards are immutable; recall first to edit")
	}

	beforeSnapshot := map[string]any{
		"classId":             existing.ClassID,
		"studentId":           existing.StudentUserID,
		"status":              existing.Status,
		"teacherCommentZh":    existing.TeacherCommentZh,
		"teacherCommentEn":    existing.TeacherCommentEn,
		"strengthsZh":         existing.StrengthsZh,
		"growthSuggestionsZh": existing.GrowthSuggestionsZh,
	}

	updated, err := store.UpdateComment(
		ctx,
		user.SchoolID,
		classID,
		cardID,
		strings.TrimSpace(in.TeacherCommentZh),
		strings.TrimSpace(in.TeacherCommentEn),
		strings.TrimSpace(in.StrengthsZh),
		strings.TrimSpace(in.GrowthSuggestionsZh),
		user.ID,
	)
	if err != nil {
		return nil, apierror.Internal("Failed to update term report card comments")
	}
	if updated == nil {
		return nil, apierror.Conflict("REPORT_CARD_PUBLISHED", "Report card could not be updated")
	}
	if s.auditSvc != nil {
		_ = s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:       user.SchoolID,
			ActorID:        user.ID,
			ActorRole:      user.Role,
			Action:         "term_report_card.update_comment",
			ResourceType:   "term_report_card",
			ResourceID:     cardID,
			BeforeSnapshot: beforeSnapshot,
			AfterSnapshot: map[string]any{
				"classId":             updated.ClassID,
				"studentId":           updated.StudentUserID,
				"status":              updated.Status,
				"teacherCommentZh":    updated.TeacherCommentZh,
				"teacherCommentEn":    updated.TeacherCommentEn,
				"strengthsZh":         updated.StrengthsZh,
				"growthSuggestionsZh": updated.GrowthSuggestionsZh,
			},
		})
	}
	return updated, nil
}

// DraftReportCardCommentAI generates bilingual structured comments based on the card's snapshot,
// applying PII sanitization before calling AI and falling back deterministically if AI is unavailable.
func (s *TermReportCardService) DraftReportCardCommentAI(
	ctx context.Context,
	user *auth.AuthUser,
	classID, cardID string,
) (*DraftTermReportCardCommentResult, error) {
	if user == nil || (user.Role != "teacher" && user.Role != "admin") {
		return nil, apierror.Forbidden("FORBIDDEN", "Only teachers and admins can draft report card comments")
	}
	owns, err := s.classRepo.IsTeacherOfClass(ctx, user, classID)
	if err != nil || !owns {
		s.recordForbiddenAudit(ctx, user, "term_report_card.ai_draft_denied", "term_report_card", cardID)
		return nil, apierror.Forbidden("FORBIDDEN", "You do not manage this class")
	}
	card, err := s.repo.GetByID(ctx, cardID)
	if err != nil {
		return nil, apierror.Internal("Failed to load term report card")
	}
	if card == nil || card.SchoolID != user.SchoolID || card.ClassID != classID {
		return nil, apierror.NotFound("REPORT_CARD_NOT_FOUND", "Term report card not found")
	}
	return s.draftReportCardCommentAIWithCard(ctx, user, card)
}

func (s *TermReportCardService) draftReportCardCommentAIWithCard(
	ctx context.Context,
	user *auth.AuthUser,
	card *repository.TermReportCardRecord,
) (*DraftTermReportCardCommentResult, error) {
	var snap TermReportCardSnapshot
	_ = json.Unmarshal(card.Snapshot, &snap)
	fallback := buildDeterministicTermComment(card, snap)

	if s.aiRegistry == nil {
		return &fallback, nil
	}

	pii := NewPIISanitizer()
	pii.RegisterStudentName(card.StudentName, card.StudentNameEn, snap.StudentName, snap.StudentNameEn)
	pii.RegisterClassName(card.ClassName, card.ClassNameEn, snap.ClassName, snap.ClassNameEn)

	scoreText := "暂无已评分作业"
	if snap.AveragePercent != nil {
		scoreText = fmt.Sprintf("%.1f%%", *snap.AveragePercent)
	}
	weakText := "无明显薄弱项"
	if len(snap.WeakKnowledgePoints) > 0 {
		weakText = strings.Join(snap.WeakKnowledgePoints, "、")
	}

	rawPrompt := fmt.Sprintf(
		"请为学生 %s（班级：%s，学科：%s，学期：%s）撰写温暖、专业、低焦虑且具建设性的学期评语报告单内容。\n"+
			"学情数据：综合均分 %s，作业完成率 %.0f%%（已交 %d/%d），出勤率 %.0f%%，课堂正向表扬 %d 次，需巩固方向：%s。\n"+
			"请严格返回 JSON 对象（不要包含 Markdown 代码块），字段为：strengthsZh（1-2句优势亮点）、growthSuggestionsZh（1-2句具体可执行的家庭与学习建议）、teacherCommentZh（80-130字中文总评）、teacherCommentEn（50-90词英文总评）。严禁出现排名或焦虑性措辞。",
		card.StudentName, card.ClassName, snap.Subject, card.TermName,
		scoreText, snap.CompletionRate, snap.SubmittedCount, snap.TotalAssignments,
		snap.AttendanceSummary.Rate, snap.BehaviorSummary.PositiveCount, weakText,
	)

	maskedPrompt := pii.Mask(rawPrompt)
	ctx = withUserCallMeta(ctx, user, "teacher.report_card.ai_draft")
	aiCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()

	temp := 0.4
	resp, aiErr := s.aiRegistry.Chat(aiCtx, ai.ChatRequest{
		Role:           user.Role,
		Locale:         "zh-CN",
		Temperature:    &temp,
		MaxTokens:      700,
		ResponseFormat: "json_object",
		Messages: []ai.Message{
			{
				Role:    "system",
				Content: "你是经验丰富的 K12 班主任与学科教师，擅长撰写温暖、真诚、鼓励式且具体的中英文双语学期评语。只输出纯 JSON。",
			},
			{
				Role:    "user",
				Content: maskedPrompt,
			},
		},
	})
	if aiErr != nil || strings.TrimSpace(resp.Reply) == "" {
		return &fallback, nil
	}

	restored := pii.Restore(strings.TrimSpace(resp.Reply))
	restored = strings.TrimPrefix(restored, "```json")
	restored = strings.TrimPrefix(restored, "```")
	restored = strings.TrimSuffix(restored, "```")
	restored = strings.TrimSpace(restored)

	var parsed struct {
		StrengthsZh         string `json:"strengthsZh"`
		GrowthSuggestionsZh string `json:"growthSuggestionsZh"`
		TeacherCommentZh    string `json:"teacherCommentZh"`
		TeacherCommentEn    string `json:"teacherCommentEn"`
	}
	if err := json.Unmarshal([]byte(restored), &parsed); err != nil || strings.TrimSpace(parsed.TeacherCommentZh) == "" {
		return &fallback, nil
	}

	out := DraftTermReportCardCommentResult{
		StrengthsZh:         strings.TrimSpace(parsed.StrengthsZh),
		GrowthSuggestionsZh: strings.TrimSpace(parsed.GrowthSuggestionsZh),
		TeacherCommentZh:    strings.TrimSpace(parsed.TeacherCommentZh),
		TeacherCommentEn:    strings.TrimSpace(parsed.TeacherCommentEn),
		Source:              "ai",
	}
	if out.StrengthsZh == "" {
		out.StrengthsZh = fallback.StrengthsZh
	}
	if out.GrowthSuggestionsZh == "" {
		out.GrowthSuggestionsZh = fallback.GrowthSuggestionsZh
	}
	if out.TeacherCommentEn == "" {
		out.TeacherCommentEn = fallback.TeacherCommentEn
	}
	return &out, nil
}

func buildDeterministicTermComment(card *repository.TermReportCardRecord, snap TermReportCardSnapshot) DraftTermReportCardCommentResult {
	stuName := strings.TrimSpace(card.StudentName)
	if stuName == "" {
		stuName = "同学"
	}
	stuNameEn := strings.TrimSpace(card.StudentNameEn)
	if stuNameEn == "" {
		stuNameEn = stuName
	}

	strengthsZh := fmt.Sprintf("本阶段学习态度认真，按时完成作业（完成率 %d%%），课堂出勤稳定（出勤率 %d%%）。",
		int(math.Round(snap.CompletionRate)), int(math.Round(snap.AttendanceSummary.Rate)))
	if snap.BehaviorSummary.PositiveCount > 0 {
		strengthsZh = fmt.Sprintf("本阶段课堂表现积极，累计获得 %d 次课堂正向表扬，作业完成率达 %d%%，展现出良好的学习习惯。",
			snap.BehaviorSummary.PositiveCount, int(math.Round(snap.CompletionRate)))
	}

	growthZh := "建议继续保持规律的课后复盘节奏，每周挑选 2-3 道典型练习口述解题思路，稳步巩固核心概念。"
	if len(snap.WeakKnowledgePoints) > 0 {
		growthZh = fmt.Sprintf("下一阶段可重点围绕「%s」进行小步巩固，结合错题回顾梳理关键步骤，家长可在家多给予过程性鼓励。",
			strings.Join(snap.WeakKnowledgePoints[:min(2, len(snap.WeakKnowledgePoints))], "、"))
	}

	scorePhraseZh := "整体学习节奏平稳"
	scorePhraseEn := "maintained a steady learning pace"
	if snap.AveragePercent != nil {
		pct := *snap.AveragePercent
		switch {
		case pct >= 90:
			scorePhraseZh = fmt.Sprintf("综合表现优异（综合均分 %.1f%%），知识掌握扎实且思维清晰", pct)
			scorePhraseEn = fmt.Sprintf("achieved an outstanding overall average of %.1f%% with solid mastery", pct)
		case pct >= 80:
			scorePhraseZh = fmt.Sprintf("综合表现良好（综合均分 %.1f%%），学习稳步提升", pct)
			scorePhraseEn = fmt.Sprintf("demonstrated strong progress with an overall average of %.1f%%", pct)
		case pct >= 60:
			scorePhraseZh = fmt.Sprintf("整体稳步推进（综合均分 %.1f%%），基础正在不断夯实", pct)
			scorePhraseEn = fmt.Sprintf("made steady progress with an overall average of %.1f%%", pct)
		default:
			scorePhraseZh = "在持续练习中积累了宝贵的成长足迹，基础环节仍有较大提升空间"
			scorePhraseEn = "built valuable practice momentum and has clear room to grow with focused support"
		}
	}

	commentZh := fmt.Sprintf("%s在%s中%s。%s%s期待新阶段继续绽放光彩！",
		stuName, card.TermName, scorePhraseZh, strengthsZh, growthZh)
	commentEn := fmt.Sprintf("%s %s during %s, achieving a %d%% assignment completion rate and %d%% attendance. Continued regular review and encouragement at home will help build even greater confidence next term.",
		stuNameEn, scorePhraseEn, card.TermName,
		int(math.Round(snap.CompletionRate)), int(math.Round(snap.AttendanceSummary.Rate)))

	return DraftTermReportCardCommentResult{
		StrengthsZh:         strengthsZh,
		GrowthSuggestionsZh: growthZh,
		TeacherCommentZh:    commentZh,
		TeacherCommentEn:    commentEn,
		Source:              "template",
	}
}

// PublishReportCards freezes and publishes one or more report cards, writes audit logs,
// and dispatches warm low-anxiety notifications to linked parents and students.
func (s *TermReportCardService) PublishReportCards(
	ctx context.Context,
	user *auth.AuthUser,
	classID string,
	in PublishTermReportCardsInput,
) (map[string]any, error) {
	if user == nil || (user.Role != "teacher" && user.Role != "admin") {
		return nil, apierror.Forbidden("FORBIDDEN", "Only teachers and admins can publish term report cards")
	}
	owns, err := s.classRepo.IsTeacherOfClass(ctx, user, classID)
	if err != nil || !owns {
		s.recordForbiddenAudit(ctx, user, "term_report_card.publish_denied", "class", classID)
		return nil, apierror.Forbidden("FORBIDDEN", "You do not manage this class")
	}

	cardIDs := make([]string, 0, len(in.CardIDs))
	for _, id := range in.CardIDs {
		if trimmed := strings.TrimSpace(id); trimmed != "" {
			cardIDs = append(cardIDs, trimmed)
		}
	}
	if len(cardIDs) == 0 && strings.TrimSpace(in.TermName) != "" {
		existingCards, listErr := s.repo.ListByClass(ctx, user.SchoolID, classID, in.TermName)
		if listErr != nil {
			return nil, apierror.Internal("Failed to load report cards for publishing")
		}
		for _, c := range existingCards {
			if c.Status != "published" {
				cardIDs = append(cardIDs, c.ID)
			}
		}
	}
	if len(cardIDs) == 0 {
		return nil, apierror.BadRequest("NO_CARDS_TO_PUBLISH", "No draft or recalled report cards selected to publish")
	}

	published, err := s.repo.PublishBatch(ctx, user.SchoolID, classID, cardIDs, user.ID)
	if err != nil {
		return nil, apierror.Internal("Failed to publish term report cards")
	}

	if s.auditSvc != nil && len(published) > 0 {
		_ = s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     user.SchoolID,
			ActorID:      user.ID,
			ActorRole:    user.Role,
			Action:       "term_report_card.publish_batch",
			ResourceType: "class",
			ResourceID:   classID,
			AfterSnapshot: map[string]any{
				"publishedCount": len(published),
				"cardIds":        cardIDs,
			},
		})
	}

	if len(published) > 0 && s.repo.Pool() != nil {
		s.dispatchPublishedNotifications(ctx, user.SchoolID, published)
	}

	allCards, _ := s.repo.ListByClass(ctx, user.SchoolID, classID, in.TermName)
	return map[string]any{
		"publishedCount": len(published),
		"publishedCards": published,
		"reportCards":    allCards,
		"summary":        ComputeTermReportCardProgress(allCards),
	}, nil
}

func (s *TermReportCardService) dispatchPublishedNotifications(
	ctx context.Context,
	schoolID string,
	published []repository.TermReportCardRecord,
) {
	studentIDs := make([]string, 0, len(published))
	for _, c := range published {
		studentIDs = append(studentIDs, c.StudentUserID)
	}
	parentsByStudent, err := s.repo.ListParentIDsByStudentIDs(ctx, schoolID, studentIDs)
	if err != nil {
		slog.WarnContext(ctx, "term_report_card_load_parents_failed", slog.String("error", err.Error()))
		return
	}

	notifs := make([]repository.NotificationInput, 0, len(published)*2)
	for _, c := range published {
		cardIDCopy := c.ID
		stuIDCopy := c.StudentUserID
		notifs = append(notifs, repository.NotificationInput{
			SchoolID:       schoolID,
			UserID:         c.StudentUserID,
			Role:           "student",
			Category:       "grade",
			Severity:       "info",
			Title:          fmt.Sprintf("新学期评语报告单已签发：%s", c.TermName),
			TitleEn:        fmt.Sprintf("Term Report Card Published: %s", c.TermName),
			Body:           fmt.Sprintf("%s 的《%s》学期成绩评语报告单已签发，可随时查看与打印归档。", c.ClassName, c.TermName),
			BodyEn:         fmt.Sprintf("Your %s term report card for %s is ready to view and print.", c.TermName, c.ClassNameEn),
			TargetView:     "overview",
			TargetEntityID: &cardIDCopy,
		})
		for _, parentID := range parentsByStudent[c.StudentUserID] {
			notifs = append(notifs, repository.NotificationInput{
				SchoolID:       schoolID,
				UserID:         parentID,
				Role:           "parent",
				Category:       "grade",
				Severity:       "info",
				Title:          fmt.Sprintf("孩子成长归档：%s 学期评语报告单已送达", c.TermName),
				TitleEn:        fmt.Sprintf("Term Report Card Ready: %s", c.TermName),
				Body:           fmt.Sprintf("老师已为 %s 签发 %s《%s》学期评语报告单，点击查看成长亮点、教师寄语并确认已阅。", c.StudentName, c.ClassName, c.TermName),
				BodyEn:         fmt.Sprintf("The %s report card for %s (%s) has been published. Review teacher notes and acknowledge receipt.", c.TermName, c.StudentNameEn, c.ClassNameEn),
				TargetView:     "weekly-report",
				TargetEntityID: &cardIDCopy,
				ChildStudentID: &stuIDCopy,
			})
		}
	}
	repository.DispatchNotifications(ctx, s.repo.Pool(), notifs)
}

// RecallReportCard recalls a published report card so the teacher can revise and re-publish.
func (s *TermReportCardService) RecallReportCard(
	ctx context.Context,
	user *auth.AuthUser,
	classID, cardID string,
) (*repository.TermReportCardRecord, error) {
	if user == nil || (user.Role != "teacher" && user.Role != "admin") {
		return nil, apierror.Forbidden("FORBIDDEN", "Only teachers and admins can recall term report cards")
	}
	owns, err := s.classRepo.IsTeacherOfClass(ctx, user, classID)
	if err != nil || !owns {
		s.recordForbiddenAudit(ctx, user, "term_report_card.recall_denied", "term_report_card", cardID)
		return nil, apierror.Forbidden("FORBIDDEN", "You do not manage this class")
	}
	recalled, err := s.repo.RecallCard(ctx, user.SchoolID, classID, cardID, user.ID)
	if err != nil {
		return nil, apierror.Internal("Failed to recall term report card")
	}
	if recalled == nil {
		return nil, apierror.NotFound("REPORT_CARD_NOT_FOUND", "Published report card not found")
	}
	if s.auditSvc != nil {
		_ = s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     user.SchoolID,
			ActorID:      user.ID,
			ActorRole:    user.Role,
			Action:       "term_report_card.recall",
			ResourceType: "term_report_card",
			ResourceID:   cardID,
			AfterSnapshot: map[string]any{
				"status": "recalled",
			},
		})
	}
	return recalled, nil
}

// ListParentChildReportCards returns ONLY published term report cards for a parent's linked child.
func (s *TermReportCardService) ListParentChildReportCards(
	ctx context.Context,
	parent *auth.AuthUser,
	studentID string,
) ([]repository.TermReportCardRecord, error) {
	if parent == nil || parent.Role != "parent" {
		return nil, apierror.Forbidden("FORBIDDEN", "Only parents can access child report cards")
	}
	linked, err := s.repo.IsParentLinkedToStudentInSchool(ctx, parent.SchoolID, parent.ID, studentID)
	if err != nil || !linked {
		s.recordForbiddenAudit(ctx, parent, "term_report_card.parent_idor_denied", "student", studentID)
		return nil, apierror.Forbidden("FORBIDDEN", "You are not linked to this student")
	}
	cards, err := s.repo.ListPublishedForStudent(ctx, parent.SchoolID, studentID)
	if err != nil {
		return nil, apierror.Internal("Failed to load child term report cards")
	}
	return cards, nil
}

// AcknowledgeParentReportCard marks a published report card as acknowledged by a linked parent.
func (s *TermReportCardService) AcknowledgeParentReportCard(
	ctx context.Context,
	parent *auth.AuthUser,
	studentID, cardID string,
) (*repository.TermReportCardRecord, error) {
	if parent == nil || parent.Role != "parent" {
		return nil, apierror.Forbidden("FORBIDDEN", "Only parents can acknowledge child report cards")
	}
	store := s.getCommentAckStore()
	linked, err := store.IsParentLinkedToStudentInSchool(ctx, parent.SchoolID, parent.ID, studentID)
	if err != nil || !linked {
		s.recordForbiddenAudit(ctx, parent, "term_report_card.parent_ack_idor_denied", "term_report_card", cardID)
		return nil, apierror.Forbidden("FORBIDDEN", "You are not linked to this student")
	}
	updated, err := store.AcknowledgeByParent(ctx, parent.SchoolID, studentID, cardID, parent.ID)
	if err != nil {
		return nil, apierror.Internal("Failed to acknowledge term report card")
	}
	if updated == nil {
		return nil, apierror.NotFound("REPORT_CARD_NOT_FOUND", "Published report card not found")
	}
	if s.auditSvc != nil {
		_ = s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     parent.SchoolID,
			ActorID:      parent.ID,
			ActorRole:    parent.Role,
			Action:       "term_report_card.parent_acknowledge",
			ResourceType: "term_report_card",
			ResourceID:   cardID,
			AfterSnapshot: map[string]any{
				"studentId":            studentID,
				"status":               updated.Status,
				"acknowledged":         true,
				"parentAcknowledgedAt": updated.ParentAcknowledgedAt,
			},
		})
	}
	return updated, nil
}

// ListStudentOwnReportCards returns ONLY published term report cards belonging to the authenticated student.
func (s *TermReportCardService) ListStudentOwnReportCards(
	ctx context.Context,
	student *auth.AuthUser,
) ([]repository.TermReportCardRecord, error) {
	if student == nil || student.Role != "student" {
		return nil, apierror.Forbidden("FORBIDDEN", "Only students can view their own report cards")
	}
	cards, err := s.repo.ListPublishedForStudent(ctx, student.SchoolID, student.ID)
	if err != nil {
		return nil, apierror.Internal("Failed to load student term report cards")
	}
	return cards, nil
}

func (s *TermReportCardService) recordForbiddenAudit(
	ctx context.Context,
	user *auth.AuthUser,
	action, resourceType, resourceID string,
) {
	if s.auditSvc == nil || user == nil {
		return
	}
	_ = s.auditSvc.Record(ctx, AuditRecordInput{
		SchoolID:     user.SchoolID,
		ActorID:      user.ID,
		ActorRole:    user.Role,
		Action:       action,
		ResourceType: resourceType,
		ResourceID:   resourceID,
		AfterSnapshot: map[string]any{
			"denied": true,
		},
	})
}
