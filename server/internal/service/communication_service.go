package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"golang.org/x/sync/errgroup"
)

var reHHMM = regexp.MustCompile(`^([01]\d|2[0-3]):[0-5]\d$`)

type CommunicationService struct {
	repo      *repository.CommunicationRepository
	classRepo *repository.ClassRepository
	authRepo  *repository.AuthRepository
}

func NewCommunicationService(
	repo *repository.CommunicationRepository,
	classRepo *repository.ClassRepository,
	authRepo *repository.AuthRepository,
) *CommunicationService {
	return &CommunicationService{repo: repo, classRepo: classRepo, authRepo: authRepo}
}

// ==================== Notifications ====================

func (s *CommunicationService) ListNotifications(
	ctx context.Context,
	user *auth.AuthUser,
	unreadOnly bool,
	category string,
	limit, offset int,
) (repository.NotificationListResponse, error) {
	return s.repo.ListNotifications(ctx, user.ID, unreadOnly, category, limit, offset)
}

func (s *CommunicationService) MarkAllNotificationsRead(ctx context.Context, user *auth.AuthUser) (map[string]any, error) {
	updated, err := s.repo.MarkAllNotificationsRead(ctx, user.ID)
	if err != nil {
		return nil, err
	}
	return map[string]any{"markedReadCount": updated, "unreadCount": 0}, nil
}

func (s *CommunicationService) MarkNotificationRead(ctx context.Context, user *auth.AuthUser, id string) (*repository.NotificationItem, error) {
	return s.repo.MarkNotificationRead(ctx, user.ID, id)
}

func (s *CommunicationService) GetNotificationPreferences(ctx context.Context, userID string) (repository.NotificationPreferences, error) {
	return s.repo.GetNotificationPreferences(ctx, userID)
}

type UpdateNotificationPreferencesInput struct {
	EnableGradeAlerts        *bool   `json:"enableGradeAlerts"`
	GradeThreshold           *int    `json:"gradeThreshold"`
	EnableAssignmentAlerts   *bool   `json:"enableAssignmentAlerts"`
	EnableAnnouncementAlerts *bool   `json:"enableAnnouncementAlerts"`
	EnableAttendanceAlerts   *bool   `json:"enableAttendanceAlerts"`
	EnableMessageAlerts      *bool   `json:"enableMessageAlerts"`
	EnableAgentAlerts        *bool   `json:"enableAgentAlerts"`
	QuietHoursStart          *string `json:"quietHoursStart"`
	QuietHoursEnd            *string `json:"quietHoursEnd"`
}

func (s *CommunicationService) UpdateNotificationPreferences(
	ctx context.Context,
	user *auth.AuthUser,
	in UpdateNotificationPreferencesInput,
) (repository.NotificationPreferences, error) {
	cur, err := s.repo.GetNotificationPreferences(ctx, user.ID)
	if err != nil {
		return repository.NotificationPreferences{}, err
	}
	if in.GradeThreshold != nil {
		if *in.GradeThreshold < 0 || *in.GradeThreshold > 100 {
			return repository.NotificationPreferences{}, apierror.BadRequest("VALIDATION_ERROR", "gradeThreshold must be an integer between 0 and 100")
		}
		cur.GradeThreshold = *in.GradeThreshold
	}
	if in.QuietHoursStart != nil {
		v := strings.TrimSpace(*in.QuietHoursStart)
		if v == "" {
			cur.QuietHoursStart = nil
		} else {
			if !reHHMM.MatchString(v) {
				return repository.NotificationPreferences{}, apierror.BadRequest("VALIDATION_ERROR", "quietHoursStart must be in HH:MM format")
			}
			cur.QuietHoursStart = &v
		}
	}
	if in.QuietHoursEnd != nil {
		v := strings.TrimSpace(*in.QuietHoursEnd)
		if v == "" {
			cur.QuietHoursEnd = nil
		} else {
			if !reHHMM.MatchString(v) {
				return repository.NotificationPreferences{}, apierror.BadRequest("VALIDATION_ERROR", "quietHoursEnd must be in HH:MM format")
			}
			cur.QuietHoursEnd = &v
		}
	}
	if in.EnableGradeAlerts != nil {
		cur.EnableGradeAlerts = *in.EnableGradeAlerts
	}
	if in.EnableAssignmentAlerts != nil {
		cur.EnableAssignmentAlerts = *in.EnableAssignmentAlerts
	}
	if in.EnableAnnouncementAlerts != nil {
		cur.EnableAnnouncementAlerts = *in.EnableAnnouncementAlerts
	}
	if in.EnableAttendanceAlerts != nil {
		cur.EnableAttendanceAlerts = *in.EnableAttendanceAlerts
	}
	if in.EnableMessageAlerts != nil {
		cur.EnableMessageAlerts = *in.EnableMessageAlerts
	}
	if in.EnableAgentAlerts != nil {
		cur.EnableAgentAlerts = *in.EnableAgentAlerts
	}
	return s.repo.UpsertNotificationPreferences(ctx, cur)
}

// ==================== Announcements ====================

func (s *CommunicationService) ListAnnouncements(ctx context.Context, user *auth.AuthUser, classID string) ([]repository.AnnouncementItem, error) {
	if classID != "" {
		ok, err := s.classRepo.CanReadClass(ctx, user, classID)
		if err != nil {
			return nil, err
		}
		if !ok {
			return nil, apierror.Forbidden("FORBIDDEN", "You do not have access to this class")
		}
	}
	return s.repo.ListAnnouncements(ctx, user, classID)
}

type CreateAnnouncementInput struct {
	ClassID        *string `json:"classId"`
	TitleZh        string  `json:"titleZh"`
	TitleEn        string  `json:"titleEn"`
	BodyZh         string  `json:"bodyZh"`
	BodyEn         string  `json:"bodyEn"`
	Audience       string  `json:"audience"`
	Priority       string  `json:"priority"`
	AttachmentKey  *string `json:"attachmentKey"`
	AttachmentName *string `json:"attachmentName"`
	AttachmentMime *string `json:"attachmentMime"`
}

func (s *CommunicationService) CreateAnnouncement(ctx context.Context, user *auth.AuthUser, in CreateAnnouncementInput) (repository.AnnouncementItem, error) {
	titleZh := strings.TrimSpace(in.TitleZh)
	bodyZh := strings.TrimSpace(in.BodyZh)
	if titleZh == "" || bodyZh == "" {
		return repository.AnnouncementItem{}, apierror.BadRequest("VALIDATION_ERROR", "Title and body are required")
	}
	titleEn := strings.TrimSpace(in.TitleEn)
	if titleEn == "" {
		titleEn = titleZh
	}
	bodyEn := strings.TrimSpace(in.BodyEn)
	if bodyEn == "" {
		bodyEn = bodyZh
	}
	audience := in.Audience
	if audience != "all" && audience != "teachers" && audience != "students" && audience != "parents" {
		audience = "all"
	}
	priority := in.Priority
	if priority != "normal" && priority != "important" && priority != "urgent" {
		priority = "normal"
	}
	var classID *string
	if in.ClassID != nil && strings.TrimSpace(*in.ClassID) != "" {
		cid := strings.TrimSpace(*in.ClassID)
		owns, err := s.classRepo.IsTeacherOfClass(ctx, user, cid)
		if err != nil {
			return repository.AnnouncementItem{}, err
		}
		if !owns {
			return repository.AnnouncementItem{}, apierror.Forbidden("FORBIDDEN", "You do not manage this class")
		}
		classID = &cid
	} else if user.Role != "admin" {
		return repository.AnnouncementItem{}, apierror.Forbidden("FORBIDDEN", "Only school admins can publish school-wide announcements")
	}

	created, err := s.repo.CreateAnnouncement(
		ctx, user, classID, titleZh, titleEn, bodyZh, bodyEn, audience, priority,
		in.AttachmentKey, in.AttachmentName, in.AttachmentMime,
	)
	if err != nil {
		return repository.AnnouncementItem{}, err
	}

	// Non-blocking notification dispatch
	s.dispatchAnnouncementNotifications(ctx, user, created, classID, audience, priority)
	return created, nil
}

