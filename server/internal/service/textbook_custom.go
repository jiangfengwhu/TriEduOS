package service

import (
	"context"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/textutil"
)

type CreateCustomTextbookInput struct {
	RegionCode           string  `json:"regionCode"`
	Stage                string  `json:"stage"`
	SchoolSystem         string  `json:"schoolSystem"`
	GradeLevel           int     `json:"gradeLevel"`
	Semester             string  `json:"semester"`
	SemesterEn           string  `json:"semesterEn"`
	SubjectCode          string  `json:"subjectCode"`
	SubjectZh            string  `json:"subjectZh"`
	SubjectEn            string  `json:"subjectEn"`
	TitleZh              string  `json:"titleZh"`
	TitleEn              string  `json:"titleEn"`
	EditionName          string  `json:"editionName"`
	Publisher            string  `json:"publisher"`
	RevisionYear         int     `json:"revisionYear"`
	CurriculumStandardZh string  `json:"curriculumStandardZh"`
	CurriculumStandardEn string  `json:"curriculumStandardEn"`
	AddToWorkbench       *bool   `json:"addToWorkbench"`
	ClassID              *string `json:"classId"`
}

type ChapterDraftInput struct {
	ID                 string   `json:"id,omitempty"`
	ParentID           *string  `json:"parentId,omitempty"`
	NodeType           string   `json:"nodeType"` // "unit" | "section"
	Code               string   `json:"code"`
	TitleZh            string   `json:"titleZh"`
	TitleEn            string   `json:"titleEn,omitempty"`
	LearningObjectives string   `json:"learningObjectives,omitempty"`
	KeyPoints          []string `json:"keyPoints,omitempty"`
	CurriculumStandard string   `json:"curriculumStandard,omitempty"`
	StartPage          *int     `json:"startPage,omitempty"`
	EndPage            *int     `json:"endPage,omitempty"`
}

type UpdateTextbookChaptersInput struct {
	Chapters []ChapterDraftInput `json:"chapters"`
}

type subjectLabelPair struct {
	zh string
	en string
}

var defaultSubjectLabels = map[string]subjectLabelPair{
	"chinese":           {zh: "语文", en: "Chinese"},
	"math":              {zh: "数学", en: "Mathematics"},
	"english":           {zh: "英语", en: "English"},
	"physics":           {zh: "物理", en: "Physics"},
	"chemistry":         {zh: "化学", en: "Chemistry"},
	"biology":           {zh: "生物学", en: "Biology"},
	"history":           {zh: "历史", en: "History"},
	"geography":         {zh: "地理", en: "Geography"},
	"morality_politics": {zh: "道德与法治", en: "Morality & Law"},
	"politics":          {zh: "思想政治", en: "Politics"},
	"science":           {zh: "科学", en: "Science"},
	"it":                {zh: "信息技术", en: "Information Technology"},
	"art":               {zh: "美术", en: "Fine Art"},
	"music":             {zh: "音乐", en: "Music"},
	"pe":                {zh: "体育与健康", en: "Physical Education"},
}

func inferTextbookStageFromGrade(grade int) string {
	switch {
	case grade >= 1 && grade <= 6:
		return "elementary"
	case grade >= 7 && grade <= 9:
		return "middle"
	case grade >= 10 && grade <= 12:
		return "high"
	default:
		return ""
	}
}

func inferSemesterEn(sem string) string {
	switch strings.TrimSpace(sem) {
	case "上册", "上册（预初）":
		return "Term 1"
	case "下册":
		return "Term 2"
	case "全一册":
		return "Full Year"
	case "必修第一册", "必修上册":
		return "Compulsory Vol. 1"
	case "必修第二册", "必修下册":
		return "Compulsory Vol. 2"
	case "选择性必修第一册", "选择性必修上册":
		return "Selective Compulsory Vol. 1"
	case "选择性必修第二册", "选择性必修中册":
		return "Selective Compulsory Vol. 2"
	case "选择性必修第三册", "选择性必修下册":
		return "Selective Compulsory Vol. 3"
	default:
		return strings.TrimSpace(sem)
	}
}

