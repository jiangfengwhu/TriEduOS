package auth

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestVaultEncodeDecodeAndUpsert(t *testing.T) {
	var entries []VaultEntry
	entries = UpsertVaultEntry(entries, "usr_1", "tok_1")
	entries = UpsertVaultEntry(entries, "usr_2", "tok_2")
	entries = UpsertVaultEntry(entries, "usr_1", "tok_1_refreshed")

	if len(entries) != 2 {
		t.Fatalf("expected 2 entries after dedup upsert, got %d", len(entries))
	}
	if entries[0].UserID != "usr_1" || entries[0].Token != "tok_1_refreshed" {
		t.Fatalf("expected refreshed usr_1 at front, got %+v", entries[0])
	}
	if entries[1].UserID != "usr_2" || entries[1].Token != "tok_2" {
		t.Fatalf("expected usr_2 second, got %+v", entries[1])
	}

	encoded := EncodeAccountVault(entries)
	decoded := DecodeAccountVault(encoded)
	if len(decoded) != 2 {
		t.Fatalf("expected 2 decoded entries, got %d", len(decoded))
	}
	if decoded[0] != entries[0] || decoded[1] != entries[1] {
		t.Fatalf("decoded mismatch: got %+v want %+v", decoded, entries)
	}
}

func TestVaultMaxAccountsEviction(t *testing.T) {
	var entries []VaultEntry
	for i := 1; i <= MaxVaultAccounts+3; i++ {
		entries = UpsertVaultEntry(entries, fmt.Sprintf("usr_%d", i), fmt.Sprintf("tok_%d", i))
	}
	if len(entries) != MaxVaultAccounts {
		t.Fatalf("expected vault capped at %d, got %d", MaxVaultAccounts, len(entries))
	}
	if entries[0].UserID != fmt.Sprintf("usr_%d", MaxVaultAccounts+3) {
		t.Fatalf("expected newest user at front, got %s", entries[0].UserID)
	}
	if _, found := FindVaultEntry(entries, "usr_1"); found {
		t.Fatalf("expected oldest user usr_1 to be evicted")
	}
}

func TestVaultRemoveAndCookieAttributes(t *testing.T) {
	entries := []VaultEntry{
		{UserID: "usr_a", Token: "tok_a"},
		{UserID: "usr_b", Token: "tok_b"},
	}

	remaining, removed := RemoveVaultEntry(entries, "usr_a")
	if removed == nil || removed.Token != "tok_a" {
		t.Fatalf("expected removed entry usr_a, got %+v", removed)
	}
	if len(remaining) != 1 || remaining[0].UserID != "usr_b" {
		t.Fatalf("unexpected remaining entries: %+v", remaining)
	}

	req := httptest.NewRequest(http.MethodPost, "https://eduos.example.com/api/auth/login", nil)
	cookieHeader := BuildAccountVaultCookie(remaining, req)
	for _, expected := range []string{"trieduos_account_vault=", "HttpOnly", "SameSite=Lax", "Path=/", "Secure"} {
		if !strings.Contains(cookieHeader, expected) {
			t.Errorf("expected cookie header %q to contain %q", cookieHeader, expected)
		}
	}

	clearHeader := BuildAccountVaultCookie(nil, req)
	if !strings.Contains(clearHeader, "Max-Age=0") {
		t.Errorf("expected empty vault to emit Max-Age=0 clearing cookie, got %q", clearHeader)
	}
}

func TestReadAccountVaultMalformed(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/api/auth/accounts", nil)
	req.AddCookie(&http.Cookie{Name: DefaultAccountVaultCookieName, Value: "%%%not-valid-base64%%%"})
	if entries := ReadAccountVault(req); len(entries) != 0 {
		t.Fatalf("expected nil/empty slice for malformed vault cookie, got %+v", entries)
	}
}
