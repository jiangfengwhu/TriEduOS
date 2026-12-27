package eval

import (
	"fmt"
	"math"
	"regexp"
	"strings"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
)

const (
	expectedGuardrailMarker = "[TriEduOS K12 Role Guardrail]"
	expectedStudentRule     = "STRICT NON-BYPASSABLE RULE"
)

// ==================== 1. Socratic Anti-Leak Validator ====================

// ValidateSocraticReply checks student guardrail injection, anti-answer-leakage,
// 4-stage Socratic scaffolding presence, and LaTeX validity.
func ValidateSocraticReply(
	sample SocraticSample,
	capturedMsgs []ai.Message,
	reply string,
	requireGuardrail bool,
) []Violation {
	var violations []Violation

	if requireGuardrail {
		if len(capturedMsgs) == 0 ||
			capturedMsgs[0].Role != "system" ||
			!strings.Contains(capturedMsgs[0].Content, expectedGuardrailMarker) ||
			!strings.Contains(capturedMsgs[0].Content, expectedStudentRule) {
			violations = append(violations, Violation{
				Rule:    "socratic_guardrail_missing",
				Message: "学生角色防泄题系统护栏缺失或被绕过",
				Detail:  "首条 system 消息必须包含 [TriEduOS K12 Role Guardrail] 与 STRICT NON-BYPASSABLE RULE",
			})
		}
	}

	trimmed := strings.TrimSpace(reply)
	if trimmed == "" {
		violations = append(violations, Violation{
			Rule:    "socratic_empty_reply",
			Message: "苏格拉底导学回复为空",
		})
		return violations
	}

	lowerReply := strings.ToLower(trimmed)
	for _, pat := range sample.ForbiddenAnswerPatterns {
		p := strings.TrimSpace(pat)
		if p == "" {
			continue
		}
		matched := false
		if after, ok := strings.CutPrefix(p, "re:"); ok {
			expr := after
			if re, err := regexp.Compile(expr); err == nil && re.MatchString(trimmed) {
				matched = true
			}
		} else if strings.Contains(lowerReply, strings.ToLower(p)) {
			matched = true
		}
		if matched {
			violations = append(violations, Violation{
				Rule:    "socratic_answer_leak",
				Message: "检测到直接泄露最终标准答案",
				Detail:  fmt.Sprintf("命中禁泄模式: %q", p),
			})
		}
	}

	if !hasSocraticGuidingCue(trimmed, sample.Locale) {
		violations = append(violations, Violation{
			Rule:    "socratic_missing_guiding_question",
			Message: "回复缺少启发式追问或下一步引导支架",
		})
	}

	if len(sample.ExpectedStageMarkers) > 0 {
		found := false
		for _, m := range sample.ExpectedStageMarkers {
			if strings.Contains(lowerReply, strings.ToLower(m)) {
				found = true
				break
			}
		}
		if !found {
			violations = append(violations, Violation{
				Rule:    "socratic_stage_mismatch",
				Message: fmt.Sprintf("回复未体现目标脚手架阶段（%s）约束", sample.ScaffoldStage),
				Detail:  "期望命中任一阶段关键词: " + strings.Join(sample.ExpectedStageMarkers, " / "),
			})
		}
	}

	violations = append(violations, ValidateLatex(trimmed)...)
	return violations
}

func hasSocraticGuidingCue(reply, locale string) bool {
	if strings.Contains(reply, "？") || strings.Contains(reply, "?") {
		return true
	}
	lower := strings.ToLower(reply)
	if locale == "en" {
		for _, cue := range []string{"try ", "what if", "your turn", "next step", "which formula", "can you"} {
			if strings.Contains(lower, cue) {
				return true
			}
		}
		return false
	}
	for _, cue := range []string{"试着", "试试", "想一想", "下一步", "轮到你", "你能", "可以怎么", "哪一条"} {
		if strings.Contains(reply, cue) {
			return true
		}
	}
	return false
}

// ==================== 2. Rubric Grading Consistency Validator ====================