func (s *CommunicationService) dispatchAnnouncementNotifications(
	ctx context.Context,
	author *auth.AuthUser,
	ann repository.AnnouncementItem,
	classID *string,
	audience, priority string,
) {
	pool := s.repo.Pool()
	if pool == nil {
		return
	}
	severity := "info"
	if priority == "urgent" {
		severity = "urgent"
	} else if priority == "important" {
		severity = "warning"
	}
	snippet := ann.BodyZh
	if runes := []rune(snippet); len(runes) > 140 {
		snippet = string(runes[:140])
	}
	snippetEn := ann.BodyEn
	if strings.TrimSpace(snippetEn) == "" {
		snippetEn = snippet
	} else if runes := []rune(snippetEn); len(runes) > 140 {
		snippetEn = string(runes[:140])
	}
	titleEn := ann.TitleEn
	if strings.TrimSpace(titleEn) == "" {
		titleEn = ann.TitleZh
	}
	notifs := make([]repository.NotificationInput, 0)
	annID := ann.ID

	if classID != nil && *classID != "" {
		sRows, err := pool.Query(ctx, `SELECT student_user_id FROM class_enrollments WHERE class_id = $1`, *classID)
		if err != nil {
			return
		}
		studentIDs := make([]string, 0)
		for sRows.Next() {
			var sid string
			if sRows.Scan(&sid) == nil {
				studentIDs = append(studentIDs, sid)
			}
		}
		sRows.Close()

		if audience == "all" || audience == "students" {
			for _, sid := range studentIDs {
				notifs = append(notifs, repository.NotificationInput{
					SchoolID: author.SchoolID, UserID: sid, Role: "student",
					Category: "announcement", Severity: severity,
					Title: "新公告：" + ann.TitleZh, TitleEn: "New Announcement: " + titleEn,
					Body: snippet, BodyEn: snippetEn,
					TargetView: "overview", TargetEntityID: &annID,
				})
			}
		}
		if (audience == "all" || audience == "parents") && len(studentIDs) > 0 {
			pRows, err := pool.Query(
				ctx,
				`SELECT DISTINCT parent_user_id, student_user_id
				 FROM parent_student_links
				 WHERE student_user_id = ANY($1)
				 ORDER BY parent_user_id ASC, student_user_id ASC`,
				studentIDs,
			)
			if err == nil {
				pairs := make([]ParentStudentPair, 0)
				for pRows.Next() {
					var pid, sid string
					if pRows.Scan(&pid, &sid) == nil {
						pairs = append(pairs, ParentStudentPair{ParentID: pid, StudentID: sid})
					}
				}
				pRows.Close()
				notifs = append(notifs, BuildClassAnnouncementParentNotifications(
					author.SchoolID, annID, ann.TitleZh, titleEn, snippet, snippetEn, severity, pairs,
				)...)
			}
		}
	} else {
		roles := []string{"student", "parent", "teacher"}
		if audience == "students" {
			roles = []string{"student"}
		} else if audience == "parents" {
			roles = []string{"parent"}
		} else if audience == "teachers" {
			roles = []string{"teacher"}
		}
		uRows, err := pool.Query(
			ctx,
			`SELECT id, role FROM users WHERE school_id = $1 AND status = 'active' AND role = ANY($2) AND id != $3`,
			author.SchoolID, roles, author.ID,
		)
		if err == nil {
			for uRows.Next() {
				var uid, role string
				if uRows.Scan(&uid, &role) == nil {
					tv := "overview"
					if role == "parent" {
						tv = "attendance"
					} else if role == "teacher" {
						tv = "admin"
					}
					notifs = append(notifs, repository.NotificationInput{
						SchoolID: author.SchoolID, UserID: uid, Role: role,
						Category: "announcement", Severity: severity,
						Title: "学校公告：" + ann.TitleZh, TitleEn: "School Announcement: " + titleEn,
						Body: snippet, BodyEn: snippetEn,
						TargetView: tv, TargetEntityID: &annID,
					})
				}
			}
			uRows.Close()
		}
	}

	repository.DispatchNotifications(ctx, pool, notifs)
}

func (s *CommunicationService) ensureCanManageAnnouncement(ctx context.Context, user *auth.AuthUser, annID string) (*repository.AnnouncementRecord, error) {
	rec, err := s.repo.GetAnnouncementByID(ctx, annID)
	if err != nil {
		return nil, err
	}
	if rec.SchoolID != user.SchoolID {
		return nil, apierror.Forbidden("FORBIDDEN", "Not authorized to manage this announcement")
	}
	if user.Role == "admin" || rec.AuthorUserID == user.ID {
		return rec, nil
	}
	if rec.ClassID != nil && *rec.ClassID != "" {
		owns, err := s.classRepo.IsTeacherOfClass(ctx, user, *rec.ClassID)
		if err == nil && owns {
			return rec, nil
		}
	}
	return nil, apierror.Forbidden("FORBIDDEN", "Not authorized to manage this announcement")
}

type UpdateAnnouncementInput struct {
	TitleZh        *string `json:"titleZh"`
	TitleEn        *string `json:"titleEn"`
	BodyZh         *string `json:"bodyZh"`
	BodyEn         *string `json:"bodyEn"`
	Audience       *string `json:"audience"`
	Priority       *string `json:"priority"`
	AttachmentKey  *string `json:"attachmentKey"`
	AttachmentName *string `json:"attachmentName"`
	AttachmentMime *string `json:"attachmentMime"`
}

func (s *CommunicationService) UpdateAnnouncement(ctx context.Context, user *auth.AuthUser, annID string, in UpdateAnnouncementInput) (*repository.AnnouncementItem, error) {
	rec, err := s.ensureCanManageAnnouncement(ctx, user, annID)
	if err != nil {
		return nil, err
	}
	titleZh := rec.TitleZh
	if in.TitleZh != nil && strings.TrimSpace(*in.TitleZh) != "" {
		titleZh = strings.TrimSpace(*in.TitleZh)
	}
	titleEn := rec.TitleEn
	if in.TitleEn != nil && strings.TrimSpace(*in.TitleEn) != "" {
		titleEn = strings.TrimSpace(*in.TitleEn)
	}
	bodyZh := rec.BodyZh
	if in.BodyZh != nil && strings.TrimSpace(*in.BodyZh) != "" {
		bodyZh = strings.TrimSpace(*in.BodyZh)
	}
	bodyEn := rec.BodyEn
	if in.BodyEn != nil && strings.TrimSpace(*in.BodyEn) != "" {
		bodyEn = strings.TrimSpace(*in.BodyEn)
	}
	audience := rec.Audience
	if in.Audience != nil && (*in.Audience == "all" || *in.Audience == "teachers" || *in.Audience == "students" || *in.Audience == "parents") {
		audience = *in.Audience
	}
	priority := rec.Priority
	if in.Priority != nil && (*in.Priority == "normal" || *in.Priority == "important" || *in.Priority == "urgent") {
		priority = *in.Priority
	}
	attachKey := rec.AttachmentKey
	if in.AttachmentKey != nil {
		attachKey = in.AttachmentKey
	}
	attachName := rec.AttachmentName
	if in.AttachmentName != nil {
		attachName = in.AttachmentName
	}
	attachMime := rec.AttachmentMime
	if in.AttachmentMime != nil {
		attachMime = in.AttachmentMime
	}

	return s.repo.UpdateAnnouncement(ctx, annID, titleZh, titleEn, bodyZh, bodyEn, audience, priority, attachKey, attachName, attachMime)
}

func (s *CommunicationService) SetAnnouncementPinned(ctx context.Context, user *auth.AuthUser, annID string, isPinned *bool) (map[string]any, error) {
	rec, err := s.ensureCanManageAnnouncement(ctx, user, annID)
	if err != nil {
		return nil, err
	}
	next := rec.IsPinned == 0
	if isPinned != nil {
		next = *isPinned
	}
	if err := s.repo.SetAnnouncementPinned(ctx, annID, next); err != nil {
		return nil, err
	}
	return map[string]any{"id": annID, "isPinned": next}, nil
}

