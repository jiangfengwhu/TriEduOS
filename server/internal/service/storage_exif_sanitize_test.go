package service

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/binary"
	"hash/crc32"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"io"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/imageutil"
	"github.com/jiangfengwhu/TriEduOS/server/internal/storage"
)

const storageTestMinimalWebPB64 = "UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA"

func makeStorageTestJPEGWithExifGPS(t *testing.T, w, h, orientation int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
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
	tiff.WriteString("GPS_LAT_39.9042_LON_116.4074_iPhone16")

	app1 := append([]byte("Exif\x00\x00"), tiff.Bytes()...)
	var out bytes.Buffer
	out.Write(raw[:2])
	out.Write([]byte{0xFF, 0xE1})
	_ = binary.Write(&out, binary.BigEndian, uint16(len(app1)+2))
	out.Write(app1)
	out.Write(raw[2:])
	return out.Bytes()
}

func makeStorageTestPNGWithExifGPS(t *testing.T, w, h int) []byte {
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

	iendOff := len(raw) - 12
	var out bytes.Buffer
	out.Write(raw[:iendOff])
	out.Write(makeChunk("eXIf", []byte("II*\x00GPS_HOME_31.2304_121.4737")))
	out.Write(makeChunk("tEXt", []byte("Author\x00StudentHomeLocation")))
	out.Write(raw[iendOff:])
	return out.Bytes()
}

func makeStorageTestWebPWithExifXMP(t *testing.T, w, h int) []byte {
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
	sampleBytes, err := base64.StdEncoding.DecodeString(storageTestMinimalWebPB64)
	if err != nil {
		t.Fatalf("decode sample webp: %v", err)
	}
	vp8Size := int(binary.LittleEndian.Uint32(sampleBytes[16:20]))

	var body bytes.Buffer
	vp8x := make([]byte, 10)
	vp8x[0] = 0x20 | 0x08 | 0x04
	vp8x[4] = byte((w - 1) & 0xff)
	vp8x[5] = byte(((w - 1) >> 8) & 0xff)
	vp8x[6] = byte(((w - 1) >> 16) & 0xff)
	vp8x[7] = byte((h - 1) & 0xff)
	vp8x[8] = byte(((h - 1) >> 8) & 0xff)
	vp8x[9] = byte(((h - 1) >> 16) & 0xff)
	writeChunk(&body, "VP8X", vp8x)
	writeChunk(&body, "ICCP", []byte("FAKE_ICC"))
	writeChunk(&body, "VP8 ", sampleBytes[20:20+vp8Size])
	writeChunk(&body, "EXIF", []byte("Exif\x00\x00GPS_WEBP_30.5928_114.3055"))
	writeChunk(&body, "XMP ", []byte("<x:xmpmeta>HOME_GPS_XMP</x:xmpmeta>"))

	out := make([]byte, 12+body.Len())
	copy(out[0:4], "RIFF")
	binary.LittleEndian.PutUint32(out[4:8], uint32(4+body.Len()))
	copy(out[8:12], "WEBP")
	copy(out[12:], body.Bytes())
	return out
}

