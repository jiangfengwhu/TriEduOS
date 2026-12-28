package service

import (
	"context"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/textutil"
)

// ParentEncouragementNotifCooldown throttles repeated notifications when the same parent
// edits or adds multiple reactions on the same target within a short window.
const ParentEncouragementNotifCooldown = 10 * time.Minute

// BehaviorService manages classroom behavior point rules, awarding, summaries, and parent notifications.
type BehaviorService struct {
	behaviorRepo               *repository.BehaviorRepository
	classRepo                  *repository.ClassRepository
	attRepo                    *repository.AttendanceRepository
	authRepo                   *repository.AuthRepository
	now                        func() time.Time
	notifMu                    sync.Mutex
	encouragementNotifLastSent map[string]time.Time
	encouragementNotifCooldown time.Duration
	dispatchNotifs             func(ctx context.Context, items []repository.NotificationInput)
}

func NewBehaviorService(
	behaviorRepo *repository.BehaviorRepository,
	classRepo *repository.ClassRepository,
	attRepo *repository.AttendanceRepository,
	authRepo *repository.AuthRepository,
) *BehaviorService {
	return &BehaviorService{
		behaviorRepo:               behaviorRepo,
		classRepo:                  classRepo,
		attRepo:                    attRepo,
		authRepo:                   authRepo,
		now:                        func() time.Time { return time.Now().UTC() },
		encouragementNotifLastSent: make(map[string]time.Time),
		encouragementNotifCooldown: ParentEncouragementNotifCooldown,
	}
}

func (s *BehaviorService) currentTime() time.Time {
	if s != nil && s.now != nil {
		return s.now().UTC()
	}
	return time.Now().UTC()
}

func (s *BehaviorService) sendNotifications(ctx context.Context, items []repository.NotificationInput) {
	if len(items) == 0 {
		return
	}
	if s.dispatchNotifs != nil {
		s.dispatchNotifs(ctx, items)
		return
	}
	if s.behaviorRepo != nil {
		repository.DispatchNotifications(ctx, s.behaviorRepo.Pool(), items)
	}
}

// shouldDispatchEncouragementNotification enforces per-(parent, student, targetType, targetID)
// anti-spam throttling so idempotent edits or rapid multi-sticker taps do not flood the student.
func (s *BehaviorService) shouldDispatchEncouragementNotification(
	parentID, studentID, targetType, targetID string,
	now time.Time,
) bool {
	cooldown := s.encouragementNotifCooldown
	if cooldown <= 0 {
		cooldown = ParentEncouragementNotifCooldown
	}
	key := parentID + "|" + studentID + "|" + targetType + "|" + targetID
	s.notifMu.Lock()
	defer s.notifMu.Unlock()
	if s.encouragementNotifLastSent == nil {
		s.encouragementNotifLastSent = make(map[string]time.Time)
	}
	if last, ok := s.encouragementNotifLastSent[key]; ok && now.Sub(last) < cooldown {
		return false
	}
	// Opportunistically prune stale entries to keep memory bounded.
	if len(s.encouragementNotifLastSent) > 2048 {
		for k, ts := range s.encouragementNotifLastSent {
			if now.Sub(ts) >= cooldown {
				delete(s.encouragementNotifLastSent, k)
			}
		}
	}
	s.encouragementNotifLastSent[key] = now
	return true
}

