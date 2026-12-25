package router

import (
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strings"

	"github.com/gin-gonic/gin"
)

// spaHandler serves static assets from staticDir and falls back to index.html for
// non-/api/* client-side routes (SPA history fallback).
func spaHandler(staticDir string) gin.HandlerFunc {
	absRoot, _ := filepath.Abs(staticDir)
	indexPath := filepath.Join(absRoot, "index.html")

	return func(c *gin.Context) {
		reqPath := c.Request.URL.Path

		// Never fall back to index.html for unmatched API routes.
		if reqPath == "/api" || strings.HasPrefix(reqPath, "/api/") {
			c.JSON(http.StatusNotFound, gin.H{
				"error": gin.H{
					"code":    "NOT_FOUND",
					"message": "API endpoint not found",
				},
			})
			return
		}

		if c.Request.Method != http.MethodGet && c.Request.Method != http.MethodHead {
			c.Status(http.StatusMethodNotAllowed)
			return
		}

		cleanURLPath := path.Clean("/" + reqPath)
		relPath := strings.TrimPrefix(cleanURLPath, "/")

		if relPath != "" {
			candidate := filepath.Clean(filepath.Join(absRoot, filepath.FromSlash(relPath)))
			if isWithinRoot(absRoot, candidate) {
				if info, err := os.Stat(candidate); err == nil && !info.IsDir() {
					if strings.HasPrefix(cleanURLPath, "/assets/") {
						c.Header("Cache-Control", "public, max-age=31536000, immutable")
					}
					c.File(candidate)
					return
				}
			}
		}

		// SPA history fallback -> index.html
		if info, err := os.Stat(indexPath); err == nil && !info.IsDir() {
			c.Header("Cache-Control", "no-cache")
			c.File(indexPath)
			return
		}

		c.JSON(http.StatusNotFound, gin.H{
			"error": gin.H{
				"code":    "STATIC_NOT_BUILT",
				"message": "Frontend static assets not found; run npm run build:client",
			},
		})
	}
}

func isWithinRoot(root, target string) bool {
	rel, err := filepath.Rel(root, target)
	if err != nil {
		return false
	}
	if rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) || filepath.IsAbs(rel) {
		return false
	}
	return true
}
