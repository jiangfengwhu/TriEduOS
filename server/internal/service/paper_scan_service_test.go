package service

import (
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

func TestMatchStudentFromOCRText(t *testing.T) {
	roster := []repository.ClassStudentSummary{
		{StudentID: "stu_1", DisplayName: "林一鸣", DisplayNameEn: "Lin Yiming", StudentNo: "20260801"},
		{StudentID: "stu_2", DisplayName: "周雨晴", DisplayNameEn: "Zhou Yuqing", StudentNo: "20260802"},
		{StudentID: "stu_3", DisplayName: "周雨轩", DisplayNameEn: "Zhou Yuxuan", StudentNo: "20260803"},
	}

	t.Run("exact student number auto match", func(t *testing.T) {
		res := MatchStudentFromOCRText("初二数学周测 学号：20260801 姓名：林一鸣", "scan01.jpg", "", "", roster)
		if res.MatchStatus != "auto_matched" || res.MatchedStudentID == nil || *res.MatchedStudentID != "stu_1" {
			t.Fatalf("expected auto_matched stu_1, got status=%s id=%v conf=%.2f", res.MatchStatus, res.MatchedStudentID, res.Confidence)
		}
		if res.DetectedStudentNo != "20260801" {
			t.Fatalf("expected detected student no 20260801, got %q", res.DetectedStudentNo)
		}
	})

	t.Run("exact name match from filename fallback", func(t *testing.T) {
		res := MatchStudentFromOCRText("", "周雨晴_第1页.png", "", "", roster)
		if res.MatchStatus != "auto_matched" || res.MatchedStudentID == nil || *res.MatchedStudentID != "stu_2" {
			t.Fatalf("expected auto_matched stu_2 from filename, got status=%s id=%v", res.MatchStatus, res.MatchedStudentID)
		}
	})

	t.Run("fuzzy name match yields low_confidence with candidates", func(t *testing.T) {
		res := MatchStudentFromOCRText("姓名：周雨清", "page3.jpg", "", "", roster)
		if res.MatchStatus != "low_confidence" || res.MatchedStudentID == nil {
			t.Fatalf("expected low_confidence match, got status=%s id=%v", res.MatchStatus, res.MatchedStudentID)
		}
		if len(res.Candidates) < 1 {
			t.Fatalf("expected at least 1 candidate for fuzzy match")
		}
	})

	t.Run("unrecognized header yields unmatched", func(t *testing.T) {
		res := MatchStudentFromOCRText("模糊无法识别", "IMG_0099.jpg", "", "", roster)
		if res.MatchStatus != "unmatched" || res.MatchedStudentID != nil {
			t.Fatalf("expected unmatched with nil id, got status=%s id=%v", res.MatchStatus, res.MatchedStudentID)
		}
	})
}
