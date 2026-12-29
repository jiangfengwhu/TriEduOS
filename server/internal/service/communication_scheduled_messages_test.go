package service

import (
	"testing"
	"time"
)

func TestParseScheduledMessageTime(t *testing.T) {
	now := time.Date(2026, 12, 24, 15, 0, 0, 0, time.UTC)
	strPtr := func(s string) *string { return &s }

	t.Run("nil or blank returns nil without error", func(t *testing.T) {
		got, err := parseScheduledMessageTime(nil, now)
		if err != nil || got != nil {
			t.Fatalf("expected (nil, nil), got (%v, %v)", got, err)
		}
		got, err = parseScheduledMessageTime(strPtr("   "), now)
		if err != nil || got != nil {
			t.Fatalf("expected (nil, nil) for whitespace, got (%v, %v)", got, err)
		}
	})

	t.Run("valid future RFC3339 timestamp succeeds", func(t *testing.T) {
		target := "2026-12-25T07:00:00+08:00"
		got, err := parseScheduledMessageTime(strPtr(target), now)
		if err != nil || got == nil {
			t.Fatalf("expected valid parsed time, got (%v, %v)", got, err)
		}
		want := time.Date(2026, 12, 24, 23, 0, 0, 0, time.UTC)
		if !got.Equal(want) {
			t.Fatalf("got %v, want %v", *got, want)
		}
	})

	t.Run("past or equal timestamp rejected", func(t *testing.T) {
		if _, err := parseScheduledMessageTime(strPtr(now.Format(time.RFC3339)), now); err == nil {
			t.Fatalf("expected error for equal timestamp")
		}
		if _, err := parseScheduledMessageTime(strPtr(now.Add(-time.Minute).Format(time.RFC3339)), now); err == nil {
			t.Fatalf("expected error for past timestamp")
		}
	})

	t.Run("beyond 7 days rejected", func(t *testing.T) {
		farFuture := now.Add(8 * 24 * time.Hour).Format(time.RFC3339)
		if _, err := parseScheduledMessageTime(strPtr(farFuture), now); err == nil {
			t.Fatalf("expected error for timestamp > 7 days in future")
		}
	})

	t.Run("malformed timestamp rejected", func(t *testing.T) {
		if _, err := parseScheduledMessageTime(strPtr("tomorrow 07:00"), now); err == nil {
			t.Fatalf("expected error for malformed timestamp")
		}
	})
}
