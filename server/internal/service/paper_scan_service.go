package service

import (
	"bytes"
	"cmp"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	"image/draw"
	"image/jpeg"
	_ "image/png"
	"log/slog"
	"regexp"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/storage"
)

const (
	defaultPaperScanOCRConcurrency         = 5
	maxPaperScanOCRConcurrency             = 16
	defaultPaperScanOCRPageTimeout         = 20 * time.Second
	defaultPaperScanOCRBatchTimeout        = 180 * time.Second
	defaultPaperScanCircuitBreakerFailures = 3
	defaultPaperScanStaleTimeout           = 10 * time.Minute
	defaultPaperScanProgressFlushSize      = 5

	paperScanBatchEndpoint                 = "teacher.paper_scan.batch"
	paperScanVisionMaxTokens               = 256
	defaultPaperScanEstimatedTokensPerPage = int64(1200)
	maxPaperScanImageDimension             = 16384
	maxPaperScanImagePixels                = 40_000_000

	paperScanHeaderCropRatio     = 0.30
	paperScanHeaderMinCropHeight = 320
	paperScanHeaderMaxEdge       = 1280
	paperScanHeaderJPEGQuality   = 78
)

type paperScanQuotaGovernor interface {
	ReserveBatchDailyTokens(ctx context.Context, schoolID, role string, isDemo bool, estimatedTokens int64) (release func(), err error)
	CheckPageQuotaAndTPM(ctx context.Context, schoolID, userID, role string, isDemo bool) error
}

type paperScanBatchStore interface {
	CreatePaperScanBatchWithPages(ctx context.Context, batch repository.PaperScanBatchRecord, pages []repository.PaperScanPageRecord) error
	GetPaperScanBatch(ctx context.Context, batchID string) (*repository.PaperScanBatchRecord, error)
	ListPaperScanBatchesByAssignment(ctx context.Context, assignmentID string, limit int) ([]repository.PaperScanBatchRecord, error)
	ListPaperScanPages(ctx context.Context, batchID string) ([]repository.PaperScanPageRecord, error)
	UpdatePaperScanPages(ctx context.Context, batchID string, updates []repository.PaperScanPageUpdate) error
	ApplyPaperScanOCRPageUpdates(ctx context.Context, batchID string, updates []repository.PaperScanOCRPageUpdate) error
	FinalizePaperScanBatchOCR(ctx context.Context, batchID string, updates []repository.PaperScanOCRPageUpdate, finalStatus string, finalOCRMode string) error
	RecoverStaleProcessingBatches(ctx context.Context, staleBefore time.Time) (int64, error)
	ConfirmPaperScanBatchSubmissions(ctx context.Context, batchID string, assignmentID string, studentPages map[string][]repository.PaperScanPageRecord, actorID ...string) ([]repository.ArchivedPaperSubmission, error)
}

type paperScanBatchTxConfirmStore interface {
	ConfirmPaperScanBatchSubmissionsWithTxHook(
		ctx context.Context,
		batchID string,
		assignmentID string,
		studentPages map[string][]repository.PaperScanPageRecord,
		txHook func(ctx context.Context, tx pgx.Tx) error,
		actorID ...string,
	) ([]repository.ArchivedPaperSubmission, error)
}

type paperScanExistingSubmissionReader interface {
	ListExistingAssignmentSubmissions(ctx context.Context, assignmentID string) (map[string]repository.PaperScanExistingSubmission, error)
}

type paperScanAssignmentReader interface {
	GetAssignmentByID(ctx context.Context, assignmentID string) (*repository.AssignmentRecord, error)
}

type paperScanClassReader interface {
	CanTeacherReadClass(ctx context.Context, user *auth.AuthUser, classID string, allowAdmin bool) (bool, error)
	ListClassStudents(ctx context.Context, classID string) ([]repository.ClassStudentSummary, error)
}

type PaperScanOCRConfig struct {
	Concurrency            int
	PageTimeout            time.Duration
	BatchTimeout           time.Duration
	CircuitBreakerFailures int
	StaleProcessingTimeout time.Duration
	ProgressFlushSize      int
}

type PaperScanService struct {
	repo             paperScanBatchStore
	asgRepo          paperScanAssignmentReader
	classRepo        paperScanClassReader
	attachmentFinder attachmentBindingFinder
	auditSvc         *AuditService
	aiRegistry       *ai.Registry
	store            storage.Store
	quotaGov         paperScanQuotaGovernor

	cfgMu                  sync.RWMutex
	ocrConcurrency         int
	ocrPageTimeout         time.Duration
	ocrBatchTimeout        time.Duration
	circuitBreakerFailures int
	staleProcessingTimeout time.Duration
	progressFlushSize      int

	// Test hooks (nil in production).
	canRunVisionFn func(ctx context.Context) bool
	extractOCRFn   func(ctx context.Context, fileKey, contentType string) (rawText, studentNo, studentName string, ok bool)

	recorderMu    sync.RWMutex
	errorRecorder observability.ErrorRecorder

	lifecycleMu sync.Mutex
	bgCtx       context.Context
	bgCancel    context.CancelFunc
	closing     bool
	wg          sync.WaitGroup

	recoveryMu     sync.Mutex
	recoveryCancel context.CancelFunc
	recoveryDone   chan struct{}
}

func NewPaperScanService(
	repo *repository.PaperScanWorksheetRepository,
	asgRepo *repository.AssignmentRepository,
	classRepo *repository.ClassRepository,
	aiRegistry *ai.Registry,
	store storage.Store,
) *PaperScanService {
	bgCtx, bgCancel := context.WithCancel(context.Background())
	return &PaperScanService{
		repo:                   repo,
		asgRepo:                asgRepo,
		classRepo:              classRepo,
		aiRegistry:             aiRegistry,
		store:                  store,
		ocrConcurrency:         defaultPaperScanOCRConcurrency,
		ocrPageTimeout:         defaultPaperScanOCRPageTimeout,
		ocrBatchTimeout:        defaultPaperScanOCRBatchTimeout,
		circuitBreakerFailures: defaultPaperScanCircuitBreakerFailures,
		staleProcessingTimeout: defaultPaperScanStaleTimeout,
		progressFlushSize:      defaultPaperScanProgressFlushSize,
		bgCtx:                  bgCtx,
		bgCancel:               bgCancel,
	}
}

func (s *PaperScanService) SetStorageAuthRepository(repo *repository.StorageAuthRepository) {
	if s == nil {
		return
	}
	if repo == nil {
		s.attachmentFinder = nil
		return
	}
	s.attachmentFinder = repo
}

func (s *PaperScanService) attachmentBindingFinder() attachmentBindingFinder {
	if s != nil && s.attachmentFinder != nil {
		return s.attachmentFinder
	}
	if s != nil {
		if poolProvider, ok := s.repo.(interface{ Pool() *pgxpool.Pool }); ok && poolProvider != nil && poolProvider.Pool() != nil {
			return repository.NewStorageAuthRepository(poolProvider.Pool())
		}
	}
	return nil
}

func (s *PaperScanService) SetErrorRecorder(recorder observability.ErrorRecorder) {
	if s == nil {
		return
	}
	s.recorderMu.Lock()
	s.errorRecorder = recorder
	s.recorderMu.Unlock()
}

// SetAuditService attaches the school-scoped security audit service.
func (s *PaperScanService) SetAuditService(auditSvc *AuditService) {
	if s == nil {
		return
	}
	s.auditSvc = auditSvc
}

// SetQuotaGovernor attaches the AI governance quota controller for batch reservation and per-page checks.
func (s *PaperScanService) SetQuotaGovernor(gov paperScanQuotaGovernor) {
	if s == nil {
		return
	}
	s.quotaGov = gov
}

func (s *PaperScanService) getErrorRecorder() observability.ErrorRecorder {
	if s == nil {
		return nil
	}
	s.recorderMu.RLock()
	r := s.errorRecorder
	s.recorderMu.RUnlock()
	if r != nil {
		return r
	}
	return observability.DefaultErrorRecorder()
}

func (s *PaperScanService) SetOCRConfig(cfg PaperScanOCRConfig) {
	if s == nil {
		return
	}
	s.cfgMu.Lock()
	defer s.cfgMu.Unlock()
	if cfg.Concurrency > 0 {
		c := min(cfg.Concurrency, maxPaperScanOCRConcurrency)
		s.ocrConcurrency = c
	}
	if cfg.PageTimeout > 0 {
		s.ocrPageTimeout = cfg.PageTimeout
	}
	if cfg.BatchTimeout > 0 {
		s.ocrBatchTimeout = cfg.BatchTimeout
	}
	if cfg.CircuitBreakerFailures > 0 {
		s.circuitBreakerFailures = cfg.CircuitBreakerFailures
	}
	if cfg.StaleProcessingTimeout > 0 {
		s.staleProcessingTimeout = cfg.StaleProcessingTimeout
	}
	if cfg.ProgressFlushSize > 0 {
		s.progressFlushSize = cfg.ProgressFlushSize
	}
}

