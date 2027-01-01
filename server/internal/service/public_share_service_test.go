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

type fakeClassChecker struct {
	owns           bool
	ownsMap        map[string]bool
	teachesStudent bool
	teachesMap     map[string]bool
}

func (f fakeClassChecker) IsTeacherOfClass(_ context.Context, user *auth.AuthUser, classID string) (bool, error) {
	if f.ownsMap != nil && user != nil {
		return f.ownsMap[user.ID+":"+classID], nil
	}
	return f.owns, nil
}

func (f fakeClassChecker) IsTeacherOfStudent(_ context.Context, user *auth.AuthUser, studentID string) (bool, error) {
	if f.teachesMap != nil && user != nil {
		return f.teachesMap[user.ID+":"+studentID], nil
	}
	return f.teachesStudent, nil
}

type fakeParentChecker struct {
	linked    bool
	linkedMap map[string]bool
}

func (f fakeParentChecker) IsParentLinkedToStudent(_ context.Context, parentUserID, studentUserID string) (bool, error) {
	if f.linkedMap != nil {
		return f.linkedMap[parentUserID+":"+studentUserID], nil
	}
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
			{
				SchoolID:        "sch_1",
				ParentUserID:    "usr_p1",
				ParentName:      "林妈妈",
				StudentUserID:   "usr_s1",
				PreferredLocale: "zh-CN",
				CronExpr:        "0 19 * * 5",
				Timezone:        "Asia/Shanghai",
			},
			{
				SchoolID:        "sch_1",
				ParentUserID:    "usr_p2",
				ParentName:      "王爸爸",
				StudentUserID:   "usr_s2",
				PreferredLocale: "zh-CN",
				CronExpr:        "0 19 * * 5",
				Timezone:        "Asia/Shanghai",
			},
		},
		generated: make(map[string]bool),
	}
	gen := &fakeWeeklyReportGen{store: store, failNonMock: true}

	fridayDue := time.Date(2027, 1, 1, 12, 0, 0, 0, time.UTC) // 2027-01-01 20:00 Asia/Shanghai
	sched := &WeeklyReportSchedulerService{
		store:      store,
		generator:  gen,
		batchLimit: 10,
		now:        func() time.Time { return fridayDue },
	}
	// First student hits quota -> immediate forceMock; second student external AI fails -> auto fallback to forceMock.
	sched.SetQuotaChecker(func(_ context.Context, user *auth.AuthUser, _ string) error {
		if user.ID == "usr_p1" {
			return errors.New("quota exceeded")
		}
		return nil
	})

	// Monday early morning run must skip Friday-scheduled candidates without generating or notifying.
	mondayEarly := time.Date(2026, 12, 27, 16, 5, 0, 0, time.UTC) // 2026-12-28 00:05 Asia/Shanghai
	resMon, err := sched.RunOnce(context.Background(), mondayEarly)
	if err != nil {
		t.Fatalf("Monday RunOnce failed: %v", err)
	}
	if resMon.Scanned != 0 || resMon.Generated != 0 || store.notifiedCnt != 0 {
		t.Fatalf("expected Monday early morning to skip Friday candidates, got %+v notified=%d", resMon, store.notifiedCnt)
	}

	res1, err := sched.RunOnce(context.Background(), fridayDue)
	if err != nil {
		t.Fatalf("first RunOnce failed: %v", err)
	}
	if res1.Generated != 2 || res1.FallbackUsed != 2 || store.notifiedCnt != 2 {
		t.Fatalf("unexpected first run summary: %+v notified=%d", res1, store.notifiedCnt)
	}

	// Second run in same week must be idempotent (0 generated).
	res2, err := sched.RunOnce(context.Background(), fridayDue)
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

