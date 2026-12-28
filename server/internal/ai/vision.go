package ai

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/binary"
	"fmt"
	"image"
	"image/color"
	"image/jpeg"
	_ "image/png"
	"io"
	"strings"
	"unsafe"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
)

const (
	// MaxChatImageDataURLBytes caps a single base64 data URL image attachment at 6 MB
	// (~4.5 MB raw binary image), matching vision OCR limits and fitting comfortably within
	// apierror.LargePayloadMaxJSONBodyBytes (10 MB).
	MaxChatImageDataURLBytes = 6 * 1024 * 1024

	// MaxChatImageAttachments caps the number of image attachments allowed in a single chat/run request.
	MaxChatImageAttachments = 4

	// MaxChatTotalImageDataURLBytes caps the aggregate encoded size of all image attachments in a single request
	// so the complete JSON payload never exceeds apierror.LargePayloadMaxJSONBodyBytes (10 MB).
	MaxChatTotalImageDataURLBytes = 9 * 1024 * 1024

	// maxSanitizeImageDimension and maxSanitizeImagePixels guard against decompression bombs
	// before full pixel allocation during EXIF/metadata stripping.
	maxSanitizeImageDimension = 16384
	maxSanitizeImagePixels    = 40_000_000

	// Vision token estimate tiers by image resolution (longest edge in pixels).
	estimatedImageTokensMedium    = 768
	estimatedImageTokensHigh      = 1105
	estimatedImageTokensUltraHigh = 1536
)

// ImageAttachment represents an optional multimodal image attachment sent with a chat/run request.
type ImageAttachment struct {
	Name     string `json:"name,omitempty"`
	MimeType string `json:"mimeType,omitempty"`
	DataURL  string `json:"dataUrl"`
}

func isAllowedChatImageMIME(mimeType string) bool {
	switch strings.ToLower(strings.TrimSpace(mimeType)) {
	case "image/png", "image/jpeg", "image/webp":
		return true
	default:
		return false
	}
}

func invalidImageFormatError() error {
	return apierror.BadRequest("INVALID_IMAGE_FORMAT", "仅支持 PNG、JPEG、WebP 格式的有效图片附件，请检查图片是否损坏后重试。")
}

func validateImageDimensions(w, h int) error {
	if w <= 0 || h <= 0 || w > maxSanitizeImageDimension || h > maxSanitizeImageDimension || int64(w)*int64(h) > maxSanitizeImagePixels {
		return invalidImageFormatError()
	}
	return nil
}

// readJPEGExifOrientation extracts the EXIF Orientation tag (1..8) from a JPEG byte stream
// without any CGO dependency. Returns 1 when no valid orientation tag is present.
func readJPEGExifOrientation(raw []byte) int {
	if len(raw) < 4 || raw[0] != 0xFF || raw[1] != 0xD8 {
		return 1
	}
	pos := 2
	for pos+1 < len(raw) {
		if raw[pos] != 0xFF {
			break
		}
		for pos < len(raw) && raw[pos] == 0xFF {
			pos++
		}
		if pos >= len(raw) {
			break
		}
		marker := raw[pos]
		pos++
		if marker == 0xDA || marker == 0xD9 { // SOS or EOI
			break
		}
		if marker == 0x01 || (marker >= 0xD0 && marker <= 0xD8) {
			continue
		}
		if pos+2 > len(raw) {
			break
		}
		segLen := int(binary.BigEndian.Uint16(raw[pos : pos+2]))
		if segLen < 2 || pos+segLen > len(raw) {
			break
		}
		payload := raw[pos+2 : pos+segLen]
		pos += segLen

		if marker != 0xE1 || len(payload) < 14 || !bytes.HasPrefix(payload, []byte("Exif\x00\x00")) {
			continue
		}
		tiff := payload[6:]
		var bo binary.ByteOrder
		switch string(tiff[0:2]) {
		case "II":
			bo = binary.LittleEndian
		case "MM":
			bo = binary.BigEndian
		default:
			continue
		}
		if bo.Uint16(tiff[2:4]) != 42 {
			continue
		}
		ifdOff := int(bo.Uint32(tiff[4:8]))
		if ifdOff < 8 || ifdOff+2 > len(tiff) {
			continue
		}
		numEntries := int(bo.Uint16(tiff[ifdOff : ifdOff+2]))
		entryBase := ifdOff + 2
		for i := 0; i < numEntries; i++ {
			off := entryBase + i*12
			if off+12 > len(tiff) {
				break
			}
			tag := bo.Uint16(tiff[off : off+2])
			if tag != 0x0112 { // Orientation
				continue
			}
			typ := bo.Uint16(tiff[off+2 : off+4])
			cnt := bo.Uint32(tiff[off+4 : off+8])
			if typ == 3 && cnt == 1 {
				orient := int(bo.Uint16(tiff[off+8 : off+10]))
				if orient >= 1 && orient <= 8 {
					return orient
				}
			}
			break
		}
	}
	return 1
}

