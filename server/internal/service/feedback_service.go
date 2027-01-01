package service

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/storage"
)

const (
	MaxFeedbackDescriptionRunes = 2000
	MaxFeedbackNoteRunes        = 500
	MaxFeedbackAttachments      = 3
)

type SubmitFeedbackInput struct {
	Category      string         `json:"category"`
	Description   string         `json:"description"`
	Diagnostics   map[string]any `json:"diagnostics,omitempty"`
	AttachmentIDs []string       `json:"attachmentIds,omitempty"`
}

// FeedbackNotificationDispatcher dispatches feedback status notifications non-blockingly.
type FeedbackNotificationDispatcher func(ctx context.Context, items []repository.NotificationInput) error

type FeedbackService struct {
	store           repository.FeedbackStore
	storageSvc      *StorageService
	notifier        FeedbackNotificationDispatcher
	notifyWG        sync.WaitGroup
	errorRecorderMu sync.RWMutex
	errorRecorder   observability.ErrorRecorder
}

// SetErrorRecorder attaches an optional observability.ErrorRecorder for async feedback notifications.
func (s *FeedbackService) SetErrorRecorder(r observability.ErrorRecorder) {
	if s == nil {
		return
	}
	s.errorRecorderMu.Lock()
	s.errorRecorder = r
	s.errorRecorderMu.Unlock()
}

func (s *FeedbackService) getErrorRecorder() observability.ErrorRecorder {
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

func NewFeedbackService(store repository.FeedbackStore) *FeedbackService {
	return &FeedbackService{store: store}
}

func (s *FeedbackService) SetStorageService(storageSvc *StorageService) {
	if s != nil {
		s.storageSvc = storageSvc
	}
}

func (s *FeedbackService) SetNotificationPool(pool *pgxpool.Pool) {
	if s == nil || pool == nil {
		return
	}
	s.notifier = func(ctx context.Context, items []repository.NotificationInput) error {
		repository.DispatchNotifications(ctx, pool, items)
		return nil
	}
}

func (s *FeedbackService) SetNotifier(fn FeedbackNotificationDispatcher) {
	if s != nil {
		s.notifier = fn
	}
}

// WaitPendingNotifications waits for any in-flight async status notifications to finish.
// Primarily useful for deterministic unit tests.
func (s *FeedbackService) WaitPendingNotifications() {
	if s != nil {
		s.notifyWG.Wait()
	}
}

func (s *FeedbackService) UploadFeedbackAttachment(
	ctx context.Context,
	user *auth.AuthUser,
	filename, contentType string,
	body io.Reader,
) (*repository.FeedbackAttachment, error) {
	if s == nil || s.store == nil {
		return nil, apierror.Internal("反馈服务暂不可用，请稍后重试")
	}
	if s.storageSvc == nil {
		return nil, apierror.New(503, "STORAGE_UNAVAILABLE", "附件存储服务暂不可用，请稍后重试")
	}
	if user == nil || strings.TrimSpace(user.ID) == "" {
		return nil, apierror.Unauthorized("UNAUTHORIZED", "请先登录后再上传截图附件")
	}
	schoolID := strings.TrimSpace(user.SchoolID)
	if schoolID == "" {
		return nil, apierror.Forbidden("SCHOOL_SCOPE_REQUIRED", "当前账号未绑定所属学校，无法上传反馈截图")
	}

	obj, err := s.storageSvc.UploadMultipartStream(
		ctx,
		user,
		string(storage.CategoryFeedbackAttachments),
		user.ID,
		filename,
		contentType,
		body,
	)
	if err != nil {
		return nil, err
	}

	now := time.Now().UTC()
	att, err := s.store.CreateFeedbackAttachment(ctx, repository.CreateFeedbackAttachmentInput{
		ID:          generateFeedbackAttachmentID(),
		SchoolID:    schoolID,
		UserID:      strings.TrimSpace(user.ID),
		StorageKey:  obj.Key,
		Filename:    obj.Filename,
		ContentType: obj.ContentType,
		Size:        obj.Size,
		CreatedAt:   now,
	})
	if err != nil {
		return nil, apierror.Internal("保存截图附件元数据失败，请稍后重试")
	}
	return att, nil
}

func (s *FeedbackService) OpenFeedbackAttachment(
	ctx context.Context,
	user *auth.AuthUser,
	attachmentID string,
) (*DownloadResult, error) {
	if s == nil || s.store == nil {
		return nil, apierror.Internal("反馈服务暂不可用")
	}
	if s.storageSvc == nil {
		return nil, apierror.New(503, "STORAGE_UNAVAILABLE", "附件存储服务暂不可用")
	}
	if user == nil || strings.TrimSpace(user.ID) == "" {
		return nil, apierror.Unauthorized("UNAUTHORIZED", "请先登录后再查看截图附件")
	}
	schoolID := strings.TrimSpace(user.SchoolID)
	if schoolID == "" {
		return nil, apierror.Forbidden("SCHOOL_SCOPE_REQUIRED", "当前账号未绑定所属学校")
	}

	att, err := s.store.GetFeedbackAttachmentByID(ctx, strings.TrimSpace(attachmentID))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, apierror.NotFound("ATTACHMENT_NOT_FOUND", "未找到对应的截图附件")
		}
		return nil, apierror.Internal("读取截图附件信息失败")
	}

	if att.SchoolID != schoolID {
		return nil, apierror.Forbidden("FORBIDDEN", "无权查看其他学校的反馈截图附件")
	}
	if user.Role != "admin" && att.UserID != strings.TrimSpace(user.ID) {
		return nil, apierror.Forbidden("FORBIDDEN", "仅工单提交人或本校管理员可查看该截图附件")
	}

	return s.storageSvc.Download(ctx, user, att.StorageKey, "inline")
}

