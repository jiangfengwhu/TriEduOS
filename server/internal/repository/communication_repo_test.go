package repository

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

func TestTeacherThreadsResponseJSONContract(t *testing.T) {
	t.Run("non-empty contacts match TeacherThreadsResponse and HomeSchoolContactParent schema", func(t *testing.T) {
		lastAt := "2026-04-01T10:00:00Z"
		preview := "老师您好"
		resp := TeacherThreadsResponse{
			Contacts: []HomeSchoolContactParent{
				{
					ParentID:           "usr_parent_1",
					ParentName:         "张女士",
					ParentNameEn:       "Ms. Zhang",
					ParentEmail:        "parent@triedu.cn",
					Relationship:       "mother",
					StudentID:          "usr_student_1",
					StudentName:        "张明",
					StudentNameEn:      "Ming Zhang",
					ClassID:            "cls_mid_8a",
					ClassName:          "初二(1)班",
					ClassNameEn:        "Grade 8 Class A",
					UnreadCount:        2,
					LastMessageAt:      &lastAt,
					LastMessagePreview: &preview,
				},
			},
			TotalUnread: 2,
		}

		raw, err := json.Marshal(resp)
		if err != nil {
			t.Fatalf("marshal TeacherThreadsResponse: %v", err)
		}

		var decoded map[string]any
		if err := json.Unmarshal(raw, &decoded); err != nil {
			t.Fatalf("unmarshal TeacherThreadsResponse: %v", err)
		}

		if _, hasLegacyThreads := decoded["threads"]; hasLegacyThreads {
			t.Fatalf("unexpected legacy key 'threads' in TeacherThreadsResponse JSON: %s", string(raw))
		}
		if gotUnread, ok := decoded["totalUnread"].(float64); !ok || int(gotUnread) != 2 {
			t.Fatalf("expected totalUnread=2, got %v (%s)", decoded["totalUnread"], string(raw))
		}

		contacts, ok := decoded["contacts"].([]any)
		if !ok || len(contacts) != 1 {
			t.Fatalf("expected contacts array of length 1, got %T (%s)", decoded["contacts"], string(raw))
		}

		contact, ok := contacts[0].(map[string]any)
		if !ok {
			t.Fatalf("expected contact object, got %T", contacts[0])
		}

		expectedKeys := []string{
			"parentId",
			"parentName",
			"parentNameEn",
			"parentEmail",
			"relationship",
			"studentId",
			"studentName",
			"studentNameEn",
			"classId",
			"className",
			"classNameEn",
			"unreadCount",
			"lastMessageAt",
			"lastMessagePreview",
		}
		for _, k := range expectedKeys {
			if _, exists := contact[k]; !exists {
				t.Errorf("missing expected key %q in HomeSchoolContactParent JSON: %s", k, string(raw))
			}
		}
		if contact["parentId"] != "usr_parent_1" || contact["studentId"] != "usr_student_1" {
			t.Errorf("unexpected parentId/studentId values: %v", contact)
		}
		if int(contact["unreadCount"].(float64)) != 2 {
			t.Errorf("expected unreadCount=2, got %v", contact["unreadCount"])
		}
	})

	t.Run("empty contacts serializes as empty JSON array instead of null", func(t *testing.T) {
		resp := TeacherThreadsResponse{
			Contacts:    make([]HomeSchoolContactParent, 0),
			TotalUnread: 0,
		}
		raw, err := json.Marshal(resp)
		if err != nil {
			t.Fatalf("marshal empty TeacherThreadsResponse: %v", err)
		}
		want := `{"contacts":[],"totalUnread":0}`
		if string(raw) != want {
			t.Fatalf("expected %s, got %s", want, string(raw))
		}
	})
}

