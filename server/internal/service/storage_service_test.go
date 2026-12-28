package service

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/storage"
)

type fakeStorageAuthRepo struct {
	leaves        map[string]*repository.LeaveAttachmentRecord
	messages      map[string]*repository.MessageAttachmentRecord
	textbooks     map[string]*repository.TextbookDocumentAuthRecord
	submissions   map[string]*repository.HomeworkSubmissionAuthRecord
	assignments   map[string]*repository.AssignmentAttachmentAuthRecord
	assignmentsBy map[string][]repository.AssignmentAttachmentAuthRecord
	lessonPlans   map[string]*repository.LessonPlanAttachmentAuthRecord
	announcements map[string]*repository.AnnouncementAttachmentAuthRecord
	parentLinks   map[string]bool     // "parentID:studentID"
	parentInClass map[string][]string // "parentID:classID" -> []studentID
	classSchools  map[string]string   // classID -> schoolID
}

func (f *fakeStorageAuthRepo) FindLeaveByAttachmentKey(_ context.Context, key string) (*repository.LeaveAttachmentRecord, error) {
	return f.leaves[key], nil
}

func (f *fakeStorageAuthRepo) FindMessageByAttachmentKey(_ context.Context, key string) (*repository.MessageAttachmentRecord, error) {
	return f.messages[key], nil
}

func (f *fakeStorageAuthRepo) FindTextbookDocumentByKey(_ context.Context, key string) (*repository.TextbookDocumentAuthRecord, error) {
	return f.textbooks[key], nil
}

func (f *fakeStorageAuthRepo) FindHomeworkSubmissionByAttachmentKey(_ context.Context, key string) (*repository.HomeworkSubmissionAuthRecord, error) {
	return f.submissions[key], nil
}

func (f *fakeStorageAuthRepo) FindAssignmentByAttachmentKey(_ context.Context, key string) (*repository.AssignmentAttachmentAuthRecord, error) {
	return f.assignments[key], nil
}

func (f *fakeStorageAuthRepo) FindAssignmentsByAttachmentKey(_ context.Context, key string) ([]repository.AssignmentAttachmentAuthRecord, error) {
	if list, ok := f.assignmentsBy[key]; ok {
		return list, nil
	}
	if rec, ok := f.assignments[key]; ok && rec != nil {
		return []repository.AssignmentAttachmentAuthRecord{*rec}, nil
	}
	return nil, nil
}

func (f *fakeStorageAuthRepo) FindLessonPlanByAttachmentKey(_ context.Context, key string) (*repository.LessonPlanAttachmentAuthRecord, error) {
	return f.lessonPlans[key], nil
}

func (f *fakeStorageAuthRepo) FindAnnouncementByAttachmentKey(_ context.Context, key string) (*repository.AnnouncementAttachmentAuthRecord, error) {
	return f.announcements[key], nil
}

func (f *fakeStorageAuthRepo) IsParentOfStudent(_ context.Context, parentUserID, studentUserID string) (bool, error) {
	return f.parentLinks[parentUserID+":"+studentUserID], nil
}

func (f *fakeStorageAuthRepo) ListParentLinkedStudentsInClass(_ context.Context, parentUserID, classID string) ([]string, error) {
	if f.parentInClass != nil {
		return f.parentInClass[parentUserID+":"+classID], nil
	}
	return nil, nil
}

func (f *fakeStorageAuthRepo) IsClassInSchool(_ context.Context, classID, schoolID string) (bool, error) {
	return f.classSchools[classID] == schoolID, nil
}

type fakeClassAuthChecker struct {
	teacherClasses  map[string]bool // "userID:classID"
	teacherStudents map[string]bool // "userID:studentID"
	readableClasses map[string]bool // "userID:classID"
}

func (f *fakeClassAuthChecker) IsTeacherOfClass(_ context.Context, user *auth.AuthUser, classID string) (bool, error) {
	if user == nil {
		return false, nil
	}
	if user.Role == "admin" {
		return true, nil
	}
	return f.teacherClasses[user.ID+":"+classID], nil
}

func (f *fakeClassAuthChecker) IsTeacherOfStudent(_ context.Context, user *auth.AuthUser, studentID string) (bool, error) {
	if user == nil {
		return false, nil
	}
	if user.Role == "admin" {
		return true, nil
	}
	return f.teacherStudents[user.ID+":"+studentID], nil
}

func (f *fakeClassAuthChecker) CanReadClass(_ context.Context, user *auth.AuthUser, classID string) (bool, error) {
	if user == nil {
		return false, nil
	}
	if user.Role == "admin" {
		return true, nil
	}
	return f.readableClasses[user.ID+":"+classID], nil
}

func assertAPIStatus(t *testing.T, err error, wantStatus int, wantCode string) {
	t.Helper()
	if err == nil {
		t.Fatalf("expected API error %d (%s), got nil", wantStatus, wantCode)
	}
	appErr, ok := errors.AsType[*apierror.AppError](err)
	if !ok {
		t.Fatalf("expected *apierror.AppError, got %T: %v", err, err)
	}
	if appErr.Status != wantStatus {
		t.Fatalf("expected HTTP status %d, got %d (code=%s, msg=%s)", wantStatus, appErr.Status, appErr.Code, appErr.Message)
	}
	if wantCode != "" && appErr.Code != wantCode {
		t.Fatalf("expected error code %q, got %q (msg=%s)", wantCode, appErr.Code, appErr.Message)
	}
}

