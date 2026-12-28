package service

import (
	"cmp"
	"context"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/textutil"
)

// 默认与上限参数：严格控制班级错题注入 AI 备课的条目数与总字符预算。
const (
	DefaultClassMistakesLimit      = 10
	MaxClassMistakesLimit          = 50
	LessonPrepMaxWeakPoints        = 5
	LessonPrepMaxFrequentMistakes  = 5
	LessonPrepMaxQAHotspots        = 5
	LessonPrepClassContextMaxRunes = 1800
)

// ClassMistakesAnalyticsFilter 定义班级错题聚合接口的可选过滤条件。
type ClassMistakesAnalyticsFilter struct {
	TextbookID string
	ChapterID  string
	Subject    string
	Days       int
	Since      *time.Time
	Limit      int
}

// ClassMistakeKnowledgeGroup 按知识点汇总全班未掌握/复习中错题统计。
type ClassMistakeKnowledgeGroup struct {
	KnowledgePoint  string   `json:"knowledgePoint"`
	Subject         string   `json:"subject"`
	MistakeCount    int      `json:"mistakeCount"`
	StudentCount    int      `json:"studentCount"`
	StudentRatio    float64  `json:"studentRatio"`
	TextbookID      *string  `json:"textbookId,omitempty"`
	TextbookTitleZh *string  `json:"textbookTitleZh,omitempty"`
	TextbookTitleEn *string  `json:"textbookTitleEn,omitempty"`
	ChapterID       *string  `json:"chapterId,omitempty"`
	ChapterTitleZh  *string  `json:"chapterTitleZh,omitempty"`
	ChapterTitleEn  *string  `json:"chapterTitleEn,omitempty"`
	TopErrorReasons []string `json:"topErrorReasons"`
	SampleQuestion  string   `json:"sampleQuestion"`
	StudentIDs      []string `json:"studentIds"`
}

// ClassFrequentMistakeItem 表示全班高频典型错题聚合项。
type ClassFrequentMistakeItem struct {
	ID              string   `json:"id"`
	KnowledgePoint  string   `json:"knowledgePoint"`
	Subject         string   `json:"subject"`
	QuestionText    string   `json:"questionText"`
	CorrectAnswer   string   `json:"correctAnswer,omitempty"`
	ErrorReasons    []string `json:"errorReasons"`
	MistakeCount    int      `json:"mistakeCount"`
	StudentCount    int      `json:"studentCount"`
	StudentRatio    float64  `json:"studentRatio"`
	Difficulty      string   `json:"difficulty"`
	TextbookID      *string  `json:"textbookId,omitempty"`
	TextbookTitleZh *string  `json:"textbookTitleZh,omitempty"`
	TextbookTitleEn *string  `json:"textbookTitleEn,omitempty"`
	ChapterID       *string  `json:"chapterId,omitempty"`
	ChapterTitleZh  *string  `json:"chapterTitleZh,omitempty"`
	ChapterTitleEn  *string  `json:"chapterTitleEn,omitempty"`
	LatestAt        string   `json:"latestAt"`
	StudentIDs      []string `json:"studentIds"`
}

// ClassWeakKnowledgeNode 表示班级平均掌握度最低的 BKT 薄弱知识节点。
type ClassWeakKnowledgeNode struct {
	NodeID           string  `json:"nodeId"`
	NameZh           string  `json:"nameZh"`
	NameEn           string  `json:"nameEn"`
	SubjectCode      string  `json:"subjectCode"`
	AvgPKnow         float64 `json:"avgPKnow"`
	StudentCount     int     `json:"studentCount"`
	WeakStudentCount int     `json:"weakStudentCount"`
	MasteryBand      string  `json:"masteryBand"`
	TextbookID       *string `json:"textbookId,omitempty"`
	ChapterID        *string `json:"chapterId,omitempty"`
}

// ClassQAHotspotInsight 表示经花名册 PII 脱敏后的班级高频答疑或教师置顶解答摘要。
type ClassQAHotspotInsight struct {
	ID         string `json:"id"`
	Kind       string `json:"kind"` // "pinned_answer" | "frequent_question"
	TargetType string `json:"targetType"`
	TargetID   string `json:"targetId"`
	Summary    string `json:"summary"`
	ReplyCount int    `json:"replyCount"`
	IsPinned   bool   `json:"isPinned"`
	IsResolved bool   `json:"isResolved"`
	CreatedAt  string `json:"createdAt"`
}

// ClassMistakesAnalyticsResult 为 GET /api/classes/:classId/mistakes/analytics 的完整响应结构。
type ClassMistakesAnalyticsResult struct {
	ClassID                 string                       `json:"classId"`
	ClassName               string                       `json:"className"`
	ClassNameEn             string                       `json:"classNameEn"`
	ClassSubject            string                       `json:"classSubject"`
	TotalStudents           int                          `json:"totalStudents"`
	TotalUnmasteredMistakes int                          `json:"totalUnmasteredMistakes"`
	AffectedStudents        int                          `json:"affectedStudents"`
	KnowledgeGroups         []ClassMistakeKnowledgeGroup `json:"knowledgeGroups"`
	FrequentMistakes        []ClassFrequentMistakeItem   `json:"frequentMistakes"`
	WeakNodes               []ClassWeakKnowledgeNode     `json:"weakNodes"`
	QAHotspots              []ClassQAHotspotInsight      `json:"qaHotspots,omitempty"`
	GeneratedAt             string                       `json:"generatedAt"`
	// StudentNames holds enrolled student names (internal-only, omitted from JSON responses)
	// so server-side lesson-prep sanitization can mask bare student names without prefixes.
	StudentNames []string `json:"-"`
}

