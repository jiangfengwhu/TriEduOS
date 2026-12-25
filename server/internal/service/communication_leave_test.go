package service

import (
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

func TestResolveRemindTargets(t *testing.T) {
	unread := []repository.AnnouncementReceiptItem{
		{ParentID: "p1"},
		{ParentID: "p2"},
		{ParentID: "p3"},
	}

	t.Run("explicit single unread parent does not trigger bulk all", func(t *testing.T) {
		targets, isBulk := ResolveRemindTargets(unread, []string{"p2"}, true)
		if isBulk {
			t.Fatalf("expected isBulk=false for explicit single parent")
		}
		if len(targets) != 1 || targets[0] != "p2" {
			t.Fatalf("expected [p2], got %v", targets)
		}
	})

	t.Run("explicit invalid or already-read parent NEVER falls back to bulk all", func(t *testing.T) {
		targets, isBulk := ResolveRemindTargets(unread, []string{"p_already_read", "p_invalid"}, true)
		if isBulk {
			t.Fatalf("expected isBulk=false when explicit targets filter to empty")
		}
		if len(targets) != 0 {
			t.Fatalf("expected 0 targets, got %v", targets)
		}
	})

	t.Run("explicit empty slice NEVER falls back to bulk all", func(t *testing.T) {
		targets, isBulk := ResolveRemindTargets(unread, []string{}, true)
		if isBulk {
			t.Fatalf("expected isBulk=false when explicit empty slice passed")
		}
		if len(targets) != 0 {
			t.Fatalf("expected 0 targets, got %v", targets)
		}
	})

	t.Run("omitted target list triggers bulk all unread", func(t *testing.T) {
		targets, isBulk := ResolveRemindTargets(unread, nil, false)
		if !isBulk {
			t.Fatalf("expected isBulk=true when explicitTargets=false")
		}
		if len(targets) != 3 {
			t.Fatalf("expected 3 unread targets, got %v", targets)
		}
	})
}

func TestLeaveRequestsOverlap(t *testing.T) {
	tests := []struct {
		name                             string
		startA, endA, slotA              string
		startB, endB, slotB              string
		wantOverlap                      bool
	}{
		{"disjoint dates", "2026-12-20", "2026-12-21", "full_day", "2026-12-22", "2026-12-23", "full_day", false},
		{"same day full_day vs full_day", "2026-12-25", "2026-12-25", "full_day", "2026-12-25", "2026-12-25", "full_day", true},
		{"same day full_day vs morning", "2026-12-25", "2026-12-25", "full_day", "2026-12-25", "2026-12-25", "morning", true},
		{"same day morning vs morning", "2026-12-25", "2026-12-25", "morning", "2026-12-25", "2026-12-25", "morning", true},
		{"same day morning vs afternoon allowed", "2026-12-25", "2026-12-25", "morning", "2026-12-25", "2026-12-25", "afternoon", false},
		{"multi-day overlapping single-day afternoon", "2026-12-24", "2026-12-26", "full_day", "2026-12-25", "2026-12-25", "afternoon", true},
		{"empty slot defaults to full_day", "2026-12-25", "2026-12-25", "", "2026-12-25", "2026-12-25", "morning", true},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := LeaveRequestsOverlap(tc.startA, tc.endA, tc.slotA, tc.startB, tc.endB, tc.slotB)
			if got != tc.wantOverlap {
				t.Fatalf("LeaveRequestsOverlap(%s..%s %s, %s..%s %s) = %v, want %v",
					tc.startA, tc.endA, tc.slotA, tc.startB, tc.endB, tc.slotB, got, tc.wantOverlap)
			}
		})
	}
}

func TestNormalizeLeaveDurationSlot(t *testing.T) {
	if slot, ok := NormalizeLeaveDurationSlot(""); !ok || slot != "full_day" {
		t.Fatalf("expected empty to default to full_day, got %q (%v)", slot, ok)
	}
	if slot, ok := NormalizeLeaveDurationSlot("morning"); !ok || slot != "morning" {
		t.Fatalf("expected morning, got %q (%v)", slot, ok)
	}
	if slot, ok := NormalizeLeaveDurationSlot("afternoon"); !ok || slot != "afternoon" {
		t.Fatalf("expected afternoon, got %q (%v)", slot, ok)
	}
	if _, ok := NormalizeLeaveDurationSlot("evening"); ok {
		t.Fatalf("expected evening to be rejected")
	}
}
