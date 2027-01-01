package service

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

func TestMessageTemplatePermissionsAndSchoolIsolation(t *testing.T) {
	teacherA1 := &auth.AuthUser{ID: "usr_t1", SchoolID: "sch_01", Role: "teacher"}
	teacherA2 := &auth.AuthUser{ID: "usr_t2", SchoolID: "sch_01", Role: "teacher"}
	teacherB := &auth.AuthUser{ID: "usr_t3", SchoolID: "sch_02", Role: "teacher"}
	adminA := &auth.AuthUser{ID: "usr_adm1", SchoolID: "sch_01", Role: "admin"}
	adminB := &auth.AuthUser{ID: "usr_adm2", SchoolID: "sch_02", Role: "admin"}
	parentA := &auth.AuthUser{ID: "usr_p1", SchoolID: "sch_01", Role: "parent"}
	studentA := &auth.AuthUser{ID: "usr_s1", SchoolID: "sch_01", Role: "student"}

	// Personal template owned by teacherA1 in sch_01
	if !CanReadMessageTemplate(teacherA1, "sch_01", "usr_t1", "personal") {
		t.Fatalf("expected owner teacher to read own personal template")
	}
	if CanReadMessageTemplate(teacherA2, "sch_01", "usr_t1", "personal") {
		t.Fatalf("expected peer teacher in same school to be denied reading another teacher's personal template")
	}
	if CanReadMessageTemplate(adminA, "sch_01", "usr_t1", "personal") {
		t.Fatalf("expected admin not to read another teacher's personal template")
	}
	if CanReadMessageTemplate(teacherB, "sch_01", "usr_t1", "personal") {
		t.Fatalf("expected cross-school teacher to be denied reading personal template")
	}
	if CanReadMessageTemplate(parentA, "sch_01", "usr_t1", "personal") || CanReadMessageTemplate(studentA, "sch_01", "usr_t1", "personal") {
		t.Fatalf("expected parent/student to be denied reading personal template")
	}

	if !CanModifyMessageTemplate(teacherA1, "sch_01", "usr_t1", "personal") {
		t.Fatalf("expected owner teacher to modify/delete own personal template")
	}
	if CanModifyMessageTemplate(teacherA2, "sch_01", "usr_t1", "personal") {
		t.Fatalf("expected peer teacher to be denied modifying another teacher's personal template")
	}
	if CanModifyMessageTemplate(adminA, "sch_01", "usr_t1", "personal") {
		t.Fatalf("expected admin to be denied modifying another teacher's personal template")
	}

	// School-shared template in sch_01 created by adminA
	if !CanReadMessageTemplate(teacherA1, "sch_01", "usr_adm1", "school") {
		t.Fatalf("expected same-school teacher to read school-shared template")
	}
	if !CanReadMessageTemplate(adminA, "sch_01", "usr_adm1", "school") {
		t.Fatalf("expected same-school admin to read school-shared template")
	}
	if CanReadMessageTemplate(teacherB, "sch_01", "usr_adm1", "school") {
		t.Fatalf("expected cross-school teacher to be denied reading school-shared template")
	}
	if CanReadMessageTemplate(adminB, "sch_01", "usr_adm1", "school") {
		t.Fatalf("expected cross-school admin to be denied reading school-shared template")
	}

	// Create permissions
	if !CanCreateMessageTemplate(teacherA1, "personal") {
		t.Fatalf("expected teacher to create personal template")
	}
	if CanCreateMessageTemplate(teacherA1, "school") {
		t.Fatalf("expected normal teacher to be denied creating school-shared template")
	}
	if !CanCreateMessageTemplate(adminA, "school") {
		t.Fatalf("expected admin to create school-shared template")
	}
	if CanCreateMessageTemplate(parentA, "personal") || CanCreateMessageTemplate(nil, "personal") {
		t.Fatalf("expected non-teacher/nil user to be denied creating template")
	}

	// Modify/delete permissions for school template
	if CanModifyMessageTemplate(teacherA1, "sch_01", "usr_adm1", "school") {
		t.Fatalf("expected normal teacher to be denied modifying/deleting school-shared template")
	}
	if CanModifyMessageTemplate(teacherA1, "sch_01", "usr_t1", "school") {
		t.Fatalf("expected normal teacher to be denied modifying school template even if creatorUserID matches")
	}
	if !CanModifyMessageTemplate(adminA, "sch_01", "usr_adm1", "school") {
		t.Fatalf("expected same-school admin to modify/delete school-shared template")
	}
	if CanModifyMessageTemplate(adminB, "sch_01", "usr_adm1", "school") {
		t.Fatalf("expected cross-school admin to be denied modifying/deleting school-shared template")
	}
}