func (s *PaperScanService) getOCRConfig() PaperScanOCRConfig {
	s.cfgMu.RLock()
	defer s.cfgMu.RUnlock()
	cfg := PaperScanOCRConfig{
		Concurrency:            s.ocrConcurrency,
		PageTimeout:            s.ocrPageTimeout,
		BatchTimeout:           s.ocrBatchTimeout,
		CircuitBreakerFailures: s.circuitBreakerFailures,
		StaleProcessingTimeout: s.staleProcessingTimeout,
		ProgressFlushSize:      s.progressFlushSize,
	}
	if cfg.Concurrency <= 0 {
		cfg.Concurrency = defaultPaperScanOCRConcurrency
	}
	if cfg.Concurrency > maxPaperScanOCRConcurrency {
		cfg.Concurrency = maxPaperScanOCRConcurrency
	}
	if cfg.PageTimeout <= 0 {
		cfg.PageTimeout = defaultPaperScanOCRPageTimeout
	}
	if cfg.BatchTimeout <= 0 {
		cfg.BatchTimeout = defaultPaperScanOCRBatchTimeout
	}
	if cfg.CircuitBreakerFailures <= 0 {
		cfg.CircuitBreakerFailures = defaultPaperScanCircuitBreakerFailures
	}
	if cfg.StaleProcessingTimeout <= 0 {
		cfg.StaleProcessingTimeout = defaultPaperScanStaleTimeout
	}
	if cfg.ProgressFlushSize <= 0 {
		cfg.ProgressFlushSize = defaultPaperScanProgressFlushSize
	}
	return cfg
}

type PaperScanFileInput struct {
	FileKey     string `json:"fileKey"`
	Filename    string `json:"filename"`
	ContentType string `json:"contentType"`
	OCRTextHint string `json:"ocrTextHint,omitempty"`
}

type CreatePaperScanBatchInput struct {
	Files []PaperScanFileInput `json:"files"`
}

type PaperScanBatchDetail struct {
	Batch               repository.PaperScanBatchRecord                   `json:"batch"`
	Pages               []repository.PaperScanPageRecord                  `json:"pages"`
	Roster              []repository.ClassStudentSummary                  `json:"roster"`
	Summary             PaperScanMatchSummary                             `json:"summary"`
	ExistingSubmissions map[string]repository.PaperScanExistingSubmission `json:"existingSubmissions,omitempty"`
}

func (s *PaperScanService) listExistingSubmissions(ctx context.Context, assignmentID string) map[string]repository.PaperScanExistingSubmission {
	if reader, ok := s.repo.(paperScanExistingSubmissionReader); ok && reader != nil {
		if existing, err := reader.ListExistingAssignmentSubmissions(ctx, assignmentID); err == nil && len(existing) > 0 {
			return existing
		}
	}
	return nil
}

type PaperScanMatchSummary struct {
	AutoMatched    int `json:"autoMatched"`
	LowConfidence  int `json:"lowConfidence"`
	Unmatched      int `json:"unmatched"`
	ManualAssigned int `json:"manualAssigned"`
	Skipped        int `json:"skipped"`
}

func computePaperScanSummary(pages []repository.PaperScanPageRecord) PaperScanMatchSummary {
	var s PaperScanMatchSummary
	for _, p := range pages {
		switch p.MatchStatus {
		case "auto_matched":
			s.AutoMatched++
		case "low_confidence":
			s.LowConfidence++
		case "manual_assigned":
			s.ManualAssigned++
		case "skipped":
			s.Skipped++
		default:
			s.Unmatched++
		}
	}
	return s
}

func (s *PaperScanService) authorizeTeacherForAssignment(ctx context.Context, user *auth.AuthUser, assignmentID string) (*repository.AssignmentRecord, error) {
	if user == nil || (user.Role != "teacher" && user.Role != "admin") {
		return nil, apierror.Forbidden("FORBIDDEN", "Only teachers or school admins can manage paper scan batches")
	}
	asg, err := s.asgRepo.GetAssignmentByID(ctx, strings.TrimSpace(assignmentID))
	if err != nil {
		return nil, err
	}
	ok, err := s.classRepo.CanTeacherReadClass(ctx, user, asg.ClassID, true)
	if err != nil {
		return nil, apierror.Internal("Failed to verify class authorization")
	}
	if !ok {
		return nil, apierror.Forbidden("FORBIDDEN", "Not authorized to manage paper scans for this class")
	}
	return asg, nil
}

func (s *PaperScanService) CreatePaperScanBatchWithGovRelease(
	ctx context.Context,
	user *auth.AuthUser,
	assignmentID string,
	in CreatePaperScanBatchInput,
	releaseGovSlot func(),
) (*PaperScanBatchDetail, error) {
	var releaseOnce sync.Once
	var releaseQuota func()
	releaseSlot := func() {
		releaseOnce.Do(func() {
			if releaseQuota != nil {
				releaseQuota()
			}
			if releaseGovSlot != nil {
				releaseGovSlot()
			}
		})
	}
	handedOff := false
	defer func() {
		if !handedOff {
			releaseSlot()
		}
	}()

	if len(in.Files) == 0 {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "At least one scanned file is required")
	}
	if len(in.Files) > 100 {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "At most 100 scanned pages can be uploaded per batch")
	}

	asg, err := s.authorizeTeacherForAssignment(ctx, user, assignmentID)
	if err != nil {
		return nil, err
	}

	roster, err := s.classRepo.ListClassStudents(ctx, asg.ClassID)
	if err != nil {
		return nil, apierror.Internal("Failed to load class roster")
	}
	rosterByID := make(map[string]repository.ClassStudentSummary, len(roster))
	for _, st := range roster {
		rosterByID[st.StudentID] = st
	}

	batchID := auth.NewID("psb", 10)
	visionCtx := enrichPaperScanAIContext(ctx, ctx, user)
	visionAvailable := s.canRunVisionOCR(visionCtx)
	finder := s.attachmentBindingFinder()

	pages := make([]repository.PaperScanPageRecord, 0, len(in.Files))
	ocrTargets := make([]repository.PaperScanPageRecord, 0, len(in.Files))
	seenFileKeys := make(map[string]struct{}, len(in.Files))
	matchedCount := 0

	for idx, f := range in.Files {
		fileKey := strings.TrimSpace(f.FileKey)
		if fileKey == "" {
			return nil, apierror.BadRequest("VALIDATION_ERROR", "fileKey is required for every scanned page")
		}
		if _, dup := seenFileKeys[fileKey]; dup {
			return nil, apierror.BadRequest("VALIDATION_ERROR", "Duplicate fileKey in paper scan batch")
		}
		validatedKey, err := validateAttachmentKeyForWrite(ctx, fileKey, attachmentWritePolicy{
			User:              user,
			AllowedCategories: []storage.Category{storage.CategoryHomework},
			EntityType:        repository.AttachmentEntityPaperScanPage,
			Finder:            finder,
		})
		if err != nil {
			return nil, err
		}
		fileKey = validatedKey
		seenFileKeys[fileKey] = struct{}{}
		filename := strings.TrimSpace(f.Filename)
		if filename == "" {
			filename = "scan_page_" + intToStr(idx+1)
		}
		contentType := strings.TrimSpace(f.ContentType)
		ocrText := strings.TrimSpace(f.OCRTextHint)

		// Fast deterministic pre-matching from filename + any provided OCR text hint.
		// Vision OCR is decoupled to a bounded-concurrency background worker so 100-page
		// batch creation responds in sub-second time.
		matchResult := MatchStudentFromOCRText(ocrText, filename, "", "", roster)
		if matchResult.MatchedStudentID != nil && matchResult.MatchStatus != "unmatched" {
			matchedCount++
		}

		page := repository.PaperScanPageRecord{
			ID:                  auth.NewID("psp", 10),
			BatchID:             batchID,
			SchoolID:            user.SchoolID,
			PageIndex:           idx,
			FileKey:             fileKey,
			Filename:            filename,
			ContentType:         contentType,
			OCRRawText:          ocrText,
			DetectedStudentNo:   matchResult.DetectedStudentNo,
			DetectedStudentName: matchResult.DetectedStudentName,
			MatchedStudentID:    matchResult.MatchedStudentID,
			MatchStatus:         matchResult.MatchStatus,
			MatchConfidence:     matchResult.Confidence,
			Candidates:          matchResult.Candidates,
		}
		if page.MatchedStudentID != nil {
			if st, ok := rosterByID[*page.MatchedStudentID]; ok {
				page.MatchedStudentName = st.DisplayName
				page.MatchedStudentNo = st.StudentNo
			}
		}
		pages = append(pages, page)

		if ocrText == "" && strings.HasPrefix(strings.ToLower(contentType), "image/") {
			ocrTargets = append(ocrTargets, page)
		}
	}

	initialStatus := "draft"
	ocrMode := "fallback_manual"
	shouldRunAsyncOCR := false
	if visionAvailable {
		ocrMode = "vision"
		if len(ocrTargets) > 0 {
			initialStatus = "processing"
			shouldRunAsyncOCR = true
		}
	}

	if shouldRunAsyncOCR && s.quotaGov != nil && len(ocrTargets) > 0 {
		estimatedTokens := int64(len(ocrTargets)) * defaultPaperScanEstimatedTokensPerPage
		role := strings.TrimSpace(user.Role)
		if role == "" {
			role = "teacher"
		}
		rel, err := s.quotaGov.ReserveBatchDailyTokens(ctx, user.SchoolID, role, user.IsDemo, estimatedTokens)
		if err != nil {
			return nil, err
		}
		releaseQuota = rel
	}

	batch := repository.PaperScanBatchRecord{
		ID:            batchID,
		SchoolID:      user.SchoolID,
		ClassID:       asg.ClassID,
		AssignmentID:  asg.ID,
		TeacherUserID: user.ID,
		Status:        initialStatus,
		TotalPages:    len(pages),
		MatchedCount:  matchedCount,
		ArchivedCount: 0,
		OCRMode:       ocrMode,
	}

	if err := s.repo.CreatePaperScanBatchWithPages(ctx, batch, pages); err != nil {
		return nil, err
	}

	savedBatch, err := s.repo.GetPaperScanBatch(ctx, batchID)
	if err != nil {
		return nil, err
	}
	savedPages, err := s.repo.ListPaperScanPages(ctx, batchID)
	if err != nil {
		return nil, err
	}

	if shouldRunAsyncOCR {
		handedOff = true
		s.launchAsyncBatchOCR(ctx, user, batch, ocrTargets, roster, releaseSlot)
	}

	return &PaperScanBatchDetail{
		Batch:               *savedBatch,
		Pages:               savedPages,
		Roster:              roster,
		Summary:             computePaperScanSummary(savedPages),
		ExistingSubmissions: s.listExistingSubmissions(ctx, asg.ID),
	}, nil
}

