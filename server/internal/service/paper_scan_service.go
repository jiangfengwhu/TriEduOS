package service

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"regexp"
	"sort"
	"strings"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/storage"
)

type PaperScanService struct {
	repo       *repository.PaperScanWorksheetRepository
	asgRepo    *repository.AssignmentRepository
	classRepo  *repository.ClassRepository
	aiRegistry *ai.Registry
	store      storage.Store
}

func NewPaperScanService(
	repo *repository.PaperScanWorksheetRepository,
	asgRepo *repository.AssignmentRepository,
	classRepo *repository.ClassRepository,
	aiRegistry *ai.Registry,
	store storage.Store,
) *PaperScanService {
	return &PaperScanService{
		repo:       repo,
		asgRepo:    asgRepo,
		classRepo:  classRepo,
		aiRegistry: aiRegistry,
		store:      store,
	}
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
	Batch   repository.PaperScanBatchRecord  `json:"batch"`
	Pages   []repository.PaperScanPageRecord `json:"pages"`
	Roster  []repository.ClassStudentSummary `json:"roster"`
	Summary PaperScanMatchSummary            `json:"summary"`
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

func (s *PaperScanService) CreatePaperScanBatch(
	ctx context.Context,
	user *auth.AuthUser,
	assignmentID string,
	in CreatePaperScanBatchInput,
) (*PaperScanBatchDetail, error) {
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

	schoolPrefix := "schools/" + user.SchoolID + "/"
	batchID := auth.NewID("psb", 10)
	ocrMode := "vision"
	visionAvailable := s.canRunVisionOCR(ctx)
	if !visionAvailable {
		ocrMode = "fallback_manual"
	}

	pages := make([]repository.PaperScanPageRecord, 0, len(in.Files))
	matchedCount := 0

	for idx, f := range in.Files {
		fileKey := strings.TrimSpace(f.FileKey)
		if fileKey == "" {
			return nil, apierror.BadRequest("VALIDATION_ERROR", "fileKey is required for every scanned page")
		}
		// Enforce school-scoped storage key isolation to prevent cross-tenant file attachment.
		if !strings.HasPrefix(fileKey, schoolPrefix) {
			return nil, apierror.Forbidden("FORBIDDEN", "Scanned file key does not belong to your school")
		}
		filename := strings.TrimSpace(f.Filename)
		if filename == "" {
			filename = "scan_page_" + intToStr(idx+1)
		}
		contentType := strings.TrimSpace(f.ContentType)

		ocrText := strings.TrimSpace(f.OCRTextHint)
		detectedNo := ""
		detectedName := ""

		if ocrText == "" && visionAvailable && strings.HasPrefix(strings.ToLower(contentType), "image/") {
			rawText, detNo, detName, ok := s.extractHeaderWithVisionOCR(ctx, fileKey, contentType)
			if ok {
				ocrText = rawText
				detectedNo = detNo
				detectedName = detName
			} else {
				ocrMode = "fallback_manual"
			}
		}

		// Always combine filename + OCR text for deterministic roster matching.
		matchResult := MatchStudentFromOCRText(ocrText, filename, detectedNo, detectedName, roster)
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
	}

	batch := repository.PaperScanBatchRecord{
		ID:            batchID,
		SchoolID:      user.SchoolID,
		ClassID:       asg.ClassID,
		AssignmentID:  asg.ID,
		TeacherUserID: user.ID,
		Status:        "draft",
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
	return &PaperScanBatchDetail{
		Batch:   *savedBatch,
		Pages:   savedPages,
		Roster:  roster,
		Summary: computePaperScanSummary(savedPages),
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
		Batch:   *batch,
		Pages:   pages,
		Roster:  roster,
		Summary: computePaperScanSummary(pages),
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

type ConfirmPaperScanBatchResult struct {
	Batch       repository.PaperScanBatchRecord       `json:"batch"`
	Pages       []repository.PaperScanPageRecord      `json:"pages"`
	Submissions []repository.ArchivedPaperSubmission  `json:"submissions"`
	Summary     PaperScanMatchSummary                 `json:"summary"`
}

func (s *PaperScanService) ConfirmPaperScanBatch(
	ctx context.Context,
	user *auth.AuthUser,
	batchID string,
) (*ConfirmPaperScanBatchResult, error) {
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
	validStudents := make(map[string]struct{}, len(roster))
	for _, st := range roster {
		validStudents[st.StudentID] = struct{}{}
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
		studentPages[sid] = append(studentPages[sid], pg)
	}
	if len(studentPages) == 0 {
		return nil, apierror.BadRequest("NO_ASSIGNED_PAGES", "No matched student pages to archive; assign at least one student first")
	}

	archived, err := s.repo.ConfirmPaperScanBatchSubmissions(ctx, batch.ID, batch.AssignmentID, studentPages)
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

// ==================== Vision OCR & Deterministic Roster Matching ====================

func (s *PaperScanService) canRunVisionOCR(ctx context.Context) bool {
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

func (s *PaperScanService) extractHeaderWithVisionOCR(ctx context.Context, fileKey, contentType string) (rawText, studentNo, studentName string, ok bool) {
	if s.store == nil || s.aiRegistry == nil {
		return "", "", "", false
	}
	obj, err := storage.ReadBoundedValidated(ctx, s.store, fileKey, maxPaperScanHeaderImageBytes, paperScanHeaderAllowedMIMEs)
	if err != nil || obj == nil || len(obj.Body) == 0 {
		return "", "", "", false
	}
	ct := strings.TrimSpace(contentType)
	if !strings.HasPrefix(strings.ToLower(ct), "image/") {
		ct = obj.ContentType
	}
	if !strings.HasPrefix(strings.ToLower(ct), "image/") {
		return "", "", "", false
	}
	dataURL := "data:" + ct + ";base64," + base64.StdEncoding.EncodeToString(obj.Body)
	sanitized, err := ai.SanitizeImageDataURL(dataURL)
	if err != nil {
		return "", "", "", false
	}
	resp, err := s.aiRegistry.Chat(ctx, ai.ChatRequest{
		Role:          "teacher",
		Locale:        "zh-CN",
		Temperature:   new(0.0),
		AllowFallback: new(false),
		Messages: []ai.Message{
			{
				Role:    "system",
				Content: `你是中小学纸质作业卷头识别助手。请从图片顶部提取学生学号与姓名，严格输出 JSON：{"studentNo":"","studentName":"","headerText":""}。若看不清请留空，禁止编造。`,
			},
			{
				Role:         "user",
				Content:      "请识别这张纸质答卷上的学号与姓名。",
				ImageDataURL: sanitized,
			},
		},
	})
	if err != nil || resp.UsedFallback || resp.Provider == ai.ProviderMock {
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
					for _, dr := range detRunes {
						if r == dr {
							overlap++
							break
						}
					}
				}
				if overlap >= 2 || (len(nameRunes) == 2 && overlap == 1 && len(detRunes) == 2) {
					addCandidate(st, 0.64, "姓名模糊匹配")
				}
			}
		}
	}

	sort.SliceStable(candidates, func(i, j int) bool {
		return candidates[i].Confidence > candidates[j].Confidence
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