// CreateCustomTextbook creates a school-scoped custom textbook under user.SchoolID.
func (s *TextbookService) CreateCustomTextbook(
	ctx context.Context,
	user *auth.AuthUser,
	in CreateCustomTextbookInput,
) (map[string]any, error) {
	if user == nil {
		return nil, apierror.Unauthorized("UNAUTHORIZED", "Authentication required")
	}
	if user.Role != "teacher" && user.Role != "admin" {
		return nil, apierror.Forbidden("FORBIDDEN", "Only teachers and admins can create school-custom textbooks")
	}
	if strings.TrimSpace(user.SchoolID) == "" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "School context is required")
	}

	titleZh := strings.TrimSpace(in.TitleZh)
	if titleZh == "" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "titleZh is required")
	}
	if utf8.RuneCountInString(titleZh) > 120 {
		titleZh = textutil.TruncateRunes(titleZh, 120)
	}

	grade := in.GradeLevel
	if grade < 1 || grade > 12 {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "gradeLevel must be between 1 and 12")
	}

	stage := strings.ToLower(strings.TrimSpace(in.Stage))
	if stage == "" {
		stage = inferTextbookStageFromGrade(grade)
	}
	if stage != "elementary" && stage != "middle" && stage != "high" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "stage must be one of elementary, middle, high")
	}

	schoolSystem := strings.TrimSpace(in.SchoolSystem)
	if schoolSystem == "" {
		if stage == "high" {
			schoolSystem = "unified"
		} else {
			schoolSystem = "6-3"
		}
	}
	if schoolSystem != "6-3" && schoolSystem != "5-4" && schoolSystem != "unified" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "schoolSystem must be 6-3, 5-4, or unified")
	}

	regionCode := strings.TrimSpace(in.RegionCode)
	if regionCode == "" {
		regionCode = "school_custom"
	}

	semester := strings.TrimSpace(in.Semester)
	if semester == "" {
		if stage == "high" {
			semester = "必修第一册"
		} else {
			semester = "上册"
		}
	}
	semesterEn := strings.TrimSpace(in.SemesterEn)
	if semesterEn == "" {
		semesterEn = inferSemesterEn(semester)
	}

	subjCode := strings.ToLower(strings.TrimSpace(in.SubjectCode))
	if subjCode == "" {
		subjCode = "general"
	}
	subjZh := strings.TrimSpace(in.SubjectZh)
	subjEn := strings.TrimSpace(in.SubjectEn)
	if lbl, ok := defaultSubjectLabels[subjCode]; ok {
		if subjZh == "" {
			subjZh = lbl.zh
		}
		if subjEn == "" {
			subjEn = lbl.en
		}
	}
	if subjZh == "" {
		subjZh = subjCode
	}
	if subjEn == "" {
		subjEn = subjZh
	}

	titleEn := strings.TrimSpace(in.TitleEn)
	if titleEn == "" {
		titleEn = titleZh
	}
	edition := strings.TrimSpace(in.EditionName)
	if edition == "" {
		edition = "校本版"
	}
	publisher := strings.TrimSpace(in.Publisher)
	if publisher == "" {
		publisher = "校本自建教材"
	}
	revYear := in.RevisionYear
	if revYear <= 0 {
		revYear = time.Now().UTC().Year()
	}
	stdZh := strings.TrimSpace(in.CurriculumStandardZh)
	if stdZh == "" {
		stdZh = fmt.Sprintf("校本自建教材 · %d年级%s（%s）", grade, subjZh, semester)
	}
	stdEn := strings.TrimSpace(in.CurriculumStandardEn)
	if stdEn == "" {
		stdEn = fmt.Sprintf("School Custom Textbook · Grade %d %s (%s)", grade, subjEn, semesterEn)
	}

	var classID string
	if in.ClassID != nil && strings.TrimSpace(*in.ClassID) != "" {
		classID = strings.TrimSpace(*in.ClassID)
		if s.classRepo != nil {
			owns, err := s.classRepo.IsTeacherOfClass(ctx, user, classID)
			if err != nil {
				return nil, err
			}
			if !owns {
				return nil, apierror.Forbidden("FORBIDDEN", "You do not manage this class")
			}
		}
	}

	tbID := auth.NewID("tb_custom", 10)
	tb, err := s.repo.CreateCustomTextbook(ctx, repository.CreateCustomTextbookRow{
		ID:                   tbID,
		SchoolID:             user.SchoolID,
		CreatedByUserID:      user.ID,
		RegionCode:           regionCode,
		Stage:                stage,
		SchoolSystem:         schoolSystem,
		GradeLevel:           grade,
		Semester:             semester,
		SemesterEn:           semesterEn,
		SubjectCode:          subjCode,
		SubjectZh:            subjZh,
		SubjectEn:            subjEn,
		TitleZh:              titleZh,
		TitleEn:              titleEn,
		EditionName:          edition,
		Publisher:            publisher,
		RevisionYear:         revYear,
		CurriculumStandardZh: stdZh,
		CurriculumStandardEn: stdEn,
		CoverAccent:          "custom",
		RevisionLabel:        "校本自建",
	})
	if err != nil {
		return nil, err
	}

	addToShelf := true
	if in.AddToWorkbench != nil {
		addToShelf = *in.AddToWorkbench
	}
	if addToShelf {
		_, _ = s.repo.UpsertUserShelfTextbooks(ctx, user, []string{tb.ID}, "校本自建教材")
	}

	var binding *repository.TextbookBinding
	if classID != "" {
		binding, _ = s.repo.UpsertBinding(ctx, user, classID, tb.ID, subjCode, "校本自建教材绑定")
	}

	return map[string]any{
		"textbook": tb,
		"binding":  binding,
	}, nil
}

