package service

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/mail"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/storage"
)

var reHHMM = regexp.MustCompile(`^([01]\d|2[0-3]):[0-5]\d$`)

const (
	maxWeakItemsPerSubject = 10

	childHubWeakMistakesTopNQuery = `
		WITH ranked_weak_mistakes AS (
			SELECT id, subject, knowledge_point, mastery_status, error_reason,
			       ROW_NUMBER() OVER (
			           PARTITION BY subject
			           ORDER BY updated_at DESC, created_at DESC, id DESC
			       ) AS rn
			FROM student_mistakes
			WHERE student_user_id = $1
			  AND mastery_status IN ('unmastered', 'reviewing')
		)
		SELECT id, subject, knowledge_point, mastery_status, error_reason
		FROM ranked_weak_mistakes
		WHERE rn <= $2
		ORDER BY subject ASC, rn ASC`
)

type teacherBatchStore interface {
	ReserveMessageBatch(
		ctx context.Context,
		teacher *auth.AuthUser,
		idempotencyKey string,
		subjectTemplate, bodyTemplate, locale string,
		attachKey, attachName, attachMime *string,
		attachSize *int64,
		totalCount int,
	) (repository.MessageBatchRecord, bool, error)
	ListMessageBatchItems(ctx context.Context, batchID string) ([]repository.MessageBatchItemRecord, error)
	LoadTeacherBatchRecipientContext(
		ctx context.Context,
		teacher *auth.AuthUser,
		studentIDs, parentIDs []string,
	) (repository.TeacherBatchRecipientContext, error)
	BulkInsertBatchMessages(
		ctx context.Context,
		sender *auth.AuthUser,
		items []repository.BatchMessageInsert,
		attachKey, attachName, attachMime *string,
		attachSize *int64,
	) ([]string, error)
	FinalizeMessageBatch(
		ctx context.Context,
		batchID string,
		status string,
		sentCount, failedCount int,
		items []repository.MessageBatchItemRecord,
	) (string, error)
	Pool() *pgxpool.Pool
}

type CommunicationService struct {
	repo                  *repository.CommunicationRepository
	classRepo             *repository.ClassRepository
	authRepo              *repository.AuthRepository
	ttRepo                *repository.TimetableRepository
	auditSvc              *AuditService
	voiceTranscriptionSvc *VoiceTranscriptionService
	batchStore            teacherBatchStore
	attachmentFinder      attachmentBindingFinder
	mailer                mail.Mailer
	appBaseURL            string

	errorRecorderMu sync.RWMutex
	errorRecorder   observability.ErrorRecorder

	loopMu    sync.Mutex
	msgCancel context.CancelFunc
	msgDone   chan struct{}
	annCancel context.CancelFunc
	annDone   chan struct{}

	// Optional test hooks for deterministic loop panic & shutdown testing without a live DB pool.
	scheduledMsgSweepFn func(ctx context.Context) (int, error)
	scheduledAnnSweepFn func(ctx context.Context) (int, error)
}

// SetErrorRecorder attaches an optional observability.ErrorRecorder for background loops.
func (s *CommunicationService) SetErrorRecorder(r observability.ErrorRecorder) {
	if s == nil {
		return
	}
	s.errorRecorderMu.Lock()
	s.errorRecorder = r
	s.errorRecorderMu.Unlock()
}

func (s *CommunicationService) getErrorRecorder() observability.ErrorRecorder {
	if s != nil {
		s.errorRecorderMu.RLock()
		rec := s.errorRecorder
		s.errorRecorderMu.RUnlock()
		if rec != nil {
			return rec
		}
	}
	return observability.DefaultErrorRecorder()
}

// SetVoiceTranscriptionService attaches an optional asynchronous voice transcription service.
func (s *CommunicationService) SetVoiceTranscriptionService(svc *VoiceTranscriptionService) {
	if s == nil {
		return
	}
	s.voiceTranscriptionSvc = svc
}

// SetTimetableRepository attaches an optional TimetableRepository for timetable override lookups.
func (s *CommunicationService) SetTimetableRepository(ttRepo *repository.TimetableRepository) {
	if s == nil {
		return
	}
	s.ttRepo = ttRepo
}

func (s *CommunicationService) timetableRepository() *repository.TimetableRepository {
	if s != nil && s.ttRepo != nil {
		return s.ttRepo
	}
	if s != nil && s.repo != nil && s.repo.Pool() != nil {
		return repository.NewTimetableRepository(s.repo.Pool())
	}
	return nil
}

func (s *CommunicationService) attachmentBindingFinder() attachmentBindingFinder {
	if s != nil && s.attachmentFinder != nil {
		return s.attachmentFinder
	}
	if s != nil && s.repo != nil && s.repo.Pool() != nil {
		return repository.NewStorageAuthRepository(s.repo.Pool())
	}
	return nil
}

func NewCommunicationService(
	repo *repository.CommunicationRepository,
	classRepo *repository.ClassRepository,
	authRepo *repository.AuthRepository,
) *CommunicationService {
	return &CommunicationService{repo: repo, classRepo: classRepo, authRepo: authRepo}
}

func (s *CommunicationService) teacherBatchRepo() teacherBatchStore {
	if s.batchStore != nil {
		return s.batchStore
	}
	return s.repo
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

func (s *CommunicationService) GetBadgeSummary(
	ctx context.Context,
	user *auth.AuthUser,
	skipMessages bool,
) (repository.BadgeSummaryResponse, error) {
	return s.repo.GetBadgeSummary(ctx, user, skipMessages)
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
	StudentID                *string `json:"studentId,omitempty"`
	EnableGradeAlerts        *bool   `json:"enableGradeAlerts"`
	GradeThreshold           *int    `json:"gradeThreshold"`
	EnableAssignmentAlerts   *bool   `json:"enableAssignmentAlerts"`
	EnableAnnouncementAlerts *bool   `json:"enableAnnouncementAlerts"`
	EnableAttendanceAlerts   *bool   `json:"enableAttendanceAlerts"`
	EnableMessageAlerts      *bool   `json:"enableMessageAlerts"`
	EnableAgentAlerts        *bool   `json:"enableAgentAlerts"`
	EnableWeeklyEmailSummary *bool   `json:"enableWeeklyEmailSummary"`
	WeeklyEmailFrequency     *string `json:"weeklyEmailFrequency"`
	QuietHoursStart          *string `json:"quietHoursStart"`
	QuietHoursEnd            *string `json:"quietHoursEnd"`
}

func (s *CommunicationService) SetMailer(m mail.Mailer) {
	if s != nil {
		s.mailer = m
	}
}

func (s *CommunicationService) SetAppBaseURL(baseURL string) {
	if s != nil {
		s.appBaseURL = strings.TrimSpace(baseURL)
	}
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
	targetStudentID := ""
	if in.StudentID != nil {
		targetStudentID = strings.TrimSpace(*in.StudentID)
	}
	hasWeeklyEmailUpdate := in.WeeklyEmailFrequency != nil || in.EnableWeeklyEmailSummary != nil
	hasAccountFieldUpdate := in.GradeThreshold != nil ||
		in.QuietHoursStart != nil ||
		in.QuietHoursEnd != nil ||
		in.EnableGradeAlerts != nil ||
		in.EnableAssignmentAlerts != nil ||
		in.EnableAnnouncementAlerts != nil ||
		in.EnableAttendanceAlerts != nil ||
		in.EnableMessageAlerts != nil ||
		in.EnableAgentAlerts != nil

	if targetStudentID != "" && hasWeeklyEmailUpdate {
		if err := s.ensureParentLinked(ctx, user, targetStudentID); err != nil {
			return repository.NotificationPreferences{}, err
		}
		childEnabled, childFreq, err := s.repo.GetParentChildWeeklyEmailSubscription(ctx, user.ID, targetStudentID)
		if err != nil {
			return repository.NotificationPreferences{}, err
		}
		if in.WeeklyEmailFrequency != nil {
			freq := strings.ToLower(strings.TrimSpace(*in.WeeklyEmailFrequency))
			if freq != "off" && freq != "weekly" {
				return repository.NotificationPreferences{}, apierror.BadRequest("VALIDATION_ERROR", "weeklyEmailFrequency must be either 'off' or 'weekly'")
			}
			childFreq = freq
			if in.EnableWeeklyEmailSummary == nil {
				childEnabled = freq == "weekly"
			}
		}
		if in.EnableWeeklyEmailSummary != nil {
			childEnabled = *in.EnableWeeklyEmailSummary
			if in.WeeklyEmailFrequency == nil {
				if childEnabled {
					childFreq = "weekly"
				} else {
					childFreq = "off"
				}
			} else if !childEnabled {
				childFreq = "off"
			} else if childFreq == "off" {
				return repository.NotificationPreferences{}, apierror.BadRequest("VALIDATION_ERROR", "weeklyEmailFrequency must be 'weekly' when enableWeeklyEmailSummary is true")
			}
		}
		savedEnabled, savedFreq, err := s.repo.UpsertParentChildWeeklyEmailSubscription(ctx, user.ID, targetStudentID, childEnabled, childFreq)
		if err != nil {
			return repository.NotificationPreferences{}, err
		}
		if hasAccountFieldUpdate {
			cur, err = s.repo.UpsertNotificationPreferences(ctx, cur)
			if err != nil {
				return repository.NotificationPreferences{}, err
			}
		}
		cur.EnableWeeklyEmailSummary = savedEnabled
		cur.WeeklyEmailFrequency = savedFreq
		return cur, nil
	}

	if in.WeeklyEmailFrequency != nil {
		freq := strings.ToLower(strings.TrimSpace(*in.WeeklyEmailFrequency))
		if freq != "off" && freq != "weekly" {
			return repository.NotificationPreferences{}, apierror.BadRequest("VALIDATION_ERROR", "weeklyEmailFrequency must be either 'off' or 'weekly'")
		}
		cur.WeeklyEmailFrequency = freq
		if in.EnableWeeklyEmailSummary == nil {
			cur.EnableWeeklyEmailSummary = freq == "weekly"
		}
	}
	if in.EnableWeeklyEmailSummary != nil {
		cur.EnableWeeklyEmailSummary = *in.EnableWeeklyEmailSummary
		if in.WeeklyEmailFrequency == nil {
			if cur.EnableWeeklyEmailSummary {
				cur.WeeklyEmailFrequency = "weekly"
			} else {
				cur.WeeklyEmailFrequency = "off"
			}
		} else if !cur.EnableWeeklyEmailSummary {
			cur.WeeklyEmailFrequency = "off"
		} else if cur.WeeklyEmailFrequency == "off" {
			return repository.NotificationPreferences{}, apierror.BadRequest("VALIDATION_ERROR", "weeklyEmailFrequency must be 'weekly' when enableWeeklyEmailSummary is true")
		}
	}
	saved, err := s.repo.UpsertNotificationPreferences(ctx, cur)
	if err != nil {
		return repository.NotificationPreferences{}, err
	}
	if hasWeeklyEmailUpdate && user.Role == "parent" {
		if syncErr := s.repo.SyncParentChildWeeklyEmailSubscriptions(ctx, user.ID, saved.EnableWeeklyEmailSummary, saved.WeeklyEmailFrequency); syncErr != nil {
			return repository.NotificationPreferences{}, syncErr
		}
	}
	return saved, nil
}

// ==================== Announcements ====================

func (s *CommunicationService) ListAnnouncements(ctx context.Context, user *auth.AuthUser, classID string) ([]repository.AnnouncementItem, error) {
	if user != nil && user.IsSandbox {
		if strings.TrimSpace(user.SchoolID) != auth.SandboxSchoolID {
			return nil, apierror.Forbidden("SANDBOX_TENANT_FORBIDDEN", "Sandbox session cannot access non-sandbox school resources")
		}
		return []repository.AnnouncementItem{}, nil
	}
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
	ClassID            *string                `json:"classId"`
	TitleZh            string                 `json:"titleZh"`
	TitleEn            string                 `json:"titleEn"`
	BodyZh             string                 `json:"bodyZh"`
	BodyEn             string                 `json:"bodyEn"`
	Audience           string                 `json:"audience"`
	Priority           string                 `json:"priority"`
	AllowComments      *bool                  `json:"allowComments"`
	AttachmentKey      *string                `json:"attachmentKey"`
	AttachmentName     *string                `json:"attachmentName"`
	AttachmentMime     *string                `json:"attachmentMime"`
	ScheduledPublishAt *string                `json:"scheduledPublishAt"`
	Form               *AnnouncementFormInput `json:"form"`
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

	var attachKey *string
	if in.AttachmentKey != nil && strings.TrimSpace(*in.AttachmentKey) != "" {
		validated, err := validateAttachmentKeyForWrite(ctx, *in.AttachmentKey, attachmentWritePolicy{
			User:              user,
			AllowedCategories: []storage.Category{storage.CategoryAnnouncements},
			EntityType:        repository.AttachmentEntityAnnouncement,
			Finder:            s.attachmentBindingFinder(),
		})
		if err != nil {
			return repository.AnnouncementItem{}, err
		}
		attachKey = &validated
	}

	allowComments := true
	if in.AllowComments != nil {
		allowComments = *in.AllowComments
	}

	var scheduledAt *time.Time
	if in.ScheduledPublishAt != nil && strings.TrimSpace(*in.ScheduledPublishAt) != "" {
		parsed, err := parseISO8601(strings.TrimSpace(*in.ScheduledPublishAt))
		if err != nil {
			return repository.AnnouncementItem{}, apierror.BadRequest("VALIDATION_ERROR", "scheduledPublishAt must be a valid ISO-8601 timestamp")
		}
		t := parsed.UTC()
		if t.After(time.Now().UTC()) {
			scheduledAt = &t
		}
	}

	var normalizedForm *repository.UpsertAnnouncementFormInput
	if in.Form != nil {
		nf, err := normalizeAnnouncementFormInput("", user.SchoolID, titleZh, titleEn, in.Form)
		if err != nil {
			return repository.AnnouncementItem{}, err
		}
		normalizedForm = nf
	}

	created, err := s.repo.CreateAnnouncement(
		ctx, user, classID, titleZh, titleEn, bodyZh, bodyEn, audience, priority,
		allowComments, attachKey, in.AttachmentName, in.AttachmentMime, scheduledAt,
	)
	if err != nil {
		return repository.AnnouncementItem{}, err
	}

	if normalizedForm != nil {
		normalizedForm.AnnouncementID = created.ID
		savedForm, err := s.repo.UpsertAnnouncementForm(ctx, *normalizedForm)
		if err != nil {
			return repository.AnnouncementItem{}, err
		}
		created.Form = savedForm
	}

	// Only dispatch notifications immediately when not scheduled for a future time.
	if !created.IsScheduledPending {
		s.dispatchAnnouncementNotifications(ctx, user, created, classID, audience, priority)
	}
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
		// 按统一班级角色矩阵校验公告协作管理权限（班主任与任课教师可协作管理，助教仅限查看与本人发布）。
		roles, err := s.classRepo.ListTeacherClassRoles(ctx, user, []string{*rec.ClassID})
		if err == nil && repository.CanClassRolePerform(roles[*rec.ClassID], repository.ClassActionAnnouncementManage) {
			return rec, nil
		}
	}
	return nil, apierror.Forbidden("FORBIDDEN", "Not authorized to manage this announcement")
}