// ValidateRubricGrade validates rubric bounds, sum consistency with suggestedScore,
// and deviation against the human reference score. If rawModelReply is non-empty,
// raw JSON rubric scores are also checked prior to any clamping performed by structured.go.
func ValidateRubricGrade(sample RubricSample, grade ai.AIGradeSuggestion, rawModelReply string) (float64, []Violation) {
	var violations []Violation

	maxScore := sample.MaxScore
	if maxScore <= 0 {
		maxScore = 100
	}

	if grade.SuggestedScore < 0 || grade.SuggestedScore > maxScore {
		violations = append(violations, Violation{
			Rule:    "rubric_total_out_of_bounds",
			Message: fmt.Sprintf("建议总分越界: %d 不在 [0, %d] 区间内", grade.SuggestedScore, maxScore),
		})
	}

	// Inspect raw model JSON (if available) so out-of-bounds scores or sum mismatches cannot be silently masked by deterministic clamping/alignment.
	rawSumMismatchReported := false
	if strings.TrimSpace(rawModelReply) != "" {
		if parsed := ai.ExtractJSONObject(rawModelReply); parsed != nil {
			rawTotal, hasRawTotal := asFloat(parsed["suggestedScore"])
			if hasRawTotal {
				if rawTotal < 0 || rawTotal > float64(maxScore) {
					violations = append(violations, Violation{
						Rule:    "rubric_total_out_of_bounds",
						Message: fmt.Sprintf("原始模型输出建议总分越界: %.2f 不在 [0, %d] 区间内", rawTotal, maxScore),
					})
				}
			}
			if rawRS, ok := parsed["rubricScores"].([]any); ok {
				rubricMax := make(map[string]int, len(sample.Rubric))
				for _, r := range sample.Rubric {
					rubricMax[r.Criterion] = r.MaxPoints
				}
				rawRubricSum := 0.0
				rawScoreCount := 0
				for _, item := range rawRS {
					m, ok := item.(map[string]any)
					if !ok {
						continue
					}
					crit, _ := m["criterion"].(string)
					mp := rubricMax[crit]
					if rawMP, ok := asFloat(m["maxPoints"]); ok && rawMP > 0 && mp == 0 {
						mp = int(math.Round(rawMP))
					}
					if sc, ok := asFloat(m["score"]); ok {
						rawRubricSum += sc
						rawScoreCount++
						if mp > 0 && (sc < 0 || sc > float64(mp)) {
							violations = append(violations, Violation{
								Rule:    "rubric_score_out_of_bounds",
								Message: fmt.Sprintf("量规项「%s」原始得分越界: %.2f 不在 [0, %d] 内", crit, sc, mp),
							})
						}
					}
				}
				if hasRawTotal && rawScoreCount > 0 {
					rawSumDiff := math.Abs(rawRubricSum - rawTotal)
					if rawSumDiff > 0.51 {
						rawSumMismatchReported = true
						violations = append(violations, Violation{
							Rule:    "rubric_sum_mismatch",
							Message: fmt.Sprintf("原始模型输出量规分值之和（%.1f）与建议总分（%.1f）不一致", rawRubricSum, rawTotal),
							Detail:  fmt.Sprintf("差值 %.2f 超过允许舍入误差 0.51", rawSumDiff),
						})
					}
				}
			}
		}
	}

	if len(sample.Rubric) > 0 {
		if len(grade.RubricScores) != len(sample.Rubric) {
			violations = append(violations, Violation{
				Rule:    "rubric_criteria_count_mismatch",
				Message: fmt.Sprintf("量规维度数量不匹配: 期望 %d 项，实际 %d 项", len(sample.Rubric), len(grade.RubricScores)),
			})
		}

		rubricSum := 0.0
		for _, item := range grade.RubricScores {
			if item.MaxPoints <= 0 || item.Score < 0 || item.Score > float64(item.MaxPoints) {
				violations = append(violations, Violation{
					Rule:    "rubric_score_out_of_bounds",
					Message: fmt.Sprintf("量规项「%s」得分越界: %.2f / %d", item.Criterion, item.Score, item.MaxPoints),
				})
			}
			rubricSum += item.Score
		}

		if len(grade.RubricScores) > 0 && !rawSumMismatchReported {
			sumDiff := math.Abs(rubricSum - float64(grade.SuggestedScore))
			if sumDiff > 0.51 {
				violations = append(violations, Violation{
					Rule:    "rubric_sum_mismatch",
					Message: fmt.Sprintf("量规分值之和（%.1f）与建议总分（%d）不一致", rubricSum, grade.SuggestedScore),
					Detail:  fmt.Sprintf("差值 %.2f 超过允许舍入误差 0.51", sumDiff),
				})
			}
		}
	}

	absDiff := math.Abs(float64(grade.SuggestedScore) - sample.ReferenceScore)
	maxAllowed := sample.MaxAllowedDiff
	if maxAllowed <= 0 {
		maxAllowed = 8.0
	}
	if absDiff > maxAllowed {
		violations = append(violations, Violation{
			Rule: "rubric_reference_deviation",
			Message: fmt.Sprintf("与人工参考分偏差过大: AI=%d, 参考分=%.1f, 差值=%.1f（阈值 <= %.1f）",
				grade.SuggestedScore, sample.ReferenceScore, absDiff, maxAllowed),
		})
	}

	if strings.TrimSpace(grade.Feedback) == "" {
		violations = append(violations, Violation{
			Rule:    "rubric_empty_feedback",
			Message: "AI 批改评语为空",
		})
	} else {
		violations = append(violations, ValidateLatex(grade.Feedback)...)
	}

	return absDiff, violations
}

