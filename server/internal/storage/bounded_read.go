package storage

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"path/filepath"
	"strings"
)

const sniffHeaderBytes int64 = 512

const (
	mimeDOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
	mimePPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation"
	mimeXLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
)

var (
	// ErrTooLarge indicates the stored object exceeds the caller's maximum byte budget.
	ErrTooLarge = errors.New("storage object exceeds maximum allowed size")
	// ErrUnsupportedMediaType indicates the sniffed/resolved MIME type is not in the caller's allowlist.
	ErrUnsupportedMediaType = errors.New("storage object has unsupported media type")
	// ErrEmptyObject indicates the stored object contains zero bytes.
	ErrEmptyObject = errors.New("storage object is empty")
)

// ReadBoundedValidated performs a pre-flight Head check, opens the object as a stream,
// validates the real MIME type from at most the first 512 bytes (with Office OpenXML ZIP
// compatibility), and reads at most maxBytes bytes using io.LimitReader(r, maxBytes+1)
// to defend against TOCTOU concurrent growth.
func ReadBoundedValidated(
	ctx context.Context,
	store Store,
	key string,
	maxBytes int64,
	allowedMIMEs []string,
) (*ObjectData, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if store == nil {
		return nil, errors.New("storage store is nil")
	}
	if maxBytes <= 0 {
		return nil, fmt.Errorf("maxBytes must be positive: %d", maxBytes)
	}

	headSummary, err := store.Head(ctx, key)
	if err != nil {
		return nil, err
	}
	if headSummary == nil {
		return nil, ErrNotFound
	}
	if headSummary.Size == 0 {
		return nil, ErrEmptyObject
	}
	if headSummary.Size > maxBytes {
		return nil, fmt.Errorf("%w: object size %d exceeds limit %d", ErrTooLarge, headSummary.Size, maxBytes)
	}

	rc, openSummary, err := store.Open(ctx, key)
	if err != nil {
		return nil, err
	}
	if rc == nil {
		return nil, ErrNotFound
	}
	defer func() { _ = rc.Close() }()

	summary := mergeObjectSummaries(headSummary, openSummary, key)
	if openSummary != nil && openSummary.Size > maxBytes {
		return nil, fmt.Errorf("%w: object size %d exceeds limit %d", ErrTooLarge, openSummary.Size, maxBytes)
	}

	sniffCap := min(sniffHeaderBytes, maxBytes+1)
	headerBuf := make([]byte, sniffCap)
	n, readErr := io.ReadFull(rc, headerBuf)
	if readErr != nil && !errors.Is(readErr, io.EOF) && !errors.Is(readErr, io.ErrUnexpectedEOF) {
		return nil, fmt.Errorf("read storage object header: %w", readErr)
	}
	if n == 0 {
		return nil, ErrEmptyObject
	}
	if int64(n) > maxBytes {
		return nil, fmt.Errorf("%w: object exceeds limit %d", ErrTooLarge, maxBytes)
	}
	prefix := headerBuf[:n]

	sniffedMIME := normalizeMIME(http.DetectContentType(prefix))
	metaMIME := normalizeMIME(summary.ContentType)
	effectiveMIME := resolveEffectiveMIME(sniffedMIME, metaMIME, summary.Filename, key)

	if len(allowedMIMEs) > 0 && !matchesAllowedMIME(effectiveMIME, sniffedMIME, allowedMIMEs) {
		return nil, fmt.Errorf("%w: detected %q (metadata %q)", ErrUnsupportedMediaType, effectiveMIME, metaMIME)
	}

	var body []byte
	if errors.Is(readErr, io.EOF) || errors.Is(readErr, io.ErrUnexpectedEOF) {
		body = prefix
	} else {
		remaining := maxBytes - int64(n)
		rest, err := io.ReadAll(io.LimitReader(rc, remaining+1))
		if err != nil {
			return nil, fmt.Errorf("read storage object body: %w", err)
		}
		if int64(len(prefix))+int64(len(rest)) > maxBytes {
			return nil, fmt.Errorf("%w: object exceeds limit %d", ErrTooLarge, maxBytes)
		}
		if len(rest) == 0 {
			body = prefix
		} else {
			body = make([]byte, len(prefix)+len(rest))
			copy(body, prefix)
			copy(body[len(prefix):], rest)
		}
	}

	contentType := strings.TrimSpace(summary.ContentType)
	if contentType == "" || normalizeMIME(contentType) == "application/octet-stream" {
		if effectiveMIME != "" {
			contentType = effectiveMIME
		}
	}

	return &ObjectData{
		Body:        body,
		ContentType: contentType,
		Filename:    summary.Filename,
		Size:        int64(len(body)),
		UploadedAt:  summary.UploadedAt,
	}, nil
}

