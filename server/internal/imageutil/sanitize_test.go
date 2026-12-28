package imageutil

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
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
)

const minimalVP8WebPBase64 = "UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA"

func buildJPEGWithRealExifGPS(t *testing.T, w, h, orientation int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := range h {
		for x := range w {
			if x < w/2 {
				img.Set(x, y, color.RGBA{R: 220, G: 30, B: 30, A: 255})
			} else {
				img.Set(x, y, color.RGBA{R: 30, G: 30, B: 220, A: 255})
			}
		}
	}
	var base bytes.Buffer
	if err := jpeg.Encode(&base, img, &jpeg.Options{Quality: 92}); err != nil {
		t.Fatalf("jpeg.Encode: %v", err)
	}
	raw := base.Bytes()

	// TIFF header + IFD0 with Orientation (0x0112) and GPSInfoIFDPointer (0x8825) + GPS IFD (Lat/Lon tags).
	var tiff bytes.Buffer
	tiff.WriteString("II")
	_ = binary.Write(&tiff, binary.LittleEndian, uint16(42))
	_ = binary.Write(&tiff, binary.LittleEndian, uint32(8)) // IFD0 offset
	_ = binary.Write(&tiff, binary.LittleEndian, uint16(2)) // 2 entries in IFD0
	// Entry 1: Orientation (0x0112), SHORT (3), count 1, value = orientation
	_ = binary.Write(&tiff, binary.LittleEndian, uint16(0x0112))
	_ = binary.Write(&tiff, binary.LittleEndian, uint16(3))
	_ = binary.Write(&tiff, binary.LittleEndian, uint32(1))
	_ = binary.Write(&tiff, binary.LittleEndian, uint16(orientation))
	_ = binary.Write(&tiff, binary.LittleEndian, uint16(0))
	// Entry 2: GPSInfoIFDPointer (0x8825), LONG (4), count 1, offset = 38
	_ = binary.Write(&tiff, binary.LittleEndian, uint16(0x8825))
	_ = binary.Write(&tiff, binary.LittleEndian, uint16(4))
	_ = binary.Write(&tiff, binary.LittleEndian, uint32(1))
	_ = binary.Write(&tiff, binary.LittleEndian, uint32(38))
	_ = binary.Write(&tiff, binary.LittleEndian, uint32(0)) // next IFD
	// GPS IFD at offset 38: 1 entry (GPSLatitudeRef 0x0001 = "N\x00") + marker text
	_ = binary.Write(&tiff, binary.LittleEndian, uint16(1))
	_ = binary.Write(&tiff, binary.LittleEndian, uint16(0x0001))
	_ = binary.Write(&tiff, binary.LittleEndian, uint16(2))
	_ = binary.Write(&tiff, binary.LittleEndian, uint32(2))
	tiff.Write([]byte{'N', 0, 0, 0})
	_ = binary.Write(&tiff, binary.LittleEndian, uint32(0))
	tiff.WriteString("GPS_LAT_39.9042_LON_116.4074_STUDENT_HOME")

	app1 := append([]byte("Exif\x00\x00"), tiff.Bytes()...)
	var out bytes.Buffer
	out.Write(raw[:2])
	out.Write([]byte{0xFF, 0xE1})
	_ = binary.Write(&out, binary.BigEndian, uint16(len(app1)+2))
	out.Write(app1)
	out.Write(raw[2:])
	return out.Bytes()
}

func buildPNGWithRealExifAndText(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	img.Set(0, 0, color.RGBA{R: 15, G: 200, B: 60, A: 255})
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

	iendOff := len(raw) - 12
	var out bytes.Buffer
	out.Write(raw[:iendOff])
	out.Write(makeChunk("eXIf", []byte("II*\x00GPS_HOME_30.5928_114.3055")))
	out.Write(makeChunk("tEXt", []byte("Location\x00Wuhan_Home_GPS")))
	out.Write(makeChunk("iTXt", []byte("Camera\x00\x00\x00\x00\x00iPhone16Pro")))
	out.Write(raw[iendOff:])
	return out.Bytes()
}

func buildWebPWithRealExifXMP(t *testing.T, w, h int) []byte {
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
	sampleBytes, err := base64.StdEncoding.DecodeString(minimalVP8WebPBase64)
	if err != nil {
		t.Fatalf("decode sample webp: %v", err)
	}
	vp8Size := int(binary.LittleEndian.Uint32(sampleBytes[16:20]))

	var body bytes.Buffer
	vp8x := make([]byte, 10)
	vp8x[0] = 0x20 | 0x08 | 0x04 // ICCP | EXIF | XMP
	vp8x[4] = byte((w - 1) & 0xff)
	vp8x[5] = byte(((w - 1) >> 8) & 0xff)
	vp8x[6] = byte(((w - 1) >> 16) & 0xff)
	vp8x[7] = byte((h - 1) & 0xff)
	vp8x[8] = byte(((h - 1) >> 8) & 0xff)
	vp8x[9] = byte(((h - 1) >> 16) & 0xff)
	writeChunk(&body, "VP8X", vp8x)
	writeChunk(&body, "ICCP", []byte("SECRET_ICC_PROFILE"))
	writeChunk(&body, "VP8 ", sampleBytes[20:20+vp8Size])
	writeChunk(&body, "EXIF", []byte("Exif\x00\x00GPS_HOME_31.2304_121.4737"))
	writeChunk(&body, "XMP ", []byte("<x:xmpmeta>STUDENT_HOME_LOCATION</x:xmpmeta>"))

	out := make([]byte, 12+body.Len())
	copy(out[0:4], "RIFF")
	binary.LittleEndian.PutUint32(out[4:8], uint32(4+body.Len()))
	copy(out[8:12], "WEBP")
	copy(out[12:], body.Bytes())
	return out
}

