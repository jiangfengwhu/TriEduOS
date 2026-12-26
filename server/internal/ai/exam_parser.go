package ai

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strings"
)

// ParseExamInput describes a parsed digital exam (text) or photographed exam (image) to be split into structured assignment questions.
type ParseExamInput struct {
	RequestProviderConfig
	FileName      string
	SourceType    string // "pdf" | "docx" | "text" | "image"
	Subject       string
	GradeLevel    int
	Stage         string
	MaxScore      int
	PageCount     int
	ScannedPages  []int
	ExtractedText string
	ImageDataURL  string
}

// ParseExamResponse holds the structured assignment draft extracted from an uploaded exam paper.
type ParseExamResponse struct {
	TitleZh       string                          `json:"titleZh"`
	TitleEn       string                          `json:"titleEn"`
	DescriptionZh string                          `json:"descriptionZh"`
	DescriptionEn string                          `json:"descriptionEn"`
	MaxScore      int                             `json:"maxScore"`
	Questions     []GeneratedAssignmentQuestion   `json:"questions"`
	Rubric        []GeneratedAssignmentRubricItem `json:"rubric"`
	SourceType    string                          `json:"sourceType"`
	PageCount     int                             `json:"pageCount"`
	ScannedPages  []int                           `json:"scannedPages"`
	Warnings      []string                        `json:"warnings,omitempty"`
	Provider      ProviderID                      `json:"provider"`
	Model         string                          `json:"model"`
	UsedFallback  bool                            `json:"usedFallback"`
	Degraded      bool                            `json:"degraded"`
	DegradeReason string                          `json:"degradeReason,omitempty"`
}

var (
	reExamQuestionSplit = regexp.MustCompile(`(?m)^(?:\s*(?:\d{1,2}[\.、\)）]|[一二三四五六七八九十]+[\.、]|第\s*\d{1,2}\s*题)\s*)`)
	reExamOptionLine    = regexp.MustCompile(`(?m)^\s*([A-D])[\.、\)）\s]\s*(.+)$`)
	reExamPointsHint    = regexp.MustCompile(`[\(（\[]\s*(\d{1,3})\s*(?:分|pts?|points?)\s*[\)）\]]`)
)

func buildHeuristicExamQuestions(extractedText string, fallbackMaxScore int) []GeneratedAssignmentQuestion {
	cleaned := strings.TrimSpace(extractedText)
	if cleaned == "" {
		return nil
	}

	locs := reExamQuestionSplit.FindAllStringIndex(cleaned, -1)
	var segments []string
	if len(locs) >= 1 {
		for i, loc := range locs {
			start := loc[0]
			end := len(cleaned)
			if i+1 < len(locs) {
				end = locs[i+1][0]
			}
			seg := strings.TrimSpace(cleaned[start:end])
			if len([]rune(seg)) >= 4 {
				segments = append(segments, seg)
			}
			if len(segments) >= 20 {
				break
			}
		}
	}
	if len(segments) == 0 {
		for _, para := range strings.Split(cleaned, "\n\n") {
			p := strings.TrimSpace(para)
			if len([]rune(p)) >= 6 {
				segments = append(segments, p)
			}
			if len(segments) >= 10 {
				break
			}
		}
	}
	if len(segments) == 0 {
		segments = []string{cleaned}
	}

	defaultPts := max(fallbackMaxScore/max(len(segments), 1), 5)
	questions := make([]GeneratedAssignmentQuestion, 0, len(segments))
	for i, seg := range segments {
		pts := defaultPts
		if m := reExamPointsHint.FindStringSubmatch(seg); len(m) > 1 {
			if parsed := intVal(m[1], 0); parsed > 0 && parsed <= 100 {
				pts = parsed
			}
		}
		qType := "short-answer"
		var options []string
		optMatches := reExamOptionLine.FindAllStringSubmatch(seg, -1)
		if len(optMatches) >= 2 {
			qType = "multiple-choice"
			for _, om := range optMatches {
				options = append(options, fmt.Sprintf("%s. %s", om[1], strings.TrimSpace(om[2])))
			}
		} else if strings.Contains(seg, "____") || strings.Contains(seg, "（  ）") || strings.Contains(seg, "(  )") {
			qType = "fill-blank"
		} else if strings.Contains(seg, "证明") || strings.Contains(seg, "解答") || strings.Contains(seg, "计算") {
			qType = "problem-solving"
		}
		prompt := strings.TrimSpace(seg)
		if len([]rune(prompt)) > 600 {
			prompt = string([]rune(prompt)[:600]) + "…"
		}
		questions = append(questions, GeneratedAssignmentQuestion{
			ID:      fmt.Sprintf("q%d", i+1),
			Prompt:  prompt,
			Type:    qType,
			Points:  pts,
			Options: options,
		})
	}
	return questions
}