type customChapterStore interface {
	GetTextbookOwnership(ctx context.Context, textbookID string) (*string, *string, error)
	ListTextbookChapterIDs(ctx context.Context, textbookID string) (map[string]struct{}, error)
	ReplaceTextbookChaptersAndSyncKG(ctx context.Context, textbookID string, rows []repository.TextbookChapterUpsertRow) ([]repository.TextbookChapter, error)
	RecomputeDocumentChunkChapters(ctx context.Context, schoolID, textbookID string, resolve func(pageNumber int) *string) (int, error)
	GetTextbookDetailForSchool(ctx context.Context, schoolID, textbookID string) (*repository.TextbookItem, []repository.TextbookChapter, []repository.TextbookChapter, error)
}

func (s *TextbookService) effectiveCustomChapterStore() customChapterStore {
	if s != nil && s.customChapterStore != nil {
		return s.customChapterStore
	}
	if s != nil && s.repo != nil {
		return s.repo
	}
	return nil
}

// UpdateTextbookChapters updates chapters for a school-owned custom textbook,
// syncs knowledge_nodes (kn_<chapter_id>) + knowledge_edges, and recomputes chunk chapter_id assignments.
func (s *TextbookService) UpdateTextbookChapters(
	ctx context.Context,
	user *auth.AuthUser,
	textbookID string,
	in UpdateTextbookChaptersInput,
) (map[string]any, error) {
	if user == nil {
		return nil, apierror.Unauthorized("UNAUTHORIZED", "Authentication required")
	}
	if user.Role != "teacher" && user.Role != "admin" {
		return nil, apierror.Forbidden("FORBIDDEN", "Only teachers and admins can edit textbook chapters")
	}
	tid := strings.TrimSpace(textbookID)
	if tid == "" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "textbookId is required")
	}
	if len(in.Chapters) == 0 {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "At least one chapter is required")
	}
	store := s.effectiveCustomChapterStore()
	if store == nil {
		return nil, apierror.ServiceUnavailable("DB_UNAVAILABLE", "Database is not available")
	}

	ownerSchoolID, _, err := store.GetTextbookOwnership(ctx, tid)
	if err != nil {
		return nil, err
	}
	if ownerSchoolID == nil || strings.TrimSpace(*ownerSchoolID) == "" {
		return nil, apierror.Forbidden("FORBIDDEN", "Built-in textbook chapters cannot be modified")
	}
	if strings.TrimSpace(*ownerSchoolID) != strings.TrimSpace(user.SchoolID) {
		return nil, apierror.NotFound("NOT_FOUND", "Textbook not found")
	}

	existingChapterIDs, err := store.ListTextbookChapterIDs(ctx, tid)
	if err != nil {
		return nil, err
	}

	rows, err := normalizeChapterDraftInputs(tid, in.Chapters, existingChapterIDs)
	if err != nil {
		return nil, err
	}
	if len(rows) == 0 {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "At least one chapter with a non-empty titleZh is required")
	}

	flat, err := store.ReplaceTextbookChaptersAndSyncKG(ctx, tid, rows)
	if err != nil {
		return nil, err
	}

	reassignedChunks, err := store.RecomputeDocumentChunkChapters(ctx, user.SchoolID, tid, func(pageNumber int) *string {
		ch := ResolveChapterForPage(flat, pageNumber)
		if ch == nil {
			return nil
		}
		idCopy := ch.ID
		return &idCopy
	})
	if err != nil {
		return nil, err
	}

	tb, tree, flatReloaded, err := store.GetTextbookDetailForSchool(ctx, user.SchoolID, tid)
	if err != nil {
		return nil, err
	}
	return map[string]any{
		"textbook":         tb,
		"chapters":         tree,
		"flatChapters":     flatReloaded,
		"reassignedChunks": reassignedChunks,
	}, nil
}

