package service

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

type fakePublicShareStore struct {
	mu       sync.Mutex
	links    map[string]repository.PublicShareLink
	byToken  map[string]string
	meta     map[string]*repository.PublicShareResourceMeta
	receipts map[string]repository.PublicAnnouncementReceiptItem
	ann      *repository.PublicShareAnnouncementPayload
	asg      *repository.PublicShareAssignmentPayload
	report   *repository.PublicShareWeeklyReportPayload
}

func newFakePublicShareStore() *fakePublicShareStore {
	return &fakePublicShareStore{
		links:    make(map[string]repository.PublicShareLink),
		byToken:  make(map[string]string),
		meta:     make(map[string]*repository.PublicShareResourceMeta),
		receipts: make(map[string]repository.PublicAnnouncementReceiptItem),
	}
}

func (f *fakePublicShareStore) CreateShareLink(_ context.Context, link repository.PublicShareLink) (*repository.PublicShareLink, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	link.CreatedAt = time.Now().UTC()
	link.HasPasscode = link.PasscodeHash != nil && *link.PasscodeHash != ""
	f.links[link.ID] = link
	f.byToken[link.Token] = link.ID
	cp := link
	return &cp, nil
}

func (f *fakePublicShareStore) FindByToken(_ context.Context, token string) (*repository.PublicShareLink, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	id, ok := f.byToken[token]
	if !ok {
		return nil, nil
	}
	cp := f.links[id]
	return &cp, nil
}

func (f *fakePublicShareStore) FindByID(_ context.Context, id string) (*repository.PublicShareLink, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	l, ok := f.links[id]
	if !ok {
		return nil, nil
	}
	cp := l
	return &cp, nil
}

func (f *fakePublicShareStore) ListShareLinks(_ context.Context, schoolID, resourceType, resourceID, creatorID string, includeRevoked bool) ([]repository.PublicShareLink, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := make([]repository.PublicShareLink, 0)
	for _, l := range f.links {
		if l.SchoolID != schoolID {
			continue
		}
		if resourceType != "" && l.ResourceType != resourceType {
			continue
		}
		if resourceID != "" && l.ResourceID != resourceID {
			continue
		}
		if creatorID != "" && l.CreatedBy != creatorID {
			continue
		}
		if !includeRevoked && l.RevokedAt != nil {
			continue
		}
		out = append(out, l)
	}
	return out, nil
}

func (f *fakePublicShareStore) RevokeShareLink(_ context.Context, id string, now time.Time) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	l, ok := f.links[id]
	if ok {
		t := now.UTC()
		l.RevokedAt = &t
		f.links[id] = l
	}
	return nil
}

func (f *fakePublicShareStore) LoadResourceMeta(_ context.Context, resourceType, resourceID string) (*repository.PublicShareResourceMeta, error) {
	return f.meta[resourceType+":"+resourceID], nil
}

func (f *fakePublicShareStore) LoadSchoolAndClassNames(_ context.Context, _ string, _ *string) (string, string, error) {
	return "三元实验中学", "八年级(1)班", nil
}

func (f *fakePublicShareStore) LoadPublicAnnouncement(_ context.Context, _ string) (*repository.PublicShareAnnouncementPayload, int, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.ann, len(f.receipts), nil
}

func (f *fakePublicShareStore) LoadPublicAssignment(_ context.Context, _ string) (*repository.PublicShareAssignmentPayload, error) {
	return f.asg, nil
}

func (f *fakePublicShareStore) LoadPublicWeeklyReport(_ context.Context, _ string) (*repository.PublicShareWeeklyReportPayload, error) {
	return f.report, nil
}

func (f *fakePublicShareStore) UpsertPublicAnnouncementReceipt(
	_ context.Context,
	id, shareLinkID, announcementID, _, studentName, signerNote, _ string,
	now time.Time,
) (string, bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	key := announcementID + ":" + strings.ToLower(strings.TrimSpace(studentName))
	if existing, ok := f.receipts[key]; ok {
		return existing.ConfirmedAt, true, nil
	}
	ts := repository.FormatISO(now)
	f.receipts[key] = repository.PublicAnnouncementReceiptItem{
		ID:          id,
		ShareLinkID: shareLinkID,
		StudentName: studentName,
		SignerNote:  signerNote,
		Source:      "wechat_share",
		ConfirmedAt: ts,
	}
	return ts, false, nil
}

