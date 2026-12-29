package auth

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"net/url"
	"strings"

	"golang.org/x/crypto/pbkdf2"
)

const (
	PBKDF2Iterations     = 100_000
	PBKDF2KeyLenBytes    = 32 // 256 bits, matches src/worker/auth/crypto.ts
	PBKDF2SaltLenBytes   = 16
	SessionMaxAgeSeconds = 60 * 60 * 24 * 7 // 7 days
	shareCodeAlphabet    = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
	DefaultSchoolID      = "sch_triedu_01"
	SandboxSchoolID      = "sch_sandbox_tour"
)

// DemoUserIDs matches DEMO_USER_IDS in src/worker/auth/service.ts.
var DemoUserIDs = map[string]struct{}{
	"usr_teacher_01": {},
	"usr_teacher_02": {},
	"usr_student_01": {},
	"usr_student_02": {},
	"usr_parent_01":  {},
	"usr_admin_01":   {},
}

// IsDemoUserID reports whether the given user ID belongs to a built-in demo account.
func IsDemoUserID(userID string) bool {
	_, ok := DemoUserIDs[userID]
	return ok
}

// DemoUsersByRole mirrors DEMO_USERS_BY_ROLE in src/worker/auth/service.ts.
var DemoUsersByRole = map[string]AuthUser{
	"teacher": {
		ID:              "usr_teacher_01",
		SchoolID:        DefaultSchoolID,
		Email:           "lin.mei@trieduos.edu",
		DisplayName:     "林梅老师",
		DisplayNameEn:   "Ms. Mei Lin",
		Role:            "teacher",
		PreferredLocale: "zh-CN",
		IsDemo:          true,
	},
	"student": {
		ID:              "usr_student_01",
		SchoolID:        DefaultSchoolID,
		Email:           "zhang.yuhan@trieduos.edu",
		DisplayName:     "张宇涵",
		DisplayNameEn:   "Yuhan Zhang",
		Role:            "student",
		PreferredLocale: "zh-CN",
		IsDemo:          true,
	},
	"parent": {
		ID:              "usr_parent_01",
		SchoolID:        DefaultSchoolID,
		Email:           "zhang.wei@parent.trieduos.edu",
		DisplayName:     "张伟（家长）",
		DisplayNameEn:   "Wei Zhang (Parent)",
		Role:            "parent",
		PreferredLocale: "zh-CN",
		IsDemo:          true,
	},
}

// SandboxUsersByRole defines dedicated read-only sandbox visitor identities strictly
// isolated from the default production school tenant (DefaultSchoolID).
var SandboxUsersByRole = map[string]AuthUser{
	"teacher": {
		ID:              "usr_sandbox_teacher_01",
		SchoolID:        SandboxSchoolID,
		Email:           "sandbox.teacher@sandbox.trieduos.local",
		DisplayName:     "林梅老师（沙盒体验）",
		DisplayNameEn:   "Ms. Mei Lin (Sandbox)",
		Role:            "teacher",
		PreferredLocale: "zh-CN",
		IsDemo:          true,
		IsSandbox:       true,
	},
	"student": {
		ID:              "usr_sandbox_student_01",
		SchoolID:        SandboxSchoolID,
		Email:           "sandbox.student@sandbox.trieduos.local",
		DisplayName:     "张宇涵（沙盒体验）",
		DisplayNameEn:   "Yuhan Zhang (Sandbox)",
		Role:            "student",
		PreferredLocale: "zh-CN",
		IsDemo:          true,
		IsSandbox:       true,
	},
	"parent": {
		ID:              "usr_sandbox_parent_01",
		SchoolID:        SandboxSchoolID,
		Email:           "sandbox.parent@sandbox.trieduos.local",
		DisplayName:     "张伟家长（沙盒体验）",
		DisplayNameEn:   "Wei Zhang (Sandbox Parent)",
		Role:            "parent",
		PreferredLocale: "zh-CN",
		IsDemo:          true,
		IsSandbox:       true,
	},
}

// PasswordHashResult holds PBKDF2-HMAC-SHA256 password hash parameters compatible with WebCrypto.
type PasswordHashResult struct {
	Hash       string
	Salt       string
	Iterations int
}

