package service

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

const (
	MaxFeedbackDescriptionRunes = 2000
	MaxFeedbackNoteRunes        = 500
)

type SubmitFeedbackInput struct {
	Category    string         `json:"category"`
	Description string         `json:"description"`
	Diagnostics map[string]any `json:"diagnostics,omitempty"`
}

type FeedbackService struct {
	store repository.FeedbackStore
}

func NewFeedbackService(store repository.FeedbackStore) *FeedbackService {
	return &FeedbackService{store: store}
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
		RequestID:       strings.TrimSpace(requestID),
		CreatedAt:       now,
	})
	if err != nil {
		return nil, apierror.Internal("保存问题反馈失败，请稍后重试")
	}
	return ticket, nil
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
	return before, updated, nil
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

func generateFeedbackReceiptCode(now time.Time) string {
	buf := make([]byte, 3)
	_, _ = rand.Read(buf)
	return fmt.Sprintf("FB-%s-%s", now.UTC().Format("20060102"), strings.ToUpper(hex.EncodeToString(buf)))
}
