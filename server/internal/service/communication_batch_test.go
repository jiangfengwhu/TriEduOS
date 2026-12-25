package service

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

func asAppError(err error) (*apierror.AppError, bool) {
	var ae *apierror.AppError
	if errors.As(err, &ae) {
		return ae, true
	}
	return nil, false
}

func TestRenderBatchMessageTemplate_WhitelistFallbacksAndSafety(t *testing.T) {
	t.Run("renders zh-CN placeholders with real values", func(t *testing.T) {
		got := RenderBatchMessageTemplate(
			"{{parentName}}您好，请提醒{{className}}的{{studentName}}按时完成作业。",
			"zh-CN",
			BatchTemplateValues{
				ParentName:  "张妈妈",
				StudentName: "张小明",
				ClassName:   "八年级一班",
			},
		)
		want := "张妈妈您好，请提醒八年级一班的张小明按时完成作业。"
		if got != want {
			t.Fatalf("got %q, want %q", got, want)
		}
	})

	t.Run("applies zh-CN and en fallbacks when fields are empty", func(t *testing.T) {
		zh := RenderBatchMessageTemplate(
			"{{parentName}}-{{studentName}}-{{className}}",
			"zh-CN",
			BatchTemplateValues{},
		)
		if zh != "家长-孩子-班级" {
			t.Fatalf("zh fallback mismatch: got %q", zh)
		}

		en := RenderBatchMessageTemplate(
			"{{parentName}}-{{studentName}}-{{className}}",
			"en",
			BatchTemplateValues{},
		)
		if en != "Parent-your child-Class" {
			t.Fatalf("en fallback mismatch: got %q", en)
		}
	})

	t.Run("does not evaluate unknown placeholders or recursively expand values", func(t *testing.T) {
		got := RenderBatchMessageTemplate(
			"{{parentName}} {{unknownExpr}} {{1+1}} {{studentName}}",
			"zh-CN",
			BatchTemplateValues{
				ParentName:  "{{studentName}}<script>alert(1)</script>",
				StudentName: "李华",
				ClassName:   "初二2班",
			},
		)
		want := "{{studentName}}<script>alert(1)</script> {{unknownExpr}} {{1+1}} 李华"
		if got != want {
			t.Fatalf("safety check failed:\ngot:  %q\nwant: %q", got, want)
		}
	})
}

func TestSendTeacherBatchMessages_Validation(t *testing.T) {
	svc := NewCommunicationService(nil, nil, nil)
	teacher := &auth.AuthUser{
		ID:       "usr_teacher_test",
		SchoolID: "sch_test",
		Role:     "teacher",
	}

	t.Run("rejects nil teacher", func(t *testing.T) {
		_, err := svc.SendTeacherBatchMessages(context.Background(), nil, BatchTeacherMessageInput{})
		ae, ok := asAppError(err)
		if !ok || ae.Status != 401 {
			t.Fatalf("expected 401, got %v", err)
		}
	})

	t.Run("rejects empty idempotencyKey", func(t *testing.T) {
		_, err := svc.SendTeacherBatchMessages(context.Background(), teacher, BatchTeacherMessageInput{
			IdempotencyKey: "   ",
			Recipients:     []BatchTeacherMessageRecipient{{StudentID: "s1", ParentID: "p1"}},
			BodyTemplate:   "hello",
		})
		ae, ok := asAppError(err)
		if !ok || ae.Status != 400 || ae.Code != "VALIDATION_ERROR" {
			t.Fatalf("expected 400 VALIDATION_ERROR, got %v", err)
		}
	})

	t.Run("rejects overly long idempotencyKey", func(t *testing.T) {
		_, err := svc.SendTeacherBatchMessages(context.Background(), teacher, BatchTeacherMessageInput{
			IdempotencyKey: strings.Repeat("a", 129),
			Recipients:     []BatchTeacherMessageRecipient{{StudentID: "s1", ParentID: "p1"}},
			BodyTemplate:   "hello",
		})
		ae, ok := asAppError(err)
		if !ok || ae.Status != 400 || ae.Code != "VALIDATION_ERROR" {
			t.Fatalf("expected 400 VALIDATION_ERROR, got %v", err)
		}
	})

	t.Run("rejects empty recipients", func(t *testing.T) {
		_, err := svc.SendTeacherBatchMessages(context.Background(), teacher, BatchTeacherMessageInput{
			IdempotencyKey: "idem-empty",
			Recipients:     nil,
			BodyTemplate:   "hello",
		})
		ae, ok := asAppError(err)
		if !ok || ae.Status != 400 || ae.Code != "VALIDATION_ERROR" {
			t.Fatalf("expected 400 VALIDATION_ERROR, got %v", err)
		}
	})

	t.Run("rejects more than 200 recipients", func(t *testing.T) {
		recipients := make([]BatchTeacherMessageRecipient, MaxBatchMessageRecipients+1)
		for i := range recipients {
			recipients[i] = BatchTeacherMessageRecipient{StudentID: "s", ParentID: "p"}
		}
		_, err := svc.SendTeacherBatchMessages(context.Background(), teacher, BatchTeacherMessageInput{
			IdempotencyKey: "idem-201",
			Recipients:     recipients,
			BodyTemplate:   "hello",
		})
		ae, ok := asAppError(err)
		if !ok || ae.Status != 400 || ae.Code != "BATCH_RECIPIENT_LIMIT_EXCEEDED" {
			t.Fatalf("expected 400 BATCH_RECIPIENT_LIMIT_EXCEEDED, got %v", err)
		}
	})

	t.Run("rejects empty body without attachment", func(t *testing.T) {
		_, err := svc.SendTeacherBatchMessages(context.Background(), teacher, BatchTeacherMessageInput{
			IdempotencyKey: "idem-nobody",
			Recipients:     []BatchTeacherMessageRecipient{{StudentID: "s1", ParentID: "p1"}},
			BodyTemplate:   "   ",
		})
		ae, ok := asAppError(err)
		if !ok || ae.Status != 400 || ae.Code != "VALIDATION_ERROR" {
			t.Fatalf("expected 400 VALIDATION_ERROR, got %v", err)
		}
	})
}