// applyExifOrientation transforms decoded JPEG pixels to upright orientation (EXIF 1)
// so stripping APP1/EXIF never rotates portrait homework/exam photos.
// Concrete image types (*image.YCbCr, *image.Gray, *image.NRGBA, *image.RGBA) use direct
// slice operations to avoid per-pixel color.Color interface boxing.
func applyExifOrientation(src image.Image, orientation int) image.Image {
	if orientation <= 1 || orientation > 8 {
		return src
	}
	b := src.Bounds()
	w, h := b.Dx(), b.Dy()
	if w <= 0 || h <= 0 {
		return src
	}

	switch img := src.(type) {
	case *image.YCbCr:
		return orientYCbCr(img, orientation)
	case *image.Gray:
		dstW, dstH := w, h
		if orientation >= 5 && orientation <= 8 {
			dstW, dstH = h, w
		}
		dst := image.NewGray(image.Rect(0, 0, dstW, dstH))
		orientPlane1(img.Pix[img.PixOffset(b.Min.X, b.Min.Y):], img.Stride, dst.Pix, dst.Stride, w, h, orientation)
		return dst
	case *image.NRGBA:
		dstW, dstH := w, h
		if orientation >= 5 && orientation <= 8 {
			dstW, dstH = h, w
		}
		dst := image.NewNRGBA(image.Rect(0, 0, dstW, dstH))
		orientPlane4(img.Pix[img.PixOffset(b.Min.X, b.Min.Y):], img.Stride, dst.Pix, dst.Stride, w, h, orientation)
		return dst
	case *image.RGBA:
		dstW, dstH := w, h
		if orientation >= 5 && orientation <= 8 {
			dstW, dstH = h, w
		}
		dst := image.NewRGBA(image.Rect(0, 0, dstW, dstH))
		orientPlane4(img.Pix[img.PixOffset(b.Min.X, b.Min.Y):], img.Stride, dst.Pix, dst.Stride, w, h, orientation)
		return dst
	}

	var dst *image.NRGBA
	if orientation >= 5 && orientation <= 8 {
		dst = image.NewNRGBA(image.Rect(0, 0, h, w))
	} else {
		dst = image.NewNRGBA(image.Rect(0, 0, w, h))
	}
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			c := src.At(b.Min.X+x, b.Min.Y+y)
			switch orientation {
			case 2: // Flip horizontal
				dst.Set(w-1-x, y, c)
			case 3: // Rotate 180
				dst.Set(w-1-x, h-1-y, c)
			case 4: // Flip vertical
				dst.Set(x, h-1-y, c)
			case 5: // Transpose
				dst.Set(y, x, c)
			case 6: // Rotate 90 CW
				dst.Set(h-1-y, x, c)
			case 7: // Transverse
				dst.Set(h-1-y, w-1-x, c)
			case 8: // Rotate 270 CW (90 CCW)
				dst.Set(y, w-1-x, c)
			}
		}
	}
	return dst
}

func orientPlane1(src []byte, srcStride int, dst []byte, dstStride int, w, h, orientation int) {
	switch orientation {
	case 2: // Flip horizontal
		for y := 0; y < h; y++ {
			sRow := src[y*srcStride : y*srcStride+w]
			dRow := dst[y*dstStride : y*dstStride+w]
			for x := 0; x < w; x++ {
				dRow[w-1-x] = sRow[x]
			}
		}
	case 3: // Rotate 180
		for y := 0; y < h; y++ {
			sRow := src[y*srcStride : y*srcStride+w]
			dRow := dst[(h-1-y)*dstStride : (h-1-y)*dstStride+w]
			for x := 0; x < w; x++ {
				dRow[w-1-x] = sRow[x]
			}
		}
	case 4: // Flip vertical
		for y := 0; y < h; y++ {
			copy(dst[(h-1-y)*dstStride:(h-1-y)*dstStride+w], src[y*srcStride:y*srcStride+w])
		}
	case 5: // Transpose: (x, y) -> (y, x), dst is h x w
		const tile = 32
		for y0 := 0; y0 < h; y0 += tile {
			yEnd := min(y0+tile, h)
			for x0 := 0; x0 < w; x0 += tile {
				xEnd := min(x0+tile, w)
				for y := y0; y < yEnd; y++ {
					sRow := src[y*srcStride:]
					for x := x0; x < xEnd; x++ {
						dst[x*dstStride+y] = sRow[x]
					}
				}
			}
		}
	case 6: // Rotate 90 CW: (x, y) -> (h-1-y, x), dst is h x w
		const tile = 32
		for y0 := 0; y0 < h; y0 += tile {
			yEnd := min(y0+tile, h)
			for x0 := 0; x0 < w; x0 += tile {
				xEnd := min(x0+tile, w)
				for y := y0; y < yEnd; y++ {
					sRow := src[y*srcStride:]
					dx := h - 1 - y
					for x := x0; x < xEnd; x++ {
						dst[x*dstStride+dx] = sRow[x]
					}
				}
			}
		}
	case 7: // Transverse: (x, y) -> (h-1-y, w-1-x), dst is h x w
		const tile = 32
		for y0 := 0; y0 < h; y0 += tile {
			yEnd := min(y0+tile, h)
			for x0 := 0; x0 < w; x0 += tile {
				xEnd := min(x0+tile, w)
				for y := y0; y < yEnd; y++ {
					sRow := src[y*srcStride:]
					dx := h - 1 - y
					for x := x0; x < xEnd; x++ {
						dst[(w-1-x)*dstStride+dx] = sRow[x]
					}
				}
			}
		}
	case 8: // Rotate 270 CW (90 CCW): (x, y) -> (y, w-1-x), dst is h x w
		const tile = 32
		for y0 := 0; y0 < h; y0 += tile {
			yEnd := min(y0+tile, h)
			for x0 := 0; x0 < w; x0 += tile {
				xEnd := min(x0+tile, w)
				for y := y0; y < yEnd; y++ {
					sRow := src[y*srcStride:]
					for x := x0; x < xEnd; x++ {
						dst[(w-1-x)*dstStride+y] = sRow[x]
					}
				}
			}
		}
	}
}

