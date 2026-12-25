package ai

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"strings"
)

const secretCipherPrefix = "v1:"

// SecretCipher 使用 AES-256-GCM 对学校级 AI API Key 进行服务端落库加解密。
// 内部缓存的 cipher.AEAD 实例在 Go 标准库中并发安全，可跨 goroutine 复用。
type SecretCipher struct {
	key  []byte
	aead cipher.AEAD
}

// NewSecretCipher 基于 AI_SETTINGS_ENCRYPTION_KEY 派生 32 字节 AES-256 密钥；
// 若未单独配置加密主密钥，则安全回退派生自 JWT_SECRET，确保开发与平滑迁移不阻塞。
func NewSecretCipher(encryptionKey, jwtSecret string) *SecretCipher {
	primary := strings.TrimSpace(encryptionKey)
	var material string
	if primary != "" {
		material = "trieduos-school-ai-settings-v1:primary:" + primary
	} else {
		fallback := strings.TrimSpace(jwtSecret)
		if fallback == "" {
			fallback = "trieduos-dev-fallback-secret"
		}
		material = "trieduos-school-ai-settings-v1:jwt-fallback:" + fallback
	}
	sum := sha256.Sum256([]byte(material))
	key := make([]byte, 32)
	copy(key, sum[:])
	block, err := aes.NewCipher(key)
	var gcm cipher.AEAD
	if err == nil {
		gcm, _ = cipher.NewGCM(block)
	}
	return &SecretCipher{key: key, aead: gcm}
}

func (c *SecretCipher) getAEAD() (cipher.AEAD, error) {
	if c == nil || len(c.key) != 32 {
		return nil, errors.New("secret cipher is not initialized")
	}
	if c.aead != nil {
		return c.aead, nil
	}
	block, err := aes.NewCipher(c.key)
	if err != nil {
		return nil, fmt.Errorf("create aes cipher: %w", err)
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, fmt.Errorf("create gcm: %w", err)
	}
	return gcm, nil
}

// Encrypt 使用 AES-256-GCM 加密明文密钥，返回带版本前缀的 Base64 密文（包含随机 12 字节 Nonce）。
func (c *SecretCipher) Encrypt(plaintext string) (string, error) {
	gcm, err := c.getAEAD()
	if err != nil {
		return "", err
	}
	trimmed := strings.TrimSpace(plaintext)
	if trimmed == "" {
		return "", nil
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return "", fmt.Errorf("generate nonce: %w", err)
	}
	ciphertext := gcm.Seal(nonce, nonce, []byte(trimmed), nil)
	return secretCipherPrefix + base64.StdEncoding.EncodeToString(ciphertext), nil
}

// Decrypt 解密 AES-256-GCM 密文并返回原始 API Key。
func (c *SecretCipher) Decrypt(encoded string) (string, error) {
	gcm, err := c.getAEAD()
	if err != nil {
		return "", err
	}
	trimmed := strings.TrimSpace(encoded)
	if trimmed == "" {
		return "", nil
	}
	if !strings.HasPrefix(trimmed, secretCipherPrefix) {
		return "", errors.New("invalid encrypted secret format")
	}
	raw, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(trimmed, secretCipherPrefix))
	if err != nil {
		return "", fmt.Errorf("decode encrypted secret: %w", err)
	}
	if len(raw) < gcm.NonceSize()+gcm.Overhead() {
		return "", errors.New("encrypted secret payload too short")
	}
	nonce := raw[:gcm.NonceSize()]
	ciphertext := raw[gcm.NonceSize():]
	plain, err := gcm.Open(nil, nonce, ciphertext, nil)
	if err != nil {
		return "", fmt.Errorf("decrypt secret: %w", err)
	}
	return string(plain), nil
}

// MaskAPIKey 生成脱敏密钥提示（例如 "sk-****7890"），严禁暴露完整明文密钥。
func MaskAPIKey(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	runes := []rune(trimmed)
	n := len(runes)
	if n <= 4 {
		return "****"
	}
	if n <= 8 {
		return "****" + string(runes[n-2:])
	}
	prefixLen := min(3, n-4)
	return string(runes[:prefixLen]) + "****" + string(runes[n-4:])
}
