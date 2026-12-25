package ai

import (
	"sync"
	"time"
)

const (
	DefaultCircuitFailureThreshold = 3
	DefaultCircuitCooldown         = 30 * time.Second
)

// CircuitState represents the runtime state of a provider-scoped circuit breaker.
type CircuitState string

const (
	CircuitClosed   CircuitState = "closed"
	CircuitOpen     CircuitState = "open"
	CircuitHalfOpen CircuitState = "half-open"
)

// CircuitBreakerConfig configures provider-level circuit breaking.
type CircuitBreakerConfig struct {
	FailureThreshold int
	Cooldown         time.Duration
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

// CircuitBreakerManager maintains isolated ProviderCircuitBreaker instances keyed by ProviderID.
type CircuitBreakerManager struct {
	mu       sync.RWMutex
	cfg      CircuitBreakerConfig
	breakers map[ProviderID]*ProviderCircuitBreaker
}

func NewCircuitBreakerManager(cfg CircuitBreakerConfig) *CircuitBreakerManager {
	return &CircuitBreakerManager{
		cfg:      normalizeCircuitBreakerConfig(&cfg),
		breakers: make(map[ProviderID]*ProviderCircuitBreaker),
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