type fakeClassChecker struct{ owns bool }

func (f fakeClassChecker) IsTeacherOfClass(_ context.Context, _ *auth.AuthUser, _ string) (bool, error) {
	return f.owns, nil
}

type fakeParentChecker struct{ linked bool }

func (f fakeParentChecker) IsParentLinkedToStudent(_ context.Context, _, _ string) (bool, error) {
	return f.linked, nil
}

func TestPublicShareService_LifecyclePasscodeReceiptAndPrivacy(t *testing.T) {
	store := newFakePublicShareStore()
	clsID := "cls_8a"
	store.meta["announcement:ann_1"] = &repository.PublicShareResourceMeta{
		ResourceType: "announcement",
		ResourceID:   "ann_1",
		SchoolID:     "sch_1",
		ClassID:      &clsID,
		Title:        "春游安全须知",
	}
	store.ann = &repository.PublicShareAnnouncementPayload{
		Title:       "春游安全须知",
		Body:        "请于周五早上 8:00 在校门口集合。",
		Priority:    "important",
		AuthorName:  "张老师",
		PublishedAt: "2026-12-28T08:00:00Z",
	}

	svc := NewPublicShareService(store, fakeClassChecker{owns: true}, fakeParentChecker{linked: true})
	now := time.Date(2026, 12, 28, 10, 0, 0, 0, time.UTC)
	svc.now = func() time.Time { return now }

	teacher := &auth.AuthUser{ID: "usr_t1", SchoolID: "sch_1", Role: "teacher"}

	// Expiry bounds enforcement
	if _, err := svc.CreateShareLink(context.Background(), teacher, CreateShareLinkInput{
		ResourceType:  "announcement",
		ResourceID:    "ann_1",
		ExpiresInDays: 31,
	}); err == nil {
		t.Fatalf("expected error for expiresInDays > 30")
	}

	// Create passcode-protected link with default 7-day expiry
	dto, err := svc.CreateShareLink(context.Background(), teacher, CreateShareLinkInput{
		ResourceType: "announcement",
		ResourceID:   "ann_1",
		Passcode:     "8848",
	})
	if err != nil {
		t.Fatalf("CreateShareLink failed: %v", err)
	}
	if len(dto.Token) < 32 {
		t.Fatalf("expected high-entropy token >= 32 chars, got %d", len(dto.Token))
	}
	if !dto.HasPasscode {
		t.Fatalf("expected HasPasscode=true")
	}

	// Without passcode -> 403 SHARE_PASSCODE_REQUIRED
	if _, err := svc.GetPublicShare(context.Background(), dto.Token, ""); err == nil {
		t.Fatalf("expected passcode required error")
	} else {
		var appErr *apierror.AppError
		if !errors.As(err, &appErr) || appErr.Code != "SHARE_PASSCODE_REQUIRED" {
			t.Fatalf("expected SHARE_PASSCODE_REQUIRED, got %v", err)
		}
	}

	// With wrong passcode -> 403 SHARE_PASSCODE_INVALID
	if _, err := svc.GetPublicShare(context.Background(), dto.Token, "0000"); err == nil {
		t.Fatalf("expected invalid passcode error")
	} else {
		var appErr *apierror.AppError
		if !errors.As(err, &appErr) || appErr.Code != "SHARE_PASSCODE_INVALID" {
			t.Fatalf("expected SHARE_PASSCODE_INVALID, got %v", err)
		}
	}

	// With valid passcode -> minimized payload without sensitive fields
	view, err := svc.GetPublicShare(context.Background(), dto.Token, "8848")
	if err != nil {
		t.Fatalf("GetPublicShare with valid passcode failed: %v", err)
	}
	rawJSON, _ := json.Marshal(view)
	lowerJSON := strings.ToLower(string(rawJSON))
	for _, forbidden := range []string{"email", "phone", "address", "password", "sch_1", "usr_t1"} {
		if strings.Contains(lowerJSON, forbidden) {
			t.Fatalf("public share JSON leaked sensitive field %q: %s", forbidden, lowerJSON)
		}
	}

	// Submit anonymous announcement receipt + idempotent retry
	rc1, err := svc.SubmitPublicAnnouncementReceipt(context.Background(), dto.Token, SubmitPublicReceiptInput{
		StudentName: "林晓明",
		SignerNote:  "已知晓，准时参加",
		Passcode:    "8848",
	}, "203.0.113.10")
	if err != nil || !rc1.Confirmed || rc1.AlreadyConfirmed {
		t.Fatalf("first receipt failed: res=%+v err=%v", rc1, err)
	}
	rc2, err := svc.SubmitPublicAnnouncementReceipt(context.Background(), dto.Token, SubmitPublicReceiptInput{
		StudentName: " 林晓明 ",
		Passcode:    "8848",
	}, "203.0.113.10")
	if err != nil || !rc2.Confirmed || !rc2.AlreadyConfirmed {
		t.Fatalf("second receipt should be idempotent: res=%+v err=%v", rc2, err)
	}

	// Revoke link -> 410 SHARE_LINK_REVOKED
	if err := svc.RevokeShareLink(context.Background(), teacher, dto.ID); err != nil {
		t.Fatalf("RevokeShareLink failed: %v", err)
	}
	if _, err := svc.GetPublicShare(context.Background(), dto.Token, "8848"); err == nil {
		t.Fatalf("expected revoked error")
	} else {
		var appErr *apierror.AppError
		if !errors.As(err, &appErr) || appErr.Code != "SHARE_LINK_REVOKED" {
			t.Fatalf("expected SHARE_LINK_REVOKED, got %v", err)
		}
	}
}

