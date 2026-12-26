package ai

import (
	"container/list"
	"crypto/sha256"
	"encoding/hex"
	"strings"
	"sync"
	"time"
)

const (
	DefaultCircuitFailureThreshold = 3
	DefaultCircuitCooldown         = 30 * time.Second
	DefaultMaxScopedBreakers       = 1024
)

// CircuitState represents the runtime state of a provider-scoped circuit breaker.
type CircuitState string

const (
	CircuitClosed   CircuitState = "closed"
	CircuitOpen     CircuitState = "open"
	CircuitHalfOpen CircuitState = "half-open"
)

// CircuitBreakerConfig configures provider-level and tenant-scoped circuit breaking.
type CircuitBreakerConfig struct {
	FailureThreshold int
	Cooldown         time.Duration
	MaxScopedEntries int
	Now              func() time.Time
}

// DefaultCircuitBreakerConfigFromEnv parses circuit breaker settings from environment variables.
// Supported variables:
//   - AI_CB_FAILURE_THRESHOLD (positive integer, default 3)
//   - AI_CB_COOLDOWN (Go duration, default 30s)
func DefaultCircuitBreakerConfigFromEnv() CircuitBreakerConfig {
	return CircuitBreakerConfig{
		FailureThreshold: parsePositiveIntEnv("AI_CB_FAILURE_THRESHOLD", DefaultCircuitFailureThreshold),
		Cooldown:         parsePositiveDurationEnv("AI_CB_COOLDOWN", DefaultCircuitCooldown),
		Now:              time.Now,
	}
}

func normalizeCircuitBreakerConfig(cfg *CircuitBreakerConfig) CircuitBreakerConfig {
	if cfg == nil {
		return DefaultCircuitBreakerConfigFromEnv()
	}
	out := *cfg
	if out.FailureThreshold <= 0 {
		out.FailureThreshold = DefaultCircuitFailureThreshold
	}
	if out.Cooldown <= 0 {
		out.Cooldown = DefaultCircuitCooldown
	}
	if out.MaxScopedEntries <= 0 {
		out.MaxScopedEntries = DefaultMaxScopedBreakers
	}
	if out.Now == nil {
		out.Now = time.Now
	}
	return out
}

// CircuitSnapshot is a read-only point-in-time view of a provider circuit breaker.
type CircuitSnapshot struct {
	State               CircuitState
	ConsecutiveFailures int
	RetryAfter          time.Duration
	LastError           string
}

// ProviderCircuitBreaker is a concurrency-safe per-provider circuit breaker implementing
// Closed -> Open -> Half-Open -> Closed state transitions.
type ProviderCircuitBreaker struct {
	mu                  sync.Mutex
	cfg                 CircuitBreakerConfig
	state               CircuitState
	consecutiveFailures int
	openedAt            time.Time
	halfOpenInFlight    bool
	lastError           string
}

func NewProviderCircuitBreaker(cfg CircuitBreakerConfig) *ProviderCircuitBreaker {
	return &ProviderCircuitBreaker{
		cfg:   normalizeCircuitBreakerConfig(&cfg),
		state: CircuitClosed,
	}
}

// Allow reports whether a request may proceed to the provider.
// When the cooldown expires in Open state, Allow transitions to Half-Open and permits a single probe request.
func (cb *ProviderCircuitBreaker) Allow() (allowed bool, isProbe bool) {
	cb.mu.Lock()
	defer cb.mu.Unlock()

	switch cb.state {
	case CircuitClosed:
		return true, false
	case CircuitOpen:
		if cb.cfg.Now().Sub(cb.openedAt) >= cb.cfg.Cooldown {
			cb.state = CircuitHalfOpen
			cb.halfOpenInFlight = true
			return true, true
		}
		return false, false
	case CircuitHalfOpen:
		if cb.halfOpenInFlight {
			return false, false
		}
		cb.halfOpenInFlight = true
		return true, true
	default:
		return true, false
	}
}

// RecordSuccess records a successful upstream call, closing the circuit and clearing failure counters.
func (cb *ProviderCircuitBreaker) RecordSuccess() {
	cb.mu.Lock()
	defer cb.mu.Unlock()

	cb.state = CircuitClosed
	cb.consecutiveFailures = 0
	cb.halfOpenInFlight = false
	cb.openedAt = time.Time{}
	cb.lastError = ""
}