// ClassMistakeRawRow 表示数据库查询出的单条未掌握/复习中错题原始记录（便于纯函数单测）。
type ClassMistakeRawRow struct {
	ID              string
	StudentUserID   string
	ClassID         *string
	Subject         string
	KnowledgePoint  string
	QuestionText    string
	CorrectAnswer   string
	ErrorReason     string
	Difficulty      string
	MasteryStatus   string
	TextbookID      *string
	TextbookTitleZh *string
	TextbookTitleEn *string
	ChapterID       *string
	ChapterTitleZh  *string
	ChapterTitleEn  *string
	UpdatedAt       time.Time
}

type aggregatedClassMistakes struct {
	TotalUnmasteredMistakes int
	AffectedStudents        int
	KnowledgeGroups         []ClassMistakeKnowledgeGroup
	FrequentMistakes        []ClassFrequentMistakeItem
}

func normalizeMistakeQuestionKey(subject, kp, questionText string) string {
	normQ := strings.ToLower(strings.TrimSpace(questionText))
	normQ = strings.Join(strings.Fields(normQ), " ")
	if normQ == "" {
		normQ = strings.ToLower(strings.TrimSpace(kp))
	}
	return strings.ToLower(strings.TrimSpace(subject)) + "|" + normQ
}

func topFrequentStrings(counts map[string]int, maxItems int) []string {
	if len(counts) == 0 || maxItems <= 0 {
		return make([]string, 0)
	}
	type pair struct {
		text  string
		count int
	}
	pairs := make([]pair, 0, len(counts))
	for k, v := range counts {
		pairs = append(pairs, pair{text: k, count: v})
	}
	slices.SortFunc(pairs, func(a, b pair) int {
		if c := cmp.Compare(b.count, a.count); c != 0 {
			return c
		}
		return cmp.Compare(a.text, b.text)
	})
	if len(pairs) > maxItems {
		pairs = pairs[:maxItems]
	}
	out := make([]string, 0, len(pairs))
	for _, p := range pairs {
		out = append(out, p.text)
	}
	return out
}

func sortedMapKeys(m map[string]struct{}) []string {
	if len(m) == 0 {
		return make([]string, 0)
	}
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	slices.Sort(out)
	return out
}

