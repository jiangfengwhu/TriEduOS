package repository

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/storage"
)

type TextbookRepository struct {
	pool *pgxpool.Pool
}

func NewTextbookRepository(pool *pgxpool.Pool) *TextbookRepository {
	return &TextbookRepository{pool: pool}
}

func (r *TextbookRepository) Pool() *pgxpool.Pool {
	return r.pool
}

// ==================== Regions, Textbooks & Chapters ====================

type CurriculumRegion struct {
	Code                string `json:"code"`
	NameZh              string `json:"nameZh"`
	NameEn              string `json:"nameEn"`
	DefaultSchoolSystem string `json:"defaultSchoolSystem"`
	StageNoteZh         string `json:"stageNoteZh"`
	StageNoteEn         string `json:"stageNoteEn"`
	DescriptionZh       string `json:"descriptionZh"`
	DescriptionEn       string `json:"descriptionEn"`
	SortOrder           int    `json:"sortOrder"`
	TextbookCount       int    `json:"textbookCount"`
	SubjectCount        int    `json:"subjectCount"`
}

type TextbookItem struct {
	ID                   string `json:"id"`
	RegionCode           string `json:"regionCode"`
	RegionNameZh         string `json:"regionNameZh,omitempty"`
	RegionNameEn         string `json:"regionNameEn,omitempty"`
	Stage                string `json:"stage"`
	SchoolSystem         string `json:"schoolSystem"`
	GradeLevel           int    `json:"gradeLevel"`
	Semester             string `json:"semester"`
	SemesterEn           string `json:"semesterEn"`
	SubjectCode          string `json:"subjectCode"`
	SubjectZh            string `json:"subjectZh"`
	SubjectEn            string `json:"subjectEn"`
	TitleZh              string `json:"titleZh"`
	TitleEn              string `json:"titleEn"`
	EditionName          string `json:"editionName"`
	Publisher            string `json:"publisher"`
	RevisionYear         int    `json:"revisionYear"`
	CurriculumStandardZh string `json:"curriculumStandardZh"`
	CurriculumStandardEn string `json:"curriculumStandardEn"`
	ChapterCount         int    `json:"chapterCount,omitempty"`
	PDFSourceType        string `json:"-"`
	PDFSourceID          string `json:"-"`
	HasPDF               bool   `json:"hasPdf"`
	PDFFilename          string `json:"pdfFilename,omitempty"`
	PDFFileSize          int64  `json:"pdfFileSize,omitempty"`
	CoverAccent          string  `json:"coverAccent,omitempty"`
	RevisionLabel        string  `json:"revisionLabel,omitempty"`
	PDFURL               string  `json:"pdfUrl,omitempty"`
	SchoolID             *string `json:"schoolId,omitempty"`
	CreatedByUserID      *string `json:"createdByUserId,omitempty"`
	IsCustom             bool    `json:"isCustom,omitempty"`
}

// TextbookPDFSource holds minimal fields required by the streaming PDF proxy.
type TextbookPDFSource struct {
	ID            string
	TitleZh       string
	PDFSourceType string
	PDFSourceID   string
	PDFFilename   string
	PDFFileSize   int64
	SchoolID      *string
}

const (
	textbookItemBasePrefixColumns = `t.id, t.region_code, COALESCE(cr.name_zh, ''), COALESCE(cr.name_en, ''),
		t.stage, t.school_system, t.grade_level, t.semester, t.semester_en,
		t.subject_code, t.subject_zh, t.subject_en,
		t.title_zh, t.title_en, t.edition_name, t.publisher, t.revision_year,
		t.curriculum_standard_zh, t.curriculum_standard_en`

	textbookItemBaseSuffixColumns = `t.pdf_source_type, t.pdf_source_id, t.pdf_filename, t.pdf_file_size,
		t.cover_accent, t.revision_label, t.school_id, t.created_by_user_id`

	textbookItemColumns = textbookItemBasePrefixColumns + `,
		` + textbookItemBaseSuffixColumns

	textbookItemColumnsWithChapterCount = textbookItemBasePrefixColumns + `,
		(SELECT COUNT(*) FROM textbook_chapters tc WHERE tc.textbook_id = t.id),
		` + textbookItemBaseSuffixColumns

	textbookRegionLeftJoin = `LEFT JOIN curriculum_regions cr ON cr.code = t.region_code`

	oerQuestionColumns = `q.id, q.source_id, s.name, s.content_license, q.external_id, q.subject_code,
		q.difficulty, q.question_text, q.options_json, q.answer_key, q.explanation,
		q.knowledge_point_routes_json, q.knowledge_node_id, q.locale, q.created_at`
)

func textbookItemScanDests(it *TextbookItem, includeChapterCount bool) []any {
	dests := make([]any, 0, 28)
	dests = append(dests,
		&it.ID, &it.RegionCode, &it.RegionNameZh, &it.RegionNameEn, &it.Stage, &it.SchoolSystem,
		&it.GradeLevel, &it.Semester, &it.SemesterEn, &it.SubjectCode, &it.SubjectZh, &it.SubjectEn,
		&it.TitleZh, &it.TitleEn, &it.EditionName, &it.Publisher, &it.RevisionYear,
		&it.CurriculumStandardZh, &it.CurriculumStandardEn,
	)
	if includeChapterCount {
		dests = append(dests, &it.ChapterCount)
	}
	dests = append(dests,
		&it.PDFSourceType, &it.PDFSourceID, &it.PDFFilename, &it.PDFFileSize,
		&it.CoverAccent, &it.RevisionLabel, &it.SchoolID, &it.CreatedByUserID,
	)
	return dests
}

func scanTextbookItemWithExtras(s rowScanner, prefix []any, includeChapterCount bool, suffix ...any) (TextbookItem, error) {
	var it TextbookItem
	tbDests := textbookItemScanDests(&it, includeChapterCount)
	dests := make([]any, 0, len(prefix)+len(tbDests)+len(suffix))
	dests = append(dests, prefix...)
	dests = append(dests, tbDests...)
	dests = append(dests, suffix...)
	if err := s.Scan(dests...); err != nil {
		return TextbookItem{}, err
	}
	hydrateTextbookPDFFields(&it)
	return it, nil
}

func scanTextbookItem(s rowScanner, includeChapterCount bool) (TextbookItem, error) {
	return scanTextbookItemWithExtras(s, nil, includeChapterCount)
}

func scanOERQuestionItem(s rowScanner) (OERQuestionItem, error) {
	var (
		it      OERQuestionItem
		optJSON string
		kpJSON  string
		ca      time.Time
	)
	if err := s.Scan(
		&it.ID, &it.SourceID, &it.SourceName, &it.ContentLicense, &it.ExternalID, &it.SubjectCode,
		&it.Difficulty, &it.QuestionText, &optJSON, &it.AnswerKey, &it.Explanation,
		&kpJSON, &it.KnowledgeNodeID, &it.Locale, &ca,
	); err != nil {
		return OERQuestionItem{}, err
	}
	it.Options = make([]string, 0)
	_ = json.Unmarshal([]byte(optJSON), &it.Options)
	if it.Options == nil {
		it.Options = make([]string, 0)
	}
	it.KnowledgePointRoutes = make([]string, 0)
	_ = json.Unmarshal([]byte(kpJSON), &it.KnowledgePointRoutes)
	if it.KnowledgePointRoutes == nil {
		it.KnowledgePointRoutes = make([]string, 0)
	}
	it.CreatedAt = FormatISO(ca)
	return it, nil
}

func hydrateTextbookPDFFields(it *TextbookItem) {
	if it == nil {
		return
	}
	it.IsCustom = it.SchoolID != nil && strings.TrimSpace(*it.SchoolID) != ""
	if strings.TrimSpace(it.PDFSourceID) != "" {
		it.HasPDF = true
		it.PDFURL = "/api/textbooks/" + it.ID + "/pdf"
	} else {
		it.HasPDF = false
		it.PDFURL = ""
	}
}

type TextbookChapter struct {
	ID                 string            `json:"id"`
	TextbookID         string            `json:"textbookId"`
	ParentID           *string           `json:"parentId"`
	SortOrder          int               `json:"sortOrder"`
	NodeType           string            `json:"nodeType"`
	Code               string            `json:"code"`
	TitleZh            string            `json:"titleZh"`
	TitleEn            string            `json:"titleEn"`
	LearningObjectives string            `json:"learningObjectives"`
	KeyPoints          []string          `json:"keyPoints"`
	CurriculumStandard string            `json:"curriculumStandard"`
	StartPage          *int              `json:"startPage,omitempty"`
	EndPage            *int              `json:"endPage,omitempty"`
	Children           []TextbookChapter `json:"children"`
}

type TextbookBinding struct {
	ID          string       `json:"id"`
	SchoolID    string       `json:"schoolId"`
	ClassID     string       `json:"classId"`
	ClassName   string       `json:"className"`
	ClassNameEn string       `json:"classNameEn"`
	Stage       string       `json:"stage"`
	SubjectCode string       `json:"subjectCode"`
	SubjectZh   string       `json:"subjectZh"`
	TextbookID  string       `json:"textbookId"`
	TitleZh     string       `json:"titleZh"`
	TitleEn     string       `json:"titleEn"`
	RegionCode  string       `json:"regionCode"`
	EditionName string       `json:"editionName"`
	Publisher   string       `json:"publisher"`
	GradeLevel  int          `json:"gradeLevel"`
	Semester    string       `json:"semester"`
	BoundByID   string       `json:"boundByUserId"`
	Note        string       `json:"note"`
	CreatedAt   string       `json:"createdAt"`
	UpdatedAt   string       `json:"updatedAt"`
	Textbook    TextbookItem `json:"textbook"`
}

