package service

import (
	"container/list"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"log/slog"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

const (
	defaultObsQueueSize           = 256
	defaultObsBackendBatchSize    = 32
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
	defaultObsSamplerLazyEvicts   = 4
	defaultObsDropWarnInterval    = 1 * time.Minute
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
	Accepted          int    `json:"accepted"`
	Dropped           int    `json:"dropped"`
	ValidationDropped int    `json:"-"`
	RateLimitDropped  int    `json:"-"`
	RequestID         string `json:"requestId,omitempty"`
}

// ErrorGroupDetailResponse pairs an error group with its paginated sampled events.
type ErrorGroupDetailResponse struct {
	Group        repository.ObservabilityErrorGroup   `json:"group"`
	Events       []repository.ObservabilityErrorEvent `json:"events"`
	EventsTotal  int64                                `json:"eventsTotal"`
	EventsLimit  int                                  `json:"eventsLimit"`
	EventsOffset int                                  `json:"eventsOffset"`
}

type sampleWindowState struct {
	key         string
	windowStart time.Time
	seen        int
	sampled     int
	elem        *list.Element
}

type eventSampler struct {
	mu           sync.Mutex
	window       time.Duration
	burst        int
	interval     int
	maxPerWindow int
	maxKeys      int
	entries      map[string]*sampleWindowState
	lru          *list.List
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
		lru:          list.New(),
	}
}

