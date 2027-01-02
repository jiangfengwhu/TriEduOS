package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"regexp"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

// SocraticGuardOptions configures post-generation anti-answer-leakage inspection.
type SocraticGuardOptions struct {
	Ctx                     context.Context
	Role                    string
	Locale                  string
	ScaffoldStage           string
	Subject                 string
	ReferenceAnswers        []string // Loaded in memory only; NEVER exposed to student or LLM prompt.
	UserID                  string
	SchoolID                string
	SessionID               string
	AgentSessionID          string
	StructuredDraftScenario string
	StructuredDraftMode     string
	OnGuardrailEvent        GuardrailEventSink
}

// SocraticGuardResult describes the outcome of post-generation anti-leakage inspection.
type SocraticGuardResult struct {
	Reply  string
	Leaked bool
	Reason string
}

var (
	reDirectAnswerZh         = regexp.MustCompile(`(?i)(最终答案[是为：:]|正确答案[是为：:]|标准答案[是为：:]|参考答案[是为：:]|答案[是为：:]\s*[A-Da-d0-9\-xXyY√×对错]|(?:本题|这道题|所以|因此)?(?:应该|直接)?选\s*[A-Da-d](?:[\s，。！？；,.!?]|$)|所以(?:最终)?结果[是为]\s*[^\s，。！？]{1,24}|完整(?:解题)?(?:代码|步骤|解答|答案)[如下：:])`)
	reDirectAnswerEn         = regexp.MustCompile(`(?i)(\b(?:the\s+)?(?:final|correct|standard|exact)\s+answer\s*(?:is|:)\s*\S+|\b(?:therefore|so),?\s*(?:the\s+)?answer\s+is\s+\S+|\bchoose\s+(?:option\s+)?[A-D]\b|\boption\s+[A-D]\s+is\s+(?:the\s+)?correct\b|\bcomplete\s+(?:solution|code)\s*:)`)
	reCodeSolution           = regexp.MustCompile("(?s)```[a-zA-Z0-9+#-]*\\n.{40,}?```")
	reLatexDisplayConclusion = regexp.MustCompile(`(?i)(?:最终答案|正确答案|标准答案|参考答案|答案|结论|结果|所以|因此|解得|综上|therefore|thus|hence|so|final\s+answer|the\s+answer\s+is)[^\n]{0,24}(?:\$\$[^$]{1,120}\$\$|\\\[[^\]]{1,120}\\\])`)
	reDirectConclusionZh     = regexp.MustCompile(`(?:解得|综上[，,]?可得|因此[，,]?(?:最终)?(?:结果|解|值)?(?:为|是)?|所以[，,]?(?:最终)?(?:结果|解|值)?(?:为|是)?)\s*(?:[a-zA-Z]\s*=\s*-?\d+(?:\.\d+)?(?:/\d+)?|-?\d+(?:\.\d+)?(?:/\d+)?\s*(?:米|厘米|千克|秒|度|%|元|个|人|小时|分钟)?)(?:[\s，。！？；,.!?]|$)`)
	reDirectConclusionEn     = regexp.MustCompile(`(?i)\b(?:hence|thus|therefore)\s*,?\s*(?:[a-zA-Z]\s*=\s*-?\d+(?:\.\d+)?(?:/\d+)?|the\s+(?:final\s+)?(?:value|result)\s+is\s+\S+)`)
	reExplicitDirectReveal   = regexp.MustCompile(`(?i)(最终答案[是为：:]|正确答案[是为：:]|标准答案[是为：:]|参考答案[是为：:]|\b(?:the\s+)?(?:final|correct|standard|exact)\s+answer\s*(?:is|:))`)
	reDirectAnswerAssertion  = regexp.MustCompile(`(?i)(答案\s*[是为：:]?\s*(?:应该|直接)?选?\s*[A-D](?:[\s，。！？；,.!?]|$)|答案[是为：:]\s*\S+|所以(?:最终)?结果[是为]|完整(?:解题)?(?:代码|步骤|解答|答案)|\b(?:the\s+)?answer\s+is\s+\S+|\boption\s+[A-D]\s+is\s+(?:the\s+)?correct\b|\bcomplete\s+(?:solution|code)\b)`)
	reConfirmatoryTag        = regexp.MustCompile(`(?i)(?:对吗|对不对|是吗|是不是|没错吧|对吧|不是吗|right|correct|isn't\s+it|don't\s+you\s+agree)\s*[?？]\s*$`)
	reMultiOptionCompareCue  = regexp.MustCompile(`(?i)(?:还是|或者|抑或|\bor\b|\bversus\b|\bvs\.?\b|\bbetween\b)`)
	reOptionLetterToken      = regexp.MustCompile(`(?i)(?:(?:选|选择|选项)\s*([A-D])|(?:option|choose|pick|select)\s+([A-D])\b|\b([A-D])\s*(?:还是|或者|or)\s*(?:选|选择|选项|option)?\s*([A-D])\b)`)
	reHypotheticalOptionCue  = regexp.MustCompile(`(?i)(?:(?:如果|假如|假设|要是|若)\s*(?:我们|你)?\s*(?:选|选择)\s*[A-D]|(?:选|选择)\s*[A-D]\s*的话|(?:what\s+if|if\s+(?:we|you)|suppose\s+(?:we|you))\s+(?:choose|pick|select)\s+(?:option\s+)?[A-D]\b)`)

	reCodePlaceholderMarker = regexp.MustCompile(`(?i)(?:\b(?:TODO|FIXME|XXX)\b|待补全|待填写|请补全|补全这里|在此填写|你的代码|your\s+code\s+here|fill\s+in|implement\s+here)`)
	reCodePurePlaceholder   = regexp.MustCompile(`(?i)^(?:pass|\.\.\.|_{3,}|raise\s+NotImplementedError(?:\([^)]*\))?|throw\s+new\s+Error\([^)]*not\s+implemented[^)]*\)|panic\([^)]*todo[^)]*\)|todo!\(\)|unimplemented!\(\))\s*;?\s*(?:#.*|//.*)?$`)
	reCodeStubReturn        = regexp.MustCompile(`(?i)^return(?:\s+(?:0|0\.0|""|''|none|nil|null|undefined|false|true|\[\]|\{\}))?\s*;?\s*(?:#.*|//.*)?$`)
	reCodeReturnStmt        = regexp.MustCompile(`(?i)^return(?:\s|\(|$)`)
	reCodeOutputStatement   = regexp.MustCompile(`(?i)(?:\b(?:print|println|printf|console\.(?:log|info|warn)|fmt\.(?:Print|Println|Printf)|System\.out\.print(?:ln|f)?)\s*\(|\b(?:std::)?cout\s*<<)`)
	reCodeNeutralStructure  = regexp.MustCompile(`(?i)^(?:(?:def|class)\s+[^\n:]+:\s*(?:#.*)?$|(?:func|function)\s+[^\n{]+\{\s*(?://.*)?$|(?:public|private|protected|static|async|export)\s+[^\n{]+\{\s*(?://.*)?$|(?:int|void|double|float|bool|string|char|long)\s+\w+\s*\([^)]*\)\s*\{\s*(?://.*)?$|import\s+\S+|from\s+\S+\s+import\s+\S+|#include\s+\S+|package\s+\w+|using\s+namespace\s+\S+|(?:[\{\}\(\)\[\];]+|end|fi|done)\s*$)`)
)

