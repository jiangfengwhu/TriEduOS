package repository

import (
	"testing"
	"time"
)

func TestNormalizeListCommentsOptions(t *testing.T) {
	gotDefault := NormalizeListCommentsOptions(ListCommentsOptions{})
	if gotDefault.Limit != DefaultClassCommentPageSize || gotDefault.Offset != 0 || gotDefault.Before != "" {
		t.Fatalf("expected default options, got %+v", gotDefault)
	}

	gotClamped := NormalizeListCommentsOptions(ListCommentsOptions{
		Limit:  999,
		Offset: -10,
		Before: "  2026-12-27T10:00:00Z  ",
	})
	if gotClamped.Limit != MaxClassCommentPageSize || gotClamped.Offset != 0 || gotClamped.Before != "2026-12-27T10:00:00Z" {
		t.Fatalf("expected clamped options, got %+v", gotClamped)
	}
}

func TestCommentBeforeCursorRoundTrip(t *testing.T) {
	ts := "2026-12-27T10:15:30.123456Z"
	cursor := FormatCommentBeforeCursor(ts, "cmt_abc123")
	if cursor != ts+"|cmt_abc123" {
		t.Fatalf("unexpected cursor format: %q", cursor)
	}

	parsedTime, parsedID, ok := ParseCommentBeforeCursor(cursor)
	if !ok {
		t.Fatalf("expected cursor to parse")
	}
	wantTime, _ := time.Parse(time.RFC3339Nano, ts)
	if !parsedTime.Equal(wantTime) || parsedID != "cmt_abc123" {
		t.Fatalf("unexpected parsed cursor: time=%v id=%q", parsedTime, parsedID)
	}

	// Plain timestamp cursor
	plainTime, plainID, ok := ParseCommentBeforeCursor(ts)
	if !ok || !plainTime.Equal(wantTime) || plainID != "" {
		t.Fatalf("expected plain timestamp cursor to parse, got ok=%v time=%v id=%q", ok, plainTime, plainID)
	}

	// Invalid cursor
	if _, _, ok := ParseCommentBeforeCursor("not-a-timestamp"); ok {
		t.Fatalf("expected invalid cursor to return ok=false")
	}
}