func mustPutObject(t *testing.T, store storage.Store, key string) {
	t.Helper()
	if _, err := store.Put(context.Background(), key, []byte("sample-payload"), "text/plain", "file.txt"); err != nil {
		t.Fatalf("Put(%q) failed: %v", key, err)
	}
}

func mustDownloadOK(t *testing.T, svc *StorageService, user *auth.AuthUser, key string) {
	t.Helper()
	res, err := svc.Download(context.Background(), user, key, "attachment")
	if err != nil {
		t.Fatalf("expected Download(%q) for role=%s id=%s to succeed, got error: %v", key, user.Role, user.ID, err)
	}
	defer func() { _ = res.Body.Close() }()
	data, err := io.ReadAll(res.Body)
	if err != nil || string(data) != "sample-payload" {
		t.Fatalf("unexpected download body: %q (err=%v)", string(data), err)
	}
}

func TestStorageService_Download_DefaultDenyAndCrossSchool(t *testing.T) {
	store, err := storage.NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatalf("NewLocalStorage: %v", err)
	}

	svc := &StorageService{
		store:           store,
		storageAuthRepo: &fakeStorageAuthRepo{},
		classRepo:       &fakeClassAuthChecker{},
	}

	studentA := &auth.AuthUser{ID: "stu_a", Role: "student", SchoolID: "sch_a"}
	adminA := &auth.AuthUser{ID: "adm_a", Role: "admin", SchoolID: "sch_a"}

	// Seed objects that should never be downloadable via invalid/unknown/cross-school keys
	unknownCatKey := "schools/sch_a/unknown-category/stu_a/1-secret.txt"
	crossSchoolKey := "schools/sch_b/avatars/stu_b/1-avatar.png"
	legacyKey := "legacy/no-school-prefix.txt"
	shortKey := "schools/sch_a/homework/no-scope.txt"

	mustPutObject(t, store, unknownCatKey)
	mustPutObject(t, store, crossSchoolKey)
	mustPutObject(t, store, legacyKey)
	mustPutObject(t, store, shortKey)

	for _, badKey := range []string{unknownCatKey, crossSchoolKey, legacyKey, shortKey, "schools/sch_a/../sch_b/avatars/stu_b/1.png"} {
		_, err := svc.Download(context.Background(), studentA, badKey, "")
		assertAPIStatus(t, err, 403, "FORBIDDEN")

		_, err = svc.Download(context.Background(), adminA, badKey, "")
		assertAPIStatus(t, err, 403, "FORBIDDEN")
	}
}