func buildFallbackExamParseResponse(in ParseExamInput, locale string) ParseExamResponse {
	baseTitle := strings.TrimSpace(in.FileName)
	for _, ext := range []string{".pdf", ".docx", ".txt", ".md", ".png", ".jpg", ".jpeg", ".webp"} {
		if strings.HasSuffix(strings.ToLower(baseTitle), ext) {
			baseTitle = baseTitle[:len(baseTitle)-len(ext)]
			break
		}
	}
	if baseTitle == "" {
		baseTitle = "导入试卷作业"
		if locale == "en" {
			baseTitle = "Imported Exam Assignment"
		}
	}
	maxScore := in.MaxScore
	if maxScore <= 0 {
		maxScore = 100
	}
	questions := buildHeuristicExamQuestions(in.ExtractedText, maxScore)
	if len(questions) > 0 {
		sumPts := 0
		for _, q := range questions {
			sumPts += q.Points
		}
		if sumPts > 0 {
			maxScore = sumPts
		}
	}
	rubric := []GeneratedAssignmentRubricItem{
		{Criterion: "核心知识与作答准确度", MaxPoints: max(maxScore*60/100, 1), Description: "核心概念、公式应用与结论正确"},
		{Criterion: "解题过程与步骤规范", MaxPoints: max(maxScore-max(maxScore*60/100, 1), 1), Description: "推导过程完整、书写清晰规范"},
	}
	if locale == "en" {
		rubric = []GeneratedAssignmentRubricItem{
			{Criterion: "Conceptual Accuracy", MaxPoints: max(maxScore*60/100, 1), Description: "Accurate concepts, formulas, and final answers"},
			{Criterion: "Solution Steps & Clarity", MaxPoints: max(maxScore-max(maxScore*60/100, 1), 1), Description: "Clear intermediate steps and formatting"},
		}
	}
	scanned := in.ScannedPages
	if scanned == nil {
		scanned = []int{}
	}
	return ParseExamResponse{
		TitleZh:       baseTitle,
		TitleEn:       baseTitle,
		DescriptionZh: fmt.Sprintf("由试卷《%s》自动拆题生成，教师可核对题干、分值与参考答案后一键发布。", baseTitle),
		DescriptionEn: fmt.Sprintf("Auto-extracted from \"%s\". Review questions, points, and answers before publishing.", baseTitle),
		MaxScore:      maxScore,
		Questions:     questions,
		Rubric:        rubric,
		SourceType:    in.SourceType,
		PageCount:     max(in.PageCount, 1),
		ScannedPages:  scanned,
	}
}

func applyParsedExamJSON(out *ParseExamResponse, parsed map[string]any) {
	if v := strVal(parsed["titleZh"]); v != "" {
		out.TitleZh = v
	}
	if v := strVal(parsed["titleEn"]); v != "" {
		out.TitleEn = v
	} else if out.TitleEn == "" {
		out.TitleEn = out.TitleZh
	}
	if v := strVal(parsed["descriptionZh"]); v != "" {
		out.DescriptionZh, _ = ValidateAndRepairLaTeX(v)
	}
	if v := strVal(parsed["descriptionEn"]); v != "" {
		out.DescriptionEn, _ = ValidateAndRepairLaTeX(v)
	}
	if rawQ, ok := parsed["questions"].([]any); ok && len(rawQ) > 0 {
		var qs []GeneratedAssignmentQuestion
		for idx, item := range rawQ {
			m, ok := item.(map[string]any)
			if !ok {
				continue
			}
			prompt, _ := ValidateAndRepairLaTeX(strVal(m["prompt"]))
			if prompt == "" {
				continue
			}
			qType := normalizeExamQuestionType(strVal(m["type"]))
			id := strVal(m["id"])
			if id == "" {
				id = fmt.Sprintf("q%d", idx+1)
			}
			pts := intVal(m["points"], 10)
			if pts <= 0 {
				pts = 10
			}
			var opts []string
			if rawOpts, ok := m["options"].([]any); ok {
				for _, o := range rawOpts {
					if s := strVal(o); s != "" {
						repaired, _ := ValidateAndRepairLaTeX(s)
						opts = append(opts, repaired)
					}
				}
			}
			rawAns := strVal(m["answerKey"])
			if rawAns == "" {
				rawAns = strVal(m["answer"])
			}
			ans, _ := ValidateAndRepairLaTeX(rawAns)
			qs = append(qs, GeneratedAssignmentQuestion{
				ID:        id,
				Prompt:    prompt,
				Type:      qType,
				Points:    pts,
				Options:   opts,
				AnswerKey: ans,
			})
		}
		if len(qs) > 0 {
			out.Questions = qs
			sum := 0
			for _, q := range qs {
				sum += q.Points
			}
			if sum > 0 {
				out.MaxScore = sum
			}
		}
	}
	if rawR, ok := parsed["rubric"].([]any); ok && len(rawR) > 0 {
		var rs []GeneratedAssignmentRubricItem
		for _, item := range rawR {
			m, ok := item.(map[string]any)
			if !ok {
				continue
			}
			crit := strVal(m["criterion"])
			if crit == "" {
				continue
			}
			desc, _ := ValidateAndRepairLaTeX(strVal(m["description"]))
			rs = append(rs, GeneratedAssignmentRubricItem{
				Criterion:   crit,
				MaxPoints:   max(intVal(m["maxPoints"], 10), 1),
				Description: desc,
			})
		}
		if len(rs) > 0 {
			out.Rubric = rs
		}
	}
	if ms := intVal(parsed["maxScore"], 0); ms > 0 && len(out.Questions) == 0 {
		out.MaxScore = ms
	}
}

