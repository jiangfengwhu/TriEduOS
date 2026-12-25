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
	defaultObsQueueSize           = 256
	defaultObsWriteTimeout        = 2 * time.Second
	defaultObsEventRetentionDays  = 30
	defaultObsGroupRetentionDays  = 90
	defaultObsCleanupBatchSize    = 500
	defaultObsCleanupBudget       = 30 * time.Second
	defaultObsSamplingWindow      = 1 * time.Minute
	defaultObsSamplingBurst       = 5
	defaultObsSamplingInterval    = 10
	defaultObsSamplingMaxPerWin   = 20
	defaultObsSamplerMaxKeys      = 10000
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

type sampleWindowState struct {
	windowStart time.Time
	seen        int
	sampled     int
}

type eventSampler struct {
	mu           sync.Mutex
	window       time.Duration
	burst        int
	interval     int
	maxPerWindow int
	maxKeys      int
	entries      map[string]*sampleWindowState
	lastSweep    time.Time
}

func newEventSampler(window time.Duration, burst, interval, maxPerWindow int) *eventSampler {
	if window <= 0 {
		window = defaultObsSamplingWindow
	}
	if burst <= 0 {
		burst = defaultObsSamplingBurst
	}
	if interval <= 0 {
		interval = defaultObsSamplingInterval
	}
	if maxPerWindow <= 0 {
		maxPerWindow = defaultObsSamplingMaxPerWin
	}
	if maxPerWindow < burst {
		maxPerWindow = burst
	}
	return &eventSampler{
		window:       window,
		burst:        burst,
		interval:     interval,
		maxPerWindow: maxPerWindow,
		maxKeys:      defaultObsSamplerMaxKeys,
		entries:      make(map[string]*sampleWindowState),
	}
}

// ShouldSample returns true if this occurrence should persist a full event row in
// observability_error_events. Non-sampled occurrences still increment group occurrence_count.
func (es *eventSampler) ShouldSample(key string, now time.Time) bool {
	if es == nil || key == "" {
		return true
	}
	es.mu.Lock()
	defer es.mu.Unlock()

	if now.Sub(es.lastSweep) >= es.window || len(es.entries) >= es.maxKeys {
		for k, st := range es.entries {
			if now.Sub(st.windowStart) >= es.window {
				delete(es.entries, k)
			}
		}
		es.lastSweep = now
	}

	st, ok := es.entries[key]
	if !ok || now.Sub(st.windowStart) >= es.window {
		if !ok && len(es.entries) >= es.maxKeys {
			// Hard cap: skip storing new sampler state and sample conservatively (avoid unbounded map growth)
			return false
		}
		st = &sampleWindowState{
			windowStart: now,
			seen:        1,
			sampled:     1,
		}
		es.entries[key] = st
		return true
	}

	st.seen++
	if st.sampled >= es.maxPerWindow {
		return false
	}
	if st.seen <= es.burst {
		st.sampled++
		return true
	}
	if (st.seen-es.burst)%es.interval == 0 {
		st.sampled++
		return true
	}
	return false
}

// ObservabilityService coordinates error redaction, fingerprinting, rate limiting,
// adaptive event sampling, async backend error recording, school-isolated admin diagnostic queries,
// and scheduled TTL cleanup.
type ObservabilityService struct {
	store              repository.ObservabilityStore
	ipLimiter          *observability.RateLimiter
	fingerprintLimiter *observability.RateLimiter
	sampler            *eventSampler
	eventRetentionDays int
	groupRetentionDays int
	cleanupBatchSize   int
	cleanupBudget      time.Duration
	now                func() time.Time

	backendCh chan repository.RecordErrorInput
	stopCh    chan struct{}
	stopOnce  sync.Once
	wg        sync.WaitGroup
}

