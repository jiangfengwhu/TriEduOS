package service

import (
	"cmp"
	"context"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

// AvailableTeachersQuery 定义空闲教师智能推荐接口的查询参数。
type AvailableTeachersQuery struct {
	Date       string
	StartTime  string
	EndTime    string
	Subject    string
	BaseSlotID string
	ClassID    string
}

// AvailableTeacherConflict 描述教师在目标日期与时段的具体冲突节次。
type AvailableTeacherConflict struct {
	Source    string `json:"source"` // base_slot | override
	ClassID   string `json:"classId"`
	ClassName string `json:"className"`
	Subject   string `json:"subject"`
	StartTime string `json:"startTime"`
	EndTime   string `json:"endTime"`
	Room      string `json:"room,omitempty"`
}

// AvailableTeacherItem 表示智能推荐列表中的单名教师及其忙闲与学科匹配详情。
type AvailableTeacherItem struct {
	ID                  string                     `json:"id"`
	DisplayName         string                     `json:"displayName"`
	DisplayNameEn       string                     `json:"displayNameEn"`
	Email               string                     `json:"email"`
	Role                string                     `json:"role"`
	Subjects            []string                   `json:"subjects"`
	SameSubject         bool                       `json:"sameSubject"`
	Available           bool                       `json:"available"`
	RecommendationGroup string                     `json:"recommendationGroup"` // recommended_same_subject | available_other | conflicted
	DailySlotCount      int                        `json:"dailySlotCount"`
	Conflicts           []AvailableTeacherConflict `json:"conflicts"`
}

// AvailableTeachersResponse 为 GET /api/school/timetable/available-teachers 的响应结构。
type AvailableTeachersResponse struct {
	Date      string                 `json:"date"`
	DayOfWeek string                 `json:"dayOfWeek"`
	StartTime string                 `json:"startTime"`
	EndTime   string                 `json:"endTime"`
	Subject   string                 `json:"subject"`
	Teachers  []AvailableTeacherItem `json:"teachers"`
}

// BuildEffectiveDaySchedule 合并指定日期的基础周课表与单日调代课覆盖记录，
// 自动排除被替代或停课的原始节次及当前正在被覆盖的 excludeBaseSlotID。
func BuildEffectiveDaySchedule(
	dayOfWeek string,
	baseSlots []repository.TimetableSlot,
	existingOverrides []repository.TimetableDateOverride,
	excludeBaseSlotID string,
) []TimetableSlotLike {
	overriddenBaseIDs := make(map[string]struct{}, len(existingOverrides)+1)
	if trimmed := strings.TrimSpace(excludeBaseSlotID); trimmed != "" {
		overriddenBaseIDs[trimmed] = struct{}{}
	}
	for _, ov := range existingOverrides {
		if ov.BaseSlotID != nil && strings.TrimSpace(*ov.BaseSlotID) != "" {
			overriddenBaseIDs[strings.TrimSpace(*ov.BaseSlotID)] = struct{}{}
		}
	}

	effective := make([]TimetableSlotLike, 0, len(baseSlots)+len(existingOverrides))
	for _, bs := range baseSlots {
		if _, replaced := overriddenBaseIDs[bs.ID]; replaced {
			continue
		}
		effective = append(effective, toSlotLike(bs))
	}
	for _, ov := range existingOverrides {
		if ov.OverrideType == "cancelled" {
			continue
		}
		if strings.TrimSpace(excludeBaseSlotID) != "" && ov.BaseSlotID != nil && strings.TrimSpace(*ov.BaseSlotID) == strings.TrimSpace(excludeBaseSlotID) {
			continue
		}
		effective = append(effective, TimetableSlotLike{
			ID:            ov.ID,
			ClassID:       ov.ClassID,
			ClassName:     ov.ClassName,
			TeacherUserID: ov.TeacherUserID,
			TeacherName:   ov.TeacherName,
			DayOfWeek:     dayOfWeek,
			StartTime:     ov.StartTime,
			EndTime:       ov.EndTime,
			Subject:       ov.Subject,
			Room:          ov.Room,
		})
	}
	return effective
}

func subjectMatchesAny(targetSubject string, teacherSubjects []string) bool {
	target := strings.ToLower(strings.TrimSpace(targetSubject))
	if target == "" {
		return false
	}
	for _, s := range teacherSubjects {
		norm := strings.ToLower(strings.TrimSpace(s))
		if norm == "" {
			continue
		}
		if norm == target || strings.Contains(norm, target) || strings.Contains(target, norm) {
			return true
		}
	}
	return false
}

// ComputeAvailableTeachers 纯函数计算全校教师在目标日期与时段的忙闲状态与分组推荐排序：
// 1. recommended_same_subject（空闲且同科优先，按当日已排节数升序）
// 2. available_other（其他空闲教师，按当日已排节数升序）
// 3. conflicted（冲突教师，按冲突数与已排节数升序）
func ComputeAvailableTeachers(
	teachers []repository.SchoolTeacherOption,
	teacherSubjects map[string][]string,
	effectiveDaySlots []TimetableSlotLike,
	startTime, endTime, targetSubject string,
) []AvailableTeacherItem {
	// 汇总每位教师当日有效课表节次
	slotsByTeacher := make(map[string][]TimetableSlotLike, len(teachers))
	for _, slot := range effectiveDaySlots {
		tid := strings.TrimSpace(slot.TeacherUserID)
		if tid == "" {
			continue
		}
		slotsByTeacher[tid] = append(slotsByTeacher[tid], slot)
	}

	items := make([]AvailableTeacherItem, 0, len(teachers))
	for _, t := range teachers {
		daySlots := slotsByTeacher[t.ID]
		conflicts := make([]AvailableTeacherConflict, 0)
		for _, slot := range daySlots {
			if TimesOverlap(startTime, endTime, slot.StartTime, slot.EndTime) {
				source := "base_slot"
				if strings.HasPrefix(slot.ID, "tov_") {
					source = "override"
				}
				conflicts = append(conflicts, AvailableTeacherConflict{
					Source:    source,
					ClassID:   slot.ClassID,
					ClassName: slot.ClassName,
					Subject:   slot.Subject,
					StartTime: slot.StartTime,
					EndTime:   slot.EndTime,
					Room:      slot.Room,
				})
			}
		}

		subjs := make([]string, 0)
		if rawSubjs, ok := teacherSubjects[t.ID]; ok && len(rawSubjs) > 0 {
			subjs = append(subjs, rawSubjs...)
		}
		// 兼容当日排课中出现的学科
		for _, slot := range daySlots {
			if s := strings.TrimSpace(slot.Subject); s != "" && !slices.Contains(subjs, s) {
				subjs = append(subjs, s)
			}
		}

		sameSubject := subjectMatchesAny(targetSubject, subjs)
		available := len(conflicts) == 0
		group := "conflicted"
		if available {
			if sameSubject {
				group = "recommended_same_subject"
			} else {
				group = "available_other"
			}
		}

		items = append(items, AvailableTeacherItem{
			ID:                  t.ID,
			DisplayName:         t.DisplayName,
			DisplayNameEn:       t.DisplayNameEn,
			Email:               t.Email,
			Role:                t.Role,
			Subjects:            subjs,
			SameSubject:         sameSubject,
			Available:           available,
			RecommendationGroup: group,
			DailySlotCount:      len(daySlots),
			Conflicts:           conflicts,
		})
	}

	groupRank := func(g string) int {
		switch g {
		case "recommended_same_subject":
			return 0
		case "available_other":
			return 1
		default:
			return 2
		}
	}

	slices.SortStableFunc(items, func(a, b AvailableTeacherItem) int {
		if c := cmp.Compare(groupRank(a.RecommendationGroup), groupRank(b.RecommendationGroup)); c != 0 {
			return c
		}
		if !a.Available && !b.Available {
			if c := cmp.Compare(len(a.Conflicts), len(b.Conflicts)); c != 0 {
				return c
			}
		}
		if c := cmp.Compare(a.DailySlotCount, b.DailySlotCount); c != 0 {
			return c
		}
		return cmp.Compare(a.DisplayName, b.DisplayName)
	})

	return items
}

// ListAvailableTeachers 查询目标日期与时段的全校空闲教师智能推荐列表。
func (s *TimetableService) ListAvailableTeachers(
	ctx context.Context,
	user *auth.AuthUser,
	query AvailableTeachersQuery,
) (*AvailableTeachersResponse, error) {
	if user == nil || (user.Role != "teacher" && user.Role != "admin") || strings.TrimSpace(user.SchoolID) == "" {
		return nil, apierror.Forbidden("FORBIDDEN", "Only teachers and admins can query available teachers")
	}

	dateStr := strings.TrimSpace(query.Date)
	dayOfWeek, okDate := isoDateToDayOfWeek(dateStr)
	if !okDate {
		return nil, apierror.BadRequest("INVALID_DATE", "date must be in YYYY-MM-DD format")
	}

	startTime := strings.TrimSpace(query.StartTime)
	endTime := strings.TrimSpace(query.EndTime)
	subject := strings.TrimSpace(query.Subject)
	baseSlotID := strings.TrimSpace(query.BaseSlotID)

	ovRepo := s.getOverrideRepo()
	if baseSlotID != "" {
		baseSlot, err := ovRepo.FindSlotByID(ctx, baseSlotID)
		if err != nil {
			return nil, err
		}
		if baseSlot == nil || strings.TrimSpace(baseSlot.SchoolID) == "" || baseSlot.SchoolID != user.SchoolID {
			return nil, apierror.NotFound("NOT_FOUND", "Base timetable slot not found")
		}
		if startTime == "" {
			startTime = baseSlot.StartTime
		}
		if endTime == "" {
			endTime = baseSlot.EndTime
		}
		if subject == "" {
			subject = baseSlot.Subject
		}
	}

	if startTime == "" || endTime == "" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "startTime and endTime (or baseSlotId) are required")
	}
	if startTime >= endTime {
		return nil, apierror.BadRequest("INVALID_TIME_RANGE", "endTime must be later than startTime")
	}

	teachers, err := ovRepo.ListSchoolTeachers(ctx, user.SchoolID)
	if err != nil {
		return nil, err
	}
	teacherSubjects, err := ovRepo.ListSchoolTeacherSubjects(ctx, user.SchoolID)
	if err != nil {
		return nil, err
	}
	baseSlots, err := ovRepo.ListSchoolDaySlots(ctx, user.SchoolID, dayOfWeek)
	if err != nil {
		return nil, err
	}
	existingOverrides, err := ovRepo.ListSchoolDateOverrides(ctx, user.SchoolID, dateStr)
	if err != nil {
		return nil, err
	}

	effectiveSlots := BuildEffectiveDaySchedule(dayOfWeek, baseSlots, existingOverrides, baseSlotID)
	ranked := ComputeAvailableTeachers(teachers, teacherSubjects, effectiveSlots, startTime, endTime, subject)

	return &AvailableTeachersResponse{
		Date:      dateStr,
		DayOfWeek: dayOfWeek,
		StartTime: startTime,
		EndTime:   endTime,
		Subject:   subject,
		Teachers:  ranked,
	}, nil
}