func orientPlane4(src []byte, srcStride int, dst []byte, dstStride int, w, h, orientation int) {
	switch orientation {
	case 2: // Flip horizontal
		for y := 0; y < h; y++ {
			sRow := src[y*srcStride : y*srcStride+w*4]
			dRow := dst[y*dstStride : y*dstStride+w*4]
			for x := 0; x < w; x++ {
				si := x * 4
				di := (w - 1 - x) * 4
				dRow[di] = sRow[si]
				dRow[di+1] = sRow[si+1]
				dRow[di+2] = sRow[si+2]
				dRow[di+3] = sRow[si+3]
			}
		}
	case 3: // Rotate 180
		for y := 0; y < h; y++ {
			sRow := src[y*srcStride : y*srcStride+w*4]
			dRow := dst[(h-1-y)*dstStride : (h-1-y)*dstStride+w*4]
			for x := 0; x < w; x++ {
				si := x * 4
				di := (w - 1 - x) * 4
				dRow[di] = sRow[si]
				dRow[di+1] = sRow[si+1]
				dRow[di+2] = sRow[si+2]
				dRow[di+3] = sRow[si+3]
			}
		}
	case 4: // Flip vertical
		for y := 0; y < h; y++ {
			copy(dst[(h-1-y)*dstStride:(h-1-y)*dstStride+w*4], src[y*srcStride:y*srcStride+w*4])
		}
	case 5: // Transpose
		for y := 0; y < h; y++ {
			sRow := src[y*srcStride : y*srcStride+w*4]
			y4 := y * 4
			for x := 0; x < w; x++ {
				si := x * 4
				di := x*dstStride + y4
				dst[di] = sRow[si]
				dst[di+1] = sRow[si+1]
				dst[di+2] = sRow[si+2]
				dst[di+3] = sRow[si+3]
			}
		}
	case 6: // Rotate 90 CW
		for y := 0; y < h; y++ {
			sRow := src[y*srcStride : y*srcStride+w*4]
			dx4 := (h - 1 - y) * 4
			for x := 0; x < w; x++ {
				si := x * 4
				di := x*dstStride + dx4
				dst[di] = sRow[si]
				dst[di+1] = sRow[si+1]
				dst[di+2] = sRow[si+2]
				dst[di+3] = sRow[si+3]
			}
		}
	case 7: // Transverse
		for y := 0; y < h; y++ {
			sRow := src[y*srcStride : y*srcStride+w*4]
			dx4 := (h - 1 - y) * 4
			for x := 0; x < w; x++ {
				si := x * 4
				di := (w-1-x)*dstStride + dx4
				dst[di] = sRow[si]
				dst[di+1] = sRow[si+1]
				dst[di+2] = sRow[si+2]
				dst[di+3] = sRow[si+3]
			}
		}
	case 8: // Rotate 270 CW (90 CCW)
		for y := 0; y < h; y++ {
			sRow := src[y*srcStride : y*srcStride+w*4]
			y4 := y * 4
			for x := 0; x < w; x++ {
				si := x * 4
				di := (w-1-x)*dstStride + y4
				dst[di] = sRow[si]
				dst[di+1] = sRow[si+1]
				dst[di+2] = sRow[si+2]
				dst[di+3] = sRow[si+3]
			}
		}
	}
}

func yCbCrSubsampleShifts(ratio image.YCbCrSubsampleRatio) (xShift, yShift uint) {
	switch ratio {
	case image.YCbCrSubsampleRatio444:
		return 0, 0
	case image.YCbCrSubsampleRatio422:
		return 1, 0
	case image.YCbCrSubsampleRatio420:
		return 1, 1
	case image.YCbCrSubsampleRatio440:
		return 0, 1
	case image.YCbCrSubsampleRatio411:
		return 2, 0
	case image.YCbCrSubsampleRatio410:
		return 2, 1
	default:
		return 0, 0
	}
}

func rotatedYCbCrSubsampleRatio(ratio image.YCbCrSubsampleRatio, swapAxes bool) image.YCbCrSubsampleRatio {
	if !swapAxes {
		return ratio
	}
	switch ratio {
	case image.YCbCrSubsampleRatio444:
		return image.YCbCrSubsampleRatio444
	case image.YCbCrSubsampleRatio422:
		return image.YCbCrSubsampleRatio440
	case image.YCbCrSubsampleRatio440:
		return image.YCbCrSubsampleRatio422
	case image.YCbCrSubsampleRatio420:
		return image.YCbCrSubsampleRatio420
	case image.YCbCrSubsampleRatio411:
		return image.YCbCrSubsampleRatio444
	case image.YCbCrSubsampleRatio410:
		return image.YCbCrSubsampleRatio422
	default:
		return image.YCbCrSubsampleRatio444
	}
}

func orientYCbCr(src *image.YCbCr, orientation int) *image.YCbCr {
	b := src.Bounds()
	w, h := b.Dx(), b.Dy()
	swapAxes := orientation >= 5 && orientation <= 8
	dstW, dstH := w, h
	if swapAxes {
		dstW, dstH = h, w
	}
	dstRatio := rotatedYCbCrSubsampleRatio(src.SubsampleRatio, swapAxes)
	dst := image.NewYCbCr(image.Rect(0, 0, dstW, dstH), dstRatio)

	orientPlane1(src.Y[src.YOffset(b.Min.X, b.Min.Y):], src.YStride, dst.Y, dst.YStride, w, h, orientation)

	dstXShift, dstYShift := yCbCrSubsampleShifts(dstRatio)
	dstCW := dst.CStride
	if dstCW == 0 {
		return dst
	}
	dstCH := len(dst.Cb) / dstCW
	minX, minY := b.Min.X, b.Min.Y

	switch orientation {
	case 2: // Flip horizontal: sx = w-1-dx, sy = dy
		for dcy := 0; dcy < dstCH; dcy++ {
			sy := minY + (dcy << dstYShift)
			dRow := dcy * dstCW
			for dcx := 0; dcx < dstCW; dcx++ {
				sx := minX + (w - 1 - (dcx << dstXShift))
				si := src.COffset(sx, sy)
				dst.Cb[dRow+dcx] = src.Cb[si]
				dst.Cr[dRow+dcx] = src.Cr[si]
			}
		}
	case 3: // Rotate 180: sx = w-1-dx, sy = h-1-dy
		for dcy := 0; dcy < dstCH; dcy++ {
			sy := minY + (h - 1 - (dcy << dstYShift))
			dRow := dcy * dstCW
			for dcx := 0; dcx < dstCW; dcx++ {
				sx := minX + (w - 1 - (dcx << dstXShift))
				si := src.COffset(sx, sy)
				dst.Cb[dRow+dcx] = src.Cb[si]
				dst.Cr[dRow+dcx] = src.Cr[si]
			}
		}
	case 4: // Flip vertical: sx = dx, sy = h-1-dy
		for dcy := 0; dcy < dstCH; dcy++ {
			sy := minY + (h - 1 - (dcy << dstYShift))
			dRow := dcy * dstCW
			for dcx := 0; dcx < dstCW; dcx++ {
				sx := minX + (dcx << dstXShift)
				si := src.COffset(sx, sy)
				dst.Cb[dRow+dcx] = src.Cb[si]
				dst.Cr[dRow+dcx] = src.Cr[si]
			}
		}
	case 5: // Transpose: sx = dy, sy = dx
		for dcy := 0; dcy < dstCH; dcy++ {
			sx := minX + (dcy << dstYShift)
			dRow := dcy * dstCW
			for dcx := 0; dcx < dstCW; dcx++ {
				sy := minY + (dcx << dstXShift)
				si := src.COffset(sx, sy)
				dst.Cb[dRow+dcx] = src.Cb[si]
				dst.Cr[dRow+dcx] = src.Cr[si]
			}
		}
	case 6: // Rotate 90 CW: sx = dy, sy = h-1-dx
		for dcy := 0; dcy < dstCH; dcy++ {
			sx := minX + (dcy << dstYShift)
			dRow := dcy * dstCW
			for dcx := 0; dcx < dstCW; dcx++ {
				sy := minY + (h - 1 - (dcx << dstXShift))
				si := src.COffset(sx, sy)
				dst.Cb[dRow+dcx] = src.Cb[si]
				dst.Cr[dRow+dcx] = src.Cr[si]
			}
		}
	case 7: // Transverse: sx = w-1-dy, sy = h-1-dx
		for dcy := 0; dcy < dstCH; dcy++ {
			sx := minX + (w - 1 - (dcy << dstYShift))
			dRow := dcy * dstCW
			for dcx := 0; dcx < dstCW; dcx++ {
				sy := minY + (h - 1 - (dcx << dstXShift))
				si := src.COffset(sx, sy)
				dst.Cb[dRow+dcx] = src.Cb[si]
				dst.Cr[dRow+dcx] = src.Cr[si]
			}
		}
	case 8: // Rotate 270 CW (90 CCW): sx = w-1-dy, sy = dx
		for dcy := 0; dcy < dstCH; dcy++ {
			sx := minX + (w - 1 - (dcy << dstYShift))
			dRow := dcy * dstCW
			for dcx := 0; dcx < dstCW; dcx++ {
				sy := minY + (dcx << dstXShift)
				si := src.COffset(sx, sy)
				dst.Cb[dRow+dcx] = src.Cb[si]
				dst.Cr[dRow+dcx] = src.Cr[si]
			}
		}
	}
	return dst
}

