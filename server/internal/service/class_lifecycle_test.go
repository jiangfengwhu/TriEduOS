package service

import (
	"bytes"
	"encoding/csv"
	"strings"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

func TestSanitizeCSVCell_PreventsFormulaInjection(t *testing.T) {
	cases := []struct {
		name string
		in   string
		want string
	}{
		{name: "empty", in: "", want: ""},
		{name: "normal chinese name", in: "张三", want: "张三"},
		{name: "normal email", in: "alice@school.edu", want: "alice@school.edu"},
		{name: "equals formula", in: "=CMD|' /C calc'!A0", want: "'=CMD|' /C calc'!A0"},
		{name: "plus formula", in: "+1+1", want: "'+1+1"},
		{name: "minus formula", in: "-2+3", want: "'-2+3"},
		{name: "at formula", in: "@SUM(A1:A2)", want: "'@SUM(A1:A2)"},
		{name: "leading spaces before equals", in: "   =1+1", want: "'   =1+1"},
		{name: "leading tab", in: "\t=1+1", want: "'\t=1+1"},
		{name: "leading carriage return", in: "\r=1+1", want: "'\r=1+1"},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := SanitizeCSVCell(tc.in); got != tc.want {
				t.Fatalf("SanitizeCSVCell(%q) = %q, want %q", tc.in, got, tc.want)
			}
		})
	}
}

func TestBuildRosterCSV_IncludesUTF8BOMAndSanitizesCells(t *testing.T) {
	rows := []repository.ClassStudentExportRow{
		{
			StudentID:         "stu_1",
			StudentNo:         "2026070101",
			DisplayName:       "林小明",
			DisplayNameEn:     "Lin Xiaoming",
			Email:             "lin@school.edu",
			EnrolledAt:        "2026-09-01T08:00:00Z",
			ParentLinkedCount: 2,
		},
		{
			StudentID:         "stu_2",
			StudentNo:         "=2026070102",
			DisplayName:       "=HYPERLINK(\"http://evil.test\",\"Click\")",
			DisplayNameEn:     "  +Evil",
			Email:             "@bad.edu",
			EnrolledAt:        "2026-09-02T09:30:00Z",
			ParentLinkedCount: 0,
		},
		{
			StudentID:         "stu_3",
			StudentNo:         "2026070103",
			DisplayName:       "王小花",
			DisplayNameEn:     "",
			Email:             "",
			EnrolledAt:        "2026-09-03T10:15:00Z",
			ParentLinkedCount: 1,
		},
	}

	raw, err := BuildRosterCSV(rows)
	if err != nil {
		t.Fatalf("BuildRosterCSV failed: %v", err)
	}

	bom := []byte{0xEF, 0xBB, 0xBF}
	if !bytes.HasPrefix(raw, bom) {
		t.Fatalf("expected UTF-8 BOM prefix, got first bytes %x", raw[:min(3, len(raw))])
	}

	records, err := csv.NewReader(bytes.NewReader(raw[len(bom):])).ReadAll()
	if err != nil {
		t.Fatalf("parse CSV failed: %v", err)
	}
	if len(records) != 4 {
		t.Fatalf("expected 4 CSV rows (header + 3 students), got %d", len(records))
	}
	if records[0][0] != "学号" || records[0][1] != "中文姓名" || records[0][5] != "家长绑定状态" {
		t.Fatalf("unexpected header row: %v", records[0])
	}
	if records[1][0] != "2026070101" || records[1][1] != "林小明" || records[1][5] != "已绑定" || records[1][6] != "2" {
		t.Fatalf("unexpected row 1: %v", records[1])
	}
	if !strings.HasPrefix(records[2][0], "'=") {
		t.Fatalf("expected formula student_no cell to be escaped with leading apostrophe, got %q", records[2][0])
	}
	if !strings.HasPrefix(records[2][1], "'=") {
		t.Fatalf("expected formula cell to be escaped with leading apostrophe, got %q", records[2][1])
	}
	if !strings.HasPrefix(records[2][2], "'  +") {
		t.Fatalf("expected leading-space plus formula to be escaped, got %q", records[2][2])
	}
	if !strings.HasPrefix(records[2][3], "'@") {
		t.Fatalf("expected leading @ cell to be escaped, got %q", records[2][3])
	}
	if records[2][5] != "未绑定" || records[2][6] != "0" {
		t.Fatalf("unexpected unbound parent columns: %v", records[2])
	}
	// 无邮箱学生仍可通过学号唯一标识
	if records[3][0] != "2026070103" || records[3][1] != "王小花" || records[3][3] != "" || records[3][5] != "已绑定" || records[3][6] != "1" {
		t.Fatalf("unexpected no-email student row 3: %v", records[3])
	}
}

func TestIncrementAcademicYear(t *testing.T) {
	if got := IncrementAcademicYear("2025-2026"); got != "2026-2027" {
		t.Fatalf("IncrementAcademicYear(2025-2026) = %q, want 2026-2027", got)
	}
	if got := IncrementAcademicYear(" 2026-2027 "); got != "2027-2028" {
		t.Fatalf("IncrementAcademicYear(2026-2027) = %q, want 2027-2028", got)
	}
	fallback := IncrementAcademicYear("invalid")
	if !strings.Contains(fallback, "-") {
		t.Fatalf("expected YYYY-YYYY fallback, got %q", fallback)
	}
}
