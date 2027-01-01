package service

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

func TestGenerateConferenceSlots_ValidAndEdgeCases(t *testing.T) {
	_, loc := repository.ResolveTimezone("Asia/Shanghai")

	slots, err := GenerateConferenceSlots("2026-05-15", "14:00", "15:00", 15, 1, loc)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(slots) != 4 {
		t.Fatalf("expected 4 slots, got %d", len(slots))
	}
	if slots[0].StartTime != "14:00" || slots[0].EndTime != "14:15" {
		t.Fatalf("unexpected first slot: %+v", slots[0])
	}
	if slots[3].StartTime != "14:45" || slots[3].EndTime != "15:00" {
		t.Fatalf("unexpected last slot: %+v", slots[3])
	}

	// 非法步长应返回错误
	if _, err := GenerateConferenceSlots("2026-05-15", "14:00", "15:00", 25, 1, loc); err == nil {
		t.Fatalf("expected error for unsupported duration 25")
	}

	// 起止时间倒挂应返回错误
	if _, err := GenerateConferenceSlots("2026-05-15", "16:00", "15:00", 15, 1, loc); err == nil {
		t.Fatalf("expected error for reversed time range")
	}

	// 超过 60 档应被拒绝
	if _, err := GenerateConferenceSlots("2026-05-15", "08:00", "20:00", 10, 1, loc); err == nil {
		t.Fatalf("expected error for exceeding max 60 slots")
	}
}

func TestDetectTeacherConferenceConflicts(t *testing.T) {
	_, loc := repository.ResolveTimezone("Asia/Shanghai")
	// 2026-05-15 是星期五（Fri）
	slots, err := GenerateConferenceSlots("2026-05-15", "14:00", "15:00", 15, 1, loc)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	dayTimetable := []repository.TimetableSlot{
		{
			ID:            "tt_1",
			ClassID:       "cls_a",
			ClassName:     "九年级一班",
			TeacherUserID: "teacher_1",
			TeacherName:   "王老师",
			DayOfWeek:     "Fri",
			StartTime:     "14:10",
			EndTime:       "14:50",
			Subject:       "数学",
			Room:          "301",
		},
		{
			ID:            "tt_other_teacher",
			ClassID:       "cls_b",
			ClassName:     "九年级二班",
			TeacherUserID: "teacher_2",
			TeacherName:   "李老师",
			DayOfWeek:     "Fri",
			StartTime:     "14:00",
			EndTime:       "15:00",
			Subject:       "语文",
			Room:          "302",
		},
	}

	conflicts := DetectTeacherConferenceConflicts("2026-05-15", slots, "teacher_1", "王老师", dayTimetable)
	if len(conflicts) != 1 {
		t.Fatalf("expected 1 deduplicated teacher conflict, got %d: %+v", len(conflicts), conflicts)
	}
	if conflicts[0].Type != "teacher" || conflicts[0].ConflictingSlotID != "tt_1" {
		t.Fatalf("unexpected conflict entry: %+v", conflicts[0])
	}
}

func TestParentConferenceSlotView_PrivacyJSON(t *testing.T) {
	view := repository.ParentConferenceSlotView{
		ID:           "pcs_1",
		EventID:      "pce_1",
		SlotIndex:    0,
		StartAt:      "2026-05-15T06:00:00.000Z",
		EndAt:        "2026-05-15T06:15:00.000Z",
		StartTime:    "14:00",
		EndTime:      "14:15",
		Capacity:     1,
		BookedCount:  1,
		Remaining:    0,
		Status:       "open",
		Availability: "full",
		IsBookedByMe: false,
	}
	raw, err := json.Marshal(view)
	if err != nil {
		t.Fatalf("marshal failed: %v", err)
	}
	payload := string(raw)
	for _, forbidden := range []string{"parentName", "studentName", "phone", "note", "bookings", "parentId", "studentId"} {
		if strings.Contains(payload, forbidden) {
			t.Fatalf("parent slot JSON must not contain private field %q: %s", forbidden, payload)
		}
	}
}

type fakeConferenceReminderStore struct {
	mu      sync.Mutex
	entries []fakeReminderEntry
}

type fakeReminderEntry struct {
	reminder   repository.UpcomingConferenceReminder
	startAt    time.Time
	leadMin    int
	sentAt     *time.Time
}

