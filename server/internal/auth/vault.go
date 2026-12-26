package auth

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
)

const (
	// DefaultAccountVaultCookieName is the HttpOnly cookie holding opaque session tokens
	// for saved accounts in the same browser. Tokens are never exposed to client-side JS.
	DefaultAccountVaultCookieName = "trieduos_account_vault"
	// MaxVaultAccounts caps the number of saved accounts in a single browser vault cookie
	// to keep the cookie well under the 4KB browser limit.
	MaxVaultAccounts = 8
)

// VaultEntry represents a single saved account session reference inside the HttpOnly vault cookie.
type VaultEntry struct {
	UserID string `json:"u"`
	Token  string `json:"t"`
}

// ReadAccountVault parses saved account session references from the HttpOnly vault cookie.
// Malformed, truncated, or duplicate entries are safely ignored.
func ReadAccountVault(r *http.Request) []VaultEntry {
	if r == nil {
		return nil
	}
	cookie, err := r.Cookie(DefaultAccountVaultCookieName)
	if err != nil {
		return nil
	}
	return DecodeAccountVault(cookie.Value)
}

// DecodeAccountVault decodes a base64url-encoded JSON array of VaultEntry items.
func DecodeAccountVault(raw string) []VaultEntry {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil
	}
	decoded, err := base64.RawURLEncoding.DecodeString(trimmed)
	if err != nil {
		return nil
	}
	var parsed []VaultEntry
	if err := json.Unmarshal(decoded, &parsed); err != nil {
		return nil
	}
	seen := make(map[string]struct{}, len(parsed))
	clean := make([]VaultEntry, 0, len(parsed))
	for _, entry := range parsed {
		uid := strings.TrimSpace(entry.UserID)
		tok := strings.TrimSpace(entry.Token)
		if uid == "" || tok == "" {
			continue
		}
		if _, dup := seen[uid]; dup {
			continue
		}
		seen[uid] = struct{}{}
		clean = append(clean, VaultEntry{UserID: uid, Token: tok})
		if len(clean) >= MaxVaultAccounts {
			break
		}
	}
	return clean
}

// EncodeAccountVault serializes VaultEntry items into a compact base64url string.
func EncodeAccountVault(entries []VaultEntry) string {
	if len(entries) == 0 {
		return ""
	}
	normalized := make([]VaultEntry, 0, len(entries))
	seen := make(map[string]struct{}, len(entries))
	for _, entry := range entries {
		uid := strings.TrimSpace(entry.UserID)
		tok := strings.TrimSpace(entry.Token)
		if uid == "" || tok == "" {
			continue
		}
		if _, dup := seen[uid]; dup {
			continue
		}
		seen[uid] = struct{}{}
		normalized = append(normalized, VaultEntry{UserID: uid, Token: tok})
		if len(normalized) >= MaxVaultAccounts {
			break
		}
	}
	if len(normalized) == 0 {
		return ""
	}
	raw, err := json.Marshal(normalized)
	if err != nil {
		return ""
	}
	return base64.RawURLEncoding.EncodeToString(raw)
}

// UpsertVaultEntry inserts or updates an account's session token in the vault,
// placing the most recently authenticated account at the front and capping at MaxVaultAccounts.
func UpsertVaultEntry(entries []VaultEntry, userID, token string) []VaultEntry {
	uid := strings.TrimSpace(userID)
	tok := strings.TrimSpace(token)
	if uid == "" || tok == "" {
		return entries
	}
	next := make([]VaultEntry, 0, len(entries)+1)
	next = append(next, VaultEntry{UserID: uid, Token: tok})
	for _, entry := range entries {
		eUID := strings.TrimSpace(entry.UserID)
		eTok := strings.TrimSpace(entry.Token)
		if eUID == "" || eTok == "" || eUID == uid {
			continue
		}
		next = append(next, VaultEntry{UserID: eUID, Token: eTok})
		if len(next) >= MaxVaultAccounts {
			break
		}
	}
	return next
}

// RemoveVaultEntry removes the entry matching userID from the vault and returns the removed entry if found.
func RemoveVaultEntry(entries []VaultEntry, userID string) ([]VaultEntry, *VaultEntry) {
	uid := strings.TrimSpace(userID)
	if uid == "" || len(entries) == 0 {
		return entries, nil
	}
	next := make([]VaultEntry, 0, len(entries))
	var removed *VaultEntry
	for _, entry := range entries {
		if strings.TrimSpace(entry.UserID) == uid {
			cp := entry
			removed = &cp
			continue
		}
		next = append(next, entry)
	}
	return next, removed
}

// FindVaultEntry returns the VaultEntry for userID, if present.
func FindVaultEntry(entries []VaultEntry, userID string) (*VaultEntry, bool) {
	uid := strings.TrimSpace(userID)
	if uid == "" {
		return nil, false
	}
	for _, entry := range entries {
		if strings.TrimSpace(entry.UserID) == uid {
			cp := entry
			return &cp, true
		}
	}
	return nil, false
}

// BuildAccountVaultCookie constructs the HttpOnly Set-Cookie header for the multi-account vault.
// If entries is empty, returns a clearing cookie (Max-Age=0).
func BuildAccountVaultCookie(entries []VaultEntry, r *http.Request) string {
	encoded := EncodeAccountVault(entries)
	if encoded == "" {
		return BuildClearAccountVaultCookie(r)
	}
	parts := []string{
		fmt.Sprintf("%s=%s", DefaultAccountVaultCookieName, encoded),
		"Path=/",
		"HttpOnly",
		"SameSite=Lax",
		fmt.Sprintf("Max-Age=%d", SessionMaxAgeSeconds),
	}
	if isHTTPSRequest(r) {
		parts = append(parts, "Secure")
	}
	return strings.Join(parts, "; ")
}

// BuildClearAccountVaultCookie constructs the Set-Cookie header that expires the vault cookie.
func BuildClearAccountVaultCookie(r *http.Request) string {
	parts := []string{
		fmt.Sprintf("%s=", DefaultAccountVaultCookieName),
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