// ==================== Teaching Handover Pack ====================

type HandoverLessonPlanSummary struct {
	ID              string                   `json:"id"`
	Topic           string                   `json:"topic"`
	Subject         string                   `json:"subject"`
	DurationMinutes int                      `json:"durationMinutes"`
	Objectives      []string                 `json:"objectives"`
	KeyPoints       []string                 `json:"keyPoints"`
	DifficultPoints []string                 `json:"difficultPoints"`
	TeachingFlow    []map[string]any         `json:"teachingFlow"`
	Notes           string                   `json:"notes"`
	AttachmentKeys  []string                 `json:"attachmentKeys"`
	IsFallback      bool                     `json:"isFallback"`
	UpdatedAt       string                   `json:"updatedAt"`
}

type HandoverStudentItem struct {
	StudentID         string `json:"studentId"`
	DisplayName       string `json:"displayName"`
	DisplayNameEn     string `json:"displayNameEn"`
	StudentNo         string `json:"studentNo,omitempty"`
	LeaveStatus       string `json:"leaveStatus"` // none | approved | pending
	LeaveType         string `json:"leaveType,omitempty"`
	LeaveDurationSlot string `json:"leaveDurationSlot,omitempty"`
	LeaveReason       string `json:"leaveReason,omitempty"`
}

