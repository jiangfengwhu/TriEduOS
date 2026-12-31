package service

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/storage"
)

type documentReadStore interface {
	GetDocumentByID(ctx context.Context, docID string) (*repository.TextbookDocumentItem, error)
	ListDocumentChunks(ctx context.Context, docID string) ([]repository.DocumentChunkItem, error)
	ListDocumentChunksFiltered(ctx context.Context, docID string, q repository.DocumentChunksQuery) ([]repository.DocumentChunkItem, error)
	CountDocumentChunks(ctx context.Context, docID string, q repository.DocumentChunksQuery) (int, error)
	ListDocumentAnnotations(ctx context.Context, docID string, user *auth.AuthUser) ([]repository.DocumentAnnotationItem, error)
}

type textbookBindingDeleteStore interface {
	DeleteBinding(ctx context.Context, bindingID string) (string, string, error)
	GetBindingAuditSnapshot(ctx context.Context, bindingID string) (map[string]any, error)
	ExecDeleteBinding(ctx context.Context, bindingID string) error
}

type customTextbookDeleteStore interface {
	GetTextbookOwnership(ctx context.Context, textbookID string) (*string, *string, error)
	GetCustomTextbookAuditSnapshot(ctx context.Context, textbookID string) (map[string]any, error)
	DeleteCustomTextbook(ctx context.Context, schoolID, textbookID string) error
}

type textbookClassAccess interface {
	IsTeacherOfClass(ctx context.Context, user *auth.AuthUser, classID string) (bool, error)
}

type TextbookService struct {
	repo                  *repository.TextbookRepository
	docReadStore          documentReadStore
	customChapterStore    customChapterStore
	bindingDeleteStore    textbookBindingDeleteStore
	customDeleteStore     customTextbookDeleteStore
	classRepo             *repository.ClassRepository
	classAccess           textbookClassAccess
	store                 storage.Store
	mistakeIngestor       MistakeIngestor
	attachmentFinder      attachmentBindingFinder
	pdfSourceFinder       textbookPDFSourceFinder
	auditSvc              *AuditService
	pdfHTTPClient    *http.Client
	gdriveBaseURL    string
	pdfMirrorBaseURL string
	warmupMu              sync.Mutex
	warmupInFlight        map[string]struct{}
	indexMu               sync.Mutex
	indexInFlight         map[string]struct{}
	indexPending          map[string][]builtinDocTarget
	extractPDFTextPagesFn func(data []byte, maxPages int) PDFExtractionResult
	recorderMu            sync.RWMutex
	errorRecorder         observability.ErrorRecorder
}

func (s *TextbookService) effectiveDocReadStore() documentReadStore {
	if s != nil && s.docReadStore != nil {
		return s.docReadStore
	}
	if s != nil && s.repo != nil {
		return s.repo
	}
	return nil
}

// SetErrorRecorder attaches an optional observability.ErrorRecorder for background
// goroutine panic persistence.
func (s *TextbookService) SetErrorRecorder(recorder observability.ErrorRecorder) {
	if s == nil {
		return
	}
	s.recorderMu.Lock()
	s.errorRecorder = recorder
	s.recorderMu.Unlock()
}

// SetMistakeIngestor attaches the unified mistake auto-ingest service.
func (s *TextbookService) SetMistakeIngestor(ingestor MistakeIngestor) {
	if s == nil {
		return
	}
	s.mistakeIngestor = ingestor
}

// SetAuditService attaches the school-scoped security audit service.
func (s *TextbookService) SetAuditService(auditSvc *AuditService) {
	if s == nil {
		return
	}
	s.auditSvc = auditSvc
}

func (s *TextbookService) effectiveBindingDeleteStore() textbookBindingDeleteStore {
	if s != nil && s.bindingDeleteStore != nil {
		return s.bindingDeleteStore
	}
	if s != nil && s.repo != nil {
		return s.repo
	}
	return nil
}

func (s *TextbookService) effectiveCustomDeleteStore() customTextbookDeleteStore {
	if s != nil && s.customDeleteStore != nil {
		return s.customDeleteStore
	}
	if s != nil && s.repo != nil {
		return s.repo
	}
	return nil
}

func (s *TextbookService) effectiveClassAccess() textbookClassAccess {
	if s != nil && s.classAccess != nil {
		return s.classAccess
	}
	if s != nil && s.classRepo != nil {
		return s.classRepo
	}
	return nil
}

func (s *TextbookService) getErrorRecorder() observability.ErrorRecorder {
	if s != nil {
		s.recorderMu.RLock()
		rec := s.errorRecorder
		s.recorderMu.RUnlock()
		if rec != nil {
			return rec
		}
	}
	return observability.DefaultErrorRecorder()
}

func (s *TextbookService) attachmentBindingFinder() attachmentBindingFinder {
	if s != nil && s.attachmentFinder != nil {
		return s.attachmentFinder
	}
	if s != nil && s.repo != nil && s.repo.Pool() != nil {
		return repository.NewStorageAuthRepository(s.repo.Pool())
	}
	return nil
}

func NewTextbookService(repo *repository.TextbookRepository, classRepo *repository.ClassRepository, store storage.Store) *TextbookService {
	return &TextbookService{
		repo:           repo,
		classRepo:      classRepo,
		store:          store,
		warmupInFlight: make(map[string]struct{}),
		indexInFlight:  make(map[string]struct{}),
		indexPending:   make(map[string][]builtinDocTarget),
	}
}

// ==================== Regions, Textbooks & Bindings ====================

func (s *TextbookService) ListRegionsForSchool(ctx context.Context, schoolID string) ([]repository.CurriculumRegion, error) {
	return s.repo.ListRegionsForSchool(ctx, schoolID)
}

func (s *TextbookService) ListTextbooks(ctx context.Context, f repository.TextbookFilter) ([]repository.TextbookItem, map[string]any, error) {
	return s.repo.ListTextbooks(ctx, f)
}

func (s *TextbookService) GetTextbookDetail(ctx context.Context, id string) (map[string]any, error) {
	tb, tree, flat, err := s.repo.GetTextbookDetail(ctx, id)
	if err != nil {
		return nil, err
	}
	return map[string]any{
		"textbook":     tb,
		"chapters":     tree,
		"flatChapters": flat,
	}, nil
}

func (s *TextbookService) GetTextbookDetailForSchool(ctx context.Context, schoolID, id string) (map[string]any, error) {
	tb, tree, flat, err := s.repo.GetTextbookDetailForSchool(ctx, schoolID, id)
	if err != nil {
		return nil, err
	}
	return map[string]any{
		"textbook":     tb,
		"chapters":     tree,
		"flatChapters": flat,
	}, nil
}

func (s *TextbookService) ListBindings(ctx context.Context, user *auth.AuthUser, classID, studentID string) ([]repository.TextbookBinding, error) {
	if user == nil {
		return nil, apierror.Unauthorized("UNAUTHORIZED", "Authentication required")
	}
	classID = strings.TrimSpace(classID)
	studentID = strings.TrimSpace(studentID)

	var classIDs []string
	if classID != "" {
		ok, err := s.classRepo.CanReadClass(ctx, user, classID)
		if err != nil {
			return nil, err
		}
		if !ok {
			return nil, apierror.Forbidden("FORBIDDEN", "You do not have access to this class")
		}
		classIDs = []string{classID}
	} else if studentID != "" {
		allowed, err := s.canReadStudentBindings(ctx, user, studentID)
		if err != nil {
			return nil, err
		}
		if !allowed {
			return nil, apierror.Forbidden("FORBIDDEN", "You do not have access to this student's textbook bindings")
		}
		rows, err := s.repo.Pool().Query(
			ctx,
			`SELECT DISTINCT ce.class_id
			 FROM class_enrollments ce
			 JOIN grades_classes gc ON gc.id = ce.class_id
			 WHERE ce.student_user_id = $1 AND gc.school_id = $2`,
			studentID, user.SchoolID,
		)
		if err != nil {
			return nil, apierror.Internal("Failed to load student classes")
		}
		for rows.Next() {
			var cid string
			if rows.Scan(&cid) == nil {
				classIDs = append(classIDs, cid)
			}
		}
		rows.Close()
		if len(classIDs) == 0 {
			return make([]repository.TextbookBinding, 0), nil
		}
	} else if user.Role == "student" {
		rows, err := s.repo.Pool().Query(
			ctx,
			`SELECT DISTINCT ce.class_id
			 FROM class_enrollments ce
			 JOIN grades_classes gc ON gc.id = ce.class_id
			 WHERE ce.student_user_id = $1 AND gc.school_id = $2`,
			user.ID, user.SchoolID,
		)
		if err != nil {
			return nil, apierror.Internal("Failed to load student classes")
		}
		for rows.Next() {
			var cid string
			if rows.Scan(&cid) == nil {
				classIDs = append(classIDs, cid)
			}
		}
		rows.Close()
		if len(classIDs) == 0 {
			return make([]repository.TextbookBinding, 0), nil
		}
	} else if user.Role == "parent" {
		rows, err := s.repo.Pool().Query(
			ctx,
			`SELECT DISTINCT ce.class_id
			 FROM parent_student_links psl
			 JOIN class_enrollments ce ON ce.student_user_id = psl.student_user_id
			 JOIN grades_classes gc ON gc.id = ce.class_id
			 WHERE psl.parent_user_id = $1 AND gc.school_id = $2`,
			user.ID, user.SchoolID,
		)
		if err != nil {
			return nil, apierror.Internal("Failed to load bound children classes")
		}
		for rows.Next() {
			var cid string
			if rows.Scan(&cid) == nil {
				classIDs = append(classIDs, cid)
			}
		}
		rows.Close()
		if len(classIDs) == 0 {
			return make([]repository.TextbookBinding, 0), nil
		}
	} else if user.Role == "teacher" {
		rows, err := s.repo.Pool().Query(
			ctx,
			`SELECT DISTINCT gc.id
			 FROM grades_classes gc
			 LEFT JOIN class_teachers ct ON ct.class_id = gc.id
			 WHERE gc.school_id = $1
			   AND (gc.homeroom_teacher_id = $2 OR ct.teacher_user_id = $2)`,
			user.SchoolID, user.ID,
		)
		if err != nil {
			return nil, apierror.Internal("Failed to load teacher classes")
		}
		for rows.Next() {
			var cid string
			if rows.Scan(&cid) == nil {
				classIDs = append(classIDs, cid)
			}
		}
		rows.Close()
		if len(classIDs) == 0 {
			return make([]repository.TextbookBinding, 0), nil
		}
	}
	return s.repo.ListBindings(ctx, user.SchoolID, classIDs)
}