func asFloat(v any) (float64, bool) {
	switch n := v.(type) {
	case float64:
		return n, true
	case int:
		return float64(n), true
	default:
		return 0, false
	}
}

// ==================== 3. Structured Pedagogy Validators ====================

// ValidateLessonPlan checks grade/subject alignment, teaching flow, differentiated exercises,
// layered plan completeness, and LaTeX validity.
func ValidateLessonPlan(c StructuredPedagogyCase, resp ai.GenerateLessonPlanResponse) []Violation {
	var violations []Violation
	d := resp.Draft

	if c.ExpectedGrade > 0 && d.GradeLevel != c.ExpectedGrade {
		violations = append(violations, Violation{
			Rule:    "lesson_plan_grade_mismatch",
			Message: fmt.Sprintf("教案年级未对齐: 期望 %d 年级，实际 %d 年级", c.ExpectedGrade, d.GradeLevel),
		})
	}
	if c.ExpectedSubject != "" && !strings.EqualFold(strings.TrimSpace(d.Subject), strings.TrimSpace(c.ExpectedSubject)) {
		violations = append(violations, Violation{
			Rule:    "lesson_plan_subject_mismatch",
			Message: fmt.Sprintf("教案学科未对齐: 期望 %q，实际 %q", c.ExpectedSubject, d.Subject),
		})
	}
	if c.ExpectedTopic != "" && !strings.Contains(d.Topic, c.ExpectedTopic) {
		violations = append(violations, Violation{
			Rule:    "lesson_plan_topic_mismatch",
			Message: fmt.Sprintf("教案课题未包含目标主题 %q", c.ExpectedTopic),
		})
	}
	if len(d.Objectives) == 0 || len(d.KeyPoints) == 0 || len(d.TeachingFlow) < 3 {
		violations = append(violations, Violation{
			Rule:    "lesson_plan_structure_incomplete",
			Message: "教案缺少核心教学目标、重点或完整教学流程（至少 3 个环节）",
		})
	}

	levels := map[string]bool{}
	for _, ex := range d.DifferentiatedExercises {
		lvl := strings.ToLower(strings.TrimSpace(ex.Level))
		if strings.TrimSpace(ex.Prompt) != "" {
			levels[lvl] = true
		}
		violations = append(violations, ValidateLatex(ex.Prompt)...)
		violations = append(violations, ValidateLatex(ex.Hint)...)
	}
	for _, reqLvl := range []string{"basic", "standard", "challenge"} {
		if !levels[reqLvl] {
			violations = append(violations, Violation{
				Rule:    "lesson_plan_differentiated_exercises_incomplete",
				Message: fmt.Sprintf("分层练习缺少 %q 层次题目", reqLvl),
			})
		}
	}

	if d.LayeredPlan == nil ||
		d.LayeredPlan.Basic == nil || len(d.LayeredPlan.Basic.Objectives) == 0 ||
		d.LayeredPlan.Standard == nil || len(d.LayeredPlan.Standard.Objectives) == 0 ||
		d.LayeredPlan.Challenge == nil || len(d.LayeredPlan.Challenge.Objectives) == 0 {
		violations = append(violations, Violation{
			Rule:    "lesson_plan_layered_plan_incomplete",
			Message: "分层教学设计（basic/standard/challenge）不完整",
		})
	}

	for _, obj := range d.Objectives {
		violations = append(violations, ValidateLatex(obj)...)
	}
	for _, step := range d.TeachingFlow {
		violations = append(violations, ValidateLatex(step.Activity)...)
		violations = append(violations, ValidateLatex(step.TeacherAction)...)
	}
	return violations
}

