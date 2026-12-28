package auth

import (
	"strings"
	"testing"
)

func TestParseSessionMetadata(t *testing.T) {
	tests := []struct {
		name        string
		ua          string
		ip          string
		wantDevice  string
		wantBrowser string
		wantOS      string
		wantLabel   string
	}{
		{
			name:        "macOS Chrome desktop",
			ua:          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
			ip:          "192.168.10.25",
			wantDevice:  DeviceTypeDesktop,
			wantBrowser: "Chrome",
			wantOS:      "macOS",
			wantLabel:   "Chrome · macOS",
		},
		{
			name:        "Windows Edge classroom PC",
			ua:          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
			ip:          "10.20.30.40",
			wantDevice:  DeviceTypeDesktop,
			wantBrowser: "Edge",
			wantOS:      "Windows",
			wantLabel:   "Edge · Windows",
		},
		{
			name:        "iPhone WeChat mobile",
			ua:          "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.50",
			ip:          "172.16.5.9",
			wantDevice:  DeviceTypeMobile,
			wantBrowser: "微信内置浏览器",
			wantOS:      "iOS",
			wantLabel:   "微信内置浏览器 · iOS",
		},
		{
			name:        "iPad Safari tablet",
			ua:          "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
			ip:          "2001:db8:85a3::8a2e:370:7334",
			wantDevice:  DeviceTypeTablet,
			wantBrowser: "Safari",
			wantOS:      "iPadOS",
			wantLabel:   "Safari · iPadOS",
		},
		{
			name:        "Android DingTalk mobile",
			ua:          "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36 AliApp(DingTalk/7.6.0)",
			ip:          "114.114.114.114",
			wantDevice:  DeviceTypeMobile,
			wantBrowser: "钉钉内置浏览器",
			wantOS:      "Android",
			wantLabel:   "钉钉内置浏览器 · Android",
		},
		{
			name:        "empty UA falls back to unknown",
			ua:          "",
			ip:          "",
			wantDevice:  DeviceTypeUnknown,
			wantBrowser: "",
			wantOS:      "",
			wantLabel:   "未知设备",
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			meta := ParseSessionMetadata(tc.ua, tc.ip)
			if meta.DeviceType != tc.wantDevice {
				t.Errorf("DeviceType = %q, want %q", meta.DeviceType, tc.wantDevice)
			}
			if meta.BrowserName != tc.wantBrowser {
				t.Errorf("BrowserName = %q, want %q", meta.BrowserName, tc.wantBrowser)
			}
			if meta.OSName != tc.wantOS {
				t.Errorf("OSName = %q, want %q", meta.OSName, tc.wantOS)
			}
			if got := FormatDeviceLabel(meta.BrowserName, meta.OSName); got != tc.wantLabel {
				t.Errorf("FormatDeviceLabel = %q, want %q", got, tc.wantLabel)
			}
		})
	}

	// Verify long UA with control characters is safely sanitized and truncated
	longUA := "Mozilla/5.0\r\n\t" + strings.Repeat("A", 400)
	meta := ParseSessionMetadata(longUA, "192.168.1.2:54321")
	if len([]rune(meta.UserAgentSummary)) > maxUserAgentSummaryLen {
		t.Fatalf("expected UA truncated to <= %d runes, got %d", maxUserAgentSummaryLen, len([]rune(meta.UserAgentSummary)))
	}
	if strings.ContainsAny(meta.UserAgentSummary, "\r\n\t") {
		t.Fatalf("expected control chars stripped from UA summary, got %q", meta.UserAgentSummary)
	}
	if meta.ClientIP != "192.168.1.2" {
		t.Fatalf("expected port stripped from ClientIP, got %q", meta.ClientIP)
	}
}

func TestMaskClientIP(t *testing.T) {
	cases := []struct {
		in   string
		want string
	}{
		{"192.168.10.25", "192.168.*.*"},
		{"10.0.1.99:8080", "10.0.*.*"},
		{"2001:db8:85a3::8a2e:370:7334", "2001:db8::****"},
		{"::1", "::****"},
		{"", ""},
		{"not-an-ip", ""},
	}
	for _, tc := range cases {
		if got := MaskClientIP(tc.in); got != tc.want {
			t.Errorf("MaskClientIP(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}
