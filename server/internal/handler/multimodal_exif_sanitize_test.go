package handler

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"hash/crc32"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/agent"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/imageutil"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

const handlerTestMinimalWebPB64 = "UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA"

func makeHandlerTestJPEGWithExifGPS(t *testing.T, w, h, orientation int) string {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := range h {
		for x := range w {
			img.Set(x, y, color.RGBA{R: 210, G: 40, B: 40, A: 255})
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
	tiff.WriteString("GPS_LAT_39.9042_LON_116.4074_HOME")

	app1 := append([]byte("Exif\x00\x00"), tiff.Bytes()...)
	var out bytes.Buffer
	out.Write(raw[:2])
	out.Write([]byte{0xFF, 0xE1})
	_ = binary.Write(&out, binary.BigEndian, uint16(len(app1)+2))
	out.Write(app1)
	out.Write(raw[2:])
	return "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(out.Bytes())
}

func makeHandlerTestPNGWithExifGPS(t *testing.T, w, h int) string {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	img.Set(0, 0, color.RGBA{R: 20, G: 190, B: 80, A: 255})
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
	out.Write(makeChunk("tEXt", []byte("Location\x00StudentHome")))
	out.Write(raw[iendOff:])
	return "data:image/png;base64," + base64.StdEncoding.EncodeToString(out.Bytes())
}

func makeHandlerTestWebPWithExifXMP(t *testing.T, w, h int) string {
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
	sampleBytes, err := base64.StdEncoding.DecodeString(handlerTestMinimalWebPB64)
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
	writeChunk(&body, "XMP ", []byte("<x:xmpmeta>STUDENT_HOME_XMP</x:xmpmeta>"))

	out := make([]byte, 12+body.Len())
	copy(out[0:4], "RIFF")
	binary.LittleEndian.PutUint32(out[4:8], uint32(4+body.Len()))
	copy(out[8:12], "WEBP")
	copy(out[12:], body.Bytes())
	return "data:image/webp;base64," + base64.StdEncoding.EncodeToString(out)
}

type capturingTutorStreamer struct {
	captured service.SendTutorMessageInput
}

func (c *capturingTutorStreamer) PrepareTutorTurn(_ context.Context, _ *auth.AuthUser, _ string, in service.SendTutorMessageInput) (*service.PreparedTutorTurn, error) {
	c.captured = in
	return &service.PreparedTutorTurn{}, nil
}

func (c *capturingTutorStreamer) SendTutorMessageStream(_ context.Context, _ *auth.AuthUser, _ *service.PreparedTutorTurn, _ ai.DeltaCallback) (service.SendTutorMessageResponse, error) {
	return service.SendTutorMessageResponse{}, nil
}

type capturingAgentRunCreator struct {
	captured agent.CreateRunRequest
}

func (c *capturingAgentRunCreator) TryReserveRunSlot(string) (func(), error) {
	return func() {}, nil
}

func (c *capturingAgentRunCreator) CreateRun(_ context.Context, _ *auth.AuthUser, in agent.CreateRunRequest) (agent.CreateRunResponse, error) {
	c.captured = in
	return agent.CreateRunResponse{
		Run: agent.RunItem{ID: "agrun_test_1"},
	}, nil
}

func (c *capturingAgentRunCreator) ScheduleRunWithSlot(string, *auth.AuthUser, agent.RunExecutionOptions, func()) {}

func assertCleanDataURL(t *testing.T, dataURL, expectedMIME string, forbidden []string) {
	t.Helper()
	mime, b64, ok := ai.ParseImageDataURL(dataURL)
	if !ok || mime != expectedMIME {
		t.Fatalf("expected valid %s data URL, got mime=%q ok=%v", expectedMIME, mime, ok)
	}
	raw, err := base64.StdEncoding.DecodeString(b64)
	if err != nil {
		t.Fatalf("base64 decode failed: %v", err)
	}
	for _, secret := range forbidden {
		if bytes.Contains(raw, []byte(secret)) {
			t.Fatalf("image bytes still contain forbidden metadata %q", secret)
		}
	}
	switch expectedMIME {
	case "image/jpeg":
		if bytes.Contains(raw, []byte{0xFF, 0xE1}) {
			t.Fatal("sanitized JPEG still contains APP1 marker")
		}
		if _, err := jpeg.Decode(bytes.NewReader(raw)); err != nil {
			t.Fatalf("sanitized JPEG unreadable: %v", err)
		}
	case "image/png":
		if _, err := png.Decode(bytes.NewReader(raw)); err != nil {
			t.Fatalf("sanitized PNG unreadable: %v", err)
		}
	case "image/webp":
		if _, _, ok := imageutil.ParseWebPDimensions(raw); !ok {
			t.Fatal("sanitized WebP invalid dimensions")
		}
	}
}

func TestAIHandler_SendTutorMessage_WritesBackSanitizedAttachmentsAndDeduplicates(t *testing.T) {
	gin.SetMode(gin.TestMode)
	student := &auth.AuthUser{ID: "u_stu_1", SchoolID: "sch_1", Role: "student", PreferredLocale: "zh-CN"}

	cases := []struct {
		name      string
		fileName  string
		mime      string
		dataURL   string
		forbidden []string
	}{
		{
			name:      "small JPEG with EXIF/GPS/Orientation=6",
			fileName:  "homework.jpg",
			mime:      "image/jpeg",
			dataURL:   makeHandlerTestJPEGWithExifGPS(t, 16, 8, 6),
			forbidden: []string{"Exif", "GPS_LAT_39.9042", "HOME"},
		},
		{
			name:      "small PNG with eXIf/tEXt",
			fileName:  "screenshot.png",
			mime:      "image/png",
			dataURL:   makeHandlerTestPNGWithExifGPS(t, 16, 16),
			forbidden: []string{"eXIf", "tEXt", "GPS_HOME_31.2304", "StudentHome"},
		},
		{
			name:      "small WebP with EXIF/XMP/ICCP",
			fileName:  "problem.webp",
			mime:      "image/webp",
			dataURL:   makeHandlerTestWebPWithExifXMP(t, 16, 16),
			forbidden: []string{"EXIF", "XMP ", "ICCP", "GPS_WEBP_30.5928", "STUDENT_HOME_XMP"},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			stub := &capturingTutorStreamer{}
			h := NewAIHandler(nil, nil, false)
			h.tutorStreamer = stub

			router := gin.New()
			router.POST("/api/student/tutor/sessions/:id/messages", newTestAuthContext(student), h.sendTutorMessage)

			// Client submits the same image in both imageDataUrl and attachments.
			body, _ := json.Marshal(map[string]any{
				"content":      "请帮我看看这道题",
				"stream":       true,
				"imageDataUrl": tc.dataURL,
				"attachments": []map[string]any{
					{"name": tc.fileName, "mimeType": tc.mime, "dataUrl": tc.dataURL},
				},
			})
			req := httptest.NewRequest(http.MethodPost, "/api/student/tutor/sessions/sess_1/messages", bytes.NewReader(body))
			req.Header.Set("Content-Type", "application/json")
			rec := httptest.NewRecorder()
			router.ServeHTTP(rec, req)

			if rec.Code != http.StatusOK {
				t.Fatalf("expected 200 SSE, got %d body=%s", rec.Code, rec.Body.String())
			}
			if len(stub.captured.Attachments) != 1 {
				t.Fatalf("expected 1 sanitized attachment written back, got %d", len(stub.captured.Attachments))
			}
			if stub.captured.Attachments[0].Name != tc.fileName {
				t.Fatalf("expected attachment name %q preserved, got %q", tc.fileName, stub.captured.Attachments[0].Name)
			}
			if stub.captured.ImageDataURL != stub.captured.Attachments[0].DataURL {
				t.Fatal("expected ImageDataURL to match sanitized Attachments[0].DataURL")
			}
			assertCleanDataURL(t, stub.captured.ImageDataURL, tc.mime, tc.forbidden)
			assertCleanDataURL(t, stub.captured.Attachments[0].DataURL, tc.mime, tc.forbidden)

			// Verify persisted thumbnail output is also deduplicated to 1 clean entry and clean on multi-turn follow-up.
			persisted := ai.BuildPersistedImageAttachments(stub.captured.ImageDataURL, stub.captured.Attachments)
			if len(persisted) != 1 {
				t.Fatalf("expected 1 persisted attachment, got %d", len(persisted))
			}
			assertCleanDataURL(t, persisted[0].DataURL, tc.mime, tc.forbidden)

			// Follow-up turn re-reads persisted[0].DataURL and sanitizes before outbound LLM call.
			followUpURL, err := ai.SanitizeImageDataURL(persisted[0].DataURL)
			if err != nil || followUpURL == "" {
				t.Fatalf("follow-up SanitizeImageDataURL failed: err=%v", err)
			}
			assertCleanDataURL(t, followUpURL, tc.mime, tc.forbidden)
		})
	}
}

func TestAgentHandler_CreateRun_WritesBackSanitizedAttachmentsAndDeduplicates(t *testing.T) {
	gin.SetMode(gin.TestMode)
	student := &auth.AuthUser{ID: "u_stu_1", SchoolID: "sch_1", Role: "student", PreferredLocale: "zh-CN"}

	cases := []struct {
		name      string
		fileName  string
		mime      string
		dataURL   string
		forbidden []string
	}{
		{
			name:      "small JPEG with EXIF/GPS",
			fileName:  "agent-photo.jpg",
			mime:      "image/jpeg",
			dataURL:   makeHandlerTestJPEGWithExifGPS(t, 16, 8, 6),
			forbidden: []string{"Exif", "GPS_LAT_39.9042", "HOME"},
		},
		{
			name:      "small PNG with eXIf/tEXt",
			fileName:  "agent-shot.png",
			mime:      "image/png",
			dataURL:   makeHandlerTestPNGWithExifGPS(t, 16, 16),
			forbidden: []string{"eXIf", "tEXt", "GPS_HOME_31.2304", "StudentHome"},
		},
		{
			name:      "small WebP with EXIF/XMP/ICCP",
			fileName:  "agent-pic.webp",
			mime:      "image/webp",
			dataURL:   makeHandlerTestWebPWithExifXMP(t, 16, 16),
			forbidden: []string{"EXIF", "XMP ", "ICCP", "GPS_WEBP_30.5928", "STUDENT_HOME_XMP"},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			stub := &capturingAgentRunCreator{}
			h := NewAgentHandler(nil, nil, false)
			h.runCreator = stub

			router := gin.New()
			router.POST("/api/agent/runs", newTestAuthContext(student), h.createRun)

			body, _ := json.Marshal(map[string]any{
				"message":      "帮我分析这道题",
				"imageDataUrl": tc.dataURL,
				"attachments": []map[string]any{
					{"name": tc.fileName, "mimeType": tc.mime, "dataUrl": tc.dataURL},
				},
			})
			req := httptest.NewRequest(http.MethodPost, "/api/agent/runs", bytes.NewReader(body))
			req.Header.Set("Content-Type", "application/json")
			rec := httptest.NewRecorder()
			router.ServeHTTP(rec, req)

			if rec.Code != http.StatusAccepted {
				t.Fatalf("expected 202 Accepted, got %d body=%s", rec.Code, rec.Body.String())
			}
			if len(stub.captured.Attachments) != 1 {
				t.Fatalf("expected 1 sanitized attachment passed to runtime, got %d", len(stub.captured.Attachments))
			}
			if stub.captured.Attachments[0].Name != tc.fileName {
				t.Fatalf("expected attachment name %q preserved, got %q", tc.fileName, stub.captured.Attachments[0].Name)
			}
			if stub.captured.ImageDataURL != stub.captured.Attachments[0].DataURL {
				t.Fatal("expected ImageDataURL to match sanitized Attachments[0].DataURL")
			}
			assertCleanDataURL(t, stub.captured.ImageDataURL, tc.mime, tc.forbidden)
			assertCleanDataURL(t, stub.captured.Attachments[0].DataURL, tc.mime, tc.forbidden)

			persisted := ai.BuildPersistedImageAttachments(stub.captured.ImageDataURL, stub.captured.Attachments)
			if len(persisted) != 1 {
				t.Fatalf("expected 1 persisted agent attachment, got %d", len(persisted))
			}
			assertCleanDataURL(t, persisted[0].DataURL, tc.mime, tc.forbidden)
		})
	}
}