func (f *fakeConferenceReminderStore) ClaimUpcomingReminders(_ context.Context, now time.Time, limit int) ([]repository.UpcomingConferenceReminder, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := make([]repository.UpcomingConferenceReminder, 0)
	for i := range f.entries {
		e := &f.entries[i]
		if e.sentAt != nil {
			continue
		}
		windowEnd := now.Add(time.Duration(e.leadMin) * time.Minute)
		if e.startAt.After(now) && !e.startAt.After(windowEnd) {
			ts := now
			e.sentAt = &ts
			out = append(out, e.reminder)
			if len(out) >= limit {
				break
			}
		}
	}
	return out, nil
}

func TestParentConferenceService_PreMeetingReminderClockAndIdempotency(t *testing.T) {
	meetingStart := time.Date(2026, 5, 15, 6, 0, 0, 0, time.UTC)
	store := &fakeConferenceReminderStore{
		entries: []fakeReminderEntry{
			{
				reminder: repository.UpcomingConferenceReminder{
					BookingID:     "pcb_1",
					SchoolID:      "sch_1",
					EventID:       "pce_1",
					EventTitle:    "期中家长会",
					EventDate:     "2026-05-15",
					StartTime:     "14:00",
					EndTime:       "14:15",
					Location:      "301教室",
					TeacherUserID: "teacher_1",
					TeacherName:   "王老师",
					ParentUserID:  "parent_1",
					StudentUserID: "student_1",
					StudentName:   "张小明",
				},
				startAt: meetingStart,
				leadMin: 120,
			},
		},
	}

	var (
		mu         sync.Mutex
		dispatched []repository.NotificationInput
	)
	currentTime := meetingStart.Add(-3 * time.Hour) // 提前 3 小时，尚未进入 2 小时提醒窗口
	svc := &ParentConferenceService{
		reminderClaimer: store,
		dispatchNotifs: func(_ context.Context, items []repository.NotificationInput) {
			mu.Lock()
			dispatched = append(dispatched, items...)
			mu.Unlock()
		},
		nowFn: func() time.Time { return currentTime },
	}

	// 1. 窗口前扫描不应发送提醒
	res, err := svc.RunPreMeetingRemindOnce(context.Background())
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if res.ClaimedBookings != 0 || len(dispatched) != 0 {
		t.Fatalf("expected 0 reminders before window, got %+v", res)
	}

	// 2. 时钟推进至会前 90 分钟，应精准发送 1 次（家长 + 教师共 2 条站内通知）
	currentTime = meetingStart.Add(-90 * time.Minute)
	res, err = svc.RunPreMeetingRemindOnce(context.Background())
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if res.ClaimedBookings != 1 || res.SentParentCount != 1 || res.SentTeacherCount != 1 {
		t.Fatalf("expected 1 claimed booking (1 parent + 1 teacher), got %+v", res)
	}

	// 3. 重复扫描必须幂等，不得再次发送
	res2, err := svc.RunPreMeetingRemindOnce(context.Background())
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if res2.ClaimedBookings != 0 || len(dispatched) != 2 {
		t.Fatalf("expected idempotent zero-repeat on second scan, got res=%+v totalDispatched=%d", res2, len(dispatched))
	}

	// 4. 验证 StartReminderLoop + Shutdown 优雅停机
	loopCtx, cancel := context.WithCancel(context.Background())
	svc.StartReminderLoop(loopCtx, 10*time.Millisecond)
	time.Sleep(25 * time.Millisecond)
	cancel()
	shutdownCtx, sdCancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer sdCancel()
	if err := svc.Shutdown(shutdownCtx); err != nil {
		t.Fatalf("expected clean shutdown, got %v", err)
	}
}