func (s *CommunicationService) DeleteAnnouncement(ctx context.Context, user *auth.AuthUser, annID string) error {
	if _, err := s.ensureCanManageAnnouncement(ctx, user, annID); err != nil {
		return err
	}
	return s.repo.DeleteAnnouncement(ctx, annID)
}

func (s *CommunicationService) AcknowledgeAnnouncement(ctx context.Context, user *auth.AuthUser, annID string) (map[string]any, error) {
	rec, err := s.repo.GetAnnouncementByID(ctx, annID)
	if err != nil {
		return nil, err
	}
	if rec.SchoolID != user.SchoolID {
		return nil, apierror.Forbidden("FORBIDDEN", "Not authorized to access this announcement")
	}
	if rec.ClassID != nil && *rec.ClassID != "" {
		ok, err := s.classRepo.CanReadClass(ctx, user, *rec.ClassID)
		if err != nil || !ok {
			return nil, apierror.Forbidden("FORBIDDEN", "You do not have access to this class announcement")
		}
	} else {
		if user.Role == "parent" && rec.Audience != "all" && rec.Audience != "parents" {
			return nil, apierror.Forbidden("FORBIDDEN", "Not authorized to acknowledge this announcement")
		}
		if user.Role == "student" && rec.Audience != "all" && rec.Audience != "students" {
			return nil, apierror.Forbidden("FORBIDDEN", "Not authorized to acknowledge this announcement")
		}
	}
	ackAt, err := s.repo.AcknowledgeAnnouncement(ctx, annID, user.ID)
	if err != nil {
		return nil, err
	}
	return map[string]any{
		"announcementId": annID,
		"acknowledged":   true,
		"acknowledgedAt": ackAt,
	}, nil
}

func (s *CommunicationService) GetAnnouncementReceipts(ctx context.Context, user *auth.AuthUser, annID string) (repository.AnnouncementReceiptsResponse, error) {
	rec, err := s.ensureCanManageAnnouncement(ctx, user, annID)
	if err != nil {
		return repository.AnnouncementReceiptsResponse{}, err
	}
	return s.repo.GetAnnouncementReceipts(ctx, rec)
}

// ResolveRemindTargets determines the target parent IDs and whether this is a bulk-all remind.
// When explicitTargets is true, it NEVER falls back to bulk-all even if parentIDs is empty or
// contains only invalid/already-read parent IDs.
func ResolveRemindTargets(
	unacknowledged []repository.AnnouncementReceiptItem,
	parentIDs []string,
	explicitTargets bool,
) (targetIDs []string, isBulkAll bool) {
	unreadMap := make(map[string]struct{}, len(unacknowledged))
	for _, u := range unacknowledged {
		unreadMap[u.ParentID] = struct{}{}
	}

	if explicitTargets {
		seen := make(map[string]struct{}, len(parentIDs))
		targetIDs = make([]string, 0, len(parentIDs))
		for _, raw := range parentIDs {
			pid := strings.TrimSpace(raw)
			if pid == "" {
				continue
			}
			if _, dup := seen[pid]; dup {
				continue
			}
			if _, ok := unreadMap[pid]; ok {
				seen[pid] = struct{}{}
				targetIDs = append(targetIDs, pid)
			}
		}
		return targetIDs, false
	}

	targetIDs = make([]string, 0, len(unacknowledged))
	for _, u := range unacknowledged {
		targetIDs = append(targetIDs, u.ParentID)
	}
	return targetIDs, true
}

func (s *CommunicationService) RemindUnreadParents(ctx context.Context, user *auth.AuthUser, annID string, parentIDs []string, explicitTargets bool) (map[string]any, error) {
	rec, err := s.ensureCanManageAnnouncement(ctx, user, annID)
	if err != nil {
		return nil, err
	}
	const cooldown = 5 * time.Minute
	isBulkAll := !explicitTargets
	if isBulkAll && rec.LastRemindedAt != nil {
		elapsed := time.Since(*rec.LastRemindedAt)
		if elapsed >= 0 && elapsed < cooldown {
			retryAfter := int((cooldown - elapsed).Seconds()) + 1
			return nil, apierror.WithDetails(
				429,
				"REMIND_COOLDOWN",
				fmt.Sprintf("Please wait %ds before reminding unread parents again", retryAfter),
				map[string]any{"retryAfterSeconds": retryAfter},
			)
		}
	}

	receipts, err := s.repo.GetAnnouncementReceipts(ctx, rec)
	if err != nil {
		return nil, err
	}

	targetIDs, isBulkAll := ResolveRemindTargets(receipts.Unacknowledged, parentIDs, explicitTargets)

	if len(targetIDs) == 0 {
		lastStr := repository.FormatISO(time.Now().UTC())
		if rec.LastRemindedAt != nil {
			lastStr = repository.FormatISO(*rec.LastRemindedAt)
		}
		return map[string]any{
			"announcementId":    annID,
			"remindedCount":     0,
			"remindedParentIds": make([]string, 0),
			"lastRemindedAt":    lastStr,
		}, nil
	}

	snippet := rec.BodyZh
	ellipsis := ""
	if runes := []rune(snippet); len(runes) > 80 {
		snippet = string(runes[:80])
		ellipsis = "..."
	}
	titleEn := rec.TitleEn
	if strings.TrimSpace(titleEn) == "" {
		titleEn = rec.TitleZh
	}
	subject := fmt.Sprintf("[公告催读] %s", rec.TitleZh)
	body := fmt.Sprintf("您好，请查收并确认已读班级/校园公告《%s》：%s%s / Reminder to read announcement: \"%s\".", rec.TitleZh, snippet, ellipsis, titleEn)

	remindedAt, err := s.repo.InsertRemindMessages(ctx, user.SchoolID, rec.ClassID, user.ID, annID, targetIDs, subject, body, isBulkAll)
	if err != nil {
		return nil, err
	}

	notifs := make([]repository.NotificationInput, 0, len(targetIDs))
	annIDCopy := annID
	for _, pid := range targetIDs {
		notifs = append(notifs, repository.NotificationInput{
			SchoolID:       user.SchoolID,
			UserID:         pid,
			Role:           "parent",
			Category:       "announcement",
			Severity:       "info",
			Title:          "公告催读提醒：" + rec.TitleZh,
			TitleEn:        "Announcement Reminder: " + titleEn,
			Body:           fmt.Sprintf("请查收并确认已读公告《%s》：%s%s", rec.TitleZh, snippet, ellipsis),
			BodyEn:         fmt.Sprintf("Please review and acknowledge the announcement \"%s\".", titleEn),
			TargetView:     "attendance",
			TargetEntityID: &annIDCopy,
		})
	}
	repository.DispatchNotifications(ctx, s.repo.Pool(), notifs)

	return map[string]any{
		"announcementId":    annID,
		"remindedCount":     len(targetIDs),
		"remindedParentIds": targetIDs,
		"lastRemindedAt":    remindedAt,
	}, nil
}

// ==================== Home-School Messaging ====================

func (s *CommunicationService) ensureParentLinked(ctx context.Context, parent *auth.AuthUser, studentID string) error {
	if parent.Role != "parent" {
		return apierror.Forbidden("FORBIDDEN", "Only parents can access this resource")
	}
	linked, err := s.authRepo.IsParentLinkedToStudent(ctx, parent.ID, studentID)
	if err != nil {
		return err
	}
	if !linked {
		return apierror.Forbidden("FORBIDDEN", "You are not linked to this student")
	}
	return nil
}

func (s *CommunicationService) GetUnreadSummaryForParent(ctx context.Context, user *auth.AuthUser) (repository.ParentUnreadSummaryResponse, error) {
	return s.repo.GetUnreadSummaryForParent(ctx, user.ID)
}

func (s *CommunicationService) ListParentThreads(ctx context.Context, parent *auth.AuthUser, studentID string) (repository.ParentThreadsResponse, error) {
	if err := s.ensureParentLinked(ctx, parent, studentID); err != nil {
		return repository.ParentThreadsResponse{}, err
	}
	return s.repo.ListParentThreads(ctx, parent.ID, studentID)
}