func (s *FeedbackService) SubmitFeedback(
	ctx context.Context,
	user *auth.AuthUser,
	requestID string,
	in SubmitFeedbackInput,
) (*repository.UserFeedbackTicket, error) {
	if s == nil || s.store == nil {
		return nil, apierror.Internal("反馈服务暂不可用，请稍后重试")
	}
	if user == nil || strings.TrimSpace(user.ID) == "" {
		return nil, apierror.Unauthorized("UNAUTHORIZED", "请先登录后再提交问题反馈")
	}
	schoolID := strings.TrimSpace(user.SchoolID)
	if schoolID == "" {
		return nil, apierror.Forbidden("SCHOOL_SCOPE_REQUIRED", "当前账号未绑定所属学校，无法提交校内反馈")
	}

	category := normalizeFeedbackCategory(in.Category)
	if category == "" {
		return nil, apierror.BadRequest("INVALID_FEEDBACK_CATEGORY", "请选择有效的问题类型（功能异常、体验建议或网络同步问题）")
	}

	desc := strings.TrimSpace(in.Description)
	if desc == "" {
		return nil, apierror.BadRequest("EMPTY_FEEDBACK_DESCRIPTION", "请填写具体的问题描述或改进建议")
	}
	if utf8.RuneCountInString(desc) > MaxFeedbackDescriptionRunes {
		return nil, apierror.BadRequest("FEEDBACK_DESCRIPTION_TOO_LONG", fmt.Sprintf("反馈说明最多支持 %d 个字符，请精简后再提交", MaxFeedbackDescriptionRunes))
	}

	uniqueAttIDs := normalizeAttachmentIDs(in.AttachmentIDs)
	if len(in.AttachmentIDs) > MaxFeedbackAttachments || len(uniqueAttIDs) > MaxFeedbackAttachments {
		return nil, apierror.BadRequest("TOO_MANY_ATTACHMENTS", fmt.Sprintf("单条反馈最多支持上传 %d 张截图附件", MaxFeedbackAttachments))
	}

	var attachments []repository.FeedbackAttachment
	if len(uniqueAttIDs) > 0 {
		resolved, err := s.store.ResolveUserFeedbackAttachments(ctx, schoolID, strings.TrimSpace(user.ID), uniqueAttIDs)
		if err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return nil, apierror.BadRequest("INVALID_FEEDBACK_ATTACHMENT", "所选截图附件无效、已被其他工单使用或不属于当前账号")
			}
			return nil, apierror.Internal("校验截图附件失败，请稍后重试")
		}
		attachments = resolved
	}

	// Sanitize description and diagnostics to guarantee zero credentials/PII leakage.
	safeDesc := observability.RedactString(desc, MaxFeedbackDescriptionRunes*4)
	safeDiagnostics := sanitizeFeedbackDiagnostics(in.Diagnostics)

	now := time.Now().UTC()
	id := generateFeedbackID()
	receiptCode := generateFeedbackReceiptCode(now)

	displayName := strings.TrimSpace(user.DisplayName)
	if displayName == "" {
		displayName = user.Role
	}

	ticket, err := s.store.CreateFeedback(ctx, repository.CreateFeedbackInput{
		ID:              id,
		ReceiptCode:     receiptCode,
		SchoolID:        schoolID,
		UserID:          strings.TrimSpace(user.ID),
		UserRole:        strings.TrimSpace(user.Role),
		UserDisplayName: displayName,
		Category:        category,
		Description:     safeDesc,
		Diagnostics:     safeDiagnostics,
		Attachments:     attachments,
		RequestID:       strings.TrimSpace(requestID),
		CreatedAt:       now,
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, apierror.BadRequest("INVALID_FEEDBACK_ATTACHMENT", "所选截图附件无效或已被其他工单关联")
		}
		return nil, apierror.Internal("保存问题反馈失败，请稍后重试")
	}
	return ticket, nil
}