func (s *PaperScanService) ListPaperScanBatches(ctx context.Context, user *auth.AuthUser, assignmentID string) ([]repository.PaperScanBatchRecord, error) {
	if _, err := s.authorizeTeacherForAssignment(ctx, user, assignmentID); err != nil {
		return nil, err
	}
	return s.repo.ListPaperScanBatchesByAssignment(ctx, assignmentID, 20)
}

func (s *PaperScanService) GetPaperScanBatch(ctx context.Context, user *auth.AuthUser, batchID string) (*PaperScanBatchDetail, error) {
	batch, err := s.repo.GetPaperScanBatch(ctx, strings.TrimSpace(batchID))
	if err != nil {
		return nil, err
	}
	if _, err := s.authorizeTeacherForAssignment(ctx, user, batch.AssignmentID); err != nil {
		return nil, err
	}
	pages, err := s.repo.ListPaperScanPages(ctx, batch.ID)
	if err != nil {
		return nil, err
	}
	roster, err := s.classRepo.ListClassStudents(ctx, batch.ClassID)
	if err != nil {
		return nil, apierror.Internal("Failed to load class roster")
	}
	return &PaperScanBatchDetail{
		Batch:               *batch,
		Pages:               pages,
		Roster:              roster,
		Summary:             computePaperScanSummary(pages),
		ExistingSubmissions: s.listExistingSubmissions(ctx, batch.AssignmentID),
	}, nil
}

type UpdatePaperScanPageInput struct {
	PageID           string  `json:"pageId"`
	MatchedStudentID *string `json:"matchedStudentId"`
	Skipped          bool    `json:"skipped"`
}

type UpdatePaperScanPagesInput struct {
	Pages []UpdatePaperScanPageInput `json:"pages"`
}

func (s *PaperScanService) UpdatePaperScanBatchPages(
	ctx context.Context,
	user *auth.AuthUser,
	batchID string,
	in UpdatePaperScanPagesInput,
) (*PaperScanBatchDetail, error) {
	batch, err := s.repo.GetPaperScanBatch(ctx, strings.TrimSpace(batchID))
	if err != nil {
		return nil, err
	}
	if _, err := s.authorizeTeacherForAssignment(ctx, user, batch.AssignmentID); err != nil {
		return nil, err
	}
	if batch.Status == "processing" {
		return nil, apierror.BadRequest("BATCH_PROCESSING", "该扫卷批次仍在后台识别中，请等待识别完成后再修改匹配结果")
	}
	if len(in.Pages) == 0 {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "pages list cannot be empty")
	}

	roster, err := s.classRepo.ListClassStudents(ctx, batch.ClassID)
	if err != nil {
		return nil, apierror.Internal("Failed to load class roster")
	}
	validStudents := make(map[string]struct{}, len(roster))
	for _, st := range roster {
		validStudents[st.StudentID] = struct{}{}
	}

	updates := make([]repository.PaperScanPageUpdate, 0, len(in.Pages))
	for _, p := range in.Pages {
		pid := strings.TrimSpace(p.PageID)
		if pid == "" {
			return nil, apierror.BadRequest("VALIDATION_ERROR", "pageId is required")
		}
		if p.Skipped {
			updates = append(updates, repository.PaperScanPageUpdate{
				PageID:           pid,
				MatchedStudentID: nil,
				MatchStatus:      "skipped",
			})
			continue
		}
		if p.MatchedStudentID == nil || strings.TrimSpace(*p.MatchedStudentID) == "" {
			updates = append(updates, repository.PaperScanPageUpdate{
				PageID:           pid,
				MatchedStudentID: nil,
				MatchStatus:      "unmatched",
			})
			continue
		}
		sid := strings.TrimSpace(*p.MatchedStudentID)
		if _, ok := validStudents[sid]; !ok {
			return nil, apierror.BadRequest("INVALID_STUDENT", "Assigned student is not enrolled in this class")
		}
		updates = append(updates, repository.PaperScanPageUpdate{
			PageID:           pid,
			MatchedStudentID: &sid,
			MatchStatus:      "manual_assigned",
		})
	}

	if err := s.repo.UpdatePaperScanPages(ctx, batch.ID, updates); err != nil {
		return nil, err
	}
	return s.GetPaperScanBatch(ctx, user, batch.ID)
}

type ConfirmPaperScanBatchInput struct {
	ConfirmOverwrite       bool     `json:"confirmOverwrite"`
	SkipConflictStudentIDs []string `json:"skipConflictStudentIds,omitempty"`
}

type ConfirmPaperScanBatchResult struct {
	Batch       repository.PaperScanBatchRecord      `json:"batch"`
	Pages       []repository.PaperScanPageRecord     `json:"pages"`
	Submissions []repository.ArchivedPaperSubmission `json:"submissions"`
	Summary     PaperScanMatchSummary                `json:"summary"`
}