func TestParentConferenceNotifications_CategoryTargetChildAndCopy(t *testing.T) {
	ev := &repository.ParentConferenceEvent{
		ID:        "pce_notif_01",
		SchoolID:  "sch_01",
		ClassID:   "cls_01",
		Title:     "期中家长一对一面谈",
		EventDate: "2026-05-15",
		StartTime: "14:00",
		EndTime:   "16:00",
	}

	assertParentConferenceNotif := func(t *testing.T, label string, n repository.NotificationInput, wantUserID, wantChildID string) {
		t.Helper()
		if n.Role != "parent" {
			t.Fatalf("%s: expected role=parent, got %q", label, n.Role)
		}
		if n.UserID != wantUserID {
			t.Fatalf("%s: expected userID=%q, got %q", label, wantUserID, n.UserID)
		}
		if n.Category != "conference" {
			t.Fatalf("%s: expected category=conference, got %q", label, n.Category)
		}
		if n.TargetView != "messages" {
			t.Fatalf("%s: expected targetView=messages, got %q", label, n.TargetView)
		}
		if n.TargetEntityID == nil || *n.TargetEntityID != ev.ID {
			t.Fatalf("%s: expected targetEntityID=%q, got %v", label, ev.ID, n.TargetEntityID)
		}
		if n.ChildStudentID == nil || *n.ChildStudentID != wantChildID {
			t.Fatalf("%s: expected childStudentID=%q, got %v", label, wantChildID, n.ChildStudentID)
		}
		if !strings.Contains(n.Body, "家校沟通 · 家长会预约页") {
			t.Fatalf("%s: expected Chinese body to point to 家校沟通 · 家长会预约页, got %q", label, n.Body)
		}
		if strings.Contains(n.Body, "课表与通知页") {
			t.Fatalf("%s: body must not reference legacy 课表与通知页: %q", label, n.Body)
		}
	}

	// 1. 发布家长会（支持同一家长同班多子女各自绑定 ChildStudentID）
	published := buildConferencePublishedNotifications("sch_01", ev, 6, []repository.ClassLinkedParentStudent{
		{ParentUserID: "par_1", StudentUserID: "stu_1"},
		{ParentUserID: "par_1", StudentUserID: "stu_2"},
	})
	if len(published) != 2 {
		t.Fatalf("expected 2 published notifications for 2 linked children, got %d", len(published))
	}
	assertParentConferenceNotif(t, "published#1", published[0], "par_1", "stu_1")
	assertParentConferenceNotif(t, "published#2", published[1], "par_1", "stu_2")

	// 2. 教师取消时段
	cancelled := buildConferenceSlotCancelledNotifications("sch_01", ev, []repository.CancelledSlotBookingRecord{
		{
			BookingID:     "pcb_1",
			ParentUserID:  "par_2",
			StudentUserID: "stu_3",
			StartTime:     "14:00",
			EndTime:       "14:15",
		},
	}, "临时教研调整")
	if len(cancelled) != 1 {
		t.Fatalf("expected 1 cancelled notification, got %d", len(cancelled))
	}
	assertParentConferenceNotif(t, "cancelled", cancelled[0], "par_2", "stu_3")

	// 3. 未预约提醒
	unbooked := buildConferenceUnbookedReminderNotifications(
		"sch_01",
		ev,
		[]string{"par_3"},
		map[string]string{"par_3": "stu_4"},
	)
	if len(unbooked) != 1 {
		t.Fatalf("expected 1 unbooked reminder notification, got %d", len(unbooked))
	}
	assertParentConferenceNotif(t, "unbooked", unbooked[0], "par_3", "stu_4")

	// 4. 会前临近提醒（家长端通知升级为 conference + messages，教师端保持发往 messages）
	preMeeting := BuildPreMeetingNotifications([]repository.UpcomingConferenceReminder{
		{
			BookingID:     "pcb_2",
			SchoolID:      "sch_01",
			EventID:       ev.ID,
			EventTitle:    ev.Title,
			EventDate:     ev.EventDate,
			StartTime:     "14:15",
			EndTime:       "14:30",
			Location:      "301教室",
			TeacherUserID: "tch_1",
			TeacherName:   "王老师",
			ParentUserID:  "par_4",
			StudentUserID: "stu_5",
			StudentName:   "周小美",
		},
	})
	if len(preMeeting) != 2 {
		t.Fatalf("expected 2 pre-meeting notifications (parent+teacher), got %d", len(preMeeting))
	}
	assertParentConferenceNotif(t, "preMeeting-parent", preMeeting[0], "par_4", "stu_5")
}

