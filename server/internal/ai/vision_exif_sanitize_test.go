package ai

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"hash/crc32"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"net/http"
	"strings"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
)

// buildJPEGWithExifOrientationAndGPS constructs a valid JPEG with an APP1 EXIF segment
// containing Orientation (tag 0x0112) and a GPS/Device marker string.
func buildJPEGWithExifOrientationAndGPS(t *testing.T, w, h, orientation int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	// Paint left half red and right half blue (8x8 MCU-aligned to avoid JPEG 4:2:0 chroma bleed).
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			if x < w/2 {
				img.Set(x, y, color.RGBA{R: 230, G: 20, B: 20, A: 255})
			} else {
				img.Set(x, y, color.RGBA{R: 20, G: 20, B: 230, A: 255})
			}
		}
	}

	var base bytes.Buffer
	if err := jpeg.Encode(&base, img, &jpeg.Options{Quality: 95}); err != nil {
		t.Fatalf("jpeg.Encode: %v", err)
	}
	raw := base.Bytes()

	// Build minimal little-endian TIFF header + IFD0 with 1 Orientation entry + trailing GPS string.
	var tiff bytes.Buffer
	tiff.WriteString("II")
	_ = binary.Write(&tiff, binary.LittleEndian, uint16(42))
	_ = binary.Write(&tiff, binary.LittleEndian, uint32(8)) // IFD0 offset
	_ = binary.Write(&tiff, binary.LittleEndian, uint16(1)) // 1 entry
	// Tag 0x0112 (Orientation), Type 3 (SHORT), Count 1, Value = orientation
	_ = binary.Write(&tiff, binary.LittleEndian, uint16(0x0112))
	_ = binary.Write(&tiff, binary.LittleEndian, uint16(3))
	_ = binary.Write(&tiff, binary.LittleEndian, uint32(1))
	_ = binary.Write(&tiff, binary.LittleEndian, uint16(orientation))
	_ = binary.Write(&tiff, binary.LittleEndian, uint16(0))
	_ = binary.Write(&tiff, binary.LittleEndian, uint32(0)) // next IFD offset
	tiff.WriteString("GPS_LAT_39.9042_LON_116.4074_iPhone16Pro")

	app1Payload := append([]byte("Exif\x00\x00"), tiff.Bytes()...)
	var out bytes.Buffer
	out.Write(raw[:2]) // SOI 0xFF 0xD8
	out.Write([]byte{0xFF, 0xE1})
	_ = binary.Write(&out, binary.BigEndian, uint16(len(app1Payload)+2))
	out.Write(app1Payload)
	out.Write(raw[2:])
	return out.Bytes()
}

// buildPNGWithMetadataChunks constructs a valid PNG and injects tEXt, iTXt, and eXIf chunks.
func buildPNGWithMetadataChunks(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	img.Set(0, 0, color.RGBA{R: 12, G: 180, B: 45, A: 255})
	var base bytes.Buffer
	if err := png.Encode(&base, img); err != nil {
		t.Fatalf("png.Encode: %v", err)
	}
	raw := base.Bytes()

	makeChunk := func(chunkType string, data []byte) []byte {
		var buf bytes.Buffer
		_ = binary.Write(&buf, binary.BigEndian, uint32(len(data)))
		buf.WriteString(chunkType)
		buf.Write(data)
		crc := crc32.NewIEEE()
		_, _ = crc.Write([]byte(chunkType))
		_, _ = crc.Write(data)
		_ = binary.Write(&buf, binary.BigEndian, crc.Sum32())
		return buf.Bytes()
	}

	// Insert metadata chunks right before IEND (last 12 bytes).
	iendOffset := len(raw) - 12
	var out bytes.Buffer
	out.Write(raw[:iendOffset])
	out.Write(makeChunk("tEXt", []byte("Author\x00HomeGPS_31.2304_121.4737")))
	out.Write(makeChunk("iTXt", []byte("Comment\x00\x00\x00\x00\x00Device_iPhone_16")))
	out.Write(makeChunk("eXIf", []byte("II*\x00GPS_SECRET_LOCATION")))
	out.Write(raw[iendOffset:])
	return out.Bytes()
}

