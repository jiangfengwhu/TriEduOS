package service

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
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