func mergeObjectSummaries(head, open *ObjectSummary, key string) ObjectSummary {
	var merged ObjectSummary
	if head != nil {
		merged = *head
	}
	if open != nil {
		if open.Key != "" {
			merged.Key = open.Key
		}
		if open.Category != "" {
			merged.Category = open.Category
		}
		if open.Filename != "" {
			merged.Filename = open.Filename
		}
		if open.Size >= 0 {
			merged.Size = open.Size
		}
		if open.ContentType != "" {
			merged.ContentType = open.ContentType
		}
		if open.UploadedAt != "" {
			merged.UploadedAt = open.UploadedAt
		}
	}
	if merged.Key == "" {
		merged.Key = key
	}
	if merged.Filename == "" {
		merged.Filename = filepath.Base(key)
	}
	return merged
}

func normalizeMIME(raw string) string {
	trimmed := strings.ToLower(strings.TrimSpace(raw))
	if idx := strings.IndexByte(trimmed, ';'); idx >= 0 {
		trimmed = strings.TrimSpace(trimmed[:idx])
	}
	return trimmed
}

func resolveEffectiveMIME(sniffed, metaMIME, filename, key string) string {
	ext := strings.ToLower(filepath.Ext(strings.TrimSpace(filename)))
	if ext == "" {
		ext = strings.ToLower(filepath.Ext(strings.TrimSpace(key)))
	}

	// Office OpenXML formats (DOCX/PPTX/XLSX) are ZIP containers and sniff as application/zip.
	// Resolve them via metadata ContentType or a safe Office extension allowlist so valid
	// Office documents are not falsely rejected while non-Office ZIPs remain application/zip.
	if sniffed == "application/zip" {
		switch {
		case metaMIME == mimeDOCX || ext == ".docx":
			return mimeDOCX
		case metaMIME == mimePPTX || ext == ".pptx":
			return mimePPTX
		case metaMIME == mimeXLSX || ext == ".xlsx":
			return mimeXLSX
		}
	}

	if sniffed == "text/plain" && (metaMIME == "text/markdown" || ext == ".md" || ext == ".markdown") {
		return "text/markdown"
	}

	return sniffed
}

func matchesAllowedMIME(effective, sniffed string, allowedMIMEs []string) bool {
	for _, raw := range allowedMIMEs {
		pattern := normalizeMIME(raw)
		if pattern == "" {
			continue
		}
		if matchMIMEPattern(effective, pattern) || (sniffed != effective && matchMIMEPattern(sniffed, pattern)) {
			return true
		}
	}
	return false
}

func matchMIMEPattern(candidate, pattern string) bool {
	if candidate == "" || pattern == "" {
		return false
	}
	if pattern == "*/*" || candidate == pattern {
		return true
	}
	if strings.HasSuffix(pattern, "/*") {
		prefix := strings.TrimSuffix(pattern, "*")
		return strings.HasPrefix(candidate, prefix)
	}
	if strings.HasSuffix(pattern, "/") {
		return strings.HasPrefix(candidate, pattern)
	}
	return false
}
