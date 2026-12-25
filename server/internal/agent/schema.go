package agent

import (
	"fmt"
	"math"
	"reflect"
	"regexp"
	"strings"
)

// ValidateJSONSchema validates raw input against a zero-dependency JSONSchema definition.
func ValidateJSONSchema(schema JSONSchema, raw any) ValidationResult {
	if raw == nil {
		raw = map[string]any{}
	}
	var issues []ValidationIssue
	validateNode(&schema, raw, "$", &issues)

	if len(issues) > 0 {
		parts := make([]string, 0, len(issues))
		for _, iss := range issues {
			parts = append(parts, fmt.Sprintf("%s: %s", iss.Path, iss.Message))
		}
		return ValidationResult{
			OK:      false,
			Errors:  issues,
			Message: strings.Join(parts, "; "),
		}
	}

	obj, ok := raw.(map[string]any)
	if !ok {
		return ValidationResult{
			OK:      false,
			Errors:  []ValidationIssue{{Path: "$", Message: "Expected a JSON object"}},
			Message: "$: Expected a JSON object",
		}
	}
	return ValidationResult{
		OK:    true,
		Value: obj,
	}
}

func validateNode(schema *JSONSchema, value any, path string, issues *[]ValidationIssue) {
	if schema == nil {
		return
	}

	// Enum check
	if len(schema.Enum) > 0 {
		matched := false
		for _, candidate := range schema.Enum {
			if jsonValuesEqual(candidate, value) {
				matched = true
				break
			}
		}
		if !matched {
			*issues = append(*issues, ValidationIssue{
				Path:    path,
				Message: fmt.Sprintf("Value must be one of %v", schema.Enum),
			})
			return
		}
	}

	switch schema.Type {
	case "object":
		obj, ok := value.(map[string]any)
		if !ok || obj == nil {
			*issues = append(*issues, ValidationIssue{Path: path, Message: "Expected object"})
			return
		}
		for _, reqKey := range schema.Required {
			v, exists := obj[reqKey]
			if !exists || v == nil {
				*issues = append(*issues, ValidationIssue{
					Path:    path + "." + reqKey,
					Message: "Required field is missing",
				})
			}
		}
		if schema.AdditionalProperties != nil && !*schema.AdditionalProperties {
			for key := range obj {
				if _, allowed := schema.Properties[key]; !allowed {
					*issues = append(*issues, ValidationIssue{
						Path:    path + "." + key,
						Message: fmt.Sprintf("Unknown property %q is not allowed", key),
					})
				}
			}
		}
		for key, propSchema := range schema.Properties {
			val, exists := obj[key]
			if !exists || val == nil {
				continue
			}
			validateNode(propSchema, val, path+"."+key, issues)
		}

	case "string":
		str, ok := value.(string)
		if !ok {
			*issues = append(*issues, ValidationIssue{Path: path, Message: "Expected string"})
			return
		}
		runeLen := len([]rune(str))
		if schema.MinLength != nil && runeLen < *schema.MinLength {
			*issues = append(*issues, ValidationIssue{
				Path:    path,
				Message: fmt.Sprintf("String length must be >= %d", *schema.MinLength),
			})
		}
		if schema.MaxLength != nil && runeLen > *schema.MaxLength {
			*issues = append(*issues, ValidationIssue{
				Path:    path,
				Message: fmt.Sprintf("String length must be <= %d", *schema.MaxLength),
			})
		}
		if schema.Pattern != "" {
			re, err := regexp.Compile(schema.Pattern)
			if err == nil && !re.MatchString(str) {
				*issues = append(*issues, ValidationIssue{
					Path:    path,
					Message: fmt.Sprintf("String does not match pattern %s", schema.Pattern),
				})
			}
		}

	case "number", "integer":
		num, ok := toFloat64(value)
		if !ok || math.IsNaN(num) || math.IsInf(num, 0) {
			*issues = append(*issues, ValidationIssue{Path: path, Message: fmt.Sprintf("Expected %s", schema.Type)})
			return
		}
		if schema.Type == "integer" && math.Trunc(num) != num {
			*issues = append(*issues, ValidationIssue{Path: path, Message: "Expected integer"})
			return
		}
		if schema.Minimum != nil && num < *schema.Minimum {
			*issues = append(*issues, ValidationIssue{
				Path:    path,
				Message: fmt.Sprintf("Value must be >= %v", *schema.Minimum),
			})
		}
		if schema.Maximum != nil && num > *schema.Maximum {
			*issues = append(*issues, ValidationIssue{
				Path:    path,
				Message: fmt.Sprintf("Value must be <= %v", *schema.Maximum),
			})
		}

	case "boolean":
		if _, ok := value.(bool); !ok {
			*issues = append(*issues, ValidationIssue{Path: path, Message: "Expected boolean"})
		}

	case "array":
		slice, ok := toAnySlice(value)
		if !ok {
			*issues = append(*issues, ValidationIssue{Path: path, Message: "Expected array"})
			return
		}
		if schema.MinItems != nil && len(slice) < *schema.MinItems {
			*issues = append(*issues, ValidationIssue{
				Path:    path,
				Message: fmt.Sprintf("Array length must be >= %d", *schema.MinItems),
			})
		}
		if schema.MaxItems != nil && len(slice) > *schema.MaxItems {
			*issues = append(*issues, ValidationIssue{
				Path:    path,
				Message: fmt.Sprintf("Array length must be <= %d", *schema.MaxItems),
			})
		}
		if schema.Items != nil {
			for i, item := range slice {
				validateNode(schema.Items, item, fmt.Sprintf("%s[%d]", path, i), issues)
			}
		}

	case "null":
		if value != nil {
			*issues = append(*issues, ValidationIssue{Path: path, Message: "Expected null"})
		}
	}
}

func toFloat64(v any) (float64, bool) {
	switch n := v.(type) {
	case float64:
		return n, true
	case float32:
		return float64(n), true
	case int:
		return float64(n), true
	case int64:
		return float64(n), true
	case int32:
		return float64(n), true
	case uint:
		return float64(n), true
	case uint64:
		return float64(n), true
	default:
		return 0, false
	}
}

func toAnySlice(v any) ([]any, bool) {
	if s, ok := v.([]any); ok {
		return s, true
	}
	rv := reflect.ValueOf(v)
	if !rv.IsValid() || rv.Kind() != reflect.Slice {
		return nil, false
	}
	out := make([]any, rv.Len())
	for i := 0; i < rv.Len(); i++ {
		out[i] = rv.Index(i).Interface()
	}
	return out, true
}

func jsonValuesEqual(a, b any) bool {
	if fa, okA := toFloat64(a); okA {
		if fb, okB := toFloat64(b); okB {
			return fa == fb
		}
	}
	return reflect.DeepEqual(a, b)
}
