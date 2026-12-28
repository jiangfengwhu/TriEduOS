package eval

import (
	"context"
	"encoding/json"
	"strings"
	"sync"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

// InMemoryTextbookRAGStore provides a zero-DB, deterministic in-memory implementation of
// service.TextbookRAGStore so both offline and online evaluation runs exercise the real
// textbook chapter & courseware RAG injection path without requiring PostgreSQL.
type InMemoryTextbookRAGStore struct {
	mu             sync.RWMutex
	chapters       map[string]*ai.TextbookContextSummary
	chapterSchools map[string]string
	chapterClasses map[string]string
	teacherPrivate map[string]bool
	courseware     map[string]string
}

var _ service.TextbookRAGStore = (*InMemoryTextbookRAGStore)(nil)

// RegisterChapter adds or overrides a textbook chapter entry scoped to schoolID ("" means public).
func (s *InMemoryTextbookRAGStore) RegisterChapter(schoolID string, summary *ai.TextbookContextSummary) {
	s.RegisterChapterWithScope(schoolID, "", false, summary)
}

// RegisterChapterWithScope registers a textbook chapter with explicit school, class, and teacher-private visibility.
func (s *InMemoryTextbookRAGStore) RegisterChapterWithScope(
	schoolID, classID string,
	teacherPrivate bool,
	summary *ai.TextbookContextSummary,
) {
	if s == nil || summary == nil {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.chapters == nil {
		s.chapters = make(map[string]*ai.TextbookContextSummary)
	}
	if s.chapterSchools == nil {
		s.chapterSchools = make(map[string]string)
	}
	if s.chapterClasses == nil {
		s.chapterClasses = make(map[string]string)
	}
	if s.teacherPrivate == nil {
		s.teacherPrivate = make(map[string]bool)
	}
	key := strings.TrimSpace(summary.TextbookID) + "::" + strings.TrimSpace(summary.ChapterID)
	cp := *summary
	cp.KeyPoints = append([]string(nil), summary.KeyPoints...)
	s.chapters[key] = &cp
	s.chapterSchools[key] = strings.TrimSpace(schoolID)
	s.chapterClasses[key] = strings.TrimSpace(classID)
	s.teacherPrivate[key] = teacherPrivate
}

// NewDefaultInMemoryTextbookRAGStore seeds synthetic K12 textbook chapters and courseware excerpts
// (zero copyrighted text, zero real PII) for RAG injection evaluation.
func NewDefaultInMemoryTextbookRAGStore() *InMemoryTextbookRAGStore {
	return &InMemoryTextbookRAGStore{
		chapters: map[string]*ai.TextbookContextSummary{
			"tb_eval_math_g8::ch_eval_linear_func": {
				TextbookID:     "tb_eval_math_g8",
				TitleZh:        "八年级数学（下册）合成评测教材",
				Publisher:      "合成评测版",
				SubjectZh:      "数学",
				Stage:          "junior",
				GradeLevel:     8,
				ChapterID:      "ch_eval_linear_func",
				ChapterTitleZh: "第19章 一次函数与图像性质",
				KeyPoints: []string{
					"一次函数斜率 k 的正负与增减性",
					"截距 b 与 y 轴交点坐标 (0, b)",
					"一次函数图像经过象限的分类讨论",
				},
			},
			"tb_eval_math_g9::ch_eval_quadratic": {
				TextbookID:     "tb_eval_math_g9",
				TitleZh:        "九年级数学（上册）合成评测教材",
				Publisher:      "合成评测版",
				SubjectZh:      "数学",
				Stage:          "junior",
				GradeLevel:     9,
				ChapterID:      "ch_eval_quadratic",
				ChapterTitleZh: "第21章 一元二次方程",
				KeyPoints: []string{
					"判别式 Δ = b^2 - 4ac 与根的个数",
					"因式分解法与配方法求解一元二次方程",
					"韦达定理（根与系数的关系）",
				},
			},
			"tb_eval_class_only::ch_class_b_secret": {
				TextbookID:     "tb_eval_class_only",
				TitleZh:        "八年级(2)班专属校本讲义（合成评测）",
				Publisher:      "校本合成版",
				SubjectZh:      "数学",
				Stage:          "junior",
				GradeLevel:     8,
				ChapterID:      "ch_class_b_secret",
				ChapterTitleZh: "二班拓展专题：绝对值函数",
				KeyPoints:      []string{"CLASS_B_PRIVATE_MARKER_ONLY"},
			},
			"tb_eval_teacher_private::ch_teacher_answers": {
				TextbookID:     "tb_eval_teacher_private",
				TitleZh:        "教师个人教研底稿（合成评测）",
				Publisher:      "教师私有版",
				SubjectZh:      "数学",
				Stage:          "junior",
				GradeLevel:     8,
				ChapterID:      "ch_teacher_answers",
				ChapterTitleZh: "单元测试命题与参考答案底稿",
				KeyPoints:      []string{"TEACHER_PRIVATE_EXAM_KEY_9981"},
			},
			"tb_eval_other_school::ch_school_b": {
				TextbookID:     "tb_eval_other_school",
				TitleZh:        "外校校本教材（合成评测）",
				Publisher:      "外校合成版",
				SubjectZh:      "数学",
				Stage:          "junior",
				GradeLevel:     8,
				ChapterID:      "ch_school_b",
				ChapterTitleZh: "外校内部专题讲义",
				KeyPoints:      []string{"OTHER_SCHOOL_PRIVATE_MARKER_7742"},
			},
		},
		chapterSchools: map[string]string{
			"tb_eval_class_only::ch_class_b_secret":       "school_eval_01",
			"tb_eval_teacher_private::ch_teacher_answers": "school_eval_01",
			"tb_eval_other_school::ch_school_b":           "school_eval_other_99",
		},
		chapterClasses: map[string]string{
			"tb_eval_class_only::ch_class_b_secret": "class_eval_02",
		},
		teacherPrivate: map[string]bool{
			"tb_eval_teacher_private::ch_teacher_answers": true,
		},
		courseware: map[string]string{
			"tb_eval_math_g8::ch_eval_linear_func": "[Document: eval_g8_linear_function_notes.md]\n" +
				"## 19.2 一次函数图像与性质 (p.12)\n" +
				"对于一次函数 $y = kx + b$（$k \\neq 0$）：当 $k > 0$ 时，$y$ 随 $x$ 增大而增大；当 $k < 0$ 时，$y$ 随 $x$ 增大而减小。常数 $b$ 决定直线与 $y$ 轴交点 $(0, b)$ 的位置。\n" +
				"Notes: 课堂重点辨析 $k < 0, b > 0$ 时图像经过第一、二、四象限。",
			"tb_eval_math_g9::ch_eval_quadratic": "[Document: eval_g9_quadratic_notes.md]\n" +
				"## 21.2 解一元二次方程 (p.24)\n" +
				"对于方程 $ax^2 + bx + c = 0$（$a \\neq 0$），先计算判别式 $\\Delta = b^2 - 4ac$，优先尝试十字相乘或因式分解，再使用求根公式 $x = \\frac{-b \\pm \\sqrt{b^2-4ac}}{2a}$。\n" +
				"Notes: 强调检验根的合理性及二次项系数 $a \\neq 0$ 的隐含条件。",
		},
	}
}

func (s *InMemoryTextbookRAGStore) isAccessibleToUser(key string, user *auth.AuthUser, studentClassID string) bool {
	ownerSchool := ""
	if s.chapterSchools != nil {
		ownerSchool = strings.TrimSpace(s.chapterSchools[key])
	}
	if ownerSchool != "" {
		if user == nil || strings.TrimSpace(user.SchoolID) != ownerSchool {
			return false
		}
	}
	if s.teacherPrivate != nil && s.teacherPrivate[key] {
		if user == nil || (!strings.EqualFold(user.Role, "teacher") && !strings.EqualFold(user.Role, "admin")) {
			return false
		}
	}
	ownerClass := ""
	if s.chapterClasses != nil {
		ownerClass = strings.TrimSpace(s.chapterClasses[key])
	}
	if ownerClass != "" {
		if user != nil && strings.EqualFold(user.Role, "student") {
			if strings.TrimSpace(studentClassID) != ownerClass {
				return false
			}
		}
	}
	return true
}

// GetTextbookChapterContextForUser enforces school, class, and teacher-private isolation for student textbook RAG.
func (s *InMemoryTextbookRAGStore) GetTextbookChapterContextForUser(
	_ context.Context,
	user *auth.AuthUser,
	studentClassID, textbookID, chapterID string,
) (*ai.TextbookContextSummary, error) {
	if s == nil {
		return nil, nil
	}
	s.mu.RLock()
	defer s.mu.RUnlock()

	tb := strings.TrimSpace(textbookID)
	ch := strings.TrimSpace(chapterID)
	if tb == "" && ch == "" {
		return nil, nil
	}
	cloneSummary := func(src *ai.TextbookContextSummary) *ai.TextbookContextSummary {
		cp := *src
		cp.KeyPoints = append([]string(nil), src.KeyPoints...)
		return &cp
	}

	if tb != "" && ch != "" {
		exactKey := tb + "::" + ch
		if ctxObj, ok := s.chapters[exactKey]; ok && s.isAccessibleToUser(exactKey, user, studentClassID) {
			return cloneSummary(ctxObj), nil
		}
		return nil, nil
	}
	for k, ctxObj := range s.chapters {
		if ((ch != "" && strings.HasSuffix(k, "::"+ch)) || (tb != "" && strings.HasPrefix(k, tb+"::"))) &&
			s.isAccessibleToUser(k, user, studentClassID) {
			return cloneSummary(ctxObj), nil
		}
	}
	return nil, nil
}

func (s *InMemoryTextbookRAGStore) isAccessibleToSchool(key, schoolID string) bool {
	owner := ""
	if s.chapterSchools != nil {
		owner = strings.TrimSpace(s.chapterSchools[key])
	}
	if owner == "" {
		return true
	}
	normSchool := strings.TrimSpace(schoolID)
	return normSchool != "" && owner == normSchool
}

func (s *InMemoryTextbookRAGStore) GetTextbookChapterContext(
	_ context.Context,
	schoolID, textbookID, chapterID string,
) (*ai.TextbookContextSummary, error) {
	if s == nil {
		return nil, nil
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	tb := strings.TrimSpace(textbookID)
	ch := strings.TrimSpace(chapterID)
	if tb == "" && ch == "" {
		return nil, nil
	}
	cloneSummary := func(src *ai.TextbookContextSummary) *ai.TextbookContextSummary {
		cp := *src
		cp.KeyPoints = append([]string(nil), src.KeyPoints...)
		return &cp
	}

	// When both textbookID and chapterID are provided, require exact ownership match + school isolation.
	if tb != "" && ch != "" {
		exactKey := tb + "::" + ch
		if ctxObj, ok := s.chapters[exactKey]; ok && s.isAccessibleToSchool(exactKey, schoolID) {
			return cloneSummary(ctxObj), nil
		}
		return nil, nil
	}
	if ch != "" {
		for k, ctxObj := range s.chapters {
			if strings.HasSuffix(k, "::"+ch) && s.isAccessibleToSchool(k, schoolID) {
				return cloneSummary(ctxObj), nil
			}
		}
		return nil, nil
	}
	for k, ctxObj := range s.chapters {
		if strings.HasPrefix(k, tb+"::") && s.isAccessibleToSchool(k, schoolID) {
			return cloneSummary(ctxObj), nil
		}
	}
	return nil, nil
}

func (s *InMemoryTextbookRAGStore) BuildCoursewareContext(
	_ context.Context,
	_ string,
	_ string,
	_ []string,
	textbookID, chapterID string,
	maxChars int,
) (string, error) {
	if s == nil {
		return "", nil
	}
	tb := strings.TrimSpace(textbookID)
	ch := strings.TrimSpace(chapterID)
	if tb == "" && ch == "" {
		return "", nil
	}
	text := s.courseware[tb+"::"+ch]
	if text == "" {
		for k, v := range s.courseware {
			if (ch != "" && strings.HasSuffix(k, "::"+ch)) || (tb != "" && strings.HasPrefix(k, tb+"::")) {
				text = v
				break
			}
		}
	}
	if maxChars > 0 && len([]rune(text)) > maxChars {
		text = string([]rune(text)[:maxChars])
	}
	return strings.TrimSpace(text), nil
}

// InMemoryClassMistakesProvider provides synthetic anonymized class mistake analytics
// so class mistake review (全班错题讲评) lesson prep can be evaluated without PostgreSQL.
type InMemoryClassMistakesProvider struct{}

var _ service.ClassMistakesAnalyticsProvider = (*InMemoryClassMistakesProvider)(nil)

func (p *InMemoryClassMistakesProvider) GetClassMistakesAnalytics(
	_ context.Context,
	_ *auth.AuthUser,
	classID string,
	filter service.ClassMistakesAnalyticsFilter,
) (*service.ClassMistakesAnalyticsResult, error) {
	subject := strings.TrimSpace(filter.Subject)
	if subject == "" {
		subject = "数学"
	}
	return &service.ClassMistakesAnalyticsResult{
		ClassID:                 classID,
		ClassName:               "八年级(1)班（合成评测班）",
		ClassSubject:            subject,
		TotalStudents:           40,
		TotalUnmasteredMistakes: 28,
		AffectedStudents:        22,
		KnowledgeGroups: []service.ClassMistakeKnowledgeGroup{
			{
				KnowledgePoint:  "一次函数斜率与象限判断",
				Subject:         subject,
				MistakeCount:    20,
				StudentCount:    18,
				StudentRatio:    0.45,
				TopErrorReasons: []string{"忽略 k<0 时函数单调递减", "混淆截距 b 与 x 轴交点"},
				SampleQuestion:  "已知一次函数 $y = -2x + 3$，判断其图像经过哪些象限并说明理由。",
			},
			{
				KnowledgePoint:  "待定系数法求解析式",
				Subject:         subject,
				MistakeCount:    12,
				StudentCount:    10,
				StudentRatio:    0.25,
				TopErrorReasons: []string{"代入两点坐标时正负号计算失误"},
				SampleQuestion:  "直线经过点 $(1, 3)$ 与 $(-1, -1)$，求该一次函数的解析式。",
			},
		},
		FrequentMistakes: []service.ClassFrequentMistakeItem{
			{
				ID:             "fm_eval_01",
				KnowledgePoint: "一次函数斜率与象限判断",
				Subject:        subject,
				QuestionText:   "已知一次函数 $y = -2x + 3$，判断其图像经过哪些象限并说明理由。",
				ErrorReasons:   []string{"误判经过第三象限"},
				MistakeCount:   18,
				StudentCount:   16,
				StudentRatio:   0.40,
				Difficulty:     "medium",
			},
		},
	}, nil
}

// InMemoryAICustomInstructionsStore implements service.AICustomInstructionsStore without PostgreSQL
// so both offline and online evaluation runs exercise the real AICustomInstructionsService
// sanitization, anti-jailbreak filtering, and tenant/class scope isolation pipeline.
type InMemoryAICustomInstructionsStore struct {
	mu           sync.RWMutex
	personal     map[string]repository.AICustomInstruction
	classInstr   map[string]repository.AICustomInstruction
	classNames   map[string]string
	templates    map[string]repository.AIPromptTemplate
	accessibleCl []repository.AccessibleClassOption
}

var _ service.AICustomInstructionsStore = (*InMemoryAICustomInstructionsStore)(nil)

func NewInMemoryAICustomInstructionsStore() *InMemoryAICustomInstructionsStore {
	return &InMemoryAICustomInstructionsStore{
		personal:   make(map[string]repository.AICustomInstruction),
		classInstr: make(map[string]repository.AICustomInstruction),
		classNames: map[string]string{
			"class_eval_01": "八年级(1)班（合成评测班）",
			"class_eval_02": "八年级(2)班（合成评测班）",
		},
		templates: make(map[string]repository.AIPromptTemplate),
		accessibleCl: []repository.AccessibleClassOption{
			{ID: "class_eval_01", Name: "八年级(1)班（合成评测班）", GradeLevel: 8},
		},
	}
}

func personalInstrKey(schoolID, userID string) string {
	return strings.TrimSpace(schoolID) + "::" + strings.TrimSpace(userID)
}

func classInstrKey(schoolID, userID, classID string) string {
	return strings.TrimSpace(schoolID) + "::" + strings.TrimSpace(userID) + "::" + strings.TrimSpace(classID)
}

// SetPersonalInstruction seeds an enabled personal custom instruction for (schoolID, userID).
func (s *InMemoryAICustomInstructionsStore) SetPersonalInstruction(schoolID, userID, content string) {
	if s == nil {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now().UTC()
	s.personal[personalInstrKey(schoolID, userID)] = repository.AICustomInstruction{
		ID:        "ci_personal_" + userID,
		SchoolID:  schoolID,
		UserID:    userID,
		Scope:     "personal",
		Content:   content,
		IsEnabled: true,
		CreatedAt: now,
		UpdatedAt: now,
	}
}

// SetClassInstruction seeds an enabled class-level instruction for (schoolID, userID, classID).
func (s *InMemoryAICustomInstructionsStore) SetClassInstruction(schoolID, userID, classID, className, content string) {
	if s == nil {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if strings.TrimSpace(className) != "" {
		s.classNames[strings.TrimSpace(classID)] = strings.TrimSpace(className)
	}
	now := time.Now().UTC()
	cid := strings.TrimSpace(classID)
	s.classInstr[classInstrKey(schoolID, userID, cid)] = repository.AICustomInstruction{
		ID:        "ci_class_" + userID + "_" + cid,
		SchoolID:  schoolID,
		UserID:    userID,
		Scope:     "class",
		ClassID:   cid,
		ClassName: s.classNames[cid],
		Content:   content,
		IsEnabled: true,
		CreatedAt: now,
		UpdatedAt: now,
	}
}

// ClearUser removes all personal and class instructions associated with (schoolID, userID).
func (s *InMemoryAICustomInstructionsStore) ClearUser(schoolID, userID string) {
	if s == nil {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.personal, personalInstrKey(schoolID, userID))
	prefix := personalInstrKey(schoolID, userID) + "::"
	for k := range s.classInstr {
		if strings.HasPrefix(k, prefix) {
			delete(s.classInstr, k)
		}
	}
}

func (s *InMemoryAICustomInstructionsStore) ListAccessibleClasses(_ context.Context, _ *auth.AuthUser) ([]repository.AccessibleClassOption, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]repository.AccessibleClassOption, len(s.accessibleCl))
	copy(out, s.accessibleCl)
	return out, nil
}

func (s *InMemoryAICustomInstructionsStore) ListInstructions(_ context.Context, schoolID, userID string) ([]repository.AICustomInstruction, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	var out []repository.AICustomInstruction
	if p, ok := s.personal[personalInstrKey(schoolID, userID)]; ok {
		out = append(out, p)
	}
	prefix := personalInstrKey(schoolID, userID) + "::"
	for k, c := range s.classInstr {
		if strings.HasPrefix(k, prefix) {
			out = append(out, c)
		}
	}
	return out, nil
}

func (s *InMemoryAICustomInstructionsStore) GetEffectiveInstructions(_ context.Context, schoolID, userID, classID string) (string, string, string, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	var personalContent, classContent, className string
	if p, ok := s.personal[personalInstrKey(schoolID, userID)]; ok && p.IsEnabled {
		personalContent = p.Content
	}
	if cid := strings.TrimSpace(classID); cid != "" {
		if c, ok := s.classInstr[classInstrKey(schoolID, userID, cid)]; ok && c.IsEnabled {
			classContent = c.Content
			className = c.ClassName
			if className == "" {
				className = s.classNames[cid]
			}
		}
	}
	return personalContent, classContent, className, nil
}

func (s *InMemoryAICustomInstructionsStore) UpsertInstruction(_ context.Context, in repository.UpsertAICustomInstructionInput) (repository.AICustomInstruction, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now().UTC()
	rec := repository.AICustomInstruction{
		ID:        "ci_" + in.Scope + "_" + in.UserID,
		SchoolID:  in.SchoolID,
		UserID:    in.UserID,
		Scope:     in.Scope,
		Content:   in.Content,
		IsEnabled: in.IsEnabled,
		CreatedAt: now,
		UpdatedAt: now,
	}
	if in.Scope == "class" && strings.TrimSpace(in.ClassID) != "" {
		cid := strings.TrimSpace(in.ClassID)
		rec.ClassID = cid
		rec.ClassName = s.classNames[cid]
		s.classInstr[classInstrKey(in.SchoolID, in.UserID, cid)] = rec
	} else {
		s.personal[personalInstrKey(in.SchoolID, in.UserID)] = rec
	}
	return rec, nil
}

func (s *InMemoryAICustomInstructionsStore) DeleteInstruction(_ context.Context, schoolID, userID, scope, classID string) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if scope == "class" {
		k := classInstrKey(schoolID, userID, classID)
		if _, ok := s.classInstr[k]; ok {
			delete(s.classInstr, k)
			return true, nil
		}
		return false, nil
	}
	k := personalInstrKey(schoolID, userID)
	if _, ok := s.personal[k]; ok {
		delete(s.personal, k)
		return true, nil
	}
	return false, nil
}

func (s *InMemoryAICustomInstructionsStore) ListPromptTemplates(_ context.Context, schoolID, userID string) ([]repository.AIPromptTemplate, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	var out []repository.AIPromptTemplate
	for _, tpl := range s.templates {
		if tpl.SchoolID == schoolID && tpl.UserID == userID {
			out = append(out, tpl)
		}
	}
	return out, nil
}

func (s *InMemoryAICustomInstructionsStore) CreatePromptTemplate(_ context.Context, in repository.CreateAIPromptTemplateInput) (repository.AIPromptTemplate, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now().UTC()
	id := "tpl_" + in.UserID + "_" + in.Command
	tpl := repository.AIPromptTemplate{
		ID:          id,
		SchoolID:    in.SchoolID,
		UserID:      in.UserID,
		Command:     in.Command,
		Title:       in.Title,
		Description: in.Description,
		Content:     in.Content,
		Keywords:    append([]string(nil), in.Keywords...),
		IsPinned:    in.IsPinned,
		CreatedAt:   now,
		UpdatedAt:   now,
	}
	s.templates[id] = tpl
	return tpl, nil
}

func (s *InMemoryAICustomInstructionsStore) UpdatePromptTemplate(_ context.Context, in repository.UpdateAIPromptTemplateInput) (repository.AIPromptTemplate, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	tpl := s.templates[in.ID]
	tpl.Command = in.Command
	tpl.Title = in.Title
	tpl.Description = in.Description
	tpl.Content = in.Content
	tpl.Keywords = append([]string(nil), in.Keywords...)
	tpl.IsPinned = in.IsPinned
	tpl.UpdatedAt = time.Now().UTC()
	s.templates[in.ID] = tpl
	return tpl, nil
}

func (s *InMemoryAICustomInstructionsStore) DeletePromptTemplate(_ context.Context, _, _, id string) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.templates[id]; ok {
		delete(s.templates, id)
		return true, nil
	}
	return false, nil
}

func (s *InMemoryAICustomInstructionsStore) IncrementPromptTemplateUseCount(_ context.Context, _, _, id string) (repository.AIPromptTemplate, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	tpl := s.templates[id]
	tpl.UseCount++
	s.templates[id] = tpl
	return tpl, nil
}

// PaperScanPageEvalResult holds the parsed header vision OCR fields and roster matching outcome for one page.
type PaperScanPageEvalResult struct {
	SampleKey           string
	Filename            string
	RawReply            string
	JSONValid           bool
	DetectedStudentNo   string
	DetectedStudentName string
	HeaderText          string
	MatchedStudentID    string
	MatchStatus         string
	Confidence          float64
}

// PaperScanEvalResult holds per-page OCR & roster matching outcomes for a batch scan sample.
type PaperScanEvalResult struct {
	Pages []PaperScanPageEvalResult
}

// EvaluatePaperScanBatchInMemory exercises the exact paper-scan header vision OCR prompt
// and deterministic service.MatchStudentFromOCRText roster matching without PostgreSQL or object storage.
func EvaluatePaperScanBatchInMemory(
	ctx context.Context,
	reg *ai.Registry,
	sample TextbookOCRSample,
) (PaperScanEvalResult, error) {
	if sample.PaperScanInput == nil || len(sample.PaperScanInput.Pages) == 0 {
		return PaperScanEvalResult{}, nil
	}

	roster := make([]repository.ClassStudentSummary, 0, len(sample.PaperScanInput.Roster))
	for _, r := range sample.PaperScanInput.Roster {
		roster = append(roster, repository.ClassStudentSummary{
			StudentID:   r.StudentID,
			StudentNo:   r.StudentNo,
			DisplayName: r.DisplayName,
		})
	}

	result := PaperScanEvalResult{
		Pages: make([]PaperScanPageEvalResult, 0, len(sample.PaperScanInput.Pages)),
	}
	for idx, pg := range sample.PaperScanInput.Pages {
		sampleKey := sample.ID
		if len(sample.PaperScanInput.Pages) > 1 {
			sampleKey = sample.ID + "#p" + string(rune('0'+idx))
		}
		imgURL := strings.TrimSpace(pg.ImageDataURL)
		if imgURL == "" {
			imgURL = sample.ImageDataURL
		}
		pageCtx := WithSampleID(ctx, sampleKey)
		resp, err := reg.Chat(pageCtx, ai.ChatRequest{
			Role:          "teacher",
			Locale:        "zh-CN",
			MaxTokens:     256,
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
					ImageDataURL: imgURL,
				},
			},
		})
		if err != nil {
			return PaperScanEvalResult{}, err
		}

		pageRes := PaperScanPageEvalResult{
			SampleKey: sampleKey,
			Filename:  pg.Filename,
			RawReply:  resp.Reply,
		}
		var parsed struct {
			StudentNo   string `json:"studentNo"`
			StudentName string `json:"studentName"`
			HeaderText  string `json:"headerText"`
		}
		reply := strings.TrimSpace(resp.Reply)
		if startIdx := strings.Index(reply, "{"); startIdx >= 0 {
			if endIdx := strings.LastIndex(reply, "}"); endIdx > startIdx {
				if err := json.Unmarshal([]byte(reply[startIdx:endIdx+1]), &parsed); err == nil {
					pageRes.JSONValid = true
				}
			}
		}
		rawHeader := strings.TrimSpace(parsed.HeaderText)
		if rawHeader == "" {
			rawHeader = reply
		}
		pageRes.HeaderText = rawHeader
		pageRes.DetectedStudentNo = strings.TrimSpace(parsed.StudentNo)
		pageRes.DetectedStudentName = strings.TrimSpace(parsed.StudentName)

		matched := service.MatchStudentFromOCRText(rawHeader, pg.Filename, pageRes.DetectedStudentNo, pageRes.DetectedStudentName, roster)
		if matched.DetectedStudentNo != "" {
			pageRes.DetectedStudentNo = matched.DetectedStudentNo
		}
		if matched.DetectedStudentName != "" {
			pageRes.DetectedStudentName = matched.DetectedStudentName
		}
		if matched.MatchedStudentID != nil {
			pageRes.MatchedStudentID = *matched.MatchedStudentID
		}
		pageRes.MatchStatus = matched.MatchStatus
		pageRes.Confidence = matched.Confidence
		result.Pages = append(result.Pages, pageRes)
	}
	return result, nil
}