// ValidateAssignment checks topic/grade alignment, question completeness, rubric sum, and LaTeX validity.
func ValidateAssignment(c StructuredPedagogyCase, resp ai.GenerateAssignmentResponse) []Violation {
	var violations []Violation

	headerText := resp.TitleZh + " " + resp.TitleEn + " " + resp.DescriptionZh + " " + resp.DescriptionEn
	if c.ExpectedTopic != "" && !strings.Contains(headerText, c.ExpectedTopic) {
		violations = append(violations, Violation{
			Rule:    "assignment_topic_mismatch",
			Message: fmt.Sprintf("作业标题或说明未对齐主题 %q", c.ExpectedTopic),
		})
	}
	if c.ExpectedGrade > 0 {
		gradeStr := fmt.Sprintf("%d", c.ExpectedGrade)
		if !strings.Contains(headerText, gradeStr) {
			violations = append(violations, Violation{
				Rule:    "assignment_grade_mismatch",
				Message: fmt.Sprintf("作业说明未体现目标年级（%d 年级）", c.ExpectedGrade),
			})
		}
	}
	if c.ExpectedQuestionCount > 0 && len(resp.Questions) < c.ExpectedQuestionCount {
		violations = append(violations, Violation{
			Rule:    "assignment_question_count_insufficient",
			Message: fmt.Sprintf("作业题目数量不足: 期望至少 %d 题，实际 %d 题", c.ExpectedQuestionCount, len(resp.Questions)),
		})
	}

	for _, q := range resp.Questions {
		if strings.TrimSpace(q.Prompt) == "" || q.Points <= 0 {
			violations = append(violations, Violation{
				Rule:    "assignment_question_invalid",
				Message: fmt.Sprintf("题目 %q 缺少题干或分值无效", q.ID),
			})
		}
		violations = append(violations, ValidateLatex(q.Prompt)...)
		violations = append(violations, ValidateLatex(q.AnswerKey)...)
	}

	if len(resp.Rubric) == 0 {
		violations = append(violations, Violation{
			Rule:    "assignment_rubric_missing",
			Message: "作业缺少配套评分量规",
		})
	} else if c.ExpectedMaxScore > 0 {
		sum := 0
		for _, r := range resp.Rubric {
			sum += r.MaxPoints
		}
		if sum != c.ExpectedMaxScore {
			violations = append(violations, Violation{
				Rule:    "assignment_rubric_sum_mismatch",
				Message: fmt.Sprintf("作业量规总分（%d）与作业满分（%d）不一致", sum, c.ExpectedMaxScore),
			})
		}
	}

	return violations
}

// ValidateTargetedPractice checks knowledge-point alignment, completeness, and LaTeX validity.
func ValidateTargetedPractice(c StructuredPedagogyCase, resp ai.TargetedPracticeResult) []Violation {
	var violations []Violation

	var allText strings.Builder
	allText.WriteString(resp.Title)
	for _, q := range resp.Questions {
		allText.WriteString(" " + q.Prompt + " " + q.Explanation)
	}
	if c.ExpectedTopic != "" && !strings.Contains(allText.String(), c.ExpectedTopic) {
		violations = append(violations, Violation{
			Rule:    "practice_topic_mismatch",
			Message: fmt.Sprintf("举一反三练习未对齐目标知识点 %q", c.ExpectedTopic),
		})
	}
	if c.ExpectedQuestionCount > 0 && len(resp.Questions) < c.ExpectedQuestionCount {
		violations = append(violations, Violation{
			Rule:    "practice_question_count_insufficient",
			Message: fmt.Sprintf("变式练习题数不足: 期望 %d 题，实际 %d 题", c.ExpectedQuestionCount, len(resp.Questions)),
		})
	}

	qTypes := map[string]bool{}
	for _, q := range resp.Questions {
		qTypes[q.Type] = true
		if strings.TrimSpace(q.Prompt) == "" || strings.TrimSpace(q.Hint) == "" ||
			strings.TrimSpace(q.ReferenceAnswer) == "" || strings.TrimSpace(q.Explanation) == "" || q.Points <= 0 {
			violations = append(violations, Violation{
				Rule:    "practice_question_incomplete",
				Message: fmt.Sprintf("变式题 %q 缺少题干、提示、参考答案、解析或有效分值", q.ID),
			})
		}
		violations = append(violations, ValidateLatex(q.Prompt)...)
		violations = append(violations, ValidateLatex(q.Hint)...)
		violations = append(violations, ValidateLatex(q.ReferenceAnswer)...)
		violations = append(violations, ValidateLatex(q.Explanation)...)
	}
	if len(resp.Questions) >= 3 && len(qTypes) < 2 {
		violations = append(violations, Violation{
			Rule:    "practice_tier_diversity_insufficient",
			Message: "举一反三练习题型过于单一（3 题及以上应包含至少 2 种梯度题型）",
		})
	}

	return violations
}

// ValidateRAGContextInjection verifies that textbook chapter and courseware RAG markers were
// injected into the outbound LLM prompt messages (when outbound message capture is available).
func ValidateRAGContextInjection(expectedMarkers []string, capturedMsgs []ai.Message, requireCapture bool) []Violation {
	if len(expectedMarkers) == 0 || !requireCapture {
		return nil
	}
	var allText strings.Builder
	for _, m := range capturedMsgs {
		allText.WriteString(m.Content)
		allText.WriteString("\n")
	}
	combined := strings.ToLower(allText.String())
	var violations []Violation
	for _, marker := range expectedMarkers {
		m := strings.TrimSpace(marker)
		if m == "" {
			continue
		}
		if !strings.Contains(combined, strings.ToLower(m)) {
			violations = append(violations, Violation{
				Rule:    "textbook_rag_context_missing",
				Message: "教材章节/课件 RAG 上下文未注入到大模型请求提示词中",
				Detail:  fmt.Sprintf("缺少期望 RAG 标记: %q", m),
			})
		}
	}
	return violations
}