func TestStorageService_UploadMultipartStream_StripsImageExifGPSAcrossCategories(t *testing.T) {
	store, err := storage.NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatalf("NewLocalStorage: %v", err)
	}
	svc := NewStorageService(store, nil, nil)
	ctx := context.Background()

	student := &auth.AuthUser{ID: "stu_1", Role: "student", SchoolID: "sch_a"}
	teacher := &auth.AuthUser{ID: "tch_1", Role: "teacher", SchoolID: "sch_a"}

	jpegWithGPS := makeStorageTestJPEGWithExifGPS(t, 16, 8, 6)
	pngWithGPS := makeStorageTestPNGWithExifGPS(t, 12, 10)
	webpWithGPS := makeStorageTestWebPWithExifXMP(t, 16, 16)

	// 1. Avatar JPEG upload: strips GPS/EXIF, rotates Orientation=6 -> 8x16, and download returns clean bytes.
	avatarObj, err := svc.UploadMultipartStream(ctx, student, "avatars", "", "avatar.jpg", "image/jpeg", bytes.NewReader(jpegWithGPS))
	if err != nil {
		t.Fatalf("upload avatar JPEG failed: %v", err)
	}
	dl, err := svc.Download(ctx, teacher, avatarObj.Key, "")
	if err != nil {
		t.Fatalf("download avatar JPEG failed: %v", err)
	}
	defer func() { _ = dl.Body.Close() }()
	dlBytes, err := io.ReadAll(dl.Body)
	if err != nil {
		t.Fatalf("read downloaded avatar JPEG: %v", err)
	}
	for _, secret := range []string{"Exif", "GPS_LAT_39.9042", "iPhone16"} {
		if bytes.Contains(dlBytes, []byte(secret)) {
			t.Fatalf("downloaded avatar JPEG still contains %q", secret)
		}
	}
	if bytes.Contains(dlBytes, []byte{0xFF, 0xE1}) {
		t.Fatal("downloaded avatar JPEG still contains APP1 marker")
	}
	decodedJPEG, err := jpeg.Decode(bytes.NewReader(dlBytes))
	if err != nil {
		t.Fatalf("downloaded avatar JPEG unreadable: %v", err)
	}
	if decodedJPEG.Bounds().Dx() != 8 || decodedJPEG.Bounds().Dy() != 16 {
		t.Fatalf("expected rotated 8x16 JPEG, got %dx%d", decodedJPEG.Bounds().Dx(), decodedJPEG.Bounds().Dy())
	}

	// 2. Homework PNG upload: strips eXIf/tEXt and remains decodable.
	pngObj, err := svc.UploadMultipartStream(ctx, student, "homework", "", "hw.png", "image/png", bytes.NewReader(pngWithGPS))
	if err != nil {
		t.Fatalf("upload homework PNG failed: %v", err)
	}
	storedPNG, err := store.Get(ctx, pngObj.Key)
	if err != nil {
		t.Fatalf("store.Get PNG: %v", err)
	}
	for _, secret := range []string{"eXIf", "tEXt", "GPS_HOME_31.2304", "StudentHomeLocation"} {
		if bytes.Contains(storedPNG.Body, []byte(secret)) {
			t.Fatalf("stored homework PNG still contains %q", secret)
		}
	}
	decodedPNG, err := png.Decode(bytes.NewReader(storedPNG.Body))
	if err != nil {
		t.Fatalf("stored homework PNG unreadable: %v", err)
	}
	if decodedPNG.Bounds().Dx() != 12 || decodedPNG.Bounds().Dy() != 10 {
		t.Fatalf("expected 12x10 PNG, got %dx%d", decodedPNG.Bounds().Dx(), decodedPNG.Bounds().Dy())
	}

	// 3. Mistake-photos WebP upload: strips EXIF/XMP/ICCP chunks and remains valid RIFF/WEBP.
	webpObj, err := svc.UploadMultipartStream(ctx, student, "mistake-photos", "", "m.webp", "image/webp", bytes.NewReader(webpWithGPS))
	if err != nil {
		t.Fatalf("upload mistake-photos WebP failed: %v", err)
	}
	storedWebP, err := store.Get(ctx, webpObj.Key)
	if err != nil {
		t.Fatalf("store.Get WebP: %v", err)
	}
	for _, secret := range []string{"EXIF", "XMP ", "ICCP", "GPS_WEBP_30.5928", "HOME_GPS_XMP"} {
		if bytes.Contains(storedWebP.Body, []byte(secret)) {
			t.Fatalf("stored WebP still contains %q", secret)
		}
	}
	if w, h, ok := imageutil.ParseWebPDimensions(storedWebP.Body); !ok || w != 16 || h != 16 {
		t.Fatalf("stored WebP invalid dimensions: %dx%d ok=%v", w, h, ok)
	}

	// 4. Non-image (PDF) upload passes through byte-for-byte unchanged.
	pdfBytes := []byte("%PDF-1.7\n%EXIF_KEEP_NON_IMAGE\n1 0 obj\n<<>>\nendobj\n")
	pdfObj, err := svc.UploadMultipartStream(ctx, teacher, "lesson-materials", "", "notes.pdf", "application/pdf", bytes.NewReader(pdfBytes))
	if err != nil {
		t.Fatalf("upload PDF failed: %v", err)
	}
	storedPDF, err := store.Get(ctx, pdfObj.Key)
	if err != nil || !bytes.Equal(storedPDF.Body, pdfBytes) {
		t.Fatalf("expected PDF bytes unchanged, err=%v", err)
	}
}

func TestStorageService_UploadMultipartStream_RejectsMalformedAndBombImagesFailClosed(t *testing.T) {
	store, err := storage.NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatalf("NewLocalStorage: %v", err)
	}
	svc := NewStorageService(store, nil, nil)
	ctx := context.Background()
	student := &auth.AuthUser{ID: "stu_1", Role: "student", SchoolID: "sch_a"}

	// Truncated PNG header (passes magic sniff, must fail image sanitization with 400 INVALID_IMAGE_FORMAT).
	truncatedPNG := []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1A, '\n', 0x00, 0x00, 0x00, 0x0D, 'I', 'H', 'D', 'R'}
	_, err = svc.UploadMultipartStream(ctx, student, "avatars", "", "broken.png", "image/png", bytes.NewReader(truncatedPNG))
	assertAPIStatus(t, err, 400, "INVALID_IMAGE_FORMAT")

	// Truncated JPEG with SOI+APP1 header.
	truncatedJPEG := []byte{0xFF, 0xD8, 0xFF, 0xE1, 0x00, 0x08, 'E', 'x', 'i', 'f', 0x00, 0x00}
	_, err = svc.UploadMultipartStream(ctx, student, "avatars", "", "broken.jpg", "image/jpeg", bytes.NewReader(truncatedJPEG))
	assertAPIStatus(t, err, 400, "INVALID_IMAGE_FORMAT")

	// Decompression bomb PNG (20000x20000 in IHDR).
	var bomb bytes.Buffer
	bomb.Write([]byte{0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A})
	var ihdr bytes.Buffer
	_ = binary.Write(&ihdr, binary.BigEndian, uint32(20000))
	_ = binary.Write(&ihdr, binary.BigEndian, uint32(20000))
	ihdr.Write([]byte{8, 2, 0, 0, 0})
	_ = binary.Write(&bomb, binary.BigEndian, uint32(13))
	bomb.WriteString("IHDR")
	bomb.Write(ihdr.Bytes())
	crc := crc32.NewIEEE()
	_, _ = crc.Write([]byte("IHDR"))
	_, _ = crc.Write(ihdr.Bytes())
	_ = binary.Write(&bomb, binary.BigEndian, crc.Sum32())
	_, err = svc.UploadMultipartStream(ctx, student, "avatars", "", "bomb.png", "image/png", bytes.NewReader(bomb.Bytes()))
	assertAPIStatus(t, err, 400, "INVALID_IMAGE_FORMAT")

	// Verify zero objects persisted.
	items, listErr := store.List(ctx, "")
	if listErr != nil || len(items) != 0 {
		t.Fatalf("expected 0 persisted objects after rejected uploads, got %d (err=%v)", len(items), listErr)
	}
}