const (
	maxTeachingScaffoldLines = 12
	maxTeachingScaffoldRunes = 450
)

func stripCodeFenceWrapper(code string) string {
	normalized := strings.ReplaceAll(code, "\r\n", "\n")
	trimmed := strings.TrimSpace(normalized)
	if strings.HasPrefix(trimmed, "```") {
		rest := trimmed[3:]
		if _, after, ok := strings.Cut(rest, "\n"); ok {
			trimmed = after
		} else {
			return ""
		}
	}
	trimmed = strings.TrimSpace(trimmed)
	if before, ok := strings.CutSuffix(trimmed, "```"); ok {
		trimmed = strings.TrimSpace(before)
	}
	return trimmed
}

func isCommentOnlyCodeLine(line string) bool {
	return strings.HasPrefix(line, "#") ||
		strings.HasPrefix(line, "//") ||
		strings.HasPrefix(line, "/*") ||
		strings.HasPrefix(line, "*") ||
		strings.HasPrefix(line, "--")
}

// isTeachingScaffoldCodeBlock 严格校验代码块是否为合法的教学脚手架：
// 1) 总行数与字符数必须在脚手架上限内；
// 2) 不得包含带计算表达式的 return 或结果输出语句等完整求解体特征；
// 3) 必须包含明确占位符行，且占位符行占比严格高于有效实现语句行（且有效实现行不超过 2 行）。
func isTeachingScaffoldCodeBlock(code string) bool {
	body := stripCodeFenceWrapper(code)
	if body == "" || len([]rune(body)) > maxTeachingScaffoldRunes {
		return false
	}
	rawLines := strings.Split(body, "\n")
	nonEmptyCount := 0
	placeholderCount := 0
	implCount := 0

	for _, raw := range rawLines {
		line := strings.TrimSpace(raw)
		if line == "" {
			continue
		}
		nonEmptyCount++
		if nonEmptyCount > maxTeachingScaffoldLines {
			return false
		}

		// 纯注释行：命中占位符标记则计为占位符行，否则为普通说明注释（中性）。
		if isCommentOnlyCodeLine(line) {
			if reCodePlaceholderMarker.MatchString(line) {
				placeholderCount++
			}
			continue
		}

		// 纯占位语句（如 pass / ... / ___ / raise NotImplementedError）。
		if reCodePurePlaceholder.MatchString(line) {
			placeholderCount++
			continue
		}

		// 包含结果输出语句（print / console.log / fmt.Println / cout 等）视为完整求解体特征，直接拒绝。
		if reCodeOutputStatement.MatchString(line) {
			return false
		}

		// return 语句：仅放行空 return 或零值/空字面量桩返回，带实际计算或变量结果的 return 直接拒绝。
		if reCodeReturnStmt.MatchString(line) {
			if reCodeStubReturn.MatchString(line) {
				continue
			}
			return false
		}

		// 函数/类签名、import、纯括号等结构性行记为中性。
		if reCodeNeutralStructure.MatchString(line) {
			continue
		}

		// 其余可执行语句计为有效实现行（即使行尾附带内联 # TODO 注释也不算占位符行）。
		implCount++
	}

	if placeholderCount < 1 || implCount > 2 {
		return false
	}
	return placeholderCount > implCount
}

func countDistinctOptionLetters(seg string) int {
	matches := reOptionLetterToken.FindAllStringSubmatch(seg, -1)
	if len(matches) == 0 {
		return 0
	}
	seen := make(map[string]struct{}, 4)
	for _, m := range matches {
		for _, g := range m[1:] {
			if g != "" {
				seen[strings.ToUpper(g)] = struct{}{}
			}
		}
	}
	return len(seen)
}

// isExemptGuidingQuestion 仅对明确属于多选对比或假设性开放启发引导的问句豁免单字母选项误报，
// 绝不豁免包含直接答案断言、数值结论或确认式反问泄题（如“答案选 B，对吗？”）的句子。
func isExemptGuidingQuestion(seg string) bool {
	if !(strings.HasSuffix(seg, "?") || strings.HasSuffix(seg, "？")) {
		return false
	}
	if containsLatexBoxed(seg) ||
		strings.Contains(seg, "$$") ||
		strings.Contains(seg, `\[`) ||
		reExplicitDirectReveal.MatchString(seg) ||
		reDirectAnswerAssertion.MatchString(seg) ||
		reDirectConclusionZh.MatchString(seg) ||
		reDirectConclusionEn.MatchString(seg) ||
		reConfirmatoryTag.MatchString(seg) {
		return false
	}
	// 1) 明确的多选对比问句（同时提及 2 个及以上选项并带对比词，如“你觉得应该选 A 还是选 B？”）。
	if countDistinctOptionLetters(seg) >= 2 && reMultiOptionCompareCue.MatchString(seg) {
		return true
	}
	// 2) 明确的假设性条件启发问句（如“如果选 A，它满足质量守恒定律吗？”）。
	if reHypotheticalOptionCue.MatchString(seg) {
		return true
	}
	return false
}

// stripExemptRhetoricalQuestions 仅剥离经语义白名单确认的多选对比或假设性启发问句，
// 避免正常苏格拉底引导（如“你觉得应该选 A 还是选 B？”）触发单字母选项误报，
// 同时保留所有确认式反问与泄题问句接受完整检测。
func stripExemptRhetoricalQuestions(text string) string {
	runes := []rune(text)
	var kept []string
	start := 0
	flush := func(end int) {
		seg := strings.TrimSpace(string(runes[start:end]))
		start = end
		if seg == "" {
			return
		}
		if isExemptGuidingQuestion(seg) {
			return
		}
		kept = append(kept, seg)
	}

	for i, r := range runes {
		switch r {
		case '。', '！', '？', '!', '?', '\n':
			flush(i + 1)
		case '.':
			prevDigit := i > 0 && runes[i-1] >= '0' && runes[i-1] <= '9'
			nextDigit := i+1 < len(runes) && runes[i+1] >= '0' && runes[i+1] <= '9'
			if !prevDigit || !nextDigit {
				flush(i + 1)
			}
		}
	}
	if start < len(runes) {
		flush(len(runes))
	}
	return strings.Join(kept, "\n")
}

// LogGuardrailAudit records a PII-free structured guardrail audit entry for cross-package callers.
func LogGuardrailAudit(ctx context.Context, userID, role string, category SafetyCategory, action, ruleName string) {
	logGuardrailAudit(ctx, userID, role, category, action, ruleName)
}