// RecordFailure records a transient upstream failure. Reaching FailureThreshold opens the circuit;
// failing a Half-Open probe immediately re-opens the circuit for another cooldown window.
func (cb *ProviderCircuitBreaker) RecordFailure(reason string) {
	cb.mu.Lock()
	defer cb.mu.Unlock()

	cb.lastError = reason
	if cb.state == CircuitHalfOpen {
		cb.state = CircuitOpen
		cb.openedAt = cb.cfg.Now()
		cb.halfOpenInFlight = false
		cb.consecutiveFailures++
		return
	}

	cb.consecutiveFailures++
	if cb.consecutiveFailures >= cb.cfg.FailureThreshold {
		cb.state = CircuitOpen
		cb.openedAt = cb.cfg.Now()
		cb.halfOpenInFlight = false
	}
}

// CancelProbe releases an in-flight Half-Open probe slot when the probe did not produce a
// definitive transient failure (e.g., caller canceled context or received a 4xx client error).
func (cb *ProviderCircuitBreaker) CancelProbe() {
	cb.mu.Lock()
	defer cb.mu.Unlock()

	if cb.state == CircuitHalfOpen {
		cb.halfOpenInFlight = false
	}
}

// Snapshot returns the current effective state of the circuit breaker.
func (cb *ProviderCircuitBreaker) Snapshot() CircuitSnapshot {
	cb.mu.Lock()
	defer cb.mu.Unlock()

	state := cb.state
	var retryAfter time.Duration
	if state == CircuitOpen {
		elapsed := cb.cfg.Now().Sub(cb.openedAt)
		if elapsed >= cb.cfg.Cooldown {
			state = CircuitHalfOpen
		} else {
			retryAfter = cb.cfg.Cooldown - elapsed
		}
	}
	return CircuitSnapshot{
		State:               state,
		ConsecutiveFailures: cb.consecutiveFailures,
		RetryAfter:          retryAfter,
		LastError:           cb.lastError,
	}
}

type scopedBreakerEntry struct {
	key  string
	cb   *ProviderCircuitBreaker
	elem *list.Element
}

// ScopedBreakerKey builds a tenant- and credential-fingerprint-isolated circuit breaker key.
// It hashes credentials with SHA-256 so raw API keys are never retained in memory keys or logs.
func ScopedBreakerKey(provider ProviderID, schoolID, apiKey, baseURL string) string {
	sid := strings.TrimSpace(schoolID)
	key := strings.TrimSpace(apiKey)
	if provider == "" || provider == ProviderMock || sid == "" || key == "" {
		return ""
	}
	sum := sha256.Sum256([]byte(key + "|" + NormalizeBaseURL(baseURL)))
	return "tenant:" + string(provider) + ":" + sid + ":" + hex.EncodeToString(sum[:8])
}

// CircuitBreakerManager maintains isolated ProviderCircuitBreaker instances keyed by ProviderID
// as well as bounded LRU tenant/credential-scoped breakers for school BYOK isolation.
type CircuitBreakerManager struct {
	mu             sync.RWMutex
	cfg            CircuitBreakerConfig
	breakers       map[ProviderID]*ProviderCircuitBreaker
	scopedMu       sync.Mutex
	scopedBreakers map[string]*scopedBreakerEntry
	scopedLRU      *list.List
	maxScoped      int
}

func NewCircuitBreakerManager(cfg CircuitBreakerConfig) *CircuitBreakerManager {
	norm := normalizeCircuitBreakerConfig(&cfg)
	return &CircuitBreakerManager{
		cfg:            norm,
		breakers:       make(map[ProviderID]*ProviderCircuitBreaker),
		scopedBreakers: make(map[string]*scopedBreakerEntry),
		scopedLRU:      list.New(),
		maxScoped:      norm.MaxScopedEntries,
	}
}

