package ai

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"hash/crc32"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/imageutil"
)

func buildBenchJPEG(b *testing.B, w, h, orientation int) []byte {
	b.Helper()
	img := image.NewYCbCr(image.Rect(0, 0, w, h), image.YCbCrSubsampleRatio420)
	for y := range h {
		yOff := y * img.YStride
		for x := range w {
			img.Y[yOff+x] = uint8((x + y) & 0xFF)
		}
	}
	for i := range img.Cb {
		img.Cb[i] = 128
		img.Cr[i] = 128
	}

	var base bytes.Buffer
	if err := jpeg.Encode(&base, img, &jpeg.Options{Quality: 85}); err != nil {
		b.Fatalf("jpeg.Encode: %v", err)
	}
	raw := base.Bytes()

	// Build minimal APP1 EXIF with orientation + GPS marker, plus COM segment.
	var tiff bytes.Buffer
	tiff.WriteString("II")
	_ = binary.Write(&tiff, binary.LittleEndian, uint16(42))
	_ = binary.Write(&tiff, binary.LittleEndian, uint32(8))
	_ = binary.Write(&tiff, binary.LittleEndian, uint16(1))
	_ = binary.Write(&tiff, binary.LittleEndian, uint16(0x0112))
	_ = binary.Write(&tiff, binary.LittleEndian, uint16(3))
	_ = binary.Write(&tiff, binary.LittleEndian, uint32(1))
	_ = binary.Write(&tiff, binary.LittleEndian, uint16(orientation))
	_ = binary.Write(&tiff, binary.LittleEndian, uint16(0))
	_ = binary.Write(&tiff, binary.LittleEndian, uint32(0))
	tiff.WriteString("GPS_LAT_39.9042_LON_116.4074_iPhone16Pro")

	app1Payload := append([]byte("Exif\x00\x00"), tiff.Bytes()...)
	comPayload := []byte("StudentHomeworkCommentSecret")

	var out bytes.Buffer
	out.Write(raw[:2]) // SOI
	out.Write([]byte{0xFF, 0xE1})
	_ = binary.Write(&out, binary.BigEndian, uint16(len(app1Payload)+2))
	out.Write(app1Payload)
	out.Write([]byte{0xFF, 0xFE})
	_ = binary.Write(&out, binary.BigEndian, uint16(len(comPayload)+2))
	out.Write(comPayload)
	out.Write(raw[2:])
	return out.Bytes()
}

func buildBenchPNG(b *testing.B, w, h int) []byte {
	b.Helper()
	img := image.NewNRGBA(image.Rect(0, 0, w, h))
	for y := range h {
		off := y * img.Stride
		for x := range w {
			img.Pix[off+x*4] = uint8(x & 0xFF)
			img.Pix[off+x*4+1] = uint8(y & 0xFF)
			img.Pix[off+x*4+2] = uint8((x ^ y) & 0xFF)
			img.Pix[off+x*4+3] = 255
		}
	}
	var base bytes.Buffer
	if err := png.Encode(&base, img); err != nil {
		b.Fatalf("png.Encode: %v", err)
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

	iendOffset := len(raw) - 12
	var out bytes.Buffer
	out.Write(raw[:iendOffset])
	out.Write(makeChunk("tEXt", []byte("Author\x00HomeGPS_31.2304_121.4737")))
	out.Write(makeChunk("iTXt", []byte("Comment\x00\x00\x00\x00\x00Device_iPhone_16")))
	out.Write(makeChunk("eXIf", []byte("II*\x00GPS_SECRET_LOCATION")))
	out.Write(raw[iendOffset:])
	return out.Bytes()
}

func BenchmarkSanitizeImageBytes_JPEG_Orientation1_12MP(b *testing.B) {
	raw := buildBenchJPEG(b, 4000, 3000, 1)
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		cleaned, mimeType, err := SanitizeImageBytes(raw, "image/jpeg")
		if err != nil || mimeType != "image/jpeg" || len(cleaned) == 0 {
			b.Fatalf("SanitizeImageBytes failed: mime=%q len=%d err=%v", mimeType, len(cleaned), err)
		}
	}
}

func BenchmarkSanitizeImageBytes_JPEG_Orientation6_12MP(b *testing.B) {
	raw := buildBenchJPEG(b, 4000, 3000, 6)
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		cleaned, mimeType, err := SanitizeImageBytes(raw, "image/jpeg")
		if err != nil || mimeType != "image/jpeg" || len(cleaned) == 0 {
			b.Fatalf("SanitizeImageBytes failed: mime=%q len=%d err=%v", mimeType, len(cleaned), err)
		}
	}
}

func BenchmarkSanitizeImageBytes_PNG_HighRes(b *testing.B) {
	raw := buildBenchPNG(b, 2048, 1536)
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		cleaned, mimeType, err := SanitizeImageBytes(raw, "image/png")
		if err != nil || mimeType != "image/png" || len(cleaned) == 0 {
			b.Fatalf("SanitizeImageBytes failed: mime=%q len=%d err=%v", mimeType, len(cleaned), err)
		}
	}
}