type HandoverRosterSummary struct {
	TotalStudents int                   `json:"totalStudents"`
	OnLeaveCount  int                   `json:"onLeaveCount"`
	Students      []HandoverStudentItem `json:"students"`
}

type HandoverMistakesSummary struct {
	WindowDays              int                          `json:"windowDays"`
	TotalUnmasteredMistakes int                          `json:"totalUnmasteredMistakes"`
	AffectedStudents        int                          `json:"affectedStudents"`
	WeakNodes               []ClassWeakKnowledgeNode     `json:"weakNodes"`
	KnowledgeGroups         []ClassMistakeKnowledgeGroup `json:"knowledgeGroups"`
	FrequentMistakes        []ClassFrequentMistakeItem   `json:"frequentMistakes"`
}

type TimetableHandoverPackResponse struct {
	Override                repository.TimetableDateOverride   `json:"override"`
	LessonPlan              *HandoverLessonPlanSummary         `json:"lessonPlan"`
	Roster                  HandoverRosterSummary              `json:"roster"`
	RecentAssignments       []repository.HandoverAssignmentRow `json:"recentAssignments"`
	MistakesSummary         HandoverMistakesSummary            `json:"mistakesSummary"`
	CanAccessClassroomToday bool                               `json:"canAccessClassroomToday"`
	IsAssignedSubstitute    bool                               `json:"isAssignedSubstitute"`
	GeneratedAt             string                             `json:"generatedAt"`
}