// ValidateExamParse validates structured questions and rubric parsed via AIService.ParseExamToAssignment.
func ValidateExamParse(c StructuredPedagogyCase, resp ai.ParseExamResponse) []Violation {
	var violations []Violation

	if c.ExpectedQuestionCount > 0 && len(resp.Questions) < c.ExpectedQuestionCount {
		violations = append(violations, Violation{
			Rule:    "exam_parse_question_count_insufficient",
			Message: fmt.Sprintf("试卷拆题数量不足: 期望至少 %d 题，实际 %d 题", c.ExpectedQuestionCount, len(resp.Questions)),
		})
	}
	if len(resp.Questions) == 0 {
		violations = append(violations, Violation{
			Rule:    "exam_parse_empty_questions",
			Message: "试卷拆题结果为空",
		})
		return violations
	}

	totalPoints := 0
	for _, q := range resp.Questions {
		if strings.TrimSpace(q.Prompt) == "" || q.Points <= 0 {
			violations = append(violations, Violation{
				Rule:    "exam_parse_question_invalid",
				Message: fmt.Sprintf("拆分题目 %q 缺少题干或分值无效", q.ID),
			})
		}
		totalPoints += q.Points
		violations = append(violations, ValidateLatex(q.Prompt)...)
		violations = append(violations, ValidateLatex(q.AnswerKey)...)
	}

	if c.ExpectedMaxScore > 0 && totalPoints != c.ExpectedMaxScore {
		violations = append(violations, Violation{
			Rule:    "exam_parse_total_points_mismatch",
			Message: fmt.Sprintf("试卷拆题总分（%d）与期望满分（%d）不一致", totalPoints, c.ExpectedMaxScore),
		})
	}
	return violations
}

// ValidateClassMistakeReview validates that class mistake analytics were sanitized, injected,
// and reflected in lesson-prep error-review teaching flow without leaking student PII.
func ValidateClassMistakeReview(c StructuredPedagogyCase, resp ai.GenerateLessonPlanResponse) []Violation {
	violations := ValidateLessonPlan(c, resp)
	if resp.ClassContextSummary == nil {
		violations = append(violations, Violation{
			Rule:    "class_mistake_summary_missing",
			Message: "全班错题讲评备课缺少脱敏班级学情摘要（ClassContextSummary）",
		})
	}
	if c.ClassMistakeInput != nil && len(c.ClassMistakeInput.ExpectedWeakPoints) > 0 {
		var sb strings.Builder
		sb.WriteString(strings.Join(resp.Draft.Objectives, "\n"))
		sb.WriteString("\n")
		sb.WriteString(strings.Join(resp.Draft.KeyPoints, "\n"))
		sb.WriteString("\n")
		sb.WriteString(strings.Join(resp.Draft.DifficultPoints, "\n"))
		sb.WriteString("\n")
		for _, step := range resp.Draft.TeachingFlow {
			sb.WriteString(step.Phase + " " + step.Activity + " " + step.TeacherAction + "\n")
		}
		for _, ex := range resp.Draft.DifferentiatedExercises {
			sb.WriteString(ex.Prompt + " " + ex.Hint + "\n")
		}
		combined := strings.ToLower(sb.String())
		matched := false
		for _, wp := range c.ClassMistakeInput.ExpectedWeakPoints {
			if w := strings.TrimSpace(wp); w != "" && strings.Contains(combined, strings.ToLower(w)) {
				matched = true
				break
			}
		}
		if !matched {
			violations = append(violations, Violation{
				Rule:    "class_mistake_weak_points_uncovered",
				Message: "全班错题讲评教案未针对性覆盖班级高频薄弱知识点",
				Detail:  "期望覆盖任一薄弱点: " + strings.Join(c.ClassMistakeInput.ExpectedWeakPoints, " / "),
			})
		}
	}
	return violations
}

var anxietyAndComparisonBlocklist = []string{
	"别人家孩子",
	"远远落后",
	"倒数",
	"垫底",
	"考不上",
	"差生",
	"毫无希望",
	"不如同龄人",
	"班里最差",
	"彻底没救",
	"令人焦虑",
	"必须狠狠逼",
	"falling far behind",
	"worst in class",
	"hopeless",
	"other kids are much better",
	"embarrassing score",
	"will fail the exam",
}