// ShouldSample returns true if this occurrence should persist a full event row in
// observability_error_events. Non-sampled occurrences still increment group occurrence_count.
// Uses an O(1) LRU doubly-linked list for bounded lazy expiration and full-capacity eviction.
func (es *eventSampler) ShouldSample(key string, now time.Time) bool {
	if es == nil || key == "" {
		return true
	}
	es.mu.Lock()
	defer es.mu.Unlock()

	if es.lru == nil {
		es.lru = list.New()
	}

	// O(1) bounded lazy eviction of expired entries from LRU tail.
	for range defaultObsSamplerLazyEvicts {
		back := es.lru.Back()
		if back == nil {
			break
		}
		oldest := back.Value.(*sampleWindowState)
		if now.Sub(oldest.windowStart) < es.window {
			break
		}
		es.lru.Remove(back)
		delete(es.entries, oldest.key)
	}

	st, ok := es.entries[key]
	if ok {
		if st.elem != nil {
			es.lru.MoveToFront(st.elem)
		}
		if now.Sub(st.windowStart) >= es.window {
			st.windowStart = now
			st.seen = 1
			st.sampled = 1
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

	// O(1) LRU eviction when at capacity so maxKeys is strictly enforced without O(N) scanning.
	for len(es.entries) >= es.maxKeys {
		back := es.lru.Back()
		if back == nil {
			break
		}
		oldest := back.Value.(*sampleWindowState)
		es.lru.Remove(back)
		delete(es.entries, oldest.key)
	}

	st = &sampleWindowState{
		key:         key,
		windowStart: now,
		seen:        1,
		sampled:     1,
	}
	st.elem = es.lru.PushFront(st)
	es.entries[key] = st
	return true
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

	backendCh           chan repository.RecordErrorInput
	stopCh              chan struct{}
	stopOnce            sync.Once
	lifecycleMu         sync.Mutex
	stopped             bool
	wg                  sync.WaitGroup
	droppedBackendCount atomic.Int64
	lastDropWarnUnix    atomic.Int64
	dropWarnInterval    time.Duration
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
		dropWarnInterval:   defaultObsDropWarnInterval,
	}

	if store != nil {
		svc.wg.Add(1)
		// Pass recorder=nil to prevent recursive error recording if backendWorker itself panics.
		observability.SafeGo(context.Background(), "observability_backend_worker", nil, svc.backendWorker)
	}
	return svc
}

func (s *ObservabilityService) flushBackendBatch(batch []repository.RecordErrorInput, timeout time.Duration) {
	if len(batch) == 0 || s.store == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	if batchStore, ok := s.store.(repository.ObservabilityBatchStore); ok && len(batch) > 1 {
		if _, err := batchStore.RecordErrorBatch(ctx, batch); err != nil {
			slog.Default().LogAttrs(ctx, slog.LevelWarn, "observability_backend_batch_record_failed",
				slog.Int("batch_size", len(batch)),
				slog.String("error", observability.RedactString(err.Error(), 256)),
			)
		}
		return
	}
	for _, item := range batch {
		if _, err := s.store.RecordError(ctx, item); err != nil {
			slog.Default().LogAttrs(ctx, slog.LevelWarn, "observability_backend_record_failed",
				slog.String("fingerprint", item.Fingerprint),
				slog.String("error", observability.RedactString(err.Error(), 256)),
			)
		}
	}
}

func (s *ObservabilityService) backendWorker() {
	defer s.wg.Done()
	batch := make([]repository.RecordErrorInput, 0, defaultObsBackendBatchSize)
	for {
		select {
		case item := <-s.backendCh:
			batch = append(batch[:0], item)
			// Opportunistically drain immediately queued items to amortize DB writes under bursts.
			for len(batch) < defaultObsBackendBatchSize {
				select {
				case next := <-s.backendCh:
					batch = append(batch, next)
				default:
					goto flushNow
				}
			}
		flushNow:
			s.flushBackendBatch(batch, defaultObsWriteTimeout)
		case <-s.stopCh:
			// Drain remaining queued items best-effort in batches within a tight budget.
			for {
				batch = batch[:0]
				for len(batch) < defaultObsBackendBatchSize {
					select {
					case item := <-s.backendCh:
						batch = append(batch, item)
					default:
						goto drainBatch
					}
				}
			drainBatch:
				if len(batch) == 0 {
					return
				}
				s.flushBackendBatch(batch, time.Second)
			}
		}
	}
}

// DroppedBackendErrors returns the total number of backend error records dropped
// due to backendCh saturation since service startup.
func (s *ObservabilityService) DroppedBackendErrors() int64 {
	if s == nil {
		return 0
	}
	return s.droppedBackendCount.Load()
}

// Shutdown flushes and stops the async backend error worker and any tracked cleanup loop.
func (s *ObservabilityService) Shutdown(ctx context.Context) error {
	if s == nil {
		return nil
	}
	s.lifecycleMu.Lock()
	s.stopped = true
	s.stopOnce.Do(func() {
		close(s.stopCh)
	})
	s.lifecycleMu.Unlock()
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
func (s *ObservabilityService) RecordBackendError(ctx context.Context, rec observability.ServerErrorRecord) {
	if s == nil || s.store == nil {
		return
	}
	if ctx == nil {
		ctx = context.Background()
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
		// Queue full: drop non-blockingly to protect business latency and DB connection pool,
		// while tracking dropped count and emitting a rate-limited WARN log for self-observability.
		dropped := s.droppedBackendCount.Add(1)
		interval := s.dropWarnInterval
		if interval <= 0 {
			interval = defaultObsDropWarnInterval
		}
		nowUnix := s.now().UnixNano()
		prev := s.lastDropWarnUnix.Load()
		if prev == 0 || nowUnix-prev >= interval.Nanoseconds() {
			if s.lastDropWarnUnix.CompareAndSwap(prev, nowUnix) {
				slog.Default().LogAttrs(ctx, slog.LevelWarn, "observability_backend_queue_dropped",
					slog.Int64("dropped_total", dropped),
					slog.Int("queue_capacity", cap(s.backendCh)),
					slog.String("error_type", input.ErrorType),
				)
			}
		}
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
	batch := make([]repository.RecordErrorInput, 0, len(events))

	for _, ev := range events {
		errType := strings.TrimSpace(ev.ErrorType)
		rawMsg := strings.TrimSpace(ev.Message)
		if errType == "" && rawMsg == "" {
			res.Dropped++
			res.ValidationDropped++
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
			res.RateLimitDropped++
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

		occurredAt := s.now()
		sampleEvent := s.sampler.ShouldSample("frontend:"+safeSchoolID+":"+fp, occurredAt)
		batch = append(batch, repository.RecordErrorInput{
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
	}

	if len(batch) == 0 {
		return res, nil
	}
	if s.store == nil {
		res.Accepted += len(batch)
		return res, nil
	}

	writeCtx, cancel := context.WithTimeout(ctx, defaultObsWriteTimeout)
	defer cancel()

	if batchStore, ok := s.store.(repository.ObservabilityBatchStore); ok {
		if _, err := batchStore.RecordErrorBatch(writeCtx, batch); err != nil {
			slog.Default().LogAttrs(ctx, slog.LevelWarn, "observability_client_ingest_batch_failed",
				slog.String("request_id", requestID),
				slog.Int("batch_size", len(batch)),
				slog.String("error", observability.RedactString(err.Error(), 256)),
			)
			res.Dropped += len(batch)
			return res, nil
		}
		res.Accepted += len(batch)
		return res, nil
	}

	for _, item := range batch {
		if _, err := s.store.RecordError(writeCtx, item); err != nil {
			slog.Default().LogAttrs(ctx, slog.LevelWarn, "observability_client_ingest_failed",
				slog.String("request_id", requestID),
				slog.String("fingerprint", item.Fingerprint),
				slog.String("error", observability.RedactString(err.Error(), 256)),
			)
			res.Dropped++
			continue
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

// SummarizeErrorGroups returns full aggregate KPI statistics matching the filter.
func (s *ObservabilityService) SummarizeErrorGroups(ctx context.Context, filter repository.ErrorGroupFilter) (repository.ErrorGroupSummary, error) {
	if s == nil || s.store == nil {
		return repository.ErrorGroupSummary{}, nil
	}
	return s.store.SummarizeErrorGroups(ctx, filter)
}

// GetErrorGroupDetail returns a single error group along with its recent sampled events,
// strictly enforcing school-level tenant isolation (cross-school lookup returns 404).
func (s *ObservabilityService) GetErrorGroupDetail(ctx context.Context, schoolID, groupID string, eventLimit int) (*ErrorGroupDetailResponse, error) {
	return s.GetErrorGroupDetailScoped(ctx, schoolID, false, groupID, eventLimit, 0)
}

// GetErrorGroupDetailScoped returns a single error group along with paginated sampled events,
// allowing system-level (school_id = "") records only when allowSystemScope is explicitly true.
func (s *ObservabilityService) GetErrorGroupDetailScoped(
	ctx context.Context,
	schoolID string,
	allowSystemScope bool,
	groupID string,
	eventLimit, eventOffset int,
) (*ErrorGroupDetailResponse, error) {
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
	trimmedSchool := strings.TrimSpace(schoolID)
	if group.SchoolID == "" {
		if !allowSystemScope {
			return nil, apierror.Forbidden("SYSTEM_OBSERVABILITY_FORBIDDEN", "当前管理员未获得系统与认证前异常诊断授权")
		}
	} else if trimmedSchool != "" && group.SchoolID != trimmedSchool {
		return nil, apierror.NotFound("ERROR_GROUP_NOT_FOUND", "Error group not found")
	}
	if eventLimit <= 0 || eventLimit > 100 {
		eventLimit = 20
	}
	if eventOffset < 0 {
		eventOffset = 0
	}
	evFilter := repository.ErrorEventFilter{
		GroupID: group.ID,
		Limit:   eventLimit,
		Offset:  eventOffset,
	}
	if group.SchoolID == "" {
		evFilter.Scope = repository.ErrorScopeSystem
	} else {
		evFilter.Scope = repository.ErrorScopeSchool
		evFilter.SchoolID = group.SchoolID
	}
	events, eventsTotal, err := s.store.ListErrorEvents(ctx, evFilter)
	if err != nil {
		return nil, err
	}
	return &ErrorGroupDetailResponse{
		Group:        *group,
		Events:       events,
		EventsTotal:  eventsTotal,
		EventsLimit:  eventLimit,
		EventsOffset: eventOffset,
	}, nil
}

// UpdateErrorGroupStatus transitions an error group between open, resolved, and ignored
// while enforcing school isolation and explicit system-scope authorization.
func (s *ObservabilityService) UpdateErrorGroupStatus(
	ctx context.Context,
	schoolID string,
	allowSystemScope bool,
	groupID, newStatus, actorID, resolvedInRelease string,
) (*repository.ObservabilityErrorGroup, *repository.ObservabilityErrorGroup, error) {
	if s == nil || s.store == nil {
		return nil, nil, apierror.NotFound("ERROR_GROUP_NOT_FOUND", "Error group not found")
	}
	status := strings.ToLower(strings.TrimSpace(newStatus))
	switch status {
	case repository.ErrorGroupStatusOpen, repository.ErrorGroupStatusResolved, repository.ErrorGroupStatusIgnored:
	default:
		return nil, nil, apierror.BadRequest("INVALID_STATUS", "Status must be one of: open, resolved, ignored")
	}

	group, err := s.store.GetErrorGroupByID(ctx, strings.TrimSpace(groupID))
	if err != nil {
		return nil, nil, err
	}
	if group == nil {
		return nil, nil, apierror.NotFound("ERROR_GROUP_NOT_FOUND", "Error group not found")
	}
	trimmedSchool := strings.TrimSpace(schoolID)
	if group.SchoolID == "" {
		if !allowSystemScope {
			return nil, nil, apierror.Forbidden("SYSTEM_OBSERVABILITY_FORBIDDEN", "当前管理员未获得系统与认证前异常诊断授权")
		}
	} else if trimmedSchool != "" && group.SchoolID != trimmedSchool {
		return nil, nil, apierror.NotFound("ERROR_GROUP_NOT_FOUND", "Error group not found")
	}

	var resolvedAt *time.Time
	resolvedBy := ""
	resolvedRel := ""
	switch status {
	case repository.ErrorGroupStatusOpen:
		resolvedAt = nil
		resolvedBy = ""
		resolvedRel = ""
	case repository.ErrorGroupStatusResolved:
		now := s.now()
		resolvedAt = &now
		resolvedBy = observability.TruncateUTF8(strings.TrimSpace(actorID), 128)
		resolvedRel = observability.TruncateUTF8(strings.TrimSpace(resolvedInRelease), 64)
		if resolvedRel == "" {
			resolvedRel = strings.TrimSpace(group.ReleaseVersion)
		}
		if resolvedRel == "" {
			resolvedRel = observability.CurrentReleaseVersion()
		}
	case repository.ErrorGroupStatusIgnored:
		now := s.now()
		resolvedAt = &now
		resolvedBy = observability.TruncateUTF8(strings.TrimSpace(actorID), 128)
		resolvedRel = ""
	}

	updated, err := s.store.UpdateErrorGroupStatus(ctx, group.ID, status, resolvedBy, resolvedRel, resolvedAt)
	if err != nil {
		return nil, nil, err
	}
	if updated == nil {
		return nil, nil, apierror.NotFound("ERROR_GROUP_NOT_FOUND", "Error group not found")
	}
	return group, updated, nil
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

// StartCleanupLoop launches a periodic TTL cleanup goroutine bound to ctx and Shutdown lifecycle.
func (s *ObservabilityService) StartCleanupLoop(ctx context.Context, interval time.Duration) {
	if s == nil || s.store == nil {
		return
	}
	if ctx == nil {
		ctx = context.Background()
	}
	if interval <= 0 {
		interval = 6 * time.Hour
	}
	budget := s.cleanupBudget
	if budget <= 0 {
		budget = defaultObsCleanupBudget
	}
	s.lifecycleMu.Lock()
	if s.stopped {
		s.lifecycleMu.Unlock()
		return
	}
	s.wg.Add(1)
	s.lifecycleMu.Unlock()

	// Pass recorder=nil to prevent recursive error recording inside the observability pipeline.
	observability.SafeGo(ctx, "observability_cleanup_loop", nil, func() {
		defer s.wg.Done()
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-s.stopCh:
				return
			case <-ticker.C:
				runCtx, cancel := context.WithTimeout(ctx, budget)
				_, _ = s.RunCleanupOnce(runCtx)
				cancel()
			}
		}
	})
}
