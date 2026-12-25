package ai

import (
	"strings"
	"testing"
)

func TestSecretCipher_EncryptDecryptAndRandomNonce(t *testing.T) {
	cipher := NewSecretCipher("custom-master-encryption-key-32bytes!", "fallback-jwt-secret")
	secret := "sk-live-super-secret-api-key-9876543210"

	enc1, err := cipher.Encrypt(secret)
	if err != nil {
		t.Fatalf("Encrypt #1 failed: %v", err)
	}
	enc2, err := cipher.Encrypt(secret)
	if err != nil {
		t.Fatalf("Encrypt #2 failed: %v", err)
	}

	if !strings.HasPrefix(enc1, "v1:") {
		t.Fatalf("expected v1: prefix, got %q", enc1)
	}
	if strings.Contains(enc1, secret) {
		t.Fatalf("ciphertext must never contain plaintext secret")
	}
	if enc1 == enc2 {
		t.Fatalf("expected unique random nonce per encryption, got identical ciphertexts")
	}

	dec1, err := cipher.Decrypt(enc1)
	if err != nil {
		t.Fatalf("Decrypt #1 failed: %v", err)
	}
	dec2, err := cipher.Decrypt(enc2)
	if err != nil {
		t.Fatalf("Decrypt #2 failed: %v", err)
	}
	if dec1 != secret || dec2 != secret {
		t.Fatalf("decrypted values mismatch: got %q and %q", dec1, dec2)
	}
}

func TestSecretCipher_FallbackToJWTSecretAndWrongKeyRejection(t *testing.T) {
	fallbackCipher := NewSecretCipher("", "my-jwt-secret-value")
	otherCipher := NewSecretCipher("", "different-jwt-secret-value")

	secret := "AIzaSy-test-gemini-key-12345"
	enc, err := fallbackCipher.Encrypt(secret)
	if err != nil {
		t.Fatalf("Encrypt with jwt fallback failed: %v", err)
	}

	plain, err := fallbackCipher.Decrypt(enc)
	if err != nil || plain != secret {
		t.Fatalf("Decrypt with same jwt fallback failed: plain=%q err=%v", plain, err)
	}

	if _, err := otherCipher.Decrypt(enc); err == nil {
		t.Fatalf("expected Decrypt with mismatched key to fail")
	}
	if _, err := fallbackCipher.Decrypt("plain-text-not-v1"); err == nil {
		t.Fatalf("expected Decrypt to reject invalid format")
	}
}

func TestMaskAPIKey(t *testing.T) {
	cases := []struct {
		in   string
		want string
	}{
		{"", ""},
		{"   ", ""},
		{"abcd", "****"},
		{"123456", "****56"},
		{"sk-1234567890abcdef", "sk-****cdef"},
	}
	for _, tc := range cases {
		got := MaskAPIKey(tc.in)
		if got != tc.want {
			t.Errorf("MaskAPIKey(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}