func TestParentThreadsResponseJSONContract(t *testing.T) {
	t.Run("non-empty teachers match ParentThreadsResponse and HomeSchoolContactTeacher schema", func(t *testing.T) {
		lastAt := "2026-04-01T10:30:00Z"
		preview := "作业已批改"
		resp := ParentThreadsResponse{
			ChildID: "usr_student_1",
			Teachers: []HomeSchoolContactTeacher{
				{
					TeacherID:          "usr_teacher_1",
					DisplayName:        "李老师",
					DisplayNameEn:      "Mr. Li",
					Email:              "teacher@triedu.cn",
					ClassID:            "cls_mid_8a",
					ClassName:          "初二(1)班",
					ClassNameEn:        "Grade 8 Class A",
					Subjects:           []string{"数学"},
					SubjectsEn:         []string{"Mathematics"},
					UnreadCount:        1,
					LastMessageAt:      &lastAt,
					LastMessagePreview: &preview,
				},
			},
			TotalUnread: 1,
		}

		raw, err := json.Marshal(resp)
		if err != nil {
			t.Fatalf("marshal ParentThreadsResponse: %v", err)
		}

		var decoded map[string]any
		if err := json.Unmarshal(raw, &decoded); err != nil {
			t.Fatalf("unmarshal ParentThreadsResponse: %v", err)
		}

		if decoded["childId"] != "usr_student_1" {
			t.Fatalf("expected childId=usr_student_1, got %v", decoded["childId"])
		}
		if gotUnread, ok := decoded["totalUnread"].(float64); !ok || int(gotUnread) != 1 {
			t.Fatalf("expected totalUnread=1, got %v", decoded["totalUnread"])
		}

		teachers, ok := decoded["teachers"].([]any)
		if !ok || len(teachers) != 1 {
			t.Fatalf("expected teachers array of length 1, got %T (%s)", decoded["teachers"], string(raw))
		}

		teacher, ok := teachers[0].(map[string]any)
		if !ok {
			t.Fatalf("expected teacher object, got %T", teachers[0])
		}

		expectedKeys := []string{
			"teacherId",
			"displayName",
			"displayNameEn",
			"email",
			"classId",
			"className",
			"classNameEn",
			"subjects",
			"subjectsEn",
			"unreadCount",
			"lastMessageAt",
			"lastMessagePreview",
		}
		for _, k := range expectedKeys {
			if _, exists := teacher[k]; !exists {
				t.Errorf("missing expected key %q in HomeSchoolContactTeacher JSON: %s", k, string(raw))
			}
		}
	})

	t.Run("empty teachers serializes as empty JSON array instead of null", func(t *testing.T) {
		resp := ParentThreadsResponse{
			ChildID:     "usr_student_1",
			Teachers:    make([]HomeSchoolContactTeacher, 0),
			TotalUnread: 0,
		}
		raw, err := json.Marshal(resp)
		if err != nil {
			t.Fatalf("marshal empty ParentThreadsResponse: %v", err)
		}
		want := `{"childId":"usr_student_1","teachers":[],"totalUnread":0}`
		if string(raw) != want {
			t.Fatalf("expected %s, got %s", want, string(raw))
		}
	})
}

func TestBuildBatchMessageColumns(t *testing.T) {
	t.Run("empty input produces empty column slices", func(t *testing.T) {
		cols := buildBatchMessageColumns(nil)
		if len(cols.ids) != 0 || len(cols.recipientIDs) != 0 || len(cols.classIDs) != 0 {
			t.Fatalf("expected empty columns, got %+v", cols)
		}
	})

	t.Run("preserves custom IDs, generates missing IDs, and keeps nullable fields", func(t *testing.T) {
		cls := "cls_mid_8a"
		stu := "usr_stu_1"
		cols := buildBatchMessageColumns([]BatchMessageInsert{
			{
				ID:              "msg_custom_01",
				ClassID:         &cls,
				StudentUserID:   &stu,
				RecipientUserID: "usr_parent_1",
				Subject:         "主题1",
				Body:            "正文1",
			},
			{
				RecipientUserID: "usr_parent_2",
				Subject:         "主题2",
				Body:            "正文2",
			},
		})
		if len(cols.ids) != 2 {
			t.Fatalf("expected 2 rows, got %d", len(cols.ids))
		}
		if cols.ids[0] != "msg_custom_01" {
			t.Fatalf("expected preserved custom ID, got %q", cols.ids[0])
		}
		if !strings.HasPrefix(cols.ids[1], "msg_") {
			t.Fatalf("expected generated msg_ ID, got %q", cols.ids[1])
		}
		if cols.classIDs[0] == nil || *cols.classIDs[0] != cls || cols.classIDs[1] != nil {
			t.Fatalf("unexpected classIDs: %+v", cols.classIDs)
		}
		if cols.studentIDs[0] == nil || *cols.studentIDs[0] != stu || cols.studentIDs[1] != nil {
			t.Fatalf("unexpected studentIDs: %+v", cols.studentIDs)
		}
		if cols.recipientIDs[0] != "usr_parent_1" || cols.recipientIDs[1] != "usr_parent_2" {
			t.Fatalf("unexpected recipientIDs: %+v", cols.recipientIDs)
		}
	})
}

