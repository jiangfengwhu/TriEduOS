package eval

import (
	"context"
	"strings"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

// InMemoryTextbookRAGStore provides a zero-DB, deterministic in-memory implementation of
// service.TextbookRAGStore so both offline and online evaluation runs exercise the real
// textbook chapter & courseware RAG injection path without requiring PostgreSQL.
type InMemoryTextbookRAGStore struct {
	chapters       map[string]*ai.TextbookContextSummary
	chapterSchools map[string]string
	courseware     map[string]string
}

var _ service.TextbookRAGStore = (*InMemoryTextbookRAGStore)(nil)

// RegisterChapter adds or overrides a textbook chapter entry scoped to schoolID ("" means public).
func (s *InMemoryTextbookRAGStore) RegisterChapter(schoolID string, summary *ai.TextbookContextSummary) {
	if s == nil || summary == nil {
		return
	}
	if s.chapters == nil {
		s.chapters = make(map[string]*ai.TextbookContextSummary)
	}
	if s.chapterSchools == nil {
		s.chapterSchools = make(map[string]string)
	}
	key := strings.TrimSpace(summary.TextbookID) + "::" + strings.TrimSpace(summary.ChapterID)
	cp := *summary
	cp.KeyPoints = append([]string(nil), summary.KeyPoints...)
	s.chapters[key] = &cp
	s.chapterSchools[key] = strings.TrimSpace(schoolID)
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
		},
		chapterSchools: map[string]string{},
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