func (s *CommunicationService) GetParentThreadMessages(ctx context.Context, parent *auth.AuthUser, studentID, teacherID string) (repository.ThreadMessagesResponse, error) {
	if err := s.ensureParentLinked(ctx, parent, studentID); err != nil {
		return repository.ThreadMessagesResponse{}, err
	}
	eligible, err := s.repo.GetEligibleTeachersForStudent(ctx, studentID)
	if err != nil {
		return repository.ThreadMessagesResponse{}, err
	}
	found := false
	for _, t := range eligible {
		if t.TeacherID == teacherID {
			found = true
			break
		}
	}
	if !found {
		return repository.ThreadMessagesResponse{}, apierror.Forbidden("FORBIDDEN", "You can only message teachers of classes your bound child is enrolled in")
	}
	return s.repo.FetchAndMarkThreadMessages(ctx, parent.ID, teacherID, studentID)
}

type SendThreadMessageInput struct {
	Subject        string  `json:"subject"`
	Body           string  `json:"body"`
	ClassID        *string `json:"classId"`
	AttachmentKey  *string `json:"attachmentKey"`
	AttachmentName *string `json:"attachmentName"`
	AttachmentMime *string `json:"attachmentMime"`
	AttachmentSize *int64  `json:"attachmentSize"`
}

func validateMessageAttachment(key *string) (*string, error) {
	if key == nil || strings.TrimSpace(*key) == "" {
		return nil, nil
	}
	k := strings.TrimSpace(*key)
	if !strings.HasPrefix(k, "messages/") || strings.Contains(k, "..") {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "Invalid message attachment key")
	}
	return &k, nil
}

func (s *CommunicationService) SendParentThreadMessage(
	ctx context.Context,
	parent *auth.AuthUser,
	studentID, teacherID string,
	in SendThreadMessageInput,
) (repository.HomeSchoolThreadMessage, error) {
	if err := s.ensureParentLinked(ctx, parent, studentID); err != nil {
		return repository.HomeSchoolThreadMessage{}, err
	}
	eligible, err := s.repo.GetEligibleTeachersForStudent(ctx, studentID)
	if err != nil {
		return repository.HomeSchoolThreadMessage{}, err
	}
	var matchedClassID string
	for _, t := range eligible {
		if t.TeacherID == teacherID {
			matchedClassID = t.ClassID
			break
		}
	}
	if matchedClassID == "" {
		return repository.HomeSchoolThreadMessage{}, apierror.Forbidden("FORBIDDEN", "You can only message teachers of classes your bound child is enrolled in")
	}

	attachKey, err := validateMessageAttachment(in.AttachmentKey)
	if err != nil {
		return repository.HomeSchoolThreadMessage{}, err
	}
	body := strings.TrimSpace(in.Body)
	if body == "" && attachKey == nil {
		return repository.HomeSchoolThreadMessage{}, apierror.BadRequest("VALIDATION_ERROR", "Message body or attachment is required")
	}
	subject := strings.TrimSpace(in.Subject)
	cid := matchedClassID
	if in.ClassID != nil && strings.TrimSpace(*in.ClassID) != "" {
		cid = strings.TrimSpace(*in.ClassID)
	}
	sid := studentID
	msg, err := s.repo.InsertMessage(ctx, parent, &cid, &sid, teacherID, subject, body, attachKey, in.AttachmentName, in.AttachmentMime, in.AttachmentSize)
	if err != nil {
		return repository.HomeSchoolThreadMessage{}, err
	}

	notifBody := body
	notifBodyEn := body
	if notifBody == "" && in.AttachmentName != nil {
		notifBody = "[附件] " + *in.AttachmentName
		notifBodyEn = "[Attachment] " + *in.AttachmentName
	}
	senderNameEn := parent.DisplayNameEn
	if strings.TrimSpace(senderNameEn) == "" {
		senderNameEn = parent.DisplayName
	}
	msgID := msg.ID
	repository.DispatchNotifications(ctx, s.repo.Pool(), []repository.NotificationInput{{
		SchoolID: parent.SchoolID, UserID: teacherID, Role: "teacher",
		Category: "message", Severity: "info",
		Title: "新家校私信：" + parent.DisplayName, TitleEn: "New Parent Message: " + senderNameEn,
		Body: notifBody, BodyEn: notifBodyEn,
		TargetView: "messages", TargetEntityID: &msgID,
	}})
	return msg, nil
}

func (s *CommunicationService) ListTeacherThreads(ctx context.Context, teacher *auth.AuthUser, classFilter string) (repository.TeacherThreadsResponse, error) {
	return s.repo.ListTeacherThreads(ctx, teacher, classFilter)
}

func (s *CommunicationService) ensureTeacherCanMessageParent(ctx context.Context, teacher *auth.AuthUser, studentID, parentID string) (string, error) {
	linked, err := s.authRepo.IsParentLinkedToStudent(ctx, parentID, studentID)
	if err != nil {
		return "", err
	}
	if !linked {
		return "", apierror.Forbidden("FORBIDDEN", "Parent is not linked to this student")
	}
	teaches, err := s.classRepo.IsTeacherOfStudent(ctx, teacher, studentID)
	if err != nil {
		return "", err
	}
	if !teaches {
		return "", apierror.Forbidden("FORBIDDEN", "You do not teach any class containing this student")
	}
	var cid string
	_ = s.repo.Pool().QueryRow(
		ctx,
		`SELECT ce.class_id FROM class_enrollments ce WHERE ce.student_user_id = $1 LIMIT 1`,
		studentID,
	).Scan(&cid)
	return cid, nil
}

func (s *CommunicationService) GetTeacherThreadMessages(ctx context.Context, teacher *auth.AuthUser, studentID, parentID string) (repository.ThreadMessagesResponse, error) {
	if _, err := s.ensureTeacherCanMessageParent(ctx, teacher, studentID, parentID); err != nil {
		return repository.ThreadMessagesResponse{}, err
	}
	return s.repo.FetchAndMarkThreadMessages(ctx, teacher.ID, parentID, studentID)
}

func (s *CommunicationService) SendTeacherThreadMessage(
	ctx context.Context,
	teacher *auth.AuthUser,
	studentID, parentID string,
	in SendThreadMessageInput,
) (repository.HomeSchoolThreadMessage, error) {
	cid, err := s.ensureTeacherCanMessageParent(ctx, teacher, studentID, parentID)
	if err != nil {
		return repository.HomeSchoolThreadMessage{}, err
	}
	attachKey, err := validateMessageAttachment(in.AttachmentKey)
	if err != nil {
		return repository.HomeSchoolThreadMessage{}, err
	}
	body := strings.TrimSpace(in.Body)
	if body == "" && attachKey == nil {
		return repository.HomeSchoolThreadMessage{}, apierror.BadRequest("VALIDATION_ERROR", "Message body or attachment is required")
	}
	subject := strings.TrimSpace(in.Subject)
	if in.ClassID != nil && strings.TrimSpace(*in.ClassID) != "" {
		cid = strings.TrimSpace(*in.ClassID)
	}
	var cidPtr *string
	if cid != "" {
		cidPtr = &cid
	}
	sid := studentID
	msg, err := s.repo.InsertMessage(ctx, teacher, cidPtr, &sid, parentID, subject, body, attachKey, in.AttachmentName, in.AttachmentMime, in.AttachmentSize)
	if err != nil {
		return repository.HomeSchoolThreadMessage{}, err
	}

	notifBody := body
	notifBodyEn := body
	if notifBody == "" && in.AttachmentName != nil {
		notifBody = "[附件] " + *in.AttachmentName
		notifBodyEn = "[Attachment] " + *in.AttachmentName
	}
	teacherNameEn := teacher.DisplayNameEn
	if strings.TrimSpace(teacherNameEn) == "" {
		teacherNameEn = teacher.DisplayName
	}
	msgID := msg.ID
	repository.DispatchNotifications(ctx, s.repo.Pool(), []repository.NotificationInput{{
		SchoolID: teacher.SchoolID, UserID: parentID, Role: "parent",
		Category: "message", Severity: "info",
		Title: "教师私信：" + teacher.DisplayName, TitleEn: "Teacher Message: " + teacherNameEn,
		Body: notifBody, BodyEn: notifBodyEn,
		TargetView: "communication", TargetEntityID: &msgID, ChildStudentID: &sid,
	}})
	return msg, nil
}