func TestBridgeCSVExports_UTF8BOMAndFormulaInjectionProtection(t *testing.T) {
	bom := []byte{0xEF, 0xBB, 0xBF}

	attCSV, err := BuildAttendanceCSV([]repository.AttendanceItem{
		{
			RecordDate:  "2026-12-28",
			StudentName: "=CMD|' /C calc'!A0",
			PeriodLabel: "第1节",
			Status:      "late",
			NoteZh:      "+10分钟迟到",
		},
	})
	if err != nil {
		t.Fatalf("BuildAttendanceCSV failed: %v", err)
	}
	if !bytes.HasPrefix(attCSV, bom) {
		t.Fatalf("expected UTF-8 BOM in attendance CSV")
	}
	attStr := string(attCSV)
	if !strings.Contains(attStr, "'=CMD") || !strings.Contains(attStr, "'+10分钟迟到") || !strings.Contains(attStr, "迟到") {
		t.Fatalf("attendance CSV missing formula sanitization or zh status: %s", attStr)
	}

	ttCSV, err := BuildTimetableCSV([]repository.TimetableSlot{
		{
			DayOfWeek:   "monday",
			PeriodLabel: "第1节",
			StartTime:   "08:00",
			EndTime:     "08:45",
			Subject:     "@数学",
			TeacherName: "-张老师",
			Room:        "教学楼301",
		},
	})
	if err != nil {
		t.Fatalf("BuildTimetableCSV failed: %v", err)
	}
	if !bytes.HasPrefix(ttCSV, bom) {
		t.Fatalf("expected UTF-8 BOM in timetable CSV")
	}
	ttStr := string(ttCSV)
	if !strings.Contains(ttStr, "星期一") || !strings.Contains(ttStr, "'@数学") || !strings.Contains(ttStr, "'-张老师") {
		t.Fatalf("timetable CSV missing sanitization or weekday label: %s", ttStr)
	}

	ackAt := "2026-12-28T09:00:00Z"
	recCSV, err := BuildAnnouncementReceiptsCSV(repository.AnnouncementReceiptsResponse{
		Acknowledged: []repository.AnnouncementReceiptItem{
			{ParentName: "王家长", StudentNames: []string{"王小明"}, Acknowledged: true, AcknowledgedAt: &ackAt, Source: "in_app"},
		},
		PublicReceipts: []repository.PublicAnnouncementReceiptItem{
			{StudentName: "=李小红", SignerNote: "+收到", Source: "wechat_share", ConfirmedAt: "2026-12-28T09:15:00Z"},
		},
		Unacknowledged: []repository.AnnouncementReceiptItem{
			{ParentName: "赵家长", StudentNames: []string{"赵小刚"}, Acknowledged: false},
		},
	})
	if err != nil {
		t.Fatalf("BuildAnnouncementReceiptsCSV failed: %v", err)
	}
	if !bytes.HasPrefix(recCSV, bom) {
		t.Fatalf("expected UTF-8 BOM in receipts CSV")
	}
	recStr := string(recCSV)
	for _, want := range []string{"站内已读", "微信链接回执", "待回执", "'=李小红", "'+收到"} {
		if !strings.Contains(recStr, want) {
			t.Fatalf("receipts CSV missing %q: %s", want, recStr)
		}
	}
}

