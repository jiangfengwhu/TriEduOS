package service

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

// BehaviorService manages classroom behavior point rules, awarding, summaries, and parent notifications.
type BehaviorService struct {
	behaviorRepo *repository.BehaviorRepository
	classRepo    *repository.ClassRepository
	attRepo      *repository.AttendanceRepository
	authRepo     *repository.AuthRepository
	now          func() time.Time
}

func NewBehaviorService(
	behaviorRepo *repository.BehaviorRepository,
	classRepo *repository.ClassRepository,
	attRepo *repository.AttendanceRepository,
	authRepo *repository.AuthRepository,
) *BehaviorService {
	return &BehaviorService{
		behaviorRepo: behaviorRepo,
		classRepo:    classRepo,
		attRepo:      attRepo,
		authRepo:     authRepo,
		now:          func() time.Time { return time.Now().UTC() },
	}
}

type CreateBehaviorRuleInput struct {
	LabelZh      string `json:"labelZh"`
	LabelEn      string `json:"labelEn"`
	Category     string `json:"category"` // positive | needs_work
	DefaultDelta int    `json:"defaultDelta"`
	Icon         string `json:"icon"`
	Scope        string `json:"scope"` // class | school
}

type AwardBehaviorInput struct {
	StudentUserIDs  []string `json:"studentUserIds"`
	RuleID          string   `json:"ruleId"`
	LabelZh         string   `json:"labelZh"`
	LabelEn         string   `json:"labelEn"`
	Category        string   `json:"category"`
	Delta           int      `json:"delta"`
	Comment         string   `json:"comment"`
	TimetableSlotID string   `json:"timetableSlotId"`
	NotifyParents   *bool    `json:"notifyParents"`
}

type ClassBehaviorSummaryResponse struct {
	ClassID    string                            `json:"classId"`
	Rules      []repository.BehaviorRule         `json:"rules"`
	Students   []repository.StudentBehaviorTotal `json:"students"`
	RecentLogs []repository.BehaviorLog          `json:"recentLogs"`
}

type ParentChildBehaviorResponse struct {
	StudentID      string                   `json:"studentId"`
	TotalPoints    int                      `json:"totalPoints"`
	PositiveCount  int                      `json:"positiveCount"`
	NeedsWorkCount int                      `json:"needsWorkCount"`
	Logs           []repository.BehaviorLog `json:"logs"`
}

func (s *BehaviorService) ensureTeacherOwnsClass(ctx context.Context, user *auth.AuthUser, classID string) error {
	owns, err := s.classRepo.IsTeacherOfClass(ctx, user, classID)
	if err != nil {
		return err
	}
	if !owns {
		return apierror.Forbidden("FORBIDDEN", "You do not manage this class")
	}
	return nil
}

func (s *BehaviorService) ListRules(ctx context.Context, user *auth.AuthUser, classID string) ([]repository.BehaviorRule, error) {
	if err := s.ensureTeacherOwnsClass(ctx, user, classID); err != nil {
		return nil, err
	}
	_ = s.behaviorRepo.EnsureDefaultRules(ctx, user.SchoolID)
	return s.behaviorRepo.ListRules(ctx, user.SchoolID, classID)
}

func (s *BehaviorService) CreateRule(ctx context.Context, user *auth.AuthUser, classID string, input CreateBehaviorRuleInput) (*repository.BehaviorRule, error) {
	if err := s.ensureTeacherOwnsClass(ctx, user, classID); err != nil {
		return nil, err
	}
	labelZh := strings.TrimSpace(input.LabelZh)
	if labelZh == "" || len([]rune(labelZh)) > 60 {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "labelZh is required and must be at most 60 characters")
	}
	labelEn := strings.TrimSpace(input.LabelEn)
	if labelEn == "" {
		labelEn = labelZh
	}
	category := strings.TrimSpace(input.Category)
	if category != "positive" && category != "needs_work" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "category must be 'positive' or 'needs_work'")
	}
	delta := input.DefaultDelta
	if delta == 0 || delta < -20 || delta > 20 {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "defaultDelta must be a non-zero integer between -20 and 20")
	}
	if category == "positive" && delta < 0 {
		delta = -delta
	}
	if category == "needs_work" && delta > 0 {
		delta = -delta
	}
	icon := strings.TrimSpace(input.Icon)
	if icon == "" {
		if category == "positive" {
			icon = "sparkles"
		} else {
			icon = "alert"
		}
	}

	var classIDPtr *string
	if strings.TrimSpace(input.Scope) != "school" {
		cid := classID
		classIDPtr = &cid
	}
	createdBy := user.ID
	return s.behaviorRepo.CreateRule(ctx, repository.BehaviorRuleInsert{
		ID:           auth.NewID("cbr", 10),
		SchoolID:     user.SchoolID,
		ClassID:      classIDPtr,
		LabelZh:      labelZh,
		LabelEn:      labelEn,
		Category:     category,
		DefaultDelta: delta,
		Icon:         icon,
		CreatedBy:    &createdBy,
	}, s.now())
}