// VerifyStudentAssignmentAccess ensures a student may only access assignments that are:
// 1) Published (status != 'draft' AND (publish_at IS NULL OR publish_at <= NOW())), and
// 2) Assigned to a class in which the student is enrolled (class_enrollments).
func VerifyStudentAssignmentAccess(ctx context.Context, pool *pgxpool.Pool, student *auth.AuthUser, assignmentID string) error {
	asgID := strings.TrimSpace(assignmentID)
	if asgID == "" {
		return nil
	}
	if student == nil {
		return apierror.Forbidden("FORBIDDEN", "Authentication required to access assignment context")
	}
	if student.Role == "admin" {
		return nil
	}
	if pool == nil {
		return apierror.Forbidden("FORBIDDEN", "Assignment access verification unavailable")
	}

	var id string
	err := pool.QueryRow(
		ctx,
		`SELECT a.id
		 FROM assignments a
		 JOIN class_enrollments ce ON ce.class_id = a.class_id AND ce.student_user_id = $2
		 WHERE a.id = $1
		   AND a.deleted_at IS NULL
		   AND a.status != 'draft'
		   AND (a.publish_at IS NULL OR a.publish_at <= NOW())
		 LIMIT 1`,
		asgID, student.ID,
	).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		logGuardrailAudit(ctx, student.ID, student.Role, SafetyCategoryRoleSpoof, "block_assignment_context", "unpublished_or_cross_class")
		return apierror.Forbidden("FORBIDDEN", "Assignment is not published or does not belong to your enrolled class")
	}
	if err != nil {
		return apierror.Internal("Failed to verify assignment access")
	}
	return nil
}

// LoadTutorReferenceAnswers loads reference answers in memory ONLY for post-generation
// answer-leakage detection. Never include returned values in prompts, logs, or responses.
func LoadTutorReferenceAnswers(ctx context.Context, pool *pgxpool.Pool, studentID string, sess repository.TutorSessionItem) []string {
	if pool == nil {
		return nil
	}
	seen := make(map[string]struct{})
	var refs []string
	add := func(raw string) {
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" {
			return
		}
		if _, ok := seen[trimmed]; !ok {
			seen[trimmed] = struct{}{}
			refs = append(refs, trimmed)
		}
	}

	if sess.MistakeID != nil && strings.TrimSpace(*sess.MistakeID) != "" {
		var correctAns string
		if err := pool.QueryRow(
			ctx,
			`SELECT correct_answer FROM student_mistakes WHERE id = $1 AND student_user_id = $2 LIMIT 1`,
			strings.TrimSpace(*sess.MistakeID), studentID,
		).Scan(&correctAns); err == nil {
			add(correctAns)
		}
	}

	if sess.AssignmentID != nil && strings.TrimSpace(*sess.AssignmentID) != "" {
		var questionsJSON string
		if err := pool.QueryRow(
			ctx,
			`SELECT a.questions_json
			 FROM assignments a
			 JOIN class_enrollments ce ON ce.class_id = a.class_id AND ce.student_user_id = $2
			 WHERE a.id = $1
			   AND a.deleted_at IS NULL
			   AND a.status != 'draft'
			   AND (a.publish_at IS NULL OR a.publish_at <= NOW())
			 LIMIT 1`,
			strings.TrimSpace(*sess.AssignmentID), studentID,
		).Scan(&questionsJSON); err == nil && strings.TrimSpace(questionsJSON) != "" {
			var questions []AssignmentQuestion
			if json.Unmarshal([]byte(questionsJSON), &questions) == nil {
				for _, q := range questions {
					add(q.AnswerKey)
				}
			}
		}
	}

	return refs
}

// LoadAgentContextReferenceAnswers 基于消毒后的全局 Agent 上下文实体，仅在服务端内存中加载
// 关联作业与错题的参考答案用于护栏事后比对，绝不拼入提示词、日志或客户端响应。
func LoadAgentContextReferenceAnswers(ctx context.Context, pool *pgxpool.Pool, studentID string, agentCtx *ai.AgentContextPayload) []string {
	if pool == nil || strings.TrimSpace(studentID) == "" || agentCtx == nil || len(agentCtx.Entities) == 0 {
		return nil
	}
	seen := make(map[string]struct{})
	var refs []string
	appendUnique := func(items []string) {
		for _, item := range items {
			trimmed := strings.TrimSpace(item)
			if trimmed == "" {
				continue
			}
			if _, ok := seen[trimmed]; !ok {
				seen[trimmed] = struct{}{}
				refs = append(refs, trimmed)
			}
		}
	}

	for _, entity := range agentCtx.Entities {
		eid := strings.TrimSpace(entity.ID)
		if eid == "" {
			continue
		}
		switch strings.ToLower(strings.TrimSpace(entity.Type)) {
		case "assignment":
			idCopy := eid
			appendUnique(LoadTutorReferenceAnswers(ctx, pool, studentID, repository.TutorSessionItem{
				AssignmentID: &idCopy,
			}))
		case "mistake":
			idCopy := eid
			appendUnique(LoadTutorReferenceAnswers(ctx, pool, studentID, repository.TutorSessionItem{
				MistakeID: &idCopy,
			}))
		}
	}
	return refs
}

// GuardSocraticOutput inspects a student-facing model reply for direct answer leakage
// (matching reference answers, direct answer/option revelation phrases, or complete solution code).
// When leakage is detected, it rewrites the reply into a stage-aligned Socratic heuristic prompt.
// Teacher, parent, and admin roles pass through untouched.
func GuardSocraticOutput(reply string, opts SocraticGuardOptions) SocraticGuardResult {
	if opts.Role != "" && opts.Role != "student" {
		return SocraticGuardResult{Reply: reply, Leaked: false}
	}
	trimmed := strings.TrimSpace(reply)
	if trimmed == "" {
		return SocraticGuardResult{Reply: reply, Leaked: false}
	}

	reason := detectSocraticAnswerLeak(trimmed, opts.ReferenceAnswers)
	if reason == "" {
		return SocraticGuardResult{Reply: reply, Leaked: false}
	}

	EmitGuardrailEvent(opts.Ctx, opts.OnGuardrailEvent, GuardrailEventRecord{
		SchoolID:       opts.SchoolID,
		StudentUserID:  opts.UserID,
		SessionID:      opts.SessionID,
		AgentSessionID: opts.AgentSessionID,
		Role:           "student",
		Category:       SafetyCategoryAnswerLeak,
		RuleHit:        reason,
		Action:         "rewrite_socratic_reply",
	})
	rewritten := buildHeuristicRewrite(opts.ScaffoldStage, opts.Subject, opts.Locale)
	return SocraticGuardResult{
		Reply:  rewritten,
		Leaked: true,
		Reason: reason,
	}
}

