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
	"github.com/jiangfengwhu/TriEduOS/server/internal/subjecttool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/textutil"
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
	UIComponentStudentProfile360        = "student_profile_360"
	UIComponentQuestionAnalytics        = "question_analytics"
	UIComponentQuestionBank             = "question_bank"
	UIComponentCompanionOverview        = "companion_overview"
	UIComponentBehaviorPraise           = "behavior_praise"
	UIComponentTimetableOverrides       = "timetable_overrides"
	UIComponentSubjectTool              = "subject_tool"
	UIComponentLessonPlanCard           = "lesson_plan_card"
	UIComponentTextbookCoursewareSearch = "textbook_courseware_search"
	UIComponentClassAssignmentList      = "class_assignment_list"
	UIComponentClassMistakesCluster     = "class_mistakes_cluster"
	UIComponentStudentLearningHub       = "student_learning_hub"
	UIComponentSocraticMistakeTutor     = "socratic_mistake_tutor"
	UIComponentRecycleBinManager        = "recycle_bin_manager"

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
	maxPayloadProfileScores      = 12
	maxPayloadProfileMistakes    = 12
	maxPayloadQuestionAnalytics  = 25
	maxPayloadQuestionBankItems  = 20
	maxPayloadBehaviorLogs       = 20
	maxPayloadTimetableOverrides = 20
	maxPayloadLessonPlanSteps    = 15
	maxPayloadTextbookBindings   = 15
	maxPayloadCoursewareDocs     = 15
	maxPayloadClassAssignments   = 20
	maxPayloadMistakeClusters    = 10
	maxPayloadFrequentMistakes   = 8
	maxPayloadHubAssignments     = 10
	maxPayloadHubTimetable       = 12
	maxPayloadRecycleBinItems    = 20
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
				Label:   fmt.Sprintf("一键练题：%s", textutil.TruncateRunes(targetWeak.nameZh, 12)),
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
			"userRole":    userRole,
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
			"reason":      textutil.TruncateRunes(lv.Reason, 120),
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
			promptText := textutil.TruncateRunes(mapStr(q, "prompt"), 1200)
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
						options = append(options, textutil.TruncateRunes(strings.TrimSpace(s), 240))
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
				"hint":            textutil.TruncateRunes(mapStr(q, "hint"), 400),
				"referenceAnswer": textutil.TruncateRunes(mapStr(q, "referenceAnswer"), 400),
				"explanation":     textutil.TruncateRunes(mapStr(q, "explanation"), 800),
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
						"correctAnswer":  textutil.TruncateRunes(mapStr(q, "referenceAnswer"), 400),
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
				"questionText":   textutil.TruncateRunes(mapStr(m, "questionText"), 1000),
				"studentAnswer":  textutil.TruncateRunes(mapStr(m, "studentAnswer"), 400),
				"correctAnswer":  textutil.TruncateRunes(mapStr(m, "correctAnswer"), 600),
				"errorReason":    textutil.TruncateRunes(mapStr(m, "errorReason"), 400),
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
					Label:  fmt.Sprintf("针对「%s」生成变式题", textutil.TruncateRunes(firstKP, 12)),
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
		if effDue := mapStr(s, "effectiveDueAt"); effDue != "" {
			entry["effectiveDueAt"] = effDue
		}
		if origDue := mapStr(s, "originalDueAt"); origDue != "" {
			entry["originalDueAt"] = origDue
		}
		if isExt, ok := s["isExtended"].(bool); ok {
			entry["isExtended"] = isExt
		}
		if waive, ok := s["waiveLatePenalty"].(bool); ok {
			entry["waiveLatePenalty"] = waive
		}
		if extReason := textutil.TruncateRunes(mapStr(s, "extensionReason"), 200); extReason != "" {
			entry["extensionReason"] = extReason
		}
		if aiScore, ok := toFloat64(s["aiSuggestedScore"]); ok {
			entry["aiSuggestedScore"] = aiScore
		}
		if aiFb := textutil.TruncateRunes(mapStr(s, "aiFeedback"), 400); aiFb != "" {
			entry["aiFeedback"] = aiFb
		}
		if retReason := textutil.TruncateRunes(mapStr(s, "returnReason"), 300); retReason != "" {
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
				if aiFb := textutil.TruncateRunes(mapStr(s, "aiFeedback"), 400); aiFb != "" {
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

// BuildStudentProfile360Payload builds the student_profile_360 generative UI artifact
// for get_student_profile_360 with sanitized payload, bounded lists, and role-isolated actions.
func BuildStudentProfile360Payload(
	classID, className, studentID, studentName string,
	profile map[string]any,
	userRole string,
) GenerativeUIArtifact {
	recentRaw, _ := toAnySlice(profile["recentScores"])
	mistakesRaw, _ := toAnySlice(profile["mistakes"])
	kgMap, _ := profile["knowledgeGraph"].(map[string]any)
	weakNodesRaw, _ := toAnySlice(kgMap["weakNodes"])
	attMap, _ := profile["attendance"].(map[string]any)
	guardiansRaw, _ := toAnySlice(profile["guardians"])

	truncated := false
	recentScores := make([]map[string]any, 0, min(len(recentRaw), maxPayloadProfileScores))
	for i, item := range recentRaw {
		if i >= maxPayloadProfileScores {
			truncated = true
			break
		}
		m, ok := convertStructOrMap(item)
		if !ok {
			continue
		}
		recentScores = append(recentScores, map[string]any{
			"assignmentId": mapStr(m, "assignmentId"),
			"titleZh":      textutil.TruncateRunes(fallbackText(mapStr(m, "titleZh"), mapStr(m, "title")), 64),
			"score":        m["score"],
			"maxScore":     m["maxScore"],
			"classAverage": m["classAverage"],
			"status":       mapStr(m, "status"),
		})
	}

	weakNodes := make([]map[string]any, 0, min(len(weakNodesRaw), maxPayloadWeakPoints))
	for i, item := range weakNodesRaw {
		if i >= maxPayloadWeakPoints {
			truncated = true
			break
		}
		m, ok := convertStructOrMap(item)
		if !ok {
			continue
		}
		pKnow, _ := toFloat64(m["pKnow"])
		weakNodes = append(weakNodes, map[string]any{
			"id":          mapStr(m, "id"),
			"nameZh":      fallbackText(mapStr(m, "nameZh"), mapStr(m, "titleZh")),
			"subjectZh":   mapStr(m, "subjectZh"),
			"pKnow":       math.Round(pKnow*100) / 100,
			"masteryBand": fallbackText(mapStr(m, "masteryBand"), "weak"),
		})
	}

	mistakes := make([]map[string]any, 0, min(len(mistakesRaw), maxPayloadProfileMistakes))
	for i, item := range mistakesRaw {
		if i >= maxPayloadProfileMistakes {
			truncated = true
			break
		}
		m, ok := convertStructOrMap(item)
		if !ok {
			continue
		}
		mistakes = append(mistakes, map[string]any{
			"id":             mapStr(m, "id"),
			"subject":        mapStr(m, "subject"),
			"knowledgePoint": mapStr(m, "knowledgePoint"),
			"questionText":   textutil.TruncateRunes(mapStr(m, "questionText"), 80),
			"masteryStatus":  mapStr(m, "masteryStatus"),
		})
	}

	guardians := make([]map[string]any, 0, min(len(guardiansRaw), 4))
	firstParentID := ""
	for i, item := range guardiansRaw {
		if i >= 4 {
			break
		}
		m, ok := convertStructOrMap(item)
		if !ok {
			continue
		}
		pid := fallbackText(mapStr(m, "parentId"), mapStr(m, "id"))
		if firstParentID == "" && pid != "" {
			firstParentID = pid
		}
		guardians = append(guardians, map[string]any{
			"parentId":     pid,
			"displayName":  fallbackText(mapStr(m, "displayName"), "家长"),
			"relationship": mapStr(m, "relationship"),
		})
	}

	presentCnt, lateCnt, absentCnt, excusedCnt := 0, 0, 0, 0
	if attSummary, ok := attMap["summary"].(map[string]int); ok {
		presentCnt = attSummary["present"]
		lateCnt = attSummary["late"]
		absentCnt = attSummary["absent"]
		excusedCnt = attSummary["excused"]
	} else if attSummaryAny, ok := attMap["summary"].(map[string]any); ok {
		presentCnt = mapInt(attSummaryAny, "present")
		lateCnt = mapInt(attSummaryAny, "late")
		absentCnt = mapInt(attSummaryAny, "absent")
		excusedCnt = mapInt(attSummaryAny, "excused")
	}

	actions := make([]ResultCardAction, 0, 3)
	if userRole == "teacher" || userRole == "admin" {
		actions = append(actions, ResultCardAction{
			ID:      "focus-student-360",
			Label:   "在成绩册打开 360° 画像",
			Kind:    "navigate",
			Variant: "secondary",
			Payload: map[string]any{
				"tab":            "gradebook",
				"actionType":     "focusEntity",
				"entityType":     "student",
				"entityId":       studentID,
				"entityLabel":    studentName,
				"classId":        classID,
				"openProfile360": true,
			},
		})
		if userRole == "teacher" && firstParentID != "" {
			actions = append(actions, ResultCardAction{
				ID:      "contact-guardian-" + studentID,
				Label:   "向家长发送学情反馈",
				Kind:    "invoke_tool",
				Variant: "primary",
				Payload: map[string]any{
					"toolName": "send_home_school_message",
					"args": map[string]any{
						"parentId":  firstParentID,
						"studentId": studentID,
						"subject":   fmt.Sprintf("%s 近期学情沟通", studentName),
						"body":      fmt.Sprintf("您好，结合 %s 近期作业与知识点掌握情况，建议重点巩固薄弱知识点，家校协同跟进。", studentName),
					},
				},
			})
		}
		if len(weakNodes) > 0 {
			topWeak := mapStr(weakNodes[0], "nameZh")
			if topWeak != "" {
				actions = append(actions, ResultCardAction{
					ID:      "draft-targeted-lesson-" + studentID,
					Label:   "生成补弱辅导教案",
					Kind:    "invoke_tool",
					Variant: "secondary",
					Payload: map[string]any{
						"toolName": "create_and_save_lesson_plan",
						"args": map[string]any{
							"classId":         classID,
							"subject":         fallbackText(mapStr(weakNodes[0], "subjectZh"), "学科辅导"),
							"topic":           fmt.Sprintf("%s 专题补弱辅导", topWeak),
							"durationMinutes": 45,
							"difficultPoints": []string{topWeak},
						},
					},
				})
			}
		}
	}

	chips := []ResultCardFollowUpChip{
		{
			ID:     "profile-360-plan",
			Label:  "生成个性化补弱方案",
			Prompt: fmt.Sprintf("请结合 %s 的薄弱知识点和近期错题，制定一份可执行的 7 天个性化补弱方案。", studentName),
		},
		{
			ID:     "profile-360-parent-note",
			Label:  "起草温和家校沟通要点",
			Prompt: fmt.Sprintf("请为 %s 起草一份温和、具体的家校沟通要点，突出进步并给出家庭配合建议。", studentName),
		},
	}

	rawPayload := map[string]any{
		"classId":     classID,
		"className":   className,
		"studentId":   studentID,
		"studentName": studentName,
		"attendance": map[string]any{
			"present": presentCnt,
			"late":    lateCnt,
			"absent":  absentCnt,
			"excused": excusedCnt,
		},
		"recentScores": recentScores,
		"weakNodes":    weakNodes,
		"mistakes":     mistakes,
		"guardians":    guardians,
		"truncated":    truncated,
	}

	return GenerativeUIArtifact{
		SchemaVersion: DefaultResultCardSchemaVersion,
		UIComponent:   UIComponentStudentProfile360,
		UIPayload:     SanitizeUIPayload(rawPayload),
		Actions:       actions,
		FollowUpChips: chips,
	}
}

// BuildQuestionAnalyticsPayload builds the question_analytics generative UI artifact
// for get_assignment_question_analytics with per-question score rates, distractors, and role-isolated actions.
func BuildQuestionAnalyticsPayload(
	assignmentID, classID, titleZh string,
	totalSubmissions int,
	questions []service.QuestionAnalyticsItem,
	knowledgePoints []string,
	userRole string,
) GenerativeUIArtifact {
	truncated := false
	lowScoreCount := 0
	difficultPoints := make([]string, 0, 6)
	payloadQuestions := make([]map[string]any, 0, min(len(questions), maxPayloadQuestionAnalytics))

	for i, q := range questions {
		if q.ScoreRate != nil && *q.ScoreRate < 60 {
			lowScoreCount++
			if len(difficultPoints) < 6 {
				difficultPoints = append(difficultPoints, fmt.Sprintf("第%d题（%.0f%%）：%s", q.Index, *q.ScoreRate, textutil.TruncateRunes(q.Prompt, 40)))
			}
		}
		if i >= maxPayloadQuestionAnalytics {
			truncated = true
			continue
		}
		entry := map[string]any{
			"questionId":       q.QuestionID,
			"index":            q.Index,
			"type":             q.Type,
			"prompt":           textutil.TruncateRunes(q.Prompt, 96),
			"answeredCount":    q.AnsweredCount,
			"totalSubmissions": q.TotalSubmissions,
		}
		if q.ScoreRate != nil {
			entry["scoreRate"] = math.Round(*q.ScoreRate*10) / 10
		}
		if q.LowScoreRate > 0 {
			entry["lowScoreRate"] = math.Round(q.LowScoreRate*10) / 10
		}
		if q.MostConfusingDistractor != nil && strings.TrimSpace(*q.MostConfusingDistractor) != "" {
			entry["mostConfusingDistractor"] = strings.TrimSpace(*q.MostConfusingDistractor)
		}
		if len(q.SubjectiveErrorSummary) > 0 {
			capErr := min(len(q.SubjectiveErrorSummary), 3)
			entry["subjectiveErrorSummary"] = q.SubjectiveErrorSummary[:capErr]
		}
		payloadQuestions = append(payloadQuestions, entry)
	}

	if len(knowledgePoints) > 12 {
		knowledgePoints = knowledgePoints[:12]
		truncated = true
	}

	actions := make([]ResultCardAction, 0, 3)
	if userRole == "teacher" || userRole == "admin" {
		if assignmentID != "" {
			collectArgs := map[string]any{
				"assignmentId": assignmentID,
			}
			if len(knowledgePoints) > 0 {
				collectArgs["knowledgePoints"] = knowledgePoints
			}
			actions = append(actions, ResultCardAction{
				ID:      "collect-bank-" + assignmentID,
				Label:   "收录至校本题库",
				Kind:    "invoke_tool",
				Variant: "primary",
				Payload: map[string]any{
					"toolName": "collect_questions_to_bank",
					"args":     collectArgs,
				},
			})
			lessonArgs := map[string]any{
				"subject":         "讲评课",
				"topic":           fmt.Sprintf("%s 讲评教案", fallbackText(titleZh, assignmentID)),
				"durationMinutes": 45,
			}
			if classID != "" {
				lessonArgs["classId"] = classID
			}
			if len(difficultPoints) > 0 {
				lessonArgs["difficultPoints"] = difficultPoints
			}
			actions = append(actions, ResultCardAction{
				ID:      "draft-review-lesson-" + assignmentID,
				Label:   "生成讲评教案",
				Kind:    "invoke_tool",
				Variant: "secondary",
				Payload: map[string]any{
					"toolName": "create_and_save_lesson_plan",
					"args":     lessonArgs,
				},
			})
		}
		actions = append(actions, ResultCardAction{
			ID:      "open-grading-panel",
			Label:   "在作业批改页查看",
			Kind:    "navigate",
			Variant: "secondary",
			Payload: map[string]any{
				"tab":          "grading",
				"assignmentId": assignmentID,
			},
		})
	}

	chips := []ResultCardFollowUpChip{
		{
			ID:     "qa-explain-distractors",
			Label:  "拆解高频混淆干扰项",
			Prompt: fmt.Sprintf("请针对作业「%s」中得分率最低的几道题，分析高频干扰项背后的思维误区并给出课堂讲解切入点。", fallbackText(titleZh, assignmentID)),
		},
		{
			ID:     "qa-variant-questions",
			Label:  "生成同源变式巩固题",
			Prompt: fmt.Sprintf("请基于作业「%s」的薄弱题，设计 3 道梯度递进的变式巩固练习题。", fallbackText(titleZh, assignmentID)),
		},
	}

	rawPayload := map[string]any{
		"assignmentId":     assignmentID,
		"classId":          classID,
		"titleZh":          fallbackText(titleZh, assignmentID),
		"topic":            fmt.Sprintf("%s 讲评教案", fallbackText(titleZh, assignmentID)),
		"totalSubmissions": totalSubmissions,
		"totalQuestions":   len(questions),
		"lowScoreCount":    lowScoreCount,
		"knowledgePoints":  knowledgePoints,
		"difficultPoints":  difficultPoints,
		"questions":        payloadQuestions,
		"truncated":        truncated,
	}

	return GenerativeUIArtifact{
		SchemaVersion: DefaultResultCardSchemaVersion,
		UIComponent:   UIComponentQuestionAnalytics,
		UIPayload:     SanitizeUIPayload(rawPayload),
		Actions:       actions,
		FollowUpChips: chips,
	}
}

// BuildQuestionBankPayload builds the question_bank generative UI artifact
// for search_school_question_bank with bounded items and teacher-only actions.
func BuildQuestionBankPayload(
	filters map[string]any,
	questions []repository.SchoolQuestionItem,
	totalCount int,
	userRole string,
) GenerativeUIArtifact {
	truncated := len(questions) > maxPayloadQuestionBankItems || totalCount > len(questions)
	displayList := questions
	if len(displayList) > maxPayloadQuestionBankItems {
		displayList = displayList[:maxPayloadQuestionBankItems]
	}

	payloadQuestions := make([]map[string]any, 0, len(displayList))
	subjectSet := make(map[string]bool)
	for _, q := range displayList {
		if strings.TrimSpace(q.SubjectCode) != "" {
			subjectSet[strings.TrimSpace(q.SubjectCode)] = true
		}
		kps := q.KnowledgePoints
		if len(kps) > 6 {
			kps = kps[:6]
		}
		payloadQuestions = append(payloadQuestions, map[string]any{
			"id":              q.ID,
			"subjectCode":     q.SubjectCode,
			"questionType":    q.QuestionType,
			"difficulty":      q.Difficulty,
			"prompt":          textutil.TruncateRunes(q.Prompt, 120),
			"knowledgePoints": kps,
			"usageCount":      q.UsageCount,
			"gradeLevel":      q.GradeLevel,
		})
	}

	actions := make([]ResultCardAction, 0, 2)
	if userRole == "teacher" || userRole == "admin" {
		actions = append(actions,
			ResultCardAction{
				ID:      "open-question-bank-grading",
				Label:   "前往作业发布组卷",
				Kind:    "navigate",
				Variant: "secondary",
				Payload: map[string]any{"tab": "grading"},
			},
			ResultCardAction{
				ID:      "draft-quiz-from-bank",
				Label:   "基于检索结果起草测验",
				Kind:    "prompt",
				Variant: "primary",
				Payload: map[string]any{
					"prompt": fmt.Sprintf("请从刚刚检索到的 %d 道校本题库题目中，挑选难易搭配合理的 5 道题，帮我起草一份随堂小测作业。", len(payloadQuestions)),
				},
			},
		)
	}

	chips := []ResultCardFollowUpChip{
		{
			ID:     "qbank-filter-hard",
			Label:  "筛选拔高难度题",
			Prompt: "请在校本题库中进一步筛选拔高（hard）难度的题目用于分层培优。",
		},
		{
			ID:     "qbank-group-by-kp",
			Label:  "按知识点归类汇总",
			Prompt: "请把这些校本题库题目按知识点和题型做一份结构化归类清单。",
		},
	}

	rawPayload := map[string]any{
		"totalCount":   totalCount,
		"displayCount": len(payloadQuestions),
		"subjectCount": len(subjectSet),
		"filters":      filters,
		"questions":    payloadQuestions,
		"truncated":    truncated,
	}

	return GenerativeUIArtifact{
		SchemaVersion: DefaultResultCardSchemaVersion,
		UIComponent:   UIComponentQuestionBank,
		UIPayload:     SanitizeUIPayload(rawPayload),
		Actions:       actions,
		FollowUpChips: chips,
	}
}

// BuildCompanionOverviewPayload builds the companion_overview generative UI artifact
// for get_child_companion_overview with warm parent-safe actions (never emitting teacher write tools).
func BuildCompanionOverviewPayload(
	studentID, childName string,
	enrolledCount int,
	avgScore any,
	attendanceRate int,
	todayTimetable []map[string]any,
	actionableAssignments []map[string]any,
	weakKnowledgePoints []map[string]any,
	tutorSummary *repository.TutorReviewSummary,
	reportCount int,
	userRole string,
) GenerativeUIArtifact {
	truncated := false
	tt := todayTimetable
	if len(tt) > 10 {
		tt = tt[:10]
		truncated = true
	}
	asgs := actionableAssignments
	if len(asgs) > 10 {
		asgs = asgs[:10]
		truncated = true
	}
	weaks := weakKnowledgePoints
	if len(weaks) > 10 {
		weaks = weaks[:10]
		truncated = true
	}

	tutorMap := map[string]any{
		"windowDays":               7,
		"recentSessionCount":       0,
		"totalHintsUsed":           0,
		"unacknowledgedAlertCount": 0,
		"openCrisisAlertCount":     0,
		"topStuckKnowledgePoints":  []map[string]any{},
	}
	if tutorSummary != nil {
		stuck := make([]map[string]any, 0, min(len(tutorSummary.TopStuckKnowledgePoints), 5))
		for i, kp := range tutorSummary.TopStuckKnowledgePoints {
			if i >= 5 {
				break
			}
			stuck = append(stuck, map[string]any{
				"subject":        kp.Subject,
				"knowledgePoint": kp.KnowledgePoint,
				"sessionCount":   kp.SessionCount,
				"hintsUsed":      kp.HintsUsed,
			})
		}
		tutorMap["windowDays"] = tutorSummary.WindowDays
		tutorMap["recentSessionCount"] = tutorSummary.RecentSessionCount
		tutorMap["totalHintsUsed"] = tutorSummary.TotalHintsUsed
		tutorMap["unacknowledgedAlertCount"] = tutorSummary.UnacknowledgedAlertCount
		tutorMap["openCrisisAlertCount"] = tutorSummary.OpenCrisisAlertCount
		tutorMap["topStuckKnowledgePoints"] = stuck
	}

	// Strictly parent-safe actions only (read tools or parent navigation, never teacher write tools).
	actions := make([]ResultCardAction, 0, 3)
	if userRole == "parent" {
		if studentID != "" {
			actions = append(actions,
				ResultCardAction{
					ID:      "parent-check-overrides-" + studentID,
					Label:   "核对本周临时调代课",
					Kind:    "invoke_tool",
					Variant: "primary",
					Payload: map[string]any{
						"toolName": "get_child_timetable_overrides",
						"args":     map[string]any{"studentId": studentID},
					},
				},
				ResultCardAction{
					ID:      "parent-check-praise-" + studentID,
					Label:   "查看近期课堂表扬",
					Kind:    "invoke_tool",
					Variant: "secondary",
					Payload: map[string]any{
						"toolName": "get_child_behavior_praise",
						"args":     map[string]any{"studentId": studentID, "limit": 10},
					},
				},
			)
		}
		actions = append(actions, ResultCardAction{
			ID:      "open-parent-overview",
			Label:   "前往伴学概览",
			Kind:    "navigate",
			Variant: "secondary",
			Payload: map[string]any{"tab": "overview"},
		})
	}

	chips := []ResultCardFollowUpChip{
		{
			ID:     "companion-tonight-plan",
			Label:  "生成今晚 20 分钟伴学清单",
			Prompt: fmt.Sprintf("结合 %s 今日课程、待办作业与近期薄弱点，给我一份温和无压力的今晚 20 分钟家庭伴学清单。", childName),
		},
		{
			ID:     "companion-ack-announcements",
			Label:  "查看待确认学校公告",
			Prompt: "帮我查看近期是否有待确认已读回执的学校公告。",
		},
	}

	rawPayload := map[string]any{
		"studentId":             studentID,
		"childName":             childName,
		"enrolledCount":         enrolledCount,
		"averageScore":          avgScore,
		"attendanceRate":        attendanceRate,
		"reportCount":           reportCount,
		"todayTimetable":        tt,
		"actionableAssignments": asgs,
		"weakKnowledgePoints":   weaks,
		"tutorSummary":          tutorMap,
		"truncated":             truncated,
	}

	return GenerativeUIArtifact{
		SchemaVersion: DefaultResultCardSchemaVersion,
		UIComponent:   UIComponentCompanionOverview,
		UIPayload:     SanitizeUIPayload(rawPayload),
		Actions:       actions,
		FollowUpChips: chips,
	}
}

// BuildBehaviorPraisePayload builds the behavior_praise generative UI artifact
// for get_child_behavior_praise with personal-only growth records and parent-safe actions.
func BuildBehaviorPraisePayload(
	studentID string,
	totalPoints, positiveCount, needsWorkCount int,
	logs []repository.BehaviorLog,
	userRole string,
) GenerativeUIArtifact {
	truncated := len(logs) > maxPayloadBehaviorLogs
	displayLogs := logs
	if len(displayLogs) > maxPayloadBehaviorLogs {
		displayLogs = displayLogs[:maxPayloadBehaviorLogs]
	}

	payloadLogs := make([]map[string]any, 0, len(displayLogs))
	for _, l := range displayLogs {
		payloadLogs = append(payloadLogs, map[string]any{
			"id":          l.ID,
			"labelZh":     l.LabelZh,
			"category":    l.Category,
			"delta":       l.Delta,
			"teacherName": fallbackText(strings.TrimSpace(l.TeacherName), "任课教师"),
			"className":   strings.TrimSpace(l.ClassName),
			"comment":     textutil.TruncateRunes(strings.TrimSpace(l.Comment), 120),
			"createdAt":   l.CreatedAt,
		})
	}

	actions := make([]ResultCardAction, 0, 2)
	if userRole == "parent" && studentID != "" {
		actions = append(actions,
			ResultCardAction{
				ID:      "praise-view-overview-" + studentID,
				Label:   "查看伴学概览",
				Kind:    "invoke_tool",
				Variant: "secondary",
				Payload: map[string]any{
					"toolName": "get_child_companion_overview",
					"args":     map[string]any{"studentId": studentID},
				},
			},
			ResultCardAction{
				ID:      "praise-view-overrides-" + studentID,
				Label:   "核对本周临时调代课",
				Kind:    "invoke_tool",
				Variant: "secondary",
				Payload: map[string]any{
					"toolName": "get_child_timetable_overrides",
					"args":     map[string]any{"studentId": studentID},
				},
			},
		)
	}

	chips := []ResultCardFollowUpChip{
		{
			ID:     "praise-encourage-script",
			Label:  "生成亲子鼓励话术",
			Prompt: "结合孩子最近的课堂表扬记录，给我 3 句具体真诚的家庭鼓励话术",
		},
		{
			ID:     "check-week-overrides",
			Label:  "核对本周临时调代课",
			Prompt: "帮我核对孩子本周是否有临时调课、代课或停课安排",
		},
		{
			ID:     "check-unread-announcements",
			Label:  "确认未读学校公告回执",
			Prompt: "帮我查看并确认未读的学校公告回执",
		},
	}

	rawPayload := map[string]any{
		"studentId":      studentID,
		"totalPoints":    totalPoints,
		"positiveCount":  positiveCount,
		"needsWorkCount": needsWorkCount,
		"logs":           payloadLogs,
		"truncated":      truncated,
	}

	return GenerativeUIArtifact{
		SchemaVersion: DefaultResultCardSchemaVersion,
		UIComponent:   UIComponentBehaviorPraise,
		UIPayload:     SanitizeUIPayload(rawPayload),
		Actions:       actions,
		FollowUpChips: chips,
	}
}

// BuildTimetableOverridesPayload builds the timetable_overrides generative UI artifact
// for both parent get_child_timetable_overrides and teacher/admin list_timetable_overrides,
// keeping role-specific actions and follow-up chips strictly isolated.
func BuildTimetableOverridesPayload(
	scopeID, fromDate, toDate string,
	overrides []repository.TimetableDateOverride,
	userRole string,
) GenerativeUIArtifact {
	truncated := len(overrides) > maxPayloadTimetableOverrides
	cancelCount, adjustCount := 0, 0
	payloadOverrides := make([]map[string]any, 0, min(len(overrides), maxPayloadTimetableOverrides))

	isTeacherOrAdmin := userRole == "teacher" || userRole == "admin"

	for i, ov := range overrides {
		if strings.EqualFold(ov.OverrideType, "cancel") || strings.EqualFold(ov.OverrideType, "cancelled") {
			cancelCount++
		} else {
			adjustCount++
		}
		if i >= maxPayloadTimetableOverrides {
			continue
		}
		ovEntry := map[string]any{
			"id":             ov.ID,
			"classId":        ov.ClassID,
			"className":      strings.TrimSpace(ov.ClassName),
			"overrideDate":   ov.OverrideDate,
			"overrideType":   ov.OverrideType,
			"typeLabel":      formatOverrideTypeLabel(ov.OverrideType),
			"periodLabel":    strings.TrimSpace(ov.PeriodLabel),
			"startTime":      strings.TrimSpace(ov.StartTime),
			"endTime":        strings.TrimSpace(ov.EndTime),
			"subject":        strings.TrimSpace(ov.Subject),
			"teacherName":    strings.TrimSpace(ov.TeacherName),
			"room":           strings.TrimSpace(ov.Room),
			"reason":         textutil.TruncateRunes(strings.TrimSpace(ov.Reason), 100),
			"handoverStatus": strings.TrimSpace(ov.HandoverStatus),
			"handoverNote":   textutil.TruncateRunes(strings.TrimSpace(ov.HandoverNote), 200),
		}
		if ov.HandoverRespondedAt != nil && strings.TrimSpace(*ov.HandoverRespondedAt) != "" {
			ovEntry["handoverRespondedAt"] = strings.TrimSpace(*ov.HandoverRespondedAt)
		}
		if strings.TrimSpace(ov.PostClassProgress) != "" {
			ovEntry["postClassProgress"] = textutil.TruncateRunes(strings.TrimSpace(ov.PostClassProgress), 200)
		}
		if ov.LessonPlanID != nil && strings.TrimSpace(*ov.LessonPlanID) != "" {
			ovEntry["lessonPlanId"] = strings.TrimSpace(*ov.LessonPlanID)
		}
		if isTeacherOrAdmin && strings.EqualFold(ov.OverrideType, "substitute") && ov.ID != "" {
			ovEntry["actions"] = []ResultCardAction{
				{
					ID:      "view-handover-pack-" + ov.ID,
					Label:   "查看交接包",
					Kind:    "invoke_tool",
					Variant: "secondary",
					Payload: map[string]any{
						"toolName": "get_timetable_override_handover_pack",
						"args":     map[string]any{"overrideId": ov.ID},
					},
				},
			}
		}
		payloadOverrides = append(payloadOverrides, ovEntry)
	}

	actions := make([]ResultCardAction, 0, 2)
	if userRole == "parent" && scopeID != "" {
		actions = append(actions,
			ResultCardAction{
				ID:      "overrides-view-praise-" + scopeID,
				Label:   "查看近期课堂表扬",
				Kind:    "invoke_tool",
				Variant: "secondary",
				Payload: map[string]any{
					"toolName": "get_child_behavior_praise",
					"args":     map[string]any{"studentId": scopeID, "limit": 10},
				},
			},
			ResultCardAction{
				ID:      "overrides-view-overview-" + scopeID,
				Label:   "查看伴学概览",
				Kind:    "invoke_tool",
				Variant: "secondary",
				Payload: map[string]any{
					"toolName": "get_child_companion_overview",
					"args":     map[string]any{"studentId": scopeID},
				},
			},
		)
	}

	var chips []ResultCardFollowUpChip
	if isTeacherOrAdmin {
		chips = []ResultCardFollowUpChip{
			{
				ID:     "check-regular-timetable-conflicts",
				Label:  "查看常规课表冲突",
				Prompt: "帮我检查本周常规课表是否存在教师或教室冲突",
			},
			{
				ID:     "create-timetable-override",
				Label:  "安排新的临时调代课",
				Prompt: "帮我为班级安排一条新的单日临时调课或代课记录",
			},
			{
				ID:     "publish-override-announcement",
				Label:  "发布调课班级公告",
				Prompt: "帮我起草一条通知学生和家长的临时调代课班级公告",
			},
		}
	} else {
		chips = []ResultCardFollowUpChip{
			{
				ID:     "view-regular-timetable",
				Label:  "查看常规周课表",
				Prompt: "查看孩子本周常规课表安排",
			},
			{
				ID:     "view-child-praise",
				Label:  "查看近期课堂表扬",
				Prompt: "查看孩子近期获得的课堂表扬和成长记录",
			},
			{
				ID:     "ack-unread-announcements",
				Label:  "确认未读学校公告回执",
				Prompt: "帮我查看并确认未读的学校公告回执",
			},
		}
	}

	rawPayload := map[string]any{
		"fromDate":    fromDate,
		"toDate":      toDate,
		"totalCount":  len(overrides),
		"adjustCount": adjustCount,
		"cancelCount": cancelCount,
		"overrides":   payloadOverrides,
		"truncated":   truncated,
	}
	if isTeacherOrAdmin {
		rawPayload["classId"] = scopeID
		rawPayload["scope"] = "school"
		if strings.TrimSpace(scopeID) != "" {
			rawPayload["scope"] = "class"
		}
	} else {
		rawPayload["studentId"] = scopeID
	}

	return GenerativeUIArtifact{
		SchemaVersion: DefaultResultCardSchemaVersion,
		UIComponent:   UIComponentTimetableOverrides,
		UIPayload:     SanitizeUIPayload(rawPayload),
		Actions:       actions,
		FollowUpChips: chips,
	}
}

// BuildSubjectToolCardPayload 构建学科互动教具 GenUI 卡片载荷（uiComponent = "subject_tool"）。
func BuildSubjectToolCardPayload(payload subjecttool.SanitizedPayload, userRole string) GenerativeUIArtifact {
	rawPayload := map[string]any{
		"toolId":       payload.ToolID,
		"title":        payload.Title,
		"subject":      payload.Subject,
		"initialState": payload.InitialState,
		"mode":         payload.Mode,
	}
	if payload.Caption != "" {
		rawPayload["caption"] = payload.Caption
	}
	if payload.GuidingQuestion != "" {
		rawPayload["guidingQuestion"] = payload.GuidingQuestion
	}

	var chips []ResultCardFollowUpChip
	switch payload.ToolID {
	case subjecttool.ToolPeriodicTable:
		if userRole == "student" {
			chips = []ResultCardFollowUpChip{
				{ID: "st-pt-trend", Label: "对比同主族元素规律", Prompt: "请结合刚才的元素周期表，用苏格拉底提问引导我比较同主族元素的金属性变化规律。"},
				{ID: "st-pt-shell", Label: "理解最外层电子数", Prompt: "能结合元素周期表上的高亮元素，一步步启发我理解最外层电子数和化合价的关系吗？"},
			}
		} else if userRole == "parent" {
			chips = []ResultCardFollowUpChip{
				{ID: "st-pt-parent", Label: "亲子趣味记忆法", Prompt: "今晚在家怎么用元素周期表和孩子做 10 分钟的趣味元素互动问答？"},
			}
		} else {
			chips = []ResultCardFollowUpChip{
				{ID: "st-pt-teach", Label: "设计课堂探究问题", Prompt: "请基于当前高亮元素，为课堂演示设计 2 道递进式周期律探究提问。"},
			}
		}
	case subjecttool.ToolGeometryFunctionBoard:
		if userRole == "student" {
			chips = []ResultCardFollowUpChip{
				{ID: "st-geo-param", Label: "探究参数变化影响", Prompt: "我拖动了画板里的参数滑块，能通过提问帮我总结参数变化对图像对称轴和开口的影响吗？"},
				{ID: "st-geo-check", Label: "检验关键特征点", Prompt: "如何结合坐标系里的关键点，自己验证我的推导步骤是否合理？"},
			}
		} else if userRole == "parent" {
			chips = []ResultCardFollowUpChip{
				{ID: "st-geo-parent", Label: "家长直观引导话术", Prompt: "如何用画板里的图像变化，用通俗温和的方式陪孩子理解函数参数的作用？"},
			}
		} else {
			chips = []ResultCardFollowUpChip{
				{ID: "st-geo-teach", Label: "生成变式演示建议", Prompt: "请结合当前函数/几何画板，推荐 2 组适合课堂对比演示的参数组合。"},
			}
		}
	case subjecttool.ToolCircuitLab:
		if userRole == "student" {
			chips = []ResultCardFollowUpChip{
				{ID: "st-cir-ohm", Label: "探究电阻变化规律", Prompt: "请结合刚才的电路实验台，一步步启发我分析增大电阻时电流和分压为什么会这样变。"},
				{ID: "st-cir-switch", Label: "分析开关通断影响", Prompt: "如果断开支路开关，干路电流和另一个元件的亮度会怎么变化？先别告诉我答案，引导我分析。"},
			}
		} else if userRole == "parent" {
			chips = []ResultCardFollowUpChip{
				{ID: "st-cir-parent", Label: "生活类比讲解电路", Prompt: "怎样结合这个直流电路实验台，用生活里的水流类比陪孩子轻松理解串并联？"},
			}
		} else {
			chips = []ResultCardFollowUpChip{
				{ID: "st-cir-teach", Label: "设计实验观察记录表", Prompt: "请围绕当前电路拓扑设计一份简短的课堂实验观察与猜想引导单。"},
			}
		}
	case subjecttool.ToolMathFunctionGrapher:
		if userRole == "student" {
			chips = []ResultCardFollowUpChip{
				{ID: "st-mfg-deriv", Label: "探究导数与切线斜率", Prompt: "请结合刚才的函数图像计算器，用苏格拉底提问引导我理解导数和切线斜率的关系。"},
				{ID: "st-mfg-integ", Label: "理解定积分几何意义", Prompt: "能结合曲线下方阴影面积，一步步启发我理解定积分的几何意义吗？"},
			}
		} else if userRole == "parent" {
			chips = []ResultCardFollowUpChip{
				{ID: "st-mfg-parent", Label: "亲子直观理解函数", Prompt: "怎么用函数曲线变化图，温和直观地陪孩子理解函数单调性与极值？"},
			}
		} else {
			chips = []ResultCardFollowUpChip{
				{ID: "st-mfg-teach", Label: "设计课堂变式函数组", Prompt: "请基于当前函数计算器，推荐 2 组适合课堂对比讲解的导数或极值变式函数。"},
			}
		}
	case subjecttool.ToolPhysicsMechanicsLab:
		if userRole == "student" {
			chips = []ResultCardFollowUpChip{
				{ID: "st-mech-traj", Label: "分析轨迹与受力关系", Prompt: "请结合刚才的力学实验台，通过提问引导我分析初速度、角度与受力分解的关系。"},
			}
		} else if userRole == "parent" {
			chips = []ResultCardFollowUpChip{
				{ID: "st-mech-parent", Label: "生活现象联系力学", Prompt: "怎样结合力学仿真实验台，用投篮或滑梯等生活场景陪孩子理解抛体与受力？"},
			}
		} else {
			chips = []ResultCardFollowUpChip{
				{ID: "st-mech-teach", Label: "设计控制变量实验单", Prompt: "请围绕当前力学仿真模块设计一份控制变量探究任务单。"},
			}
		}
	case subjecttool.ToolPhysicsOpticsLab:
		if userRole == "student" {
			chips = []ResultCardFollowUpChip{
				{ID: "st-opt-img", Label: "总结透镜成像规律", Prompt: "请结合光学实验台的光路变化，引导我自己归纳物距、像距与实虚像的规律。"},
			}
		} else if userRole == "parent" {
			chips = []ResultCardFollowUpChip{
				{ID: "st-opt-parent", Label: "亲子趣味光学实验", Prompt: "怎么结合透镜成像和折射实验台，和孩子一起讨论放大镜与近视镜的原理？"},
			}
		} else {
			chips = []ResultCardFollowUpChip{
				{ID: "st-opt-teach", Label: "设计光路作图提问", Prompt: "请基于当前光学实验台设计 2 道递进式课堂光路作图与成像分析问题。"},
			}
		}
	case subjecttool.ToolPhysicsEMThermoLab:
		if userRole == "student" {
			chips = []ResultCardFollowUpChip{
				{ID: "st-emt-law", Label: "探究场线与状态规律", Prompt: "请结合电磁与热力学实验台，启发我分析参数变化对受力方向或状态参量的影响。"},
			}
		} else if userRole == "parent" {
			chips = []ResultCardFollowUpChip{
				{ID: "st-emt-parent", Label: "通俗讲解电磁与热学", Prompt: "怎样用通俗易懂的语言结合仿真实验台陪孩子理解电磁感应或热力学循环？"},
			}
		} else {
			chips = []ResultCardFollowUpChip{
				{ID: "st-emt-teach", Label: "设计演示对比环节", Prompt: "请为当前电磁/热力学实验模块设计一组课堂对比演示参数与提问。"},
			}
		}
	case subjecttool.ToolChemistrySolutionLab:
		if userRole == "student" {
			chips = []ResultCardFollowUpChip{
				{ID: "st-chem-ph", Label: "分析滴定突跃与构型", Prompt: "请结合化学实验台，用启发式提问帮我分析酸碱滴定突跃或分子空间构型的成因。"},
			}
		} else if userRole == "parent" {
			chips = []ResultCardFollowUpChip{
				{ID: "st-chem-parent", Label: "生活酸碱趣味科普", Prompt: "如何结合溶液 pH 实验台，用生活中的醋和小苏打陪孩子理解酸碱中和？"},
			}
		} else {
			chips = []ResultCardFollowUpChip{
				{ID: "st-chem-teach", Label: "设计滴定/配平练习", Prompt: "请结合当前化学实验台设计 2 道课堂互动探究问题。"},
			}
		}
	case subjecttool.ToolBiologyLab:
		if userRole == "student" {
			chips = []ResultCardFollowUpChip{
				{ID: "st-bio-exp", Label: "探究遗传与生理规律", Prompt: "请结合生物实验台，一步步启发我分析实验现象背后的细胞或遗传规律。"},
			}
		} else if userRole == "parent" {
			chips = []ResultCardFollowUpChip{
				{ID: "st-bio-parent", Label: "亲子探索生命科学", Prompt: "今晚如何用生物显微与遗传实验台，和孩子做 10 分钟有趣的生命科学互动问答？"},
			}
		} else {
			chips = []ResultCardFollowUpChip{
				{ID: "st-bio-teach", Label: "设计生物探究任务", Prompt: "请围绕当前生物实验台模块设计一份课堂观察与假设验证任务单。"},
			}
		}
	case subjecttool.ToolGeographyAstronomyLab:
		if userRole == "student" {
			chips = []ResultCardFollowUpChip{
				{ID: "st-geoast-exp", Label: "分析地形与天文变化", Prompt: "请结合地理天文实验台，引导我分析等高线疏密或太阳高度角变化背后的地理原理。"},
			}
		} else if userRole == "parent" {
			chips = []ResultCardFollowUpChip{
				{ID: "st-geoast-parent", Label: "亲子观察四季与时区", Prompt: "怎样结合地理天文实验台，陪孩子直观理解时差、月相和四季更替？"},
			}
		} else {
			chips = []ResultCardFollowUpChip{
				{ID: "st-geoast-teach", Label: "设计地理情境提问", Prompt: "请基于当前地理天文实验台设计 2 道情境化课堂读图探究问题。"},
			}
		}
	}

	return GenerativeUIArtifact{
		SchemaVersion: DefaultResultCardSchemaVersion,
		UIComponent:   UIComponentSubjectTool,
		UIPayload:     SanitizeUIPayload(rawPayload),
		FollowUpChips: chips,
	}
}

func formatEducationStageLabel(stage string) string {
	switch strings.ToLower(strings.TrimSpace(stage)) {
	case "elementary":
		return "小学"
	case "middle":
		return "初中"
	case "high":
		return "高中"
	default:
		if strings.TrimSpace(stage) != "" {
			return stage
		}
		return "初中"
	}
}

func truncateStringList(items []string, limit int, maxRune int) ([]string, bool) {
	if len(items) == 0 {
		return []string{}, false
	}
	truncated := len(items) > limit
	n := min(len(items), limit)
	out := make([]string, 0, n)
	for i := range n {
		s := strings.TrimSpace(items[i])
		if s == "" {
			continue
		}
		out = append(out, textutil.TruncateRunes(s, maxRune))
	}
	return out, truncated
}

// BuildLessonPlanCardPayload 构建教案预览与保存卡片载荷（uiComponent = "lesson_plan_card"），
// 接入 create_and_save_lesson_plan 与 get_lesson_plan_detail。
func BuildLessonPlanCardPayload(lp *repository.LessonPlanItem, mode string) GenerativeUIArtifact {
	if lp == nil {
		return GenerativeUIArtifact{
			SchemaVersion: DefaultResultCardSchemaVersion,
			UIComponent:   UIComponentLessonPlanCard,
			UIPayload:     SanitizeUIPayload(map[string]any{"mode": mode}),
		}
	}
	if mode == "" {
		mode = "detail"
	}

	classID := ""
	if lp.ClassID != nil {
		classID = strings.TrimSpace(*lp.ClassID)
	}
	textbookID := ""
	if lp.TextbookID != nil {
		textbookID = strings.TrimSpace(*lp.TextbookID)
	}
	chapterID := ""
	if lp.ChapterID != nil {
		chapterID = strings.TrimSpace(*lp.ChapterID)
	}

	objectives, objTrunc := truncateStringList(lp.Objectives, maxPayloadLessonPlanSteps, 180)
	keyPoints, kpTrunc := truncateStringList(lp.KeyPoints, maxPayloadLessonPlanSteps, 180)
	difficultPoints, dpTrunc := truncateStringList(lp.DifficultPoints, maxPayloadLessonPlanSteps, 180)

	flowTrunc := len(lp.TeachingFlow) > maxPayloadLessonPlanSteps
	flowLimit := min(len(lp.TeachingFlow), maxPayloadLessonPlanSteps)
	flowItems := make([]map[string]any, 0, flowLimit)
	for i := range flowLimit {
		step := lp.TeachingFlow[i]
		stepTitle := fallbackText(mapStr(step, "title"), fallbackText(mapStr(step, "phase"), fallbackText(mapStr(step, "step"), fmt.Sprintf("环节 %d", i+1))))
		stepDur := mapInt(step, "durationMinutes")
		if stepDur == 0 {
			stepDur = mapInt(step, "minutes")
		}
		stepActivity := fallbackText(mapStr(step, "activity"), fallbackText(mapStr(step, "description"), mapStr(step, "content")))
		flowItems = append(flowItems, map[string]any{
			"index":           i + 1,
			"title":           textutil.TruncateRunes(stepTitle, 80),
			"durationMinutes": stepDur,
			"activity":        textutil.TruncateRunes(stepActivity, 200),
		})
	}

	exTrunc := len(lp.DifferentiatedExercises) > maxPayloadLessonPlanSteps
	exLimit := min(len(lp.DifferentiatedExercises), maxPayloadLessonPlanSteps)
	exerciseItems := make([]map[string]any, 0, exLimit)
	for i := range exLimit {
		ex := lp.DifferentiatedExercises[i]
		level := fallbackText(mapStr(ex, "level"), fallbackText(mapStr(ex, "tier"), "分层练习"))
		prompt := fallbackText(mapStr(ex, "prompt"), fallbackText(mapStr(ex, "question"), fallbackText(mapStr(ex, "title"), mapStr(ex, "content"))))
		exerciseItems = append(exerciseItems, map[string]any{
			"index":  i + 1,
			"level":  textutil.TruncateRunes(level, 32),
			"prompt": textutil.TruncateRunes(prompt, 220),
		})
	}

	navPayload := map[string]any{
		"tab":          "lesson-prep",
		"lessonPlanId": lp.ID,
	}
	if classID != "" {
		navPayload["classId"] = classID
	}

	actions := []ResultCardAction{
		{
			ID:      "open-lesson-prep-" + lp.ID,
			Label:   "前往备课室查看",
			Kind:    "navigate",
			Variant: "primary",
			Payload: navPayload,
		},
		{
			ID:      "gen-homework-" + lp.ID,
			Label:   "生成配套作业",
			Kind:    "prompt",
			Variant: "secondary",
			Payload: map[string]any{
				"prompt": fmt.Sprintf("请基于教案《%s》（%s · %d 年级）的教学目标与重难点，设计一份包含基础题与提升题的配套课后作业。", lp.Topic, lp.Subject, lp.GradeLevel),
			},
		},
	}

	chips := []ResultCardFollowUpChip{
		{
			ID:     "lp-chip-exercises",
			Label:  "细化分层练习题",
			Prompt: fmt.Sprintf("请为教案《%s》补充基础、提高、拓展三个层次的课堂巩固练习题。", lp.Topic),
		},
		{
			ID:     "lp-chip-board",
			Label:  "优化板书与课堂提问",
			Prompt: fmt.Sprintf("请结合教案《%s》的重难点，优化板书结构并设计 3 个递进式课堂提问。", lp.Topic),
		},
	}

	rawPayload := map[string]any{
		"mode":                    mode,
		"lessonPlanId":            lp.ID,
		"classId":                 classID,
		"textbookId":              textbookID,
		"chapterId":               chapterID,
		"stage":                   lp.Stage,
		"stageLabel":              formatEducationStageLabel(lp.Stage),
		"gradeLevel":              lp.GradeLevel,
		"subject":                 lp.Subject,
		"topic":                   lp.Topic,
		"durationMinutes":         lp.DurationMinutes,
		"objectives":              objectives,
		"keyPoints":               keyPoints,
		"difficultPoints":         difficultPoints,
		"teachingFlow":            flowItems,
		"differentiatedExercises": exerciseItems,
		"notes":                   textutil.TruncateRunes(strings.TrimSpace(lp.Notes), 600),
		"truncated":               objTrunc || kpTrunc || dpTrunc || flowTrunc || exTrunc,
	}

	return GenerativeUIArtifact{
		SchemaVersion: DefaultResultCardSchemaVersion,
		UIComponent:   UIComponentLessonPlanCard,
		UIPayload:     SanitizeUIPayload(rawPayload),
		Actions:       actions,
		FollowUpChips: chips,
	}
}

// BuildTextbookCurriculumSearchPayload 构建教材课标检索卡片载荷（uiComponent = "textbook_courseware_search"）。
func BuildTextbookCurriculumSearchPayload(
	bindings []repository.TextbookBinding,
	chapterContext map[string]any,
	userRole, classID, textbookID, chapterID string,
) GenerativeUIArtifact {
	isTeacherOrAdmin := userRole == "teacher" || userRole == "admin"
	targetTab := resolveCitationTargetTab(userRole, "textbook")

	truncated := len(bindings) > maxPayloadTextbookBindings
	displayBindings := bindings
	if truncated {
		displayBindings = bindings[:maxPayloadTextbookBindings]
	}

	payloadBindings := make([]map[string]any, 0, len(displayBindings))
	for _, b := range displayBindings {
		tbTitle := fallbackText(b.TitleZh, b.TextbookID)
		entry := map[string]any{
			"id":          b.ID,
			"textbookId":  b.TextbookID,
			"classId":     b.ClassID,
			"className":   b.ClassName,
			"titleZh":     tbTitle,
			"subjectZh":   b.SubjectZh,
			"editionName": b.EditionName,
			"gradeLevel":  b.GradeLevel,
			"semester":    b.Semester,
		}
		if b.TextbookID != "" {
			entry["locateAction"] = ResultCardAction{
				ID:      "locate-tb-" + b.ID,
				Label:   "定位教材",
				Kind:    "navigate",
				Variant: "secondary",
				Payload: map[string]any{
					"tab":        targetTab,
					"classId":    b.ClassID,
					"textbookId": b.TextbookID,
				},
			}
			if isTeacherOrAdmin {
				entry["prepAction"] = ResultCardAction{
					ID:      "prep-tb-" + b.ID,
					Label:   "基于教材备课",
					Kind:    "prompt",
					Variant: "primary",
					Payload: map[string]any{
						"prompt": fmt.Sprintf("请结合教材《%s》（%s · %s）的课标要求，为 %s 设计下一课时的教案大纲。", tbTitle, b.SubjectZh, b.EditionName, fallbackText(b.ClassName, "当前班级")),
					},
				}
			}
		}
		payloadBindings = append(payloadBindings, entry)
	}

	var ctxPayload map[string]any
	if chapterContext != nil {
		rawChapters, _ := toAnySlice(chapterContext["chapters"])
		chapters := make([]map[string]any, 0, min(len(rawChapters), 10))
		for i, rc := range rawChapters {
			if i >= 10 {
				truncated = true
				break
			}
			cm, ok := convertStructOrMap(rc)
			if !ok {
				continue
			}
			chapters = append(chapters, map[string]any{
				"id":        mapStr(cm, "id"),
				"titleZh":   fallbackText(mapStr(cm, "titleZh"), mapStr(cm, "title")),
				"keyPoints": textutil.TruncateRunes(mapStr(cm, "keyPoints"), 160),
			})
		}
		ctxPayload = map[string]any{
			"textbookId":         fallbackText(textbookID, mapStr(chapterContext, "id")),
			"requestedChapterId": fallbackText(chapterID, mapStr(chapterContext, "requestedChapterId")),
			"titleZh":            mapStr(chapterContext, "titleZh"),
			"editionName":        mapStr(chapterContext, "editionName"),
			"curriculumStandard": textutil.TruncateRunes(mapStr(chapterContext, "curriculumStandard"), 320),
			"chapters":           chapters,
		}
	}

	actions := make([]ResultCardAction, 0, 2)
	if isTeacherOrAdmin {
		navPayload := map[string]any{"tab": "lesson-prep"}
		if classID != "" {
			navPayload["classId"] = classID
		}
		if textbookID != "" {
			navPayload["textbookId"] = textbookID
		}
		if chapterID != "" {
			navPayload["chapterId"] = chapterID
		}
		actions = append(actions,
			ResultCardAction{
				ID:      "tb-open-lesson-prep",
				Label:   "前往备课室教材库",
				Kind:    "navigate",
				Variant: "secondary",
				Payload: navPayload,
			},
			ResultCardAction{
				ID:      "tb-prep-chapter",
				Label:   "基于章节一键备课",
				Kind:    "prompt",
				Variant: "primary",
				Payload: map[string]any{
					"prompt": "请根据以上命中的教材版本与课标要点，帮我生成一份完整的 45 分钟结构化教案。",
				},
			},
		)
	} else {
		actions = append(actions, ResultCardAction{
			ID:      "tb-extract-key-points",
			Label:   "提炼章节核心考点",
			Kind:    "prompt",
			Variant: "secondary",
			Payload: map[string]any{
				"prompt": "请结合当前绑定的教材版本，帮我梳理本单元的核心概念、易错点与复习提纲。",
			},
		})
	}

	chips := []ResultCardFollowUpChip{
		{ID: "tb-chip-docs", Label: "检索配套课件文档", Prompt: "请帮我检索与这本教材配套的课件和讲义文档。"},
	}
	if isTeacherOrAdmin {
		chips = append(chips, ResultCardFollowUpChip{
			ID:     "tb-chip-quiz",
			Label:  "按课标生成随堂小测",
			Prompt: "请依据上述教材章节课标要求，设计 5 道课堂诊断练习题。",
		})
	}

	rawPayload := map[string]any{
		"mode":           "textbook",
		"userRole":       userRole,
		"totalCount":     len(bindings),
		"bindings":       payloadBindings,
		"chapterContext": ctxPayload,
		"truncated":      truncated,
	}

	return GenerativeUIArtifact{
		SchemaVersion: DefaultResultCardSchemaVersion,
		UIComponent:   UIComponentTextbookCoursewareSearch,
		UIPayload:     SanitizeUIPayload(rawPayload),
		Actions:       actions,
		FollowUpChips: chips,
	}
}

// BuildCoursewareDocumentsSearchPayload 构建课件与教材文档检索卡片载荷（uiComponent = "textbook_courseware_search"）。
func BuildCoursewareDocumentsSearchPayload(
	docs []repository.TextbookDocumentItem,
	aiContext map[string]any,
	userRole, textbookID, chapterID string,
) GenerativeUIArtifact {
	isTeacherOrAdmin := userRole == "teacher" || userRole == "admin"
	targetTab := resolveCitationTargetTab(userRole, "courseware")

	truncated := len(docs) > maxPayloadCoursewareDocs
	displayDocs := docs
	if truncated {
		displayDocs = docs[:maxPayloadCoursewareDocs]
	}

	payloadDocs := make([]map[string]any, 0, len(displayDocs))
	for _, d := range displayDocs {
		tbVal := textbookID
		if d.TextbookID != nil && strings.TrimSpace(*d.TextbookID) != "" {
			tbVal = strings.TrimSpace(*d.TextbookID)
		}
		chVal := chapterID
		if d.ChapterID != nil && strings.TrimSpace(*d.ChapterID) != "" {
			chVal = strings.TrimSpace(*d.ChapterID)
		}
		entry := map[string]any{
			"id":          d.ID,
			"filename":    d.Filename,
			"sourceType":  d.SourceType,
			"parseStatus": d.ParseStatus,
			"wordCount":   d.WordCount,
			"pageCount":   d.PageCount,
			"summaryText": textutil.TruncateRunes(strings.TrimSpace(d.SummaryText), 180),
			"textbookId":  tbVal,
			"chapterId":   chVal,
			"locateAction": ResultCardAction{
				ID:      "locate-doc-" + d.ID,
				Label:   "定位来源",
				Kind:    "navigate",
				Variant: "secondary",
				Payload: map[string]any{
					"tab":        targetTab,
					"documentId": d.ID,
					"textbookId": tbVal,
					"chapterId":  chVal,
				},
			},
		}
		if isTeacherOrAdmin {
			entry["prepAction"] = ResultCardAction{
				ID:      "prep-doc-" + d.ID,
				Label:   "基于课件备课",
				Kind:    "prompt",
				Variant: "primary",
				Payload: map[string]any{
					"prompt": fmt.Sprintf("请结合课件《%s》的核心内容与结构，帮我起草一份 45 分钟教学设计与课堂例题。", d.Filename),
				},
			}
		}
		payloadDocs = append(payloadDocs, entry)
	}

	aiIncludedCount := 0
	aiExcerpt := ""
	if aiContext != nil {
		if inc, ok := toAnySlice(aiContext["includedDocs"]); ok {
			aiIncludedCount = len(inc)
		}
		aiExcerpt = textutil.TruncateRunes(mapStr(aiContext, "contextText"), 320)
	}

	actions := make([]ResultCardAction, 0, 2)
	if isTeacherOrAdmin {
		actions = append(actions,
			ResultCardAction{
				ID:      "cw-open-library",
				Label:   "前往课件资料库",
				Kind:    "navigate",
				Variant: "secondary",
				Payload: map[string]any{"tab": "lesson-prep", "textbookId": textbookID, "chapterId": chapterID},
			},
			ResultCardAction{
				ID:      "cw-generate-plan",
				Label:   "整合命中课件备课",
				Kind:    "prompt",
				Variant: "primary",
				Payload: map[string]any{
					"prompt": "请整合上述检索命中的课件文档要点，生成一份结构化备课教案并标注教学重难点。",
				},
			},
		)
	} else {
		actions = append(actions, ResultCardAction{
			ID:      "cw-study-outline",
			Label:   "整理复习提纲",
			Kind:    "prompt",
			Variant: "secondary",
			Payload: map[string]any{
				"prompt": "请根据上述检索到的课件内容，帮我整理一份简明复习笔记与自测问题。",
			},
		})
	}

	chips := []ResultCardFollowUpChip{
		{ID: "cw-chip-summary", Label: "提炼核心知识点", Prompt: "请把这些课件文档中的核心定义、公式和例题方法提炼成清单。"},
	}

	rawPayload := map[string]any{
		"mode":            "courseware",
		"userRole":        userRole,
		"totalCount":      len(docs),
		"documents":       payloadDocs,
		"aiIncludedCount": aiIncludedCount,
		"aiExcerpt":       aiExcerpt,
		"truncated":       truncated,
	}

	return GenerativeUIArtifact{
		SchemaVersion: DefaultResultCardSchemaVersion,
		UIComponent:   UIComponentTextbookCoursewareSearch,
		UIPayload:     SanitizeUIPayload(rawPayload),
		Actions:       actions,
		FollowUpChips: chips,
	}
}

// BuildClassAssignmentListPayload 构建班级作业列表卡片载荷（uiComponent = "class_assignment_list"），
// 接入 list_class_assignments 与 create_class_assignment，严格区分教师/学生角色视图与动作权限。
func BuildClassAssignmentListPayload(
	classID string,
	assignments []map[string]any,
	userRole, mode string,
) GenerativeUIArtifact {
	isTeacherOrAdmin := userRole == "teacher" || userRole == "admin"
	if mode == "" {
		mode = "list"
	}

	truncated := len(assignments) > maxPayloadClassAssignments
	display := assignments
	if truncated {
		display = assignments[:maxPayloadClassAssignments]
	}

	publishedCount, draftCount, closedCount, pendingCount := 0, 0, 0, 0
	payloadItems := make([]map[string]any, 0, len(display))
	for _, a := range display {
		id := mapStr(a, "id")
		cid := fallbackText(mapStr(a, "classId"), classID)
		title := fallbackText(mapStr(a, "titleZh"), fallbackText(mapStr(a, "titleEn"), "未命名作业"))
		status := fallbackText(mapStr(a, "status"), "published")
		switch status {
		case "published":
			publishedCount++
		case "draft":
			draftCount++
		case "closed":
			closedCount++
		}
		subStatus := mapStr(a, "submissionStatus")
		if subStatus == "pending" || subStatus == "returned" {
			pendingCount++
		}

		submittedCount := mapInt(a, "submittedCount")
		gradedCount := mapInt(a, "gradedCount")
		totalStudents := mapInt(a, "totalStudents")
		missingCount := max(totalStudents-submittedCount, 0)

		dueAt := mapStr(a, "dueAt")
		effectiveDueAt := fallbackText(mapStr(a, "effectiveDueAt"), dueAt)
		isExtended, _ := a["isExtended"].(bool)
		entry := map[string]any{
			"id":               id,
			"classId":          cid,
			"titleZh":          title,
			"assignmentType":   fallbackText(mapStr(a, "assignmentType"), "homework"),
			"status":           status,
			"dueAt":            dueAt,
			"effectiveDueAt":   effectiveDueAt,
			"isExtended":       isExtended,
			"maxScore":         mapInt(a, "maxScore"),
			"submittedCount":   submittedCount,
			"gradedCount":      gradedCount,
			"totalStudents":    totalStudents,
			"submissionStatus": subStatus,
			"score":            a["score"],
		}
		if origDue := mapStr(a, "originalDueAt"); origDue != "" {
			entry["originalDueAt"] = origDue
		}
		if waive, ok := a["waiveLatePenalty"].(bool); ok {
			entry["waiveLatePenalty"] = waive
		}
		if extReason := textutil.TruncateRunes(mapStr(a, "extensionReason"), 200); extReason != "" {
			entry["extensionReason"] = extReason
		}

		if isTeacherOrAdmin && id != "" {
			itemActions := []ResultCardAction{
				{
					ID:      "view-subs-" + id,
					Label:   "查看提交",
					Kind:    "invoke_tool",
					Variant: "secondary",
					Payload: map[string]any{
						"toolName": "list_assignment_submissions",
						"args":     map[string]any{"assignmentId": id},
					},
				},
			}
			if status == "published" && (missingCount > 0 || totalStudents == 0) {
				remindLabel := "催交未交"
				if missingCount > 0 {
					remindLabel = fmt.Sprintf("催交 (%d人)", missingCount)
				}
				itemActions = append(itemActions, ResultCardAction{
					ID:      "remind-asg-" + id,
					Label:   remindLabel,
					Kind:    "invoke_tool",
					Variant: "primary",
					Payload: map[string]any{
						"toolName": "remind_missing_submissions",
						"args":     map[string]any{"assignmentId": id},
					},
				})
			}
			entry["actions"] = itemActions
		} else if userRole == "student" && id != "" {
			actionLabel := "查看详情"
			actionVariant := "secondary"
			if subStatus == "pending" || subStatus == "returned" {
				actionLabel = "去作答"
				actionVariant = "primary"
			}
			entry["actions"] = []ResultCardAction{
				{
					ID:      "open-stu-asg-" + id,
					Label:   actionLabel,
					Kind:    "navigate",
					Variant: actionVariant,
					Payload: map[string]any{
						"tab":          "assignments",
						"assignmentId": id,
						"classId":      cid,
					},
				},
			}
		}

		payloadItems = append(payloadItems, entry)
	}

	actions := make([]ResultCardAction, 0, 2)
	var chips []ResultCardFollowUpChip
	if isTeacherOrAdmin {
		navPayload := map[string]any{"tab": "assignments"}
		if classID != "" {
			navPayload["classId"] = classID
		}
		actions = append(actions, ResultCardAction{
			ID:      "open-assignments-workbench",
			Label:   "打开作业批改中心",
			Kind:    "navigate",
			Variant: "secondary",
			Payload: navPayload,
		})
		chips = []ResultCardFollowUpChip{
			{ID: "asg-chip-analytics", Label: "分析班级错题热点", Prompt: fmt.Sprintf("请分析班级 %s 近期作业的共性错题与薄弱知识点。", classID)},
			{ID: "asg-chip-new", Label: "分层布置巩固作业", Prompt: fmt.Sprintf("请帮我为班级 %s 设计一份分层巩固作业。", classID)},
		}
	} else {
		actions = append(actions, ResultCardAction{
			ID:      "open-student-homework",
			Label:   "前往我的作业本",
			Kind:    "navigate",
			Variant: "primary",
			Payload: map[string]any{"tab": "assignments"},
		})
		chips = []ResultCardFollowUpChip{
			{ID: "asg-stu-plan", Label: "排定作业完成顺序", Prompt: "请按截止时间和难度帮我排定这些待完成作业的先后顺序。"},
		}
	}

	rawPayload := map[string]any{
		"mode":       mode,
		"userRole":   userRole,
		"classId":    classID,
		"totalCount": len(assignments),
		"summary": map[string]any{
			"total":     len(assignments),
			"published": publishedCount,
			"draft":     draftCount,
			"closed":    closedCount,
			"pending":   pendingCount,
		},
		"assignments": payloadItems,
		"truncated":   truncated,
	}

	return GenerativeUIArtifact{
		SchemaVersion: DefaultResultCardSchemaVersion,
		UIComponent:   UIComponentClassAssignmentList,
		UIPayload:     SanitizeUIPayload(rawPayload),
		Actions:       actions,
		FollowUpChips: chips,
	}
}

// BuildClassMistakesClusterPayload 构建班级错题聚类分析卡片载荷（uiComponent = "class_mistakes_cluster"），
// 接入 get_class_mistakes_analytics。
func BuildClassMistakesClusterPayload(res *service.ClassMistakesAnalyticsResult) GenerativeUIArtifact {
	if res == nil {
		return GenerativeUIArtifact{
			SchemaVersion: DefaultResultCardSchemaVersion,
			UIComponent:   UIComponentClassMistakesCluster,
			UIPayload:     SanitizeUIPayload(map[string]any{}),
		}
	}

	className := fallbackText(res.ClassName, res.ClassID)
	affectedRatio := 0.0
	if res.TotalStudents > 0 {
		affectedRatio = math.Round((float64(res.AffectedStudents)/float64(res.TotalStudents))*1000) / 1000
	}

	// Build weakNode lookup by NameZh so knowledge groups can show mastery% when available.
	weakNodePKnow := make(map[string]float64, len(res.WeakNodes))
	for _, wn := range res.WeakNodes {
		weakNodePKnow[strings.ToLower(strings.TrimSpace(wn.NameZh))] = wn.AvgPKnow
	}

	groupsTrunc := len(res.KnowledgeGroups) > maxPayloadMistakeClusters
	groupLimit := min(len(res.KnowledgeGroups), maxPayloadMistakeClusters)
	payloadGroups := make([]map[string]any, 0, groupLimit)
	topKPs := make([]string, 0, 3)
	for i := range groupLimit {
		g := res.KnowledgeGroups[i]
		if len(topKPs) < 3 && strings.TrimSpace(g.KnowledgePoint) != "" {
			topKPs = append(topKPs, g.KnowledgePoint)
		}
		reasons, _ := truncateStringList(g.TopErrorReasons, 5, 48)
		chapterTitle := ""
		if g.ChapterTitleZh != nil {
			chapterTitle = strings.TrimSpace(*g.ChapterTitleZh)
		}
		entry := map[string]any{
			"knowledgePoint":  g.KnowledgePoint,
			"subject":         fallbackText(g.Subject, res.ClassSubject),
			"mistakeCount":    g.MistakeCount,
			"studentCount":    g.StudentCount,
			"totalStudents":   res.TotalStudents,
			"studentRatio":    math.Round(g.StudentRatio*1000) / 1000,
			"topErrorReasons": reasons,
			"sampleQuestion":  textutil.TruncateRunes(g.SampleQuestion, 140),
			"chapterTitleZh":  chapterTitle,
		}
		if pk, ok := weakNodePKnow[strings.ToLower(strings.TrimSpace(g.KnowledgePoint))]; ok {
			entry["avgPKnow"] = math.Round(pk*1000) / 1000
		}
		payloadGroups = append(payloadGroups, entry)
	}

	freqTrunc := len(res.FrequentMistakes) > maxPayloadFrequentMistakes
	freqLimit := min(len(res.FrequentMistakes), maxPayloadFrequentMistakes)
	payloadFreq := make([]map[string]any, 0, freqLimit)
	for i := range freqLimit {
		fm := res.FrequentMistakes[i]
		reasons, _ := truncateStringList(fm.ErrorReasons, 4, 48)
		payloadFreq = append(payloadFreq, map[string]any{
			"id":             fm.ID,
			"knowledgePoint": fm.KnowledgePoint,
			"subject":        fallbackText(fm.Subject, res.ClassSubject),
			"questionText":   textutil.TruncateRunes(fm.QuestionText, 160),
			"errorReasons":   reasons,
			"mistakeCount":   fm.MistakeCount,
			"studentCount":   fm.StudentCount,
			"studentRatio":   math.Round(fm.StudentRatio*1000) / 1000,
			"difficulty":     fm.Difficulty,
		})
	}

	weakLimit := min(len(res.WeakNodes), maxPayloadMistakeClusters)
	payloadWeakNodes := make([]map[string]any, 0, weakLimit)
	for i := range weakLimit {
		wn := res.WeakNodes[i]
		payloadWeakNodes = append(payloadWeakNodes, map[string]any{
			"nodeId":           wn.NodeID,
			"nameZh":           wn.NameZh,
			"avgPKnow":         math.Round(wn.AvgPKnow*1000) / 1000,
			"studentCount":     wn.StudentCount,
			"weakStudentCount": wn.WeakStudentCount,
			"masteryBand":      wn.MasteryBand,
		})
	}

	kpSummary := "全班高频薄弱知识点"
	if len(topKPs) > 0 {
		kpSummary = strings.Join(topKPs, "、")
	}

	actions := []ResultCardAction{
		{
			ID:      "cluster-gen-review-plan",
			Label:   "生成讲评教案",
			Kind:    "prompt",
			Variant: "primary",
			Payload: map[string]any{
				"prompt": fmt.Sprintf("请针对 %s 的高频薄弱知识点（%s）及典型错因，生成一份 45 分钟错题讲评教案并保存到备课室。", className, kpSummary),
			},
		},
		{
			ID:      "cluster-push-practice",
			Label:   "推送巩固练习",
			Kind:    "prompt",
			Variant: "secondary",
			Payload: map[string]any{
				"prompt": fmt.Sprintf("请围绕 %s 的薄弱知识点（%s）设计一份变式巩固练习，并准备布置给班级学生。", className, kpSummary),
			},
		},
		{
			ID:      "open-lesson-prep",
			Label:   "前往备课室",
			Kind:    "navigate",
			Variant: "secondary",
			Payload: map[string]any{"tab": "lesson-prep", "classId": res.ClassID},
		},
	}

	chips := []ResultCardFollowUpChip{
		{ID: "cmc-chip-questions", Label: "查看典型错题原题", Prompt: fmt.Sprintf("请列出 %s 错题率最高的 3 道典型错题原题及错因拆解。", className)},
		{ID: "cmc-chip-brief", Label: "导出班级学情简报", Prompt: fmt.Sprintf("请汇总 %s 本阶段错题聚类情况，输出一份可直接用于教研汇报的学情简报。", className)},
		{ID: "cmc-chip-layered", Label: "针对薄弱生分层布置", Prompt: fmt.Sprintf("请结合 %s 的薄弱知识点，给出面向薄弱生与中等生的分层巩固作业方案。", className)},
	}

	rawPayload := map[string]any{
		"classId":                 res.ClassID,
		"className":               className,
		"classSubject":            res.ClassSubject,
		"totalStudents":           res.TotalStudents,
		"totalUnmasteredMistakes": res.TotalUnmasteredMistakes,
		"affectedStudents":        res.AffectedStudents,
		"affectedRatio":           affectedRatio,
		"knowledgeGroups":         payloadGroups,
		"frequentMistakes":        payloadFreq,
		"weakNodes":               payloadWeakNodes,
		"truncated":               groupsTrunc || freqTrunc,
	}

	return GenerativeUIArtifact{
		SchemaVersion: DefaultResultCardSchemaVersion,
		UIComponent:   UIComponentClassMistakesCluster,
		UIPayload:     SanitizeUIPayload(rawPayload),
		Actions:       actions,
		FollowUpChips: chips,
	}
}

// BuildStudentLearningHubPayload 构建学生学习中心卡片载荷（uiComponent = "student_learning_hub"），
// 接入 get_student_learning_hub（仅学生角色可见）。
func BuildStudentLearningHubPayload(
	studentName string,
	enrolled []any,
	pendingAsgs []map[string]any,
	timetable []any,
	mistakesSummary map[string]any,
	progressOverview map[string]any,
) GenerativeUIArtifact {
	asgTrunc := len(pendingAsgs) > maxPayloadHubAssignments
	asgLimit := min(len(pendingAsgs), maxPayloadHubAssignments)
	payloadAsgs := make([]map[string]any, 0, asgLimit)
	for i := range asgLimit {
		a := pendingAsgs[i]
		id := mapStr(a, "id")
		cid := mapStr(a, "classId")
		dueAt := mapStr(a, "dueAt")
		effectiveDueAt := fallbackText(mapStr(a, "effectiveDueAt"), dueAt)
		isExtended, _ := a["isExtended"].(bool)
		entry := map[string]any{
			"id":               id,
			"classId":          cid,
			"titleZh":          fallbackText(mapStr(a, "titleZh"), "待完成作业"),
			"dueAt":            dueAt,
			"effectiveDueAt":   effectiveDueAt,
			"isExtended":       isExtended,
			"submissionStatus": fallbackText(mapStr(a, "submissionStatus"), "pending"),
			"assignmentType":   fallbackText(mapStr(a, "assignmentType"), "homework"),
			"maxScore":         mapInt(a, "maxScore"),
		}
		if origDue := mapStr(a, "originalDueAt"); origDue != "" {
			entry["originalDueAt"] = origDue
		}
		if waive, ok := a["waiveLatePenalty"].(bool); ok {
			entry["waiveLatePenalty"] = waive
		}
		if extReason := textutil.TruncateRunes(mapStr(a, "extensionReason"), 200); extReason != "" {
			entry["extensionReason"] = extReason
		}
		if id != "" {
			entry["action"] = ResultCardAction{
				ID:      "hub-do-asg-" + id,
				Label:   "去作答",
				Kind:    "navigate",
				Variant: "primary",
				Payload: map[string]any{"tab": "assignments", "assignmentId": id, "classId": cid},
			}
		}
		payloadAsgs = append(payloadAsgs, entry)
	}

	ttTrunc := len(timetable) > maxPayloadHubTimetable
	ttLimit := min(len(timetable), maxPayloadHubTimetable)
	payloadTimetable := make([]map[string]any, 0, ttLimit)
	for i := range ttLimit {
		m, ok := convertStructOrMap(timetable[i])
		if !ok {
			continue
		}
		payloadTimetable = append(payloadTimetable, map[string]any{
			"dayOfWeek":   mapStr(m, "dayOfWeek"),
			"startTime":   mapStr(m, "startTime"),
			"endTime":     mapStr(m, "endTime"),
			"subject":     fallbackText(mapStr(m, "subject"), "课程"),
			"room":        mapStr(m, "room"),
			"teacherName": mapStr(m, "teacherName"),
		})
	}

	mistakesTotal := mapInt(mistakesSummary, "total")
	dueMistakesCount := mapInt(mistakesSummary, "dueCount")
	if dueMistakesCount == 0 {
		dueMistakesCount = mapInt(mistakesSummary, "due")
	}

	var avgScore any
	if progressOverview != nil && progressOverview["averageScorePercent"] != nil {
		avgScore = progressOverview["averageScorePercent"]
	}

	actions := []ResultCardAction{
		{
			ID:      "hub-open-homework",
			Label:   "去作答待办作业",
			Kind:    "navigate",
			Variant: "primary",
			Payload: map[string]any{"tab": "assignments"},
		},
		{
			ID:      "hub-review-due-mistakes",
			Label:   "复习到期错题",
			Kind:    "invoke_tool",
			Variant: "secondary",
			Payload: map[string]any{
				"toolName": "list_due_mistakes",
				"args":     map[string]any{"limit": 10},
			},
		},
	}

	chips := []ResultCardFollowUpChip{
		{ID: "hub-chip-plan", Label: "规划今日学习顺序", Prompt: "请结合我的待完成作业、今日课表和错题情况，帮我排一份今晚 90 分钟的高效学习计划。"},
		{ID: "hub-chip-kg", Label: "查看知识图谱薄弱项", Prompt: "请查看我当前的知识图谱掌握情况，告诉我最需要先补哪个前置知识点。"},
	}

	rawPayload := map[string]any{
		"studentName":            studentName,
		"enrolledCount":          len(enrolled),
		"pendingAssignmentCount": len(pendingAsgs),
		"timetableCount":         len(timetable),
		"mistakesTotal":          mistakesTotal,
		"dueMistakesCount":       dueMistakesCount,
		"averageScorePercent":    avgScore,
		"pendingAssignments":     payloadAsgs,
		"todayTimetable":         payloadTimetable,
		"mistakesSummary":        mistakesSummary,
		"progressOverview":       progressOverview,
		"truncated":              asgTrunc || ttTrunc,
	}

	return GenerativeUIArtifact{
		SchemaVersion: DefaultResultCardSchemaVersion,
		UIComponent:   UIComponentStudentLearningHub,
		UIPayload:     SanitizeUIPayload(rawPayload),
		Actions:       actions,
		FollowUpChips: chips,
	}
}

// BuildSocraticTutorSessionPayload 构建苏格拉底导学会话卡片载荷（uiComponent = "socratic_mistake_tutor"），
// 接入 start_or_resume_socratic_tutor（仅学生角色调用）。
func BuildSocraticTutorSessionPayload(sessionID, title, subject, kp string, resumed bool) GenerativeUIArtifact {
	statusLabel := "已创建新会话"
	if resumed {
		statusLabel = "已续接会话"
	}

	actions := []ResultCardAction{
		{
			ID:      "open-socratic-session",
			Label:   "继续苏格拉底导学",
			Kind:    "navigate",
			Variant: "primary",
			Payload: map[string]any{
				"tab":       "ai-tutor",
				"sessionId": sessionID,
			},
		},
	}
	if strings.TrimSpace(kp) != "" {
		actions = append(actions, ResultCardAction{
			ID:      "socratic-gen-variant-" + sessionID,
			Label:   "生成变式巩固题",
			Kind:    "invoke_tool",
			Variant: "secondary",
			Payload: map[string]any{
				"toolName": "generate_weak_point_practice",
				"args": map[string]any{
					"subject":        fallbackText(subject, "综合"),
					"knowledgePoint": kp,
					"questionCount":  3,
				},
			},
		})
	}

	chips := []ResultCardFollowUpChip{
		{
			ID:     "soc-chip-step1",
			Label:  "从第一步引导我思考",
			Prompt: fmt.Sprintf("请围绕「%s」不要直接给答案，先用一个简单的启发问题引导我理清第一步思路。", fallbackText(kp, title)),
		},
		{
			ID:     "soc-chip-check",
			Label:  "排查我的易错点",
			Prompt: fmt.Sprintf("在学习「%s」时最容易踩哪些坑？请用反问帮我自查。", fallbackText(kp, title)),
		},
	}

	rawPayload := map[string]any{
		"mode":           "session",
		"userRole":       "student",
		"sessionId":      sessionID,
		"sessionTitle":   title,
		"sessionStatus":  statusLabel,
		"resumed":        resumed,
		"subject":        subject,
		"knowledgePoint": kp,
	}

	return GenerativeUIArtifact{
		SchemaVersion: DefaultResultCardSchemaVersion,
		UIComponent:   UIComponentSocraticMistakeTutor,
		UIPayload:     SanitizeUIPayload(rawPayload),
		Actions:       actions,
		FollowUpChips: chips,
	}
}

// BuildMistakeDetailTutorPayload 构建错题详情与导学卡片载荷（uiComponent = "socratic_mistake_tutor"），
// 接入 get_mistake_detail，严格执行学生防泄题边界与角色动作隔离。
func BuildMistakeDetailTutorPayload(row *repository.MistakeRow, userRole string) GenerativeUIArtifact {
	if row == nil {
		return GenerativeUIArtifact{
			SchemaVersion: DefaultResultCardSchemaVersion,
			UIComponent:   UIComponentSocraticMistakeTutor,
			UIPayload:     SanitizeUIPayload(map[string]any{"mode": "mistake_detail", "userRole": userRole}),
		}
	}

	classID := ""
	if row.ClassID != nil {
		classID = strings.TrimSpace(*row.ClassID)
	}
	textbookID := ""
	if row.TextbookID != nil {
		textbookID = strings.TrimSpace(*row.TextbookID)
	}
	chapterID := ""
	if row.ChapterID != nil {
		chapterID = strings.TrimSpace(*row.ChapterID)
	}

	kp := fallbackText(row.KnowledgePoint, textutil.TruncateRunes(row.QuestionText, 30))
	rawPayload := map[string]any{
		"mode":           "mistake_detail",
		"userRole":       userRole,
		"mistakeId":      row.ID,
		"subject":        row.Subject,
		"knowledgePoint": kp,
		"questionText":   textutil.TruncateRunes(row.QuestionText, 1200),
		"studentAnswer":  textutil.TruncateRunes(row.StudentAnswer, 600),
		"errorReason":    textutil.TruncateRunes(row.ErrorReason, 400),
		"difficulty":     fallbackText(row.Difficulty, "medium"),
		"masteryStatus":  row.MasteryStatus,
		"practiceCount":  row.PracticeCount,
		"notes":          textutil.TruncateRunes(row.Notes, 400),
		"classId":        classID,
		"textbookId":     textbookID,
		"chapterId":      chapterID,
	}
	// 严格保留防泄题边界：学生且未掌握状态不下发参考答案。
	if userRole != "student" || row.MasteryStatus == "mastered" {
		rawPayload["correctAnswer"] = textutil.TruncateRunes(row.CorrectAnswer, 600)
	}

	actions := make([]ResultCardAction, 0, 2)
	var chips []ResultCardFollowUpChip
	if userRole == "student" {
		actions = append(actions,
			ResultCardAction{
				ID:      "mistake-socratic-" + row.ID,
				Label:   "继续苏格拉底追问",
				Kind:    "invoke_tool",
				Variant: "primary",
				Payload: map[string]any{
					"toolName": "start_or_resume_socratic_tutor",
					"args": map[string]any{
						"mistakeId":      row.ID,
						"subject":        row.Subject,
						"knowledgePoint": kp,
					},
				},
			},
			ResultCardAction{
				ID:      "mistake-variant-" + row.ID,
				Label:   "生成变式题",
				Kind:    "invoke_tool",
				Variant: "secondary",
				Payload: map[string]any{
					"toolName": "generate_weak_point_practice",
					"args": map[string]any{
						"subject":        row.Subject,
						"knowledgePoint": kp,
						"questionCount":  3,
					},
				},
			},
		)
		chips = []ResultCardFollowUpChip{
			{ID: "md-chip-hint", Label: "只给思路提示不给答案", Prompt: fmt.Sprintf("请针对我这道「%s」错题，先给我一个关键思路提示，不要直接告诉我最终答案。", kp)},
		}
	} else {
		// 教师/家长/管理员严格不暴露学生专属工具调用，仅提供只读追问建议。
		actions = append(actions, ResultCardAction{
			ID:      "mistake-guidance-" + row.ID,
			Label:   "生成针对性辅导建议",
			Kind:    "prompt",
			Variant: "secondary",
			Payload: map[string]any{
				"prompt": fmt.Sprintf("请结合这道「%s · %s」错题的错因分析，给出分步骤的讲解引导话术与巩固建议。", row.Subject, kp),
			},
		})
		chips = []ResultCardFollowUpChip{
			{ID: "md-chip-similar", Label: "分析同类易错点", Prompt: fmt.Sprintf("围绕「%s」，学生在同类题型中还有哪些常见思维误区？", kp)},
		}
	}

	return GenerativeUIArtifact{
		SchemaVersion: DefaultResultCardSchemaVersion,
		UIComponent:   UIComponentSocraticMistakeTutor,
		UIPayload:     SanitizeUIPayload(rawPayload),
		Actions:       actions,
		FollowUpChips: chips,
	}
}

// BuildRecycleBinManagerPayload 构建教学资产回收站卡片载荷（uiComponent = "recycle_bin_manager"），
// 接入 list_recycle_bin_items，每条内置受 HITL 确认流保护的 restore_recycle_bin_item 动作。
func BuildRecycleBinManagerPayload(entityType string, res *repository.RecycleBinListResult) GenerativeUIArtifact {
	if res == nil {
		return GenerativeUIArtifact{
			SchemaVersion: DefaultResultCardSchemaVersion,
			UIComponent:   UIComponentRecycleBinManager,
			UIPayload:     SanitizeUIPayload(map[string]any{"entityType": entityType}),
		}
	}

	truncated := len(res.Items) > maxPayloadRecycleBinItems
	display := res.Items
	if truncated {
		display = res.Items[:maxPayloadRecycleBinItems]
	}

	groupOrder := []string{"assignment", "lesson_plan", "announcement", "textbook_document"}
	groupMap := make(map[string][]map[string]any)
	for _, it := range display {
		title := fallbackText(it.TitleZh, it.TitleEn)
		etLabel := formatRecycleEntityTypeLabel(it.EntityType)
		if title == "" {
			title = etLabel
		}
		className := ""
		if it.ClassName != nil {
			className = strings.TrimSpace(*it.ClassName)
		}
		entry := map[string]any{
			"id":              it.ID,
			"entityType":      it.EntityType,
			"entityTypeLabel": etLabel,
			"titleZh":         title,
			"className":       className,
			"deletedAt":       it.DeletedAt,
			"remainingDays":   it.RemainingDays,
			"restoreAction": ResultCardAction{
				ID:      fmt.Sprintf("restore-%s-%s", it.EntityType, it.ID),
				Label:   "一键恢复",
				Kind:    "invoke_tool",
				Variant: "primary",
				Payload: map[string]any{
					"toolName": "restore_recycle_bin_item",
					"args": map[string]any{
						"entityType": it.EntityType,
						"id":         it.ID,
					},
				},
			},
		}
		groupMap[it.EntityType] = append(groupMap[it.EntityType], entry)
	}

	seenTypes := make(map[string]bool)
	groups := make([]map[string]any, 0, len(groupMap))
	for _, gt := range groupOrder {
		if list, ok := groupMap[gt]; ok && len(list) > 0 {
			seenTypes[gt] = true
			groups = append(groups, map[string]any{
				"entityType": gt,
				"label":      formatRecycleEntityTypeLabel(gt),
				"count":      len(list),
				"items":      list,
			})
		}
	}
	for gt, list := range groupMap {
		if seenTypes[gt] || len(list) == 0 {
			continue
		}
		groups = append(groups, map[string]any{
			"entityType": gt,
			"label":      formatRecycleEntityTypeLabel(gt),
			"count":      len(list),
			"items":      list,
		})
	}

	chips := []ResultCardFollowUpChip{
		{ID: "rb-chip-expiring", Label: "优先排查即将过期资产", Prompt: "请帮我检查回收站中剩余保留天数最少的教学资产，提示哪些值得优先恢复。"},
	}

	rawPayload := map[string]any{
		"entityType":    fallbackText(entityType, "all"),
		"retentionDays": res.RetentionDays,
		"counts": map[string]any{
			"all":               res.Counts.All,
			"assignment":        res.Counts.Assignment,
			"lesson_plan":       res.Counts.LessonPlan,
			"announcement":      res.Counts.Announcement,
			"textbook_document": res.Counts.TextbookDocument,
		},
		"groups":    groups,
		"truncated": truncated,
	}

	return GenerativeUIArtifact{
		SchemaVersion: DefaultResultCardSchemaVersion,
		UIComponent:   UIComponentRecycleBinManager,
		UIPayload:     SanitizeUIPayload(rawPayload),
		FollowUpChips: chips,
	}
}