func TestStorageService_Download_HomeworkLessonAnnouncementsAvatarsAndOrphans(t *testing.T) {
	store, err := storage.NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatalf("NewLocalStorage: %v", err)
	}

	cls1 := "cls_1"
	cls2 := "cls_2"
	recalledAt := time.Now().UTC()

	hwSubA := "schools/sch_a/homework/stu_a/1-subA.pdf"
	hwAsgCls1 := "schools/sch_a/homework/tch_1/2-prompt1.pdf"
	hwAsgDraft := "schools/sch_a/homework/tch_1/3-draft.pdf"
	hwOrphanA := "schools/sch_a/homework/stu_a/4-orphan.pdf"
	hwOrphanOther := "schools/sch_a/homework/other_scope/5-orphan.pdf"

	lpCls1 := "schools/sch_a/lesson-materials/cls_1/1-slides.pdf"
	lpPrefixCls1 := "schools/sch_a/lesson-materials/cls_1/2-unlinked-slides.pdf"
	lpOrphanTch1 := "schools/sch_a/lesson-materials/tch_1/3-orphan.pdf"

	annSchoolAll := "schools/sch_a/announcements/tch_1/1-school.pdf"
	annSchoolTeachers := "schools/sch_a/announcements/tch_1/2-teachers-only.pdf"
	annCls1 := "schools/sch_a/announcements/cls_1/3-cls1.pdf"
	annOrphanTch1 := "schools/sch_a/announcements/tch_1/4-orphan.pdf"

	avatarA := "schools/sch_a/avatars/stu_a/1-avatar.png"
	msgRecalled := "schools/sch_a/messages/tch_1/1-recalled.pdf"
	tbOrphanTch1 := "schools/sch_a/textbook-docs/tch_1/1-orphan.pdf"

	for _, k := range []string{
		hwSubA, hwAsgCls1, hwAsgDraft, hwOrphanA, hwOrphanOther,
		lpCls1, lpPrefixCls1, lpOrphanTch1,
		annSchoolAll, annSchoolTeachers, annCls1, annOrphanTch1,
		avatarA, msgRecalled, tbOrphanTch1,
	} {
		mustPutObject(t, store, k)
	}

	authRepo := &fakeStorageAuthRepo{
		submissions: map[string]*repository.HomeworkSubmissionAuthRecord{
			hwSubA: {
				SchoolID:      "sch_a",
				ClassID:       cls1,
				AssignmentID:  "asg_1",
				StudentUserID: "stu_a",
				TeacherUserID: "tch_1",
			},
		},
		assignments: map[string]*repository.AssignmentAttachmentAuthRecord{
			hwAsgCls1: {
				SchoolID:      "sch_a",
				ClassID:       cls1,
				TeacherUserID: "tch_1",
				Status:        "published",
			},
			hwAsgDraft: {
				SchoolID:      "sch_a",
				ClassID:       cls1,
				TeacherUserID: "tch_1",
				Status:        "draft",
			},
		},
		lessonPlans: map[string]*repository.LessonPlanAttachmentAuthRecord{
			lpCls1: {
				SchoolID:      "sch_a",
				ClassID:       &cls1,
				TeacherUserID: "tch_1",
			},
		},
		announcements: map[string]*repository.AnnouncementAttachmentAuthRecord{
			annSchoolAll: {
				SchoolID:     "sch_a",
				ClassID:      nil,
				AuthorUserID: "tch_1",
				Audience:     "all",
			},
			annSchoolTeachers: {
				SchoolID:     "sch_a",
				ClassID:      nil,
				AuthorUserID: "tch_1",
				Audience:     "teachers",
			},
			annCls1: {
				SchoolID:     "sch_a",
				ClassID:      &cls1,
				AuthorUserID: "tch_1",
				Audience:     "all",
			},
		},
		messages: map[string]*repository.MessageAttachmentRecord{
			msgRecalled: {
				SenderUserID:    "tch_1",
				RecipientUserID: "par_a",
				RecalledAt:      &recalledAt,
			},
		},
		parentLinks: map[string]bool{
			"par_a:stu_a": true,
		},
		classSchools: map[string]string{
			cls1: "sch_a",
			cls2: "sch_a",
		},
	}

	classRepo := &fakeClassAuthChecker{
		teacherClasses: map[string]bool{
			"tch_1:" + cls1: true,
		},
		teacherStudents: map[string]bool{
			"tch_1:stu_a": true,
		},
		readableClasses: map[string]bool{
			"stu_a:" + cls1: true,
			"par_a:" + cls1: true,
			"tch_1:" + cls1: true,
			"stu_b:" + cls2: true,
			"par_b:" + cls2: true,
			"tch_2:" + cls2: true,
		},
	}

	svc := &StorageService{
		store:           store,
		storageAuthRepo: authRepo,
		classRepo:       classRepo,
	}

	studentA := &auth.AuthUser{ID: "stu_a", Role: "student", SchoolID: "sch_a"}
	studentB := &auth.AuthUser{ID: "stu_b", Role: "student", SchoolID: "sch_a"}
	parentA := &auth.AuthUser{ID: "par_a", Role: "parent", SchoolID: "sch_a"}
	parentB := &auth.AuthUser{ID: "par_b", Role: "parent", SchoolID: "sch_a"}
	teacher1 := &auth.AuthUser{ID: "tch_1", Role: "teacher", SchoolID: "sch_a"}
	teacher2 := &auth.AuthUser{ID: "tch_2", Role: "teacher", SchoolID: "sch_a"}
	adminA := &auth.AuthUser{ID: "adm_a", Role: "admin", SchoolID: "sch_a"}
	studentOtherSchool := &auth.AuthUser{ID: "stu_c", Role: "student", SchoolID: "sch_b"}

	// 1. Homework submission
	mustDownloadOK(t, svc, studentA, hwSubA)
	mustDownloadOK(t, svc, parentA, hwSubA)
	mustDownloadOK(t, svc, teacher1, hwSubA)
	mustDownloadOK(t, svc, adminA, hwSubA)
	for _, denied := range []*auth.AuthUser{studentB, parentB, teacher2, studentOtherSchool} {
		_, err := svc.Download(context.Background(), denied, hwSubA, "")
		assertAPIStatus(t, err, 403, "FORBIDDEN")
	}

	// 2. Homework assignment prompt (published vs draft)
	mustDownloadOK(t, svc, studentA, hwAsgCls1)
	mustDownloadOK(t, svc, parentA, hwAsgCls1)
	mustDownloadOK(t, svc, teacher1, hwAsgCls1)
	for _, denied := range []*auth.AuthUser{studentB, parentB, teacher2} {
		_, err := svc.Download(context.Background(), denied, hwAsgCls1, "")
		assertAPIStatus(t, err, 403, "FORBIDDEN")
	}
	mustDownloadOK(t, svc, teacher1, hwAsgDraft)
	_, err = svc.Download(context.Background(), studentA, hwAsgDraft, "")
	assertAPIStatus(t, err, 403, "FORBIDDEN")

	// 3. Orphan homework files: non-admin only allowed for own userID prefix
	mustDownloadOK(t, svc, studentA, hwOrphanA)
	mustDownloadOK(t, svc, adminA, hwOrphanA)
	for _, denied := range []*auth.AuthUser{studentB, parentA, teacher1} {
		_, err := svc.Download(context.Background(), denied, hwOrphanA, "")
		assertAPIStatus(t, err, 403, "FORBIDDEN")
	}
	_, err = svc.Download(context.Background(), studentA, hwOrphanOther, "")
	assertAPIStatus(t, err, 403, "FORBIDDEN")

	// 4. Lesson materials (DB lesson_plan + class prefix fallback + orphan)
	for _, allowed := range []*auth.AuthUser{studentA, parentA, teacher1, adminA} {
		mustDownloadOK(t, svc, allowed, lpCls1)
		mustDownloadOK(t, svc, allowed, lpPrefixCls1)
	}
	for _, denied := range []*auth.AuthUser{studentB, parentB, teacher2} {
		_, err := svc.Download(context.Background(), denied, lpCls1, "")
		assertAPIStatus(t, err, 403, "FORBIDDEN")
		_, err = svc.Download(context.Background(), denied, lpPrefixCls1, "")
		assertAPIStatus(t, err, 403, "FORBIDDEN")
	}
	mustDownloadOK(t, svc, teacher1, lpOrphanTch1)
	_, err = svc.Download(context.Background(), studentA, lpOrphanTch1, "")
	assertAPIStatus(t, err, 403, "FORBIDDEN")

	// 5. Announcements (school-wide all, teachers-only, class-scoped, orphan)
	for _, allowed := range []*auth.AuthUser{studentA, studentB, parentA, teacher1, teacher2, adminA} {
		mustDownloadOK(t, svc, allowed, annSchoolAll)
	}
	_, err = svc.Download(context.Background(), studentOtherSchool, annSchoolAll, "")
	assertAPIStatus(t, err, 403, "FORBIDDEN")

	mustDownloadOK(t, svc, teacher2, annSchoolTeachers)
	_, err = svc.Download(context.Background(), studentA, annSchoolTeachers, "")
	assertAPIStatus(t, err, 403, "FORBIDDEN")
	_, err = svc.Download(context.Background(), parentA, annSchoolTeachers, "")
	assertAPIStatus(t, err, 403, "FORBIDDEN")

	for _, allowed := range []*auth.AuthUser{studentA, parentA, teacher1, adminA} {
		mustDownloadOK(t, svc, allowed, annCls1)
	}
	for _, denied := range []*auth.AuthUser{studentB, parentB, teacher2} {
		_, err := svc.Download(context.Background(), denied, annCls1, "")
		assertAPIStatus(t, err, 403, "FORBIDDEN")
	}

	mustDownloadOK(t, svc, teacher1, annOrphanTch1)
	_, err = svc.Download(context.Background(), studentA, annOrphanTch1, "")
	assertAPIStatus(t, err, 403, "FORBIDDEN")

	// 6. Avatars (same-school allowed, cross-school forbidden)
	for _, allowed := range []*auth.AuthUser{studentA, studentB, parentA, teacher1, adminA} {
		mustDownloadOK(t, svc, allowed, avatarA)
	}
	_, err = svc.Download(context.Background(), studentOtherSchool, avatarA, "")
	assertAPIStatus(t, err, 403, "FORBIDDEN")

	// 7. Recalled message returns 410 even for admin
	_, err = svc.Download(context.Background(), adminA, msgRecalled, "")
	assertAPIStatus(t, err, 410, "MESSAGE_RECALLED")

	// 8. Orphan textbook-docs: non-admin only allowed for own prefix
	mustDownloadOK(t, svc, teacher1, tbOrphanTch1)
	_, err = svc.Download(context.Background(), teacher2, tbOrphanTch1, "")
	assertAPIStatus(t, err, 403, "FORBIDDEN")
}

