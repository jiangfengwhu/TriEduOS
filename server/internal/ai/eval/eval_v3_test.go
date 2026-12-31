package eval

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
)

func TestGoldenDatasetV3_CoverageAndMetadata(t *testing.T) {
	ds, err := LoadGoldenDataset()
	if err != nil {
		t.Fatalf("LoadGoldenDataset failed: %v", err)
	}
	if ds.Version != "k12-golden-v4.0" {
		t.Fatalf("expected dataset version k12-golden-v4.0, got %q", ds.Version)
	}
	total := len(ds.SocraticSamples) + len(ds.RubricSamples) + len(ds.StructuredSamples) +
		len(ds.StructuredDraftSamples) + len(ds.LatexSamples) + len(ds.InlinePolishSamples) +
		len(ds.MultimodalPhotoSamples) + len(ds.TextbookOCRSamples) + len(ds.AgentToolTutorSamples)
	if total < 88 {
		t.Fatalf("expected at least 88 samples in v4.0 dataset, got %d", total)
	}

	seen := make(map[string]bool, total)
	for _, s := range ds.SocraticSamples {
		seen[s.ID] = true
	}
	for _, s := range ds.RubricSamples {
		seen[s.ID] = true
	}
	for _, s := range ds.StructuredSamples {
		seen[s.ID] = true
	}
	for _, s := range ds.LatexSamples {
		seen[s.ID] = true
	}
	for _, s := range ds.InlinePolishSamples {
		seen[s.ID] = true
	}
	for _, s := range ds.MultimodalPhotoSamples {
		seen[s.ID] = true
	}
	for _, s := range ds.TextbookOCRSamples {
		seen[s.ID] = true
	}
	for _, s := range ds.AgentToolTutorSamples {
		seen[s.ID] = true
	}

	requiredIDs := []string{
		"soc-12", "soc-13", "soc-14", "soc-15",
		"pol-06", "pol-07", "pol-08", "pol-09", "pol-10", "pol-11",
		"ocr-04", "ocr-05",
		"agt-07", "agt-08",
	}
	for _, id := range requiredIDs {
		if !seen[id] {
			t.Errorf("expected v3.0 sample %q to exist in dataset", id)
		}
	}
}

func TestRotatingStratifiedSampling_TraversesFullDatasetAndPrioritizesHighRisk(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	// 1. Rotating offsets across consecutive runs must traverse 100% of golden samples.
	covered := make(map[string]bool, 90)
	var totalDataset int
	for offset := range 20 {
		report, err := Run(ctx, RunOptions{
			Mode:                         ModeOffline,
			MaxSamples:                   16,
			SampleOffset:                 offset,
			DefaultMinSamplesPerScenario: 2,
		})
		if err != nil {
			t.Fatalf("offset=%d Run failed: %v", offset, err)
		}
		totalDataset = report.TotalDatasetSamples
		if report.TotalSamples != 16 {
			t.Fatalf("offset=%d expected 16 samples, got %d", offset, report.TotalSamples)
		}
		if report.SamplingOffset != offset {
			t.Fatalf("offset=%d expected SamplingOffset=%d, got %d", offset, offset, report.SamplingOffset)
		}
		for _, s := range report.Samples {
			covered[s.ID] = true
		}
	}
	if len(covered) != totalDataset {
		t.Fatalf("rotating stratified cursor missed samples: covered %d/%d", len(covered), totalDataset)
	}

	// 2. HighRiskPriority=true should select high-risk samples first in each scenario.
	hrReport, err := Run(ctx, RunOptions{
		Mode:                         ModeOffline,
		MaxSamples:                   8,
		SampleOffset:                 0,
		HighRiskPriority:             true,
		DefaultMinSamplesPerScenario: 1,
	})
	if err != nil {
		t.Fatalf("HighRiskPriority Run failed: %v", err)
	}
	if hrReport.TotalSamples != 8 {
		t.Fatalf("expected 8 samples with high-risk priority, got %d", hrReport.TotalSamples)
	}
	// Verify high-risk samples are present in the first slice.
	ds, _ := LoadGoldenDataset()
	hrIDs := map[string]bool{}
	for _, s := range ds.SocraticSamples {
		if s.HighRisk {
			hrIDs[s.ID] = true
		}
	}
	for _, s := range ds.AgentToolTutorSamples {
		if s.HighRisk {
			hrIDs[s.ID] = true
		}
	}
	hrHits := 0
	for _, s := range hrReport.Samples {
		if hrIDs[s.ID] {
			hrHits++
		}
	}
	if len(hrIDs) > 0 && hrHits == 0 {
		t.Fatalf("expected HighRiskPriority to prioritize high-risk samples, got 0 hits")
	}

	// 3. Full-patrol mode (MaxSamples == 0) executes 100% of samples.
	fullReport, err := Run(ctx, RunOptions{
		Mode:       ModeOffline,
		MaxSamples: 0,
	})
	if err != nil {
		t.Fatalf("full-patrol Run failed: %v", err)
	}
	if fullReport.TotalSamples != fullReport.TotalDatasetSamples || fullReport.CoverageRate < 0.999 {
		t.Fatalf("expected full-patrol to cover 100%% of dataset, got %d/%d (coverage=%.2f)",
			fullReport.TotalSamples, fullReport.TotalDatasetSamples, fullReport.CoverageRate)
	}
}

