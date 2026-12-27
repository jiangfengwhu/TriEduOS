package service

import (
	"fmt"
	"reflect"
	"testing"
)

func TestFindAllWeakPrerequisites_MatchesSingleNodeSemantics(t *testing.T) {
	tests := []struct {
		name          string
		targetNodeIDs []string
		edges         []DAGEdge
		masteryMap    map[string]float64
		threshold     float64
		want          map[string][]string
	}{
		{
			name:          "linear chain with mixed mastery",
			targetNodeIDs: []string{"A", "B", "C", "D"},
			edges: []DAGEdge{
				{SourceNodeID: "A", TargetNodeID: "B"},
				{SourceNodeID: "B", TargetNodeID: "C"},
				{SourceNodeID: "C", TargetNodeID: "D"},
			},
			masteryMap: map[string]float64{
				"A": 0.20,
				"B": 0.85,
				"C": 0.45,
				"D": 0.30,
			},
			threshold: WeakPrerequisiteThreshold,
			want: map[string][]string{
				"B": {"A"},
				"C": {"A"},
				"D": {"C", "A"},
			},
		},
		{
			name:          "diamond shared ancestor preserves BFS order without duplicates",
			targetNodeIDs: []string{"A", "B", "C", "D", "E"},
			edges: []DAGEdge{
				{SourceNodeID: "A", TargetNodeID: "B"},
				{SourceNodeID: "A", TargetNodeID: "C"},
				{SourceNodeID: "B", TargetNodeID: "D"},
				{SourceNodeID: "C", TargetNodeID: "D"},
				{SourceNodeID: "D", TargetNodeID: "E"},
			},
			masteryMap: map[string]float64{
				"A": 0.30,
				"B": 0.40,
				"C": 0.90,
				"D": 0.50,
				"E": 0.20,
			},
			threshold: WeakPrerequisiteThreshold,
			want: map[string][]string{
				"B": {"A"},
				"C": {"A"},
				"D": {"B", "A"},
				"E": {"D", "B", "A"},
			},
		},
		{
			name:          "multiple disconnected components and root nodes omitted",
			targetNodeIDs: []string{"R1", "N1", "R2", "N2", "ISO"},
			edges: []DAGEdge{
				{SourceNodeID: "R1", TargetNodeID: "N1"},
				{SourceNodeID: "R2", TargetNodeID: "N2"},
			},
			masteryMap: map[string]float64{
				"R1":  0.30,
				"N1":  0.50,
				"R2":  0.90,
				"N2":  0.40,
				"ISO": 0.10,
			},
			threshold: WeakPrerequisiteThreshold,
			want: map[string][]string{
				"N1": {"R1"},
			},
		},
		{
			name:          "empty edges returns empty map",
			targetNodeIDs: []string{"A", "B"},
			edges:         nil,
			masteryMap:    map[string]float64{"A": 0.1, "B": 0.2},
			threshold:     WeakPrerequisiteThreshold,
			want:          map[string][]string{},
		},
		{
			name:          "empty targets returns empty map",
			targetNodeIDs: nil,
			edges: []DAGEdge{
				{SourceNodeID: "A", TargetNodeID: "B"},
			},
			masteryMap: map[string]float64{"A": 0.1, "B": 0.2},
			threshold:  WeakPrerequisiteThreshold,
			want:       map[string][]string{},
		},
		{
			name:          "mastered intermediate node still traces weak ancestor",
			targetNodeIDs: []string{"C", "D"},
			edges: []DAGEdge{
				{SourceNodeID: "A", TargetNodeID: "B"},
				{SourceNodeID: "B", TargetNodeID: "C"},
				{SourceNodeID: "C", TargetNodeID: "D"},
			},
			masteryMap: map[string]float64{
				"A": 0.35,
				"B": 0.95,
				"C": 0.85,
				"D": 0.40,
			},
			threshold: WeakPrerequisiteThreshold,
			want: map[string][]string{
				"C": {"A"},
				"D": {"A"},
			},
		},
		{
			name:          "missing masteryMap entries fallback to DefaultBKTPInit",
			targetNodeIDs: []string{"B", "C"},
			edges: []DAGEdge{
				{SourceNodeID: "A", TargetNodeID: "B"},
				{SourceNodeID: "B", TargetNodeID: "C"},
			},
			masteryMap: map[string]float64{
				"B": 0.80,
			},
			threshold: WeakPrerequisiteThreshold,
			want: map[string][]string{
				"B": {"A"},
				"C": {"A"},
			},
		},
		{
			name:          "nil masteryMap with threshold below DefaultBKTPInit yields no weak prereqs",
			targetNodeIDs: []string{"B", "C"},
			edges: []DAGEdge{
				{SourceNodeID: "A", TargetNodeID: "B"},
				{SourceNodeID: "B", TargetNodeID: "C"},
			},
			masteryMap: nil,
			threshold:  DefaultBKTPInit,
			want:       map[string][]string{},
		},
		{
			name:          "exact boundary threshold is not weak",
			targetNodeIDs: []string{"B", "C"},
			edges: []DAGEdge{
				{SourceNodeID: "A", TargetNodeID: "B"},
				{SourceNodeID: "B", TargetNodeID: "C"},
			},
			masteryMap: map[string]float64{
				"A": WeakPrerequisiteThreshold,
				"B": WeakPrerequisiteThreshold - 0.0001,
				"C": 0.20,
			},
			threshold: WeakPrerequisiteThreshold,
			want: map[string][]string{
				"C": {"B"},
			},
		},
		{
			name:          "dirty data cycles and self-loop terminate without infinite loop",
			targetNodeIDs: []string{"A", "B", "C", "S"},
			edges: []DAGEdge{
				{SourceNodeID: "A", TargetNodeID: "B"},
				{SourceNodeID: "B", TargetNodeID: "C"},
				{SourceNodeID: "C", TargetNodeID: "A"},
				{SourceNodeID: "S", TargetNodeID: "S"},
			},
			masteryMap: map[string]float64{
				"A": 0.20,
				"B": 0.90,
				"C": 0.40,
				"S": 0.30,
			},
			threshold: WeakPrerequisiteThreshold,
			want: map[string][]string{
				"A": {"C", "A"},
				"B": {"A", "C"},
				"C": {"A", "C"},
				"S": {"S"},
			},
		},
		{
			name:          "duplicate edges and duplicate targets remain consistent",
			targetNodeIDs: []string{"C", "C"},
			edges: []DAGEdge{
				{SourceNodeID: "A", TargetNodeID: "B"},
				{SourceNodeID: "A", TargetNodeID: "B"},
				{SourceNodeID: "B", TargetNodeID: "C"},
				{SourceNodeID: "B", TargetNodeID: "C"},
			},
			masteryMap: map[string]float64{
				"A": 0.15,
				"B": 0.50,
				"C": 0.40,
			},
			threshold: WeakPrerequisiteThreshold,
			want: map[string][]string{
				"C": {"B", "A"},
			},
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := FindAllWeakPrerequisites(tc.targetNodeIDs, tc.edges, tc.masteryMap, tc.threshold)
			if got == nil {
				t.Fatalf("expected non-nil map from FindAllWeakPrerequisites")
			}
			if !reflect.DeepEqual(got, tc.want) {
				t.Fatalf("FindAllWeakPrerequisites() = %v, want %v", got, tc.want)
			}

			// Verify strict 1:1 parity against single-node FindWeakPrerequisites
			expectedFromSingle := make(map[string][]string)
			for _, id := range tc.targetNodeIDs {
				wp := FindWeakPrerequisites(id, tc.edges, tc.masteryMap, tc.threshold)
				if wp == nil {
					t.Fatalf("expected non-nil slice from FindWeakPrerequisites(%q)", id)
				}
				if len(wp) > 0 {
					expectedFromSingle[id] = wp
				}
			}
			if !reflect.DeepEqual(got, expectedFromSingle) {
				t.Fatalf("batch output %v differs from single-node output %v", got, expectedFromSingle)
			}
		})
	}
}

