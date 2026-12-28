package service

import (
	"bytes"
	"context"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/mail"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
)

type panicStaffMailer struct{}

func (p *panicStaffMailer) Provider() string { return "panic-stub" }

func (p *panicStaffMailer) IsConfigured() bool { return true }

func (p *panicStaffMailer) Send(_ context.Context, _ mail.Message) error {
	panic("smtp transport panic with sk-mail-secret-1234567890")
}

type staffSpyRecorder struct {
	mu      sync.Mutex
	records []observability.ServerErrorRecord
	notify  chan struct{}
}

func (s *staffSpyRecorder) RecordBackendError(_ context.Context, rec observability.ServerErrorRecord) {
	s.mu.Lock()
	s.records = append(s.records, rec)
	s.mu.Unlock()
	if s.notify != nil {
		select {
		case s.notify <- struct{}{}:
		default:
		}
	}
}

func (s *staffSpyRecorder) snapshot() []observability.ServerErrorRecord {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]observability.ServerErrorRecord, len(s.records))
	copy(out, s.records)
	return out
}

type syncStaffLogBuf struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *syncStaffLogBuf) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *syncStaffLogBuf) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

func TestStaffServiceBatchMailWorkerRecoversPanicAndRecordsError(t *testing.T) {
	logBuf := &syncStaffLogBuf{}
	observability.InitLogger("production", "info", logBuf)

	spy := &staffSpyRecorder{notify: make(chan struct{}, 2)}
	svc := NewStaffService(newFakeStaffStore(), newFakeStaffStore(), &panicStaffMailer{}, "", "https://campus.example.edu")
	svc.SetBatchMailPoolConfig(1, 8, 2*time.Second)
	svc.SetErrorRecorder(spy)

	reqCtx := observability.WithRequestID(context.Background(), "req-staff-mail-panic-1")
	enqueued := svc.enqueueBatchActivationMails(reqCtx, "sch_mail_1", 1, func(_ int) (string, mail.Message) {
		return "teacher.secret@school.edu.cn", mail.Message{
			To:       "teacher.secret@school.edu.cn",
			Subject:  "Activate account",
			TextBody: "Welcome",
		}
	})
	if len(enqueued) != 1 || !enqueued[0] {
		t.Fatalf("expected mail task enqueued, got %v", enqueued)
	}

	select {
	case <-spy.notify:
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for GoroutinePanic record from batch mail worker")
	}

	shutCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := svc.Shutdown(shutCtx); err != nil {
		t.Fatalf("StaffService.Shutdown failed: %v", err)
	}

	recs := spy.snapshot()
	if len(recs) != 1 {
		t.Fatalf("expected 1 GoroutinePanic record, got %d: %+v", len(recs), recs)
	}
	rec := recs[0]
	if rec.ErrorType != "GoroutinePanic" {
		t.Fatalf("expected ErrorType=GoroutinePanic, got %q", rec.ErrorType)
	}
	if rec.RequestID != "req-staff-mail-panic-1" {
		t.Fatalf("expected RequestID=req-staff-mail-panic-1, got %q", rec.RequestID)
	}
	if rec.Route != "goroutine/staff_batch_mail_task" {
		t.Fatalf("expected Route=goroutine/staff_batch_mail_task, got %q", rec.Route)
	}
	if strings.Contains(rec.Message, "sk-mail-secret-1234567890") || strings.Contains(logBuf.String(), "sk-mail-secret-1234567890") {
		t.Fatalf("expected secret redacted from panic record and logs")
	}
	if strings.Contains(logBuf.String(), "teacher.secret@school.edu.cn") {
		t.Fatalf("expected recipient email masked in logs, got: %s", logBuf.String())
	}
}