func TestBuildBatchItemColumns(t *testing.T) {
	msgID := "msg_123"
	clsID := "cls_1"
	cols := buildBatchItemColumns([]MessageBatchItemRecord{
		{
			ID:            "mbi_fixed",
			Seq:           0,
			StudentUserID: "stu_1",
			ParentUserID:  "par_1",
			ClassID:       &clsID,
			Status:        "sent",
			MessageID:     &msgID,
			ErrorCode:     "   ",
			ErrorMessage:  "",
		},
		{
			Seq:           1,
			StudentUserID: "stu_2",
			ParentUserID:  "par_2",
			Status:        "failed",
			ErrorCode:     " FORBIDDEN_RECIPIENT ",
			ErrorMessage:  " 无权发送 ",
		},
	})
	if len(cols.ids) != 2 {
		t.Fatalf("expected 2 items, got %d", len(cols.ids))
	}
	if cols.ids[0] != "mbi_fixed" || !strings.HasPrefix(cols.ids[1], "mbi_") {
		t.Fatalf("unexpected item IDs: %+v", cols.ids)
	}
	if cols.errorCodes[0] != nil || cols.errorMessages[0] != nil {
		t.Fatalf("expected nil error pointers for blank strings, got code=%v msg=%v", cols.errorCodes[0], cols.errorMessages[0])
	}
	if cols.errorCodes[1] == nil || *cols.errorCodes[1] != "FORBIDDEN_RECIPIENT" {
		t.Fatalf("expected trimmed error code, got %v", cols.errorCodes[1])
	}
	if cols.errorMessages[1] == nil || *cols.errorMessages[1] != "无权发送" {
		t.Fatalf("expected trimmed error message, got %v", cols.errorMessages[1])
	}
}

func TestBuildRemindMessageColumns(t *testing.T) {
	cols := buildRemindMessageColumns([]string{"par_1", "par_2", "par_3"})
	if len(cols.ids) != 3 || len(cols.recipientIDs) != 3 {
		t.Fatalf("expected 3 remind columns, got ids=%d recipients=%d", len(cols.ids), len(cols.recipientIDs))
	}
	seen := make(map[string]struct{}, 3)
	for i, id := range cols.ids {
		if !strings.HasPrefix(id, "msg_") {
			t.Fatalf("expected msg_ prefix, got %q", id)
		}
		if _, dup := seen[id]; dup {
			t.Fatalf("duplicate generated message ID: %q", id)
		}
		seen[id] = struct{}{}
		if cols.recipientIDs[i] != fmt.Sprintf("par_%d", i+1) {
			t.Fatalf("recipient order mismatch at %d: %q", i, cols.recipientIDs[i])
		}
	}
}

func TestCommunicationRepositoryBulkMethods_NilPool(t *testing.T) {
	repo := NewCommunicationRepository(nil)
	ctx := context.Background()
	teacher := &auth.AuthUser{ID: "usr_teacher_01", SchoolID: "sch_triedu_01", Role: "teacher"}

	assertUnavailable := func(name string, err error) {
		t.Helper()
		if ae, ok := errors.AsType[*apierror.AppError](err); !ok || ae.Status != 503 {
			t.Fatalf("%s: expected 503 DB_UNAVAILABLE, got %v", name, err)
		}
	}

	_, err := repo.BulkInsertBatchMessages(ctx, teacher, nil, nil, nil, nil, nil)
	assertUnavailable("BulkInsertBatchMessages", err)

	_, err = repo.FinalizeMessageBatch(ctx, "mbat_1", "completed", 0, 0, nil)
	assertUnavailable("FinalizeMessageBatch", err)

	_, err = repo.InsertRemindMessages(ctx, "sch_triedu_01", nil, "usr_teacher_01", "ann_1", []string{"p1"}, "s", "b", false)
	assertUnavailable("InsertRemindMessages", err)
}

