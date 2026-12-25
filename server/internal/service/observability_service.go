package service

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"log/slog"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

const (
	defaultObsQueueSize          = 256
	defaultObsWriteTimeout       = 2 * time.Second
	defaultObsEventRetentionDays = 30
	defaultObsGroupRetentionDays = 90
	defaultObsCleanupBatchSize   = 500
)

var (
	reNormUUID  = regexp.MustCompile(`\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b`)
	reNormHexID = regexp.MustCompile(`\b[a-z]{2,6}_[0-9a-fA-F]{8,}\b`)
	reNormNum   = regexp.MustCompile(`\b\d{4,}\b`)
	reNormSpace = regexp.MustCompile(`\s+`)
)

// ClientErrorPayload is a single client-reported error item sent to POST /api/v1/telemetry/client-errors.
type ClientErrorPayload struct {
	EventID        string         `json:"eventId,omitempty"`
	RequestID      string         `json:"requestId,omitempty"`
	ErrorType      string         `json:"errorType"`
	Message        string         `json:"message"`
	Stack          string         `json:"stack,omitempty"`
	ComponentStack string         `json:"componentStack,omitempty"`
	Route          string         `json:"route,omitempty"`
	ReleaseVersion string         `json:"releaseVersion,omitempty"`
	HTTPStatus     *int           `json:"httpStatus,omitempty"`
	Metadata       map[string]any `json:"metadata,omitempty"`
}

// ClientIngestResult reports how many client events were accepted or dropped by rate limiting / validation.
type ClientIngestResult struct {
	Accepted  int    `json:"accepted"`
	Dropped   int    `json:"dropped"`
	RequestID string `json:"requestId,omitempty"`
}

// ErrorGroupDetailResponse pairs an error group with its recent sampled events.
type ErrorGroupDetailResponse struct {
	Group  repository.ObservabilityErrorGroup   `json:"group"`
	Events []repository.ObservabilityErrorEvent `json:"events"`
}

// ObservabilityService coordinates error redaction, fingerprinting, rate limiting,
// async backend error recording, admin diagnostic queries, and scheduled TTL cleanup.
type ObservabilityService struct {
	store              repository.ObservabilityStore
	ipLimiter          *observability.RateLimiter
	fingerprintLimiter *observability.RateLimiter
	eventRetentionDays int
	groupRetentionDays int
	now                func() time.Time

	backendCh chan repository.RecordErrorInput
	stopCh    chan struct{}
	stopOnce  sync.Once
	wg        sync.WaitGroup
}

type ObservabilityOptions struct {
	EventRetentionDays int
	GroupRetentionDays int
	IPPerMinute        int
	FPPerMinute        int
}

func NewObservabilityService(store repository.ObservabilityStore, opts ObservabilityOptions) *ObservabilityService {
	eventDays := opts.EventRetentionDays
	if eventDays <= 0 {
		eventDays = defaultObsEventRetentionDays
	}
	groupDays := opts.GroupRetentionDays
	if groupDays <= 0 {
		groupDays = defaultObsGroupRetentionDays
	}
	ipPerMin := opts.IPPerMinute
	if ipPerMin <= 0 {
		ipPerMin = 60
	}
	fpPerMin := opts.FPPerMinute
	if fpPerMin <= 0 {
		fpPerMin = 15
	}

	svc := &ObservabilityService{
		store:              store,
		ipLimiter:          observability.NewRateLimiter(ipPerMin, ipPerMin),
		fingerprintLimiter: observability.NewRateLimiter(fpPerMin, fpPerMin),
		eventRetentionDays: eventDays,
		groupRetentionDays: groupDays,
		now:                func() time.Time { return time.Now().UTC() },
		backendCh:          make(chan repository.RecordErrorInput, defaultObsQueueSize),
		stopCh:             make(chan struct{}),
	}

	if store != nil {
		svc.wg.Add(1)
		go svc.backendWorker()
	}
	return svc
}