func TestMessageTemplateValidationAndSandboxGuard(t *testing.T) {
	svc := NewTeacherWorkflowService(nil, nil, nil, nil)
	teacher := &auth.AuthUser{ID: "usr_t1", SchoolID: "sch_01", Role: "teacher"}
	admin := &auth.AuthUser{ID: "usr_adm1", SchoolID: "sch_01", Role: "admin"}

	if got := NormalizeMessageTemplateScope("SCHOOL"); got != "school" {
		t.Fatalf("expected normalized scope 'school', got %q", got)
	}
	if got := NormalizeMessageTemplateScope("other"); got != "personal" {
		t.Fatalf("expected fallback scope 'personal', got %q", got)
	}
	if got := NormalizeMessageTemplateCategory("Praise"); got != "praise" {
		t.Fatalf("expected normalized category 'praise', got %q", got)
	}
	if got := NormalizeMessageTemplateCategory("unknown"); got != "general" {
		t.Fatalf("expected fallback category 'general', got %q", got)
	}

	// Normal teacher cannot create school template
	_, err := svc.CreateMessageTemplate(context.Background(), teacher, MessageTemplateInput{
		Scope:    "school",
		Category: "homework",
		Title:    "作业提醒",
		Content:  "{parent_name}您好，请提醒{student_name}提交作业。",
	})
	var appErr *apierror.AppError
	if !errors.As(err, &appErr) || appErr.Status != 403 {
		t.Fatalf("expected 403 when normal teacher creates school template, got %v", err)
	}

	// Empty title rejected
	_, err = svc.CreateMessageTemplate(context.Background(), admin, MessageTemplateInput{
		Scope:   "school",
		Title:   "   ",
		Content: "正文",
	})
	if !errors.As(err, &appErr) || appErr.Status != 400 {
		t.Fatalf("expected 400 for empty title, got %v", err)
	}

	// Empty content rejected
	_, err = svc.CreateMessageTemplate(context.Background(), teacher, MessageTemplateInput{
		Scope:   "personal",
		Title:   "请假确认",
		Content: "   ",
	})
	if !errors.As(err, &appErr) || appErr.Status != 400 {
		t.Fatalf("expected 400 for empty content, got %v", err)
	}

	// Overlong title rejected
	_, err = svc.CreateMessageTemplate(context.Background(), teacher, MessageTemplateInput{
		Scope:   "personal",
		Title:   strings.Repeat("标", 81),
		Content: "正文",
	})
	if !errors.As(err, &appErr) || appErr.Status != 400 {
		t.Fatalf("expected 400 for overlong title, got %v", err)
	}

	// Sandbox isolation on list
	sandboxOK := &auth.AuthUser{ID: "usr_sbx", SchoolID: auth.SandboxSchoolID, Role: "teacher", IsSandbox: true}
	items, err := svc.ListMessageTemplates(context.Background(), sandboxOK, repository.TeacherMessageTemplateFilter{})
	if err != nil {
		t.Fatalf("expected sandbox list to succeed with empty slice, got %v", err)
	}
	if len(items) != 0 {
		t.Fatalf("expected empty list in sandbox, got %d items", len(items))
	}

	sandboxWrongSchool := &auth.AuthUser{ID: "usr_sbx", SchoolID: "sch_prod", Role: "teacher", IsSandbox: true}
	_, err = svc.ListMessageTemplates(context.Background(), sandboxWrongSchool, repository.TeacherMessageTemplateFilter{})
	if !errors.As(err, &appErr) || appErr.Status != 403 {
		t.Fatalf("expected 403 for sandbox cross-school access, got %v", err)
	}
}

func TestSortAndFilterTeacherContactsUnreadOnlyAndOrdering(t *testing.T) {
	t1 := "2026-12-26T08:00:00.000Z"
	t2 := "2026-12-26T09:00:00.000Z"
	t3 := "2026-12-26T10:00:00.000Z"

	input := []repository.HomeSchoolContactParent{
		{StudentID: "s1", ParentID: "p1", StudentName: "陈明", ParentName: "陈妈妈", UnreadCount: 0, LastMessageAt: &t3},
		{StudentID: "s2", ParentID: "p2", StudentName: "李华", ParentName: "李爸爸", UnreadCount: 1, LastMessageAt: &t1},
		{StudentID: "s3", ParentID: "p3", StudentName: "王芳", ParentName: "王妈妈", UnreadCount: 3, LastMessageAt: &t2},
		{StudentID: "s4", ParentID: "p4", StudentName: "赵宇", ParentName: "赵爸爸", UnreadCount: 0, LastMessageAt: nil},
	}

	// All contacts: unread pinned first (highest unread first), then read by lastMessageAt desc, then no message
	allSorted, totalUnread := repository.SortAndFilterTeacherContacts(input, false)
	if totalUnread != 4 {
		t.Fatalf("expected totalUnread=4, got %d", totalUnread)
	}
	if len(allSorted) != 4 {
		t.Fatalf("expected 4 contacts, got %d", len(allSorted))
	}
	wantAll := []string{"s3", "s2", "s1", "s4"}
	for i, wantID := range wantAll {
		if allSorted[i].StudentID != wantID {
			t.Fatalf("allSorted[%d]: want %s, got %s", i, wantID, allSorted[i].StudentID)
		}
	}

	// unreadOnly=true: only contacts with unreadCount > 0, sorted unread-first, totalUnread preserved
	unreadSorted, unreadTotal := repository.SortAndFilterTeacherContacts(input, true)
	if unreadTotal != 4 {
		t.Fatalf("expected totalUnread=4 with unreadOnly=true, got %d", unreadTotal)
	}
	if len(unreadSorted) != 2 {
		t.Fatalf("expected 2 unread contacts, got %d", len(unreadSorted))
	}
	if unreadSorted[0].StudentID != "s3" || unreadSorted[1].StudentID != "s2" {
		t.Fatalf("unexpected unreadSorted order: %+v", unreadSorted)
	}
}