func TestPublicShareService_WeeklyReportCrossClassAuth(t *testing.T) {
	store := newFakePublicShareStore()
	store.meta["weekly_report:pwr_stu1"] = &repository.PublicShareResourceMeta{
		ResourceType:  repository.ShareResourceWeeklyReport,
		ResourceID:    "pwr_stu1",
		SchoolID:      "sch_1",
		StudentUserID: "usr_stu1",
		ParentUserID:  "usr_parent1",
		Title:         "第1周学情周报",
	}

	checker := fakeClassChecker{
		owns: true,
		teachesMap: map[string]bool{
			"usr_teacher_own:usr_stu1":   true,
			"usr_teacher_other:usr_stu1": false,
		},
	}

	t.Run("same-school non-teaching teacher gets 403 on CreateShareLink and ListShareLinks", func(t *testing.T) {
		svc := NewPublicShareService(store, checker, fakeParentChecker{linked: false})
		otherTeacher := &auth.AuthUser{ID: "usr_teacher_other", SchoolID: "sch_1", Role: "teacher"}

		if _, err := svc.CreateShareLink(context.Background(), otherTeacher, CreateShareLinkInput{
			ResourceType: repository.ShareResourceWeeklyReport,
			ResourceID:   "pwr_stu1",
		}); err == nil {
			t.Fatalf("expected 403 for non-teaching teacher on CreateShareLink")
		} else {
			var appErr *apierror.AppError
			if !errors.As(err, &appErr) || appErr.Status != 403 {
				t.Fatalf("expected 403 AppError, got %v", err)
			}
		}

		if _, err := svc.ListShareLinks(context.Background(), otherTeacher, repository.ShareResourceWeeklyReport, "pwr_stu1", false); err == nil {
			t.Fatalf("expected 403 for non-teaching teacher on ListShareLinks")
		} else {
			var appErr *apierror.AppError
			if !errors.As(err, &appErr) || appErr.Status != 403 {
				t.Fatalf("expected 403 AppError, got %v", err)
			}
		}
	})

	t.Run("teaching teacher, same-school admin, and linked parent succeed", func(t *testing.T) {
		svc := NewPublicShareService(store, checker, fakeParentChecker{linked: true})
		actors := []*auth.AuthUser{
			{ID: "usr_teacher_own", SchoolID: "sch_1", Role: "teacher"},
			{ID: "usr_admin_1", SchoolID: "sch_1", Role: "admin"},
			{ID: "usr_parent1", SchoolID: "sch_1", Role: "parent"},
			{ID: "usr_parent_linked", SchoolID: "sch_1", Role: "parent"},
		}
		for _, actor := range actors {
			dto, err := svc.CreateShareLink(context.Background(), actor, CreateShareLinkInput{
				ResourceType: repository.ShareResourceWeeklyReport,
				ResourceID:   "pwr_stu1",
			})
			if err != nil {
				t.Fatalf("CreateShareLink failed for actor %s (%s): %v", actor.ID, actor.Role, err)
			}
			if dto == nil || dto.Token == "" {
				t.Fatalf("expected non-empty share link for actor %s", actor.ID)
			}
			links, err := svc.ListShareLinks(context.Background(), actor, repository.ShareResourceWeeklyReport, "pwr_stu1", false)
			if err != nil {
				t.Fatalf("ListShareLinks failed for actor %s (%s): %v", actor.ID, actor.Role, err)
			}
			if len(links) == 0 {
				t.Fatalf("expected links for actor %s", actor.ID)
			}
		}
	})

	t.Run("unlinked parent gets 403", func(t *testing.T) {
		svc := NewPublicShareService(store, checker, fakeParentChecker{linked: false})
		unlinkedParent := &auth.AuthUser{ID: "usr_parent_other", SchoolID: "sch_1", Role: "parent"}
		if _, err := svc.CreateShareLink(context.Background(), unlinkedParent, CreateShareLinkInput{
			ResourceType: repository.ShareResourceWeeklyReport,
			ResourceID:   "pwr_stu1",
		}); err == nil {
			t.Fatalf("expected 403 for unlinked parent")
		} else {
			var appErr *apierror.AppError
			if !errors.As(err, &appErr) || appErr.Status != 403 {
				t.Fatalf("expected 403 AppError, got %v", err)
			}
		}
	})
}

