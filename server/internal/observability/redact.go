package observability

import (
	"net/url"
	"regexp"
	"strings"
	"unicode/utf8"
)

const (
	RedactedPlaceholder = "[REDACTED]"
	DefaultMaxMsgBytes  = 2048
	DefaultMaxStackByte = 8192
	DefaultMaxMetaBytes = 4096
)

var (
	reBearerToken = regexp.MustCompile(`(?i)\bBearer\s+[A-Za-z0-9\-._~+/]+=*`)
	reJWT         = regexp.MustCompile(`\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\b`)
	reAPIKeyValue = regexp.MustCompile(`\b(?:sk-[A-Za-z0-9_-]{12,}|re_[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z\-_]{20,})\b`)
	reKVSecret    = regexp.MustCompile(`(?i)\b(api_?key|access_?token|refresh_?token|reset_?token|jwt|token|password|passwd|pwd|secret|authorization|cookie|set-cookie)\s*([:=])\s*([^\s&,;"'\]\)]+)`)
	reEmail       = regexp.MustCompile(`[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}`)
	reCNPhone     = regexp.MustCompile(`(^|[^0-9])(1[3-9]\d{9})($|[^0-9])`)
	reCNIDCard    = regexp.MustCompile(`(^|[^0-9])([1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[0-9Xx])($|[^0-9])`)
)

var sensitiveKeyTokens = []string{
	"password",
	"passwd",
	"pwd",
	"jwt",
	"token",
	"secret",
	"authorization",
	"cookie",
	"apikey",
	"api_key",
	"api-key",
	"email",
	"phone",
	"mobile",
	"idcard",
	"id_card",
	"id-card",
	"credential",
	"private_key",
	"privatekey",
}

// IsSensitiveKey reports whether a field/header/query key name is considered sensitive.
func IsSensitiveKey(key string) bool {
	lower := strings.ToLower(strings.TrimSpace(key))
	if lower == "" {
		return false
	}
	for _, tok := range sensitiveKeyTokens {
		if strings.Contains(lower, tok) {
			return true
		}
	}
	return false
}

// TruncateUTF8 truncates s to at most maxBytes without splitting a UTF-8 rune.
func TruncateUTF8(s string, maxBytes int) string {
	if maxBytes <= 0 || len(s) <= maxBytes {
		return s
	}
	suffix := "...[truncated]"
	if maxBytes <= len(suffix) {
		return s[:maxBytes]
	}
	limit := maxBytes - len(suffix)
	for limit > 0 && !utf8.RuneStart(s[limit]) {
		limit--
	}
	return s[:limit] + suffix
}

// RedactString masks credentials, tokens, emails, Chinese mobile numbers, and ID card numbers,
// then truncates the result to maxBytes (when maxBytes > 0).
func RedactString(s string, maxBytes int) string {
	if s == "" {
		return ""
	}
	out := reBearerToken.ReplaceAllString(s, "Bearer "+RedactedPlaceholder)
	out = reJWT.ReplaceAllString(out, "[REDACTED_JWT]")
	out = reAPIKeyValue.ReplaceAllString(out, "[REDACTED_KEY]")
	out = reKVSecret.ReplaceAllString(out, "${1}${2}"+RedactedPlaceholder)
	out = reEmail.ReplaceAllString(out, "[REDACTED_EMAIL]")
	out = reCNPhone.ReplaceAllString(out, "${1}[REDACTED_PHONE]${3}")
	out = reCNIDCard.ReplaceAllString(out, "${1}[REDACTED_IDCARD]${3}")
	if maxBytes > 0 {
		out = TruncateUTF8(out, maxBytes)
	}
	return out
}

// RedactStack masks sensitive content in a stack trace and truncates it safely.
func RedactStack(stack []byte, maxBytes int) string {
	if len(stack) == 0 {
		return ""
	}
	if maxBytes <= 0 {
		maxBytes = DefaultMaxStackByte
	}
	return RedactString(string(stack), maxBytes)
}

// RedactURL redacts sensitive query parameters and PII from a URL or path.
func RedactURL(raw string, maxBytes int) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	if u, err := url.Parse(trimmed); err == nil {
		if u.User != nil {
			u.User = url.User(RedactedPlaceholder)
		}
		if u.RawQuery != "" {
			q := u.Query()
			for k, vals := range q {
				if IsSensitiveKey(k) {
					q.Set(k, RedactedPlaceholder)
					continue
				}
				for i, v := range vals {
					vals[i] = RedactString(v, 256)
				}
				q[k] = vals
			}
			u.RawQuery = q.Encode()
		}
		trimmed = u.String()
	}
	return RedactString(trimmed, maxBytes)
}

// RedactMap recursively masks sensitive keys and redacts string values in a map.
func RedactMap(input map[string]any, maxDepth int) map[string]any {
	if len(input) == 0 {
		return nil
	}
	if maxDepth <= 0 {
		maxDepth = 4
	}
	return redactMapDepth(input, maxDepth)
}

func redactMapDepth(input map[string]any, remainingDepth int) map[string]any {
	if len(input) == 0 {
		return nil
	}
	out := make(map[string]any, len(input))
	count := 0
	for k, v := range input {
		count++
		if count > 40 {
			out["_truncated"] = true
			break
		}
		if IsSensitiveKey(k) {
			out[k] = RedactedPlaceholder
			continue
		}
		out[k] = redactValueDepth(v, remainingDepth-1)
	}
	return out
}

func redactValueDepth(v any, remainingDepth int) any {
	switch val := v.(type) {
	case nil:
		return nil
	case string:
		return RedactString(val, 512)
	case error:
		if val == nil {
			return nil
		}
		return RedactString(val.Error(), 512)
	case map[string]any:
		if remainingDepth <= 0 {
			return "[TRUNCATED_OBJECT]"
		}
		return redactMapDepth(val, remainingDepth)
	case []any:
		if remainingDepth <= 0 {
			return "[TRUNCATED_ARRAY]"
		}
		limit := len(val)
		if limit > 20 {
			limit = 20
		}
		res := make([]any, 0, limit)
		for i := 0; i < limit; i++ {
			res = append(res, redactValueDepth(val[i], remainingDepth-1))
		}
		return res
	case []string:
		limit := len(val)
		if limit > 20 {
			limit = 20
		}
		res := make([]string, 0, limit)
		for i := 0; i < limit; i++ {
			res = append(res, RedactString(val[i], 256))
		}
		return res
	default:
		return val
	}
}