type fakeTeacherBatchStore struct {
	reserveCalls    int
	listItemsCalls  int
	loadCtxCalls    int
	bulkInsertCalls int
	finalizeCalls   int

	reserveRec     repository.MessageBatchRecord
	reserveCreated bool
	reserveErr     error

	existingItems []repository.MessageBatchItemRecord
	listItemsErr  error

	recCtx     repository.TeacherBatchRecipientContext
	loadCtxErr error

	bulkInsertedItems []repository.BatchMessageInsert
	bulkInsertErr     error

	finalizedStatus string
	finalizedSent   int
	finalizedFailed int
	finalizedItems  []repository.MessageBatchItemRecord
	finalizeErr     error
}

func (f *fakeTeacherBatchStore) ReserveMessageBatch(
	_ context.Context,
	teacher *auth.AuthUser,
	idempotencyKey string,
	subjectTemplate, bodyTemplate, locale string,
	attachKey, attachName, attachMime *string,
	attachSize *int64,
	totalCount int,
) (repository.MessageBatchRecord, bool, error) {
	f.reserveCalls++
	if f.reserveErr != nil {
		return repository.MessageBatchRecord{}, false, f.reserveErr
	}
	if f.reserveRec.ID != "" {
		return f.reserveRec, f.reserveCreated, nil
	}
	return repository.MessageBatchRecord{
		ID:              "mbat_fake_001",
		SchoolID:        teacher.SchoolID,
		TeacherID:       teacher.ID,
		IdempotencyKey:  idempotencyKey,
		SubjectTemplate: subjectTemplate,
		BodyTemplate:    bodyTemplate,
		Locale:          locale,
		AttachmentKey:   attachKey,
		AttachmentName:  attachName,
		AttachmentMime:  attachMime,
		AttachmentSize:  attachSize,
		TotalCount:      totalCount,
		Status:          "processing",
		CreatedAt:       "2026-12-25T08:00:00.000Z",
	}, true, nil
}

func (f *fakeTeacherBatchStore) ListMessageBatchItems(_ context.Context, _ string) ([]repository.MessageBatchItemRecord, error) {
	f.listItemsCalls++
	if f.listItemsErr != nil {
		return nil, f.listItemsErr
	}
	return f.existingItems, nil
}

func (f *fakeTeacherBatchStore) LoadTeacherBatchRecipientContext(
	_ context.Context,
	_ *auth.AuthUser,
	_, _ []string,
) (repository.TeacherBatchRecipientContext, error) {
	f.loadCtxCalls++
	if f.loadCtxErr != nil {
		return repository.TeacherBatchRecipientContext{}, f.loadCtxErr
	}
	return f.recCtx, nil
}

func (f *fakeTeacherBatchStore) BulkInsertBatchMessages(
	_ context.Context,
	_ *auth.AuthUser,
	items []repository.BatchMessageInsert,
	_, _, _ *string,
	_ *int64,
) ([]string, error) {
	f.bulkInsertCalls++
	f.bulkInsertedItems = append([]repository.BatchMessageInsert(nil), items...)
	if f.bulkInsertErr != nil {
		return nil, f.bulkInsertErr
	}
	ids := make([]string, len(items))
	for i, it := range items {
		if it.ID != "" {
			ids[i] = it.ID
		} else {
			ids[i] = fmt.Sprintf("msg_fake_%03d", i)
		}
	}
	return ids, nil
}