func (r *TextbookRepository) ListRegions(ctx context.Context) ([]CurriculumRegion, error) {
	return r.ListRegionsForSchool(ctx, "")
}

func (r *TextbookRepository) ListRegionsForSchool(ctx context.Context, schoolID string) ([]CurriculumRegion, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	sid := strings.TrimSpace(schoolID)
	var (
		rows pgx.Rows
		err  error
	)
	if sid != "" {
		rows, err = r.pool.Query(
			ctx,
			`SELECT r.code, r.name_zh, r.name_en, r.default_school_system, r.stage_note_zh, r.stage_note_en,
			        r.description_zh, r.description_en, r.sort_order,
			        COUNT(t.id)::int AS textbook_count,
			        COUNT(DISTINCT t.subject_code)::int AS subject_count
			 FROM curriculum_regions r
			 LEFT JOIN textbooks t ON t.region_code = r.code AND (t.school_id IS NULL OR t.school_id = $1)
			 GROUP BY r.code, r.name_zh, r.name_en, r.default_school_system, r.stage_note_zh, r.stage_note_en,
			          r.description_zh, r.description_en, r.sort_order
			 ORDER BY r.sort_order ASC, r.code ASC`,
			sid,
		)
	} else {
		rows, err = r.pool.Query(
			ctx,
			`SELECT r.code, r.name_zh, r.name_en, r.default_school_system, r.stage_note_zh, r.stage_note_en,
			        r.description_zh, r.description_en, r.sort_order,
			        COUNT(t.id)::int AS textbook_count,
			        COUNT(DISTINCT t.subject_code)::int AS subject_count
			 FROM curriculum_regions r
			 LEFT JOIN textbooks t ON t.region_code = r.code AND t.school_id IS NULL
			 GROUP BY r.code, r.name_zh, r.name_en, r.default_school_system, r.stage_note_zh, r.stage_note_en,
			          r.description_zh, r.description_en, r.sort_order
			 ORDER BY r.sort_order ASC, r.code ASC`,
		)
	}
	if err != nil {
		return nil, apierror.Internal("Failed to list curriculum regions")
	}
	defer rows.Close()
	items := make([]CurriculumRegion, 0)
	for rows.Next() {
		var it CurriculumRegion
		if err := rows.Scan(&it.Code, &it.NameZh, &it.NameEn, &it.DefaultSchoolSystem, &it.StageNoteZh,
			&it.StageNoteEn, &it.DescriptionZh, &it.DescriptionEn, &it.SortOrder,
			&it.TextbookCount, &it.SubjectCount); err != nil {
			return nil, apierror.Internal("Failed to scan curriculum region")
		}
		items = append(items, it)
	}
	if err := rows.Err(); err != nil {
		return nil, apierror.Internal("Failed to list curriculum regions")
	}
	return items, nil
}

type TextbookFilter struct {
	SchoolID     string
	Region       string
	Stage        string
	SchoolSystem string
	Grade        int
	Semester     string
	Subject      string
	Publisher    string
	Q            string
	HasPDF       *bool
}

func (r *TextbookRepository) ListTextbooks(ctx context.Context, f TextbookFilter) ([]TextbookItem, map[string]any, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, nil, err
	}
	conds := []string{"1=1"}
	args := make([]any, 0)
	idx := 1
	addCond := func(expr string, val any) {
		conds = append(conds, fmt.Sprintf(expr, idx))
		args = append(args, val)
		idx++
	}
	if sid := strings.TrimSpace(f.SchoolID); sid != "" {
		addCond("(t.school_id IS NULL OR t.school_id = $%d)", sid)
	} else {
		conds = append(conds, "t.school_id IS NULL")
	}
	if f.Region != "" {
		addCond("t.region_code = $%d", f.Region)
	}
	if f.Stage != "" {
		addCond("t.stage = $%d", f.Stage)
	}
	if f.SchoolSystem != "" {
		addCond("t.school_system = $%d", f.SchoolSystem)
	}
	if f.Grade > 0 {
		addCond("t.grade_level = $%d", f.Grade)
	}
	if f.Semester != "" {
		addCond("t.semester = $%d", f.Semester)
	}
	if f.Subject != "" {
		conds = append(conds, fmt.Sprintf("(t.subject_code = $%d OR t.subject_zh = $%d)", idx, idx))
		args = append(args, f.Subject)
		idx++
	}
	if f.Publisher != "" {
		addCond("t.publisher = $%d", f.Publisher)
	}
	if f.Q != "" {
		like := "%" + f.Q + "%"
		conds = append(conds, fmt.Sprintf("(t.title_zh ILIKE $%d OR t.title_en ILIKE $%d OR t.publisher ILIKE $%d OR t.edition_name ILIKE $%d)", idx, idx, idx, idx))
		args = append(args, like)
		idx++
	}
	if f.HasPDF != nil {
		if *f.HasPDF {
			conds = append(conds, "t.pdf_source_id <> ''")
		} else {
			conds = append(conds, "t.pdf_source_id = ''")
		}
	}

	query := `
		SELECT ` + textbookItemColumnsWithChapterCount + `
		FROM textbooks t
		` + textbookRegionLeftJoin + `
		WHERE ` + strings.Join(conds, " AND ") + `
		ORDER BY CASE WHEN t.school_id IS NOT NULL THEN 0 ELSE 1 END, t.grade_level ASC, t.subject_code ASC, t.semester ASC
		LIMIT 200`

	rows, err := r.pool.Query(ctx, query, args...)
	if err != nil {
		return nil, nil, apierror.Internal("Failed to list textbooks")
	}
	defer rows.Close()

	items := make([]TextbookItem, 0)
	subjectsSet := make(map[string]struct{})
	publishersSet := make(map[string]struct{})
	gradesSet := make(map[int]struct{})
	bySubject := make(map[string]int)
	byGrade := make(map[string]int)
	bySchoolSystem := make(map[string]int)
	for rows.Next() {
		it, err := scanTextbookItem(rows, true)
		if err != nil {
			return nil, nil, apierror.Internal("Failed to scan textbook")
		}
		items = append(items, it)
		subjectsSet[it.SubjectCode] = struct{}{}
		publishersSet[it.Publisher] = struct{}{}
		gradesSet[it.GradeLevel] = struct{}{}
		bySubject[it.SubjectCode]++
		byGrade[strconv.Itoa(it.GradeLevel)]++
		if it.SchoolSystem != "" {
			bySchoolSystem[it.SchoolSystem]++
		}
	}
	if err := rows.Err(); err != nil {
		return nil, nil, apierror.Internal("Failed to list textbooks")
	}

	subjects := make([]string, 0, len(subjectsSet))
	for s := range subjectsSet {
		subjects = append(subjects, s)
	}
	publishers := make([]string, 0, len(publishersSet))
	for p := range publishersSet {
		publishers = append(publishers, p)
	}
	grades := make([]int, 0, len(gradesSet))
	for g := range gradesSet {
		grades = append(grades, g)
	}

	facets := map[string]any{
		"subjects":       subjects,
		"publishers":     publishers,
		"grades":         grades,
		"total":          len(items),
		"bySubject":      bySubject,
		"byGrade":        byGrade,
		"bySchoolSystem": bySchoolSystem,
	}
	return items, facets, nil
}

func (r *TextbookRepository) GetTextbookDetail(ctx context.Context, textbookID string) (*TextbookItem, []TextbookChapter, []TextbookChapter, error) {
	return r.GetTextbookDetailForSchool(ctx, "", textbookID)
}

func (r *TextbookRepository) GetTextbookDetailForSchool(ctx context.Context, schoolID, textbookID string) (*TextbookItem, []TextbookChapter, []TextbookChapter, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, nil, nil, err
	}
	tb, err := scanTextbookItem(r.pool.QueryRow(
		ctx,
		`SELECT `+textbookItemColumns+`
		 FROM textbooks t
		 `+textbookRegionLeftJoin+`
		 WHERE t.id = $1 LIMIT 1`,
		textbookID,
	), false)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil, nil, apierror.NotFound("NOT_FOUND", "Textbook not found")
		}
		return nil, nil, nil, apierror.Internal("Failed to load textbook")
	}
	if tb.SchoolID != nil && strings.TrimSpace(*tb.SchoolID) != "" {
		if sid := strings.TrimSpace(schoolID); sid == "" || strings.TrimSpace(*tb.SchoolID) != sid {
			return nil, nil, nil, apierror.NotFound("NOT_FOUND", "Textbook not found")
		}
	}

	rows, err := r.pool.Query(
		ctx,
		`SELECT id, textbook_id, parent_id, sort_order, node_type, code, title_zh, title_en,
		        learning_objectives, key_points_json, curriculum_standard, start_page, end_page
		 FROM textbook_chapters
		 WHERE textbook_id = $1
		 ORDER BY sort_order ASC, id ASC`,
		textbookID,
	)
	if err != nil {
		return nil, nil, nil, apierror.Internal("Failed to load textbook chapters")
	}
	defer rows.Close()

	flat := make([]TextbookChapter, 0)
	byParent := make(map[string][]TextbookChapter)
	roots := make([]TextbookChapter, 0)
	for rows.Next() {
		var ch TextbookChapter
		var kpJSON string
		if err := rows.Scan(
			&ch.ID, &ch.TextbookID, &ch.ParentID, &ch.SortOrder, &ch.NodeType, &ch.Code,
			&ch.TitleZh, &ch.TitleEn, &ch.LearningObjectives, &kpJSON, &ch.CurriculumStandard,
			&ch.StartPage, &ch.EndPage,
		); err != nil {
			return nil, nil, nil, apierror.Internal("Failed to scan textbook chapter")
		}
		ch.KeyPoints = make([]string, 0)
		_ = json.Unmarshal([]byte(kpJSON), &ch.KeyPoints)
		if ch.KeyPoints == nil {
			ch.KeyPoints = make([]string, 0)
		}
		ch.Children = make([]TextbookChapter, 0)
		flat = append(flat, ch)
		if ch.ParentID == nil || *ch.ParentID == "" {
			roots = append(roots, ch)
		} else {
			byParent[*ch.ParentID] = append(byParent[*ch.ParentID], ch)
		}
	}
	if err := rows.Err(); err != nil {
		return nil, nil, nil, apierror.Internal("Failed to load textbook chapters")
	}
	for i := range roots {
		kids := byParent[roots[i].ID]
		if kids == nil {
			kids = make([]TextbookChapter, 0)
		}
		roots[i].Children = kids
	}
	tb.ChapterCount = len(flat)
	return &tb, roots, flat, nil
}

