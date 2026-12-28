package agent

import (
	"encoding/json"
	"fmt"
	"strings"

	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
	"github.com/jiangfengwhu/TriEduOS/server/internal/textutil"
)

const (
	// DefaultMaxRunCitations 限制单次 Agent 运行返回的结构化引用胶囊数量，避免界面信息过载。
	DefaultMaxRunCitations = 12
	maxCitationSnippetRune = 160
	maxCitationLabelRune   = 80
)

// ResolveCitationTargetTab 根据用户角色与引用实体类型返回合法的 Looseleaf 目标页签。
func ResolveCitationTargetTab(role, entityType string) string {
	return resolveCitationTargetTab(role, entityType)
}

// resolveCitationTargetTab 根据用户角色与引用实体类型返回合法的 Looseleaf 目标页签。
func resolveCitationTargetTab(role, entityType string) string {
	r := strings.ToLower(strings.TrimSpace(role))
	et := strings.ToLower(strings.TrimSpace(entityType))

	switch r {
	case "student":
		switch et {
		case "textbook", "chapter", "courseware":
			return "textbooks"
		case "assignment", "submission":
			return "assignments"
		case "mistake":
			return "mistakes"
		case "knowledge_node":
			return "knowledge-graph"
		case "announcement", "timetable":
			return "schedule"
		case "socratic", "tutor":
			return "tutor"
		default:
			return "overview"
		}
	case "parent":
		switch et {
		case "announcement", "timetable":
			return "timetable"
		case "weekly_report":
			return "weekly-report"
		case "message":
			return "messages"
		default:
			return "overview"
		}
	default: // teacher / admin
		switch et {
		case "textbook", "chapter", "courseware", "lesson_plan":
			return "lesson-prep"
		case "assignment", "submission", "mistake", "knowledge_node":
			return "assignments"
		case "gradebook":
			return "gradebook"
		case "student", "class", "class_qa":
			return "classes"
		case "announcement", "message":
			return "messages"
		case "timetable", "leave_request":
			return "timetable"
		default:
			return "overview"
		}
	}
}

// sanitizeCitationText 对引用文案执行敏感信息脱敏（手机号、邮箱、身份证号、密钥等）。
func sanitizeCitationText(raw string, maxRunes int) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	redacted := observability.RedactString(trimmed, observability.DefaultMaxMsgBytes)
	regexPII := service.NewPIISanitizer()
	masked := regexPII.Mask(redacted)
	if maxRunes > 0 {
		masked = textutil.TruncateRunes(masked, maxRunes)
	}
	return strings.TrimSpace(masked)
}

// normalizeCitation 清洗并补齐单条结构化引用字段。
func normalizeCitation(c CitationItem, toolName string) (CitationItem, bool) {
	c.EntityType = strings.ToLower(strings.TrimSpace(c.EntityType))
	c.EntityID = strings.TrimSpace(c.EntityID)
	c.Label = sanitizeCitationText(c.Label, maxCitationLabelRune)
	c.Sublabel = sanitizeCitationText(c.Sublabel, maxCitationLabelRune)
	c.Snippet = sanitizeCitationText(c.Snippet, maxCitationSnippetRune)
	c.TargetTab = strings.TrimSpace(c.TargetTab)
	c.TargetSubtab = strings.TrimSpace(c.TargetSubtab)
	c.ClassID = strings.TrimSpace(c.ClassID)
	c.StudentID = strings.TrimSpace(c.StudentID)
	c.AssignmentID = strings.TrimSpace(c.AssignmentID)
	c.TextbookID = strings.TrimSpace(c.TextbookID)
	c.ChapterID = strings.TrimSpace(c.ChapterID)
	if strings.TrimSpace(c.ToolName) == "" {
		c.ToolName = strings.TrimSpace(toolName)
	}
	if c.PageNumber != nil && *c.PageNumber <= 0 {
		c.PageNumber = nil
	}

	if c.EntityType == "" || c.EntityID == "" || c.Label == "" {
		return CitationItem{}, false
	}
	if strings.TrimSpace(c.CitationID) == "" {
		c.CitationID = fmt.Sprintf("cit_%s_%s", c.EntityType, c.EntityID)
	}
	return c, true
}

func citationStableKey(c CitationItem) string {
	return strings.ToLower(strings.TrimSpace(c.EntityType)) + "::" + strings.TrimSpace(c.EntityID)
}

// mergeCitationFields 用后续更丰富的元数据补齐已存在的去重引用条目。
func mergeCitationFields(dst, src CitationItem) CitationItem {
	if dst.Sublabel == "" && src.Sublabel != "" {
		dst.Sublabel = src.Sublabel
	}
	if dst.Snippet == "" && src.Snippet != "" {
		dst.Snippet = src.Snippet
	}
	if dst.TargetTab == "" && src.TargetTab != "" {
		dst.TargetTab = src.TargetTab
	}
	if dst.TargetSubtab == "" && src.TargetSubtab != "" {
		dst.TargetSubtab = src.TargetSubtab
	}
	if dst.PageNumber == nil && src.PageNumber != nil {
		p := *src.PageNumber
		dst.PageNumber = &p
	}
	if dst.ClassID == "" && src.ClassID != "" {
		dst.ClassID = src.ClassID
	}
	if dst.StudentID == "" && src.StudentID != "" {
		dst.StudentID = src.StudentID
	}
	if dst.AssignmentID == "" && src.AssignmentID != "" {
		dst.AssignmentID = src.AssignmentID
	}
	if dst.TextbookID == "" && src.TextbookID != "" {
		dst.TextbookID = src.TextbookID
	}
	if dst.ChapterID == "" && src.ChapterID != "" {
		dst.ChapterID = src.ChapterID
	}
	if dst.ToolName == "" && src.ToolName != "" {
		dst.ToolName = src.ToolName
	}
	return dst
}

// dedupeAndCapCitations 按 entityType + entityId 去重、清洗并截断至最大展示条数。
// 始终返回非 nil 切片，保证 JSON 序列化为 [] 而非 null。
func dedupeAndCapCitations(limit int, lists ...[]CitationItem) []CitationItem {
	if limit <= 0 {
		limit = DefaultMaxRunCitations
	}
	out := make([]CitationItem, 0)
	indexByKey := make(map[string]int)

	for _, list := range lists {
		for _, raw := range list {
			norm, ok := normalizeCitation(raw, raw.ToolName)
			if !ok {
				continue
			}
			key := citationStableKey(norm)
			if idx, exists := indexByKey[key]; exists {
				out[idx] = mergeCitationFields(out[idx], norm)
				continue
			}
			if len(out) >= limit {
				continue
			}
			indexByKey[key] = len(out)
			out = append(out, norm)
		}
	}
	return out
}

// extractCitationsFromStepPayload 从 agent_run_steps.payload_json 解析结构化 citations。
func extractCitationsFromStepPayload(payload map[string]any) []CitationItem {
	if len(payload) == 0 {
		return nil
	}
	raw, ok := payload["citations"]
	if !ok || raw == nil {
		return nil
	}
	b, err := json.Marshal(raw)
	if err != nil {
		return nil
	}
	var parsed []CitationItem
	if err := json.Unmarshal(b, &parsed); err != nil {
		return nil
	}
	return dedupeAndCapCitations(DefaultMaxRunCitations, parsed)
}
