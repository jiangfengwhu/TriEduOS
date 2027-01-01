package observability

import (
	"fmt"
	"net/url"
	"reflect"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	RedactedPlaceholder   = "[REDACTED]"
	DefaultMaxMsgBytes    = 2048
	DefaultMaxStackByte   = 8192
	defaultRedactMaxDepth = 4
	maxRedactSliceItems   = 20
	maxRedactMapEntries   = 40
	maxRedactStructFields = 40
	maxRedactStringLen    = 512
)

var (
	reDSNCredentials    = regexp.MustCompile(`([a-zA-Z][a-zA-Z0-9+.-]*://)([^/\s:@]*):([^/\s@]+)@`)
	reBearerToken       = regexp.MustCompile(`(?i)\bBearer\s+[A-Za-z0-9\-._~+/]+=*`)
	reBasicAuth         = regexp.MustCompile(`(?i)\b((?:proxy[-_])?authorization\s*[:=]\s*)Basic\s+[A-Za-z0-9\-._~+/]+=*`)
	reJWT               = regexp.MustCompile(`\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\b`)
	reAPIKeyValue       = regexp.MustCompile(`\b(?:sk-[A-Za-z0-9_-]{12,}|re_[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z\-_]{20,}|ghp_[A-Za-z0-9_-]{12,}|github_pat_[A-Za-z0-9_-]{12,}|AKIA[0-9A-Z]{16}|xoxb-[A-Za-z0-9_-]{12,})\b`)
	reSessionToken      = regexp.MustCompile(`(?i)\b(trieduos_session)\s*([:=])\s*([A-Za-z0-9._~+/=-]{6,})`)
	reJSONKVSecret      = regexp.MustCompile(`(?i)("(?:(?:x[_-])?api[_-]?key|access[_-]?token|refresh[_-]?token|reset[_-]?token|jwt|token|password|passwd|pwd|secret|authorization|cookie|set-cookie|private[_-]?key|claim[_-]?code|student[_-]?name|parent[_-]?name|guardian[_-]?name|real[_-]?name|full[_-]?name|student[_-]?no|student[_-]?id|student[_-]?number|exam[_-]?id|exam[_-]?no|exam[_-]?number)"\s*:\s*")([^"\\]*(?:\\.[^"\\]*)*)(")`)
	reKVSecret          = regexp.MustCompile(`(?i)\b((?:x[-_])?api[_-]?key|access[_-]?token|refresh[_-]?token|reset[_-]?token|jwt|token|password|passwd|pwd|secret|authorization|cookie|set-cookie|claim[_-]?code)\s*([:=])\s*([^\s&,;"'\]\)]+)`)
	reLabeledStudentID  = regexp.MustCompile(`(?i)((?:学号|学生编号|考号|准考证号|student[\s_-]*(?:id|no|number)|stu[\s_-]*id|exam[\s_-]*(?:id|no|number))\s*[:：=#]?\s*)([A-Za-z0-9][A-Za-z0-9\-_]{3,23})`)
	reLabeledPersonName = regexp.MustCompile(`(?i)((?:学生姓名|家长姓名|监护人姓名|真实姓名|姓名|学生|student[_-]?name|parent[_-]?name|guardian[_-]?name|real[_-]?name|full[_-]?name)\s*[:：=]\s*)(?:(?-i:[A-Z][a-zA-Z'-]+(?: [A-Z][a-zA-Z'-]+){1,2})|[^\s,;，；"'\]\)\}]{2,24})`)
	reEmail             = regexp.MustCompile(`[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}`)
	reCNPhone           = regexp.MustCompile(`(^|[^0-9])(1[3-9]\d{9})($|[^0-9])`)
	reCNIDCard          = regexp.MustCompile(`(^|[^0-9])([1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[0-9Xx])($|[^0-9])`)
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
	"prompt",
	"system_prompt",
	"system-prompt",
	"messages",
	"dsn",
	"database_url",
	"database-url",
	"databaseurl",
	"student_name",
	"studentname",
	"student-name",
	"parent_name",
	"parentname",
	"parent-name",
	"guardian_name",
	"guardianname",
	"guardian-name",
	"real_name",
	"realname",
	"real-name",
	"full_name",
	"fullname",
	"full-name",
	"student_no",
	"studentno",
	"student-no",
	"student_number",
	"studentnumber",
	"exam_id",
	"examid",
	"exam-id",
	"exam_no",
	"examno",
	"exam-no",
	"exam_number",
	"examnumber",
	"session_id",
	"sessionid",
	"session-id",
	"invite_code",
	"invitecode",
	"invite-code",
	"verification_code",
	"verificationcode",
	"verification-code",
	"parent_bind_code",
	"parentbindcode",
	"parent-bind-code",
	"claim_code",
	"claimcode",
	"claim-code",
}