// DeleteCustomTextbook deletes a school-owned custom textbook (creator or school admin).
func (s *TextbookService) DeleteCustomTextbook(ctx context.Context, user *auth.AuthUser, textbookID string) error {
	if user == nil {
		return apierror.Unauthorized("UNAUTHORIZED", "Authentication required")
	}
	if user.Role != "teacher" && user.Role != "admin" {
		return apierror.Forbidden("FORBIDDEN", "Only teachers and admins can delete custom textbooks")
	}
	tid := strings.TrimSpace(textbookID)
	if tid == "" {
		return apierror.BadRequest("VALIDATION_ERROR", "textbookId is required")
	}

	store := s.effectiveCustomDeleteStore()
	if store == nil {
		return apierror.Internal("Textbook repository is not configured")
	}
	ownerSchoolID, createdBy, err := store.GetTextbookOwnership(ctx, tid)
	if err != nil {
		return err
	}
	if ownerSchoolID == nil || strings.TrimSpace(*ownerSchoolID) == "" {
		return apierror.Forbidden("FORBIDDEN", "Built-in textbooks cannot be deleted")
	}
	if strings.TrimSpace(*ownerSchoolID) != strings.TrimSpace(user.SchoolID) {
		return apierror.NotFound("NOT_FOUND", "Custom textbook not found")
	}
	if user.Role != "admin" && createdBy != nil && strings.TrimSpace(*createdBy) != "" && strings.TrimSpace(*createdBy) != user.ID {
		return apierror.Forbidden("FORBIDDEN", "Only the creator or school admin can delete this custom textbook")
	}
	var beforeSnap map[string]any
	if s.auditSvc != nil {
		if snap, snapErr := store.GetCustomTextbookAuditSnapshot(ctx, tid); snapErr == nil && len(snap) > 0 {
			beforeSnap = snap
		} else {
			beforeSnap = map[string]any{
				"textbookId": tid,
				"schoolId":   strings.TrimSpace(*ownerSchoolID),
			}
			if createdBy != nil && strings.TrimSpace(*createdBy) != "" {
				beforeSnap["createdByUserId"] = strings.TrimSpace(*createdBy)
			}
		}
	}
	if err := store.DeleteCustomTextbook(ctx, user.SchoolID, tid); err != nil {
		return err
	}
	if s.auditSvc != nil {
		if auditErr := s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:       user.SchoolID,
			ActorID:        user.ID,
			ActorRole:      user.Role,
			Action:         "textbook.custom.delete",
			ResourceType:   "custom_textbook",
			ResourceID:     tid,
			BeforeSnapshot: beforeSnap,
			AfterSnapshot: map[string]any{
				"deleted":    true,
				"textbookId": tid,
			},
		}); auditErr != nil {
			return auditErr
		}
	}
	return nil
}