// GetTimetableOverrideHandoverPack 聚合代课教学交接包：
// 包含关联教案（支持自动回退同班同学科最新教案）、当日脱敏花名册（含请假状态）、
// 近期作业与未交统计，以及近 14 天班级高频错题与薄弱知识点。
func (s *TimetableService) GetTimetableOverrideHandoverPack(
	ctx context.Context,
	user *auth.AuthUser,
	overrideID string,
) (*TimetableHandoverPackResponse, error) {
	if user == nil || (user.Role != "teacher" && user.Role != "admin") || strings.TrimSpace(user.SchoolID) == "" {
		return nil, apierror.Forbidden("FORBIDDEN", "Only teachers and admins can view handover packs")
	}

	ovRepo := s.getOverrideRepo()
	clsAccess := s.getClassAccess()
	ov, err := ovRepo.FindDateOverrideByID(ctx, strings.TrimSpace(overrideID))
	if err != nil {
		return nil, err
	}
	if ov == nil {
		return nil, apierror.NotFound("NOT_FOUND", "Timetable override not found")
	}
	if ov.SchoolID != user.SchoolID {
		return nil, apierror.Forbidden("FORBIDDEN", "Not authorized to access this handover pack")
	}

	today, err := clsAccess.GetSchoolTodayDate(ctx, user.SchoolID)
	if err != nil {
		return nil, err
	}

	isPermanentOwner, err := clsAccess.IsTeacherOfClass(ctx, user, ov.ClassID)
	if err != nil {
		return nil, err
	}
	isAssignedSubstitute := ov.OverrideType == "substitute" && strings.TrimSpace(ov.TeacherUserID) == user.ID
	if !isPermanentOwner {
		if !isAssignedSubstitute {
			return nil, apierror.Forbidden("FORBIDDEN", "Not authorized to access this handover pack")
		}
		// 代课日期已过则自动失效（fail-closed）
		if ov.OverrideDate < today {
			return nil, apierror.Forbidden("FORBIDDEN", "Substitute handover access has expired")
		}
	}

	canAccessToday := isPermanentOwner || (isAssignedSubstitute && ov.OverrideDate == today)

	// 1. 关联教案（显式关联或自动回退同班同学科最新教案，均强制校验学校、班级与创建者归属）
	var lessonPlanSummary *HandoverLessonPlanSummary
	if lp, isFallback, lpErr := ovRepo.FindLessonPlanForHandover(ctx, repository.HandoverLessonPlanQuery{
		SchoolID:             ov.SchoolID,
		ClassID:              ov.ClassID,
		Subject:              ov.Subject,
		ExplicitLessonPlanID: ov.LessonPlanID,
		BaseSlotID:           ov.BaseSlotID,
		CreatedBy:            ov.CreatedBy,
	}); lpErr == nil && lp != nil {
		lessonPlanSummary = &HandoverLessonPlanSummary{
			ID:              lp.ID,
			Topic:           lp.Topic,
			Subject:         lp.Subject,
			DurationMinutes: lp.DurationMinutes,
			Objectives:      lp.Objectives,
			KeyPoints:       lp.KeyPoints,
			DifficultPoints: lp.DifficultPoints,
			TeachingFlow:    lp.TeachingFlow,
			Notes:           lp.Notes,
			AttachmentKeys:  lp.AttachmentKeys,
			IsFallback:      isFallback,
			UpdatedAt:       lp.UpdatedAt,
		}
	}

	// 2. 脱敏学生花名册 + 当日请假摘要（严禁返回家长手机号或邮箱）
	students, err := clsAccess.ListClassStudents(ctx, ov.ClassID)
	if err != nil {
		return nil, err
	}
	leavesByStudent, err := ovRepo.ListClassDateLeavesForHandover(ctx, ov.ClassID, ov.OverrideDate)
	if err != nil {
		return nil, err
	}
	rosterItems := make([]HandoverStudentItem, 0, len(students))
	onLeaveCount := 0
	for _, st := range students {
		item := HandoverStudentItem{
			StudentID:     st.StudentID,
			DisplayName:   st.DisplayName,
			DisplayNameEn: st.DisplayNameEn,
			StudentNo:     st.StudentNo,
			LeaveStatus:   "none",
		}
		if lv, ok := leavesByStudent[st.StudentID]; ok {
			item.LeaveStatus = lv.Status
			item.LeaveType = lv.LeaveType
			item.LeaveDurationSlot = lv.DurationSlot
			item.LeaveReason = lv.Reason
			onLeaveCount++
		}
		rosterItems = append(rosterItems, item)
	}

	// 3. 近期作业与未交统计
	recentAssignments, err := ovRepo.ListClassRecentAssignmentsForHandover(ctx, ov.SchoolID, ov.ClassID, len(students), 5)
	if err != nil {
		return nil, err
	}

	// 4. 近 14 天班级高频错题与 BKT 薄弱知识点（复用 AggregateClassMistakes）
	mistakesSummary := s.loadHandoverMistakesSummary(ctx, ov.SchoolID, ov.ClassID, ov.Subject, len(students))

	return &TimetableHandoverPackResponse{
		Override:                *ov,
		LessonPlan:              lessonPlanSummary,
		Roster:                  HandoverRosterSummary{TotalStudents: len(students), OnLeaveCount: onLeaveCount, Students: rosterItems},
		RecentAssignments:       recentAssignments,
		MistakesSummary:         mistakesSummary,
		CanAccessClassroomToday: canAccessToday,
		IsAssignedSubstitute:    isAssignedSubstitute,
		GeneratedAt:             repository.FormatISO(s.now()),
	}, nil
}