// stripJPEGMetadata parses a JPEG container stream without pixel decoding/re-encoding,
// retaining only essential decode segments (SOI, APP0/JFIF, DQT, DHT, DRI, DNL, SOF*,
// SOS + entropy-coded scan data, and EOI) and stripping all APP1–APP15 (EXIF/GPS/XMP/IPTC/ICC),
// COM comment segments, and any trailing bytes after EOI.
func stripJPEGMetadata(raw []byte) ([]byte, error) {
	if len(raw) < 4 || raw[0] != 0xFF || raw[1] != 0xD8 {
		return nil, invalidImageFormatError()
	}

	out := make([]byte, 0, len(raw))
	out = append(out, 0xFF, 0xD8)

	pos := 2
	hasSOF := false
	hasSOS := false
	hasEOI := false

	for pos < len(raw) {
		if raw[pos] != 0xFF {
			return nil, invalidImageFormatError()
		}
		for pos < len(raw) && raw[pos] == 0xFF {
			pos++
		}
		if pos >= len(raw) {
			return nil, invalidImageFormatError()
		}
		marker := raw[pos]
		pos++

		if marker == 0xD9 { // EOI
			out = append(out, 0xFF, 0xD9)
			hasEOI = true
			break
		}
		if marker == 0x00 || marker == 0xD8 {
			return nil, invalidImageFormatError()
		}
		if marker == 0x01 || (marker >= 0xD0 && marker <= 0xD7) {
			continue
		}

		if pos+2 > len(raw) {
			return nil, invalidImageFormatError()
		}
		segLen := int(binary.BigEndian.Uint16(raw[pos : pos+2]))
		if segLen < 2 || pos+segLen > len(raw) {
			return nil, invalidImageFormatError()
		}
		segEnd := pos + segLen

		switch {
		case marker == 0xE0: // APP0 (JFIF)
			out = append(out, 0xFF, marker)
			out = append(out, raw[pos:segEnd]...)
			pos = segEnd
		case marker >= 0xE1 && marker <= 0xEF: // APP1..APP15 (EXIF/GPS/XMP/IPTC/ICC)
			pos = segEnd
		case marker == 0xFE: // COM
			pos = segEnd
		case marker == 0xDB || marker == 0xC4 || marker == 0xDD || marker == 0xDC: // DQT, DHT, DRI, DNL
			out = append(out, 0xFF, marker)
			out = append(out, raw[pos:segEnd]...)
			pos = segEnd
		case marker >= 0xC0 && marker <= 0xCF && marker != 0xC8 && marker != 0xCC: // SOF*
			hasSOF = true
			out = append(out, 0xFF, marker)
			out = append(out, raw[pos:segEnd]...)
			pos = segEnd
		case marker == 0xDA: // SOS
			if !hasSOF {
				return nil, invalidImageFormatError()
			}
			hasSOS = true
			out = append(out, 0xFF, marker)
			out = append(out, raw[pos:segEnd]...)
			pos = segEnd

			scanStart := pos
			foundNextMarker := false
			for pos < len(raw) {
				idx := bytes.IndexByte(raw[pos:], 0xFF)
				if idx < 0 {
					return nil, invalidImageFormatError()
				}
				pos += idx
				if pos+1 >= len(raw) {
					return nil, invalidImageFormatError()
				}
				next := raw[pos+1]
				if next == 0x00 || (next >= 0xD0 && next <= 0xD7) {
					pos += 2
					continue
				}
				if next == 0xFF {
					mPos := pos + 1
					for mPos < len(raw) && raw[mPos] == 0xFF {
						mPos++
					}
					if mPos >= len(raw) {
						return nil, invalidImageFormatError()
					}
					m := raw[mPos]
					if m == 0x00 || (m >= 0xD0 && m <= 0xD7) {
						pos = mPos + 1
						continue
					}
					foundNextMarker = true
					break
				}
				foundNextMarker = true
				break
			}
			if !foundNextMarker {
				return nil, invalidImageFormatError()
			}
			out = append(out, raw[scanStart:pos]...)
		default:
			pos = segEnd
		}
	}

	if !hasSOF || !hasSOS || !hasEOI {
		return nil, invalidImageFormatError()
	}
	return out, nil
}