// nonSensitiveTokenMetricKeys is a strict exact-match whitelist of known numeric token
// usage/limit fields and explicitly pre-masked display identifiers that would otherwise be
// falsely matched by substring rules in sensitiveKeyTokens. Credentials (access_token,
// refresh_token, etc.) and raw prompt text (prompt, system_prompt, etc.) MUST NEVER be added here.
var nonSensitiveTokenMetricKeys = map[string]struct{}{
	"prompt_tokens":          {},
	"prompttokens":           {},
	"completion_tokens":      {},
	"completiontokens":       {},
	"total_tokens":           {},
	"totaltokens":            {},
	"cached_tokens":          {},
	"cachedtokens":           {},
	"cache_creation_tokens":  {},
	"cachecreationtokens":    {},
	"reasoning_tokens":       {},
	"reasoningtokens":        {},
	"input_tokens":           {},
	"inputtokens":            {},
	"output_tokens":          {},
	"outputtokens":           {},
	"token_count":            {},
	"tokencount":             {},
	"prompt_token_count":     {},
	"prompttokencount":       {},
	"completion_token_count": {},
	"completiontokencount":   {},
	"total_token_count":      {},
	"totaltokencount":        {},
	"cached_token_count":     {},
	"cachedtokencount":       {},
	"reasoning_token_count":  {},
	"reasoningtokencount":    {},
	"max_tokens":             {},
	"maxtokens":              {},
	"daily_token_limit":      {},
	"dailytokenlimit":        {},
	"platform_tokens":        {},
	"platformtokens":         {},
	"estimated_tokens":       {},
	"estimatedtokens":        {},
	"student_no_masked":      {},
	"studentnomasked":        {},
}