func normalizeChapterDraftInputs(
	textbookID string,
	drafts []ChapterDraftInput,
	allowedExistingIDs map[string]struct{},
) ([]repository.TextbookChapterUpsertRow, error) {
	type preparedDraft struct {
		draft    ChapterDraftInput
		origIdx  int
		id       string
		titleZh  string
		nodeType string
		rawPID   string
	}

	prepared := make([]preparedDraft, 0, len(drafts))
	seenClientIDs := make(map[string]struct{}, len(drafts))
	batchUnitIDs := make(map[string]struct{}, len(drafts))
	hasUnit := false

	// Pass 1: validate client-supplied chapter IDs against the target textbook's whitelist,
	// generate server-side IDs for new chapters, and collect all valid unit IDs in this batch.
	for i, d := range drafts {
		clientID := strings.TrimSpace(d.ID)
		if clientID != "" {
			if _, ok := allowedExistingIDs[clientID]; !ok {
				return nil, apierror.Forbidden("FORBIDDEN", "Chapter does not belong to this textbook")
			}
			if _, dup := seenClientIDs[clientID]; dup {
				return nil, apierror.BadRequest("VALIDATION_ERROR", "Duplicate chapter id in request")
			}
			seenClientIDs[clientID] = struct{}{}
		}

		rawPID := ""
		if d.ParentID != nil {
			rawPID = strings.TrimSpace(*d.ParentID)
		}

		titleZh := strings.TrimSpace(d.TitleZh)
		if titleZh == "" {
			continue
		}
		if utf8.RuneCountInString(titleZh) > 120 {
			titleZh = textutil.TruncateRunes(titleZh, 120)
		}

		id := clientID
		if id == "" {
			id = auth.NewID("ch", 10)
		}

		nodeType := strings.ToLower(strings.TrimSpace(d.NodeType))
		if nodeType != "section" {
			nodeType = "unit"
		}
		if nodeType == "section" && rawPID == "" && !hasUnit {
			nodeType = "unit"
		}
		if nodeType == "unit" {
			batchUnitIDs[id] = struct{}{}
			hasUnit = true
		}

		prepared = append(prepared, preparedDraft{
			draft:    d,
			origIdx:  i,
			id:       id,
			titleZh:  titleZh,
			nodeType: nodeType,
			rawPID:   rawPID,
		})
	}

	// Pass 2: validate explicit ParentID references against current-batch unit IDs and build rows.
	rows := make([]repository.TextbookChapterUpsertRow, 0, len(prepared))
	var currentUnitID string

	for _, item := range prepared {
		d := item.draft
		nodeType := item.nodeType

		var parentID *string
		if nodeType == "unit" {
			if item.rawPID != "" {
				return nil, apierror.Forbidden("FORBIDDEN", "Parent chapter does not belong to this textbook")
			}
			currentUnitID = item.id
		} else {
			if item.rawPID != "" {
				if item.rawPID == item.id {
					return nil, apierror.Forbidden("FORBIDDEN", "Parent chapter does not belong to this textbook")
				}
				if _, ok := batchUnitIDs[item.rawPID]; !ok {
					return nil, apierror.Forbidden("FORBIDDEN", "Parent chapter does not belong to this textbook")
				}
				pid := item.rawPID
				parentID = &pid
			} else if currentUnitID != "" {
				pid := currentUnitID
				parentID = &pid
			} else {
				nodeType = "unit"
				currentUnitID = item.id
			}
		}

		var sp, ep *int
		if d.StartPage != nil && *d.StartPage > 0 {
			v := *d.StartPage
			sp = &v
		}
		if d.EndPage != nil && *d.EndPage > 0 {
			v := *d.EndPage
			ep = &v
		}
		if sp != nil && ep != nil && *ep < *sp {
			v := *sp
			ep = &v
		}

		titleEn := strings.TrimSpace(d.TitleEn)
		if titleEn == "" {
			titleEn = item.titleZh
		}
		kp := d.KeyPoints
		if kp == nil {
			kp = make([]string, 0)
		}

		rows = append(rows, repository.TextbookChapterUpsertRow{
			ID:                 item.id,
			ParentID:           parentID,
			SortOrder:          (item.origIdx + 1) * 10,
			NodeType:           nodeType,
			Code:               strings.TrimSpace(d.Code),
			TitleZh:            item.titleZh,
			TitleEn:            titleEn,
			LearningObjectives: strings.TrimSpace(d.LearningObjectives),
			KeyPoints:          kp,
			CurriculumStandard: strings.TrimSpace(d.CurriculumStandard),
			StartPage:          sp,
			EndPage:            ep,
		})
	}

	// Infer missing end_page from next sibling start_page - 1 when start_page is present.
	for i := range rows {
		if rows[i].StartPage == nil || *rows[i].StartPage <= 0 {
			continue
		}
		if rows[i].EndPage != nil && *rows[i].EndPage >= *rows[i].StartPage {
			continue
		}
		for j := i + 1; j < len(rows); j++ {
			if rows[j].StartPage != nil && *rows[j].StartPage > *rows[i].StartPage {
				sameScope := (rows[i].ParentID == nil && rows[j].ParentID == nil) ||
					(rows[i].ParentID != nil && rows[j].ParentID != nil && *rows[i].ParentID == *rows[j].ParentID)
				if sameScope {
					ep := max(*rows[i].StartPage, *rows[j].StartPage-1)
					rows[i].EndPage = &ep
					break
				}
			}
		}
		if rows[i].EndPage == nil {
			v := *rows[i].StartPage
			rows[i].EndPage = &v
		}
	}

	_ = textbookID
	return rows, nil
}