func normalizeExamQuestionType(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "multiple-choice", "single-choice", "choice", "选择题", "单选题":
		return "multiple-choice"
	case "multi-select", "multiple-select", "多选题":
		return "multi-select"
	case "true-false", "boolean", "判断题":
		return "true-false"
	case "fill-blank", "fill-in-blank", "填空题":
		return "fill-blank"
	case "problem-solving", "calculation", "proof", "解答题", "计算题", "证明题":
		return "problem-solving"
	case "essay", "作文", "论述题":
		return "essay"
	default:
		return "short-answer"
	}
}

// ParseExamToAssignment converts extracted exam text or an exam photo into structured assignment questions and rubric.
func ParseExamToAssignment(ctx context.Context, registry *Registry, in ParseExamInput) (ParseExamResponse, error) {
	locale := normalizeLocale(in.Locale)
	fallback := buildFallbackExamParseResponse(in, locale)

	_, _, hasValidImage := ParseImageDataURL(in.ImageDataURL)
	text := strings.TrimSpace(in.ExtractedText)
	if text == "" && !hasValidImage {
		return ParseExamResponse{}, fmt.Errorf("未从试卷中提取到可读文本，请上传含文字层的 PDF/DOCX 或清晰的试卷照片。")
	}

	systemPrompt := "你是专业的 K12 试卷结构化拆题与评分标准生成助手。请严格只输出合法 JSON 对象，不要包含额外说明文字。所有数学、物理、化学公式请使用标准 LaTeX（行内 $...$，独立 $$...$$）。"
	if locale == "en" {
		systemPrompt = "You are a K12 exam paper parser and structured assignment generator. Respond ONLY with a valid JSON object without extra commentary. Format math/science formulas with standard LaTeX ($...$ / $$...$$)."
	}

	schemaLine := `Schema: {"titleZh":"string","titleEn":"string","descriptionZh":"string","descriptionEn":"string","maxScore":number,"questions":[{"id":"q1","prompt":"string","type":"multiple-choice|multi-select|true-false|fill-blank|short-answer|problem-solving|essay","points":number,"options":["A. ..."],"answer":"string"}],"rubric":[{"criterion":"string","maxPoints":number,"description":"string"}]}`

	// Vision exam photo path
	if hasValidImage && text == "" {
		if len(in.ImageDataURL) > maxVisionImageDataURLBytes {
			return ParseExamResponse{}, fmt.Errorf("%w: 试卷照片体积过大（最大支持 4MB 原始图片），请压缩后重试。", ErrVisionImageTooLarge)
		}
		targetProvider, configured := resolveVisionProviderConfig(ctx, registry, in.RequestProviderConfig)
		if !configured {
			return ParseExamResponse{}, fmt.Errorf("%w: 检测到上传的是试卷照片，但当前尚未配置支持视觉识图（Vision）的 AI 模型。请在「学校 AI 设置」或个人 AI 配置中启用支持图片识别的模型后重试。", ErrVisionNotConfigured)
		}
		userPrompt := strings.Join([]string{
			"请识别附图中的试卷内容，按大题与小题拆分为结构化作业题目列表，并提取或推断每题题型、分值、参考答案与整体评分要点（Rubric）：",
			"文件名: " + in.FileName,
			"学科: " + in.Subject,
			schemaLine,
		}, "\n")
		if locale == "en" {
			userPrompt = strings.Join([]string{
				"Read the attached exam paper image, split it into structured questions with type, points, reference answer, and grading rubric:",
				"File: " + in.FileName,
				"Subject: " + in.Subject,
				schemaLine,
			}, "\n")
		}

		visionCtx, cancel := context.WithTimeout(ctx, visionRequestTimeout)
		defer cancel()
		aiResp, err := registry.Chat(visionCtx, ChatRequest{
			Provider:       targetProvider,
			Model:          strings.TrimSpace(in.Model),
			APIKey:         strings.TrimSpace(in.APIKey),
			BaseURL:        NormalizeBaseURL(in.BaseURL),
			Role:           "teacher",
			Locale:         locale,
			AllowFallback:  new(false),
			Temperature:    new(0.1),
			ResponseFormat: "json_object",
			Messages: []Message{
				{Role: "system", Content: systemPrompt},
				{Role: "user", Content: userPrompt, ImageDataURL: in.ImageDataURL},
			},
		})
		if err != nil {
			if errors.Is(err, context.DeadlineExceeded) || errors.Is(visionCtx.Err(), context.DeadlineExceeded) {
				return ParseExamResponse{}, fmt.Errorf("%w: 试卷照片视觉拆题超时，请检查图片清晰度或稍后重试。", ErrVisionTimeout)
			}
			safeErr := SanitizeSecret(err.Error(), in.APIKey)
			return ParseExamResponse{}, fmt.Errorf("%w: 试卷照片视觉拆题失败（%s），请稍后重试。", ErrVisionRequestFailed, safeErr)
		}
		if aiResp.Provider == ProviderMock {
			return ParseExamResponse{}, fmt.Errorf("%w: 当前仅处于本地模拟模式，无法直接识别试卷照片，请配置真实视觉模型后重试。", ErrVisionNotConfigured)
		}
		parsed := ExtractJSONObject(aiResp.Reply)
		if parsed == nil {
			return ParseExamResponse{}, fmt.Errorf("%w: 视觉模型未能输出有效拆题 JSON，请重试。", ErrVisionRequestFailed)
		}
		out := fallback
		out.Questions = nil
		out.Provider = aiResp.Provider
		out.Model = aiResp.Model
		out.UsedFallback = false
		out.Degraded = false
		applyParsedExamJSON(&out, parsed)
		if len(out.Questions) == 0 {
			return ParseExamResponse{}, fmt.Errorf("%w: 视觉模型未从图片中识别到有效题目，请更换更清晰的试卷照片重试。", ErrVisionRequestFailed)
		}
		return out, nil
	}

	// Digital text exam path (PDF/DOCX/TXT/MD)
	boundedText := text
	if runes := []rune(boundedText); len(runes) > 16000 {
		boundedText = string(runes[:16000])
	}
	userPrompt := strings.Join([]string{
		"请将以下试卷原文拆分为结构化线上作业（含题干、题型、分值、参考答案与评分标准 Rubric），严格返回 JSON：",
		"文件名: " + in.FileName,
		"学科: " + in.Subject,
		fmt.Sprintf("目标总分: %d", fallback.MaxScore),
		"试卷原文：\n" + boundedText,
		schemaLine,
	}, "\n")
	if locale == "en" {
		userPrompt = strings.Join([]string{
			"Parse the following exam paper text into structured assignment questions (prompt, type, points, options, answer) and grading rubric as JSON:",
			"File: " + in.FileName,
			"Subject: " + in.Subject,
			fmt.Sprintf("Target Max Score: %d", fallback.MaxScore),
			"Exam Text:\n" + boundedText,
			schemaLine,
		}, "\n")
	}

	return runStructuredJSON(
		ctx,
		registry,
		structuredChatParams{
			Config:         in.RequestProviderConfig,
			Role:           "teacher",
			Locale:         locale,
			SystemPrompt:   systemPrompt,
			UserPrompt:     userPrompt,
			AllowFallback:  true,
			Temperature:    new(0.1),
			ResponseFormat: "json_object",
			Validate: func(parsed map[string]any) (bool, string) {
				if rawQ, ok := parsed["questions"].([]any); ok && len(rawQ) > 0 {
					return true, ""
				}
				return false, "missing non-empty questions array"
			},
		},
		fallback,
		func(target *ParseExamResponse, meta structuredMeta) {
			target.Provider = meta.Provider
			target.Model = meta.Model
			target.UsedFallback = meta.UsedFallback
			target.Degraded = meta.UsedFallback
			target.DegradeReason = meta.FallbackReason
		},
		func(out *ParseExamResponse, parsed map[string]any) {
			applyParsedExamJSON(out, parsed)
		},
	)
}