func BenchmarkApplyExifOrientation_YCbCr_12MP(b *testing.B) {
	src := image.NewYCbCr(image.Rect(0, 0, 4000, 3000), image.YCbCrSubsampleRatio420)
	for i := range src.Y {
		src.Y[i] = uint8(i)
	}
	for i := range src.Cb {
		src.Cb[i] = 128
		src.Cr[i] = 128
	}
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		dst := imageutil.ApplyExifOrientation(src, 6)
		if dst.Bounds().Dx() != 3000 || dst.Bounds().Dy() != 4000 {
			b.Fatalf("unexpected rotated bounds: %v", dst.Bounds())
		}
	}
}

func BenchmarkSanitizeImageDataURL_4Images(b *testing.B) {
	urls := make([]string, 4)
	for i := range 4 {
		raw := buildBenchJPEG(b, 2000+i*16, 1500, 1)
		urls[i] = "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(raw)
	}
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		for _, u := range urls {
			cleaned, err := SanitizeImageDataURL(u)
			if err != nil || len(cleaned) == 0 {
				b.Fatalf("SanitizeImageDataURL failed: err=%v", err)
			}
		}
	}
}

func BenchmarkSanitizeImageDataURL_4Images_Parallel(b *testing.B) {
	urls := make([]string, 4)
	for i := range 4 {
		raw := buildBenchJPEG(b, 2000+i*16, 1500, 1)
		urls[i] = "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(raw)
	}
	b.ReportAllocs()
	b.ResetTimer()
	b.RunParallel(func(pb *testing.PB) {
		for pb.Next() {
			for _, u := range urls {
				cleaned, err := SanitizeImageDataURL(u)
				if err != nil || len(cleaned) == 0 {
					b.Errorf("SanitizeImageDataURL failed: err=%v", err)
					return
				}
			}
		}
	})
}

func TestSanitizeFastPath_AllocationRegressionGuard(t *testing.T) {
	// Guard 1: Orientation-1 JPEG uses container-level stripping (O(1) allocations, no pixel decode).
	rawJPEG := buildJPEGWithExifOrientationAndGPS(t, 256, 256, 1)
	jpegAllocs := testing.AllocsPerRun(5, func() {
		cleaned, mimeType, err := SanitizeImageBytes(rawJPEG, "image/jpeg")
		if err != nil || mimeType != "image/jpeg" || len(cleaned) == 0 {
			t.Fatalf("SanitizeImageBytes(JPEG) failed: err=%v", err)
		}
	})
	if jpegAllocs > 20 {
		t.Fatalf("expected orientation-1 JPEG fast path <= 20 allocs/run, got %.1f (regressed to full decode/encode?)", jpegAllocs)
	}

	// Guard 2: PNG uses container-level stripping (O(1) allocations, no pixel decode).
	rawPNG := buildPNGWithMetadataChunks(t, 256, 256)
	pngAllocs := testing.AllocsPerRun(5, func() {
		cleaned, mimeType, err := SanitizeImageBytes(rawPNG, "image/png")
		if err != nil || mimeType != "image/png" || len(cleaned) == 0 {
			t.Fatalf("SanitizeImageBytes(PNG) failed: err=%v", err)
		}
	})
	if pngAllocs > 20 {
		t.Fatalf("expected PNG fast path <= 20 allocs/run, got %.1f (regressed to full decode/encode?)", pngAllocs)
	}

	// Guard 3: imageutil.ApplyExifOrientation on *image.YCbCr, *image.Gray, *image.NRGBA, *image.RGBA avoids per-pixel boxing.
	ycbcr := image.NewYCbCr(image.Rect(0, 0, 256, 192), image.YCbCrSubsampleRatio420)
	ycbcrAllocs := testing.AllocsPerRun(5, func() {
		dst := imageutil.ApplyExifOrientation(ycbcr, 6)
		if dst.Bounds().Dx() != 192 || dst.Bounds().Dy() != 256 {
			t.Fatalf("unexpected bounds: %v", dst.Bounds())
		}
	})
	if ycbcrAllocs > 5 {
		t.Fatalf("expected imageutil.ApplyExifOrientation(YCbCr) <= 5 allocs/run, got %.1f (regressed to per-pixel boxing?)", ycbcrAllocs)
	}

	gray := image.NewGray(image.Rect(0, 0, 256, 192))
	grayAllocs := testing.AllocsPerRun(5, func() {
		_ = imageutil.ApplyExifOrientation(gray, 6)
	})
	if grayAllocs > 5 {
		t.Fatalf("expected imageutil.ApplyExifOrientation(Gray) <= 5 allocs/run, got %.1f", grayAllocs)
	}

	nrgba := image.NewNRGBA(image.Rect(0, 0, 256, 192))
	nrgbaAllocs := testing.AllocsPerRun(5, func() {
		_ = imageutil.ApplyExifOrientation(nrgba, 6)
	})
	if nrgbaAllocs > 5 {
		t.Fatalf("expected imageutil.ApplyExifOrientation(NRGBA) <= 5 allocs/run, got %.1f", nrgbaAllocs)
	}

	rgba := image.NewRGBA(image.Rect(0, 0, 256, 192))
	rgbaAllocs := testing.AllocsPerRun(5, func() {
		_ = imageutil.ApplyExifOrientation(rgba, 6)
	})
	if rgbaAllocs > 5 {
		t.Fatalf("expected imageutil.ApplyExifOrientation(RGBA) <= 5 allocs/run, got %.1f", rgbaAllocs)
	}
}

// Ensure color import is referenced if needed in helper extensions.
var _ = color.RGBA{}
