package ai

import (
	"bytes"
	"encoding/base64"
	"image/jpeg"
	"image/png"
	"testing"
)

func TestBuildImageThumbnailDataURL_StripsMetadataOnSmallJPEGAndPNGAndWebP(t *testing.T) {
	t.Run("small JPEG (<=640x640, <=120KB) strips EXIF/GPS and corrects orientation", func(t *testing.T) {
		rawJPEG := buildJPEGWithExifOrientationAndGPS(t, 16, 8, 6)
		dataURL := "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(rawJPEG)

		thumbURL, mimeType, ok := BuildImageThumbnailDataURL(dataURL, MaxPersistedThumbnailEdge, MaxPersistedThumbnailBytes)
		if !ok {
			t.Fatal("expected BuildImageThumbnailDataURL(small JPEG) to succeed")
		}
		if mimeType != "image/jpeg" {
			t.Fatalf("expected image/jpeg, got %q", mimeType)
		}
		_, b64, parsed := ParseImageDataURL(thumbURL)
		if !parsed {
			t.Fatalf("invalid thumbnail data URL: %q", thumbURL[:min(40, len(thumbURL))])
		}
		outBytes, err := base64.StdEncoding.DecodeString(b64)
		if err != nil {
			t.Fatalf("decode thumbnail base64: %v", err)
		}
		for _, forbidden := range []string{"Exif", "GPS_LAT_39.9042", "iPhone16Pro"} {
			if bytes.Contains(outBytes, []byte(forbidden)) {
				t.Fatalf("small JPEG thumbnail still contains %q", forbidden)
			}
		}
		if bytes.Contains(outBytes, []byte{0xFF, 0xE1}) {
			t.Fatal("small JPEG thumbnail still contains APP1 marker 0xFFE1")
		}
		decoded, err := jpeg.Decode(bytes.NewReader(outBytes))
		if err != nil {
			t.Fatalf("small JPEG thumbnail is not readable: %v", err)
		}
		if decoded.Bounds().Dx() != 8 || decoded.Bounds().Dy() != 16 {
			t.Fatalf("expected rotated 8x16 JPEG thumbnail, got %dx%d", decoded.Bounds().Dx(), decoded.Bounds().Dy())
		}
	})

	t.Run("small PNG (<=640x640, <=120KB) strips eXIf/tEXt/iTXt", func(t *testing.T) {
		rawPNG := buildPNGWithMetadataChunks(t, 32, 24)
		dataURL := "data:image/png;base64," + base64.StdEncoding.EncodeToString(rawPNG)

		thumbURL, mimeType, ok := BuildImageThumbnailDataURL(dataURL, MaxPersistedThumbnailEdge, MaxPersistedThumbnailBytes)
		if !ok {
			t.Fatal("expected BuildImageThumbnailDataURL(small PNG) to succeed")
		}
		if mimeType != "image/png" {
			t.Fatalf("expected image/png, got %q", mimeType)
		}
		_, b64, parsed := ParseImageDataURL(thumbURL)
		if !parsed {
			t.Fatal("failed to parse PNG thumbnail data URL")
		}
		outBytes, err := base64.StdEncoding.DecodeString(b64)
		if err != nil {
			t.Fatalf("decode PNG thumbnail base64: %v", err)
		}
		for _, forbidden := range []string{"eXIf", "tEXt", "iTXt", "HomeGPS_31.2304", "GPS_SECRET_LOCATION", "Device_iPhone_16"} {
			if bytes.Contains(outBytes, []byte(forbidden)) {
				t.Fatalf("small PNG thumbnail still contains %q", forbidden)
			}
		}
		decoded, err := png.Decode(bytes.NewReader(outBytes))
		if err != nil {
			t.Fatalf("small PNG thumbnail is not readable: %v", err)
		}
		if decoded.Bounds().Dx() != 32 || decoded.Bounds().Dy() != 24 {
			t.Fatalf("expected 32x24 PNG thumbnail, got %dx%d", decoded.Bounds().Dx(), decoded.Bounds().Dy())
		}
	})

	t.Run("small WebP strips EXIF/XMP/ICCP chunks and clears VP8X flags", func(t *testing.T) {
		rawWebP := buildWebPWithMetadataChunks(t, 16, 16)
		dataURL := "data:image/webp;base64," + base64.StdEncoding.EncodeToString(rawWebP)

		thumbURL, mimeType, ok := BuildImageThumbnailDataURL(dataURL, MaxPersistedThumbnailEdge, MaxPersistedThumbnailBytes)
		if !ok {
			t.Fatal("expected BuildImageThumbnailDataURL(small WebP) to succeed")
		}
		if mimeType != "image/webp" {
			t.Fatalf("expected image/webp, got %q", mimeType)
		}
		_, b64, parsed := ParseImageDataURL(thumbURL)
		if !parsed {
			t.Fatal("failed to parse WebP thumbnail data URL")
		}
		outBytes, err := base64.StdEncoding.DecodeString(b64)
		if err != nil {
			t.Fatalf("decode WebP thumbnail base64: %v", err)
		}
		for _, forbidden := range []string{"EXIF", "XMP ", "ICCP", "GPS_HOME_30.5928", "iPhone16_HomeLocation"} {
			if bytes.Contains(outBytes, []byte(forbidden)) {
				t.Fatalf("small WebP thumbnail still contains %q", forbidden)
			}
		}
		w, h, dimOK := parseWebPDimensions(outBytes)
		if !dimOK || w != 16 || h != 16 {
			t.Fatalf("expected valid 16x16 WebP thumbnail, got %dx%d ok=%v", w, h, dimOK)
		}
	})

	t.Run("corrupted image is rejected rather than passed through", func(t *testing.T) {
		badWebP := "data:image/webp;base64," + base64.StdEncoding.EncodeToString([]byte("RIFF\x10\x00\x00\x00WEBPEXIF\x04\x00\x00\x00GPS!"))
		if _, _, ok := BuildImageThumbnailDataURL(badWebP, MaxPersistedThumbnailEdge, MaxPersistedThumbnailBytes); ok {
			t.Fatal("expected corrupted WebP to be rejected by BuildImageThumbnailDataURL")
		}
		badJPEG := "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString([]byte{0xFF, 0xD8, 0xFF, 0xE1, 0x00, 0x06, 'G', 'P', 'S'})
		if _, _, ok := BuildImageThumbnailDataURL(badJPEG, MaxPersistedThumbnailEdge, MaxPersistedThumbnailBytes); ok {
			t.Fatal("expected truncated JPEG to be rejected by BuildImageThumbnailDataURL")
		}
	})
}