// ==================== Outline Extraction, Chapter Normalization & Chunk Chapter Alignment ====================

var (
	reZhUnitHeading    = regexp.MustCompile(`^(第[一二三四五六七八九十百千万0-9]+[章单元篇部分][\s：:·._-]*.*)$`)
	reZhSectionHeading = regexp.MustCompile(`^(第[一二三四五六七八九十百千万0-9]+[节课讲][\s：:·._-]*.*)$`)
	reEnUnitHeading    = regexp.MustCompile(`(?i)^((?:Unit|Chapter|Module|Part)\s+\d+[\s:.\-]*.*)$`)
	reNumSection       = regexp.MustCompile(`^(\d+\.\d+(?:\.\d+)?\s+.+)$`)
	reTrailingPageNum  = regexp.MustCompile(`[\s.·…\-—]+(\d{1,4})\s*$`)
)

// ExtractOutlineHeuristicFromChunks scans the first 10 pages of parsed chunks for chapter/unit/section
// headings (supporting Chinese/English TOC lines with optional trailing page numbers).
// When no structured headings can be detected (e.g. scanned PDF without bookmarks), it degrades gracefully
// to a single default chapter covering the full document so upload and reader opening are never blocked.
func ExtractOutlineHeuristicFromChunks(chunks []PreparsedChunkInput, fallbackTitle string, totalPages int) []DocumentOutlineItem {
	outline, _ := ExtractOutlineHeuristicWithFallback(chunks, fallbackTitle, totalPages)
	return outline
}

