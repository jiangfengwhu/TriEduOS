package agent

import (
	"encoding/json"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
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