func (s *FeedbackService) ListMyFeedback(
	ctx context.Context,
	user *auth.AuthUser,
	status string,
	limit, offset int,
) ([]repository.UserFeedbackTicket, int64, repository.FeedbackSummary, error) {
	if s == nil || s.store == nil {
		return []repository.UserFeedbackTicket{}, 0, repository.FeedbackSummary{}, nil
	}
	if user == nil || strings.TrimSpace(user.ID) == "" {
		return nil, 0, repository.FeedbackSummary{}, apierror.Unauthorized("UNAUTHORIZED", "请先登录后再查看个人反馈记录")
	}
	schoolID := strings.TrimSpace(user.SchoolID)
	if schoolID == "" {
		return nil, 0, repository.FeedbackSummary{}, apierror.Forbidden("SCHOOL_SCOPE_REQUIRED", "当前账号未绑定所属学校，无法查看校内反馈记录")
	}
	trimmedStatus := strings.TrimSpace(status)
	if trimmedStatus != "" && trimmedStatus != "all" && normalizeFeedbackStatus(trimmedStatus) == "" {
		return nil, 0, repository.FeedbackSummary{}, apierror.BadRequest("INVALID_STATUS", "无效的反馈状态筛选条件")
	}
	if limit <= 0 {
		limit = 20
	}
	if limit > repository.MaxMyFeedbackPageLimit {
		limit = repository.MaxMyFeedbackPageLimit
	}
	if offset < 0 {
		offset = 0
	}
	return s.store.ListMyFeedback(ctx, repository.MyFeedbackListFilter{
		SchoolID: schoolID,
		UserID:   strings.TrimSpace(user.ID),
		Status:   trimmedStatus,
		Limit:    limit,
		Offset:   offset,
	})
}

func (s *FeedbackService) ListSchoolFeedback(
	ctx context.Context,
	filter repository.FeedbackListFilter,
) ([]repository.UserFeedbackTicket, int64, repository.FeedbackSummary, error) {
	if s == nil || s.store == nil {
		return []repository.UserFeedbackTicket{}, 0, repository.FeedbackSummary{}, nil
	}
	if strings.TrimSpace(filter.SchoolID) == "" {
		return nil, 0, repository.FeedbackSummary{}, apierror.Forbidden("SCHOOL_SCOPE_REQUIRED", "当前管理员未绑定所属学校，无法查询校内反馈")
	}
	if filter.Status != "" && filter.Status != "all" && normalizeFeedbackStatus(filter.Status) == "" {
		return nil, 0, repository.FeedbackSummary{}, apierror.BadRequest("INVALID_STATUS", "无效的反馈状态筛选条件")
	}
	if filter.Category != "" && filter.Category != "all" && normalizeFeedbackCategory(filter.Category) == "" {
		return nil, 0, repository.FeedbackSummary{}, apierror.BadRequest("INVALID_CATEGORY", "无效的反馈类型筛选条件")
	}
	return s.store.ListFeedback(ctx, filter)
}