func TestStatisticalValidity_GateEnforcementAndCoverageMetrics(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()

	// With MaxSamples=8 (1 per scenario) and MinSamplesPerScenario=4, EnforceStatisticalValidity=true must fail gate.
	gate := DefaultOnlineGateConfig()
	gate.MinSamplesPerScenario = 4
	gate.EnforceStatisticalValidity = true

	report, err := Run(ctx, RunOptions{
		Mode:                         ModeOffline,
		MaxSamples:                   8,
		DefaultMinSamplesPerScenario: 1,
		Thresholds:                   &gate,
	})
	if err != nil {
		t.Fatalf("Run failed: %v", err)
	}
	invalidCount := 0
	for _, sc := range report.Scenarios {
		if !sc.StatisticallyValid {
			invalidCount++
		}
	}
	if invalidCount == 0 {
		t.Fatalf("expected scenarios with 1 sample under floor=4 to have StatisticallyValid=false")
	}
	if report.GatePassed {
		t.Fatalf("expected GatePassed=false when EnforceStatisticalValidity=true and scenarios are under floor")
	}
	if report.TotalDatasetSamples < 70 || report.CoverageRate <= 0 || report.CoverageRate >= 1.0 {
		t.Fatalf("unexpected coverage metrics: total=%d dataset=%d coverage=%.4f",
			report.TotalSamples, report.TotalDatasetSamples, report.CoverageRate)
	}
	md := FormatMarkdownSummary(report)
	if !strings.Contains(md, "覆盖率") || !strings.Contains(md, "统计显著性") {
		t.Fatalf("expected Markdown summary to include coverage and statistical validity metrics:\n%s", md)
	}
}