func (r *TextbookRepository) GetTextbookPDFSource(ctx context.Context, textbookID string) (*TextbookPDFSource, error) {
	return r.GetTextbookPDFSourceForSchool(ctx, "", textbookID)
}

func (r *TextbookRepository) GetTextbookPDFSourceForSchool(ctx context.Context, schoolID, textbookID string) (*TextbookPDFSource, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	var src TextbookPDFSource
	err := r.pool.QueryRow(
		ctx,
		`SELECT id, title_zh, pdf_source_type, pdf_source_id, pdf_filename, pdf_file_size, school_id
		 FROM textbooks
		 WHERE id = $1
		 LIMIT 1`,
		textbookID,
	).Scan(&src.ID, &src.TitleZh, &src.PDFSourceType, &src.PDFSourceID, &src.PDFFilename, &src.PDFFileSize, &src.SchoolID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, apierror.NotFound("NOT_FOUND", "Textbook not found")
		}
		return nil, apierror.Internal("Failed to load textbook PDF source")
	}
	if src.SchoolID != nil && strings.TrimSpace(*src.SchoolID) != "" {
		if sid := strings.TrimSpace(schoolID); sid == "" || strings.TrimSpace(*src.SchoolID) != sid {
			return nil, apierror.NotFound("NOT_FOUND", "Textbook not found")
		}
	}
	return &src, nil
}

func (r *TextbookRepository) ListBindings(ctx context.Context, schoolID string, classIDs []string) ([]TextbookBinding, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	var (
		rows pgx.Rows
		err  error
	)
	base := `
		SELECT ct.id, ct.school_id, ct.class_id, gc.class_name, gc.class_name_en, gc.stage,
		       ct.subject_code, ct.subject_zh, ct.textbook_id,
		       ` + textbookItemColumnsWithChapterCount + `,
		       ct.bound_by_user_id, ct.note, ct.created_at, ct.updated_at
		FROM class_textbooks ct
		JOIN grades_classes gc ON gc.id = ct.class_id
		JOIN textbooks t ON t.id = ct.textbook_id
		` + textbookRegionLeftJoin + `
	`
	if len(classIDs) > 0 {
		rows, err = r.pool.Query(ctx, base+` WHERE ct.school_id = $1 AND (t.school_id IS NULL OR t.school_id = $1) AND ct.class_id = ANY($2) ORDER BY ct.updated_at DESC`, schoolID, classIDs)
	} else {
		rows, err = r.pool.Query(ctx, base+` WHERE ct.school_id = $1 AND (t.school_id IS NULL OR t.school_id = $1) ORDER BY ct.updated_at DESC`, schoolID)
	}
	if err != nil {
		return nil, apierror.Internal("Failed to list textbook bindings")
	}
	defer rows.Close()

	items := make([]TextbookBinding, 0)
	for rows.Next() {
		var b TextbookBinding
		var createdAt, updatedAt time.Time
		tb, err := scanTextbookItemWithExtras(
			rows,
			[]any{
				&b.ID, &b.SchoolID, &b.ClassID, &b.ClassName, &b.ClassNameEn, &b.Stage,
				&b.SubjectCode, &b.SubjectZh, &b.TextbookID,
			},
			true,
			&b.BoundByID, &b.Note, &createdAt, &updatedAt,
		)
		if err != nil {
			return nil, apierror.Internal("Failed to scan textbook binding")
		}
		b.Textbook = tb
		b.TitleZh = tb.TitleZh
		b.TitleEn = tb.TitleEn
		b.RegionCode = tb.RegionCode
		b.EditionName = tb.EditionName
		b.Publisher = tb.Publisher
		b.GradeLevel = tb.GradeLevel
		b.Semester = tb.Semester
		b.CreatedAt = FormatISO(createdAt)
		b.UpdatedAt = FormatISO(updatedAt)
		items = append(items, b)
	}
	if err := rows.Err(); err != nil {
		return nil, apierror.Internal("Failed to list textbook bindings")
	}
	return items, nil
}

func (r *TextbookRepository) UpsertBinding(ctx context.Context, user *auth.AuthUser, classID, textbookID, subjectCode, note string) (*TextbookBinding, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	var tbSubjectCode, tbSubjectZh string
	if err := r.pool.QueryRow(
		ctx,
		`SELECT subject_code, subject_zh FROM textbooks WHERE id = $1 AND (school_id IS NULL OR school_id = $2) LIMIT 1`,
		textbookID, user.SchoolID,
	).Scan(&tbSubjectCode, &tbSubjectZh); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, apierror.NotFound("NOT_FOUND", "Textbook not found")
		}
		return nil, apierror.Internal("Failed to verify textbook")
	}
	if subjectCode == "" {
		subjectCode = tbSubjectCode
	}
	id := auth.NewID("ctb", 10)
	now := time.Now().UTC()
	var savedID string
	err := r.pool.QueryRow(
		ctx,
		`INSERT INTO class_textbooks (id, school_id, class_id, subject_code, subject_zh, textbook_id, bound_by_user_id, note, created_at, updated_at)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9)
		 ON CONFLICT (class_id, subject_code) DO UPDATE SET
		   textbook_id = EXCLUDED.textbook_id,
		   subject_zh = EXCLUDED.subject_zh,
		   bound_by_user_id = EXCLUDED.bound_by_user_id,
		   note = EXCLUDED.note,
		   updated_at = EXCLUDED.updated_at
		 RETURNING id`,
		id, user.SchoolID, classID, subjectCode, tbSubjectZh, textbookID, user.ID, note, now,
	).Scan(&savedID)
	if err != nil {
		return nil, apierror.Internal("Failed to save textbook binding")
	}
	list, err := r.ListBindings(ctx, user.SchoolID, []string{classID})
	if err != nil {
		return nil, err
	}
	for i := range list {
		if list[i].ID == savedID {
			return &list[i], nil
		}
	}
	return nil, apierror.Internal("Failed to reload textbook binding")
}

func (r *TextbookRepository) DeleteBinding(ctx context.Context, bindingID string) (string, string, error) {
	if err := RequirePool(r.pool); err != nil {
		return "", "", err
	}
	var schoolID, classID string
	err := r.pool.QueryRow(ctx, `SELECT school_id, class_id FROM class_textbooks WHERE id = $1 LIMIT 1`, bindingID).Scan(&schoolID, &classID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return "", "", apierror.NotFound("NOT_FOUND", "Textbook binding not found")
		}
		return "", "", apierror.Internal("Failed to fetch textbook binding")
	}
	return schoolID, classID, nil
}

func (r *TextbookRepository) ExecDeleteBinding(ctx context.Context, bindingID string) error {
	_, err := r.pool.Exec(ctx, `DELETE FROM class_textbooks WHERE id = $1`, bindingID)
	if err != nil {
		return apierror.Internal("Failed to delete textbook binding")
	}
	return nil
}

// GetBindingAuditSnapshot returns non-sensitive metadata for a class-textbook binding prior to deletion.
func (r *TextbookRepository) GetBindingAuditSnapshot(ctx context.Context, bindingID string) (map[string]any, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	var (
		id, schoolID, classID, className           string
		subjectCode, subjectZh, textbookID         string
		titleZh, titleEn, editionName              string
		boundByUserID, note                        string
	)
	err := r.pool.QueryRow(
		ctx,
		`SELECT ct.id, ct.school_id, ct.class_id, COALESCE(gc.class_name, ''),
		        COALESCE(ct.subject_code, ''), COALESCE(ct.subject_zh, ''),
		        COALESCE(ct.textbook_id, ''), COALESCE(t.title_zh, ''), COALESCE(t.title_en, ''),
		        COALESCE(t.edition_name, ''), COALESCE(ct.bound_by_user_id, ''), COALESCE(ct.note, '')
		 FROM class_textbooks ct
		 LEFT JOIN grades_classes gc ON gc.id = ct.class_id
		 LEFT JOIN textbooks t ON t.id = ct.textbook_id
		 WHERE ct.id = $1
		 LIMIT 1`,
		bindingID,
	).Scan(
		&id, &schoolID, &classID, &className,
		&subjectCode, &subjectZh, &textbookID,
		&titleZh, &titleEn, &editionName,
		&boundByUserID, &note,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil
		}
		return nil, apierror.Internal("Failed to load textbook binding audit snapshot")
	}
	snap := map[string]any{
		"bindingId":   id,
		"schoolId":    schoolID,
		"classId":     classID,
		"subjectCode": subjectCode,
		"subjectZh":   subjectZh,
		"textbookId":  textbookID,
	}
	if strings.TrimSpace(className) != "" {
		snap["className"] = strings.TrimSpace(className)
	}
	if strings.TrimSpace(titleZh) != "" {
		snap["textbookTitleZh"] = strings.TrimSpace(titleZh)
	}
	if strings.TrimSpace(titleEn) != "" {
		snap["textbookTitleEn"] = strings.TrimSpace(titleEn)
	}
	if strings.TrimSpace(editionName) != "" {
		snap["editionName"] = strings.TrimSpace(editionName)
	}
	if strings.TrimSpace(boundByUserID) != "" {
		snap["boundByUserId"] = strings.TrimSpace(boundByUserID)
	}
	if strings.TrimSpace(note) != "" {
		snap["note"] = strings.TrimSpace(note)
	}
	return snap, nil
}