func TestSanitizeImageBytes_StripsRealExifGPSAndPreservesReadability(t *testing.T) {
	t.Run("JPEG with EXIF GPS and Orientation=6", func(t *testing.T) {
		raw := buildJPEGWithRealExifGPS(t, 16, 8, 6)
		cleaned, mime, err := SanitizeImageBytes(raw, "image/jpeg")
		if err != nil {
			t.Fatalf("SanitizeImageBytes(JPEG) failed: %v", err)
		}
		if mime != "image/jpeg" {
			t.Fatalf("expected image/jpeg, got %q", mime)
		}
		for _, secret := range []string{"Exif", "GPS_LAT_39.9042", "STUDENT_HOME"} {
			if bytes.Contains(cleaned, []byte(secret)) {
				t.Fatalf("sanitized JPEG still contains %q", secret)
			}
		}
		if bytes.Contains(cleaned, []byte{0xFF, 0xE1}) {
			t.Fatal("sanitized JPEG still contains APP1 marker")
		}
		decoded, err := jpeg.Decode(bytes.NewReader(cleaned))
		if err != nil {
			t.Fatalf("sanitized JPEG unreadable: %v", err)
		}
		if decoded.Bounds().Dx() != 8 || decoded.Bounds().Dy() != 16 {
			t.Fatalf("expected rotated 8x16, got %dx%d", decoded.Bounds().Dx(), decoded.Bounds().Dy())
		}
	})

	t.Run("PNG with eXIf/tEXt/iTXt", func(t *testing.T) {
		raw := buildPNGWithRealExifAndText(t, 8, 8)
		cleaned, mime, err := SanitizeImageBytes(raw, "image/png")
		if err != nil {
			t.Fatalf("SanitizeImageBytes(PNG) failed: %v", err)
		}
		if mime != "image/png" {
			t.Fatalf("expected image/png, got %q", mime)
		}
		for _, secret := range []string{"eXIf", "tEXt", "iTXt", "GPS_HOME_30.5928", "Wuhan_Home_GPS", "iPhone16Pro"} {
			if bytes.Contains(cleaned, []byte(secret)) {
				t.Fatalf("sanitized PNG still contains %q", secret)
			}
		}
		decoded, err := png.Decode(bytes.NewReader(cleaned))
		if err != nil {
			t.Fatalf("sanitized PNG unreadable: %v", err)
		}
		if decoded.Bounds().Dx() != 8 || decoded.Bounds().Dy() != 8 {
			t.Fatalf("expected 8x8 PNG, got %dx%d", decoded.Bounds().Dx(), decoded.Bounds().Dy())
		}
	})

	t.Run("WebP with EXIF/XMP/ICCP", func(t *testing.T) {
		raw := buildWebPWithRealExifXMP(t, 16, 16)
		cleaned, mime, err := SanitizeImageBytes(raw, "image/webp")
		if err != nil {
			t.Fatalf("SanitizeImageBytes(WebP) failed: %v", err)
		}
		if mime != "image/webp" {
			t.Fatalf("expected image/webp, got %q", mime)
		}
		for _, secret := range []string{"EXIF", "XMP ", "ICCP", "GPS_HOME_31.2304", "STUDENT_HOME_LOCATION"} {
			if bytes.Contains(cleaned, []byte(secret)) {
				t.Fatalf("sanitized WebP still contains %q", secret)
			}
		}
		w, h, ok := ParseWebPDimensions(cleaned)
		if !ok || w != 16 || h != 16 {
			t.Fatalf("expected valid 16x16 WebP, got %dx%d ok=%v", w, h, ok)
		}
	})

	t.Run("Corrupted image rejected fail-closed", func(t *testing.T) {
		_, _, err := SanitizeImageBytes([]byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n', 0, 0, 0, 13, 'I', 'H', 'D', 'R'}, "image/png")
		if err == nil {
			t.Fatal("expected error for truncated PNG")
		}
		var apiErr *apierror.AppError
		if !errors.As(err, &apiErr) || apiErr.Status != http.StatusBadRequest || apiErr.Code != "INVALID_IMAGE_FORMAT" {
			t.Fatalf("expected 400 INVALID_IMAGE_FORMAT, got %v", err)
		}
	})
}