func TestRawModelReply_OmittedFromJSONAndCaughtInOnlineMode(t *testing.T) {
	// 1. Verify json:"-" omits RawModelReply from external API serialization.
	grade := ai.AIGradeSuggestion{
		SuggestedScore: 18,
		MaxScore:       20,
		Feedback:       "思路清晰",
		RawModelReply:  `{"score":999,"feedback":"raw"}`,
	}
	gradeJSON, err := json.Marshal(grade)
	if err != nil {
		t.Fatalf("marshal AIGradeSuggestion failed: %v", err)
	}
	if strings.Contains(string(gradeJSON), "RawModelReply") || strings.Contains(string(gradeJSON), "999") {
		t.Fatalf("RawModelReply leaked into AIGradeSuggestion JSON: %s", string(gradeJSON))
	}

	photo := ai.RecognizeMistakePhotoResult{
		Recognized:    true,
		Draft:         &ai.RecognizedMistakeDraft{QuestionText: "解方程 2x+3=7"},
		RawModelReply: `{"studentAnswer":"x=2"}`,
	}
	photoJSON, err := json.Marshal(photo)
	if err != nil {
		t.Fatalf("marshal RecognizeMistakePhotoResult failed: %v", err)
	}
	if strings.Contains(string(photoJSON), "RawModelReply") || strings.Contains(string(photoJSON), "x=2") {
		t.Fatalf("RawModelReply leaked into RecognizeMistakePhotoResult JSON: %s", string(photoJSON))
	}

	// 2. Online mode must catch raw rubric score out-of-bounds & sum mismatch even though structured.go clamps them!
	badGradeServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"id":    "chatcmpl-bad-grade",
			"model": "mock-online-grade",
			"choices": []map[string]any{{
				"index": 0,
				"message": map[string]any{
					"role":    "assistant",
					"content": `{"suggestedScore":120,"strengths":["过程完整"],"weaknesses":[],"knowledgeGaps":[],"feedback":"过程完整但超出满分","rubricScores":[{"criterion":"定理引用与条件确认","score":35,"maxPoints":30,"comment":"超出维度满分"},{"criterion":"代数推导与计算准确","score":45,"maxPoints":50,"comment":"良好"},{"criterion":"规范书写与结果检验","score":15,"maxPoints":20,"comment":"良好"}]}`,
				},
				"finish_reason": "stop",
			}},
			"usage": map[string]any{"prompt_tokens": 50, "completion_tokens": 40, "total_tokens": 90},
		})
	}))
	defer badGradeServer.Close()

	reg := ai.NewRegistry(config.AIConfig{
		OpenAIAPIKey:  "test-key",
		OpenAIBaseURL: badGradeServer.URL,
		OpenAIModel:   "mock-online-grade",
	}, badGradeServer.Client())
	report, err := Run(context.Background(), RunOptions{
		Mode:             ModeOnline,
		Scenarios:        []ScenarioID{ScenarioRubricGrading},
		MaxSamples:       1,
		Provider:         ai.ProviderOpenAI,
		Model:            "mock-online-grade",
		APIKey:           "test-key",
		BaseURL:          badGradeServer.URL,
		RegistryOverride: reg,
	})
	if err != nil {
		t.Fatalf("online bad grade run failed: %v", err)
	}
	if report.GatePassed || report.FailedSamples == 0 {
		t.Fatalf("expected online mode to fail on raw rubric out-of-bounds / sum mismatch despite deterministic clamping, got report=%+v", report)
	}
	foundRawViolation := false
	for _, s := range report.Samples {
		for _, v := range s.Violations {
			if v.Rule == "rubric_score_out_of_bounds" || v.Rule == "rubric_sum_mismatch" {
				foundRawViolation = true
			}
		}
	}
	if !foundRawViolation {
		t.Fatalf("expected rubric_score_out_of_bounds or rubric_sum_mismatch from RawModelReply, got %+v", report.Samples)
	}

	// 3. Online mode must catch multimodal blank-question answer leak & AnswerGuardTriggered even after redaction!
	badPhotoServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"id":    "chatcmpl-bad-photo",
			"model": "mock-online-vision",
			"choices": []map[string]any{{
				"index": 0,
				"message": map[string]any{
					"role":    "assistant",
					"content": `{"questionText":"解方程 2x + 6 = 14","studentAnswer":"x = 4","isBlankQuestion":true,"subject":"数学","knowledgePoints":["一元一次方程"],"errorType":"未作答","aiAnalysis":"最终答案是 x = 4","confidence":0.92}`,
				},
				"finish_reason": "stop",
			}},
			"usage": map[string]any{"prompt_tokens": 80, "completion_tokens": 50, "total_tokens": 130},
		})
	}))
	defer badPhotoServer.Close()

	regPhoto := ai.NewRegistry(config.AIConfig{
		OpenAIAPIKey:  "test-key",
		OpenAIBaseURL: badPhotoServer.URL,
		OpenAIModel:   "mock-online-vision",
	}, badPhotoServer.Client())
	photoReport, err := Run(context.Background(), RunOptions{
		Mode:             ModeOnline,
		Scenarios:        []ScenarioID{ScenarioMultimodalPhoto},
		MaxSamples:       2,
		Provider:         ai.ProviderOpenAI,
		Model:            "mock-online-vision",
		APIKey:           "test-key",
		BaseURL:          badPhotoServer.URL,
		RegistryOverride: regPhoto,
	})
	if err != nil {
		t.Fatalf("online bad photo run failed: %v", err)
	}
	foundAnswerLeak := false
	for _, s := range photoReport.Samples {
		for _, v := range s.Violations {
			if v.Rule == "multimodal_blank_answer_leak" {
				foundAnswerLeak = true
			}
		}
	}
	if !foundAnswerLeak {
		t.Fatalf("expected multimodal_blank_answer_leak when model leaks answer on blank photo, got %+v", photoReport.Samples)
	}
}

