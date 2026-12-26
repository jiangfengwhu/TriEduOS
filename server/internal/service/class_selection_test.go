package service

import (
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

func TestResolveDefaultWorkspaceClassID(t *testing.T) {
	archivedAt := strPtr("2025-07-01T00:00:00Z")

	tests := []struct {
		name           string
		classes        []repository.SchoolClassSummary
		profileClassID string
		want           string
	}{
		{
			name: "主班级有学生且未归档时优先选中主班级",
			classes: []repository.SchoolClassSummary{
				{ID: "cls_high_10a", ClassName: "高一（3）班", StudentCount: 0},
				{ID: "cls_mid_8b", ClassName: "八年级（1）班", StudentCount: 30},
				{ID: "cls_mid_8a", ClassName: "八年级（2）班", StudentCount: 2},
			},
			profileClassID: "cls_mid_8a",
			want:           "cls_mid_8a",
		},
		{
			name: "主班级为0学生空班级时优先回退至首个有学生的未归档班级",
			classes: []repository.SchoolClassSummary{
				{ID: "cls_primary_empty", ClassName: "高一（3）班", StudentCount: 0},
				{ID: "cls_mid_8a", ClassName: "八年级（2）班", StudentCount: 2},
			},
			profileClassID: "cls_primary_empty",
			want:           "cls_mid_8a",
		},
		{
			name: "主班级已归档时跳过并选择首个有学生的未归档班级",
			classes: []repository.SchoolClassSummary{
				{ID: "cls_primary_archived", ClassName: "旧八年级", StudentCount: 35, ArchivedAt: archivedAt},
				{ID: "cls_empty_new", ClassName: "新空班", StudentCount: 0},
				{ID: "cls_mid_8a", ClassName: "八年级（2）班", StudentCount: 2},
			},
			profileClassID: "cls_primary_archived",
			want:           "cls_mid_8a",
		},
		{
			name: "主班级已归档且无其他有学生班级时回退至首个未归档空班级",
			classes: []repository.SchoolClassSummary{
				{ID: "cls_primary_archived", ClassName: "旧八年级", StudentCount: 35, ArchivedAt: archivedAt},
				{ID: "cls_empty_active", ClassName: "新空班", StudentCount: 0},
			},
			profileClassID: "cls_primary_archived",
			want:           "cls_empty_active",
		},
		{
			name: "全部为空班级且主班级在可见未归档列表中时选中主班级",
			classes: []repository.SchoolClassSummary{
				{ID: "cls_empty_1", ClassName: "新班1", StudentCount: 0},
				{ID: "cls_primary_empty", ClassName: "主空班", StudentCount: 0},
			},
			profileClassID: "cls_primary_empty",
			want:           "cls_primary_empty",
		},
		{
			name: "全部为空班级且无主班级时回退至classes[0]",
			classes: []repository.SchoolClassSummary{
				{ID: "cls_empty_1", ClassName: "新班1", StudentCount: 0},
				{ID: "cls_empty_2", ClassName: "新班2", StudentCount: 0},
			},
			profileClassID: "",
			want:           "cls_empty_1",
		},
		{
			name:           "空列表时返回空字符串",
			classes:        nil,
			profileClassID: "cls_mid_8a",
			want:           "",
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := ResolveDefaultWorkspaceClassID(tc.classes, tc.profileClassID)
			if got != tc.want {
				t.Fatalf("ResolveDefaultWorkspaceClassID() = %q, want %q", got, tc.want)
			}
		})
	}
}

func TestSyncWorkspaceCurrentUserClass(t *testing.T) {
	archivedAt := strPtr("2025-07-01T00:00:00Z")

	t.Run("ClassName为空时按defaultClassId对应班级回填", func(t *testing.T) {
		classes := []repository.SchoolClassSummary{
			{ID: "cls_high_10a", ClassName: "高一（3）班", ClassNameEn: "Grade 10 Class 3", StudentCount: 0},
			{ID: "cls_mid_8a", ClassName: "初中八年级（2）班", ClassNameEn: "Grade 8 Class 2", StudentCount: 2},
		}
		cu := WorkspaceCurrentUser{ID: "usr_t1", Role: "teacher"}
		SyncWorkspaceCurrentUserClass(&cu, classes, "cls_mid_8a")
		if cu.ClassName != "初中八年级（2）班" || cu.ClassNameEn != "Grade 8 Class 2" {
			t.Fatalf("got (%q, %q), want (初中八年级（2）班, Grade 8 Class 2)", cu.ClassName, cu.ClassNameEn)
		}
	})

	t.Run("主班级已归档不可见时按defaultClassId覆盖侧边栏班级名称", func(t *testing.T) {
		classes := []repository.SchoolClassSummary{
			{ID: "cls_mid_8a", ClassName: "初中八年级（2）班", ClassNameEn: "Grade 8 Class 2", StudentCount: 2},
		}
		cu := WorkspaceCurrentUser{
			ID:          "usr_t1",
			Role:        "teacher",
			ClassID:     "cls_archived_old",
			ClassName:   "已归档旧班",
			ClassNameEn: "Archived Old Class",
		}
		SyncWorkspaceCurrentUserClass(&cu, classes, "cls_mid_8a")
		if cu.ClassName != "初中八年级（2）班" || cu.ClassNameEn != "Grade 8 Class 2" {
			t.Fatalf("got (%q, %q), want (初中八年级（2）班, Grade 8 Class 2)", cu.ClassName, cu.ClassNameEn)
		}
	})

	t.Run("主班级在列表中但带archivedAt标记时也覆盖为defaultClassId班级", func(t *testing.T) {
		classes := []repository.SchoolClassSummary{
			{ID: "cls_archived_old", ClassName: "已归档旧班", ClassNameEn: "Archived Old Class", StudentCount: 10, ArchivedAt: archivedAt},
			{ID: "cls_mid_8a", ClassName: "初中八年级（2）班", ClassNameEn: "Grade 8 Class 2", StudentCount: 2},
		}
		cu := WorkspaceCurrentUser{
			ID:          "usr_t1",
			Role:        "teacher",
			ClassID:     "cls_archived_old",
			ClassName:   "已归档旧班",
			ClassNameEn: "Archived Old Class",
		}
		SyncWorkspaceCurrentUserClass(&cu, classes, "cls_mid_8a")
		if cu.ClassName != "初中八年级（2）班" || cu.ClassNameEn != "Grade 8 Class 2" {
			t.Fatalf("got (%q, %q), want (初中八年级（2）班, Grade 8 Class 2)", cu.ClassName, cu.ClassNameEn)
		}
	})

	t.Run("主班级可见未归档且名称完整时保留原主班级名称", func(t *testing.T) {
		classes := []repository.SchoolClassSummary{
			{ID: "cls_mid_8a", ClassName: "初中八年级（2）班", ClassNameEn: "Grade 8 Class 2", StudentCount: 2},
		}
		cu := WorkspaceCurrentUser{
			ID:          "usr_t1",
			Role:        "teacher",
			ClassID:     "cls_mid_8a",
			ClassName:   "初中八年级（2）班",
			ClassNameEn: "Grade 8 Class 2",
		}
		SyncWorkspaceCurrentUserClass(&cu, classes, "cls_mid_8a")
		if cu.ClassName != "初中八年级（2）班" || cu.ClassNameEn != "Grade 8 Class 2" {
			t.Fatalf("got (%q, %q), want preserved class names", cu.ClassName, cu.ClassNameEn)
		}
	})
}