func (m *CircuitBreakerManager) get(id ProviderID) *ProviderCircuitBreaker {
	m.mu.RLock()
	cb, ok := m.breakers[id]
	m.mu.RUnlock()
	if ok {
		return cb
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if cb, ok = m.breakers[id]; ok {
		return cb
	}
	cb = NewProviderCircuitBreaker(m.cfg)
	m.breakers[id] = cb
	return cb
}

func (m *CircuitBreakerManager) Allow(id ProviderID) (bool, bool) {
	if m == nil || id == ProviderMock {
		return true, false
	}
	return m.get(id).Allow()
}

func (m *CircuitBreakerManager) RecordSuccess(id ProviderID) {
	if m == nil || id == ProviderMock {
		return
	}
	m.get(id).RecordSuccess()
}

func (m *CircuitBreakerManager) RecordFailure(id ProviderID, reason string) {
	if m == nil || id == ProviderMock {
		return
	}
	m.get(id).RecordFailure(reason)
}

func (m *CircuitBreakerManager) CancelProbe(id ProviderID) {
	if m == nil || id == ProviderMock {
		return
	}
	m.get(id).CancelProbe()
}

func (m *CircuitBreakerManager) Snapshot(id ProviderID) CircuitSnapshot {
	if m == nil || id == ProviderMock {
		return CircuitSnapshot{State: CircuitClosed}
	}
	return m.get(id).Snapshot()
}

func (m *CircuitBreakerManager) getScoped(scope string) *ProviderCircuitBreaker {
	m.scopedMu.Lock()
	defer m.scopedMu.Unlock()

	if m.scopedBreakers == nil {
		m.scopedBreakers = make(map[string]*scopedBreakerEntry)
	}
	if m.scopedLRU == nil {
		m.scopedLRU = list.New()
	}
	maxEntries := m.maxScoped
	if maxEntries <= 0 {
		maxEntries = DefaultMaxScopedBreakers
	}

	if entry, ok := m.scopedBreakers[scope]; ok {
		if entry.elem != nil {
			m.scopedLRU.MoveToFront(entry.elem)
		}
		return entry.cb
	}

	for len(m.scopedBreakers) >= maxEntries {
		back := m.scopedLRU.Back()
		if back == nil {
			break
		}
		oldest := back.Value.(*scopedBreakerEntry)
		m.scopedLRU.Remove(back)
		delete(m.scopedBreakers, oldest.key)
	}

	entry := &scopedBreakerEntry{
		key: scope,
		cb:  NewProviderCircuitBreaker(m.cfg),
	}
	entry.elem = m.scopedLRU.PushFront(entry)
	m.scopedBreakers[scope] = entry
	return entry.cb
}

func (m *CircuitBreakerManager) AllowScoped(id ProviderID, scope string) (bool, bool) {
	if m == nil || id == ProviderMock {
		return true, false
	}
	if strings.TrimSpace(scope) == "" {
		return m.Allow(id)
	}
	return m.getScoped(scope).Allow()
}

func (m *CircuitBreakerManager) RecordSuccessScoped(id ProviderID, scope string) {
	if m == nil || id == ProviderMock {
		return
	}
	if strings.TrimSpace(scope) == "" {
		m.RecordSuccess(id)
		return
	}
	m.getScoped(scope).RecordSuccess()
}

func (m *CircuitBreakerManager) RecordFailureScoped(id ProviderID, scope string, reason string) {
	if m == nil || id == ProviderMock {
		return
	}
	if strings.TrimSpace(scope) == "" {
		m.RecordFailure(id, reason)
		return
	}
	m.getScoped(scope).RecordFailure(reason)
}

func (m *CircuitBreakerManager) CancelProbeScoped(id ProviderID, scope string) {
	if m == nil || id == ProviderMock {
		return
	}
	if strings.TrimSpace(scope) == "" {
		m.CancelProbe(id)
		return
	}
	m.getScoped(scope).CancelProbe()
}

func (m *CircuitBreakerManager) SnapshotScoped(id ProviderID, scope string) CircuitSnapshot {
	if m == nil || id == ProviderMock {
		return CircuitSnapshot{State: CircuitClosed}
	}
	if strings.TrimSpace(scope) == "" {
		return m.Snapshot(id)
	}
	m.scopedMu.Lock()
	entry, ok := m.scopedBreakers[scope]
	m.scopedMu.Unlock()
	if !ok || entry == nil {
		return CircuitSnapshot{State: CircuitClosed}
	}
	return entry.cb.Snapshot()
}

func (m *CircuitBreakerManager) ScopedEntryCount() int {
	if m == nil {
		return 0
	}
	m.scopedMu.Lock()
	defer m.scopedMu.Unlock()
	return len(m.scopedBreakers)
}