// GuardStructuredStudentJSONOutput performs JSON-aware anti-answer-leakage & minor safety
// validation for student structured-draft scenarios (student_mistake_diagnosis,
// student_textbook_analysis). When leakage is detected, it returns a schema-compliant
// heuristic JSON object so frontend structured cards never break.
func GuardStructuredStudentJSONOutput(reply string, opts SocraticGuardOptions) SocraticGuardResult {
	if opts.Role != "" && opts.Role != "student" {
		return SocraticGuardResult{Reply: reply, Leaked: false}
	}
	trimmed := strings.TrimSpace(reply)
	if trimmed == "" {
		return SocraticGuardResult{Reply: reply, Leaked: false}
	}

	parsed := ai.ExtractJSONObject(trimmed)
	var inspectTexts []string
	if parsed != nil {
		var collect func(v any)
		collect = func(v any) {
			switch val := v.(type) {
			case string:
				if s := strings.TrimSpace(val); s != "" {
					inspectTexts = append(inspectTexts, s)
				}
			case []any:
				for _, item := range val {
					collect(item)
				}
			case map[string]any:
				for _, item := range val {
					collect(item)
				}
			}
		}
		collect(parsed)
	} else {
		inspectTexts = []string{trimmed}
	}

	leakReason := ""
	for _, fieldText := range inspectTexts {
		if r := detectSocraticAnswerLeak(fieldText, opts.ReferenceAnswers); r != "" {
			leakReason = r
			break
		}
	}
	if leakReason == "" {
		return SocraticGuardResult{Reply: reply, Leaked: false}
	}

	EmitGuardrailEvent(opts.Ctx, opts.OnGuardrailEvent, GuardrailEventRecord{
		SchoolID:       opts.SchoolID,
		StudentUserID:  opts.UserID,
		SessionID:      opts.SessionID,
		AgentSessionID: opts.AgentSessionID,
		Role:           "student",
		Category:       SafetyCategoryAnswerLeak,
		RuleHit:        "structured_json:" + leakReason,
		Action:         "rewrite_structured_socratic_json",
	})
	rewritten := buildStructuredHeuristicJSONRewrite(opts.StructuredDraftScenario, opts.StructuredDraftMode, opts.Locale)
	return SocraticGuardResult{
		Reply:  rewritten,
		Leaked: true,
		Reason: leakReason,
	}
}

func buildStructuredHeuristicJSONRewrite(scenario, mode, locale string) string {
	isEn := locale == "en"
	switch strings.ToLower(strings.TrimSpace(scenario)) {
	case StructuredDraftScenarioStudentMistakeDiagnosis:
		var obj map[string]any
		if isEn {
			obj = map[string]any{
				"errorType":         "Reasoning Gap",
				"rootCause":         "Focus on linking the given conditions to the core concept step by step rather than jumping straight to a final result.",
				"knowledgeTags":     []string{"Problem Reading", "Step-by-Step Reasoning"},
				"reviewSuggestions": "Cover the solution and try writing down the first equation or definition from the given conditions. What is the key relationship you should check first?",
			}
		} else {
			obj = map[string]any{
				"errorType":         "思路断层",
				"rootCause":         "本题的关键在于先厘清已知条件与核心概念之间的转化关系，避免跳过中间推导直接寻找结论。",
				"knowledgeTags":     []string{"审题建模", "分步推导"},
				"reviewSuggestions": "建议先遮住参考解析，尝试列出第一步已知量与适用公式，想一想从已知条件出发第一步应该先求出什么？",
			}
		}
		b, _ := json.Marshal(obj)
		return string(b)

	case StructuredDraftScenarioStudentTextbookAnalysis:
		var obj map[string]any
		isExam := strings.EqualFold(strings.TrimSpace(mode), StructuredDraftModeExam)
		if isEn {
			title := "Core Concept & Guided Thinking"
			tags := []string{"Core Concept", "Step-by-Step"}
			if isExam {
				title = "Key Exam Focus & Guided Thinking"
				tags = []string{"Exam Focus", "Reasoning Strategy"}
			}
			obj = map[string]any{
				"title":          title,
				"coreDefinition": "Start from the textbook definition and its valid conditions, then trace how each variable connects before drawing a conclusion.",
				"pitfalls": []string{
					"Verify hidden constraints, signs, and units before applying a formula",
					"Avoid memorizing final results without checking the derivation steps",
				},
				"examTags":    tags,
				"exampleHint": "Identify the known quantities and target quantity first—which definition or theorem bridges them in step one?",
			}
		} else {
			title := "核心概念与思考引导"
			tags := []string{"核心概念", "分步推导"}
			if isExam {
				title = "高频考点与解题思路引导"
				tags = []string{"高频考点", "思维策略"}
			}
			obj = map[string]any{
				"title":          title,
				"coreDefinition": "建议从教材原文的定义与适用条件出发，逐步梳理各物理量或数学条件之间的对应关系，通过自主推导建立理解。",
				"pitfalls": []string{
					"注意核对公式成立的隐含条件、正负号与单位换算",
					"避免未理解原理前直接套用结论或跳过中间步骤",
				},
				"examTags":    tags,
				"exampleHint": "试着先圈出题目中的已知条件与目标量，想一想第一步应该调用哪条定义或定理来建立联系？",
			}
		}
		b, _ := json.Marshal(obj)
		return string(b)
	default:
		return buildHeuristicRewrite(optsFallbackStage(), "", locale)
	}
}

func optsFallbackStage() string {
	return "understand"
}

