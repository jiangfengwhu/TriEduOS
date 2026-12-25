package auth

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
)

var (
	ErrTokenMalformed = errors.New("malformed token")
	ErrTokenInvalid   = errors.New("invalid token signature or claims")
	ErrTokenExpired   = errors.New("token has expired")
)

// AuthUser mirrors src/shared/types.ts AuthUser for seamless API compatibility.
type AuthUser struct {
	ID              string `json:"id"`
	SchoolID        string `json:"schoolId"`
	Email           string `json:"email"`
	Phone           string `json:"phone,omitempty"`
	AvatarKey       string `json:"avatarKey,omitempty"`
	DisplayName     string `json:"displayName"`
	DisplayNameEn   string `json:"displayNameEn"`
	Role            string `json:"role"`
	PreferredLocale string `json:"preferredLocale"`
	IsDemo          bool   `json:"isDemo,omitempty"`
}

// JWTClaims represents the standard + TriEduOS claims embedded in an HS256 JWT.
type JWTClaims struct {
	Subject         string `json:"sub"`
	SchoolID        string `json:"schoolId,omitempty"`
	Email           string `json:"email,omitempty"`
	DisplayName     string `json:"displayName,omitempty"`
	DisplayNameEn   string `json:"displayNameEn,omitempty"`
	Role            string `json:"role"`
	PreferredLocale string `json:"preferredLocale,omitempty"`
	IssuedAt        int64  `json:"iat"`
	ExpiresAt       int64  `json:"exp"`
	NotBefore       int64  `json:"nbf,omitempty"`
}

type jwtHeader struct {
	Alg string `json:"alg"`
	Typ string `json:"typ"`
}

// SignJWT creates an HS256-signed JWT string for the given claims and secret.
func SignJWT(claims JWTClaims, secret string) (string, error) {
	if strings.TrimSpace(secret) == "" {
		return "", fmt.Errorf("jwt secret must not be empty")
	}
	if strings.TrimSpace(claims.Subject) == "" {
		return "", fmt.Errorf("jwt subject must not be empty")
	}
	now := time.Now().UTC().Unix()
	if claims.IssuedAt == 0 {
		claims.IssuedAt = now
	}
	if claims.ExpiresAt == 0 {
		claims.ExpiresAt = now + int64((7 * 24 * time.Hour).Seconds())
	}

	headerBytes, err := json.Marshal(jwtHeader{Alg: "HS256", Typ: "JWT"})
	if err != nil {
		return "", fmt.Errorf("marshal jwt header: %w", err)
	}
	payloadBytes, err := json.Marshal(claims)
	if err != nil {
		return "", fmt.Errorf("marshal jwt payload: %w", err)
	}

	encodedHeader := base64.RawURLEncoding.EncodeToString(headerBytes)
	encodedPayload := base64.RawURLEncoding.EncodeToString(payloadBytes)
	signingInput := encodedHeader + "." + encodedPayload

	sig := computeHS256(signingInput, secret)
	encodedSig := base64.RawURLEncoding.EncodeToString(sig)

	return signingInput + "." + encodedSig, nil
}

// VerifyJWT validates an HS256 JWT token string and returns its parsed claims.
func VerifyJWT(token string, secret string, now time.Time) (*JWTClaims, error) {
	if strings.TrimSpace(secret) == "" {
		return nil, ErrTokenInvalid
	}

	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return nil, ErrTokenMalformed
	}

	headerBytes, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return nil, ErrTokenMalformed
	}
	var hdr jwtHeader
	if err := json.Unmarshal(headerBytes, &hdr); err != nil {
		return nil, ErrTokenMalformed
	}
	if hdr.Alg != "HS256" {
		return nil, ErrTokenInvalid
	}

	providedSig, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil {
		return nil, ErrTokenMalformed
	}
	expectedSig := computeHS256(parts[0]+"."+parts[1], secret)
	if !hmac.Equal(providedSig, expectedSig) {
		return nil, ErrTokenInvalid
	}

	payloadBytes, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return nil, ErrTokenMalformed
	}
	var claims JWTClaims
	if err := json.Unmarshal(payloadBytes, &claims); err != nil {
		return nil, ErrTokenMalformed
	}

	if strings.TrimSpace(claims.Subject) == "" {
		return nil, ErrTokenInvalid
	}

	nowUnix := now.UTC().Unix()
	if claims.ExpiresAt <= 0 || nowUnix >= claims.ExpiresAt {
		return nil, ErrTokenExpired
	}
	if claims.NotBefore > 0 && nowUnix < claims.NotBefore {
		return nil, ErrTokenInvalid
	}

	return &claims, nil
}

// ToAuthUser converts validated JWTClaims into an AuthUser struct.
func (c *JWTClaims) ToAuthUser() *AuthUser {
	locale := c.PreferredLocale
	if locale == "" {
		locale = "zh-CN"
	}
	return &AuthUser{
		ID:              c.Subject,
		SchoolID:        c.SchoolID,
		Email:           c.Email,
		DisplayName:     c.DisplayName,
		DisplayNameEn:   c.DisplayNameEn,
		Role:            c.Role,
		PreferredLocale: locale,
	}
}

func computeHS256(signingInput, secret string) []byte {
	mac := hmac.New(sha256.New, []byte(secret))
	_, _ = mac.Write([]byte(signingInput))
	return mac.Sum(nil)
}
