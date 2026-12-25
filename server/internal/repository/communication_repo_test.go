package repository

import (
	"encoding/json"
	"testing"
)

func TestTeacherThreadsResponseJSONContract(t *testing.T) {
	t.Run("non-empty contacts match TeacherThreadsResponse and HomeSchoolContactParent schema", func(t *testing.T) {
		lastAt := "2026-04-01T10:00:00Z"
		preview := "老师您好"
		resp := TeacherThreadsResponse{
			Contacts: []HomeSchoolContactParent{
				{
					ParentID:           "usr_parent_1",
					ParentName:         "张女士",
					ParentNameEn:       "Ms. Zhang",
					ParentEmail:        "parent@triedu.cn",
					Relationship:       "mother",
					StudentID:          "usr_student_1",
					StudentName:        "张明",
					StudentNameEn:      "Ming Zhang",
					ClassID:            "cls_mid_8a",
					ClassName:          "初二(1)班",
					ClassNameEn:        "Grade 8 Class A",
					UnreadCount:        2,
					LastMessageAt:      &lastAt,
					LastMessagePreview: &preview,
				},
			},
			TotalUnread: 2,
		}

		raw, err := json.Marshal(resp)
		if err != nil {
			t.Fatalf("marshal TeacherThreadsResponse: %v", err)
		}

		var decoded map[string]any
		if err := json.Unmarshal(raw, &decoded); err != nil {
			t.Fatalf("unmarshal TeacherThreadsResponse: %v", err)
		}

		if _, hasLegacyThreads := decoded["threads"]; hasLegacyThreads {
			t.Fatalf("unexpected legacy key 'threads' in TeacherThreadsResponse JSON: %s", string(raw))
		}
		if gotUnread, ok := decoded["totalUnread"].(float64); !ok || int(gotUnread) != 2 {
			t.Fatalf("expected totalUnread=2, got %v (%s)", decoded["totalUnread"], string(raw))
		}

		contacts, ok := decoded["contacts"].([]any)
		if !ok || len(contacts) != 1 {
			t.Fatalf("expected contacts array of length 1, got %T (%s)", decoded["contacts"], string(raw))
		}

		contact, ok := contacts[0].(map[string]any)
		if !ok {
			t.Fatalf("expected contact object, got %T", contacts[0])
		}

		expectedKeys := []string{
			"parentId",
			"parentName",
			"parentNameEn",
			"parentEmail",
			"relationship",
			"studentId",
			"studentName",
			"studentNameEn",
			"classId",
			"className",
			"classNameEn",
			"unreadCount",
			"lastMessageAt",
			"lastMessagePreview",
		}
		for _, k := range expectedKeys {
			if _, exists := contact[k]; !exists {
				t.Errorf("missing expected key %q in HomeSchoolContactParent JSON: %s", k, string(raw))
			}
		}
		if contact["parentId"] != "usr_parent_1" || contact["studentId"] != "usr_student_1" {
			t.Errorf("unexpected parentId/studentId values: %v", contact)
		}
		if int(contact["unreadCount"].(float64)) != 2 {
			t.Errorf("expected unreadCount=2, got %v", contact["unreadCount"])
		}
	})

	t.Run("empty contacts serializes as empty JSON array instead of null", func(t *testing.T) {
		resp := TeacherThreadsResponse{
			Contacts:    make([]HomeSchoolContactParent, 0),
			TotalUnread: 0,
		}
		raw, err := json.Marshal(resp)
		if err != nil {
			t.Fatalf("marshal empty TeacherThreadsResponse: %v", err)
		}
		want := `{"contacts":[],"totalUnread":0}`
		if string(raw) != want {
			t.Fatalf("expected %s, got %s", want, string(raw))
		}
	})
}

func TestParentThreadsResponseJSONContract(t *testing.T) {
	t.Run("non-empty teachers match ParentThreadsResponse and HomeSchoolContactTeacher schema", func(t *testing.T) {
		lastAt := "2026-04-01T10:30:00Z"
		preview := "作业已批改"
		resp := ParentThreadsResponse{
			ChildID: "usr_student_1",
			Teachers: []HomeSchoolContactTeacher{
				{
					TeacherID:          "usr_teacher_1",
					DisplayName:        "李老师",
					DisplayNameEn:      "Mr. Li",
					Email:              "teacher@triedu.cn",
					ClassID:            "cls_mid_8a",
					ClassName:          "初二(1)班",
					ClassNameEn:        "Grade 8 Class A",
					Subjects:           []string{"数学"},
					SubjectsEn:         []string{"Mathematics"},
					UnreadCount:        1,
					LastMessageAt:      &lastAt,
					LastMessagePreview: &preview,
				},
			},
			TotalUnread: 1,
		}

		raw, err := json.Marshal(resp)
		if err != nil {
			t.Fatalf("marshal ParentThreadsResponse: %v", err)
		}

		var decoded map[string]any
		if err := json.Unmarshal(raw, &decoded); err != nil {
			t.Fatalf("unmarshal ParentThreadsResponse: %v", err)
		}

		if decoded["childId"] != "usr_student_1" {
			t.Fatalf("expected childId=usr_student_1, got %v", decoded["childId"])
		}
		if gotUnread, ok := decoded["totalUnread"].(float64); !ok || int(gotUnread) != 1 {
			t.Fatalf("expected totalUnread=1, got %v", decoded["totalUnread"])
		}

		teachers, ok := decoded["teachers"].([]any)
		if !ok || len(teachers) != 1 {
			t.Fatalf("expected teachers array of length 1, got %T (%s)", decoded["teachers"], string(raw))
		}

		teacher, ok := teachers[0].(map[string]any)
		if !ok {
			t.Fatalf("expected teacher object, got %T", teachers[0])
		}

		expectedKeys := []string{
			"teacherId",
			"displayName",
			"displayNameEn",
			"email",
			"classId",
			"className",
			"classNameEn",
			"subjects",
			"subjectsEn",
			"unreadCount",
			"lastMessageAt",
			"lastMessagePreview",
		}
		for _, k := range expectedKeys {
			if _, exists := teacher[k]; !exists {
				t.Errorf("missing expected key %q in HomeSchoolContactTeacher JSON: %s", k, string(raw))
			}
		}
	})

	t.Run("empty teachers serializes as empty JSON array instead of null", func(t *testing.T) {
		resp := ParentThreadsResponse{
			ChildID:     "usr_student_1",
			Teachers:    make([]HomeSchoolContactTeacher, 0),
			TotalUnread: 0,
		}
		raw, err := json.Marshal(resp)
		if err != nil {
			t.Fatalf("marshal empty ParentThreadsResponse: %v", err)
		}
		want := `{"childId":"usr_student_1","teachers":[],"totalUnread":0}`
		if string(raw) != want {
			t.Fatalf("expected %s, got %s", want, string(raw))
		}
	})
}