// HashPassword derives a 256-bit PBKDF2-HMAC-SHA256 hash using a random 16-byte salt.
func HashPassword(password string) (PasswordHashResult, error) {
	saltBytes := make([]byte, PBKDF2SaltLenBytes)
	if _, err := rand.Read(saltBytes); err != nil {
		return PasswordHashResult{}, fmt.Errorf("generate password salt: %w", err)
	}
	derived := pbkdf2.Key([]byte(password), saltBytes, PBKDF2Iterations, PBKDF2KeyLenBytes, sha256.New)
	return PasswordHashResult{
		Hash:       hex.EncodeToString(derived),
		Salt:       hex.EncodeToString(saltBytes),
		Iterations: PBKDF2Iterations,
	}, nil
}

// VerifyPassword verifies a plaintext password against a stored PBKDF2-HMAC-SHA256 hash in constant time.
func VerifyPassword(password, expectedHashHex, saltHex string, iterations int) bool {
	if iterations <= 0 {
		iterations = PBKDF2Iterations
	}
	saltBytes, err := hex.DecodeString(strings.TrimSpace(saltHex))
	if err != nil || len(saltBytes) == 0 {
		return false
	}
	expectedBytes, err := hex.DecodeString(strings.TrimSpace(expectedHashHex))
	if err != nil || len(expectedBytes) == 0 {
		return false
	}
	actualBytes := pbkdf2.Key([]byte(password), saltBytes, iterations, len(expectedBytes), sha256.New)
	return subtle.ConstantTimeCompare(actualBytes, expectedBytes) == 1
}

// GenerateSessionToken generates a cryptographically random 32-byte URL-safe session token.
func GenerateSessionToken() (string, error) {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return "", fmt.Errorf("generate session token: %w", err)
	}
	return base64.RawURLEncoding.EncodeToString(b), nil
}

// GenerateShareCode generates an uppercase human-friendly invite or link code (e.g. CLS-A2B3C4).
func GenerateShareCode(prefix string, length int) (string, error) {
	if length <= 0 {
		length = 6
	}
	b := make([]byte, length)
	if _, err := rand.Read(b); err != nil {
		return "", fmt.Errorf("generate share code: %w", err)
	}
	var sb strings.Builder
	sb.WriteString(prefix)
	sb.WriteByte('-')
	for _, v := range b {
		sb.WriteByte(shareCodeAlphabet[int(v)%len(shareCodeAlphabet)])
	}
	return sb.String(), nil
}

const (
	studentClaimCodeLength       = 8
	studentClaimCodeHashDomain   = "trieduos-student-claim-code-v1:"
	studentClaimCipherPrefix     = "v1:"
	studentClaimCipherKeyDomain  = "trieduos-student-claim-code-cipher-v1:"
	studentClaimCipherDevDefault = "trieduos-dev-claim-code-fallback-secret"
)

// GenerateStudentClaimCode generates a high-entropy 8-character one-time claim code
// using crypto/rand without ambiguous characters (0/O/1/I/L), formatted as XXXX-XXXX.
func GenerateStudentClaimCode() (string, error) {
	alphabetLen := big.NewInt(int64(len(shareCodeAlphabet)))
	var sb strings.Builder
	sb.Grow(studentClaimCodeLength + 1)
	for i := range studentClaimCodeLength {
		if i == 4 {
			sb.WriteByte('-')
		}
		n, err := rand.Int(rand.Reader, alphabetLen)
		if err != nil {
			return "", fmt.Errorf("generate student claim code: %w", err)
		}
		sb.WriteByte(shareCodeAlphabet[n.Int64()])
	}
	return sb.String(), nil
}

// NormalizeStudentClaimCode strips whitespace and hyphens and uppercases a student claim code
// so human-formatted inputs like "k7m9-p3r8" or "K7M9 P3R8" normalize identically.
func NormalizeStudentClaimCode(raw string) string {
	upper := strings.ToUpper(strings.TrimSpace(raw))
	if upper == "" {
		return ""
	}
	var sb strings.Builder
	sb.Grow(len(upper))
	for i := 0; i < len(upper); i++ {
		ch := upper[i]
		if ch == '-' || ch == '_' || ch == ' ' || ch == '\t' || ch == '\r' || ch == '\n' {
			continue
		}
		sb.WriteByte(ch)
	}
	return sb.String()
}

