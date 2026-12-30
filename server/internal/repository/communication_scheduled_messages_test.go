package repository

import (
	"context"
	"encoding/json"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

func TestHomeSchoolContactTeacherQuietHoursJSONContract(t *testing.T) {
	qs := "22:00"
	qe := "07:00"
	nextAvail := "2026-12-25T23:00:00Z"
	teacher := HomeSchoolContactTeacher{
		TeacherID:       "usr_teacher_01",
		DisplayName:     "林梅",
		DisplayNameEn:   "Mei Lin",
		Email:           "teacher@triedu.cn",
		ClassID:         "cls_mid_8a",
		ClassName:       "初二(1)班",
		ClassNameEn:     "Grade 8 Class A",
		Subjects:        []string{"数学"},
		SubjectsEn:      []string{"Math"},
		UnreadCount:     0,
		QuietHoursStart: &qs,
		QuietHoursEnd:   &qe,
		InQuietHours:    true,
		NextAvailableAt: &nextAvail,
	}

	raw, err := json.Marshal(teacher)
	if err != nil {
		t.Fatalf("marshal HomeSchoolContactTeacher: %v", err)
	}
	var decoded map[string]any
	if err := json.Unmarshal(raw, &decoded); err != nil {
		t.Fatalf("unmarshal HomeSchoolContactTeacher: %v", err)
	}

	for _, key := range []string{"quietHoursStart", "quietHoursEnd", "inQuietHours", "nextAvailableAt"} {
		if _, ok := decoded[key]; !ok {
			t.Errorf("expected key %q in HomeSchoolContactTeacher JSON: %s", key, string(raw))
		}
	}
	// Privacy guardrail: never expose other notification preferences on contact teacher payload.
	for _, forbidden := range []string{
		"enableGradeAlerts",
		"gradeThreshold",
		"enableAssignmentAlerts",
		"enableAnnouncementAlerts",
		"enableAttendanceAlerts",
		"enableMessageAlerts",
		"enableAgentAlerts",
	} {
		if _, exists := decoded[forbidden]; exists {
			t.Errorf("privacy violation: unexpected preference key %q in HomeSchoolContactTeacher JSON: %s", forbidden, string(raw))
		}
	}
}

func TestScheduledMessages_VisibilityIsolationCancelSendNowAndIdempotentClaim(t *testing.T) {
	pool, _ := openTracedTestPool(t)
	ctx := context.Background()
	repo := NewCommunicationRepository(pool)

	parent := &auth.AuthUser{
		ID:            "usr_parent_01",
		SchoolID:      "sch_triedu_01",
		Role:          "parent",
		DisplayName:   "家长测试",
		DisplayNameEn: "Parent Test",
	}
	teacher := &auth.AuthUser{
		ID:            "usr_teacher_01",
		SchoolID:      "sch_triedu_01",
		Role:          "teacher",
		DisplayName:   "教师测试",
		DisplayNameEn: "Teacher Test",
	}
	studentID := "usr_student_01"
	classID := "cls_mid_8a"

	// 1. Configure teacher quiet hours and verify GetEligibleTeachersForStudent exposes them.
	qs := "00:00"
	qe := "23:59"
	pref := DefaultNotificationPreferences(teacher.ID)
	pref.QuietHoursStart = &qs
	pref.QuietHoursEnd = &qe
	if _, err := repo.UpsertNotificationPreferences(ctx, pref); err != nil {
		t.Fatalf("UpsertNotificationPreferences: %v", err)
	}

	eligible, err := repo.GetEligibleTeachersForStudent(ctx, studentID)
	if err != nil {
		t.Fatalf("GetEligibleTeachersForStudent: %v", err)
	}
	var foundTeacher *HomeSchoolContactTeacher
	for i := range eligible {
		if eligible[i].TeacherID == teacher.ID {
			foundTeacher = &eligible[i]
			break
		}
	}
	if foundTeacher == nil {
		t.Fatalf("expected teacher %s in eligible list", teacher.ID)
	}
	if foundTeacher.QuietHoursStart == nil || *foundTeacher.QuietHoursStart != qs ||
		foundTeacher.QuietHoursEnd == nil || *foundTeacher.QuietHoursEnd != qe {
		t.Fatalf("expected quiet hours %s-%s, got %v-%v", qs, qe, foundTeacher.QuietHoursStart, foundTeacher.QuietHoursEnd)
	}

	// Capture baseline teacher thread messages first (marks existing unread sent messages read),
	// then capture baseline unread counts before creating scheduled messages.
	baseTeacherThreadMsgs, err := repo.FetchAndMarkThreadMessages(ctx, teacher.ID, parent.ID, studentID)
	if err != nil {
		t.Fatalf("baseline teacher FetchAndMarkThreadMessages: %v", err)
	}
	baseBadge, err := repo.GetBadgeSummary(ctx, teacher, false)
	if err != nil {
		t.Fatalf("baseline GetBadgeSummary: %v", err)
	}
	baseTeacherThreads, err := repo.ListTeacherThreads(ctx, teacher, "")
	if err != nil {
		t.Fatalf("baseline ListTeacherThreads: %v", err)
	}

	// 2. Insert a scheduled message due in 1 hour.
	dueAt := time.Now().UTC().Add(1 * time.Hour).Truncate(time.Second)
	scheduledMsg, err := repo.InsertMessageWithSchedule(
		ctx, parent, &classID, &studentID, teacher.ID,
		"", "晚上先写好明天请假说明", nil, nil, nil, nil, &dueAt,
	)
	if err != nil {
		t.Fatalf("InsertMessageWithSchedule: %v", err)
	}
	if scheduledMsg.DeliveryStatus != MessageDeliveryStatusScheduled || scheduledMsg.ScheduledAt == nil {
		t.Fatalf("expected deliveryStatus=scheduled with scheduledAt, got status=%q scheduledAt=%v", scheduledMsg.DeliveryStatus, scheduledMsg.ScheduledAt)
	}

	// 3. Verify teacher-side complete visibility & unread isolation before dueAt.
	afterSchedBadge, err := repo.GetBadgeSummary(ctx, teacher, false)
	if err != nil {
		t.Fatalf("afterSched GetBadgeSummary: %v", err)
	}
	if afterSchedBadge.UnreadMessages != baseBadge.UnreadMessages {
		t.Fatalf("scheduled message polluted teacher badge unread count: got %d, want %d", afterSchedBadge.UnreadMessages, baseBadge.UnreadMessages)
	}

	afterSchedTeacherThreads, err := repo.ListTeacherThreads(ctx, teacher, "")
	if err != nil {
		t.Fatalf("afterSched ListTeacherThreads: %v", err)
	}
	if afterSchedTeacherThreads.TotalUnread != baseTeacherThreads.TotalUnread {
		t.Fatalf("scheduled message polluted teacher threads unread count: got %d, want %d", afterSchedTeacherThreads.TotalUnread, baseTeacherThreads.TotalUnread)
	}
	for _, c := range afterSchedTeacherThreads.Contacts {
		if c.ParentID == parent.ID && c.StudentID == studentID && c.LastMessagePreview != nil && *c.LastMessagePreview == "晚上先写好明天请假说明" {
			t.Fatalf("scheduled message leaked into teacher thread preview")
		}
	}

	teacherMsgsBeforeDue, err := repo.FetchAndMarkThreadMessages(ctx, teacher.ID, parent.ID, studentID)
	if err != nil {
		t.Fatalf("teacher FetchAndMarkThreadMessages before due: %v", err)
	}
	if len(teacherMsgsBeforeDue.Messages) != len(baseTeacherThreadMsgs.Messages) {
		t.Fatalf("scheduled message leaked into teacher thread messages: got %d, want %d", len(teacherMsgsBeforeDue.Messages), len(baseTeacherThreadMsgs.Messages))
	}

	// 4. Verify parent CAN see their own scheduled message in timeline & thread preview.
	parentMsgs, err := repo.FetchAndMarkThreadMessages(ctx, parent.ID, teacher.ID, studentID)
	if err != nil {
		t.Fatalf("parent FetchAndMarkThreadMessages: %v", err)
	}
	foundInParentTimeline := false
	for _, m := range parentMsgs.Messages {
		if m.ID == scheduledMsg.ID && m.DeliveryStatus == MessageDeliveryStatusScheduled {
			foundInParentTimeline = true
			break
		}
	}
	if !foundInParentTimeline {
		t.Fatalf("expected parent to see own scheduled message %s in timeline", scheduledMsg.ID)
	}

	// 5. Ownership check: another parent cannot cancel or send-now.
	if _, _, err := repo.CancelScheduledMessage(ctx, parent.SchoolID, "usr_other_parent", studentID, teacher.ID, scheduledMsg.ID); err == nil {
		t.Fatalf("expected forbidden error when non-owner cancels scheduled message")
	} else if ae, ok := errors.AsType[*apierror.AppError](err); !ok || ae.Status != 403 {
		t.Fatalf("expected 403 FORBIDDEN, got %v", err)
	}

	// 6. Cancel a second scheduled message and ensure it is never claimed even after due time.
	cancelMsg, err := repo.InsertMessageWithSchedule(
		ctx, parent, &classID, &studentID, teacher.ID,
		"", "稍后取消的定时消息", nil, nil, nil, nil, &dueAt,
	)
	if err != nil {
		t.Fatalf("InsertMessageWithSchedule(cancelMsg): %v", err)
	}
	if _, _, err := repo.CancelScheduledMessage(ctx, parent.SchoolID, parent.ID, studentID, teacher.ID, cancelMsg.ID); err != nil {
		t.Fatalf("CancelScheduledMessage: %v", err)
	}
	// Second cancel returns 409 Conflict.
	if _, _, err := repo.CancelScheduledMessage(ctx, parent.SchoolID, parent.ID, studentID, teacher.ID, cancelMsg.ID); err == nil {
		t.Fatalf("expected 409 conflict on duplicate cancel")
	} else if ae, ok := errors.AsType[*apierror.AppError](err); !ok || ae.Status != 409 {
		t.Fatalf("expected 409 Conflict, got %v", err)
	}

	// 7. Send-now on a third scheduled message makes it immediately visible to teacher.
	sendNowMsg, err := repo.InsertMessageWithSchedule(
		ctx, parent, &classID, &studentID, teacher.ID,
		"", "紧急情况立即发送", nil, nil, nil, nil, &dueAt,
	)
	if err != nil {
		t.Fatalf("InsertMessageWithSchedule(sendNowMsg): %v", err)
	}
	sentNow, err := repo.SendScheduledMessageNow(ctx, parent.SchoolID, parent.ID, studentID, teacher.ID, sendNowMsg.ID)
	if err != nil {
		t.Fatalf("SendScheduledMessageNow: %v", err)
	}
	if sentNow.DeliveryStatus != MessageDeliveryStatusSent || sentNow.DeliveredAt == nil {
		t.Fatalf("expected sent status after SendScheduledMessageNow, got status=%q deliveredAt=%v", sentNow.DeliveryStatus, sentNow.DeliveredAt)
	}

	// 8. Concurrent idempotent ClaimDueScheduledMessages when dueAt arrives.
	claimTime := dueAt.Add(1 * time.Minute)
	const workers = 4
	var (
		wg          sync.WaitGroup
		mu          sync.Mutex
		claimedIDs  []string
		claimErrors []error
	)
	for range workers {
		wg.Add(1)
		go func() {
			defer wg.Done()
			recs, cErr := repo.ClaimDueScheduledMessages(ctx, claimTime)
			mu.Lock()
			defer mu.Unlock()
			if cErr != nil {
				claimErrors = append(claimErrors, cErr)
				return
			}
			for _, rec := range recs {
				claimedIDs = append(claimedIDs, rec.ID)
			}
		}()
	}
	wg.Wait()
	if len(claimErrors) > 0 {
		t.Fatalf("concurrent ClaimDueScheduledMessages errors: %v", claimErrors)
	}
	if len(claimedIDs) != 1 || claimedIDs[0] != scheduledMsg.ID {
		t.Fatalf("expected exactly 1 claimed message [%s], got %v", scheduledMsg.ID, claimedIDs)
	}

	// Re-running ClaimDueScheduledMessages must be a no-op (0 claimed).
	secondClaim, err := repo.ClaimDueScheduledMessages(ctx, claimTime.Add(time.Minute))
	if err != nil {
		t.Fatalf("second ClaimDueScheduledMessages: %v", err)
	}
	if len(secondClaim) != 0 {
		t.Fatalf("expected 0 messages on idempotent re-claim, got %d", len(secondClaim))
	}

	// Teacher now sees both sendNowMsg and scheduledMsg (and NOT cancelMsg).
	teacherMsgsAfterDue, err := repo.FetchAndMarkThreadMessages(ctx, teacher.ID, parent.ID, studentID)
	if err != nil {
		t.Fatalf("teacher FetchAndMarkThreadMessages after due: %v", err)
	}
	seenIDs := make(map[string]bool)
	for _, m := range teacherMsgsAfterDue.Messages {
		seenIDs[m.ID] = true
	}
	if !seenIDs[scheduledMsg.ID] || !seenIDs[sendNowMsg.ID] {
		t.Fatalf("expected teacher to see both scheduledMsg (%v) and sendNowMsg (%v)", seenIDs[scheduledMsg.ID], seenIDs[sendNowMsg.ID])
	}
	if seenIDs[cancelMsg.ID] {
		t.Fatalf("cancelled message %s must never be visible to teacher", cancelMsg.ID)
	}
}