func (s *FeedbackService) UpdateSchoolFeedbackStatus(
	ctx context.Context,
	schoolID, feedbackID, rawStatus, resolutionNote, actorID string,
) (*repository.UserFeedbackTicket, *repository.UserFeedbackTicket, error) {
	if s == nil || s.store == nil {
		return nil, nil, apierror.Internal("反馈服务暂不可用")
	}
	if strings.TrimSpace(schoolID) == "" {
		return nil, nil, apierror.Forbidden("SCHOOL_SCOPE_REQUIRED", "当前管理员未绑定所属学校")
	}
	status := normalizeFeedbackStatus(rawStatus)
	if status == "" {
		return nil, nil, apierror.BadRequest("INVALID_STATUS", "无效的反馈工单状态（支持 open、in_progress、resolved、closed）")
	}
	note := strings.TrimSpace(resolutionNote)
	if utf8.RuneCountInString(note) > MaxFeedbackNoteRunes {
		return nil, nil, apierror.BadRequest("RESOLUTION_NOTE_TOO_LONG", fmt.Sprintf("处理备注最多支持 %d 个字符", MaxFeedbackNoteRunes))
	}
	before, updated, err := s.store.UpdateFeedbackStatus(ctx, schoolID, feedbackID, status, note, actorID, time.Now().UTC())
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil, apierror.NotFound("FEEDBACK_NOT_FOUND", "未找到对应的反馈工单或无权访问其他学校的数据")
		}
		return nil, nil, apierror.Internal("更新反馈状态失败")
	}

	s.dispatchStatusNotificationAsync(ctx, before, updated)
	return before, updated, nil
}

func (s *FeedbackService) dispatchStatusNotificationAsync(
	parentCtx context.Context,
	before, updated *repository.UserFeedbackTicket,
) {
	if s == nil || s.notifier == nil || before == nil || updated == nil {
		return
	}
	if updated.Status != repository.FeedbackStatusInProgress &&
		updated.Status != repository.FeedbackStatusResolved &&
		updated.Status != repository.FeedbackStatusClosed {
		return
	}
	statusChanged := before.Status != updated.Status
	noteChanged := strings.TrimSpace(before.ResolutionNote) != strings.TrimSpace(updated.ResolutionNote)
	if !statusChanged && !noteChanged {
		return
	}
	if strings.TrimSpace(updated.UserID) == "" || strings.TrimSpace(updated.SchoolID) == "" {
		return
	}

	statusLabelZh, statusLabelEn := feedbackStatusLabels(updated.Status)
	safeNote := observability.RedactString(strings.TrimSpace(updated.ResolutionNote), 180)

	bodyZh := fmt.Sprintf("您提交的反馈工单（%s）状态已更新为「%s」。", updated.ReceiptCode, statusLabelZh)
	bodyEn := fmt.Sprintf("Your feedback ticket (%s) status has been updated to %s.", updated.ReceiptCode, statusLabelEn)
	if safeNote != "" {
		bodyZh = fmt.Sprintf("%s 处理说明：%s", bodyZh, safeNote)
		bodyEn = fmt.Sprintf("%s Note: %s", bodyEn, safeNote)
	}

	targetEntityID := updated.ID
	item := repository.NotificationInput{
		SchoolID:       updated.SchoolID,
		UserID:         updated.UserID,
		Role:           updated.UserRole,
		Category:       "message",
		Severity:       "info",
		Title:          fmt.Sprintf("反馈工单 %s %s", updated.ReceiptCode, statusLabelZh),
		TitleEn:        fmt.Sprintf("Feedback %s %s", updated.ReceiptCode, statusLabelEn),
		Body:           bodyZh,
		BodyEn:         bodyEn,
		TargetView:     "feedback",
		TargetEntityID: &targetEntityID,
	}

	baseCtx := context.Background()
	if parentCtx != nil {
		baseCtx = context.WithoutCancel(parentCtx)
	}
	notifier := s.notifier
	feedbackID := updated.ID
	receiptCode := updated.ReceiptCode

	s.notifyWG.Add(1)
	observability.SafeGo(baseCtx, "feedback_status_notification", observability.ErrorRecorderFunc(func(errCtx context.Context, rec observability.ServerErrorRecord) {
		if r := s.getErrorRecorder(); r != nil {
			r.RecordBackendError(errCtx, rec)
		}
	}), func() {
		defer s.notifyWG.Done()
		defer func() {
			if r := recover(); r != nil {
				observability.RecordRecoveredPanic(
					baseCtx,
					"feedback_status_notification",
					s.getErrorRecorder(),
					r,
					slog.String("feedback_id", feedbackID),
					slog.String("receipt_code", receiptCode),
				)
			}
		}()
		notifyCtx, cancel := context.WithTimeout(baseCtx, 5*time.Second)
		defer cancel()
		if err := notifier(notifyCtx, []repository.NotificationInput{item}); err != nil {
			slog.WarnContext(notifyCtx, "feedback_status_notification_failed",
				slog.String("feedback_id", feedbackID),
				slog.String("receipt_code", receiptCode),
				slog.String("error", observability.RedactString(err.Error(), 256)),
			)
		}
	})
}

