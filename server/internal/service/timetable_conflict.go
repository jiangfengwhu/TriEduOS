package service

import (
	"fmt"
	"strings"
)

var (
	dayOrderMap = map[string]int{
		"Mon": 1,
		"Tue": 2,
		"Wed": 3,
		"Thu": 4,
		"Fri": 5,
		"Sat": 6,
		"Sun": 7,
	}
)

// IsValidDayOfWeek returns true for Mon..Sun.
func IsValidDayOfWeek(day string) bool {
	_, ok := dayOrderMap[day]
	return ok
}

// DayOrder returns 1..7 for Mon..Sun (or 99 for unknown).
func DayOrder(day string) int {
	if v, ok := dayOrderMap[day]; ok {
		return v
	}
	return 99
}

// TimetableSlotLike is the minimal slot representation needed for 3D conflict detection.
type TimetableSlotLike struct {
	ID            string
	ClassID       string
	ClassName     string
	TeacherUserID string
	TeacherName   string
	DayOfWeek     string
	StartTime     string
	EndTime       string
	Subject       string
	Room          string
}

// TimetableConflict mirrors src/shared/types.ts TimetableConflict.
type TimetableConflict struct {
	Type               string `json:"type"`
	DayOfWeek          string `json:"dayOfWeek"`
	StartTime          string `json:"startTime"`
	EndTime            string `json:"endTime"`
	EntityID           string `json:"entityId"`
	EntityLabel        string `json:"entityLabel"`
	ConflictingSlotID  string `json:"conflictingSlotId,omitempty"`
	ConflictingSubject string `json:"conflictingSubject,omitempty"`
	ConflictingClassID string `json:"conflictingClassId,omitempty"`
	Message            string `json:"message"`
}

func isASCIIDigit(b byte) bool {
	return b >= '0' && b <= '9'
}

// ParseTimeToMinutes converts HH:MM (or H:MM) to minutes since midnight, or -1 if invalid.
func ParseTimeToMinutes(raw string) int {
	s := strings.TrimSpace(raw)
	n := len(s)
	var h, m int
	switch n {
	case 4:
		if s[1] != ':' || !isASCIIDigit(s[0]) || !isASCIIDigit(s[2]) || !isASCIIDigit(s[3]) {
			return -1
		}
		h = int(s[0] - '0')
		m = int(s[2]-'0')*10 + int(s[3]-'0')
	case 5:
		if s[2] != ':' || !isASCIIDigit(s[0]) || !isASCIIDigit(s[1]) || !isASCIIDigit(s[3]) || !isASCIIDigit(s[4]) {
			return -1
		}
		h = int(s[0]-'0')*10 + int(s[1]-'0')
		m = int(s[3]-'0')*10 + int(s[4]-'0')
	default:
		return -1
	}
	if h < 0 || h > 23 || m < 0 || m > 59 {
		return -1
	}
	return h*60 + m
}

// TimesOverlap returns true when [startA, endA) and [startB, endB) overlap.
func TimesOverlap(startA, endA, startB, endB string) bool {
	a1 := ParseTimeToMinutes(startA)
	a2 := ParseTimeToMinutes(endA)
	b1 := ParseTimeToMinutes(startB)
	b2 := ParseTimeToMinutes(endB)
	if a1 < 0 || a2 <= a1 || b1 < 0 || b2 <= b1 {
		return false
	}
	return a1 < b2 && b1 < a2
}

func normalizeRoom(room string) string {
	return strings.ToLower(strings.TrimSpace(room))
}

func firstNonEmptyStr(values ...string) string {
	for _, v := range values {
		if trimmed := strings.TrimSpace(v); trimmed != "" {
			return trimmed
		}
	}
	return ""
}

type indexedSlot struct {
	slot     TimetableSlotLike
	startMin int
	endMin   int
	normRoom string
}

type dayEntityKey struct {
	day    string
	entity string
}

func indexTimetableSlot(slot TimetableSlotLike) (indexedSlot, bool) {
	startMin := ParseTimeToMinutes(slot.StartTime)
	endMin := ParseTimeToMinutes(slot.EndTime)
	if startMin < 0 || endMin <= startMin {
		return indexedSlot{}, false
	}
	return indexedSlot{
		slot:     slot,
		startMin: startMin,
		endMin:   endMin,
		normRoom: normalizeRoom(slot.Room),
	}, true
}

