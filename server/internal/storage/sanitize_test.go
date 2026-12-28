package storage

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"hash/crc32"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"os"
	"path/filepath"
	"testing"
)

func buildTestJPEGWithGPS(t *testing.T, w, h, orientation int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := range h {
		for x := range w {
			img.Set(x, y, color.RGBA{R: 200, G: 80, B: 40, A: 255})
		}
	}
	var base bytes.Buffer
	if err := jpeg.Encode(&base, img, &jpeg.Options{Quality: 92}); err != nil {
		t.Fatalf("jpeg.Encode: %v", err)
	}
	raw := base.Bytes()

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
	tiff.WriteString("GPS_LEGACY_AVATAR_39.9042_116.4074")

	app1 := append([]byte("Exif\x00\x00"), tiff.Bytes()...)
	var out bytes.Buffer
	out.Write(raw[:2])
	out.Write([]byte{0xFF, 0xE1})
	_ = binary.Write(&out, binary.BigEndian, uint16(len(app1)+2))
	out.Write(app1)
	out.Write(raw[2:])
	return out.Bytes()
}

func buildTestPNGWithExif(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	img.Set(0, 0, color.RGBA{R: 10, G: 180, B: 90, A: 255})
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
	out.Write(makeChunk("eXIf", []byte("II*\x00GPS_PNG_AVATAR_SECRET")))
	out.Write(makeChunk("tEXt", []byte("Comment\x00HomeAddress")))
	out.Write(raw[iendOff:])
	return out.Bytes()
}

func TestLocalStorage_SanitizeStoredImages(t *testing.T) {
	baseDir := t.TempDir()
	store, err := NewLocalStorage(baseDir)
	if err != nil {
		t.Fatalf("NewLocalStorage: %v", err)
	}
	ctx := context.Background()

	avatarJPEG := buildTestJPEGWithGPS(t, 16, 8, 6)
	avatarPNG := buildTestPNGWithExif(t, 8, 8)
	pdfBytes := []byte("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n")

	jpegObj, err := store.Upload(ctx, UploadInput{
		SchoolID:    "sch_1",
		Category:    CategoryAvatars,
		ScopeID:     "stu_1",
		Filename:    "avatar.jpg",
		ContentType: "image/jpeg",
		Body:        avatarJPEG,
	})
	if err != nil {
		t.Fatalf("upload legacy avatar JPEG: %v", err)
	}
	pngObj, err := store.Upload(ctx, UploadInput{
		SchoolID:    "sch_1",
		Category:    CategoryAvatars,
		ScopeID:     "stu_2",
		Filename:    "avatar.png",
		ContentType: "image/png",
		Body:        avatarPNG,
	})
	if err != nil {
		t.Fatalf("upload legacy avatar PNG: %v", err)
	}
	pdfObj, err := store.Upload(ctx, UploadInput{
		SchoolID:    "sch_1",
		Category:    CategoryHomework,
		ScopeID:     "stu_1",
		Filename:    "hw.pdf",
		ContentType: "application/pdf",
		Body:        pdfBytes,
	})
	if err != nil {
		t.Fatalf("upload PDF: %v", err)
	}

	// Dry-run reports 2 images to sanitize without modifying files on disk.
	dryReport, err := store.SanitizeStoredImages(ctx, []Category{CategoryAvatars}, true)
	if err != nil {
		t.Fatalf("SanitizeStoredImages(dryRun) failed: %v", err)
	}
	if dryReport.Scanned != 2 || dryReport.Sanitized != 2 || dryReport.Failed != 0 {
		t.Fatalf("unexpected dryRun report: %+v", dryReport)
	}

	// Actual run sanitizes both avatars and updates .meta.json sizes.
	report, err := store.SanitizeStoredImages(ctx, []Category{CategoryAvatars}, false)
	if err != nil {
		t.Fatalf("SanitizeStoredImages failed: %v", err)
	}
	if report.Scanned != 2 || report.Sanitized != 2 || report.Failed != 0 {
		t.Fatalf("unexpected sanitize report: %+v", report)
	}

	// Verify JPEG avatar on disk + .meta.json + Head + decodability.
	gotJPEG, err := store.Get(ctx, jpegObj.Key)
	if err != nil {
		t.Fatalf("Get sanitized JPEG: %v", err)
	}
	if bytes.Contains(gotJPEG.Body, []byte("GPS_LEGACY_AVATAR")) || bytes.Contains(gotJPEG.Body, []byte{0xFF, 0xE1}) {
		t.Fatal("sanitized avatar JPEG still contains EXIF/GPS metadata")
	}
	decodedJPEG, err := jpeg.Decode(bytes.NewReader(gotJPEG.Body))
	if err != nil {
		t.Fatalf("sanitized avatar JPEG unreadable: %v", err)
	}
	if decodedJPEG.Bounds().Dx() != 8 || decodedJPEG.Bounds().Dy() != 16 {
		t.Fatalf("expected rotated 8x16 avatar JPEG, got %dx%d", decodedJPEG.Bounds().Dx(), decodedJPEG.Bounds().Dy())
	}
	headJPEG, err := store.Head(ctx, jpegObj.Key)
	if err != nil || headJPEG.Size != int64(len(gotJPEG.Body)) {
		t.Fatalf("expected Head size %d, got %+v (err=%v)", len(gotJPEG.Body), headJPEG, err)
	}
	metaRaw, err := os.ReadFile(filepath.Join(baseDir, filepath.FromSlash(jpegObj.Key)+metaFileSuffix))
	if err != nil {
		t.Fatalf("read .meta.json: %v", err)
	}
	var metaSummary ObjectSummary
	if err := json.Unmarshal(metaRaw, &metaSummary); err != nil {
		t.Fatalf("unmarshal .meta.json: %v", err)
	}
	if metaSummary.Size != int64(len(gotJPEG.Body)) {
		t.Fatalf("expected .meta.json size %d, got %d", len(gotJPEG.Body), metaSummary.Size)
	}

	// Verify PNG avatar on disk.
	gotPNG, err := store.Get(ctx, pngObj.Key)
	if err != nil {
		t.Fatalf("Get sanitized PNG: %v", err)
	}
	if bytes.Contains(gotPNG.Body, []byte("GPS_PNG_AVATAR_SECRET")) || bytes.Contains(gotPNG.Body, []byte("eXIf")) {
		t.Fatal("sanitized avatar PNG still contains metadata")
	}
	if _, err := png.Decode(bytes.NewReader(gotPNG.Body)); err != nil {
		t.Fatalf("sanitized avatar PNG unreadable: %v", err)
	}

	// Verify PDF untouched.
	gotPDF, err := store.Get(ctx, pdfObj.Key)
	if err != nil || !bytes.Equal(gotPDF.Body, pdfBytes) {
		t.Fatalf("expected PDF untouched, err=%v", err)
	}

	// Second run is idempotent.
	report2, err := store.SanitizeStoredImages(ctx, []Category{CategoryAvatars}, false)
	if err != nil {
		t.Fatalf("second SanitizeStoredImages failed: %v", err)
	}
	if report2.Sanitized != 0 || report2.AlreadyClean != 2 || report2.Failed != 0 {
		t.Fatalf("expected idempotent second run, got %+v", report2)
	}
}