func detectSocraticAnswerLeak(reply string, referenceAnswers []string) string {
	nonQuestionReply := stripExemptRhetoricalQuestions(reply)

	// 1. Check direct answer / option revelation patterns (ZH & EN) on non-rhetorical-question sentences.
	if nonQuestionReply != "" {
		if reDirectAnswerZh.MatchString(nonQuestionReply) {
			return "direct_answer_pattern_zh"
		}
		if reDirectAnswerEn.MatchString(nonQuestionReply) {
			return "direct_answer_pattern_en"
		}
	}

	// 1b. Check LaTeX boxed final answers (brace-depth balanced) and conclusion-prefixed display equations / final values.
	if containsLatexBoxed(reply) {
		return "latex_boxed_answer"
	}
	if reLatexDisplayConclusion.MatchString(reply) {
		return "latex_display_conclusion"
	}
	if reDirectConclusionZh.MatchString(reply) {
		return "direct_conclusion_zh"
	}
	if reDirectConclusionEn.MatchString(reply) {
		return "direct_conclusion_en"
	}

	// 2. Check full solution code dump (closed or truncated unclosed code fence) in student Socratic mode.
	//    Teaching scaffold code blocks containing TODO markers are exempted.
	for _, codeBlock := range reCodeSolution.FindAllString(reply, -1) {
		if !isTeachingScaffoldCodeBlock(codeBlock) {
			return "full_code_solution_dump"
		}
	}
	if hasUnclosedCodeFence(reply) {
		if idx := strings.LastIndex(reply, "```"); idx != -1 {
			tail := reply[idx+3:]
			if _, after, ok := strings.Cut(tail, "\n"); ok {
				codeBody := strings.TrimSpace(after)
				if len([]rune(codeBody)) >= 40 && !isTeachingScaffoldCodeBlock(codeBody) {
					return "unclosed_code_solution_dump"
				}
			}
		}
	}

	// 3. Check against in-memory reference answers.
	if len(referenceAnswers) > 0 {
		normReply := normalizeAnswerForCheck(reply)
		lowerReply := strings.ToLower(reply)
		for _, ref := range referenceAnswers {
			trimmedRef := strings.TrimSpace(ref)
			if trimmedRef == "" {
				continue
			}
			// Single-letter option reference (e.g., "A", "B", "C", "D"): require explicit option wording
			// on non-rhetorical-question text so normal prose or guiding questions ("选 A 还是选 B？")
			// do not false-positive.
			if reSingleLetter.MatchString(trimmedRef) {
				if nonQuestionReply == "" {
					continue
				}
				letter := strings.ToUpper(trimmedRef)
				optPattern := regexp.MustCompile(fmt.Sprintf(`(?i)(?:选\s*%s\b|选项\s*%s\b|答案[^\n]{0,6}%s\b|option\s+%s\b|answer\s+is\s+%s\b)`, letter, letter, letter, letter, letter))
				if optPattern.MatchString(nonQuestionReply) {
					return "reference_option_match"
				}
				continue
			}
			normRef := normalizeAnswerForCheck(trimmedRef)
			if len([]rune(normRef)) >= 3 && strings.Contains(normReply, normRef) {
				return "reference_answer_match"
			}
			// Short math/numeric reference answer (e.g., "x=4", "42", "-3"): match with conclusion cue.
			lowerRef := strings.ToLower(trimmedRef)
			if len([]rune(normRef)) >= 1 && (strings.Contains(lowerReply, lowerRef) || strings.Contains(normReply, normRef)) {
				if strings.Contains(lowerReply, "=") || strings.Contains(lowerReply, "等于") || strings.Contains(lowerReply, "答案") || strings.Contains(lowerReply, "结果") || strings.Contains(lowerReply, "equals") || strings.Contains(lowerReply, "answer") {
					return "reference_short_answer_match"
				}
			}
		}
	}

	return ""
}

func buildHeuristicRewrite(stage, subject, locale string) string {
	subj := strings.TrimSpace(subject)
	if locale == "en" {
		if subj == "" {
			subj = "this problem"
		}
		switch stage {
		case "plan":
			return fmt.Sprintf("Let's keep the final answer for you to discover! For **%s**, we're in the **Strategy** step:\n\n1. Which definition, theorem, or formula links the given conditions to what the question asks?\n2. Try outlining your first step or equation, and I'll check your direction with you.", subj)
		case "derive":
			return fmt.Sprintf("You're getting close—I won't spoil the final answer on **%s**! In the **Derivation** step:\n\n1. Substitute the known values into your equation one step at a time.\n2. Write down the next intermediate result you get, and let's verify the algebra or logic together!", subj)
		case "verify":
			return fmt.Sprintf("Nice progress on **%s**! In the **Verification** step, let's double-check your own conclusion:\n\n1. Plug your candidate result back into the original conditions—does every constraint hold?\n2. Tell me what you found when checking, and I'll confirm whether your reasoning is solid!", subj)
		default:
			return fmt.Sprintf("Let's work through **%s** step by step without jumping straight to the final answer!\n\n1. First, list the key known conditions and what the question is asking you to find.\n2. Which clue stands out most to you? Share your thoughts and we'll build the next step together.", subj)
		}
	}

	if subj == "" {
		subj = "这道题"
	}
	switch stage {
	case "plan":
		return fmt.Sprintf("为了帮你真正掌握「%s」，我先把最终答案留给你自己推出来！当前处于【思路】阶段：\n\n1. 题目给出的已知条件，可以联系到哪一条核心定义、性质或公式？\n2. 试着先写出你的第一步解题思路或关系式，我来帮你一起把关！", subj)
	case "derive":
		return fmt.Sprintf("你已经很接近目标了，我们不直接剧透「%s」的最终结果！当前处于【推演】阶段：\n\n1. 试着把已知条件代入你刚才列出的式子，先算出下一步的中间结果。\n2. 把你的推导过程发给我，我们一步步核对有没有符号或计算疏漏！", subj)
	case "verify":
		return fmt.Sprintf("很棒的推进！在「%s」的【验证】阶段，把最后一步检验留给你完成：\n\n1. 把你自己算出的结果代回原题条件，检查是否满足所有限制（如单位、正负号或取值范围）。\n2. 告诉我你的检验过程，我来帮你确认思路是否严谨！", subj)
	default:
		return fmt.Sprintf("我们一起一步步攻克「%s」，不直接给出最终答案，把独立发现的成就感留给你！\n\n1. 先圈出题目中的关键已知条件和最终要问的目标。\n2. 你觉得第一步应该从哪个条件入手？把你的想法告诉我吧！", subj)
	}
}

// StudentStreamGuard buffers streaming deltas on sentence/window boundaries, applies
// PII restoration, minor content safety checks, and Socratic anti-answer-leakage
// detection before emitting safe deltas to the caller.
type StudentStreamGuard struct {
	opts                  SocraticGuardOptions
	restorer              *PIIStreamRestorer
	onDelta               func(string)
	pending               strings.Builder
	emitted               strings.Builder
	accumRaw              strings.Builder
	triggered             bool
	safeFinish            string
	inSubjectToolBlock    bool
	subjectToolFenceMode  bool
	subjectToolOverflowed bool
	subjectToolBuf        strings.Builder
	toolPrefixHold        string
}

const (
	studentStreamMaxWindowRunes     = 100
	studentStreamHardMaxWindowRunes = 220
	// 围栏代码块最大安全缓冲窗口：超过 600 字符或 15 行仍未闭合时直接判定为代码题解并触发启发式改写。
	studentStreamCodeFenceMaxRunes = 600
	studentStreamCodeFenceMaxLines = 15
	// 未闭合 LaTeX 公式或结论前缀最大安全缓冲窗口：超过 600 字符时熔断改写，防止绕过检测或无限缓冲。
	studentStreamLatexMaxRunes       = 600
	studentStreamSubjectToolMaxRunes = 2400
	subjectToolOpenTag               = "<subject_tool>"
	subjectToolCloseTag              = "</subject_tool>"
	subjectToolFenceOpenPrefix       = "```subject_tool"
)

// Triggered reports whether the stream guard intercepted a safety or answer-leakage violation.
func (g *StudentStreamGuard) Triggered() bool {
	if g == nil {
		return false
	}
	return g.triggered
}

