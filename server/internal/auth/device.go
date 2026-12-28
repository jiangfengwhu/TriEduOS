package auth

import (
	"net"
	"strings"
	"unicode"
)

const (
	DeviceTypeDesktop = "desktop"
	DeviceTypeMobile  = "mobile"
	DeviceTypeTablet  = "tablet"
	DeviceTypeUnknown = "unknown"

	maxClientIPLen        = 64
	maxUserAgentSummaryLen = 256
)

// SessionMetadata captures parsed client device and network metadata when a session is issued.
type SessionMetadata struct {
	DeviceType       string
	BrowserName      string
	OSName           string
	ClientIP         string
	UserAgentSummary string
}

// ParseSessionMetadata extracts a safe, human-readable device summary from User-Agent and client IP.
func ParseSessionMetadata(userAgent, clientIP string) SessionMetadata {
	cleanUA := sanitizeUserAgent(userAgent, maxUserAgentSummaryLen)
	cleanIP := sanitizeClientIP(clientIP)
	if cleanUA == "" {
		return SessionMetadata{
			DeviceType:       DeviceTypeUnknown,
			BrowserName:      "",
			OSName:           "",
			ClientIP:         cleanIP,
			UserAgentSummary: "",
		}
	}

	lower := strings.ToLower(cleanUA)
	osName := detectOS(lower)
	browserName := detectBrowser(lower)
	deviceType := detectDeviceType(lower, osName)

	return SessionMetadata{
		DeviceType:       deviceType,
		BrowserName:      browserName,
		OSName:           osName,
		ClientIP:         cleanIP,
		UserAgentSummary: cleanUA,
	}
}

// NormalizeDeviceType normalizes stored device_type values for API responses.
func NormalizeDeviceType(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case DeviceTypeDesktop:
		return DeviceTypeDesktop
	case DeviceTypeMobile:
		return DeviceTypeMobile
	case DeviceTypeTablet:
		return DeviceTypeTablet
	default:
		return DeviceTypeUnknown
	}
}

// FormatDeviceLabel returns a user-friendly "Browser · OS" label, degrading gracefully to "未知设备".
func FormatDeviceLabel(browserName, osName string) string {
	b := strings.TrimSpace(browserName)
	o := strings.TrimSpace(osName)
	switch {
	case b != "" && o != "":
		return b + " · " + o
	case b != "":
		return b
	case o != "":
		return o
	default:
		return "未知设备"
	}
}

// MaskClientIP masks an IPv4 or IPv6 address for safe UI display while preserving rough network context.
func MaskClientIP(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	// Strip optional host:port
	if host, _, err := net.SplitHostPort(trimmed); err == nil && host != "" {
		trimmed = host
	}
	ip := net.ParseIP(trimmed)
	if ip == nil {
		return ""
	}
	if v4 := ip.To4(); v4 != nil {
		parts := strings.Split(v4.String(), ".")
		if len(parts) == 4 {
			return parts[0] + "." + parts[1] + ".*.*"
		}
	}
	// IPv6: preserve first 2 hextets
	expanded := ip.String()
	parts := strings.Split(expanded, ":")
	if len(parts) >= 2 {
		if parts[0] == "" && parts[1] == "" {
			// loopback ::1 etc.
			return "::****"
		}
		return parts[0] + ":" + parts[1] + "::****"
	}
	return "****"
}

func sanitizeClientIP(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	if host, _, err := net.SplitHostPort(trimmed); err == nil && host != "" {
		trimmed = host
	}
	if len(trimmed) > maxClientIPLen {
		trimmed = trimmed[:maxClientIPLen]
	}
	return trimmed
}

func sanitizeUserAgent(raw string, maxRunes int) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	var b strings.Builder
	b.Grow(min(len(trimmed), maxRunes))
	count := 0
	lastSpace := false
	for _, r := range trimmed {
		if unicode.IsControl(r) {
			if !lastSpace && count > 0 {
				b.WriteByte(' ')
				count++
				lastSpace = true
			}
		} else {
			b.WriteRune(r)
			count++
			lastSpace = r == ' '
		}
		if count >= maxRunes {
			break
		}
	}
	return strings.TrimSpace(b.String())
}

func detectBrowser(lowerUA string) string {
	switch {
	case strings.Contains(lowerUA, "dingtalk"):
		return "钉钉内置浏览器"
	case strings.Contains(lowerUA, "micromessenger"):
		return "微信内置浏览器"
	case strings.Contains(lowerUA, "edg/") || strings.Contains(lowerUA, "edga/") || strings.Contains(lowerUA, "edgios/"):
		return "Edge"
	case strings.Contains(lowerUA, "opr/") || strings.Contains(lowerUA, "opera"):
		return "Opera"
	case strings.Contains(lowerUA, "firefox/") || strings.Contains(lowerUA, "fxios/"):
		return "Firefox"
	case strings.Contains(lowerUA, "chrome/") || strings.Contains(lowerUA, "crios/"):
		return "Chrome"
	case strings.Contains(lowerUA, "safari/") && !strings.Contains(lowerUA, "chrome/"):
		return "Safari"
	default:
		return ""
	}
}

func detectOS(lowerUA string) string {
	switch {
	case strings.Contains(lowerUA, "ipad"):
		return "iPadOS"
	case strings.Contains(lowerUA, "iphone") || strings.Contains(lowerUA, "ipod"):
		return "iOS"
	case strings.Contains(lowerUA, "android"):
		return "Android"
	case strings.Contains(lowerUA, "harmonyos"):
		return "HarmonyOS"
	case strings.Contains(lowerUA, "windows"):
		return "Windows"
	case strings.Contains(lowerUA, "macintosh") || strings.Contains(lowerUA, "mac os x"):
		return "macOS"
	case strings.Contains(lowerUA, "cros"):
		return "ChromeOS"
	case strings.Contains(lowerUA, "linux"):
		return "Linux"
	default:
		return ""
	}
}

func detectDeviceType(lowerUA, osName string) string {
	switch {
	case strings.Contains(lowerUA, "ipad") || strings.Contains(lowerUA, "tablet"):
		return DeviceTypeTablet
	case strings.Contains(lowerUA, "android") && !strings.Contains(lowerUA, "mobile"):
		return DeviceTypeTablet
	case strings.Contains(lowerUA, "mobile") || strings.Contains(lowerUA, "iphone") || strings.Contains(lowerUA, "ipod"):
		return DeviceTypeMobile
	case osName == "Windows" || osName == "macOS" || osName == "Linux" || osName == "ChromeOS":
		return DeviceTypeDesktop
	default:
		return DeviceTypeUnknown
	}
}