func (s *PaperScanService) ConfirmPaperScanBatch(
	ctx context.Context,
	user *auth.AuthUser,
	batchID string,
	opts ...ConfirmPaperScanBatchInput,
) (*ConfirmPaperScanBatchResult, error) {
	var in ConfirmPaperScanBatchInput
	if len(opts) > 0 {
		in = opts[0]
	}

	batch, err := s.repo.GetPaperScanBatch(ctx, strings.TrimSpace(batchID))
	if err != nil {
		return nil, err
	}
	if _, err := s.authorizeTeacherForAssignment(ctx, user, batch.AssignmentID); err != nil {
		return nil, err
	}
	if batch.Status == "processing" {
		return nil, apierror.BadRequest("BATCH_PROCESSING", "该扫卷批次仍在后台识别中，请等待识别完成后再确认归档")
	}
	pages, err := s.repo.ListPaperScanPages(ctx, batch.ID)
	if err != nil {
		return nil, err
	}

	roster, err := s.classRepo.ListClassStudents(ctx, batch.ClassID)
	if err != nil {
		return nil, apierror.Internal("Failed to load class roster")
	}
	validStudents := make(map[string]repository.ClassStudentSummary, len(roster))
	for _, st := range roster {
		validStudents[st.StudentID] = st
	}

	skipSet := make(map[string]struct{}, len(in.SkipConflictStudentIDs))
	for _, sid := range in.SkipConflictStudentIDs {
		if trimmed := strings.TrimSpace(sid); trimmed != "" {
			skipSet[trimmed] = struct{}{}
		}
	}

	studentPages := make(map[string][]repository.PaperScanPageRecord)
	for _, pg := range pages {
		if pg.MatchStatus == "skipped" || pg.MatchedStudentID == nil || strings.TrimSpace(*pg.MatchedStudentID) == "" {
			continue
		}
		sid := strings.TrimSpace(*pg.MatchedStudentID)
		if _, ok := validStudents[sid]; !ok {
			continue
		}
		if _, skipped := skipSet[sid]; skipped {
			continue
		}
		studentPages[sid] = append(studentPages[sid], pg)
	}
	if len(studentPages) == 0 {
		return nil, apierror.BadRequest("NO_ASSIGNED_PAGES", "No matched student pages to archive; assign at least one student first")
	}

	// Defense-in-depth: re-verify every page's fileKey category, school, ownership, and occupancy
	// before archiving into submissions, blocking dirty/unauthorized historical scan pages.
	finder := s.attachmentBindingFinder()
	for _, pgs := range studentPages {
		for _, pg := range pgs {
			if _, err := validateAttachmentKeyForWrite(ctx, pg.FileKey, attachmentWritePolicy{
				User:                            user,
				AllowedCategories:               []storage.Category{storage.CategoryHomework},
				EntityType:                      repository.AttachmentEntitySubmission,
				AllowCrossEntitySameOwner:       []repository.AttachmentEntityType{repository.AttachmentEntityPaperScanPage},
				AllowAdminCrossEntitySameSchool: true,
				Finder:                          finder,
			}); err != nil {
				return nil, err
			}
		}
	}

	// Overwrite protection: if any target student already has a non-pending submission
	// on this assignment, require explicit overwrite confirmation (old submissions will
	// be snapshotted into submission_versions inside the archive transaction).
	existingSubs := s.listExistingSubmissions(ctx, batch.AssignmentID)
	overwrittenStudentIDs := make([]string, 0)
	for sid := range studentPages {
		if _, exists := existingSubs[sid]; exists {
			overwrittenStudentIDs = append(overwrittenStudentIDs, sid)
		}
	}
	slices.Sort(overwrittenStudentIDs)
	if len(overwrittenStudentIDs) > 0 && !in.ConfirmOverwrite {
		conflictNames := make([]string, 0, len(overwrittenStudentIDs))
		for _, sid := range overwrittenStudentIDs {
			name := sid
			if st, ok := validStudents[sid]; ok && strings.TrimSpace(st.DisplayName) != "" {
				name = strings.TrimSpace(st.DisplayName)
			}
			conflictNames = append(conflictNames, name)
		}
		slices.Sort(conflictNames)
		preview := strings.Join(conflictNames, "、")
		if len(conflictNames) > 5 {
			preview = strings.Join(conflictNames[:5], "、") + fmt.Sprintf(" 等 %d 位学生", len(conflictNames))
		}
		return nil, apierror.Conflict(
			"PAPER_SCAN_OVERWRITE_CONFLICT",
			fmt.Sprintf("检测到 %s 已有历史提交，请勾选确认覆盖（归档将自动保存历史版本快照）或跳过冲突学生后再归档。", preview),
		)
	}

	var overwriteAuditInput *AuditRecordInput
	if len(overwrittenStudentIDs) > 0 && s.auditSvc != nil {
		const maxAuditOverwrittenStudents = 50
		summaryCap := len(overwrittenStudentIDs)
		truncated := false
		if summaryCap > maxAuditOverwrittenStudents {
			summaryCap = maxAuditOverwrittenStudents
			truncated = true
		}
		overwrittenSummary := make([]map[string]any, 0, summaryCap)
		for _, sid := range overwrittenStudentIDs[:summaryCap] {
			prev := existingSubs[sid]
			item := map[string]any{
				"studentId":            sid,
				"previousSubmissionId": prev.SubmissionID,
				"previousStatus":       prev.Status,
				"previousSource":       prev.SubmissionSource,
				"newPageCount":         len(studentPages[sid]),
			}
			if st, ok := validStudents[sid]; ok && strings.TrimSpace(st.StudentNo) != "" {
				item["studentNo"] = strings.TrimSpace(st.StudentNo)
			}
			if prev.Score != nil {
				item["previousScore"] = *prev.Score
			}
			if prev.SubmittedAt != nil && strings.TrimSpace(*prev.SubmittedAt) != "" {
				item["previousSubmittedAt"] = strings.TrimSpace(*prev.SubmittedAt)
			}
			overwrittenSummary = append(overwrittenSummary, item)
		}
		schoolID := strings.TrimSpace(batch.SchoolID)
		actorRole := ""
		actorUserID := ""
		if user != nil {
			if strings.TrimSpace(user.SchoolID) != "" {
				schoolID = strings.TrimSpace(user.SchoolID)
			}
			actorUserID = user.ID
			actorRole = user.Role
		}
		beforeSnap := map[string]any{
			"batchId":             batch.ID,
			"assignmentId":        batch.AssignmentID,
			"classId":             batch.ClassID,
			"batchStatus":         batch.Status,
			"overwrittenCount":    len(overwrittenStudentIDs),
			"overwrittenStudents": overwrittenSummary,
		}
		if truncated {
			beforeSnap["overwrittenStudentsTruncated"] = true
		}
		overwriteAuditInput = &AuditRecordInput{
			SchoolID:       schoolID,
			ActorID:        actorUserID,
			ActorRole:      actorRole,
			Action:         "paper_scan.batch.overwrite_confirm",
			ResourceType:   "paper_scan_batch",
			ResourceID:     batch.ID,
			BeforeSnapshot: beforeSnap,
			AfterSnapshot: map[string]any{
				"batchId":              batch.ID,
				"assignmentId":         batch.AssignmentID,
				"classId":              batch.ClassID,
				"confirmOverwrite":     in.ConfirmOverwrite,
				"archivedStudentCount": len(studentPages),
				"overwrittenCount":     len(overwrittenStudentIDs),
				"skippedConflictCount": len(skipSet),
			},
		}
	}

	actorID := ""
	if user != nil {
		actorID = user.ID
	}
	var archived []repository.ArchivedPaperSubmission
	if overwriteAuditInput != nil {
		if txStore, ok := s.repo.(paperScanBatchTxConfirmStore); ok {
			archived, err = txStore.ConfirmPaperScanBatchSubmissionsWithTxHook(
				ctx,
				batch.ID,
				batch.AssignmentID,
				studentPages,
				func(txCtx context.Context, tx pgx.Tx) error {
					return s.auditSvc.RecordTx(txCtx, tx, *overwriteAuditInput)
				},
				actorID,
			)
		} else {
			archived, err = s.repo.ConfirmPaperScanBatchSubmissions(ctx, batch.ID, batch.AssignmentID, studentPages, actorID)
			if err == nil {
				err = s.auditSvc.Record(ctx, *overwriteAuditInput)
			}
		}
	} else {
		archived, err = s.repo.ConfirmPaperScanBatchSubmissions(ctx, batch.ID, batch.AssignmentID, studentPages, actorID)
	}
	if err != nil {
		return nil, err
	}

	updatedBatch, err := s.repo.GetPaperScanBatch(ctx, batch.ID)
	if err != nil {
		return nil, err
	}
	updatedPages, err := s.repo.ListPaperScanPages(ctx, batch.ID)
	if err != nil {
		return nil, err
	}
	return &ConfirmPaperScanBatchResult{
		Batch:       *updatedBatch,
		Pages:       updatedPages,
		Submissions: archived,
		Summary:     computePaperScanSummary(updatedPages),
	}, nil
}

// ==================== Async OCR Queue, Circuit Breaker & Recovery ====================

// enrichPaperScanAIContext copies tenant AI metering metadata and governance flags
// (CallMeta, ForceMock, RequireBYOK) from reqCtx onto baseCtx, filling any missing
// tenant/role/endpoint fields from user as a defense-in-depth fallback.
func enrichPaperScanAIContext(baseCtx, reqCtx context.Context, user *auth.AuthUser) context.Context {
	if baseCtx == nil {
		baseCtx = context.Background()
	}
	meta := ai.CallMetaFromContext(reqCtx)
	if user != nil {
		if strings.TrimSpace(meta.SchoolID) == "" {
			meta.SchoolID = strings.TrimSpace(user.SchoolID)
		}
		if strings.TrimSpace(meta.UserID) == "" {
			meta.UserID = strings.TrimSpace(user.ID)
		}
		if strings.TrimSpace(meta.Role) == "" {
			meta.Role = strings.TrimSpace(user.Role)
		}
		if user.IsDemo {
			meta.IsDemo = true
		}
	}
	if strings.TrimSpace(meta.Endpoint) == "" {
		meta.Endpoint = paperScanBatchEndpoint
	}
	out := ai.WithCallMeta(baseCtx, meta)
	if reqID := observability.RequestIDFromContext(reqCtx); reqID != "" {
		out = observability.WithRequestID(out, reqID)
	}
	if ai.IsForceMock(reqCtx) {
		out = ai.WithForceMock(out)
	}
	if ai.IsRequireBYOK(reqCtx) {
		out = ai.WithRequireBYOK(out)
	}
	return out
}