func TestBulkInsertBatchMessages_QueryCountAndChunking(t *testing.T) {
	pool, tracer := openTracedTestPool(t)
	ctx := context.Background()

	commRepo := NewCommunicationRepository(pool)
	teacher := &auth.AuthUser{ID: "usr_teacher_01", SchoolID: "sch_triedu_01", Role: "teacher"}

	// Empty list executes 0 SQL queries
	tracer.Reset()
	emptyIDs, err := commRepo.BulkInsertBatchMessages(ctx, teacher, nil, nil, nil, nil, nil)
	if err != nil {
		t.Fatalf("BulkInsertBatchMessages(empty) failed: %v", err)
	}
	if len(emptyIDs) != 0 || tracer.Count() != 0 {
		t.Fatalf("expected 0 IDs and 0 queries for empty batch, got ids=%d queries=%d", len(emptyIDs), tracer.Count())
	}

	// 200 messages -> strictly 1 SQL query
	cls := "cls_mid_8a"
	attKey := "messages/batch_report.pdf"
	attName := "batch_report.pdf"
	attMime := "application/pdf"
	var attSize int64 = 2048
	items200 := make([]BatchMessageInsert, 200)
	for i := range 200 {
		var cidPtr *string
		if i%2 == 0 {
			cidPtr = &cls
		}
		items200[i] = BatchMessageInsert{
			ClassID:         cidPtr,
			RecipientUserID: "usr_parent_01",
			Subject:         fmt.Sprintf("批量通知 %d", i),
			Body:            fmt.Sprintf("这是第 %d 条批量私信", i),
		}
	}

	tracer.Reset()
	ids200, err := commRepo.BulkInsertBatchMessages(ctx, teacher, items200, &attKey, &attName, &attMime, &attSize)
	if err != nil {
		t.Fatalf("BulkInsertBatchMessages(200) failed: %v", err)
	}
	if len(ids200) != 200 {
		t.Fatalf("expected 200 returned IDs, got %d", len(ids200))
	}
	if got := tracer.Count(); got != 1 {
		t.Fatalf("expected strictly 1 SQL query for BulkInsertBatchMessages(200), got %d", got)
	}

	var persisted200 int
	if err := pool.QueryRow(
		ctx,
		`SELECT COUNT(*) FROM home_school_messages WHERE id = ANY($1) AND attachment_key = $2 AND attachment_size = $3 AND read_at IS NULL`,
		ids200, attKey, attSize,
	).Scan(&persisted200); err != nil {
		t.Fatalf("count persisted 200 messages: %v", err)
	}
	if persisted200 != 200 {
		t.Fatalf("expected 200 persisted messages with attachment metadata, got %d", persisted200)
	}

	// 520 messages -> strictly 2 SQL queries (500 + 20 chunking)
	items520 := make([]BatchMessageInsert, 520)
	for i := range 520 {
		items520[i] = BatchMessageInsert{
			RecipientUserID: "usr_parent_01",
			Subject:         fmt.Sprintf("Chunk %d", i),
			Body:            "Body",
		}
	}
	tracer.Reset()
	ids520, err := commRepo.BulkInsertBatchMessages(ctx, teacher, items520, nil, nil, nil, nil)
	if err != nil {
		t.Fatalf("BulkInsertBatchMessages(520) failed: %v", err)
	}
	if len(ids520) != 520 {
		t.Fatalf("expected 520 returned IDs, got %d", len(ids520))
	}
	if got := tracer.Count(); got != 2 {
		t.Fatalf("expected strictly 2 SQL queries for BulkInsertBatchMessages(520), got %d", got)
	}
}