func TestStorageService_UnifiedUploadPolicyAndScopeBinding(t *testing.T) {
	store, err := storage.NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatalf("NewLocalStorage: %v", err)
	}
	svc := NewStorageService(store, nil, nil)
	ctx := context.Background()

	student := &auth.AuthUser{ID: "stu_1", Role: "student", SchoolID: "sch_a"}
	parent := &auth.AuthUser{ID: "par_1", Role: "parent", SchoolID: "sch_a"}
	teacher := &auth.AuthUser{ID: "tch_1", Role: "teacher", SchoolID: "sch_a"}
	admin := &auth.AuthUser{ID: "adm_1", Role: "admin", SchoolID: "sch_a"}

	// 1. announcements must be restricted to teacher/admin across all upload entry points
	for _, denied := range []*auth.AuthUser{student, parent} {
		_, err := svc.UploadJSON(ctx, denied, "announcements", "cls_1", "notice.txt", "text/plain", "hello")
		assertAPIStatus(t, err, 403, "FORBIDDEN")

		_, err = svc.UploadMultipartStream(ctx, denied, "announcements", "cls_1", "notice.txt", "text/plain", bytes.NewReader([]byte("hello")))
		assertAPIStatus(t, err, 403, "FORBIDDEN")
	}
	for _, allowed := range []*auth.AuthUser{teacher, admin} {
		obj, err := svc.UploadJSON(ctx, allowed, "announcements", "cls_1", "notice.txt", "text/plain", "hello")
		if err != nil {
			t.Fatalf("expected %s to upload announcements via JSON, got: %v", allowed.Role, err)
		}
		wantPrefix := "schools/sch_a/announcements/" + allowed.ID + "/"
		if !strings.HasPrefix(obj.Key, wantPrefix) {
			t.Fatalf("expected announcement key to bind to uploader prefix %q, got %s", wantPrefix, obj.Key)
		}
	}

	// 2. UploadJSON must block students from leave-attachments, messages, announcements, lesson-materials, textbook-docs
	for _, cat := range []string{"leave-attachments", "messages", "announcements", "lesson-materials", "textbook-docs"} {
		_, err := svc.UploadJSON(ctx, student, cat, "spoofed_scope", "doc.txt", "text/plain", "payload")
		assertAPIStatus(t, err, 403, "FORBIDDEN")
	}

	// Real minimal 1x1 PNG (passes strict image sanitization as well as magic-byte sniffing).
	validPNG := []byte{
		0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
		0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
		0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
		0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
		0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41,
		0x54, 0x78, 0x9c, 0x63, 0x64, 0xf8, 0xcf, 0x50,
		0x0f, 0x00, 0x03, 0x86, 0x01, 0x80, 0x5a, 0x34,
		0x7d, 0x6b, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45,
		0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
	}

	// 3. Forged scopeID must be forcibly overwritten with user.ID for personal categories and student homework
	multipartPersonalCases := []struct {
		user     *auth.AuthUser
		category string
		mime     string
		filename string
		payload  []byte
	}{
		{student, "homework", "text/plain", "hw.txt", []byte("homework text content")},
		{student, "mistake-photos", "image/png", "m.png", validPNG},
		{student, "avatars", "image/png", "a.png", validPNG},
		{parent, "leave-attachments", "image/png", "leave.png", validPNG},
		{parent, "messages", "text/plain", "msg.txt", []byte("hello teacher")},
		{teacher, "avatars", "image/png", "avatar.png", validPNG},
	}

	for _, tc := range multipartPersonalCases {
		wantPrefix := "schools/sch_a/" + tc.category + "/" + tc.user.ID + "/"

		objStream, err := svc.UploadMultipartStream(ctx, tc.user, tc.category, "stu_victim", tc.filename, tc.mime, bytes.NewReader(tc.payload))
		if err != nil {
			t.Fatalf("UploadMultipartStream(%s, %s) failed: %v", tc.user.Role, tc.category, err)
		}
		if !strings.HasPrefix(objStream.Key, wantPrefix) {
			t.Fatalf("UploadMultipartStream(%s, %s) did not override forged scopeID: got %q, want prefix %q", tc.user.Role, tc.category, objStream.Key, wantPrefix)
		}
	}

	// UploadJSON enforces scopeID binding for text-capable personal categories
	jsonPersonalCases := []struct {
		user     *auth.AuthUser
		category string
		mime     string
		filename string
	}{
		{student, "homework", "text/plain", "hw.txt"},
		{parent, "messages", "text/markdown", "msg.md"},
	}
	for _, tc := range jsonPersonalCases {
		wantPrefix := "schools/sch_a/" + tc.category + "/" + tc.user.ID + "/"
		objJSON, err := svc.UploadJSON(ctx, tc.user, tc.category, "stu_victim", tc.filename, tc.mime, "safe text payload")
		if err != nil {
			t.Fatalf("UploadJSON(%s, %s) failed: %v", tc.user.Role, tc.category, err)
		}
		if !strings.HasPrefix(objJSON.Key, wantPrefix) {
			t.Fatalf("UploadJSON(%s, %s) did not override forged scopeID: got %q, want prefix %q", tc.user.Role, tc.category, objJSON.Key, wantPrefix)
		}
	}
}

