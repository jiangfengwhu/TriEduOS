package agent

import (
	"encoding/json"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

func TestExtractRetryAttachments_PrefersOriginalMessageImageAndFallsBackToPersisted(t *testing.T) {
	origDataURL := "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
	thumbDataURL := "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/"

	msgsBytes, _ := json.Marshal([]ai.Message{
		{Role: "user", Content: "请看图", ImageDataURL: origDataURL},
	})
	attsBytes, _ := json.Marshal([]ai.ImageAttachment{
		{Name: "math-q1.png", MimeType: "image/jpeg", DataURL: thumbDataURL},
	})

	rowWithMsgImg := runRow{
		MessagesJSON:    string(msgsBytes),
		AttachmentsJSON: string(attsBytes),
	}
	got := extractRetryAttachments(rowWithMsgImg)
	if len(got) != 1 || got[0].DataURL != origDataURL || got[0].Name != "math-q1.png" {
		t.Fatalf("expected original image from messages_json with preserved name, got %+v", got)
	}

	// When messages_json no longer carries ImageDataURL, fall back to persisted thumbnail attachments.
	rowThumbOnly := runRow{
		MessagesJSON:    `[{"role":"user","content":"请看图"}]`,
		AttachmentsJSON: string(attsBytes),
	}
	gotThumb := extractRetryAttachments(rowThumbOnly)
	if len(gotThumb) != 1 || gotThumb[0].DataURL != thumbDataURL {
		t.Fatalf("expected fallback to persisted attachments_json, got %+v", gotThumb)
	}

	// Verify mapRunRow exposes persisted attachments.
	item := mapRunRow(rowThumbOnly)
	if len(item.Attachments) != 1 || item.Attachments[0].Name != "math-q1.png" {
		t.Fatalf("expected mapRunRow to populate Attachments, got %+v", item.Attachments)
	}
}

func TestExtractRetryAttachments_MultiImageAndLegacyCompat(t *testing.T) {
	img1 := "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
	img2 := "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
	img3 := "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPj/HwADBwIAMCbHYQAAAABJRU5ErkJggg=="
	img4 := "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg=="
	thumb1 := "data:image/jpeg;base64,/9j/thumb1"
	thumb2 := "data:image/jpeg;base64,/9j/thumb2"
	thumb3 := "data:image/jpeg;base64,/9j/thumb3"

	t.Run("recovers all 4 multi-image attachments in order with aligned metadata", func(t *testing.T) {
		msgsBytes, _ := json.Marshal([]ai.Message{
			buildAgentUserMessage("请批改这四道题", img1, []string{img1, img2, img3, img4}),
		})
		attsBytes, _ := json.Marshal([]ai.ImageAttachment{
			{Name: "q1.png", MimeType: "image/png", DataURL: thumb1},
			{Name: "q2.png", MimeType: "image/png", DataURL: thumb2},
			{Name: "", MimeType: "image/png", DataURL: thumb3},
			{Name: "q4.png", MimeType: "image/png", DataURL: thumb3},
		})
		got := extractRetryAttachments(runRow{
			MessagesJSON:    string(msgsBytes),
			AttachmentsJSON: string(attsBytes),
		})
		if len(got) != 4 {
			t.Fatalf("expected 4 recovered attachments, got %d (%+v)", len(got), got)
		}
		wantURLs := []string{img1, img2, img3, img4}
		wantNames := []string{"q1.png", "q2.png", "image", "q4.png"}
		for i := range wantURLs {
			if got[i].DataURL != wantURLs[i] {
				t.Fatalf("attachment[%d] DataURL mismatch: want %q, got %q", i, wantURLs[i], got[i].DataURL)
			}
			if got[i].Name != wantNames[i] {
				t.Fatalf("attachment[%d] Name mismatch: want %q, got %q", i, wantNames[i], got[i].Name)
			}
		}
	})

	t.Run("recovers legacy pre-fix single-image messages_json with multi-image attachments_json", func(t *testing.T) {
		msgsBytes, _ := json.Marshal([]ai.Message{
			{Role: "user", Content: "请看这三页作业", ImageDataURL: img1},
		})
		attsBytes, _ := json.Marshal([]ai.ImageAttachment{
			{Name: "page1.png", MimeType: "image/jpeg", DataURL: thumb1},
			{Name: "page2.png", MimeType: "image/jpeg", DataURL: thumb2},
			{Name: "", MimeType: "image/jpeg", DataURL: thumb3},
		})
		got := extractRetryAttachments(runRow{
			MessagesJSON:    string(msgsBytes),
			AttachmentsJSON: string(attsBytes),
		})
		if len(got) != 3 {
			t.Fatalf("expected 3 recovered attachments for legacy record, got %d (%+v)", len(got), got)
		}
		if got[0].DataURL != img1 || got[0].Name != "page1.png" {
			t.Fatalf("expected first image to keep high-res original with name page1.png, got %+v", got[0])
		}
		if got[1].DataURL != thumb2 || got[1].Name != "page2.png" {
			t.Fatalf("expected second image from persisted attachments, got %+v", got[1])
		}
		if got[2].DataURL != thumb3 || got[2].Name != "image" {
			t.Fatalf("expected third image from persisted attachments with fallback name, got %+v", got[2])
		}
	})
}

func TestBuildAgentUserMessage_MultiImageSerializationAndMasking(t *testing.T) {
	img1 := "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
	img2 := "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
	img3 := "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPj/HwADBwIAMCbHYQAAAABJRU5ErkJggg=="

	sanitized, err := ai.ResolveEffectiveImageAttachments("", []ai.ImageAttachment{
		{Name: "p1.png", DataURL: img1},
		{Name: "p2.png", DataURL: img2},
		{Name: "p3.png", DataURL: img3},
	})
	if err != nil {
		t.Fatalf("ResolveEffectiveImageAttachments failed: %v", err)
	}
	urls := make([]string, len(sanitized))
	for i, att := range sanitized {
		urls[i] = att.DataURL
	}

	userMsg := buildAgentUserMessage("请帮张小明分析这三张题图", urls[0], urls)
	rawBytes, err := json.Marshal([]ai.Message{userMsg})
	if err != nil {
		t.Fatalf("marshal messages_json failed: %v", err)
	}
	var decoded []ai.Message
	if err := json.Unmarshal(rawBytes, &decoded); err != nil {
		t.Fatalf("unmarshal messages_json failed: %v", err)
	}

	pii := service.NewPIISanitizer()
	pii.RegisterStudentName("张小明")
	masked := pii.MaskMessages(decoded)
	if len(masked) != 1 {
		t.Fatalf("expected 1 masked message, got %d", len(masked))
	}
	effective := masked[0].EffectiveImageDataURLs()
	if len(effective) != 3 {
		t.Fatalf("expected 3 effective image URLs sent to model, got %d (%+v)", len(effective), effective)
	}
	for i, want := range []string{img1, img2, img3} {
		if effective[i] != want {
			t.Fatalf("effective[%d] mismatch: want %q, got %q", i, want, effective[i])
		}
	}

	// 单图消息经 EffectiveImageDataURLs 去重后仍只有 1 张图片
	singleMsg := buildAgentUserMessage("单图提问", img1, []string{img1})
	if gotSingle := singleMsg.EffectiveImageDataURLs(); len(gotSingle) != 1 || gotSingle[0] != img1 {
		t.Fatalf("expected single image deduplicated to len=1, got %+v", gotSingle)
	}
}