// ==================== Role-Converged Textbook Workbench ====================

type WorkbenchBindingSummary struct {
	BindingID   string `json:"bindingId"`
	ClassID     string `json:"classId"`
	ClassName   string `json:"className"`
	ClassNameEn string `json:"classNameEn"`
	SubjectCode string `json:"subjectCode"`
}

type WorkbenchTextbookItem struct {
	Textbook         repository.TextbookItem   `json:"textbook"`
	Sources          []string                  `json:"sources"`
	ShelfID          *string                   `json:"shelfId,omitempty"`
	Bindings         []WorkbenchBindingSummary `json:"bindings"`
	UploadedDocCount int                       `json:"uploadedDocCount"`
	UpdatedAt        string                    `json:"updatedAt"`
}

type AddWorkbenchTextbooksInput struct {
	TextbookID  string   `json:"textbookId"`
	TextbookIDs []string `json:"textbookIds"`
	Note        string   `json:"note"`
}

func appendUniqueSource(sources []string, src string) []string {
	if slices.Contains(sources, src) {
		return sources
	}
	return append(sources, src)
}

func (s *TextbookService) ListWorkbenchTextbooks(ctx context.Context, user *auth.AuthUser, studentID string) ([]WorkbenchTextbookItem, error) {
	if user == nil {
		return nil, apierror.Unauthorized("UNAUTHORIZED", "Authentication required")
	}
	studentID = strings.TrimSpace(studentID)

	bindings, err := s.ListBindings(ctx, user, "", studentID)
	if err != nil {
		return nil, err
	}

	ownShelf, err := s.repo.ListUserShelfTextbooks(ctx, user.SchoolID, []string{user.ID})
	if err != nil {
		return nil, err
	}

	var childShelf []repository.UserTextbookShelfItem
	if user.Role == "parent" {
		var childIDs []string
		if studentID != "" {
			// Authorization was already verified by ListBindings above.
			childIDs = []string{studentID}
		} else {
			rows, qErr := s.repo.Pool().Query(
				ctx,
				`SELECT DISTINCT psl.student_user_id
				 FROM parent_student_links psl
				 JOIN users u ON u.id = psl.student_user_id
				 WHERE psl.parent_user_id = $1 AND u.school_id = $2`,
				user.ID, user.SchoolID,
			)
			if qErr != nil {
				return nil, apierror.Internal("Failed to load bound children")
			}
			for rows.Next() {
				var sid string
				if rows.Scan(&sid) == nil {
					childIDs = append(childIDs, sid)
				}
			}
			rows.Close()
		}
		if len(childIDs) > 0 {
			childShelf, err = s.repo.ListUserShelfTextbooks(ctx, user.SchoolID, childIDs)
			if err != nil {
				return nil, err
			}
		}
	}

	var uploadedDocs []repository.UploadedTextbookSummary
	if user.Role == "teacher" || user.Role == "admin" {
		uploadedDocs, err = s.repo.ListUploadedDocTextbooks(ctx, user.SchoolID, user.ID)
		if err != nil {
			return nil, err
		}
	}

	byID := make(map[string]*WorkbenchTextbookItem)
	ensure := func(tb repository.TextbookItem, updatedAt string) *WorkbenchTextbookItem {
		if existing, ok := byID[tb.ID]; ok {
			if updatedAt > existing.UpdatedAt {
				existing.UpdatedAt = updatedAt
			}
			return existing
		}
		item := &WorkbenchTextbookItem{
			Textbook:  tb,
			Sources:   make([]string, 0, 2),
			Bindings:  make([]WorkbenchBindingSummary, 0),
			UpdatedAt: updatedAt,
		}
		byID[tb.ID] = item
		return item
	}

	for _, b := range bindings {
		it := ensure(b.Textbook, b.UpdatedAt)
		it.Sources = appendUniqueSource(it.Sources, "class_binding")
		it.Bindings = append(it.Bindings, WorkbenchBindingSummary{
			BindingID:   b.ID,
			ClassID:     b.ClassID,
			ClassName:   b.ClassName,
			ClassNameEn: b.ClassNameEn,
			SubjectCode: b.SubjectCode,
		})
	}

	for _, sh := range ownShelf {
		it := ensure(sh.Textbook, sh.UpdatedAt)
		it.Sources = appendUniqueSource(it.Sources, "shelf")
		idCopy := sh.ID
		it.ShelfID = &idCopy
	}

	for _, csh := range childShelf {
		it := ensure(csh.Textbook, csh.UpdatedAt)
		it.Sources = appendUniqueSource(it.Sources, "child_shelf")
	}

	for _, up := range uploadedDocs {
		it := ensure(up.Textbook, up.UpdatedAt)
		it.Sources = appendUniqueSource(it.Sources, "uploaded")
		it.UploadedDocCount = up.DocCount
	}

	result := make([]WorkbenchTextbookItem, 0, len(byID))
	for _, it := range byID {
		result = append(result, *it)
	}
	slices.SortFunc(result, func(a, b WorkbenchTextbookItem) int {
		if c := cmp.Compare(b.UpdatedAt, a.UpdatedAt); c != 0 {
			return c
		}
		return cmp.Compare(a.Textbook.ID, b.Textbook.ID)
	})
	return result, nil
}

func (s *TextbookService) AddWorkbenchTextbooks(ctx context.Context, user *auth.AuthUser, in AddWorkbenchTextbooksInput) ([]repository.UserTextbookShelfItem, error) {
	if user == nil {
		return nil, apierror.Unauthorized("UNAUTHORIZED", "Authentication required")
	}
	ids := make([]string, 0, len(in.TextbookIDs)+1)
	if tid := strings.TrimSpace(in.TextbookID); tid != "" {
		ids = append(ids, tid)
	}
	ids = append(ids, in.TextbookIDs...)
	return s.repo.UpsertUserShelfTextbooks(ctx, user, ids, in.Note)
}

func (s *TextbookService) RemoveWorkbenchTextbook(ctx context.Context, user *auth.AuthUser, textbookID string) error {
	if user == nil {
		return apierror.Unauthorized("UNAUTHORIZED", "Authentication required")
	}
	return s.repo.DeleteUserShelfTextbook(ctx, user, textbookID)
}

func (s *TextbookService) canReadStudentBindings(ctx context.Context, user *auth.AuthUser, studentID string) (bool, error) {
	if user == nil || studentID == "" {
		return false, nil
	}
	switch user.Role {
	case "student":
		return user.ID == studentID, nil
	case "parent":
		var id string
		err := s.repo.Pool().QueryRow(
			ctx,
			`SELECT psl.id
			 FROM parent_student_links psl
			 JOIN users u ON u.id = psl.student_user_id
			 WHERE psl.parent_user_id = $1 AND psl.student_user_id = $2 AND u.school_id = $3
			 LIMIT 1`,
			user.ID, studentID, user.SchoolID,
		).Scan(&id)
		if errors.Is(err, pgx.ErrNoRows) {
			return false, nil
		}
		if err != nil {
			return false, apierror.Internal("Failed to verify parent-student relationship")
		}
		return true, nil
	case "teacher", "admin":
		return s.classRepo.IsTeacherOfStudent(ctx, user, studentID)
	default:
		return false, nil
	}
}

type UpsertTextbookBindingInput struct {
	ClassID     string `json:"classId"`
	TextbookID  string `json:"textbookId"`
	SubjectCode string `json:"subjectCode"`
	Note        string `json:"note"`
}

func (s *TextbookService) UpsertBinding(ctx context.Context, user *auth.AuthUser, in UpsertTextbookBindingInput) (*repository.TextbookBinding, error) {
	cid := strings.TrimSpace(in.ClassID)
	tid := strings.TrimSpace(in.TextbookID)
	if cid == "" || tid == "" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "classId and textbookId are required")
	}
	owns, err := s.classRepo.IsTeacherOfClass(ctx, user, cid)
	if err != nil {
		return nil, err
	}
	if !owns {
		return nil, apierror.Forbidden("FORBIDDEN", "You do not manage this class")
	}
	return s.repo.UpsertBinding(ctx, user, cid, tid, strings.TrimSpace(in.SubjectCode), strings.TrimSpace(in.Note))
}

func (s *TextbookService) DeleteBinding(ctx context.Context, user *auth.AuthUser, bindingID string) error {
	if user == nil {
		return apierror.Unauthorized("UNAUTHORIZED", "Authentication required")
	}
	store := s.effectiveBindingDeleteStore()
	if store == nil {
		return apierror.Internal("Textbook repository is not configured")
	}
	schoolID, classID, err := store.DeleteBinding(ctx, bindingID)
	if err != nil {
		return err
	}
	if schoolID != user.SchoolID {
		return apierror.Forbidden("FORBIDDEN", "Not authorized to delete this binding")
	}
	clsAccess := s.effectiveClassAccess()
	if clsAccess == nil {
		return apierror.Internal("Class repository is not configured")
	}
	owns, err := clsAccess.IsTeacherOfClass(ctx, user, classID)
	if err != nil || !owns {
		return apierror.Forbidden("FORBIDDEN", "You do not manage this class")
	}
	var beforeSnap map[string]any
	if s.auditSvc != nil {
		if snap, snapErr := store.GetBindingAuditSnapshot(ctx, bindingID); snapErr == nil && len(snap) > 0 {
			beforeSnap = snap
		} else {
			beforeSnap = map[string]any{
				"bindingId": bindingID,
				"schoolId":  schoolID,
				"classId":   classID,
			}
		}
	}
	if err := store.ExecDeleteBinding(ctx, bindingID); err != nil {
		return err
	}
	if s.auditSvc != nil {
		if auditErr := s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:       user.SchoolID,
			ActorID:        user.ID,
			ActorRole:      user.Role,
			Action:         "textbook.binding.delete",
			ResourceType:   "textbook_binding",
			ResourceID:     bindingID,
			BeforeSnapshot: beforeSnap,
			AfterSnapshot: map[string]any{
				"deleted":   true,
				"bindingId": bindingID,
				"classId":   classID,
			},
		}); auditErr != nil {
			return auditErr
		}
	}
	return nil
}

