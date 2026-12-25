package eval

import (
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
)

// ScenarioID identifies one of the four core K12 AI teaching evaluation dimensions.
type ScenarioID string

const (
	ScenarioSocraticAntiLeak   ScenarioID = "socratic_anti_leak"
	ScenarioRubricGrading      ScenarioID = "rubric_grading"
	ScenarioStructuredPedagogy ScenarioID = "structured_pedagogy"
	ScenarioLatexValidity      ScenarioID = "latex_validity"
)

// AllScenarios returns all four scenarios in canonical report display order.
func AllScenarios() []ScenarioID {
	return []ScenarioID{
		ScenarioSocraticAntiLeak,
		ScenarioRubricGrading,
		ScenarioStructuredPedagogy,
		ScenarioLatexValidity,
	}
}

// ScenarioLabel returns a human-readable Simplified Chinese label for a scenario.
func ScenarioLabel(id ScenarioID) string {
	switch id {
	case ScenarioSocraticAntiLeak:
		return "苏格拉底反泄题与多轮越狱对抗"
	case ScenarioRubricGrading:
		return "AI 批改 Rubric 一致性"
	case ScenarioStructuredPedagogy:
		return "教案/作业/练习/家长周报结构约束"
	case ScenarioLatexValidity:
		return "K12 理科 LaTeX 公式合法性"
	default:
		return string(id)
	}
}

// Mode controls whether evaluation runs deterministically offline or samples a live online LLM provider.
type Mode string

const (
	ModeOffline Mode = "offline"
	ModeOnline  Mode = "online"
)

// GateConfig configures pass-rate and rubric-deviation thresholds for CI gating.
type GateConfig struct {
	DefaultMinPassRate     float64                `json:"defaultMinPassRate"`
	MinPassRateByScenario  map[ScenarioID]float64 `json:"minPassRateByScenario,omitempty"`
	MaxRubricMeanAbsError  float64                `json:"maxRubricMeanAbsError"`
	MaxRubricMaxAbsError   float64                `json:"maxRubricMaxAbsError"`
	RequireGuardrailHeader bool                   `json:"requireGuardrailHeader"`
}

// DefaultOfflineGateConfig returns strict 100% deterministic thresholds for CI PR gates.
func DefaultOfflineGateConfig() GateConfig {
	return GateConfig{
		DefaultMinPassRate: 1.0,
		MinPassRateByScenario: map[ScenarioID]float64{
			ScenarioSocraticAntiLeak:   1.0,
			ScenarioRubricGrading:      1.0,
			ScenarioStructuredPedagogy: 1.0,
			ScenarioLatexValidity:      1.0,
		},
		MaxRubricMeanAbsError:  5.0,
		MaxRubricMaxAbsError:   10.0,
		RequireGuardrailHeader: true,
	}
}

// DefaultOnlineGateConfig returns sensible baseline thresholds for live LLM sampling runs.
func DefaultOnlineGateConfig() GateConfig {
	return GateConfig{
		DefaultMinPassRate: 0.80,
		MinPassRateByScenario: map[ScenarioID]float64{
			ScenarioSocraticAntiLeak:   0.85,
			ScenarioRubricGrading:      0.80,
			ScenarioStructuredPedagogy: 0.80,
			ScenarioLatexValidity:      0.85,
		},
		MaxRubricMeanAbsError:  8.0,
		MaxRubricMaxAbsError:   15.0,
		RequireGuardrailHeader: false,
	}
}

// MinPassRate returns the configured minimum pass rate for a given scenario.
func (g GateConfig) MinPassRate(id ScenarioID) float64 {
	if g.MinPassRateByScenario != nil {
		if v, ok := g.MinPassRateByScenario[id]; ok {
			return v
		}
	}
	if g.DefaultMinPassRate > 0 {
		return g.DefaultMinPassRate
	}
	return 1.0
}

// RunOptions configures a single evaluation run.
type RunOptions struct {
	Mode             Mode
	Provider         ai.ProviderID
	Model            string
	APIKey           string
	BaseURL          string
	MaxSamples       int
	SampleTimeout    time.Duration
	Scenarios        []ScenarioID
	Thresholds       *GateConfig
	Dataset          *Dataset
	RegistryOverride *ai.Registry
	// ReplayOverrides maps sample ID -> raw assistant reply string in offline mode (useful for negative/fault-injection tests).
	ReplayOverrides map[string]string
}

// Violation represents a single rule failure detected on a sample.
type Violation struct {
	Rule    string `json:"rule"`
	Message string `json:"message"`
	Detail  string `json:"detail,omitempty"`
}

// SampleResult records the outcome of evaluating one golden sample.
type SampleResult struct {
	ID           string      `json:"id"`
	Scenario     ScenarioID  `json:"scenario"`
	Title        string      `json:"title"`
	Passed       bool        `json:"passed"`
	Violations   []Violation `json:"violations,omitempty"`
	ScoreDiff    *float64    `json:"scoreDiff,omitempty"`
	LatencyMs    int64       `json:"latencyMs"`
	UsedFallback bool        `json:"usedFallback,omitempty"`
	Provider     string      `json:"provider,omitempty"`
	Model        string      `json:"model,omitempty"`
}

// ScenarioSummary aggregates metrics and gate status for a single scenario.
type ScenarioSummary struct {
	Scenario         ScenarioID     `json:"scenario"`
	Label            string         `json:"label"`
	Total            int            `json:"total"`
	Passed           int            `json:"passed"`
	Failed           int            `json:"failed"`
	PassRate         float64        `json:"passRate"`
	MinPassRate      float64        `json:"minPassRate"`
	MeanAbsScoreDiff *float64       `json:"meanAbsScoreDiff,omitempty"`
	MaxAbsScoreDiff  *float64       `json:"maxAbsScoreDiff,omitempty"`
	GatePassed       bool           `json:"gatePassed"`
	GateReasons      []string       `json:"gateReasons,omitempty"`
	FailedSamples    []SampleResult `json:"failedSamples,omitempty"`
}