func (f *fakeTeacherBatchStore) FinalizeMessageBatch(
	_ context.Context,
	_ string,
	status string,
	sentCount, failedCount int,
	items []repository.MessageBatchItemRecord,
) (string, error) {
	f.finalizeCalls++
	f.finalizedStatus = status
	f.finalizedSent = sentCount
	f.finalizedFailed = failedCount
	f.finalizedItems = append([]repository.MessageBatchItemRecord(nil), items...)
	if f.finalizeErr != nil {
		return "", f.finalizeErr
	}
	return "2026-12-25T08:00:01.000Z", nil
}

func (f *fakeTeacherBatchStore) Pool() *pgxpool.Pool {
	return nil
}

func build200RecipientsFixture(schoolID string) ([]BatchTeacherMessageRecipient, repository.TeacherBatchRecipientContext) {
	recipients := make([]BatchTeacherMessageRecipient, MaxBatchMessageRecipients)
	recCtx := repository.TeacherBatchRecipientContext{
		LinkedPairs:    make(map[string]bool, MaxBatchMessageRecipients),
		StudentClasses: make(map[string][]repository.BatchClassMeta, MaxBatchMessageRecipients),
		Users:          make(map[string]repository.BatchUserMeta, MaxBatchMessageRecipients*2),
	}
	cls := repository.BatchClassMeta{ID: "cls_8a", ClassName: "八年级一班", ClassNameEn: "Grade 8A"}
	for i := range MaxBatchMessageRecipients {
		sid := fmt.Sprintf("stu_%03d", i)
		pid := fmt.Sprintf("par_%03d", i)
		recipients[i] = BatchTeacherMessageRecipient{StudentID: sid, ParentID: pid}
		recCtx.LinkedPairs[sid+"::"+pid] = true
		recCtx.StudentClasses[sid] = []repository.BatchClassMeta{cls}
		recCtx.Users[sid] = repository.BatchUserMeta{
			ID:            sid,
			SchoolID:      schoolID,
			Role:          "student",
			Status:        "active",
			DisplayName:   fmt.Sprintf("学生%d", i),
			DisplayNameEn: fmt.Sprintf("Student %d", i),
		}
		recCtx.Users[pid] = repository.BatchUserMeta{
			ID:            pid,
			SchoolID:      schoolID,
			Role:          "parent",
			Status:        "active",
			DisplayName:   fmt.Sprintf("家长%d", i),
			DisplayNameEn: fmt.Sprintf("Parent %d", i),
		}
	}
	return recipients, recCtx
}

func TestSendTeacherBatchMessages_BulkConstantCalls_200Recipients(t *testing.T) {
	teacher := &auth.AuthUser{
		ID:            "usr_teacher_01",
		SchoolID:      "sch_01",
		Role:          "teacher",
		DisplayName:   "李老师",
		DisplayNameEn: "Mr. Li",
	}
	recipients, recCtx := build200RecipientsFixture(teacher.SchoolID)
	store := &fakeTeacherBatchStore{recCtx: recCtx}
	svc := &CommunicationService{batchStore: store}

	resp, err := svc.SendTeacherBatchMessages(context.Background(), teacher, BatchTeacherMessageInput{
		IdempotencyKey:  "idem-200-ok",
		Recipients:      recipients,
		SubjectTemplate: "{{className}}作业提醒",
		BodyTemplate:    "{{parentName}}您好，请提醒{{studentName}}按时提交作业。",
		Locale:          "zh-CN",
	})
	if err != nil {
		t.Fatalf("SendTeacherBatchMessages(200) failed: %v", err)
	}
	if store.reserveCalls != 1 || store.loadCtxCalls != 1 || store.bulkInsertCalls != 1 || store.finalizeCalls != 1 {
		t.Fatalf("expected constant O(1) store calls (1,1,1,1), got reserve=%d loadCtx=%d bulkInsert=%d finalize=%d",
			store.reserveCalls, store.loadCtxCalls, store.bulkInsertCalls, store.finalizeCalls)
	}
	if len(store.bulkInsertedItems) != MaxBatchMessageRecipients {
		t.Fatalf("expected 200 bulk inserted messages, got %d", len(store.bulkInsertedItems))
	}
	if resp.Status != "completed" || resp.TotalCount != 200 || resp.SentCount != 200 || resp.FailedCount != 0 || resp.IdempotentReplay {
		t.Fatalf("unexpected batch response summary: %+v", resp)
	}
	if len(resp.Results) != 200 || len(store.finalizedItems) != 200 {
		t.Fatalf("expected 200 results and finalized items, got %d / %d", len(resp.Results), len(store.finalizedItems))
	}
	for i := range 200 {
		if resp.Results[i].Status != "sent" || resp.Results[i].MessageID == nil || *resp.Results[i].MessageID == "" {
			t.Fatalf("unexpected result[%d]: %+v", i, resp.Results[i])
		}
		if store.finalizedItems[i].Seq != i || store.finalizedItems[i].Status != "sent" {
			t.Fatalf("unexpected finalized item[%d]: %+v", i, store.finalizedItems[i])
		}
	}
	if store.bulkInsertedItems[0].Subject != "八年级一班作业提醒" || store.bulkInsertedItems[0].Body != "家长0您好，请提醒学生0按时提交作业。" {
		t.Fatalf("unexpected rendered template for item[0]: subject=%q body=%q", store.bulkInsertedItems[0].Subject, store.bulkInsertedItems[0].Body)
	}
}

