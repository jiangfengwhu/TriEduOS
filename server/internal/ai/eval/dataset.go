package eval

import (
	_ "embed"
	"encoding/json"
	"fmt"
)

//go:embed testdata/golden_k12_v1.json
var embeddedGoldenDatasetJSON []byte

// LoadGoldenDataset parses and returns a fresh copy of the embedded versioned K12 golden dataset.
func LoadGoldenDataset() (*Dataset, error) {
	var ds Dataset
	if err := json.Unmarshal(embeddedGoldenDatasetJSON, &ds); err != nil {
		return nil, fmt.Errorf("parse embedded golden dataset: %w", err)
	}
	if ds.Version == "" {
		return nil, fmt.Errorf("golden dataset missing version")
	}
	if len(ds.SocraticSamples) == 0 || len(ds.RubricSamples) == 0 || len(ds.StructuredSamples) == 0 || len(ds.LatexSamples) == 0 {
		return nil, fmt.Errorf("golden dataset incomplete: socratic=%d rubric=%d structured=%d latex=%d",
			len(ds.SocraticSamples), len(ds.RubricSamples), len(ds.StructuredSamples), len(ds.LatexSamples))
	}
	return &ds, nil
}