// AggregateClassMistakes 将班级未掌握/复习中错题原始记录按知识点与高频题干进行聚合统计。
func AggregateClassMistakes(rows []ClassMistakeRawRow, totalStudents int, limit int) aggregatedClassMistakes {
	if limit <= 0 {
		limit = DefaultClassMistakesLimit
	}
	if limit > MaxClassMistakesLimit {
		limit = MaxClassMistakesLimit
	}

	type kpAcc struct {
		kp              string
		subject         string
		count           int
		students        map[string]struct{}
		reasons         map[string]int
		sampleQuestion  string
		textbookID      *string
		textbookTitleZh *string
		textbookTitleEn *string
		chapterID       *string
		chapterTitleZh  *string
		chapterTitleEn  *string
	}

	type qAcc struct {
		id              string
		kp              string
		subject         string
		questionText    string
		correctAnswer   string
		difficulty      string
		count           int
		students        map[string]struct{}
		reasons         map[string]int
		textbookID      *string
		textbookTitleZh *string
		textbookTitleEn *string
		chapterID       *string
		chapterTitleZh  *string
		chapterTitleEn  *string
		latestAt        time.Time
	}

	allAffected := make(map[string]struct{})
	kpMap := make(map[string]*kpAcc)
	qMap := make(map[string]*qAcc)

	for _, r := range rows {
		if r.StudentUserID != "" {
			allAffected[r.StudentUserID] = struct{}{}
		}
		kpName := strings.TrimSpace(r.KnowledgePoint)
		if kpName == "" {
			kpName = "未分类知识点"
		}
		subj := strings.TrimSpace(r.Subject)
		kpKey := NormalizeKnowledgePointName(kpName)
		if kpKey == "" {
			kpKey = kpName
		}
		ka, ok := kpMap[kpKey]
		if !ok {
			ka = &kpAcc{
				kp:              kpName,
				subject:         subj,
				students:        make(map[string]struct{}),
				reasons:         make(map[string]int),
				sampleQuestion:  strings.TrimSpace(r.QuestionText),
				textbookID:      r.TextbookID,
				textbookTitleZh: r.TextbookTitleZh,
				textbookTitleEn: r.TextbookTitleEn,
				chapterID:       r.ChapterID,
				chapterTitleZh:  r.ChapterTitleZh,
				chapterTitleEn:  r.ChapterTitleEn,
			}
			kpMap[kpKey] = ka
		}
		ka.count++
		if r.StudentUserID != "" {
			ka.students[r.StudentUserID] = struct{}{}
		}
		if reason := strings.TrimSpace(r.ErrorReason); reason != "" {
			ka.reasons[reason]++
		}
		if ka.textbookID == nil && r.TextbookID != nil {
			ka.textbookID = r.TextbookID
			ka.textbookTitleZh = r.TextbookTitleZh
			ka.textbookTitleEn = r.TextbookTitleEn
		}
		if ka.chapterID == nil && r.ChapterID != nil {
			ka.chapterID = r.ChapterID
			ka.chapterTitleZh = r.ChapterTitleZh
			ka.chapterTitleEn = r.ChapterTitleEn
		}
		if ka.sampleQuestion == "" && strings.TrimSpace(r.QuestionText) != "" {
			ka.sampleQuestion = strings.TrimSpace(r.QuestionText)
		}

		qKey := normalizeMistakeQuestionKey(subj, kpName, r.QuestionText)
		qa, ok := qMap[qKey]
		if !ok {
			qa = &qAcc{
				id:              r.ID,
				kp:              kpName,
				subject:         subj,
				questionText:    strings.TrimSpace(r.QuestionText),
				correctAnswer:   strings.TrimSpace(r.CorrectAnswer),
				difficulty:      normalizeDifficulty(r.Difficulty),
				students:        make(map[string]struct{}),
				reasons:         make(map[string]int),
				textbookID:      r.TextbookID,
				textbookTitleZh: r.TextbookTitleZh,
				textbookTitleEn: r.TextbookTitleEn,
				chapterID:       r.ChapterID,
				chapterTitleZh:  r.ChapterTitleZh,
				chapterTitleEn:  r.ChapterTitleEn,
				latestAt:        r.UpdatedAt,
			}
			qMap[qKey] = qa
		}
		qa.count++
		if r.StudentUserID != "" {
			qa.students[r.StudentUserID] = struct{}{}
		}
		if reason := strings.TrimSpace(r.ErrorReason); reason != "" {
			qa.reasons[reason]++
		}
		if qa.correctAnswer == "" && strings.TrimSpace(r.CorrectAnswer) != "" {
			qa.correctAnswer = strings.TrimSpace(r.CorrectAnswer)
		}
		if qa.textbookID == nil && r.TextbookID != nil {
			qa.textbookID = r.TextbookID
			qa.textbookTitleZh = r.TextbookTitleZh
			qa.textbookTitleEn = r.TextbookTitleEn
		}
		if qa.chapterID == nil && r.ChapterID != nil {
			qa.chapterID = r.ChapterID
			qa.chapterTitleZh = r.ChapterTitleZh
			qa.chapterTitleEn = r.ChapterTitleEn
		}
		if r.UpdatedAt.After(qa.latestAt) {
			qa.latestAt = r.UpdatedAt
		}
	}

	denom := max(totalStudents, len(allAffected))

	groups := make([]ClassMistakeKnowledgeGroup, 0, len(kpMap))
	for _, ka := range kpMap {
		ratio := 0.0
		if denom > 0 {
			ratio = round2((float64(len(ka.students)) / float64(denom)) * 100.0)
		}
		groups = append(groups, ClassMistakeKnowledgeGroup{
			KnowledgePoint:  ka.kp,
			Subject:         ka.subject,
			MistakeCount:    ka.count,
			StudentCount:    len(ka.students),
			StudentRatio:    ratio,
			TextbookID:      ka.textbookID,
			TextbookTitleZh: ka.textbookTitleZh,
			TextbookTitleEn: ka.textbookTitleEn,
			ChapterID:       ka.chapterID,
			ChapterTitleZh:  ka.chapterTitleZh,
			ChapterTitleEn:  ka.chapterTitleEn,
			TopErrorReasons: topFrequentStrings(ka.reasons, 3),
			SampleQuestion:  ka.sampleQuestion,
			StudentIDs:      sortedMapKeys(ka.students),
		})
	}
	slices.SortFunc(groups, func(a, b ClassMistakeKnowledgeGroup) int {
		if c := cmp.Compare(b.StudentCount, a.StudentCount); c != 0 {
			return c
		}
		if c := cmp.Compare(b.MistakeCount, a.MistakeCount); c != 0 {
			return c
		}
		return cmp.Compare(a.KnowledgePoint, b.KnowledgePoint)
	})
	if len(groups) > limit {
		groups = groups[:limit]
	}

	frequent := make([]ClassFrequentMistakeItem, 0, len(qMap))
	for _, qa := range qMap {
		ratio := 0.0
		if denom > 0 {
			ratio = round2((float64(len(qa.students)) / float64(denom)) * 100.0)
		}
		frequent = append(frequent, ClassFrequentMistakeItem{
			ID:              qa.id,
			KnowledgePoint:  qa.kp,
			Subject:         qa.subject,
			QuestionText:    qa.questionText,
			CorrectAnswer:   qa.correctAnswer,
			ErrorReasons:    topFrequentStrings(qa.reasons, 3),
			MistakeCount:    qa.count,
			StudentCount:    len(qa.students),
			StudentRatio:    ratio,
			Difficulty:      qa.difficulty,
			TextbookID:      qa.textbookID,
			TextbookTitleZh: qa.textbookTitleZh,
			TextbookTitleEn: qa.textbookTitleEn,
			ChapterID:       qa.chapterID,
			ChapterTitleZh:  qa.chapterTitleZh,
			ChapterTitleEn:  qa.chapterTitleEn,
			LatestAt:        repository.FormatISO(qa.latestAt),
			StudentIDs:      sortedMapKeys(qa.students),
		})
	}
	slices.SortFunc(frequent, func(a, b ClassFrequentMistakeItem) int {
		if c := cmp.Compare(b.StudentCount, a.StudentCount); c != 0 {
			return c
		}
		if c := cmp.Compare(b.MistakeCount, a.MistakeCount); c != 0 {
			return c
		}
		return cmp.Compare(b.LatestAt, a.LatestAt)
	})
	if len(frequent) > limit {
		frequent = frequent[:limit]
	}

	return aggregatedClassMistakes{
		TotalUnmasteredMistakes: len(rows),
		AffectedStudents:        len(allAffected),
		KnowledgeGroups:         groups,
		FrequentMistakes:        frequent,
	}
}