func TestBuildPersistedImageAttachments_DeduplicatesSanitizedAndRawAndStripsMetadata(t *testing.T) {
	rawJPEG := buildJPEGWithExifOrientationAndGPS(t, 16, 8, 1)
	rawDataURL := "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(rawJPEG)
	sanitizedDataURL, err := SanitizeImageDataURL(rawDataURL)
	if err != nil {
		t.Fatalf("SanitizeImageDataURL failed: %v", err)
	}
	if sanitizedDataURL == rawDataURL {
		t.Fatal("expected sanitized JPEG data URL to differ from raw EXIF JPEG data URL")
	}

	// Simulate caller passing sanitized primary imageDataUrl alongside raw attachment.
	persisted := BuildPersistedImageAttachments(sanitizedDataURL, []ImageAttachment{{
		Name:     "homework-q1.jpg",
		MimeType: "image/jpeg",
		DataURL:  rawDataURL,
	}})
	if len(persisted) != 1 {
		t.Fatalf("expected 1 deduplicated persisted attachment, got %d", len(persisted))
	}
	if persisted[0].Name != "homework-q1.jpg" {
		t.Fatalf("expected attachment name preserved, got %q", persisted[0].Name)
	}
	_, b64, ok := ParseImageDataURL(persisted[0].DataURL)
	if !ok {
		t.Fatal("invalid persisted data URL")
	}
	decodedBytes, err := base64.StdEncoding.DecodeString(b64)
	if err != nil {
		t.Fatalf("decode persisted attachment: %v", err)
	}
	if bytes.Contains(decodedBytes, []byte("GPS_LAT_39.9042")) || bytes.Contains(decodedBytes, []byte{0xFF, 0xE1}) {
		t.Fatal("persisted attachment still contains EXIF/GPS metadata")
	}
}

func TestResolveEffectiveImageAttachments_SanitizesDeduplicatesAndPreservesName(t *testing.T) {
	rawPNG := buildPNGWithMetadataChunks(t, 16, 16)
	rawPNGURL := "data:image/png;base64," + base64.StdEncoding.EncodeToString(rawPNG)

	resolved, err := ResolveEffectiveImageAttachments(rawPNGURL, []ImageAttachment{{
		Name:     "math-problem.png",
		MimeType: "image/png",
		DataURL:  rawPNGURL,
	}})
	if err != nil {
		t.Fatalf("ResolveEffectiveImageAttachments failed: %v", err)
	}
	if len(resolved) != 1 {
		t.Fatalf("expected 1 deduplicated attachment, got %d", len(resolved))
	}
	if resolved[0].Name != "math-problem.png" {
		t.Fatalf("expected attachment name math-problem.png, got %q", resolved[0].Name)
	}
	if resolved[0].MimeType != "image/png" {
		t.Fatalf("expected image/png, got %q", resolved[0].MimeType)
	}
	_, b64, ok := ParseImageDataURL(resolved[0].DataURL)
	if !ok {
		t.Fatal("invalid resolved data URL")
	}
	outBytes, err := base64.StdEncoding.DecodeString(b64)
	if err != nil {
		t.Fatalf("decode resolved base64: %v", err)
	}
	if bytes.Contains(outBytes, []byte("HomeGPS_31.2304")) || bytes.Contains(outBytes, []byte("eXIf")) {
		t.Fatal("resolved attachment still contains PNG metadata")
	}
}
