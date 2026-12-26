package ai

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"image"
	"image/color"
	"image/png"
	"strings"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
)

func makeTestPNGDataURL(t *testing.T, w, h int) string {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.SetRGBA(x, y, color.RGBA{
				R: uint8((x * 7 + y * 3) % 256),
				G: uint8((x * 5 + y * 11) % 256),
				B: uint8((x * 13 + y * 17) % 256),
				A: 255,
			})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("png.Encode failed: %v", err)
	}
	return "data:image/png;base64," + base64.StdEncoding.EncodeToString(buf.Bytes())
}

func TestBuildPersistedImageAttachments_CompressesLargeImageWithinBudget(t *testing.T) {
	largeDataURL := makeTestPNGDataURL(t, 1280, 960)
	atts := BuildPersistedImageAttachments("", []ImageAttachment{{
		Name:     "homework-photo.png",
		MimeType: "image/png",
		DataURL:  largeDataURL,
	}})
	if len(atts) != 1 {
		t.Fatalf("expected 1 persisted attachment, got %d", len(atts))
	}
	if len(atts[0].DataURL) > MaxPersistedThumbnailBytes {
		t.Fatalf("expected thumbnail <= %d bytes, got %d", MaxPersistedThumbnailBytes, len(atts[0].DataURL))
	}
	if !strings.HasPrefix(atts[0].DataURL, "data:image/") {
		t.Fatalf("expected valid image data URL, got prefix %q", atts[0].DataURL[:min(24, len(atts[0].DataURL))])
	}
	if atts[0].Name != "homework-photo.png" {
		t.Fatalf("expected attachment name preserved, got %q", atts[0].Name)
	}
}

func TestBuildPersistedImageAttachments_DeduplicatesImageDataURLAndAttachments(t *testing.T) {
	smallDataURL := makeTestPNGDataURL(t, 64, 64)
	atts := BuildPersistedImageAttachments(smallDataURL, []ImageAttachment{{
		Name:     "problem.png",
		MimeType: "image/png",
		DataURL:  smallDataURL,
	}})
	if len(atts) != 1 {
		t.Fatalf("expected duplicate imageDataUrl + attachments to collapse to 1, got %d", len(atts))
	}
}

func TestRegistry_RequireBYOKGuardRejectsEmptyAPIKey(t *testing.T) {
	reg := NewRegistry(config.AIConfig{DefaultProvider: "mock"}, nil)
	ctx := WithRequireBYOK(context.Background())

	_, err := reg.Chat(ctx, ChatRequest{
		Provider: ProviderMock,
		Messages: []Message{{Role: "user", Content: "Hello"}},
	})
	if !errors.Is(err, ErrBYOKRequired) {
		t.Fatalf("expected ErrBYOKRequired when IsRequireBYOK(ctx) and APIKey is empty, got %v", err)
	}

	testRes := reg.TestConnection(ctx, TestConnectionRequest{
		Provider: "mock",
	})
	if testRes.OK || !strings.Contains(testRes.Error, ErrCodeBYOKRequired) {
		t.Fatalf("expected TestConnection to fail with %s when IsRequireBYOK(ctx) and APIKey is empty, got %+v", ErrCodeBYOKRequired, testRes)
	}

	// Supplying an explicit non-empty APIKey satisfies the guard.
	resp, err := reg.Chat(ctx, ChatRequest{
		Provider: ProviderMock,
		APIKey:   "sk-user-byok-key",
		Messages: []Message{{Role: "user", Content: "Hello"}},
	})
	if err != nil {
		t.Fatalf("expected Chat with explicit apiKey to succeed, got %v", err)
	}
	if strings.TrimSpace(resp.Reply) == "" {
		t.Fatalf("expected non-empty reply")
	}
}