func TestSendTeacherBatchMessages_PartialFailurePreservesSeqOrderAndSemantics(t *testing.T) {
	teacher := &auth.AuthUser{
		ID:            "usr_teacher_01",
		SchoolID:      "sch_01",
		Role:          "teacher",
		DisplayName:   "李老师",
		DisplayNameEn: "Mr. Li",
	}
	cls2 := "cls_8b"
	store := &fakeTeacherBatchStore{
		recCtx: repository.TeacherBatchRecipientContext{
			LinkedPairs: map[string]bool{
				"stu_ok1::par_ok1":       true,
				"stu_ok2::par_ok2":       true,
				"stu_untaught::par_ok1":  true,
				"stu_ok1::par_inactive":  true,
				"stu_ok1::par_othersch":  true,
			},
			StudentClasses: map[string][]repository.BatchClassMeta{
				"stu_ok1": {{ID: "cls_8a", ClassName: "八年级一班", ClassNameEn: "Grade 8A"}},
				"stu_ok2": {
					{ID: "cls_8a", ClassName: "八年级一班", ClassNameEn: "Grade 8A"},
					{ID: "cls_8b", ClassName: "八年级二班", ClassNameEn: "Grade 8B"},
				},
			},
			Users: map[string]repository.BatchUserMeta{
				"stu_ok1":      {ID: "stu_ok1", SchoolID: "sch_01", Role: "student", Status: "active", DisplayName: "小明", DisplayNameEn: "Ming"},
				"stu_ok2":      {ID: "stu_ok2", SchoolID: "sch_01", Role: "student", Status: "active", DisplayName: "小红", DisplayNameEn: "Hong"},
				"stu_untaught": {ID: "stu_untaught", SchoolID: "sch_01", Role: "student", Status: "active", DisplayName: "小刚", DisplayNameEn: "Gang"},
				"par_ok1":      {ID: "par_ok1", SchoolID: "sch_01", Role: "parent", Status: "active", DisplayName: "张妈妈", DisplayNameEn: "Ms. Zhang"},
				"par_ok2":      {ID: "par_ok2", SchoolID: "sch_01", Role: "parent", Status: "active", DisplayName: "王爸爸", DisplayNameEn: "Mr. Wang"},
				"par_inactive": {ID: "par_inactive", SchoolID: "sch_01", Role: "parent", Status: "inactive", DisplayName: "停用家长", DisplayNameEn: "Inactive"},
				"par_othersch": {ID: "par_othersch", SchoolID: "sch_02", Role: "parent", Status: "active", DisplayName: "他校家长", DisplayNameEn: "Other School"},
			},
		},
	}
	svc := &CommunicationService{batchStore: store}

	resp, err := svc.SendTeacherBatchMessages(context.Background(), teacher, BatchTeacherMessageInput{
		IdempotencyKey: "idem-partial",
		Locale:         "en",
		Recipients: []BatchTeacherMessageRecipient{
			{StudentID: "stu_ok1", ParentID: "par_ok1"},                  // seq 0: sent
			{StudentID: "", ParentID: "par_ok1"},                         // seq 1: INVALID_RECIPIENT
			{StudentID: "stu_ok1", ParentID: "par_ok1"},                  // seq 2: DUPLICATE_RECIPIENT
			{StudentID: "stu_ok1", ParentID: "par_unlinked"},             // seq 3: PARENT_NOT_LINKED
			{StudentID: "stu_untaught", ParentID: "par_ok1"},             // seq 4: FORBIDDEN_RECIPIENT
			{StudentID: "stu_ok1", ParentID: "par_inactive"},             // seq 5: RECIPIENT_NOT_FOUND
			{StudentID: "stu_ok1", ParentID: "par_othersch"},             // seq 6: RECIPIENT_NOT_FOUND (cross-school)
			{StudentID: "stu_ok2", ParentID: "par_ok2", ClassID: &cls2},  // seq 7: sent with cls_8b
		},
		SubjectTemplate: "Notice for {{className}}",
		BodyTemplate:    "Hi {{parentName}}, please check {{studentName}}.",
	})
	if err != nil {
		t.Fatalf("SendTeacherBatchMessages(partial) failed: %v", err)
	}
	if store.bulkInsertCalls != 1 || len(store.bulkInsertedItems) != 2 {
		t.Fatalf("expected 1 bulk insert with 2 valid messages, got calls=%d len=%d", store.bulkInsertCalls, len(store.bulkInsertedItems))
	}
	if resp.Status != "partial_failed" || resp.TotalCount != 8 || resp.SentCount != 2 || resp.FailedCount != 6 {
		t.Fatalf("unexpected summary: %+v", resp)
	}

	wantCodes := []string{
		"", "INVALID_RECIPIENT", "DUPLICATE_RECIPIENT", "PARENT_NOT_LINKED",
		"FORBIDDEN_RECIPIENT", "RECIPIENT_NOT_FOUND", "RECIPIENT_NOT_FOUND", "",
	}
	for seq, wantCode := range wantCodes {
		got := resp.Results[seq]
		if store.finalizedItems[seq].Seq != seq {
			t.Fatalf("finalizedItems[%d] seq mismatch: got %d", seq, store.finalizedItems[seq].Seq)
		}
		if wantCode == "" {
			if got.Status != "sent" || got.MessageID == nil {
				t.Fatalf("seq %d: expected sent, got %+v", seq, got)
			}
		} else {
			if got.Status != "failed" || got.ErrorCode != wantCode {
				t.Fatalf("seq %d: expected failed/%s, got %+v", seq, wantCode, got)
			}
		}
	}
	if resp.Results[7].ClassID == nil || *resp.Results[7].ClassID != "cls_8b" {
		t.Fatalf("expected seq 7 to resolve requested class cls_8b, got %+v", resp.Results[7].ClassID)
	}
	if store.bulkInsertedItems[1].Subject != "Notice for Grade 8B" || store.bulkInsertedItems[1].Body != "Hi Mr. Wang, please check Hong." {
		t.Fatalf("unexpected English rendered template: %+v", store.bulkInsertedItems[1])
	}
}