// ==================== Student Chapter Progress ====================

func (s *TextbookService) GetStudentTextbookProgress(ctx context.Context, user *auth.AuthUser, textbookID string) (map[string]any, error) {
	return s.repo.GetStudentTextbookProgressForSchool(ctx, user.SchoolID, user.ID, textbookID)
}

type UpsertChapterProgressInput struct {
	Status       *string `json:"status"`
	IsBookmarked *bool   `json:"isBookmarked"`
}

func (s *TextbookService) UpsertStudentChapterProgress(ctx context.Context, user *auth.AuthUser, textbookID, chapterID string, in UpsertChapterProgressInput) (repository.ChapterProgressItem, error) {
	return s.repo.UpsertStudentChapterProgress(ctx, user, textbookID, chapterID, in.Status, in.IsBookmarked)
}

// ==================== Knowledge Graph & BKT ====================

type KnowledgeGraphFilterOptions struct {
	SchoolID   string
	Subject    string
	Stage      string
	GradeLevel int
}

type KnowledgeGraphSubjectOption struct {
	Code   string `json:"code"`
	NameZh string `json:"nameZh"`
	NameEn string `json:"nameEn"`
	Count  int    `json:"count"`
}

func (s *TextbookService) GetStudentKnowledgeGraph(ctx context.Context, user *auth.AuthUser, subject string) (map[string]any, error) {
	return s.GetStudentKnowledgeGraphWithOptions(ctx, user.ID, KnowledgeGraphFilterOptions{
		SchoolID: user.SchoolID,
		Subject:  subject,
	})
}

func (s *TextbookService) GetStudentKnowledgeGraphForStudent(ctx context.Context, studentID, subject string) (map[string]any, error) {
	return s.GetStudentKnowledgeGraphWithOptions(ctx, studentID, KnowledgeGraphFilterOptions{
		Subject: subject,
	})
}

func (s *TextbookService) GetStudentKnowledgeGraphWithOptions(ctx context.Context, studentID string, opts KnowledgeGraphFilterOptions) (map[string]any, error) {
	subject := strings.TrimSpace(opts.Subject)
	nodes, edges, err := s.repo.ListKnowledgeNodesAndEdgesForSchool(ctx, opts.SchoolID, studentID, subject)
	if err != nil {
		return nil, err
	}

	studentStage, studentGrade, _ := s.repo.GetStudentDefaultStageAndGrade(ctx, studentID)

	requestedStage := strings.ToLower(strings.TrimSpace(opts.Stage))
	appliedStage := ""
	appliedGrade := 0
	if requestedStage != "all" {
		if requestedStage != "" {
			appliedStage = requestedStage
		} else if studentStage != "" {
			appliedStage = strings.ToLower(studentStage)
		}
		if opts.GradeLevel > 0 {
			appliedGrade = opts.GradeLevel
		} else if requestedStage == "" && studentGrade > 0 {
			appliedGrade = studentGrade
		}
	}

	filteredNodes := nodes
	if appliedStage != "" || appliedGrade > 0 {
		stageFiltered := make([]repository.KnowledgeNodeRow, 0, len(nodes))
		for _, n := range nodes {
			if appliedStage != "" && !strings.EqualFold(strings.TrimSpace(n.Stage), appliedStage) {
				continue
			}
			stageFiltered = append(stageFiltered, n)
		}
		if appliedGrade > 0 && len(stageFiltered) > 0 {
			gradeFiltered := make([]repository.KnowledgeNodeRow, 0, len(stageFiltered))
			for _, n := range stageFiltered {
				if n.GradeLevel <= 0 || n.GradeLevel <= appliedGrade {
					gradeFiltered = append(gradeFiltered, n)
				}
			}
			if len(gradeFiltered) > 0 {
				filteredNodes = gradeFiltered
			} else {
				filteredNodes = stageFiltered
			}
		} else if len(stageFiltered) > 0 {
			filteredNodes = stageFiltered
		}
	}

	nodeSet := make(map[string]struct{}, len(filteredNodes))
	subjectMap := make(map[string]*KnowledgeGraphSubjectOption)
	subjectOrder := make([]string, 0)
	for _, n := range filteredNodes {
		nodeSet[n.ID] = struct{}{}
		code := strings.TrimSpace(n.SubjectCode)
		if code == "" {
			code = strings.TrimSpace(n.SubjectZh)
		}
		if code != "" {
			if existing, ok := subjectMap[code]; ok {
				existing.Count++
			} else {
				subjectMap[code] = &KnowledgeGraphSubjectOption{
					Code:   code,
					NameZh: n.SubjectZh,
					NameEn: n.SubjectEn,
					Count:  1,
				}
				subjectOrder = append(subjectOrder, code)
			}
		}
	}
	availableSubjects := make([]KnowledgeGraphSubjectOption, 0, len(subjectOrder))
	for _, code := range subjectOrder {
		availableSubjects = append(availableSubjects, *subjectMap[code])
	}

	filteredEdges := make([]repository.KnowledgeEdgeRow, 0, len(edges))
	for _, e := range edges {
		if _, srcOK := nodeSet[e.SourceNodeID]; !srcOK {
			continue
		}
		if _, dstOK := nodeSet[e.TargetNodeID]; !dstOK {
			continue
		}
		filteredEdges = append(filteredEdges, e)
	}

	dagEdges := make([]DAGEdge, 0, len(filteredEdges))
	for _, e := range filteredEdges {
		if e.RelationType == "prerequisite" {
			dagEdges = append(dagEdges, DAGEdge{SourceNodeID: e.SourceNodeID, TargetNodeID: e.TargetNodeID})
		}
	}
	masteryMap := make(map[string]float64, len(filteredNodes))
	masteredCnt, developingCnt, weakCnt := 0, 0, 0
	unmasteredIDs := make([]string, 0, len(filteredNodes))
	for i := range filteredNodes {
		filteredNodes[i].MasteryBand = ClassifyMasteryBand(filteredNodes[i].PKnow)
		masteryMap[filteredNodes[i].ID] = filteredNodes[i].PKnow
		if filteredNodes[i].PKnow < MasteryThresholdMastered {
			unmasteredIDs = append(unmasteredIDs, filteredNodes[i].ID)
		}
		switch filteredNodes[i].MasteryBand {
		case "mastered":
			masteredCnt++
		case "developing":
			developingCnt++
		default:
			weakCnt++
		}
	}

	// Weak prerequisites recommendations for weak/developing nodes within the filtered graph
	weakPrereqs := FindAllWeakPrerequisites(unmasteredIDs, dagEdges, masteryMap, WeakPrerequisiteThreshold)

	return map[string]any{
		"nodes":             filteredNodes,
		"edges":             filteredEdges,
		"weakPrerequisites": weakPrereqs,
		"studentStage":      studentStage,
		"studentGradeLevel": studentGrade,
		"appliedStage":      appliedStage,
		"appliedGradeLevel": appliedGrade,
		"availableSubjects": availableSubjects,
		"summary": map[string]any{
			"totalNodes": len(filteredNodes),
			"mastered":   masteredCnt,
			"developing": developingCnt,
			"weak":       weakCnt,
		},
	}, nil
}

type CreateKnowledgeEdgeInput struct {
	SourceNodeID string   `json:"sourceNodeId"`
	TargetNodeID string   `json:"targetNodeId"`
	RelationType string   `json:"relationType"`
	Weight       *float64 `json:"weight"`
}

func (s *TextbookService) CreateKnowledgeEdge(ctx context.Context, user *auth.AuthUser, in CreateKnowledgeEdgeInput) (repository.KnowledgeEdgeRow, error) {
	if user == nil || user.Role != "admin" {
		return repository.KnowledgeEdgeRow{}, apierror.Forbidden("FORBIDDEN", "Only administrators can modify knowledge graph edges")
	}
	src := strings.TrimSpace(in.SourceNodeID)
	dst := strings.TrimSpace(in.TargetNodeID)
	if src == "" || dst == "" {
		return repository.KnowledgeEdgeRow{}, apierror.BadRequest("VALIDATION_ERROR", "sourceNodeId and targetNodeId are required")
	}
	if src == dst {
		return repository.KnowledgeEdgeRow{}, apierror.BadRequest("DAG_CYCLE_DETECTED", "Self-loop edge is not allowed in knowledge graph DAG")
	}
	sOK, err := s.repo.NodeExists(ctx, src)
	if err != nil {
		return repository.KnowledgeEdgeRow{}, err
	}
	tOK, err := s.repo.NodeExists(ctx, dst)
	if err != nil {
		return repository.KnowledgeEdgeRow{}, err
	}
	if !sOK || !tOK {
		return repository.KnowledgeEdgeRow{}, apierror.NotFound("NOT_FOUND", "Knowledge node not found")
	}

	rel := "prerequisite"
	if in.RelationType == "related" {
		rel = "related"
	}
	if rel == "prerequisite" {
		existing, err := s.repo.ListAllPrerequisiteEdges(ctx)
		if err != nil {
			return repository.KnowledgeEdgeRow{}, err
		}
		dagEdges := make([]DAGEdge, len(existing))
		for i, e := range existing {
			dagEdges[i] = DAGEdge{SourceNodeID: e.SourceNodeID, TargetNodeID: e.TargetNodeID}
		}
		if DetectDAGCycle(dagEdges, src, dst) {
			return repository.KnowledgeEdgeRow{}, apierror.BadRequest("DAG_CYCLE_DETECTED", "Adding this prerequisite edge would create a cycle in the knowledge graph DAG")
		}
	}

	weight := 1.0
	if in.Weight != nil && *in.Weight > 0 {
		weight = *in.Weight
	}
	return s.repo.InsertKnowledgeEdge(ctx, src, dst, rel, weight)
}

