package agent

import (
	"cmp"
	"encoding/json"
	"fmt"
	"math"
	"slices"
	"strings"

	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

const (
	DefaultResultCardSchemaVersion = "1.0"
	MaxUIPayloadBytes              = 64 * 1024

	UIComponentTimetableConflictPreview = "timetable_conflict_preview"
	UIComponentKnowledgeGraphMini       = "knowledge_graph_mini"
	UIComponentApprovalAndReminderList  = "approval_and_reminder_list"
	UIComponentGradebookDistribution    = "gradebook_distribution_chart"
	UIComponentPracticeAndMistake       = "practice_and_mistake_interactive"
	UIComponentAssignmentGrading        = "assignment_grading_list"

	maxPayloadTimetableSlots     = 40
	maxPayloadTimetableConflicts = 24
	maxPayloadKnowledgeNodes     = 24
	maxPayloadKnowledgeEdges     = 48
	maxPayloadLeaveItems         = 15
	maxPayloadAnnouncementItems  = 15
	maxPayloadAtRiskStudents     = 15
	maxPayloadWeakPoints         = 10
	maxPayloadPracticeQuestions  = 10
	maxPayloadMistakeItems       = 15
	maxPayloadSubmissionItems    = 30
)

// GenerativeUIArtifact encapsulates the structured UI contract produced by a payload builder.
type GenerativeUIArtifact struct {
	SchemaVersion string
	UIComponent   string
	UIPayload     map[string]any
	Actions       []ResultCardAction
	FollowUpChips []ResultCardFollowUpChip
	ConflictCount int
}

var sensitivePayloadKeySubstrings = []string{
	"apikey",
	"api_key",
	"secret",
	"password",
	"passwd",
	"authorization",
	"cookie",
	"credential",
	"privatekey",
	"private_key",
	"accesstoken",
	"access_token",
	"refreshtoken",
	"refresh_token",
}

func isSensitivePayloadKey(key string) bool {
	lower := strings.ToLower(strings.TrimSpace(key))
	if lower == "" {
		return false
	}
	for _, sub := range sensitivePayloadKeySubstrings {
		if strings.Contains(lower, sub) {
			return true
		}
	}
	return false
}

func sanitizeValue(v any, depth int) any {
	if depth > 8 || v == nil {
		return nil
	}
	switch val := v.(type) {
	case map[string]any:
		out := make(map[string]any, len(val))
		for k, inner := range val {
			if isSensitivePayloadKey(k) {
				continue
			}
			out[k] = sanitizeValue(inner, depth+1)
		}
		return out
	case []any:
		out := make([]any, 0, len(val))
		for _, item := range val {
			out = append(out, sanitizeValue(item, depth+1))
		}
		return out
	case []map[string]any:
		out := make([]map[string]any, 0, len(val))
		for _, item := range val {
			if cleaned, ok := sanitizeValue(item, depth+1).(map[string]any); ok {
				out = append(out, cleaned)
			}
		}
		return out
	default:
		return v
	}
}

// SanitizeUIPayload removes sensitive credential keys and enforces the 64 KB serialized payload cap.
func SanitizeUIPayload(payload map[string]any) map[string]any {
	if len(payload) == 0 {
		return nil
	}
	rawBytes, err := json.Marshal(payload)
	if err != nil {
		return nil
	}
	var normalized map[string]any
	if err := json.Unmarshal(rawBytes, &normalized); err != nil || len(normalized) == 0 {
		return nil
	}
	cleaned, _ := sanitizeValue(normalized, 0).(map[string]any)
	if len(cleaned) == 0 {
		return nil
	}

	b, err := json.Marshal(cleaned)
	if err != nil {
		return nil
	}
	if len(b) <= MaxUIPayloadBytes {
		return cleaned
	}

	// Trim large top-level slices iteratively before falling back to a minimal truncated summary.
	trimmed := make(map[string]any, len(cleaned)+1)
	for k, v := range cleaned {
		switch s := v.(type) {
		case []any:
			if len(s) > 8 {
				trimmed[k] = s[:8]
			} else {
				trimmed[k] = s
			}
		case []map[string]any:
			if len(s) > 8 {
				trimmed[k] = s[:8]
			} else {
				trimmed[k] = s
			}
		default:
			trimmed[k] = v
		}
	}
	trimmed["truncated"] = true
	if tb, tErr := json.Marshal(trimmed); tErr == nil && len(tb) <= MaxUIPayloadBytes {
		return trimmed
	}

	return map[string]any{
		"truncated": true,
		"reason":    "payload_size_limit_exceeded",
	}
}

// BuildTimetableConflictPayload reuses service.DetectBatchTimetableConflicts to construct
// a structured day-grouped preview and 3D conflict breakdown for get_timetable.
func BuildTimetableConflictPayload(slots []repository.TimetableSlot, userRole string) GenerativeUIArtifact {
	slotLikes := make([]service.TimetableSlotLike, 0, len(slots))
	slotByID := make(map[string]repository.TimetableSlot, len(slots))
	for i, s := range slots {
		id := s.ID
		if id == "" {
			id = fmt.Sprintf("slot_%d", i)
		}
		slotByID[id] = s
		slotLikes = append(slotLikes, service.TimetableSlotLike{
			ID:            id,
			ClassID:       s.ClassID,
			ClassName:     s.ClassName,
			TeacherUserID: s.TeacherUserID,
			TeacherName:   s.TeacherName,
			DayOfWeek:     s.DayOfWeek,
			StartTime:     s.StartTime,
			EndTime:       s.EndTime,
			Subject:       s.Subject,
			Room:          s.Room,
		})
	}

	conflicts := service.DetectBatchTimetableConflicts(slotLikes, nil)
	conflictSlotSet := make(map[string]bool)
	conflictsByType := map[string][]map[string]any{
		"class":   {},
		"teacher": {},
		"room":    {},
	}

	conflictsTruncated := false
	for idx, c := range conflicts {
		if c.ConflictingSlotID != "" {
			conflictSlotSet[c.ConflictingSlotID] = true
		}
		// Mark any slot matching the conflicting entity and overlapping window.
		for id, s := range slotByID {
			if s.DayOfWeek != c.DayOfWeek {
				continue
			}
			if !service.TimesOverlap(s.StartTime, s.EndTime, c.StartTime, c.EndTime) {
				continue
			}
			if (c.Type == "class" && s.ClassID == c.EntityID) ||
				(c.Type == "teacher" && s.TeacherUserID == c.EntityID) ||
				(c.Type == "room" && strings.EqualFold(strings.TrimSpace(s.Room), strings.TrimSpace(c.EntityID))) {
				conflictSlotSet[id] = true
			}
		}
		if idx >= maxPayloadTimetableConflicts {
			conflictsTruncated = true
			continue
		}
		entry := map[string]any{
			"type":               c.Type,
			"dayOfWeek":          c.DayOfWeek,
			"startTime":          c.StartTime,
			"endTime":            c.EndTime,
			"entityId":           c.EntityID,
			"entityLabel":        c.EntityLabel,
			"conflictingSlotId":  c.ConflictingSlotID,
			"conflictingSubject": c.ConflictingSubject,
			"conflictingClassId": c.ConflictingClassID,
			"message":            c.Message,
		}
		if _, ok := conflictsByType[c.Type]; !ok {
			conflictsByType[c.Type] = []map[string]any{}
		}
		conflictsByType[c.Type] = append(conflictsByType[c.Type], entry)
	}

	conflictingSlotIDs := make([]string, 0, len(conflictSlotSet))
	for id := range conflictSlotSet {
		conflictingSlotIDs = append(conflictingSlotIDs, id)
	}
	slices.Sort(conflictingSlotIDs)

	// Group slots by day of week (sorted by DayOrder and StartTime)
	slotsTruncated := false
	displaySlots := slots
	if len(displaySlots) > maxPayloadTimetableSlots {
		displaySlots = displaySlots[:maxPayloadTimetableSlots]
		slotsTruncated = true
	}

	dayBuckets := make(map[string][]map[string]any)
	for i, s := range displaySlots {
		id := s.ID
		if id == "" {
			id = fmt.Sprintf("slot_%d", i)
		}
		day := s.DayOfWeek
		if day == "" {
			day = "Mon"
		}
		dayBuckets[day] = append(dayBuckets[day], map[string]any{
			"id":          id,
			"classId":     s.ClassID,
			"className":   s.ClassName,
			"dayOfWeek":   day,
			"periodLabel": s.PeriodLabel,
			"startTime":   s.StartTime,
			"endTime":     s.EndTime,
			"subject":     s.Subject,
			"teacherName": s.TeacherName,
			"room":        s.Room,
			"hasConflict": conflictSlotSet[id],
		})
	}

	dayKeys := make([]string, 0, len(dayBuckets))
	for d := range dayBuckets {
		dayKeys = append(dayKeys, d)
	}
	slices.SortFunc(dayKeys, func(a, b string) int {
		return cmp.Compare(service.DayOrder(a), service.DayOrder(b))
	})

	days := make([]map[string]any, 0, len(dayKeys))
	for _, d := range dayKeys {
		list := dayBuckets[d]
		slices.SortFunc(list, func(a, b map[string]any) int {
			return cmp.Compare(
				service.ParseTimeToMinutes(mapStr(a, "startTime")),
				service.ParseTimeToMinutes(mapStr(b, "startTime")),
			)
		})
		days = append(days, map[string]any{
			"dayOfWeek": d,
			"slots":     list,
		})
	}

	actions := make([]ResultCardAction, 0, 2)
	if userRole == "teacher" || userRole == "admin" {
		actions = append(actions, ResultCardAction{
			ID:      "open-timetable-admin",
			Label:   "打开课表管理",
			Kind:    "navigate",
			Variant: "secondary",
			Payload: map[string]any{"tab": "classes", "subtab": "timetable"},
		})
		if len(conflicts) > 0 {
			actions = append(actions, ResultCardAction{
				ID:      "suggest-timetable-fix",
				Label:   "生成调课建议",
				Kind:    "prompt",
				Variant: "primary",
				Payload: map[string]any{
					"prompt": fmt.Sprintf("当前课表存在 %d 处时间冲突，请帮我分析冲突原因并给出可行的调课方案。", len(conflicts)),
				},
			})
		}
	}

	chips := []ResultCardFollowUpChip{
		{ID: "tt-check-conflicts", Label: "按教室排查冲突", Prompt: "请帮我按教室维度检查本周课表是否存在重叠排课。"},
	}
	if len(conflicts) > 0 {
		chips = append(chips, ResultCardFollowUpChip{
			ID:     "tt-resolve",
			Label:  "推荐无冲突调课方案",
			Prompt: "请针对以上课表冲突，给出优先保证主科连堂且无教师冲突的调课建议。",
		})
	} else {
		chips = append(chips, ResultCardFollowUpChip{
			ID:     "tt-load",
			Label:  "统计各学科课时分布",
			Prompt: "请统计这份课表中各学科的周课时分布，并检查是否均衡。",
		})
	}

	return GenerativeUIArtifact{
		SchemaVersion: DefaultResultCardSchemaVersion,
		UIComponent:   UIComponentTimetableConflictPreview,
		ConflictCount: len(conflicts),
		UIPayload: map[string]any{
			"totalSlots":         len(slots),
			"conflictCount":      len(conflicts),
			"conflictsByType":    conflictsByType,
			"conflictingSlotIds": conflictingSlotIDs,
			"days":               days,
			"truncated":          slotsTruncated || conflictsTruncated,
		},
		Actions:       actions,
		FollowUpChips: chips,
	}
}

// convertStructOrMap normalizes either a Go struct (via JSON roundtrip) or a map[string]any.
func convertStructOrMap(v any) (map[string]any, bool) {
	if m, ok := v.(map[string]any); ok {
		return m, true
	}
	b, err := json.Marshal(v)
	if err != nil {
		return nil, false
	}
	var out map[string]any
	if err := json.Unmarshal(b, &out); err != nil {
		return nil, false
	}
	return out, true
}

// BuildKnowledgeGraphMiniPayload builds the knowledge_graph_mini UI payload including
// nodes, prerequisite edges, weakPrerequisites, and role-aware actions.
func BuildKnowledgeGraphMiniPayload(
	studentID, studentName, subjectCode string,
	graph map[string]any,
	userRole string,
) GenerativeUIArtifact {
	rawNodes, _ := toAnySlice(graph["nodes"])
	type kgNode struct {
		id           string
		nameZh       string
		subjectZh    string
		pKnow        float64
		masteryBand  string
		mistakeCount int
		attempts     int
	}

	parsedNodes := make([]kgNode, 0, len(rawNodes))
	masteredCount, developingCount, weakCount := 0, 0, 0
	sumPKnow := 0.0

	for _, rn := range rawNodes {
		m, ok := convertStructOrMap(rn)
		if !ok {
			continue
		}
		pk, _ := toFloat64(m["pKnow"])
		band := mapStr(m, "masteryBand")
		if band == "" {
			switch {
			case pk >= 0.8:
				band = "mastered"
			case pk >= 0.5:
				band = "developing"
			default:
				band = "weak"
			}
		}
		switch band {
		case "mastered":
			masteredCount++
		case "developing":
			developingCount++
		default:
			weakCount++
		}
		sumPKnow += pk
		parsedNodes = append(parsedNodes, kgNode{
			id:           mapStr(m, "id"),
			nameZh:       mapStr(m, "nameZh"),
			subjectZh:    mapStr(m, "subjectZh"),
			pKnow:        math.Round(pk*1000) / 1000,
			masteryBand:  band,
			mistakeCount: mapInt(m, "mistakeCount"),
			attempts:     mapInt(m, "attempts"),
		})
	}

	// Sort weakest-first so mini-view prioritizes actionable weak nodes
	slices.SortFunc(parsedNodes, func(a, b kgNode) int {
		return cmp.Compare(a.pKnow, b.pKnow)
	})

	avgPKnow := 0.0
	if len(parsedNodes) > 0 {
		avgPKnow = math.Round((sumPKnow/float64(len(parsedNodes)))*1000) / 1000
	}

	nodesTruncated := false
	displayNodes := parsedNodes
	if len(displayNodes) > maxPayloadKnowledgeNodes {
		displayNodes = displayNodes[:maxPayloadKnowledgeNodes]
		nodesTruncated = true
	}

	includedNodeIDs := make(map[string]bool, len(displayNodes))
	payloadNodes := make([]map[string]any, 0, len(displayNodes))
	for _, n := range displayNodes {
		if n.id != "" {
			includedNodeIDs[n.id] = true
		}
		payloadNodes = append(payloadNodes, map[string]any{
			"id":           n.id,
			"nameZh":       n.nameZh,
			"subjectZh":    n.subjectZh,
			"pKnow":        n.pKnow,
			"masteryBand":  n.masteryBand,
			"mistakeCount": n.mistakeCount,
			"attempts":     n.attempts,
		})
	}

	rawEdges, _ := toAnySlice(graph["edges"])
	payloadEdges := make([]map[string]any, 0, len(rawEdges))
	edgesTruncated := false
	for _, re := range rawEdges {
		m, ok := convertStructOrMap(re)
		if !ok {
			continue
		}
		src := mapStr(m, "sourceNodeId")
		dst := mapStr(m, "targetNodeId")
		if src == "" || dst == "" {
			continue
		}
		if len(includedNodeIDs) > 0 && !includedNodeIDs[src] && !includedNodeIDs[dst] {
			continue
		}
		if len(payloadEdges) >= maxPayloadKnowledgeEdges {
			edgesTruncated = true
			break
		}
		rel := mapStr(m, "relationType")
		if rel == "" {
			rel = "prerequisite"
		}
		payloadEdges = append(payloadEdges, map[string]any{
			"sourceNodeId": src,
			"targetNodeId": dst,
			"relationType": rel,
		})
	}

	weakPrereqs := make(map[string][]string)
	if wpMap, ok := graph["weakPrerequisites"].(map[string][]string); ok {
		for k, v := range wpMap {
			if len(includedNodeIDs) == 0 || includedNodeIDs[k] {
				weakPrereqs[k] = v
			}
		}
	} else if wpAny, ok := graph["weakPrerequisites"].(map[string]any); ok {
		for k, v := range wpAny {
			if len(includedNodeIDs) > 0 && !includedNodeIDs[k] {
				continue
			}
			if list, ok := toAnySlice(v); ok {
				ids := make([]string, 0, len(list))
				for _, item := range list {
					if s, ok := item.(string); ok && s != "" {
						ids = append(ids, s)
					}
				}
				if len(ids) > 0 {
					weakPrereqs[k] = ids
				}
			}
		}
	}

	// Strictly role-aware actions: student-only tools are ONLY emitted when userRole == "student".
	actions := make([]ResultCardAction, 0, 2)
	var targetWeak *kgNode
	for i := range parsedNodes {
		if parsedNodes[i].masteryBand == "weak" {
			targetWeak = &parsedNodes[i]
			break
		}
	}
	if targetWeak == nil && len(parsedNodes) > 0 {
		targetWeak = &parsedNodes[0]
	}

	if userRole == "student" && targetWeak != nil {
		actions = append(actions,
			ResultCardAction{
				ID:      "kg-generate-practice",
				Label:   fmt.Sprintf("一键练题：%s", truncateRunes(targetWeak.nameZh, 12)),
				Kind:    "invoke_tool",
				Variant: "primary",
				Payload: map[string]any{
					"toolName": "generate_weak_point_practice",
					"args": map[string]any{
						"subject":        fallbackText(targetWeak.subjectZh, subjectCode),
						"knowledgePoint": targetWeak.nameZh,
						"questionCount":  3,
					},
				},
			},
			ResultCardAction{
				ID:      "kg-socratic-tutor",
				Label:   "苏格拉底辅导",
				Kind:    "invoke_tool",
				Variant: "secondary",
				Payload: map[string]any{
					"toolName": "start_or_resume_socratic_tutor",
					"args": map[string]any{
						"subject":        fallbackText(targetWeak.subjectZh, subjectCode),
						"knowledgePoint": targetWeak.nameZh,
					},
				},
			},
		)
	} else if targetWeak != nil {
		// Read-only follow-up prompt for teacher/parent/admin (never expose student-only tools)
		actions = append(actions, ResultCardAction{
			ID:      "kg-study-advice",
			Label:   "生成补弱建议",
			Kind:    "prompt",
			Variant: "secondary",
			Payload: map[string]any{
				"prompt": fmt.Sprintf("请结合 %s 在「%s」及前置知识点上的掌握情况，给出针对性的复习与巩固建议。", studentName, targetWeak.nameZh),
			},
		})
	}

	chips := make([]ResultCardFollowUpChip, 0, 2)
	if userRole == "student" {
		chips = append(chips,
			ResultCardFollowUpChip{ID: "kg-chip-plan", Label: "制定 7 天提分计划", Prompt: "请根据我当前的知识图谱薄弱项，制定一份 7 天前置知识补弱计划。"},
			ResultCardFollowUpChip{ID: "kg-chip-mistakes", Label: "查看关联错题", Prompt: "请列出与我最薄弱知识点相关的待复习错题。"},
		)
	} else {
		chips = append(chips,
			ResultCardFollowUpChip{ID: "kg-chip-prereq", Label: "分析薄弱先修链路", Prompt: fmt.Sprintf("请详细拆解 %s 的薄弱前置依赖链路，说明应该先补哪个基础知识点。", studentName)},
		)
	}

	return GenerativeUIArtifact{
		SchemaVersion: DefaultResultCardSchemaVersion,
		UIComponent:   UIComponentKnowledgeGraphMini,
		UIPayload: map[string]any{
			"studentId":   studentID,
			"studentName": studentName,
			"subjectCode": subjectCode,
			"summary": map[string]any{
				"totalNodes":      len(parsedNodes),
				"masteredCount":   masteredCount,
				"developingCount": developingCount,
				"weakCount":       weakCount,
				"avgPKnow":        avgPKnow,
			},
			"nodes":             payloadNodes,
			"edges":             payloadEdges,
			"weakPrerequisites": weakPrereqs,
			"truncated":         nodesTruncated || edgesTruncated,
		},
		Actions:       actions,
		FollowUpChips: chips,
	}
}

// BuildApprovalAndReminderPayload builds the approval_and_reminder_list payload for
// list_pending_leaves_and_announcements with per-item HITL-guarded invoke_tool actions.
func BuildApprovalAndReminderPayload(
	classID, leaveStatus string,
	leaves []repository.LeaveRequest,
	announcements []repository.AnnouncementItem,
) GenerativeUIArtifact {
	leavesTruncated := false
	displayLeaves := leaves
	if len(displayLeaves) > maxPayloadLeaveItems {
		displayLeaves = displayLeaves[:maxPayloadLeaveItems]
		leavesTruncated = true
	}

	payloadLeaves := make([]map[string]any, 0, len(displayLeaves))
	pendingCount := 0
	for _, lv := range displayLeaves {
		entry := map[string]any{
			"requestId":   lv.ID,
			"studentId":   lv.StudentID,
			"studentName": lv.StudentName,
			"leaveType":   lv.LeaveType,
			"startDate":   lv.StartDate,
			"endDate":     lv.EndDate,
			"reason":      truncateRunes(lv.Reason, 120),
			"status":      lv.Status,
		}
		if lv.Status == "pending" {
			pendingCount++
			leaveClassID := strings.TrimSpace(lv.ClassID)
			if leaveClassID == "" {
				leaveClassID = strings.TrimSpace(classID)
			}
			approveArgs := map[string]any{
				"requestId": lv.ID,
				"decision":  "approved",
			}
			rejectArgs := map[string]any{
				"requestId": lv.ID,
				"decision":  "rejected",
			}
			if leaveClassID != "" {
				approveArgs["classId"] = leaveClassID
				rejectArgs["classId"] = leaveClassID
			}
			entry["actions"] = []ResultCardAction{
				{
					ID:      "approve-" + lv.ID,
					Label:   "批准请假",
					Kind:    "invoke_tool",
					Variant: "primary",
					Payload: map[string]any{
						"toolName": "review_leave_request",
						"args":     approveArgs,
					},
				},
				{
					ID:      "reject-" + lv.ID,
					Label:   "驳回",
					Kind:    "invoke_tool",
					Variant: "danger",
					Payload: map[string]any{
						"toolName": "review_leave_request",
						"args":     rejectArgs,
					},
				},
			}
		}
		payloadLeaves = append(payloadLeaves, entry)
	}

	annsTruncated := false
	displayAnns := announcements
	if len(displayAnns) > maxPayloadAnnouncementItems {
		displayAnns = displayAnns[:maxPayloadAnnouncementItems]
		annsTruncated = true
	}

	payloadAnns := make([]map[string]any, 0, len(displayAnns))
	unreadAnnCount := 0
	for _, ann := range displayAnns {
		ackCount := 0
		if ann.AcknowledgedCount != nil {
			ackCount = *ann.AcknowledgedCount
		}
		totalParents := 0
		if ann.TargetParentCount != nil {
			totalParents = *ann.TargetParentCount
		}
		unread := max(totalParents-ackCount, 0)
		entry := map[string]any{
			"announcementId":    ann.ID,
			"titleZh":           ann.TitleZh,
			"priority":          ann.Priority,
			"acknowledgedCount": ackCount,
			"totalParents":      totalParents,
			"unreadParents":     unread,
		}
		if unread > 0 {
			unreadAnnCount++
			entry["actions"] = []ResultCardAction{
				{
					ID:      "remind-" + ann.ID,
					Label:   fmt.Sprintf("一键催读 (%d人)", unread),
					Kind:    "invoke_tool",
					Variant: "secondary",
					Payload: map[string]any{
						"toolName": "remind_unread_parents",
						"args": map[string]any{
							"announcementId": ann.ID,
						},
					},
				},
			}
		}
		payloadAnns = append(payloadAnns, entry)
	}

	actions := []ResultCardAction{
		{
			ID:      "open-class-admin",
			Label:   "前往班级事务",
			Kind:    "navigate",
			Variant: "secondary",
			Payload: map[string]any{"tab": "classes", "subtab": "attendance", "classId": classID},
		},
	}

	chips := make([]ResultCardFollowUpChip, 0, 2)
	if pendingCount > 0 {
		chips = append(chips, ResultCardFollowUpChip{
			ID:     "leave-summary",
			Label:  "汇总待审批请假原因",
			Prompt: fmt.Sprintf("请帮我按病假/事假分类汇总班级 %s 的待审批请假申请。", classID),
		})
	}
	if unreadAnnCount > 0 {
		chips = append(chips, ResultCardFollowUpChip{
			ID:     "ann-unread-summary",
			Label:  "查看公告未读家长分布",
			Prompt: fmt.Sprintf("请帮我梳理班级 %s 存在未读家长的公告优先级，建议先催读哪一条。", classID),
		})
	}

	return GenerativeUIArtifact{
		SchemaVersion: DefaultResultCardSchemaVersion,
		UIComponent:   UIComponentApprovalAndReminderList,
		UIPayload: map[string]any{
			"classId":       classID,
			"leaveStatus":   leaveStatus,
			"leaves":        payloadLeaves,
			"announcements": payloadAnns,
			"truncated":     leavesTruncated || annsTruncated,
		},
		Actions:       actions,
		FollowUpChips: chips,
	}
}

// BuildGradebookDistributionPayload builds the gradebook_distribution_chart payload for
// get_class_gradebook_analytics with 4 score bands, weak points, and at-risk drill-downs.
func BuildGradebookDistributionPayload(
	classID, className string,
	totalStudents, evaluatedCount int,
	avgVal, medianVal, passRate, overallCompletion, warningThreshold float64,
	band90, band80, band60, bandLow int,
	atRiskData []map[string]any,
	rawWeakPoints any,
) GenerativeUIArtifact {
	pct := func(count int) float64 {
		if evaluatedCount <= 0 {
			return 0
		}
		return math.Round((float64(count)/float64(evaluatedCount))*1000) / 10
	}

	bands := []map[string]any{
		{"key": "90+", "label": "优秀 (90+)", "count": band90, "percent": pct(band90), "tone": "success"},
		{"key": "80-89", "label": "良好 (80-89)", "count": band80, "percent": pct(band80), "tone": "info"},
		{"key": "60-79", "label": "及格 (60-79)", "count": band60, "percent": pct(band60), "tone": "warning"},
		{"key": "<60", "label": "待提升 (<60)", "count": bandLow, "percent": pct(bandLow), "tone": "danger"},
	}

	riskTruncated := false
	displayRisk := atRiskData
	if len(displayRisk) > maxPayloadAtRiskStudents {
		displayRisk = displayRisk[:maxPayloadAtRiskStudents]
		riskTruncated = true
	}

	payloadRisk := make([]map[string]any, 0, len(displayRisk))
	for _, r := range displayRisk {
		stuID := mapStr(r, "studentId")
		stuName := mapStr(r, "displayName")
		if stuName == "" {
			stuName = stuID
		}
		avg, _ := toFloat64(r["average"])
		entry := map[string]any{
			"studentId":   stuID,
			"displayName": stuName,
			"average":     avg,
			"trend":       mapStr(r, "trend"),
		}
		if stuID != "" {
			entry["action"] = ResultCardAction{
				ID:      "drill-kg-" + stuID,
				Label:   "查看图谱",
				Kind:    "invoke_tool",
				Variant: "secondary",
				Payload: map[string]any{
					"toolName": "query_student_knowledge_graph",
					"args":     map[string]any{"studentId": stuID},
				},
			}
		}
		payloadRisk = append(payloadRisk, entry)
	}

	wpSlice, _ := toAnySlice(rawWeakPoints)
	wpTruncated := false
	if len(wpSlice) > maxPayloadWeakPoints {
		wpSlice = wpSlice[:maxPayloadWeakPoints]
		wpTruncated = true
	}
	payloadWeakPoints := make([]any, 0, len(wpSlice))
	for _, wp := range wpSlice {
		if m, ok := convertStructOrMap(wp); ok {
			payloadWeakPoints = append(payloadWeakPoints, m)
		} else if s, ok := wp.(string); ok && strings.TrimSpace(s) != "" {
			payloadWeakPoints = append(payloadWeakPoints, s)
		}
	}

	actions := []ResultCardAction{
		{
			ID:      "open-grading-tab",
			Label:   "前往成绩与批改",
			Kind:    "navigate",
			Variant: "secondary",
			Payload: map[string]any{"tab": "gradebook", "classId": classID},
		},
	}
	if len(atRiskData) > 0 {
		actions = append(actions, ResultCardAction{
			ID:      "draft-remedial-plan",
			Label:   "生成分层补救方案",
			Kind:    "prompt",
			Variant: "primary",
			Payload: map[string]any{
				"prompt": fmt.Sprintf("请结合 %s 的成绩分档分布和 %d 名预警学生情况，设计一份分层巩固作业草案。", className, len(atRiskData)),
			},
		})
	}

	chips := []ResultCardFollowUpChip{
		{
			ID:     "gb-weak-analysis",
			Label:  "拆解班级共性薄弱点",
			Prompt: fmt.Sprintf("请针对 %s 的成绩分析，总结全班最需要集中讲评的 3 个薄弱知识点。", className),
		},
		{
			ID:     "gb-parent-msg",
			Label:  "起草家长学情反馈",
			Prompt: fmt.Sprintf("请帮我起草一份面向 %s 预警学生家长的温和、建设性学情沟通建议。", className),
		},
	}

	return GenerativeUIArtifact{
		SchemaVersion: DefaultResultCardSchemaVersion,
		UIComponent:   UIComponentGradebookDistribution,
		UIPayload: map[string]any{
			"classId":               classID,
			"className":             className,
			"totalStudents":         totalStudents,
			"evaluatedCount":        evaluatedCount,
			"averagePercent":        avgVal,
			"medianPercent":         medianVal,
			"passRatePercent":       passRate,
			"overallCompletionRate": overallCompletion,
			"warningThreshold":      warningThreshold,
			"bands":                 bands,
			"atRiskStudents":        payloadRisk,
			"weakPoints":            payloadWeakPoints,
			"truncated":             riskTruncated || wpTruncated,
		},
		Actions:       actions,
		FollowUpChips: chips,
	}
}

// BuildPracticeAndMistakePayload builds the practice_and_mistake_interactive payload for
// generate_weak_point_practice (mode="practice") and list_due_mistakes (mode="mistake_review").
func BuildPracticeAndMistakePayload(
	mode string,
	subject string,
	knowledgePoint string,
	practiceID string,
	rawQuestions []map[string]any,
	rawMistakes []map[string]any,
) GenerativeUIArtifact {
	truncated := false
	payload := map[string]any{
		"mode":           mode,
		"subject":        subject,
		"knowledgePoint": knowledgePoint,
	}
	if practiceID != "" {
		payload["practiceId"] = practiceID
	}

	actions := make([]ResultCardAction, 0, 2)
	chips := make([]ResultCardFollowUpChip, 0, 2)

	if mode == "practice" {
		displayQs := rawQuestions
		if len(displayQs) > maxPayloadPracticeQuestions {
			displayQs = displayQs[:maxPayloadPracticeQuestions]
			truncated = true
		}
		questions := make([]map[string]any, 0, len(displayQs))
		for idx, q := range displayQs {
			qID := mapStr(q, "id")
			if qID == "" {
				qID = fmt.Sprintf("q_%d", idx+1)
			}
			promptText := truncateRunes(mapStr(q, "prompt"), 1200)
			qType := mapStr(q, "type")
			if qType == "" {
				qType = "choice"
			}
			points := mapInt(q, "points")
			if points <= 0 {
				points = 10
			}
			var options []string
			if rawOpts, ok := toAnySlice(q["options"]); ok {
				for _, ro := range rawOpts {
					if s, ok := ro.(string); ok && strings.TrimSpace(s) != "" {
						options = append(options, truncateRunes(strings.TrimSpace(s), 240))
					}
				}
			}
			entry := map[string]any{
				"id":              qID,
				"index":           idx + 1,
				"prompt":          promptText,
				"type":            qType,
				"points":          points,
				"options":         options,
				"hint":            truncateRunes(mapStr(q, "hint"), 400),
				"referenceAnswer": truncateRunes(mapStr(q, "referenceAnswer"), 400),
				"explanation":     truncateRunes(mapStr(q, "explanation"), 800),
			}
			entry["addMistakeAction"] = ResultCardAction{
				ID:      "add-mistake-" + qID,
				Label:   "加入错题本",
				Kind:    "invoke_tool",
				Variant: "secondary",
				Payload: map[string]any{
					"toolName": "add_student_mistake",
					"args": map[string]any{
						"subject":        fallbackText(subject, "学科练习"),
						"knowledgePoint": fallbackText(knowledgePoint, "薄弱知识点"),
						"questionText":   promptText,
						"correctAnswer":  truncateRunes(mapStr(q, "referenceAnswer"), 400),
					},
				},
			}
			questions = append(questions, entry)
		}
		payload["questions"] = questions
		if practiceID != "" {
			actions = append(actions, ResultCardAction{
				ID:      "open-mistakes-practice",
				Label:   "前往错题与专项练习",
				Kind:    "navigate",
				Variant: "secondary",
				Payload: map[string]any{"tab": "mistakes", "practiceId": practiceID},
			})
		}
		if knowledgePoint != "" {
			actions = append(actions, ResultCardAction{
				ID:      "practice-socratic-tutor",
				Label:   "开启苏格拉底讲解",
				Kind:    "invoke_tool",
				Variant: "secondary",
				Payload: map[string]any{
					"toolName": "start_or_resume_socratic_tutor",
					"args": map[string]any{
						"subject":        fallbackText(subject, "数学"),
						"knowledgePoint": knowledgePoint,
					},
				},
			})
			chips = append(chips,
				ResultCardFollowUpChip{
					ID:     "practice-harder",
					Label:  "再来 2 道进阶变式题",
					Prompt: fmt.Sprintf("请针对「%s」再生成 2 道难度略高的变式巩固练习题。", knowledgePoint),
				},
				ResultCardFollowUpChip{
					ID:     "practice-summary",
					Label:  "总结易错点清单",
					Prompt: fmt.Sprintf("请帮我总结「%s」最常见的 3 个解题易错点与自查步骤。", knowledgePoint),
				},
			)
		}
	} else {
		// mode == "mistake_review"
		displayMs := rawMistakes
		if len(displayMs) > maxPayloadMistakeItems {
			displayMs = displayMs[:maxPayloadMistakeItems]
			truncated = true
		}
		ratingDefs := []struct {
			Rating  int
			Label   string
			Variant string
		}{
			{1, "重来", "danger"},
			{2, "困难", "secondary"},
			{3, "良好", "primary"},
			{4, "简单", "secondary"},
		}
		mistakes := make([]map[string]any, 0, len(displayMs))
		var firstSubject, firstKP string
		for _, m := range displayMs {
			mID := mapStr(m, "id")
			subj := mapStr(m, "subject")
			kp := mapStr(m, "knowledgePoint")
			if firstSubject == "" && subj != "" {
				firstSubject = subj
			}
			if firstKP == "" && kp != "" {
				firstKP = kp
			}
			fsrsMap, _ := m["fsrs"].(map[string]any)
			dueAt := mapStr(m, "dueAt")
			reps := 0
			lapses := 0
			state := ""
			if fsrsMap != nil {
				if d := mapStr(fsrsMap, "dueAt"); d != "" {
					dueAt = d
				}
				reps = mapInt(fsrsMap, "reps")
				lapses = mapInt(fsrsMap, "lapses")
				state = mapStr(fsrsMap, "state")
			}
			ratingActions := make([]ResultCardAction, 0, len(ratingDefs))
			if mID != "" {
				for _, rd := range ratingDefs {
					ratingActions = append(ratingActions, ResultCardAction{
						ID:      fmt.Sprintf("rate-%s-%d", mID, rd.Rating),
						Label:   rd.Label,
						Kind:    "invoke_tool",
						Variant: rd.Variant,
						Payload: map[string]any{
							"toolName": "schedule_mistake_review",
							"args": map[string]any{
								"mistakeId": mID,
								"rating":    rd.Rating,
							},
						},
					})
				}
			}
			mistakes = append(mistakes, map[string]any{
				"id":             mID,
				"subject":        subj,
				"knowledgePoint": kp,
				"questionText":   truncateRunes(mapStr(m, "questionText"), 1000),
				"studentAnswer":  truncateRunes(mapStr(m, "studentAnswer"), 400),
				"correctAnswer":  truncateRunes(mapStr(m, "correctAnswer"), 600),
				"errorReason":    truncateRunes(mapStr(m, "errorReason"), 400),
				"masteryStatus":  mapStr(m, "masteryStatus"),
				"difficulty":     mapStr(m, "difficulty"),
				"dueAt":          dueAt,
				"reps":           reps,
				"lapses":         lapses,
				"reviewState":    state,
				"ratingActions":  ratingActions,
			})
		}
		payload["mistakes"] = mistakes
		actions = append(actions, ResultCardAction{
			ID:      "open-mistakes-notebook",
			Label:   "前往错题本",
			Kind:    "navigate",
			Variant: "secondary",
			Payload: map[string]any{"tab": "mistakes"},
		})
		if firstKP != "" {
			chips = append(chips,
				ResultCardFollowUpChip{
					ID:     "mistake-practice-chip",
					Label:  fmt.Sprintf("针对「%s」生成变式题", truncateRunes(firstKP, 12)),
					Prompt: fmt.Sprintf("请针对我的到期错题知识点「%s」（%s）生成 3 道变式巩固练习题。", firstKP, fallbackText(firstSubject, "数学")),
				},
				ResultCardFollowUpChip{
					ID:     "mistake-socratic-chip",
					Label:  "开启苏格拉底复盘",
					Prompt: fmt.Sprintf("请用苏格拉底引导方式帮我复盘「%s」这道错题的错因与关键思路。", firstKP),
				},
			)
		}
	}

	payload["truncated"] = truncated
	return GenerativeUIArtifact{
		SchemaVersion: DefaultResultCardSchemaVersion,
		UIComponent:   UIComponentPracticeAndMistake,
		UIPayload:     payload,
		Actions:       actions,
		FollowUpChips: chips,
	}
}

// BuildAssignmentGradingPayload builds the assignment_grading_list payload for
// list_assignment_submissions with status counts, AI suggestions, and HITL-guarded grading/return/remind actions.
func BuildAssignmentGradingPayload(
	assignmentID string,
	titleZh string,
	maxScore float64,
	gradedCount, submittedCount, returnedCount, pendingCount int,
	rawSubmissions []map[string]any,
) GenerativeUIArtifact {
	truncated := false
	displaySubs := rawSubmissions
	if len(displaySubs) > maxPayloadSubmissionItems {
		displaySubs = displaySubs[:maxPayloadSubmissionItems]
		truncated = true
	}

	missingStudentIDs := make([]string, 0, pendingCount)
	payloadSubs := make([]map[string]any, 0, len(displaySubs))
	for _, s := range displaySubs {
		subID := mapStr(s, "submissionId")
		if subID == "" {
			subID = mapStr(s, "id")
		}
		stuID := mapStr(s, "studentId")
		stuName := mapStr(s, "studentName")
		if stuName == "" {
			stuName = stuID
		}
		st := mapStr(s, "status")
		if st == "" {
			st = "pending"
		}
		if st == "pending" && stuID != "" {
			missingStudentIDs = append(missingStudentIDs, stuID)
		}

		entry := map[string]any{
			"submissionId":  subID,
			"studentId":     stuID,
			"studentName":   stuName,
			"status":        st,
			"score":         s["score"],
			"submittedAt":   s["submittedAt"],
			"revisionCount": mapInt(s, "revisionCount"),
		}
		if aiScore, ok := toFloat64(s["aiSuggestedScore"]); ok {
			entry["aiSuggestedScore"] = aiScore
		}
		if aiFb := truncateRunes(mapStr(s, "aiFeedback"), 400); aiFb != "" {
			entry["aiFeedback"] = aiFb
		}
		if retReason := truncateRunes(mapStr(s, "returnReason"), 300); retReason != "" {
			entry["returnReason"] = retReason
		}

		if subID != "" && (st == "submitted" || st == "returned") {
			subActions := make([]ResultCardAction, 0, 2)
			if aiScore, ok := toFloat64(s["aiSuggestedScore"]); ok {
				gradeArgs := map[string]any{
					"submissionId": subID,
					"action":       "grade",
					"score":        aiScore,
				}
				if aiFb := truncateRunes(mapStr(s, "aiFeedback"), 400); aiFb != "" {
					gradeArgs["feedback"] = aiFb
				}
				subActions = append(subActions, ResultCardAction{
					ID:      "adopt-grade-" + subID,
					Label:   fmt.Sprintf("采纳 AI 评分 (%.0f分)", aiScore),
					Kind:    "invoke_tool",
					Variant: "primary",
					Payload: map[string]any{
						"toolName": "grade_assignment_submission",
						"args":     gradeArgs,
					},
				})
			} else {
				defaultScore := maxScore * 0.85
				if defaultScore <= 0 {
					defaultScore = 85
				}
				subActions = append(subActions, ResultCardAction{
					ID:      "quick-grade-" + subID,
					Label:   "快捷评分",
					Kind:    "invoke_tool",
					Variant: "primary",
					Payload: map[string]any{
						"toolName": "grade_assignment_submission",
						"args": map[string]any{
							"submissionId": subID,
							"action":       "grade",
							"score":        math.Round(defaultScore),
						},
					},
				})
			}
			subActions = append(subActions, ResultCardAction{
				ID:      "return-sub-" + subID,
				Label:   "打回订正",
				Kind:    "invoke_tool",
				Variant: "danger",
				Payload: map[string]any{
					"toolName": "grade_assignment_submission",
					"args": map[string]any{
						"submissionId": subID,
						"action":       "return",
						"reason":       "请补充关键解题步骤并订正错误后重新提交。",
					},
				},
			})
			entry["actions"] = subActions
		}
		payloadSubs = append(payloadSubs, entry)
	}

	actions := []ResultCardAction{
		{
			ID:      "open-grading-workspace",
			Label:   "前往作业批改台",
			Kind:    "navigate",
			Variant: "secondary",
			Payload: map[string]any{"tab": "grading", "assignmentId": assignmentID},
		},
	}
	if pendingCount > 0 && assignmentID != "" {
		remindArgs := map[string]any{"assignmentId": assignmentID}
		if len(missingStudentIDs) > 0 {
			remindArgs["studentIds"] = missingStudentIDs
		}
		actions = append(actions, ResultCardAction{
			ID:      "remind-missing-" + assignmentID,
			Label:   fmt.Sprintf("一键催交 (%d人)", pendingCount),
			Kind:    "invoke_tool",
			Variant: "primary",
			Payload: map[string]any{
				"toolName": "remind_missing_submissions",
				"args":     remindArgs,
			},
		})
	}

	chips := []ResultCardFollowUpChip{
		{
			ID:     "grading-common-errors",
			Label:  "汇总高频错因",
			Prompt: fmt.Sprintf("请根据作业「%s」（%s）的提交与批改情况，汇总学生最常见的共性错因并给出讲评建议。", fallbackText(titleZh, assignmentID), assignmentID),
		},
	}

	payload := map[string]any{
		"assignment": map[string]any{
			"assignmentId": assignmentID,
			"titleZh":      fallbackText(titleZh, assignmentID),
			"maxScore":     maxScore,
		},
		"counts": map[string]any{
			"total":     gradedCount + submittedCount + returnedCount + pendingCount,
			"graded":    gradedCount,
			"submitted": submittedCount,
			"returned":  returnedCount,
			"pending":   pendingCount,
		},
		"submissions": payloadSubs,
		"truncated":   truncated,
	}

	return GenerativeUIArtifact{
		SchemaVersion: DefaultResultCardSchemaVersion,
		UIComponent:   UIComponentAssignmentGrading,
		UIPayload:     payload,
		Actions:       actions,
		FollowUpChips: chips,
	}
}
