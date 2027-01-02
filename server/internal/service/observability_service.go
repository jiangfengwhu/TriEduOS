package service

import (
	"bytes"
	"container/list"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

const (
	defaultObsQueueSize            = 256
	defaultObsBackendBatchSize     = 32
	defaultObsWriteTimeout         = 2 * time.Second
	defaultObsEventRetentionDays   = 30
	defaultObsGroupRetentionDays   = 90
	defaultObsCleanupBatchSize     = 500
	defaultObsCleanupBudget        = 30 * time.Second
	defaultObsSamplingWindow       = 1 * time.Minute
	defaultObsSamplingBurst        = 5
	defaultObsSamplingInterval     = 10
	defaultObsSamplingMaxPerWin    = 20
	defaultObsSamplerMaxKeys       = 10000
	defaultObsSamplerLazyEvicts    = 4
	defaultObsDropWarnInterval     = 1 * time.Minute
	defaultObsAlertCooldown        = 15 * time.Minute
	defaultObsAlert5xxWindow       = 5 * time.Minute
	defaultObsAlert5xxThreshold    = 20
	defaultObsAlertClientWindow    = 5 * time.Minute
	defaultObsAlertClientThreshold = 10
	defaultObsAlertDropThreshold   = int64(10)
	defaultObsAlertQueueSize       = 64
	defaultObsClientAlertQueueSize = 32
	defaultObsAlertHTTPTimeout     = 5 * time.Second
	defaultObsAlertMaxKeys         = 2048
	defaultObsAlertLazyEvicts      = 4
	defaultObsAnonIPPerMinute      = 20
	defaultObsUserPerMinute        = 60
	defaultObsAnonEventsPerMinute  = 30
	defaultObsUserEventsPerMinute  = 120
	defaultObsMaxBatchEvents       = 20
	defaultObsMaxAnonBatchEvents   = 5
	defaultObsEventQuotaMaxEntries = 10000
	defaultObsEventQuotaStaleAfter = 10 * time.Minute
)

var (
	reNormISO8601    = regexp.MustCompile(`\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:?\d{2})?\b`)
	reNormUUID       = regexp.MustCompile(`\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b`)
	reNormIPv4       = regexp.MustCompile(`\b(?:(?:25[0-5]|2[0-4]\d|1\d{2}|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d{2}|[1-9]?\d)\b`)
	reNormPrefixedID = regexp.MustCompile(`\b[a-zA-Z][a-zA-Z0-9]{1,23}_[0-9a-zA-Z]{2,}\b`)
	reNormNum        = regexp.MustCompile(`\b\d+\b`)
	reNormSpace      = regexp.MustCompile(`\s+`)

	reRouteUUID          = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)
	reRoutePureDigits    = regexp.MustCompile(`^\d+$`)
	reRoutePrefixedID    = regexp.MustCompile(`^[a-zA-Z][a-zA-Z0-9]{1,23}_[0-9a-zA-Z_-]{2,}$`)
	reRouteLongAlnumID   = regexp.MustCompile(`^[0-9a-zA-Z_-]{12,}$`)
	reStackJSAtWithParen = regexp.MustCompile(`^at\s+(.+?)\s+\((.+)\)$`)
	reStackJSAtBare      = regexp.MustCompile(`^at\s+(.+)$`)
	reStackJSFirefox     = regexp.MustCompile(`^([^@\s]+)@(.+)$`)
	reStackAssetHash     = regexp.MustCompile(`([.-])[0-9a-fA-F]{6,}(\.(?:m?js|cjs|ts|tsx|jsx))$`)
	reStackLineCol       = regexp.MustCompile(`:(\d+)(?::\d+)?$`)
	reStackGoFunc        = regexp.MustCompile(`^([a-zA-Z0-9_./\-]+(?:\.\(\*?[^)]+\))?\.[a-zA-Z0-9_]+(?:\.func\d+)*)\(.*\)$`)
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

// ObservabilityAlertConfig controls lightweight async Webhook alerting.
// When WebhookURL is empty, alerting is disabled (graceful no-op).
type ObservabilityAlertConfig struct {
	WebhookURL           string
	WebhookSecret        string
	Cooldown             time.Duration
	ServerErrorWindow    time.Duration
	ServerErrorThreshold int
	ClientErrorWindow    time.Duration
	ClientErrorThreshold int
	DropThreshold        int64
	HTTPTimeout          time.Duration
	Environment          string
	AllowLoopbackForTest bool
}

// ObservabilityAlertPayload is the redacted JSON webhook payload emitted for active alerts.
type ObservabilityAlertPayload struct {
	AlertType      string `json:"alertType"`
	Severity       string `json:"severity"`
	Title          string `json:"title"`
	Summary        string `json:"summary"`
	Environment    string `json:"environment"`
	SchoolID       string `json:"schoolId,omitempty"`
	Fingerprint    string `json:"fingerprint,omitempty"`
	Source         string `json:"source,omitempty"`
	ErrorType      string `json:"errorType,omitempty"`
	Route          string `json:"route,omitempty"`
	ReleaseVersion string `json:"releaseVersion,omitempty"`
	HTTPStatus     int    `json:"httpStatus,omitempty"`
	Count          int64  `json:"count,omitempty"`
	WindowSeconds  int    `json:"windowSeconds,omitempty"`
	Guidance       string `json:"guidance"`
	Timestamp      string `json:"timestamp"`

	cooldownKey     string
	isClientChannel bool
}

// ObservabilityAlertStats exposes delivery, failure, and drop counters for active webhook alerting.
type ObservabilityAlertStats struct {
	SentAlerts          int64      `json:"sentAlerts"`
	FailedAlerts        int64      `json:"failedAlerts"`
	DroppedAlerts       int64      `json:"droppedAlerts"`
	DroppedClientAlerts int64      `json:"droppedClientAlerts"`
	LastFailureAt       *time.Time `json:"lastFailureAt,omitempty"`
}

func isProductionAlertEnv(env string) bool {
	return strings.EqualFold(strings.TrimSpace(env), "production")
}

func validateAlertWebhookURL(cfg ObservabilityAlertConfig) (string, error) {
	isProd := isProductionAlertEnv(cfg.Environment)
	if cfg.AllowLoopbackForTest && !isProd {
		return ai.ValidateBaseURLWithOptions(cfg.WebhookURL, ai.BaseURLValidationOptions{
			IsProd:               false,
			AllowLoopbackForTest: true,
		})
	}
	return ai.ValidateBaseURL(cfg.WebhookURL, isProd)
}

func newSafeAlertHTTPClient(base *http.Client, timeout time.Duration) *http.Client {
	var c http.Client
	if base != nil {
		c = *base
	} else {
		c = *ai.NewSafeHTTPClient()
	}
	if timeout > 0 {
		c.Timeout = timeout
	}
	// Strictly block 30x redirects so X-TriEduOS-Signature is never forwarded to a redirect target.
	c.CheckRedirect = func(_ *http.Request, _ []*http.Request) error {
		return http.ErrUseLastResponse
	}
	return &c
}

func normalizeObservabilityAlertConfig(cfg ObservabilityAlertConfig) ObservabilityAlertConfig {
	cfg.WebhookURL = strings.TrimSpace(cfg.WebhookURL)
	cfg.WebhookSecret = strings.TrimSpace(cfg.WebhookSecret)
	if cfg.Cooldown <= 0 {
		cfg.Cooldown = defaultObsAlertCooldown
	}
	if cfg.ServerErrorWindow <= 0 {
		cfg.ServerErrorWindow = defaultObsAlert5xxWindow
	}
	if cfg.ServerErrorThreshold <= 0 {
		cfg.ServerErrorThreshold = defaultObsAlert5xxThreshold
	}
	if cfg.ClientErrorWindow <= 0 {
		cfg.ClientErrorWindow = defaultObsAlertClientWindow
	}
	if cfg.ClientErrorThreshold <= 0 {
		cfg.ClientErrorThreshold = defaultObsAlertClientThreshold
	}
	if cfg.DropThreshold <= 0 {
		cfg.DropThreshold = defaultObsAlertDropThreshold
	}
	if cfg.HTTPTimeout <= 0 {
		cfg.HTTPTimeout = defaultObsAlertHTTPTimeout
	}
	cfg.Environment = strings.TrimSpace(cfg.Environment)
	if cfg.Environment == "" {
		cfg.Environment = "production"
	}
	return cfg
}

type lruEntry[V any] struct {
	key   string
	value V
	elem  *list.Element
}

// boundedLRU provides an O(1) capacity-bounded LRU cache backed by container/list,
// evicting only the single least-recently-used entry at capacity instead of clearing the entire table.
type boundedLRU[V any] struct {
	maxEntries int
	entries    map[string]*lruEntry[V]
	lru        *list.List // front = most recently used, back = least recently used
}

func newBoundedLRU[V any](maxEntries int) *boundedLRU[V] {
	if maxEntries <= 0 {
		maxEntries = defaultObsAlertMaxKeys
	}
	return &boundedLRU[V]{
		maxEntries: maxEntries,
		entries:    make(map[string]*lruEntry[V]),
		lru:        list.New(),
	}
}

func (c *boundedLRU[V]) ensureInit() {
	if c.entries == nil {
		c.entries = make(map[string]*lruEntry[V])
	}
	if c.lru == nil {
		c.lru = list.New()
	}
	if c.maxEntries <= 0 {
		c.maxEntries = defaultObsAlertMaxKeys
	}
}

func (c *boundedLRU[V]) get(key string) (V, bool) {
	var zero V
	if c == nil || len(c.entries) == 0 {
		return zero, false
	}
	e, ok := c.entries[key]
	if !ok {
		return zero, false
	}
	if e.elem != nil && c.lru != nil {
		c.lru.MoveToFront(e.elem)
	}
	return e.value, true
}

func (c *boundedLRU[V]) peek(key string) (V, bool) {
	var zero V
	if c == nil || len(c.entries) == 0 {
		return zero, false
	}
	e, ok := c.entries[key]
	if !ok {
		return zero, false
	}
	return e.value, true
}

func (c *boundedLRU[V]) set(key string, val V) {
	if c == nil {
		return
	}
	c.ensureInit()
	if e, ok := c.entries[key]; ok {
		e.value = val
		if e.elem != nil {
			c.lru.MoveToFront(e.elem)
		}
		return
	}
	for len(c.entries) >= c.maxEntries {
		back := c.lru.Back()
		if back == nil {
			break
		}
		oldest := back.Value.(*lruEntry[V])
		c.lru.Remove(back)
		delete(c.entries, oldest.key)
	}
	e := &lruEntry[V]{key: key, value: val}
	e.elem = c.lru.PushFront(e)
	c.entries[key] = e
}

func (c *boundedLRU[V]) delete(key string) {
	if c == nil || len(c.entries) == 0 {
		return
	}
	e, ok := c.entries[key]
	if !ok {
		return
	}
	if e.elem != nil && c.lru != nil {
		c.lru.Remove(e.elem)
	}
	delete(c.entries, key)
}

func (c *boundedLRU[V]) len() int {
	if c == nil {
		return 0
	}
	return len(c.entries)
}

func (c *boundedLRU[V]) evictTailExpired(maxSteps int, isExpired func(V) bool) {
	if c == nil || c.lru == nil || isExpired == nil || maxSteps <= 0 {
		return
	}
	for range maxSteps {
		back := c.lru.Back()
		if back == nil {
			return
		}
		oldest := back.Value.(*lruEntry[V])
		if !isExpired(oldest.value) {
			return
		}
		c.lru.Remove(back)
		delete(c.entries, oldest.key)
	}
}

type eventQuotaBucket struct {
	tokens     float64
	lastRefill time.Time
	lastSeen   time.Time
}

// eventQuotaLimiter enforces per-key event-count quotas with atomic AllowN deduction
// and bounded LRU memory management.
type eventQuotaLimiter struct {
	mu           sync.Mutex
	capacity     float64
	refillPerSec float64
	staleAfter   time.Duration
	buckets      *boundedLRU[*eventQuotaBucket]
	now          func() time.Time
}

func newEventQuotaLimiter(perMinute, burst int, now func() time.Time) *eventQuotaLimiter {
	if perMinute <= 0 {
		perMinute = defaultObsAnonEventsPerMinute
	}
	if burst <= 0 {
		burst = perMinute
	}
	if now == nil {
		now = func() time.Time { return time.Now().UTC() }
	}
	return &eventQuotaLimiter{
		capacity:     float64(burst),
		refillPerSec: float64(perMinute) / 60.0,
		staleAfter:   defaultObsEventQuotaStaleAfter,
		buckets:      newBoundedLRU[*eventQuotaBucket](defaultObsEventQuotaMaxEntries),
		now:          now,
	}
}

func (l *eventQuotaLimiter) AllowN(key string, n int) bool {
	if l == nil || key == "" || n <= 0 {
		return true
	}
	cost := float64(n)
	if cost > l.capacity {
		return false
	}
	now := l.now()

	l.mu.Lock()
	defer l.mu.Unlock()

	l.buckets.evictTailExpired(defaultObsAlertLazyEvicts, func(b *eventQuotaBucket) bool {
		return b == nil || now.Sub(b.lastSeen) >= l.staleAfter
	})

	b, ok := l.buckets.get(key)
	if !ok || b == nil {
		b = &eventQuotaBucket{
			tokens:     l.capacity,
			lastRefill: now,
			lastSeen:   now,
		}
		l.buckets.set(key, b)
	}

	elapsed := now.Sub(b.lastRefill).Seconds()
	if elapsed > 0 {
		b.tokens += elapsed * l.refillPerSec
		if b.tokens > l.capacity {
			b.tokens = l.capacity
		}
		b.lastRefill = now
	}
	b.lastSeen = now

	if b.tokens < cost {
		return false
	}
	b.tokens -= cost
	return true
}

type observabilityAlerter struct {
	cfg                    ObservabilityAlertConfig
	client                 *http.Client
	now                    func() time.Time
	backendAlertCh         chan ObservabilityAlertPayload
	clientAlertCh          chan ObservabilityAlertPayload
	stopCh                 chan struct{}
	stopOnce               sync.Once
	wg                     sync.WaitGroup
	baseCtx                context.Context
	baseCancel             context.CancelFunc
	drainCtxMu             sync.Mutex
	drainCtx               context.Context
	droppedAlerts          atomic.Int64
	lastDropWarnUnix       atomic.Int64
	droppedClientAlerts    atomic.Int64
	lastClientDropWarnUnix atomic.Int64
	sentAlerts             atomic.Int64
	failedAlerts           atomic.Int64
	lastFailureAtUnix      atomic.Int64
	retryBackoffs          []time.Duration

	mu                   sync.Mutex
	backendCooldowns     *boundedLRU[time.Time]
	serverErrTimes       *boundedLRU[[]time.Time]
	clientCooldowns      *boundedLRU[time.Time]
	clientErrWindows     *boundedLRU[[]time.Time]
	lastAlertedDropCount int64
}

func newObservabilityAlerter(cfg ObservabilityAlertConfig, client *http.Client, now func() time.Time, stopCh chan struct{}) *observabilityAlerter {
	norm := normalizeObservabilityAlertConfig(cfg)
	if norm.WebhookURL != "" {
		validatedURL, err := validateAlertWebhookURL(norm)
		if err != nil {
			slog.Default().LogAttrs(context.Background(), slog.LevelWarn, "observability_alert_webhook_rejected",
				slog.String("webhook_url", observability.RedactURL(norm.WebhookURL, 256)),
				slog.String("environment", norm.Environment),
				slog.String("error", observability.RedactString(err.Error(), 256)),
			)
			norm.WebhookURL = ""
		} else {
			norm.WebhookURL = validatedURL
		}
	}
	safeClient := newSafeAlertHTTPClient(client, norm.HTTPTimeout)
	if now == nil {
		now = func() time.Time { return time.Now().UTC() }
	}
	if stopCh == nil {
		stopCh = make(chan struct{})
	}
	baseCtx, baseCancel := context.WithCancel(context.Background())
	return &observabilityAlerter{
		cfg:              norm,
		client:           safeClient,
		now:              now,
		backendAlertCh:   make(chan ObservabilityAlertPayload, defaultObsAlertQueueSize),
		clientAlertCh:    make(chan ObservabilityAlertPayload, defaultObsClientAlertQueueSize),
		stopCh:           stopCh,
		baseCtx:          baseCtx,
		baseCancel:       baseCancel,
		backendCooldowns: newBoundedLRU[time.Time](defaultObsAlertMaxKeys),
		serverErrTimes:   newBoundedLRU[[]time.Time](defaultObsAlertMaxKeys),
		clientCooldowns:  newBoundedLRU[time.Time](defaultObsAlertMaxKeys),
		clientErrWindows: newBoundedLRU[[]time.Time](defaultObsAlertMaxKeys),
		retryBackoffs:    []time.Duration{500 * time.Millisecond, 1500 * time.Millisecond},
	}
}

func (a *observabilityAlerter) rollbackCooldown(isClient bool, key string) {
	if a == nil || key == "" {
		return
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if isClient {
		a.clientCooldowns.delete(key)
		return
	}
	a.backendCooldowns.delete(key)
}

func (a *observabilityAlerter) recordFailure(now time.Time) {
	if a == nil {
		return
	}
	a.failedAlerts.Add(1)
	a.lastFailureAtUnix.Store(now.UTC().UnixNano())
}

// AlertStats returns a point-in-time snapshot of webhook alerting delivery and drop metrics.
func (a *observabilityAlerter) AlertStats() ObservabilityAlertStats {
	if a == nil {
		return ObservabilityAlertStats{}
	}
	stats := ObservabilityAlertStats{
		SentAlerts:          a.sentAlerts.Load(),
		FailedAlerts:        a.failedAlerts.Load(),
		DroppedAlerts:       a.droppedAlerts.Load(),
		DroppedClientAlerts: a.droppedClientAlerts.Load(),
	}
	if lastNano := a.lastFailureAtUnix.Load(); lastNano > 0 {
		t := time.Unix(0, lastNano).UTC()
		stats.LastFailureAt = &t
	}
	return stats
}

func (a *observabilityAlerter) enabled() bool {
	return a != nil && a.cfg.WebhookURL != ""
}

func (a *observabilityAlerter) allowCooldownLocked(cache *boundedLRU[time.Time], key string, now time.Time) bool {
	if cache == nil {
		return true
	}
	cache.evictTailExpired(defaultObsAlertLazyEvicts, func(ts time.Time) bool {
		return now.Sub(ts) >= a.cfg.Cooldown
	})
	if last, ok := cache.get(key); ok && now.Sub(last) < a.cfg.Cooldown {
		return false
	}
	cache.set(key, now)
	return true
}

func (a *observabilityAlerter) redactAlertPayload(payload ObservabilityAlertPayload) ObservabilityAlertPayload {
	payload.Title = observability.RedactString(payload.Title, 256)
	payload.Summary = observability.RedactString(payload.Summary, 512)
	payload.Route = observability.RedactURL(payload.Route, 256)
	payload.ErrorType = observability.RedactString(payload.ErrorType, 128)
	payload.ReleaseVersion = observability.RedactString(payload.ReleaseVersion, 64)
	payload.Environment = observability.RedactString(payload.Environment, 64)
	payload.Guidance = observability.RedactString(payload.Guidance, 256)
	if payload.Timestamp == "" {
		payload.Timestamp = a.now().UTC().Format(time.RFC3339)
	}
	return payload
}

func (a *observabilityAlerter) enqueueBackend(payload ObservabilityAlertPayload) {
	if !a.enabled() {
		return
	}
	payload = a.redactAlertPayload(payload)

	select {
	case a.backendAlertCh <- payload:
	default:
		dropped := a.droppedAlerts.Add(1)
		nowUnix := a.now().UnixNano()
		prev := a.lastDropWarnUnix.Load()
		if prev == 0 || nowUnix-prev >= defaultObsDropWarnInterval.Nanoseconds() {
			if a.lastDropWarnUnix.CompareAndSwap(prev, nowUnix) {
				slog.Default().LogAttrs(context.Background(), slog.LevelWarn, "observability_alert_queue_dropped",
					slog.Int64("dropped_alerts", dropped),
					slog.String("alert_type", payload.AlertType),
				)
			}
		}
	}
}

func (a *observabilityAlerter) enqueueClient(payload ObservabilityAlertPayload) {
	if !a.enabled() {
		return
	}
	payload = a.redactAlertPayload(payload)

	select {
	case a.clientAlertCh <- payload:
	default:
		dropped := a.droppedClientAlerts.Add(1)
		nowUnix := a.now().UnixNano()
		prev := a.lastClientDropWarnUnix.Load()
		if prev == 0 || nowUnix-prev >= defaultObsDropWarnInterval.Nanoseconds() {
			if a.lastClientDropWarnUnix.CompareAndSwap(prev, nowUnix) {
				slog.Default().LogAttrs(context.Background(), slog.LevelWarn, "observability_client_alert_queue_dropped",
					slog.Int64("dropped_client_alerts", dropped),
					slog.String("alert_type", payload.AlertType),
				)
			}
		}
	}
}

func (a *observabilityAlerter) observeClientError(in repository.RecordErrorInput, now time.Time) {
	// Anonymous frontend telemetry is persisted for admin diagnostics only and never triggers outbound webhooks.
	role := strings.TrimSpace(in.Role)
	schoolID := strings.TrimSpace(in.SchoolID)
	if schoolID == "" || role == "" || strings.EqualFold(role, "anonymous") {
		return
	}

	var toSend *ObservabilityAlertPayload

	a.mu.Lock()
	groupKey := schoolID + "|" + in.Fingerprint
	cutoff := now.Add(-a.cfg.ClientErrorWindow)
	times, _ := a.clientErrWindows.get(groupKey)
	times = append(times, now)
	pruneIdx := 0
	for pruneIdx < len(times) && times[pruneIdx].Before(cutoff) {
		pruneIdx++
	}
	if pruneIdx > 0 {
		times = append([]time.Time(nil), times[pruneIdx:]...)
	}
	a.clientErrWindows.set(groupKey, times)

	if len(times) >= a.cfg.ClientErrorThreshold {
		cdKey := "client_error_spike|" + groupKey
		if a.allowCooldownLocked(a.clientCooldowns, cdKey, now) {
			status := 0
			if in.HTTPStatus != nil {
				status = *in.HTTPStatus
			}
			// Frontend alerts are strictly capped at warning severity regardless of client-supplied httpStatus.
			toSend = &ObservabilityAlertPayload{
				AlertType:       "client_error_spike",
				Severity:        "warning",
				Title:           fmt.Sprintf("[TriEduOS] 前端错误聚合告警（%d 次 / %s）: %s", len(times), a.cfg.ClientErrorWindow, in.ErrorType),
				Summary:         in.Message,
				Environment:     a.cfg.Environment,
				SchoolID:        schoolID,
				Fingerprint:     in.Fingerprint,
				Source:          "frontend",
				ErrorType:       in.ErrorType,
				Route:           in.Route,
				ReleaseVersion:  in.ReleaseVersion,
				HTTPStatus:      status,
				Count:           int64(len(times)),
				WindowSeconds:   int(a.cfg.ClientErrorWindow.Seconds()),
				Guidance:        "请前往平台内部运维台（/ops/observability）排查高频前端异常分组与受影响路由。",
				Timestamp:       now.Format(time.RFC3339),
				cooldownKey:     cdKey,
				isClientChannel: true,
			}
		}
	}
	a.mu.Unlock()

	if toSend != nil {
		a.enqueueClient(*toSend)
	}
}

func (a *observabilityAlerter) observeError(in repository.RecordErrorInput, dbResult repository.RecordErrorResult) {
	if !a.enabled() {
		return
	}
	now := a.now().UTC()
	if !strings.EqualFold(strings.TrimSpace(in.Source), "backend") {
		a.observeClientError(in, now)
		return
	}

	var toSend []ObservabilityAlertPayload

	a.mu.Lock()
	if dbResult.Reopened {
		cdKey := "reopened_error_group|" + in.SchoolID + "|" + in.Fingerprint
		if a.allowCooldownLocked(a.backendCooldowns, cdKey, now) {
			status := 0
			if in.HTTPStatus != nil {
				status = *in.HTTPStatus
			}
			toSend = append(toSend, ObservabilityAlertPayload{
				AlertType:      "reopened_error_group",
				Severity:       "warning",
				Title:          fmt.Sprintf("[TriEduOS] 已解决异常重新触发: %s", in.ErrorType),
				Summary:        in.Message,
				Environment:    a.cfg.Environment,
				SchoolID:       in.SchoolID,
				Fingerprint:    in.Fingerprint,
				Source:         "backend",
				ErrorType:      in.ErrorType,
				Route:          in.Route,
				ReleaseVersion: in.ReleaseVersion,
				HTTPStatus:     status,
				Guidance:       "请前往平台内部运维台（/ops/observability）排查已重开的错误分组并核对发布版本。",
				Timestamp:      now.Format(time.RFC3339),
				cooldownKey:    cdKey,
			})
		}
	} else if dbResult.IsNew {
		cdKey := "new_error_group|" + in.SchoolID + "|" + in.Fingerprint
		if a.allowCooldownLocked(a.backendCooldowns, cdKey, now) {
			status := 0
			if in.HTTPStatus != nil {
				status = *in.HTTPStatus
			}
			toSend = append(toSend, ObservabilityAlertPayload{
				AlertType:      "new_error_group",
				Severity:       "critical",
				Title:          fmt.Sprintf("[TriEduOS] 新错误指纹首次出现: %s", in.ErrorType),
				Summary:        in.Message,
				Environment:    a.cfg.Environment,
				SchoolID:       in.SchoolID,
				Fingerprint:    in.Fingerprint,
				Source:         "backend",
				ErrorType:      in.ErrorType,
				Route:          in.Route,
				ReleaseVersion: in.ReleaseVersion,
				HTTPStatus:     status,
				Guidance:       "请前往平台内部运维台（/ops/observability）查看堆栈与受影响角色，必要时使用 scripts/symbolicate-stack.mjs 还原源码。",
				Timestamp:      now.Format(time.RFC3339),
				cooldownKey:    cdKey,
			})
		}
	}

	if in.HTTPStatus == nil || *in.HTTPStatus >= 500 {
		cutoff := now.Add(-a.cfg.ServerErrorWindow)
		times, _ := a.serverErrTimes.get(in.SchoolID)
		times = append(times, now)
		pruneIdx := 0
		for pruneIdx < len(times) && times[pruneIdx].Before(cutoff) {
			pruneIdx++
		}
		if pruneIdx > 0 {
			times = append([]time.Time(nil), times[pruneIdx:]...)
		}
		a.serverErrTimes.set(in.SchoolID, times)
		if len(times) >= a.cfg.ServerErrorThreshold {
			cdKey := "5xx_spike|" + in.SchoolID + "|*"
			if a.allowCooldownLocked(a.backendCooldowns, cdKey, now) {
				status := 500
				if in.HTTPStatus != nil {
					status = *in.HTTPStatus
				}
				toSend = append(toSend, ObservabilityAlertPayload{
					AlertType:      "5xx_spike",
					Severity:       "critical",
					Title:          fmt.Sprintf("[TriEduOS] 服务端 5xx 异常激增（%d 次 / %s）", len(times), a.cfg.ServerErrorWindow),
					Summary:        in.Message,
					Environment:    a.cfg.Environment,
					SchoolID:       in.SchoolID,
					Fingerprint:    in.Fingerprint,
					Source:         "backend",
					ErrorType:      in.ErrorType,
					Route:          in.Route,
					ReleaseVersion: in.ReleaseVersion,
					HTTPStatus:     status,
					Count:          int64(len(times)),
					WindowSeconds:  int(a.cfg.ServerErrorWindow.Seconds()),
					Guidance:       "请立即检查后端服务健康状态、数据库连接池及平台内部运维台（/ops/observability）中的高频错误分组。",
					Timestamp:      now.Format(time.RFC3339),
					cooldownKey:    cdKey,
				})
			}
		}
	}
	a.mu.Unlock()

	for _, p := range toSend {
		a.enqueueBackend(p)
	}
}

func (a *observabilityAlerter) observeQueueDrop(droppedTotal int64, queueCap int) {
	if !a.enabled() {
		return
	}
	now := a.now().UTC()
	var payload *ObservabilityAlertPayload

	a.mu.Lock()
	delta := droppedTotal - a.lastAlertedDropCount
	if delta >= a.cfg.DropThreshold {
		cdKey := "queue_drop||backend_queue"
		if a.allowCooldownLocked(a.backendCooldowns, cdKey, now) {
			a.lastAlertedDropCount = droppedTotal
			payload = &ObservabilityAlertPayload{
				AlertType:   "queue_drop",
				Severity:    "warning",
				Title:       fmt.Sprintf("[TriEduOS] 可观测性异步队列发生丢弃（累计 %d 条）", droppedTotal),
				Summary:     fmt.Sprintf("backendCh (cap=%d) 新增丢弃 %d 条后端错误记录，累计丢弃 %d 条", queueCap, delta, droppedTotal),
				Environment: a.cfg.Environment,
				Source:      "backend",
				ErrorType:   "ObservabilityQueueDrop",
				Count:       droppedTotal,
				Guidance:    "请检查 PostgreSQL 写入延迟或是否出现高频异常风暴导致后端异步遥测队列饱和。",
				Timestamp:   now.Format(time.RFC3339),
				cooldownKey: cdKey,
			}
		}
	}
	a.mu.Unlock()

	if payload != nil {
		a.enqueueBackend(*payload)
	}
}

func (a *observabilityAlerter) getDrainCtx() context.Context {
	a.drainCtxMu.Lock()
	ctx := a.drainCtx
	a.drainCtxMu.Unlock()
	if ctx != nil {
		return ctx
	}
	return context.Background()
}

func (a *observabilityAlerter) start() {
	if !a.enabled() {
		return
	}
	a.wg.Add(1)
	observability.SafeGo(context.Background(), "observability_alert_worker", nil, func() {
		a.worker(&a.wg)
	})
}

func (a *observabilityAlerter) stopAndDrain(ctx context.Context) error {
	if a == nil {
		return nil
	}
	if ctx == nil {
		ctx = context.Background()
	}
	a.drainCtxMu.Lock()
	a.drainCtx = ctx
	a.drainCtxMu.Unlock()

	stopCancelBridge := context.AfterFunc(ctx, a.baseCancel)
	defer stopCancelBridge()

	a.stopOnce.Do(func() {
		close(a.stopCh)
	})

	done := make(chan struct{})
	go func() {
		a.wg.Wait()
		close(done)
	}()

	var retErr error
	select {
	case <-done:
	case <-ctx.Done():
		a.baseCancel()
		retErr = ctx.Err()
	}
	a.baseCancel()
	return retErr
}

func (a *observabilityAlerter) drainOnStop(ctx context.Context) {
	if ctx == nil {
		ctx = context.Background()
	}
	for {
		if ctx.Err() != nil {
			return
		}
		select {
		case <-ctx.Done():
			return
		case payload := <-a.backendAlertCh:
			a.send(ctx, payload)
		default:
			select {
			case <-ctx.Done():
				return
			case payload := <-a.backendAlertCh:
				a.send(ctx, payload)
			case payload := <-a.clientAlertCh:
				a.send(ctx, payload)
			default:
				return
			}
		}
	}
}

func (a *observabilityAlerter) worker(wg *sync.WaitGroup) {
	defer wg.Done()
	for {
		// Priority pass: always drain backendAlertCh before considering clientAlertCh.
		select {
		case payload := <-a.backendAlertCh:
			a.send(a.baseCtx, payload)
			continue
		default:
		}

		select {
		case payload := <-a.backendAlertCh:
			a.send(a.baseCtx, payload)
		case payload := <-a.clientAlertCh:
			a.send(a.baseCtx, payload)
		case <-a.stopCh:
			a.drainOnStop(a.getDrainCtx())
			return
		}
	}
}

func isRetryableAlertStatus(statusCode int) bool {
	return statusCode == http.StatusTooManyRequests || statusCode >= http.StatusInternalServerError
}

func (a *observabilityAlerter) send(ctx context.Context, payload ObservabilityAlertPayload) {
	if ctx == nil {
		ctx = context.Background()
	}
	failAndRollback := func() {
		a.recordFailure(a.now())
		a.rollbackCooldown(payload.isClientChannel, payload.cooldownKey)
	}
	if ctx.Err() != nil {
		failAndRollback()
		return
	}
	if _, err := validateAlertWebhookURL(a.cfg); err != nil {
		slog.Default().LogAttrs(ctx, slog.LevelWarn, "observability_alert_webhook_rejected",
			slog.String("alert_type", payload.AlertType),
			slog.String("error", observability.RedactString(err.Error(), 256)),
		)
		failAndRollback()
		return
	}

	body, err := json.Marshal(payload)
	if err != nil {
		failAndRollback()
		return
	}

	var signature string
	if a.cfg.WebhookSecret != "" {
		mac := hmac.New(sha256.New, []byte(a.cfg.WebhookSecret))
		mac.Write(body)
		signature = "sha256=" + hex.EncodeToString(mac.Sum(nil))
	}

	backoffs := a.retryBackoffs
	if backoffs == nil {
		backoffs = []time.Duration{500 * time.Millisecond, 1500 * time.Millisecond}
	}
	maxAttempts := 1 + len(backoffs)

	for attempt := 0; attempt < maxAttempts; attempt++ {
		if ctx.Err() != nil {
			failAndRollback()
			return
		}
		reqCtx, cancel := context.WithTimeout(ctx, a.cfg.HTTPTimeout)
		req, err := http.NewRequestWithContext(reqCtx, http.MethodPost, a.cfg.WebhookURL, bytes.NewReader(body))
		if err != nil {
			cancel()
			slog.Default().LogAttrs(ctx, slog.LevelWarn, "observability_alert_request_build_failed",
				slog.String("alert_type", payload.AlertType),
				slog.String("error", observability.RedactString(err.Error(), 256)),
			)
			failAndRollback()
			return
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("User-Agent", "TriEduOS-Observability/1.0")
		if signature != "" {
			req.Header.Set("X-TriEduOS-Signature", signature)
		}

		resp, err := a.client.Do(req)
		if err != nil {
			cancel()
			slog.Default().LogAttrs(ctx, slog.LevelWarn, "observability_alert_webhook_failed",
				slog.String("alert_type", payload.AlertType),
				slog.Int("attempt", attempt+1),
				slog.String("error", observability.RedactString(err.Error(), 256)),
			)
			if ctx.Err() != nil || attempt >= len(backoffs) {
				failAndRollback()
				return
			}
		} else {
			_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
			_ = resp.Body.Close()
			cancel()

			if resp.StatusCode >= http.StatusOK && resp.StatusCode < http.StatusMultipleChoices {
				a.sentAlerts.Add(1)
				return
			}
			if resp.StatusCode >= http.StatusMultipleChoices && resp.StatusCode < http.StatusBadRequest {
				slog.Default().LogAttrs(ctx, slog.LevelWarn, "observability_alert_webhook_redirect_blocked",
					slog.String("alert_type", payload.AlertType),
					slog.Int("status_code", resp.StatusCode),
				)
				failAndRollback()
				return
			}
			slog.Default().LogAttrs(ctx, slog.LevelWarn, "observability_alert_webhook_http_error",
				slog.String("alert_type", payload.AlertType),
				slog.Int("attempt", attempt+1),
				slog.Int("status_code", resp.StatusCode),
			)
			if !isRetryableAlertStatus(resp.StatusCode) || attempt >= len(backoffs) {
				failAndRollback()
				return
			}
		}

		wait := backoffs[attempt]
		if wait > 0 {
			timer := time.NewTimer(wait)
			select {
			case <-ctx.Done():
				timer.Stop()
				failAndRollback()
				return
			case <-timer.C:
			}
		}
	}
	failAndRollback()
}

// ObservabilityService coordinates error redaction, fingerprinting, rate limiting,
// adaptive event sampling, async backend error recording, active webhook alerting,
// school-isolated admin diagnostic queries, and scheduled TTL cleanup.
type ObservabilityService struct {
	store              repository.ObservabilityStore
	ipLimiter          *observability.RateLimiter
	userLimiter        *observability.RateLimiter
	schoolLimiter      *observability.RateLimiter
	fingerprintLimiter *observability.RateLimiter
	anonEventLimiter   *eventQuotaLimiter
	userEventLimiter   *eventQuotaLimiter
	maxAnonBatchEvents int
	sampler            *eventSampler
	alerter            *observabilityAlerter
	eventRetentionDays int
	groupRetentionDays int
	cleanupBatchSize   int
	cleanupBudget      time.Duration
	now                func() time.Time

	backendCh           chan repository.RecordErrorInput
	stopCh              chan struct{}
	stopOnce            sync.Once
	lifecycleMu         sync.Mutex
	shutdownCtx         context.Context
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
	UserPerMinute        int
	SchoolPerMinute      int
	FPPerMinute          int
	AnonEventsPerMinute  int
	UserEventsPerMinute  int
	MaxAnonBatchEvents   int
	SamplingWindow       time.Duration
	SamplingBurst        int
	SamplingInterval     int
	SamplingMaxPerWindow int
	AlertConfig          *ObservabilityAlertConfig
	AlertHTTPClient      *http.Client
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
		ipPerMin = defaultObsAnonIPPerMinute
	}
	userPerMin := opts.UserPerMinute
	if userPerMin <= 0 {
		if opts.IPPerMinute > 0 {
			userPerMin = opts.IPPerMinute
		} else {
			userPerMin = defaultObsUserPerMinute
		}
	}
	schoolPerMin := opts.SchoolPerMinute
	if schoolPerMin <= 0 {
		schoolPerMin = max(userPerMin*10, 600)
	}
	fpPerMin := opts.FPPerMinute
	if fpPerMin <= 0 {
		fpPerMin = 15
	}
	anonEventsPerMin := opts.AnonEventsPerMinute
	if anonEventsPerMin <= 0 {
		if opts.IPPerMinute > 0 {
			anonEventsPerMin = max(opts.IPPerMinute*2, defaultObsAnonEventsPerMinute)
		} else {
			anonEventsPerMin = defaultObsAnonEventsPerMinute
		}
	}
	userEventsPerMin := opts.UserEventsPerMinute
	if userEventsPerMin <= 0 {
		if opts.UserPerMinute > 0 || opts.IPPerMinute > 0 {
			userEventsPerMin = max(userPerMin*2, defaultObsUserEventsPerMinute)
		} else {
			userEventsPerMin = defaultObsUserEventsPerMinute
		}
	}
	maxAnonBatch := opts.MaxAnonBatchEvents
	if maxAnonBatch <= 0 {
		maxAnonBatch = defaultObsMaxAnonBatchEvents
	}
	if maxAnonBatch > defaultObsMaxBatchEvents {
		maxAnonBatch = defaultObsMaxBatchEvents
	}

	stopCh := make(chan struct{})
	nowFn := func() time.Time { return time.Now().UTC() }
	var alertCfg ObservabilityAlertConfig
	if opts.AlertConfig != nil {
		alertCfg = *opts.AlertConfig
	}
	alerter := newObservabilityAlerter(alertCfg, opts.AlertHTTPClient, nowFn, nil)

	svc := &ObservabilityService{
		store:              store,
		ipLimiter:          observability.NewRateLimiter(ipPerMin, ipPerMin),
		userLimiter:        observability.NewRateLimiter(userPerMin, userPerMin),
		schoolLimiter:      observability.NewRateLimiter(schoolPerMin, schoolPerMin),
		fingerprintLimiter: observability.NewRateLimiter(fpPerMin, fpPerMin),
		anonEventLimiter:   newEventQuotaLimiter(anonEventsPerMin, anonEventsPerMin, nowFn),
		userEventLimiter:   newEventQuotaLimiter(userEventsPerMin, userEventsPerMin, nowFn),
		maxAnonBatchEvents: maxAnonBatch,
		sampler:            newEventSampler(opts.SamplingWindow, opts.SamplingBurst, opts.SamplingInterval, opts.SamplingMaxPerWindow),
		alerter:            alerter,
		eventRetentionDays: eventDays,
		groupRetentionDays: groupDays,
		cleanupBatchSize:   cleanupBatch,
		cleanupBudget:      cleanupBudget,
		now:                nowFn,
		backendCh:          make(chan repository.RecordErrorInput, defaultObsQueueSize),
		stopCh:             stopCh,
		dropWarnInterval:   defaultObsDropWarnInterval,
	}

	if store != nil {
		svc.wg.Add(1)
		// Pass recorder=nil to prevent recursive error recording if backendWorker itself panics.
		observability.SafeGo(context.Background(), "observability_backend_worker", nil, svc.backendWorker)
	}
	alerter.start()
	return svc
}

func (s *ObservabilityService) flushBackendBatch(parentCtx context.Context, batch []repository.RecordErrorInput, timeout time.Duration) {
	if len(batch) == 0 || s.store == nil {
		return
	}
	if parentCtx == nil {
		parentCtx = context.Background()
	}
	if parentCtx.Err() != nil {
		return
	}
	ctx, cancel := context.WithTimeout(parentCtx, timeout)
	defer cancel()
	if batchStore, ok := s.store.(repository.ObservabilityBatchStore); ok && len(batch) > 1 {
		results, err := batchStore.RecordErrorBatch(ctx, batch)
		if err != nil {
			slog.Default().LogAttrs(ctx, slog.LevelWarn, "observability_backend_batch_record_failed",
				slog.Int("batch_size", len(batch)),
				slog.String("error", observability.RedactString(err.Error(), 256)),
			)
			return
		}
		if s.alerter != nil {
			for i, item := range batch {
				var res repository.RecordErrorResult
				if i < len(results) {
					res = results[i]
				}
				s.alerter.observeError(item, res)
			}
		}
		return
	}
	for _, item := range batch {
		res, err := s.store.RecordError(ctx, item)
		if err != nil {
			slog.Default().LogAttrs(ctx, slog.LevelWarn, "observability_backend_record_failed",
				slog.String("fingerprint", item.Fingerprint),
				slog.String("error", observability.RedactString(err.Error(), 256)),
			)
			continue
		}
		if s.alerter != nil {
			s.alerter.observeError(item, res)
		}
	}
}

func (s *ObservabilityService) getShutdownCtx() context.Context {
	s.lifecycleMu.Lock()
	ctx := s.shutdownCtx
	s.lifecycleMu.Unlock()
	if ctx != nil {
		return ctx
	}
	return context.Background()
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
			s.flushBackendBatch(context.Background(), batch, defaultObsWriteTimeout)
		case <-s.stopCh:
			drainCtx := s.getShutdownCtx()
			// Drain remaining queued items best-effort in batches within the shutdown context budget.
			for {
				if drainCtx.Err() != nil {
					return
				}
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
				s.flushBackendBatch(drainCtx, batch, time.Second)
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

// Shutdown flushes and stops the async backend error worker, tracked cleanup loop,
// and alert webhook worker strictly within ctx's deadline.
func (s *ObservabilityService) Shutdown(ctx context.Context) error {
	if s == nil {
		return nil
	}
	if ctx == nil {
		ctx = context.Background()
	}
	s.lifecycleMu.Lock()
	s.stopped = true
	s.shutdownCtx = ctx
	s.stopOnce.Do(func() {
		close(s.stopCh)
	})
	s.lifecycleMu.Unlock()

	done := make(chan struct{})
	go func() {
		s.wg.Wait()
		close(done)
	}()

	var firstErr error
	select {
	case <-done:
	case <-ctx.Done():
		firstErr = ctx.Err()
	}

	if s.alerter != nil {
		if alertErr := s.alerter.stopAndDrain(ctx); alertErr != nil && firstErr == nil {
			firstErr = alertErr
		}
	}
	return firstErr
}

func hasDigit(s string) bool {
	for i := 0; i < len(s); i++ {
		if s[i] >= '0' && s[i] <= '9' {
			return true
		}
	}
	return false
}

func isHexString(s string) bool {
	if len(s) == 0 {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F')) {
			return false
		}
	}
	return true
}

func isDynamicPrefixedID(token string) bool {
	idx := strings.IndexByte(token, '_')
	if idx <= 0 || idx >= len(token)-1 {
		return false
	}
	suffix := token[idx+1:]
	if reRoutePureDigits.MatchString(suffix) {
		return true
	}
	if len(suffix) >= 4 && hasDigit(suffix) {
		return true
	}
	if len(suffix) >= 8 && isHexString(suffix) {
		return true
	}
	return false
}

// NormalizeRoute strips query parameters and fragments and replaces dynamic path segments
// (UUIDs, prefixed resource IDs, long alphanumeric IDs, and numeric IDs) with stable placeholders.
func NormalizeRoute(route string) string {
	trimmed := strings.TrimSpace(route)
	if trimmed == "" {
		return ""
	}
	path := trimmed
	if strings.Contains(path, "://") {
		if parsed, err := url.Parse(path); err == nil {
			path = parsed.Path
		}
	}
	if idx := strings.IndexAny(path, "?#"); idx >= 0 {
		path = path[:idx]
	}
	path = strings.TrimSpace(path)
	if path == "" {
		return "/"
	}
	leadingSlash := strings.HasPrefix(path, "/")
	rawParts := strings.Split(path, "/")
	parts := make([]string, 0, len(rawParts))
	for _, seg := range rawParts {
		if seg == "" {
			continue
		}
		switch {
		case reRouteUUID.MatchString(seg):
			parts = append(parts, ":uuid")
		case reRoutePureDigits.MatchString(seg):
			parts = append(parts, ":id")
		case reRoutePrefixedID.MatchString(seg) && isDynamicPrefixedID(seg):
			parts = append(parts, ":id")
		case reRouteLongAlnumID.MatchString(seg) && (hasDigit(seg) || isHexString(seg)):
			parts = append(parts, ":id")
		default:
			parts = append(parts, seg)
		}
	}
	if len(parts) == 0 {
		if leadingSlash {
			return "/"
		}
		return ""
	}
	joined := strings.Join(parts, "/")
	if leadingSlash {
		return "/" + joined
	}
	return joined
}

// NormalizeErrorMessage strips dynamic timestamps, IDs, IPv4 addresses, and numbers
// so equivalent errors group under one fingerprint.
func NormalizeErrorMessage(msg string) string {
	cleaned := observability.RedactString(strings.TrimSpace(msg), 512)
	cleaned = reNormISO8601.ReplaceAllString(cleaned, "<ts>")
	cleaned = reNormUUID.ReplaceAllString(cleaned, "<uuid>")
	cleaned = reNormIPv4.ReplaceAllString(cleaned, "<ip>")
	cleaned = reNormPrefixedID.ReplaceAllStringFunc(cleaned, func(tok string) string {
		if isDynamicPrefixedID(tok) {
			return "<id>"
		}
		return tok
	})
	cleaned = reNormNum.ReplaceAllString(cleaned, "<num>")
	cleaned = reNormSpace.ReplaceAllString(cleaned, " ")
	return strings.TrimSpace(cleaned)
}

func isNoiseStackFrame(line string) bool {
	lower := strings.ToLower(line)
	noiseMarkers := []string{
		"node_modules/",
		"webpack/runtime",
		"vite/client",
		"react-dom",
		"scheduler.production",
		"chunk-vendor",
		"runtime/debug.",
		"runtime/panic.go",
		"runtime.gopanic",
		"runtime.sigpanic",
		"github.com/gin-gonic/gin.",
		"net/http.",
		"internal/observability/middleware.go",
		"internal/observability/safego.go",
		"internal/observability.recoverymiddleware",
	}
	for _, m := range noiseMarkers {
		if strings.Contains(lower, m) {
			return true
		}
	}
	return false
}

func normalizeStackLocation(loc string, keepLine bool) string {
	s := strings.TrimSpace(loc)
	if s == "" {
		return ""
	}
	if idx := strings.Index(s, "://"); idx >= 0 {
		rest := s[idx+3:]
		if _, after, ok := strings.Cut(rest, "/"); ok {
			s = after
		}
	}
	if qIdx := strings.IndexByte(s, '?'); qIdx >= 0 {
		tail := s[qIdx:]
		lineCol := ""
		if colon := strings.IndexByte(tail, ':'); colon >= 0 {
			lineCol = tail[colon:]
		}
		s = s[:qIdx] + lineCol
	}
	lineSuffix := ""
	if m := reStackLineCol.FindStringSubmatch(s); len(m) >= 2 {
		if keepLine {
			lineSuffix = ":" + m[1]
		}
		s = s[:len(s)-len(m[0])]
	}
	s = reStackAssetHash.ReplaceAllString(s, "$2")
	s = strings.TrimLeft(s, "/")
	return s + lineSuffix
}

func parseStackFrameLine(line string) (string, bool) {
	if m := reStackJSAtWithParen.FindStringSubmatch(line); len(m) == 3 {
		fn := strings.TrimSpace(m[1])
		loc := normalizeStackLocation(m[2], false)
		if loc == "" && fn == "" {
			return "", false
		}
		if loc == "" {
			return fn, true
		}
		return fn + "@" + loc, true
	}
	if m := reStackJSAtBare.FindStringSubmatch(line); len(m) == 2 {
		loc := normalizeStackLocation(m[1], true)
		if loc == "" {
			return "", false
		}
		return loc, true
	}
	if m := reStackJSFirefox.FindStringSubmatch(line); len(m) == 3 && strings.Contains(m[2], ":") {
		fn := strings.TrimSpace(m[1])
		loc := normalizeStackLocation(m[2], false)
		if loc != "" {
			return fn + "@" + loc, true
		}
	}
	if m := reStackGoFunc.FindStringSubmatch(line); len(m) == 2 {
		return strings.TrimSpace(m[1]), true
	}
	return "", false
}

// ExtractStackTopFrame returns a normalized identifier for the first business stack frame
// from either a JS/TS or Go stack trace. Returns "" when no usable stack frame is present.
func ExtractStackTopFrame(stack string) string {
	trimmed := strings.TrimSpace(stack)
	if trimmed == "" {
		return ""
	}
	var fallback string
	for rawLine := range strings.SplitSeq(trimmed, "\n") {
		line := strings.TrimSpace(rawLine)
		if line == "" || strings.HasPrefix(line, "goroutine ") {
			continue
		}
		frame, ok := parseStackFrameLine(line)
		if !ok || frame == "" {
			continue
		}
		if !isNoiseStackFrame(line) && !isNoiseStackFrame(frame) {
			return frame
		}
		if fallback == "" {
			fallback = frame
		}
	}
	return fallback
}

// ComputeFingerprint returns a deterministic SHA-256 hex digest for grouping errors.
// It normalizes the route before hashing and incorporates the normalized first business stack frame
// when a stack is provided (falling back to the frameless hash when stack is empty).
func ComputeFingerprint(source, errorType, normalizedMessage, route string, stack ...string) string {
	normRoute := NormalizeRoute(route)
	topFrame := ""
	if len(stack) > 0 {
		topFrame = ExtractStackTopFrame(stack[0])
	}
	h := sha256.New()
	h.Write([]byte(strings.ToLower(strings.TrimSpace(source))))
	h.Write([]byte("|"))
	h.Write([]byte(strings.TrimSpace(errorType)))
	h.Write([]byte("|"))
	h.Write([]byte(normRoute))
	h.Write([]byte("|"))
	h.Write([]byte(normalizedMessage))
	if topFrame != "" {
		h.Write([]byte("|"))
		h.Write([]byte(topFrame))
	}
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
	stack := observability.RedactString(rec.Stack, observability.DefaultMaxStackByte)
	normMsg := NormalizeErrorMessage(msg)
	fp := ComputeFingerprint("backend", errType, normMsg, route, stack)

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
		Stack:             stack,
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
		if s.alerter != nil {
			s.alerter.observeQueueDrop(dropped, cap(s.backendCh))
		}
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

// AllowClientIP checks the per-IP token bucket for anonymous client telemetry ingestion.
func (s *ObservabilityService) AllowClientIP(clientIP string) bool {
	if s == nil || s.ipLimiter == nil {
		return true
	}
	return s.ipLimiter.Allow("ip:" + strings.TrimSpace(clientIP))
}

// AllowClientRequest applies NAT-friendly multi-dimensional rate limiting:
// authenticated users are limited by (school_id, user_id) plus a per-school aggregate cap,
// while anonymous requests remain limited by clientIP.
func (s *ObservabilityService) AllowClientRequest(clientIP, schoolID, userID string) bool {
	if s == nil {
		return true
	}
	safeUserID := strings.TrimSpace(userID)
	safeSchoolID := strings.TrimSpace(schoolID)
	if safeUserID != "" {
		if s.userLimiter != nil && !s.userLimiter.Allow("user:"+safeSchoolID+":"+safeUserID) {
			return false
		}
		if safeSchoolID != "" && s.schoolLimiter != nil && !s.schoolLimiter.Allow("school:"+safeSchoolID) {
			return false
		}
		return true
	}
	return s.AllowClientIP(clientIP)
}

func classifyObservabilityStoreError(err error) error {
	if err == nil {
		return nil
	}
	if appErr, ok := errors.AsType[*apierror.AppError](err); ok {
		return appErr
	}
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(err, context.Canceled) {
		return apierror.ServiceUnavailable("TELEMETRY_STORAGE_UNAVAILABLE", "Telemetry storage is temporarily unavailable")
	}
	if netErr, ok := errors.AsType[net.Error](err); ok && netErr.Timeout() {
		return apierror.ServiceUnavailable("TELEMETRY_STORAGE_UNAVAILABLE", "Telemetry storage is temporarily unavailable")
	}
	if _, ok := errors.AsType[*pgconn.ConnectError](err); ok {
		return apierror.ServiceUnavailable("TELEMETRY_STORAGE_UNAVAILABLE", "Telemetry storage is temporarily unavailable")
	}
	if pgErr, ok := errors.AsType[*pgconn.PgError](err); ok {
		if strings.HasPrefix(pgErr.Code, "08") || strings.HasPrefix(pgErr.Code, "53") || pgErr.Code == "57P01" || pgErr.Code == "57P02" || pgErr.Code == "57P03" {
			return apierror.ServiceUnavailable("TELEMETRY_STORAGE_UNAVAILABLE", "Telemetry storage is temporarily unavailable")
		}
	}
	lower := strings.ToLower(err.Error())
	for _, marker := range []string{"connection refused", "connection reset", "i/o timeout", "pool closed", "failed to connect", "cannot connect", "timeout"} {
		if strings.Contains(lower, marker) {
			return apierror.ServiceUnavailable("TELEMETRY_STORAGE_UNAVAILABLE", "Telemetry storage is temporarily unavailable")
		}
	}
	return apierror.Internal("Failed to persist telemetry events")
}

// MaxAnonBatchEvents returns the maximum number of events permitted in a single anonymous telemetry request.
func (s *ObservabilityService) MaxAnonBatchEvents() int {
	if s == nil || s.maxAnonBatchEvents <= 0 {
		return defaultObsMaxAnonBatchEvents
	}
	return s.maxAnonBatchEvents
}

func (s *ObservabilityService) allowClientEventQuota(clientIP, schoolID, userID, role string, eventCount int) bool {
	if s == nil || eventCount <= 0 {
		return true
	}
	if userID != "" {
		if s.userEventLimiter != nil {
			return s.userEventLimiter.AllowN("user:"+schoolID+":"+userID, eventCount)
		}
		return true
	}
	if role == "anonymous" {
		if s.anonEventLimiter != nil {
			return s.anonEventLimiter.AllowN("ip:"+clientIP, eventCount)
		}
		return true
	}
	if s.userEventLimiter != nil {
		return s.userEventLimiter.AllowN("ip:"+clientIP+":"+schoolID, eventCount)
	}
	return true
}

// IngestClientErrorsWithActor validates, redacts, rate-limits by (school_id, user_id, fingerprint)
// for authenticated users or (clientIP, fingerprint) for anonymous traffic, and stores a batch of frontend errors.
func (s *ObservabilityService) IngestClientErrorsWithActor(
	ctx context.Context,
	clientIP string,
	userID string,
	role string,
	schoolID string,
	requestID string,
	events []ClientErrorPayload,
) (ClientIngestResult, error) {
	if len(events) == 0 {
		return ClientIngestResult{}, apierror.BadRequest("INVALID_TELEMETRY_PAYLOAD", "At least one error event is required")
	}

	safeRole := normalizeRoleCategory(role)
	safeSchoolID := strings.TrimSpace(schoolID)
	safeUserID := strings.TrimSpace(userID)
	safeClientIP := strings.TrimSpace(clientIP)
	isAnonymous := safeUserID == "" && safeRole == "anonymous"

	if isAnonymous && len(events) > s.MaxAnonBatchEvents() {
		return ClientIngestResult{}, apierror.TooManyRequests("TELEMETRY_RATE_LIMITED", "Anonymous telemetry batch exceeds event quota")
	}
	if len(events) > defaultObsMaxBatchEvents {
		return ClientIngestResult{}, apierror.BadRequest("TOO_MANY_EVENTS", "At most 20 error events are allowed per request")
	}
	if !s.allowClientEventQuota(safeClientIP, safeSchoolID, safeUserID, safeRole, len(events)) {
		return ClientIngestResult{}, apierror.TooManyRequests("TELEMETRY_RATE_LIMITED", "Telemetry event quota exceeded")
	}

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
		stack := observability.RedactString(ev.Stack, observability.DefaultMaxStackByte)
		normMsg := NormalizeErrorMessage(msg)
		fp := ComputeFingerprint("frontend", errType, normMsg, route, stack)

		fpKey := "fp:ip:" + safeClientIP + ":" + fp
		if safeUserID != "" {
			fpKey = "fp:user:" + safeSchoolID + ":" + safeUserID + ":" + fp
		}
		if s.fingerprintLimiter != nil && !s.fingerprintLimiter.Allow(fpKey) {
			res.Dropped++
			res.RateLimitDropped++
			continue
		}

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
		results, err := batchStore.RecordErrorBatch(writeCtx, batch)
		if err != nil {
			slog.Default().LogAttrs(ctx, slog.LevelWarn, "observability_client_ingest_batch_failed",
				slog.String("request_id", requestID),
				slog.Int("batch_size", len(batch)),
				slog.String("error", observability.RedactString(err.Error(), 256)),
			)
			res.Dropped += len(batch)
			return res, classifyObservabilityStoreError(err)
		}
		if s.alerter != nil && safeUserID != "" {
			for i, item := range batch {
				var dbRes repository.RecordErrorResult
				if i < len(results) {
					dbRes = results[i]
				}
				s.alerter.observeError(item, dbRes)
			}
		}
		res.Accepted += len(batch)
		return res, nil
	}

	var firstStoreErr error
	for _, item := range batch {
		dbRes, err := s.store.RecordError(writeCtx, item)
		if err != nil {
			slog.Default().LogAttrs(ctx, slog.LevelWarn, "observability_client_ingest_failed",
				slog.String("request_id", requestID),
				slog.String("fingerprint", item.Fingerprint),
				slog.String("error", observability.RedactString(err.Error(), 256)),
			)
			res.Dropped++
			if firstStoreErr == nil {
				firstStoreErr = err
			}
			continue
		}
		if s.alerter != nil && safeUserID != "" {
			s.alerter.observeError(item, dbRes)
		}
		res.Accepted++
	}
	if firstStoreErr != nil {
		return res, classifyObservabilityStoreError(firstStoreErr)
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
	scope := strings.ToLower(strings.TrimSpace(filter.Scope))
	if (scope == "" || scope == repository.ErrorScopeSchool) && strings.TrimSpace(filter.SchoolID) == "" {
		return []repository.ObservabilityErrorGroup{}, 0, nil
	}
	return s.store.ListErrorGroups(ctx, filter)
}

// SummarizeErrorGroups returns full aggregate KPI statistics matching the filter.
func (s *ObservabilityService) SummarizeErrorGroups(ctx context.Context, filter repository.ErrorGroupFilter) (repository.ErrorGroupSummary, error) {
	if s == nil || s.store == nil {
		return repository.ErrorGroupSummary{}, nil
	}
	scope := strings.ToLower(strings.TrimSpace(filter.Scope))
	if (scope == "" || scope == repository.ErrorScopeSchool) && strings.TrimSpace(filter.SchoolID) == "" {
		return repository.ErrorGroupSummary{}, nil
	}
	return s.store.SummarizeErrorGroups(ctx, filter)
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
	} else if trimmedSchool == "" {
		if !allowSystemScope {
			return nil, apierror.NotFound("ERROR_GROUP_NOT_FOUND", "Error group not found")
		}
	} else if group.SchoolID != trimmedSchool {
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
	} else if trimmedSchool == "" {
		if !allowSystemScope {
			return nil, nil, apierror.NotFound("ERROR_GROUP_NOT_FOUND", "Error group not found")
		}
	} else if group.SchoolID != trimmedSchool {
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

// AlertStats returns webhook alerting delivery, failure, and drop counters.
func (s *ObservabilityService) AlertStats() ObservabilityAlertStats {
	if s == nil || s.alerter == nil {
		return ObservabilityAlertStats{}
	}
	return s.alerter.AlertStats()
}

// ListErrorEvents returns paginated error events filtered by requestId, groupId, source, release, route, role, or time window.
func (s *ObservabilityService) ListErrorEvents(ctx context.Context, filter repository.ErrorEventFilter) ([]repository.ObservabilityErrorEvent, int64, error) {
	if s == nil || s.store == nil {
		return []repository.ObservabilityErrorEvent{}, 0, nil
	}
	scope := strings.ToLower(strings.TrimSpace(filter.Scope))
	if (scope == "" || scope == repository.ErrorScopeSchool) && strings.TrimSpace(filter.SchoolID) == "" {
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