func feedbackStatusLabels(status string) (string, string) {
	switch status {
	case repository.FeedbackStatusInProgress:
		return "处理中", "In Progress"
	case repository.FeedbackStatusResolved:
		return "已解决", "Resolved"
	case repository.FeedbackStatusClosed:
		return "已关闭", "Closed"
	default:
		return "待处理", "Open"
	}
}

func normalizeAttachmentIDs(raw []string) []string {
	if len(raw) == 0 {
		return nil
	}
	seen := make(map[string]struct{}, len(raw))
	out := make([]string, 0, len(raw))
	for _, id := range raw {
		trimmed := strings.TrimSpace(id)
		if trimmed == "" {
			continue
		}
		if _, dup := seen[trimmed]; dup {
			continue
		}
		seen[trimmed] = struct{}{}
		out = append(out, trimmed)
	}
	return out
}

func normalizeFeedbackCategory(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case repository.FeedbackCategoryBug:
		return repository.FeedbackCategoryBug
	case repository.FeedbackCategorySuggestion:
		return repository.FeedbackCategorySuggestion
	case repository.FeedbackCategoryNetworkSync:
		return repository.FeedbackCategoryNetworkSync
	default:
		return ""
	}
}

func normalizeFeedbackStatus(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case repository.FeedbackStatusOpen:
		return repository.FeedbackStatusOpen
	case repository.FeedbackStatusInProgress:
		return repository.FeedbackStatusInProgress
	case repository.FeedbackStatusResolved:
		return repository.FeedbackStatusResolved
	case repository.FeedbackStatusClosed:
		return repository.FeedbackStatusClosed
	default:
		return ""
	}
}

// allowedDiagnosticKeys strictly allowlists non-sensitive diagnostic fields so cookies,
// auth tokens, personal AI keys, or student PII can never be persisted.
var allowedDiagnosticKeys = map[string]struct{}{
	"route":             {},
	"activeTab":         {},
	"role":              {},
	"browserSummary":    {},
	"isOnline":          {},
	"offlineQueueCount": {},
	"lastRequestId":     {},
	"releaseVersion":    {},
	"capturedAt":        {},
	"viewport":          {},
	"locale":            {},
}

func sanitizeFeedbackDiagnostics(raw map[string]any) map[string]any {
	if len(raw) == 0 {
		return nil
	}
	out := make(map[string]any, len(allowedDiagnosticKeys))
	for k, v := range raw {
		if _, allowed := allowedDiagnosticKeys[k]; !allowed {
			continue
		}
		switch val := v.(type) {
		case string:
			out[k] = observability.RedactString(strings.TrimSpace(val), 256)
		case bool:
			out[k] = val
		case float64:
			out[k] = int64(val)
		case int:
			out[k] = val
		case int64:
			out[k] = val
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func generateFeedbackID() string {
	buf := make([]byte, 8)
	_, _ = rand.Read(buf)
	return "fbk_" + hex.EncodeToString(buf)
}

func generateFeedbackAttachmentID() string {
	buf := make([]byte, 8)
	_, _ = rand.Read(buf)
	return "fba_" + hex.EncodeToString(buf)
}

func generateFeedbackReceiptCode(now time.Time) string {
	buf := make([]byte, 3)
	_, _ = rand.Read(buf)
	return fmt.Sprintf("FB-%s-%s", now.UTC().Format("20060102"), strings.ToUpper(hex.EncodeToString(buf)))
}