func TestFinalizeMessageBatch_BulkInsertAndQueryCount(t *testing.T) {
	pool, tracer := openTracedTestPool(t)
	ctx := context.Background()

	commRepo := NewCommunicationRepository(pool)
	teacher := &auth.AuthUser{ID: "usr_teacher_01", SchoolID: "sch_triedu_01", Role: "teacher"}

	rec, created, err := commRepo.ReserveMessageBatch(
		ctx, teacher, "idem-finalize-200", "主题", "正文", "zh-CN", nil, nil, nil, nil, 200,
	)
	if err != nil || !created {
		t.Fatalf("ReserveMessageBatch failed: created=%v err=%v", created, err)
	}

	// Pre-insert 150 messages so message_id foreign key is satisfied
	msgInputs := make([]BatchMessageInsert, 150)
	for i := range 150 {
		msgInputs[i] = BatchMessageInsert{
			RecipientUserID: "usr_parent_01",
			Subject:         "S",
			Body:            "B",
		}
	}
	msgIDs, err := commRepo.BulkInsertBatchMessages(ctx, teacher, msgInputs, nil, nil, nil, nil)
	if err != nil {
		t.Fatalf("BulkInsertBatchMessages(150): %v", err)
	}

	cls := "cls_mid_8a"
	items := make([]MessageBatchItemRecord, 200)
	for i := range 200 {
		if i < 150 {
			mid := msgIDs[i]
			items[i] = MessageBatchItemRecord{
				Seq:           i,
				StudentUserID: fmt.Sprintf("stu_%03d", i),
				ParentUserID:  "usr_parent_01",
				ClassID:       &cls,
				Status:        "sent",
				MessageID:     &mid,
			}
		} else {
			items[i] = MessageBatchItemRecord{
				Seq:           i,
				StudentUserID: fmt.Sprintf("stu_%03d", i),
				ParentUserID:  "usr_parent_01",
				Status:        "failed",
				ErrorCode:     "PARENT_NOT_LINKED",
				ErrorMessage:  "家长未与该学生绑定",
			}
		}
	}

	tracer.Reset()
	completedAt, err := commRepo.FinalizeMessageBatch(ctx, rec.ID, "partial_failed", 150, 50, items)
	if err != nil {
		t.Fatalf("FinalizeMessageBatch(200) failed: %v", err)
	}
	if completedAt == "" {
		t.Fatalf("expected non-empty completedAt")
	}
	// BEGIN + 1 UNNEST INSERT + 1 UPDATE + COMMIT = 4
	if got := tracer.Count(); got > 4 {
		t.Fatalf("expected <= 4 SQL statements for FinalizeMessageBatch(200), got %d", got)
	}

	// Verify persisted items and batch summary
	persistedItems, err := commRepo.ListMessageBatchItems(ctx, rec.ID)
	if err != nil {
		t.Fatalf("ListMessageBatchItems failed: %v", err)
	}
	if len(persistedItems) != 200 {
		t.Fatalf("expected 200 persisted batch items, got %d", len(persistedItems))
	}
	if persistedItems[0].Status != "sent" || persistedItems[0].MessageID == nil || *persistedItems[0].MessageID != msgIDs[0] || persistedItems[0].ErrorCode != "" {
		t.Fatalf("unexpected sent item[0]: %+v", persistedItems[0])
	}
	if persistedItems[199].Status != "failed" || persistedItems[199].MessageID != nil || persistedItems[199].ErrorCode != "PARENT_NOT_LINKED" {
		t.Fatalf("unexpected failed item[199]: %+v", persistedItems[199])
	}

	batchAfter, err := commRepo.GetMessageBatchByIdempotencyKey(ctx, teacher.ID, "idem-finalize-200")
	if err != nil {
		t.Fatalf("GetMessageBatchByIdempotencyKey failed: %v", err)
	}
	if batchAfter.Status != "partial_failed" || batchAfter.SentCount != 150 || batchAfter.FailedCount != 50 || batchAfter.CompletedAt == nil {
		t.Fatalf("unexpected finalized batch record: %+v", batchAfter)
	}

	// Re-finalizing with duplicate (batch_id, seq) should succeed idempotently via ON CONFLICT DO NOTHING
	if _, err := commRepo.FinalizeMessageBatch(ctx, rec.ID, "partial_failed", 150, 50, items[:5]); err != nil {
		t.Fatalf("idempotent FinalizeMessageBatch replay failed: %v", err)
	}
}

