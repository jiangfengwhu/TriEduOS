package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
	"github.com/jiangfengwhu/TriEduOS/server/internal/storage"
)

func TestStorageHandlerUploadSizeLimitsAndSpoofingRejection(t *testing.T) {
	gin.SetMode(gin.TestMode)
	store, err := storage.NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatalf("NewLocalStorage: %v", err)
	}
	svc := service.NewStorageService(store, nil, nil)
	teacher := &auth.AuthUser{ID: "usr_t1", SchoolID: "sch_1", Role: "teacher", DisplayName: "林老师"}
	sessions := &handlerTestSessionStore{
		users: map[string]*auth.AuthUser{
			auth.HashSessionToken("teacher-tok"): teacher,
		},
	}
	authenticator := auth.NewAuthenticator(auth.DefaultSessionCookieName, sessions)
	h := NewStorageHandler(svc, authenticator, false)

	engine := gin.New()
	h.RegisterRoutes(engine.Group("/api"))

	// 1. Oversized JSON upload (> 2 MiB) -> 413 PAYLOAD_TOO_LARGE
	oversizedJSON := `{"category":"lesson-materials","filename":"big.txt","contentType":"text/plain","content":"` +
		strings.Repeat("a", int(MaxJSONUploadBodyBytes)+128) + `"}`
	reqBigJSON := httptest.NewRequest(http.MethodPost, "/api/storage/upload", strings.NewReader(oversizedJSON))
	reqBigJSON.Header.Set("Content-Type", "application/json")
	reqBigJSON.Header.Set("Authorization", "Bearer teacher-tok")
	recBigJSON := httptest.NewRecorder()
	engine.ServeHTTP(recBigJSON, reqBigJSON)
	if recBigJSON.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("oversized JSON upload: expected 413, got %d (%s)", recBigJSON.Code, recBigJSON.Body.String())
	}
	if !strings.Contains(recBigJSON.Body.String(), "PAYLOAD_TOO_LARGE") {
		t.Fatalf("expected PAYLOAD_TOO_LARGE code, got %s", recBigJSON.Body.String())
	}

	// 2. HTML disguised as PNG via multipart -> 400 UNSUPPORTED_MEDIA_TYPE and zero files persisted
	var mpBuf bytes.Buffer
	mw := multipart.NewWriter(&mpBuf)
	_ = mw.WriteField("category", "lesson-materials")
	fw, _ := mw.CreateFormFile("file", "spoof.png")
	_, _ = fw.Write([]byte("<html><script>alert(1)</script></html>"))
	_ = mw.Close()

	reqSpoof := httptest.NewRequest(http.MethodPost, "/api/storage/upload", &mpBuf)
	reqSpoof.Header.Set("Content-Type", mw.FormDataContentType())
	reqSpoof.Header.Set("Authorization", "Bearer teacher-tok")
	recSpoof := httptest.NewRecorder()
	engine.ServeHTTP(recSpoof, reqSpoof)
	if recSpoof.Code != http.StatusBadRequest {
		t.Fatalf("spoofed PNG multipart upload: expected 400, got %d (%s)", recSpoof.Code, recSpoof.Body.String())
	}

	// 3. Valid PNG multipart upload -> 201 Created
	var validBuf bytes.Buffer
	mw2 := multipart.NewWriter(&validBuf)
	_ = mw2.WriteField("category", "lesson-materials")
	fw2, _ := mw2.CreateFormFile("file", "diagram.png")
	_, _ = fw2.Write([]byte{
		0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
		0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
		0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
		0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
		0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41,
		0x54, 0x78, 0x9c, 0x63, 0x64, 0xf8, 0xcf, 0x50,
		0x0f, 0x00, 0x03, 0x86, 0x01, 0x80, 0x5a, 0x34,
		0x7d, 0x6b, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45,
		0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
	})
	_ = mw2.Close()

	reqValid := httptest.NewRequest(http.MethodPost, "/api/storage/upload", &validBuf)
	reqValid.Header.Set("Content-Type", mw2.FormDataContentType())
	reqValid.Header.Set("Authorization", "Bearer teacher-tok")
	recValid := httptest.NewRecorder()
	engine.ServeHTTP(recValid, reqValid)
	if recValid.Code != http.StatusCreated {
		t.Fatalf("valid PNG multipart upload: expected 201, got %d (%s)", recValid.Code, recValid.Body.String())
	}
	var resp struct {
		Object storage.ObjectSummary `json:"object"`
	}
	if err := json.Unmarshal(recValid.Body.Bytes(), &resp); err != nil || resp.Object.ContentType != "image/png" {
		t.Fatalf("unexpected valid upload response: %s", recValid.Body.String())
	}

	// Ensure only the 1 valid file was persisted
	items, err := store.List(context.Background(), "")
	if err != nil || len(items) != 1 {
		t.Fatalf("expected exactly 1 persisted object, got %d (err=%v)", len(items), err)
	}
}