// ==================== Student Chapter Progress & Bookmarks ====================

type ChapterProgressItem struct {
	ChapterID       string  `json:"chapterId"`
	Status          string  `json:"status"`
	IsBookmarked    bool    `json:"isBookmarked"`
	UpdatedAt       *string `json:"updatedAt"`
	MistakeCount    int     `json:"mistakeCount"`
	AssignmentCount int     `json:"assignmentCount"`
}

func (r *TextbookRepository) GetStudentTextbookProgress(ctx context.Context, studentID, textbookID string) (map[string]any, error) {
	return r.GetStudentTextbookProgressForSchool(ctx, "", studentID, textbookID)
}

func (r *TextbookRepository) GetStudentTextbookProgressForSchool(ctx context.Context, schoolID, studentID, textbookID string) (map[string]any, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	var tbSchoolID *string
	if err := r.pool.QueryRow(ctx, `SELECT school_id FROM textbooks WHERE id = $1 LIMIT 1`, textbookID).Scan(&tbSchoolID); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, apierror.NotFound("NOT_FOUND", "Textbook not found")
		}
		return nil, apierror.Internal("Failed to verify textbook")
	}
	if tbSchoolID != nil && strings.TrimSpace(*tbSchoolID) != "" {
		if sid := strings.TrimSpace(schoolID); sid == "" || strings.TrimSpace(*tbSchoolID) != sid {
			return nil, apierror.NotFound("NOT_FOUND", "Textbook not found")
		}
	}

	var (
		chapterIDs    = make([]string, 0)
		progMap       = make(map[string]ChapterProgressItem)
		mistakeCounts = make(map[string]int)
		asgCounts     = make(map[string]int)
	)

	g, gctx := observability.SafeGroupWithContext(ctx, "textbook_student_progress")

	g.Go(func() error {
		chRows, err := r.pool.Query(gctx, `SELECT id FROM textbook_chapters WHERE textbook_id = $1 ORDER BY sort_order ASC`, textbookID)
		if err != nil {
			return apierror.Internal("Failed to load chapters")
		}
		defer chRows.Close()
		localIDs := make([]string, 0)
		for chRows.Next() {
			var cid string
			if err := chRows.Scan(&cid); err != nil {
				return apierror.Internal("Failed to scan chapter")
			}
			localIDs = append(localIDs, cid)
		}
		if err := chRows.Err(); err != nil {
			return apierror.Internal("Failed to load chapters")
		}
		chapterIDs = localIDs
		return nil
	})

	g.Go(func() error {
		localProg := make(map[string]ChapterProgressItem)
		pRows, err := r.pool.Query(
			gctx,
			`SELECT chapter_id, status, is_bookmarked, updated_at
			 FROM student_chapter_progress
			 WHERE student_user_id = $1 AND textbook_id = $2`,
			studentID, textbookID,
		)
		if err == nil {
			defer pRows.Close()
			for pRows.Next() {
				var cid, st string
				var bm int
				var upd time.Time
				if err := pRows.Scan(&cid, &st, &bm, &upd); err != nil {
					return apierror.Internal("Failed to scan chapter progress")
				}
				iso := FormatISO(upd)
				localProg[cid] = ChapterProgressItem{
					ChapterID: cid, Status: st, IsBookmarked: bm == 1, UpdatedAt: &iso,
				}
			}
			if err := pRows.Err(); err != nil {
				return apierror.Internal("Failed to load chapter progress")
			}
		}
		progMap = localProg
		return nil
	})

	// Mistake badge counts per chapter
	g.Go(func() error {
		localMistakes := make(map[string]int)
		mRows, err := r.pool.Query(
			gctx,
			`SELECT chapter_id, COUNT(*) FROM student_mistakes
			 WHERE student_user_id = $1 AND textbook_id = $2 AND chapter_id IS NOT NULL
			 GROUP BY chapter_id`,
			studentID, textbookID,
		)
		if err == nil {
			defer mRows.Close()
			for mRows.Next() {
				var cid string
				var cnt int
				if err := mRows.Scan(&cid, &cnt); err != nil {
					return apierror.Internal("Failed to scan chapter mistake count")
				}
				localMistakes[cid] = cnt
			}
			if err := mRows.Err(); err != nil {
				return apierror.Internal("Failed to load chapter mistake counts")
			}
		}
		mistakeCounts = localMistakes
		return nil
	})

	// Assignment badge counts per chapter
	g.Go(func() error {
		localAsgs := make(map[string]int)
		aRows, err := r.pool.Query(
			gctx,
			`SELECT a.chapter_id, COUNT(*) FROM assignments a
			 JOIN class_enrollments ce ON ce.class_id = a.class_id AND ce.student_user_id = $1
			 WHERE a.textbook_id = $2 AND a.chapter_id IS NOT NULL AND a.status != 'draft' AND a.deleted_at IS NULL
			 GROUP BY a.chapter_id`,
			studentID, textbookID,
		)
		if err == nil {
			defer aRows.Close()
			for aRows.Next() {
				var cid string
				var cnt int
				if err := aRows.Scan(&cid, &cnt); err != nil {
					return apierror.Internal("Failed to scan chapter assignment count")
				}
				localAsgs[cid] = cnt
			}
			if err := aRows.Err(); err != nil {
				return apierror.Internal("Failed to load chapter assignment counts")
			}
		}
		asgCounts = localAsgs
		return nil
	})

	if err := g.Wait(); err != nil {
		return nil, err
	}

	chapters := make([]ChapterProgressItem, 0, len(chapterIDs))
	mastered, inProgress, bookmarked := 0, 0, 0
	for _, cid := range chapterIDs {
		it, ok := progMap[cid]
		if !ok {
			it = ChapterProgressItem{ChapterID: cid, Status: "not_started"}
		}
		it.MistakeCount = mistakeCounts[cid]
		it.AssignmentCount = asgCounts[cid]
		if it.Status == "mastered" {
			mastered++
		} else if it.Status == "in_progress" {
			inProgress++
		}
		if it.IsBookmarked {
			bookmarked++
		}
		chapters = append(chapters, it)
	}
	completionPct := 0
	if len(chapterIDs) > 0 {
		completionPct = (mastered * 100) / len(chapterIDs)
	}

	return map[string]any{
		"textbookId": textbookID,
		"summary": map[string]any{
			"totalChapters": len(chapterIDs),
			"mastered":      mastered,
			"inProgress":    inProgress,
			"bookmarked":    bookmarked,
			"completionPct": completionPct,
		},
		"chapters": chapters,
	}, nil
}

func (r *TextbookRepository) UpsertStudentChapterProgress(
	ctx context.Context,
	user *auth.AuthUser,
	textbookID, chapterID string,
	status *string,
	isBookmarked *bool,
) (ChapterProgressItem, error) {
	if err := RequirePool(r.pool); err != nil {
		return ChapterProgressItem{}, err
	}
	var exists int
	if err := r.pool.QueryRow(
		ctx,
		`SELECT 1
		 FROM textbook_chapters tc
		 JOIN textbooks t ON t.id = tc.textbook_id
		 WHERE tc.id = $1 AND tc.textbook_id = $2
		   AND (t.school_id IS NULL OR t.school_id = $3)
		 LIMIT 1`,
		chapterID, textbookID, user.SchoolID,
	).Scan(&exists); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return ChapterProgressItem{}, apierror.NotFound("NOT_FOUND", "Textbook chapter not found")
		}
		return ChapterProgressItem{}, apierror.Internal("Failed to verify chapter")
	}

	curStatus := "not_started"
	curBm := 0
	_ = r.pool.QueryRow(
		ctx,
		`SELECT status, is_bookmarked FROM student_chapter_progress WHERE student_user_id = $1 AND chapter_id = $2 LIMIT 1`,
		user.ID, chapterID,
	).Scan(&curStatus, &curBm)

	if status != nil && (*status == "not_started" || *status == "in_progress" || *status == "mastered") {
		curStatus = *status
	}
	if isBookmarked != nil {
		if *isBookmarked {
			curBm = 1
		} else {
			curBm = 0
		}
	}

	now := time.Now().UTC()
	_, err := r.pool.Exec(
		ctx,
		`INSERT INTO student_chapter_progress (id, school_id, student_user_id, textbook_id, chapter_id, status, is_bookmarked, updated_at)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
		 ON CONFLICT (student_user_id, chapter_id) DO UPDATE SET
		   status = EXCLUDED.status,
		   is_bookmarked = EXCLUDED.is_bookmarked,
		   updated_at = EXCLUDED.updated_at`,
		auth.NewID("scp", 10), user.SchoolID, user.ID, textbookID, chapterID, curStatus, curBm, now,
	)
	if err != nil {
		return ChapterProgressItem{}, apierror.Internal("Failed to save chapter progress")
	}
	iso := FormatISO(now)
	return ChapterProgressItem{
		ChapterID:    chapterID,
		Status:       curStatus,
		IsBookmarked: curBm == 1,
		UpdatedAt:    &iso,
	}, nil
}

// ==================== Knowledge Graph & OER ====================