func TestPublicShareService_ListShareLinksAuthAndParamValidation(t *testing.T) {
	store := newFakePublicShareStore()
	clsA := "cls_a"
	clsB := "cls_b"

	store.meta["announcement:ann_a"] = &repository.PublicShareResourceMeta{
		ResourceType: repository.ShareResourceAnnouncement,
		ResourceID:   "ann_a",
		SchoolID:     "sch_1",
		ClassID:      &clsA,
		Title:        "A班公告",
	}
	store.meta["announcement:ann_b"] = &repository.PublicShareResourceMeta{
		ResourceType: repository.ShareResourceAnnouncement,
		ResourceID:   "ann_b",
		SchoolID:     "sch_1",
		ClassID:      &clsB,
		Title:        "B班公告",
	}
	store.meta["assignment:asg_b"] = &repository.PublicShareResourceMeta{
		ResourceType: repository.ShareResourceAssignment,
		ResourceID:   "asg_b",
		SchoolID:     "sch_1",
		ClassID:      &clsB,
		Title:        "B班作业",
	}
	store.meta["weekly_report:pwr_child_a"] = &repository.PublicShareResourceMeta{
		ResourceType:  repository.ShareResourceWeeklyReport,
		ResourceID:    "pwr_child_a",
		SchoolID:      "sch_1",
		StudentUserID: "usr_stu_a",
		ParentUserID:  "usr_parent_a",
		Title:         "A同学周报",
	}
	store.meta["weekly_report:pwr_child_b"] = &repository.PublicShareResourceMeta{
		ResourceType:  repository.ShareResourceWeeklyReport,
		ResourceID:    "pwr_child_b",
		SchoolID:      "sch_1",
		StudentUserID: "usr_stu_b",
		ParentUserID:  "usr_parent_b",
		Title:         "B同学周报",
	}

	now := time.Date(2027, 1, 1, 10, 0, 0, 0, time.UTC)
	expires := now.Add(7 * 24 * time.Hour)
	seedLink := func(id, token, resType, resID, schoolID string, classID *string, createdBy string) {
		_, _ = store.CreateShareLink(context.Background(), repository.PublicShareLink{
			ID:           id,
			Token:        token,
			ResourceType: resType,
			ResourceID:   resID,
			SchoolID:     schoolID,
			ClassID:      classID,
			CreatedBy:    createdBy,
			ExpiresAt:    expires,
		})
	}
	seedLink("shl_ann_a_t1", "tok_ann_a_t1", repository.ShareResourceAnnouncement, "ann_a", "sch_1", &clsA, "usr_teacher_a")
	seedLink("shl_ann_a_co", "tok_ann_a_co", repository.ShareResourceAnnouncement, "ann_a", "sch_1", &clsA, "usr_teacher_a2")
	seedLink("shl_ann_b_t2", "tok_ann_b_t2", repository.ShareResourceAnnouncement, "ann_b", "sch_1", &clsB, "usr_teacher_b")
	seedLink("shl_asg_b_t2", "tok_asg_b_t2", repository.ShareResourceAssignment, "asg_b", "sch_1", &clsB, "usr_teacher_b")
	seedLink("shl_pwr_a_p1", "tok_pwr_a_p1", repository.ShareResourceWeeklyReport, "pwr_child_a", "sch_1", nil, "usr_parent_a")
	seedLink("shl_pwr_a_t1", "tok_pwr_a_t1", repository.ShareResourceWeeklyReport, "pwr_child_a", "sch_1", nil, "usr_teacher_a")
	seedLink("shl_pwr_b_p2", "tok_pwr_b_p2", repository.ShareResourceWeeklyReport, "pwr_child_b", "sch_1", nil, "usr_parent_b")
	seedLink("shl_other_school", "tok_other_school", repository.ShareResourceAnnouncement, "ann_other", "sch_2", nil, "usr_other_sch")

	classChecker := fakeClassChecker{
		ownsMap: map[string]bool{
			"usr_teacher_a:cls_a":  true,
			"usr_teacher_a2:cls_a": true,
			"usr_teacher_b:cls_b":  true,
		},
		teachesMap: map[string]bool{
			"usr_teacher_a:usr_stu_a": true,
			"usr_teacher_b:usr_stu_b": true,
		},
	}
	parentChecker := fakeParentChecker{
		linkedMap: map[string]bool{
			"usr_parent_a:usr_stu_a": true,
			"usr_parent_b:usr_stu_b": true,
		},
	}

	svc := NewPublicShareService(store, classChecker, parentChecker)
	svc.now = func() time.Time { return now }

	teacherA := &auth.AuthUser{ID: "usr_teacher_a", SchoolID: "sch_1", Role: "teacher"}
	parentA := &auth.AuthUser{ID: "usr_parent_a", SchoolID: "sch_1", Role: "parent"}
	admin := &auth.AuthUser{ID: "usr_admin", SchoolID: "sch_1", Role: "admin"}
	student := &auth.AuthUser{ID: "usr_stu_a", SchoolID: "sch_1", Role: "student"}

	assertAppErr := func(t *testing.T, err error, wantStatus int, wantCode string) {
		t.Helper()
		if err == nil {
			t.Fatalf("expected error status=%d code=%s, got nil", wantStatus, wantCode)
		}
		var appErr *apierror.AppError
		if !errors.As(err, &appErr) {
			t.Fatalf("expected *apierror.AppError, got %T: %v", err, err)
		}
		if appErr.Status != wantStatus {
			t.Fatalf("expected status %d, got %d (code=%s msg=%s)", wantStatus, appErr.Status, appErr.Code, appErr.Message)
		}
		if wantCode != "" && appErr.Code != wantCode {
			t.Fatalf("expected code %q, got %q (msg=%s)", wantCode, appErr.Code, appErr.Message)
		}
	}

	t.Run("omitting resourceType with resourceId returns 400 for teacher, parent, and admin", func(t *testing.T) {
		for _, tc := range []struct {
			name  string
			actor *auth.AuthUser
			resID string
		}{
			{"teacher targeting other class announcement", teacherA, "ann_b"},
			{"teacher targeting other class assignment", teacherA, "asg_b"},
			{"parent targeting other child weekly report", parentA, "pwr_child_b"},
			{"admin omitting resourceType", admin, "ann_b"},
		} {
			links, err := svc.ListShareLinks(context.Background(), tc.actor, "", tc.resID, false)
			if len(links) != 0 {
				t.Fatalf("%s: expected no links leaked, got %d", tc.name, len(links))
			}
			assertAppErr(t, err, 400, "VALIDATION_ERROR")
		}
	})

	t.Run("invalid resourceType returns 400 INVALID_RESOURCE_TYPE with or without resourceId", func(t *testing.T) {
		for _, actor := range []*auth.AuthUser{teacherA, parentA, admin} {
			_, err := svc.ListShareLinks(context.Background(), actor, "invalid", "ann_b", false)
			assertAppErr(t, err, 400, "INVALID_RESOURCE_TYPE")

			_, err = svc.ListShareLinks(context.Background(), actor, "invalid", "", false)
			assertAppErr(t, err, 400, "INVALID_RESOURCE_TYPE")
		}
	})

	t.Run("unknown role is rejected fail-closed with 403", func(t *testing.T) {
		_, err := svc.ListShareLinks(context.Background(), student, "", "", false)
		assertAppErr(t, err, 403, "FORBIDDEN")
	})

	t.Run("teacher cross-class and parent cross-child paired queries return 403", func(t *testing.T) {
		_, err := svc.ListShareLinks(context.Background(), teacherA, repository.ShareResourceAnnouncement, "ann_b", false)
		assertAppErr(t, err, 403, "FORBIDDEN")

		_, err = svc.ListShareLinks(context.Background(), teacherA, repository.ShareResourceAssignment, "asg_b", false)
		assertAppErr(t, err, 403, "FORBIDDEN")

		_, err = svc.ListShareLinks(context.Background(), teacherA, repository.ShareResourceWeeklyReport, "pwr_child_b", false)
		assertAppErr(t, err, 403, "FORBIDDEN")

		_, err = svc.ListShareLinks(context.Background(), parentA, repository.ShareResourceWeeklyReport, "pwr_child_b", false)
		assertAppErr(t, err, 403, "FORBIDDEN")

		_, err = svc.ListShareLinks(context.Background(), parentA, repository.ShareResourceAnnouncement, "ann_a", false)
		assertAppErr(t, err, 403, "FORBIDDEN")
	})

	t.Run("non-admin without resourceId only sees own links in same school", func(t *testing.T) {
		// Teacher A with no filters -> only links created by teacher A (shl_ann_a_t1, shl_pwr_a_t1)
		tLinks, err := svc.ListShareLinks(context.Background(), teacherA, "", "", false)
		if err != nil {
			t.Fatalf("teacherA unfiltered list failed: %v", err)
		}
		if len(tLinks) != 2 {
			t.Fatalf("expected 2 links created by teacherA, got %d: %+v", len(tLinks), tLinks)
		}
		for _, l := range tLinks {
			if l.ID != "shl_ann_a_t1" && l.ID != "shl_pwr_a_t1" {
				t.Fatalf("teacherA leaked foreign link: %+v", l)
			}
		}

		// Teacher A with valid resourceType only -> only own announcements
		tAnnLinks, err := svc.ListShareLinks(context.Background(), teacherA, repository.ShareResourceAnnouncement, "", false)
		if err != nil {
			t.Fatalf("teacherA announcement-only list failed: %v", err)
		}
		if len(tAnnLinks) != 1 || tAnnLinks[0].ID != "shl_ann_a_t1" {
			t.Fatalf("expected only teacherA's announcement link, got %+v", tAnnLinks)
		}

		// Parent A with no filters -> only own weekly report link (shl_pwr_a_p1)
		pLinks, err := svc.ListShareLinks(context.Background(), parentA, "", "", false)
		if err != nil {
			t.Fatalf("parentA unfiltered list failed: %v", err)
		}
		if len(pLinks) != 1 || pLinks[0].ID != "shl_pwr_a_p1" {
			t.Fatalf("expected only parentA's link, got %+v", pLinks)
		}

		// Parent A with valid resourceType=weekly_report only -> still only own link
		pRepLinks, err := svc.ListShareLinks(context.Background(), parentA, repository.ShareResourceWeeklyReport, "", false)
		if err != nil {
			t.Fatalf("parentA weekly_report-only list failed: %v", err)
		}
		if len(pRepLinks) != 1 || pRepLinks[0].ID != "shl_pwr_a_p1" {
			t.Fatalf("expected only parentA's weekly_report link, got %+v", pRepLinks)
		}
	})

	t.Run("authorized paired query relaxes creator filter to show co-authorized links on same resource", func(t *testing.T) {
		// Teacher A querying own class announcement sees both own link and co-teacher's link
		annLinks, err := svc.ListShareLinks(context.Background(), teacherA, repository.ShareResourceAnnouncement, "ann_a", false)
		if err != nil {
			t.Fatalf("teacherA authorized paired query failed: %v", err)
		}
		if len(annLinks) != 2 {
			t.Fatalf("expected 2 links for ann_a (teacherA + co-teacher), got %d: %+v", len(annLinks), annLinks)
		}

		// Parent A querying own child's weekly report sees both own link and teacher's link for that report
		repLinks, err := svc.ListShareLinks(context.Background(), parentA, repository.ShareResourceWeeklyReport, "pwr_child_a", false)
		if err != nil {
			t.Fatalf("parentA authorized paired query failed: %v", err)
		}
		if len(repLinks) != 2 {
			t.Fatalf("expected 2 links for pwr_child_a (parentA + teacherA), got %d: %+v", len(repLinks), repLinks)
		}
	})

	t.Run("admin keeps same-school query capability with valid filters", func(t *testing.T) {
		allLinks, err := svc.ListShareLinks(context.Background(), admin, "", "", false)
		if err != nil {
			t.Fatalf("admin unfiltered list failed: %v", err)
		}
		// 7 links in sch_1, must NOT include shl_other_school from sch_2
		if len(allLinks) != 7 {
			t.Fatalf("expected 7 same-school links for admin, got %d", len(allLinks))
		}
		for _, l := range allLinks {
			if l.ID == "shl_other_school" {
				t.Fatalf("admin leaked cross-school link")
			}
		}

		pairedLinks, err := svc.ListShareLinks(context.Background(), admin, repository.ShareResourceAnnouncement, "ann_b", false)
		if err != nil {
			t.Fatalf("admin paired list failed: %v", err)
		}
		if len(pairedLinks) != 1 || pairedLinks[0].ID != "shl_ann_b_t2" {
			t.Fatalf("expected ann_b link for admin, got %+v", pairedLinks)
		}
	})
}