type UpdateAnnouncementInput struct {
	TitleZh            *string                `json:"titleZh"`
	TitleEn            *string                `json:"titleEn"`
	BodyZh             *string                `json:"bodyZh"`
	BodyEn             *string                `json:"bodyEn"`
	Audience           *string                `json:"audience"`
	Priority           *string                `json:"priority"`
	AllowComments      *bool                  `json:"allowComments"`
	AttachmentKey      *string                `json:"attachmentKey"`
	AttachmentName     *string                `json:"attachmentName"`
	AttachmentMime     *string                `json:"attachmentMime"`
	ScheduledPublishAt *string                `json:"scheduledPublishAt"`
	Form               *AnnouncementFormInput `json:"form"`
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
		trimmed := strings.TrimSpace(*in.AttachmentKey)
		if trimmed == "" {
			attachKey = nil
		} else {
			validated, err := validateAttachmentKeyForWrite(ctx, trimmed, attachmentWritePolicy{
				User:              user,
				AllowedCategories: []storage.Category{storage.CategoryAnnouncements},
				EntityType:        repository.AttachmentEntityAnnouncement,
				EntityID:          annID,
				ExistingKeys:      nonEmptyStringSlice(rec.AttachmentKey),
				Finder:            s.attachmentBindingFinder(),
			})
			if err != nil {
				return nil, err
			}
			attachKey = &validated
		}
	}
	attachName := rec.AttachmentName
	if in.AttachmentName != nil {
		attachName = in.AttachmentName
	}
	attachMime := rec.AttachmentMime
	if in.AttachmentMime != nil {
		attachMime = in.AttachmentMime
	}

	allowComments := rec.AllowComments
	if in.AllowComments != nil {
		allowComments = *in.AllowComments
	}

	var (
		scheduledAt    *time.Time
		updateSchedule bool
	)
	if in.ScheduledPublishAt != nil {
		updateSchedule = true
		trimmed := strings.TrimSpace(*in.ScheduledPublishAt)
		if trimmed != "" {
			parsed, err := parseISO8601(trimmed)
			if err != nil {
				return nil, apierror.BadRequest("VALIDATION_ERROR", "scheduledPublishAt must be a valid ISO-8601 timestamp")
			}
			t := parsed.UTC()
			if t.After(time.Now().UTC()) {
				scheduledAt = &t
			}
		}
	}

	var normalizedForm *repository.UpsertAnnouncementFormInput
	if in.Form != nil {
		nf, err := normalizeAnnouncementFormInput(annID, rec.SchoolID, titleZh, titleEn, in.Form)
		if err != nil {
			return nil, err
		}
		normalizedForm = nf
	}

	updated, err := s.repo.UpdateAnnouncement(
		ctx, annID, titleZh, titleEn, bodyZh, bodyEn, audience, priority, allowComments,
		attachKey, attachName, attachMime, scheduledAt, updateSchedule,
	)
	if err != nil {
		return nil, err
	}
	if normalizedForm != nil {
		savedForm, err := s.repo.UpsertAnnouncementForm(ctx, *normalizedForm)
		if err != nil {
			return nil, err
		}
		updated.Form = savedForm
	}
	return updated, nil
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
	return s.repo.DeleteAnnouncement(ctx, annID, user.ID)
}

func (s *CommunicationService) AcknowledgeAnnouncement(ctx context.Context, user *auth.AuthUser, annID string) (map[string]any, error) {
	if _, err := s.ensureCanReadAnnouncement(ctx, user, annID); err != nil {
		return nil, err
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

func (s *CommunicationService) GetParentThreadMessages(ctx context.Context, parent *auth.AuthUser, studentID, teacherID string, opts ...repository.ThreadMessagesQueryOptions) (repository.ThreadMessagesResponse, error) {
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
	return s.repo.FetchAndMarkThreadMessages(ctx, parent.ID, teacherID, studentID, opts...)
}

type SendThreadMessageInput struct {
	Subject        string  `json:"subject"`
	Body           string  `json:"body"`
	ClassID        *string `json:"classId"`
	AttachmentKey  *string `json:"attachmentKey"`
	AttachmentName *string `json:"attachmentName"`
	AttachmentMime *string `json:"attachmentMime"`
	AttachmentSize *int64  `json:"attachmentSize"`
	ScheduledAt    *string `json:"scheduledAt"`
}

const maxScheduledMessageHorizon = 7 * 24 * time.Hour

func parseScheduledMessageTime(raw *string, now time.Time) (*time.Time, error) {
	if raw == nil || strings.TrimSpace(*raw) == "" {
		return nil, nil
	}
	trimmed := strings.TrimSpace(*raw)
	parsed, err := time.Parse(time.RFC3339Nano, trimmed)
	if err != nil {
		parsed, err = time.Parse(time.RFC3339, trimmed)
		if err != nil {
			return nil, apierror.BadRequest("VALIDATION_ERROR", "scheduledAt must be a valid RFC3339 timestamp")
		}
	}
	utc := parsed.UTC()
	nowUTC := now.UTC()
	if !utc.After(nowUTC) {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "scheduledAt must be in the future")
	}
	if utc.Sub(nowUTC) > maxScheduledMessageHorizon {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "scheduledAt cannot be more than 7 days in the future")
	}
	return &utc, nil
}

func (s *CommunicationService) dispatchParentMessageNotification(
	ctx context.Context,
	schoolID, senderName, senderNameEn, teacherID, msgID, body string,
	attachName, attachMime *string,
) {
	notifBody := strings.TrimSpace(body)
	notifBodyEn := notifBody
	if notifBody == "" {
		if attachMime != nil && strings.HasPrefix(strings.ToLower(strings.TrimSpace(*attachMime)), "audio/") {
			notifBody = "[语音消息]"
			notifBodyEn = "[Voice message]"
		} else if attachName != nil && strings.TrimSpace(*attachName) != "" {
			notifBody = "[附件] " + *attachName
			notifBodyEn = "[Attachment] " + *attachName
		}
	}
	if strings.TrimSpace(senderNameEn) == "" {
		senderNameEn = senderName
	}
	idCopy := msgID
	repository.DispatchNotifications(ctx, s.repo.Pool(), []repository.NotificationInput{{
		SchoolID: schoolID, UserID: teacherID, Role: "teacher",
		Category: "message", Severity: "info",
		Title: "新家校私信：" + senderName, TitleEn: "New Parent Message: " + senderNameEn,
		Body: notifBody, BodyEn: notifBodyEn,
		TargetView: "messages", TargetEntityID: &idCopy,
	}})
}

func (s *CommunicationService) validateMessageAttachment(
	ctx context.Context,
	user *auth.AuthUser,
	key *string,
	allowSameOwnerReuse bool,
) (*string, error) {
	if key == nil || strings.TrimSpace(*key) == "" {
		return nil, nil
	}
	validated, err := validateAttachmentKeyForWrite(ctx, *key, attachmentWritePolicy{
		User:                user,
		AllowedCategories:   []storage.Category{storage.CategoryMessages},
		EntityType:          repository.AttachmentEntityMessage,
		AllowSameOwnerReuse: allowSameOwnerReuse,
		Finder:              s.attachmentBindingFinder(),
	})
	if err != nil {
		return nil, err
	}
	return &validated, nil
}

func resolveParentMessageClassID(
	eligible []repository.HomeSchoolContactTeacher,
	teacherID string,
	requestedClassID *string,
) (string, error) {
	var matched *repository.HomeSchoolContactTeacher
	for i := range eligible {
		if eligible[i].TeacherID == teacherID {
			matched = &eligible[i]
			break
		}
	}
	if matched == nil || (strings.TrimSpace(matched.ClassID) == "" && len(matched.EligibleClassIDs) == 0) {
		return "", apierror.Forbidden("FORBIDDEN", "You can only message teachers of classes your bound child is enrolled in")
	}

	if requestedClassID == nil || strings.TrimSpace(*requestedClassID) == "" {
		if cid := strings.TrimSpace(matched.ClassID); cid != "" {
			return cid, nil
		}
		return strings.TrimSpace(matched.EligibleClassIDs[0]), nil
	}

	reqClassID := strings.TrimSpace(*requestedClassID)
	if reqClassID == strings.TrimSpace(matched.ClassID) || slices.Contains(matched.EligibleClassIDs, reqClassID) {
		return reqClassID, nil
	}
	return "", apierror.Forbidden("FORBIDDEN", "Specified classId does not belong to a class this teacher teaches for your bound child")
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
	cid, err := resolveParentMessageClassID(eligible, teacherID, in.ClassID)
	if err != nil {
		return repository.HomeSchoolThreadMessage{}, err
	}

	attachKey, err := s.validateMessageAttachment(ctx, parent, in.AttachmentKey, false)
	if err != nil {
		return repository.HomeSchoolThreadMessage{}, err
	}
	body := strings.TrimSpace(in.Body)
	if body == "" && attachKey == nil {
		return repository.HomeSchoolThreadMessage{}, apierror.BadRequest("VALIDATION_ERROR", "Message body or attachment is required")
	}
	scheduledAt, err := parseScheduledMessageTime(in.ScheduledAt, time.Now().UTC())
	if err != nil {
		return repository.HomeSchoolThreadMessage{}, err
	}
	subject := strings.TrimSpace(in.Subject)
	sid := studentID
	msg, err := s.repo.InsertMessageWithSchedule(ctx, parent, &cid, &sid, teacherID, subject, body, attachKey, in.AttachmentName, in.AttachmentMime, in.AttachmentSize, scheduledAt)
	if err != nil {
		return repository.HomeSchoolThreadMessage{}, err
	}
	if scheduledAt != nil {
		// Scheduled messages stay invisible to the teacher until dispatched at scheduledAt.
		return msg, nil
	}
	if s.voiceTranscriptionSvc != nil && attachKey != nil && in.AttachmentMime != nil &&
		strings.HasPrefix(strings.ToLower(strings.TrimSpace(*in.AttachmentMime)), "audio/") {
		s.voiceTranscriptionSvc.EnqueueHomeSchoolAudioMessage(ctx, parent, msg.ID, parent.SchoolID, cid, studentID, *attachKey, *in.AttachmentMime)
	}
	s.dispatchParentMessageNotification(ctx, parent.SchoolID, parent.DisplayName, parent.DisplayNameEn, teacherID, msg.ID, body, in.AttachmentName, in.AttachmentMime)
	return msg, nil
}

func (s *CommunicationService) CancelParentScheduledMessage(
	ctx context.Context,
	parent *auth.AuthUser,
	studentID, teacherID, messageID string,
) (map[string]any, error) {
	if err := s.ensureParentLinked(ctx, parent, studentID); err != nil {
		return nil, err
	}
	eligible, err := s.repo.GetEligibleTeachersForStudent(ctx, studentID)
	if err != nil {
		return nil, err
	}
	found := false
	for _, t := range eligible {
		if t.TeacherID == teacherID {
			found = true
			break
		}
	}
	if !found {
		return nil, apierror.Forbidden("FORBIDDEN", "You can only manage messages to teachers of classes your bound child is enrolled in")
	}
	id, cancelledAt, err := s.repo.CancelScheduledMessage(ctx, parent.SchoolID, parent.ID, studentID, teacherID, messageID)
	if err != nil {
		return nil, err
	}
	return map[string]any{
		"id":             id,
		"deliveryStatus": repository.MessageDeliveryStatusCancelled,
		"cancelledAt":    cancelledAt,
	}, nil
}

func (s *CommunicationService) SendParentScheduledMessageNow(
	ctx context.Context,
	parent *auth.AuthUser,
	studentID, teacherID, messageID string,
) (repository.HomeSchoolThreadMessage, error) {
	if err := s.ensureParentLinked(ctx, parent, studentID); err != nil {
		return repository.HomeSchoolThreadMessage{}, err
	}
	eligible, err := s.repo.GetEligibleTeachersForStudent(ctx, studentID)
	if err != nil {
		return repository.HomeSchoolThreadMessage{}, err
	}
	found := false
	for _, t := range eligible {
		if t.TeacherID == teacherID {
			found = true
			break
		}
	}
	if !found {
		return repository.HomeSchoolThreadMessage{}, apierror.Forbidden("FORBIDDEN", "You can only manage messages to teachers of classes your bound child is enrolled in")
	}
	msg, err := s.repo.SendScheduledMessageNow(ctx, parent.SchoolID, parent.ID, studentID, teacherID, messageID)
	if err != nil {
		return repository.HomeSchoolThreadMessage{}, err
	}
	if s.voiceTranscriptionSvc != nil && msg.AttachmentKey != nil && msg.AttachmentMime != nil &&
		strings.HasPrefix(strings.ToLower(strings.TrimSpace(*msg.AttachmentMime)), "audio/") {
		cid := ""
		if msg.ClassID != nil {
			cid = *msg.ClassID
		}
		s.voiceTranscriptionSvc.EnqueueHomeSchoolAudioMessage(ctx, parent, msg.ID, parent.SchoolID, cid, studentID, *msg.AttachmentKey, *msg.AttachmentMime)
	}
	s.dispatchParentMessageNotification(ctx, parent.SchoolID, parent.DisplayName, parent.DisplayNameEn, teacherID, msg.ID, msg.Body, msg.AttachmentName, msg.AttachmentMime)
	return msg, nil
}

// DispatchDueScheduledMessagesOnce claims any due scheduled home-school messages at the current time
// and dispatches teacher notifications idempotently.
func (s *CommunicationService) DispatchDueScheduledMessagesOnce(ctx context.Context) (int, error) {
	return s.DispatchDueScheduledMessagesAt(ctx, time.Now().UTC())
}

// DispatchDueScheduledMessagesAt claims due scheduled home-school messages as of `now` and dispatches notifications.
func (s *CommunicationService) DispatchDueScheduledMessagesAt(ctx context.Context, now time.Time) (int, error) {
	if s == nil || s.repo == nil || s.repo.Pool() == nil {
		return 0, nil
	}
	claimed, err := s.repo.ClaimDueScheduledMessages(ctx, now)
	if err != nil {
		return 0, err
	}
	for _, rec := range claimed {
		if s.voiceTranscriptionSvc != nil && rec.AttachmentKey != nil && rec.AttachmentMime != nil &&
			strings.HasPrefix(strings.ToLower(strings.TrimSpace(*rec.AttachmentMime)), "audio/") {
			cid := ""
			if rec.ClassID != nil {
				cid = *rec.ClassID
			}
			sid := ""
			if rec.StudentUserID != nil {
				sid = *rec.StudentUserID
			}
			sender := &auth.AuthUser{
				ID:            rec.SenderID,
				SchoolID:      rec.SchoolID,
				Role:          rec.SenderRole,
				DisplayName:   rec.SenderName,
				DisplayNameEn: rec.SenderNameEn,
			}
			s.voiceTranscriptionSvc.EnqueueHomeSchoolAudioMessage(ctx, sender, rec.ID, rec.SchoolID, cid, sid, *rec.AttachmentKey, *rec.AttachmentMime)
		}
		s.dispatchParentMessageNotification(ctx, rec.SchoolID, rec.SenderName, rec.SenderNameEn, rec.RecipientID, rec.ID, rec.Body, rec.AttachmentName, rec.AttachmentMime)
	}
	return len(claimed), nil
}

// StartScheduledMessageDispatchLoop runs a background loop to deliver due scheduled home-school messages.
func (s *CommunicationService) StartScheduledMessageDispatchLoop(ctx context.Context, interval time.Duration) {
	if s == nil {
		return
	}
	sweepFn := s.scheduledMsgSweepFn
	if sweepFn == nil {
		if s.repo == nil || s.repo.Pool() == nil {
			return
		}
		sweepFn = s.DispatchDueScheduledMessagesOnce
	}
	if ctx == nil {
		ctx = context.Background()
	}
	if interval <= 0 {
		interval = 30 * time.Second
	}

	s.loopMu.Lock()
	if s.msgCancel != nil {
		s.loopMu.Unlock()
		return
	}
	loopCtx, cancel := context.WithCancel(ctx)
	done := make(chan struct{})
	s.msgCancel = cancel
	s.msgDone = done
	s.loopMu.Unlock()

	observability.SafeGo(loopCtx, "communication_scheduled_message_dispatch_loop", observability.ErrorRecorderFunc(func(errCtx context.Context, rec observability.ServerErrorRecord) {
		if r := s.getErrorRecorder(); r != nil {
			r.RecordBackendError(errCtx, rec)
		}
	}), func() {
		defer close(done)
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-loopCtx.Done():
				return
			case <-ticker.C:
				if _, err := sweepFn(loopCtx); err != nil {
					slog.WarnContext(loopCtx, "scheduled home-school message dispatch sweep failed", slog.String("error", err.Error()))
				}
			}
		}
	})
}

