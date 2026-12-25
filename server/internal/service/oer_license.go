package service

import (
	"encoding/json"
	"fmt"
	"regexp"
	"strconv"
	"strings"
)

var approvedOERLicenses = []string{
	"MIT",
	"Apache-2.0",
	"CC-BY-4.0",
	"BSD-3-Clause",
	"CC0-1.0",
}

var blockedOERSourcePatterns = []*regexp.Regexp{
	regexp.MustCompile(`(?i)c-?eval`),
	regexp.MustCompile(`(?i)cmmlu`),
	regexp.MustCompile(`(?i)hkust-nlp/ceval`),
	regexp.MustCompile(`(?i)haonan-li/cmmlu`),
}

var blockedOERLicensePatterns = []*regexp.Regexp{
	regexp.MustCompile(`(?i)NC`),
	regexp.MustCompile(`(?i)AGPL`),
	regexp.MustCompile(`(?i)GPL`),
	regexp.MustCompile(`(?i)LGPL`),
	regexp.MustCompile(`(?i)PROPRIETARY`),
	regexp.MustCompile(`(?i)ALL[\s_-]*RIGHTS[\s_-]*RESERVED`),
}

type OERLicenseCheckInput struct {
	Name           string
	RepoURL        string
	CodeLicense    string
	ContentLicense string
}

type OERLicenseCheckResult struct {
	Allowed                  bool
	NormalizedContentLicense string
	Reason                   string
}

// ValidateOERSourceLicense mirrors src/shared/oer-license.ts compliance rules.
func ValidateOERSourceLicense(input OERLicenseCheckInput) OERLicenseCheckResult {
	name := strings.TrimSpace(input.Name)
	repoURL := strings.TrimSpace(input.RepoURL)
	contentLicense := strings.TrimSpace(input.ContentLicense)
	upperContent := strings.ToUpper(contentLicense)

	for _, pat := range blockedOERSourcePatterns {
		if pat.MatchString(name) || pat.MatchString(repoURL) {
			label := name
			if label == "" {
				label = repoURL
			}
			norm := contentLicense
			if norm == "" {
				norm = "UNKNOWN"
			}
			return OERLicenseCheckResult{
				Allowed:                  false,
				NormalizedContentLicense: norm,
				Reason:                   fmt.Sprintf(`Dataset "%s" is on the compliance blocklist (non-commercial CC-BY-NC-SA 4.0 content is prohibited for commercial K12 deployment).`, label),
			}
		}
	}

	if contentLicense == "" {
		return OERLicenseCheckResult{
			Allowed:                  false,
			NormalizedContentLicense: "UNKNOWN",
			Reason:                   "Dataset contentLicense is required and must be verified independently of repository codeLicense.",
		}
	}

	for _, pat := range blockedOERLicensePatterns {
		if pat.MatchString(contentLicense) {
			return OERLicenseCheckResult{
				Allowed:                  false,
				NormalizedContentLicense: contentLicense,
				Reason:                   fmt.Sprintf(`Content license "%s" is prohibited (non-commercial or copyleft). Only MIT, Apache-2.0, CC-BY-4.0, BSD-3-Clause, or CC0-1.0 are allowed.`, contentLicense),
			}
		}
	}

	for _, approved := range approvedOERLicenses {
		if strings.ToUpper(approved) == upperContent {
			return OERLicenseCheckResult{
				Allowed:                  true,
				NormalizedContentLicense: approved,
				Reason:                   "Approved commercial-friendly OER content license.",
			}
		}
	}

	return OERLicenseCheckResult{
		Allowed:                  false,
		NormalizedContentLicense: contentLicense,
		Reason:                   fmt.Sprintf(`Content license "%s" is not in the approved OER allowlist (%s).`, contentLicense, strings.Join(approvedOERLicenses, ", ")),
	}
}

type NormalizedOERQuestion struct {
	ExternalID           string
	SubjectCode          string
	Difficulty           string
	QuestionText         string
	Options              []string
	AnswerKey            string
	Explanation          string
	KnowledgePointRoutes []string
	Locale               string
}

