package ai

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
)

const testSamplePNGDataURL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
const testSampleJPEGDataURL = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q=="
const testSampleWEBPDataURL = "data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA="

func TestValidateChatImageDataURL(t *testing.T) {
	t.Run("accepts PNG JPEG WebP and empty string", func(t *testing.T) {
		for _, tc := range []struct {
			input      string
			wantPrefix string
		}{
			{"", ""},
			{testSamplePNGDataURL, "data:image/png;base64,"},
			{testSampleJPEGDataURL, "data:image/jpeg;base64,"},
			{testSampleWEBPDataURL, "data:image/webp;base64,"},
		} {
			got, err := ValidateChatImageDataURL(tc.input)
			if err != nil {
				t.Fatalf("expected valid image %q, got err=%v", tc.input, err)
			}
			if tc.wantPrefix == "" {
				if got != "" {
					t.Fatalf("expected empty output, got %q", got)
				}
				continue
			}
			if !strings.HasPrefix(got, tc.wantPrefix) {
				t.Fatalf("expected prefix %q, got %q", tc.wantPrefix, got)
			}
		}
	})

	t.Run("rejects unsupported MIME types with Chinese error", func(t *testing.T) {
		for _, bad := range []string{
			"data:image/gif;base64,R0lGODlhAQABAAAAACw=",
			"data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
			"https://example.com/photo.png",
			"data:text/plain;base64,SGVsbG8=",
		} {
			_, err := ValidateChatImageDataURL(bad)
			if err == nil {
				t.Fatalf("expected error for %q", bad)
			}
			appErr, ok := errors.AsType[*apierror.AppError](err)
			if !ok {
				t.Fatalf("expected apierror.AppError, got %T", err)
			}
			if appErr.Code != "INVALID_IMAGE_FORMAT" {
				t.Fatalf("expected INVALID_IMAGE_FORMAT, got %q", appErr.Code)
			}
			if !strings.Contains(appErr.Message, "PNG") {
				t.Fatalf("expected clear Chinese message, got %q", appErr.Message)
			}
		}
	})

	t.Run("rejects oversized data URL with IMAGE_TOO_LARGE", func(t *testing.T) {
		huge := "data:image/png;base64," + strings.Repeat("A", MaxChatImageDataURLBytes+64)
		_, err := ValidateChatImageDataURL(huge)
		if err == nil {
			t.Fatal("expected error for oversized image")
		}
		if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Code != "IMAGE_TOO_LARGE" {
			t.Fatalf("expected IMAGE_TOO_LARGE AppError, got %v", err)
		}
	})
}

func TestResolveEffectiveImageDataURL(t *testing.T) {
	got, err := ResolveEffectiveImageDataURL("", nil)
	if err != nil || got != "" {
		t.Fatalf("expected empty result for pure text, got %q err=%v", got, err)
	}

	got, err = ResolveEffectiveImageDataURL("", []ImageAttachment{
		{Name: "q1.png", MimeType: "image/png", DataURL: testSamplePNGDataURL},
	})
	if err != nil || !strings.HasPrefix(got, "data:image/png;base64,") {
		t.Fatalf("expected sanitized attachment data URL, got %q err=%v", got, err)
	}

	_, err = ResolveEffectiveImageDataURL(testSamplePNGDataURL, []ImageAttachment{
		{Name: "bad.gif", DataURL: "data:image/gif;base64,R0lGODlhAQABAAAAACw="},
	})
	if err == nil {
		t.Fatal("expected invalid attachment in list to fail validation")
	}
}

func TestRegistryCheckVisionSupport(t *testing.T) {
	mockOnly := NewRegistry(config.AIConfig{DefaultProvider: string(ProviderMock)}, nil)

	if err := mockOnly.CheckVisionSupport(context.Background(), "", "", ""); err == nil {
		t.Fatal("expected mock-only registry to reject vision request")
	} else {
		appErr, ok := errors.AsType[*apierror.AppError](err)
		if !ok || appErr.Code != "VISION_NOT_SUPPORTED" {
			t.Fatalf("expected VISION_NOT_SUPPORTED, got %v", err)
		}
		if !strings.Contains(appErr.Message, "暂不支持图片识图") {
			t.Fatalf("expected Chinese guidance message, got %q", appErr.Message)
		}
	}

	if err := mockOnly.CheckVisionSupport(context.Background(), ProviderMock, "", ""); err == nil {
		t.Fatal("expected explicit mock provider to reject vision request")
	}

	// Explicit vision-capable provider or inline BYOK key passes
	if err := mockOnly.CheckVisionSupport(context.Background(), ProviderOpenAI, "sk-test", ""); err != nil {
		t.Fatalf("expected explicit OpenAI provider to support vision, got %v", err)
	}
	if err := mockOnly.CheckVisionSupport(context.Background(), "", "sk-inline-test", ""); err != nil {
		t.Fatalf("expected inline BYOK credential to support vision, got %v", err)
	}

	// Server-configured Gemini provider supports vision
	geminiReg := NewRegistry(config.AIConfig{
		DefaultProvider: string(ProviderGemini),
		GeminiAPIKey:    "gm-test-key",
	}, nil)
	if err := geminiReg.CheckVisionSupport(context.Background(), "", "", ""); err != nil {
		t.Fatalf("expected configured Gemini provider to support vision, got %v", err)
	}
}

func TestBuildSocraticTutorMessages_InjectsImageDataURL(t *testing.T) {
	msgs := buildSocraticTutorMessages(SocraticTutorInput{
		Subject:        "数学",
		StudentMessage: "请看这道几何题",
		ImageDataURL:   testSamplePNGDataURL,
		ScaffoldStage:  "understand",
	}, "zh-CN")

	if len(msgs) < 2 {
		t.Fatalf("expected system + user messages, got %d", len(msgs))
	}
	last := msgs[len(msgs)-1]
	if last.Role != "user" {
		t.Fatalf("expected last role user, got %q", last.Role)
	}
	if last.ImageDataURL != testSamplePNGDataURL {
		t.Fatalf("expected ImageDataURL injected into user message, got %q", last.ImageDataURL)
	}

	plainMsgs := buildSocraticTutorMessages(SocraticTutorInput{
		Subject:        "数学",
		StudentMessage: "纯文本提问",
		ScaffoldStage:  "understand",
	}, "zh-CN")
	if plainMsgs[len(plainMsgs)-1].ImageDataURL != "" {
		t.Fatalf("expected empty ImageDataURL for pure-text request")
	}
}