func (s *PaperScanService) launchAsyncBatchOCR(
	reqCtx context.Context,
	user *auth.AuthUser,
	batch repository.PaperScanBatchRecord,
	targets []repository.PaperScanPageRecord,
	roster []repository.ClassStudentSummary,
	releaseGovSlot func(),
) {
	var releaseOnce sync.Once
	releaseSlot := func() {
		if releaseGovSlot != nil {
			releaseOnce.Do(releaseGovSlot)
		}
	}

	s.lifecycleMu.Lock()
	if s.closing {
		s.lifecycleMu.Unlock()
		defer releaseSlot()
		baseFinalizeCtx := context.Background()
		if reqCtx != nil {
			baseFinalizeCtx = context.WithoutCancel(reqCtx)
		}
		finalizeCtx, cancel := context.WithTimeout(baseFinalizeCtx, 5*time.Second)
		defer cancel()
		if err := s.repo.FinalizePaperScanBatchOCR(finalizeCtx, batch.ID, nil, "draft", "fallback_manual"); err != nil {
			safeErr := observability.RedactString(err.Error(), observability.DefaultMaxMsgBytes)
			slog.ErrorContext(finalizeCtx, "paper_scan_async_ocr_closing_finalize_failed",
				slog.String("batch_id", batch.ID),
				slog.String("school_id", batch.SchoolID),
				slog.String("error", safeErr),
			)
			if rec := s.getErrorRecorder(); rec != nil {
				rec.RecordBackendError(finalizeCtx, observability.ServerErrorRecord{
					SchoolID:       batch.SchoolID,
					RequestID:      observability.RequestIDFromContext(finalizeCtx),
					ErrorType:      "PaperScanOCRFinalizeFailed",
					Message:        safeErr,
					Route:          "goroutine/paper_scan_async_ocr",
					Role:           "system",
					ReleaseVersion: observability.CurrentReleaseVersion(),
					Metadata: map[string]any{
						"batch_id":       batch.ID,
						"school_id":      batch.SchoolID,
						"final_ocr_mode": "fallback_manual",
						"closing":        true,
					},
				})
			}
		}
		return
	}
	parentCtx := s.bgCtx
	if parentCtx == nil {
		parentCtx = context.Background()
	}
	s.wg.Add(1)
	s.lifecycleMu.Unlock()

	workerCtx := enrichPaperScanAIContext(parentCtx, reqCtx, user)
	rosterCopy := append([]repository.ClassStudentSummary(nil), roster...)
	targetsCopy := append([]repository.PaperScanPageRecord(nil), targets...)

	observability.SafeGo(workerCtx, "paper_scan_async_ocr", observability.ErrorRecorderFunc(func(recCtx context.Context, rec observability.ServerErrorRecord) {
		if r := s.getErrorRecorder(); r != nil {
			r.RecordBackendError(recCtx, rec)
		}
	}), func() {
		defer s.wg.Done()
		defer releaseSlot()
		defer func() {
			if r := recover(); r != nil {
				releaseSlot()
				panic(r)
			}
		}()
		s.runAsyncBatchOCR(workerCtx, batch, targetsCopy, rosterCopy)
	})
}

func (s *PaperScanService) runAsyncBatchOCR(
	parentCtx context.Context,
	batch repository.PaperScanBatchRecord,
	targets []repository.PaperScanPageRecord,
	roster []repository.ClassStudentSummary,
) {
	cfg := s.getOCRConfig()
	batchCtx, batchCancel := context.WithTimeout(parentCtx, cfg.BatchTimeout)
	defer batchCancel()

	ocrFn := s.extractHeaderWithVisionOCR
	if s.extractOCRFn != nil {
		ocrFn = s.extractOCRFn
	}

	var (
		mu                  sync.Mutex
		consecutiveFailures int
		tripped             bool
		pendingUpdates      []repository.PaperScanOCRPageUpdate
		quotaStopped        atomic.Bool
	)

	meta := ai.CallMetaFromContext(parentCtx)
	userID := strings.TrimSpace(batch.TeacherUserID)
	if userID == "" {
		userID = strings.TrimSpace(meta.UserID)
	}
	role := strings.TrimSpace(meta.Role)
	if role == "" {
		role = "teacher"
	}
	isDemo := meta.IsDemo

	markQuotaStopped := func(qErr error) {
		if quotaStopped.CompareAndSwap(false, true) {
			batchCancel()
			errMsg := ""
			if qErr != nil {
				errMsg = observability.RedactString(qErr.Error(), observability.DefaultMaxMsgBytes)
			}
			slog.WarnContext(parentCtx, "paper_scan_async_ocr_quota_stopped",
				slog.String("batch_id", batch.ID),
				slog.String("school_id", batch.SchoolID),
				slog.String("user_id", userID),
				slog.String("role", role),
				slog.String("error", errMsg),
			)
		}
	}

	isTripped := func() bool {
		mu.Lock()
		t := tripped
		mu.Unlock()
		return t
	}

	recordFailure := func() {
		justTripped := false
		failures := 0
		mu.Lock()
		if !tripped {
			consecutiveFailures++
			failures = consecutiveFailures
			if consecutiveFailures >= cfg.CircuitBreakerFailures {
				tripped = true
				justTripped = true
				batchCancel()
			}
		}
		mu.Unlock()
		if justTripped {
			slog.ErrorContext(parentCtx, "paper_scan_async_ocr_circuit_breaker_tripped",
				slog.String("batch_id", batch.ID),
				slog.String("school_id", batch.SchoolID),
				slog.Int("consecutive_failures", failures),
				slog.Int("threshold", cfg.CircuitBreakerFailures),
			)
			if rec := s.getErrorRecorder(); rec != nil {
				rec.RecordBackendError(parentCtx, observability.ServerErrorRecord{
					SchoolID:       batch.SchoolID,
					RequestID:      observability.RequestIDFromContext(parentCtx),
					ErrorType:      "PaperScanOCRCircuitBreakerTripped",
					Message:        fmt.Sprintf("paper scan async OCR circuit breaker tripped after %d consecutive failures", failures),
					Route:          "goroutine/paper_scan_async_ocr",
					Role:           "system",
					ReleaseVersion: observability.CurrentReleaseVersion(),
					Metadata: map[string]any{
						"batch_id":             batch.ID,
						"school_id":            batch.SchoolID,
						"consecutive_failures": failures,
						"threshold":            cfg.CircuitBreakerFailures,
					},
				})
			}
		}
	}

	eg := observability.NewSafeGroup(batchCtx, "paper_scan_async_ocr_pages").SetRecorder(s.getErrorRecorder())
	eg.SetLimit(cfg.Concurrency)

	for _, page := range targets {
		if isTripped() || quotaStopped.Load() || batchCtx.Err() != nil {
			break
		}
		pg := page
		eg.Go(func() error {
			if isTripped() || quotaStopped.Load() || batchCtx.Err() != nil {
				return nil
			}
			// Defense-in-depth multi-tenant & category isolation check inside background worker.
			parsedKey, okKey := parseCanonicalStorageKey(strings.TrimSpace(pg.FileKey))
			if !okKey || parsedKey.SchoolID != batch.SchoolID || parsedKey.Category != storage.CategoryHomework {
				return nil
			}

			pageCtx, pageCancel := context.WithTimeout(batchCtx, cfg.PageTimeout)
			defer pageCancel()

			if s.quotaGov != nil {
				if qErr := s.quotaGov.CheckPageQuotaAndTPM(pageCtx, batch.SchoolID, userID, role, isDemo); qErr != nil {
					markQuotaStopped(qErr)
					return nil
				}
			}

			var (
				rawText, detNo, detName string
				ok                      bool
			)
			func() {
				defer func() {
					if r := recover(); r != nil {
						observability.RecordRecoveredPanic(pageCtx, "paper_scan_async_ocr_page", s.getErrorRecorder(), r)
						ok = false
					}
				}()
				rawText, detNo, detName, ok = ocrFn(pageCtx, pg.FileKey, pg.ContentType)
			}()

			if !ok {
				if !quotaStopped.Load() {
					recordFailure()
				}
				return nil
			}

			matchResult := MatchStudentFromOCRText(rawText, pg.Filename, detNo, detName, roster)
			upd := repository.PaperScanOCRPageUpdate{
				PageID:              pg.ID,
				OCRRawText:          rawText,
				DetectedStudentNo:   matchResult.DetectedStudentNo,
				DetectedStudentName: matchResult.DetectedStudentName,
				MatchedStudentID:    matchResult.MatchedStudentID,
				MatchStatus:         matchResult.MatchStatus,
				MatchConfidence:     matchResult.Confidence,
				Candidates:          matchResult.Candidates,
			}

			var toFlush []repository.PaperScanOCRPageUpdate
			mu.Lock()
			consecutiveFailures = 0
			pendingUpdates = append(pendingUpdates, upd)
			if len(pendingUpdates) >= cfg.ProgressFlushSize {
				toFlush = pendingUpdates
				pendingUpdates = nil
			}
			mu.Unlock()

			if len(toFlush) > 0 {
				flushCtx, flushCancel := context.WithTimeout(context.WithoutCancel(batchCtx), 10*time.Second)
				if err := s.repo.ApplyPaperScanOCRPageUpdates(flushCtx, batch.ID, toFlush); err != nil {
					slog.WarnContext(flushCtx, "paper_scan_async_ocr_progress_flush_failed",
						slog.String("batch_id", batch.ID),
						slog.String("error", observability.RedactString(err.Error(), observability.DefaultMaxMsgBytes)),
					)
				}
				flushCancel()
			}
			return nil
		})
	}

	_ = eg.Wait()

	mu.Lock()
	remaining := pendingUpdates
	pendingUpdates = nil
	breakerTripped := tripped
	mu.Unlock()

	finalOCRMode := "vision"
	if breakerTripped || quotaStopped.Load() || parentCtx.Err() != nil {
		finalOCRMode = "fallback_manual"
	}

	finalizeCtx, finalizeCancel := context.WithTimeout(context.WithoutCancel(parentCtx), 10*time.Second)
	defer finalizeCancel()
	if err := s.repo.FinalizePaperScanBatchOCR(finalizeCtx, batch.ID, remaining, "draft", finalOCRMode); err != nil {
		safeErr := observability.RedactString(err.Error(), observability.DefaultMaxMsgBytes)
		slog.ErrorContext(finalizeCtx, "paper_scan_async_ocr_finalize_failed",
			slog.String("batch_id", batch.ID),
			slog.String("school_id", batch.SchoolID),
			slog.String("final_ocr_mode", finalOCRMode),
			slog.String("error", safeErr),
		)
		if rec := s.getErrorRecorder(); rec != nil {
			rec.RecordBackendError(finalizeCtx, observability.ServerErrorRecord{
				SchoolID:       batch.SchoolID,
				RequestID:      observability.RequestIDFromContext(finalizeCtx),
				ErrorType:      "PaperScanOCRFinalizeFailed",
				Message:        safeErr,
				Route:          "goroutine/paper_scan_async_ocr",
				Role:           "system",
				ReleaseVersion: observability.CurrentReleaseVersion(),
				Metadata: map[string]any{
					"batch_id":       batch.ID,
					"school_id":      batch.SchoolID,
					"final_ocr_mode": finalOCRMode,
				},
			})
		}
	}
}