func normalizeTalDifficulty(raw any) string {
	switch v := raw.(type) {
	case string:
		s := strings.TrimSpace(strings.ToLower(v))
		if s == "easy" || s == "medium" || s == "hard" {
			return s
		}
		if f, err := strconv.ParseFloat(s, 64); err == nil {
			if f <= 1 {
				return "easy"
			}
			if f >= 3 {
				return "hard"
			}
			return "medium"
		}
	case float64:
		if v <= 1 {
			return "easy"
		}
		if v >= 3 {
			return "hard"
		}
	}
	return "medium"
}

// ParseTalScq5kRecord parses a flexible OER record JSON map into NormalizedOERQuestion.
func ParseTalScq5kRecord(raw map[string]any, index int) *NormalizedOERQuestion {
	if raw == nil {
		return nil
	}
	getStr := func(keys ...string) string {
		for _, k := range keys {
			if val, ok := raw[k]; ok && val != nil {
				switch s := val.(type) {
				case string:
					if strings.TrimSpace(s) != "" {
						return strings.TrimSpace(s)
					}
				case float64:
					return strconv.FormatFloat(s, 'f', -1, 64)
				}
			}
		}
		return ""
	}

	questionText := getStr("problem", "questionText")
	if questionText == "" {
		return nil
	}

	options := make([]string, 0)
	if optList, ok := raw["options"].([]any); ok && len(optList) > 0 {
		for _, item := range optList {
			s := strings.TrimSpace(fmt.Sprintf("%v", item))
			if s != "" {
				options = append(options, s)
			}
		}
	} else if aol, ok := raw["answer_option_list"].([]any); ok && len(aol) > 0 {
		if firstGroup, ok := aol[0].([]any); ok {
			for _, entry := range firstGroup {
				if m, ok := entry.(map[string]any); ok {
					aoVal := strings.TrimSpace(fmt.Sprintf("%v", m["aoVal"]))
					if m["aoVal"] == nil {
						aoVal = ""
					}
					content := strings.TrimSpace(fmt.Sprintf("%v", m["content"]))
					if m["content"] == nil {
						content = ""
					}
					if aoVal != "" {
						options = append(options, aoVal+". "+content)
					} else if content != "" {
						options = append(options, content)
					}
				}
			}
		} else {
			for _, item := range aol {
				s := strings.TrimSpace(fmt.Sprintf("%v", item))
				if s != "" {
					options = append(options, s)
				}
			}
		}
	}

	answerKey := getStr("answer_value", "answerKey")
	explanation := ""
	if analysisList, ok := raw["answer_analysis"].([]any); ok && len(analysisList) > 0 {
		parts := make([]string, 0, len(analysisList))
		for _, item := range analysisList {
			s := strings.TrimSpace(fmt.Sprintf("%v", item))
			if s != "" {
				parts = append(parts, s)
			}
		}
		explanation = strings.Join(parts, "\n")
	} else {
		explanation = getStr("explanation")
	}

	routes := make([]string, 0)
	if rList, ok := raw["knowledge_point_routes"].([]any); ok {
		for _, item := range rList {
			s := strings.TrimSpace(fmt.Sprintf("%v", item))
			if s != "" {
				routes = append(routes, s)
			}
		}
	}

	extID := getStr("qid")
	if extID == "" {
		extID = fmt.Sprintf("TAL-%d", index+1)
	}
	subj := getStr("subjectCode")
	if subj == "" {
		subj = "math"
	}
	locale := "zh-CN"
	if getStr("locale") == "en" {
		locale = "en"
	}

	return &NormalizedOERQuestion{
		ExternalID:           extID,
		SubjectCode:          subj,
		Difficulty:           normalizeTalDifficulty(raw["difficulty"]),
		QuestionText:         questionText,
		Options:              options,
		AnswerKey:            answerKey,
		Explanation:          explanation,
		KnowledgePointRoutes: routes,
		Locale:               locale,
	}
}

// ParseRawJSONMap decodes a json.RawMessage into a map[string]any.
func ParseRawJSONMap(raw json.RawMessage) map[string]any {
	var m map[string]any
	if err := json.Unmarshal(raw, &m); err != nil {
		return nil
	}
	return m
}