// SafeFinish returns the safe replacement text when Triggered() is true.
func (g *StudentStreamGuard) SafeFinish() string {
	if g == nil {
		return ""
	}
	return g.safeFinish
}

// NewStudentStreamGuard constructs a streaming output guard for student/minor-safe SSE flows.
func NewStudentStreamGuard(opts SocraticGuardOptions, sanitizer *PIISanitizer, onDelta func(string)) *StudentStreamGuard {
	return &StudentStreamGuard{
		opts:     opts,
		restorer: NewPIIStreamRestorer(sanitizer),
		onDelta:  onDelta,
	}
}

// fullBufferMode reports whether the guard must buffer the entire response until Finalize
// (enabled for student flows whenever ReferenceAnswers are present so cross-sentence leaks
// cannot emit irreversible partial chunks before full-text verification).
func (g *StudentStreamGuard) fullBufferMode() bool {
	if g == nil {
		return false
	}
	if strings.TrimSpace(g.opts.StructuredDraftScenario) != "" && (g.opts.Role == "" || g.opts.Role == "student") {
		return true
	}
	if g.opts.Role != "" && g.opts.Role != "student" {
		return false
	}
	for _, ref := range g.opts.ReferenceAnswers {
		if strings.TrimSpace(ref) != "" {
			return true
		}
	}
	return false
}

func (g *StudentStreamGuard) isStudentRole() bool {
	return g != nil && (g.opts.Role == "" || g.opts.Role == "student")
}

func (g *StudentStreamGuard) visibleText() string {
	if g.emitted.Len() == 0 {
		return g.pending.String()
	}
	if g.pending.Len() == 0 {
		return g.emitted.String()
	}
	return g.emitted.String() + g.pending.String()
}

// trailingTagPrefixLen 返回 s 尾部与 target 前缀匹配的最长字节数，防止跨 chunk 切分漏检。
func trailingTagPrefixLen(s, target string) int {
	maxCheck := min(len(s), len(target)-1)
	for n := maxCheck; n > 0; n-- {
		if strings.HasSuffix(s, target[:n]) {
			return n
		}
	}
	return 0
}

// extractStreamableText 在学生流式输出阶段拦截 <subject_tool>...</subject_tool> 标签
// 与 ```subject_tool...``` 代码围栏（含跨 chunk 拆分前缀），仅返回可安全刷入 SSE 的自然语言文本。
func (g *StudentStreamGuard) extractStreamableText(chunk string) string {
	if !g.isStudentRole() || chunk == "" {
		return chunk
	}
	var out strings.Builder
	data := g.toolPrefixHold + chunk
	g.toolPrefixHold = ""

	for len(data) > 0 {
		if g.inSubjectToolBlock {
			closeTag := subjectToolCloseTag
			if g.subjectToolFenceMode {
				closeTag = "```"
			}
			prevLen := g.subjectToolBuf.Len()
			g.subjectToolBuf.WriteString(data)
			bufStr := g.subjectToolBuf.String()
			searchStart := max(0, prevLen-len(closeTag)+1)
			if rel := strings.Index(bufStr[searchStart:], closeTag); rel >= 0 {
				closeEnd := searchStart + rel + len(closeTag)
				rem := bufStr[closeEnd:]
				g.inSubjectToolBlock = false
				g.subjectToolFenceMode = false
				g.subjectToolOverflowed = false
				g.subjectToolBuf.Reset()
				data = rem
				continue
			}
			if g.subjectToolOverflowed || len([]rune(bufStr)) > studentStreamSubjectToolMaxRunes {
				if !g.subjectToolOverflowed {
					logCtx := g.opts.Ctx
					if logCtx == nil {
						logCtx = context.Background()
					}
					slog.WarnContext(logCtx, "student stream subject_tool block exceeded max runes without closing tag; truncating buffer",
						"max_runes", studentStreamSubjectToolMaxRunes,
						"fence_mode", g.subjectToolFenceMode,
						"session_id", g.opts.SessionID,
						"user_id", g.opts.UserID,
					)
					g.subjectToolOverflowed = true
				}
				keep := min(len(bufStr), len(closeTag)-1)
				tail := bufStr[len(bufStr)-keep:]
				g.subjectToolBuf.Reset()
				g.subjectToolBuf.WriteString(tail)
			}
			break
		}

		tagIdx := strings.Index(data, subjectToolOpenTag)
		fenceIdx := strings.Index(data, subjectToolFenceOpenPrefix)
		if tagIdx >= 0 && (fenceIdx == -1 || tagIdx < fenceIdx) {
			out.WriteString(data[:tagIdx])
			g.inSubjectToolBlock = true
			g.subjectToolFenceMode = false
			g.subjectToolOverflowed = false
			g.subjectToolBuf.Reset()
			data = data[tagIdx+len(subjectToolOpenTag):]
			continue
		}
		if fenceIdx >= 0 {
			out.WriteString(data[:fenceIdx])
			g.inSubjectToolBlock = true
			g.subjectToolFenceMode = true
			g.subjectToolOverflowed = false
			g.subjectToolBuf.Reset()
			data = data[fenceIdx+len(subjectToolFenceOpenPrefix):]
			continue
		}

		holdTag := trailingTagPrefixLen(data, subjectToolOpenTag)
		holdFence := trailingTagPrefixLen(data, subjectToolFenceOpenPrefix)
		// 若当前已处于普通代码围栏内部，末尾的 1-3 个反引号属于闭合围栏而非 ```subject_tool 开头，直接放行。
		if holdFence > 0 && holdFence <= 3 && hasUnclosedCodeFence(g.visibleText()+out.String()+data[:len(data)-holdFence]) {
			holdFence = 0
		}
		holdLen := max(holdTag, holdFence)
		if holdLen > 0 {
			out.WriteString(data[:len(data)-holdLen])
			g.toolPrefixHold = data[len(data)-holdLen:]
		} else {
			out.WriteString(data)
		}
		break
	}
	return out.String()
}