// ExtractOutlineHeuristicWithFallback returns both the extracted outline and whether it fell back
// to a single default chapter (e.g. for scanned PDFs without extractable text or TOC headings).
func ExtractOutlineHeuristicWithFallback(chunks []PreparsedChunkInput, fallbackTitle string, totalPages int) ([]DocumentOutlineItem, bool) {
	if totalPages <= 0 {
		totalPages = max(len(chunks), 1)
	}
	outline := make([]DocumentOutlineItem, 0)
	seen := make(map[string]struct{})

	for idx, ch := range chunks {
		pn := ch.PageNumber
		if pn <= 0 {
			pn = idx + 1
		}
		if pn > 10 && idx >= 10 {
			break
		}
		text := ch.Heading + "\n" + ch.Content
		for rawLine := range strings.SplitSeq(text, "\n") {
			line := strings.TrimSpace(rawLine)
			if line == "" {
				continue
			}
			rCount := utf8.RuneCountInString(line)
			if rCount < 3 || rCount > 80 {
				continue
			}

			level := -1
			if reZhUnitHeading.MatchString(line) || reEnUnitHeading.MatchString(line) {
				level = 0
			} else if reZhSectionHeading.MatchString(line) || reNumSection.MatchString(line) {
				level = 1
			}
			if level < 0 {
				continue
			}

			targetPage := pn
			title := line
			if m := reTrailingPageNum.FindStringSubmatch(line); len(m) == 2 {
				if parsedPage, err := strconv.Atoi(m[1]); err == nil && parsedPage >= 1 && parsedPage <= max(totalPages, 2000) {
					targetPage = parsedPage
					title = strings.TrimSpace(reTrailingPageNum.ReplaceAllString(line, ""))
				}
			}
			title = strings.TrimSpace(strings.TrimRight(title, ".·…-—"))
			if utf8.RuneCountInString(title) < 2 {
				continue
			}
			norm := NormalizeKnowledgePointName(title)
			if norm == "" {
				continue
			}
			if _, dup := seen[norm]; dup {
				continue
			}
			seen[norm] = struct{}{}
			outline = append(outline, DocumentOutlineItem{
				Title:      textutil.TruncateRunes(title, 100),
				PageNumber: targetPage,
				Level:      level,
			})
			if len(outline) >= 60 {
				break
			}
		}
		if len(outline) >= 60 {
			break
		}
	}

	if len(outline) == 0 {
		title := strings.TrimSpace(fallbackTitle)
		if title == "" {
			title = "全书正文"
		}
		outline = append(outline, DocumentOutlineItem{
			Title:      textutil.TruncateRunes(title, 100),
			PageNumber: 1,
			Level:      0,
		})
		return outline, true
	}
	return outline, false
}

// ResolveTextbookParseOutline distinguishes bookmark outlines, heuristic TOC outlines,
// and single-chapter fallback outlines (common on image-only scanned PDFs).
func ResolveTextbookParseOutline(
	parsedOutline []DocumentOutlineItem,
	chunks []PreparsedChunkInput,
	fallbackTitle string,
	totalPages int,
) (outline []DocumentOutlineItem, outlineSource string, outlineFallback bool) {
	if len(parsedOutline) > 0 {
		return parsedOutline, "bookmark", false
	}
	heuristic, usedFallback := ExtractOutlineHeuristicWithFallback(chunks, fallbackTitle, totalPages)
	if usedFallback {
		return heuristic, "fallback", true
	}
	return heuristic, "heuristic", false
}

var reLeadingCodeSplit = regexp.MustCompile(`^((?:第[一二三四五六七八九十百千万0-9]+[章单元节课讲篇部分])|(?:(?:Unit|Chapter|Module|Lesson)\s+\d+)|(?:\d+(?:\.\d+)+))[\s：:·._-]*(.*)$`)

func splitChapterCodeAndTitle(raw string) (code, title string) {
	cleaned := strings.TrimSpace(raw)
	if m := reLeadingCodeSplit.FindStringSubmatch(cleaned); len(m) == 3 {
		c := strings.TrimSpace(m[1])
		t := strings.TrimSpace(m[2])
		if t != "" {
			return c, t
		}
		return c, c
	}
	return "", cleaned
}