func TestValidateMeetingLink_AllowlistAndSecurityChecks(t *testing.T) {
	validCases := []struct {
		name string
		raw  string
		want string
	}{
		{name: "empty allowed", raw: "   ", want: ""},
		{name: "tencent meeting exact", raw: "https://meeting.tencent.com/dm/abc123", want: "https://meeting.tencent.com/dm/abc123"},
		{name: "zoom subdomain", raw: "https://us02web.zoom.us/j/123456789?pwd=xyz", want: "https://us02web.zoom.us/j/123456789?pwd=xyz"},
		{name: "feishu vc", raw: "https://vc.feishu.cn/j/987654321", want: "https://vc.feishu.cn/j/987654321"},
		{name: "teams", raw: "https://teams.microsoft.com/l/meetup-join/abc", want: "https://teams.microsoft.com/l/meetup-join/abc"},
	}
	for _, tc := range validCases {
		t.Run(tc.name, func(t *testing.T) {
			got, err := ValidateMeetingLink(tc.raw, nil)
			if err != nil {
				t.Fatalf("expected valid meeting link %q, got error: %v", tc.raw, err)
			}
			if got != tc.want {
				t.Fatalf("expected %q, got %q", tc.want, got)
			}
		})
	}

	invalidCases := []struct {
		name string
		raw  string
	}{
		{name: "http scheme", raw: "http://meeting.tencent.com/dm/abc123"},
		{name: "javascript scheme", raw: "javascript:alert(1)"},
		{name: "data scheme", raw: "data:text/html,<script>alert(1)</script>"},
		{name: "embedded credentials", raw: "https://user:pass@meeting.tencent.com/dm/abc123"},
		{name: "ipv4 loopback", raw: "https://127.0.0.1/meeting"},
		{name: "ipv4 private", raw: "https://192.168.1.20/meeting"},
		{name: "ipv6 loopback", raw: "https://[::1]/meeting"},
		{name: "localhost", raw: "https://localhost:8787/meeting"},
		{name: "internal suffix", raw: "https://meet.school.internal/room/1"},
		{name: "untrusted external domain", raw: "https://evil.example.com/fake-meeting"},
		{name: "suffix spoofing domain", raw: "https://meeting.tencent.com.evil.example/room/1"},
		{name: "whitespace in url", raw: "https://meeting.tencent.com/dm/abc 123"},
	}
	for _, tc := range invalidCases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := ValidateMeetingLink(tc.raw, nil)
			if err == nil {
				t.Fatalf("expected error for invalid meeting link %q", tc.raw)
			}
			var apiErr *apierror.AppError
			if !errors.As(err, &apiErr) {
				t.Fatalf("expected AppError, got %T: %v", err, err)
			}
			if apiErr.Status != 400 || apiErr.Code != "INVALID_MEETING_LINK" {
				t.Fatalf("expected 400 INVALID_MEETING_LINK, got status=%d code=%s msg=%s", apiErr.Status, apiErr.Code, apiErr.Message)
			}
		})
	}

	// Custom school allowlist via SetTrustedMeetingDomains
	svc := NewParentConferenceService(nil, nil, nil)
	svc.SetTrustedMeetingDomains([]string{"meet.campus.edu.cn"})
	if got, err := ValidateMeetingLink("https://room1.meet.campus.edu.cn/abc", svc.effectiveTrustedMeetingDomains()); err != nil || got != "https://room1.meet.campus.edu.cn/abc" {
		t.Fatalf("expected custom allowlisted subdomain to pass, got %q err=%v", got, err)
	}
	if _, err := ValidateMeetingLink("https://zoom.us/j/123", svc.effectiveTrustedMeetingDomains()); err == nil {
		t.Fatalf("expected zoom.us to be rejected when custom allowlist excludes it")
	}
}

type fakeParentConferenceStore struct {
	tz               string
	events           map[string]*repository.ParentConferenceEvent
	detail           *repository.TeacherConferenceDetailResponse
	cancelledRecords []repository.CancelledSlotBookingRecord
	linkedParent     bool
	linkedInClass    bool
	booking          *repository.ParentConferenceMyBooking
	rescheduled      *repository.ParentConferenceMyBooking
	lastRemindedAt   *time.Time
}

func (f *fakeParentConferenceStore) GetSchoolTimezone(_ context.Context, _ string) string {
	if f.tz != "" {
		return f.tz
	}
	return "Asia/Shanghai"
}

func (f *fakeParentConferenceStore) CreateEventWithSlots(_ context.Context, ev repository.ParentConferenceEventInsert, slots []repository.ParentConferenceSlotInsert) (*repository.ParentConferenceEvent, error) {
	created := &repository.ParentConferenceEvent{
		ID:                  ev.ID,
		SchoolID:            ev.SchoolID,
		ClassID:             ev.ClassID,
		TeacherUserID:       ev.TeacherUserID,
		Title:               ev.Title,
		Description:         ev.Description,
		EventType:           ev.EventType,
		EventDate:           ev.EventDate,
		StartTime:           ev.StartTime,
		EndTime:             ev.EndTime,
		SlotDurationMinutes: ev.SlotDurationMinutes,
		SlotCapacity:        ev.SlotCapacity,
		Location:            ev.Location,
		MeetingLink:         ev.MeetingLink,
		Status:              "open",
		RemindBeforeMinutes: ev.RemindBeforeMinutes,
		TotalSlots:          len(slots),
		OpenSlots:           len(slots),
		CreatedByUserID:     ev.CreatedByUserID,
	}
	if f.events == nil {
		f.events = make(map[string]*repository.ParentConferenceEvent)
	}
	f.events[created.ID] = created
	cp := *created
	return &cp, nil
}