func TestSendTeacherBatchMessages_AllValidationFailedSkipsBulkInsert(t *testing.T) {
	teacher := &auth.AuthUser{ID: "usr_teacher_01", SchoolID: "sch_01", Role: "teacher"}
	store := &fakeTeacherBatchStore{
		recCtx: repository.TeacherBatchRecipientContext{
			LinkedPairs:    map[string]bool{},
			StudentClasses: map[string][]repository.BatchClassMeta{},
			Users:          map[string]repository.BatchUserMeta{},
		},
	}
	svc := &CommunicationService{batchStore: store}

	resp, err := svc.SendTeacherBatchMessages(context.Background(), teacher, BatchTeacherMessageInput{
		IdempotencyKey: "idem-all-invalid",
		Recipients:     []BatchTeacherMessageRecipient{{StudentID: "s1", ParentID: "p1"}},
		BodyTemplate:   "hello",
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if store.bulkInsertCalls != 0 {
		t.Fatalf("expected 0 bulk insert calls when all recipients fail validation, got %d", store.bulkInsertCalls)
	}
	if store.finalizeCalls != 1 || resp.Status != "failed" || resp.SentCount != 0 || resp.FailedCount != 1 {
		t.Fatalf("unexpected failed batch response: %+v (finalizeCalls=%d)", resp, store.finalizeCalls)
	}
}

func TestSendTeacherBatchMessages_BulkInsertErrorMarksDeliveryFailed(t *testing.T) {
	teacher := &auth.AuthUser{ID: "usr_teacher_01", SchoolID: "sch_01", Role: "teacher"}
	recipients, recCtx := build200RecipientsFixture(teacher.SchoolID)
	store := &fakeTeacherBatchStore{
		recCtx:        recCtx,
		bulkInsertErr: apierror.Internal("Failed to send batch messages"),
	}
	svc := &CommunicationService{batchStore: store}

	resp, err := svc.SendTeacherBatchMessages(context.Background(), teacher, BatchTeacherMessageInput{
		IdempotencyKey: "idem-db-fail",
		Recipients:     recipients[:5],
		BodyTemplate:   "hello",
	})
	if err != nil {
		t.Fatalf("expected graceful batch failure instead of top-level error, got %v", err)
	}
	if resp.Status != "failed" || resp.SentCount != 0 || resp.FailedCount != 5 {
		t.Fatalf("unexpected response on bulk insert failure: %+v", resp)
	}
	if store.finalizeCalls != 1 || store.finalizedStatus != "failed" {
		t.Fatalf("expected FinalizeMessageBatch to be called with status=failed, got calls=%d status=%q", store.finalizeCalls, store.finalizedStatus)
	}
	for i, r := range resp.Results {
		if r.Status != "failed" || r.ErrorCode != "DELIVERY_FAILED" {
			t.Fatalf("result[%d]: expected DELIVERY_FAILED, got %+v", i, r)
		}
	}
}

func TestSendTeacherBatchMessages_IdempotentReplayAndInProgressConflict(t *testing.T) {
	teacher := &auth.AuthUser{ID: "usr_teacher_01", SchoolID: "sch_01", Role: "teacher"}

	t.Run("replays completed batch without re-writing messages", func(t *testing.T) {
		msgID := "msg_existing_1"
		completedAt := "2026-12-25T08:00:01.000Z"
		store := &fakeTeacherBatchStore{
			reserveCreated: false,
			reserveRec: repository.MessageBatchRecord{
				ID:             "mbat_existing",
				IdempotencyKey: "idem-replay",
				Status:         "completed",
				TotalCount:     1,
				SentCount:      1,
				FailedCount:    0,
				CreatedAt:      "2026-12-25T08:00:00.000Z",
				CompletedAt:    &completedAt,
			},
			existingItems: []repository.MessageBatchItemRecord{
				{Seq: 0, StudentUserID: "stu_1", ParentUserID: "par_1", Status: "sent", MessageID: &msgID},
			},
		}
		svc := &CommunicationService{batchStore: store}

		resp, err := svc.SendTeacherBatchMessages(context.Background(), teacher, BatchTeacherMessageInput{
			IdempotencyKey: "idem-replay",
			Recipients:     []BatchTeacherMessageRecipient{{StudentID: "stu_1", ParentID: "par_1"}},
			BodyTemplate:   "hello",
		})
		if err != nil {
			t.Fatalf("idempotent replay failed: %v", err)
		}
		if !resp.IdempotentReplay || resp.BatchID != "mbat_existing" || len(resp.Results) != 1 || *resp.Results[0].MessageID != msgID {
			t.Fatalf("unexpected replay response: %+v", resp)
		}
		if store.listItemsCalls != 1 || store.loadCtxCalls != 0 || store.bulkInsertCalls != 0 || store.finalizeCalls != 0 {
			t.Fatalf("replay should not reload context or write messages: list=%d load=%d bulk=%d finalize=%d",
				store.listItemsCalls, store.loadCtxCalls, store.bulkInsertCalls, store.finalizeCalls)
		}
	})

	t.Run("returns 409 when batch is still processing", func(t *testing.T) {
		store := &fakeTeacherBatchStore{
			reserveCreated: false,
			reserveRec: repository.MessageBatchRecord{
				ID:             "mbat_busy",
				IdempotencyKey: "idem-busy",
				Status:         "processing",
			},
		}
		svc := &CommunicationService{batchStore: store}
		_, err := svc.SendTeacherBatchMessages(context.Background(), teacher, BatchTeacherMessageInput{
			IdempotencyKey: "idem-busy",
			Recipients:     []BatchTeacherMessageRecipient{{StudentID: "stu_1", ParentID: "par_1"}},
			BodyTemplate:   "hello",
		})
		ae, ok := asAppError(err)
		if !ok || ae.Status != 409 || ae.Code != "BATCH_IN_PROGRESS" {
			t.Fatalf("expected 409 BATCH_IN_PROGRESS, got %v", err)
		}
	})
}

func TestSendTeacherBatchMessages_AdminSameSchoolWithoutEnrollment(t *testing.T) {
	admin := &auth.AuthUser{ID: "usr_admin_01", SchoolID: "sch_01", Role: "admin", DisplayName: "校长"}
	store := &fakeTeacherBatchStore{
		recCtx: repository.TeacherBatchRecipientContext{
			LinkedPairs:    map[string]bool{"stu_unassigned::par_1": true},
			StudentClasses: map[string][]repository.BatchClassMeta{},
			Users: map[string]repository.BatchUserMeta{
				"stu_unassigned": {ID: "stu_unassigned", SchoolID: "sch_01", Role: "student", Status: "active", DisplayName: "新生"},
				"par_1":          {ID: "par_1", SchoolID: "sch_01", Role: "parent", Status: "active", DisplayName: "新生家长"},
			},
		},
	}
	svc := &CommunicationService{batchStore: store}
	resp, err := svc.SendTeacherBatchMessages(context.Background(), admin, BatchTeacherMessageInput{
		IdempotencyKey: "idem-admin-ok",
		Recipients:     []BatchTeacherMessageRecipient{{StudentID: "stu_unassigned", ParentID: "par_1"}},
		BodyTemplate:   "{{parentName}}您好，欢迎{{studentName}}。",
	})
	if err != nil {
		t.Fatalf("admin batch message failed: %v", err)
	}
	if resp.Status != "completed" || resp.SentCount != 1 || resp.Results[0].ClassID != nil {
		t.Fatalf("unexpected admin response: %+v", resp)
	}
}

func BenchmarkSendTeacherBatchMessages_200Recipients(b *testing.B) {
	teacher := &auth.AuthUser{
		ID:            "usr_teacher_01",
		SchoolID:      "sch_01",
		Role:          "teacher",
		DisplayName:   "李老师",
		DisplayNameEn: "Mr. Li",
	}
	recipients, recCtx := build200RecipientsFixture(teacher.SchoolID)
	store := &fakeTeacherBatchStore{recCtx: recCtx}
	svc := &CommunicationService{batchStore: store}
	ctx := context.Background()

	b.ResetTimer()
	for i := range b.N {
		_, err := svc.SendTeacherBatchMessages(ctx, teacher, BatchTeacherMessageInput{
			IdempotencyKey:  fmt.Sprintf("bench-idem-%d", i),
			Recipients:      recipients,
			SubjectTemplate: "{{className}}学习反馈",
			BodyTemplate:    "{{parentName}}您好，请查收{{studentName}}本周学习反馈。",
			Locale:          "zh-CN",
		})
		if err != nil {
			b.Fatalf("SendTeacherBatchMessages benchmark error: %v", err)
		}
	}
}

type batchQueryCounterTracer struct {
	count atomic.Int64
}

func (t *batchQueryCounterTracer) TraceQueryStart(ctx context.Context, _ *pgx.Conn, _ pgx.TraceQueryStartData) context.Context {
	t.count.Add(1)
	return ctx
}

func (t *batchQueryCounterTracer) TraceQueryEnd(_ context.Context, _ *pgx.Conn, _ pgx.TraceQueryEndData) {}

func (t *batchQueryCounterTracer) Reset() {
	t.count.Store(0)
}

func (t *batchQueryCounterTracer) Count() int64 {
	return t.count.Load()
}

func TestSendTeacherBatchMessages_PostgresRoundTripsAndIdempotency(t *testing.T) {
	testDSN := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if testDSN == "" {
		t.Skip("TEST_DATABASE_URL is not set; skipping PostgreSQL 16 batch round-trip test")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	adminPool, err := db.OpenPostgres(ctx, db.PoolConfig{URL: testDSN, MaxConns: 2, MinConns: 1})
	if err != nil {
		t.Fatalf("OpenPostgres(admin) failed: %v", err)
	}
	t.Cleanup(func() { adminPool.Close() })

	schemaName := fmt.Sprintf("test_svc_batch_%d", time.Now().UTC().UnixNano())
	if _, err := adminPool.Exec(ctx, fmt.Sprintf(`CREATE SCHEMA "%s"`, schemaName)); err != nil {
		t.Fatalf("create isolated schema %s: %v", schemaName, err)
	}
	t.Cleanup(func() {
		cleanupCtx, cleanupCancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cleanupCancel()
		_, _ = adminPool.Exec(cleanupCtx, fmt.Sprintf(`DROP SCHEMA IF EXISTS "%s" CASCADE`, schemaName))
	})

	tracer := &batchQueryCounterTracer{}
	poolCfg, err := pgxpool.ParseConfig(testDSN)
	if err != nil {
		t.Fatalf("ParseConfig failed: %v", err)
	}
	poolCfg.MaxConns = 6
	poolCfg.MinConns = 1
	poolCfg.ConnConfig.Tracer = tracer
	if poolCfg.ConnConfig.RuntimeParams == nil {
		poolCfg.ConnConfig.RuntimeParams = make(map[string]string)
	}
	poolCfg.ConnConfig.RuntimeParams["search_path"] = fmt.Sprintf(`"%s", public`, schemaName)

	pool, err := pgxpool.NewWithConfig(ctx, poolCfg)
	if err != nil {
		t.Fatalf("pgxpool.NewWithConfig failed: %v", err)
	}
	t.Cleanup(func() { pool.Close() })

	if _, err := db.RunMigrations(ctx, pool, filepath.Join("..", "..", "migrations")); err != nil {
		t.Fatalf("RunMigrations failed: %v", err)
	}

	// Seed 200 students, 200 parents, enrollments in cls_mid_8a, and parent_student_links
	const n = MaxBatchMessageRecipients
	stuIDs := make([]string, n)
	stuEmails := make([]string, n)
	stuNames := make([]string, n)
	parIDs := make([]string, n)
	parEmails := make([]string, n)
	parNames := make([]string, n)
	enrIDs := make([]string, n)
	pslIDs := make([]string, n)
	recipients := make([]BatchTeacherMessageRecipient, n)
	for i := range n {
		stuIDs[i] = fmt.Sprintf("usr_bm_stu_%03d", i)
		stuEmails[i] = fmt.Sprintf("bm_stu_%03d@test.edu", i)
		stuNames[i] = fmt.Sprintf("批量学生%d", i)
		parIDs[i] = fmt.Sprintf("usr_bm_par_%03d", i)
		parEmails[i] = fmt.Sprintf("bm_par_%03d@test.edu", i)
		parNames[i] = fmt.Sprintf("批量家长%d", i)
		enrIDs[i] = fmt.Sprintf("enr_bm_%03d", i)
		pslIDs[i] = fmt.Sprintf("psl_bm_%03d", i)
		recipients[i] = BatchTeacherMessageRecipient{StudentID: stuIDs[i], ParentID: parIDs[i]}
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO users (id, school_id, email, display_name, display_name_en, role, status)
		SELECT id, 'sch_triedu_01', email, name, name, 'student', 'active'
		FROM UNNEST($1::text[], $2::text[], $3::text[]) AS t(id, email, name)
	`, stuIDs, stuEmails, stuNames); err != nil {
		t.Fatalf("seed students: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO users (id, school_id, email, display_name, display_name_en, role, status)
		SELECT id, 'sch_triedu_01', email, name, name, 'parent', 'active'
		FROM UNNEST($1::text[], $2::text[], $3::text[]) AS t(id, email, name)
	`, parIDs, parEmails, parNames); err != nil {
		t.Fatalf("seed parents: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO class_enrollments (id, class_id, student_user_id, enrolled_via_code)
		SELECT id, 'cls_mid_8a', sid, 'TEST'
		FROM UNNEST($1::text[], $2::text[]) AS t(id, sid)
	`, enrIDs, stuIDs); err != nil {
		t.Fatalf("seed enrollments: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO parent_student_links (id, parent_user_id, student_user_id, relationship, is_primary)
		SELECT id, pid, sid, 'mother', 1
		FROM UNNEST($1::text[], $2::text[], $3::text[]) AS t(id, pid, sid)
	`, pslIDs, parIDs, stuIDs); err != nil {
		t.Fatalf("seed parent_student_links: %v", err)
	}

	commRepo := repository.NewCommunicationRepository(pool)
	svc := NewCommunicationService(commRepo, repository.NewClassRepository(pool), repository.NewAuthRepository(pool))
	teacher := &auth.AuthUser{
		ID:            "usr_teacher_01",
		SchoolID:      "sch_triedu_01",
		Role:          "teacher",
		DisplayName:   "李老师",
		DisplayNameEn: "Mr. Li",
	}

	input := BatchTeacherMessageInput{
		IdempotencyKey:  "pg-batch-200-test",
		Recipients:      recipients,
		SubjectTemplate: "{{className}}期末通知",
		BodyTemplate:    "{{parentName}}您好，请提醒{{studentName}}按时复习。",
		Locale:          "zh-CN",
	}

	tracer.Reset()
	resp, err := svc.SendTeacherBatchMessages(ctx, teacher, input)
	if err != nil {
		t.Fatalf("SendTeacherBatchMessages(200) failed: %v", err)
	}
	roundTrips := tracer.Count()

	// Constant O(1) SQL statements:
	// 1 Reserve + 3 LoadContext + 1 BulkInsertMessages + 2 DispatchNotifications + 4 Finalize(BEGIN/UNNEST/UPDATE/COMMIT) = 11
	if roundTrips > 12 {
		t.Fatalf("expected <= 12 SQL round trips for 200-recipient batch (down from ~605), got %d", roundTrips)
	}
	if resp.Status != "completed" || resp.SentCount != n || resp.FailedCount != 0 || resp.IdempotentReplay {
		t.Fatalf("unexpected 200-recipient batch response: %+v", resp)
	}

	var msgCount, itemCount int
	if err := pool.QueryRow(ctx, `SELECT COUNT(*) FROM home_school_messages WHERE sender_user_id = $1 AND recipient_user_id = ANY($2)`, teacher.ID, parIDs).Scan(&msgCount); err != nil {
		t.Fatalf("count messages: %v", err)
	}
	if err := pool.QueryRow(ctx, `SELECT COUNT(*) FROM teacher_message_batch_items WHERE batch_id = $1`, resp.BatchID).Scan(&itemCount); err != nil {
		t.Fatalf("count batch items: %v", err)
	}
	if msgCount != n || itemCount != n {
		t.Fatalf("expected %d messages and %d batch items, got messages=%d items=%d", n, n, msgCount, itemCount)
	}

	// Verify idempotent replay does not insert duplicates and stays O(1)
	tracer.Reset()
	replay, err := svc.SendTeacherBatchMessages(ctx, teacher, input)
	if err != nil {
		t.Fatalf("idempotent replay failed: %v", err)
	}
	if !replay.IdempotentReplay || replay.BatchID != resp.BatchID || len(replay.Results) != n {
		t.Fatalf("unexpected replay response: %+v", replay)
	}
	if replayTrips := tracer.Count(); replayTrips > 4 {
		t.Fatalf("expected <= 4 SQL statements for idempotent replay, got %d", replayTrips)
	}
	if err := pool.QueryRow(ctx, `SELECT COUNT(*) FROM home_school_messages WHERE sender_user_id = $1 AND recipient_user_id = ANY($2)`, teacher.ID, parIDs).Scan(&msgCount); err != nil {
		t.Fatalf("re-count messages after replay: %v", err)
	}
	if msgCount != n {
		t.Fatalf("idempotent replay inserted duplicate messages: got %d, want %d", msgCount, n)
	}
}