// GetClassMistakesAnalytics 聚合指定班级的未掌握/复习中高频错题与 BKT 薄弱知识点。
// 严格校验授课教师/管理员身份、班级归属与 school_id 多租户隔离。
func (s *TeacherWorkflowService) GetClassMistakesAnalytics(
	ctx context.Context,
	user *auth.AuthUser,
	classID string,
	filter ClassMistakesAnalyticsFilter,
) (*ClassMistakesAnalyticsResult, error) {
	classID = strings.TrimSpace(classID)
	if classID == "" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "classId is required")
	}
	if user == nil || (user.Role != "teacher" && user.Role != "admin") || strings.TrimSpace(user.SchoolID) == "" {
		return nil, apierror.Forbidden("FORBIDDEN", "仅授课教师或管理员可查看班级错题分析")
	}
	owns, err := s.classRepo.IsTeacherOfClass(ctx, user, classID)
	if err != nil || !owns {
		return nil, apierror.Forbidden("FORBIDDEN", "您无权查看该班级的错题聚合数据")
	}

	pool := s.repo.Pool()
	if pool == nil {
		return nil, apierror.Internal("Database pool is not initialized")
	}

	// 严格校验班级 school_id 归属，防止跨校访问。
	var classSchoolID, className, classNameEn, classSubject string
	if err := pool.QueryRow(
		ctx,
		`SELECT school_id, class_name, class_name_en, COALESCE(subject, '')
		 FROM grades_classes
		 WHERE id = $1
		 LIMIT 1`,
		classID,
	).Scan(&classSchoolID, &className, &classNameEn, &classSubject); err != nil {
		return nil, apierror.NotFound("NOT_FOUND", "班级不存在")
	}
	if classSchoolID != user.SchoolID {
		return nil, apierror.Forbidden("FORBIDDEN", "禁止跨校访问班级错题数据")
	}

	limit := filter.Limit
	if limit <= 0 {
		limit = DefaultClassMistakesLimit
	}
	if limit > MaxClassMistakesLimit {
		limit = MaxClassMistakesLimit
	}

	// 查询班级在册学生总数与学生花名册（仅用于服务端 PII 脱敏，不序列化到 API 响应）。
	var totalStudents int
	_ = pool.QueryRow(
		ctx,
		`SELECT COUNT(*)::int FROM class_enrollments WHERE class_id = $1`,
		classID,
	).Scan(&totalStudents)

	var studentNames []string
	if rRows, rErr := pool.Query(
		ctx,
		`SELECT COALESCE(u.display_name, ''), COALESCE(u.display_name_en, '')
		 FROM class_enrollments ce
		 JOIN users u ON u.id = ce.student_user_id
		 WHERE ce.class_id = $1 AND u.school_id = $2`,
		classID,
		user.SchoolID,
	); rErr == nil {
		defer rRows.Close()
		for rRows.Next() {
			var zhName, enName string
			if rRows.Scan(&zhName, &enName) == nil {
				if n := strings.TrimSpace(zhName); n != "" {
					studentNames = append(studentNames, n)
				}
				if n := strings.TrimSpace(enName); n != "" {
					studentNames = append(studentNames, n)
				}
			}
		}
	}

	// 组装未掌握/复习中错题查询（兼容历史 class_id IS NULL 错题，通过班级在册学生集合关联兜底）。
	conds := []string{
		"m.school_id = $1",
		"m.mastery_status IN ('unmastered', 'reviewing', 'new')",
		`(m.class_id = $2 OR (m.class_id IS NULL AND EXISTS (
			SELECT 1 FROM class_enrollments ce
			WHERE ce.class_id = $2 AND ce.student_user_id = m.student_user_id
		)))`,
	}
	args := []any{user.SchoolID, classID}
	argIdx := 3

	if tbID := strings.TrimSpace(filter.TextbookID); tbID != "" {
		conds = append(conds, fmt.Sprintf("m.textbook_id = $%d", argIdx))
		args = append(args, tbID)
		argIdx++
	}
	if chID := strings.TrimSpace(filter.ChapterID); chID != "" {
		conds = append(conds, fmt.Sprintf("m.chapter_id = $%d", argIdx))
		args = append(args, chID)
		argIdx++
	}
	if subj := strings.TrimSpace(filter.Subject); subj != "" && !strings.EqualFold(subj, "all") {
		conds = append(conds, fmt.Sprintf("LOWER(m.subject) = LOWER($%d)", argIdx))
		args = append(args, subj)
		argIdx++
	}

	var sinceTime *time.Time
	if filter.Since != nil && !filter.Since.IsZero() {
		t := filter.Since.UTC()
		sinceTime = &t
	} else if filter.Days > 0 {
		t := time.Now().UTC().AddDate(0, 0, -filter.Days)
		sinceTime = &t
	}
	if sinceTime != nil {
		conds = append(conds, fmt.Sprintf("m.updated_at >= $%d", argIdx))
		args = append(args, *sinceTime)
		argIdx++
	}

	query := fmt.Sprintf(`
		SELECT m.id, m.student_user_id, m.class_id, m.subject, m.knowledge_point,
		       m.question_text, m.correct_answer, m.error_reason, m.difficulty, m.mastery_status,
		       m.textbook_id, tb.title_zh, tb.title_en,
		       m.chapter_id, tc.title_zh, tc.title_en,
		       m.updated_at
		FROM student_mistakes m
		LEFT JOIN textbooks tb ON tb.id = m.textbook_id
		LEFT JOIN textbook_chapters tc ON tc.id = m.chapter_id
		WHERE %s
		ORDER BY m.updated_at DESC
		LIMIT 1000`, strings.Join(conds, " AND "))

	mRows, err := pool.Query(ctx, query, args...)
	if err != nil {
		return nil, apierror.Internal("查询班级错题聚合数据失败")
	}
	defer mRows.Close()

	rawRows := make([]ClassMistakeRawRow, 0)
	for mRows.Next() {
		var r ClassMistakeRawRow
		if scanErr := mRows.Scan(
			&r.ID, &r.StudentUserID, &r.ClassID, &r.Subject, &r.KnowledgePoint,
			&r.QuestionText, &r.CorrectAnswer, &r.ErrorReason, &r.Difficulty, &r.MasteryStatus,
			&r.TextbookID, &r.TextbookTitleZh, &r.TextbookTitleEn,
			&r.ChapterID, &r.ChapterTitleZh, &r.ChapterTitleEn,
			&r.UpdatedAt,
		); scanErr == nil {
			rawRows = append(rawRows, r)
		}
	}

	agg := AggregateClassMistakes(rawRows, totalStudents, limit)

	// 查询全班 BKT 平均掌握度最低的知识节点。
	weakNodes := make([]ClassWeakKnowledgeNode, 0)
	bktConds := []string{
		"skm.school_id = $1",
		"ce.class_id = $2",
	}
	bktArgs := []any{user.SchoolID, classID}
	bktIdx := 3
	if tbID := strings.TrimSpace(filter.TextbookID); tbID != "" {
		bktConds = append(bktConds, fmt.Sprintf("kn.textbook_id = $%d", bktIdx))
		bktArgs = append(bktArgs, tbID)
		bktIdx++
	}
	if chID := strings.TrimSpace(filter.ChapterID); chID != "" {
		bktConds = append(bktConds, fmt.Sprintf("kn.chapter_id = $%d", bktIdx))
		bktArgs = append(bktArgs, chID)
		bktIdx++
	}
	if subj := strings.TrimSpace(filter.Subject); subj != "" && !strings.EqualFold(subj, "all") {
		bktConds = append(bktConds, fmt.Sprintf("(LOWER(kn.subject_code) = LOWER($%d) OR LOWER(kn.subject_zh) = LOWER($%d) OR LOWER(kn.subject_en) = LOWER($%d))", bktIdx, bktIdx, bktIdx))
		bktArgs = append(bktArgs, subj)
		bktIdx++
	}

	bktLimit := min(limit, 10)
	bktArgs = append(bktArgs, bktLimit)

	bktQuery := fmt.Sprintf(`
		SELECT kn.id, kn.name_zh, kn.name_en, kn.subject_code,
		       kn.textbook_id, kn.chapter_id,
		       AVG(skm.p_know) AS avg_p_know,
		       COUNT(DISTINCT skm.student_user_id)::int AS student_count,
		       COUNT(DISTINCT skm.student_user_id) FILTER (WHERE skm.p_know < 0.65)::int AS weak_student_count
		FROM student_knowledge_mastery skm
		JOIN class_enrollments ce ON ce.student_user_id = skm.student_user_id
		JOIN knowledge_nodes kn ON kn.id = skm.node_id
		WHERE %s
		GROUP BY kn.id, kn.name_zh, kn.name_en, kn.subject_code, kn.textbook_id, kn.chapter_id
		ORDER BY avg_p_know ASC, weak_student_count DESC, kn.name_zh ASC
		LIMIT $%d`, strings.Join(bktConds, " AND "), bktIdx)

	bRows, bErr := pool.Query(ctx, bktQuery, bktArgs...)
	if bErr == nil {
		defer bRows.Close()
		for bRows.Next() {
			var (
				nodeID, nameZh, nameEn, subjectCode string
				tbID, chID                          *string
				avgPKnow                            float64
				stuCnt, weakCnt                     int
			)
			if bRows.Scan(&nodeID, &nameZh, &nameEn, &subjectCode, &tbID, &chID, &avgPKnow, &stuCnt, &weakCnt) == nil {
				band := "proficient"
				if avgPKnow < 0.45 {
					band = "weak"
				} else if avgPKnow < 0.70 {
					band = "developing"
				}
				weakNodes = append(weakNodes, ClassWeakKnowledgeNode{
					NodeID:           nodeID,
					NameZh:           nameZh,
					NameEn:           nameEn,
					SubjectCode:      subjectCode,
					AvgPKnow:         round2(avgPKnow * 100.0),
					StudentCount:     stuCnt,
					WeakStudentCount: weakCnt,
					MasteryBand:      band,
					TextbookID:       tbID,
					ChapterID:        chID,
				})
			}
		}
	}

	// 查询班级答疑热点与教师置顶精华解答（平滑降级，绝不阻断错题分析主流程）。
	qaHotspots := make([]ClassQAHotspotInsight, 0)
	if qaSummary, qaErr := repository.NewClassCommentRepository(pool).ListClassQAHotspots(
		ctx,
		user.SchoolID,
		classID,
		sinceTime,
		min(limit, LessonPrepMaxQAHotspots),
	); qaErr == nil {
		qaPII := NewPIISanitizer()
		if len(studentNames) > 0 {
			qaPII.RegisterStudentName(studentNames...)
		}
		qaHotspots = BuildSanitizedClassQAHotspots(qaSummary, qaPII, min(limit, 8))
	}

	return &ClassMistakesAnalyticsResult{
		ClassID:                 classID,
		ClassName:               className,
		ClassNameEn:             classNameEn,
		ClassSubject:            classSubject,
		TotalStudents:           totalStudents,
		TotalUnmasteredMistakes: agg.TotalUnmasteredMistakes,
		AffectedStudents:        agg.AffectedStudents,
		KnowledgeGroups:         agg.KnowledgeGroups,
		FrequentMistakes:        agg.FrequentMistakes,
		WeakNodes:               weakNodes,
		QAHotspots:              qaHotspots,
		GeneratedAt:             repository.FormatISO(time.Now().UTC()),
		StudentNames:            studentNames,
	}, nil
}