// NormalizeOutlineToChapters converts a parsed PDF outline into a two-level (unit/section)
// chapter tree with deterministic chapter IDs and inferred start_page / end_page boundaries.
func NormalizeOutlineToChapters(textbookID string, outline []DocumentOutlineItem, totalPages int) []repository.TextbookChapterUpsertRow {
	if len(outline) == 0 {
		return nil
	}
	if totalPages <= 0 {
		totalPages = 1
	}

	// Sanitize textbookID prefix for deterministic chapter IDs so re-parsing is idempotent.
	idPrefix := strings.TrimSpace(textbookID)
	if len(idPrefix) > 28 {
		idPrefix = idPrefix[:28]
	}
	if idPrefix == "" {
		idPrefix = "custom"
	}

	rows := make([]repository.TextbookChapterUpsertRow, 0, len(outline))
	unitIdx := 0
	secIdx := 0
	var currentUnitID string

	for i, item := range outline {
		rawTitle := strings.TrimSpace(item.Title)
		if rawTitle == "" {
			continue
		}
		code, titleZh := splitChapterCodeAndTitle(rawTitle)
		if utf8.RuneCountInString(titleZh) > 120 {
			titleZh = textutil.TruncateRunes(titleZh, 120)
		}

		nodeType := "unit"
		var parentID *string
		var chID string
		if item.Level > 0 && currentUnitID != "" {
			nodeType = "section"
			secIdx++
			pid := currentUnitID
			parentID = &pid
			chID = fmt.Sprintf("ch_%s_u%d_s%d", idPrefix, unitIdx, secIdx)
		} else {
			unitIdx++
			secIdx = 0
			chID = fmt.Sprintf("ch_%s_u%d", idPrefix, unitIdx)
			currentUnitID = chID
		}

		sp := item.PageNumber
		if sp <= 0 {
			sp = 1
		}
		if sp > totalPages {
			totalPages = sp
		}
		spVal := sp

		rows = append(rows, repository.TextbookChapterUpsertRow{
			ID:        chID,
			ParentID:  parentID,
			SortOrder: (i + 1) * 10,
			NodeType:  nodeType,
			Code:      code,
			TitleZh:   titleZh,
			TitleEn:   titleZh,
			KeyPoints: make([]string, 0),
			StartPage: &spVal,
		})
	}

	// Infer end_page for each chapter based on the next chapter in the same scope (or totalPages).
	for i := range rows {
		if rows[i].StartPage == nil {
			continue
		}
		nextStart := totalPages + 1
		for j := i + 1; j < len(rows); j++ {
			if rows[j].StartPage == nil || *rows[j].StartPage <= *rows[i].StartPage {
				continue
			}
			if rows[j].ParentID == nil || (rows[i].ParentID != nil && *rows[i].ParentID == *rows[j].ParentID) {
				nextStart = *rows[j].StartPage
				break
			}
		}
		ep := max(*rows[i].StartPage, nextStart-1)
		rows[i].EndPage = &ep
	}

	return rows
}

// AssignChapterIDsToChunkRows aligns chapters with extracted page texts via AlignChaptersWithPDFPages
// and assigns chapter_id on each chunk row via ResolveChapterForPage whenever explicitChapterID is nil/empty.
func AssignChapterIDsToChunkRows(
	chunkRows []documentChunkInsertRow,
	chapters []repository.TextbookChapter,
	explicitChapterID *string,
) []repository.TextbookChapter {
	if len(chunkRows) == 0 || len(chapters) == 0 {
		return chapters
	}
	if explicitChapterID != nil && strings.TrimSpace(*explicitChapterID) != "" {
		cid := strings.TrimSpace(*explicitChapterID)
		for i := range chunkRows {
			idCopy := cid
			chunkRows[i].ChapterID = &idCopy
		}
		return chapters
	}

	// Build lightweight PDFExtractedPage slice from chunkRows so AlignChaptersWithPDFPages can refine page ranges.
	pageTextByNum := make(map[int]*strings.Builder)
	pageNums := make([]int, 0, len(chunkRows))
	for _, row := range chunkRows {
		if row.PageNumber <= 0 {
			continue
		}
		sb, ok := pageTextByNum[row.PageNumber]
		if !ok {
			sb = &strings.Builder{}
			pageTextByNum[row.PageNumber] = sb
			pageNums = append(pageNums, row.PageNumber)
		}
		if row.Heading != "" {
			sb.WriteString(row.Heading)
			sb.WriteByte(' ')
		}
		if row.Content != "" {
			sb.WriteString(row.Content)
			sb.WriteByte(' ')
		}
	}
	pages := make([]PDFExtractedPage, 0, len(pageNums))
	for _, pn := range pageNums {
		pages = append(pages, PDFExtractedPage{
			PageNumber: pn,
			Text:       pageTextByNum[pn].String(),
		})
	}

	aligned := AlignChaptersWithPDFPages(chapters, pages)
	for i := range chunkRows {
		ch := ResolveChapterForPage(aligned, chunkRows[i].PageNumber)
		if ch != nil && strings.TrimSpace(ch.ID) != "" {
			idCopy := ch.ID
			chunkRows[i].ChapterID = &idCopy
		}
	}
	return aligned
}