// HashStudentClaimCode computes the irreversible SHA-256 hex digest of a normalized student claim code.
func HashStudentClaimCode(rawCode string) string {
	normalized := NormalizeStudentClaimCode(rawCode)
	if normalized == "" {
		return ""
	}
	sum := sha256.Sum256([]byte(studentClaimCodeHashDomain + normalized))
	return hex.EncodeToString(sum[:])
}

// VerifyStudentClaimCodeHash compares a candidate claim code against a stored SHA-256 hex digest in constant time.
func VerifyStudentClaimCodeHash(rawCode, expectedHashHex string) bool {
	actualHex := HashStudentClaimCode(rawCode)
	if actualHex == "" {
		return false
	}
	actualBytes, err := hex.DecodeString(actualHex)
	if err != nil || len(actualBytes) == 0 {
		return false
	}
	expectedBytes, err := hex.DecodeString(strings.TrimSpace(expectedHashHex))
	if err != nil || len(expectedBytes) == 0 || len(actualBytes) != len(expectedBytes) {
		return false
	}
	return subtle.ConstantTimeCompare(actualBytes, expectedBytes) == 1
}

// ClaimCodeCipher encrypts/decrypts printable student claim codes with AES-256-GCM using a server-managed key.
// Ciphertext is cleared from the database immediately once the claim code is consumed, revoked, or locked.
type ClaimCodeCipher struct {
	aead cipher.AEAD
}

// NewClaimCodeCipher derives a 32-byte AES-256 key from secretMaterial (typically JWT_SECRET).
func NewClaimCodeCipher(secretMaterial string) *ClaimCodeCipher {
	mat := strings.TrimSpace(secretMaterial)
	if mat == "" {
		mat = studentClaimCipherDevDefault
	}
	sum := sha256.Sum256([]byte(studentClaimCipherKeyDomain + mat))
	block, err := aes.NewCipher(sum[:])
	if err != nil {
		return &ClaimCodeCipher{}
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return &ClaimCodeCipher{}
	}
	return &ClaimCodeCipher{aead: gcm}
}

func (c *ClaimCodeCipher) Encrypt(plaintext string) (string, error) {
	if c == nil || c.aead == nil {
		return "", errors.New("claim code cipher is not initialized")
	}
	trimmed := strings.TrimSpace(plaintext)
	if trimmed == "" {
		return "", nil
	}
	nonce := make([]byte, c.aead.NonceSize())
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return "", fmt.Errorf("generate claim code nonce: %w", err)
	}
	sealed := c.aead.Seal(nonce, nonce, []byte(trimmed), nil)
	return studentClaimCipherPrefix + base64.StdEncoding.EncodeToString(sealed), nil
}

func (c *ClaimCodeCipher) Decrypt(encoded string) (string, error) {
	if c == nil || c.aead == nil {
		return "", errors.New("claim code cipher is not initialized")
	}
	trimmed := strings.TrimSpace(encoded)
	if trimmed == "" {
		return "", nil
	}
	if !strings.HasPrefix(trimmed, studentClaimCipherPrefix) {
		return "", errors.New("invalid claim code ciphertext format")
	}
	raw, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(trimmed, studentClaimCipherPrefix))
	if err != nil {
		return "", fmt.Errorf("decode claim code ciphertext: %w", err)
	}
	if len(raw) < c.aead.NonceSize()+c.aead.Overhead() {
		return "", errors.New("claim code ciphertext too short")
	}
	nonce := raw[:c.aead.NonceSize()]
	ciphertext := raw[c.aead.NonceSize():]
	plain, err := c.aead.Open(nil, nonce, ciphertext, nil)
	if err != nil {
		return "", fmt.Errorf("decrypt claim code: %w", err)
	}
	return string(plain), nil
}

// NewID generates a random prefixed identifier (e.g., "cls_a1b2c3d4").
func NewID(prefix string, hexLen int) string {
	if hexLen <= 0 {
		hexLen = 10
	}
	byteLen := (hexLen + 1) / 2
	b := make([]byte, byteLen)
	_, _ = rand.Read(b)
	encoded := hex.EncodeToString(b)
	if len(encoded) > hexLen {
		encoded = encoded[:hexLen]
	}
	return prefix + "_" + encoded
}