// IsSensitiveKey reports whether a field/header/query key name is considered sensitive.
func IsSensitiveKey(key string) bool {
	lower := strings.ToLower(strings.TrimSpace(key))
	if lower == "" {
		return false
	}
	normalized := strings.ReplaceAll(lower, "-", "_")
	if _, whitelisted := nonSensitiveTokenMetricKeys[normalized]; whitelisted {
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

func replaceAllOverlapping(re *regexp.Regexp, s, repl string) string {
	out := re.ReplaceAllString(s, repl)
	if out != s {
		out = re.ReplaceAllString(out, repl)
	}
	return out
}

// RedactString masks credentials, JSON secrets, tokens, emails, Chinese mobile numbers,
// ID card numbers, and K12 student/parent names & student/exam IDs,
// then truncates the result to maxBytes (when maxBytes > 0).
func RedactString(s string, maxBytes int) string {
	if s == "" {
		return ""
	}
	out := reDSNCredentials.ReplaceAllString(s, "${1}"+RedactedPlaceholder+"@")
	out = reBearerToken.ReplaceAllString(out, "Bearer "+RedactedPlaceholder)
	out = reBasicAuth.ReplaceAllString(out, "${1}"+RedactedPlaceholder)
	out = reJWT.ReplaceAllString(out, "[REDACTED_JWT]")
	out = reAPIKeyValue.ReplaceAllString(out, "[REDACTED_KEY]")
	out = reSessionToken.ReplaceAllString(out, "${1}${2}"+RedactedPlaceholder)
	out = reJSONKVSecret.ReplaceAllString(out, "${1}"+RedactedPlaceholder+"${3}")
	out = reKVSecret.ReplaceAllString(out, "${1}${2}"+RedactedPlaceholder)
	out = reLabeledPersonName.ReplaceAllString(out, "${1}[REDACTED_NAME]")
	out = reLabeledStudentID.ReplaceAllString(out, "${1}[REDACTED_STUDENT_ID]")
	out = reEmail.ReplaceAllString(out, "[REDACTED_EMAIL]")
	out = replaceAllOverlapping(reCNPhone, out, "${1}[REDACTED_PHONE]${3}")
	out = replaceAllOverlapping(reCNIDCard, out, "${1}[REDACTED_IDCARD]${3}")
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
		maxDepth = defaultRedactMaxDepth
	}
	return redactMapDepth(input, maxDepth)
}

func redactMapDepth(input map[string]any, remainingDepth int) map[string]any {
	if len(input) == 0 {
		return nil
	}
	out := make(map[string]any, min(len(input), maxRedactMapEntries+1))
	count := 0
	for k, v := range input {
		count++
		if count > maxRedactMapEntries {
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

func isTypedNil(v any) bool {
	if v == nil {
		return true
	}
	rv := reflect.ValueOf(v)
	switch rv.Kind() {
	case reflect.Pointer, reflect.Interface, reflect.Slice, reflect.Map, reflect.Func, reflect.Chan:
		return rv.IsNil()
	default:
		return false
	}
}

func redactBytes(b []byte) string {
	if len(b) == 0 {
		return ""
	}
	maxRaw := DefaultMaxMsgBytes * 2
	if len(b) > maxRaw {
		b = b[:maxRaw]
	}
	return RedactString(string(b), DefaultMaxMsgBytes)
}

func structFieldLogKey(sf reflect.StructField) (string, bool) {
	tag := sf.Tag.Get("json")
	if tag == "-" {
		return "", false
	}
	if tag != "" {
		if name, _, _ := strings.Cut(tag, ","); name != "" {
			return name, true
		}
	}
	return sf.Name, true
}

func redactValueDepth(v any, remainingDepth int) any {
	if v == nil {
		return nil
	}
	switch val := v.(type) {
	case string:
		return RedactString(val, maxRedactStringLen)
	case []byte:
		return redactBytes(val)
	case time.Time:
		return val
	case *time.Time:
		if val == nil {
			return nil
		}
		return *val
	case error:
		if isTypedNil(val) {
			return nil
		}
		return RedactString(val.Error(), DefaultMaxMsgBytes)
	case fmt.Stringer:
		if isTypedNil(val) {
			return nil
		}
		return RedactString(val.String(), DefaultMaxMsgBytes)
	case map[string]any:
		if remainingDepth <= 0 {
			return "[TRUNCATED_OBJECT]"
		}
		return redactMapDepth(val, remainingDepth)
	case []any:
		if remainingDepth <= 0 {
			return "[TRUNCATED_ARRAY]"
		}
		limit := min(len(val), maxRedactSliceItems)
		res := make([]any, 0, limit)
		for i := range limit {
			res = append(res, redactValueDepth(val[i], remainingDepth-1))
		}
		return res
	case []string:
		limit := min(len(val), maxRedactSliceItems)
		res := make([]string, 0, limit)
		for i := range limit {
			res = append(res, RedactString(val[i], maxRedactStringLen))
		}
		return res
	}

	rv := reflect.ValueOf(v)
	for deref := 0; rv.Kind() == reflect.Pointer && deref < defaultRedactMaxDepth; deref++ {
		if rv.IsNil() {
			return nil
		}
		rv = rv.Elem()
		if rv.CanInterface() {
			switch inner := rv.Interface().(type) {
			case string:
				return RedactString(inner, maxRedactStringLen)
			case []byte:
				return redactBytes(inner)
			case time.Time:
				return inner
			case error:
				if !isTypedNil(inner) {
					return RedactString(inner.Error(), DefaultMaxMsgBytes)
				}
				return nil
			case fmt.Stringer:
				if !isTypedNil(inner) {
					return RedactString(inner.String(), DefaultMaxMsgBytes)
				}
				return nil
			}
		}
	}
	if rv.Kind() == reflect.Pointer {
		if rv.IsNil() {
			return nil
		}
		return "[TRUNCATED_OBJECT]"
	}

	switch rv.Kind() {
	case reflect.String:
		return RedactString(rv.String(), maxRedactStringLen)
	case reflect.Struct:
		if remainingDepth <= 0 {
			return "[TRUNCATED_OBJECT]"
		}
		rt := rv.Type()
		out := make(map[string]any, min(rt.NumField(), maxRedactStructFields+1))
		count := 0
		for i := range rt.NumField() {
			sf := rt.Field(i)
			if !sf.IsExported() {
				continue
			}
			keyName, ok := structFieldLogKey(sf)
			if !ok {
				continue
			}
			count++
			if count > maxRedactStructFields {
				out["_truncated"] = true
				break
			}
			if IsSensitiveKey(keyName) || IsSensitiveKey(sf.Name) {
				out[keyName] = RedactedPlaceholder
				continue
			}
			fv := rv.Field(i)
			if !fv.CanInterface() {
				continue
			}
			out[keyName] = redactValueDepth(fv.Interface(), remainingDepth-1)
		}
		return out
	case reflect.Slice, reflect.Array:
		if rv.Kind() == reflect.Slice && rv.IsNil() {
			return nil
		}
		if rv.Type().Elem().Kind() == reflect.Uint8 {
			n := min(rv.Len(), DefaultMaxMsgBytes*2)
			buf := make([]byte, n)
			for i := range n {
				buf[i] = byte(rv.Index(i).Uint())
			}
			return RedactString(string(buf), DefaultMaxMsgBytes)
		}
		if remainingDepth <= 0 {
			return "[TRUNCATED_ARRAY]"
		}
		limit := min(rv.Len(), maxRedactSliceItems)
		res := make([]any, 0, limit)
		for i := range limit {
			elem := rv.Index(i)
			if !elem.CanInterface() {
				continue
			}
			res = append(res, redactValueDepth(elem.Interface(), remainingDepth-1))
		}
		return res
	case reflect.Map:
		if rv.IsNil() {
			return nil
		}
		if remainingDepth <= 0 {
			return "[TRUNCATED_OBJECT]"
		}
		out := make(map[string]any, min(rv.Len(), maxRedactMapEntries+1))
		count := 0
		iter := rv.MapRange()
		for iter.Next() {
			count++
			if count > maxRedactMapEntries {
				out["_truncated"] = true
				break
			}
			k := fmt.Sprint(iter.Key().Interface())
			if IsSensitiveKey(k) {
				out[k] = RedactedPlaceholder
				continue
			}
			out[k] = redactValueDepth(iter.Value().Interface(), remainingDepth-1)
		}
		return out
	default:
		return v
	}
}
