package auth

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"strings"
	"sync"
	"time"
)

const (
	// SandboxTokenPrefix identifies short-lived read-only sandbox tour tokens.
	SandboxTokenPrefix = "sbx_"
	// DefaultSandboxSessionTTL is the short lifetime of a read-only sandbox visitor token.
	DefaultSandboxSessionTTL = 30 * time.Minute
	maxSandboxSessions       = 4096
)

type sandboxSessionEntry struct {
	user      AuthUser
	expiresAt time.Time
}

// SandboxSessionStore manages short-lived, in-memory, read-only sandbox tour sessions
// with zero database writes and bounded memory usage.
type SandboxSessionStore struct {
	mu      sync.RWMutex
	ttl     time.Duration
	now     func() time.Time
	entries map[string]sandboxSessionEntry
}

// NewSandboxSessionStore constructs a bounded in-memory sandbox session store.
func NewSandboxSessionStore(ttl time.Duration) *SandboxSessionStore {
	if ttl <= 0 {
		ttl = DefaultSandboxSessionTTL
	}
	return &SandboxSessionStore{
		ttl:     ttl,
		now:     func() time.Time { return time.Now().UTC() },
		entries: make(map[string]sandboxSessionEntry),
	}
}

// Issue creates a short-lived read-only sandbox token for teacher, student, or parent.
func (s *SandboxSessionStore) Issue(role string) (*AuthUser, string, time.Duration, error) {
	if s == nil {
		return nil, "", 0, fmt.Errorf("sandbox store unavailable")
	}
	normalizedRole := strings.ToLower(strings.TrimSpace(role))
	if normalizedRole == "" {
		normalizedRole = "teacher"
	}
	sandboxUser, ok := SandboxUsersByRole[normalizedRole]
	if !ok {
		return nil, "", 0, fmt.Errorf("invalid sandbox role: %s", role)
	}
	sandboxUser.SchoolID = SandboxSchoolID
	sandboxUser.IsDemo = true
	sandboxUser.IsSandbox = true

	var raw [24]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return nil, "", 0, err
	}
	token := SandboxTokenPrefix + hex.EncodeToString(raw[:])
	now := s.now()

	s.mu.Lock()
	defer s.mu.Unlock()

	if len(s.entries) >= maxSandboxSessions {
		for k, v := range s.entries {
			if !v.expiresAt.After(now) {
				delete(s.entries, k)
			}
		}
		if len(s.entries) >= maxSandboxSessions {
			// Evict oldest-expiring entry to stay strictly bounded.
			var oldestKey string
			var oldestExp time.Time
			for k, v := range s.entries {
				if oldestKey == "" || v.expiresAt.Before(oldestExp) {
					oldestKey = k
					oldestExp = v.expiresAt
				}
			}
			if oldestKey != "" {
				delete(s.entries, oldestKey)
			}
		}
	}

	s.entries[token] = sandboxSessionEntry{
		user:      sandboxUser,
		expiresAt: now.Add(s.ttl),
	}
	userCopy := sandboxUser
	return &userCopy, token, s.ttl, nil
}

// Resolve validates an in-memory read-only sandbox token.
func (s *SandboxSessionStore) Resolve(token string) *AuthUser {
	if s == nil || !strings.HasPrefix(token, SandboxTokenPrefix) {
		return nil
	}
	now := s.now()
	s.mu.RLock()
	entry, ok := s.entries[token]
	s.mu.RUnlock()
	if !ok {
		return nil
	}
	if !entry.expiresAt.After(now) {
		s.mu.Lock()
		delete(s.entries, token)
		s.mu.Unlock()
		return nil
	}
	userCopy := entry.user
	userCopy.SchoolID = SandboxSchoolID
	userCopy.IsSandbox = true
	userCopy.IsDemo = true
	return &userCopy
}

// Revoke removes a sandbox token immediately.
func (s *SandboxSessionStore) Revoke(token string) {
	if s == nil || !strings.HasPrefix(token, SandboxTokenPrefix) {
		return
	}
	s.mu.Lock()
	delete(s.entries, token)
	s.mu.Unlock()
}