// RecoverStaleProcessingBatches safely converges batches stuck in 'processing' past staleTimeout
// back to 'draft' with ocr_mode='fallback_manual' (restart/crash recovery).
func (s *PaperScanService) RecoverStaleProcessingBatches(ctx context.Context, staleTimeout time.Duration) (int64, error) {
	if s == nil || s.repo == nil {
		return 0, nil
	}
	if staleTimeout < 0 {
		staleTimeout = s.getOCRConfig().StaleProcessingTimeout
	}
	staleBefore := time.Now().UTC().Add(-staleTimeout)
	return s.repo.RecoverStaleProcessingBatches(ctx, staleBefore)
}

// StartRecoveryLoop recovers any stale 'processing' batches immediately on startup (e.g. after a
// process restart) and periodically sweeps for stalled batches thereafter.
func (s *PaperScanService) StartRecoveryLoop(parent context.Context, interval time.Duration, staleTimeout time.Duration) {
	if s == nil || s.repo == nil {
		return
	}
	if interval <= 0 {
		interval = 2 * time.Minute
	}
	if staleTimeout <= 0 {
		staleTimeout = s.getOCRConfig().StaleProcessingTimeout
	}

	s.recoveryMu.Lock()
	defer s.recoveryMu.Unlock()
	if s.recoveryCancel != nil {
		return
	}

	ctx, cancel := context.WithCancel(parent)
	done := make(chan struct{})
	s.recoveryCancel = cancel
	s.recoveryDone = done

	observability.SafeGo(ctx, "paper_scan_stale_recovery", observability.ErrorRecorderFunc(func(recCtx context.Context, rec observability.ServerErrorRecord) {
		if r := s.getErrorRecorder(); r != nil {
			r.RecordBackendError(recCtx, rec)
		}
	}), func() {
		defer close(done)

		// Startup recovery: any batch left in 'processing' from a previous process instance is safe to converge.
		s.runRecoverySweep(ctx, 0)

		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				s.runRecoverySweep(ctx, staleTimeout)
			}
		}
	})
}

func (s *PaperScanService) runRecoverySweep(parent context.Context, staleTimeout time.Duration) {
	sweepCtx, cancel := context.WithTimeout(parent, 15*time.Second)
	defer cancel()
	recovered, err := s.RecoverStaleProcessingBatches(sweepCtx, staleTimeout)
	if err != nil {
		slog.WarnContext(sweepCtx, "paper_scan_stale_recovery_failed", slog.String("error", err.Error()))
	} else if recovered > 0 {
		slog.InfoContext(sweepCtx, "paper_scan_stale_batches_recovered", slog.Int64("count", recovered))
	}
}