func (s *BehaviorService) DeleteRule(ctx context.Context, user *auth.AuthUser, classID, ruleID string) error {
	if err := s.ensureTeacherOwnsClass(ctx, user, classID); err != nil {
		return err
	}
	existing, err := s.behaviorRepo.FindRuleByID(ctx, ruleID)
	if err != nil {
		return err
	}
	if existing == nil || existing.SchoolID != user.SchoolID {
		return apierror.NotFound("NOT_FOUND", "Behavior rule not found")
	}
	if existing.ClassID != nil && *existing.ClassID != classID {
		return apierror.Forbidden("FORBIDDEN", "Rule does not belong to this class")
	}
	return s.behaviorRepo.DeleteRule(ctx, ruleID)
}

func (s *BehaviorService) GetClassSummary(ctx context.Context, user *auth.AuthUser, classID string, limit int) (*ClassBehaviorSummaryResponse, error) {
	if err := s.ensureTeacherOwnsClass(ctx, user, classID); err != nil {
		return nil, err
	}
	_ = s.behaviorRepo.EnsureDefaultRules(ctx, user.SchoolID)

	rules, err := s.behaviorRepo.ListRules(ctx, user.SchoolID, classID)
	if err != nil {
		return nil, err
	}
	students, err := s.behaviorRepo.ListClassStudentTotals(ctx, classID)
	if err != nil {
		return nil, err
	}
	logs, err := s.behaviorRepo.ListClassBehaviorLogs(ctx, classID, limit)
	if err != nil {
		return nil, err
	}

	return &ClassBehaviorSummaryResponse{
		ClassID:    classID,
		Rules:      rules,
		Students:   students,
		RecentLogs: logs,
	}, nil
}