func (f *fakeParentConferenceStore) ListClassLinkedParentStudents(_ context.Context, _, _ string) ([]repository.ClassLinkedParentStudent, error) {
	return nil, nil
}

func (f *fakeParentConferenceStore) ListTeacherEvents(_ context.Context, _, _, _ string, _ bool) ([]repository.ParentConferenceEvent, error) {
	return nil, nil
}

func (f *fakeParentConferenceStore) GetEventByID(_ context.Context, schoolID, eventID string) (*repository.ParentConferenceEvent, error) {
	ev, ok := f.events[eventID]
	if !ok || ev.SchoolID != schoolID {
		return nil, nil
	}
	cp := *ev
	return &cp, nil
}

func (f *fakeParentConferenceStore) GetEventDetailForTeacher(_ context.Context, _, _ string) (*repository.TeacherConferenceDetailResponse, error) {
	return f.detail, nil
}

func (f *fakeParentConferenceStore) UpdateEvent(_ context.Context, schoolID, eventID string, patch repository.ParentConferenceEventUpdate) (*repository.ParentConferenceEvent, error) {
	ev, ok := f.events[eventID]
	if !ok || ev.SchoolID != schoolID {
		return nil, apierror.NotFound("NOT_FOUND", "Conference event not found")
	}
	if patch.Title != nil {
		ev.Title = *patch.Title
	}
	if patch.Description != nil {
		ev.Description = *patch.Description
	}
	if patch.Location != nil {
		ev.Location = *patch.Location
	}
	if patch.MeetingLink != nil {
		ev.MeetingLink = *patch.MeetingLink
	}
	if patch.Status != nil {
		ev.Status = *patch.Status
	}
	if patch.RemindBeforeMinutes != nil {
		ev.RemindBeforeMinutes = *patch.RemindBeforeMinutes
	}
	cp := *ev
	return &cp, nil
}

func (f *fakeParentConferenceStore) CancelSlot(_ context.Context, _, _, _, _ string) ([]repository.CancelledSlotBookingRecord, error) {
	return f.cancelledRecords, nil
}

func (f *fakeParentConferenceStore) MarkEventLastReminded(_ context.Context, _, _ string, now time.Time) error {
	f.lastRemindedAt = &now
	return nil
}

func (f *fakeParentConferenceStore) IsParentLinkedToStudent(_ context.Context, _, _, _ string) (bool, error) {
	return f.linkedParent, nil
}

func (f *fakeParentConferenceStore) IsParentLinkedToStudentInClass(_ context.Context, _, _, _, _ string) (bool, error) {
	return f.linkedInClass, nil
}

func (f *fakeParentConferenceStore) ListParentEventsForChild(_ context.Context, _, _, _ string, _ time.Time) ([]repository.ParentConferenceEventView, error) {
	return []repository.ParentConferenceEventView{}, nil
}

func (f *fakeParentConferenceStore) BookSlotAtomic(_ context.Context, _, eventID, slotID, studentUserID, _, note string, _ time.Time) (*repository.ParentConferenceMyBooking, error) {
	if f.booking != nil {
		cp := *f.booking
		return &cp, nil
	}
	return &repository.ParentConferenceMyBooking{
		ID:        "pcb_booked_1",
		EventID:   eventID,
		SlotID:    slotID,
		StudentID: studentUserID,
		StartTime: "14:00",
		EndTime:   "14:15",
		Note:      note,
		Status:    "confirmed",
	}, nil
}

func (f *fakeParentConferenceStore) RescheduleBookingAtomic(_ context.Context, _, bookingID, newSlotID, _ string, _ *string, _ time.Time) (*repository.ParentConferenceMyBooking, error) {
	if f.rescheduled != nil {
		cp := *f.rescheduled
		return &cp, nil
	}
	return &repository.ParentConferenceMyBooking{
		ID:        bookingID,
		EventID:   "pce_1",
		SlotID:    newSlotID,
		StudentID: "stu_1",
		StartTime: "14:15",
		EndTime:   "14:30",
		Status:    "confirmed",
	}, nil
}

func (f *fakeParentConferenceStore) CancelBookingAtomic(_ context.Context, _, _, _ string, _ time.Time) error {
	return nil
}

type fakeParentConferenceClassAccess struct {
	allowedByUserClass map[string]bool
}

func (f *fakeParentConferenceClassAccess) IsTeacherOfClass(_ context.Context, user *auth.AuthUser, classID string) (bool, error) {
	if user == nil {
		return false, nil
	}
	return f.allowedByUserClass[user.ID+":"+classID], nil
}