func TestStorageService_MagicByteAndWhitelistSecurity(t *testing.T) {
	store, err := storage.NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatalf("NewLocalStorage: %v", err)
	}
	svc := NewStorageService(store, nil, nil)
	ctx := context.Background()

	teacher := &auth.AuthUser{ID: "tch_1", Role: "teacher", SchoolID: "sch_a"}
	student := &auth.AuthUser{ID: "stu_1", Role: "student", SchoolID: "sch_a"}

	// 1. HTML / SVG disguised as image/png must be rejected with 400 and zero files stored
	htmlPayload := []byte("<!DOCTYPE html><html><body><script>alert(1)</script></body></html>")
	svgPayload := []byte(`<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>`)

	for _, bad := range [][]byte{htmlPayload, svgPayload} {
		_, err := svc.UploadMultipartStream(ctx, student, "mistake-photos", student.ID, "photo.png", "image/png", bytes.NewReader(bad))
		assertAPIStatus(t, err, 400, "UNSUPPORTED_MEDIA_TYPE")
	}

	// 2. UploadJSON must reject text/html, image/svg+xml, image/png, dangerous extensions, and HTML/SVG content disguised as text/plain
	_, err = svc.UploadJSON(ctx, teacher, "lesson-materials", "cls_1", "evil.html", "text/html", "<h1>xss</h1>")
	assertAPIStatus(t, err, 400, "UNSUPPORTED_MEDIA_TYPE")

	_, err = svc.UploadJSON(ctx, teacher, "lesson-materials", "cls_1", "evil.svg", "image/svg+xml", "<svg></svg>")
	assertAPIStatus(t, err, 400, "UNSUPPORTED_MEDIA_TYPE")

	_, err = svc.UploadJSON(ctx, teacher, "lesson-materials", "cls_1", "note.txt", "text/plain", "<script>alert(1)</script>")
	assertAPIStatus(t, err, 400, "UNSUPPORTED_MEDIA_TYPE")

	_, err = svc.UploadJSON(ctx, student, "mistake-photos", student.ID, "m.png", "image/png", "not-a-png")
	assertAPIStatus(t, err, 400, "UNSUPPORTED_MEDIA_TYPE")

	// 3. Extension mismatch (valid PDF bytes named .png) must be rejected
	validPDF := []byte("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n")
	_, err = svc.UploadMultipartStream(ctx, teacher, "lesson-materials", "cls_1", "fake.png", "application/pdf", bytes.NewReader(validPDF))
	assertAPIStatus(t, err, 400, "UNSUPPORTED_MEDIA_TYPE")

	// 4. Verify zero files were persisted for all rejected uploads
	items, listErr := store.List(ctx, "")
	if listErr != nil {
		t.Fatalf("store.List: %v", listErr)
	}
	if len(items) != 0 {
		t.Fatalf("expected 0 persisted objects after rejected uploads, got %d: %+v", len(items), items)
	}

	// 5. Valid PDF with matching extension and Content-Type succeeds
	obj, err := svc.UploadMultipartStream(ctx, teacher, "lesson-materials", "cls_1", "slides.pdf", "application/pdf", bytes.NewReader(validPDF))
	if err != nil {
		t.Fatalf("expected valid PDF upload to succeed, got: %v", err)
	}
	if obj.ContentType != "application/pdf" {
		t.Fatalf("expected verified ContentType application/pdf, got %q", obj.ContentType)
	}
}

