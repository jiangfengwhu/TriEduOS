package storage

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/imageutil"
)

// SanitizeStoredImagesReport summarizes the result of an offline batch image sanitization run.
type SanitizeStoredImagesReport struct {
	Scanned      int      `json:"scanned"`
	Sanitized    int      `json:"sanitized"`
	AlreadyClean int      `json:"alreadyClean"`
	Skipped      int      `json:"skipped"`
	Failed       int      `json:"failed"`
	BytesSaved   int64    `json:"bytesSaved"`
	FailedKeys   []string `json:"failedKeys,omitempty"`
}

func inferStoredImageMIME(obj ObjectSummary) string {
	ct := strings.ToLower(strings.TrimSpace(obj.ContentType))
	if idx := strings.Index(ct, ";"); idx >= 0 {
		ct = strings.TrimSpace(ct[:idx])
	}
	if imageutil.IsAllowedImageMIME(ct) {
		return ct
	}
	switch strings.ToLower(filepath.Ext(obj.Key)) {
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".png":
		return "image/png"
	case ".webp":
		return "image/webp"
	default:
		return ""
	}
}

// SanitizeStoredImages scans stored JPEG/PNG/WebP images (prioritizing avatars when categories
// is empty), strips EXIF/GPS/XMP/IPTC metadata via imageutil.SanitizeImageBytes, atomically
// replaces modified files in place, and refreshes both .meta.json sidecars and the in-memory index.
func (s *LocalStorage) SanitizeStoredImages(ctx context.Context, categories []Category, dryRun bool) (SanitizeStoredImagesReport, error) {
	var report SanitizeStoredImagesReport

	allowedCats := make(map[Category]struct{}, len(categories))
	for _, c := range categories {
		if c != "" {
			allowedCats[c] = struct{}{}
		}
	}

	items, err := s.List(ctx, "")
	if err != nil {
		return report, err
	}

	// Prioritize avatars first so highest-exposure student photos are cleaned earliest.
	slices.SortStableFunc(items, func(a, b ObjectSummary) int {
		aAvatar := a.Category == CategoryAvatars
		bAvatar := b.Category == CategoryAvatars
		if aAvatar && !bAvatar {
			return -1
		}
		if !aAvatar && bAvatar {
			return 1
		}
		return strings.Compare(a.Key, b.Key)
	})

	for _, item := range items {
		if err := ctx.Err(); err != nil {
			return report, err
		}
		if len(allowedCats) > 0 {
			if _, ok := allowedCats[item.Category]; !ok {
				report.Skipped++
				continue
			}
		}
		mimeType := inferStoredImageMIME(item)
		if mimeType == "" {
			report.Skipped++
			continue
		}

		report.Scanned++
		objData, getErr := s.Get(ctx, item.Key)
		if getErr != nil {
			report.Failed++
			report.FailedKeys = append(report.FailedKeys, item.Key)
			continue
		}

		cleaned, cleanMIME, sanitizeErr := imageutil.SanitizeImageBytes(objData.Body, mimeType)
		if sanitizeErr != nil {
			report.Failed++
			report.FailedKeys = append(report.FailedKeys, item.Key)
			continue
		}

		if bytes.Equal(cleaned, objData.Body) && strings.EqualFold(objData.ContentType, cleanMIME) && objData.Size == int64(len(cleaned)) {
			report.AlreadyClean++
			continue
		}

		if int64(len(objData.Body)) > int64(len(cleaned)) {
			report.BytesSaved += int64(len(objData.Body)) - int64(len(cleaned))
		}
		if dryRun {
			report.Sanitized++
			continue
		}

		cleanKey, targetPath, pathErr := s.resolveSafePath(item.Key)
		if pathErr != nil {
			report.Failed++
			report.FailedKeys = append(report.FailedKeys, item.Key)
			continue
		}
		parentDir := filepath.Dir(targetPath)
		if err := s.verifyPathInsideBase(parentDir); err != nil {
			report.Failed++
			report.FailedKeys = append(report.FailedKeys, item.Key)
			continue
		}

		tmpFile, tmpErr := os.CreateTemp(parentDir, ".sanitize-*")
		if tmpErr != nil {
			report.Failed++
			report.FailedKeys = append(report.FailedKeys, item.Key)
			continue
		}
		tmpPath := tmpFile.Name()
		if _, wErr := tmpFile.Write(cleaned); wErr != nil {
			_ = tmpFile.Close()
			_ = os.Remove(tmpPath)
			report.Failed++
			report.FailedKeys = append(report.FailedKeys, item.Key)
			continue
		}
		if cErr := tmpFile.Close(); cErr != nil {
			_ = os.Remove(tmpPath)
			report.Failed++
			report.FailedKeys = append(report.FailedKeys, item.Key)
			continue
		}
		if rErr := os.Rename(tmpPath, targetPath); rErr != nil {
			_ = os.Remove(tmpPath)
			report.Failed++
			report.FailedKeys = append(report.FailedKeys, item.Key)
			continue
		}

		uploadedAt := item.UploadedAt
		if strings.TrimSpace(uploadedAt) == "" {
			uploadedAt = time.Now().UTC().Format("2006-01-02T15:04:05.000Z")
		}
		filename := strings.TrimSpace(item.Filename)
		if filename == "" {
			filename = filepath.Base(cleanKey)
		}
		updated := ObjectSummary{
			Key:         cleanKey,
			Category:    item.Category,
			Filename:    filename,
			Size:        int64(len(cleaned)),
			ContentType: cleanMIME,
			UploadedAt:  uploadedAt,
		}
		if metaBytes, mErr := json.Marshal(&updated); mErr == nil {
			if err := os.WriteFile(targetPath+metaFileSuffix, metaBytes, 0o640); err != nil {
				return report, fmt.Errorf("update metadata sidecar for %s: %w", cleanKey, err)
			}
		}
		s.setIndexEntry(cleanKey, updated)
		report.Sanitized++
	}

	return report, nil
}