func buildClassConflict(candidate, slot TimetableSlotLike) TimetableConflict {
	classLabel := firstNonEmptyStr(slot.ClassName, candidate.ClassName, candidate.ClassID)
	return TimetableConflict{
		Type:               "class",
		DayOfWeek:          candidate.DayOfWeek,
		StartTime:          slot.StartTime,
		EndTime:            slot.EndTime,
		EntityID:           candidate.ClassID,
		EntityLabel:        classLabel,
		ConflictingSlotID:  slot.ID,
		ConflictingSubject: slot.Subject,
		ConflictingClassID: slot.ClassID,
		Message:            fmt.Sprintf("Class %s already has %s (%s-%s)", firstNonEmptyStr(slot.ClassName, candidate.ClassID), slot.Subject, slot.StartTime, slot.EndTime),
	}
}

func buildTeacherConflict(candidate, slot TimetableSlotLike) TimetableConflict {
	teacherLabel := firstNonEmptyStr(slot.TeacherName, candidate.TeacherName, candidate.TeacherUserID)
	return TimetableConflict{
		Type:               "teacher",
		DayOfWeek:          candidate.DayOfWeek,
		StartTime:          slot.StartTime,
		EndTime:            slot.EndTime,
		EntityID:           candidate.TeacherUserID,
		EntityLabel:        teacherLabel,
		ConflictingSlotID:  slot.ID,
		ConflictingSubject: slot.Subject,
		ConflictingClassID: slot.ClassID,
		Message:            fmt.Sprintf("Teacher %s is teaching %s (%s-%s)", firstNonEmptyStr(slot.TeacherName, candidate.TeacherUserID), slot.Subject, slot.StartTime, slot.EndTime),
	}
}

func buildRoomConflict(candidate, slot TimetableSlotLike, slotRoom string) TimetableConflict {
	trimmedRoom := strings.TrimSpace(candidate.Room)
	return TimetableConflict{
		Type:               "room",
		DayOfWeek:          candidate.DayOfWeek,
		StartTime:          slot.StartTime,
		EndTime:            slot.EndTime,
		EntityID:           firstNonEmptyStr(trimmedRoom, slotRoom),
		EntityLabel:        firstNonEmptyStr(trimmedRoom, slot.Room, slotRoom),
		ConflictingSlotID:  slot.ID,
		ConflictingSubject: slot.Subject,
		ConflictingClassID: slot.ClassID,
		Message:            fmt.Sprintf("Room %s is occupied by %s (%s-%s)", trimmedRoom, slot.Subject, slot.StartTime, slot.EndTime),
	}
}

// DetectTimetableSlotConflicts performs 3D conflict detection (class, teacher, room)
// matching src/shared/timetable-engine.ts.
func DetectTimetableSlotConflicts(
	candidate TimetableSlotLike,
	existingSlots []TimetableSlotLike,
	ignoreSlotID string,
) []TimetableConflict {
	conflicts := make([]TimetableConflict, 0)
	candIndexed, ok := indexTimetableSlot(candidate)
	if !ok {
		return conflicts
	}
	ignoreID := ignoreSlotID
	if ignoreID == "" {
		ignoreID = candidate.ID
	}

	for _, slot := range existingSlots {
		if ignoreID != "" && slot.ID != "" && slot.ID == ignoreID {
			continue
		}
		if slot.DayOfWeek != candidate.DayOfWeek {
			continue
		}
		slotStart := ParseTimeToMinutes(slot.StartTime)
		slotEnd := ParseTimeToMinutes(slot.EndTime)
		if slotStart < 0 || slotEnd <= slotStart || !(candIndexed.startMin < slotEnd && slotStart < candIndexed.endMin) {
			continue
		}

		if slot.ClassID == candidate.ClassID {
			conflicts = append(conflicts, buildClassConflict(candidate, slot))
		}

		if slot.TeacherUserID != "" && candidate.TeacherUserID != "" && slot.TeacherUserID == candidate.TeacherUserID {
			conflicts = append(conflicts, buildTeacherConflict(candidate, slot))
		}

		slotRoom := normalizeRoom(slot.Room)
		if candIndexed.normRoom != "" && slotRoom != "" && candIndexed.normRoom == slotRoom {
			conflicts = append(conflicts, buildRoomConflict(candidate, slot, slotRoom))
		}
	}

	return conflicts
}