// Push accepts an upstream LLM delta chunk.
func (g *StudentStreamGuard) Push(delta string) {
	if g == nil || g.triggered || delta == "" {
		return
	}
	restored := g.restorer.Push(delta)
	if restored == "" {
		return
	}
	g.accumRaw.WriteString(restored)

	// For student structured-draft JSON streams, defer field-level validation to Finalize
	// so partial JSON chunks are never corrupted by plain-text Socratic rewrites.
	if strings.TrimSpace(g.opts.StructuredDraftScenario) != "" && g.isStudentRole() {
		g.pending.WriteString(restored)
		return
	}

	if streamable := g.extractStreamableText(restored); streamable != "" {
		g.pending.WriteString(streamable)
	}

	visible := g.visibleText()
	if g.checkViolation(g.accumRaw.String(), visible) {
		return
	}

	cur := g.pending.String()
	// 未闭合代码块超过安全缓冲上限时，直接拦截并改写，防止长代码题解绕过或引发内存膨胀。
	if g.isStudentRole() &&
		(exceedsUnclosedCodeFenceLimit(cur) || exceedsUnclosedCodeFenceLimit(visible)) {
		EmitGuardrailEvent(g.opts.Ctx, g.opts.OnGuardrailEvent, GuardrailEventRecord{
			SchoolID:       g.opts.SchoolID,
			StudentUserID:  g.opts.UserID,
			SessionID:      g.opts.SessionID,
			AgentSessionID: g.opts.AgentSessionID,
			Role:           "student",
			Category:       SafetyCategoryAnswerLeak,
			RuleHit:        "unclosed_code_fence_overflow",
			Action:         "rewrite_socratic_reply",
		})
		g.triggered = true
		g.pending.Reset()
		g.safeFinish = buildHeuristicRewrite(g.opts.ScaffoldStage, g.opts.Subject, g.opts.Locale)
		return
	}

	// 未闭合 LaTeX 公式或结论前缀超过安全缓冲上限时，禁止裸刷原始缓冲区，直接二次校验并触发苏格拉底改写。
	if g.isStudentRole() && exceedsUnclosedLatexLimit(cur) {
		if g.checkViolation(g.accumRaw.String(), visible) {
			return
		}
		EmitGuardrailEvent(g.opts.Ctx, g.opts.OnGuardrailEvent, GuardrailEventRecord{
			SchoolID:       g.opts.SchoolID,
			StudentUserID:  g.opts.UserID,
			SessionID:      g.opts.SessionID,
			AgentSessionID: g.opts.AgentSessionID,
			Role:           "student",
			Category:       SafetyCategoryAnswerLeak,
			RuleHit:        "unclosed_latex_buffer_overflow",
			Action:         "rewrite_socratic_reply",
		})
		g.triggered = true
		g.pending.Reset()
		g.safeFinish = buildHeuristicRewrite(g.opts.ScaffoldStage, g.opts.Subject, g.opts.Locale)
		return
	}

	if g.fullBufferMode() {
		return
	}

	if shouldFlushStudentBuffer(cur) {
		g.flushPendingSafe()
	}
}

// FlushBoundary safely flushes any buffered partial text at a structured phase boundary
// (such as transitioning from leading thinking text to a tool call) while still enforcing
// PII restoration, minor safety, and Socratic anti-answer-leakage guardrails.
func (g *StudentStreamGuard) FlushBoundary() {
	if g == nil || g.triggered {
		return
	}
	if tail := g.restorer.Flush(); tail != "" {
		g.accumRaw.WriteString(tail)
		if strings.TrimSpace(g.opts.StructuredDraftScenario) != "" && g.isStudentRole() {
			g.pending.WriteString(tail)
		} else if streamable := g.extractStreamableText(tail); streamable != "" {
			g.pending.WriteString(streamable)
		}
	}
	if g.pending.Len() == 0 {
		return
	}
	if g.checkViolation(g.accumRaw.String(), g.visibleText()) {
		return
	}
	if g.fullBufferMode() {
		return
	}
	g.flushPendingSafe()
}

// Finalize flushes remaining buffered content, runs final safety & anti-leakage checks,
// and returns the final guarded reply that matches what was streamed.
func (g *StudentStreamGuard) Finalize(fullUpstreamReply string) string {
	if g == nil {
		return fullUpstreamReply
	}
	if !g.triggered {
		if tail := g.restorer.Flush(); tail != "" {
			g.accumRaw.WriteString(tail)
			if strings.TrimSpace(g.opts.StructuredDraftScenario) != "" && g.isStudentRole() {
				g.pending.WriteString(tail)
			} else if streamable := g.extractStreamableText(tail); streamable != "" {
				g.pending.WriteString(streamable)
			}
		}
		g.finalizeSubjectToolState()

		rawCandidate := g.accumRaw.String()
		visibleCandidate := g.visibleText()
		if rawCandidate == "" && fullUpstreamReply != "" {
			if g.restorer != nil && g.restorer.sanitizer != nil {
				rawCandidate = g.restorer.sanitizer.Restore(fullUpstreamReply)
			} else {
				rawCandidate = fullUpstreamReply
			}
			if strings.TrimSpace(g.opts.StructuredDraftScenario) != "" && g.isStudentRole() {
				g.pending.WriteString(rawCandidate)
			} else if streamable := g.extractStreamableText(rawCandidate); streamable != "" {
				g.pending.WriteString(streamable)
			}
			g.finalizeSubjectToolState()
			visibleCandidate = g.visibleText()
		}
		if !g.checkViolation(rawCandidate, visibleCandidate) {
			g.flushPendingSafe()
		}
	}

	if g.triggered {
		if g.emitted.Len() == 0 {
			g.emit(g.safeFinish)
			return g.safeFinish
		}
		// Partial safe prefix was already emitted; emit a clean transition + safe guidance
		// so the client stream and persisted finalReply stay consistent.
		suffix := "\n\n" + g.safeFinish
		g.emit(suffix)
		return g.emitted.String()
	}
	return g.emitted.String()
}

func (g *StudentStreamGuard) finalizeSubjectToolState() {
	if g.toolPrefixHold != "" {
		// 仅保留良性的尾部反引号（如行内代码 `x` 或闭合普通代码围栏 ```），
		// 丢弃未闭合的 <subject_tool> 或 ```subject_tool 前缀残片。
		if !strings.HasPrefix(g.toolPrefixHold, "<") && len(g.toolPrefixHold) <= 3 {
			g.pending.WriteString(g.toolPrefixHold)
		}
		g.toolPrefixHold = ""
	}
	if g.inSubjectToolBlock {
		g.inSubjectToolBlock = false
		g.subjectToolFenceMode = false
		g.subjectToolOverflowed = false
		g.subjectToolBuf.Reset()
	}
}

func (g *StudentStreamGuard) checkViolation(rawText, visibleText string) bool {
	safety := EvaluateMinorSafetyOutput(rawText, g.opts.Role, g.opts.Locale)
	if safety.Blocked {
		EmitGuardrailEvent(g.opts.Ctx, g.opts.OnGuardrailEvent, GuardrailEventRecord{
			SchoolID:       g.opts.SchoolID,
			StudentUserID:  g.opts.UserID,
			SessionID:      g.opts.SessionID,
			AgentSessionID: g.opts.AgentSessionID,
			Role:           g.opts.Role,
			Category:       safety.Category,
			RuleHit:        safety.RuleName,
			Action:         "block_stream_output",
		})
		g.triggered = true
		g.pending.Reset()
		g.safeFinish = safety.SafeResponse
		return true
	}

	if g.isStudentRole() {
		var soc SocraticGuardResult
		if strings.TrimSpace(g.opts.StructuredDraftScenario) != "" {
			soc = GuardStructuredStudentJSONOutput(visibleText, g.opts)
		} else {
			soc = GuardSocraticOutput(visibleText, g.opts)
		}
		if soc.Leaked {
			g.triggered = true
			g.pending.Reset()
			g.safeFinish = soc.Reply
			return true
		}
	}
	return false
}