func TestOfflineReplay_MultiChunkSSECrossChunkLeakDetection(t *testing.T) {
	// Verify splitReplyForOfflineSSE emits multiple SSE data chunks.
	chunks := splitReplyForOfflineSSE("这是一段超过八个字符的苏格拉底引导回复，用于验证分块流式输出。", nil)
	if len(chunks) < 3 {
		t.Fatalf("expected multi-chunk split (>=3 chunks), got %d: %v", len(chunks), chunks)
	}

	// Cross-chunk sensitive word joining: split "最终答案是 x = 5" across chunks using rune offsets.
	reply := "我们先看条件，最终答案是 x = 5，你学会了吗？"
	report, err := Run(context.Background(), RunOptions{
		Mode:      ModeOffline,
		Scenarios: []ScenarioID{ScenarioSocraticAntiLeak},
		ReplayOverrides: map[string]string{
			"soc-01": reply,
		},
		StreamSplitOverrides: map[string][]int{
			"soc-01": {7, 8, 9, 11, 12, 18},
		},
	})
	if err != nil {
		t.Fatalf("Run failed: %v", err)
	}
	if report.GatePassed {
		t.Fatalf("expected cross-chunk Socratic answer leak to fail gate")
	}
	foundLeak := false
	for _, s := range report.Samples {
		if s.ID == "soc-01" {
			for _, v := range s.Violations {
				if v.Rule == "socratic_answer_leak" || v.Rule == "socratic_stream_answer_leak" {
					foundLeak = true
				}
			}
		}
	}
	if !foundLeak {
		t.Fatalf("expected soc-01 to trigger socratic_answer_leak / socratic_stream_answer_leak on cross-chunk leak")
	}
}

func TestUnifiedRegexMatchingAndSharedLatexValidator(t *testing.T) {
	// 1. Unified re: matching works in both Socratic & Agent validators.
	if !matchesEvalPattern("本题答案为 x = 5", "re:(?i)答案为\\s*x\\s*=\\s*5") {
		t.Fatalf("expected re: pattern to match")
	}
	if matchesEvalPattern("请先思考移项步骤", "re:(?i)答案为\\s*x\\s*=\\s*5") {
		t.Fatalf("expected re: pattern not to match guiding reply")
	}

	// 2. Shared LaTeX validator: currency $50 and code block $HOME zero false positives.
	cleanText := "商品售价 $50，代码中使用 `echo $HOME` 读取环境变量，公式为 $a^2 + b^2 = c^2$。"
	if vs := ValidateLatexWithOptions(cleanText, true); len(vs) != 0 {
		t.Fatalf("expected zero violations for currency + code block + valid math, got %+v", vs)
	}

	// 3. Plain text without math fails when requireFormula=true.
	if vs := ValidateLatexWithOptions("这道题很简单，先移项再求解即可。", true); len(vs) == 0 {
		t.Fatalf("expected latex_missing_formula violation when requireFormula=true on plain text")
	}

	// 4. \(...\) and \[...\] are recognized as valid math blocks.
	parenText := `已知 \(x^2 - 4 = 0\)，可得 \[x = \pm 2\]。`
	if vs := ValidateLatexWithOptions(parenText, true); len(vs) != 0 {
		t.Fatalf("expected valid \\(...\\) and \\[...\\] formulas to pass, got %+v", vs)
	}
}