var pngSignature = []byte{0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A}

// stripPNGMetadata parses a PNG container stream without pixel decoding/re-encoding,
// retaining only critical image chunks (IHDR, PLTE, IDAT, IEND) and safe display ancillary
// chunks (tRNS, gAMA, sRGB), while stripping all metadata chunks (eXIf, tEXt, zTXt, iTXt,
// iCCP, pHYs, tIME, etc.) and trailing bytes after IEND.
func stripPNGMetadata(raw []byte) ([]byte, error) {
	if len(raw) < 33 || !bytes.Equal(raw[:8], pngSignature) {
		return nil, invalidImageFormatError()
	}

	out := make([]byte, 0, len(raw))
	out = append(out, raw[:8]...)

	pos := 8
	hasIHDR := false
	hasIDAT := false
	hasIEND := false

	for pos < len(raw) {
		if pos+12 > len(raw) {
			return nil, invalidImageFormatError()
		}
		chunkLen := binary.BigEndian.Uint32(raw[pos : pos+4])
		if chunkLen > 0x7FFFFFFF || int64(pos)+12+int64(chunkLen) > int64(len(raw)) {
			return nil, invalidImageFormatError()
		}
		chunkEnd := pos + 12 + int(chunkLen)
		chunkType := raw[pos+4 : pos+8]

		if !hasIHDR {
			if string(chunkType) != "IHDR" || chunkLen != 13 {
				return nil, invalidImageFormatError()
			}
			w := int(binary.BigEndian.Uint32(raw[pos+8 : pos+12]))
			h := int(binary.BigEndian.Uint32(raw[pos+12 : pos+16]))
			if err := validateImageDimensions(w, h); err != nil {
				return nil, err
			}
			hasIHDR = true
			out = append(out, raw[pos:chunkEnd]...)
			pos = chunkEnd
			continue
		}

		switch string(chunkType) {
		case "IHDR":
			return nil, invalidImageFormatError()
		case "PLTE", "tRNS", "gAMA", "sRGB":
			out = append(out, raw[pos:chunkEnd]...)
		case "IDAT":
			hasIDAT = true
			out = append(out, raw[pos:chunkEnd]...)
		case "IEND":
			if chunkLen != 0 {
				return nil, invalidImageFormatError()
			}
			hasIEND = true
			out = append(out, raw[pos:chunkEnd]...)
			pos = chunkEnd
			goto done
		default:
			if chunkType[0]&0x20 == 0 {
				return nil, invalidImageFormatError()
			}
		}
		pos = chunkEnd
	}

done:
	if !hasIHDR || !hasIDAT || !hasIEND {
		return nil, invalidImageFormatError()
	}
	return out, nil
}

// stripWebPMetadata parses a WebP RIFF container, removes EXIF/XMP/ICCP chunks,
// clears the corresponding VP8X header flags, and recalculates the RIFF size header.
func stripWebPMetadata(raw []byte) ([]byte, error) {
	if len(raw) < 20 || string(raw[0:4]) != "RIFF" || string(raw[8:12]) != "WEBP" {
		return nil, invalidImageFormatError()
	}
	w, h, ok := parseWebPDimensions(raw)
	if !ok {
		return nil, invalidImageFormatError()
	}
	if err := validateImageDimensions(w, h); err != nil {
		return nil, err
	}

	var body bytes.Buffer
	pos := 12
	hasImageChunk := false
	for pos < len(raw) {
		if pos+8 > len(raw) {
			return nil, invalidImageFormatError()
		}
		fourCC := string(raw[pos : pos+4])
		chunkSize := int(binary.LittleEndian.Uint32(raw[pos+4 : pos+8]))
		if chunkSize < 0 {
			return nil, invalidImageFormatError()
		}
		payloadStart := pos + 8
		payloadEnd := payloadStart + chunkSize
		if payloadEnd > len(raw) {
			return nil, invalidImageFormatError()
		}
		nextPos := payloadEnd
		if chunkSize%2 == 1 {
			nextPos++
			if nextPos > len(raw) {
				// Tolerate missing trailing pad byte only at EOF.
				nextPos = len(raw)
			}
		}

		switch fourCC {
		case "EXIF", "XMP ", "ICCP":
			// Strip metadata chunk completely.
			pos = nextPos
			continue
		case "VP8 ", "VP8L", "ANMF":
			hasImageChunk = true
		}

		payload := raw[payloadStart:payloadEnd]
		if fourCC == "VP8X" {
			if len(payload) < 10 {
				return nil, invalidImageFormatError()
			}
			vp8xCopy := make([]byte, len(payload))
			copy(vp8xCopy, payload)
			// Clear ICCP (bit 5 = 0x20), EXIF (bit 3 = 0x08), and XMP (bit 2 = 0x04) flags.
			vp8xCopy[0] &^= 0x20 | 0x08 | 0x04
			payload = vp8xCopy
		}

		body.WriteString(fourCC)
		var sz [4]byte
		binary.LittleEndian.PutUint32(sz[:], uint32(len(payload)))
		body.Write(sz[:])
		body.Write(payload)
		if len(payload)%2 == 1 {
			body.WriteByte(0)
		}
		pos = nextPos
	}

	if !hasImageChunk || body.Len() == 0 {
		return nil, invalidImageFormatError()
	}

	out := make([]byte, 12+body.Len())
	copy(out[0:4], "RIFF")
	binary.LittleEndian.PutUint32(out[4:8], uint32(4+body.Len()))
	copy(out[8:12], "WEBP")
	copy(out[12:], body.Bytes())
	return out, nil
}