func TestParentConferenceService_AuditWriteAndForbiddenPaths(t *testing.T) {
	fixedNow := time.Date(2026, 5, 10, 8, 0, 0, 0, time.UTC)
	auditStore := &schoolScopedMemAuditStore{}
	auditSvc := NewAuditService(auditStore)

	ctx := WithAuditRequestMeta(context.Background(), AuditRequestMeta{
		IPAddress: "10.0.0.8",
		UserAgent: "TriEduOS-ConferenceTest/1.0",
		RequestID: "req-conf-audit-01",
	})

	teacher := &auth.AuthUser{ID: "tch_1", SchoolID: "sch_1", Role: "teacher", DisplayName: "王老师"}
	otherTeacher := &auth.AuthUser{ID: "tch_other", SchoolID: "sch_1", Role: "teacher", DisplayName: "赵老师"}
	parent := &auth.AuthUser{ID: "par_1", SchoolID: "sch_1", Role: "parent", DisplayName: "林妈妈"}
	unlinkedParent := &auth.AuthUser{ID: "par_2", SchoolID: "sch_1", Role: "parent", DisplayName: "无关家长"}
	admin := &auth.AuthUser{ID: "adm_1", SchoolID: "sch_1", Role: "admin"}

	store := &fakeParentConferenceStore{
		events: make(map[string]*repository.ParentConferenceEvent),
		cancelledRecords: []repository.CancelledSlotBookingRecord{
			{BookingID: "pcb_a", ParentUserID: "par_1", StudentUserID: "stu_1", StartTime: "14:00", EndTime: "14:15"},
			{BookingID: "pcb_b", ParentUserID: "par_3", StudentUserID: "stu_2", StartTime: "14:00", EndTime: "14:15"},
		},
		linkedParent:  true,
		linkedInClass: true,
	}
	classAccess := &fakeParentConferenceClassAccess{
		allowedByUserClass: map[string]bool{
			"tch_1:cls_1": true,
		},
	}

	svc := &ParentConferenceService{
		store:       store,
		classAccess: classAccess,
		nowFn:       func() time.Time { return fixedNow },
	}
	svc.SetAuditService(auditSvc)

	// 1. CreateEvent
	createRes, err := svc.CreateEvent(ctx, teacher, CreateConferenceEventRequest{
		ClassID:             "cls_1",
		Title:               "期中家长会",
		Description:         "一对一学情沟通",
		EventType:           "conference",
		EventDate:           "2026-05-15",
		StartTime:           "14:00",
		EndTime:             "15:00",
		SlotDurationMinutes: 15,
		SlotCapacity:        1,
		Location:            "301教室",
		MeetingLink:         "https://meeting.tencent.com/dm/abc123",
	})
	if err != nil {
		t.Fatalf("CreateEvent failed: %v", err)
	}
	createdEv := createRes["event"].(*repository.ParentConferenceEvent)

	// 2. UpdateEvent
	newTitle := "期中家长会（更新版）"
	newStatus := "open"
	newLoc := "302教室"
	if _, err := svc.UpdateEvent(ctx, teacher, createdEv.ID, UpdateConferenceEventRequest{
		Title:    &newTitle,
		Location: &newLoc,
		Status:   &newStatus,
	}); err != nil {
		t.Fatalf("UpdateEvent failed: %v", err)
	}

	// 3. CancelSlot
	if _, err := svc.CancelSlot(ctx, teacher, createdEv.ID, "pcs_slot_1", "临时教研调整"); err != nil {
		t.Fatalf("CancelSlot failed: %v", err)
	}

	// 4a. RemindUnbookedParents with 0 unbooked parents -> should NOT emit noisy audit log
	store.detail = &repository.TeacherConferenceDetailResponse{
		Event:            *createdEv,
		UnbookedStudents: []repository.UnbookedConferenceStudent{},
	}
	remindZeroRes, err := svc.RemindUnbookedParents(ctx, teacher, createdEv.ID)
	if err != nil || remindZeroRes["remindedCount"].(int) != 0 {
		t.Fatalf("RemindUnbookedParents(0) failed: res=%+v err=%v", remindZeroRes, err)
	}
	if logs, _, _ := auditSvc.ListAuditLogs(ctx, admin, repository.SecurityAuditLogFilter{Action: "parent_conference.remind_unbooked"}); len(logs) != 0 {
		t.Fatalf("expected 0 remind_unbooked audit logs when unbookedCount=0, got %d", len(logs))
	}

	// 4b. RemindUnbookedParents with unbooked parents -> emits audit log
	store.detail = &repository.TeacherConferenceDetailResponse{
		Event: *createdEv,
		UnbookedStudents: []repository.UnbookedConferenceStudent{
			{StudentID: "stu_3", ParentIDs: []string{"par_3", "par_4"}},
		},
	}
	if _, err := svc.RemindUnbookedParents(ctx, teacher, createdEv.ID); err != nil {
		t.Fatalf("RemindUnbookedParents(>0) failed: %v", err)
	}

	// 5. BookSlot
	booking, err := svc.BookSlot(ctx, parent, createdEv.ID, ParentBookSlotRequest{
		SlotID:    "pcs_slot_2",
		StudentID: "stu_1",
		Note:      "关注数学学习节奏",
	})
	if err != nil {
		t.Fatalf("BookSlot failed: %v", err)
	}

	// 6. RescheduleBooking
	if _, err := svc.RescheduleBooking(ctx, parent, booking.ID, ParentRescheduleBookingRequest{
		NewSlotID: "pcs_slot_3",
	}); err != nil {
		t.Fatalf("RescheduleBooking failed: %v", err)
	}

	// 7. CancelBooking
	if err := svc.CancelBooking(ctx, parent, booking.ID); err != nil {
		t.Fatalf("CancelBooking failed: %v", err)
	}

	// 8. Forbidden paths:
	// 8a. ensureTeacherClassAccess denied
	if _, err := svc.CreateEvent(ctx, otherTeacher, CreateConferenceEventRequest{
		ClassID:             "cls_1",
		Title:               "越权创建",
		EventDate:           "2026-05-15",
		StartTime:           "14:00",
		EndTime:             "15:00",
		SlotDurationMinutes: 15,
	}); err == nil {
		t.Fatalf("expected forbidden error for unauthorized teacher CreateEvent")
	}

	// 8b. ensureTeacherEventAccess denied
	if _, err := svc.UpdateEvent(ctx, otherTeacher, createdEv.ID, UpdateConferenceEventRequest{Title: &newTitle}); err == nil {
		t.Fatalf("expected forbidden error for unauthorized teacher UpdateEvent")
	}

	// 8c. ListParentEvents non-parent denied & unlinked parent IDOR denied
	if _, err := svc.ListParentEvents(ctx, teacher, "stu_1"); err == nil {
		t.Fatalf("expected forbidden error for teacher calling ListParentEvents")
	}
	store.linkedParent = false
	if _, err := svc.ListParentEvents(ctx, unlinkedParent, "stu_1"); err == nil {
		t.Fatalf("expected forbidden error for unlinked parent calling ListParentEvents")
	}

	// 8d. BookSlot non-parent denied & unlinked parent IDOR denied
	if _, err := svc.BookSlot(ctx, teacher, createdEv.ID, ParentBookSlotRequest{SlotID: "pcs_slot_2", StudentID: "stu_1"}); err == nil {
		t.Fatalf("expected forbidden error for teacher calling BookSlot")
	}
	store.linkedInClass = false
	if _, err := svc.BookSlot(ctx, unlinkedParent, createdEv.ID, ParentBookSlotRequest{SlotID: "pcs_slot_2", StudentID: "stu_1"}); err == nil {
		t.Fatalf("expected forbidden error for unlinked parent calling BookSlot")
	}

	// Assertions on recorded audit logs
	findLogs := func(action string) []repository.SecurityAuditLog {
		logs, _, err := auditSvc.ListAuditLogs(ctx, admin, repository.SecurityAuditLogFilter{Action: action, Limit: 20})
		if err != nil {
			t.Fatalf("ListAuditLogs(%s) failed: %v", action, err)
		}
		return logs
	}

	if logs := findLogs("parent_conference.event.create"); len(logs) != 1 || logs[0].ResourceID != createdEv.ID || logs[0].AfterSnapshot["slotCount"] != 4 || logs[0].RequestID != "req-conf-audit-01" {
		t.Fatalf("unexpected create audit logs: %+v", logs)
	}
	if logs := findLogs("parent_conference.event.update"); len(logs) != 1 || logs[0].BeforeSnapshot["title"] != "期中家长会" || logs[0].AfterSnapshot["title"] != newTitle || logs[0].BeforeSnapshot["location"] != "301教室" || logs[0].AfterSnapshot["location"] != "302教室" {
		t.Fatalf("unexpected update audit logs: %+v", logs)
	}
	if logs := findLogs("parent_conference.slot.cancel"); len(logs) != 1 || logs[0].ResourceID != "pcs_slot_1" || logs[0].AfterSnapshot["affectedCount"] != 2 || logs[0].AfterSnapshot["reason"] != "临时教研调整" {
		t.Fatalf("unexpected cancel slot audit logs: %+v", logs)
	}
	if logs := findLogs("parent_conference.remind_unbooked"); len(logs) != 1 || logs[0].ResourceID != createdEv.ID || logs[0].AfterSnapshot["remindedCount"] != 2 {
		t.Fatalf("unexpected remind_unbooked audit logs: %+v", logs)
	}
	if logs := findLogs("parent_conference.booking.create"); len(logs) != 1 || logs[0].ResourceID != booking.ID || logs[0].AfterSnapshot["studentId"] != "stu_1" || logs[0].AfterSnapshot["slotId"] != "pcs_slot_2" {
		t.Fatalf("unexpected booking create audit logs: %+v", logs)
	}
	if logs := findLogs("parent_conference.booking.reschedule"); len(logs) != 1 || logs[0].ResourceID != booking.ID || logs[0].AfterSnapshot["newSlotId"] != "pcs_slot_3" {
		t.Fatalf("unexpected booking reschedule audit logs: %+v", logs)
	}
	if logs := findLogs("parent_conference.booking.cancel"); len(logs) != 1 || logs[0].ResourceID != booking.ID || logs[0].AfterSnapshot["status"] != "cancelled" {
		t.Fatalf("unexpected booking cancel audit logs: %+v", logs)
	}
	for _, tc := range []struct {
		action       string
		resourceType string
	}{
		{"parent_conference.teacher_class_access_denied", "class"},
		{"parent_conference.teacher_event_access_denied", "parent_conference_event"},
		{"parent_conference.parent_list_denied", "student"},
		{"parent_conference.parent_idor_denied", "student"},
		{"parent_conference.booking_denied", "parent_conference_event"},
		{"parent_conference.booking_idor_denied", "parent_conference_event"},
	} {
		logs := findLogs(tc.action)
		if len(logs) != 1 || logs[0].ResourceType != tc.resourceType || logs[0].AfterSnapshot["denied"] != true {
			t.Fatalf("expected 1 forbidden audit log for %s (%s), got %+v", tc.action, tc.resourceType, logs)
		}
	}
}