// Shutdown gracefully stops both scheduled home-school message and scheduled announcement loops.
func (s *CommunicationService) Shutdown(ctx context.Context) error {
	if s == nil {
		return nil
	}
	if ctx == nil {
		ctx = context.Background()
	}
	s.loopMu.Lock()
	msgCancel := s.msgCancel
	msgDone := s.msgDone
	annCancel := s.annCancel
	annDone := s.annDone
	s.msgCancel = nil
	s.msgDone = nil
	s.annCancel = nil
	s.annDone = nil
	s.loopMu.Unlock()

	if msgCancel != nil {
		msgCancel()
	}
	if annCancel != nil {
		annCancel()
	}

	for _, done := range []chan struct{}{msgDone, annDone} {
		if done == nil {
			continue
		}
		select {
		case <-done:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	return nil
}

func (s *CommunicationService) ListTeacherThreads(ctx context.Context, teacher *auth.AuthUser, classFilter string, unreadOnly ...bool) (repository.TeacherThreadsResponse, error) {
	return s.repo.ListTeacherThreads(ctx, teacher, classFilter, unreadOnly...)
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

func (s *CommunicationService) GetTeacherThreadMessages(ctx context.Context, teacher *auth.AuthUser, studentID, parentID string, opts ...repository.ThreadMessagesQueryOptions) (repository.ThreadMessagesResponse, error) {
	if _, err := s.ensureTeacherCanMessageParent(ctx, teacher, studentID, parentID); err != nil {
		return repository.ThreadMessagesResponse{}, err
	}
	return s.repo.FetchAndMarkThreadMessages(ctx, teacher.ID, parentID, studentID, opts...)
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
	attachKey, err := s.validateMessageAttachment(ctx, teacher, in.AttachmentKey, false)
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
	if s.voiceTranscriptionSvc != nil && attachKey != nil && in.AttachmentMime != nil &&
		strings.HasPrefix(strings.ToLower(strings.TrimSpace(*in.AttachmentMime)), "audio/") {
		s.voiceTranscriptionSvc.EnqueueHomeSchoolAudioMessage(ctx, teacher, msg.ID, teacher.SchoolID, cid, studentID, *attachKey, *in.AttachmentMime)
	}

	notifBody := body
	notifBodyEn := body
	if notifBody == "" {
		if in.AttachmentMime != nil && strings.HasPrefix(strings.ToLower(strings.TrimSpace(*in.AttachmentMime)), "audio/") {
			notifBody = "[语音消息]"
			notifBodyEn = "[Voice message]"
		} else if in.AttachmentName != nil {
			notifBody = "[附件] " + *in.AttachmentName
			notifBodyEn = "[Attachment] " + *in.AttachmentName
		}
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

const (
	MaxBatchMessageRecipients = 200
	maxBatchIdempotencyKeyLen = 128
)

type BatchTeacherMessageRecipient struct {
	StudentID string  `json:"studentId"`
	ParentID  string  `json:"parentId"`
	ClassID   *string `json:"classId,omitempty"`
}

type BatchTeacherMessageInput struct {
	IdempotencyKey  string                         `json:"idempotencyKey"`
	Recipients      []BatchTeacherMessageRecipient `json:"recipients"`
	SubjectTemplate string                         `json:"subjectTemplate"`
	BodyTemplate    string                         `json:"bodyTemplate"`
	Locale          string                         `json:"locale,omitempty"`
	AttachmentKey   *string                        `json:"attachmentKey,omitempty"`
	AttachmentName  *string                        `json:"attachmentName,omitempty"`
	AttachmentMime  *string                        `json:"attachmentMime,omitempty"`
	AttachmentSize  *int64                         `json:"attachmentSize,omitempty"`
}

type BatchTeacherMessageItemResult struct {
	StudentID    string  `json:"studentId"`
	ParentID     string  `json:"parentId"`
	ClassID      *string `json:"classId,omitempty"`
	Status       string  `json:"status"`
	MessageID    *string `json:"messageId,omitempty"`
	ErrorCode    string  `json:"errorCode,omitempty"`
	ErrorMessage string  `json:"errorMessage,omitempty"`
}

type BatchTeacherMessageResponse struct {
	BatchID          string                          `json:"batchId"`
	IdempotencyKey   string                          `json:"idempotencyKey"`
	Status           string                          `json:"status"`
	TotalCount       int                             `json:"totalCount"`
	SentCount        int                             `json:"sentCount"`
	FailedCount      int                             `json:"failedCount"`
	IdempotentReplay bool                            `json:"idempotentReplay"`
	CreatedAt        string                          `json:"createdAt"`
	CompletedAt      *string                         `json:"completedAt,omitempty"`
	Results          []BatchTeacherMessageItemResult `json:"results"`
}

type BatchTemplateValues struct {
	StudentName string
	ParentName  string
	ClassName   string
}

// RenderBatchMessageTemplate safely replaces only the whitelisted placeholders
// ({{studentName}}, {{parentName}}, {{className}}) using single-pass literal substitution.
// No expression evaluation, template execution, or HTML interpretation is ever performed.
func RenderBatchMessageTemplate(template string, locale string, values BatchTemplateValues) string {
	isEn := strings.EqualFold(strings.TrimSpace(locale), "en")
	student := strings.TrimSpace(values.StudentName)
	if student == "" {
		if isEn {
			student = "your child"
		} else {
			student = "孩子"
		}
	}
	parent := strings.TrimSpace(values.ParentName)
	if parent == "" {
		if isEn {
			parent = "Parent"
		} else {
			parent = "家长"
		}
	}
	className := strings.TrimSpace(values.ClassName)
	if className == "" {
		if isEn {
			className = "Class"
		} else {
			className = "班级"
		}
	}
	replacer := strings.NewReplacer(
		"{{studentName}}", student,
		"{{parentName}}", parent,
		"{{className}}", className,
	)
	return replacer.Replace(template)
}

func pickLocalizedName(locale, zhName, enName string) string {
	if locale == "en" {
		if v := strings.TrimSpace(enName); v != "" {
			return v
		}
		return strings.TrimSpace(zhName)
	}
	if v := strings.TrimSpace(zhName); v != "" {
		return v
	}
	return strings.TrimSpace(enName)
}

func localizedBatchError(locale, zhMsg, enMsg string) string {
	if locale == "en" {
		return enMsg
	}
	return zhMsg
}

func (s *CommunicationService) SendTeacherBatchMessages(
	ctx context.Context,
	teacher *auth.AuthUser,
	in BatchTeacherMessageInput,
) (BatchTeacherMessageResponse, error) {
	if teacher == nil {
		return BatchTeacherMessageResponse{}, apierror.Unauthorized("UNAUTHORIZED", "Authentication required")
	}
	idempotencyKey := strings.TrimSpace(in.IdempotencyKey)
	if idempotencyKey == "" {
		return BatchTeacherMessageResponse{}, apierror.BadRequest("VALIDATION_ERROR", "idempotencyKey is required")
	}
	if len(idempotencyKey) > maxBatchIdempotencyKeyLen {
		return BatchTeacherMessageResponse{}, apierror.BadRequest("VALIDATION_ERROR", "idempotencyKey must not exceed 128 characters")
	}
	if len(in.Recipients) == 0 {
		return BatchTeacherMessageResponse{}, apierror.BadRequest("VALIDATION_ERROR", "At least one recipient is required")
	}
	if len(in.Recipients) > MaxBatchMessageRecipients {
		return BatchTeacherMessageResponse{}, apierror.BadRequest(
			"BATCH_RECIPIENT_LIMIT_EXCEEDED",
			fmt.Sprintf("A single batch cannot exceed %d recipients", MaxBatchMessageRecipients),
		)
	}

	attachKey, err := s.validateMessageAttachment(ctx, teacher, in.AttachmentKey, true)
	if err != nil {
		return BatchTeacherMessageResponse{}, err
	}
	bodyTemplate := strings.TrimSpace(in.BodyTemplate)
	if bodyTemplate == "" && attachKey == nil {
		return BatchTeacherMessageResponse{}, apierror.BadRequest("VALIDATION_ERROR", "Message bodyTemplate or attachment is required")
	}
	subjectTemplate := strings.TrimSpace(in.SubjectTemplate)
	locale := "zh-CN"
	if strings.EqualFold(strings.TrimSpace(in.Locale), "en") {
		locale = "en"
	}

	store := s.teacherBatchRepo()
	batchRec, created, err := store.ReserveMessageBatch(
		ctx,
		teacher,
		idempotencyKey,
		subjectTemplate,
		bodyTemplate,
		locale,
		attachKey,
		in.AttachmentName,
		in.AttachmentMime,
		in.AttachmentSize,
		len(in.Recipients),
	)
	if err != nil {
		return BatchTeacherMessageResponse{}, err
	}

	// Idempotent replay: return existing batch receipt without writing duplicate messages or notifications.
	if !created {
		if batchRec.Status == "processing" {
			return BatchTeacherMessageResponse{}, apierror.Conflict("BATCH_IN_PROGRESS", "A batch with this idempotencyKey is currently being processed")
		}
		existingItems, err := store.ListMessageBatchItems(ctx, batchRec.ID)
		if err != nil {
			return BatchTeacherMessageResponse{}, err
		}
		results := make([]BatchTeacherMessageItemResult, 0, len(existingItems))
		for _, it := range existingItems {
			results = append(results, BatchTeacherMessageItemResult{
				StudentID:    it.StudentUserID,
				ParentID:     it.ParentUserID,
				ClassID:      it.ClassID,
				Status:       it.Status,
				MessageID:    it.MessageID,
				ErrorCode:    it.ErrorCode,
				ErrorMessage: it.ErrorMessage,
			})
		}
		return BatchTeacherMessageResponse{
			BatchID:          batchRec.ID,
			IdempotencyKey:   batchRec.IdempotencyKey,
			Status:           batchRec.Status,
			TotalCount:       batchRec.TotalCount,
			SentCount:        batchRec.SentCount,
			FailedCount:      batchRec.FailedCount,
			IdempotentReplay: true,
			CreatedAt:        batchRec.CreatedAt,
			CompletedAt:      batchRec.CompletedAt,
			Results:          results,
		}, nil
	}

	// Collect unique student/parent IDs for bulk authorization and metadata lookup.
	studentSet := make(map[string]struct{}, len(in.Recipients))
	parentSet := make(map[string]struct{}, len(in.Recipients))
	studentIDs := make([]string, 0, len(in.Recipients))
	parentIDs := make([]string, 0, len(in.Recipients))
	for _, r := range in.Recipients {
		sid := strings.TrimSpace(r.StudentID)
		pid := strings.TrimSpace(r.ParentID)
		if sid != "" {
			if _, ok := studentSet[sid]; !ok {
				studentSet[sid] = struct{}{}
				studentIDs = append(studentIDs, sid)
			}
		}
		if pid != "" {
			if _, ok := parentSet[pid]; !ok {
				parentSet[pid] = struct{}{}
				parentIDs = append(parentIDs, pid)
			}
		}
	}

	recCtx, err := store.LoadTeacherBatchRecipientContext(ctx, teacher, studentIDs, parentIDs)
	if err != nil {
		return BatchTeacherMessageResponse{}, err
	}

	teacherNameEn := teacher.DisplayNameEn
	if strings.TrimSpace(teacherNameEn) == "" {
		teacherNameEn = teacher.DisplayName
	}

	type pendingBatchDelivery struct {
		seq             int
		studentID       string
		parentID        string
		classID         *string
		renderedSubject string
		renderedBody    string
	}

	seenPairs := make(map[string]bool, len(in.Recipients))
	itemRecords := make([]repository.MessageBatchItemRecord, len(in.Recipients))
	results := make([]BatchTeacherMessageItemResult, len(in.Recipients))
	deliverables := make([]pendingBatchDelivery, 0, len(in.Recipients))
	batchInserts := make([]repository.BatchMessageInsert, 0, len(in.Recipients))
	notifications := make([]repository.NotificationInput, 0, len(in.Recipients))
	sentCount := 0
	failedCount := 0

	recordFailure := func(seq int, sid, pid string, cid *string, code, msg string) {
		failedCount++
		itemRecords[seq] = repository.MessageBatchItemRecord{
			Seq:           seq,
			StudentUserID: sid,
			ParentUserID:  pid,
			ClassID:       cid,
			Status:        "failed",
			ErrorCode:     code,
			ErrorMessage:  msg,
		}
		results[seq] = BatchTeacherMessageItemResult{
			StudentID:    sid,
			ParentID:     pid,
			ClassID:      cid,
			Status:       "failed",
			ErrorCode:    code,
			ErrorMessage: msg,
		}
	}

	for seq, target := range in.Recipients {
		sid := strings.TrimSpace(target.StudentID)
		pid := strings.TrimSpace(target.ParentID)
		var reqCID *string
		if target.ClassID != nil && strings.TrimSpace(*target.ClassID) != "" {
			v := strings.TrimSpace(*target.ClassID)
			reqCID = &v
		}

		if sid == "" || pid == "" {
			recordFailure(seq, sid, pid, reqCID, "INVALID_RECIPIENT", localizedBatchError(locale, "缺少学生或家长标识", "Missing studentId or parentId"))
			continue
		}

		pairKey := sid + "::" + pid
		if seenPairs[pairKey] {
			recordFailure(seq, sid, pid, reqCID, "DUPLICATE_RECIPIENT", localizedBatchError(locale, "同一批次中存在重复收件人", "Duplicate recipient in batch"))
			continue
		}
		seenPairs[pairKey] = true

		if !recCtx.LinkedPairs[pairKey] {
			recordFailure(seq, sid, pid, reqCID, "PARENT_NOT_LINKED", localizedBatchError(locale, "家长未与该学生绑定", "Parent is not linked to this student"))
			continue
		}

		studentClasses := recCtx.StudentClasses[sid]
		studentMeta, studentFound := recCtx.Users[sid]
		if len(studentClasses) == 0 {
			// For admin, allow students in the same school even if not enrolled in a class yet.
			if !(teacher.Role == "admin" && studentFound && studentMeta.SchoolID == teacher.SchoolID && studentMeta.Role == "student") {
				recordFailure(seq, sid, pid, reqCID, "FORBIDDEN_RECIPIENT", localizedBatchError(locale, "无权向该学生家长发送私信", "You do not teach any class containing this student"))
				continue
			}
		}

		parentMeta, parentFound := recCtx.Users[pid]
		if !parentFound || parentMeta.Status != "active" || parentMeta.SchoolID != teacher.SchoolID {
			recordFailure(seq, sid, pid, reqCID, "RECIPIENT_NOT_FOUND", localizedBatchError(locale, "家长账号不存在或已停用", "Parent account not found or inactive"))
			continue
		}

		// Resolve matched class metadata from DB (never trust arbitrary client class names).
		var (
			resolvedClassID   *string
			resolvedClassMeta repository.BatchClassMeta
		)
		if len(studentClasses) > 0 {
			resolvedClassMeta = studentClasses[0]
			if reqCID != nil {
				for _, cm := range studentClasses {
					if cm.ID == *reqCID {
						resolvedClassMeta = cm
						break
					}
				}
			}
			cidCopy := resolvedClassMeta.ID
			resolvedClassID = &cidCopy
		}

		tplValues := BatchTemplateValues{
			StudentName: pickLocalizedName(locale, studentMeta.DisplayName, studentMeta.DisplayNameEn),
			ParentName:  pickLocalizedName(locale, parentMeta.DisplayName, parentMeta.DisplayNameEn),
			ClassName:   pickLocalizedName(locale, resolvedClassMeta.ClassName, resolvedClassMeta.ClassNameEn),
		}
		renderedSubject := RenderBatchMessageTemplate(subjectTemplate, locale, tplValues)
		renderedBody := RenderBatchMessageTemplate(bodyTemplate, locale, tplValues)

		sidCopy := sid
		deliverables = append(deliverables, pendingBatchDelivery{
			seq:             seq,
			studentID:       sid,
			parentID:        pid,
			classID:         resolvedClassID,
			renderedSubject: renderedSubject,
			renderedBody:    renderedBody,
		})
		batchInserts = append(batchInserts, repository.BatchMessageInsert{
			ID:              auth.NewID("msg", 12),
			ClassID:         resolvedClassID,
			StudentUserID:   &sidCopy,
			RecipientUserID: pid,
			Subject:         renderedSubject,
			Body:            renderedBody,
		})
	}

	if len(batchInserts) > 0 {
		insertedIDs, insertErr := store.BulkInsertBatchMessages(
			ctx,
			teacher,
			batchInserts,
			attachKey,
			in.AttachmentName,
			in.AttachmentMime,
			in.AttachmentSize,
		)
		if insertErr != nil {
			deliveryErrMsg := localizedBatchError(locale, "私信发送失败，请稍后重试", "Failed to deliver message")
			for _, d := range deliverables {
				recordFailure(d.seq, d.studentID, d.parentID, d.classID, "DELIVERY_FAILED", deliveryErrMsg)
			}
		} else {
			for i, d := range deliverables {
				msgID := batchInserts[i].ID
				if i < len(insertedIDs) && insertedIDs[i] != "" {
					msgID = insertedIDs[i]
				}
				sentCount++
				msgIDCopy := msgID
				sidCopy := d.studentID
				itemRecords[d.seq] = repository.MessageBatchItemRecord{
					Seq:           d.seq,
					StudentUserID: d.studentID,
					ParentUserID:  d.parentID,
					ClassID:       d.classID,
					Status:        "sent",
					MessageID:     &msgIDCopy,
				}
				results[d.seq] = BatchTeacherMessageItemResult{
					StudentID: d.studentID,
					ParentID:  d.parentID,
					ClassID:   d.classID,
					Status:    "sent",
					MessageID: &msgIDCopy,
				}

				notifBody := d.renderedBody
				notifBodyEn := d.renderedBody
				if notifBody == "" && in.AttachmentName != nil {
					notifBody = "[附件] " + *in.AttachmentName
					notifBodyEn = "[Attachment] " + *in.AttachmentName
				}
				notifications = append(notifications, repository.NotificationInput{
					SchoolID:       teacher.SchoolID,
					UserID:         d.parentID,
					Role:           "parent",
					Category:       "message",
					Severity:       "info",
					Title:          "教师私信：" + teacher.DisplayName,
					TitleEn:        "Teacher Message: " + teacherNameEn,
					Body:           notifBody,
					BodyEn:         notifBodyEn,
					TargetView:     "communication",
					TargetEntityID: &msgIDCopy,
					ChildStudentID: &sidCopy,
				})
			}
		}
	}

	if len(notifications) > 0 {
		repository.DispatchNotifications(ctx, store.Pool(), notifications)
	}

	batchStatus := "completed"
	if sentCount == 0 && failedCount > 0 {
		batchStatus = "failed"
	} else if failedCount > 0 {
		batchStatus = "partial_failed"
	}

	completedAtISO, err := store.FinalizeMessageBatch(ctx, batchRec.ID, batchStatus, sentCount, failedCount, itemRecords)
	if err != nil {
		return BatchTeacherMessageResponse{}, err
	}

	return BatchTeacherMessageResponse{
		BatchID:          batchRec.ID,
		IdempotencyKey:   batchRec.IdempotencyKey,
		Status:           batchStatus,
		TotalCount:       len(in.Recipients),
		SentCount:        sentCount,
		FailedCount:      failedCount,
		IdempotentReplay: false,
		CreatedAt:        batchRec.CreatedAt,
		CompletedAt:      &completedAtISO,
		Results:          results,
	}, nil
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

	msg, err := s.repo.InsertMessage(ctx, sender, nil, studentIDPtr, recipientID, subject, body, nil, nil, nil, nil)
	if err != nil {
		return repository.HomeSchoolThreadMessage{}, err
	}
	if recipient.Role == "student" && s.repo.Pool() != nil {
		msgID := msg.ID
		senderNameEn := strings.TrimSpace(sender.DisplayNameEn)
		if senderNameEn == "" {
			senderNameEn = sender.DisplayName
		}
		notifTitle := subject
		if notifTitle == "" {
			notifTitle = "教师通知：" + sender.DisplayName
		}
		notifTitleEn := subject
		if notifTitleEn == "" {
			notifTitleEn = "Teacher Notice: " + senderNameEn
		}
		repository.DispatchNotifications(ctx, s.repo.Pool(), []repository.NotificationInput{{
			SchoolID:       sender.SchoolID,
			UserID:         recipientID,
			Role:           "student",
			Category:       "assignment",
			Severity:       "info",
			Title:          notifTitle,
			TitleEn:        notifTitleEn,
			Body:           body,
			BodyEn:         body,
			TargetView:     "assignments",
			TargetEntityID: &msgID,
		}})
	}
	return msg, nil
}

func (s *CommunicationService) isTeacherOfStudentInSchool(ctx context.Context, schoolID, teacherID, studentID string) (bool, error) {
	allowed, err := repository.NewClassAccessScope(s.repo.Pool()).IsTeacherOfStudentInSchool(ctx, schoolID, teacherID, studentID)
	if err != nil {
		if _, ok := errors.AsType[*apierror.AppError](err); ok {
			return false, err
		}
		return false, apierror.Internal("Failed to verify teaching relationship")
	}
	return allowed, nil
}

func (s *CommunicationService) isTeacherOfParentInSchool(ctx context.Context, schoolID, teacherID, parentID string, studentID *string) (bool, error) {
	allowed, err := repository.NewClassAccessScope(s.repo.Pool()).IsTeacherOfParentInSchool(ctx, schoolID, teacherID, parentID, studentID)
	if err != nil {
		if _, ok := errors.AsType[*apierror.AppError](err); ok {
			return false, err
		}
		return false, apierror.Internal("Failed to verify home-school relationship")
	}
	return allowed, nil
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
	reports, err := s.repo.ListWeeklyReports(ctx, parent.ID, studentID)
	if err != nil {
		return nil, err
	}
	s.repo.BackfillWeeklyReportsSubjectBreakdown(ctx, reports)
	return reports, nil
}

type ParentWeeklyEmailSummaryPreview struct {
	Subject              string   `json:"subject"`
	PeriodLabel          string   `json:"periodLabel"`
	Locale               string   `json:"locale"`
	ChildName            string   `json:"childName"`
	SchoolName           string   `json:"schoolName"`
	Summary              string   `json:"summary"`
	Highlights           []string `json:"highlights"`
	AttentionItems       []string `json:"attentionItems"`
	ParentTips           []string `json:"parentTips"`
	AttendanceRate       *int     `json:"attendanceRate,omitempty"`
	CompletedAssignments *int     `json:"completedAssignments,omitempty"`
	TotalAssignments     *int     `json:"totalAssignments,omitempty"`
	ReportURL            string   `json:"reportUrl"`
	ReportID             *string  `json:"reportId,omitempty"`
	IsSample             bool     `json:"isSample"`
}

type ParentWeeklyEmailSummaryPreviewResponse struct {
	MailConfigured      bool                            `json:"mailConfigured"`
	RecipientEmail      string                          `json:"recipientEmail"`
	MaskedEmail         string                          `json:"maskedEmail"`
	HasValidEmail       bool                            `json:"hasValidEmail"`
	SubscriptionEnabled bool                            `json:"subscriptionEnabled"`
	Frequency           string                          `json:"frequency"`
	Preview             ParentWeeklyEmailSummaryPreview `json:"preview"`
}

type SendTestParentWeeklyEmailSummaryResponse struct {
	Sent        bool   `json:"sent"`
	MaskedEmail string `json:"maskedEmail"`
	Subject     string `json:"subject"`
}

func extractMetricInt(snapshot map[string]any, key string) *int {
	if snapshot == nil {
		return nil
	}
	raw, ok := snapshot[key]
	if !ok || raw == nil {
		return nil
	}
	switch v := raw.(type) {
	case int:
		val := v
		return &val
	case int64:
		val := int(v)
		return &val
	case float64:
		val := int(v + 0.5)
		return &val
	default:
		return nil
	}
}

func (s *CommunicationService) buildParentWeeklySummaryEmailParams(
	ctx context.Context,
	parent *auth.AuthUser,
	studentID string,
	isTest bool,
) (mail.ParentWeeklySummaryEmailParams, ParentWeeklyEmailSummaryPreview, error) {
	locale := "zh-CN"
	if parent != nil && strings.EqualFold(strings.TrimSpace(parent.PreferredLocale), "en") {
		locale = "en"
	}
	isEnglish := locale == "en"

	var (
		childName    string
		childNameEn  string
		schoolName   string
		schoolNameEn string
	)
	if pool := s.repo.Pool(); pool != nil {
		_ = pool.QueryRow(
			ctx,
			`SELECT u.display_name, COALESCE(u.display_name_en, ''), sch.name, COALESCE(sch.name_en, '')
			 FROM users u
			 JOIN schools sch ON sch.id = u.school_id
			 WHERE u.id = $1 AND u.school_id = $2
			 LIMIT 1`,
			studentID, parent.SchoolID,
		).Scan(&childName, &childNameEn, &schoolName, &schoolNameEn)
	}
	resolvedChild := strings.TrimSpace(childName)
	resolvedSchool := strings.TrimSpace(schoolName)
	resolvedParent := strings.TrimSpace(parent.DisplayName)
	if isEnglish {
		if strings.TrimSpace(childNameEn) != "" {
			resolvedChild = strings.TrimSpace(childNameEn)
		}
		if strings.TrimSpace(schoolNameEn) != "" {
			resolvedSchool = strings.TrimSpace(schoolNameEn)
		}
		if strings.TrimSpace(parent.DisplayNameEn) != "" {
			resolvedParent = strings.TrimSpace(parent.DisplayNameEn)
		}
	}

	reports, err := s.repo.ListWeeklyReports(ctx, parent.ID, studentID)
	if err != nil {
		return mail.ParentWeeklySummaryEmailParams{}, ParentWeeklyEmailSummaryPreview{}, err
	}

	weekStart, weekEnd := ComputeWeeklyReportWindow(time.Now().UTC())
	isSample := true
	var (
		reportIDPtr          *string
		summary              string
		highlights           []string
		attention            []string
		tips                 []string
		attendanceRate       *int
		completedAssignments *int
		totalAssignments     *int
	)

	if len(reports) > 0 {
		latest := reports[0]
		isSample = false
		rid := latest.ID
		reportIDPtr = &rid
		if strings.TrimSpace(latest.WeekStart) != "" {
			weekStart = strings.TrimSpace(latest.WeekStart)
		}
		if strings.TrimSpace(latest.WeekEnd) != "" {
			weekEnd = strings.TrimSpace(latest.WeekEnd)
		}
		summary = strings.TrimSpace(latest.Summary)
		highlights = latest.Highlights
		attention = latest.WeakPoints
		tips = latest.ParentTips
		attendanceRate = extractMetricInt(latest.MetricsSnapshot, "attendanceRate")
		completedAssignments = extractMetricInt(latest.MetricsSnapshot, "completedAssignments")
		totalAssignments = extractMetricInt(latest.MetricsSnapshot, "totalAssignments")
	} else if isEnglish {
		summary = "This preview shows how your child's weekly learning summary email will appear once the scheduled weekly growth report is generated."
		highlights = []string{
			"Attendance and classroom participation highlights for the week",
			"Completed homework progress and positive teacher feedback",
		}
		attention = []string{
			"Upcoming or pending assignments and key concepts to review gently",
		}
		tips = []string{
			"Spend 10–15 minutes this weekend celebrating one concrete effort from the week",
		}
	} else {
		summary = "当前暂无已生成的成长周报，以下为您展示每周邮件摘要的默认排版预览。开启订阅后，系统将在周报自动生成后向您的邮箱发送孩子本周的真实学情摘要。"
		highlights = []string{
			"本周出勤表现与课堂互动亮点将在此清晰呈现",
			"已完成作业进展与老师的正向鼓励反馈",
		}
		attention = []string{
			"临期或待完成作业提醒，以及需要轻量化巩固的薄弱知识点",
		}
		tips = []string{
			"周末花 10 分钟先肯定孩子本周的一个具体进步，再一起梳理下周小计划",
		}
	}

	ridStr := ""
	if reportIDPtr != nil {
		ridStr = *reportIDPtr
	}
	reportURL := mail.BuildParentWeeklyReportURL(s.appBaseURL, studentID, ridStr)
	params := mail.ParentWeeklySummaryEmailParams{
		To:                   strings.TrimSpace(parent.Email),
		ParentName:           resolvedParent,
		ChildName:            resolvedChild,
		SchoolName:           resolvedSchool,
		WeekStart:            weekStart,
		WeekEnd:              weekEnd,
		Locale:               locale,
		Summary:              summary,
		Highlights:           highlights,
		AttentionItems:       attention,
		ParentTips:           tips,
		AttendanceRate:       attendanceRate,
		CompletedAssignments: completedAssignments,
		TotalAssignments:     totalAssignments,
		ReportURL:            reportURL,
		IsTest:               isTest,
	}
	msg := mail.BuildParentWeeklySummaryMessage(params)

	periodLabel := weekStart
	if weekEnd != "" && weekEnd != weekStart {
		periodLabel = weekStart + " ~ " + weekEnd
	}
	if highlights == nil {
		highlights = make([]string, 0)
	}
	if attention == nil {
		attention = make([]string, 0)
	}
	if tips == nil {
		tips = make([]string, 0)
	}

	preview := ParentWeeklyEmailSummaryPreview{
		Subject:              msg.Subject,
		PeriodLabel:          periodLabel,
		Locale:               locale,
		ChildName:            resolvedChild,
		SchoolName:           resolvedSchool,
		Summary:              summary,
		Highlights:           highlights,
		AttentionItems:       attention,
		ParentTips:           tips,
		AttendanceRate:       attendanceRate,
		CompletedAssignments: completedAssignments,
		TotalAssignments:     totalAssignments,
		ReportURL:            reportURL,
		ReportID:             reportIDPtr,
		IsSample:             isSample,
	}
	return params, preview, nil
}

func (s *CommunicationService) GetParentWeeklyEmailSummaryPreview(
	ctx context.Context,
	parent *auth.AuthUser,
	studentID string,
) (ParentWeeklyEmailSummaryPreviewResponse, error) {
	if err := s.ensureParentLinked(ctx, parent, studentID); err != nil {
		return ParentWeeklyEmailSummaryPreviewResponse{}, err
	}
	subEnabled, subFreq, err := s.repo.GetParentChildWeeklyEmailSubscription(ctx, parent.ID, studentID)
	if err != nil {
		return ParentWeeklyEmailSummaryPreviewResponse{}, err
	}
	_, preview, err := s.buildParentWeeklySummaryEmailParams(ctx, parent, studentID, false)
	if err != nil {
		return ParentWeeklyEmailSummaryPreviewResponse{}, err
	}
	email := strings.TrimSpace(parent.Email)
	hasValid := mail.IsDeliverableParentEmail(email)
	masked := ""
	if hasValid {
		masked = mail.MaskEmail(email)
	}
	mailConfigured := s.mailer != nil && s.mailer.IsConfigured()
	return ParentWeeklyEmailSummaryPreviewResponse{
		MailConfigured:      mailConfigured,
		RecipientEmail:      email,
		MaskedEmail:         masked,
		HasValidEmail:       hasValid,
		SubscriptionEnabled: subEnabled && subFreq == "weekly",
		Frequency:           subFreq,
		Preview:             preview,
	}, nil
}

func (s *CommunicationService) SendTestParentWeeklyEmailSummary(
	ctx context.Context,
	parent *auth.AuthUser,
	studentID string,
) (SendTestParentWeeklyEmailSummaryResponse, error) {
	if err := s.ensureParentLinked(ctx, parent, studentID); err != nil {
		return SendTestParentWeeklyEmailSummaryResponse{}, err
	}
	_, isDemoUser := auth.DemoUserIDs[parent.ID]
	if parent.IsDemo || parent.IsSandbox || isDemoUser {
		return SendTestParentWeeklyEmailSummaryResponse{}, apierror.Forbidden("DEMO_EMAIL_FORBIDDEN", "演示或沙盒账号暂不支持发送真实测试邮件")
	}
	if s.mailer == nil || !s.mailer.IsConfigured() {
		return SendTestParentWeeklyEmailSummaryResponse{}, apierror.ServiceUnavailable("MAIL_NOT_CONFIGURED", "学校尚未启用邮件通道，请联系管理员配置 SMTP 或 Resend 邮件服务")
	}
	email := strings.TrimSpace(parent.Email)
	if !mail.IsDeliverableParentEmail(email) {
		return SendTestParentWeeklyEmailSummaryResponse{}, apierror.BadRequest("EMAIL_NOT_BOUND", "当前账号尚未绑定有效邮箱，请先在账号设置中补全邮箱")
	}

	params, _, err := s.buildParentWeeklySummaryEmailParams(ctx, parent, studentID, true)
	if err != nil {
		return SendTestParentWeeklyEmailSummaryResponse{}, err
	}
	msg := mail.BuildParentWeeklySummaryMessage(params)
	sendCtx, cancel := context.WithTimeout(ctx, defaultWeeklyReportEmailTimeout)
	defer cancel()
	if err := s.mailer.Send(sendCtx, msg); err != nil {
		slog.WarnContext(ctx, "parent_weekly_email_summary_test_send_failed",
			slog.String("school_id", parent.SchoolID),
			slog.String("parent_id", parent.ID),
			slog.String("student_id", studentID),
			slog.String("email", mail.MaskEmail(email)),
			slog.String("provider", s.mailer.Provider()),
			slog.String("error", err.Error()),
		)
		if rec := s.getErrorRecorder(); rec != nil {
			rec.RecordBackendError(ctx, observability.ServerErrorRecord{
				SchoolID:   parent.SchoolID,
				ErrorType:  "parent_weekly_email_summary_test_failed",
				Message:    err.Error(),
				Route:      "/api/parent/children/:studentId/weekly-email-summary/test",
				Role:       parent.Role,
				HTTPStatus: 502,
				Metadata: map[string]any{
					"provider": s.mailer.Provider(),
					"email":    mail.MaskEmail(email),
				},
			})
		}
		return SendTestParentWeeklyEmailSummaryResponse{}, apierror.Internal("测试邮件发送失败，请稍后重试或联系学校管理员检查邮件网关配置")
	}
	return SendTestParentWeeklyEmailSummaryResponse{
		Sent:        true,
		MaskedEmail: mail.MaskEmail(email),
		Subject:     msg.Subject,
	}, nil
}

const (
	MaxWeeklyChecklistItems       = 50
	MaxWeeklyChecklistActionIDLen = 64
)

// NormalizeWeeklyChecklistActionIDs trims, validates, and deduplicates parent weekly checklist action IDs.
// It rejects empty IDs, IDs longer than 64 characters, and lists exceeding 50 unique items.
func NormalizeWeeklyChecklistActionIDs(raw []string) ([]string, error) {
	if len(raw) == 0 {
		return make([]string, 0), nil
	}
	seen := make(map[string]struct{}, len(raw))
	out := make([]string, 0, len(raw))
	for _, item := range raw {
		trimmed := strings.TrimSpace(item)
		if trimmed == "" {
			return nil, apierror.BadRequest("INVALID_CHECKLIST_ACTION_ID", "Checklist action ID must not be empty")
		}
		if utf8.RuneCountInString(trimmed) > MaxWeeklyChecklistActionIDLen {
			return nil, apierror.BadRequest("INVALID_CHECKLIST_ACTION_ID", "Checklist action ID must be at most 64 characters")
		}
		if _, exists := seen[trimmed]; exists {
			continue
		}
		seen[trimmed] = struct{}{}
		out = append(out, trimmed)
		if len(out) > MaxWeeklyChecklistItems {
			return nil, apierror.BadRequest("TOO_MANY_CHECKLIST_ITEMS", "Checklist can store at most 50 action items per report")
		}
	}
	return out, nil
}

func (s *CommunicationService) GetWeeklyReport(ctx context.Context, parent *auth.AuthUser, studentID, reportID string) (*repository.ParentWeeklyReportItem, error) {
	if err := s.ensureParentLinked(ctx, parent, studentID); err != nil {
		return nil, err
	}
	rep, err := s.repo.GetWeeklyReport(ctx, parent.ID, studentID, reportID)
	if err != nil {
		return nil, err
	}
	s.repo.BackfillWeeklyReportSubjectBreakdown(ctx, rep)
	return rep, nil
}

func (s *CommunicationService) UpdateWeeklyReportChecklist(
	ctx context.Context,
	parent *auth.AuthUser,
	studentID, reportID string,
	actionIDs []string,
) ([]string, error) {
	if err := s.ensureParentLinked(ctx, parent, studentID); err != nil {
		return nil, err
	}
	normalized, err := NormalizeWeeklyChecklistActionIDs(actionIDs)
	if err != nil {
		return nil, err
	}
	return s.repo.UpdateWeeklyReportChecklist(ctx, parent.SchoolID, parent.ID, studentID, reportID, normalized)
}

const (
	MaxWeeklyReportTitleLen   = 200
	MaxWeeklyReportSummaryLen = 2000
	MaxWeeklyReportListItems  = 20
	MaxWeeklyReportItemLen    = 300
)

type UpdateWeeklyReportInput struct {
	Title      string   `json:"title"`
	Summary    string   `json:"summary"`
	Highlights []string `json:"highlights"`
	WeakPoints []string `json:"weakPoints"`
	ParentTips []string `json:"parentTips"`
}

func normalizeWeeklyReportStringList(raw []string, fieldName string) ([]string, error) {
	out := make([]string, 0, len(raw))
	for _, item := range raw {
		trimmed := strings.TrimSpace(item)
		if trimmed == "" {
			continue
		}
		if utf8.RuneCountInString(trimmed) > MaxWeeklyReportItemLen {
			return nil, apierror.BadRequest(
				"VALIDATION_ERROR",
				fmt.Sprintf("%s item must be at most %d characters", fieldName, MaxWeeklyReportItemLen),
			)
		}
		out = append(out, trimmed)
		if len(out) > MaxWeeklyReportListItems {
			return nil, apierror.BadRequest(
				"VALIDATION_ERROR",
				fmt.Sprintf("%s can contain at most %d items", fieldName, MaxWeeklyReportListItems),
			)
		}
	}
	return out, nil
}

func NormalizeWeeklyReportContent(in UpdateWeeklyReportInput) (UpdateWeeklyReportInput, error) {
	title := strings.TrimSpace(in.Title)
	if title == "" {
		return UpdateWeeklyReportInput{}, apierror.BadRequest("VALIDATION_ERROR", "Weekly report title is required")
	}
	if utf8.RuneCountInString(title) > MaxWeeklyReportTitleLen {
		return UpdateWeeklyReportInput{}, apierror.BadRequest(
			"VALIDATION_ERROR",
			fmt.Sprintf("Weekly report title must be at most %d characters", MaxWeeklyReportTitleLen),
		)
	}

	summary := strings.TrimSpace(in.Summary)
	if summary == "" {
		return UpdateWeeklyReportInput{}, apierror.BadRequest("VALIDATION_ERROR", "Weekly report summary is required")
	}
	if utf8.RuneCountInString(summary) > MaxWeeklyReportSummaryLen {
		return UpdateWeeklyReportInput{}, apierror.BadRequest(
			"VALIDATION_ERROR",
			fmt.Sprintf("Weekly report summary must be at most %d characters", MaxWeeklyReportSummaryLen),
		)
	}

	highlights, err := normalizeWeeklyReportStringList(in.Highlights, "highlights")
	if err != nil {
		return UpdateWeeklyReportInput{}, err
	}
	weakPoints, err := normalizeWeeklyReportStringList(in.WeakPoints, "weakPoints")
	if err != nil {
		return UpdateWeeklyReportInput{}, err
	}
	parentTips, err := normalizeWeeklyReportStringList(in.ParentTips, "parentTips")
	if err != nil {
		return UpdateWeeklyReportInput{}, err
	}

	return UpdateWeeklyReportInput{
		Title:      title,
		Summary:    summary,
		Highlights: highlights,
		WeakPoints: weakPoints,
		ParentTips: parentTips,
	}, nil
}

func (s *CommunicationService) UpdateWeeklyReport(
	ctx context.Context,
	parent *auth.AuthUser,
	studentID, reportID string,
	in UpdateWeeklyReportInput,
) (*repository.ParentWeeklyReportItem, error) {
	if err := s.ensureParentLinked(ctx, parent, studentID); err != nil {
		return nil, err
	}
	normalized, err := NormalizeWeeklyReportContent(in)
	if err != nil {
		return nil, err
	}
	return s.repo.UpdateWeeklyReportContent(
		ctx,
		parent.SchoolID,
		parent.ID,
		studentID,
		reportID,
		normalized.Title,
		normalized.Summary,
		normalized.Highlights,
		normalized.WeakPoints,
		normalized.ParentTips,
	)
}

// isBelowGradeThreshold 判断原始得分折合百分制后是否低于家长配置的成绩预警阈值（安全防除零）。
func isBelowGradeThreshold(score float64, maxScore int, threshold int) bool {
	if threshold <= 0 || maxScore <= 0 {
		return false
	}
	pct := (score / float64(maxScore)) * 100.0
	return pct < float64(threshold)
}

func (s *CommunicationService) GetChildHub(ctx context.Context, parent *auth.AuthUser, studentID string, tzCtx ...ParentTimezoneContext) (map[string]any, error) {
	if parent.Role != "parent" {
		return nil, apierror.Forbidden("FORBIDDEN", "Only parents can access this resource")
	}
	pool := s.repo.Pool()
	if err := repository.RequirePool(pool); err != nil {
		return nil, err
	}
	var reqTZ ParentTimezoneContext
	if len(tzCtx) > 0 {
		reqTZ = tzCtx[0]
	}
	nowUTC := time.Now().UTC()
	todayDateKey, loc := ResolveParentTodayDateKey(nowUTC, reqTZ)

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

		mistakeCountRows     = make([]mistakeCountRow, 0)
		weakMistakeRows      = make([]weakMistakeRow, 0)
		parentGradeThreshold = 0
	)

	wave1, wave1Ctx := observability.SafeGroupWithContext(ctx, "parent_child_hub_wave1")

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

	// Attendance records within the last 30 calendar days, with period metadata (degrade to empty on error)
	type attRecordMeta struct {
		record        map[string]any
		createdAt     time.Time
		slotStartTime string
		periodLabel   string
	}
	var attRecordMetas []attRecordMeta
	wave1.Go(func() error {
		localRecords := make([]map[string]any, 0)
		localMetas := make([]attRecordMeta, 0)
		lp, ll, la, le := 0, 0, 0, 0
		cutoffDate := ParentAttendanceWindowCutoffDate(time.Now().UTC())
		aRows, err := pool.Query(
			wave1Ctx,
			`SELECT ar.id, ar.class_id, ar.record_date,
			        COALESCE(ar.timetable_slot_id, ''), COALESCE(ar.period_label, ''),
			        ar.status, ar.note_zh, ar.note_en, ar.created_at,
			        COALESCE(ts.start_time, '')
			 FROM attendance_records ar
			 LEFT JOIN class_timetable_slots ts ON ts.id = NULLIF(ar.timetable_slot_id, '')
			 WHERE ar.student_user_id = $1 AND ar.record_date >= $2
			 ORDER BY ar.record_date DESC, ar.created_at DESC, ar.id DESC
			 LIMIT 500`,
			studentID, cutoffDate,
		)
		if err == nil {
			for aRows.Next() {
				var (
					id, cid, rdate, slotID, periodLabel, status, nzh, nen, slotStartTime string
					createdAt                                                            time.Time
				)
				if aRows.Scan(&id, &cid, &rdate, &slotID, &periodLabel, &status, &nzh, &nen, &createdAt, &slotStartTime) == nil {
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
					rec := map[string]any{
						"id": id, "classId": cid, "studentId": studentID,
						"studentName": displayName, "studentNameEn": displayNameEn,
						"recordDate": rdate, "timetableSlotId": slotID, "periodLabel": periodLabel,
						"status": status, "noteZh": nzh, "noteEn": nen,
					}
					localRecords = append(localRecords, rec)
					localMetas = append(localMetas, attRecordMeta{
						record:        rec,
						createdAt:     createdAt,
						slotStartTime: slotStartTime,
						periodLabel:   periodLabel,
					})
				}
			}
			aRows.Close()
		}
		attRecords = localRecords
		attRecordMetas = localMetas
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

	// Recent unmastered/reviewing weak items (top-N per subject pushed down to PostgreSQL; degrade to empty on error)
	wave1.Go(func() error {
		localWeak := make([]weakMistakeRow, 0)
		wRows, err := pool.Query(
			wave1Ctx,
			childHubWeakMistakesTopNQuery,
			studentID,
			maxWeakItemsPerSubject,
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

	// 读取当前家长的成绩预警阈值偏好（失败时安全降级为 0，不阻断主流程）
	wave1.Go(func() error {
		if pref, err := s.repo.GetNotificationPreferences(wave1Ctx, parent.ID); err == nil {
			parentGradeThreshold = pref.GradeThreshold
		}
		return nil
	})

	// 并行查询当前子女的课堂正向行为表扬记录（仅限本人，不暴露全班排名；失败时安全降级为空）
	type hubBehaviorPraiseRow struct {
		id            string
		classID       string
		className     string
		classNameEn   string
		subject       string
		teacherName   string
		teacherNameEn string
		labelZh       string
		labelEn       string
		category      string
		delta         int
		comment       string
		createdAt     time.Time
	}
	var behaviorPraiseRows []hubBehaviorPraiseRow
	wave1.Go(func() error {
		localLogs := make([]hubBehaviorPraiseRow, 0)
		bRows, err := pool.Query(
			wave1Ctx,
			`SELECT l.id, l.class_id,
			        COALESCE(gc.class_name, ''), COALESCE(gc.class_name_en, ''), COALESCE(gc.subject, ''),
			        COALESCE(t.display_name, ''), COALESCE(t.display_name_en, ''),
			        l.label_zh, l.label_en, l.category, l.delta, l.comment, l.created_at
			 FROM classroom_behavior_logs l
			 LEFT JOIN grades_classes gc ON gc.id = l.class_id
			 LEFT JOIN users t ON t.id = l.teacher_user_id
			 WHERE l.student_user_id = $1 AND l.category = 'positive'
			 ORDER BY l.created_at DESC
			 LIMIT 30`,
			studentID,
		)
		if err == nil {
			for bRows.Next() {
				var row hubBehaviorPraiseRow
				if bRows.Scan(
					&row.id, &row.classID,
					&row.className, &row.classNameEn, &row.subject,
					&row.teacherName, &row.teacherNameEn,
					&row.labelZh, &row.labelEn, &row.category, &row.delta, &row.comment, &row.createdAt,
				) == nil {
					localLogs = append(localLogs, row)
				}
			}
			bRows.Close()
		}
		behaviorPraiseRows = localLogs
		return nil
	})

	// 并行查询当前子女收到的家长鼓励贴纸与暖心短评（失败时安全降级为空）
	var studentEncouragements []repository.ParentEncouragement
	wave1.Go(func() error {
		localEncs := make([]repository.ParentEncouragement, 0)
		eRows, err := pool.Query(
			wave1Ctx,
			`SELECT e.id, e.school_id, e.student_user_id, e.parent_user_id,
			        COALESCE(p.display_name, ''), COALESCE(p.display_name_en, ''),
			        e.target_type, e.target_id, e.reaction_type, e.note, e.created_at, e.updated_at
			 FROM parent_encouragements e
			 LEFT JOIN users p ON p.id = e.parent_user_id
			 WHERE e.student_user_id = $1
			 ORDER BY e.updated_at DESC, e.created_at DESC
			 LIMIT 120`,
			studentID,
		)
		if err == nil {
			for eRows.Next() {
				var (
					enc       repository.ParentEncouragement
					createdAt time.Time
					updatedAt time.Time
				)
				if eRows.Scan(
					&enc.ID, &enc.SchoolID, &enc.StudentUserID, &enc.ParentUserID,
					&enc.ParentName, &enc.ParentNameEn,
					&enc.TargetType, &enc.TargetID, &enc.ReactionType, &enc.Note, &createdAt, &updatedAt,
				) == nil {
					enc.CreatedAt = repository.FormatISO(createdAt)
					enc.UpdatedAt = repository.FormatISO(updatedAt)
					localEncs = append(localEncs, enc)
				}
			}
			eRows.Close()
		}
		studentEncouragements = localEncs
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
	slices.SortFunc(bySubject, func(a, b *subjBreakdown) int { return cmp.Compare(a.Subject, b.Subject) })
	mistakesTotal := mastered + reviewing + unmastered
	masteryRate := 100
	if mistakesTotal > 0 {
		masteryRate = (mastered * 100) / mistakesTotal
	}

	// Hop 3 (Wave 2): Class-dependent queries (assignments, announcements, timetable, timetableOverrides)
	var (
		assignments    = make([]map[string]any, 0)
		completedCount = 0
		gradedCount    = 0
		pendingCount   = 0
		returnedCount  = 0
		scoreItems     = make([]NormalizedScoreItem, 0)

		announcements      = make([]repository.AnnouncementItem, 0)
		timetable          = make([]map[string]any, 0)
		timetableOverrides = make([]repository.TimetableDateOverride, 0)
	)

	wave2, wave2Ctx := observability.SafeGroupWithContext(ctx, "parent_child_hub_wave2")

	// Assignments + submissions (degrade to empty on error)
	if len(classIDs) > 0 {
		wave2.Go(func() error {
			localAsgs := make([]map[string]any, 0)
			lc, lg, lp, lr := 0, 0, 0, 0
			localScores := make([]NormalizedScoreItem, 0)
			asgRows, err := pool.Query(
				wave2Ctx,
				`SELECT a.id, a.class_id, a.course_id, a.title_zh, a.title_en, a.assignment_type,
				        a.due_at, a.max_score, a.status,
				        COALESCE(a.late_policy, 'allow'), COALESCE(a.late_window_minutes, 0),
				        COALESCE(a.late_deduct_percent, 0),
				        COALESCE(NULLIF(BTRIM(a.target_student_ids_json), ''), '[]'),
				        gc.class_name, gc.class_name_en,
				        sc.name_zh, sc.name_en,
				        s.status, s.score, s.feedback,
				        s.voice_feedback_key, s.voice_feedback_mime, s.voice_feedback_duration_sec,
				        s.ai_suggested_score, s.ai_feedback_json,
				        s.submitted_at, s.graded_at, COALESCE(s.grade_release_status, 'released'), COALESCE(s.is_late, FALSE),
				        ado.extended_due_at, COALESCE(ado.waive_late_penalty, TRUE), COALESCE(ado.reason, '')
				 FROM assignments a
				 JOIN grades_classes gc ON gc.id = a.class_id
				 LEFT JOIN subjects_courses sc ON sc.id = a.course_id
				 LEFT JOIN submissions s ON s.assignment_id = a.id AND s.student_user_id = $1
				 LEFT JOIN assignment_due_overrides ado ON ado.assignment_id = a.id AND ado.student_user_id = $1
				 WHERE a.class_id = ANY($2) AND a.deleted_at IS NULL AND a.status != 'draft'
				   AND (a.publish_at IS NULL OR a.publish_at <= NOW())
				   AND (COALESCE(NULLIF(BTRIM(a.target_student_ids_json), ''), '[]') = '[]'
				        OR COALESCE(NULLIF(BTRIM(a.target_student_ids_json), ''), '[]')::jsonb ? $1)
				 ORDER BY COALESCE(ado.extended_due_at, a.due_at) DESC LIMIT 40`,
				studentID, classIDs,
			)
			if err == nil {
				for asgRows.Next() {
					var (
						id, cid, courseID, tzh, ten, atype, status, latePolicy, targetIDsJSON, cname, cnameEn string
						dueAt                                                                                 time.Time
						maxScore, lateWindowMinutes, lateDeductPercent                                        int
						cnzh, cnen, subStatus, feedback, voiceKey, voiceMime, aiFBJSON *string
						voiceDuration                                                  *int
						score, aiSuggested                                             *float64
						subAt, gradAt, extendedDueAt                                                          *time.Time
						gradeReleaseStatus                                                                    *string
						isLateFlag, waiveLatePenalty                                                          bool
						extensionReason                                                                       string
					)
					if asgRows.Scan(
						&id, &cid, &courseID, &tzh, &ten, &atype, &dueAt, &maxScore, &status,
						&latePolicy, &lateWindowMinutes, &lateDeductPercent, &targetIDsJSON,
						&cname, &cnameEn, &cnzh, &cnen,
						&subStatus, &score, &feedback, &voiceKey, &voiceMime, &voiceDuration, &aiSuggested, &aiFBJSON, &subAt, &gradAt,
						&gradeReleaseStatus, &isLateFlag,
						&extendedDueAt, &waiveLatePenalty, &extensionReason,
					) == nil {
						rawSt := "pending"
						if subStatus != nil && *subStatus != "" {
							rawSt = *subStatus
						}
						st, gradePendingRelease := EffectiveStatusForStudentOrParent(rawSt, derefStr(gradeReleaseStatus), isLateFlag)
						if gradePendingRelease {
							score = nil
							feedback = nil
							voiceKey = nil
							voiceMime = nil
							voiceDuration = nil
							aiSuggested = nil
							aiFBJSON = nil
							gradAt = nil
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
						var overrideRec *repository.AssignmentDueOverrideRecord
						if extendedDueAt != nil {
							overrideRec = &repository.AssignmentDueOverrideRecord{
								ExtendedDueAt:    *extendedDueAt,
								WaiveLatePenalty: waiveLatePenalty,
								Reason:           extensionReason,
							}
						}
						effDue := ResolveEffectiveDueDate(dueAt, overrideRec)
						policyMeta := ComputeAssignmentLatePolicyMeta(effDue.EffectiveDueAt, latePolicy, lateWindowMinutes, lateDeductPercent, targetIDsJSON)
						asgMap := map[string]any{
							"id": id, "classId": cid, "className": cname, "classNameEn": cnameEn,
							"courseId": courseID, "courseNameZh": courseNameZh, "courseNameEn": courseNameEn,
							"titleZh": tzh, "titleEn": ten, "assignmentType": atype,
							"dueAt":          repository.FormatISO(effDue.EffectiveDueAt),
							"effectiveDueAt": repository.FormatISO(effDue.EffectiveDueAt),
							"originalDueAt":  repository.FormatISO(effDue.OriginalDueAt),
							"isExtended":     effDue.IsExtended,
							"maxScore":       maxScore, "status": status,
							"latePolicy": policyMeta.LatePolicy, "lateWindowMinutes": policyMeta.LateWindowMinutes,
							"lateDeductPercent": policyMeta.LateDeductPercent, "lateCutoffAt": policyMeta.LateCutoffAt,
							"isTargeted":       policyMeta.IsTargeted,
							"submissionStatus": st, "score": score, "feedback": feedback,
							"voiceFeedbackKey": voiceKey, "voiceFeedbackMime": voiceMime, "voiceFeedbackDurationSec": voiceDuration,
							"gradeReleaseStatus": NormalizeGradeReleaseStatus(derefStr(gradeReleaseStatus)),
							"gradePendingRelease": gradePendingRelease,
							"aiSuggestedScore":    aiSuggested, "aiFeedback": aiFB,
							"submittedAt": repository.FormatISOPtr(subAt), "gradedAt": repository.FormatISOPtr(gradAt),
						}
						if effDue.IsExtended {
							asgMap["extensionReason"] = effDue.Reason
							asgMap["waiveLatePenalty"] = effDue.WaiveLatePenalty
						}
						localAsgs = append(localAsgs, asgMap)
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
				        gc.class_name, gc.class_name_en,
				        COALESCE(u.display_name, ''), COALESCE(u.display_name_en, '')
				 FROM class_timetable_slots ts
				 JOIN grades_classes gc ON gc.id = ts.class_id
				 LEFT JOIN users u ON u.id = ts.teacher_user_id
				 WHERE ts.class_id = ANY($1)
				 ORDER BY ts.start_time ASC`,
				classIDs,
			)
			if err == nil {
				for ttRows.Next() {
					var id, cid, tid, dow, pl, st, et, subj, room, note, cn, cne, tn, tne string
					if ttRows.Scan(&id, &cid, &tid, &dow, &pl, &st, &et, &subj, &room, &note, &cn, &cne, &tn, &tne) == nil {
						localTT = append(localTT, map[string]any{
							"id": id, "classId": cid, "teacherUserId": tid, "teacherName": tn, "teacherNameEn": tne,
							"dayOfWeek": dow, "periodLabel": pl, "startTime": st, "endTime": et, "subject": subj,
							"room": room, "note": note, "className": cn, "classNameEn": cne,
						})
					}
				}
				ttRows.Close()
			}
			timetable = localTT
			return nil
		})

		// Single-date timetable overrides for current week + next 14 days (degrade to empty on error)
		wave2.Go(func() error {
			localOverrides := make([]repository.TimetableDateOverride, 0)
			nowUTC := time.Now().UTC()
			fromDate := nowUTC.AddDate(0, 0, -7).Format("2006-01-02")
			toDate := nowUTC.AddDate(0, 0, 14).Format("2006-01-02")
			if ttRepo := s.timetableRepository(); ttRepo != nil {
				if loaded, err := ttRepo.ListDateOverridesByClasses(wave2Ctx, classIDs, fromDate, toDate); err == nil && loaded != nil {
					localOverrides = loaded
				}
			}
			timetableOverrides = localOverrides
			return nil
		})
	}

	_ = wave2.Wait()
	avgScore := ComputeNormalizedAverageScore(scoreItems)

	// Group parent encouragements by target (behavior_log / assignment)
	encByTarget := make(map[string][]repository.ParentEncouragement)
	totalFlowerCount := 0
	for _, enc := range studentEncouragements {
		if enc.ReactionType == "flower" {
			totalFlowerCount++
		}
		key := enc.TargetType + ":" + enc.TargetID
		encByTarget[key] = append(encByTarget[key], enc)
	}

	// Build first-screen Classroom Highlights summary (positive praises only, never needs_work)
	weekCutoff := nowUTC.AddDate(0, 0, -7)
	weeklyPraiseCount := 0
	todayPraiseCount := 0
	highlightItems := make([]map[string]any, 0, len(behaviorPraiseRows))
	for _, row := range behaviorPraiseRows {
		if row.category != "positive" {
			continue
		}
		if !row.createdAt.Before(weekCutoff) {
			weeklyPraiseCount++
		}
		if row.createdAt.In(loc).Format("2006-01-02") == todayDateKey {
			todayPraiseCount++
		}
		encSummary := repository.BuildEncouragementSummary(encByTarget["behavior_log:"+row.id], parent.ID)
		if len(highlightItems) < 15 {
			highlightItems = append(highlightItems, map[string]any{
				"id":            row.id,
				"classId":       row.classID,
				"className":     row.className,
				"classNameEn":   row.classNameEn,
				"subject":       row.subject,
				"teacherName":   row.teacherName,
				"teacherNameEn": row.teacherNameEn,
				"labelZh":       row.labelZh,
				"labelEn":       row.labelEn,
				"delta":         row.delta,
				"comment":       row.comment,
				"createdAt":     repository.FormatISO(row.createdAt),
				"encouragement": encSummary,
			})
		}
	}

	// Unified chronological timeline (praise, attendance, graded/returned assignments, announcements)
	timeline := make([]map[string]any, 0)
	for i := 0; i < len(behaviorPraiseRows) && i < 15; i++ {
		row := behaviorPraiseRows[i]
		if row.category != "positive" {
			continue
		}
		labelEn := strings.TrimSpace(row.labelEn)
		if labelEn == "" {
			labelEn = row.labelZh
		}
		teacherZh := strings.TrimSpace(row.teacherName)
		teacherEn := strings.TrimSpace(row.teacherNameEn)
		if teacherEn == "" {
			teacherEn = teacherZh
		}
		subjectZh := strings.TrimSpace(row.subject)
		joinMeta := func(parts ...string) string {
			out := make([]string, 0, len(parts))
			for _, p := range parts {
				if trimmed := strings.TrimSpace(p); trimmed != "" {
					out = append(out, trimmed)
				}
			}
			return strings.Join(out, " · ")
		}
		prefixZh := joinMeta(subjectZh, teacherZh)
		prefixEn := joinMeta(subjectZh, teacherEn)
		detailZh := strings.TrimSpace(row.comment)
		if detailZh == "" {
			if prefixZh != "" {
				detailZh = fmt.Sprintf("%s在课堂中表扬了孩子「%s」。", prefixZh, row.labelZh)
			} else {
				detailZh = fmt.Sprintf("老师在课堂中表扬了孩子「%s」。", row.labelZh)
			}
		} else if prefixZh != "" {
			detailZh = fmt.Sprintf("%s：%s", prefixZh, detailZh)
		}
		detailEn := strings.TrimSpace(row.comment)
		if detailEn == "" {
			if prefixEn != "" {
				detailEn = fmt.Sprintf("%s recognized your child for %s in class.", prefixEn, labelEn)
			} else {
				detailEn = fmt.Sprintf("Teacher recognized your child for %s in class.", labelEn)
			}
		} else if prefixEn != "" {
			detailEn = fmt.Sprintf("%s: %s", prefixEn, detailEn)
		}
		encSummary := repository.BuildEncouragementSummary(encByTarget["behavior_log:"+row.id], parent.ID)
		timeline = append(timeline, map[string]any{
			"id":            "tl_praise_" + row.id,
			"type":          "praise",
			"timestamp":     repository.FormatISO(row.createdAt),
			"titleZh":       fmt.Sprintf("课堂表扬：%s", row.labelZh),
			"titleEn":       fmt.Sprintf("Classroom Praise: %s", labelEn),
			"detailZh":      detailZh,
			"detailEn":      detailEn,
			"badgeZh":       fmt.Sprintf("+%d 闪光点", row.delta),
			"badgeEn":       fmt.Sprintf("+%d Highlight", row.delta),
			"tone":          "amber",
			"classId":       row.classID,
			"className":     row.className,
			"classNameEn":   row.classNameEn,
			"subject":       row.subject,
			"behaviorLogId": row.id,
			"targetType":    "behavior_log",
			"targetId":      row.id,
			"delta":         row.delta,
			"teacherName":   teacherZh,
			"teacherNameEn": teacherEn,
			"encouragement": encSummary,
		})
	}
	for i := 0; i < len(attRecordMetas) && i < 10; i++ {
		meta := attRecordMetas[i]
		att := meta.record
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
		recordDate := att["recordDate"].(string)
		titleZh, titleEn, detailZh, detailEn := BuildParentAttendanceTimelineText(
			recordDate,
			meta.periodLabel,
			badgeZh,
			badgeEn,
			att["noteZh"].(string),
			att["noteEn"].(string),
		)
		ev := map[string]any{
			"id":         "tl_att_" + att["id"].(string),
			"type":       "attendance",
			"timestamp":  ResolveParentAttendanceTimelineTimestamp(recordDate, meta.slotStartTime, meta.createdAt, loc),
			"recordDate": recordDate,
			"titleZh":    titleZh,
			"titleEn":    titleEn,
			"detailZh":   detailZh,
			"detailEn":   detailEn,
			"badgeZh":    badgeZh,
			"badgeEn":    badgeEn,
			"tone":       tone,
			"classId":    att["classId"],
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
			tone := "emerald"
			asgID := asg["id"].(string)
			ev := map[string]any{
				"id":            "tl_asg_" + asgID,
				"type":          "grade",
				"timestamp":     ts,
				"titleZh":       titleZh,
				"titleEn":       titleEn,
				"detailZh":      detailZh,
				"detailEn":      detailEn,
				"badgeZh":       badge,
				"badgeEn":       badge,
				"tone":          tone,
				"classId":       asg["classId"],
				"subject":       courseZh,
				"targetType":    "assignment",
				"targetId":      asgID,
				"encouragement": repository.BuildEncouragementSummary(encByTarget["assignment:"+asgID], parent.ID),
			}
			if isBelowGradeThreshold(*scorePtr, maxSc, parentGradeThreshold) {
				ev["tone"] = "rose"
				ev["actionHint"] = "low_score"
			}
			timeline = append(timeline, ev)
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
	slices.SortFunc(timeline, func(a, b map[string]any) int {
		return cmp.Compare(b["timestamp"].(string), a["timestamp"].(string))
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
		"timetable":          timetable,
		"timetableOverrides": timetableOverrides,
		"announcements":      announcements,
		"classroomHighlights": map[string]any{
			"weeklyPraiseCount": weeklyPraiseCount,
			"todayPraiseCount":  todayPraiseCount,
			"totalFlowerCount":  totalFlowerCount,
			"items":             highlightItems,
		},
		"timeline":     timeline,
		"todayDateKey": todayDateKey,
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
		 WHERE m.student_user_id = $1
		   AND (m.sender_user_id = $2 OR m.recipient_user_id = $2)
		   AND (m.delivery_status = 'sent' OR (m.sender_user_id = $2 AND m.delivery_status = 'scheduled'))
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

// GetUnifiedParentFeed 聚合当前家长名下全部已绑定子女的今日待办作业、考勤摘要、成绩动态与去重公告。
// 严格通过 parent_student_links 限定当前家长关联子女范围，防止越权泄露同班其他学生数据。
func (s *CommunicationService) GetUnifiedParentFeed(ctx context.Context, parent *auth.AuthUser, tzCtx ...ParentTimezoneContext) (map[string]any, error) {
	if parent == nil || parent.Role != "parent" {
		return nil, apierror.Forbidden("FORBIDDEN", "Only parents can access this resource")
	}
	pool := s.repo.Pool()
	if err := repository.RequirePool(pool); err != nil {
		return nil, err
	}
	var reqTZ ParentTimezoneContext
	if len(tzCtx) > 0 {
		reqTZ = tzCtx[0]
	}
	nowUTC := time.Now().UTC()
	todayDateKey, loc := ResolveParentTodayDateKey(nowUTC, reqTZ)

	type linkedChildInfo struct {
		studentID     string
		displayName   string
		displayNameEn string
		relationship  string
		className     string
		classNameEn   string
	}
	type classMeta struct {
		nameZh string
		nameEn string
	}

	// Hop 1: 严格查询当前家长绑定的全部子女
	childRows, err := pool.Query(
		ctx,
		`SELECT psl.student_user_id, u.display_name, u.display_name_en, psl.relationship
		 FROM parent_student_links psl
		 JOIN users u ON u.id = psl.student_user_id
		 WHERE psl.parent_user_id = $1
		 ORDER BY psl.created_at ASC, u.display_name ASC`,
		parent.ID,
	)
	if err != nil {
		return nil, apierror.Internal("Failed to load linked children")
	}
	defer childRows.Close()

	children := make([]linkedChildInfo, 0)
	childByID := make(map[string]*linkedChildInfo)
	studentIDs := make([]string, 0)
	for childRows.Next() {
		var c linkedChildInfo
		if childRows.Scan(&c.studentID, &c.displayName, &c.displayNameEn, &c.relationship) == nil {
			c.className = "未分班"
			c.classNameEn = "Unassigned"
			children = append(children, c)
			studentIDs = append(studentIDs, c.studentID)
		}
	}
	for i := range children {
		childByID[children[i].studentID] = &children[i]
	}

	if len(studentIDs) == 0 {
		return map[string]any{
			"children":             make([]map[string]any, 0),
			"todayTodoAssignments": make([]map[string]any, 0),
			"attendanceSummaries":  make([]map[string]any, 0),
			"announcements":        make([]repository.AnnouncementItem, 0),
			"timeline":             make([]map[string]any, 0),
			"todayDateKey":         todayDateKey,
			"summary": map[string]any{
				"childCount":          0,
				"pendingAssignments":  0,
				"dueTodayAssignments": 0,
				"overdueAssignments":  0,
				"returnedAssignments": 0,
				"attendanceRate":      100,
				"absentCount":         0,
				"lateCount":           0,
				"unreadAnnouncements": 0,
				"lowScoreCount":       0,
				"gradeThreshold":      0,
			},
		}, nil
	}

	// Hop 2 (Wave 1): 并行批量查询全部子女的班级、近 30 天考勤记录与家长成绩预警阈值
	type attCount struct {
		present int
		late    int
		absent  int
		excused int
	}
	type unifiedAttEvent struct {
		id            string
		studentID     string
		classID       string
		className     string
		classNameEn   string
		recordDate    string
		periodLabel   string
		status        string
		noteZh        string
		noteEn        string
		slotStartTime string
		createdAt     time.Time
	}

	var (
		allClassIDs          = make([]string, 0)
		classMetaByID        = make(map[string]classMeta)
		studentsByClassID    = make(map[string][]string)
		primaryClassByStu    = make(map[string]classMeta)
		attCountByStu        = make(map[string]*attCount)
		recentAttEvents      = make([]unifiedAttEvent, 0)
		parentGradeThreshold = 0
	)

	wave1, wave1Ctx := observability.SafeGroupWithContext(ctx, "parent_unified_feed_wave1")

	// 批量查询全部子女已加入班级
	wave1.Go(func() error {
		cRows, err := pool.Query(
			wave1Ctx,
			`SELECT ce.student_user_id, gc.id, gc.class_name, gc.class_name_en
			 FROM class_enrollments ce
			 JOIN grades_classes gc ON gc.id = ce.class_id
			 WHERE ce.student_user_id = ANY($1)
			 ORDER BY gc.grade_level ASC, gc.class_name ASC`,
			studentIDs,
		)
		if err != nil {
			return apierror.Internal("Failed to load children classes")
		}
		defer cRows.Close()

		localClassIDs := make([]string, 0)
		seenClass := make(map[string]struct{})
		localMeta := make(map[string]classMeta)
		localStuByClass := make(map[string][]string)
		localPrimary := make(map[string]classMeta)
		seenStuClass := make(map[string]struct{})

		for cRows.Next() {
			var sid, cid, cname, cnameEn string
			if cRows.Scan(&sid, &cid, &cname, &cnameEn) == nil {
				meta := classMeta{nameZh: cname, nameEn: cnameEn}
				if _, hasPrimary := localPrimary[sid]; !hasPrimary {
					localPrimary[sid] = meta
				}
				if _, ok := seenClass[cid]; !ok {
					seenClass[cid] = struct{}{}
					localClassIDs = append(localClassIDs, cid)
					localMeta[cid] = meta
				}
				pairKey := cid + "::" + sid
				if _, dup := seenStuClass[pairKey]; !dup {
					seenStuClass[pairKey] = struct{}{}
					localStuByClass[cid] = append(localStuByClass[cid], sid)
				}
			}
		}

		allClassIDs = localClassIDs
		classMetaByID = localMeta
		studentsByClassID = localStuByClass
		primaryClassByStu = localPrimary
		return nil
	})

	// 批量查询近 30 天考勤记录（失败安全降级）
	wave1.Go(func() error {
		localCounts := make(map[string]*attCount, len(studentIDs))
		localEvents := make([]unifiedAttEvent, 0)
		cutoffDate := ParentAttendanceWindowCutoffDate(time.Now().UTC())
		aRows, err := pool.Query(
			wave1Ctx,
			`SELECT ar.id, ar.student_user_id, ar.class_id,
			        COALESCE(gc.class_name, ''), COALESCE(gc.class_name_en, ''),
			        ar.record_date, COALESCE(ar.period_label, ''), ar.status,
			        ar.note_zh, ar.note_en, ar.created_at, COALESCE(ts.start_time, '')
			 FROM attendance_records ar
			 LEFT JOIN grades_classes gc ON gc.id = ar.class_id
			 LEFT JOIN class_timetable_slots ts ON ts.id = NULLIF(ar.timetable_slot_id, '')
			 WHERE ar.student_user_id = ANY($1) AND ar.record_date >= $2
			 ORDER BY ar.record_date DESC, ar.created_at DESC, ar.id DESC
			 LIMIT 600`,
			studentIDs, cutoffDate,
		)
		if err == nil {
			for aRows.Next() {
				var ev unifiedAttEvent
				if aRows.Scan(
					&ev.id, &ev.studentID, &ev.classID, &ev.className, &ev.classNameEn,
					&ev.recordDate, &ev.periodLabel, &ev.status, &ev.noteZh, &ev.noteEn,
					&ev.createdAt, &ev.slotStartTime,
				) == nil {
					cnt, ok := localCounts[ev.studentID]
					if !ok {
						cnt = &attCount{}
						localCounts[ev.studentID] = cnt
					}
					switch ev.status {
					case "present":
						cnt.present++
					case "late":
						cnt.late++
					case "absent":
						cnt.absent++
					case "excused":
						cnt.excused++
					}
					if len(localEvents) < 30 {
						localEvents = append(localEvents, ev)
					}
				}
			}
			aRows.Close()
		}
		attCountByStu = localCounts
		recentAttEvents = localEvents
		return nil
	})

	// 读取当前家长的成绩预警阈值偏好
	wave1.Go(func() error {
		if pref, err := s.repo.GetNotificationPreferences(wave1Ctx, parent.ID); err == nil {
			parentGradeThreshold = pref.GradeThreshold
		}
		return nil
	})

	if err := wave1.Wait(); err != nil {
		return nil, err
	}

	for i := range children {
		if primary, ok := primaryClassByStu[children[i].studentID]; ok {
			children[i].className = primary.nameZh
			children[i].classNameEn = primary.nameEn
		}
	}

	// Hop 3 (Wave 2): 批量查询全部子女作业/成绩与跨班级去重公告
	type childAsgStats struct {
		total      int
		completed  int
		graded     int
		pending    int
		returned   int
		scoreItems []NormalizedScoreItem
	}
	type unifiedTodoSortable struct {
		item      map[string]any
		isOverdue bool
		isReturn  bool
		dueAt     time.Time
	}

	var (
		asgStatsByStu        = make(map[string]*childAsgStats)
		todayTodoAssignments = make([]map[string]any, 0)
		gradeTimelineEvents  = make([]map[string]any, 0)
		announcements        = make([]repository.AnnouncementItem, 0)
		totalDueToday        = 0
		totalOverdue         = 0
		totalLowScore        = 0
	)

	wave2, wave2Ctx := observability.SafeGroupWithContext(ctx, "parent_unified_feed_wave2")

	if len(allClassIDs) > 0 {
		wave2.Go(func() error {
			localStats := make(map[string]*childAsgStats, len(studentIDs))
			localTodos := make([]unifiedTodoSortable, 0)
			localGradeEvents := make([]map[string]any, 0)
			localDueToday := 0
			localOverdue := 0
			localLowScore := 0

			asgRows, err := pool.Query(
				wave2Ctx,
				`SELECT ce.student_user_id,
				        a.id, a.class_id, a.course_id, a.title_zh, a.title_en, a.assignment_type,
				        a.due_at, a.max_score, a.status,
				        COALESCE(a.late_policy, 'allow'), COALESCE(a.late_window_minutes, 0),
				        COALESCE(a.late_deduct_percent, 0),
				        COALESCE(NULLIF(BTRIM(a.target_student_ids_json), ''), '[]'),
				        gc.class_name, gc.class_name_en,
				        sc.name_zh, sc.name_en,
				        s.status, s.score, s.feedback, s.submitted_at, s.graded_at,
				        COALESCE(s.grade_release_status, 'released'), COALESCE(s.is_late, FALSE),
				        ado.extended_due_at, COALESCE(ado.waive_late_penalty, TRUE), COALESCE(ado.reason, '')
				 FROM class_enrollments ce
				 JOIN assignments a ON a.class_id = ce.class_id
				 JOIN grades_classes gc ON gc.id = a.class_id
				 LEFT JOIN subjects_courses sc ON sc.id = a.course_id
				 LEFT JOIN submissions s ON s.assignment_id = a.id AND s.student_user_id = ce.student_user_id
				 LEFT JOIN assignment_due_overrides ado ON ado.assignment_id = a.id AND ado.student_user_id = ce.student_user_id
				 WHERE ce.student_user_id = ANY($1)
				   AND a.class_id = ANY($2)
				   AND a.deleted_at IS NULL
				   AND a.status != 'draft'
				   AND (a.publish_at IS NULL OR a.publish_at <= NOW())
				   AND (COALESCE(NULLIF(BTRIM(a.target_student_ids_json), ''), '[]') = '[]'
				        OR COALESCE(NULLIF(BTRIM(a.target_student_ids_json), ''), '[]')::jsonb ? ce.student_user_id)
				 ORDER BY COALESCE(ado.extended_due_at, a.due_at) DESC
				 LIMIT 120`,
				studentIDs, allClassIDs,
			)
			if err == nil {
				seenPair := make(map[string]struct{})
				for asgRows.Next() {
					var (
						sid, id, cid, courseID, tzh, ten, atype, status, latePolicy, targetIDsJSON, cname, cnameEn string
						dueAt                                                                                      time.Time
						maxScore, lateWindowMinutes, lateDeductPercent                                             int
						cnzh, cnen, subStatus, feedback                                                            *string
						score                                                                                      *float64
						subAt, gradAt, extendedDueAt                                                               *time.Time
						gradeReleaseStatus                                                                         *string
						isLateFlag, waiveLatePenalty                                                               bool
						extensionReason                                                                            string
					)
					if asgRows.Scan(
						&sid, &id, &cid, &courseID, &tzh, &ten, &atype, &dueAt, &maxScore, &status,
						&latePolicy, &lateWindowMinutes, &lateDeductPercent, &targetIDsJSON,
						&cname, &cnameEn, &cnzh, &cnen,
						&subStatus, &score, &feedback, &subAt, &gradAt,
						&gradeReleaseStatus, &isLateFlag,
						&extendedDueAt, &waiveLatePenalty, &extensionReason,
					) != nil {
						continue
					}
					pairKey := sid + "::" + id
					if _, dup := seenPair[pairKey]; dup {
						continue
					}
					seenPair[pairKey] = struct{}{}

					child := childByID[sid]
					if child == nil {
						continue
					}
					stRow, ok := localStats[sid]
					if !ok {
						stRow = &childAsgStats{scoreItems: make([]NormalizedScoreItem, 0)}
						localStats[sid] = stRow
					}
					stRow.total++

					rawSt := "pending"
					if subStatus != nil && *subStatus != "" {
						rawSt = *subStatus
					}
					st, gradePendingRelease := EffectiveStatusForStudentOrParent(rawSt, derefStr(gradeReleaseStatus), isLateFlag)
					if gradePendingRelease {
						score = nil
						feedback = nil
						gradAt = nil
					}
					switch st {
					case "submitted", "graded", "late":
						stRow.completed++
					case "returned":
						stRow.returned++
					case "pending":
						stRow.pending++
					}
					if score != nil {
						stRow.graded++
						scoreCopy := *score
						stRow.scoreItems = append(stRow.scoreItems, NormalizedScoreItem{
							Score:    &scoreCopy,
							MaxScore: maxScore,
						})
					}

					courseNameZh := cname
					if cnzh != nil && *cnzh != "" {
						courseNameZh = *cnzh
					}
					courseNameEn := cnameEn
					if cnen != nil && *cnen != "" {
						courseNameEn = *cnen
					}
					var overrideRec *repository.AssignmentDueOverrideRecord
					if extendedDueAt != nil {
						overrideRec = &repository.AssignmentDueOverrideRecord{
							ExtendedDueAt:    *extendedDueAt,
							WaiveLatePenalty: waiveLatePenalty,
							Reason:           extensionReason,
						}
					}
					effDue := ResolveEffectiveDueDate(dueAt, overrideRec)
					dueAt = effDue.EffectiveDueAt
					policyMeta := ComputeAssignmentLatePolicyMeta(dueAt, latePolicy, lateWindowMinutes, lateDeductPercent, targetIDsJSON)

					if st == "pending" || st == "returned" {
						isOverdue := st == "pending" && dueAt.Before(nowUTC)
						dueDateKey := dueAt.In(loc).Format("2006-01-02")
						isDueToday := st == "pending" && !isOverdue && dueDateKey == todayDateKey
						if isOverdue {
							localOverdue++
						} else if isDueToday {
							localDueToday++
						}
						localTodos = append(localTodos, unifiedTodoSortable{
							isOverdue: isOverdue,
							isReturn:  st == "returned",
							dueAt:     dueAt,
							item: map[string]any{
								"id":                id,
								"studentId":         sid,
								"childName":         child.displayName,
								"childNameEn":       child.displayNameEn,
								"classId":           cid,
								"className":         cname,
								"classNameEn":       cnameEn,
								"courseId":          courseID,
								"courseNameZh":      courseNameZh,
								"courseNameEn":      courseNameEn,
								"titleZh":           tzh,
								"titleEn":           ten,
								"assignmentType":    atype,
								"dueAt":             repository.FormatISO(dueAt),
								"maxScore":          maxScore,
								"submissionStatus":  st,
								"isOverdue":         isOverdue,
								"isDueToday":        isDueToday,
								"latePolicy":        policyMeta.LatePolicy,
								"lateCutoffAt":      policyMeta.LateCutoffAt,
								"lateDeductPercent": policyMeta.LateDeductPercent,
							},
						})
					}

					// 构建成绩/退回订正时间线事件（附加子女与班级归属）
					if len(localGradeEvents) < 35 && (st == "returned" || score != nil) {
						ts := repository.FormatISO(dueAt)
						if gradAt != nil {
							ts = repository.FormatISO(*gradAt)
						} else if subAt != nil {
							ts = repository.FormatISO(*subAt)
						}
						fbStr := ""
						if feedback != nil {
							fbStr = strings.TrimSpace(*feedback)
						}
						if st == "returned" {
							detailZh := fbStr
							if detailZh == "" {
								detailZh = fmt.Sprintf("%s作业已退回订正，请在家陪伴孩子核对后重新提交。", courseNameZh)
							}
							detailEn := fbStr
							if detailEn == "" {
								detailEn = fmt.Sprintf("%s assignment was returned for revision.", courseNameEn)
							}
							localGradeEvents = append(localGradeEvents, map[string]any{
								"id":          fmt.Sprintf("tl_asg_%s_%s", sid, id),
								"type":        "grade",
								"timestamp":   ts,
								"titleZh":     tzh,
								"titleEn":     ten,
								"detailZh":    detailZh,
								"detailEn":    detailEn,
								"badgeZh":     "待订正",
								"badgeEn":     "Needs Revision",
								"tone":        "amber",
								"classId":     cid,
								"className":   cname,
								"classNameEn": cnameEn,
								"studentId":   sid,
								"childName":   child.displayName,
								"childNameEn": child.displayNameEn,
								"subject":     courseNameZh,
							})
						} else if score != nil {
							badge := fmt.Sprintf("%.0f/%d", *score, maxScore)
							detailZh := fbStr
							if detailZh == "" {
								detailZh = fmt.Sprintf("%s已完成批改，得分 %s。", courseNameZh, badge)
							}
							detailEn := fbStr
							if detailEn == "" {
								detailEn = fmt.Sprintf("%s graded: %s.", courseNameEn, badge)
							}
							ev := map[string]any{
								"id":          fmt.Sprintf("tl_asg_%s_%s", sid, id),
								"type":        "grade",
								"timestamp":   ts,
								"titleZh":     tzh,
								"titleEn":     ten,
								"detailZh":    detailZh,
								"detailEn":    detailEn,
								"badgeZh":     badge,
								"badgeEn":     badge,
								"tone":        "emerald",
								"classId":     cid,
								"className":   cname,
								"classNameEn": cnameEn,
								"studentId":   sid,
								"childName":   child.displayName,
								"childNameEn": child.displayNameEn,
								"subject":     courseNameZh,
							}
							if isBelowGradeThreshold(*score, maxScore, parentGradeThreshold) {
								ev["tone"] = "rose"
								ev["actionHint"] = "low_score"
								localLowScore++
							}
							localGradeEvents = append(localGradeEvents, ev)
						}
					}
				}
				asgRows.Close()
			}

			// 待办按紧急程度排序：已逾期 > 待订正 > 截止时间升序
			slices.SortFunc(localTodos, func(a, b unifiedTodoSortable) int {
				if a.isOverdue != b.isOverdue {
					if a.isOverdue {
						return -1
					}
					return 1
				}
				if a.isReturn != b.isReturn {
					if a.isReturn {
						return -1
					}
					return 1
				}
				return a.dueAt.Compare(b.dueAt)
			})
			maxTodos := min(len(localTodos), 40)
			finalTodos := make([]map[string]any, 0, maxTodos)
			for i := range maxTodos {
				finalTodos = append(finalTodos, localTodos[i].item)
			}

			asgStatsByStu = localStats
			todayTodoAssignments = finalTodos
			gradeTimelineEvents = localGradeEvents
			totalDueToday = localDueToday
			totalOverdue = localOverdue
			totalLowScore = localLowScore
			return nil
		})
	}

	// 批量查询跨班级公告并按 announcementId 严格去重，避免多孩家长看到重复全校通知
	wave2.Go(func() error {
		rawAnns, _ := s.repo.ListAnnouncementsForClasses(wave2Ctx, parent, allClassIDs)
		deduped := make([]repository.AnnouncementItem, 0, len(rawAnns))
		seenAnn := make(map[string]struct{}, len(rawAnns))
		for _, ann := range rawAnns {
			if _, exists := seenAnn[ann.ID]; exists {
				continue
			}
			seenAnn[ann.ID] = struct{}{}
			deduped = append(deduped, ann)
		}
		announcements = deduped
		return nil
	})

	_ = wave2.Wait()

	// 汇总各子女卡片、考勤摘要与全局指标
	childrenPayload := make([]map[string]any, 0, len(children))
	attendanceSummaries := make([]map[string]any, 0, len(children))
	sumPresent, sumLate, sumAbsent, sumExcused := 0, 0, 0, 0
	sumPending, sumReturned := 0, 0

	for _, c := range children {
		ac := attCountByStu[c.studentID]
		p, l, a, e := 0, 0, 0, 0
		if ac != nil {
			p, l, a, e = ac.present, ac.late, ac.absent, ac.excused
		}
		sumPresent += p
		sumLate += l
		sumAbsent += a
		sumExcused += e
		attMetrics := ComputeParentAttendanceMetrics(p, l, a, e)

		as := asgStatsByStu[c.studentID]
		var avgScore *int
		totalAsg, compAsg, gradAsg, pendAsg, retAsg := 0, 0, 0, 0, 0
		if as != nil {
			totalAsg, compAsg, gradAsg, pendAsg, retAsg = as.total, as.completed, as.graded, as.pending, as.returned
			avgScore = ComputeNormalizedAverageScore(as.scoreItems)
		}
		sumPending += pendAsg
		sumReturned += retAsg

		attSummaryMap := map[string]any{
			"studentId":      c.studentID,
			"childName":      c.displayName,
			"childNameEn":    c.displayNameEn,
			"className":      c.className,
			"classNameEn":    c.classNameEn,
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
		}
		attendanceSummaries = append(attendanceSummaries, attSummaryMap)

		childrenPayload = append(childrenPayload, map[string]any{
			"studentId":     c.studentID,
			"displayName":   c.displayName,
			"displayNameEn": c.displayNameEn,
			"relationship":  c.relationship,
			"className":     c.className,
			"classNameEn":   c.classNameEn,
			"attendanceSummary": map[string]any{
				"total":   attMetrics.Total,
				"present": attMetrics.Present,
				"late":    attMetrics.Late,
				"absent":  attMetrics.Absent,
				"excused": attMetrics.Excused,
				"rate":    attMetrics.Rate,
			},
			"assignmentSummary": map[string]any{
				"total":        totalAsg,
				"completed":    compAsg,
				"graded":       gradAsg,
				"pending":      pendAsg,
				"returned":     retAsg,
				"averageScore": avgScore,
			},
		})
	}

	overallAtt := ComputeParentAttendanceMetrics(sumPresent, sumLate, sumAbsent, sumExcused)

	// 组装跨子女统一时间线（考勤 + 成绩/退回 + 去重公告）
	timeline := make([]map[string]any, 0, len(recentAttEvents)+len(gradeTimelineEvents)+len(announcements))
	for _, ev := range recentAttEvents {
		child := childByID[ev.studentID]
		if child == nil {
			continue
		}
		badgeZh, badgeEn, tone := "正常到校", "Present", "emerald"
		var actionHint any
		switch ev.status {
		case "late":
			badgeZh, badgeEn, tone = "迟到", "Late", "amber"
			actionHint = "late"
		case "absent":
			badgeZh, badgeEn, tone = "缺勤", "Absent", "rose"
			actionHint = "absent"
		case "excused":
			badgeZh, badgeEn, tone = "已请假", "Excused", "slate"
		}
		titleZh, titleEn, detailZh, detailEn := BuildParentAttendanceTimelineText(
			ev.recordDate, ev.periodLabel, badgeZh, badgeEn, ev.noteZh, ev.noteEn,
		)
		cname, cnameEn := ev.className, ev.classNameEn
		if cname == "" {
			if meta, ok := classMetaByID[ev.classID]; ok {
				cname, cnameEn = meta.nameZh, meta.nameEn
			} else {
				cname, cnameEn = child.className, child.classNameEn
			}
		}
		item := map[string]any{
			"id":          "tl_att_" + ev.id,
			"type":        "attendance",
			"timestamp":   ResolveParentAttendanceTimelineTimestamp(ev.recordDate, ev.slotStartTime, ev.createdAt, loc),
			"recordDate":  ev.recordDate,
			"titleZh":     titleZh,
			"titleEn":     titleEn,
			"detailZh":    detailZh,
			"detailEn":    detailEn,
			"badgeZh":     badgeZh,
			"badgeEn":     badgeEn,
			"tone":        tone,
			"classId":     ev.classID,
			"className":   cname,
			"classNameEn": cnameEn,
			"studentId":   ev.studentID,
			"childName":   child.displayName,
			"childNameEn": child.displayNameEn,
		}
		if actionHint != nil {
			item["actionHint"] = actionHint
		}
		timeline = append(timeline, item)
	}

	timeline = append(timeline, gradeTimelineEvents...)

	unreadAnnouncements := 0
	seenTimelineAnn := make(map[string]struct{})
	for i, ann := range announcements {
		if !ann.AcknowledgedByMe {
			unreadAnnouncements++
		}
		if i >= 20 {
			continue
		}
		if _, dup := seenTimelineAnn[ann.ID]; dup {
			continue
		}
		seenTimelineAnn[ann.ID] = struct{}{}

		badgeZh, badgeEn, tone := "校园公告", "Notice", "indigo"
		if ann.Priority == "urgent" {
			badgeZh, badgeEn, tone = "重要提醒", "Important", "amber"
		}
		item := map[string]any{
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
		}
		if ann.ClassID != nil && *ann.ClassID != "" {
			item["classId"] = *ann.ClassID
			if ann.ClassName != nil && *ann.ClassName != "" {
				item["className"] = *ann.ClassName
			} else if meta, ok := classMetaByID[*ann.ClassID]; ok {
				item["className"] = meta.nameZh
			}
			if ann.ClassNameEn != nil && *ann.ClassNameEn != "" {
				item["classNameEn"] = *ann.ClassNameEn
			} else if meta, ok := classMetaByID[*ann.ClassID]; ok {
				item["classNameEn"] = meta.nameEn
			}
			if stuList := studentsByClassID[*ann.ClassID]; len(stuList) == 1 {
				if child := childByID[stuList[0]]; child != nil {
					item["studentId"] = child.studentID
					item["childName"] = child.displayName
					item["childNameEn"] = child.displayNameEn
				}
			}
		}
		timeline = append(timeline, item)
	}

	slices.SortFunc(timeline, func(a, b map[string]any) int {
		return cmp.Compare(b["timestamp"].(string), a["timestamp"].(string))
	})
	if len(timeline) > 60 {
		timeline = timeline[:60]
	}

	return map[string]any{
		"children":             childrenPayload,
		"todayTodoAssignments": todayTodoAssignments,
		"attendanceSummaries":  attendanceSummaries,
		"announcements":        announcements,
		"timeline":             timeline,
		"todayDateKey":         todayDateKey,
		"summary": map[string]any{
			"childCount":          len(children),
			"pendingAssignments":  sumPending,
			"dueTodayAssignments": totalDueToday,
			"overdueAssignments":  totalOverdue,
			"returnedAssignments": sumReturned,
			"attendanceRate":      overallAtt.Rate,
			"absentCount":         sumAbsent,
			"lateCount":           sumLate,
			"unreadAnnouncements": unreadAnnouncements,
			"lowScoreCount":       totalLowScore,
			"gradeThreshold":      parentGradeThreshold,
		},
	}, nil
}