// buildWebPWithMetadataChunks constructs a valid VP8X WebP RIFF container containing
// ICCP, VP8L image data, EXIF, and XMP chunks.
func buildWebPWithMetadataChunks(t *testing.T, w, h int) []byte {
	t.Helper()
	writeChunk := func(dst *bytes.Buffer, fourCC string, payload []byte) {
		dst.WriteString(fourCC)
		var sz [4]byte
		binary.LittleEndian.PutUint32(sz[:], uint32(len(payload)))
		dst.Write(sz[:])
		dst.Write(payload)
		if len(payload)%2 == 1 {
			dst.WriteByte(0)
		}
	}

	var body bytes.Buffer
	// VP8X chunk (10 bytes): flags = ICCP(0x20) | EXIF(0x08) | XMP(0x04) = 0x2C
	vp8x := make([]byte, 10)
	vp8x[0] = 0x20 | 0x08 | 0x04
	wMinus1 := w - 1
	hMinus1 := h - 1
	vp8x[4] = byte(wMinus1 & 0xff)
	vp8x[5] = byte((wMinus1 >> 8) & 0xff)
	vp8x[6] = byte((wMinus1 >> 16) & 0xff)
	vp8x[7] = byte(hMinus1 & 0xff)
	vp8x[8] = byte((hMinus1 >> 8) & 0xff)
	vp8x[9] = byte((hMinus1 >> 16) & 0xff)
	writeChunk(&body, "VP8X", vp8x)
	writeChunk(&body, "ICCP", []byte("FAKE_ICC_PROFILE_DATA"))
	// Minimal VP8  payload from testSampleWEBPDataURL
	_, sampleB64, _ := ParseImageDataURL(testSampleWEBPDataURL)
	sampleBytes, _ := base64.StdEncoding.DecodeString(sampleB64)
	vp8ChunkSize := int(binary.LittleEndian.Uint32(sampleBytes[16:20]))
	writeChunk(&body, "VP8 ", sampleBytes[20:20+vp8ChunkSize])
	writeChunk(&body, "EXIF", []byte("Exif\x00\x00GPS_HOME_30.5928_114.3055"))
	writeChunk(&body, "XMP ", []byte("<x:xmpmeta>iPhone16_HomeLocation</x:xmpmeta>"))

	out := make([]byte, 12+body.Len())
	copy(out[0:4], "RIFF")
	binary.LittleEndian.PutUint32(out[4:8], uint32(4+body.Len()))
	copy(out[8:12], "WEBP")
	copy(out[12:], body.Bytes())
	return out
}