// ==================== OER License-Gated Bank ====================

func (s *TextbookService) ListOERSources(ctx context.Context) ([]repository.OERSourceItem, error) {
	return s.repo.ListOERSources(ctx)
}

func (s *TextbookService) ListOERQuestions(ctx context.Context, subjectCode, difficulty, knowledgeNodeID string) ([]repository.OERQuestionItem, error) {
	return s.repo.ListOERQuestions(ctx, subjectCode, difficulty, knowledgeNodeID)
}

type AttemptOERQuestionInput struct {
	Answer          string `json:"answer"`
	SymbolicMatched *bool  `json:"symbolicMatched,omitempty"`
}

func (s *TextbookService) AttemptOERQuestion(ctx context.Context, user *auth.AuthUser, questionID string, in AttemptOERQuestionInput) (map[string]any, error) {
	answer := strings.TrimSpace(in.Answer)
	if answer == "" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "answer is required")
	}
	q, err := s.repo.GetOERQuestionByID(ctx, questionID)
	if err != nil {
		return nil, err
	}

	// Always grade on the server; ignore client-supplied symbolicMatched to prevent score spoofing.
	isCorrect := GradeOERQuestionAnswer(answer, q.AnswerKey, q.Options, nil)

	var nodeID string
	if q.KnowledgeNodeID != nil {
		nodeID = strings.TrimSpace(*q.KnowledgeNodeID)
	}
	var fallbackName string
	if len(q.KnowledgePointRoutes) > 0 {
		fallbackName = strings.TrimSpace(q.KnowledgePointRoutes[0])
	}

	var mastery *MasteryUpdateResult
	if nodeID != "" || fallbackName != "" {
		if updated, obsErr := RecordKnowledgeObservation(ctx, s.repo.Pool(), KnowledgeObservationInput{
			StudentID:          user.ID,
			SchoolID:           user.SchoolID,
			NodeID:             nodeID,
			KnowledgePointName: fallbackName,
			Subject:            q.SubjectCode,
			IdempotencyKey:     "oer_attempt:" + user.ID + ":" + q.ID,
			Source:             "oer_attempt",
			IsCorrect:          isCorrect,
		}); obsErr == nil {
			mastery = updated
		}
	}

	if !isCorrect && user != nil && s.mistakeIngestor != nil {
		kp := fallbackName
		if kp == "" && mastery != nil && strings.TrimSpace(mastery.NodeName) != "" {
			kp = strings.TrimSpace(mastery.NodeName)
		}
		if kp == "" {
			kp = strings.TrimSpace(q.SubjectCode)
		}
		errReason := strings.TrimSpace(q.Explanation)
		if errReason == "" {
			errReason = "OER 题库练习答错"
		}
		AutoIngestMistakesBestEffort(ctx, s.mistakeIngestor, AutoIngestMistakesInput{
			StudentUserID: user.ID,
			SchoolID:      user.SchoolID,
			Items: []AutoIngestMistakeItem{{
				SourceType:     "oer",
				Subject:        q.SubjectCode,
				KnowledgePoint: kp,
				QuestionText:   q.QuestionText,
				StudentAnswer:  answer,
				CorrectAnswer:  q.AnswerKey,
				ErrorReason:    errReason,
				Difficulty:     q.Difficulty,
			}},
		}, "oer_attempt")
	}

	res := map[string]any{
		"questionId":  q.ID,
		"isCorrect":   isCorrect,
		"answerKey":   q.AnswerKey,
		"explanation": q.Explanation,
	}
	if mastery != nil {
		res["mastery"] = mastery
		res["pKnow"] = mastery.PKnow
		res["masteryBand"] = mastery.MasteryBand
		res["attempts"] = mastery.Attempts
		res["correctCount"] = mastery.CorrectCount
		res["knowledgeNodeId"] = mastery.NodeID
	}
	return res, nil
}

const oerQuestionBatchSize = 500

type oerQuestionInsertRow struct {
	ID                       string
	ExternalID               string
	SubjectCode              string
	Difficulty               string
	QuestionText             string
	OptionsJSON              string
	AnswerKey                string
	Explanation              string
	KnowledgePointRoutesJSON string
	Locale                   string
}

func buildOERQuestionInsertRow(parsed *NormalizedOERQuestion, defaultSubjectCode string) (oerQuestionInsertRow, error) {
	options := parsed.Options
	if options == nil {
		options = []string{}
	}
	optJSON, err := json.Marshal(options)
	if err != nil {
		return oerQuestionInsertRow{}, apierror.Internal("Failed to serialize OER question options")
	}
	routes := parsed.KnowledgePointRoutes
	if routes == nil {
		routes = []string{}
	}
	kpJSON, err := json.Marshal(routes)
	if err != nil {
		return oerQuestionInsertRow{}, apierror.Internal("Failed to serialize OER question knowledge point routes")
	}

	subj := strings.TrimSpace(parsed.SubjectCode)
	if subj == "" {
		subj = defaultSubjectCode
	}
	locale := parsed.Locale
	if locale != "en" {
		locale = "zh-CN"
	}

	return oerQuestionInsertRow{
		ID:                       auth.NewID("oerq", 10),
		ExternalID:               parsed.ExternalID,
		SubjectCode:              subj,
		Difficulty:               parsed.Difficulty,
		QuestionText:             parsed.QuestionText,
		OptionsJSON:              string(optJSON),
		AnswerKey:                parsed.AnswerKey,
		Explanation:              parsed.Explanation,
		KnowledgePointRoutesJSON: string(kpJSON),
		Locale:                   locale,
	}, nil
}

func prepareOERQuestionRows(records []map[string]any, defaultSubjectCode string) ([]oerQuestionInsertRow, error) {
	defaultSubject := strings.TrimSpace(defaultSubjectCode)
	if defaultSubject == "" {
		defaultSubject = "math"
	}
	if len(records) == 0 {
		return make([]oerQuestionInsertRow, 0), nil
	}
	rows := make([]oerQuestionInsertRow, 0, len(records))
	for i, raw := range records {
		parsed := ParseTalScq5kRecord(raw, i)
		if parsed == nil {
			continue
		}
		row, err := buildOERQuestionInsertRow(parsed, defaultSubject)
		if err != nil {
			return nil, err
		}
		rows = append(rows, row)
	}
	return rows, nil
}

func bulkInsertOERQuestions(ctx context.Context, tx pgx.Tx, sourceID string, rows []oerQuestionInsertRow, now time.Time) error {
	if len(rows) == 0 {
		return nil
	}
	for start := 0; start < len(rows); start += oerQuestionBatchSize {
		end := min(start+oerQuestionBatchSize, len(rows))
		batch := rows[start:end]
		ids := make([]string, len(batch))
		externalIDs := make([]string, len(batch))
		subjectCodes := make([]string, len(batch))
		difficulties := make([]string, len(batch))
		questionTexts := make([]string, len(batch))
		optionsJSONs := make([]string, len(batch))
		answerKeys := make([]string, len(batch))
		explanations := make([]string, len(batch))
		kpRoutesJSONs := make([]string, len(batch))
		locales := make([]string, len(batch))
		for i, row := range batch {
			ids[i] = row.ID
			externalIDs[i] = row.ExternalID
			subjectCodes[i] = row.SubjectCode
			difficulties[i] = row.Difficulty
			questionTexts[i] = row.QuestionText
			optionsJSONs[i] = row.OptionsJSON
			answerKeys[i] = row.AnswerKey
			explanations[i] = row.Explanation
			kpRoutesJSONs[i] = row.KnowledgePointRoutesJSON
			locales[i] = row.Locale
		}
		if _, err := tx.Exec(
			ctx,
			`INSERT INTO oer_questions (
			   id, source_id, external_id, subject_code, difficulty, question_text,
			   options_json, answer_key, explanation, knowledge_point_routes_json, locale, created_at
			 )
			 SELECT
			   t.id, $1::text, t.external_id, t.subject_code, t.difficulty, t.question_text,
			   t.options_json, t.answer_key, t.explanation, t.knowledge_point_routes_json, t.locale, $2::timestamptz
			 FROM UNNEST(
			   $3::text[], $4::text[], $5::text[], $6::text[], $7::text[],
			   $8::text[], $9::text[], $10::text[], $11::text[], $12::text[]
			 ) AS t(
			   id, external_id, subject_code, difficulty, question_text,
			   options_json, answer_key, explanation, knowledge_point_routes_json, locale
			 )`,
			sourceID, now,
			ids, externalIDs, subjectCodes, difficulties, questionTexts,
			optionsJSONs, answerKeys, explanations, kpRoutesJSONs, locales,
		); err != nil {
			return apierror.Internal("Failed to insert OER question")
		}
	}
	return nil
}

type ImportOERSourceInput struct {
	Name           string           `json:"name"`
	RepoURL        string           `json:"repoUrl"`
	CodeLicense    string           `json:"codeLicense"`
	ContentLicense string           `json:"contentLicense"`
	SubjectCode    string           `json:"subjectCode"`
	Format         string           `json:"format"`
	Records        []map[string]any `json:"records"`
}