func (s *ObservabilityService) backendWorker() {
	defer s.wg.Done()
	for {
		select {
		case item := <-s.backendCh:
			ctx, cancel := context.WithTimeout(context.Background(), defaultObsWriteTimeout)
			if _, err := s.store.RecordError(ctx, item); err != nil {
				slog.Default().LogAttrs(ctx, slog.LevelWarn, "observability_backend_record_failed",
					slog.String("fingerprint", item.Fingerprint),
					slog.String("error", observability.RedactString(err.Error(), 256)),
				)
			}
			cancel()
		case <-s.stopCh:
			// Drain remaining queued items best-effort within a tight budget
			for {
				select {
				case item := <-s.backendCh:
					ctx, cancel := context.WithTimeout(context.Background(), time.Second)
					_, _ = s.store.RecordError(ctx, item)
					cancel()
				default:
					return
				}
			}
		}
	}
}

// Shutdown flushes and stops the async backend error worker.
func (s *ObservabilityService) Shutdown(ctx context.Context) error {
	if s == nil {
		return nil
	}
	s.stopOnce.Do(func() {
		close(s.stopCh)
	})
	done := make(chan struct{})
	go func() {
		s.wg.Wait()
		close(done)
	}()
	select {
	case <-done:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// NormalizeErrorMessage strips dynamic IDs/numbers so equivalent errors group under one fingerprint.
func NormalizeErrorMessage(msg string) string {
	cleaned := observability.RedactString(strings.TrimSpace(msg), 512)
	cleaned = reNormUUID.ReplaceAllString(cleaned, "<uuid>")
	cleaned = reNormHexID.ReplaceAllString(cleaned, "<id>")
	cleaned = reNormNum.ReplaceAllString(cleaned, "<num>")
	cleaned = reNormSpace.ReplaceAllString(cleaned, " ")
	return strings.TrimSpace(cleaned)
}

// ComputeFingerprint returns a deterministic SHA-256 hex digest for grouping errors.
func ComputeFingerprint(source, errorType, normalizedMessage, route string) string {
	h := sha256.New()
	h.Write([]byte(strings.ToLower(strings.TrimSpace(source))))
	h.Write([]byte("|"))
	h.Write([]byte(strings.TrimSpace(errorType)))
	h.Write([]byte("|"))
	h.Write([]byte(strings.TrimSpace(route)))
	h.Write([]byte("|"))
	h.Write([]byte(normalizedMessage))
	return hex.EncodeToString(h.Sum(nil))
}

// RecordBackendError implements observability.ErrorRecorder using a non-blocking bounded channel
// so core business endpoints never stall on telemetry writes.
func (s *ObservabilityService) RecordBackendError(_ context.Context, rec observability.ServerErrorRecord) {
	if s == nil || s.store == nil {
		return
	}
	errType := strings.TrimSpace(rec.ErrorType)
	if errType == "" {
		errType = "ServerError"
	}
	msg := observability.RedactString(rec.Message, observability.DefaultMaxMsgBytes)
	if msg == "" {
		msg = errType
	}
	route := observability.RedactURL(rec.Route, 256)
	normMsg := NormalizeErrorMessage(msg)
	fp := ComputeFingerprint("backend", errType, normMsg, route)

	var statusPtr *int
	if rec.HTTPStatus > 0 {
		st := rec.HTTPStatus
		statusPtr = &st
	}
	role := strings.TrimSpace(rec.Role)
	if role == "" {
		role = "anonymous"
	}

	input := repository.RecordErrorInput{
		Fingerprint:       fp,
		Source:            "backend",
		ErrorType:         observability.TruncateUTF8(errType, 128),
		NormalizedMessage: normMsg,
		Message:           msg,
		Stack:             observability.RedactString(rec.Stack, observability.DefaultMaxStackByte),
		Route:             route,
		ReleaseVersion:    observability.TruncateUTF8(strings.TrimSpace(rec.ReleaseVersion), 64),
		Role:              role,
		RequestID:         observability.TruncateUTF8(strings.TrimSpace(rec.RequestID), 128),
		HTTPStatus:        statusPtr,
		Metadata:          observability.RedactMap(rec.Metadata, 4),
		SampleEvent:       true,
		OccurredAt:        s.now(),
	}

	select {
	case s.backendCh <- input:
	default:
		// Queue full: drop silently to protect business latency and DB connection pool
	}
}

// AllowClientIP checks the per-IP token bucket for client telemetry ingestion.
func (s *ObservabilityService) AllowClientIP(clientIP string) bool {
	if s == nil || s.ipLimiter == nil {
		return true
	}
	return s.ipLimiter.Allow("ip:" + strings.TrimSpace(clientIP))
}

// IngestClientErrors validates, redacts, rate-limits per (IP, fingerprint), and stores a batch of frontend errors.
func (s *ObservabilityService) IngestClientErrors(
	ctx context.Context,
	clientIP string,
	role string,
	requestID string,
	events []ClientErrorPayload,
) (ClientIngestResult, error) {
	if len(events) == 0 {
		return ClientIngestResult{}, apierror.BadRequest("INVALID_TELEMETRY_PAYLOAD", "At least one error event is required")
	}
	if len(events) > 20 {
		return ClientIngestResult{}, apierror.BadRequest("TOO_MANY_EVENTS", "At most 20 error events are allowed per request")
	}

	safeRole := normalizeRoleCategory(role)
	res := ClientIngestResult{RequestID: requestID}

	for _, ev := range events {
		errType := strings.TrimSpace(ev.ErrorType)
		rawMsg := strings.TrimSpace(ev.Message)
		if errType == "" && rawMsg == "" {
			res.Dropped++
			continue
		}
		if errType == "" {
			errType = "ClientError"
		}
		if rawMsg == "" {
			rawMsg = errType
		}

		msg := observability.RedactString(rawMsg, observability.DefaultMaxMsgBytes)
		route := observability.RedactURL(ev.Route, 256)
		normMsg := NormalizeErrorMessage(msg)
		fp := ComputeFingerprint("frontend", errType, normMsg, route)

		if s.fingerprintLimiter != nil && !s.fingerprintLimiter.Allow("fp:"+clientIP+":"+fp) {
			res.Dropped++
			continue
		}

		stack := observability.RedactString(ev.Stack, observability.DefaultMaxStackByte)
		meta := observability.RedactMap(ev.Metadata, 4)
		if cs := strings.TrimSpace(ev.ComponentStack); cs != "" {
			if meta == nil {
				meta = make(map[string]any, 1)
			}
			meta["componentStack"] = observability.RedactString(cs, 2048)
		}

		evReqID := strings.TrimSpace(ev.RequestID)
		if evReqID != "" {
			if sanitized, ok := observability.SanitizeRequestID(evReqID); ok {
				evReqID = sanitized
			} else {
				evReqID = ""
			}
		}
		if evReqID == "" {
			evReqID = requestID
		}

		if s.store != nil {
			writeCtx, cancel := context.WithTimeout(ctx, defaultObsWriteTimeout)
			_, err := s.store.RecordError(writeCtx, repository.RecordErrorInput{
				Fingerprint:       fp,
				Source:            "frontend",
				ErrorType:         observability.TruncateUTF8(errType, 128),
				NormalizedMessage: normMsg,
				Message:           msg,
				Stack:             stack,
				Route:             route,
				ReleaseVersion:    observability.TruncateUTF8(strings.TrimSpace(ev.ReleaseVersion), 64),
				Role:              safeRole,
				EventID:           observability.TruncateUTF8(strings.TrimSpace(ev.EventID), 64),
				RequestID:         evReqID,
				HTTPStatus:        ev.HTTPStatus,
				Metadata:          meta,
				SampleEvent:       true,
				OccurredAt:        s.now(),
			})
			cancel()
			if err != nil {
				slog.Default().LogAttrs(ctx, slog.LevelWarn, "observability_client_ingest_failed",
					slog.String("request_id", requestID),
					slog.String("fingerprint", fp),
					slog.String("error", observability.RedactString(err.Error(), 256)),
				)
				res.Dropped++
				continue
			}
		}
		res.Accepted++
	}

	return res, nil
}

func normalizeRoleCategory(role string) string {
	switch strings.ToLower(strings.TrimSpace(role)) {
	case "admin", "teacher", "student", "parent":
		return strings.ToLower(strings.TrimSpace(role))
	default:
		return "anonymous"
	}
}

// ListErrorGroups returns paginated error groups for admin diagnostics.
func (s *ObservabilityService) ListErrorGroups(ctx context.Context, filter repository.ErrorGroupFilter) ([]repository.ObservabilityErrorGroup, int64, error) {
	if s == nil || s.store == nil {
		return []repository.ObservabilityErrorGroup{}, 0, nil
	}
	return s.store.ListErrorGroups(ctx, filter)
}

// GetErrorGroupDetail returns a single error group along with its recent sampled events.
func (s *ObservabilityService) GetErrorGroupDetail(ctx context.Context, groupID string, eventLimit int) (*ErrorGroupDetailResponse, error) {
	if s == nil || s.store == nil {
		return nil, apierror.NotFound("ERROR_GROUP_NOT_FOUND", "Error group not found")
	}
	group, err := s.store.GetErrorGroupByID(ctx, strings.TrimSpace(groupID))
	if err != nil {
		return nil, err
	}
	if group == nil {
		return nil, apierror.NotFound("ERROR_GROUP_NOT_FOUND", "Error group not found")
	}
	if eventLimit <= 0 || eventLimit > 100 {
		eventLimit = 20
	}
	events, _, err := s.store.ListErrorEvents(ctx, repository.ErrorEventFilter{
		GroupID: group.ID,
		Limit:   eventLimit,
		Offset:  0,
	})
	if err != nil {
		return nil, err
	}
	return &ErrorGroupDetailResponse{
		Group:  *group,
		Events: events,
	}, nil
}

// ListErrorEvents returns paginated error events filtered by requestId, groupId, source, release, route, role, or time window.
func (s *ObservabilityService) ListErrorEvents(ctx context.Context, filter repository.ErrorEventFilter) ([]repository.ObservabilityErrorEvent, int64, error) {
	if s == nil || s.store == nil {
		return []repository.ObservabilityErrorEvent{}, 0, nil
	}
	return s.store.ListErrorEvents(ctx, filter)
}

// RunCleanupOnce deletes expired error events and groups in bounded batches.
func (s *ObservabilityService) RunCleanupOnce(ctx context.Context) (repository.CleanupResult, error) {
	if s == nil || s.store == nil {
		return repository.CleanupResult{}, nil
	}
	now := s.now()
	eventBefore := now.AddDate(0, 0, -s.eventRetentionDays)
	groupBefore := now.AddDate(0, 0, -s.groupRetentionDays)
	res, err := s.store.CleanupExpired(ctx, eventBefore, groupBefore, defaultObsCleanupBatchSize)
	if err != nil {
		slog.Default().LogAttrs(ctx, slog.LevelWarn, "observability_ttl_cleanup_failed",
			slog.String("error", observability.RedactString(err.Error(), 256)),
		)
		return res, err
	}
	if res.DeletedEvents > 0 || res.DeletedGroups > 0 {
		slog.Default().LogAttrs(ctx, slog.LevelInfo, "observability_ttl_cleanup_completed",
			slog.Int64("deleted_events", res.DeletedEvents),
			slog.Int64("deleted_groups", res.DeletedGroups),
			slog.Int("event_retention_days", s.eventRetentionDays),
			slog.Int("group_retention_days", s.groupRetentionDays),
		)
	}
	return res, nil
}

// StartCleanupLoop launches a periodic TTL cleanup goroutine bound to ctx's lifecycle.
func (s *ObservabilityService) StartCleanupLoop(ctx context.Context, interval time.Duration) {
	if s == nil || s.store == nil {
		return
	}
	if interval <= 0 {
		interval = 6 * time.Hour
	}
	go func() {
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				runCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
				_, _ = s.RunCleanupOnce(runCtx)
				cancel()
			}
		}
	}()
}