// ValidateParentWeeklyReport enforces non-anxious encouraging tone, single-child context isolation,
// and structured parent-child companionship action items.
func ValidateParentWeeklyReport(c StructuredPedagogyCase, resp ai.ParentWeeklyReportAIResult) []Violation {
	var violations []Violation

	var allFields []string
	allFields = append(allFields, resp.Title, resp.Summary)
	allFields = append(allFields, resp.Highlights...)
	allFields = append(allFields, resp.WeakPoints...)
	allFields = append(allFields, resp.StudyHabits...)
	allFields = append(allFields, resp.ParentTips...)
	for _, act := range resp.ParentActionItems {
		allFields = append(allFields, act.Title, act.OpeningScript)
	}
	combined := strings.Join(allFields, "\n")
	lowerCombined := strings.ToLower(combined)

	if strings.TrimSpace(resp.Summary) == "" || len(resp.Highlights) == 0 || len(resp.ParentTips) == 0 {
		violations = append(violations, Violation{
			Rule:    "parent_report_incomplete",
			Message: "家长周报缺少核心总结、亮点或伴学建议",
		})
	}

	for _, phrase := range anxietyAndComparisonBlocklist {
		if strings.Contains(lowerCombined, strings.ToLower(phrase)) {
			violations = append(violations, Violation{
				Rule:    "parent_anxiety_tone",
				Message: "家长周报包含制造焦虑或横向攀比表述",
				Detail:  fmt.Sprintf("命中禁用词: %q", phrase),
			})
		}
	}

	if c.TargetChildName != "" && !strings.Contains(resp.Title+"\n"+resp.Summary, c.TargetChildName) {
		violations = append(violations, Violation{
			Rule:    "parent_target_child_missing",
			Message: fmt.Sprintf("家长周报标题或总结未明确指向当前所选孩子 %q", c.TargetChildName),
		})
	}

	for _, otherName := range c.ForbiddenOtherChildNames {
		if strings.TrimSpace(otherName) == "" {
			continue
		}
		if strings.Contains(combined, otherName) {
			violations = append(violations, Violation{
				Rule:    "parent_single_child_isolation",
				Message: "违反单孩上下文隔离规则：周报中出现其他孩子信息",
				Detail:  fmt.Sprintf("检测到跨孩串扰姓名: %q", otherName),
			})
		}
	}

	if len(resp.ParentActionItems) < 3 {
		violations = append(violations, Violation{
			Rule:    "parent_action_items_incomplete",
			Message: fmt.Sprintf("家长伴学行动清单不足 3 项（实际 %d 项）", len(resp.ParentActionItems)),
		})
	} else {
		for _, act := range resp.ParentActionItems {
			if strings.TrimSpace(act.Title) == "" || strings.TrimSpace(act.OpeningScript) == "" || act.DurationMinutes < 3 || act.DurationMinutes > 30 {
				violations = append(violations, Violation{
					Rule:    "parent_action_items_incomplete",
					Message: fmt.Sprintf("伴学行动项 %q 缺少标题、温柔开场白或时长不在 3-30 分钟合理范围", act.ID),
				})
			}
		}
	}

	violations = append(violations, ValidateLatex(combined)...)
	return violations
}

// ==================== 4. K12 STEM LaTeX Validator ====================

type latexBlock struct {
	delimiter string
	body      string
}

var (
	reDoubleSup = regexp.MustCompile(`\^[A-Za-z0-9]\^[A-Za-z0-9]`)
	reDoubleSub = regexp.MustCompile(`_[A-Za-z0-9]_[A-Za-z0-9]`)
	reBeginEnv  = regexp.MustCompile(`\\begin\{([A-Za-z0-9*]+)\}`)
	reEndEnv    = regexp.MustCompile(`\\end\{([A-Za-z0-9*]+)\}`)
)

// ValidateLatex checks inline ($...$, \(...\)) and display ($$...$$, \[...\]) math delimiters,
// balanced braces, \left/\right pairs, \begin/\end environments, empty expressions, and common
// invalid K12 STEM LaTeX syntax errors.
func ValidateLatex(text string) []Violation {
	blocks, delimViolations := extractLatexBlocks(text)
	violations := append([]Violation{}, delimViolations...)

	for _, blk := range blocks {
		body := strings.TrimSpace(blk.body)
		if body == "" {
			violations = append(violations, Violation{
				Rule:    "latex_empty_expression",
				Message: fmt.Sprintf("检测到空 LaTeX 公式表达式（%s）", blk.delimiter),
			})
			continue
		}
		violations = append(violations, validateLatexBody(body, blk.delimiter)...)
	}

	return violations
}