// RespondHandoverInput defines the payload for POST /api/timetable/overrides/:overrideId/handover-response.
type RespondHandoverInput struct {
	Status        string `json:"status"` // accepted | declined
	DeclineReason string `json:"declineReason,omitempty"`
}

// SubmitHandoverFeedbackInput defines the payload for POST /api/timetable/overrides/:overrideId/handover-feedback.
type SubmitHandoverFeedbackInput struct {
	PostClassProgress string `json:"postClassProgress"`
	PostClassHomework string `json:"postClassHomework"`
	PostClassNotes    string `json:"postClassNotes"`
}

// RespondTimetableOverrideHandover allows the assigned substitute teacher to accept or decline
// a substitute assignment within the valid time window, notifying the original teacher (and admins on decline).
func (s *TimetableService) RespondTimetableOverrideHandover(
	ctx context.Context,
	user *auth.AuthUser,
	overrideID string,
	input RespondHandoverInput,
) (*repository.TimetableDateOverride, error) {
	if user == nil || (user.Role != "teacher" && user.Role != "admin") || strings.TrimSpace(user.SchoolID) == "" {
		return nil, apierror.Forbidden("FORBIDDEN", "Only teachers and admins can respond to substitute handovers")
	}

	status := strings.ToLower(strings.TrimSpace(input.Status))
	if status != "accepted" && status != "declined" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "status must be 'accepted' or 'declined'")
	}

	ovRepo := s.getOverrideRepo()
	clsAccess := s.getClassAccess()
	ov, err := ovRepo.FindDateOverrideByID(ctx, strings.TrimSpace(overrideID))
	if err != nil {
		return nil, err
	}
	if ov == nil {
		return nil, apierror.NotFound("NOT_FOUND", "Timetable override not found")
	}
	if ov.SchoolID != user.SchoolID {
		return nil, apierror.Forbidden("FORBIDDEN", "Not authorized to respond to this handover")
	}
	if ov.OverrideType != "substitute" || strings.TrimSpace(ov.TeacherUserID) != user.ID {
		return nil, apierror.Forbidden("FORBIDDEN", "Only the assigned substitute teacher can accept or decline this handover")
	}

	today, err := clsAccess.GetSchoolTodayDate(ctx, user.SchoolID)
	if err != nil {
		return nil, err
	}
	if ov.OverrideDate < today {
		return nil, apierror.Forbidden("FORBIDDEN", "Substitute handover response window has expired")
	}

	updated, err := ovRepo.RespondDateOverrideHandover(ctx, user.SchoolID, ov.ID, status, s.now())
	if err != nil {
		return nil, err
	}
	if updated == nil {
		return nil, apierror.NotFound("NOT_FOUND", "Timetable override not found")
	}

	declineReason := strings.TrimSpace(input.DeclineReason)
	if len([]rune(declineReason)) > 300 {
		declineReason = string([]rune(declineReason)[:300])
	}

	if s.auditSvc != nil {
		_ = s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     user.SchoolID,
			ActorID:      user.ID,
			ActorRole:    user.Role,
			Action:       "timetable.handover.respond",
			ResourceType: "timetable_date_override",
			ResourceID:   updated.ID,
			AfterSnapshot: map[string]any{
				"overrideId":     updated.ID,
				"handoverStatus": status,
				"declineReason":  declineReason,
			},
		})
	}

	// Notify original teacher / creator (and school admins when declined for urgent reassignment).
	s.dispatchHandoverClosureNotifications(ctx, user, updated, status, declineReason)
	return updated, nil
}