type KnowledgeNodeRow struct {
	ID           string  `json:"id"`
	SubjectCode  string  `json:"subjectCode"`
	SubjectZh    string  `json:"subjectZh"`
	SubjectEn    string  `json:"subjectEn"`
	NameZh       string  `json:"nameZh"`
	NameEn       string  `json:"nameEn"`
	Stage        string  `json:"stage"`
	GradeLevel   int     `json:"gradeLevel"`
	TextbookID   *string `json:"textbookId"`
	ChapterID    *string `json:"chapterId"`
	Difficulty   string  `json:"difficulty"`
	Description  string  `json:"description"`
	PKnow        float64 `json:"pKnow"`
	MasteryBand  string  `json:"masteryBand"`
	Attempts     int     `json:"attempts"`
	CorrectCnt   int     `json:"correctCount"`
	MistakeCount int     `json:"mistakeCount"`
	LastEventAt  *string `json:"lastEventAt"`
}

type KnowledgeEdgeRow struct {
	ID           string  `json:"id"`
	SourceNodeID string  `json:"sourceNodeId"`
	TargetNodeID string  `json:"targetNodeId"`
	RelationType string  `json:"relationType"`
	Weight       float64 `json:"weight"`
	CreatedAt    string  `json:"createdAt"`
}

func buildKnowledgeNodesQuery(schoolID, studentID, subject string) (string, []any) {
	sid := strings.TrimSpace(schoolID)
	subj := strings.TrimSpace(subject)

	args := []any{studentID}
	nextArg := 2

	subjCond := ""
	if subj != "" {
		subjCond = fmt.Sprintf("(kn.subject_code = $%d OR kn.subject_zh = $%d)", nextArg, nextArg)
		args = append(args, subj)
		nextArg++
	}

	schoolCond := "tb.school_id IS NULL"
	mistakeSchoolCond := ""
	if sid != "" {
		schoolCond = fmt.Sprintf("(tb.school_id IS NULL OR tb.school_id = $%d)", nextArg)
		mistakeSchoolCond = fmt.Sprintf(" AND sm.school_id = $%d", nextArg)
		args = append(args, sid)
	}

	whereClause := schoolCond
	orderBy := "ORDER BY kn.subject_code ASC, kn.grade_level ASC, kn.id ASC"
	if subjCond != "" {
		whereClause = subjCond + " AND " + schoolCond
		orderBy = "ORDER BY kn.grade_level ASC, kn.id ASC"
	}

	query := `SELECT kn.id, kn.subject_code, kn.subject_zh, kn.subject_en, kn.name_zh, kn.name_en,
	        kn.stage, kn.grade_level, kn.textbook_id, kn.chapter_id, kn.difficulty, kn.description,
	        COALESCE(m.p_know, 0.25), COALESCE(m.attempts, 0), COALESCE(m.correct_count, 0),
	        COALESCE(mc.mistake_count, 0), m.last_event_at
	 FROM knowledge_nodes kn
	 LEFT JOIN textbooks tb ON tb.id = kn.textbook_id
	 LEFT JOIN student_knowledge_mastery m ON m.node_id = kn.id AND m.student_user_id = $1
	 LEFT JOIN (
	     SELECT kn_m.id AS node_id, COUNT(DISTINCT sm.id)::int AS mistake_count
	     FROM knowledge_nodes kn_m
	     JOIN student_mistakes sm
	       ON sm.student_user_id = $1
	      AND sm.mastery_status != 'mastered'` + mistakeSchoolCond + `
	      AND (
	          (
	              kn_m.chapter_id IS NOT NULL
	              AND BTRIM(kn_m.chapter_id) != ''
	              AND sm.chapter_id = kn_m.chapter_id
	          )
	          OR (
	              BTRIM(sm.knowledge_point) != ''
	              AND (
	                  (BTRIM(kn_m.name_zh) != '' AND LOWER(BTRIM(sm.knowledge_point)) = LOWER(BTRIM(kn_m.name_zh)))
	                  OR (BTRIM(kn_m.name_en) != '' AND LOWER(BTRIM(sm.knowledge_point)) = LOWER(BTRIM(kn_m.name_en)))
	              )
	              AND BTRIM(sm.subject) != ''
	              AND (
	                  (BTRIM(kn_m.subject_zh) != '' AND (
	                      LOWER(BTRIM(sm.subject)) = LOWER(BTRIM(kn_m.subject_zh))
	                      OR LOWER(BTRIM(SPLIT_PART(sm.subject, '/', 1))) = LOWER(BTRIM(kn_m.subject_zh))
	                      OR (STRPOS(sm.subject, '/') > 0 AND LOWER(BTRIM(SPLIT_PART(sm.subject, '/', 2))) = LOWER(BTRIM(kn_m.subject_zh)))
	                  ))
	                  OR (BTRIM(kn_m.subject_en) != '' AND (
	                      LOWER(BTRIM(sm.subject)) = LOWER(BTRIM(kn_m.subject_en))
	                      OR LOWER(BTRIM(SPLIT_PART(sm.subject, '/', 1))) = LOWER(BTRIM(kn_m.subject_en))
	                      OR (STRPOS(sm.subject, '/') > 0 AND LOWER(BTRIM(SPLIT_PART(sm.subject, '/', 2))) = LOWER(BTRIM(kn_m.subject_en)))
	                  ))
	                  OR (BTRIM(kn_m.subject_code) != '' AND (
	                      LOWER(BTRIM(sm.subject)) = LOWER(BTRIM(kn_m.subject_code))
	                      OR LOWER(BTRIM(SPLIT_PART(sm.subject, '/', 1))) = LOWER(BTRIM(kn_m.subject_code))
	                      OR (STRPOS(sm.subject, '/') > 0 AND LOWER(BTRIM(SPLIT_PART(sm.subject, '/', 2))) = LOWER(BTRIM(kn_m.subject_code)))
	                  ))
	              )
	          )
	      )
	     GROUP BY kn_m.id
	 ) mc ON mc.node_id = kn.id
	 WHERE ` + whereClause + `
	 ` + orderBy

	return query, args
}

func (r *TextbookRepository) ListKnowledgeNodesAndEdges(ctx context.Context, studentID, subject string) ([]KnowledgeNodeRow, []KnowledgeEdgeRow, error) {
	return r.ListKnowledgeNodesAndEdgesForSchool(ctx, "", studentID, subject)
}

func (r *TextbookRepository) ListKnowledgeNodesAndEdgesForSchool(ctx context.Context, schoolID, studentID, subject string) ([]KnowledgeNodeRow, []KnowledgeEdgeRow, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, nil, err
	}
	query, args := buildKnowledgeNodesQuery(schoolID, studentID, subject)
	rows, err := r.pool.Query(ctx, query, args...)
	if err != nil {
		return nil, nil, apierror.Internal("Failed to load knowledge graph nodes")
	}
	nodes := make([]KnowledgeNodeRow, 0)
	nodeIDs := make([]string, 0)
	for rows.Next() {
		var n KnowledgeNodeRow
		var lastAt *time.Time
		if err := rows.Scan(
			&n.ID, &n.SubjectCode, &n.SubjectZh, &n.SubjectEn, &n.NameZh, &n.NameEn,
			&n.Stage, &n.GradeLevel, &n.TextbookID, &n.ChapterID, &n.Difficulty, &n.Description,
			&n.PKnow, &n.Attempts, &n.CorrectCnt, &n.MistakeCount, &lastAt,
		); err != nil {
			rows.Close()
			return nil, nil, apierror.Internal("Failed to scan knowledge graph node")
		}
		n.LastEventAt = FormatISOPtr(lastAt)
		nodes = append(nodes, n)
		nodeIDs = append(nodeIDs, n.ID)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, nil, apierror.Internal("Failed to load knowledge graph nodes")
	}
	rows.Close()

	edges := make([]KnowledgeEdgeRow, 0)
	var eRows pgx.Rows
	if subject != "" {
		if len(nodeIDs) == 0 {
			return nodes, edges, nil
		}
		eRows, err = r.pool.Query(
			ctx,
			`SELECT id, source_node_id, target_node_id, relation_type, weight, created_at
			 FROM knowledge_edges
			 WHERE source_node_id = ANY($1) AND target_node_id = ANY($1)`,
			nodeIDs,
		)
	} else {
		eRows, err = r.pool.Query(ctx, `SELECT id, source_node_id, target_node_id, relation_type, weight, created_at FROM knowledge_edges`)
	}
	if err != nil {
		return nil, nil, apierror.Internal("Failed to load knowledge graph edges")
	}
	defer eRows.Close()
	for eRows.Next() {
		var e KnowledgeEdgeRow
		var createdAt time.Time
		if err := eRows.Scan(&e.ID, &e.SourceNodeID, &e.TargetNodeID, &e.RelationType, &e.Weight, &createdAt); err != nil {
			return nil, nil, apierror.Internal("Failed to scan knowledge graph edge")
		}
		e.CreatedAt = FormatISO(createdAt)
		edges = append(edges, e)
	}
	if err := eRows.Err(); err != nil {
		return nil, nil, apierror.Internal("Failed to load knowledge graph edges")
	}
	return nodes, edges, nil
}

// GetStudentDefaultStageAndGrade returns the student's active enrolled class stage and grade level.
// If the student is not enrolled in any active class, it returns ("", 0, nil).
func (r *TextbookRepository) GetStudentDefaultStageAndGrade(ctx context.Context, studentID string) (string, int, error) {
	if r == nil || r.pool == nil || strings.TrimSpace(studentID) == "" {
		return "", 0, nil
	}
	var stage string
	var gradeLevel int
	err := r.pool.QueryRow(
		ctx,
		`SELECT gc.stage, gc.grade_level
		 FROM class_enrollments ce
		 JOIN grades_classes gc ON gc.id = ce.class_id
		 WHERE ce.student_user_id = $1 AND gc.archived_at IS NULL
		 ORDER BY gc.academic_year DESC, ce.enrolled_at DESC
		 LIMIT 1`,
		studentID,
	).Scan(&stage, &gradeLevel)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return "", 0, nil
		}
		return "", 0, err
	}
	return strings.TrimSpace(stage), gradeLevel, nil
}