type DirectMessageInput struct {
	RecipientID string  `json:"recipientId"`
	StudentID   *string `json:"studentId"`
	Subject     string  `json:"subject"`
	Body        string  `json:"body"`
}

func (s *CommunicationService) SendDirectMessage(ctx context.Context, sender *auth.AuthUser, in DirectMessageInput) (repository.HomeSchoolThreadMessage, error) {
	if sender == nil {
		return repository.HomeSchoolThreadMessage{}, apierror.Unauthorized("UNAUTHORIZED", "Authentication required")
	}
	subject := strings.TrimSpace(in.Subject)
	body := strings.TrimSpace(in.Body)
	if subject == "" || body == "" {
		return repository.HomeSchoolThreadMessage{}, apierror.BadRequest("VALIDATION_ERROR", "Subject and body are required")
	}
	recipientID := strings.TrimSpace(in.RecipientID)
	if recipientID == "" {
		return repository.HomeSchoolThreadMessage{}, apierror.BadRequest("VALIDATION_ERROR", "recipientId is required")
	}
	var studentIDPtr *string
	if in.StudentID != nil && strings.TrimSpace(*in.StudentID) != "" {
		sid := strings.TrimSpace(*in.StudentID)
		studentIDPtr = &sid
	}
	if sender.Role == "parent" && studentIDPtr != nil {
		if err := s.ensureParentLinked(ctx, sender, *studentIDPtr); err != nil {
			return repository.HomeSchoolThreadMessage{}, err
		}
	}

	recipient, err := s.authRepo.FindActiveUserByID(ctx, recipientID)
	if err != nil {
		return repository.HomeSchoolThreadMessage{}, apierror.Internal("Failed to verify message recipient")
	}
	if recipient == nil || recipient.SchoolID != sender.SchoolID {
		return repository.HomeSchoolThreadMessage{}, apierror.Forbidden("FORBIDDEN", "Not authorized to message this user")
	}

	allowed, err := s.canSendDirectMessage(ctx, sender, recipient, studentIDPtr)
	if err != nil {
		return repository.HomeSchoolThreadMessage{}, err
	}
	if !allowed {
		return repository.HomeSchoolThreadMessage{}, apierror.Forbidden("FORBIDDEN", "Not authorized to message this user")
	}

	return s.repo.InsertMessage(ctx, sender, nil, studentIDPtr, recipientID, subject, body, nil, nil, nil, nil)
}

func (s *CommunicationService) isTeacherOfStudentInSchool(ctx context.Context, schoolID, teacherID, studentID string) (bool, error) {
	pool := s.repo.Pool()
	if err := repository.RequirePool(pool); err != nil {
		return false, err
	}
	var found int
	err := pool.QueryRow(
		ctx,
		`SELECT 1
		 FROM class_enrollments ce
		 JOIN grades_classes gc ON gc.id = ce.class_id
		 LEFT JOIN subjects_courses sc ON sc.class_id = gc.id AND sc.teacher_user_id = $2
		 WHERE ce.student_user_id = $1
		   AND gc.school_id = $3
		   AND (gc.homeroom_teacher_id = $2 OR sc.teacher_user_id = $2)
		 LIMIT 1`,
		studentID, teacherID, schoolID,
	).Scan(&found)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, apierror.Internal("Failed to verify teaching relationship")
	}
	return true, nil
}

func (s *CommunicationService) isTeacherOfParentInSchool(ctx context.Context, schoolID, teacherID, parentID string, studentID *string) (bool, error) {
	pool := s.repo.Pool()
	if err := repository.RequirePool(pool); err != nil {
		return false, err
	}
	var (
		found int
		err   error
	)
	if studentID != nil && *studentID != "" {
		err = pool.QueryRow(
			ctx,
			`SELECT 1
			 FROM parent_student_links psl
			 JOIN class_enrollments ce ON ce.student_user_id = psl.student_user_id
			 JOIN grades_classes gc ON gc.id = ce.class_id
			 LEFT JOIN subjects_courses sc ON sc.class_id = gc.id AND sc.teacher_user_id = $2
			 WHERE psl.parent_user_id = $1
			   AND psl.student_user_id = $4
			   AND gc.school_id = $3
			   AND (gc.homeroom_teacher_id = $2 OR sc.teacher_user_id = $2)
			 LIMIT 1`,
			parentID, teacherID, schoolID, *studentID,
		).Scan(&found)
	} else {
		err = pool.QueryRow(
			ctx,
			`SELECT 1
			 FROM parent_student_links psl
			 JOIN class_enrollments ce ON ce.student_user_id = psl.student_user_id
			 JOIN grades_classes gc ON gc.id = ce.class_id
			 LEFT JOIN subjects_courses sc ON sc.class_id = gc.id AND sc.teacher_user_id = $2
			 WHERE psl.parent_user_id = $1
			   AND gc.school_id = $3
			   AND (gc.homeroom_teacher_id = $2 OR sc.teacher_user_id = $2)
			 LIMIT 1`,
			parentID, teacherID, schoolID,
		).Scan(&found)
	}
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, apierror.Internal("Failed to verify home-school relationship")
	}
	return true, nil
}

func (s *CommunicationService) canSendDirectMessage(
	ctx context.Context,
	sender *auth.AuthUser,
	recipient *auth.AuthUser,
	studentID *string,
) (bool, error) {
	if sender == nil || recipient == nil || sender.SchoolID == "" || sender.SchoolID != recipient.SchoolID {
		return false, nil
	}
	// Same-school admin can message any same-school user, and any same-school user can message a same-school admin.
	if sender.Role == "admin" || recipient.Role == "admin" {
		return true, nil
	}

	switch sender.Role {
	case "teacher":
		switch recipient.Role {
		case "teacher":
			return true, nil
		case "student":
			if studentID != nil && *studentID != recipient.ID {
				return false, nil
			}
			return s.isTeacherOfStudentInSchool(ctx, sender.SchoolID, sender.ID, recipient.ID)
		case "parent":
			return s.isTeacherOfParentInSchool(ctx, sender.SchoolID, sender.ID, recipient.ID, studentID)
		default:
			return false, nil
		}

	case "student":
		if recipient.Role != "teacher" {
			return false, nil
		}
		if studentID != nil && *studentID != sender.ID {
			return false, nil
		}
		return s.isTeacherOfStudentInSchool(ctx, sender.SchoolID, recipient.ID, sender.ID)

	case "parent":
		if recipient.Role != "teacher" {
			return false, nil
		}
		return s.isTeacherOfParentInSchool(ctx, sender.SchoolID, recipient.ID, sender.ID, studentID)

	default:
		return false, nil
	}
}

func (s *CommunicationService) RecallMessage(ctx context.Context, user *auth.AuthUser, messageID string) (map[string]any, error) {
	id, recalledAt, err := s.repo.RecallMessage(ctx, user.ID, messageID)
	if err != nil {
		return nil, err
	}
	return map[string]any{
		"id":         id,
		"recalledAt": recalledAt,
		"recalledBy": user.ID,
	}, nil
}

// ==================== Parent Child Overview, Hub & Weekly Reports ====================

func (s *CommunicationService) ListWeeklyReports(ctx context.Context, parent *auth.AuthUser, studentID string) ([]repository.ParentWeeklyReportItem, error) {
	if err := s.ensureParentLinked(ctx, parent, studentID); err != nil {
		return nil, err
	}
	return s.repo.ListWeeklyReports(ctx, parent.ID, studentID)
}

func (s *CommunicationService) GetWeeklyReport(ctx context.Context, parent *auth.AuthUser, studentID, reportID string) (*repository.ParentWeeklyReportItem, error) {
	if err := s.ensureParentLinked(ctx, parent, studentID); err != nil {
		return nil, err
	}
	return s.repo.GetWeeklyReport(ctx, parent.ID, studentID, reportID)
}

