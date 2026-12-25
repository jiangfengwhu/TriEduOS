package observability

import (
	"container/list"
	"sync"
	"time"
)

type tokenBucket struct {
	key        string
	tokens     float64
	lastRefill time.Time
	lastSeen   time.Time
	elem       *list.Element
}

// RateLimiter provides an in-memory keyed token-bucket rate limiter with automatic
// stale entry eviction and a strict LRU hard cap (maxEntries) to prevent unbounded memory growth.
type RateLimiter struct {
	mu           sync.Mutex
	capacity     float64
	refillPerSec float64
	maxEntries   int
	staleAfter   time.Duration
	buckets      map[string]*tokenBucket
	lru          *list.List // front = most recently seen, back = least recently seen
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
		lru:          list.New(),
		now:          func() time.Time { return time.Now().UTC() },
		lastCleanup:  now,
	}
}

// Len returns the current number of active buckets tracked by the limiter.
func (rl *RateLimiter) Len() int {
	if rl == nil {
		return 0
	}
	rl.mu.Lock()
	defer rl.mu.Unlock()
	return len(rl.buckets)
}

// Allow consumes 1 token for key and reports whether the request is permitted.
func (rl *RateLimiter) Allow(key string) bool {
	if rl == nil || key == "" {
		return true
	}
	now := rl.now()

	rl.mu.Lock()
	defer rl.mu.Unlock()

	if rl.lru == nil {
		rl.lru = list.New()
	}
	if rl.maxEntries <= 0 {
		rl.maxEntries = 10000
	}

	if now.Sub(rl.lastCleanup) >= 2*time.Minute || len(rl.buckets) > rl.maxEntries {
		rl.evictStaleLocked(now)
		rl.lastCleanup = now
	}

	b, exists := rl.buckets[key]
	if !exists {
		if len(rl.buckets) >= rl.maxEntries {
			rl.evictStaleLocked(now)
		}
		for len(rl.buckets) >= rl.maxEntries {
			if !rl.evictOldestLocked() {
				return false
			}
		}
		b = &tokenBucket{
			key:        key,
			tokens:     rl.capacity,
			lastRefill: now,
			lastSeen:   now,
		}
		b.elem = rl.lru.PushFront(b)
		rl.buckets[key] = b
	} else {
		if b.elem != nil {
			rl.lru.MoveToFront(b.elem)
		}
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
	for {
		back := rl.lru.Back()
		if back == nil {
			return
		}
		b, ok := back.Value.(*tokenBucket)
		if !ok || b == nil {
			rl.lru.Remove(back)
			continue
		}
		if now.Sub(b.lastSeen) < rl.staleAfter {
			return
		}
		rl.lru.Remove(back)
		delete(rl.buckets, b.key)
	}
}

func (rl *RateLimiter) evictOldestLocked() bool {
	back := rl.lru.Back()
	if back == nil {
		return false
	}
	b, ok := back.Value.(*tokenBucket)
	rl.lru.Remove(back)
	if ok && b != nil {
		delete(rl.buckets, b.key)
	}
	return true
}