func buildGrade9SyntheticGraph(nodeCount, edgeCount int) ([]string, []DAGEdge, map[string]float64) {
	nodes := make([]string, nodeCount)
	mastery := make(map[string]float64, nodeCount)
	for i := 0; i < nodeCount; i++ {
		id := fmt.Sprintf("kg_g9_%04d", i)
		nodes[i] = id
		// Simulate early-semester Grade 9 students where most nodes are unmastered.
		if i%5 == 0 {
			mastery[id] = 0.85
		} else if i%3 == 0 {
			mastery[id] = 0.50
		} else {
			mastery[id] = DefaultBKTPInit
		}
	}

	// Build a multi-subject DAG across ~9 subjects (chapters + cross-chapter prereqs).
	edges := make([]DAGEdge, 0, edgeCount)
	subjects := 9
	perSubject := nodeCount / subjects
	if perSubject < 2 {
		perSubject = 2
	}
	for i := 1; i < nodeCount && len(edges) < edgeCount; i++ {
		if i%perSubject != 0 {
			edges = append(edges, DAGEdge{
				SourceNodeID: nodes[i-1],
				TargetNodeID: nodes[i],
			})
		}
	}
	// Add skip/cross-chapter prerequisite edges within each subject until edgeCount is reached.
	for step := 2; len(edges) < edgeCount && step < perSubject; step++ {
		for i := step; i < nodeCount && len(edges) < edgeCount; i += 2 {
			if i/perSubject == (i-step)/perSubject {
				edges = append(edges, DAGEdge{
					SourceNodeID: nodes[i-step],
					TargetNodeID: nodes[i],
				})
			}
		}
	}

	unmastered := make([]string, 0, nodeCount)
	for _, id := range nodes {
		if mastery[id] < MasteryThresholdMastered {
			unmastered = append(unmastered, id)
		}
	}
	return unmastered, edges, mastery
}