// DetectBatchTimetableConflicts validates incoming slots against each other and untouched existing slots
// using per-(dayOfWeek, entity) hash buckets to avoid O(N*(M+N)) full scans.
func DetectBatchTimetableConflicts(
	incomingSlots []TimetableSlotLike,
	untouchedExisting []TimetableSlotLike,
) []TimetableConflict {
	allConflicts := make([]TimetableConflict, 0)
	totalHint := len(untouchedExisting) + len(incomingSlots)
	classBuckets := make(map[dayEntityKey][]indexedSlot, totalHint/4+1)
	teacherBuckets := make(map[dayEntityKey][]indexedSlot, totalHint/4+1)
	roomBuckets := make(map[dayEntityKey][]indexedSlot, totalHint/4+1)

	addToBuckets := func(entry indexedSlot) {
		ck := dayEntityKey{day: entry.slot.DayOfWeek, entity: entry.slot.ClassID}
		classBuckets[ck] = append(classBuckets[ck], entry)
		if entry.slot.TeacherUserID != "" {
			tk := dayEntityKey{day: entry.slot.DayOfWeek, entity: entry.slot.TeacherUserID}
			teacherBuckets[tk] = append(teacherBuckets[tk], entry)
		}
		if entry.normRoom != "" {
			rk := dayEntityKey{day: entry.slot.DayOfWeek, entity: entry.normRoom}
			roomBuckets[rk] = append(roomBuckets[rk], entry)
		}
	}

	for _, slot := range untouchedExisting {
		if entry, ok := indexTimetableSlot(slot); ok {
			addToBuckets(entry)
		}
	}

	for i, slot := range incomingSlots {
		slotWithKey := slot
		if slotWithKey.ID == "" {
			slotWithKey.ID = fmt.Sprintf("__incoming_%d", i)
		}
		cand, ok := indexTimetableSlot(slotWithKey)
		if !ok {
			continue
		}
		ignoreID := slotWithKey.ID

		if bucket := classBuckets[dayEntityKey{day: slotWithKey.DayOfWeek, entity: slotWithKey.ClassID}]; len(bucket) > 0 {
			for _, existing := range bucket {
				if ignoreID != "" && existing.slot.ID != "" && existing.slot.ID == ignoreID {
					continue
				}
				if cand.startMin < existing.endMin && existing.startMin < cand.endMin {
					allConflicts = append(allConflicts, buildClassConflict(slotWithKey, existing.slot))
				}
			}
		}

		if slotWithKey.TeacherUserID != "" {
			if bucket := teacherBuckets[dayEntityKey{day: slotWithKey.DayOfWeek, entity: slotWithKey.TeacherUserID}]; len(bucket) > 0 {
				for _, existing := range bucket {
					if ignoreID != "" && existing.slot.ID != "" && existing.slot.ID == ignoreID {
						continue
					}
					if cand.startMin < existing.endMin && existing.startMin < cand.endMin {
						allConflicts = append(allConflicts, buildTeacherConflict(slotWithKey, existing.slot))
					}
				}
			}
		}

		if cand.normRoom != "" {
			if bucket := roomBuckets[dayEntityKey{day: slotWithKey.DayOfWeek, entity: cand.normRoom}]; len(bucket) > 0 {
				for _, existing := range bucket {
					if ignoreID != "" && existing.slot.ID != "" && existing.slot.ID == ignoreID {
						continue
					}
					if cand.startMin < existing.endMin && existing.startMin < cand.endMin {
						allConflicts = append(allConflicts, buildRoomConflict(slotWithKey, existing.slot, existing.normRoom))
					}
				}
			}
		}

		addToBuckets(cand)
	}
	return allConflicts
}