func (r *TextbookRepository) ListAllPrerequisiteEdges(ctx context.Context) ([]KnowledgeEdgeRow, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(ctx, `SELECT id, source_node_id, target_node_id, relation_type, weight, created_at FROM knowledge_edges WHERE relation_type = 'prerequisite'`)
	if err != nil {
		return nil, apierror.Internal("Failed to load prerequisite edges")
	}
	defer rows.Close()
	edges := make([]KnowledgeEdgeRow, 0)
	for rows.Next() {
		var e KnowledgeEdgeRow
		var createdAt time.Time
		if err := rows.Scan(&e.ID, &e.SourceNodeID, &e.TargetNodeID, &e.RelationType, &e.Weight, &createdAt); err != nil {
			return nil, apierror.Internal("Failed to scan prerequisite edge")
		}
		e.CreatedAt = FormatISO(createdAt)
		edges = append(edges, e)
	}
	if err := rows.Err(); err != nil {
		return nil, apierror.Internal("Failed to load prerequisite edges")
	}
	return edges, nil
}

func (r *TextbookRepository) NodeExists(ctx context.Context, nodeID string) (bool, error) {
	if err := RequirePool(r.pool); err != nil {
		return false, err
	}
	var x int
	err := r.pool.QueryRow(ctx, `SELECT 1 FROM knowledge_nodes WHERE id = $1 LIMIT 1`, nodeID).Scan(&x)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return false, nil
		}
		return false, apierror.Internal("Failed to verify knowledge node")
	}
	return true, nil
}

func (r *TextbookRepository) InsertKnowledgeEdge(ctx context.Context, sourceID, targetID, relationType string, weight float64) (KnowledgeEdgeRow, error) {
	if err := RequirePool(r.pool); err != nil {
		return KnowledgeEdgeRow{}, err
	}
	id := auth.NewID("kge", 10)
	now := time.Now().UTC()
	var savedID string
	err := r.pool.QueryRow(
		ctx,
		`INSERT INTO knowledge_edges (id, source_node_id, target_node_id, relation_type, weight, created_at)
		 VALUES ($1, $2, $3, $4, $5, $6)
		 ON CONFLICT (source_node_id, target_node_id) DO UPDATE SET
		   relation_type = EXCLUDED.relation_type,
		   weight = EXCLUDED.weight
		 RETURNING id`,
		id, sourceID, targetID, relationType, weight, now,
	).Scan(&savedID)
	if err != nil {
		return KnowledgeEdgeRow{}, apierror.Internal("Failed to create knowledge edge")
	}
	return KnowledgeEdgeRow{
		ID:           savedID,
		SourceNodeID: sourceID,
		TargetNodeID: targetID,
		RelationType: relationType,
		Weight:       weight,
		CreatedAt:    FormatISO(now),
	}, nil
}

type OERSourceItem struct {
	ID              string  `json:"id"`
	Name            string  `json:"name"`
	RepoURL         string  `json:"repoUrl"`
	CodeLicense     string  `json:"codeLicense"`
	ContentLicense  string  `json:"contentLicense"`
	Status          string  `json:"status"`
	RejectionReason string  `json:"rejectionReason"`
	ImportedCount   int     `json:"importedCount"`
	ImportedByID    *string `json:"importedByUserId"`
	CreatedAt       string  `json:"createdAt"`
	UpdatedAt       string  `json:"updatedAt"`
}

type OERQuestionItem struct {
	ID                   string   `json:"id"`
	SourceID             string   `json:"sourceId"`
	SourceName           string   `json:"sourceName"`
	ContentLicense       string   `json:"contentLicense"`
	ExternalID           string   `json:"externalId"`
	SubjectCode          string   `json:"subjectCode"`
	Difficulty           string   `json:"difficulty"`
	QuestionText         string   `json:"questionText"`
	Options              []string `json:"options"`
	AnswerKey            string   `json:"answerKey"`
	Explanation          string   `json:"explanation"`
	KnowledgePointRoutes []string `json:"knowledgePointRoutes"`
	KnowledgeNodeID      *string  `json:"knowledgeNodeId"`
	Locale               string   `json:"locale"`
	CreatedAt            string   `json:"createdAt"`
}