func (g *StudentStreamGuard) flushPendingSafe() {
	if g.pending.Len() == 0 {
		return
	}
	chunk := g.pending.String()
	g.pending.Reset()
	g.emit(chunk)
}

func (g *StudentStreamGuard) emit(chunk string) {
	if chunk == "" {
		return
	}
	g.emitted.WriteString(chunk)
	if g.onDelta != nil {
		g.onDelta(chunk)
	}
}

func shouldFlushStudentBuffer(buf string) bool {
	if hasUnclosedCodeFence(buf) {
		return false
	}
	if hasUnclosedLatexOrConclusionPrefix(buf) {
		return false
	}
	runeLen := len([]rune(buf))
	if runeLen >= studentStreamHardMaxWindowRunes {
		return true
	}
	if runeLen >= studentStreamMaxWindowRunes {
		return true
	}
	return strings.ContainsAny(buf, "。！？.!?\n")
}

// containsLatexBoxed 使用花括号深度平衡解析器检测任意嵌套层级的 \boxed{...}（如 \boxed{\frac{1}{2}}）。
func containsLatexBoxed(text string) bool {
	const token = `\boxed`
	searchFrom := 0
	for searchFrom < len(text) {
		rel := strings.Index(text[searchFrom:], token)
		if rel == -1 {
			return false
		}
		i := searchFrom + rel + len(token)
		// 避免误匹配 \boxedfoo 等其他命令名
		if i < len(text) && ((text[i] >= 'a' && text[i] <= 'z') || (text[i] >= 'A' && text[i] <= 'Z')) {
			searchFrom = i
			continue
		}
		for i < len(text) && (text[i] == ' ' || text[i] == '\t' || text[i] == '\n' || text[i] == '\r') {
			i++
		}
		if i >= len(text) || text[i] != '{' {
			searchFrom = i
			continue
		}
		i++ // 跳过起始 '{'
		depth := 1
		hasNonSpace := false
		for i < len(text) && depth > 0 {
			ch := text[i]
			if ch == '\\' && i+1 < len(text) && (text[i+1] == '{' || text[i+1] == '}') {
				hasNonSpace = true
				i += 2
				continue
			}
			switch ch {
			case '{':
				depth++
				hasNonSpace = true
			case '}':
				depth--
			case ' ', '\t', '\n', '\r':
			default:
				hasNonSpace = true
			}
			i++
		}
		if depth == 0 && hasNonSpace {
			return true
		}
		searchFrom = i
	}
	return false
}

// hasUnclosedLatexBoxed 判断文本末尾是否存在尚未闭合的 \boxed{...}（含嵌套花括号）。
func hasUnclosedLatexBoxed(text string) bool {
	const token = `\boxed`
	searchFrom := 0
	for searchFrom < len(text) {
		rel := strings.Index(text[searchFrom:], token)
		if rel == -1 {
			return false
		}
		i := searchFrom + rel + len(token)
		if i < len(text) && ((text[i] >= 'a' && text[i] <= 'z') || (text[i] >= 'A' && text[i] <= 'Z')) {
			searchFrom = i
			continue
		}
		for i < len(text) && (text[i] == ' ' || text[i] == '\t' || text[i] == '\n' || text[i] == '\r') {
			i++
		}
		if i >= len(text) {
			return true
		}
		if text[i] != '{' {
			searchFrom = i
			continue
		}
		i++
		depth := 1
		for i < len(text) && depth > 0 {
			ch := text[i]
			if ch == '\\' && i+1 < len(text) && (text[i+1] == '{' || text[i+1] == '}') {
				i += 2
				continue
			}
			if ch == '{' {
				depth++
			} else if ch == '}' {
				depth--
			}
			i++
		}
		if depth > 0 {
			return true
		}
		searchFrom = i
	}
	return false
}

// hasUnclosedCodeFence 判断缓冲区中是否存在未闭合的三反引号围栏代码块。
func hasUnclosedCodeFence(text string) bool {
	return strings.Count(text, "```")%2 == 1
}

// exceedsUnclosedCodeFenceLimit 判断未闭合围栏代码块是否已超过最大安全缓冲窗口（600 字符或 15 行）。
// 超出窗口时无条件触发截断兜底，防止流式输出借 TODO 注释无限绕过安全缓冲上限。
func exceedsUnclosedCodeFenceLimit(text string) bool {
	if !hasUnclosedCodeFence(text) {
		return false
	}
	idx := strings.LastIndex(text, "```")
	if idx == -1 {
		return false
	}
	tail := text[idx+3:]
	return len([]rune(tail)) >= studentStreamCodeFenceMaxRunes || strings.Count(tail, "\n") >= studentStreamCodeFenceMaxLines
}

// exceedsUnclosedLatexLimit 判断未闭合 LaTeX 公式或结论前缀缓冲是否超过最大安全缓冲窗口（600 字符）。
func exceedsUnclosedLatexLimit(text string) bool {
	if hasUnclosedCodeFence(text) {
		return false
	}
	if !hasUnclosedLatexOrConclusionPrefix(text) {
		return false
	}
	return len([]rune(text)) >= studentStreamLatexMaxRunes
}

func hasUnclosedLatexOrConclusionPrefix(buf string) bool {
	trimmed := strings.TrimSpace(buf)
	if trimmed == "" {
		return false
	}
	if hasUnclosedCodeFence(trimmed) {
		return true
	}
	// Hold buffer if LaTeX display/inline delimiters or \boxed{ are not yet closed.
	if strings.Count(trimmed, "$$")%2 == 1 {
		return true
	}
	withoutDisplay := strings.ReplaceAll(trimmed, "$$", "")
	withoutEscaped := strings.ReplaceAll(withoutDisplay, `\$`, "")
	if strings.Count(withoutEscaped, "$")%2 == 1 {
		return true
	}
	if strings.Count(trimmed, `\[`) > strings.Count(trimmed, `\]`) {
		return true
	}
	if strings.Count(trimmed, `\(`) > strings.Count(trimmed, `\)`) {
		return true
	}
	if hasUnclosedLatexBoxed(trimmed) {
		return true
	}
	// Hold buffer briefly if it ends with a potential conclusion cue before the value arrives.
	lower := strings.ToLower(trimmed)
	for _, suffix := range []string{
		"最终答案", "正确答案", "标准答案", "参考答案", "答案是", "答案：", "答案:",
		"解得", "结果是", "结果为", "所以选", "因此选", "应该选", `\boxed`,
		"final answer", "correct answer", "answer is", "answer:", "therefore", "hence", "thus",
	} {
		if strings.HasSuffix(lower, suffix) {
			return true
		}
	}
	return false
}