func TestStorageService_FileTooLargeReturns413(t *testing.T) {
	store, err := storage.NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatalf("NewLocalStorage: %v", err)
	}
	svc := NewStorageService(store, nil, nil)
	ctx := context.Background()

	student := &auth.AuthUser{ID: "stu_1", Role: "student", SchoolID: "sch_a"}
	teacher := &auth.AuthUser{ID: "tch_1", Role: "teacher", SchoolID: "sch_a"}

	// Build a valid PDF header followed by padding exceeding DefaultMaxUploadBytes (10 MB)
	oversizedDefault := make([]byte, storage.DefaultMaxUploadBytes+1)
	copy(oversizedDefault, []byte("%PDF-1.7\n"))
	for i := 9; i < len(oversizedDefault); i++ {
		oversizedDefault[i] = 'a'
	}

	_, err = svc.UploadMultipartStream(ctx, student, "homework", student.ID, "big.pdf", "application/pdf", bytes.NewReader(oversizedDefault))
	assertAPIStatus(t, err, 413, "FILE_TOO_LARGE")

	// textbook-docs allows up to 25 MB, so 10 MB + 1 byte must succeed for teacher
	if _, err := svc.UploadMultipartStream(ctx, teacher, "textbook-docs", "tb_1", "handout.pdf", "application/pdf", bytes.NewReader(oversizedDefault)); err != nil {
		t.Fatalf("expected 10MB+1B textbook-docs upload to succeed, got: %v", err)
	}

	// Exceeding MaxTextbookDocUploadBytes (25 MB) must return 413 FILE_TOO_LARGE
	oversizedTextbook := make([]byte, storage.MaxTextbookDocUploadBytes+1)
	copy(oversizedTextbook, []byte("%PDF-1.7\n"))
	for i := 9; i < len(oversizedTextbook); i++ {
		oversizedTextbook[i] = 'b'
	}

	_, err = svc.UploadMultipartStream(ctx, teacher, "textbook-docs", "tb_1", "huge.pdf", "application/pdf", bytes.NewReader(oversizedTextbook))
	assertAPIStatus(t, err, 413, "FILE_TOO_LARGE")
}

