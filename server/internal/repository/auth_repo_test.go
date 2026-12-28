package repository

import (
	"errors"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

func TestScanAuthUser(t *testing.T) {
	t.Run("standard user", func(t *testing.T) {
		got, err := scanAuthUser(fakeRowScanner{
			values: []any{
				"usr_custom_teacher_99", "sch_01", "teacher@school.edu", "13800138000", "avatars/t1.png",
				"张老师", "Ms. Zhang", "teacher", "zh-CN",
			},
		})
		if err != nil {
			t.Fatalf("scanAuthUser unexpected error: %v", err)
		}
		if got.ID != "usr_custom_teacher_99" || got.SchoolID != "sch_01" || got.Email != "teacher@school.edu" {
			t.Fatalf("unexpected identity fields: %+v", got)
		}
		if got.Phone != "13800138000" || got.AvatarKey != "avatars/t1.png" || got.PreferredLocale != "zh-CN" {
			t.Fatalf("unexpected profile fields: %+v", got)
		}
		if got.IsDemo {
			t.Fatalf("expected IsDemo=false for non-demo user %q", got.ID)
		}
	})

	t.Run("demo user sets IsDemo", func(t *testing.T) {
		got, err := scanAuthUser(fakeRowScanner{
			values: []any{
				"usr_teacher_01", "sch_demo", "demo@school.edu", "", "",
				"演示教师", "Demo Teacher", "teacher", "en",
			},
		})
		if err != nil {
			t.Fatalf("scanAuthUser unexpected error: %v", err)
		}
		if got.IsDemo != auth.IsDemoUserID(got.ID) || !got.IsDemo {
			t.Fatalf("expected IsDemo=true for %q, got %v", got.ID, got.IsDemo)
		}
	})

	t.Run("propagates scan error", func(t *testing.T) {
		wantErr := errors.New("scan auth user boom")
		if _, err := scanAuthUser(fakeRowScanner{err: wantErr}); !errors.Is(err, wantErr) {
			t.Fatalf("expected error %v, got %v", wantErr, err)
		}
	})
}

func TestScanUserWithCredentials(t *testing.T) {
	t.Run("valid row with demo detection", func(t *testing.T) {
		got, err := scanUserWithCredentials(fakeRowScanner{
			values: []any{
				"usr_teacher_01", "sch_01", "t@school.edu", "", "",
				"王老师", "Mr. Wang", "teacher", "zh-CN", "active",
				"hash_abc", "salt_xyz", 120000,
			},
		})
		if err != nil {
			t.Fatalf("scanUserWithCredentials unexpected error: %v", err)
		}
		if got.User.ID != "usr_teacher_01" || !got.User.IsDemo {
			t.Fatalf("expected demo user, got %+v", got.User)
		}
		if got.Status != "active" || got.PasswordHash != "hash_abc" || got.PasswordSalt != "salt_xyz" || got.Iterations != 120000 {
			t.Fatalf("unexpected credential fields: %+v", got)
		}
	})

	t.Run("propagates scan error", func(t *testing.T) {
		wantErr := errors.New("scan credentials boom")
		if _, err := scanUserWithCredentials(fakeRowScanner{err: wantErr}); !errors.Is(err, wantErr) {
			t.Fatalf("expected error %v, got %v", wantErr, err)
		}
	})
}

func TestScanParentLinkCodeInfo(t *testing.T) {
	exp := time.Date(2026, 6, 1, 12, 30, 0, 0, time.UTC)
	created := time.Date(2026, 5, 1, 8, 15, 0, 0, time.UTC)

	t.Run("reusable code calculates remaining uses and formats ISO timestamps", func(t *testing.T) {
		got, err := scanParentLinkCodeInfo(fakeRowScanner{
			values: []any{"plc_01", "usr_stu_01", "ABCD1234", 0, 4, 1, exp, created},
		})
		if err != nil {
			t.Fatalf("scanParentLinkCodeInfo unexpected error: %v", err)
		}
		if got.IsUsed {
			t.Fatalf("expected IsUsed=false, got true")
		}
		if got.RemainingUses != 3 {
			t.Fatalf("expected RemainingUses=3, got %d", got.RemainingUses)
		}
		if got.ExpiresAt != FormatISO(exp) || got.CreatedAt != FormatISO(created) {
			t.Fatalf("unexpected formatted timestamps: expires=%q created=%q", got.ExpiresAt, got.CreatedAt)
		}
	})

	t.Run("exhausted use_count clamps RemainingUses to 0 and marks IsUsed", func(t *testing.T) {
		got, err := scanParentLinkCodeInfo(fakeRowScanner{
			values: []any{"plc_02", "usr_stu_02", "EFGH5678", 0, 2, 3, exp, created},
		})
		if err != nil {
			t.Fatalf("scanParentLinkCodeInfo unexpected error: %v", err)
		}
		if !got.IsUsed {
			t.Fatalf("expected IsUsed=true when use_count >= max_uses")
		}
		if got.RemainingUses != 0 {
			t.Fatalf("expected RemainingUses=0, got %d", got.RemainingUses)
		}
	})

	t.Run("explicit is_used flag marks IsUsed", func(t *testing.T) {
		got, err := scanParentLinkCodeInfo(fakeRowScanner{
			values: []any{"plc_03", "usr_stu_03", "IJKL9012", 1, 4, 0, exp, created},
		})
		if err != nil {
			t.Fatalf("scanParentLinkCodeInfo unexpected error: %v", err)
		}
		if !got.IsUsed || got.RemainingUses != 4 {
			t.Fatalf("unexpected link code state: %+v", got)
		}
	})

	t.Run("propagates scan error", func(t *testing.T) {
		wantErr := errors.New("scan link code boom")
		if _, err := scanParentLinkCodeInfo(fakeRowScanner{err: wantErr}); !errors.Is(err, wantErr) {
			t.Fatalf("expected error %v, got %v", wantErr, err)
		}
	})
}

func TestScanSessionRow(t *testing.T) {
	now := time.Date(2026, 5, 10, 9, 0, 0, 0, time.UTC)
	exp := now.Add(24 * time.Hour)

	t.Run("with nullable LastActiveAt nil and non-nil", func(t *testing.T) {
		gotNil, err := scanSessionRow(fakeRowScanner{
			values: []any{"ses_01", "hash_01", "desktop", "Chrome", "macOS", "127.0.0.1", "Chrome on macOS", (*time.Time)(nil), now, exp},
		})
		if err != nil {
			t.Fatalf("scanSessionRow unexpected error: %v", err)
		}
		if gotNil.ID != "ses_01" || gotNil.LastActiveAt != nil || !gotNil.ExpiresAt.Equal(exp) {
			t.Fatalf("unexpected session row: %+v", gotNil)
		}

		last := now.Add(time.Minute)
		gotNonNil, err := scanSessionRow(fakeRowScanner{
			values: []any{"ses_02", "hash_02", "mobile", "Safari", "iOS", "10.0.0.1", "Safari on iOS", &last, now, exp},
		})
		if err != nil {
			t.Fatalf("scanSessionRow unexpected error: %v", err)
		}
		if gotNonNil.LastActiveAt == nil || !gotNonNil.LastActiveAt.Equal(last) {
			t.Fatalf("expected LastActiveAt=%v, got %v", last, gotNonNil.LastActiveAt)
		}
	})

	t.Run("propagates scan error", func(t *testing.T) {
		wantErr := errors.New("scan session boom")
		if _, err := scanSessionRow(fakeRowScanner{err: wantErr}); !errors.Is(err, wantErr) {
			t.Fatalf("expected error %v, got %v", wantErr, err)
		}
	})
}

func TestScanUserIdentityRow(t *testing.T) {
	created := time.Date(2026, 4, 1, 10, 0, 0, 0, time.UTC)
	updated := created.Add(time.Hour)

	t.Run("valid row", func(t *testing.T) {
		got, err := scanUserIdentityRow(fakeRowScanner{
			values: []any{"uid_01", "usr_01", "google", "sub_123", "user@example.com", true, "Alex", created, updated},
		})
		if err != nil {
			t.Fatalf("scanUserIdentityRow unexpected error: %v", err)
		}
		if got.ID != "uid_01" || got.Provider != "google" || got.ProviderSubject != "sub_123" || !got.EmailVerified {
			t.Fatalf("unexpected identity row: %+v", got)
		}
		if !got.CreatedAt.Equal(created) || !got.UpdatedAt.Equal(updated) {
			t.Fatalf("unexpected timestamps: %+v", got)
		}
	})

	t.Run("propagates scan error", func(t *testing.T) {
		wantErr := errors.New("scan identity boom")
		if _, err := scanUserIdentityRow(fakeRowScanner{err: wantErr}); !errors.Is(err, wantErr) {
			t.Fatalf("expected error %v, got %v", wantErr, err)
		}
	})
}