func (r *TextbookRepository) ListOERSources(ctx context.Context) ([]OERSourceItem, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT id, name, repo_url, code_license, content_license, status, rejection_reason,
		        imported_count, imported_by_user_id, created_at, updated_at
		 FROM oer_sources ORDER BY created_at DESC`,
	)
	if err != nil {
		return nil, apierror.Internal("Failed to list OER sources")
	}
	defer rows.Close()
	items := make([]OERSourceItem, 0)
	for rows.Next() {
		var it OERSourceItem
		var ca, ua time.Time
		if err := rows.Scan(
			&it.ID, &it.Name, &it.RepoURL, &it.CodeLicense, &it.ContentLicense, &it.Status,
			&it.RejectionReason, &it.ImportedCount, &it.ImportedByID, &ca, &ua,
		); err != nil {
			return nil, apierror.Internal("Failed to scan OER source")
		}
		it.CreatedAt = FormatISO(ca)
		it.UpdatedAt = FormatISO(ua)
		items = append(items, it)
	}
	if err := rows.Err(); err != nil {
		return nil, apierror.Internal("Failed to list OER sources")
	}
	return items, nil
}

func (r *TextbookRepository) ListOERQuestions(ctx context.Context, subjectCode, difficulty, knowledgeNodeID string) ([]OERQuestionItem, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	conds := []string{"s.status = 'approved'"}
	args := make([]any, 0)
	idx := 1
	if subjectCode != "" {
		conds = append(conds, fmt.Sprintf("q.subject_code = $%d", idx))
		args = append(args, subjectCode)
		idx++
	}
	if difficulty != "" {
		conds = append(conds, fmt.Sprintf("q.difficulty = $%d", idx))
		args = append(args, difficulty)
		idx++
	}
	if knowledgeNodeID != "" {
		conds = append(conds, fmt.Sprintf("q.knowledge_node_id = $%d", idx))
		args = append(args, knowledgeNodeID)
		idx++
	}
	query := `
		SELECT ` + oerQuestionColumns + `
		FROM oer_questions q
		JOIN oer_sources s ON s.id = q.source_id
		WHERE ` + strings.Join(conds, " AND ") + `
		ORDER BY q.created_at DESC LIMIT 100`
	rows, err := r.pool.Query(ctx, query, args...)
	if err != nil {
		return nil, apierror.Internal("Failed to list OER questions")
	}
	defer rows.Close()
	items := make([]OERQuestionItem, 0)
	for rows.Next() {
		it, err := scanOERQuestionItem(rows)
		if err != nil {
			return nil, apierror.Internal("Failed to scan OER question")
		}
		items = append(items, it)
	}
	if err := rows.Err(); err != nil {
		return nil, apierror.Internal("Failed to list OER questions")
	}
	return items, nil
}

func (r *TextbookRepository) GetOERQuestionByID(ctx context.Context, questionID string) (*OERQuestionItem, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	it, err := scanOERQuestionItem(r.pool.QueryRow(
		ctx,
		`SELECT `+oerQuestionColumns+`
		 FROM oer_questions q
		 JOIN oer_sources s ON s.id = q.source_id
		 WHERE q.id = $1 AND s.status = 'approved'
		 LIMIT 1`,
		questionID,
	))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, apierror.NotFound("NOT_FOUND", "OER question not found")
		}
		return nil, apierror.Internal("Failed to load OER question")
	}
	return &it, nil
}

// ==================== BYOD Documents & PDF Annotations ====================

type TextbookDocumentItem struct {
	ID           string           `json:"id"`
	SchoolID     string           `json:"schoolId"`
	UploaderID   string           `json:"uploaderUserId"`
	ClassID      *string          `json:"classId"`
	TextbookID   *string          `json:"textbookId"`
	ChapterID    *string          `json:"chapterId"`
	R2Key        string           `json:"r2Key"`
	Filename     string           `json:"filename"`
	MimeType     string           `json:"mimeType"`
	FileSize     int64            `json:"fileSize"`
	SourceType   string           `json:"sourceType"`
	ParseStatus  string           `json:"parseStatus"`
	PageCount    int              `json:"pageCount"`
	IsScanned    bool             `json:"isScanned"`
	ScannedPages []int            `json:"scannedPages"`
	Outline      []map[string]any `json:"outline"`
	SummaryText  string           `json:"summaryText"`
	WordCount    int              `json:"wordCount"`
	ParseError   *string          `json:"parseError"`
	PDFURL       string           `json:"pdfUrl,omitempty"`
	CreatedAt    string           `json:"createdAt"`
	UpdatedAt    string           `json:"updatedAt"`
}

type DocumentChunkItem struct {
	ID         string  `json:"id"`
	DocumentID string  `json:"documentId"`
	ChunkIndex int     `json:"chunkIndex"`
	PageNumber int     `json:"pageNumber"`
	ChapterID  *string `json:"chapterId"`
	Heading    string  `json:"heading"`
	Content    string  `json:"content"`
	NotesText  string  `json:"notesText"`
	IsOCR      bool    `json:"isOcr"`
	CreatedAt  string  `json:"createdAt"`
}

type DocumentAnnotationItem struct {
	ID            string         `json:"id"`
	DocumentID    string         `json:"documentId"`
	SchoolID      string         `json:"schoolId"`
	UserID        string         `json:"userId"`
	UserName      string         `json:"userName,omitempty"`
	PageNumber    int            `json:"pageNumber"`
	HighlightText string         `json:"highlightText"`
	NoteContent   string         `json:"noteContent"`
	Color         string         `json:"color"`
	Rect          map[string]any `json:"rect"`
	CreatedAt     string         `json:"createdAt"`
	UpdatedAt     string         `json:"updatedAt"`
}

func scanTextbookDoc(row rowScanner) (*TextbookDocumentItem, error) {
	var (
		d                    TextbookDocumentItem
		isScannedInt         int
		scannedJSON, outJSON string
		ca, ua               time.Time
	)
	if err := row.Scan(
		&d.ID, &d.SchoolID, &d.UploaderID, &d.ClassID, &d.TextbookID, &d.ChapterID,
		&d.R2Key, &d.Filename, &d.MimeType, &d.FileSize, &d.SourceType, &d.ParseStatus,
		&d.PageCount, &isScannedInt, &scannedJSON, &outJSON, &d.SummaryText, &d.WordCount,
		&d.ParseError, &ca, &ua,
	); err != nil {
		return nil, err
	}
	d.IsScanned = isScannedInt == 1
	d.ScannedPages = make([]int, 0)
	_ = json.Unmarshal([]byte(scannedJSON), &d.ScannedPages)
	d.Outline = make([]map[string]any, 0)
	_ = json.Unmarshal([]byte(outJSON), &d.Outline)
	if storage.IsBuiltinTextbookKey(d.R2Key) {
		if d.TextbookID != nil && strings.TrimSpace(*d.TextbookID) != "" {
			d.PDFURL = "/api/textbooks/" + strings.TrimSpace(*d.TextbookID) + "/pdf"
		} else {
			trimmed := strings.TrimPrefix(d.R2Key, storage.BuiltinTextbookPrefix)
			trimmed = strings.TrimSuffix(trimmed, ".pdf")
			if trimmed != "" {
				d.PDFURL = "/api/textbooks/" + trimmed + "/pdf"
			}
		}
	}
	d.CreatedAt = FormatISO(ca)
	d.UpdatedAt = FormatISO(ua)
	return &d, nil
}

func buildListDocumentsQuery(schoolID, textbookID, chapterID, sourceType string, r2Keys []string) (string, []any) {
	conds := []string{"school_id = $1", "deleted_at IS NULL"}
	args := []any{schoolID}
	idx := 2
	if textbookID != "" {
		conds = append(conds, fmt.Sprintf("textbook_id = $%d", idx))
		args = append(args, textbookID)
		idx++
	}
	if chapterID != "" {
		conds = append(conds, fmt.Sprintf("chapter_id = $%d", idx))
		args = append(args, chapterID)
		idx++
	}
	if sourceType != "" {
		conds = append(conds, fmt.Sprintf("source_type = $%d", idx))
		args = append(args, sourceType)
		idx++
	}
	if len(r2Keys) > 0 {
		conds = append(conds, fmt.Sprintf("r2_key = ANY($%d)", idx))
		args = append(args, r2Keys)
		idx++
	} else {
		conds = append(conds, fmt.Sprintf("COALESCE(r2_key, '') NOT LIKE $%d", idx))
		args = append(args, storage.BuiltinTextbookPrefix+"%")
		idx++
	}
	query := `
		SELECT id, school_id, uploader_user_id, class_id, textbook_id, chapter_id,
		       r2_key, filename, mime_type, file_size, source_type, parse_status,
		       page_count, is_scanned, scanned_pages_json, outline_json, summary_text, word_count,
		       parse_error, created_at, updated_at
		FROM textbook_documents
		WHERE ` + strings.Join(conds, " AND ") + `
		ORDER BY updated_at DESC LIMIT 100`
	return query, args
}

func (r *TextbookRepository) ListDocuments(ctx context.Context, schoolID, textbookID, chapterID, sourceType string, r2Keys []string) ([]TextbookDocumentItem, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	query, args := buildListDocumentsQuery(schoolID, textbookID, chapterID, sourceType, r2Keys)
	rows, err := r.pool.Query(ctx, query, args...)
	if err != nil {
		return nil, apierror.Internal("Failed to list documents")
	}
	defer rows.Close()
	items := make([]TextbookDocumentItem, 0)
	for rows.Next() {
		d, err := scanTextbookDoc(rows)
		if err != nil {
			return nil, apierror.Internal("Failed to scan document")
		}
		items = append(items, *d)
	}
	if err := rows.Err(); err != nil {
		return nil, apierror.Internal("Failed to list documents")
	}
	return items, nil
}

func (r *TextbookRepository) GetDocumentByID(ctx context.Context, docID string) (*TextbookDocumentItem, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	d, err := scanTextbookDoc(r.pool.QueryRow(
		ctx,
		`SELECT id, school_id, uploader_user_id, class_id, textbook_id, chapter_id,
		        r2_key, filename, mime_type, file_size, source_type, parse_status,
		        page_count, is_scanned, scanned_pages_json, outline_json, summary_text, word_count,
		        parse_error, created_at, updated_at
		 FROM textbook_documents WHERE id = $1 AND deleted_at IS NULL LIMIT 1`,
		docID,
	))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, apierror.NotFound("NOT_FOUND", "Document not found")
		}
		return nil, apierror.Internal("Failed to load document")
	}
	return d, nil
}

type DocumentChunksQuery struct {
	Page      int
	PageStart int
	PageEnd   int
	Limit     int
	Offset    int
}

func buildDocumentChunksWhereClause(docID string, q DocumentChunksQuery) (string, []any, int) {
	conds := []string{"document_id = $1"}
	args := []any{docID}
	idx := 2
	if q.Page > 0 {
		conds = append(conds, fmt.Sprintf("page_number = $%d", idx))
		args = append(args, q.Page)
		idx++
	} else {
		if q.PageStart > 0 {
			conds = append(conds, fmt.Sprintf("page_number >= $%d", idx))
			args = append(args, q.PageStart)
			idx++
		}
		if q.PageEnd > 0 {
			conds = append(conds, fmt.Sprintf("page_number <= $%d", idx))
			args = append(args, q.PageEnd)
			idx++
		}
	}
	return strings.Join(conds, " AND "), args, idx
}

func buildListDocumentChunksQuery(docID string, q DocumentChunksQuery) (string, []any) {
	whereClause, args, idx := buildDocumentChunksWhereClause(docID, q)
	var b strings.Builder
	b.WriteString(`SELECT id, document_id, chunk_index, page_number, chapter_id, heading, content, notes_text, is_ocr, created_at
		 FROM textbook_document_chunks WHERE `)
	b.WriteString(whereClause)
	if q.Page > 0 || q.PageStart > 0 || q.PageEnd > 0 {
		b.WriteString(` ORDER BY page_number ASC, chunk_index ASC`)
	} else {
		b.WriteString(` ORDER BY chunk_index ASC`)
	}
	if q.Limit > 0 {
		fmt.Fprintf(&b, ` LIMIT $%d`, idx)
		args = append(args, q.Limit)
		idx++
	}
	if q.Offset > 0 {
		fmt.Fprintf(&b, ` OFFSET $%d`, idx)
		args = append(args, q.Offset)
	}
	return b.String(), args
}

func (r *TextbookRepository) ListDocumentChunks(ctx context.Context, docID string) ([]DocumentChunkItem, error) {
	return r.ListDocumentChunksFiltered(ctx, docID, DocumentChunksQuery{})
}

func (r *TextbookRepository) ListDocumentChunksFiltered(ctx context.Context, docID string, q DocumentChunksQuery) ([]DocumentChunkItem, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	query, args := buildListDocumentChunksQuery(docID, q)
	rows, err := r.pool.Query(ctx, query, args...)
	if err != nil {
		return nil, apierror.Internal("Failed to load document chunks")
	}
	defer rows.Close()
	chunks := make([]DocumentChunkItem, 0)
	for rows.Next() {
		var c DocumentChunkItem
		var isOCR int
		var ca time.Time
		if err := rows.Scan(&c.ID, &c.DocumentID, &c.ChunkIndex, &c.PageNumber, &c.ChapterID,
			&c.Heading, &c.Content, &c.NotesText, &isOCR, &ca); err != nil {
			return nil, apierror.Internal("Failed to scan document chunk")
		}
		c.IsOCR = isOCR == 1
		c.CreatedAt = FormatISO(ca)
		chunks = append(chunks, c)
	}
	if err := rows.Err(); err != nil {
		return nil, apierror.Internal("Failed to load document chunks")
	}
	return chunks, nil
}

func (r *TextbookRepository) CountDocumentChunks(ctx context.Context, docID string, q DocumentChunksQuery) (int, error) {
	if err := RequirePool(r.pool); err != nil {
		return 0, err
	}
	whereClause, args, _ := buildDocumentChunksWhereClause(docID, q)
	var total int
	err := r.pool.QueryRow(
		ctx,
		`SELECT COUNT(*)::int FROM textbook_document_chunks WHERE `+whereClause,
		args...,
	).Scan(&total)
	if err != nil {
		return 0, apierror.Internal("Failed to count document chunks")
	}
	return total, nil
}

func (r *TextbookRepository) ListDocumentAnnotations(ctx context.Context, docID string, user *auth.AuthUser) ([]DocumentAnnotationItem, error) {
	var (
		rows pgx.Rows
		err  error
	)
	// Teachers/admins see all annotations in their school; students/parents see their own + teachers' annotations
	if user.Role == "teacher" || user.Role == "admin" {
		rows, err = r.pool.Query(
			ctx,
			`SELECT a.id, a.document_id, a.school_id, a.user_id, u.display_name, a.page_number,
			        a.highlight_text, a.note_content, a.color, a.rect_json, a.created_at, a.updated_at
			 FROM textbook_annotations a
			 LEFT JOIN users u ON u.id = a.user_id
			 WHERE a.document_id = $1 AND a.school_id = $2
			 ORDER BY a.page_number ASC, a.created_at ASC`,
			docID, user.SchoolID,
		)
	} else {
		rows, err = r.pool.Query(
			ctx,
			`SELECT a.id, a.document_id, a.school_id, a.user_id, u.display_name, a.page_number,
			        a.highlight_text, a.note_content, a.color, a.rect_json, a.created_at, a.updated_at
			 FROM textbook_annotations a
			 LEFT JOIN users u ON u.id = a.user_id
			 WHERE a.document_id = $1 AND a.school_id = $2 AND (a.user_id = $3 OR u.role IN ('teacher', 'admin'))
			 ORDER BY a.page_number ASC, a.created_at ASC`,
			docID, user.SchoolID, user.ID,
		)
	}
	if err != nil {
		return nil, apierror.Internal("Failed to load document annotations")
	}
	defer rows.Close()
	items := make([]DocumentAnnotationItem, 0)
	for rows.Next() {
		var a DocumentAnnotationItem
		var uname *string
		var rectJSON *string
		var ca, ua time.Time
		if err := rows.Scan(&a.ID, &a.DocumentID, &a.SchoolID, &a.UserID, &uname, &a.PageNumber,
			&a.HighlightText, &a.NoteContent, &a.Color, &rectJSON, &ca, &ua); err != nil {
			return nil, apierror.Internal("Failed to scan document annotation")
		}
		if uname != nil {
			a.UserName = *uname
		}
		if rectJSON != nil && *rectJSON != "" {
			_ = json.Unmarshal([]byte(*rectJSON), &a.Rect)
		}
		a.CreatedAt = FormatISO(ca)
		a.UpdatedAt = FormatISO(ua)
		items = append(items, a)
	}
	if err := rows.Err(); err != nil {
		return nil, apierror.Internal("Failed to load document annotations")
	}
	return items, nil
}

// ==================== User Textbook Workbench Shelf ====================

type UserTextbookShelfItem struct {
	ID         string       `json:"id"`
	SchoolID   string       `json:"schoolId"`
	UserID     string       `json:"userId"`
	TextbookID string       `json:"textbookId"`
	Note       string       `json:"note"`
	CreatedAt  string       `json:"createdAt"`
	UpdatedAt  string       `json:"updatedAt"`
	Textbook   TextbookItem `json:"textbook"`
}

type UploadedTextbookSummary struct {
	TextbookID string
	DocCount   int
	UpdatedAt  string
	Textbook   TextbookItem
}

func (r *TextbookRepository) ListUserShelfTextbooks(ctx context.Context, schoolID string, userIDs []string) ([]UserTextbookShelfItem, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	if len(userIDs) == 0 {
		return make([]UserTextbookShelfItem, 0), nil
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT uts.id, uts.school_id, uts.user_id, uts.textbook_id, uts.note, uts.created_at, uts.updated_at,
		        `+textbookItemColumnsWithChapterCount+`
		 FROM user_textbook_shelf uts
		 JOIN textbooks t ON t.id = uts.textbook_id
		 `+textbookRegionLeftJoin+`
		 WHERE uts.school_id = $1 AND (t.school_id IS NULL OR t.school_id = $1) AND uts.user_id = ANY($2)
		 ORDER BY uts.updated_at DESC, uts.created_at DESC`,
		schoolID, userIDs,
	)
	if err != nil {
		return nil, apierror.Internal("Failed to list user textbook shelf")
	}
	defer rows.Close()

	items := make([]UserTextbookShelfItem, 0)
	for rows.Next() {
		var it UserTextbookShelfItem
		var createdAt, updatedAt time.Time
		tb, err := scanTextbookItemWithExtras(
			rows,
			[]any{&it.ID, &it.SchoolID, &it.UserID, &it.TextbookID, &it.Note, &createdAt, &updatedAt},
			true,
		)
		if err != nil {
			return nil, apierror.Internal("Failed to scan user textbook shelf item")
		}
		it.Textbook = tb
		it.CreatedAt = FormatISO(createdAt)
		it.UpdatedAt = FormatISO(updatedAt)
		items = append(items, it)
	}
	if err := rows.Err(); err != nil {
		return nil, apierror.Internal("Failed to list user textbook shelf")
	}
	return items, nil
}

