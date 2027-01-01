package router

import (
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
)

const (
	// DefaultPermissionsPolicy restricts high-risk browser capabilities including screen capture.
	DefaultPermissionsPolicy = "camera=(), microphone=(self), display-capture=(), geolocation=(), payment=(), usb=()"
	DefaultHSTSValue         = "max-age=31536000; includeSubDomains"
)

// DefaultContentSecurityPolicy enforces strict same-origin script execution (no 'unsafe-inline')
// while remaining compatible with KaTeX, JSXGraph, Mafs, Matter.js, ECharts, PDF.js blob: previews,
// MathLive self-hosted fonts, Google Fonts, data: SVG icons/images, TinyASR WASM + HuggingFace models,
// browser-local Piper TTS (ONNX Runtime Web WASM + rhasspy/piper-voices from HuggingFace / hf-mirror),
// and allowlisted HTTPS iframe previews for in-app parent-teacher conferences and payment checkouts.
var DefaultContentSecurityPolicy = BuildContentSecurityPolicy(nil)

// BuildContentSecurityPolicy constructs the CSP header with frame-src and child-src tightened
// to 'self', blob:, and the configured trusted HTTPS domain allowlist (replacing unrestricted https:).
func BuildContentSecurityPolicy(frameAllowedDomains []string) string {
	domains := config.NormalizeTrustedDomains(frameAllowedDomains)
	if len(domains) == 0 {
		defaults := make([]string, 0, 24)
		defaults = append(defaults, config.DefaultTrustedConferenceDomains()...)
		defaults = append(defaults, config.DefaultTrustedCheckoutDomains()...)
		domains = config.NormalizeTrustedDomains(defaults)
	}

	frameSources := make([]string, 0, 2+len(domains)*2)
	frameSources = append(frameSources, "'self'", "blob:")
	for _, domain := range domains {
		frameSources = append(frameSources, "https://"+domain, "https://*."+domain)
	}
	frameDirectiveValue := strings.Join(frameSources, " ")

	return "default-src 'self'; " +
		"script-src 'self' 'wasm-unsafe-eval'; " +
		"style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +
		"img-src 'self' data: blob:; " +
		"font-src 'self' data: https://fonts.gstatic.com; " +
		"connect-src 'self' blob: data: https://huggingface.co https://*.huggingface.co https://*.hf.co https://hf-mirror.com https://*.hf-mirror.com https://dkaraush.github.io; " +
		"worker-src 'self' blob:; " +
		"child-src " + frameDirectiveValue + "; " +
		"frame-src " + frameDirectiveValue + "; " +
		"object-src 'none'; " +
		"base-uri 'self'; " +
		"form-action 'self'; " +
		"frame-ancestors 'self'"
}

// securityHeadersMiddleware applies baseline browser security headers across all responses,
// covering both /api/* endpoints and SPA index.html / static asset routes.
func securityHeadersMiddleware(isProd bool, frameAllowedDomains ...string) gin.HandlerFunc {
	csp := BuildContentSecurityPolicy(frameAllowedDomains)
	return func(c *gin.Context) {
		c.Header("Content-Security-Policy", csp)
		c.Header("X-Content-Type-Options", "nosniff")
		c.Header("X-Frame-Options", "SAMEORIGIN")
		c.Header("Referrer-Policy", "strict-origin-when-cross-origin")
		c.Header("Permissions-Policy", DefaultPermissionsPolicy)

		if isProd && isHTTPSRequest(c) {
			c.Header("Strict-Transport-Security", DefaultHSTSValue)
		}

		c.Next()
	}
}

func isHTTPSRequest(c *gin.Context) bool {
	if c.Request != nil && c.Request.TLS != nil {
		return true
	}
	forwardedProto := strings.TrimSpace(c.GetHeader("X-Forwarded-Proto"))
	if forwardedProto != "" {
		firstProto := strings.TrimSpace(strings.Split(forwardedProto, ",")[0])
		if strings.EqualFold(firstProto, "https") {
			return true
		}
	}
	return false
}