// Shutdown cancels background OCR workers and the recovery loop, waiting for in-flight tasks
// to finalize cleanly within ctx.
func (s *PaperScanService) Shutdown(ctx context.Context) error {
	if s == nil {
		return nil
	}

	s.recoveryMu.Lock()
	recCancel := s.recoveryCancel
	recDone := s.recoveryDone
	s.recoveryCancel = nil
	s.recoveryDone = nil
	s.recoveryMu.Unlock()
	if recCancel != nil {
		recCancel()
	}

	s.lifecycleMu.Lock()
	s.closing = true
	bgCancel := s.bgCancel
	s.lifecycleMu.Unlock()
	if bgCancel != nil {
		bgCancel()
	}

	workersDone := make(chan struct{})
	go func() {
		s.wg.Wait()
		if recDone != nil {
			<-recDone
		}
		close(workersDone)
	}()

	select {
	case <-workersDone:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// ==================== Vision OCR & Deterministic Roster Matching ====================

func (s *PaperScanService) canRunVisionOCR(ctx context.Context) bool {
	if s.canRunVisionFn != nil {
		return s.canRunVisionFn(ctx)
	}
	if ai.IsForceMock(ctx) {
		return false
	}
	if s.aiRegistry == nil || s.store == nil {
		return false
	}
	activeProvider := s.aiRegistry.GetActiveProviderID()
	_, hasSchoolVision := s.aiRegistry.ResolveSchoolVisionProvider(ctx)
	if activeProvider == ai.ProviderMock && !hasSchoolVision {
		return false
	}
	return true
}

const maxPaperScanHeaderImageBytes int64 = 10 << 20 // 10 MiB

var paperScanHeaderAllowedMIMEs = []string{"image/*"}

func encodedImageDataURLLen(mimeType string, rawLen int) int {
	return len("data:") + len(mimeType) + len(";base64,") + base64.StdEncoding.EncodedLen(rawLen)
}

func validatePaperScanImageDimensions(w, h int) bool {
	return w > 0 && h > 0 &&
		w <= maxPaperScanImageDimension &&
		h <= maxPaperScanImageDimension &&
		int64(w)*int64(h) <= maxPaperScanImagePixels
}

func resizeImageProportional(src image.Image, maxEdge int) image.Image {
	if src == nil || maxEdge <= 0 {
		return src
	}
	bounds := src.Bounds()
	srcW := bounds.Dx()
	srcH := bounds.Dy()
	if srcW <= 0 || srcH <= 0 || (srcW <= maxEdge && srcH <= maxEdge) {
		return src
	}

	var dstW, dstH int
	if srcW >= srcH {
		dstW = maxEdge
		dstH = int(int64(srcH) * int64(maxEdge) / int64(srcW))
	} else {
		dstH = maxEdge
		dstW = int(int64(srcW) * int64(maxEdge) / int64(srcH))
	}
	if dstW < 1 {
		dstW = 1
	}
	if dstH < 1 {
		dstH = 1
	}

	// Normalize source into RGBA once for fast, color-model-agnostic bilinear downscaling.
	srcRGBA := image.NewRGBA(image.Rect(0, 0, srcW, srcH))
	draw.Draw(srcRGBA, srcRGBA.Bounds(), src, bounds.Min, draw.Src)

	dst := image.NewRGBA(image.Rect(0, 0, dstW, dstH))
	scaleX := float64(srcW) / float64(dstW)
	scaleY := float64(srcH) / float64(dstH)

	for y := 0; y < dstH; y++ {
		sy := (float64(y)+0.5)*scaleY - 0.5
		if sy < 0 {
			sy = 0
		}
		y0 := int(sy)
		y1 := y0 + 1
		if y0 >= srcH-1 {
			y0 = srcH - 1
			y1 = srcH - 1
		}
		wy := sy - float64(y0)
		wy0 := 1.0 - wy

		row0 := y0 * srcRGBA.Stride
		row1 := y1 * srcRGBA.Stride
		dstRow := y * dst.Stride

		for x := 0; x < dstW; x++ {
			sx := (float64(x)+0.5)*scaleX - 0.5
			if sx < 0 {
				sx = 0
			}
			x0 := int(sx)
			x1 := x0 + 1
			if x0 >= srcW-1 {
				x0 = srcW - 1
				x1 = srcW - 1
			}
			wx := sx - float64(x0)
			wx0 := 1.0 - wx

			w00 := wx0 * wy0
			w10 := wx * wy0
			w01 := wx0 * wy
			w11 := wx * wy

			i00 := row0 + x0*4
			i10 := row0 + x1*4
			i01 := row1 + x0*4
			i11 := row1 + x1*4
			di := dstRow + x*4

			for c := range 4 {
				v := float64(srcRGBA.Pix[i00+c])*w00 +
					float64(srcRGBA.Pix[i10+c])*w10 +
					float64(srcRGBA.Pix[i01+c])*w01 +
					float64(srcRGBA.Pix[i11+c])*w11 + 0.5
				if v < 0 {
					v = 0
				} else if v > 255 {
					v = 255
				}
				dst.Pix[di+c] = uint8(v)
			}
		}
	}
	return dst
}

// compressImageForVisionOCR downscales and JPEG-reencodes oversized (>~4.5 MiB) scan images
// so their base64 data URL fits safely within ai.MaxChatImageDataURLBytes (6 MiB).
func compressImageForVisionOCR(raw []byte) ([]byte, bool) {
	cfg, format, err := image.DecodeConfig(bytes.NewReader(raw))
	if err != nil || (format != "jpeg" && format != "png") {
		return nil, false
	}
	if !validatePaperScanImageDimensions(cfg.Width, cfg.Height) {
		return nil, false
	}
	img, _, err := image.Decode(bytes.NewReader(raw))
	if err != nil || img == nil {
		return nil, false
	}

	steps := []struct {
		maxEdge int
		quality int
	}{
		{maxEdge: 2400, quality: 85},
		{maxEdge: 2400, quality: 75},
		{maxEdge: 1600, quality: 75},
		{maxEdge: 1600, quality: 65},
		{maxEdge: 1280, quality: 60},
	}

	var (
		resized      image.Image
		lastMaxEdge  int
		encodeBuffer bytes.Buffer
	)
	for _, step := range steps {
		if resized == nil || step.maxEdge != lastMaxEdge {
			resized = resizeImageProportional(img, step.maxEdge)
			lastMaxEdge = step.maxEdge
		}
		encodeBuffer.Reset()
		if err := jpeg.Encode(&encodeBuffer, resized, &jpeg.Options{Quality: step.quality}); err != nil {
			return nil, false
		}
		candidate := encodeBuffer.Bytes()
		if len(candidate) > 0 && encodedImageDataURLLen("image/jpeg", len(candidate)) <= ai.MaxChatImageDataURLBytes {
			out := make([]byte, len(candidate))
			copy(out, candidate)
			return out, true
		}
	}
	return nil, false
}

// cropHeaderForVisionOCR extracts the top 30% header strip of a scanned worksheet image
// (preserving at least 320px or the full height for short images), proportionally bounds
// its long edge to 1280px, and JPEG-encodes at quality 78 to cut multimodal token overhead.
func cropHeaderForVisionOCR(raw []byte) ([]byte, bool) {
	cfg, format, err := image.DecodeConfig(bytes.NewReader(raw))
	if err != nil || (format != "jpeg" && format != "png") {
		return nil, false
	}
	if !validatePaperScanImageDimensions(cfg.Width, cfg.Height) {
		return nil, false
	}
	img, _, err := image.Decode(bytes.NewReader(raw))
	if err != nil || img == nil {
		return nil, false
	}
	b := img.Bounds()
	if b.Dx() <= 0 || b.Dy() <= 0 {
		return nil, false
	}
	cropH := int(float64(b.Dy()) * paperScanHeaderCropRatio)
	if cropH < paperScanHeaderMinCropHeight {
		cropH = min(b.Dy(), paperScanHeaderMinCropHeight)
	}
	cropRect := image.Rect(0, 0, b.Dx(), cropH)
	cropped := image.NewRGBA(cropRect)
	draw.Draw(cropped, cropRect, img, b.Min, draw.Src)
	resized := resizeImageProportional(cropped, paperScanHeaderMaxEdge)
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, resized, &jpeg.Options{Quality: paperScanHeaderJPEGQuality}); err != nil {
		return nil, false
	}
	return buf.Bytes(), true
}

func encodeSanitizedImageDataURL(raw []byte, contentType string) (string, bool) {
	cleaned, cleanMIME, err := ai.SanitizeImageBytes(raw, contentType)
	if err != nil || len(cleaned) == 0 {
		return "", false
	}
	totalLen := encodedImageDataURLLen(cleanMIME, len(cleaned))
	if totalLen > ai.MaxChatImageDataURLBytes {
		compressed, ok := compressImageForVisionOCR(cleaned)
		if !ok {
			return "", false
		}
		cleaned, cleanMIME, err = ai.SanitizeImageBytes(compressed, "image/jpeg")
		if err != nil || len(cleaned) == 0 {
			return "", false
		}
		totalLen = encodedImageDataURLLen(cleanMIME, len(cleaned))
		if totalLen > ai.MaxChatImageDataURLBytes {
			return "", false
		}
	}
	buf := make([]byte, totalLen)
	n := copy(buf, "data:")
	n += copy(buf[n:], cleanMIME)
	n += copy(buf[n:], ";base64,")
	base64.StdEncoding.Encode(buf[n:], cleaned)
	return string(buf), true
}

// BuildPaperScanHeaderOCRPrompt returns the authoritative system prompt for paper-scan header vision OCR.
func BuildPaperScanHeaderOCRPrompt() string {
	return `你是中小学纸质作业卷头识别助手。请从图片顶部提取学生学号与姓名，严格输出 JSON：{"studentNo":"","studentName":"","headerText":""}。若看不清请留空，禁止编造。`
}

func (s *PaperScanService) extractHeaderWithVisionOCR(ctx context.Context, fileKey, contentType string) (rawText, studentNo, studentName string, ok bool) {
	if s.store == nil || s.aiRegistry == nil {
		return "", "", "", false
	}
	parsedKey, okKey := parseCanonicalStorageKey(strings.TrimSpace(fileKey))
	if !okKey || parsedKey.Category != storage.CategoryHomework {
		slog.WarnContext(ctx, "paper_scan_vision_ocr_key_rejected",
			slog.String("file_key", fileKey),
			slog.String("reason", "invalid_key_or_category"),
		)
		return "", "", "", false
	}
	if metaSchoolID := strings.TrimSpace(ai.CallMetaFromContext(ctx).SchoolID); metaSchoolID != "" && parsedKey.SchoolID != metaSchoolID {
		slog.WarnContext(ctx, "paper_scan_vision_ocr_key_rejected",
			slog.String("file_key", fileKey),
			slog.String("expected_school_id", metaSchoolID),
			slog.String("reason", "school_mismatch"),
		)
		return "", "", "", false
	}
	obj, err := storage.ReadBoundedValidated(ctx, s.store, fileKey, maxPaperScanHeaderImageBytes, paperScanHeaderAllowedMIMEs)
	if err != nil || obj == nil || len(obj.Body) == 0 {
		errMsg := "empty_object"
		if err != nil {
			errMsg = observability.RedactString(err.Error(), observability.DefaultMaxMsgBytes)
		}
		slog.WarnContext(ctx, "paper_scan_vision_ocr_storage_read_failed",
			slog.String("file_key", fileKey),
			slog.String("error", errMsg),
		)
		return "", "", "", false
	}
	ct := strings.TrimSpace(contentType)
	if !strings.HasPrefix(strings.ToLower(ct), "image/") {
		ct = obj.ContentType
	}
	if !strings.HasPrefix(strings.ToLower(ct), "image/") {
		slog.WarnContext(ctx, "paper_scan_vision_ocr_image_invalid",
			slog.String("file_key", fileKey),
			slog.String("content_type", ct),
			slog.String("reason", "non_image_content_type"),
		)
		return "", "", "", false
	}
	var (
		sanitized string
		valid     bool
	)
	if cropped, croppedOK := cropHeaderForVisionOCR(obj.Body); croppedOK {
		sanitized, valid = encodeSanitizedImageDataURL(cropped, "image/jpeg")
	}
	if !valid {
		sanitized, valid = encodeSanitizedImageDataURL(obj.Body, ct)
	}
	if !valid {
		slog.WarnContext(ctx, "paper_scan_vision_ocr_image_invalid",
			slog.String("file_key", fileKey),
			slog.String("content_type", ct),
			slog.String("reason", "sanitize_encode_failed"),
		)
		return "", "", "", false
	}
	resp, err := s.aiRegistry.Chat(ctx, ai.ChatRequest{
		Role:          "teacher",
		Locale:        "zh-CN",
		MaxTokens:     paperScanVisionMaxTokens,
		Temperature:   new(0.0),
		AllowFallback: new(false),
		Messages: []ai.Message{
			{
				Role:    "system",
				Content: BuildPaperScanHeaderOCRPrompt(),
			},
			{
				Role:         "user",
				Content:      "请识别这张纸质答卷上的学号与姓名。",
				ImageDataURL: sanitized,
			},
		},
	})
	if err != nil || resp.UsedFallback || resp.Provider == ai.ProviderMock {
		errMsg := ""
		if err != nil {
			errMsg = observability.RedactString(err.Error(), observability.DefaultMaxMsgBytes)
		}
		slog.WarnContext(ctx, "paper_scan_vision_ocr_model_failed",
			slog.String("file_key", fileKey),
			slog.String("provider", string(resp.Provider)),
			slog.Bool("used_fallback", resp.UsedFallback),
			slog.String("error", errMsg),
		)
		return "", "", "", false
	}
	var parsed struct {
		StudentNo   string `json:"studentNo"`
		StudentName string `json:"studentName"`
		HeaderText  string `json:"headerText"`
	}
	reply := strings.TrimSpace(resp.Reply)
	if idx := strings.Index(reply, "{"); idx >= 0 {
		if end := strings.LastIndex(reply, "}"); end > idx {
			_ = json.Unmarshal([]byte(reply[idx:end+1]), &parsed)
		}
	}
	raw := strings.TrimSpace(parsed.HeaderText)
	if raw == "" {
		raw = reply
	}
	return raw, strings.TrimSpace(parsed.StudentNo), strings.TrimSpace(parsed.StudentName), true
}

type PaperScanMatchResult struct {
	DetectedStudentNo   string
	DetectedStudentName string
	MatchedStudentID    *string
	MatchStatus         string
	Confidence          float64
	Candidates          []repository.PaperScanCandidate
}

var (
	reStudentNoLabel   = regexp.MustCompile(`(?i)(?:学号|编号|no\.?|id)\s*[:：#]?\s*([A-Za-z0-9_-]{3,24})`)
	reStudentNameLabel = regexp.MustCompile(`(?:姓名|学生|name)\s*[:：]?\s*([\p{Han}]{2,6}|[A-Za-z][A-Za-z\s]{1,24})`)
	reGenericDigits    = regexp.MustCompile(`\b[A-Za-z0-9_-]{4,20}\b`)
)

// MatchStudentFromOCRText deterministically matches OCR text & filename against class roster.
func MatchStudentFromOCRText(
	ocrText string,
	filename string,
	detectedNo string,
	detectedName string,
	roster []repository.ClassStudentSummary,
) PaperScanMatchResult {
	combined := strings.TrimSpace(ocrText + " " + filename)
	combinedLower := strings.ToLower(combined)

	if detectedNo == "" {
		if m := reStudentNoLabel.FindStringSubmatch(combined); len(m) >= 2 {
			detectedNo = strings.TrimSpace(m[1])
		}
	}
	if detectedName == "" {
		if m := reStudentNameLabel.FindStringSubmatch(combined); len(m) >= 2 {
			detectedName = strings.TrimSpace(m[1])
		}
	}

	candidates := make([]repository.PaperScanCandidate, 0, 5)
	seen := make(map[string]struct{})

	addCandidate := func(st repository.ClassStudentSummary, conf float64, reason string) {
		if _, exists := seen[st.StudentID]; exists {
			return
		}
		seen[st.StudentID] = struct{}{}
		candidates = append(candidates, repository.PaperScanCandidate{
			StudentID:   st.StudentID,
			StudentNo:   st.StudentNo,
			DisplayName: st.DisplayName,
			Confidence:  conf,
			MatchReason: reason,
		})
	}

	// 1. Exact student_no match (from detectedNo or anywhere in combined text)
	for _, st := range roster {
		sno := strings.TrimSpace(st.StudentNo)
		if sno == "" {
			continue
		}
		if detectedNo != "" && strings.EqualFold(sno, detectedNo) {
			addCandidate(st, 0.99, "学号精确匹配")
			continue
		}
		if len(sno) >= 3 && strings.Contains(combinedLower, strings.ToLower(sno)) {
			if detectedNo == "" {
				detectedNo = sno
			}
			addCandidate(st, 0.97, "卷面学号精确匹配")
		}
	}

	// 2. Exact display_name / display_name_en match
	for _, st := range roster {
		nameZh := strings.TrimSpace(st.DisplayName)
		nameEn := strings.TrimSpace(st.DisplayNameEn)
		if nameZh != "" && (detectedName == nameZh || strings.Contains(combined, nameZh)) {
			if detectedName == "" {
				detectedName = nameZh
			}
			addCandidate(st, 0.94, "姓名精确匹配")
			continue
		}
		if len(nameEn) >= 3 && (strings.EqualFold(detectedName, nameEn) || strings.Contains(combinedLower, strings.ToLower(nameEn))) {
			if detectedName == "" {
				detectedName = nameEn
			}
			addCandidate(st, 0.92, "英文姓名精确匹配")
		}
	}

	// 3. Fuzzy / partial match (2+ character surname+given name overlap or suffix match on student_no)
	if len(candidates) == 0 {
		tokens := reGenericDigits.FindAllString(combinedLower, -1)
		for _, st := range roster {
			sno := strings.ToLower(strings.TrimSpace(st.StudentNo))
			if len(sno) >= 4 {
				suffix := sno[len(sno)-4:]
				for _, tok := range tokens {
					if strings.HasSuffix(tok, suffix) || strings.HasSuffix(sno, tok) && len(tok) >= 4 {
						addCandidate(st, 0.68, "学号后四位近似匹配")
						break
					}
				}
			}
			nameRunes := []rune(strings.TrimSpace(st.DisplayName))
			if len(nameRunes) >= 2 && detectedName != "" {
				detRunes := []rune(detectedName)
				overlap := 0
				for _, r := range nameRunes {
					if slices.Contains(detRunes, r) {
						overlap++
					}
				}
				if overlap >= 2 || (len(nameRunes) == 2 && overlap == 1 && len(detRunes) == 2) {
					addCandidate(st, 0.64, "姓名模糊匹配")
				}
			}
		}
	}

	slices.SortStableFunc(candidates, func(a, b repository.PaperScanCandidate) int {
		return cmp.Compare(b.Confidence, a.Confidence)
	})
	if len(candidates) > 5 {
		candidates = candidates[:5]
	}

	res := PaperScanMatchResult{
		DetectedStudentNo:   detectedNo,
		DetectedStudentName: detectedName,
		MatchStatus:         "unmatched",
		Confidence:          0,
		Candidates:          candidates,
	}

	if len(candidates) > 0 {
		top := candidates[0]
		sid := top.StudentID
		res.MatchedStudentID = &sid
		res.Confidence = top.Confidence
		// If there is an ambiguous tie at top confidence, downgrade to low_confidence for human confirmation.
		if top.Confidence >= 0.90 && (len(candidates) == 1 || candidates[1].Confidence < top.Confidence-0.05) {
			res.MatchStatus = "auto_matched"
		} else {
			res.MatchStatus = "low_confidence"
		}
	}
	return res
}

func intToStr(n int) string {
	if n == 0 {
		return "0"
	}
	var buf [20]byte
	i := len(buf)
	for n > 0 {
		i--
		buf[i] = byte('0' + n%10)
		n /= 10
	}
	return string(buf[i:])
}