// SanitizeImageBytes strips EXIF, GPS, XMP, IPTC, and text metadata from JPEG, PNG, and WebP
// images using pure Go (zero CGO). Corrupted or bomb images are rejected with INVALID_IMAGE_FORMAT
// and never passed through untouched.
func SanitizeImageBytes(raw []byte, mimeType string) ([]byte, string, error) {
	if len(raw) == 0 {
		return nil, "", invalidImageFormatError()
	}
	normMIME := strings.ToLower(strings.TrimSpace(mimeType))
	if !isAllowedChatImageMIME(normMIME) {
		return nil, "", invalidImageFormatError()
	}

	switch normMIME {
	case "image/jpeg":
		cfg, format, err := image.DecodeConfig(bytes.NewReader(raw))
		if err != nil || format != "jpeg" {
			return nil, "", invalidImageFormatError()
		}
		if err := validateImageDimensions(cfg.Width, cfg.Height); err != nil {
			return nil, "", err
		}
		orient := readJPEGExifOrientation(raw)
		if orient == 1 && cfg.ColorModel != color.CMYKModel {
			cleaned, err := stripJPEGMetadata(raw)
			if err != nil {
				return nil, "", err
			}
			return cleaned, "image/jpeg", nil
		}
		img, err := jpeg.Decode(bytes.NewReader(raw))
		if err != nil {
			return nil, "", invalidImageFormatError()
		}
		img = applyExifOrientation(img, orient)
		var out bytes.Buffer
		if err := jpeg.Encode(&out, img, &jpeg.Options{Quality: 90}); err != nil {
			return nil, "", invalidImageFormatError()
		}
		return out.Bytes(), "image/jpeg", nil

	case "image/png":
		cfg, format, err := image.DecodeConfig(bytes.NewReader(raw))
		if err != nil || format != "png" {
			return nil, "", invalidImageFormatError()
		}
		if err := validateImageDimensions(cfg.Width, cfg.Height); err != nil {
			return nil, "", err
		}
		cleaned, err := stripPNGMetadata(raw)
		if err != nil {
			return nil, "", err
		}
		return cleaned, "image/png", nil

	case "image/webp":
		cleaned, err := stripWebPMetadata(raw)
		if err != nil {
			return nil, "", err
		}
		return cleaned, "image/webp", nil

	default:
		return nil, "", invalidImageFormatError()
	}
}

// SanitizeImageDataURL validates a base64 image data URL, strips EXIF/GPS/XMP/IPTC metadata,
// and returns a clean re-encoded data URL within MaxChatImageDataURLBytes.
func SanitizeImageDataURL(dataURL string) (string, error) {
	trimmed := strings.TrimSpace(dataURL)
	if trimmed == "" {
		return "", nil
	}
	if len(trimmed) > MaxChatImageDataURLBytes {
		return "", apierror.BadRequest("IMAGE_TOO_LARGE", "图片附件体积超过上限（最大支持 4MB 原图 / 6MB 编码数据），请压缩后重试。")
	}
	mimeType, b64Data, ok := ParseImageDataURL(trimmed)
	if !ok || !isAllowedChatImageMIME(mimeType) {
		return "", invalidImageFormatError()
	}
	raw, err := base64.StdEncoding.DecodeString(b64Data)
	if err != nil || len(raw) == 0 {
		return "", invalidImageFormatError()
	}
	cleaned, cleanMIME, err := SanitizeImageBytes(raw, mimeType)
	if err != nil {
		return "", err
	}
	prefixLen := len("data:") + len(cleanMIME) + len(";base64,")
	totalLen := prefixLen + base64.StdEncoding.EncodedLen(len(cleaned))
	if totalLen > MaxChatImageDataURLBytes {
		return "", apierror.BadRequest("IMAGE_TOO_LARGE", "图片附件体积超过上限（最大支持 4MB 原图 / 6MB 编码数据），请压缩后重试。")
	}
	buf := make([]byte, totalLen)
	n := copy(buf, "data:")
	n += copy(buf[n:], cleanMIME)
	n += copy(buf[n:], ";base64,")
	base64.StdEncoding.Encode(buf[n:], cleaned)
	return unsafe.String(unsafe.SliceData(buf), len(buf)), nil
}

// ValidateChatImageDataURL validates that dataURL is a valid PNG/JPEG/WebP base64 data URL
// within MaxChatImageDataURLBytes and strips EXIF/GPS/XMP/IPTC metadata.
func ValidateChatImageDataURL(dataURL string) (string, error) {
	return SanitizeImageDataURL(dataURL)
}

// ResolveEffectiveImageDataURLs validates optional imageDataUrl and/or attachments fields,
// deduplicates identical images while preserving order, enforces MaxChatImageAttachments and
// MaxChatTotalImageDataURLBytes (returning 400 on overflow instead of silently dropping images),
// strips EXIF/GPS/XMP/IPTC metadata, and returns all sanitized image data URLs.
func ResolveEffectiveImageDataURLs(imageDataURL string, attachments []ImageAttachment) ([]string, error) {
	rawCandidates := make([]string, 0, len(attachments)+1)
	rawSeen := make(map[string]struct{}, len(attachments)+1)
	rawTotalBytes := 0

	preflight := func(raw string) error {
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" {
			return nil
		}
		if len(trimmed) > MaxChatImageDataURLBytes {
			return apierror.BadRequest("IMAGE_TOO_LARGE", "图片附件体积超过上限（最大支持 4MB 原图 / 6MB 编码数据），请压缩后重试。")
		}
		mimeType, _, ok := ParseImageDataURL(trimmed)
		if !ok || !isAllowedChatImageMIME(mimeType) {
			return invalidImageFormatError()
		}
		if _, dup := rawSeen[trimmed]; dup {
			return nil
		}
		if len(rawCandidates) >= MaxChatImageAttachments {
			return apierror.BadRequest(
				"TOO_MANY_IMAGES",
				fmt.Sprintf("单次最多支持上传 %d 张图片附件，请减少图片数量后重试。", MaxChatImageAttachments),
			)
		}
		rawTotalBytes += len(trimmed)
		if rawTotalBytes > MaxChatTotalImageDataURLBytes || int64(rawTotalBytes) > apierror.LargePayloadMaxJSONBodyBytes {
			return apierror.BadRequest(
				"IMAGE_PAYLOAD_TOO_LARGE",
				"多张图片附件总编码体积超过上限（最大支持 9MB 编码数据），请压缩或减少图片数量后重试。",
			)
		}
		rawSeen[trimmed] = struct{}{}
		rawCandidates = append(rawCandidates, trimmed)
		return nil
	}

	if err := preflight(imageDataURL); err != nil {
		return nil, err
	}
	for _, att := range attachments {
		if err := preflight(att.DataURL); err != nil {
			return nil, err
		}
	}
	if len(rawCandidates) == 0 {
		return nil, nil
	}

	urls := make([]string, 0, len(rawCandidates))
	seen := make(map[string]struct{}, len(rawCandidates))
	totalBytes := 0
	for _, raw := range rawCandidates {
		sanitized, err := ValidateChatImageDataURL(raw)
		if err != nil {
			return nil, err
		}
		if _, dup := seen[sanitized]; dup {
			continue
		}
		totalBytes += len(sanitized)
		if totalBytes > MaxChatTotalImageDataURLBytes || int64(totalBytes) > apierror.LargePayloadMaxJSONBodyBytes {
			return nil, apierror.BadRequest(
				"IMAGE_PAYLOAD_TOO_LARGE",
				"多张图片附件总编码体积超过上限（最大支持 9MB 编码数据），请压缩或减少图片数量后重试。",
			)
		}
		seen[sanitized] = struct{}{}
		urls = append(urls, sanitized)
	}
	if len(urls) == 0 {
		return nil, nil
	}
	return urls, nil
}

