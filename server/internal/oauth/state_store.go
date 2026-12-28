package oauth

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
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
	ErrStateInvalid         = errors.New("oauth state is missing, invalid, or already consumed")
	ErrStateExpired         = errors.New("oauth state has expired")
	ErrStateMismatch        = errors.New("oauth state provider mismatch")
	ErrStateBindingMismatch = errors.New("oauth state browser binding mismatch")
)

// StateEntry stores one-time CSRF state, browser binding digest, OIDC nonce, PKCE code_verifier, and flow metadata.
type StateEntry struct {
	State            string
	Provider         string
	Nonce            string
	CodeVerifier     string
	BindingTokenHash string
	Mode             string // "login" or "bind"
	BindUserID       string
	ReturnTo         string
	ExpiresAt        time.Time
}

// IssuedState is returned by StateStore.Issue with the public PKCE code_challenge and HttpOnly browser binding token.
type IssuedState struct {
	Entry         StateEntry
	CodeChallenge string
	BindingToken  string
	MaxAgeSeconds int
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

// Issue creates a cryptographically random state, browser binding token, nonce, and PKCE S256 verifier/challenge pair.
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
	bindingToken, err := randomURLToken(32)
	if err != nil {
		return nil, err
	}

	now := s.currentTime()
	ttl := s.ttl
	if ttl <= 0 {
		ttl = defaultStateTTL
	}
	entry := StateEntry{
		State:            state,
		Provider:         strings.ToLower(strings.TrimSpace(provider)),
		Nonce:            nonce,
		CodeVerifier:     verifier,
		BindingTokenHash: HashBindingToken(bindingToken),
		Mode:             normalizeMode(mode),
		BindUserID:       strings.TrimSpace(bindUserID),
		ReturnTo:         SanitizeReturnTo(returnTo),
		ExpiresAt:        now.Add(ttl),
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

	maxAgeSeconds := max(int(ttl.Seconds()), 1)
	return &IssuedState{
		Entry:         entry,
		CodeChallenge: ComputePKCEChallenge(verifier),
		BindingToken:  bindingToken,
		MaxAgeSeconds: maxAgeSeconds,
	}, nil
}

// Consume atomically validates and deletes a one-time state entry, verifying the browser-bound anti-CSRF token in constant time.
func (s *StateStore) Consume(state, expectedProvider, bindingToken string) (*StateEntry, error) {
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
	trimmedBindingToken := strings.TrimSpace(bindingToken)
	if trimmedBindingToken == "" || entry.BindingTokenHash == "" {
		return nil, ErrStateBindingMismatch
	}
	actualHash := HashBindingToken(trimmedBindingToken)
	if subtle.ConstantTimeCompare([]byte(actualHash), []byte(entry.BindingTokenHash)) != 1 {
		return nil, ErrStateBindingMismatch
	}
	return &entry, nil
}

// HashBindingToken computes the lowercase SHA-256 hex digest for a browser-bound anti-CSRF token.
func HashBindingToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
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