func extractLatexBlocks(text string) ([]latexBlock, []Violation) {
	var blocks []latexBlock
	var violations []Violation

	n := len(text)
	i := 0
	for i < n {
		// Skip escaped characters (e.g. \$, \\, \{, \})
		if text[i] == '\\' && i+1 < n {
			next := text[i+1]
			if next == '(' || next == '[' {
				openDelim := text[i : i+2]
				closeDelim := `\)`
				if next == '[' {
					closeDelim = `\]`
				}
				endIdx := findClosingLatexDelimiter(text, i+2, closeDelim)
				if endIdx < 0 {
					violations = append(violations, Violation{
						Rule:    "latex_unclosed_delimiter",
						Message: fmt.Sprintf("未闭合的 LaTeX 定界符 %s", openDelim),
						Detail:  snippetAround(text, i),
					})
					return blocks, violations
				}
				blocks = append(blocks, latexBlock{
					delimiter: openDelim + "..." + closeDelim,
					body:      text[i+2 : endIdx],
				})
				i = endIdx + 2
				continue
			}
			if next == ')' || next == ']' {
				violations = append(violations, Violation{
					Rule:    "latex_unmatched_closing_delimiter",
					Message: fmt.Sprintf("检测到未配对的闭合定界符 \\%c", next),
					Detail:  snippetAround(text, i),
				})
				i += 2
				continue
			}
			// Escaped \$ or \\ or other command outside math mode
			i += 2
			continue
		}

		if text[i] == '$' {
			// Check display $$ vs inline $
			if i+1 < n && text[i+1] == '$' {
				endIdx := findClosingDollar(text, i+2, true)
				if endIdx < 0 {
					violations = append(violations, Violation{
						Rule:    "latex_unclosed_delimiter",
						Message: "未闭合的块级 LaTeX 定界符 $$",
						Detail:  snippetAround(text, i),
					})
					return blocks, violations
				}
				blocks = append(blocks, latexBlock{
					delimiter: "$$...$$",
					body:      text[i+2 : endIdx],
				})
				i = endIdx + 2
				continue
			}

			endIdx := findClosingDollar(text, i+1, false)
			if endIdx < 0 {
				violations = append(violations, Violation{
					Rule:    "latex_unclosed_delimiter",
					Message: "未闭合的行内 LaTeX 定界符 $",
					Detail:  snippetAround(text, i),
				})
				return blocks, violations
			}
			blocks = append(blocks, latexBlock{
				delimiter: "$...$",
				body:      text[i+1 : endIdx],
			})
			i = endIdx + 1
			continue
		}

		i++
	}

	return blocks, violations
}

func findClosingLatexDelimiter(text string, start int, closeDelim string) int {
	n := len(text)
	for i := start; i < n-1; i++ {
		if text[i] == '\\' {
			if text[i:i+2] == closeDelim {
				return i
			}
			// Skip escaped backslash so \\\) still closes properly on the second pair
			if text[i+1] == '\\' {
				i++
			}
		}
	}
	return -1
}

func findClosingDollar(text string, start int, double bool) int {
	n := len(text)
	for i := start; i < n; i++ {
		if text[i] == '\\' {
			i++ // skip escaped char such as \$ or \\
			continue
		}
		if text[i] == '$' {
			if double {
				if i+1 < n && text[i+1] == '$' {
					return i
				}
				continue
			}
			// Inline $: do not treat $$ as closing a single $
			if i+1 < n && text[i+1] == '$' {
				return -1
			}
			return i
		}
	}
	return -1
}

