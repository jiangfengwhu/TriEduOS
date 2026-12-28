package handler

import (
	"net/http"
	"net/url"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

func TestParseListCommentsOptions(t *testing.T) {
	cursor := "2026-03-15T08:30:00.123456Z|cmt_abc123"
	pureTimestamp := "2026-03-15T08:30:00Z"

	tests := []struct {
		name  string
		query string
		want  repository.ListCommentsOptions
	}{
		{
			name:  "缺省参数回退默认分页大小",
			query: "",
			want: repository.ListCommentsOptions{
				Limit:  repository.DefaultClassCommentPageSize,
				Offset: 0,
				Before: "",
			},
		},
		{
			name:  "正常解析 limit、offset 与复合 before 游标",
			query: "?limit=25&offset=10&before=" + url.QueryEscape(cursor),
			want: repository.ListCommentsOptions{
				Limit:  25,
				Offset: 10,
				Before: cursor,
			},
		},
		{
			name:  "正常解析纯时间戳 before 并裁剪首尾空白",
			query: "?limit=%2030%20&offset=%205%20&before=" + url.QueryEscape("  "+pureTimestamp+"  "),
			want: repository.ListCommentsOptions{
				Limit:  30,
				Offset: 5,
				Before: pureTimestamp,
			},
		},
		{
			name:  "limit 超过上限时由 NormalizeListCommentsOptions 钳位至最大值",
			query: "?limit=9999&offset=0",
			want: repository.ListCommentsOptions{
				Limit:  repository.MaxClassCommentPageSize,
				Offset: 0,
				Before: "",
			},
		},
		{
			name:  "limit 恰好等于边界值 1 与 200 时原样保留",
			query: "?limit=1&offset=0",
			want: repository.ListCommentsOptions{
				Limit:  1,
				Offset: 0,
				Before: "",
			},
		},
		{
			name:  "limit 恰好等于最大允许值时原样保留",
			query: "?limit=200",
			want: repository.ListCommentsOptions{
				Limit:  repository.MaxClassCommentPageSize,
				Offset: 0,
				Before: "",
			},
		},
		{
			name:  "非法 limit 与 offset（非数字/小数/负数/零/溢出）安全兜底",
			query: "?limit=abc&offset=-12&before=%20%20%20",
			want: repository.ListCommentsOptions{
				Limit:  repository.DefaultClassCommentPageSize,
				Offset: 0,
				Before: "",
			},
		},
		{
			name:  "limit 为 0 或负数时安全兜底为默认值",
			query: "?limit=0&offset=xyz",
			want: repository.ListCommentsOptions{
				Limit:  repository.DefaultClassCommentPageSize,
				Offset: 0,
				Before: "",
			},
		},
		{
			name:  "limit 为负数与小数时忽略并兜底",
			query: "?limit=-5&offset=12.5",
			want: repository.ListCommentsOptions{
				Limit:  repository.DefaultClassCommentPageSize,
				Offset: 0,
				Before: "",
			},
		},
		{
			name:  "整型溢出时安全兜底",
			query: "?limit=99999999999999999999999999&offset=99999999999999999999999999",
			want: repository.ListCommentsOptions{
				Limit:  repository.DefaultClassCommentPageSize,
				Offset: 0,
				Before: "",
			},
		},
		{
			name:  "空值查询参数安全兜底",
			query: "?limit=&offset=&before=",
			want: repository.ListCommentsOptions{
				Limit:  repository.DefaultClassCommentPageSize,
				Offset: 0,
				Before: "",
			},
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			c, _ := newTestGinContext(http.MethodGet, "/api/assignments/asg_1/comments"+tc.query, "")
			got := parseListCommentsOptions(c)
			if got != tc.want {
				t.Fatalf("parseListCommentsOptions(%q) = %+v, want %+v", tc.query, got, tc.want)
			}
		})
	}

	t.Run("nil gin.Context 安全返回默认分页参数", func(t *testing.T) {
		got := parseListCommentsOptions(nil)
		want := repository.ListCommentsOptions{
			Limit:  repository.DefaultClassCommentPageSize,
			Offset: 0,
			Before: "",
		}
		if got != want {
			t.Fatalf("parseListCommentsOptions(nil) = %+v, want %+v", got, want)
		}
	})
}

func TestClassCommentHandler_ListEndpoints_AcceptPaginationQuery(t *testing.T) {
	svc := service.NewClassCommentService(repository.NewClassCommentRepository(nil))
	h := NewClassCommentHandler(svc, nil, false)
	user := &auth.AuthUser{ID: "u_teacher_1", Role: "teacher", SchoolID: "sch_1"}

	endpoints := []struct {
		name     string
		target   string
		paramKey string
		paramVal string
		call     func(c *gin.Context)
	}{
		{
			name:     "listAssignmentComments",
			target:   "/api/assignments/asg_1/comments?limit=20&offset=5&before=2026-03-15T08:30:00Z%7Ccmt_1",
			paramKey: "assignmentId",
			paramVal: "asg_1",
			call:     h.listAssignmentComments,
		},
		{
			name:     "listSubmissionComments",
			target:   "/api/submissions/sub_1/comments?limit=invalid&offset=-1&before=",
			paramKey: "submissionId",
			paramVal: "sub_1",
			call:     h.listSubmissionComments,
		},
		{
			name:     "listAnnouncementComments",
			target:   "/api/announcements/ann_1/comments?limit=300&offset=10",
			paramKey: "id",
			paramVal: "ann_1",
			call:     h.listAnnouncementComments,
		},
		{
			name:     "listClassQAComments",
			target:   "/api/classes/cls_1/qa-comments?limit=15&before=2026-03-15T08:30:00Z",
			paramKey: "classId",
			paramVal: "cls_1",
			call:     h.listClassQAComments,
		},
	}

	for _, ep := range endpoints {
		t.Run(ep.name, func(t *testing.T) {
			c, w := newTestGinContext(http.MethodGet, ep.target, "")
			c.Set(auth.ContextUserKey, user)
			c.Params = gin.Params{{Key: ep.paramKey, Value: ep.paramVal}}

			ep.call(c)

			// 无数据库连接池时，RequirePool 返回 503，验证 Handler 能安全解析参数并调用 Service 无 panic
			if w.Code != http.StatusServiceUnavailable {
				t.Fatalf("%s: expected 503 when repo pool is nil, got %d body=%s", ep.name, w.Code, w.Body.String())
			}
		})
	}
}