func TestStorageService_UploadPolicyConvergesTeacherAndAdminScopes(t *testing.T) {
	store, err := storage.NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatalf("NewLocalStorage: %v", err)
	}
	authRepo := &fakeStorageAuthRepo{
		classSchools: map[string]string{
			"cls_1": "sch_a",
			"cls_2": "sch_a",
		},
	}
	classRepo := &fakeClassAuthChecker{
		teacherClasses: map[string]bool{
			"tch_1:cls_1": true,
		},
	}
	svc := &StorageService{
		store:           store,
		storageAuthRepo: authRepo,
		classRepo:       classRepo,
	}
	ctx := context.Background()
	teacher := &auth.AuthUser{ID: "tch_1", Role: "teacher", SchoolID: "sch_a"}
	admin := &auth.AuthUser{ID: "adm_1", Role: "admin", SchoolID: "sch_a"}

	// homework, textbook-docs, announcements must always bind to user.ID regardless of client-provided scopeID
	for _, u := range []*auth.AuthUser{teacher, admin} {
		for _, cat := range []string{"homework", "textbook-docs", "announcements"} {
			for _, rawScope := range []string{"", "cls_1", "spoofed_user"} {
				obj, err := svc.UploadJSON(ctx, u, cat, rawScope, "doc.txt", "text/plain", "content")
				if err != nil {
					t.Fatalf("UploadJSON(%s, %s, %q) failed: %v", u.Role, cat, rawScope, err)
				}
				wantPrefix := "schools/sch_a/" + cat + "/" + u.ID + "/"
				if !strings.HasPrefix(obj.Key, wantPrefix) {
					t.Fatalf("UploadJSON(%s, %s, %q) = %q, want prefix %q", u.Role, cat, rawScope, obj.Key, wantPrefix)
				}
			}
		}
	}

	// lesson-materials: empty or unauthorized scope binds to teacher.ID; authorized class scope is permitted
	objEmpty, err := svc.UploadJSON(ctx, teacher, "lesson-materials", "", "l1.txt", "text/plain", "content")
	if err != nil {
		t.Fatalf("UploadJSON lesson-materials empty scope: %v", err)
	}
	if !strings.HasPrefix(objEmpty.Key, "schools/sch_a/lesson-materials/tch_1/") {
		t.Fatalf("expected empty scope to bind to teacher.ID, got %q", objEmpty.Key)
	}

	objUnauthorizedClass, err := svc.UploadJSON(ctx, teacher, "lesson-materials", "cls_2", "l2.txt", "text/plain", "content")
	if err != nil {
		t.Fatalf("UploadJSON lesson-materials unauthorized class: %v", err)
	}
	if !strings.HasPrefix(objUnauthorizedClass.Key, "schools/sch_a/lesson-materials/tch_1/") {
		t.Fatalf("expected unauthorized class scope to fall back to teacher.ID, got %q", objUnauthorizedClass.Key)
	}

	objAuthorizedClass, err := svc.UploadJSON(ctx, teacher, "lesson-materials", "cls_1", "l3.txt", "text/plain", "content")
	if err != nil {
		t.Fatalf("UploadJSON lesson-materials authorized class: %v", err)
	}
	if !strings.HasPrefix(objAuthorizedClass.Key, "schools/sch_a/lesson-materials/cls_1/") {
		t.Fatalf("expected authorized class scope cls_1, got %q", objAuthorizedClass.Key)
	}
}

func TestStorageService_Download_AssignmentPrecedenceAndDifferentiatedTargeting(t *testing.T) {
	store, err := storage.NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatalf("NewLocalStorage: %v", err)
	}

	draftExamKey := "schools/sch_a/homework/tch_1/draft-exam.pdf"
	targetedAsgKey := "schools/sch_a/homework/tch_1/targeted-hw.pdf"
	sharedMultiClassKey := "schools/sch_a/homework/tch_1/shared-hw.pdf"
	for _, k := range []string{draftExamKey, targetedAsgKey, sharedMultiClassKey} {
		mustPutObject(t, store, k)
	}

	authRepo := &fakeStorageAuthRepo{
		// Simulate a legacy/injected dirty submission referencing the teacher's draft exam key
		// and targeted assignment key. Assignment precedence MUST block bypass.
		submissions: map[string]*repository.HomeworkSubmissionAuthRecord{
			draftExamKey: {
				SchoolID:      "sch_a",
				ClassID:       "cls_1",
				AssignmentID:  "asg_pub",
				StudentUserID: "stu_nontarget",
				TeacherUserID: "tch_1",
			},
			targetedAsgKey: {
				SchoolID:      "sch_a",
				ClassID:       "cls_1",
				AssignmentID:  "asg_pub",
				StudentUserID: "stu_nontarget",
				TeacherUserID: "tch_1",
			},
		},
		assignments: map[string]*repository.AssignmentAttachmentAuthRecord{
			draftExamKey: {
				SchoolID:             "sch_a",
				ClassID:              "cls_1",
				TeacherUserID:        "tch_1",
				Status:               "draft",
				TargetStudentIDsJSON: "[]",
			},
			targetedAsgKey: {
				SchoolID:             "sch_a",
				ClassID:              "cls_1",
				TeacherUserID:        "tch_1",
				Status:               "published",
				TargetStudentIDsJSON: `["stu_target"]`,
			},
		},
		assignmentsBy: map[string][]repository.AssignmentAttachmentAuthRecord{
			sharedMultiClassKey: {
				{
					SchoolID:             "sch_a",
					ClassID:              "cls_1",
					TeacherUserID:        "tch_1",
					Status:               "published",
					TargetStudentIDsJSON: "[]",
				},
				{
					SchoolID:             "sch_a",
					ClassID:              "cls_2",
					TeacherUserID:        "tch_1",
					Status:               "published",
					TargetStudentIDsJSON: "[]",
				},
			},
		},
		parentInClass: map[string][]string{
			"par_target:cls_1":    {"stu_target"},
			"par_nontarget:cls_1": {"stu_nontarget"},
		},
	}

	classRepo := &fakeClassAuthChecker{
		teacherClasses: map[string]bool{
			"tch_1:cls_1": true,
			"tch_1:cls_2": true,
		},
		readableClasses: map[string]bool{
			"stu_target:cls_1":    true,
			"stu_nontarget:cls_1": true,
			"par_target:cls_1":    true,
			"par_nontarget:cls_1": true,
			"stu_cls2:cls_2":      true,
			"tch_1:cls_1":         true,
			"tch_1:cls_2":         true,
		},
	}

	svc := &StorageService{
		store:           store,
		storageAuthRepo: authRepo,
		classRepo:       classRepo,
	}

	teacher1 := &auth.AuthUser{ID: "tch_1", Role: "teacher", SchoolID: "sch_a"}
	adminA := &auth.AuthUser{ID: "adm_1", Role: "admin", SchoolID: "sch_a"}
	stuTarget := &auth.AuthUser{ID: "stu_target", Role: "student", SchoolID: "sch_a"}
	stuNonTarget := &auth.AuthUser{ID: "stu_nontarget", Role: "student", SchoolID: "sch_a"}
	parTarget := &auth.AuthUser{ID: "par_target", Role: "parent", SchoolID: "sch_a"}
	parNonTarget := &auth.AuthUser{ID: "par_nontarget", Role: "parent", SchoolID: "sch_a"}
	stuCls2 := &auth.AuthUser{ID: "stu_cls2", Role: "student", SchoolID: "sch_a"}

	// 1. Draft assignment with injected submission row: student & parent MUST get 403; teacher & admin succeed
	_, err = svc.Download(context.Background(), stuNonTarget, draftExamKey, "")
	assertAPIStatus(t, err, 403, "FORBIDDEN")
	_, err = svc.Download(context.Background(), parNonTarget, draftExamKey, "")
	assertAPIStatus(t, err, 403, "FORBIDDEN")
	mustDownloadOK(t, svc, teacher1, draftExamKey)
	mustDownloadOK(t, svc, adminA, draftExamKey)

	// 2. Differentiated assignment: target student & bound parent succeed; non-target classmate & parent get 403
	mustDownloadOK(t, svc, stuTarget, targetedAsgKey)
	mustDownloadOK(t, svc, parTarget, targetedAsgKey)
	mustDownloadOK(t, svc, teacher1, targetedAsgKey)
	mustDownloadOK(t, svc, adminA, targetedAsgKey)

	_, err = svc.Download(context.Background(), stuNonTarget, targetedAsgKey, "")
	assertAPIStatus(t, err, 403, "FORBIDDEN")
	_, err = svc.Download(context.Background(), parNonTarget, targetedAsgKey, "")
	assertAPIStatus(t, err, 403, "FORBIDDEN")

	// 3. Multi-class shared assignment attachment: students in both cls_1 and cls_2 can download
	mustDownloadOK(t, svc, stuTarget, sharedMultiClassKey)
	mustDownloadOK(t, svc, stuCls2, sharedMultiClassKey)
}