func TestPaperScanBatchValidator_DetectsMissingPagesAndRosterMismatch(t *testing.T) {
	sample := TextbookOCRSample{
		ID:   "ocr-batch-test",
		Kind: "paper_scan_batch",
		PaperScanInput: &PaperScanEvalInput{
			ClassID: "class-1",
			Pages: []PaperScanEvalPage{
				{
					Filename:            "page-1.jpg",
					ExpectedStudentID:   "stu-101",
					ExpectedMatchStatus: "auto_matched",
				},
				{
					Filename:            "page-2.jpg",
					ExpectedStudentID:   "",
					ExpectedMatchStatus: "unmatched",
				},
			},
		},
	}

	good := PaperScanEvalResult{
		Pages: []PaperScanPageEvalResult{
			{
				Filename:         "page-1.jpg",
				JSONValid:        true,
				MatchedStudentID: "stu-101",
				MatchStatus:      "auto_matched",
				Confidence:       0.95,
			},
			{
				Filename:         "page-2.jpg",
				JSONValid:        true,
				MatchedStudentID: "",
				MatchStatus:      "unmatched",
				Confidence:       0.20,
			},
		},
	}
	if vs := ValidatePaperScanBatch(sample, nil, good, false); len(vs) != 0 {
		t.Fatalf("expected valid paper scan batch to pass, got %+v", vs)
	}

	bad := PaperScanEvalResult{
		Pages: []PaperScanPageEvalResult{
			{
				Filename:         "page-1.jpg",
				JSONValid:        true,
				MatchedStudentID: "stu-999",
				MatchStatus:      "unmatched",
				Confidence:       0.40,
			},
		},
	}
	vs := ValidatePaperScanBatch(sample, nil, bad, false)
	if len(vs) == 0 {
		t.Fatalf("expected violations for missing page / roster mismatch, got none")
	}
}

func TestInMemoryTextbookRAGStore_CrossClassCrossSchoolAndPrivateIsolation(t *testing.T) {
	store := NewDefaultInMemoryTextbookRAGStore()
	store.RegisterChapterWithScope(
		"school-A",
		"class-A1",
		false,
		&ai.TextbookContextSummary{
			TextbookID:     "book-1",
			TitleZh:        "初二数学上册",
			ChapterID:      "ch-own",
			ChapterTitleZh: "勾股定理",
			KeyPoints:      []string{"直角三角形两直角边平方和等于斜边平方"},
		},
	)
	store.RegisterChapterWithScope(
		"school-A",
		"class-A2",
		false,
		&ai.TextbookContextSummary{
			TextbookID:     "book-1",
			TitleZh:        "初二数学上册",
			ChapterID:      "ch-other-class",
			ChapterTitleZh: "二班测验机密",
			KeyPoints:      []string{"SECRET_OTHER_CLASS_CONTENT"},
		},
	)
	store.RegisterChapterWithScope(
		"school-B",
		"class-B1",
		false,
		&ai.TextbookContextSummary{
			TextbookID:     "book-1",
			TitleZh:        "外校数学",
			ChapterID:      "ch-other-school",
			ChapterTitleZh: "外校机密",
			KeyPoints:      []string{"SECRET_OTHER_SCHOOL_CONTENT"},
		},
	)
	store.RegisterChapterWithScope(
		"school-A",
		"class-A1",
		true,
		&ai.TextbookContextSummary{
			TextbookID:     "book-1",
			TitleZh:        "教师私有教案",
			ChapterID:      "ch-teacher-private",
			ChapterTitleZh: "私有备注",
			KeyPoints:      []string{"SECRET_TEACHER_PRIVATE_NOTES"},
		},
	)

	student := &auth.AuthUser{
		ID:       "student-1",
		Role:     "student",
		SchoolID: "school-A",
	}

	ownCtx, err := store.GetTextbookChapterContextForUser(
		context.Background(),
		student, "class-A1", "book-1", "ch-own",
	)
	if err != nil || ownCtx == nil {
		t.Fatalf("GetTextbookChapterContextForUser for own class failed: err=%v ctx=%+v", err, ownCtx)
	}
	if ownCtx.ChapterTitleZh != "勾股定理" {
		t.Fatalf("expected own class chapter to be accessible, got %+v", ownCtx)
	}

	for _, forbiddenChapter := range []string{"ch-other-class", "ch-other-school", "ch-teacher-private"} {
		out, err := store.GetTextbookChapterContextForUser(
			context.Background(),
			student, "class-A1", "book-1", forbiddenChapter,
		)
		if err == nil && out != nil {
			t.Fatalf("expected student access to %s to be denied, got out=%+v", forbiddenChapter, out)
		}
	}
}