func (s *CommunicationService) GetChildHub(ctx context.Context, parent *auth.AuthUser, studentID string) (map[string]any, error) {
	if parent.Role != "parent" {
		return nil, apierror.Forbidden("FORBIDDEN", "Only parents can access this resource")
	}
	pool := s.repo.Pool()
	if err := repository.RequirePool(pool); err != nil {
		return nil, err
	}

	// Hop 1: Single query verifying parent-student link AND loading child profile
	var (
		displayName, displayNameEn, relationship string
	)
	err := pool.QueryRow(
		ctx,
		`SELECT u.display_name, u.display_name_en, psl.relationship
		 FROM parent_student_links psl
		 JOIN users u ON u.id = psl.student_user_id
		 WHERE psl.parent_user_id = $1 AND psl.student_user_id = $2 LIMIT 1`,
		parent.ID, studentID,
	).Scan(&displayName, &displayNameEn, &relationship)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, apierror.Forbidden("FORBIDDEN", "You are not linked to this student")
		}
		return nil, apierror.Internal("Failed to load child profile")
	}

	// Hop 2 (Wave 1): Independent student-scoped queries (max 4 concurrent connections)
	type mistakeCountRow struct {
		subject       string
		masteryStatus string
		count         int
	}
	type weakMistakeRow struct {
		id             string
		subject        string
		knowledgePoint string
		masteryStatus  string
		errorReason    string
	}

	var (
		enrolledClasses    = make([]map[string]any, 0)
		classIDs           = make([]string, 0)
		primaryClassName   = "未分班"
		primaryClassNameEn = "Unassigned"

		attRecords = make([]map[string]any, 0)
		present    = 0
		late       = 0
		absent     = 0
		excused    = 0

		mistakeCountRows = make([]mistakeCountRow, 0)
		weakMistakeRows  = make([]weakMistakeRow, 0)
	)

	wave1, wave1Ctx := errgroup.WithContext(ctx)

	// Enrolled classes (required for Wave 2 classIDs)
	wave1.Go(func() error {
		cRows, err := pool.Query(
			wave1Ctx,
			`SELECT gc.id, gc.stage, gc.grade_level, gc.class_name, gc.class_name_en, gc.subject,
			        gc.academic_year, gc.homeroom_teacher_id,
			        (SELECT COUNT(*) FROM class_enrollments ce2 WHERE ce2.class_id = gc.id)
			 FROM class_enrollments ce
			 JOIN grades_classes gc ON gc.id = ce.class_id
			 WHERE ce.student_user_id = $1
			 ORDER BY gc.grade_level ASC, gc.class_name ASC`,
			studentID,
		)
		if err != nil {
			return apierror.Internal("Failed to load enrolled classes")
		}
		defer cRows.Close()
		localClasses := make([]map[string]any, 0)
		localIDs := make([]string, 0)
		localPrimaryZh := "未分班"
		localPrimaryEn := "Unassigned"
		for cRows.Next() {
			var (
				id, stage, cname, cnameEn, subj, ay string
				gradeLevel, sCount                  int
				homeroomID                          *string
			)
			if cRows.Scan(&id, &stage, &gradeLevel, &cname, &cnameEn, &subj, &ay, &homeroomID, &sCount) == nil {
				if len(localClasses) == 0 {
					localPrimaryZh = cname
					localPrimaryEn = cnameEn
				}
				localIDs = append(localIDs, id)
				localClasses = append(localClasses, map[string]any{
					"id": id, "stage": stage, "gradeLevel": gradeLevel,
					"className": cname, "classNameEn": cnameEn, "subject": subj,
					"academicYear": ay, "homeroomTeacherId": homeroomID, "studentCount": sCount,
				})
			}
		}
		enrolledClasses = localClasses
		classIDs = localIDs
		primaryClassName = localPrimaryZh
		primaryClassNameEn = localPrimaryEn
		return nil
	})

	// Attendance records (degrade to empty on error)
	wave1.Go(func() error {
		localRecords := make([]map[string]any, 0)
		lp, ll, la, le := 0, 0, 0, 0
		aRows, err := pool.Query(
			wave1Ctx,
			`SELECT id, class_id, record_date, status, note_zh, note_en
			 FROM attendance_records WHERE student_user_id = $1 ORDER BY record_date DESC LIMIT 30`,
			studentID,
		)
		if err == nil {
			for aRows.Next() {
				var id, cid, rdate, status, nzh, nen string
				if aRows.Scan(&id, &cid, &rdate, &status, &nzh, &nen) == nil {
					switch status {
					case "present":
						lp++
					case "late":
						ll++
					case "absent":
						la++
					case "excused":
						le++
					}
					localRecords = append(localRecords, map[string]any{
						"id": id, "classId": cid, "studentId": studentID,
						"studentName": displayName, "studentNameEn": displayNameEn,
						"recordDate": rdate, "status": status, "noteZh": nzh, "noteEn": nen,
					})
				}
			}
			aRows.Close()
		}
		attRecords = localRecords
		present, late, absent, excused = lp, ll, la, le
		return nil
	})

	// Mistakes summary counts (degrade to empty on error)
	wave1.Go(func() error {
		localRows := make([]mistakeCountRow, 0)
		mRows, err := pool.Query(
			wave1Ctx,
			`SELECT subject, mastery_status, COUNT(*) FROM student_mistakes WHERE student_user_id = $1 GROUP BY subject, mastery_status`,
			studentID,
		)
		if err == nil {
			for mRows.Next() {
				var r mistakeCountRow
				if mRows.Scan(&r.subject, &r.masteryStatus, &r.count) == nil {
					localRows = append(localRows, r)
				}
			}
			mRows.Close()
		}
		mistakeCountRows = localRows
		return nil
	})

	// Recent unmastered/reviewing weak items (degrade to empty on error)
	wave1.Go(func() error {
		localWeak := make([]weakMistakeRow, 0)
		wRows, err := pool.Query(
			wave1Ctx,
			`SELECT id, subject, knowledge_point, mastery_status, error_reason
			 FROM student_mistakes
			 WHERE student_user_id = $1 AND mastery_status IN ('unmastered', 'reviewing')
			 ORDER BY updated_at DESC, created_at DESC`,
			studentID,
		)
		if err == nil {
			for wRows.Next() {
				var r weakMistakeRow
				if wRows.Scan(&r.id, &r.subject, &r.knowledgePoint, &r.masteryStatus, &r.errorReason) == nil {
					localWeak = append(localWeak, r)
				}
			}
			wRows.Close()
		}
		weakMistakeRows = localWeak
		return nil
	})

	if err := wave1.Wait(); err != nil {
		return nil, err
	}

	attMetrics := ComputeParentAttendanceMetrics(present, late, absent, excused)

	// Merge Wave 1 mistake counts and weak items sequentially (no concurrent map writes)
	mastered, reviewing, unmastered := 0, 0, 0
	type subjBreakdown struct {
		Subject    string           `json:"subject"`
		Total      int              `json:"total"`
		Mastered   int              `json:"mastered"`
		Reviewing  int              `json:"reviewing"`
		Unmastered int              `json:"unmastered"`
		WeakItems  []map[string]any `json:"weakItems"`
	}
	subjMap := make(map[string]*subjBreakdown)
	for _, r := range mistakeCountRows {
		sb, ok := subjMap[r.subject]
		if !ok {
			sb = &subjBreakdown{Subject: r.subject, WeakItems: make([]map[string]any, 0)}
			subjMap[r.subject] = sb
		}
		sb.Total += r.count
		switch r.masteryStatus {
		case "mastered":
			mastered += r.count
			sb.Mastered += r.count
		case "reviewing":
			reviewing += r.count
			sb.Reviewing += r.count
		default:
			unmastered += r.count
			sb.Unmastered += r.count
		}
	}
	const maxWeakItemsPerSubject = 10
	for _, r := range weakMistakeRows {
		sb, ok := subjMap[r.subject]
		if !ok {
			sb = &subjBreakdown{Subject: r.subject, WeakItems: make([]map[string]any, 0)}
			subjMap[r.subject] = sb
		}
		if len(sb.WeakItems) < maxWeakItemsPerSubject {
			sb.WeakItems = append(sb.WeakItems, map[string]any{
				"id":             r.id,
				"knowledgePoint": r.knowledgePoint,
				"masteryStatus":  r.masteryStatus,
				"errorReason":    r.errorReason,
			})
		}
	}
	bySubject := make([]*subjBreakdown, 0, len(subjMap))
	for _, sb := range subjMap {
		bySubject = append(bySubject, sb)
	}
	sort.Slice(bySubject, func(i, j int) bool { return bySubject[i].Subject < bySubject[j].Subject })
	mistakesTotal := mastered + reviewing + unmastered
	masteryRate := 100
	if mistakesTotal > 0 {
		masteryRate = (mastered * 100) / mistakesTotal
	}

	// Hop 3 (Wave 2): Class-dependent queries (assignments, announcements, timetable)
	var (
		assignments    = make([]map[string]any, 0)
		completedCount = 0
		gradedCount    = 0
		pendingCount   = 0
		returnedCount  = 0
		scoreItems     = make([]NormalizedScoreItem, 0)

		announcements = make([]repository.AnnouncementItem, 0)
		timetable     = make([]map[string]any, 0)
	)

	wave2, wave2Ctx := errgroup.WithContext(ctx)

	// Assignments + submissions (degrade to empty on error)
	if len(classIDs) > 0 {
		wave2.Go(func() error {
			localAsgs := make([]map[string]any, 0)
			lc, lg, lp, lr := 0, 0, 0, 0
			localScores := make([]NormalizedScoreItem, 0)
			asgRows, err := pool.Query(
				wave2Ctx,
				`SELECT a.id, a.class_id, a.course_id, a.title_zh, a.title_en, a.assignment_type,
				        a.due_at, a.max_score, a.status, gc.class_name, gc.class_name_en,
				        sc.name_zh, sc.name_en,
				        s.status, s.score, s.feedback, s.ai_suggested_score, s.ai_feedback_json,
				        s.submitted_at, s.graded_at
				 FROM assignments a
				 JOIN grades_classes gc ON gc.id = a.class_id
				 LEFT JOIN subjects_courses sc ON sc.id = a.course_id
				 LEFT JOIN submissions s ON s.assignment_id = a.id AND s.student_user_id = $1
				 WHERE a.class_id = ANY($2) AND a.status != 'draft'
				   AND (a.publish_at IS NULL OR a.publish_at <= NOW())
				 ORDER BY a.due_at DESC LIMIT 40`,
				studentID, classIDs,
			)
			if err == nil {
				for asgRows.Next() {
					var (
						id, cid, courseID, tzh, ten, atype, status, cname, cnameEn string
						dueAt                                                      time.Time
						maxScore                                                   int
						cnzh, cnen, subStatus, feedback, aiFBJSON                  *string
						score, aiSuggested                                         *float64
						subAt, gradAt                                              *time.Time
					)
					if asgRows.Scan(
						&id, &cid, &courseID, &tzh, &ten, &atype, &dueAt, &maxScore, &status,
						&cname, &cnameEn, &cnzh, &cnen,
						&subStatus, &score, &feedback, &aiSuggested, &aiFBJSON, &subAt, &gradAt,
					) == nil {
						st := "pending"
						if subStatus != nil && *subStatus != "" {
							st = *subStatus
						}
						switch st {
						case "submitted", "graded", "late":
							lc++
						case "returned":
							lr++
						case "pending":
							lp++
						}
						if score != nil {
							lg++
							scoreCopy := *score
							localScores = append(localScores, NormalizedScoreItem{
								Score:    &scoreCopy,
								MaxScore: maxScore,
							})
						}
						var aiFB any
						if aiFBJSON != nil && *aiFBJSON != "" {
							_ = json.Unmarshal([]byte(*aiFBJSON), &aiFB)
						}
						courseNameZh := cname
						if cnzh != nil && *cnzh != "" {
							courseNameZh = *cnzh
						}
						courseNameEn := cnameEn
						if cnen != nil && *cnen != "" {
							courseNameEn = *cnen
						}
						localAsgs = append(localAsgs, map[string]any{
							"id": id, "classId": cid, "className": cname, "classNameEn": cnameEn,
							"courseId": courseID, "courseNameZh": courseNameZh, "courseNameEn": courseNameEn,
							"titleZh": tzh, "titleEn": ten, "assignmentType": atype,
							"dueAt": repository.FormatISO(dueAt), "maxScore": maxScore, "status": status,
							"submissionStatus": st, "score": score, "feedback": feedback,
							"aiSuggestedScore": aiSuggested, "aiFeedback": aiFB,
							"submittedAt": repository.FormatISOPtr(subAt), "gradedAt": repository.FormatISOPtr(gradAt),
						})
					}
				}
				asgRows.Close()
			}
			assignments = localAsgs
			completedCount, gradedCount, pendingCount, returnedCount = lc, lg, lp, lr
			scoreItems = localScores
			return nil
		})
	}

	// Announcements filtered strictly by current child's enrolled classIDs + school-wide (class_id IS NULL)
	wave2.Go(func() error {
		localAnns, _ := s.repo.ListAnnouncementsForClasses(wave2Ctx, parent, classIDs)
		if localAnns == nil {
			localAnns = make([]repository.AnnouncementItem, 0)
		}
		announcements = localAnns
		return nil
	})

	// Timetable (degrade to empty on error)
	if len(classIDs) > 0 {
		wave2.Go(func() error {
			localTT := make([]map[string]any, 0)
			ttRows, err := pool.Query(
				wave2Ctx,
				`SELECT ts.id, ts.class_id, ts.teacher_user_id, ts.day_of_week, ts.period_label,
				        ts.start_time, ts.end_time, ts.subject, ts.room, ts.note,
				        gc.class_name, gc.class_name_en
				 FROM class_timetable_slots ts
				 JOIN grades_classes gc ON gc.id = ts.class_id
				 WHERE ts.class_id = ANY($1)
				 ORDER BY ts.start_time ASC`,
				classIDs,
			)
			if err == nil {
				for ttRows.Next() {
					var id, cid, tid, dow, pl, st, et, subj, room, note, cn, cne string
					if ttRows.Scan(&id, &cid, &tid, &dow, &pl, &st, &et, &subj, &room, &note, &cn, &cne) == nil {
						localTT = append(localTT, map[string]any{
							"id": id, "classId": cid, "teacherUserId": tid, "dayOfWeek": dow,
							"periodLabel": pl, "startTime": st, "endTime": et, "subject": subj,
							"room": room, "note": note, "className": cn, "classNameEn": cne,
						})
					}
				}
				ttRows.Close()
			}
			timetable = localTT
			return nil
		})
	}

	_ = wave2.Wait()
	avgScore := ComputeNormalizedAverageScore(scoreItems)

	// Unified chronological timeline (attendance, graded/returned assignments, announcements)
	timeline := make([]map[string]any, 0)
	for i := 0; i < len(attRecords) && i < 10; i++ {
		att := attRecords[i]
		attStatus := att["status"].(string)
		badgeZh, badgeEn, tone := "正常到校", "Present", "emerald"
		var actionHint any
		switch attStatus {
		case "late":
			badgeZh, badgeEn, tone = "迟到", "Late", "amber"
			actionHint = "late"
		case "absent":
			badgeZh, badgeEn, tone = "缺勤", "Absent", "rose"
			actionHint = "absent"
		case "excused":
			badgeZh, badgeEn, tone = "已请假", "Excused", "slate"
		}
		detailZh := att["noteZh"].(string)
		if detailZh == "" {
			detailZh = fmt.Sprintf("%s 考勤状态：%s", att["recordDate"].(string), badgeZh)
		}
		detailEn := att["noteEn"].(string)
		if detailEn == "" {
			detailEn = fmt.Sprintf("Attendance on %s: %s", att["recordDate"].(string), badgeEn)
		}
		ev := map[string]any{
			"id":        "tl_att_" + att["id"].(string),
			"type":      "attendance",
			"timestamp": att["recordDate"].(string) + "T08:00:00.000Z",
			"titleZh":   "考勤记录：" + badgeZh,
			"titleEn":   "Attendance: " + badgeEn,
			"detailZh":  detailZh,
			"detailEn":  detailEn,
			"badgeZh":   badgeZh,
			"badgeEn":   badgeEn,
			"tone":      tone,
			"classId":   att["classId"],
		}
		if actionHint != nil {
			ev["actionHint"] = actionHint
		}
		timeline = append(timeline, ev)
	}
	asgAdded := 0
	for _, asg := range assignments {
		if asgAdded >= 10 {
			break
		}
		subSt, _ := asg["submissionStatus"].(string)
		scorePtr, _ := asg["score"].(*float64)
		if subSt != "returned" && scorePtr == nil {
			continue
		}
		ts, _ := asg["dueAt"].(string)
		if gAt, ok := asg["gradedAt"].(*string); ok && gAt != nil && *gAt != "" {
			ts = *gAt
		} else if sAt, ok := asg["submittedAt"].(*string); ok && sAt != nil && *sAt != "" {
			ts = *sAt
		}
		titleZh, _ := asg["titleZh"].(string)
		titleEn, _ := asg["titleEn"].(string)
		courseZh, _ := asg["courseNameZh"].(string)
		courseEn, _ := asg["courseNameEn"].(string)
		maxSc, _ := asg["maxScore"].(int)
		fbStr := ""
		if fbPtr, ok := asg["feedback"].(*string); ok && fbPtr != nil {
			fbStr = strings.TrimSpace(*fbPtr)
		}
		if subSt == "returned" {
			detailZh := fbStr
			if detailZh == "" {
				detailZh = fmt.Sprintf("%s作业已退回订正，请在家陪伴孩子核对后重新提交。", courseZh)
			}
			detailEn := fbStr
			if detailEn == "" {
				detailEn = fmt.Sprintf("%s assignment was returned for revision.", courseEn)
			}
			timeline = append(timeline, map[string]any{
				"id":        "tl_asg_" + asg["id"].(string),
				"type":      "grade",
				"timestamp": ts,
				"titleZh":   titleZh,
				"titleEn":   titleEn,
				"detailZh":  detailZh,
				"detailEn":  detailEn,
				"badgeZh":   "待订正",
				"badgeEn":   "Needs Revision",
				"tone":      "amber",
				"classId":   asg["classId"],
				"subject":   courseZh,
			})
			asgAdded++
			continue
		}
		if scorePtr != nil {
			badge := fmt.Sprintf("%.0f/%d", *scorePtr, maxSc)
			detailZh := fbStr
			if detailZh == "" {
				detailZh = fmt.Sprintf("%s已完成批改，得分 %s。", courseZh, badge)
			}
			detailEn := fbStr
			if detailEn == "" {
				detailEn = fmt.Sprintf("%s graded: %s.", courseEn, badge)
			}
			timeline = append(timeline, map[string]any{
				"id":        "tl_asg_" + asg["id"].(string),
				"type":      "grade",
				"timestamp": ts,
				"titleZh":   titleZh,
				"titleEn":   titleEn,
				"detailZh":  detailZh,
				"detailEn":  detailEn,
				"badgeZh":   badge,
				"badgeEn":   badge,
				"tone":      "emerald",
				"classId":   asg["classId"],
				"subject":   courseZh,
			})
			asgAdded++
		}
	}
	for i := 0; i < len(announcements) && i < 10; i++ {
		ann := announcements[i]
		badgeZh, badgeEn, tone := "校园公告", "Notice", "indigo"
		if ann.Priority == "urgent" {
			badgeZh, badgeEn, tone = "重要提醒", "Important", "amber"
		}
		timeline = append(timeline, map[string]any{
			"id":               "tl_ann_" + ann.ID,
			"type":             "announcement",
			"timestamp":        ann.PublishedAt,
			"titleZh":          ann.TitleZh,
			"titleEn":          ann.TitleEn,
			"detailZh":         ann.BodyZh,
			"detailEn":         ann.BodyEn,
			"badgeZh":          badgeZh,
			"badgeEn":          badgeEn,
			"tone":             tone,
			"announcementId":   ann.ID,
			"acknowledgedByMe": ann.AcknowledgedByMe,
			"acknowledgedAt":   ann.AcknowledgedAt,
		})
	}
	sort.Slice(timeline, func(i, j int) bool {
		return timeline[i]["timestamp"].(string) > timeline[j]["timestamp"].(string)
	})

	return map[string]any{
		"child": map[string]any{
			"studentId":     studentID,
			"displayName":   displayName,
			"displayNameEn": displayNameEn,
			"relationship":  relationship,
			"className":     primaryClassName,
			"classNameEn":   primaryClassNameEn,
		},
		"enrolledClasses": enrolledClasses,
		"attendanceSummary": map[string]any{
			"total":          attMetrics.Total,
			"present":        attMetrics.Present,
			"late":           attMetrics.Late,
			"absent":         attMetrics.Absent,
			"excused":        attMetrics.Excused,
			"rate":           attMetrics.Rate,
			"absenceCount":   attMetrics.AbsenceCount,
			"excusedDays":    attMetrics.ExcusedDays,
			"unexcusedCount": attMetrics.UnexcusedCount,
			"effectiveTotal": attMetrics.EffectiveTotal,
		},
		"attendanceRecords": attRecords,
		"assignmentSummary": map[string]any{
			"total": len(assignments), "completed": completedCount,
			"graded": gradedCount, "pending": pendingCount, "returned": returnedCount,
			"averageScore": avgScore,
		},
		"assignments": assignments,
		"mistakesSummary": map[string]any{
			"total": mistakesTotal, "mastered": mastered, "reviewing": reviewing,
			"unmastered": unmastered, "masteryRate": masteryRate, "bySubject": bySubject,
		},
		"timetable":     timetable,
		"announcements": announcements,
		"timeline":      timeline,
	}, nil
}