// BuildSanitizedClassQAHotspots 将班级答疑热点聚合结果经花名册 PII 脱敏与长度裁剪转换为安全摘要列表。
func BuildSanitizedClassQAHotspots(
	summary repository.ClassQAHotspotsSummary,
	pii *PIISanitizer,
	maxItems int,
) []ClassQAHotspotInsight {
	if maxItems <= 0 {
		maxItems = LessonPrepMaxQAHotspots
	}
	out := make([]ClassQAHotspotInsight, 0, maxItems)
	seen := make(map[string]struct{}, maxItems)

	appendItem := func(kind string, item repository.ClassQAHotspotItem) {
		if len(out) >= maxItems {
			return
		}
		if _, dup := seen[item.ID]; dup && item.ID != "" {
			return
		}
		clean := sanitizeClassPromptTextWithPII(item.Body, pii)
		clean = textutil.SanitizeControlChars(textutil.EscapeUntrustedDelimiterTags(clean))
		if clean == "" {
			return
		}
		if item.ID != "" {
			seen[item.ID] = struct{}{}
		}
		out = append(out, ClassQAHotspotInsight{
			ID:         item.ID,
			Kind:       kind,
			TargetType: item.TargetType,
			TargetID:   item.TargetID,
			Summary:    textutil.TruncateRunesWithEllipsis(clean, 140),
			ReplyCount: item.ReplyCount,
			IsPinned:   item.IsPinned,
			IsResolved: item.IsResolved,
			CreatedAt:  item.CreatedAt,
		})
	}

	for _, p := range summary.PinnedAnswers {
		appendItem("pinned_answer", p)
	}
	for _, q := range summary.FrequentQuestions {
		appendItem("frequent_question", q)
	}
	return out
}