type ObservabilityOptions struct {
	EventRetentionDays   int
	GroupRetentionDays   int
	CleanupBatchSize     int
	CleanupBudget        time.Duration
	IPPerMinute          int
	FPPerMinute          int
	SamplingWindow       time.Duration
	SamplingBurst        int
	SamplingInterval     int
	SamplingMaxPerWindow int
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
	cleanupBatch := opts.CleanupBatchSize
	if cleanupBatch <= 0 {
		cleanupBatch = defaultObsCleanupBatchSize
	}
	cleanupBudget := opts.CleanupBudget
	if cleanupBudget <= 0 {
		cleanupBudget = defaultObsCleanupBudget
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
		sampler:            newEventSampler(opts.SamplingWindow, opts.SamplingBurst, opts.SamplingInterval, opts.SamplingMaxPerWindow),
		eventRetentionDays: eventDays,
		groupRetentionDays: groupDays,
		cleanupBatchSize:   cleanupBatch,
		cleanupBudget:      cleanupBudget,
		now:                func() time.Time { return time.Now().UTC() },
		backendCh:          make(chan repository.RecordErrorInput, defaultObsQueueSize),
		stopCh:             make(chan struct{}),
	}

	if store != nil {
		svc.wg.Add(1)
		// Pass recorder=nil to prevent recursive error recording if backendWorker itself panics.
		observability.SafeGo(context.Background(), "observability_backend_worker", nil, svc.backendWorker)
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
	schoolID := strings.TrimSpace(rec.SchoolID)
	releaseVersion := strings.TrimSpace(rec.ReleaseVersion)
	if releaseVersion == "" {
		releaseVersion = observability.CurrentReleaseVersion()
	}
	occurredAt := s.now()
	sampleEvent := s.sampler.ShouldSample("backend:"+schoolID+":"+fp, occurredAt)

	input := repository.RecordErrorInput{
		SchoolID:          schoolID,
		Fingerprint:       fp,
		Source:            "backend",
		ErrorType:         observability.TruncateUTF8(errType, 128),
		NormalizedMessage: normMsg,
		Message:           msg,
		Stack:             observability.RedactString(rec.Stack, observability.DefaultMaxStackByte),
		Route:             route,
		ReleaseVersion:    observability.TruncateUTF8(releaseVersion, 64),
		Role:              role,
		RequestID:         observability.TruncateUTF8(strings.TrimSpace(rec.RequestID), 128),
		HTTPStatus:        statusPtr,
		Metadata:          observability.RedactMap(rec.Metadata, 4),
		SampleEvent:       sampleEvent,
		OccurredAt:        occurredAt,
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
	schoolID string,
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
	safeSchoolID := strings.TrimSpace(schoolID)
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
			occurredAt := s.now()
			sampleEvent := s.sampler.ShouldSample("frontend:"+safeSchoolID+":"+fp, occurredAt)
			writeCtx, cancel := context.WithTimeout(ctx, defaultObsWriteTimeout)
			_, err := s.store.RecordError(writeCtx, repository.RecordErrorInput{
				SchoolID:          safeSchoolID,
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
				SampleEvent:       sampleEvent,
				OccurredAt:        occurredAt,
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

// GetErrorGroupDetail returns a single error group along with its recent sampled events,
// strictly enforcing school-level tenant isolation (cross-school lookup returns 404).
func (s *ObservabilityService) GetErrorGroupDetail(ctx context.Context, schoolID, groupID string, eventLimit int) (*ErrorGroupDetailResponse, error) {
	if s == nil || s.store == nil {
		return nil, apierror.NotFound("ERROR_GROUP_NOT_FOUND", "Error group not found")
	}
	group, err := s.store.GetErrorGroupByID(ctx, strings.TrimSpace(groupID))
	if err != nil {
		return nil, err
	}
	trimmedSchool := strings.TrimSpace(schoolID)
	if group == nil || (trimmedSchool != "" && group.SchoolID != trimmedSchool) {
		return nil, apierror.NotFound("ERROR_GROUP_NOT_FOUND", "Error group not found")
	}
	if eventLimit <= 0 || eventLimit > 100 {
		eventLimit = 20
	}
	events, _, err := s.store.ListErrorEvents(ctx, repository.ErrorEventFilter{
		SchoolID: trimmedSchool,
		GroupID:  group.ID,
		Limit:    eventLimit,
		Offset:   0,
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

// RunCleanupOnce deletes expired error events and groups in bounded batches within cleanupBudget.
func (s *ObservabilityService) RunCleanupOnce(ctx context.Context) (repository.CleanupResult, error) {
	if s == nil || s.store == nil {
		return repository.CleanupResult{}, nil
	}
	now := s.now()
	eventBefore := now.AddDate(0, 0, -s.eventRetentionDays)
	groupBefore := now.AddDate(0, 0, -s.groupRetentionDays)
	batchSize := s.cleanupBatchSize
	if batchSize <= 0 {
		batchSize = defaultObsCleanupBatchSize
	}
	budget := s.cleanupBudget
	if budget <= 0 {
		budget = defaultObsCleanupBudget
	}
	runCtx := ctx
	var cancel context.CancelFunc
	if _, hasDeadline := ctx.Deadline(); !hasDeadline {
		runCtx, cancel = context.WithTimeout(ctx, budget)
		defer cancel()
	}

	res, err := s.store.CleanupExpired(runCtx, eventBefore, groupBefore, batchSize)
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
	budget := s.cleanupBudget
	if budget <= 0 {
		budget = defaultObsCleanupBudget
	}
	observability.SafeGo(ctx, "observability_cleanup_loop", nil, func() {
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				runCtx, cancel := context.WithTimeout(ctx, budget)
				_, _ = s.RunCleanupOnce(runCtx)
				cancel()
			}
		}
	})
}
