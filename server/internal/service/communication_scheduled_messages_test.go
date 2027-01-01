package service

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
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

func TestResolveParentMessageClassID(t *testing.T) {
	strPtr := func(s string) *string { return &s }
	eligible := []repository.HomeSchoolContactTeacher{
		{
			TeacherID:        "tch_math",
			ClassID:          "cls_math_a",
			EligibleClassIDs: []string{"cls_math_a", "cls_math_club"},
		},
		{
			TeacherID:        "tch_eng",
			ClassID:          "cls_eng_a",
			EligibleClassIDs: []string{"cls_eng_a"},
		},
	}

	t.Run("nil or blank classId falls back to matched default class", func(t *testing.T) {
		got, err := resolveParentMessageClassID(eligible, "tch_math", nil)
		if err != nil || got != "cls_math_a" {
			t.Fatalf("expected (cls_math_a, nil), got (%q, %v)", got, err)
		}
		got, err = resolveParentMessageClassID(eligible, "tch_math", strPtr("   "))
		if err != nil || got != "cls_math_a" {
			t.Fatalf("expected (cls_math_a, nil) for blank classId, got (%q, %v)", got, err)
		}
	})

	t.Run("multi-class teacher accepts any class in EligibleClassIDs", func(t *testing.T) {
		got, err := resolveParentMessageClassID(eligible, "tch_math", strPtr("cls_math_club"))
		if err != nil || got != "cls_math_club" {
			t.Fatalf("expected (cls_math_club, nil), got (%q, %v)", got, err)
		}
		got, err = resolveParentMessageClassID(eligible, "tch_math", strPtr(" cls_math_a "))
		if err != nil || got != "cls_math_a" {
			t.Fatalf("expected (cls_math_a, nil), got (%q, %v)", got, err)
		}
	})

	t.Run("cross-class invalid classId returns 403 FORBIDDEN", func(t *testing.T) {
		_, err := resolveParentMessageClassID(eligible, "tch_math", strPtr("cls_eng_a"))
		var appErr *apierror.AppError
		if !errors.As(err, &appErr) || appErr.Status != http.StatusForbidden || appErr.Code != "FORBIDDEN" {
			t.Fatalf("expected 403 FORBIDDEN for cross-class classId, got %v", err)
		}
	})

	t.Run("non-eligible teacher returns 403 FORBIDDEN", func(t *testing.T) {
		_, err := resolveParentMessageClassID(eligible, "tch_stranger", strPtr("cls_math_a"))
		var appErr *apierror.AppError
		if !errors.As(err, &appErr) || appErr.Status != http.StatusForbidden || appErr.Code != "FORBIDDEN" {
			t.Fatalf("expected 403 FORBIDDEN for non-eligible teacher, got %v", err)
		}
	})

	t.Run("EligibleClassIDs is omitted from external JSON", func(t *testing.T) {
		raw, err := json.Marshal(eligible[0])
		if err != nil {
			t.Fatalf("marshal failed: %v", err)
		}
		if strings.Contains(string(raw), "EligibleClassIDs") || strings.Contains(string(raw), "eligibleClassIds") || strings.Contains(string(raw), "cls_math_club") {
			t.Fatalf("expected EligibleClassIDs to be omitted from JSON, got %s", string(raw))
		}
	})
}