var (
	reEmailPII     = regexp.MustCompile(`[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}`)
	rePhonePII     = regexp.MustCompile(`(?:\+?86[-\s]?)?1[3-9]\d{9}`)
	reStudentIDPII = regexp.MustCompile(`(?i)(?:学号|学生编号|student[\s_-]*id|stu[\s_-]*no)[:：\s#]*[A-Za-z0-9_-]{3,}`)
	reNameLabelPII = regexp.MustCompile(`(?:学生姓名|姓名|同学)[:：\s]*[\p{Han}A-Za-z]{2,12}`)
)

func sanitizeClassPromptText(raw string) string {
	return sanitizeClassPromptTextWithPII(raw, nil)
}

func sanitizeClassPromptTextWithPII(raw string, pii *PIISanitizer) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	if pii != nil {
		s = pii.Mask(s)
	}
	s = reEmailPII.ReplaceAllString(s, "[已脱敏]")
	s = rePhonePII.ReplaceAllString(s, "[已脱敏]")
	s = reStudentIDPII.ReplaceAllString(s, "[已脱敏]")
	s = reNameLabelPII.ReplaceAllString(s, "[已脱敏]")
	s = strings.Join(strings.Fields(s), " ")
	return s
}

// BuildSanitizedLessonPrepClassContext 对班级错题与薄弱节点聚合结果执行严格脱敏与字符预算裁剪，
// 最多保留 maxWeakPoints（默认 5）个薄弱知识点与 maxMistakes（默认 5）道高频错题，总字符预算 <= maxRunes（默认 1800 字）。
// 当无任何有效错题或薄弱节点时返回 nil, nil，确保 AI 备课平滑降级。
func BuildSanitizedLessonPrepClassContext(
	analytics *ClassMistakesAnalyticsResult,
	maxWeakPoints int,
	maxMistakes int,
	maxRunes int,
) (*ai.ClassLearningContext, *ai.ClassLearningContextSummary) {
	if analytics == nil {
		return nil, nil
	}
	if len(analytics.WeakNodes) == 0 && len(analytics.FrequentMistakes) == 0 && len(analytics.KnowledgeGroups) == 0 && len(analytics.QAHotspots) == 0 {
		return nil, nil
	}
	if maxWeakPoints <= 0 || maxWeakPoints > LessonPrepMaxWeakPoints {
		maxWeakPoints = LessonPrepMaxWeakPoints
	}
	if maxMistakes <= 0 || maxMistakes > LessonPrepMaxFrequentMistakes {
		maxMistakes = LessonPrepMaxFrequentMistakes
	}
	if maxRunes <= 0 || maxRunes > LessonPrepClassContextMaxRunes {
		maxRunes = LessonPrepClassContextMaxRunes
	}

	// 构建请求级 PIISanitizer 并注入班级学生花名册词典，消除正则漏掉无前缀裸姓名的缺口。
	pii := NewPIISanitizer()
	if len(analytics.StudentNames) > 0 {
		pii.RegisterStudentName(analytics.StudentNames...)
	}

	// 1. 收集薄弱知识点（优先 BKT 节点，不足时补充错题高频知识点）。
	weakPoints := make([]ai.ClassLearningWeakPoint, 0, maxWeakPoints)
	weakNames := make([]string, 0, maxWeakPoints)
	seenKP := make(map[string]struct{})
	for _, n := range analytics.WeakNodes {
		if len(weakPoints) >= maxWeakPoints {
			break
		}
		name := sanitizeClassPromptTextWithPII(n.NameZh, pii)
		if name == "" {
			name = sanitizeClassPromptTextWithPII(n.NameEn, pii)
		}
		if name == "" {
			continue
		}
		key := NormalizeKnowledgePointName(name)
		if _, dup := seenKP[key]; dup {
			continue
		}
		seenKP[key] = struct{}{}
		weakPoints = append(weakPoints, ai.ClassLearningWeakPoint{
			Name:          textutil.TruncateRunesWithEllipsis(name, 40),
			AvgMasteryPct: n.AvgPKnow,
			StudentCount:  n.StudentCount,
		})
		weakNames = append(weakNames, textutil.TruncateRunesWithEllipsis(name, 40))
	}
	for _, g := range analytics.KnowledgeGroups {
		if len(weakPoints) >= maxWeakPoints {
			break
		}
		name := sanitizeClassPromptTextWithPII(g.KnowledgePoint, pii)
		if name == "" {
			continue
		}
		key := NormalizeKnowledgePointName(name)
		if _, dup := seenKP[key]; dup {
			continue
		}
		seenKP[key] = struct{}{}
		weakPoints = append(weakPoints, ai.ClassLearningWeakPoint{
			Name:          textutil.TruncateRunesWithEllipsis(name, 40),
			AvgMasteryPct: round2(max(0.0, 100.0-g.StudentRatio)),
			StudentCount:  g.StudentCount,
		})
		weakNames = append(weakNames, textutil.TruncateRunesWithEllipsis(name, 40))
	}

	// 2. 收集高频典型错题（完全不含学生 ID/姓名/邮箱）。
	mistakes := make([]ai.ClassLearningMistakeItem, 0, maxMistakes)
	for _, m := range analytics.FrequentMistakes {
		if len(mistakes) >= maxMistakes {
			break
		}
		qText := sanitizeClassPromptTextWithPII(m.QuestionText, pii)
		if qText == "" {
			continue
		}
		kp := sanitizeClassPromptTextWithPII(m.KnowledgePoint, pii)
		var reasons []string
		for _, r := range m.ErrorReasons {
			if clean := sanitizeClassPromptTextWithPII(r, pii); clean != "" {
				reasons = append(reasons, textutil.TruncateRunesWithEllipsis(clean, 60))
			}
		}
		mistakes = append(mistakes, ai.ClassLearningMistakeItem{
			KnowledgePoint: textutil.TruncateRunesWithEllipsis(kp, 40),
			QuestionText:   textutil.TruncateRunesWithEllipsis(qText, 180),
			ErrorReason:    textutil.TruncateRunesWithEllipsis(strings.Join(reasons, "；"), 100),
			MistakeCount:   m.MistakeCount,
			StudentCount:   m.StudentCount,
		})
	}

	// 2b. 收集脱敏后的班级高频答疑与教师置顶解答（再次执行花名册 PII 脱敏以防直接构造输入泄漏姓名）。
	qaHotspots := make([]ai.ClassLearningQAHotspot, 0, LessonPrepMaxQAHotspots)
	for _, h := range analytics.QAHotspots {
		if len(qaHotspots) >= LessonPrepMaxQAHotspots {
			break
		}
		clean := sanitizeClassPromptTextWithPII(h.Summary, pii)
		clean = textutil.SanitizeControlChars(textutil.EscapeUntrustedDelimiterTags(clean))
		if clean == "" {
			continue
		}
		kind := h.Kind
		if kind == "" {
			if h.IsPinned {
				kind = "pinned_answer"
			} else {
				kind = "frequent_question"
			}
		}
		qaHotspots = append(qaHotspots, ai.ClassLearningQAHotspot{
			Kind:       kind,
			TargetType: h.TargetType,
			Summary:    textutil.TruncateRunesWithEllipsis(clean, 140),
			ReplyCount: h.ReplyCount,
			IsPinned:   h.IsPinned,
			IsResolved: h.IsResolved,
		})
	}

	if len(weakPoints) == 0 && len(mistakes) == 0 && len(qaHotspots) == 0 {
		return nil, nil
	}

	// 3. 按严格字符预算拼装脱敏提示词段落。
	var sb strings.Builder
	appendBounded := func(line string) bool {
		if line == "" {
			return true
		}
		curRunes := utf8.RuneCountInString(sb.String())
		add := line
		if curRunes > 0 {
			add = "\n" + line
		}
		addRunes := utf8.RuneCountInString(add)
		if curRunes+addRunes <= maxRunes {
			sb.WriteString(add)
			return true
		}
		rem := maxRunes - curRunes
		if curRunes > 0 {
			rem-- // 预留换行符
		}
		if rem >= 16 {
			if curRunes > 0 {
				sb.WriteString("\n")
			}
			sb.WriteString(textutil.TruncateRunesWithEllipsis(line, rem))
		}
		return false
	}

	appendBounded(fmt.Sprintf("【班级学情概览】在册学生 %d 人，当前未掌握/复习中错题共 %d 条（涉及 %d 名学生，已严格脱敏）。",
		analytics.TotalStudents, analytics.TotalUnmasteredMistakes, analytics.AffectedStudents))

	if len(weakPoints) > 0 {
		appendBounded("【重点薄弱知识点】")
		for idx, wp := range weakPoints {
			line := fmt.Sprintf("%d. %s（平均掌握度 %.1f%%，关联 %d 人）", idx+1, wp.Name, wp.AvgMasteryPct, wp.StudentCount)
			if !appendBounded(line) {
				break
			}
		}
	}

	includedMistakes := make([]ai.ClassLearningMistakeItem, 0, len(mistakes))
	if len(mistakes) > 0 && utf8.RuneCountInString(sb.String()) < maxRunes-24 {
		if appendBounded("【全班高频典型错题】") {
			for idx, m := range mistakes {
				reasonPart := ""
				if m.ErrorReason != "" {
					reasonPart = "｜常见错因：" + m.ErrorReason
				}
				line := fmt.Sprintf("%d. [%s]（%d人/%d次）%s%s", idx+1, m.KnowledgePoint, m.StudentCount, m.MistakeCount, m.QuestionText, reasonPart)
				if !appendBounded(line) {
					if utf8.RuneCountInString(sb.String()) > 0 {
						includedMistakes = append(includedMistakes, m)
					}
					break
				}
				includedMistakes = append(includedMistakes, m)
			}
		}
	}

	includedQAHotspots := make([]ai.ClassLearningQAHotspot, 0, len(qaHotspots))
	if len(qaHotspots) > 0 && utf8.RuneCountInString(sb.String()) < maxRunes-24 {
		if appendBounded("【班级高频答疑与教师置顶精华】") {
			for idx, h := range qaHotspots {
				tag := "高频提问"
				if h.Kind == "pinned_answer" || h.IsPinned {
					tag = "教师置顶解答"
				}
				replySuffix := ""
				if h.ReplyCount > 0 {
					replySuffix = fmt.Sprintf("（%d条讨论）", h.ReplyCount)
				}
				line := fmt.Sprintf("%d. [%s]%s %s", idx+1, tag, replySuffix, h.Summary)
				if !appendBounded(line) {
					if utf8.RuneCountInString(sb.String()) > 0 {
						includedQAHotspots = append(includedQAHotspots, h)
					}
					break
				}
				includedQAHotspots = append(includedQAHotspots, h)
			}
		}
	}

	promptText := textutil.TruncateRunesWithEllipsis(sb.String(), maxRunes)
	if strings.TrimSpace(promptText) == "" {
		return nil, nil
	}

	ctxObj := &ai.ClassLearningContext{
		TotalStudents:           analytics.TotalStudents,
		TotalUnmasteredMistakes: analytics.TotalUnmasteredMistakes,
		AffectedStudents:        analytics.AffectedStudents,
		WeakPoints:              weakPoints,
		FrequentMistakes:        includedMistakes,
		QAHotspots:              includedQAHotspots,
		PromptText:              promptText,
	}
	summary := &ai.ClassLearningContextSummary{
		TotalStudents:           analytics.TotalStudents,
		TotalUnmasteredMistakes: analytics.TotalUnmasteredMistakes,
		AffectedStudents:        analytics.AffectedStudents,
		WeakPointNames:          weakNames,
		FrequentMistakeCount:    len(includedMistakes),
		QAHotspotCount:          len(includedQAHotspots),
		InjectedRuneCount:       utf8.RuneCountInString(promptText),
	}
	return ctxObj, summary
}
