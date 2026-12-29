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
	"github.com/jiangfengwhu/TriEduOS/server/internal/imageutil"
)

// buildJPEGWithExifOrientationAndGPS constructs a valid JPEG with an APP1 EXIF segment
// containing Orientation (tag 0x0112) and a GPS/Device marker string.
func buildJPEGWithExifOrientationAndGPS(t *testing.T, w, h, orientation int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	// Paint left half red and right half blue (8x8 MCU-aligned to avoid JPEG 4:2:0 chroma bleed).
	for y := range h {
		for x := range w {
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

func makePNGChunkForTest(chunkType string, data []byte) []byte {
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

func makeJPEGSegmentForTest(marker byte, payload []byte) []byte {
	var buf bytes.Buffer
	buf.Write([]byte{0xFF, marker})
	_ = binary.Write(&buf, binary.BigEndian, uint16(len(payload)+2))
	buf.Write(payload)
	return buf.Bytes()
}

func TestStripJPEGMetadata_LosslessFastPathAndAllMetadataRemoved(t *testing.T) {
	baseJPEG := buildJPEGWithExifOrientationAndGPS(t, 32, 24, 1)

	// Inject APP0 (JFIF - must be kept), APP1 XMP, APP2 ICC, APP13 IPTC, COM, and trailing payload after EOI.
	var withAllMeta bytes.Buffer
	withAllMeta.Write(baseJPEG[:2]) // SOI
	withAllMeta.Write(makeJPEGSegmentForTest(0xE0, []byte("JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00")))
	withAllMeta.Write(makeJPEGSegmentForTest(0xE1, []byte("http://ns.adobe.com/xap/1.0/\x00<x:xmpmeta>SECRET_XMP_DATA</x:xmpmeta>")))
	withAllMeta.Write(makeJPEGSegmentForTest(0xE2, []byte("ICC_PROFILE\x00\x01\x01SECRET_ICC_PROFILE")))
	withAllMeta.Write(makeJPEGSegmentForTest(0xED, []byte("Photoshop 3.0\x008BIM_SECRET_IPTC_DATA")))
	withAllMeta.Write(makeJPEGSegmentForTest(0xFE, []byte("SECRET_JPEG_COMMENT")))
	withAllMeta.Write(baseJPEG[2:])
	withAllMeta.WriteString("TRAILING_SECRET_AFTER_EOI")

	cleaned, mimeType, err := SanitizeImageBytes(withAllMeta.Bytes(), "image/jpeg")
	if err != nil {
		t.Fatalf("SanitizeImageBytes(JPEG orient=1) failed: %v", err)
	}
	if mimeType != "image/jpeg" {
		t.Fatalf("expected image/jpeg, got %q", mimeType)
	}
	if !bytes.Contains(cleaned, []byte("JFIF\x00")) {
		t.Fatal("expected APP0 JFIF segment to be preserved")
	}
	for _, forbidden := range []string{
		"Exif",
		"GPS_LAT_39.9042",
		"iPhone16Pro",
		"SECRET_XMP_DATA",
		"SECRET_ICC_PROFILE",
		"SECRET_IPTC_DATA",
		"SECRET_JPEG_COMMENT",
		"TRAILING_SECRET_AFTER_EOI",
	} {
		if bytes.Contains(cleaned, []byte(forbidden)) {
			t.Fatalf("sanitized JPEG still contains metadata %q", forbidden)
		}
	}

	origImg, err := jpeg.Decode(bytes.NewReader(baseJPEG))
	if err != nil {
		t.Fatalf("decode original JPEG: %v", err)
	}
	cleanImg, err := jpeg.Decode(bytes.NewReader(cleaned))
	if err != nil {
		t.Fatalf("decode sanitized JPEG: %v", err)
	}
	if origImg.Bounds() != cleanImg.Bounds() {
		t.Fatalf("bounds mismatch: orig=%v clean=%v", origImg.Bounds(), cleanImg.Bounds())
	}
	// Lossless container stripping preserves exact decoded pixels.
	for y := 0; y < origImg.Bounds().Dy(); y++ {
		for x := 0; x < origImg.Bounds().Dx(); x++ {
			if origImg.At(x, y) != cleanImg.At(x, y) {
				t.Fatalf("pixel mismatch at (%d,%d): orig=%v clean=%v", x, y, origImg.At(x, y), cleanImg.At(x, y))
			}
		}
	}
}

func TestStripPNGMetadata_KeepsSafeDisplayChunksAndStripsAllMetadata(t *testing.T) {
	img := image.NewNRGBA(image.Rect(0, 0, 16, 12))
	for y := range 12 {
		for x := range 16 {
			img.SetNRGBA(x, y, color.NRGBA{R: uint8(x * 15), G: uint8(y * 20), B: 90, A: 255})
		}
	}
	var base bytes.Buffer
	if err := png.Encode(&base, img); err != nil {
		t.Fatalf("png.Encode: %v", err)
	}
	raw := base.Bytes()

	// Locate end of IHDR (8 signature + 4 len + 4 type + 13 data + 4 crc = 33).
	ihdrEnd := 33
	iendOffset := len(raw) - 12

	var withMeta bytes.Buffer
	withMeta.Write(raw[:ihdrEnd])
	// Safe display ancillary chunks (must be kept).
	withMeta.Write(makePNGChunkForTest("sRGB", []byte{0}))
	withMeta.Write(makePNGChunkForTest("gAMA", []byte{0x00, 0x00, 0xB1, 0x8F}))
	// Metadata chunks (must be stripped).
	withMeta.Write(makePNGChunkForTest("iCCP", []byte("ICC\x00\x00SECRET_ICC")))
	withMeta.Write(makePNGChunkForTest("pHYs", []byte{0, 0, 0x0B, 0x13, 0, 0, 0x0B, 0x13, 1}))
	withMeta.Write(makePNGChunkForTest("tIME", []byte{0x07, 0xEA, 12, 27, 8, 30, 0}))
	withMeta.Write(raw[ihdrEnd:iendOffset])
	withMeta.Write(makePNGChunkForTest("tEXt", []byte("Author\x00SECRET_TEXT_GPS")))
	withMeta.Write(makePNGChunkForTest("zTXt", []byte("Software\x00\x00SECRET_ZTXT")))
	withMeta.Write(makePNGChunkForTest("iTXt", []byte("Comment\x00\x00\x00\x00\x00SECRET_ITXT")))
	withMeta.Write(makePNGChunkForTest("eXIf", []byte("II*\x00SECRET_PNG_EXIF")))
	withMeta.Write(raw[iendOffset:])
	withMeta.WriteString("TRAILING_AFTER_IEND")

	cleaned, mimeType, err := SanitizeImageBytes(withMeta.Bytes(), "image/png")
	if err != nil {
		t.Fatalf("SanitizeImageBytes(PNG) failed: %v", err)
	}
	if mimeType != "image/png" {
		t.Fatalf("expected image/png, got %q", mimeType)
	}
	for _, kept := range []string{"IHDR", "sRGB", "gAMA", "IDAT", "IEND"} {
		if !bytes.Contains(cleaned, []byte(kept)) {
			t.Fatalf("expected safe PNG chunk %q to be preserved", kept)
		}
	}
	for _, forbidden := range []string{
		"iCCP", "pHYs", "tIME", "tEXt", "zTXt", "iTXt", "eXIf",
		"SECRET_ICC", "SECRET_TEXT_GPS", "SECRET_ZTXT", "SECRET_ITXT", "SECRET_PNG_EXIF",
		"TRAILING_AFTER_IEND",
	} {
		if bytes.Contains(cleaned, []byte(forbidden)) {
			t.Fatalf("sanitized PNG still contains metadata %q", forbidden)
		}
	}

	decoded, err := png.Decode(bytes.NewReader(cleaned))
	if err != nil {
		t.Fatalf("png.Decode(cleaned) failed: %v", err)
	}
	if decoded.Bounds().Dx() != 16 || decoded.Bounds().Dy() != 12 {
		t.Fatalf("expected 16x12 PNG, got %v", decoded.Bounds())
	}
	for y := range 12 {
		for x := range 16 {
			r1, g1, b1, a1 := decoded.At(x, y).RGBA()
			r2, g2, b2, a2 := img.At(x, y).RGBA()
			if r1 != r2 || g1 != g2 || b1 != b2 || a1 != a2 {
				t.Fatalf("pixel mismatch at (%d,%d): got (%d,%d,%d,%d) want (%d,%d,%d,%d)", x, y, r1, g1, b1, a1, r2, g2, b2, a2)
			}
		}
	}
}

func TestStripContainers_RejectsTruncatedAndMalformedInputs(t *testing.T) {
	validJPEG := buildJPEGWithExifOrientationAndGPS(t, 16, 16, 1)
	validPNG := buildPNGWithMetadataChunks(t, 8, 8)

	malformedJPEGs := []struct {
		name string
		data []byte
	}{
		{"truncated_before_eoi", validJPEG[:len(validJPEG)-4]},
		{"missing_eoi_truncated_scan", validJPEG[:len(validJPEG)-2]},
		{"bad_segment_length_overflow", []byte{0xFF, 0xD8, 0xFF, 0xE0, 0xFF, 0xFF, 0x00, 0x00}},
		{"bad_segment_length_lt2", []byte{0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x01, 0xFF, 0xD9}},
		{"missing_sof_and_sos", []byte{0xFF, 0xD8, 0xFF, 0xD9}},
		{"sos_before_sof", []byte{0xFF, 0xD8, 0xFF, 0xDA, 0x00, 0x02, 0x00, 0xFF, 0xD9}},
		{"non_ff_alignment", []byte{0xFF, 0xD8, 0x00, 0x01, 0xFF, 0xD9}},
	}
	for _, tc := range malformedJPEGs {
		t.Run("JPEG_"+tc.name, func(t *testing.T) {
			if _, err := imageutil.StripJPEGMetadata(tc.data); err == nil {
				t.Fatalf("expected error from imageutil.StripJPEGMetadata(%s), got nil", tc.name)
			}
			_, _, err := SanitizeImageBytes(tc.data, "image/jpeg")
			appErr, ok := errors.AsType[*apierror.AppError](err)
			if !ok || appErr.Status != http.StatusBadRequest || appErr.Code != "INVALID_IMAGE_FORMAT" {
				t.Fatalf("expected 400 INVALID_IMAGE_FORMAT for %s, got %v", tc.name, err)
			}
		})
	}

	// Build malformed PNGs.
	noIEND := validPNG[:len(validPNG)-12]
	truncatedChunk := validPNG[:len(validPNG)-6]
	noIDAT := append(append([]byte(nil), validPNG[:33]...), makePNGChunkForTest("IEND", nil)...)
	nonEmptyIEND := append(append([]byte(nil), validPNG[:len(validPNG)-12]...), makePNGChunkForTest("IEND", []byte{1})...)
	unknownCritical := append(append(append([]byte(nil), validPNG[:33]...), makePNGChunkForTest("XCRIT"[:4], []byte{1, 2})...), validPNG[33:]...)
	overflowChunkLen := append(append([]byte(nil), validPNG[:33]...), []byte{0x80, 0x00, 0x00, 0x01, 't', 'E', 'X', 't', 0, 0, 0, 0}...)

	malformedPNGs := []struct {
		name string
		data []byte
	}{
		{"missing_iend", noIEND},
		{"truncated_chunk", truncatedChunk},
		{"missing_idat", noIDAT},
		{"non_empty_iend", nonEmptyIEND},
		{"unknown_critical_chunk", unknownCritical},
		{"overflow_chunk_len", overflowChunkLen},
	}
	for _, tc := range malformedPNGs {
		t.Run("PNG_"+tc.name, func(t *testing.T) {
			if _, err := imageutil.StripPNGMetadata(tc.data); err == nil {
				t.Fatalf("expected error from imageutil.StripPNGMetadata(%s), got nil", tc.name)
			}
			_, _, err := SanitizeImageBytes(tc.data, "image/png")
			appErr, ok := errors.AsType[*apierror.AppError](err)
			if !ok || appErr.Status != http.StatusBadRequest || appErr.Code != "INVALID_IMAGE_FORMAT" {
				t.Fatalf("expected 400 INVALID_IMAGE_FORMAT for %s, got %v", tc.name, err)
			}
		})
	}
}

func referenceOrientPixel(w, h, x, y, orientation int) (dx, dy int) {
	switch orientation {
	case 2:
		return w - 1 - x, y
	case 3:
		return w - 1 - x, h - 1 - y
	case 4:
		return x, h - 1 - y
	case 5:
		return y, x
	case 6:
		return h - 1 - y, x
	case 7:
		return h - 1 - y, w - 1 - x
	case 8:
		return y, w - 1 - x
	default:
		return x, y
	}
}

func TestApplyExifOrientation_AllOrientationsAndConcreteTypes(t *testing.T) {
	// Test all orientations 2..8 for *image.Gray, *image.NRGBA, *image.RGBA, and all 6 *image.YCbCr subsample ratios.
	t.Run("Gray_NRGBA_RGBA", func(t *testing.T) {
		w, h := 11, 7 // odd dimensions
		gray := image.NewGray(image.Rect(0, 0, w, h))
		nrgba := image.NewNRGBA(image.Rect(0, 0, w, h))
		rgba := image.NewRGBA(image.Rect(0, 0, w, h))
		for y := range h {
			for x := range w {
				v := uint8((y*w + x) & 0xFF)
				gray.SetGray(x, y, color.Gray{Y: v})
				nrgba.SetNRGBA(x, y, color.NRGBA{R: v, G: uint8(x * 17), B: uint8(y * 23), A: 200})
				rgba.SetRGBA(x, y, color.RGBA{R: v, G: uint8(x * 13), B: uint8(y * 19), A: 255})
			}
		}

		for orient := 2; orient <= 8; orient++ {
			outGray := imageutil.ApplyExifOrientation(gray, orient)
			if _, ok := outGray.(*image.Gray); !ok {
				t.Fatalf("orient=%d: expected *image.Gray, got %T", orient, outGray)
			}
			outNRGBA := imageutil.ApplyExifOrientation(nrgba, orient)
			if _, ok := outNRGBA.(*image.NRGBA); !ok {
				t.Fatalf("orient=%d: expected *image.NRGBA, got %T", orient, outNRGBA)
			}
			outRGBA := imageutil.ApplyExifOrientation(rgba, orient)
			if _, ok := outRGBA.(*image.RGBA); !ok {
				t.Fatalf("orient=%d: expected *image.RGBA, got %T", orient, outRGBA)
			}

			for y := range h {
				for x := range w {
					dx, dy := referenceOrientPixel(w, h, x, y, orient)
					if outGray.At(dx, dy) != gray.At(x, y) {
						t.Fatalf("Gray orient=%d mismatch at (%d,%d)->(%d,%d)", orient, x, y, dx, dy)
					}
					if outNRGBA.At(dx, dy) != nrgba.At(x, y) {
						t.Fatalf("NRGBA orient=%d mismatch at (%d,%d)->(%d,%d)", orient, x, y, dx, dy)
					}
					if outRGBA.At(dx, dy) != rgba.At(x, y) {
						t.Fatalf("RGBA orient=%d mismatch at (%d,%d)->(%d,%d)", orient, x, y, dx, dy)
					}
				}
			}
		}
	})

	ratios := []struct {
		name  string
		ratio image.YCbCrSubsampleRatio
		w, h  int
	}{
		{"444_odd", image.YCbCrSubsampleRatio444, 11, 7},
		{"422_even", image.YCbCrSubsampleRatio422, 12, 8},
		{"422_odd", image.YCbCrSubsampleRatio422, 11, 7},
		{"420_even", image.YCbCrSubsampleRatio420, 12, 8},
		{"420_odd", image.YCbCrSubsampleRatio420, 11, 7},
		{"440_even", image.YCbCrSubsampleRatio440, 12, 8},
		{"411_even", image.YCbCrSubsampleRatio411, 16, 8},
		{"410_even", image.YCbCrSubsampleRatio410, 16, 8},
	}

	for _, rc := range ratios {
		t.Run("YCbCr_"+rc.name, func(t *testing.T) {
			src := image.NewYCbCr(image.Rect(0, 0, rc.w, rc.h), rc.ratio)
			for y := 0; y < rc.h; y++ {
				for x := 0; x < rc.w; x++ {
					src.Y[src.YOffset(x, y)] = uint8((y*rc.w + x) & 0xFF)
				}
			}
			// Fill distinct chroma values per 4x2 block so subsampling alignments are testable.
			for y := 0; y < rc.h; y++ {
				for x := 0; x < rc.w; x++ {
					ci := src.COffset(x, y)
					src.Cb[ci] = uint8(60 + (x/4)*20)
					src.Cr[ci] = uint8(90 + (y/2)*25)
				}
			}

			for orient := 2; orient <= 8; orient++ {
				out := imageutil.ApplyExifOrientation(src, orient)
				dst, ok := out.(*image.YCbCr)
				if !ok {
					t.Fatalf("ratio=%s orient=%d: expected *image.YCbCr, got %T", rc.name, orient, out)
				}
				expW, expH := rc.w, rc.h
				if orient >= 5 && orient <= 8 {
					expW, expH = rc.h, rc.w
				}
				if dst.Bounds().Dx() != expW || dst.Bounds().Dy() != expH {
					t.Fatalf("ratio=%s orient=%d: expected %dx%d, got %v", rc.name, orient, expW, expH, dst.Bounds())
				}
				// Luma must match pixel-for-pixel for every ratio and odd/even dimension.
				for y := 0; y < rc.h; y++ {
					for x := 0; x < rc.w; x++ {
						dx, dy := referenceOrientPixel(rc.w, rc.h, x, y, orient)
						if dst.Y[dst.YOffset(dx, dy)] != src.Y[src.YOffset(x, y)] {
							t.Fatalf("ratio=%s orient=%d Y mismatch at (%d,%d)->(%d,%d)", rc.name, orient, x, y, dx, dy)
						}
					}
				}
				// Verify even-dimension chroma matches exactly.
				if rc.w%4 == 0 && rc.h%2 == 0 {
					for y := 0; y < rc.h; y++ {
						for x := 0; x < rc.w; x++ {
							dx, dy := referenceOrientPixel(rc.w, rc.h, x, y, orient)
							dci := dst.COffset(dx, dy)
							sci := src.COffset(x, y)
							if dst.Cb[dci] != src.Cb[sci] || dst.Cr[dci] != src.Cr[sci] {
								t.Fatalf("ratio=%s orient=%d chroma mismatch at (%d,%d)->(%d,%d)", rc.name, orient, x, y, dx, dy)
							}
						}
					}
				}
			}
		})
	}

	// End-to-end JPEG orientation 2..8 sanitization test.
	t.Run("JPEG_EndToEnd_Orientations_2_to_8", func(t *testing.T) {
		for orient := 2; orient <= 8; orient++ {
			rawJPEG := buildJPEGWithExifOrientationAndGPS(t, 16, 8, orient)
			cleaned, mimeType, err := SanitizeImageBytes(rawJPEG, "image/jpeg")
			if err != nil || mimeType != "image/jpeg" {
				t.Fatalf("orient=%d: SanitizeImageBytes failed: mime=%q err=%v", orient, mimeType, err)
			}
			if bytes.Contains(cleaned, []byte("GPS_LAT_39.9042")) || bytes.Contains(cleaned, []byte{0xFF, 0xE1}) {
				t.Fatalf("orient=%d: sanitized JPEG still contains EXIF/GPS", orient)
			}
			decoded, err := jpeg.Decode(bytes.NewReader(cleaned))
			if err != nil {
				t.Fatalf("orient=%d: jpeg.Decode failed: %v", orient, err)
			}
			expW, expH := 16, 8
			if orient >= 5 && orient <= 8 {
				expW, expH = 8, 16
			}
			if decoded.Bounds().Dx() != expW || decoded.Bounds().Dy() != expH {
				t.Fatalf("orient=%d: expected %dx%d, got %dx%d", orient, expW, expH, decoded.Bounds().Dx(), decoded.Bounds().Dy())
			}
		}
	})
}

func TestSanitizeImageDataURL_HandlesEmbeddedCRLF(t *testing.T) {
	rawPNG := buildPNGWithMetadataChunks(t, 4, 4)
	b64 := base64.StdEncoding.EncodeToString(rawPNG)
	// Insert CRLF line breaks in the middle of base64 payload.
	withCRLF := "data:image/png;base64," + b64[:16] + "\r\n" + b64[16:32] + "\n" + b64[32:]
	cleanedURL, err := SanitizeImageDataURL(withCRLF)
	if err != nil {
		t.Fatalf("SanitizeImageDataURL with CRLF failed: %v", err)
	}
	if !strings.HasPrefix(cleanedURL, "data:image/png;base64,") {
		t.Fatalf("unexpected cleaned data URL prefix: %q", cleanedURL[:min(len(cleanedURL), 32)])
	}
	if strings.ContainsAny(cleanedURL, "\r\n") {
		t.Fatal("cleaned data URL should not contain CR/LF")
	}
}