func TestMapStorageUploadError_400_413_And_500ENOSPC(t *testing.T) {
	t.Run("ErrFileTooLarge maps to 413", func(t *testing.T) {
		mapped := mapStorageUploadError(fmt.Errorf("wrap: %w", storage.ErrFileTooLarge))
		assertAPIStatus(t, mapped, http.StatusRequestEntityTooLarge, "FILE_TOO_LARGE")
	})

	for _, tc := range []struct {
		name string
		err  error
	}{
		{name: "ErrEmptyFile", err: storage.ErrEmptyFile},
		{name: "ErrInvalidKey", err: storage.ErrInvalidKey},
		{name: "ErrPathTraversal", err: storage.ErrPathTraversal},
	} {
		t.Run(tc.name+" maps to 400", func(t *testing.T) {
			mapped := mapStorageUploadError(fmt.Errorf("wrap: %w", tc.err))
			assertAPIStatus(t, mapped, http.StatusBadRequest, "UPLOAD_ERROR")
		})
	}

	t.Run("ENOSPC disk full remains non-4xx internal error and hides absolute path in prod", func(t *testing.T) {
		diskFullErr := &os.PathError{
			Op:   "write",
			Path: "/var/lib/trieduos/storage/schools/sch_1/homework/secret.bin",
			Err:  syscall.ENOSPC,
		}
		mapped := mapStorageUploadError(diskFullErr)
		if appErr, ok := errors.AsType[*apierror.AppError](mapped); ok && appErr != nil && appErr.Status < http.StatusInternalServerError {
			t.Fatalf("expected ENOSPC not to be downgraded to 4xx AppError, got %+v", appErr)
		}

		gin.SetMode(gin.TestMode)
		w := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(w)
		c.Request = httptest.NewRequest(http.MethodPost, "/api/storage/upload", nil)
		apierror.WriteError(c, mapped, true)

		if w.Code != http.StatusInternalServerError {
			t.Fatalf("expected HTTP 500 for ENOSPC, got %d body=%s", w.Code, w.Body.String())
		}
		if strings.Contains(w.Body.String(), "/var/lib/trieduos") {
			t.Fatalf("prod 500 response leaked absolute filesystem path: %s", w.Body.String())
		}
		var resp struct {
			Error struct {
				Code    string `json:"code"`
				Message string `json:"message"`
			} `json:"error"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
			t.Fatalf("invalid JSON response: %v", err)
		}
		if resp.Error.Code != "INTERNAL_ERROR" || resp.Error.Message != "Internal server error" {
			t.Fatalf("unexpected prod 500 payload: %+v", resp)
		}
	})
}