// BuildSessionCookie constructs the Set-Cookie header value matching src/worker/auth/middleware.ts.
func BuildSessionCookie(cookieName, token string, r *http.Request) string {
	return BuildSessionCookieWithMaxAge(cookieName, token, SessionMaxAgeSeconds, r)
}

// BuildSessionCookieWithMaxAge constructs the Set-Cookie header value with an explicit Max-Age in seconds.
func BuildSessionCookieWithMaxAge(cookieName, token string, maxAgeSeconds int, r *http.Request) string {
	if strings.TrimSpace(cookieName) == "" {
		cookieName = DefaultSessionCookieName
	}
	if maxAgeSeconds <= 0 {
		maxAgeSeconds = SessionMaxAgeSeconds
	}
	if maxAgeSeconds > SessionMaxAgeSeconds {
		maxAgeSeconds = SessionMaxAgeSeconds
	}
	parts := []string{
		fmt.Sprintf("%s=%s", cookieName, url.QueryEscape(token)),
		"Path=/",
		"HttpOnly",
		"SameSite=Lax",
		fmt.Sprintf("Max-Age=%d", maxAgeSeconds),
	}
	if isHTTPSRequest(r) {
		parts = append(parts, "Secure")
	}
	return strings.Join(parts, "; ")
}

// BuildClearSessionCookie constructs the Set-Cookie header value that expires the session cookie.
func BuildClearSessionCookie(cookieName string, r *http.Request) string {
	if strings.TrimSpace(cookieName) == "" {
		cookieName = DefaultSessionCookieName
	}
	parts := []string{
		fmt.Sprintf("%s=", cookieName),
		"Path=/",
		"HttpOnly",
		"SameSite=Lax",
		"Max-Age=0",
	}
	if isHTTPSRequest(r) {
		parts = append(parts, "Secure")
	}
	return strings.Join(parts, "; ")
}

const (
	DefaultOAuthStateCookieName = "trieduos_oauth_state"
	OAuthCallbackCookiePath     = "/api/auth/oauth"
)

// BuildOAuthStateCookie constructs a short-lived HttpOnly SameSite=Lax cookie scoped to the OAuth callback path.
func BuildOAuthStateCookie(token string, maxAgeSeconds int, r *http.Request) string {
	if maxAgeSeconds <= 0 {
		maxAgeSeconds = 600
	}
	parts := []string{
		fmt.Sprintf("%s=%s", DefaultOAuthStateCookieName, url.QueryEscape(token)),
		"Path=" + OAuthCallbackCookiePath,
		"HttpOnly",
		"SameSite=Lax",
		fmt.Sprintf("Max-Age=%d", maxAgeSeconds),
	}
	if isHTTPSRequest(r) {
		parts = append(parts, "Secure")
	}
	return strings.Join(parts, "; ")
}

// BuildClearOAuthStateCookie constructs the Set-Cookie header value that immediately clears the OAuth state cookie.
func BuildClearOAuthStateCookie(r *http.Request) string {
	parts := []string{
		fmt.Sprintf("%s=", DefaultOAuthStateCookieName),
		"Path=" + OAuthCallbackCookiePath,
		"HttpOnly",
		"SameSite=Lax",
		"Max-Age=0",
	}
	if isHTTPSRequest(r) {
		parts = append(parts, "Secure")
	}
	return strings.Join(parts, "; ")
}

// ReadOAuthStateCookie extracts the browser-bound OAuth anti-CSRF cookie value from an HTTP request.
func ReadOAuthStateCookie(r *http.Request) string {
	if r == nil {
		return ""
	}
	cookie, err := r.Cookie(DefaultOAuthStateCookieName)
	if err != nil {
		return ""
	}
	raw := strings.TrimSpace(cookie.Value)
	if raw == "" {
		return ""
	}
	if decoded, decErr := url.QueryUnescape(raw); decErr == nil {
		return strings.TrimSpace(decoded)
	}
	return raw
}

func isHTTPSRequest(r *http.Request) bool {
	if r == nil {
		return false
	}
	if strings.EqualFold(strings.TrimSpace(r.Header.Get("X-Forwarded-Proto")), "https") {
		return true
	}
	if r.TLS != nil {
		return true
	}
	if r.URL != nil && strings.EqualFold(r.URL.Scheme, "https") {
		return true
	}
	return false
}