// SubmitTimetableOverrideFeedback allows the assigned substitute teacher to submit post-class
// teaching progress, homework assigned, and classroom notes, notifying the original teacher.
func (s *TimetableService) SubmitTimetableOverrideFeedback(
	ctx context.Context,
	user *auth.AuthUser,
	overrideID string,
	input SubmitHandoverFeedbackInput,
) (*repository.TimetableDateOverride, error) {
	if user == nil || (user.Role != "teacher" && user.Role != "admin") || strings.TrimSpace(user.SchoolID) == "" {
		return nil, apierror.Forbidden("FORBIDDEN", "Only teachers and admins can submit handover feedback")
	}

	progress := strings.TrimSpace(input.PostClassProgress)
	homework := strings.TrimSpace(input.PostClassHomework)
	notes := strings.TrimSpace(input.PostClassNotes)
	if progress == "" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "postClassProgress is required")
	}
	if len([]rune(progress)) > 1000 {
		progress = string([]rune(progress)[:1000])
	}
	if len([]rune(homework)) > 1000 {
		homework = string([]rune(homework)[:1000])
	}
	if len([]rune(notes)) > 1000 {
		notes = string([]rune(notes)[:1000])
	}

	ovRepo := s.getOverrideRepo()
	clsAccess := s.getClassAccess()
	ov, err := ovRepo.FindDateOverrideByID(ctx, strings.TrimSpace(overrideID))
	if err != nil {
		return nil, err
	}
	if ov == nil {
		return nil, apierror.NotFound("NOT_FOUND", "Timetable override not found")
	}
	if ov.SchoolID != user.SchoolID {
		return nil, apierror.Forbidden("FORBIDDEN", "Not authorized to submit feedback for this handover")
	}
	if ov.OverrideType != "substitute" || strings.TrimSpace(ov.TeacherUserID) != user.ID {
		return nil, apierror.Forbidden("FORBIDDEN", "Only the assigned substitute teacher can submit post-class feedback")
	}
	if ov.HandoverStatus == "declined" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "Cannot submit post-class feedback for a declined substitute assignment")
	}

	today, err := clsAccess.GetSchoolTodayDate(ctx, user.SchoolID)
	if err != nil {
		return nil, err
	}
	if ovDate, pErr := time.Parse("2006-01-02", ov.OverrideDate); pErr == nil {
		if todayDate, tErr := time.Parse("2006-01-02", today); tErr == nil {
			// Allow submitting feedback up to 7 days after the substitute date (reject stale records).
			if todayDate.After(ovDate.AddDate(0, 0, 7)) {
				return nil, apierror.Forbidden("FORBIDDEN", "Substitute post-class feedback window has expired")
			}
		}
	}

	updated, err := ovRepo.SubmitDateOverrideFeedback(ctx, user.SchoolID, ov.ID, progress, homework, notes, s.now())
	if err != nil {
		return nil, err
	}
	if updated == nil {
		return nil, apierror.NotFound("NOT_FOUND", "Timetable override not found")
	}

	if s.auditSvc != nil {
		_ = s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     user.SchoolID,
			ActorID:      user.ID,
			ActorRole:    user.Role,
			Action:       "timetable.handover.feedback",
			ResourceType: "timetable_date_override",
			ResourceID:   updated.ID,
			AfterSnapshot: map[string]any{
				"overrideId":        updated.ID,
				"postClassProgress": progress,
				"postClassHomework": homework,
			},
		})
	}

	s.dispatchHandoverClosureNotifications(ctx, user, updated, "feedback", "")
	return updated, nil
}