func TestInsertRemindMessages_BulkInsertAndQueryCount(t *testing.T) {
	pool, tracer := openTracedTestPool(t)
	ctx := context.Background()

	commRepo := NewCommunicationRepository(pool)
	teacher := &auth.AuthUser{ID: "usr_teacher_01", SchoolID: "sch_triedu_01", Role: "teacher"}
	cls := "cls_mid_8a"
	ann, err := commRepo.CreateAnnouncement(ctx, teacher, &cls, "催读测试公告", "Remind Test", "正文", "Body", "parents", "normal", true, nil, nil, nil, nil)
	if err != nil {
		t.Fatalf("CreateAnnouncement failed: %v", err)
	}

	// Empty parentIDs with updateLastReminded=false -> 0 SQL queries
	tracer.Reset()
	if _, err := commRepo.InsertRemindMessages(ctx, teacher.SchoolID, &cls, teacher.ID, ann.ID, nil, "S", "B", false); err != nil {
		t.Fatalf("InsertRemindMessages(empty) failed: %v", err)
	}
	if got := tracer.Count(); got != 0 {
		t.Fatalf("expected 0 SQL queries for empty InsertRemindMessages, got %d", got)
	}

	// 200 remind targets with updateLastReminded=true -> <= 4 statements (BEGIN + UNNEST INSERT + UPDATE + COMMIT)
	parentIDs := make([]string, 200)
	for i := range 200 {
		parentIDs[i] = "usr_parent_01"
	}

	tracer.Reset()
	remindedAt, err := commRepo.InsertRemindMessages(ctx, teacher.SchoolID, &cls, teacher.ID, ann.ID, parentIDs, "[公告催读] 测试", "请尽快查看", true)
	if err != nil {
		t.Fatalf("InsertRemindMessages(200, update=true) failed: %v", err)
	}
	if remindedAt == "" {
		t.Fatalf("expected non-empty remindedAt")
	}
	if got := tracer.Count(); got > 4 {
		t.Fatalf("expected <= 4 SQL statements for InsertRemindMessages(200, update=true), got %d", got)
	}

	var cnt int
	if err := pool.QueryRow(ctx, `SELECT COUNT(*) FROM home_school_messages WHERE sender_user_id = $1 AND subject = '[公告催读] 测试' AND student_user_id IS NULL`, teacher.ID).Scan(&cnt); err != nil {
		t.Fatalf("count remind messages: %v", err)
	}
	if cnt != 200 {
		t.Fatalf("expected 200 remind messages, got %d", cnt)
	}

	annRec, err := commRepo.GetAnnouncementByID(ctx, ann.ID)
	if err != nil {
		t.Fatalf("GetAnnouncementByID failed: %v", err)
	}
	if annRec.LastRemindedAt == nil {
		t.Fatalf("expected announcements.last_reminded_at to be updated")
	}

	// 200 remind targets with updateLastReminded=false -> <= 3 statements (BEGIN + UNNEST INSERT + COMMIT)
	tracer.Reset()
	if _, err := commRepo.InsertRemindMessages(ctx, teacher.SchoolID, &cls, teacher.ID, ann.ID, parentIDs, "[公告催读] 定向", "请尽快查看", false); err != nil {
		t.Fatalf("InsertRemindMessages(200, update=false) failed: %v", err)
	}
	if got := tracer.Count(); got > 3 {
		t.Fatalf("expected <= 3 SQL statements for InsertRemindMessages(200, update=false), got %d", got)
	}
}