// ResolveEffectiveImageDataURL validates optional imageDataUrl and/or attachments fields
// and returns the primary validated image data URL (or empty string for pure-text requests).
// Kept for backward compatibility; callers that support multi-image should prefer ResolveEffectiveImageDataURLs.
func ResolveEffectiveImageDataURL(imageDataURL string, attachments []ImageAttachment) (string, error) {
	urls, err := ResolveEffectiveImageDataURLs(imageDataURL, attachments)
	if err != nil {
		return "", err
	}
	if len(urls) == 0 {
		return "", nil
	}
	return urls[0], nil
}

// parseWebPDimensions parses width and height from the first bytes of a WebP RIFF container.
func parseWebPDimensions(header []byte) (int, int, bool) {
	if len(header) < 30 || string(header[0:4]) != "RIFF" || string(header[8:12]) != "WEBP" {
		return 0, 0, false
	}
	chunk := string(header[12:16])
	switch chunk {
	case "VP8X":
		// Canvas width minus 1 at bytes 24..26 (24-bit LE), height minus 1 at bytes 27..29.
		w := (int(header[24]) | int(header[25])<<8 | int(header[26])<<16) + 1
		h := (int(header[27]) | int(header[28])<<8 | int(header[29])<<16) + 1
		if w > 0 && h > 0 {
			return w, h, true
		}
	case "VP8 ":
		// Keyframe header starts at offset 20; frame tag 3 bytes + start code 0x9d 0x01 0x2a at 23..25.
		if header[23] == 0x9d && header[24] == 0x01 && header[25] == 0x2a {
			w := int(binary.LittleEndian.Uint16(header[26:28]) & 0x3fff)
			h := int(binary.LittleEndian.Uint16(header[28:30]) & 0x3fff)
			if w > 0 && h > 0 {
				return w, h, true
			}
		}
	case "VP8L":
		// Lossless header: signature 0x2f at byte 20, followed by 28 bits of width-1 (14) and height-1 (14).
		if header[20] == 0x2f && len(header) >= 25 {
			bits := binary.LittleEndian.Uint32(header[21:25])
			w := int(bits&0x3fff) + 1
			h := int((bits>>14)&0x3fff) + 1
			if w > 0 && h > 0 {
				return w, h, true
			}
		}
	}
	return 0, 0, false
}

// decodeImageDataURLDimensions extracts pixel dimensions from a base64 image data URL without full decoding.
func decodeImageDataURLDimensions(dataURL string) (int, int, bool) {
	mimeType, b64Data, ok := ParseImageDataURL(dataURL)
	if !ok {
		return 0, 0, false
	}
	dec := base64.NewDecoder(base64.StdEncoding, strings.NewReader(b64Data))
	if strings.EqualFold(mimeType, "image/webp") {
		var hdr [32]byte
		n, _ := io.ReadFull(dec, hdr[:])
		return parseWebPDimensions(hdr[:n])
	}
	cfg, _, err := image.DecodeConfig(dec)
	if err != nil || cfg.Width <= 0 || cfg.Height <= 0 {
		return 0, 0, false
	}
	return cfg.Width, cfg.Height, true
}

// EstimateImageTokens estimates vision prompt tokens for a single attached image data URL
// based on its decoded resolution tier (falling back to encoded payload size if headers are unreadable).
func EstimateImageTokens(dataURL string) int {
	trimmed := strings.TrimSpace(dataURL)
	if trimmed == "" {
		return 0
	}
	if w, h, ok := decodeImageDataURLDimensions(trimmed); ok {
		maxEdge := max(w, h)
		switch {
		case maxEdge <= 512:
			return EstimatedImageTokens
		case maxEdge <= 1024:
			return estimatedImageTokensMedium
		case maxEdge <= 2048:
			return estimatedImageTokensHigh
		default:
			return estimatedImageTokensUltraHigh
		}
	}
	// Fallback tier by encoded size when image dimensions cannot be parsed.
	switch {
	case len(trimmed) < 256*1024:
		return EstimatedImageTokens
	case len(trimmed) < 1024*1024:
		return estimatedImageTokensMedium
	case len(trimmed) < 3*1024*1024:
		return estimatedImageTokensHigh
	default:
		return estimatedImageTokensUltraHigh
	}
}

// EstimateMessageImageTokens returns the total estimated vision tokens for all unique images in m.
func EstimateMessageImageTokens(m Message) int {
	urls := m.EffectiveImageDataURLs()
	if len(urls) == 0 {
		return 0
	}
	total := 0
	for _, u := range urls {
		total += EstimateImageTokens(u)
	}
	return total
}