func TestParentConferenceService_AuditNilSafeAndNonBlocking(t *testing.T) {
	ctx := context.Background()
	teacher := &auth.AuthUser{ID: "tch_1", SchoolID: "sch_1", Role: "teacher"}
	parent := &auth.AuthUser{ID: "par_1", SchoolID: "sch_1", Role: "parent"}

	store := &fakeParentConferenceStore{
		events:        make(map[string]*repository.ParentConferenceEvent),
		linkedInClass: true,
	}
	classAccess := &fakeParentConferenceClassAccess{
		allowedByUserClass: map[string]bool{"tch_1:cls_1": true},
	}

	// 1. auditSvc == nil must not panic on write or forbidden paths
	svcNil := &ParentConferenceService{
		store:       store,
		classAccess: classAccess,
		nowFn:       func() time.Time { return time.Date(2026, 5, 10, 8, 0, 0, 0, time.UTC) },
	}
	res, err := svcNil.CreateEvent(ctx, teacher, CreateConferenceEventRequest{
		ClassID:             "cls_1",
		Title:               "空审计安全测试",
		EventDate:           "2026-05-15",
		StartTime:           "14:00",
		EndTime:             "14:30",
		SlotDurationMinutes: 15,
	})
	if err != nil {
		t.Fatalf("CreateEvent with nil auditSvc failed: %v", err)
	}
	ev := res["event"].(*repository.ParentConferenceEvent)
	if _, err := svcNil.BookSlot(ctx, parent, ev.ID, ParentBookSlotRequest{SlotID: "pcs_1", StudentID: "stu_1"}); err != nil {
		t.Fatalf("BookSlot with nil auditSvc failed: %v", err)
	}
	if _, err := svcNil.ListParentEvents(ctx, teacher, "stu_1"); err == nil {
		t.Fatalf("expected forbidden error on nil auditSvc forbidden path")
	}

	// 2. Failing audit store must not block primary write operation
	failingAudit := NewAuditService(&schoolScopedMemAuditStore{insertErr: errors.New("audit db down")})
	svcNil.SetAuditService(failingAudit)
	if err := svcNil.CancelBooking(ctx, parent, "pcb_booked_1"); err != nil {
		t.Fatalf("CancelBooking must stay non-blocking when audit insert fails, got: %v", err)
	}
}