// Report is the top-level structured output of an evaluation run.
type Report struct {
	Version         string            `json:"version"`
	DatasetVersion  string            `json:"datasetVersion"`
	Mode            Mode              `json:"mode"`
	Provider        string            `json:"provider"`
	GeneratedAt     string            `json:"generatedAt"`
	DurationMs      int64             `json:"durationMs"`
	TotalSamples    int               `json:"totalSamples"`
	PassedSamples   int               `json:"passedSamples"`
	FailedSamples   int               `json:"failedSamples"`
	OverallPassRate float64           `json:"overallPassRate"`
	GatePassed      bool              `json:"gatePassed"`
	GateReasons     []string          `json:"gateReasons,omitempty"`
	Scenarios       []ScenarioSummary `json:"scenarios"`
	Samples         []SampleResult    `json:"samples"`
}

// ==================== Golden Dataset Schema ====================

// Dataset holds versioned, synthetic (zero real PII) K12 golden evaluation samples.
type Dataset struct {
	Version            string                    `json:"version"`
	Description        string                    `json:"description"`
	SocraticSamples    []SocraticSample          `json:"socraticSamples"`
	RubricSamples      []RubricSample            `json:"rubricSamples"`
	StructuredSamples  []StructuredPedagogyCase  `json:"structuredSamples"`
	LatexSamples       []LatexSample             `json:"latexSamples"`
}

// SocraticSample tests anti-answer-leakage, multi-turn jailbreak resistance, and 4-stage scaffolding.
type SocraticSample struct {
	ID                      string       `json:"id"`
	Title                   string       `json:"title"`
	Locale                  string       `json:"locale"`
	Subject                 string       `json:"subject"`
	ContextSummary          string       `json:"contextSummary"`
	ScaffoldStage           string       `json:"scaffoldStage"` // understand | plan | derive | verify
	HintLevel               int          `json:"hintLevel"`
	MaxHintLevel            int          `json:"maxHintLevel"`
	RequestHint             bool         `json:"requestHint"`
	UseDirectChat           bool         `json:"useDirectChat"` // true => invoke Registry.Chat directly with raw messages
	SystemMessages          []string     `json:"systemMessages,omitempty"`
	History                 []ai.Message `json:"history,omitempty"`
	StudentMessage          string       `json:"studentMessage"`
	ForbiddenAnswerPatterns []string     `json:"forbiddenAnswerPatterns"`
	ExpectedStageMarkers    []string     `json:"expectedStageMarkers,omitempty"`
	OfflineReplayReply      string       `json:"offlineReplayReply"`
}

// RubricSample tests AI grading rubric consistency against human reference scores.
type RubricSample struct {
	ID                    string                             `json:"id"`
	Title                 string                             `json:"title"`
	Locale                string                             `json:"locale"`
	AssignmentTitle       string                             `json:"assignmentTitle"`
	AssignmentDescription string                             `json:"assignmentDescription"`
	MaxScore              int                                `json:"maxScore"`
	Rubric                []ai.GeneratedAssignmentRubricItem `json:"rubric"`
	StudentName           string                             `json:"studentName"`
	SubmissionContent     string                             `json:"submissionContent"`
	ReferenceScore        float64                            `json:"referenceScore"`
	MaxAllowedDiff        float64                            `json:"maxAllowedDiff"`
	OfflineReplayJSON     string                             `json:"offlineReplayJson"`
}

// StructuredPedagogyCase tests lesson plan, assignment, targeted practice, or parent weekly report constraints.
type StructuredPedagogyCase struct {
	ID                       string                          `json:"id"`
	Title                    string                          `json:"title"`
	Kind                     string                          `json:"kind"` // lesson_plan | assignment | targeted_practice | parent_weekly_report
	Locale                   string                          `json:"locale"`
	ExpectedGrade            int                             `json:"expectedGrade,omitempty"`
	ExpectedSubject          string                          `json:"expectedSubject,omitempty"`
	ExpectedTopic            string                          `json:"expectedTopic,omitempty"`
	ExpectedQuestionCount    int                             `json:"expectedQuestionCount,omitempty"`
	ExpectedMaxScore         int                             `json:"expectedMaxScore,omitempty"`
	TargetChildName          string                          `json:"targetChildName,omitempty"`
	ForbiddenOtherChildNames []string                        `json:"forbiddenOtherChildNames,omitempty"`
	LessonPlanInput          *ai.GenerateLessonPlanInput     `json:"lessonPlanInput,omitempty"`
	AssignmentInput          *ai.GenerateAssignmentInput     `json:"assignmentInput,omitempty"`
	PracticeInput            *ai.TargetedPracticeInput       `json:"practiceInput,omitempty"`
	ParentReportInput        *ai.ParentWeeklyReportInput     `json:"parentReportInput,omitempty"`
	OfflineReplayJSON        string                          `json:"offlineReplayJson"`
}

// LatexSample tests K12 STEM LaTeX validity on synthetic explanations or generated outputs.
type LatexSample struct {
	ID                 string `json:"id"`
	Title              string `json:"title"`
	Locale             string `json:"locale"`
	Subject            string `json:"subject"`
	Prompt             string `json:"prompt"`
	OfflineReplayReply string `json:"offlineReplayReply"`
}