func (s *TimetableService) dispatchHandoverClosureNotifications(
	ctx context.Context,
	actor *auth.AuthUser,
	ov *repository.TimetableDateOverride,
	eventKind string, // accepted | declined | feedback
	declineReason string,
) {
	if s == nil || ov == nil || actor == nil {
		return
	}
	ovRepo := s.getOverrideRepo()
	baseTeacherID := ""
	if ov.BaseSlotID != nil && strings.TrimSpace(*ov.BaseSlotID) != "" {
		if bs, err := ovRepo.FindSlotByID(ctx, strings.TrimSpace(*ov.BaseSlotID)); err == nil && bs != nil {
			baseTeacherID = strings.TrimSpace(bs.TeacherUserID)
		}
	}

	seen := map[string]struct{}{actor.ID: {}}
	recipients := make([]struct {
		UserID string
		Role   string
	}, 0, 4)
	addRecipient := func(uid, role string) {
		uid = strings.TrimSpace(uid)
		if uid == "" {
			return
		}
		if _, exists := seen[uid]; exists {
			return
		}
		seen[uid] = struct{}{}
		recipients = append(recipients, struct {
			UserID string
			Role   string
		}{UserID: uid, Role: role})
	}

	addRecipient(baseTeacherID, "teacher")
	addRecipient(ov.CreatedBy, "teacher")

	if eventKind == "declined" {
		if adminIDs, err := ovRepo.ListSchoolAdminUserIDs(ctx, ov.SchoolID); err == nil {
			for _, aid := range adminIDs {
				addRecipient(aid, "admin")
			}
		}
	}

	if len(recipients) == 0 {
		return
	}

	classLabel := strings.TrimSpace(ov.ClassName)
	if classLabel == "" {
		classLabel = "目标班级"
	}
	subName := strings.TrimSpace(actor.DisplayName)
	if subName == "" {
		subName = "代课教师"
	}
	periodDesc := fmt.Sprintf("%s %s %s", ov.OverrideDate, ov.PeriodLabel, ov.Subject)
	targetEntity := "handover:" + ov.ID

	var titleZh, titleEn, bodyZh, bodyEn, severity string
	switch eventKind {
	case "declined":
		severity = "urgent"
		titleZh = fmt.Sprintf("代课拒单提醒：%s（需重新派单）", classLabel)
		titleEn = fmt.Sprintf("Substitute Declined: %s (Reassignment Needed)", classLabel)
		reasonSuffix := ""
		if declineReason != "" {
			reasonSuffix = fmt.Sprintf("，原因：%s", declineReason)
		}
		bodyZh = fmt.Sprintf("%s 暂无法承接 %s 的 %s 代课安排%s，请及时重新指派代课教师。", subName, classLabel, periodDesc, reasonSuffix)
		bodyEn = fmt.Sprintf("%s declined the substitute assignment for %s (%s). Please reassign promptly.", subName, classLabel, periodDesc)
	case "accepted":
		severity = "info"
		titleZh = fmt.Sprintf("代课已确认接单：%s", classLabel)
		titleEn = fmt.Sprintf("Substitute Accepted: %s", classLabel)
		bodyZh = fmt.Sprintf("%s 已确认接单 %s 的 %s 代课任务，并已查阅教学交接包。", subName, classLabel, periodDesc)
		bodyEn = fmt.Sprintf("%s accepted the substitute assignment for %s (%s).", subName, classLabel, periodDesc)
	default:
		severity = "info"
		titleZh = fmt.Sprintf("代课课后交接回执：%s", classLabel)
		titleEn = fmt.Sprintf("Post-Class Handover Receipt: %s", classLabel)
		bodyZh = fmt.Sprintf("%s 已提交 %s（%s）课后进度回执：%s", subName, classLabel, periodDesc, ov.PostClassProgress)
		bodyEn = fmt.Sprintf("%s submitted post-class handover feedback for %s (%s): %s", subName, classLabel, periodDesc, ov.PostClassProgress)
	}

	items := make([]repository.NotificationInput, 0, len(recipients))
	for _, rec := range recipients {
		items = append(items, repository.NotificationInput{
			SchoolID:       ov.SchoolID,
			UserID:         rec.UserID,
			Role:           rec.Role,
			Category:       "attendance",
			Severity:       severity,
			Title:          titleZh,
			TitleEn:        titleEn,
			Body:           bodyZh,
			BodyEn:         bodyEn,
			TargetView:     "timetable",
			TargetEntityID: &targetEntity,
		})
	}

	if s.notifyDispatcher != nil {
		var pool *pgxpool.Pool
		if s.ttRepo != nil {
			pool = s.ttRepo.Pool()
		}
		_ = s.notifyDispatcher(ctx, pool, items)
		return
	}
	if s.ttRepo != nil && s.ttRepo.Pool() != nil {
		repository.DispatchNotifications(ctx, s.ttRepo.Pool(), items)
	}
}