func TestFindAllWeakPrerequisites_LargeGrade9GraphParity(t *testing.T) {
	unmastered, edges, mastery := buildGrade9SyntheticGraph(400, 550)
	got := FindAllWeakPrerequisites(unmastered, edges, mastery, WeakPrerequisiteThreshold)

	want := make(map[string][]string, len(got))
	for _, id := range unmastered {
		wp := FindWeakPrerequisites(id, edges, mastery, WeakPrerequisiteThreshold)
		if len(wp) > 0 {
			want[id] = wp
		}
	}

	if !reflect.DeepEqual(got, want) {
		t.Fatalf("large graph parity mismatch: got %d keys, want %d keys", len(got), len(want))
	}
}

func BenchmarkFindAllWeakPrerequisites(b *testing.B) {
	scales := []struct {
		name      string
		nodeCount int
		edgeCount int
	}{
		{name: "300nodes_450edges", nodeCount: 300, edgeCount: 450},
		{name: "500nodes_600edges", nodeCount: 500, edgeCount: 600},
	}

	for _, sc := range scales {
		unmastered, edges, mastery := buildGrade9SyntheticGraph(sc.nodeCount, sc.edgeCount)

		b.Run(sc.name+"/SingleLoop", func(b *testing.B) {
			b.ReportAllocs()
			for i := 0; i < b.N; i++ {
				res := make(map[string][]string)
				for _, id := range unmastered {
					wp := FindWeakPrerequisites(id, edges, mastery, WeakPrerequisiteThreshold)
					if len(wp) > 0 {
						res[id] = wp
					}
				}
				if len(res) == 0 {
					b.Fatal("unexpected empty result")
				}
			}
		})

		b.Run(sc.name+"/Batch", func(b *testing.B) {
			b.ReportAllocs()
			for i := 0; i < b.N; i++ {
				res := FindAllWeakPrerequisites(unmastered, edges, mastery, WeakPrerequisiteThreshold)
				if len(res) == 0 {
					b.Fatal("unexpected empty result")
				}
			}
		})
	}
}
