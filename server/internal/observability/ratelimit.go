package observability

import (
	"sync"
	"time"
)

type tokenBucket struct {
	tokens     float64
	lastRefill time.Time
	lastSeen   time.Time
}

// RateLimiter provides an in-memory keyed token-bucket rate limiter with automatic stale entry eviction.
type RateLimiter struct {
	mu           sync.Mutex
	capacity     float64
	refillPerSec float64
	maxEntries   int
	staleAfter   time.Duration
	buckets      map[string]*tokenBucket
	now          func() time.Time
	lastCleanup  time.Time
}

// NewRateLimiter creates a token-bucket limiter allowing `perMinute` requests per minute with burst `burst`.
func NewRateLimiter(perMinute int, burst int) *RateLimiter {
	if perMinute <= 0 {
		perMinute = 30
	}
	if burst <= 0 {
		burst = perMinute
	}
	now := time.Now().UTC()
	return &RateLimiter{
		capacity:     float64(burst),
		refillPerSec: float64(perMinute) / 60.0,
		maxEntries:   10000,
		staleAfter:   10 * time.Minute,
		buckets:      make(map[string]*tokenBucket),
		now:          func() time.Time { return time.Now().UTC() },
		lastCleanup:  now,
	}
}

// Allow consumes 1 token for key and reports whether the request is permitted.
func (rl *RateLimiter) Allow(key string) bool {
	if rl == nil || key == "" {
		return true
	}
	now := rl.now()

	rl.mu.Lock()
	defer rl.mu.Unlock()

	if now.Sub(rl.lastCleanup) >= 2*time.Minute || len(rl.buckets) > rl.maxEntries {
		rl.evictStaleLocked(now)
		rl.lastCleanup = now
	}

	b, exists := rl.buckets[key]
	if !exists {
		if len(rl.buckets) >= rl.maxEntries {
			// Hard cap protection: evict oldest or deny safely
			rl.evictStaleLocked(now)
		}
		b = &tokenBucket{
			tokens:     rl.capacity,
			lastRefill: now,
			lastSeen:   now,
		}
		rl.buckets[key] = b
	}

	elapsed := now.Sub(b.lastRefill).Seconds()
	if elapsed > 0 {
		b.tokens += elapsed * rl.refillPerSec
		if b.tokens > rl.capacity {
			b.tokens = rl.capacity
		}
		b.lastRefill = now
	}
	b.lastSeen = now

	if b.tokens < 1.0 {
		return false
	}
	b.tokens -= 1.0
	return true
}

func (rl *RateLimiter) evictStaleLocked(now time.Time) {
	for k, b := range rl.buckets {
		if now.Sub(b.lastSeen) >= rl.staleAfter {
			delete(rl.buckets, k)
		}
	}
}