type fakeWeeklyReportStore struct {
	mu          sync.Mutex
	candidates  []WeeklyReportCandidate
	generated   map[string]bool
	notifiedCnt int
}

func (f *fakeWeeklyReportStore) ListMissingWeeklyReportCandidates(_ context.Context, weekStart, weekEnd string, _ int) ([]WeeklyReportCandidate, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := make([]WeeklyReportCandidate, 0)
	for _, c := range f.candidates {
		key := c.ParentUserID + ":" + c.StudentUserID + ":" + weekStart + ":" + weekEnd
		if !f.generated[key] {
			out = append(out, c)
		}
	}
	return out, nil
}

func (f *fakeWeeklyReportStore) DispatchWeeklyReportReadyNotification(_ context.Context, _ WeeklyReportCandidate, _ repository.ParentWeeklyReportItem) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.notifiedCnt++
}

type fakeWeeklyReportGen struct {
	store           *fakeWeeklyReportStore
	failNonMock     bool
	sawForceMockCnt int
}

func (g *fakeWeeklyReportGen) GenerateParentWeeklyReport(
	ctx context.Context,
	parent *auth.AuthUser,
	studentID string,
	in GenerateWeeklyReportInput,
) (repository.ParentWeeklyReportItem, error) {
	isMock := ai.IsForceMock(ctx)
	if isMock {
		g.store.mu.Lock()
		g.sawForceMockCnt++
		g.store.mu.Unlock()
	} else if g.failNonMock {
		return repository.ParentWeeklyReportItem{}, errors.New("upstream ai timeout")
	}
	g.store.mu.Lock()
	key := parent.ID + ":" + studentID + ":" + in.WeekStart + ":" + in.WeekEnd
	g.store.generated[key] = true
	g.store.mu.Unlock()
	return repository.ParentWeeklyReportItem{
		ID:           "pwr_1",
		WeekStart:    in.WeekStart,
		WeekEnd:      in.WeekEnd,
		UsedFallback: isMock,
	}, nil
}

func TestWeeklyReportScheduler_IdempotentQuotaFallbackAndShutdown(t *testing.T) {
	store := &fakeWeeklyReportStore{
		candidates: []WeeklyReportCandidate{
			{SchoolID: "sch_1", ParentUserID: "usr_p1", ParentName: "林妈妈", StudentUserID: "usr_s1", PreferredLocale: "zh-CN"},
			{SchoolID: "sch_1", ParentUserID: "usr_p2", ParentName: "王爸爸", StudentUserID: "usr_s2", PreferredLocale: "zh-CN"},
		},
		generated: make(map[string]bool),
	}
	gen := &fakeWeeklyReportGen{store: store, failNonMock: true}

	sched := &WeeklyReportSchedulerService{
		store:      store,
		generator:  gen,
		batchLimit: 10,
		now:        func() time.Time { return time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC) },
	}
	// First student hits quota -> immediate forceMock; second student external AI fails -> auto fallback to forceMock.
	sched.SetQuotaChecker(func(_ context.Context, user *auth.AuthUser, _ string) error {
		if user.ID == "usr_p1" {
			return errors.New("quota exceeded")
		}
		return nil
	})

	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	res1, err := sched.RunOnce(context.Background(), now)
	if err != nil {
		t.Fatalf("first RunOnce failed: %v", err)
	}
	if res1.Generated != 2 || res1.FallbackUsed != 2 || store.notifiedCnt != 2 {
		t.Fatalf("unexpected first run summary: %+v notified=%d", res1, store.notifiedCnt)
	}

	// Second run in same week must be idempotent (0 generated).
	res2, err := sched.RunOnce(context.Background(), now)
	if err != nil {
		t.Fatalf("second RunOnce failed: %v", err)
	}
	if res2.Scanned != 0 || res2.Generated != 0 {
		t.Fatalf("expected idempotent second run, got %+v", res2)
	}

	// Graceful shutdown test
	ctx, cancel := context.WithCancel(context.Background())
	sched.StartLoop(ctx, 10*time.Millisecond)
	cancel()
	sdCtx, sdCancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer sdCancel()
	if err := sched.Shutdown(sdCtx); err != nil {
		t.Fatalf("Shutdown failed: %v", err)
	}
}
