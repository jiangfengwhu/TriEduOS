package router

import (
	"strings"

	"github.com/gin-gonic/gin"
)

const (
	// DefaultContentSecurityPolicy enforces strict same-origin script execution (no 'unsafe-inline')
	// while remaining compatible with KaTeX, JSXGraph, Mafs, Matter.js, ECharts, PDF.js blob: previews,
	// MathLive self-hosted fonts, Google Fonts, data: SVG icons/images, TinyASR WASM + HuggingFace models,
	// browser-local Piper TTS (ONNX Runtime Web WASM + rhasspy/piper-voices from HuggingFace / hf-mirror),
	// and sandboxed HTTPS iframe previews for in-app reference links and parent-teacher conferences.
	DefaultContentSecurityPolicy = "default-src 'self'; " +
		"script-src 'self' 'wasm-unsafe-eval'; " +
		"style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +
		"img-src 'self' data: blob:; " +
		"font-src 'self' data: https://fonts.gstatic.com; " +
		"connect-src 'self' blob: data: https://huggingface.co https://*.huggingface.co https://*.hf.co https://hf-mirror.com https://*.hf-mirror.com https://dkaraush.github.io; " +
		"worker-src 'self' blob:; " +
		"child-src 'self' blob: https:; " +
		"frame-src 'self' blob: https:; " +
		"object-src 'none'; " +
		"base-uri 'self'; " +
		"form-action 'self'; " +
		"frame-ancestors 'self'"

	DefaultPermissionsPolicy = "camera=(), microphone=(self), geolocation=(), payment=(), usb=()"
	DefaultHSTSValue         = "max-age=31536000; includeSubDomains"
)

// securityHeadersMiddleware applies baseline browser security headers across all responses,
// covering both /api/* endpoints and SPA index.html / static asset routes.
func securityHeadersMiddleware(isProd bool) gin.HandlerFunc {
	return func(c *gin.Context) {
		c.Header("Content-Security-Policy", DefaultContentSecurityPolicy)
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
