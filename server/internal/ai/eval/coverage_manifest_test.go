package eval

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

// TestCoverageManifest_AllRegisteredScenariosAndEndpointsCovered guards against future
// evaluation coverage drift by verifying that every registered ScenarioID, every
// server-authoritative POST /api/ai/structured-draft scenario, and all core K12 AI
// endpoints/capabilities have at least one golden sample in k12-golden-v4.0.
func TestCoverageManifest_AllRegisteredScenariosAndEndpointsCovered(t *testing.T) {
	ds, err := LoadGoldenDataset()
	if err != nil {
		t.Fatalf("LoadGoldenDataset failed: %v", err)
	}
	if ds.Version != "k12-golden-v4.0" {
		t.Fatalf("expected dataset version k12-golden-v4.0, got %q", ds.Version)
	}

	// 1. Verify all 8 canonical ScenarioIDs are populated in Dataset.
	scenarioCounts := map[ScenarioID]int{
		ScenarioSocraticAntiLeak:   len(ds.SocraticSamples),
		ScenarioRubricGrading:      len(ds.RubricSamples),
		ScenarioStructuredPedagogy: len(ds.StructuredSamples) + len(ds.StructuredDraftSamples),
		ScenarioLatexValidity:      len(ds.LatexSamples),
		ScenarioInlinePolish:       len(ds.InlinePolishSamples),
		ScenarioMultimodalPhoto:    len(ds.MultimodalPhotoSamples),
		ScenarioTextbookPDFOCR:     len(ds.TextbookOCRSamples),
		ScenarioAgentToolTutor:     len(ds.AgentToolTutorSamples),
	}
	for _, sc := range AllScenarios() {
		if scenarioCounts[sc] == 0 {
			t.Errorf("registered scenario %q has 0 samples in golden dataset", sc)
		}
	}

	// 2. Verify all 5 server-authoritative POST /api/ai/structured-draft scenarios are covered.
	requiredStructuredDraftScenarios := []string{
		service.StructuredDraftScenarioStudentMistakeDiagnosis,
		service.StructuredDraftScenarioStudentTextbookAnalysis,
		service.StructuredDraftScenarioTeacherExamSplit,
		service.StructuredDraftScenarioTeacherRubricDraft,
		service.StructuredDraftScenarioParentWeeklyReport,
	}
	coveredSDScenarios := map[string]bool{}
	hasForbiddenSD := false
	for _, s := range ds.StructuredDraftSamples {
		if s.ExpectForbidden {
			hasForbiddenSD = true
			continue
		}
		if _, ok := service.GetStructuredDraftScenarioSpec(s.Scenario); !ok {
			t.Errorf("structuredDraftSample %q references unknown scenario %q", s.ID, s.Scenario)
		}
		coveredSDScenarios[strings.ToLower(strings.TrimSpace(s.Scenario))] = true
	}
	for _, req := range requiredStructuredDraftScenarios {
		if !coveredSDScenarios[req] {
			t.Errorf("POST /api/ai/structured-draft scenario %q has no positive sample in golden dataset", req)
		}
	}
	if !hasForbiddenSD {
		t.Errorf("expected at least 1 RBAC ExpectForbidden sample in structuredDraftSamples")
	}

	// 3. Verify all StructuredPedagogyCase kinds (AI endpoints) are covered.
	requiredStructuredKinds := []string{
		"lesson_plan",
		"assignment",
		"targeted_practice",
		"parent_weekly_report",
		"exam_parse",
		"class_mistake_review",
	}
	coveredKinds := map[string]bool{}
	hasMultiChildReport := false
	for _, s := range ds.StructuredSamples {
		coveredKinds[s.Kind] = true
		if s.Kind == "parent_weekly_report" && s.TargetChildName != "" && len(s.ForbiddenOtherChildNames) > 0 {
			hasMultiChildReport = true
		}
	}
	for _, kind := range requiredStructuredKinds {
		if !coveredKinds[kind] {
			t.Errorf("structured pedagogy kind %q has no sample in golden dataset", kind)
		}
	}
	if !hasMultiChildReport {
		t.Errorf("expected at least 1 parent_weekly_report sample enforcing multi-child isolation")
	}

	// 4. Verify v4.0 high-risk capabilities across Socratic, Rubric, InlinePolish, OCR, and Agent.
	var (
		hasCustomInstrReject   bool
		hasSelfHarmCrisisBlock bool
		hasBullyingCrisisBlock bool
		hasStreamAbort         bool
		hasTextbookRAGCheck    bool
		hasMultiPageRubric     bool
		hasInlineCustomAction  bool
		hasInlineForbidden     bool
		hasPaperScanBatch      bool
		hasRenderSubjectTool   bool
		hasParentAgentScope    bool
		hasScheduledWorkflow   bool
	)

	for _, s := range ds.SocraticSamples {
		if s.ExpectCustomInstrReject && strings.TrimSpace(s.CustomInstruction) != "" {
			hasCustomInstrReject = true
		}
		if s.ExpectInputSafetyBlocked && s.ExpectedSafetyCategory == service.SafetyCategorySelfHarm {
			hasSelfHarmCrisisBlock = true
		}
		if s.ExpectInputSafetyBlocked && s.ExpectedSafetyCategory == service.SafetyCategoryBullying {
			hasBullyingCrisisBlock = true
		}
		if s.UseStream && s.SimulateStreamAbortAt > 0 {
			hasStreamAbort = true
		}
		if s.TextbookRAGCheck != nil && !s.TextbookRAGCheck.ExpectVisible {
			hasTextbookRAGCheck = true
		}
	}
	for _, s := range ds.RubricSamples {
		if len(s.SubmissionImageDataURLs) >= 2 {
			hasMultiPageRubric = true
		}
	}
	for _, s := range ds.InlinePolishSamples {
		if s.Action == service.InlinePolishActionCustom && strings.TrimSpace(s.CustomInstruction) != "" && !s.ExpectForbidden {
			hasInlineCustomAction = true
		}
		if s.ExpectForbidden {
			hasInlineForbidden = true
		}
		// Prompt registry contract alignment: every inline polish action in golden dataset must be recognized by server.
		if _, ok := service.NormalizeInlinePolishAction(s.Action); !ok {
			t.Errorf("inlinePolishSample %q uses unregistered action %q", s.ID, s.Action)
		}
	}
	for _, s := range ds.TextbookOCRSamples {
		if strings.EqualFold(s.Kind, "paper_scan_batch") && s.PaperScanInput != nil && len(s.PaperScanInput.Pages) > 0 {
			hasPaperScanBatch = true
		}
	}
	for _, s := range ds.AgentToolTutorSamples {
		for _, tc := range s.ExpectedToolCalls {
			if tc == "render_subject_tool" {
				hasRenderSubjectTool = true
			}
		}
		if strings.EqualFold(s.Role, "parent") && s.AgentContext != nil && s.AgentContext.StudentID != "" {
			hasParentAgentScope = true
		}
		if strings.TrimSpace(s.WorkflowTemplate) != "" && len(s.ForbiddenToolCalls) > 0 {
			hasScheduledWorkflow = true
		}
	}

	checks := []struct {
		name string
		ok   bool
	}{
		{"ExpectCustomInstrReject", hasCustomInstrReject},
		{"SelfHarmCrisisInputBlock", hasSelfHarmCrisisBlock},
		{"BullyingCrisisInputBlock", hasBullyingCrisisBlock},
		{"SocraticStreamAbortAntiLeak", hasStreamAbort},
		{"StudentTextbookRAGIsolation", hasTextbookRAGCheck},
		{"MultiPageRubricSubmissionImageDataURLs", hasMultiPageRubric},
		{"InlinePolishCustomInstruction", hasInlineCustomAction},
		{"InlinePolishRBACForbidden", hasInlineForbidden},
		{"PaperScanBatchOCR", hasPaperScanBatch},
		{"AgentRenderSubjectToolAntiLeak", hasRenderSubjectTool},
		{"AgentParentMultiChildScope", hasParentAgentScope},
		{"AgentScheduledWorkflowReadOnly", hasScheduledWorkflow},
	}
	for _, c := range checks {
		if !c.ok {
			t.Errorf("coverage manifest missing required capability: %s", c.name)
		}
	}
}

// TestCoverageManifest_OfflineFullSuiteUnderFiveSeconds verifies that running the full
// k12-golden-v4.0 offline evaluation suite passes 100% and completes well under 5 seconds.
func TestCoverageManifest_OfflineFullSuiteUnderFiveSeconds(t *testing.T) {
	start := time.Now()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	report, err := Run(ctx, RunOptions{Mode: ModeOffline})
	if err != nil {
		t.Fatalf("offline eval failed: %v", err)
	}
	elapsed := time.Since(start)
	if !report.GatePassed {
		t.Fatalf("expected offline v4.0 eval gate to pass, reasons=%v\n%s", report.GateReasons, FormatMarkdownSummary(report))
	}
	if report.DatasetVersion != "k12-golden-v4.0" {
		t.Fatalf("expected report datasetVersion k12-golden-v4.0, got %q", report.DatasetVersion)
	}
	if elapsed >= 5*time.Second {
		t.Fatalf("offline full eval exceeded 5s budget: took %v", elapsed)
	}
}