// BuildParentEncouragementNotification constructs the bilingual student in-app notification
// when a linked parent sends an encouragement sticker/note.
func BuildParentEncouragementNotification(
	parent *auth.AuthUser,
	studentID, targetType, targetID, reactionType, note string,
) repository.NotificationInput {
	parentNameZh := ""
	parentNameEn := ""
	schoolID := ""
	if parent != nil {
		parentNameZh = strings.TrimSpace(parent.DisplayName)
		parentNameEn = strings.TrimSpace(parent.DisplayNameEn)
		schoolID = parent.SchoolID
	}
	if parentNameZh == "" {
		parentNameZh = "家长"
	}
	if parentNameEn == "" {
		if parentNameZh != "家长" {
			parentNameEn = parentNameZh
		} else {
			parentNameEn = "Parent"
		}
	}

	stickerZh, stickerEn := "小红花", "Flower"
	switch reactionType {
	case "heart":
		stickerZh, stickerEn = "爱心", "Heart"
	case "clap":
		stickerZh, stickerEn = "鼓掌", "Applause"
	}

	targetZh, targetEn := "课堂闪光点", "classroom highlight"
	if targetType == "assignment" {
		targetZh, targetEn = "作业表现", "assignment work"
	}

	titleZh := fmt.Sprintf("收到来自 %s 的鼓励贴纸（%s）", parentNameZh, stickerZh)
	titleEn := fmt.Sprintf("New Encouragement from %s (%s)", parentNameEn, stickerEn)
	bodyZh := fmt.Sprintf("%s 为你的%s送上了「%s」鼓励！", parentNameZh, targetZh, stickerZh)
	bodyEn := fmt.Sprintf("%s sent you a %s sticker for your %s!", parentNameEn, stickerEn, targetEn)

	trimmedNote := strings.TrimSpace(note)
	if trimmedNote != "" {
		runes := []rune(trimmedNote)
		snippet := trimmedNote
		if len(runes) > 40 {
			snippet = string(runes[:40]) + "…"
		}
		bodyZh += fmt.Sprintf(" 寄语：「%s」", snippet)
		bodyEn += fmt.Sprintf(` Note: "%s"`, snippet)
	}

	tid := strings.TrimSpace(targetID)
	var targetEntityPtr *string
	if tid != "" {
		targetEntityPtr = &tid
	}

	return repository.NotificationInput{
		SchoolID:       schoolID,
		UserID:         studentID,
		Role:           "student",
		Category:       "message",
		Severity:       "info",
		Title:          titleZh,
		TitleEn:        titleEn,
		Body:           bodyZh,
		BodyEn:         bodyEn,
		TargetView:     "overview",
		TargetEntityID: targetEntityPtr,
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
	ClassID            string                                     `json:"classId"`
	Rules              []repository.BehaviorRule                  `json:"rules"`
	Students           []repository.StudentBehaviorTotal          `json:"students"`
	RecentLogs         []repository.BehaviorLog                   `json:"recentLogs"`
	HomeSchoolLoopback *repository.ClassHomeSchoolLoopbackSummary `json:"homeSchoolLoopback,omitempty"`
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

func (s *BehaviorService) ensureTeacherCanRecordBehavior(ctx context.Context, user *auth.AuthUser, classID string) error {
	role, err := s.classRepo.GetUserClassRole(ctx, user, classID)
	if err != nil {
		return err
	}
	if !repository.CanClassRolePerform(role, repository.ClassActionBehavior) {
		return apierror.Forbidden("FORBIDDEN", "You do not manage this class")
	}
	return nil
}

func (s *BehaviorService) ListRules(ctx context.Context, user *auth.AuthUser, classID string) ([]repository.BehaviorRule, error) {
	if err := s.ensureTeacherCanRecordBehavior(ctx, user, classID); err != nil {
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
	if err := s.ensureTeacherCanRecordBehavior(ctx, user, classID); err != nil {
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

	var loopback *repository.ClassHomeSchoolLoopbackSummary
	if lb, lbErr := s.behaviorRepo.GetClassHomeSchoolLoopbackSummary(
		ctx,
		user.SchoolID,
		classID,
		s.currentTime().AddDate(0, 0, -7),
	); lbErr == nil {
		loopback = lb
	} else {
		slog.Default().LogAttrs(ctx, slog.LevelWarn, "class_behavior_home_school_loopback_failed",
			slog.String("class_id", classID),
			slog.String("error", lbErr.Error()),
		)
	}

	return &ClassBehaviorSummaryResponse{
		ClassID:            classID,
		Rules:              rules,
		Students:           students,
		RecentLogs:         logs,
		HomeSchoolLoopback: loopback,
	}, nil
}

func (s *BehaviorService) AwardBehavior(
	ctx context.Context,
	user *auth.AuthUser,
	classID string,
	input AwardBehaviorInput,
) ([]repository.BehaviorLog, error) {
	if err := s.ensureTeacherCanRecordBehavior(ctx, user, classID); err != nil {
		return nil, err
	}
	uniqueStudentIDs := textutil.DedupeTrimmedStrings(input.StudentUserIDs)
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
	logIDByStudent := make(map[string]string, len(uniqueStudentIDs))
	for _, sid := range uniqueStudentIDs {
		logID := auth.NewID("cbl", 12)
		logIDByStudent[sid] = logID
		inserts = append(inserts, repository.BehaviorLogInsert{
			ID:              logID,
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
				targetLogID := logIDByStudent[sid]
				if targetLogID == "" {
					targetLogID = cid
				}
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
						TargetEntityID: &targetLogID,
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

// ============================================================================
// Parent Encouragement Write/Delete & Student Read-Only Journal
// ============================================================================

const MaxParentEncouragementNoteRunes = 80

type CreateParentEncouragementInput struct {
	TargetType   string `json:"targetType"` // behavior_log | assignment
	TargetID     string `json:"targetId"`
	ReactionType string `json:"reactionType"` // flower | heart | clap
	Note         string `json:"note"`
}

type ParentEncouragementMutationResponse struct {
	Encouragement *repository.ParentEncouragement       `json:"encouragement,omitempty"`
	Deleted       bool                                  `json:"deleted,omitempty"`
	Summary       repository.ParentEncouragementSummary `json:"summary"`
}

type StudentClassroomHighlightItem struct {
	ID            string                                `json:"id"`
	ClassID       string                                `json:"classId"`
	ClassName     string                                `json:"className"`
	ClassNameEn   string                                `json:"classNameEn"`
	TeacherName   string                                `json:"teacherName"`
	TeacherNameEn string                                `json:"teacherNameEn"`
	LabelZh       string                                `json:"labelZh"`
	LabelEn       string                                `json:"labelEn"`
	Delta         int                                   `json:"delta"`
	Comment       string                                `json:"comment"`
	CreatedAt     string                                `json:"createdAt"`
	Encouragement repository.ParentEncouragementSummary `json:"encouragement"`
}

type StudentEncouragementsResponse struct {
	StudentID             string                           `json:"studentId"`
	WeeklyPraiseCount     int                              `json:"weeklyPraiseCount"`
	TotalPraiseCount      int                              `json:"totalPraiseCount"`
	TotalFlowerCount      int                              `json:"totalFlowerCount"`
	TotalEncouragementCnt int                              `json:"totalEncouragementCount"`
	Highlights            []StudentClassroomHighlightItem  `json:"highlights"`
	RecentEncouragements  []repository.ParentEncouragement `json:"recentEncouragements"`
}

// ValidateParentEncouragementInput validates targetType, targetId, reactionType, and <=80-rune note.
func ValidateParentEncouragementInput(input CreateParentEncouragementInput) (targetType, targetID, reactionType, note string, err error) {
	targetType = strings.TrimSpace(input.TargetType)
	if targetType != "behavior_log" && targetType != "assignment" {
		return "", "", "", "", apierror.BadRequest("VALIDATION_ERROR", "targetType must be 'behavior_log' or 'assignment'")
	}
	targetID = strings.TrimSpace(input.TargetID)
	if targetID == "" {
		return "", "", "", "", apierror.BadRequest("VALIDATION_ERROR", "targetId is required")
	}
	reactionType = strings.TrimSpace(input.ReactionType)
	if reactionType != "flower" && reactionType != "heart" && reactionType != "clap" {
		return "", "", "", "", apierror.BadRequest("VALIDATION_ERROR", "reactionType must be 'flower', 'heart', or 'clap'")
	}
	note = strings.TrimSpace(input.Note)
	if len([]rune(note)) > MaxParentEncouragementNoteRunes {
		return "", "", "", "", apierror.BadRequest("VALIDATION_ERROR", fmt.Sprintf("note must be at most %d characters", MaxParentEncouragementNoteRunes))
	}
	return targetType, targetID, reactionType, note, nil
}

// CreateOrUpdateParentEncouragement creates or idempotently updates a parent's encouragement for a linked child.
func (s *BehaviorService) CreateOrUpdateParentEncouragement(
	ctx context.Context,
	parent *auth.AuthUser,
	studentID string,
	input CreateParentEncouragementInput,
) (*ParentEncouragementMutationResponse, error) {
	linked, err := s.authRepo.IsParentLinkedToStudent(ctx, parent.ID, studentID)
	if err != nil {
		return nil, err
	}
	if !linked {
		return nil, apierror.Forbidden("FORBIDDEN", "You are not linked to this student")
	}

	targetType, targetID, reactionType, note, err := ValidateParentEncouragementInput(input)
	if err != nil {
		return nil, err
	}

	var targetValid bool
	if targetType == "behavior_log" {
		targetValid, err = s.behaviorRepo.VerifyBehaviorLogTarget(ctx, targetID, studentID)
	} else {
		targetValid, err = s.behaviorRepo.VerifyAssignmentTarget(ctx, targetID, studentID)
	}
	if err != nil {
		return nil, err
	}
	if !targetValid {
		return nil, apierror.NotFound("NOT_FOUND", "Target record not found for this student")
	}

	now := s.currentTime()
	enc, err := s.behaviorRepo.UpsertParentEncouragement(ctx, repository.ParentEncouragementUpsert{
		ID:            auth.NewID("enc", 12),
		SchoolID:      parent.SchoolID,
		StudentUserID: studentID,
		ParentUserID:  parent.ID,
		TargetType:    targetType,
		TargetID:      targetID,
		ReactionType:  reactionType,
		Note:          note,
	}, now)
	if err != nil {
		return nil, err
	}

	// Non-blocking, anti-spam throttled in-app notification to the bound student.
	if s.shouldDispatchEncouragementNotification(parent.ID, studentID, targetType, targetID, now) {
		notif := BuildParentEncouragementNotification(parent, studentID, targetType, targetID, reactionType, note)
		s.sendNotifications(ctx, []repository.NotificationInput{notif})
	}

	allForTarget, err := s.behaviorRepo.ListEncouragementsForTarget(ctx, studentID, targetType, targetID)
	if err != nil {
		return nil, err
	}

	return &ParentEncouragementMutationResponse{
		Encouragement: enc,
		Summary:       repository.BuildEncouragementSummary(allForTarget, parent.ID),
	}, nil
}

// DeleteParentEncouragement revokes an encouragement created by the calling linked parent.
func (s *BehaviorService) DeleteParentEncouragement(
	ctx context.Context,
	parent *auth.AuthUser,
	studentID, encouragementID string,
) (*ParentEncouragementMutationResponse, error) {
	linked, err := s.authRepo.IsParentLinkedToStudent(ctx, parent.ID, studentID)
	if err != nil {
		return nil, err
	}
	if !linked {
		return nil, apierror.Forbidden("FORBIDDEN", "You are not linked to this student")
	}

	existing, err := s.behaviorRepo.FindParentEncouragementByID(ctx, encouragementID)
	if err != nil {
		return nil, err
	}
	if existing == nil {
		return nil, apierror.NotFound("NOT_FOUND", "Encouragement not found")
	}
	if existing.ParentUserID != parent.ID || existing.StudentUserID != studentID {
		return nil, apierror.Forbidden("FORBIDDEN", "You can only undo your own encouragement")
	}

	deleted, err := s.behaviorRepo.DeleteParentEncouragement(ctx, encouragementID, parent.ID, studentID)
	if err != nil {
		return nil, err
	}

	allForTarget, err := s.behaviorRepo.ListEncouragementsForTarget(ctx, studentID, existing.TargetType, existing.TargetID)
	if err != nil {
		return nil, err
	}

	return &ParentEncouragementMutationResponse{
		Deleted: deleted,
		Summary: repository.BuildEncouragementSummary(allForTarget, parent.ID),
	}, nil
}

// ListStudentEncouragements returns ONLY the authenticated student's own positive classroom praises
// and linked parents' flowers, stickers, and notes (never exposing classmates or needs_work records).
func (s *BehaviorService) ListStudentEncouragements(
	ctx context.Context,
	student *auth.AuthUser,
	limit int,
) (*StudentEncouragementsResponse, error) {
	if limit <= 0 || limit > 50 {
		limit = 20
	}

	positiveLogs, err := s.behaviorRepo.ListPositiveStudentBehaviorLogs(ctx, student.ID, limit)
	if err != nil {
		return nil, err
	}
	encouragements, err := s.behaviorRepo.ListStudentEncouragements(ctx, student.ID, 100)
	if err != nil {
		return nil, err
	}

	byBehaviorLog := make(map[string][]repository.ParentEncouragement)
	totalFlowers := 0
	for _, enc := range encouragements {
		if enc.ReactionType == "flower" {
			totalFlowers++
		}
		if enc.TargetType == "behavior_log" {
			byBehaviorLog[enc.TargetID] = append(byBehaviorLog[enc.TargetID], enc)
		}
	}

	weekCutoff := s.now().AddDate(0, 0, -7)
	weeklyCount := 0
	highlights := make([]StudentClassroomHighlightItem, 0, len(positiveLogs))
	for _, log := range positiveLogs {
		if parsed, parseErr := time.Parse(time.RFC3339, log.CreatedAt); parseErr == nil && !parsed.Before(weekCutoff) {
			weeklyCount++
		}
		highlights = append(highlights, StudentClassroomHighlightItem{
			ID:            log.ID,
			ClassID:       log.ClassID,
			ClassName:     log.ClassName,
			ClassNameEn:   log.ClassNameEn,
			TeacherName:   log.TeacherName,
			TeacherNameEn: log.TeacherNameEn,
			LabelZh:       log.LabelZh,
			LabelEn:       log.LabelEn,
			Delta:         log.Delta,
			Comment:       log.Comment,
			CreatedAt:     log.CreatedAt,
			Encouragement: repository.BuildEncouragementSummary(byBehaviorLog[log.ID], ""),
		})
	}

	return &StudentEncouragementsResponse{
		StudentID:             student.ID,
		WeeklyPraiseCount:     weeklyCount,
		TotalPraiseCount:      len(positiveLogs),
		TotalFlowerCount:      totalFlowers,
		TotalEncouragementCnt: len(encouragements),
		Highlights:            highlights,
		RecentEncouragements:  encouragements,
	}, nil
}