func (s *TimetableService) loadHandoverMistakesSummary(
	ctx context.Context,
	schoolID, classID, subject string,
	totalStudents int,
) HandoverMistakesSummary {
	summary := HandoverMistakesSummary{
		WindowDays:       14,
		WeakNodes:        make([]ClassWeakKnowledgeNode, 0),
		KnowledgeGroups:  make([]ClassMistakeKnowledgeGroup, 0),
		FrequentMistakes: make([]ClassFrequentMistakeItem, 0),
	}
	ovRepo := s.getOverrideRepo()
	var pool *pgxpool.Pool
	if ovRepo != nil {
		pool = ovRepo.Pool()
	}
	if pool == nil {
		return summary
	}

	sinceTime := s.now().AddDate(0, 0, -14)
	conds := []string{
		"m.school_id = $1",
		"m.mastery_status IN ('unmastered', 'reviewing', 'new')",
		`(m.class_id = $2 OR (m.class_id IS NULL AND EXISTS (
			SELECT 1 FROM class_enrollments ce
			WHERE ce.class_id = $2 AND ce.student_user_id = m.student_user_id
		)))`,
		"m.updated_at >= $3",
	}
	args := []any{schoolID, classID, sinceTime}
	argIdx := 4
	if subj := strings.TrimSpace(subject); subj != "" {
		conds = append(conds, fmt.Sprintf("LOWER(m.subject) = LOWER($%d)", argIdx))
		args = append(args, subj)
	}

	query := fmt.Sprintf(`
		SELECT m.id, m.student_user_id, m.class_id, m.subject, m.knowledge_point,
		       m.question_text, m.correct_answer, m.error_reason, m.difficulty, m.mastery_status,
		       m.textbook_id, tb.title_zh, tb.title_en,
		       m.chapter_id, tc.title_zh, tc.title_en,
		       m.updated_at
		FROM student_mistakes m
		LEFT JOIN textbooks tb ON tb.id = m.textbook_id
		LEFT JOIN textbook_chapters tc ON tc.id = m.chapter_id
		WHERE %s
		ORDER BY m.updated_at DESC
		LIMIT 400`, strings.Join(conds, " AND "))

	if mRows, err := pool.Query(ctx, query, args...); err == nil {
		defer mRows.Close()
		rawRows := make([]ClassMistakeRawRow, 0)
		for mRows.Next() {
			var r ClassMistakeRawRow
			if mRows.Scan(
				&r.ID, &r.StudentUserID, &r.ClassID, &r.Subject, &r.KnowledgePoint,
				&r.QuestionText, &r.CorrectAnswer, &r.ErrorReason, &r.Difficulty, &r.MasteryStatus,
				&r.TextbookID, &r.TextbookTitleZh, &r.TextbookTitleEn,
				&r.ChapterID, &r.ChapterTitleZh, &r.ChapterTitleEn,
				&r.UpdatedAt,
			) == nil {
				rawRows = append(rawRows, r)
			}
		}
		agg := AggregateClassMistakes(rawRows, totalStudents, 5)
		summary.TotalUnmasteredMistakes = agg.TotalUnmasteredMistakes
		summary.AffectedStudents = agg.AffectedStudents
		// 交接包脱敏：清空原始 studentIds
		for i := range agg.KnowledgeGroups {
			agg.KnowledgeGroups[i].StudentIDs = nil
		}
		for i := range agg.FrequentMistakes {
			agg.FrequentMistakes[i].StudentIDs = nil
		}
		summary.KnowledgeGroups = agg.KnowledgeGroups
		summary.FrequentMistakes = agg.FrequentMistakes
	}

	// BKT 薄弱知识节点
	bktConds := []string{
		"skm.school_id = $1",
		"ce.class_id = $2",
	}
	bktArgs := []any{schoolID, classID}
	bktIdx := 3
	if subj := strings.TrimSpace(subject); subj != "" {
		bktConds = append(bktConds, fmt.Sprintf("(LOWER(kn.subject_code) = LOWER($%d) OR LOWER(kn.subject_zh) = LOWER($%d) OR LOWER(kn.subject_en) = LOWER($%d))", bktIdx, bktIdx, bktIdx))
		bktArgs = append(bktArgs, subj)
		bktIdx++
	}
	bktArgs = append(bktArgs, 5)
	bktQuery := fmt.Sprintf(`
		SELECT kn.id, kn.name_zh, kn.name_en, kn.subject_code,
		       kn.textbook_id, kn.chapter_id,
		       AVG(skm.p_know) AS avg_p_know,
		       COUNT(DISTINCT skm.student_user_id)::int AS student_count,
		       COUNT(DISTINCT skm.student_user_id) FILTER (WHERE skm.p_know < 0.65)::int AS weak_student_count
		FROM student_knowledge_mastery skm
		JOIN class_enrollments ce ON ce.student_user_id = skm.student_user_id
		JOIN knowledge_nodes kn ON kn.id = skm.node_id
		WHERE %s
		GROUP BY kn.id, kn.name_zh, kn.name_en, kn.subject_code, kn.textbook_id, kn.chapter_id
		ORDER BY avg_p_know ASC, weak_student_count DESC, kn.name_zh ASC
		LIMIT $%d`, strings.Join(bktConds, " AND "), bktIdx)

	if bRows, err := pool.Query(ctx, bktQuery, bktArgs...); err == nil {
		defer bRows.Close()
		for bRows.Next() {
			var (
				nodeID, nameZh, nameEn, subjectCode string
				tbID, chID                          *string
				avgPKnow                            float64
				stuCnt, weakCnt                     int
			)
			if bRows.Scan(&nodeID, &nameZh, &nameEn, &subjectCode, &tbID, &chID, &avgPKnow, &stuCnt, &weakCnt) == nil {
				band := "proficient"
				if avgPKnow < 0.45 {
					band = "weak"
				} else if avgPKnow < 0.70 {
					band = "developing"
				}
				summary.WeakNodes = append(summary.WeakNodes, ClassWeakKnowledgeNode{
					NodeID:           nodeID,
					NameZh:           nameZh,
					NameEn:           nameEn,
					SubjectCode:      subjectCode,
					AvgPKnow:         round2(avgPKnow * 100.0),
					StudentCount:     stuCnt,
					WeakStudentCount: weakCnt,
					MasteryBand:      band,
					TextbookID:       tbID,
					ChapterID:        chID,
				})
			}
		}
	}

	return summary
}
