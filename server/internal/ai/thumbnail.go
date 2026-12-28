package ai

import (
	"bytes"
	"encoding/base64"
	"image"
	"image/draw"
	"image/jpeg"
	_ "image/png"
	"strings"
)

const (
	// MaxPersistedThumbnailBytes caps each persisted thumbnail data URL at 120 KB
	// to prevent database row bloat and keep history queries fast.
	MaxPersistedThumbnailBytes = 120 * 1024
	// MaxPersistedThumbnailEdge caps the longest image edge in pixels for stored thumbnails.
	MaxPersistedThumbnailEdge = 640
	// MaxPersistedAttachmentsPerMessage caps stored attachments per message/run.
	MaxPersistedAttachmentsPerMessage = 2
)

// BuildPersistedImageAttachments converts incoming image inputs into sanitized, lightweight
// attachment metadata suitable for database persistence and history rendering.
func BuildPersistedImageAttachments(imageDataURL string, attachments []ImageAttachment) []ImageAttachment {
	rawList := make([]ImageAttachment, 0, len(attachments)+1)
	rawSeen := make(map[string]int, len(attachments)+1)

	addCandidate := func(name, mimeType, rawURL string) {
		trimmed := strings.TrimSpace(rawURL)
		if trimmed == "" {
			return
		}
		cleanName := strings.TrimSpace(name)
		if idx, exists := rawSeen[trimmed]; exists {
			if rawList[idx].Name == "" && cleanName != "" {
				rawList[idx].Name = cleanName
			}
			return
		}
		rawSeen[trimmed] = len(rawList)
		rawList = append(rawList, ImageAttachment{
			Name:     cleanName,
			MimeType: strings.TrimSpace(mimeType),
			DataURL:  trimmed,
		})
	}

	for _, att := range attachments {
		addCandidate(att.Name, att.MimeType, att.DataURL)
	}
	if trimmed := strings.TrimSpace(imageDataURL); trimmed != "" {
		addCandidate("image", "", trimmed)
	}

	if len(rawList) == 0 {
		return nil
	}

	out := make([]ImageAttachment, 0, min(len(rawList), MaxPersistedAttachmentsPerMessage))
	thumbSeen := make(map[string]int, len(rawList))
	for _, item := range rawList {
		thumbURL, mimeType, ok := BuildImageThumbnailDataURL(item.DataURL, MaxPersistedThumbnailEdge, MaxPersistedThumbnailBytes)
		if !ok {
			continue
		}
		name := item.Name
		if len(name) > 120 {
			name = name[:120]
		}
		if idx, exists := thumbSeen[thumbURL]; exists {
			if (out[idx].Name == "" || out[idx].Name == "image") && name != "" && name != "image" {
				out[idx].Name = name
			}
			continue
		}
		if len(out) >= MaxPersistedAttachmentsPerMessage {
			break
		}
		thumbSeen[thumbURL] = len(out)
		out = append(out, ImageAttachment{
			Name:     name,
			MimeType: mimeType,
			DataURL:  thumbURL,
		})
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

// BuildImageThumbnailDataURL validates and strips EXIF/GPS/XMP/IPTC metadata from a
// PNG/JPEG/WebP data URL, scales it down to fit within maxEdge x maxEdge when needed,
// and encodes a compact JPEG data URL within maxBytes. Unsanitized input bytes are never
// passed through; sanitization failure always returns ok=false.
func BuildImageThumbnailDataURL(dataURL string, maxEdge int, maxBytes int) (string, string, bool) {
	trimmed := strings.TrimSpace(dataURL)
	if trimmed == "" {
		return "", "", false
	}
	if maxEdge <= 0 {
		maxEdge = MaxPersistedThumbnailEdge
	}
	if maxBytes <= 0 {
		maxBytes = MaxPersistedThumbnailBytes
	}

	mimeType, rawB64, ok := ParseImageDataURL(trimmed)
	if !ok || !isAllowedChatImageMIME(mimeType) {
		return "", "", false
	}

	decoded, err := base64.StdEncoding.DecodeString(rawB64)
	if err != nil || len(decoded) == 0 {
		return "", "", false
	}

	// Mandatory metadata stripping (EXIF/GPS/XMP/IPTC/text) and decompression-bomb guard.
	// Never fall back to raw bytes on failure.
	cleaned, cleanMIME, sanitizeErr := SanitizeImageBytes(decoded, mimeType)
	if sanitizeErr != nil || len(cleaned) == 0 {
		return "", "", false
	}
	cleanDataURL := "data:" + cleanMIME + ";base64," + base64.StdEncoding.EncodeToString(cleaned)

	img, _, decErr := image.Decode(bytes.NewReader(cleaned))
	if decErr != nil {
		// Go stdlib lacks a WebP decoder; SanitizeImageBytes has already validated the RIFF
		// container, dimensions, and stripped all EXIF/XMP/ICCP chunks. Allow sanitized WebP
		// only if within byte budget; reject all other decode failures.
		if cleanMIME == "image/webp" && len(cleanDataURL) <= maxBytes {
			return cleanDataURL, cleanMIME, true
		}
		return "", "", false
	}

	bounds := img.Bounds()
	srcW := bounds.Dx()
	srcH := bounds.Dy()
	if srcW <= 0 || srcH <= 0 {
		return "", "", false
	}

	// If already small enough in both dimensions and bytes, return the sanitized data URL.
	if srcW <= maxEdge && srcH <= maxEdge && len(cleanDataURL) <= maxBytes {
		return cleanDataURL, cleanMIME, true
	}

	targetEdge := maxEdge
	qualities := []int{78, 65, 52, 40}
	for range 3 {
		scaled := resizeImageNearestOrBox(img, targetEdge)
		for _, q := range qualities {
			var buf bytes.Buffer
			if encErr := jpeg.Encode(&buf, scaled, &jpeg.Options{Quality: q}); encErr != nil {
				continue
			}
			encoded := "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(buf.Bytes())
			if len(encoded) <= maxBytes {
				return encoded, "image/jpeg", true
			}
		}
		targetEdge = targetEdge * 3 / 4
		if targetEdge < 160 {
			break
		}
	}

	return "", "", false
}

// resizeImageNearestOrBox scales img proportionally so max(width, height) <= maxEdge
// using simple bilinear/box sampling on an opaque white canvas (for PNG transparency).
func resizeImageNearestOrBox(src image.Image, maxEdge int) image.Image {
	b := src.Bounds()
	srcW := b.Dx()
	srcH := b.Dy()
	dstW := srcW
	dstH := srcH
	if srcW > maxEdge || srcH > maxEdge {
		if srcW >= srcH {
			dstW = maxEdge
			dstH = max(1, (srcH*maxEdge)/srcW)
		} else {
			dstH = maxEdge
			dstW = max(1, (srcW*maxEdge)/srcH)
		}
	}

	dst := image.NewRGBA(image.Rect(0, 0, dstW, dstH))
	draw.Draw(dst, dst.Bounds(), image.White, image.Point{}, draw.Src)

	if dstW == srcW && dstH == srcH {
		draw.Draw(dst, dst.Bounds(), src, b.Min, draw.Over)
		return dst
	}

	// Fast area-average / nearest sampling with alpha compositing over white.
	for y := range dstH {
		srcY := b.Min.Y + (y*srcH)/dstH
		for x := range dstW {
			srcX := b.Min.X + (x*srcW)/dstW
			r, g, bl, a := src.At(srcX, srcY).RGBA()
			// Composite over white background so transparent PNGs encode cleanly as JPEG.
			if a < 0xffff {
				inv := 0xffff - a
				r = (r*a + 0xffff*inv) / 0xffff
				g = (g*a + 0xffff*inv) / 0xffff
				bl = (bl*a + 0xffff*inv) / 0xffff
			}
			off := dst.PixOffset(x, y)
			dst.Pix[off+0] = uint8(r >> 8)
			dst.Pix[off+1] = uint8(g >> 8)
			dst.Pix[off+2] = uint8(bl >> 8)
			dst.Pix[off+3] = 255
		}
	}
	return dst
}