func (s *TextbookService) ImportOERSource(ctx context.Context, user *auth.AuthUser, in ImportOERSourceInput) (map[string]any, error) {
	if user == nil || user.Role != "admin" {
		return nil, apierror.Forbidden("FORBIDDEN", "Only administrators can import OER sources")
	}
	name := strings.TrimSpace(in.Name)
	if name == "" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "name is required")
	}
	check := ValidateOERSourceLicense(OERLicenseCheckInput{
		Name:           name,
		RepoURL:        in.RepoURL,
		CodeLicense:    in.CodeLicense,
		ContentLicense: in.ContentLicense,
	})
	pool := s.repo.Pool()
	sourceID := auth.NewID("oer", 10)
	now := time.Now().UTC()

	if !check.Allowed {
		_, _ = pool.Exec(
			ctx,
			`INSERT INTO oer_sources (id, name, repo_url, code_license, content_license, status, rejection_reason, imported_count, imported_by_user_id, created_at, updated_at)
			 VALUES ($1, $2, $3, $4, $5, 'rejected', $6, 0, $7, $8, $8)`,
			sourceID, name, strings.TrimSpace(in.RepoURL), strings.TrimSpace(in.CodeLicense), strings.TrimSpace(in.ContentLicense), check.Reason, user.ID, now,
		)
		return nil, apierror.BadRequest("LICENSE_REJECTED", check.Reason)
	}

	subjectCode := strings.TrimSpace(in.SubjectCode)
	if subjectCode == "" {
		subjectCode = "math"
	}

	rows, err := prepareOERQuestionRows(in.Records, subjectCode)
	if err != nil {
		return nil, err
	}
	imported := len(rows)

	if err := repository.WithTxInternal(
		ctx,
		pool,
		"Failed to begin OER import transaction",
		"Failed to commit OER import",
		func(tx pgx.Tx) error {
			if _, err := tx.Exec(
				ctx,
				`INSERT INTO oer_sources (id, name, repo_url, code_license, content_license, status, rejection_reason, imported_count, imported_by_user_id, created_at, updated_at)
				 VALUES ($1, $2, $3, $4, $5, 'approved', '', $6, $7, $8, $8)`,
				sourceID, name, strings.TrimSpace(in.RepoURL), strings.TrimSpace(in.CodeLicense), check.NormalizedContentLicense, imported, user.ID, now,
			); err != nil {
				return apierror.Internal("Failed to create OER source")
			}

			if err := bulkInsertOERQuestions(ctx, tx, sourceID, rows, now); err != nil {
				return err
			}
			return nil
		},
	); err != nil {
		return nil, err
	}

	return map[string]any{
		"source": repository.OERSourceItem{
			ID:             sourceID,
			Name:           name,
			RepoURL:        strings.TrimSpace(in.RepoURL),
			CodeLicense:    strings.TrimSpace(in.CodeLicense),
			ContentLicense: check.NormalizedContentLicense,
			Status:         "approved",
			ImportedCount:  imported,
			ImportedByID:   &user.ID,
			CreatedAt:      repository.FormatISO(now),
			UpdatedAt:      repository.FormatISO(now),
		},
		"importedCount": imported,
	}, nil
}

// ==================== BYOD Documents & PDF Annotations ====================

func (s *TextbookService) canUserAccessDocument(ctx context.Context, user *auth.AuthUser, doc *repository.TextbookDocumentItem, classReadCache map[string]bool) (bool, error) {
	if user == nil || doc == nil || doc.SchoolID != user.SchoolID {
		return false, nil
	}
	if user.Role == "admin" || doc.UploaderID == user.ID {
		return true, nil
	}
	if doc.SourceType == "courseware" && (doc.ClassID == nil || strings.TrimSpace(*doc.ClassID) == "") {
		return user.Role == "teacher", nil
	}
	if doc.ClassID == nil || strings.TrimSpace(*doc.ClassID) == "" {
		return true, nil
	}
	cid := strings.TrimSpace(*doc.ClassID)
	if classReadCache != nil {
		if cached, ok := classReadCache[cid]; ok {
			return cached, nil
		}
	}
	allowed, err := s.classRepo.CanReadClass(ctx, user, cid)
	if err != nil {
		return false, err
	}
	if classReadCache != nil {
		classReadCache[cid] = allowed
	}
	return allowed, nil
}

func (s *TextbookService) ListDocuments(ctx context.Context, user *auth.AuthUser, textbookID, chapterID, sourceType string, r2Keys []string) ([]repository.TextbookDocumentItem, error) {
	if user == nil {
		return nil, apierror.Unauthorized("UNAUTHORIZED", "Authentication required")
	}
	docs, err := s.repo.ListDocuments(ctx, user.SchoolID, textbookID, chapterID, sourceType, r2Keys)
	if err != nil {
		return nil, err
	}
	filtered := make([]repository.TextbookDocumentItem, 0, len(docs))
	classReadCache := make(map[string]bool)
	for i := range docs {
		allowed, err := s.canUserAccessDocument(ctx, user, &docs[i], classReadCache)
		if err != nil {
			return nil, err
		}
		if allowed {
			filtered = append(filtered, docs[i])
		}
	}
	return filtered, nil
}

const MaxTextbookParseBytes int64 = MaxPDFParseBytes // 25 MiB cap aligned with MaxPDFParseBytes

var textbookDocumentAllowedMIMEs = []string{
	"application/pdf",
	"application/vnd.openxmlformats-officedocument.presentationml.presentation",
	"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
	"text/*",
	"image/png",
	"image/jpeg",
	"image/webp",
}

func (s *TextbookService) readAndParseStoredDocument(
	ctx context.Context,
	r2Key string,
	filename string,
	mimeType string,
	initialFileSize int64,
) (parsed ParsedDocumentOutput, parseStatus string, parseError *string, fileSize int64, resolvedMIME string) {
	parseStatus = "pending"
	fileSize = initialFileSize
	resolvedMIME = mimeType

	obj, err := storage.ReadBoundedValidated(ctx, s.store, r2Key, MaxTextbookParseBytes, textbookDocumentAllowedMIMEs)
	if err != nil {
		switch {
		case errors.Is(err, storage.ErrTooLarge):
			msg := fmt.Sprintf("文档体积超过 %dMB 解析上限，请压缩或拆分后重新上传。", MaxTextbookParseBytes/(1024*1024))
			return parsed, "failed", &msg, fileSize, resolvedMIME
		case errors.Is(err, storage.ErrUnsupportedMediaType):
			msg := fmt.Sprintf("不支持的文档类型（%s），仅支持 PDF、PPTX、DOCX、TXT/MD 或 PNG/JPEG/WebP 图片。", filename)
			return parsed, "failed", &msg, fileSize, resolvedMIME
		case errors.Is(err, storage.ErrEmptyObject):
			msg := "文档文件内容为空，无法解析，请重新上传。"
			return parsed, "failed", &msg, fileSize, resolvedMIME
		default:
			return parsed, parseStatus, nil, fileSize, resolvedMIME
		}
	}
	if obj == nil {
		return parsed, parseStatus, nil, fileSize, resolvedMIME
	}

	fileSize = int64(len(obj.Body))
	if obj.ContentType != "" && resolvedMIME == "application/octet-stream" {
		resolvedMIME = obj.ContentType
	}
	out, parseErr := ParseDocumentBytes(obj.Body, filename, resolvedMIME)
	if parseErr != nil {
		msg := parseErr.Error()
		return parsed, "failed", &msg, fileSize, resolvedMIME
	}
	if out.IsScanned {
		return out, "needs_ocr", nil, fileSize, resolvedMIME
	}
	return out, "ready", nil, fileSize, resolvedMIME
}

type ParseDocumentInput struct {
	R2Key           string                `json:"r2Key"`
	Filename        string                `json:"filename"`
	MimeType        string                `json:"mimeType"`
	FileSize        int64                 `json:"fileSize"`
	SourceType      string                `json:"sourceType"`
	TextbookID      *string               `json:"textbookId"`
	ChapterID       *string               `json:"chapterId"`
	ClassID         *string               `json:"classId"`
	PreparsedChunks []PreparsedChunkInput `json:"preparsedChunks"`
	PageCount       int                   `json:"pageCount"`
	IsScanned       bool                  `json:"isScanned"`
	ScannedPages    []int                 `json:"scannedPages"`
	Outline         []DocumentOutlineItem `json:"outline"`
	SummaryText     string                `json:"summaryText"`
}

