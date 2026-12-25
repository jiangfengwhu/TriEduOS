package observability

import (
	"os"
	"strings"
)

// BuildVersion is injected at compile time via:
//   -ldflags="-s -w -X github.com/jiangfengwhu/TriEduOS/server/internal/observability.BuildVersion=<version>"
// Defaults to "dev" for local builds.
var BuildVersion = "dev"

// CurrentReleaseVersion returns the effective release version string for backend
// error records and diagnostics. It prefers a non-"dev" compile-time BuildVersion,
// falls back to the RELEASE_VERSION environment variable, and finally defaults to "dev".
func CurrentReleaseVersion() string {
	v := strings.TrimSpace(BuildVersion)
	if v != "" && !strings.EqualFold(v, "dev") {
		return TruncateUTF8(v, 64)
	}
	if envV := strings.TrimSpace(os.Getenv("RELEASE_VERSION")); envV != "" {
		return TruncateUTF8(envV, 64)
	}
	if v != "" {
		return TruncateUTF8(v, 64)
	}
	return "dev"
}
