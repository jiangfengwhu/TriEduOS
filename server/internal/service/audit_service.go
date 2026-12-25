package service

import (
	"context"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

// AuditRequestMeta carries HTTP request provenance through context.Context for audit persistence.
type AuditRequestMeta struct {
	IPAddress string
	UserAgent string
	RequestID string
}

type auditMetaContextKey struct{}

// WithAuditRequestMeta attaches client IP, User-Agent, and Request ID to ctx.
func WithAuditRequestMeta(ctx context.Context, meta AuditRequestMeta) context.Context {
	if ctx == nil {
		ctx = context.Background()
	}
	cleaned := AuditRequestMeta{
		IPAddress: truncateAuditString(strings.TrimSpace(meta.IPAddress), 128),
		UserAgent: truncateAuditString(strings.TrimSpace(meta.UserAgent), 512),
		RequestID: truncateAuditString(strings.TrimSpace(meta.RequestID), 128),
	}
	return context.WithValue(ctx, auditMetaContextKey{}, cleaned)
}

// AuditRequestMetaFromContext extracts request provenance from ctx, falling back to
// observability.RequestIDFromContext if RequestID was not explicitly set in AuditRequestMeta.
func AuditRequestMetaFromContext(ctx context.Context) AuditRequestMeta {
	if ctx == nil {
		return AuditRequestMeta{}
	}
	meta, _ := ctx.Value(auditMetaContextKey{}).(AuditRequestMeta)
	if meta.RequestID == "" {
		meta.RequestID = strings.TrimSpace(observability.RequestIDFromContext(ctx))
	}
	return meta
}

// AuditRecordInput describes a single high-risk action to persist to security_audit_logs.
type AuditRecordInput struct {
	SchoolID       string
	ActorID        string
	ActorRole      string
	Action         string
	ResourceType   string
	ResourceID     string
	BeforeSnapshot map[string]any
	AfterSnapshot  map[string]any
	IPAddress      string
	UserAgent      string
	RequestID      string
}

// AuditSnapshotLoader optionally loads non-sensitive metadata snapshots prior to destructive actions.
type AuditSnapshotLoader interface {
	LoadAnnouncementSnapshot(ctx context.Context, annID string) (map[string]any, error)
	LoadMessageSnapshot(ctx context.Context, messageID string) (map[string]any, error)
	LoadSchoolQuestionSnapshot(ctx context.Context, questionID string) (map[string]any, error)
	LoadCommentTemplateSnapshot(ctx context.Context, templateID string) (map[string]any, error)
	LoadDocumentSnapshot(ctx context.Context, docID string) (map[string]any, error)
}

// AuditService coordinates sanitized persistence and school-isolated read-only queries
// for security_audit_logs.
type AuditService struct {
	store  repository.AuditStore
	loader AuditSnapshotLoader
	now    func() time.Time
}

func NewAuditService(store repository.AuditStore) *AuditService {
	var loader AuditSnapshotLoader
	if l, ok := store.(AuditSnapshotLoader); ok {
		loader = l
	}
	return &AuditService{
		store:  store,
		loader: loader,
		now:    func() time.Time { return time.Now().UTC() },
	}
}

// Record persists a sanitized audit record outside an explicit transaction.
// Errors are never silently ignored: failures emit a structured error alert and return an error.
func (s *AuditService) Record(ctx context.Context, in AuditRecordInput) error {
	return s.RecordTx(ctx, nil, in)
}

// RecordTx persists a sanitized audit record within tx when non-nil, or via the pool otherwise.
// Errors are never silently ignored: failures emit a structured error alert and return an error.
func (s *AuditService) RecordTx(ctx context.Context, tx pgx.Tx, in AuditRecordInput) error {
	if s == nil || s.store == nil {
		err := apierror.Internal("Security audit store is not configured")
		slog.ErrorContext(ctx, "security_audit_write_failed",
			slog.String("action", in.Action),
			slog.String("resource_type", in.ResourceType),
			slog.String("resource_id", in.ResourceID),
			slog.String("error", err.Error()),
		)
		return err
	}

	action := strings.TrimSpace(in.Action)
	resourceType := strings.TrimSpace(in.ResourceType)
	if action == "" || resourceType == "" {
		err := apierror.Internal("Security audit action and resourceType are required")
		slog.ErrorContext(ctx, "security_audit_write_failed",
			slog.String("action", action),
			slog.String("resource_type", resourceType),
			slog.String("error", err.Error()),
		)
		return err
	}

	meta := AuditRequestMetaFromContext(ctx)
	ipAddr := strings.TrimSpace(in.IPAddress)
	if ipAddr == "" {
		ipAddr = meta.IPAddress
	}
	userAgent := strings.TrimSpace(in.UserAgent)
	if userAgent == "" {
		userAgent = meta.UserAgent
	}
	requestID := strings.TrimSpace(in.RequestID)
	if requestID == "" {
		requestID = meta.RequestID
	}

	payload := repository.SecurityAuditLogInput{
		ID:             auth.NewID("aud", 12),
		SchoolID:       strings.TrimSpace(in.SchoolID),
		ActorID:        strings.TrimSpace(in.ActorID),
		ActorRole:      strings.TrimSpace(in.ActorRole),
		Action:         action,
		ResourceType:   resourceType,
		ResourceID:     strings.TrimSpace(in.ResourceID),
		BeforeSnapshot: SanitizeAuditSnapshot(in.BeforeSnapshot),
		AfterSnapshot:  SanitizeAuditSnapshot(in.AfterSnapshot),
		IPAddress:      truncateAuditString(ipAddr, 128),
		UserAgent:      truncateAuditString(userAgent, 512),
		RequestID:      truncateAuditString(requestID, 128),
		CreatedAt:      s.now().UTC(),
	}

	var err error
	if tx != nil {
		err = s.store.InsertTx(ctx, tx, payload)
	} else {
		err = s.store.Insert(ctx, payload)
	}
	if err != nil {
		slog.ErrorContext(ctx, "security_audit_write_failed",
			slog.String("school_id", payload.SchoolID),
			slog.String("actor_id", payload.ActorID),
			slog.String("actor_role", payload.ActorRole),
			slog.String("action", payload.Action),
			slog.String("resource_type", payload.ResourceType),
			slog.String("resource_id", payload.ResourceID),
			slog.String("request_id", payload.RequestID),
			slog.String("error", err.Error()),
		)
		return apierror.Internal(fmt.Sprintf("Failed to record security audit log for %s", payload.Action))
	}
	return nil
}

// ListAuditLogs returns school-scoped security audit logs for an authenticated admin user.
func (s *AuditService) ListAuditLogs(
	ctx context.Context,
	admin *auth.AuthUser,
	filter repository.SecurityAuditLogFilter,
) ([]repository.SecurityAuditLog, int64, error) {
	if admin == nil || admin.Role != "admin" {
		return nil, 0, apierror.Forbidden("FORBIDDEN", "Only school administrators can query security audit logs")
	}
	if strings.TrimSpace(admin.SchoolID) == "" {
		return nil, 0, apierror.Forbidden("FORBIDDEN", "Administrator school scope is required")
	}
	if s == nil || s.store == nil {
		return nil, 0, apierror.Internal("Security audit store is not configured")
	}

	if filter.From != nil && filter.To != nil && filter.From.After(*filter.To) {
		return nil, 0, apierror.BadRequest("INVALID_TIME_RANGE", "'from' must not be later than 'to'")
	}

	// Strictly enforce tenant isolation: always override SchoolID with the authenticated admin's school.
	filter.SchoolID = strings.TrimSpace(admin.SchoolID)
	if filter.Limit <= 0 {
		filter.Limit = 20
	} else if filter.Limit > 100 {
		filter.Limit = 100
	}
	if filter.Offset < 0 {
		filter.Offset = 0
	}

	logs, total, err := s.store.List(ctx, filter)
	if err != nil {
		slog.ErrorContext(ctx, "security_audit_query_failed",
			slog.String("school_id", filter.SchoolID),
			slog.String("actor_id", admin.ID),
			slog.String("error", err.Error()),
		)
		return nil, 0, apierror.Internal("Failed to query security audit logs")
	}
	return logs, total, nil
}

func (s *AuditService) LoadAnnouncementSnapshot(ctx context.Context, annID string) map[string]any {
	if s == nil || s.loader == nil {
		return nil
	}
	snap, err := s.loader.LoadAnnouncementSnapshot(ctx, annID)
	if err != nil {
		return nil
	}
	return snap
}

func (s *AuditService) LoadMessageSnapshot(ctx context.Context, messageID string) map[string]any {
	if s == nil || s.loader == nil {
		return nil
	}
	snap, err := s.loader.LoadMessageSnapshot(ctx, messageID)
	if err != nil {
		return nil
	}
	return snap
}

func (s *AuditService) LoadSchoolQuestionSnapshot(ctx context.Context, questionID string) map[string]any {
	if s == nil || s.loader == nil {
		return nil
	}
	snap, err := s.loader.LoadSchoolQuestionSnapshot(ctx, questionID)
	if err != nil {
		return nil
	}
	return snap
}

func (s *AuditService) LoadCommentTemplateSnapshot(ctx context.Context, templateID string) map[string]any {
	if s == nil || s.loader == nil {
		return nil
	}
	snap, err := s.loader.LoadCommentTemplateSnapshot(ctx, templateID)
	if err != nil {
		return nil
	}
	return snap
}

func (s *AuditService) LoadDocumentSnapshot(ctx context.Context, docID string) map[string]any {
	if s == nil || s.loader == nil {
		return nil
	}
	snap, err := s.loader.LoadDocumentSnapshot(ctx, docID)
	if err != nil {
		return nil
	}
	return snap
}

var forbiddenAuditKeySubstrings = []string{
	"password",
	"passwd",
	"pwd",
	"secret",
	"token",
	"cookie",
	"jwt",
	"authorization",
	"salt",
	"hash",
	"credential",
	"api_key",
	"apikey",
	"private_key",
	"privatekey",
	"session",
}

// SanitizeAuditSnapshot strips any sensitive keys (passwords, hashes, salts, cookies, JWTs,
// reset tokens, credentials, secrets) recursively and truncates overly long string values.
func SanitizeAuditSnapshot(raw map[string]any) map[string]any {
	if len(raw) == 0 {
		return map[string]any{}
	}
	out := make(map[string]any, len(raw))
	for k, v := range raw {
		if isSensitiveAuditKey(k) {
			continue
		}
		out[k] = sanitizeAuditValue(v, 0)
	}
	return out
}

func isSensitiveAuditKey(key string) bool {
	lower := strings.ToLower(strings.TrimSpace(key))
	if lower == "" {
		return false
	}
	for _, sub := range forbiddenAuditKeySubstrings {
		if strings.Contains(lower, sub) {
			return true
		}
	}
	return false
}

func sanitizeAuditValue(v any, depth int) any {
	if depth > 6 {
		return "[truncated]"
	}
	switch val := v.(type) {
	case nil:
		return nil
	case string:
		return truncateAuditString(val, 2048)
	case *string:
		if val == nil {
			return nil
		}
		return truncateAuditString(*val, 2048)
	case map[string]any:
		res := make(map[string]any, len(val))
		for k, item := range val {
			if isSensitiveAuditKey(k) {
				continue
			}
			res[k] = sanitizeAuditValue(item, depth+1)
		}
		return res
	case []map[string]any:
		res := make([]map[string]any, 0, len(val))
		for _, item := range val {
			if sanitized, ok := sanitizeAuditValue(item, depth+1).(map[string]any); ok {
				res = append(res, sanitized)
			}
		}
		return res
	case []any:
		res := make([]any, 0, len(val))
		for _, item := range val {
			res = append(res, sanitizeAuditValue(item, depth+1))
		}
		return res
	case []string:
		res := make([]string, len(val))
		for i, item := range val {
			res[i] = truncateAuditString(item, 512)
		}
		return res
	default:
		return val
	}
}

func truncateAuditString(s string, maxRunes int) string {
	if maxRunes <= 0 {
		return ""
	}
	runes := []rune(s)
	if len(runes) <= maxRunes {
		return s
	}
	return string(runes[:maxRunes])
}