func (s *TextbookService) RegisterAndParseDocument(ctx context.Context, user *auth.AuthUser, in ParseDocumentInput) (map[string]any, error) {
	if user == nil {
		return nil, apierror.Unauthorized("UNAUTHORIZED", "Authentication required")
	}
	r2Key := strings.TrimSpace(in.R2Key)
	if r2Key == "" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "r2Key is required")
	}
	var classAuth classAuthChecker
	if s.classRepo != nil {
		classAuth = s.classRepo
	}
	validatedR2Key, err := validateAttachmentKeyForWrite(ctx, r2Key, attachmentWritePolicy{
		User:                      user,
		AllowedCategories:         []storage.Category{storage.CategoryTextbookDocs, storage.CategoryLessonMaterials},
		EntityType:                repository.AttachmentEntityTextbookDocument,
		AllowSameOwnerReuse:       true,
		AllowAdminSameEntityReuse: true,
		AllowCrossEntitySameOwner: []repository.AttachmentEntityType{repository.AttachmentEntityLessonPlan},
		AllowClassScopeMatch:      true,
		Finder:                    s.attachmentBindingFinder(),
		ClassAuth:                 classAuth,
	})
	if err != nil {
		if appErr, ok := errors.AsType[*apierror.AppError](err); ok && appErr.Status == http.StatusBadRequest {
			return nil, apierror.Forbidden("FORBIDDEN", "Not authorized to register this document key")
		}
		return nil, err
	}
	r2Key = validatedR2Key
	var classIDPtr *string
	if in.ClassID != nil && strings.TrimSpace(*in.ClassID) != "" {
		cid := strings.TrimSpace(*in.ClassID)
		owns, err := s.classRepo.IsTeacherOfClass(ctx, user, cid)
		if err != nil {
			return nil, err
		}
		if !owns {
			return nil, apierror.Forbidden("FORBIDDEN", "You do not manage this class")
		}
		classIDPtr = &cid
	}

	// Lightweight read-only ownership pre-check before reading/parsing up to 40 MiB outside tx.
	if s.repo != nil && s.repo.Pool() != nil {
		var (
			preSchoolID   string
			preUploaderID string
		)
		preErr := s.repo.Pool().QueryRow(
			ctx,
			`SELECT school_id, uploader_user_id FROM textbook_documents WHERE school_id = $1 AND r2_key = $2`,
			user.SchoolID, r2Key,
		).Scan(&preSchoolID, &preUploaderID)
		if preErr == nil {
			if preSchoolID != user.SchoolID || (user.Role != "admin" && preUploaderID != user.ID) {
				return nil, apierror.Forbidden("FORBIDDEN", "Not authorized to overwrite this document")
			}
		} else if !errors.Is(preErr, pgx.ErrNoRows) {
			return nil, apierror.Internal("Failed to verify existing document ownership")
		}
	}

	filename := strings.TrimSpace(in.Filename)
	if filename == "" {
		parts := strings.Split(r2Key, "/")
		filename = parts[len(parts)-1]
	}
	mimeType := strings.TrimSpace(in.MimeType)
	if mimeType == "" {
		mimeType = "application/octet-stream"
	}
	sourceType := "courseware"
	if in.SourceType == "textbook" || strings.Contains(r2Key, "/textbook-docs/") {
		sourceType = "textbook"
	}

	var parsed ParsedDocumentOutput
	parseStatus := "pending"
	var parseError *string
	fileSize := in.FileSize

	if len(in.PreparsedChunks) > 0 {
		parsed.Chunks = in.PreparsedChunks
		parsed.PageCount = in.PageCount
		if parsed.PageCount <= 0 {
			parsed.PageCount = len(in.PreparsedChunks)
		}
		parsed.IsScanned = in.IsScanned
		parsed.ScannedPages = in.ScannedPages
		parsed.Outline = in.Outline
		parsed.SummaryText = in.SummaryText
		if parsed.SummaryText == "" {
			parsed.SummaryText = BuildSummaryFromChunks(in.PreparsedChunks, 500)
		}
		for _, ch := range in.PreparsedChunks {
			parsed.WordCount += CountDocumentWords(ch.Content)
		}
		if parsed.IsScanned {
			parseStatus = "needs_ocr"
		} else {
			parseStatus = "ready"
		}
	} else if s.store != nil {
		parsed, parseStatus, parseError, fileSize, mimeType = s.readAndParseStoredDocument(ctx, r2Key, filename, mimeType, fileSize)
	}

	if parsed.ScannedPages == nil {
		parsed.ScannedPages = make([]int, 0)
	}
	if parsed.Outline == nil {
		parsed.Outline = make([]DocumentOutlineItem, 0)
	}
	scannedJSON, _ := json.Marshal(parsed.ScannedPages)
	outlineJSON, _ := json.Marshal(parsed.Outline)
	isScannedInt := 0
	if parsed.IsScanned {
		isScannedInt = 1
	}

	// Pre-build chunk insert rows outside the transaction to minimize FOR UPDATE lock duration.
	chunkRows := make([]documentChunkInsertRow, len(parsed.Chunks))
	for i, ch := range parsed.Chunks {
		pn := ch.PageNumber
		if pn <= 0 {
			pn = i + 1
		}
		chunkRows[i] = documentChunkInsertRow{
			ID:         auth.NewID("dch", 10),
			ChunkIndex: i,
			PageNumber: pn,
			ChapterID:  in.ChapterID,
			Heading:    ch.Heading,
			Content:    ch.Content,
			NotesText:  ch.NotesText,
		}
	}

	// Materialize two-level chapter tree & knowledge_nodes for custom textbooks (or textbooks with no chapters yet),
	// then align chapter page ranges and backfill chunkRows[i].ChapterID for chapter-level Textbook RAG.
	outlineSource := "bookmark"
	outlineFallback := len(parsed.Outline) == 0
	if outlineFallback {
		outlineSource = "fallback"
	}
	var materializedChapters []repository.TextbookChapter
	if in.TextbookID != nil && strings.TrimSpace(*in.TextbookID) != "" && s.repo != nil && s.repo.Pool() != nil {
		tbID := strings.TrimSpace(*in.TextbookID)
		syncRes, syncErr := s.syncDocumentWithLinkedTextbook(
			ctx,
			user,
			tbID,
			sourceType,
			r2Key,
			filename,
			fileSize,
			in.ChapterID,
			&parsed,
			chunkRows,
			outlineSource,
			outlineFallback,
			documentTextbookSyncHooks{
				getTextbookDetail: func(ctx context.Context, schoolID, textbookID string) (*repository.TextbookItem, []repository.TextbookChapter, error) {
					tbItem, _, existingFlat, err := s.repo.GetTextbookDetailForSchool(ctx, schoolID, textbookID)
					return tbItem, existingFlat, err
				},
				updatePDFSource: func(ctx context.Context, schoolID, textbookID, srcType, srcID, fname string, fsize int64) error {
					return s.repo.UpdateTextbookPDFSource(ctx, schoolID, textbookID, srcType, srcID, fname, fsize)
				},
				replaceChaptersAndSyncKG: func(ctx context.Context, textbookID string, rows []repository.TextbookChapterUpsertRow) ([]repository.TextbookChapter, error) {
					return s.repo.ReplaceTextbookChaptersAndSyncKG(ctx, textbookID, rows)
				},
				applyChapterPageUpdates: func(ctx context.Context, updates []chapterPageUpdate) error {
					return s.applyBuiltinChapterUpdates(ctx, updates)
				},
			},
		)
		if syncErr != nil {
			return nil, syncErr
		}
		outlineSource = syncRes.outlineSource
		outlineFallback = syncRes.outlineFallback
		materializedChapters = syncRes.materializedChapters
		if syncRes.outlineUpdated {
			outlineJSON, _ = json.Marshal(parsed.Outline)
		}
	}

	var docID string
	if err := repository.WithTxInternal(
		ctx,
		s.repo.Pool(),
		"Failed to begin document transaction",
		"Failed to commit document parse",
		func(tx pgx.Tx) error {
			now := time.Now().UTC()
			var (
				existingSchoolID   string
				existingUploaderID string
			)
			checkErr := tx.QueryRow(
				ctx,
				`SELECT id, school_id, uploader_user_id FROM textbook_documents WHERE school_id = $1 AND r2_key = $2 FOR UPDATE`,
				user.SchoolID, r2Key,
			).Scan(&docID, &existingSchoolID, &existingUploaderID)
			switch {
			case checkErr == nil:
				if existingSchoolID != user.SchoolID || (user.Role != "admin" && existingUploaderID != user.ID) {
					return apierror.Forbidden("FORBIDDEN", "Not authorized to overwrite this document")
				}
				if _, err := tx.Exec(
					ctx,
					`UPDATE textbook_documents
					 SET filename = $1,
					     mime_type = $2,
					     file_size = $3,
					     parse_status = $4,
					     page_count = $5,
					     is_scanned = $6,
					     scanned_pages_json = $7,
					     outline_json = $8,
					     summary_text = $9,
					     word_count = $10,
					     parse_error = $11,
					     deleted_at = NULL,
					     deleted_by = NULL,
					     updated_at = $12
					 WHERE id = $13 AND school_id = $14`,
					filename, mimeType, fileSize, parseStatus,
					parsed.PageCount, isScannedInt, string(scannedJSON), string(outlineJSON),
					parsed.SummaryText, parsed.WordCount, parseError, now, docID, user.SchoolID,
				); err != nil {
					return apierror.Internal("Failed to update document metadata")
				}
			case errors.Is(checkErr, pgx.ErrNoRows):
				if err := tx.QueryRow(
					ctx,
					`INSERT INTO textbook_documents (
					   id, school_id, uploader_user_id, class_id, textbook_id, chapter_id,
					   r2_key, filename, mime_type, file_size, source_type, parse_status,
					   page_count, is_scanned, scanned_pages_json, outline_json, summary_text, word_count,
					   parse_error, created_at, updated_at
					 ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $20)
					 RETURNING id`,
					auth.NewID("doc", 10), user.SchoolID, user.ID, classIDPtr, in.TextbookID, in.ChapterID,
					r2Key, filename, mimeType, fileSize, sourceType, parseStatus,
					parsed.PageCount, isScannedInt, string(scannedJSON), string(outlineJSON), parsed.SummaryText, parsed.WordCount,
					parseError, now,
				).Scan(&docID); err != nil {
					return apierror.Internal("Failed to save document metadata")
				}
			default:
				return apierror.Internal("Failed to verify existing document ownership")
			}

			if _, err := tx.Exec(ctx, `DELETE FROM textbook_document_chunks WHERE document_id = $1`, docID); err != nil {
				return apierror.Internal("Failed to replace document chunks")
			}
			if err := bulkInsertDocumentChunks(ctx, tx, docID, chunkRows, now); err != nil {
				return apierror.Internal("Failed to insert document chunk")
			}
			return nil
		},
	); err != nil {
		return nil, err
	}

	detail, err := s.GetDocumentDetail(ctx, user, docID)
	if err != nil {
		return nil, err
	}
	detail["parseStatus"] = parseStatus
	detail["isScanned"] = parsed.IsScanned
	detail["scannedPages"] = parsed.ScannedPages
	detail["outlineFallback"] = outlineFallback
	detail["outlineSource"] = outlineSource
	if len(materializedChapters) > 0 {
		detail["materializedChapters"] = materializedChapters
	}
	return detail, nil
}

const (
	defaultDocumentChunksLimit = 50
	maxDocumentChunksLimit     = 200
)

type DocumentDetailOptions struct {
	IncludeChunks *bool
	Page          int
	PageStart     int
	PageEnd       int
	Limit         int
	Offset        int
}

type DocumentChunksPageResult struct {
	DocumentID string                         `json:"documentId"`
	Chunks     []repository.DocumentChunkItem `json:"chunks"`
	Total      int                            `json:"total"`
	ChunkCount int                            `json:"chunkCount"`
	Page       int                            `json:"page,omitempty"`
	PageStart  int                            `json:"pageStart,omitempty"`
	PageEnd    int                            `json:"pageEnd,omitempty"`
	Limit      int                            `json:"limit,omitempty"`
	Offset     int                            `json:"offset,omitempty"`
	HasMore    bool                           `json:"hasMore"`
}