func TestSanitizeImageDataURL_StripsMetadataAndFixesOrientation(t *testing.T) {
	t.Run("JPEG strips EXIF/GPS and corrects Orientation=6 rotation", func(t *testing.T) {
		rawJPEG := buildJPEGWithExifOrientationAndGPS(t, 16, 8, 6)
		if !bytes.Contains(rawJPEG, []byte("GPS_LAT_39.9042")) {
			t.Fatal("test fixture missing GPS metadata")
		}
		dataURL := "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(rawJPEG)

		cleanedURL, err := ValidateChatImageDataURL(dataURL)
		if err != nil {
			t.Fatalf("ValidateChatImageDataURL(JPEG) failed: %v", err)
		}
		mimeType, b64, ok := ParseImageDataURL(cleanedURL)
		if !ok || mimeType != "image/jpeg" {
			t.Fatalf("expected image/jpeg data URL, got mime=%q ok=%v", mimeType, ok)
		}
		cleanedBytes, err := base64.StdEncoding.DecodeString(b64)
		if err != nil {
			t.Fatalf("base64 decode failed: %v", err)
		}
		for _, forbidden := range []string{"Exif", "GPS_LAT_39.9042", "iPhone16Pro"} {
			if bytes.Contains(cleanedBytes, []byte(forbidden)) {
				t.Fatalf("sanitized JPEG still contains metadata %q", forbidden)
			}
		}
		if bytes.Contains(cleanedBytes, []byte{0xFF, 0xE1}) {
			t.Fatal("sanitized JPEG still contains APP1 marker 0xFFE1")
		}
		decoded, err := jpeg.Decode(bytes.NewReader(cleanedBytes))
		if err != nil {
			t.Fatalf("sanitized JPEG failed to decode: %v", err)
		}
		// Orientation=6 rotates 16x8 -> 8x16 (width=8, height=16).
		if decoded.Bounds().Dx() != 8 || decoded.Bounds().Dy() != 16 {
			t.Fatalf("expected rotated 8x16 dimensions, got %dx%d", decoded.Bounds().Dx(), decoded.Bounds().Dy())
		}
		// Original left half (red) rotates 90 CW to top half; right half (blue) rotates to bottom half.
		r, g, b, _ := decoded.At(4, 3).RGBA()
		if r>>8 < 180 || g>>8 > 60 || b>>8 > 60 {
			t.Fatalf("expected rotated red pixel in top half at (4,3), got RGB=(%d,%d,%d)", r>>8, g>>8, b>>8)
		}
		r2, g2, b2, _ := decoded.At(4, 12).RGBA()
		if b2>>8 < 180 || r2>>8 > 60 || g2>>8 > 60 {
			t.Fatalf("expected rotated blue pixel in bottom half at (4,12), got RGB=(%d,%d,%d)", r2>>8, g2>>8, b2>>8)
		}
	})

	t.Run("PNG strips tEXt/iTXt/eXIf metadata chunks", func(t *testing.T) {
		rawPNG := buildPNGWithMetadataChunks(t, 3, 2)
		if !bytes.Contains(rawPNG, []byte("HomeGPS_31.2304")) || !bytes.Contains(rawPNG, []byte("eXIf")) {
			t.Fatal("test fixture missing PNG metadata")
		}
		dataURL := "data:image/png;base64," + base64.StdEncoding.EncodeToString(rawPNG)

		cleanedURL, err := ValidateChatImageDataURL(dataURL)
		if err != nil {
			t.Fatalf("ValidateChatImageDataURL(PNG) failed: %v", err)
		}
		mimeType, b64, ok := ParseImageDataURL(cleanedURL)
		if !ok || mimeType != "image/png" {
			t.Fatalf("expected image/png data URL, got mime=%q ok=%v", mimeType, ok)
		}
		cleanedBytes, err := base64.StdEncoding.DecodeString(b64)
		if err != nil {
			t.Fatalf("base64 decode failed: %v", err)
		}
		for _, forbidden := range []string{"tEXt", "iTXt", "zTXt", "eXIf", "HomeGPS_31.2304", "Device_iPhone_16", "GPS_SECRET_LOCATION"} {
			if bytes.Contains(cleanedBytes, []byte(forbidden)) {
				t.Fatalf("sanitized PNG still contains metadata %q", forbidden)
			}
		}
		decoded, err := png.Decode(bytes.NewReader(cleanedBytes))
		if err != nil {
			t.Fatalf("sanitized PNG failed to decode: %v", err)
		}
		if decoded.Bounds().Dx() != 3 || decoded.Bounds().Dy() != 2 {
			t.Fatalf("expected 3x2 PNG, got %dx%d", decoded.Bounds().Dx(), decoded.Bounds().Dy())
		}
	})

	t.Run("WebP strips EXIF/XMP/ICCP chunks and clears VP8X flags", func(t *testing.T) {
		rawWebP := buildWebPWithMetadataChunks(t, 13, 7)
		if !bytes.Contains(rawWebP, []byte("GPS_HOME_30.5928")) || !bytes.Contains(rawWebP, []byte("XMP ")) {
			t.Fatal("test fixture missing WebP metadata")
		}
		dataURL := "data:image/webp;base64," + base64.StdEncoding.EncodeToString(rawWebP)

		cleanedURL, err := ValidateChatImageDataURL(dataURL)
		if err != nil {
			t.Fatalf("ValidateChatImageDataURL(WebP) failed: %v", err)
		}
		mimeType, b64, ok := ParseImageDataURL(cleanedURL)
		if !ok || mimeType != "image/webp" {
			t.Fatalf("expected image/webp data URL, got mime=%q ok=%v", mimeType, ok)
		}
		cleanedBytes, err := base64.StdEncoding.DecodeString(b64)
		if err != nil {
			t.Fatalf("base64 decode failed: %v", err)
		}
		for _, forbidden := range []string{"EXIF", "XMP ", "ICCP", "GPS_HOME_30.5928", "iPhone16_HomeLocation", "FAKE_ICC_PROFILE_DATA"} {
			if bytes.Contains(cleanedBytes, []byte(forbidden)) {
				t.Fatalf("sanitized WebP still contains metadata %q", forbidden)
			}
		}
		// Verify RIFF size header matches exact payload length.
		riffSize := int(binary.LittleEndian.Uint32(cleanedBytes[4:8]))
		if riffSize != len(cleanedBytes)-8 {
			t.Fatalf("expected RIFF size %d, got %d", len(cleanedBytes)-8, riffSize)
		}
		// Verify VP8X flags cleared (0x20|0x08|0x04).
		if string(cleanedBytes[12:16]) != "VP8X" {
			t.Fatalf("expected VP8X chunk first, got %q", string(cleanedBytes[12:16]))
		}
		if cleanedBytes[20]&(0x20|0x08|0x04) != 0 {
			t.Fatalf("expected VP8X ICCP/EXIF/XMP flags cleared, got 0x%02x", cleanedBytes[20])
		}
		// Verify odd dimensions parse accurately.
		w, h, ok := parseWebPDimensions(cleanedBytes)
		if !ok || w != 13 || h != 7 {
			t.Fatalf("expected 13x7 WebP dimensions, got %dx%d ok=%v", w, h, ok)
		}
	})

	t.Run("Rejects corrupted images and decompression bombs with INVALID_IMAGE_FORMAT", func(t *testing.T) {
		corrupted := []string{
			"data:image/jpeg;base64," + base64.StdEncoding.EncodeToString([]byte{0xFF, 0xD8, 0xFF, 0xE0, 0x00}),
			"data:image/png;base64," + base64.StdEncoding.EncodeToString([]byte{0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A}),
			"data:image/webp;base64," + base64.StdEncoding.EncodeToString([]byte("RIFF\x10\x00\x00\x00WEBPVP8 \x99\x00\x00\x00")),
		}
		for _, bad := range corrupted {
			_, err := SanitizeImageDataURL(bad)
			appErr, ok := errors.AsType[*apierror.AppError](err)
			if !ok || appErr.Status != http.StatusBadRequest || appErr.Code != "INVALID_IMAGE_FORMAT" {
				t.Fatalf("expected 400 INVALID_IMAGE_FORMAT for corrupted image %q, got %v", bad[:min(len(bad), 40)], err)
			}
		}

		// Decompression bomb: PNG IHDR claiming 20000x20000 pixels.
		var bomb bytes.Buffer
		bomb.Write([]byte{0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A})
		var ihdr bytes.Buffer
		_ = binary.Write(&ihdr, binary.BigEndian, uint32(20000))
		_ = binary.Write(&ihdr, binary.BigEndian, uint32(20000))
		ihdr.Write([]byte{8, 2, 0, 0, 0})
		_ = binary.Write(&bomb, binary.BigEndian, uint32(ihdr.Len()))
		bomb.WriteString("IHDR")
		bomb.Write(ihdr.Bytes())
		crc := crc32.NewIEEE()
		_, _ = crc.Write([]byte("IHDR"))
		_, _ = crc.Write(ihdr.Bytes())
		_ = binary.Write(&bomb, binary.BigEndian, crc.Sum32())

		_, _, err := SanitizeImageBytes(bomb.Bytes(), "image/png")
		appErr, ok := errors.AsType[*apierror.AppError](err)
		if !ok || appErr.Status != http.StatusBadRequest || appErr.Code != "INVALID_IMAGE_FORMAT" {
			t.Fatalf("expected 400 INVALID_IMAGE_FORMAT for decompression bomb, got %v", err)
		}
		if strings.TrimSpace(appErr.Message) == "" {
			t.Fatal("expected non-empty error message")
		}
	})
}