func TestBuildGradebookCSV_BOMStudentNoAndFormulaNeutralization(t *testing.T) {
	score95 := 95.0
	score80 := 80.0
	assignments := []GradebookExportAssignment{
		{ID: "asg_1", TitleZh: "=SUM(A1:A10)", TitleEn: "Quiz 1"},
		{ID: "asg_2", TitleZh: "+cmd|' /C calc'!A0", TitleEn: "Quiz 2"},
		{ID: "asg_3", TitleZh: "单元测验", TitleEn: "Unit Test"},
	}
	rows := []GradebookExportRow{
		{
			StudentNo:   "=2026001",
			DisplayName: "+cmd张三",
			Scores: map[string]GradebookExportCell{
				"asg_1": {Status: "graded", Score: &score95},
				"asg_2": {Status: "excused"},
				"asg_3": {Status: "returned", Score: &score80, RevisionCount: 2, IsLate: true, LatePenaltyApplied: 5},
			},
		},
		{
			StudentNo:   "2026002",
			DisplayName: "@李四",
			Scores: map[string]GradebookExportCell{
				"asg_1": {Status: "not_assigned"},
				"asg_2": {Status: "pending"},
				"asg_3": {Status: "returned"},
			},
		},
	}

	data, err := BuildGradebookCSV(assignments, rows)
	if err != nil {
		t.Fatalf("BuildGradebookCSV failed: %v", err)
	}
	if !bytes.HasPrefix(data, []byte{0xEF, 0xBB, 0xBF}) {
		t.Fatalf("expected UTF-8 BOM prefix")
	}
	body := string(data[3:])
	lines := strings.Split(strings.TrimSpace(body), "\n")
	if len(lines) != 3 {
		t.Fatalf("expected 3 CSV lines (header + 2 students), got %d: %q", len(lines), body)
	}
	if !strings.HasPrefix(lines[0], "学号,学生姓名,'=SUM(A1:A10),") {
		t.Fatalf("unexpected header line: %q", lines[0])
	}
	if !strings.Contains(lines[0], "'+cmd") {
		t.Fatalf("expected +cmd header neutralized with leading quote, got %q", lines[0])
	}
	if !strings.HasPrefix(lines[1], "'=2026001,'+cmd张三,95,EX,80 (待订正 第2次) (迟交 -5)") {
		t.Fatalf("unexpected first student row: %q", lines[1])
	}
	if !strings.HasPrefix(lines[2], "2026002,'@李四,,,待订正") {
		t.Fatalf("unexpected second student row: %q", lines[2])
	}

	// Verify computeGradebookTargetedMatrixWithRules exposes studentNo
	matrix := computeGradebookTargetedMatrixWithRules(
		[]repository.ClassStudentSummary{{StudentID: "stu_1", StudentNo: "2026008", DisplayName: "王小明"}},
		nil,
		map[string]map[string]gradebookCellData{},
		false,
		nil,
		"normalize",
		nil,
	)
	if len(matrix.studentRows) != 1 || matrix.studentRows[0]["studentNo"] != "2026008" {
		t.Fatalf("expected studentNo=2026008 in gradebook studentRows, got %+v", matrix.studentRows)
	}
}