func TestFormatLatestMessagePreviewVoiceSupport(t *testing.T) {
	strPtr := func(s string) *string { return &s }
	recalledAt := time.Now().UTC()

	if got := formatLatestMessagePreview("", strPtr("v.webm"), strPtr("audio/webm"), nil); got == nil || *got != "[语音消息]" {
		t.Fatalf("expected [语音消息] for audio/webm, got %v", got)
	}
	if got := formatLatestMessagePreview("", strPtr("v.m4a"), strPtr("audio/mp4"), nil); got == nil || *got != "[语音消息]" {
		t.Fatalf("expected [语音消息] for audio/mp4, got %v", got)
	}
	if got := formatLatestMessagePreview("", strPtr("v.ogg"), strPtr("audio/ogg"), nil); got == nil || *got != "[语音消息]" {
		t.Fatalf("expected [语音消息] for audio/ogg, got %v", got)
	}
	if got := formatLatestMessagePreview("", strPtr("doc.pdf"), strPtr("application/pdf"), nil); got == nil || *got != "[附件] doc.pdf" {
		t.Fatalf("expected [附件] doc.pdf for application/pdf, got %v", got)
	}
	if got := formatLatestMessagePreview("你好", strPtr("v.webm"), strPtr("audio/webm"), &recalledAt); got == nil || *got != "[消息已撤回]" {
		t.Fatalf("expected [消息已撤回] for recalled message, got %v", got)
	}
}

func TestScanNotificationItem(t *testing.T) {
	created := time.Date(2026, 5, 12, 8, 30, 0, 0, time.UTC)
	readAt := time.Date(2026, 5, 12, 9, 0, 0, 0, time.UTC)
	entityID := "asg_01"
	childID := "usr_stu_01"

	t.Run("read silent notification with nullable fields populated", func(t *testing.T) {
		got, err := scanNotificationItem(fakeRowScanner{
			values: []any{
				"ntf_01", "sch_01", "usr_p1", "parent", "grade", "info",
				"成绩已发布", "Grades Published", "正文", "Body",
				"grades", &entityID, &childID, 1, 1, &readAt, created,
			},
		})
		if err != nil {
			t.Fatalf("scanNotificationItem unexpected error: %v", err)
		}
		if !got.IsRead || !got.IsSilent {
			t.Fatalf("expected IsRead=true and IsSilent=true, got %+v", got)
		}
		if got.ReadAt == nil || *got.ReadAt != FormatISO(readAt) {
			t.Fatalf("expected ReadAt=%q, got %v", FormatISO(readAt), got.ReadAt)
		}
		if got.CreatedAt != FormatISO(created) {
			t.Fatalf("expected CreatedAt=%q, got %q", FormatISO(created), got.CreatedAt)
		}
		if got.TargetEntityID == nil || *got.TargetEntityID != entityID || got.ChildStudentID == nil || *got.ChildStudentID != childID {
			t.Fatalf("unexpected pointer fields: %+v", got)
		}
	})

	t.Run("unread non-silent notification with nil optional fields", func(t *testing.T) {
		got, err := scanNotificationItem(fakeRowScanner{
			values: []any{
				"ntf_02", "sch_01", "usr_t1", "teacher", "announcement", "warning",
				"新公告", "New Announcement", "内容", "Content",
				"overview", (*string)(nil), (*string)(nil), 0, 0, (*time.Time)(nil), created,
			},
		})
		if err != nil {
			t.Fatalf("scanNotificationItem unexpected error: %v", err)
		}
		if got.IsRead || got.IsSilent || got.ReadAt != nil || got.TargetEntityID != nil || got.ChildStudentID != nil {
			t.Fatalf("unexpected unread notification fields: %+v", got)
		}
	})

	t.Run("propagates scan error", func(t *testing.T) {
		wantErr := errors.New("scan notification boom")
		if _, err := scanNotificationItem(fakeRowScanner{err: wantErr}); !errors.Is(err, wantErr) {
			t.Fatalf("expected error %v, got %v", wantErr, err)
		}
	})
}

