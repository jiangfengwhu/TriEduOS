package agent

import (
	"encoding/json"
	"fmt"
	"math"
	"sort"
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

	maxPayloadTimetableSlots      = 40
	maxPayloadTimetableConflicts  = 24
	maxPayloadKnowledgeNodes      = 24
	maxPayloadKnowledgeEdges      = 48
	maxPayloadLeaveItems          = 15
	maxPayloadAnnouncementItems   = 15
	maxPayloadAtRiskStudents      = 15
	maxPayloadWeakPoints          = 10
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
	cleaned, _ := sanitizeValue(payload, 0).(map[string]any)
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
	sort.Strings(conflictingSlotIDs)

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
	sort.Slice(dayKeys, func(i, j int) bool {
		return service.DayOrder(dayKeys[i]) < service.DayOrder(dayKeys[j])
	})

	days := make([]map[string]any, 0, len(dayKeys))
	for _, d := range dayKeys {
		list := dayBuckets[d]
		sort.Slice(list, func(i, j int) bool {
			return service.ParseTimeToMinutes(mapStr(list[i], "startTime")) <
				service.ParseTimeToMinutes(mapStr(list[j], "startTime"))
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
			Payload: map[string]any{"tab": "admin"},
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
	sort.Slice(parsedNodes, func(i, j int) bool {
		return parsedNodes[i].pKnow < parsedNodes[j].pKnow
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
					"prompt": fmt.Sprintf("请调用 generate_weak_point_practice 为我生成 3 道关于「%s」的变式巩固练习题。", targetWeak.nameZh),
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
					"prompt": fmt.Sprintf("请调用 start_or_resume_socratic_tutor 针对薄弱知识点「%s」开启苏格拉底启发式辅导。", targetWeak.nameZh),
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
			entry["actions"] = []ResultCardAction{
				{
					ID:      "approve-" + lv.ID,
					Label:   "批准请假",
					Kind:    "invoke_tool",
					Variant: "primary",
					Payload: map[string]any{
						"toolName": "review_leave_request",
						"args": map[string]any{
							"requestId": lv.ID,
							"decision":  "approved",
						},
						"prompt": fmt.Sprintf("请调用 review_leave_request 批准 %s 的请假申请（requestId=%s）。", lv.StudentName, lv.ID),
					},
				},
				{
					ID:      "reject-" + lv.ID,
					Label:   "驳回",
					Kind:    "invoke_tool",
					Variant: "danger",
					Payload: map[string]any{
						"toolName": "review_leave_request",
						"args": map[string]any{
							"requestId": lv.ID,
							"decision":  "rejected",
						},
						"prompt": fmt.Sprintf("请调用 review_leave_request 驳回 %s 的请假申请（requestId=%s）。", lv.StudentName, lv.ID),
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
		unread := totalParents - ackCount
		if unread < 0 {
			unread = 0
		}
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
						"prompt": fmt.Sprintf("请调用 remind_unread_parents 对公告「%s」（announcementId=%s）向未读家长发送催读提醒。", ann.TitleZh, ann.ID),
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
			Payload: map[string]any{"tab": "admin", "classId": classID},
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
					"prompt":   fmt.Sprintf("请调用 query_student_knowledge_graph 查看学生 %s（studentId=%s）的知识图谱薄弱点。", stuName, stuID),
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
			Payload: map[string]any{"tab": "grading", "classId": classID},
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