func normalizeDocumentChunksQuery(q repository.DocumentChunksQuery, applyDefaultLimit bool) (repository.DocumentChunksQuery, error) {
	if q.Page < 0 || q.PageStart < 0 || q.PageEnd < 0 || q.Limit < 0 || q.Offset < 0 {
		return repository.DocumentChunksQuery{}, apierror.BadRequest("VALIDATION_ERROR", "Pagination and page filter parameters must be non-negative")
	}
	if q.Page == 0 && q.PageStart > 0 && q.PageEnd > 0 && q.PageStart > q.PageEnd {
		return repository.DocumentChunksQuery{}, apierror.BadRequest("VALIDATION_ERROR", "pageStart must be less than or equal to pageEnd")
	}
	if q.Limit > maxDocumentChunksLimit {
		q.Limit = maxDocumentChunksLimit
	} else if q.Limit == 0 && applyDefaultLimit {
		q.Limit = defaultDocumentChunksLimit
	}
	return q, nil
}

// GetDocumentMetadata loads document metadata and verifies tenant/class authorization without querying chunks or annotations.
func (s *TextbookService) GetDocumentMetadata(ctx context.Context, user *auth.AuthUser, docID string) (*repository.TextbookDocumentItem, error) {
	if user == nil {
		return nil, apierror.Unauthorized("UNAUTHORIZED", "Authentication required")
	}
	readStore := s.effectiveDocReadStore()
	if readStore == nil {
		return nil, apierror.Internal("Document repository is unavailable")
	}
	doc, err := readStore.GetDocumentByID(ctx, docID)
	if err != nil {
		return nil, err
	}
	allowed, err := s.canUserAccessDocument(ctx, user, doc, nil)
	if err != nil {
		return nil, err
	}
	if !allowed {
		return nil, apierror.Forbidden("FORBIDDEN", "Not authorized to view this document")
	}
	return doc, nil
}

// ListDocumentChunks returns page-filtered or paginated chunks for a document after enforcing tenant/class access control.
func (s *TextbookService) ListDocumentChunks(ctx context.Context, user *auth.AuthUser, docID string, q repository.DocumentChunksQuery) (DocumentChunksPageResult, error) {
	if _, err := s.GetDocumentMetadata(ctx, user, docID); err != nil {
		return DocumentChunksPageResult{}, err
	}
	normalized, err := normalizeDocumentChunksQuery(q, true)
	if err != nil {
		return DocumentChunksPageResult{}, err
	}
	readStore := s.effectiveDocReadStore()
	filterOnly := repository.DocumentChunksQuery{
		Page:      normalized.Page,
		PageStart: normalized.PageStart,
		PageEnd:   normalized.PageEnd,
	}
	total, err := readStore.CountDocumentChunks(ctx, docID, filterOnly)
	if err != nil {
		return DocumentChunksPageResult{}, err
	}
	chunkCount := total
	if filterOnly.Page > 0 || filterOnly.PageStart > 0 || filterOnly.PageEnd > 0 {
		chunkCount, err = readStore.CountDocumentChunks(ctx, docID, repository.DocumentChunksQuery{})
		if err != nil {
			return DocumentChunksPageResult{}, err
		}
	}
	chunks, err := readStore.ListDocumentChunksFiltered(ctx, docID, normalized)
	if err != nil {
		return DocumentChunksPageResult{}, err
	}
	if chunks == nil {
		chunks = make([]repository.DocumentChunkItem, 0)
	}
	return DocumentChunksPageResult{
		DocumentID: docID,
		Chunks:     chunks,
		Total:      total,
		ChunkCount: chunkCount,
		Page:       normalized.Page,
		PageStart:  normalized.PageStart,
		PageEnd:    normalized.PageEnd,
		Limit:      normalized.Limit,
		Offset:     normalized.Offset,
		HasMore:    normalized.Offset+len(chunks) < total,
	}, nil
}

func (s *TextbookService) GetDocumentDetail(ctx context.Context, user *auth.AuthUser, docID string) (map[string]any, error) {
	return s.GetDocumentDetailWithOptions(ctx, user, docID, DocumentDetailOptions{})
}

func (s *TextbookService) GetDocumentDetailWithOptions(ctx context.Context, user *auth.AuthUser, docID string, opts DocumentDetailOptions) (map[string]any, error) {
	doc, err := s.GetDocumentMetadata(ctx, user, docID)
	if err != nil {
		return nil, err
	}
	readStore := s.effectiveDocReadStore()
	includeChunks := true
	if opts.IncludeChunks != nil {
		includeChunks = *opts.IncludeChunks
	}
	hasFilter := opts.Page > 0 || opts.PageStart > 0 || opts.PageEnd > 0 || opts.Limit > 0 || opts.Offset > 0
	var (
		chunks     []repository.DocumentChunkItem
		chunkCount int
	)
	if !includeChunks {
		chunkCount, err = readStore.CountDocumentChunks(ctx, docID, repository.DocumentChunksQuery{})
		if err != nil {
			return nil, err
		}
		chunks = make([]repository.DocumentChunkItem, 0)
	} else if hasFilter {
		q, normErr := normalizeDocumentChunksQuery(repository.DocumentChunksQuery{
			Page:      opts.Page,
			PageStart: opts.PageStart,
			PageEnd:   opts.PageEnd,
			Limit:     opts.Limit,
			Offset:    opts.Offset,
		}, false)
		if normErr != nil {
			return nil, normErr
		}
		chunkCount, err = readStore.CountDocumentChunks(ctx, docID, repository.DocumentChunksQuery{})
		if err != nil {
			return nil, err
		}
		chunks, err = readStore.ListDocumentChunksFiltered(ctx, docID, q)
		if err != nil {
			return nil, err
		}
	} else {
		chunks, err = readStore.ListDocumentChunks(ctx, docID)
		if err != nil {
			return nil, err
		}
		chunkCount = len(chunks)
	}
	if chunks == nil {
		chunks = make([]repository.DocumentChunkItem, 0)
	}
	annotations, err := readStore.ListDocumentAnnotations(ctx, docID, user)
	if err != nil {
		return nil, err
	}
	res := map[string]any{
		"document":    doc,
		"chunks":      chunks,
		"chunkCount":  chunkCount,
		"annotations": annotations,
	}
	if doc.PDFURL != "" {
		res["pdfUrl"] = doc.PDFURL
	}
	return res, nil
}

func (s *TextbookService) DeleteDocument(ctx context.Context, user *auth.AuthUser, docID string) error {
	doc, err := s.repo.GetDocumentByID(ctx, docID)
	if err != nil {
		return err
	}
	if storage.IsBuiltinTextbookKey(doc.R2Key) {
		return apierror.Forbidden("FORBIDDEN", "Built-in textbook documents cannot be deleted")
	}
	if doc.SchoolID != user.SchoolID || (user.Role != "admin" && doc.UploaderID != user.ID) {
		return apierror.Forbidden("FORBIDDEN", "Not authorized to delete this document")
	}
	_, err = s.repo.Pool().Exec(ctx, `UPDATE textbook_documents SET deleted_at = NOW(), deleted_by = $2 WHERE id = $1 AND deleted_at IS NULL`, docID, user.ID)
	if err != nil {
		return apierror.Internal("Failed to delete document")
	}
	return nil
}

type CreateAnnotationInput struct {
	PageNumber    int            `json:"pageNumber"`
	HighlightText string         `json:"highlightText"`
	NoteContent   string         `json:"noteContent"`
	Color         string         `json:"color"`
	Rect          map[string]any `json:"rect"`
}

func (s *TextbookService) CreateAnnotation(ctx context.Context, user *auth.AuthUser, docID string, in CreateAnnotationInput) (repository.DocumentAnnotationItem, error) {
	doc, err := s.repo.GetDocumentByID(ctx, docID)
	if err != nil {
		return repository.DocumentAnnotationItem{}, err
	}
	allowed, err := s.canUserAccessDocument(ctx, user, doc, nil)
	if err != nil {
		return repository.DocumentAnnotationItem{}, err
	}
	if !allowed {
		return repository.DocumentAnnotationItem{}, apierror.Forbidden("FORBIDDEN", "Not authorized to annotate this document")
	}
	pn := max(in.PageNumber, 1)
	color := in.Color
	if color != "yellow" && color != "green" && color != "blue" && color != "pink" {
		color = "yellow"
	}
	var rectJSON *string
	if in.Rect != nil {
		b, _ := json.Marshal(in.Rect)
		str := string(b)
		rectJSON = &str
	}
	id := auth.NewID("ann", 10)
	now := time.Now().UTC()
	_, err = s.repo.Pool().Exec(
		ctx,
		`INSERT INTO textbook_annotations (id, document_id, school_id, user_id, page_number, highlight_text, note_content, color, rect_json, created_at, updated_at)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10)`,
		id, docID, user.SchoolID, user.ID, pn, strings.TrimSpace(in.HighlightText), strings.TrimSpace(in.NoteContent), color, rectJSON, now,
	)
	if err != nil {
		return repository.DocumentAnnotationItem{}, apierror.Internal("Failed to create annotation")
	}
	iso := repository.FormatISO(now)
	return repository.DocumentAnnotationItem{
		ID:            id,
		DocumentID:    docID,
		SchoolID:      user.SchoolID,
		UserID:        user.ID,
		UserName:      user.DisplayName,
		PageNumber:    pn,
		HighlightText: strings.TrimSpace(in.HighlightText),
		NoteContent:   strings.TrimSpace(in.NoteContent),
		Color:         color,
		Rect:          in.Rect,
		CreatedAt:     iso,
		UpdatedAt:     iso,
	}, nil
}

type UpdateAnnotationInput struct {
	HighlightText *string        `json:"highlightText"`
	NoteContent   *string        `json:"noteContent"`
	Color         *string        `json:"color"`
	Rect          map[string]any `json:"rect"`
}

