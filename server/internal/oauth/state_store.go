package oauth

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"strings"
	"sync"
	"time"
)

const (
	defaultStateTTL      = 10 * time.Minute
	maxStateStoreEntries = 4096

	ModeLogin = "login"
	ModeBind  = "bind"
)

var (
	ErrStateInvalid  = errors.New("oauth state is missing, invalid, or already consumed")
	ErrStateExpired  = errors.New("oauth state has expired")
	ErrStateMismatch = errors.New("oauth state provider mismatch")
)

// StateEntry stores one-time CSRF state, OIDC nonce, PKCE code_verifier, and flow metadata.
type StateEntry struct {
	State        string
	Provider     string
	Nonce        string
	CodeVerifier string
	Mode         string // "login" or "bind"
	BindUserID   string
	ReturnTo     string
	ExpiresAt    time.Time
}

// IssuedState is returned by StateStore.Issue with the public PKCE code_challenge.
type IssuedState struct {
	Entry         StateEntry
	CodeChallenge string
}

// StateStore manages bounded, one-time-use OAuth/OIDC authorization states.
type StateStore struct {
	mu      sync.Mutex
	ttl     time.Duration
	now     func() time.Time
	entries map[string]StateEntry
}

// NewStateStore creates an in-memory one-time state store with TTL protection.
func NewStateStore(ttl time.Duration) *StateStore {
	if ttl <= 0 {
		ttl = defaultStateTTL
	}
	return &StateStore{
		ttl:     ttl,
		now:     func() time.Time { return time.Now().UTC() },
		entries: make(map[string]StateEntry),
	}
}

// Issue creates a cryptographically random state, nonce, and PKCE S256 verifier/challenge pair.
func (s *StateStore) Issue(provider, mode, bindUserID, returnTo string) (*IssuedState, error) {
	state, err := randomURLToken(32)
	if err != nil {
		return nil, err
	}
	nonce, err := randomURLToken(24)
	if err != nil {
		return nil, err
	}
	verifier, err := randomURLToken(32)
	if err != nil {
		return nil, err
	}

	now := s.currentTime()
	entry := StateEntry{
		State:        state,
		Provider:     strings.ToLower(strings.TrimSpace(provider)),
		Nonce:        nonce,
		CodeVerifier: verifier,
		Mode:         normalizeMode(mode),
		BindUserID:   strings.TrimSpace(bindUserID),
		ReturnTo:     SanitizeReturnTo(returnTo),
		ExpiresAt:    now.Add(s.ttl),
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	if s.entries == nil {
		s.entries = make(map[string]StateEntry)
	}
	if len(s.entries) >= maxStateStoreEntries {
		for k, v := range s.entries {
			if !now.Before(v.ExpiresAt) {
				delete(s.entries, k)
			}
		}
		if len(s.entries) >= maxStateStoreEntries {
			// Evict oldest arbitrary entry to remain bounded
			for k := range s.entries {
				delete(s.entries, k)
				break
			}
		}
	}
	s.entries[state] = entry

	return &IssuedState{
		Entry:         entry,
		CodeChallenge: ComputePKCEChallenge(verifier),
	}, nil
}

// Consume atomically validates and deletes a one-time state entry, preventing CSRF and replay attacks.
func (s *StateStore) Consume(state, expectedProvider string) (*StateEntry, error) {
	trimmedState := strings.TrimSpace(state)
	if trimmedState == "" {
		return nil, ErrStateInvalid
	}

	s.mu.Lock()
	entry, ok := s.entries[trimmedState]
	if ok {
		delete(s.entries, trimmedState)
	}
	s.mu.Unlock()

	if !ok {
		return nil, ErrStateInvalid
	}
	if !s.currentTime().Before(entry.ExpiresAt) {
		return nil, ErrStateExpired
	}
	if strings.ToLower(strings.TrimSpace(expectedProvider)) != entry.Provider {
		return nil, ErrStateMismatch
	}
	return &entry, nil
}

// ComputePKCEChallenge computes the RFC 7636 S256 code_challenge for a code_verifier.
func ComputePKCEChallenge(verifier string) string {
	sum := sha256.Sum256([]byte(verifier))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

// SanitizeReturnTo ensures post-OAuth redirects stay strictly on relative same-origin paths.
func SanitizeReturnTo(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || !strings.HasPrefix(trimmed, "/") || strings.HasPrefix(trimmed, "//") || strings.ContainsAny(trimmed, "\r\n\\") {
		return "/"
	}
	return trimmed
}

func (s *StateStore) currentTime() time.Time {
	if s != nil && s.now != nil {
		return s.now().UTC()
	}
	return time.Now().UTC()
}

func normalizeMode(mode string) string {
	if strings.EqualFold(strings.TrimSpace(mode), ModeBind) {
		return ModeBind
	}
	return ModeLogin
}

func randomURLToken(numBytes int) (string, error) {
	buf := make([]byte, numBytes)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(buf), nil
}