func (r *TextbookRepository) ListUploadedDocTextbooks(ctx context.Context, schoolID, uploaderUserID string) ([]UploadedTextbookSummary, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT COUNT(td.id)::int AS doc_count, MAX(td.updated_at) AS last_updated,
		        `+textbookItemColumnsWithChapterCount+`
		 FROM textbook_documents td
		 JOIN textbooks t ON t.id = td.textbook_id
		 `+textbookRegionLeftJoin+`
		 WHERE td.school_id = $1
		   AND (t.school_id IS NULL OR t.school_id = $1)
		   AND td.uploader_user_id = $2
		   AND td.deleted_at IS NULL
		   AND td.textbook_id IS NOT NULL
		   AND td.textbook_id <> ''
		   AND td.r2_key NOT LIKE 'builtin-textbooks/%'
		 GROUP BY t.id, cr.name_zh, cr.name_en
		 ORDER BY last_updated DESC`,
		schoolID, uploaderUserID,
	)
	if err != nil {
		return nil, apierror.Internal("Failed to list uploaded textbook documents")
	}
	defer rows.Close()

	items := make([]UploadedTextbookSummary, 0)
	for rows.Next() {
		var it UploadedTextbookSummary
		var updatedAt time.Time
		tb, err := scanTextbookItemWithExtras(
			rows,
			[]any{&it.DocCount, &updatedAt},
			true,
		)
		if err != nil {
			return nil, apierror.Internal("Failed to scan uploaded textbook document")
		}
		it.TextbookID = tb.ID
		it.UpdatedAt = FormatISO(updatedAt)
		it.Textbook = tb
		items = append(items, it)
	}
	if err := rows.Err(); err != nil {
		return nil, apierror.Internal("Failed to list uploaded textbook documents")
	}
	return items, nil
}

func (r *TextbookRepository) UpsertUserShelfTextbooks(ctx context.Context, user *auth.AuthUser, textbookIDs []string, note string) ([]UserTextbookShelfItem, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	cleanIDs := make([]string, 0, len(textbookIDs))
	seen := make(map[string]struct{}, len(textbookIDs))
	for _, raw := range textbookIDs {
		tid := strings.TrimSpace(raw)
		if tid == "" {
			continue
		}
		if _, dup := seen[tid]; dup {
			continue
		}
		seen[tid] = struct{}{}
		cleanIDs = append(cleanIDs, tid)
	}
	if len(cleanIDs) == 0 {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "At least one textbookId is required")
	}

	// Verify all requested textbook IDs exist and are visible to this school.
	var foundCount int
	if err := r.pool.QueryRow(
		ctx,
		`SELECT COUNT(*)::int FROM textbooks WHERE id = ANY($1) AND (school_id IS NULL OR school_id = $2)`,
		cleanIDs, user.SchoolID,
	).Scan(&foundCount); err != nil {
		return nil, apierror.Internal("Failed to verify textbooks")
	}
	if foundCount != len(cleanIDs) {
		return nil, apierror.NotFound("NOT_FOUND", "One or more textbooks not found")
	}

	if err := WithTxInternal(ctx, r.pool, "Failed to begin workbench shelf transaction", "Failed to commit workbench shelf updates", func(tx pgx.Tx) error {
		now := time.Now().UTC()
		trimmedNote := strings.TrimSpace(note)
		for _, tid := range cleanIDs {
			if _, err := tx.Exec(
				ctx,
				`INSERT INTO user_textbook_shelf (id, school_id, user_id, textbook_id, note, created_at, updated_at)
				 VALUES ($1, $2, $3, $4, $5, $6, $6)
				 ON CONFLICT (user_id, textbook_id) DO UPDATE SET
				   note = CASE WHEN EXCLUDED.note <> '' THEN EXCLUDED.note ELSE user_textbook_shelf.note END,
				   updated_at = EXCLUDED.updated_at`,
				auth.NewID("uts", 10), user.SchoolID, user.ID, tid, trimmedNote, now,
			); err != nil {
				return apierror.Internal("Failed to add textbook to workbench shelf")
			}
		}
		return nil
	}); err != nil {
		return nil, err
	}

	all, err := r.ListUserShelfTextbooks(ctx, user.SchoolID, []string{user.ID})
	if err != nil {
		return nil, err
	}
	added := make([]UserTextbookShelfItem, 0, len(cleanIDs))
	for _, it := range all {
		if _, ok := seen[it.TextbookID]; ok {
			added = append(added, it)
		}
	}
	return added, nil
}

func (r *TextbookRepository) DeleteUserShelfTextbook(ctx context.Context, user *auth.AuthUser, textbookID string) error {
	if err := RequirePool(r.pool); err != nil {
		return err
	}
	tid := strings.TrimSpace(textbookID)
	if tid == "" {
		return apierror.BadRequest("VALIDATION_ERROR", "textbookId is required")
	}
	_, err := r.pool.Exec(
		ctx,
		`DELETE FROM user_textbook_shelf WHERE school_id = $1 AND user_id = $2 AND textbook_id = $3`,
		user.SchoolID, user.ID, tid,
	)
	if err != nil {
		return apierror.Internal("Failed to remove textbook from workbench shelf")
	}
	return nil
}