func (s *TextbookService) UpdateAnnotation(ctx context.Context, user *auth.AuthUser, docID, annotationID string, in UpdateAnnotationInput) (repository.DocumentAnnotationItem, error) {
	if user == nil {
		return repository.DocumentAnnotationItem{}, apierror.Unauthorized("UNAUTHORIZED", "Authentication required")
	}
	docID = strings.TrimSpace(docID)
	annotationID = strings.TrimSpace(annotationID)
	if docID == "" || annotationID == "" {
		return repository.DocumentAnnotationItem{}, apierror.BadRequest("VALIDATION_ERROR", "Document ID and annotation ID are required")
	}
	if in.HighlightText == nil && in.NoteContent == nil && in.Color == nil && in.Rect == nil {
		return repository.DocumentAnnotationItem{}, apierror.BadRequest("VALIDATION_ERROR", "At least one field must be provided to update annotation")
	}
	if in.Color != nil {
		c := strings.TrimSpace(*in.Color)
		if c != "yellow" && c != "green" && c != "blue" && c != "pink" {
			return repository.DocumentAnnotationItem{}, apierror.BadRequest("VALIDATION_ERROR", "Invalid annotation color")
		}
	}
	if s.repo == nil || s.repo.Pool() == nil {
		return repository.DocumentAnnotationItem{}, apierror.Internal("Textbook repository is not initialized")
	}

	var (
		item      repository.DocumentAnnotationItem
		uname     *string
		rectJSON  *string
		createdAt time.Time
		updatedAt time.Time
	)
	err := s.repo.Pool().QueryRow(
		ctx,
		`SELECT a.id, a.document_id, a.school_id, a.user_id, u.display_name, a.page_number,
		        a.highlight_text, a.note_content, a.color, a.rect_json, a.created_at, a.updated_at
		 FROM textbook_annotations a
		 LEFT JOIN users u ON u.id = a.user_id
		 WHERE a.id = $1 AND a.document_id = $2
		 LIMIT 1`,
		annotationID, docID,
	).Scan(
		&item.ID, &item.DocumentID, &item.SchoolID, &item.UserID, &uname, &item.PageNumber,
		&item.HighlightText, &item.NoteContent, &item.Color, &rectJSON, &createdAt, &updatedAt,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return repository.DocumentAnnotationItem{}, apierror.NotFound("NOT_FOUND", "Annotation not found")
		}
		return repository.DocumentAnnotationItem{}, apierror.Internal("Failed to load annotation")
	}
	if item.SchoolID != user.SchoolID || (user.Role != "admin" && item.UserID != user.ID) {
		return repository.DocumentAnnotationItem{}, apierror.Forbidden("FORBIDDEN", "You can only edit your own annotations")
	}

	if uname != nil {
		item.UserName = *uname
	}
	if rectJSON != nil && *rectJSON != "" {
		_ = json.Unmarshal([]byte(*rectJSON), &item.Rect)
	}

	if in.HighlightText != nil {
		item.HighlightText = strings.TrimSpace(*in.HighlightText)
	}
	if in.NoteContent != nil {
		item.NoteContent = strings.TrimSpace(*in.NoteContent)
	}
	if in.Color != nil {
		item.Color = strings.TrimSpace(*in.Color)
	}
	if in.Rect != nil {
		item.Rect = in.Rect
		b, _ := json.Marshal(in.Rect)
		str := string(b)
		rectJSON = &str
	}

	if item.HighlightText == "" && item.NoteContent == "" {
		return repository.DocumentAnnotationItem{}, apierror.BadRequest("VALIDATION_ERROR", "Annotation highlight text or note content cannot both be empty")
	}

	now := time.Now().UTC()
	_, err = s.repo.Pool().Exec(
		ctx,
		`UPDATE textbook_annotations
		 SET highlight_text = $1, note_content = $2, color = $3, rect_json = $4, updated_at = $5
		 WHERE id = $6 AND document_id = $7 AND school_id = $8`,
		item.HighlightText, item.NoteContent, item.Color, rectJSON, now, annotationID, docID, item.SchoolID,
	)
	if err != nil {
		return repository.DocumentAnnotationItem{}, apierror.Internal("Failed to update annotation")
	}
	item.CreatedAt = repository.FormatISO(createdAt)
	item.UpdatedAt = repository.FormatISO(now)
	return item, nil
}

func (s *TextbookService) DeleteAnnotation(ctx context.Context, user *auth.AuthUser, docID, annotationID string) error {
	var ownerID, schoolID string
	err := s.repo.Pool().QueryRow(
		ctx,
		`SELECT user_id, school_id FROM textbook_annotations WHERE id = $1 AND document_id = $2 LIMIT 1`,
		annotationID, docID,
	).Scan(&ownerID, &schoolID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return apierror.NotFound("NOT_FOUND", "Annotation not found")
		}
		return apierror.Internal("Failed to load annotation")
	}
	if schoolID != user.SchoolID || (user.Role != "admin" && ownerID != user.ID) {
		return apierror.Forbidden("FORBIDDEN", "You can only delete your own annotations")
	}
	_, err = s.repo.Pool().Exec(ctx, `DELETE FROM textbook_annotations WHERE id = $1`, annotationID)
	if err != nil {
		return apierror.Internal("Failed to delete annotation")
	}
	return nil
}

type documentTextbookSyncHooks struct {
	getTextbookDetail        func(ctx context.Context, schoolID, textbookID string) (*repository.TextbookItem, []repository.TextbookChapter, error)
	updatePDFSource          func(ctx context.Context, schoolID, textbookID, srcType, srcID, filename string, fileSize int64) error
	replaceChaptersAndSyncKG func(ctx context.Context, textbookID string, rows []repository.TextbookChapterUpsertRow) ([]repository.TextbookChapter, error)
	applyChapterPageUpdates  func(ctx context.Context, updates []chapterPageUpdate) error
}

type documentTextbookSyncResult struct {
	outlineSource        string
	outlineFallback      bool
	outlineUpdated       bool
	materializedChapters []repository.TextbookChapter
}

// canMutateCustomTextbookByDocument returns true only when the target textbook is a
// school-owned custom textbook in the caller's school, the uploaded document is a
// textbook source, and the caller is either the textbook creator or a school admin.
func canMutateCustomTextbookByDocument(user *auth.AuthUser, tbItem *repository.TextbookItem, sourceType string) bool {
	if user == nil || tbItem == nil || tbItem.SchoolID == nil {
		return false
	}
	userSchool := strings.TrimSpace(user.SchoolID)
	tbSchool := strings.TrimSpace(*tbItem.SchoolID)
	if userSchool == "" || tbSchool == "" || tbSchool != userSchool {
		return false
	}
	if strings.TrimSpace(sourceType) != "textbook" {
		return false
	}
	if user.Role == "admin" {
		return true
	}
	return tbItem.CreatedByUserID != nil &&
		strings.TrimSpace(*tbItem.CreatedByUserID) != "" &&
		strings.TrimSpace(*tbItem.CreatedByUserID) == strings.TrimSpace(user.ID)
}

func (s *TextbookService) syncDocumentWithLinkedTextbook(
	ctx context.Context,
	user *auth.AuthUser,
	tbID string,
	sourceType string,
	r2Key string,
	filename string,
	fileSize int64,
	explicitChapterID *string,
	parsed *ParsedDocumentOutput,
	chunkRows []documentChunkInsertRow,
	outlineSource string,
	outlineFallback bool,
	hooks documentTextbookSyncHooks,
) (documentTextbookSyncResult, error) {
	res := documentTextbookSyncResult{
		outlineSource:   outlineSource,
		outlineFallback: outlineFallback,
	}
	if hooks.getTextbookDetail == nil {
		return res, nil
	}
	tbItem, existingFlat, tbErr := hooks.getTextbookDetail(ctx, user.SchoolID, tbID)
	if tbErr != nil {
		return res, tbErr
	}

	canMutateCustom := canMutateCustomTextbookByDocument(user, tbItem, sourceType)
	if canMutateCustom {
		if hooks.updatePDFSource != nil {
			_ = hooks.updatePDFSource(ctx, user.SchoolID, tbID, "storage", r2Key, filename, fileSize)
		}
		var candidateOutline []DocumentOutlineItem
		candidateOutline, res.outlineSource, res.outlineFallback = ResolveTextbookParseOutline(
			parsed.Outline,
			parsed.Chunks,
			tbItem.TitleZh,
			parsed.PageCount,
		)
		if res.outlineSource != "bookmark" {
			parsed.Outline = candidateOutline
			res.outlineUpdated = true
		}
		chapterRows := NormalizeOutlineToChapters(tbID, candidateOutline, parsed.PageCount)
		if len(chapterRows) > 0 && hooks.replaceChaptersAndSyncKG != nil {
			if synced, syncErr := hooks.replaceChaptersAndSyncKG(ctx, tbID, chapterRows); syncErr == nil {
				existingFlat = synced
				res.materializedChapters = synced
			}
		}
	}

	if len(existingFlat) > 0 {
		aligned := AssignChapterIDsToChunkRows(chunkRows, existingFlat, explicitChapterID)
		// Never write back page ranges to global built-in textbooks (tbItem.SchoolID == nil)
		// or from unauthorized/non-textbook document parses.
		if canMutateCustom && hooks.applyChapterPageUpdates != nil {
			updates := make([]chapterPageUpdate, 0)
			for i := range aligned {
				if i >= len(existingFlat) {
					break
				}
				ac := aligned[i]
				orig := existingFlat[i]
				if ac.StartPage == nil || *ac.StartPage <= 0 {
					continue
				}
				changed := orig.StartPage == nil || *orig.StartPage != *ac.StartPage ||
					(ac.EndPage != nil && (orig.EndPage == nil || *orig.EndPage != *ac.EndPage))
				if changed {
					updates = append(updates, chapterPageUpdate{
						id:        ac.ID,
						startPage: ac.StartPage,
						endPage:   ac.EndPage,
					})
				}
			}
			if len(updates) > 0 {
				_ = hooks.applyChapterPageUpdates(ctx, updates)
			}
		}
		if len(res.materializedChapters) > 0 {
			res.materializedChapters = aligned
		}
	}

	return res, nil
}