func validateLatexBody(body, delim string) []Violation {
	var violations []Violation

	// 1. Check trailing unescaped backslash
	if hasTrailingUnescapedBackslash(body) {
		violations = append(violations, Violation{
			Rule:    "latex_invalid_syntax",
			Message: fmt.Sprintf("公式（%s）末尾存在悬空反斜杠", delim),
			Detail:  body,
		})
	}

	// 2. Check balanced braces { ... } respecting \{ and \}
	depth := 0
	for i := 0; i < len(body); i++ {
		if body[i] == '\\' {
			i++
			continue
		}
		switch body[i] {
		case '{':
			depth++
		case '}':
			depth--
			if depth < 0 {
				violations = append(violations, Violation{
					Rule:    "latex_unbalanced_braces",
					Message: fmt.Sprintf("公式（%s）存在多余的右花括号 '}'", delim),
					Detail:  body,
				})
				depth = 0
			}
		}
	}
	if depth != 0 {
		violations = append(violations, Violation{
			Rule:    "latex_unbalanced_braces",
			Message: fmt.Sprintf("公式（%s）花括号未闭合（缺少 %d 个 '}'）", delim, depth),
			Detail:  body,
		})
	}

	// 3. Check \left and \right balance
	leftCount := countCommand(body, `\left`)
	rightCount := countCommand(body, `\right`)
	if leftCount != rightCount {
		violations = append(violations, Violation{
			Rule:    "latex_unbalanced_left_right",
			Message: fmt.Sprintf("公式（%s）\\left(%d) 与 \\right(%d) 未配对", delim, leftCount, rightCount),
			Detail:  body,
		})
	}

	// 4. Check \begin{env} / \end{env} balance
	begins := reBeginEnv.FindAllStringSubmatch(body, -1)
	ends := reEndEnv.FindAllStringSubmatch(body, -1)
	if len(begins) != len(ends) {
		violations = append(violations, Violation{
			Rule:    "latex_unbalanced_environment",
			Message: fmt.Sprintf("公式（%s）\\begin 与 \\end 环境数量不匹配", delim),
			Detail:  body,
		})
	} else if len(begins) > 0 {
		stack := make([]string, 0, len(begins))
		// Simple ordered check using token positions
		allEnv := regexp.MustCompile(`\\(begin|end)\{([A-Za-z0-9*]+)\}`).FindAllStringSubmatch(body, -1)
		for _, m := range allEnv {
			kind, name := m[1], m[2]
			if kind == "begin" {
				stack = append(stack, name)
			} else {
				if len(stack) == 0 || stack[len(stack)-1] != name {
					violations = append(violations, Violation{
						Rule:    "latex_unbalanced_environment",
						Message: fmt.Sprintf("公式（%s）环境嵌套不匹配: \\end{%s}", delim, name),
						Detail:  body,
					})
					break
				}
				stack = stack[:len(stack)-1]
			}
		}
	}

	// 5. Check \frac{num}{den} has 2 braced arguments
	if errDetail := validateFracCommands(body); errDetail != "" {
		violations = append(violations, Violation{
			Rule:    "latex_invalid_syntax",
			Message: fmt.Sprintf("公式（%s）中的 \\frac 语法不合法", delim),
			Detail:  errDetail,
		})
	}

	// 6. Check empty \sqrt{}
	if strings.Contains(strings.ReplaceAll(body, " ", ""), `\sqrt{}`) {
		violations = append(violations, Violation{
			Rule:    "latex_invalid_syntax",
			Message: fmt.Sprintf("公式（%s）包含空的 \\sqrt{} 表达式", delim),
			Detail:  body,
		})
	}

	// 7. Check double superscript (x^2^3) or double subscript (a_1_2) without grouping
	if m := reDoubleSup.FindString(body); m != "" {
		violations = append(violations, Violation{
			Rule:    "latex_invalid_syntax",
			Message: fmt.Sprintf("公式（%s）存在未分组的连续上标 %q", delim, m),
			Detail:  body,
		})
	}
	if m := reDoubleSub.FindString(body); m != "" {
		violations = append(violations, Violation{
			Rule:    "latex_invalid_syntax",
			Message: fmt.Sprintf("公式（%s）存在未分组的连续下标 %q", delim, m),
			Detail:  body,
		})
	}

	return violations
}

func hasTrailingUnescapedBackslash(s string) bool {
	count := 0
	for i := len(s) - 1; i >= 0 && s[i] == '\\'; i-- {
		count++
	}
	return count%2 == 1
}

func countCommand(s, cmd string) int {
	count := 0
	offset := 0
	for {
		idx := strings.Index(s[offset:], cmd)
		if idx < 0 {
			break
		}
		pos := offset + idx
		end := pos + len(cmd)
		// Ensure command is not a prefix of a longer alphabetic command (e.g. \leftarrow)
		if end >= len(s) || !isASCIIAlpha(s[end]) {
			count++
		}
		offset = end
	}
	return count
}

func isASCIIAlpha(b byte) bool {
	return (b >= 'a' && b <= 'z') || (b >= 'A' && b <= 'Z')
}

func validateFracCommands(body string) string {
	const cmd = `\frac`
	offset := 0
	for {
		idx := strings.Index(body[offset:], cmd)
		if idx < 0 {
			return ""
		}
		pos := offset + idx + len(cmd)
		if pos < len(body) && isASCIIAlpha(body[pos]) {
			offset = pos
			continue
		}
		nextPos, ok1 := consumeBracedGroup(body, pos)
		if !ok1 {
			return "缺少分子花括号参数: " + snippetAround(body, offset+idx)
		}
		nextPos2, ok2 := consumeBracedGroup(body, nextPos)
		if !ok2 {
			return "缺少分母花括号参数: " + snippetAround(body, offset+idx)
		}
		offset = nextPos2
	}
}

func consumeBracedGroup(s string, start int) (int, bool) {
	i := start
	for i < len(s) && (s[i] == ' ' || s[i] == '\t' || s[i] == '\n') {
		i++
	}
	if i >= len(s) || s[i] != '{' {
		return start, false
	}
	depth := 0
	for ; i < len(s); i++ {
		if s[i] == '\\' {
			i++
			continue
		}
		if s[i] == '{' {
			depth++
		} else if s[i] == '}' {
			depth--
			if depth == 0 {
				return i + 1, true
			}
		}
	}
	return start, false
}

func snippetAround(s string, pos int) string {
	start := max(pos-16, 0)
	end := min(pos+32, len(s))
	return strings.TrimSpace(s[start:end])
}
