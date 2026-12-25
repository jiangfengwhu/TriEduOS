package service

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"
)

var (
	timeHHMMRegex = regexp.MustCompile(`^(\d{1,2}):(\d{2})$`)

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

// ParseTimeToMinutes converts HH:MM to minutes since midnight, or -1 if invalid.
func ParseTimeToMinutes(raw string) int {
	m := timeHHMMRegex.FindStringSubmatch(strings.TrimSpace(raw))
	if len(m) != 3 {
		return -1
	}
	h, err1 := strconv.Atoi(m[1])
	min, err2 := strconv.Atoi(m[2])
	if err1 != nil || err2 != nil || h < 0 || h > 23 || min < 0 || min > 59 {
		return -1
	}
	return h*60 + min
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

// DetectTimetableSlotConflicts performs 3D conflict detection (class, teacher, room)
// matching src/shared/timetable-engine.ts.
func DetectTimetableSlotConflicts(
	candidate TimetableSlotLike,
	existingSlots []TimetableSlotLike,
	ignoreSlotID string,
) []TimetableConflict {
	conflicts := make([]TimetableConflict, 0)
	ignoreID := ignoreSlotID
	if ignoreID == "" {
		ignoreID = candidate.ID
	}
	candidateRoom := normalizeRoom(candidate.Room)

	for _, slot := range existingSlots {
		if ignoreID != "" && slot.ID != "" && slot.ID == ignoreID {
			continue
		}
		if slot.DayOfWeek != candidate.DayOfWeek {
			continue
		}
		if !TimesOverlap(candidate.StartTime, candidate.EndTime, slot.StartTime, slot.EndTime) {
			continue
		}

		if slot.ClassID == candidate.ClassID {
			classLabel := firstNonEmptyStr(slot.ClassName, candidate.ClassName, candidate.ClassID)
			conflicts = append(conflicts, TimetableConflict{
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
			})
		}

		if slot.TeacherUserID != "" && candidate.TeacherUserID != "" && slot.TeacherUserID == candidate.TeacherUserID {
			teacherLabel := firstNonEmptyStr(slot.TeacherName, candidate.TeacherName, candidate.TeacherUserID)
			conflicts = append(conflicts, TimetableConflict{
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
			})
		}

		slotRoom := normalizeRoom(slot.Room)
		if candidateRoom != "" && slotRoom != "" && candidateRoom == slotRoom {
			trimmedRoom := strings.TrimSpace(candidate.Room)
			conflicts = append(conflicts, TimetableConflict{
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
			})
		}
	}

	return conflicts
}

// DetectBatchTimetableConflicts validates incoming slots against each other and untouched existing slots.
func DetectBatchTimetableConflicts(
	incomingSlots []TimetableSlotLike,
	untouchedExisting []TimetableSlotLike,
) []TimetableConflict {
	allConflicts := make([]TimetableConflict, 0)
	accumulated := make([]TimetableSlotLike, 0, len(untouchedExisting)+len(incomingSlots))
	accumulated = append(accumulated, untouchedExisting...)

	for i, slot := range incomingSlots {
		slotWithKey := slot
		if slotWithKey.ID == "" {
			slotWithKey.ID = fmt.Sprintf("__incoming_%d", i)
		}
		conflicts := DetectTimetableSlotConflicts(slotWithKey, accumulated, slotWithKey.ID)
		allConflicts = append(allConflicts, conflicts...)
		accumulated = append(accumulated, slotWithKey)
	}
	return allConflicts
}