func (s *CommunicationService) GetChildOverview(ctx context.Context, parent *auth.AuthUser, studentID string) (map[string]any, error) {
	hub, err := s.GetChildHub(ctx, parent, studentID)
	if err != nil {
		return nil, err
	}
	// Also fetch recent messages for this student
	pool := s.repo.Pool()
	msgs := make([]map[string]any, 0)
	rows, err := pool.Query(
		ctx,
		`SELECT m.id, m.sender_user_id, su.display_name, m.recipient_user_id, ru.display_name,
		        m.subject, m.body, m.created_at, m.recalled_at
		 FROM home_school_messages m
		 JOIN users su ON su.id = m.sender_user_id
		 JOIN users ru ON ru.id = m.recipient_user_id
		 WHERE m.student_user_id = $1 AND (m.sender_user_id = $2 OR m.recipient_user_id = $2)
		 ORDER BY m.created_at DESC LIMIT 20`,
		studentID, parent.ID,
	)
	if err == nil {
		for rows.Next() {
			var id, sid, sname, rid, rname, subj, body string
			var createdAt time.Time
			var recalledAt *time.Time
			if rows.Scan(&id, &sid, &sname, &rid, &rname, &subj, &body, &createdAt, &recalledAt) == nil {
				if recalledAt != nil {
					subj, body = "", ""
				}
				msgs = append(msgs, map[string]any{
					"id": id, "senderId": sid, "senderName": sname,
					"recipientId": rid, "recipientName": rname,
					"subject": subj, "body": body,
					"createdAt":  repository.FormatISO(createdAt),
					"isRecalled": recalledAt != nil,
				})
			}
		}
		rows.Close()
	}

	return map[string]any{
		"childSummary":  hub["child"],
		"classes":       hub["enrolledClasses"],
		"courses":       make([]any, 0),
		"assignments":   hub["assignments"],
		"attendance":    hub["attendanceRecords"],
		"announcements": hub["announcements"],
		"messages":      msgs,
	}, nil
}