func (s *BehaviorService) AwardBehavior(
	ctx context.Context,
	user *auth.AuthUser,
	classID string,
	input AwardBehaviorInput,
) ([]repository.BehaviorLog, error) {
	if err := s.ensureTeacherOwnsClass(ctx, user, classID); err != nil {
		return nil, err
	}
	uniqueStudentIDs := uniqueNonEmptyStrings(input.StudentUserIDs)
	if len(uniqueStudentIDs) == 0 {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "studentUserIds must be a non-empty array")
	}

	enrolled, err := s.classRepo.ListClassStudents(ctx, classID)
	if err != nil {
		return nil, err
	}
	enrolledByID := make(map[string]repository.ClassStudentSummary, len(enrolled))
	for _, st := range enrolled {
		enrolledByID[st.StudentID] = st
	}
	for _, sid := range uniqueStudentIDs {
		if _, ok := enrolledByID[sid]; !ok {
			return nil, apierror.BadRequest("STUDENT_NOT_IN_CLASS", fmt.Sprintf("Student %q is not enrolled in this class", sid))
		}
	}

	var ruleIDPtr *string
	labelZh := strings.TrimSpace(input.LabelZh)
	labelEn := strings.TrimSpace(input.LabelEn)
	category := strings.TrimSpace(input.Category)
	delta := input.Delta

	if trimmedRuleID := strings.TrimSpace(input.RuleID); trimmedRuleID != "" {
		rule, err := s.behaviorRepo.FindRuleByID(ctx, trimmedRuleID)
		if err != nil {
			return nil, err
		}
		if rule == nil || rule.SchoolID != user.SchoolID {
			return nil, apierror.NotFound("NOT_FOUND", "Behavior rule not found")
		}
		ruleIDPtr = &trimmedRuleID
		if labelZh == "" {
			labelZh = rule.LabelZh
		}
		if labelEn == "" {
			labelEn = rule.LabelEn
		}
		if category == "" {
			category = rule.Category
		}
		if delta == 0 {
			delta = rule.DefaultDelta
		}
	}

	if labelZh == "" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "ruleId or labelZh is required")
	}
	if labelEn == "" {
		labelEn = labelZh
	}
	if category != "positive" && category != "needs_work" {
		if delta >= 0 {
			category = "positive"
		} else {
			category = "needs_work"
		}
	}
	if delta == 0 || delta < -20 || delta > 20 {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "delta must be a non-zero integer between -20 and 20")
	}

	comment := strings.TrimSpace(input.Comment)
	if len([]rune(comment)) > 300 {
		comment = string([]rune(comment)[:300])
	}
	slotID := strings.TrimSpace(input.TimetableSlotID)

	inserts := make([]repository.BehaviorLogInsert, 0, len(uniqueStudentIDs))
	for _, sid := range uniqueStudentIDs {
		inserts = append(inserts, repository.BehaviorLogInsert{
			ID:              auth.NewID("cbl", 12),
			SchoolID:        user.SchoolID,
			ClassID:         classID,
			StudentUserID:   sid,
			TeacherUserID:   user.ID,
			TimetableSlotID: slotID,
			RuleID:          ruleIDPtr,
			LabelZh:         labelZh,
			LabelEn:         labelEn,
			Category:        category,
			Delta:           delta,
			Comment:         comment,
		})
	}

	logs, err := s.behaviorRepo.BulkInsertLogs(ctx, inserts, s.now())
	if err != nil {
		return nil, err
	}

	// Dispatch bilingual parent notifications (non-blocking, defaults to enabled)
	shouldNotify := true
	if input.NotifyParents != nil {
		shouldNotify = *input.NotifyParents
	}
	if shouldNotify && s.attRepo != nil {
		parentsByStudent, pErr := s.attRepo.ListLinkedParentIDsByStudents(ctx, uniqueStudentIDs)
		if pErr == nil && len(parentsByStudent) > 0 {
			notifs := make([]repository.NotificationInput, 0, len(uniqueStudentIDs))
			deltaText := fmt.Sprintf("+%d", delta)
			if delta < 0 {
				deltaText = fmt.Sprintf("%d", delta)
			}
			cid := classID
			for _, sid := range uniqueStudentIDs {
				parentIDs := parentsByStudent[sid]
				if len(parentIDs) == 0 {
					continue
				}
				stu := enrolledByID[sid]
				stuNameEn := stu.DisplayNameEn
				if strings.TrimSpace(stuNameEn) == "" {
					stuNameEn = stu.DisplayName
				}
				titleZh := fmt.Sprintf("课堂正向激励：%s（%s %s）", stu.DisplayName, labelZh, deltaText)
				titleEn := fmt.Sprintf("Classroom Praise: %s (%s %s)", stuNameEn, labelEn, deltaText)
				bodyZh := fmt.Sprintf("老师在课堂中给予 %s「%s」评价（%s 分）。", stu.DisplayName, labelZh, deltaText)
				bodyEn := fmt.Sprintf("Teacher recognized %s for %s (%s pts) in class.", stuNameEn, labelEn, deltaText)
				if category == "needs_work" {
					titleZh = fmt.Sprintf("课堂成长提醒：%s（%s）", stu.DisplayName, labelZh)
					titleEn = fmt.Sprintf("Classroom Growth Note: %s (%s)", stuNameEn, labelEn)
					bodyZh = fmt.Sprintf("老师在课堂中记录了 %s 的成长提示「%s」，欢迎家校共同鼓励。", stu.DisplayName, labelZh)
					bodyEn = fmt.Sprintf("Teacher noted a classroom reminder for %s: %s.", stuNameEn, labelEn)
				}
				if comment != "" {
					bodyZh += " 备注：" + comment
					bodyEn += " Note: " + comment
				}
				childID := sid
				for _, pid := range parentIDs {
					notifs = append(notifs, repository.NotificationInput{
						SchoolID:       user.SchoolID,
						UserID:         pid,
						Role:           "parent",
						Category:       "attendance",
						Severity:       "info",
						Title:          titleZh,
						TitleEn:        titleEn,
						Body:           bodyZh,
						BodyEn:         bodyEn,
						TargetView:     "overview",
						TargetEntityID: &cid,
						ChildStudentID: &childID,
					})
				}
			}
			repository.DispatchNotifications(ctx, s.behaviorRepo.Pool(), notifs)
		}
	}

	return logs, nil
}

// ListParentChildBehavior returns ONLY the bound child's own behavior logs and personal totals
// (never exposing class rankings or other students' records).
func (s *BehaviorService) ListParentChildBehavior(ctx context.Context, parent *auth.AuthUser, studentID string, limit int) (*ParentChildBehaviorResponse, error) {
	linked, err := s.authRepo.IsParentLinkedToStudent(ctx, parent.ID, studentID)
	if err != nil {
		return nil, err
	}
	if !linked {
		return nil, apierror.Forbidden("FORBIDDEN", "You are not linked to this student")
	}

	logs, err := s.behaviorRepo.ListStudentBehaviorLogs(ctx, studentID, limit)
	if err != nil {
		return nil, err
	}

	totalPoints := 0
	posCount := 0
	negCount := 0
	for _, l := range logs {
		totalPoints += l.Delta
		if l.Category == "positive" {
			posCount++
		} else {
			negCount++
		}
	}

	return &ParentChildBehaviorResponse{
		StudentID:      studentID,
		TotalPoints:    totalPoints,
		PositiveCount:  posCount,
		NeedsWorkCount: negCount,
		Logs:           logs,
	}, nil
}