// isKnownTextOnlyModel 识别明确已知不支持视觉输入的纯文本模型名称。
// 为避免误杀自定义多模态网关或新型号，仅对已知纯文本模型返回 true，未知模型默认放行。
func isKnownTextOnlyModel(modelName string) bool {
	normalized := NormalizeModelName(modelName)
	if normalized == "" {
		return false
	}

	// 明确多模态/视觉模型关键词优先放行，防止前缀误伤（如 deepseek-vl2、qwen-vl-max、glm-4v）
	visionIndicators := []string{
		"vision",
		"-vl",
		"_vl",
		"vl-",
		"omni",
		"4v",
		"4.5v",
		"pixtral",
		"llava",
		"minicpm-v",
		"internvl",
		"gpt-4o",
		"gpt-4.1",
		"gpt-4.5",
		"gpt-5",
		"gpt-4-turbo",
		"claude-3",
		"claude-4",
		"claude-sonnet-4",
		"claude-opus-4",
		"claude-haiku-4",
		"gemini-",
	}
	for _, kw := range visionIndicators {
		if strings.Contains(normalized, kw) {
			return false
		}
	}

	// 明确已知的纯文本模型前缀/名称
	textOnlyPrefixes := []string{
		"deepseek-chat",
		"deepseek-reasoner",
		"deepseek-coder",
		"deepseek-r1",
		"deepseek-v2",
		"deepseek-v3",
		"gpt-3.5",
		"o1-mini",
		"o3-mini",
		"text-embedding",
		"text-davinci",
		"davinci",
		"babbage",
		"qwen-turbo",
		"qwen-plus",
		"qwen-max",
		"qwen-long",
		"qwen2-",
		"qwen2.5-",
		"qwen3-",
		"qwq-",
		"glm-4-flash",
		"glm-4-air",
		"glm-4-plus",
		"glm-4-long",
		"glm-3",
		"yi-large",
		"yi-medium",
		"yi-spark",
		"moonshot-v1",
		"doubao-pro",
		"doubao-lite",
		"llama-3-",
		"llama-3.1-",
		"llama3-",
		"llama3.1-",
		"mistral-",
		"mixtral",
		"codestral",
		"claude-2",
		"claude-instant",
	}
	for _, prefix := range textOnlyPrefixes {
		if strings.HasPrefix(normalized, prefix) {
			return true
		}
	}
	return false
}

func visionTextOnlyModelError(modelName string) error {
	return apierror.BadRequest(
		"VISION_NOT_SUPPORTED",
		"当前选择的模型（"+strings.TrimSpace(modelName)+"）为纯文本模型，暂不支持图片识图，请在 AI 设置中切换至支持视觉能力的模型后重试。",
	)
}

// CheckVisionSupport verifies that the target AI provider for a multimodal request supports
// vision inputs, returning a clear Chinese error instead of silently dropping the image.
// 可选参数 model 用于在 BYOK 或指定模型场景下前置拦截明确已知的纯文本模型，保持对旧 4 参数调用向后兼容。
func (r *Registry) CheckVisionSupport(ctx context.Context, provider ProviderID, apiKey, baseURL string, model ...string) error {
	if r == nil {
		return apierror.BadRequest("VISION_NOT_SUPPORTED", "当前未配置支持图片识图的 AI 模型，请在 AI 设置中配置支持视觉能力的模型后重试。")
	}

	explicitModel := ""
	if len(model) > 0 {
		explicitModel = strings.TrimSpace(model[0])
	}

	if provider != "" {
		if norm, ok := NormalizeProviderID(string(provider)); ok {
			provider = norm
		}
		adapter := r.providers[provider]
		if adapter == nil || !adapter.Capabilities().Vision {
			return apierror.BadRequest("VISION_NOT_SUPPORTED", "当前选择的 AI 模型暂不支持图片识图，请在 AI 设置中切换至支持视觉能力的模型（如 OpenAI、Gemini、Anthropic 或兼容多模态接口）后重试。")
		}
		effectiveModel := explicitModel
		if effectiveModel == "" {
			effectiveModel = adapter.DefaultModel()
		}
		if isKnownTextOnlyModel(effectiveModel) {
			return visionTextOnlyModelError(effectiveModel)
		}
		return nil
	}

	// 内联 BYOK 凭据优先于学校/平台默认配置：对已知纯文本模型做前置拦截，对未知自定义多模态网关保持放行。
	if strings.TrimSpace(baseURL) != "" || strings.TrimSpace(apiKey) != "" {
		if explicitModel != "" {
			if isKnownTextOnlyModel(explicitModel) {
				return visionTextOnlyModelError(explicitModel)
			}
			return nil
		}
		if r.defaultProvider != ProviderMock {
			if adapter := r.providers[r.defaultProvider]; adapter != nil && isKnownTextOnlyModel(adapter.DefaultModel()) {
				return visionTextOnlyModelError(adapter.DefaultModel())
			}
		}
		return nil
	}

	// Auto-resolve: check school-level AI config first.
	if schoolCfg := r.resolveSchoolConfig(ctx); schoolCfg != nil && schoolCfg.Provider != "" {
		if adapter := r.providers[schoolCfg.Provider]; adapter != nil && adapter.Capabilities().Vision {
			effectiveModel := explicitModel
			if effectiveModel == "" {
				effectiveModel = strings.TrimSpace(schoolCfg.Model)
			}
			if effectiveModel == "" {
				effectiveModel = adapter.DefaultModel()
			}
			if isKnownTextOnlyModel(effectiveModel) {
				return visionTextOnlyModelError(effectiveModel)
			}
			return nil
		}
	}

	// Check server-configured active provider.
	active := r.GetActiveProviderID()
	if adapter := r.providers[active]; adapter != nil && adapter.Capabilities().Vision {
		effectiveModel := explicitModel
		if effectiveModel == "" {
			effectiveModel = adapter.DefaultModel()
		}
		if isKnownTextOnlyModel(effectiveModel) {
			return visionTextOnlyModelError(effectiveModel)
		}
		return nil
	}

	return apierror.BadRequest("VISION_NOT_SUPPORTED", "当前配置的 AI 模型暂不支持图片识图，请在 AI 设置中切换或配置支持视觉能力的模型（如 OpenAI、Gemini、Anthropic 或兼容多模态接口）后重试。")
}