func TestScanAnnouncementItem(t *testing.T) {
	pubAt := time.Date(2026, 5, 1, 7, 0, 0, 0, time.UTC)
	updAt := time.Date(2026, 5, 2, 8, 0, 0, 0, time.UTC)
	remAt := time.Date(2026, 5, 3, 9, 0, 0, 0, time.UTC)
	ackAt := time.Date(2026, 5, 4, 10, 0, 0, 0, time.UTC)
	classID := "cls_8a"
	className := "八年级(1)班"
	classNameEn := "Grade 8 Class 1"
	attKey := "ann/file.pdf"
	attName := "notice.pdf"
	attMime := "application/pdf"

	t.Run("includeAck=true with ack timestamp and pinned", func(t *testing.T) {
		got, err := scanAnnouncementItem(fakeRowScanner{
			values: []any{
				"ann_01", &classID, &className, &classNameEn, "usr_t1",
				"期中通知", "Midterm Notice", "内容", "Body", "all", "high",
				"李老师", "Mr. Li", pubAt, 1, true,
				&attKey, &attName, &attMime, &updAt, &remAt, (*time.Time)(nil), &ackAt,
			},
		}, true)
		if err != nil {
			t.Fatalf("scanAnnouncementItem unexpected error: %v", err)
		}
		if !got.IsPinned || !got.AcknowledgedByMe {
			t.Fatalf("expected IsPinned=true and AcknowledgedByMe=true, got %+v", got)
		}
		if got.AuthorUserID == nil || *got.AuthorUserID != "usr_t1" {
			t.Fatalf("expected AuthorUserID=usr_t1, got %v", got.AuthorUserID)
		}
		if got.PublishedAt != FormatISO(pubAt) || got.UpdatedAt == nil || *got.UpdatedAt != FormatISO(updAt) ||
			got.LastRemindedAt == nil || *got.LastRemindedAt != FormatISO(remAt) ||
			got.AcknowledgedAt == nil || *got.AcknowledgedAt != FormatISO(ackAt) {
			t.Fatalf("unexpected formatted timestamps: %+v", got)
		}
	})

	t.Run("includeAck=true with nil ack timestamp", func(t *testing.T) {
		got, err := scanAnnouncementItem(fakeRowScanner{
			values: []any{
				"ann_02", (*string)(nil), (*string)(nil), (*string)(nil), "usr_t1",
				"全校通知", "School Notice", "内容", "Body", "parents", "normal",
				"李老师", "Mr. Li", pubAt, 0, false,
				(*string)(nil), (*string)(nil), (*string)(nil), (*time.Time)(nil), (*time.Time)(nil), (*time.Time)(nil), (*time.Time)(nil),
			},
		}, true)
		if err != nil {
			t.Fatalf("scanAnnouncementItem unexpected error: %v", err)
		}
		if got.IsPinned || got.AcknowledgedByMe || got.AcknowledgedAt != nil || got.UpdatedAt != nil || got.LastRemindedAt != nil {
			t.Fatalf("unexpected nil-ack announcement fields: %+v", got)
		}
	})

	t.Run("includeAck=false (22 columns for UpdateAnnouncement)", func(t *testing.T) {
		got, err := scanAnnouncementItem(fakeRowScanner{
			values: []any{
				"ann_03", (*string)(nil), (*string)(nil), (*string)(nil), "usr_t2",
				"更新公告", "Updated Notice", "新内容", "New Body", "all", "normal",
				"王老师", "Mr. Wang", pubAt, 0, true,
				(*string)(nil), (*string)(nil), (*string)(nil), &updAt, (*time.Time)(nil), (*time.Time)(nil),
			},
		}, false)
		if err != nil {
			t.Fatalf("scanAnnouncementItem(includeAck=false) unexpected error: %v", err)
		}
		if got.ID != "ann_03" || got.AcknowledgedByMe || got.AcknowledgedAt != nil {
			t.Fatalf("unexpected announcement fields: %+v", got)
		}
		if got.UpdatedAt == nil || *got.UpdatedAt != FormatISO(updAt) {
			t.Fatalf("expected UpdatedAt=%q, got %v", FormatISO(updAt), got.UpdatedAt)
		}
	})

	t.Run("propagates scan error", func(t *testing.T) {
		wantErr := errors.New("scan announcement boom")
		if _, err := scanAnnouncementItem(fakeRowScanner{err: wantErr}, true); !errors.Is(err, wantErr) {
			t.Fatalf("expected error %v, got %v", wantErr, err)
		}
	})
}


