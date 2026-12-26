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

// BuildPersistedImageAttachments converts incoming validated image inputs into lightweight
// attachment metadata suitable for database persistence and history rendering.
func BuildPersistedImageAttachments(imageDataURL string, attachments []ImageAttachment) []ImageAttachment {
	rawList := make([]ImageAttachment, 0, len(attachments)+1)
	seen := make(map[string]bool)

	for _, att := range attachments {
		trimmed := strings.TrimSpace(att.DataURL)
		if trimmed == "" || seen[trimmed] {
			continue
		}
		seen[trimmed] = true
		rawList = append(rawList, ImageAttachment{
			Name:     strings.TrimSpace(att.Name),
			MimeType: strings.TrimSpace(att.MimeType),
			DataURL:  trimmed,
		})
	}
	if trimmed := strings.TrimSpace(imageDataURL); trimmed != "" && !seen[trimmed] {
		rawList = append(rawList, ImageAttachment{
			Name:    "image",
			DataURL: trimmed,
		})
	}

	if len(rawList) == 0 {
		return nil
	}
	if len(rawList) > MaxPersistedAttachmentsPerMessage {
		rawList = rawList[:MaxPersistedAttachmentsPerMessage]
	}

	out := make([]ImageAttachment, 0, len(rawList))
	for _, item := range rawList {
		thumbURL, mimeType, ok := BuildImageThumbnailDataURL(item.DataURL, MaxPersistedThumbnailEdge, MaxPersistedThumbnailBytes)
		if !ok {
			continue
		}
		name := item.Name
		if len(name) > 120 {
			name = name[:120]
		}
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

// BuildImageThumbnailDataURL decodes a validated PNG/JPEG/WebP data URL, scales it down
// to fit within maxEdge x maxEdge, and encodes a compact JPEG data URL within maxBytes.
// If the input is already small enough and cannot be decoded by stdlib (e.g. small WebP),
// it is preserved as-is if within maxBytes.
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

	img, _, decErr := image.Decode(bytes.NewReader(decoded))
	if decErr != nil {
		// e.g. WebP without external decoder: keep as-is only if already within budget.
		if len(trimmed) <= maxBytes {
			return trimmed, mimeType, true
		}
		return "", "", false
	}

	bounds := img.Bounds()
	srcW := bounds.Dx()
	srcH := bounds.Dy()
	if srcW <= 0 || srcH <= 0 {
		return "", "", false
	}

	// If already small enough in both dimensions and bytes, keep original data URL.
	if srcW <= maxEdge && srcH <= maxEdge && len(trimmed) <= maxBytes {
		return trimmed, mimeType, true
	}

	targetEdge := maxEdge
	qualities := []int{78, 65, 52, 40}
	for attempt := 0; attempt < 3; attempt++ {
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
	for y := 0; y < dstH; y++ {
		srcY := b.Min.Y + (y*srcH)/dstH
		for x := 0; x < dstW; x++ {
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
