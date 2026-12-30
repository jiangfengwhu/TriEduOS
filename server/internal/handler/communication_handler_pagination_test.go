package handler

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

func TestParseThreadMessagesQueryOptions(t *testing.T) {
	gin.SetMode(gin.TestMode)

	t.Run("缺省参数使用默认 limit=50 且无游标", func(t *testing.T) {
		w := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(w)
		c.Request = httptest.NewRequest(http.MethodGet, "/api/parent/children/stu_1/threads/tch_1/messages", nil)

		opts, err := parseThreadMessagesQueryOptions(c)
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if opts.Limit != repository.DefaultThreadMessagesLimit {
			t.Fatalf("expected default limit %d, got %d", repository.DefaultThreadMessagesLimit, opts.Limit)
		}
		if opts.Before != nil {
			t.Fatalf("expected nil cursor, got %+v", opts.Before)
		}
	})

	t.Run("支持合法 limit 与 beforeCursor", func(t *testing.T) {
		ts := time.Date(2026, 12, 29, 10, 0, 0, 123000000, time.UTC)
		cursor := repository.EncodeThreadMessageCursor(ts, "msg_100")

		w := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(w)
		c.Request = httptest.NewRequest(
			http.MethodGet,
			"/api/teacher/messages/threads/stu_1/par_1?limit=25&beforeCursor="+cursor,
			nil,
		)

		opts, err := parseThreadMessagesQueryOptions(c)
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if opts.Limit != 25 {
			t.Fatalf("expected limit=25, got %d", opts.Limit)
		}
		if opts.Before == nil || !opts.Before.CreatedAt.Equal(ts) || opts.Before.ID != "msg_100" {
			t.Fatalf("unexpected decoded cursor: %+v", opts.Before)
		}
	})

	t.Run("支持等效 beforeCreatedAt 与 beforeId 二元组", func(t *testing.T) {
		ts := time.Date(2026, 12, 29, 10, 0, 0, 456000000, time.UTC)
		w := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(w)
		c.Request = httptest.NewRequest(
			http.MethodGet,
			"/api/parent/children/stu_1/threads/tch_1/messages?limit=100&beforeCreatedAt="+ts.Format(time.RFC3339Nano)+"&beforeId=msg_200",
			nil,
		)

		opts, err := parseThreadMessagesQueryOptions(c)
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if opts.Limit != 100 || opts.Before == nil || !opts.Before.CreatedAt.Equal(ts) || opts.Before.ID != "msg_200" {
			t.Fatalf("unexpected options: %+v", opts)
		}
	})

	invalidURLs := []string{
		"/api/parent/children/stu_1/threads/tch_1/messages?limit=0",
		"/api/parent/children/stu_1/threads/tch_1/messages?limit=-10",
		"/api/parent/children/stu_1/threads/tch_1/messages?limit=101",
		"/api/parent/children/stu_1/threads/tch_1/messages?limit=abc",
		"/api/parent/children/stu_1/threads/tch_1/messages?beforeCursor=not_valid_base64!!!",
		"/api/teacher/messages/threads/stu_1/par_1?beforeCreatedAt=2026-12-29T10:00:00Z",
		"/api/teacher/messages/threads/stu_1/par_1?beforeId=msg_1",
		"/api/teacher/messages/threads/stu_1/par_1?beforeCreatedAt=bad-time&beforeId=msg_1",
	}

	for _, rawURL := range invalidURLs {
		t.Run("非法参数返回 400: "+rawURL, func(t *testing.T) {
			w := httptest.NewRecorder()
			c, _ := gin.CreateTestContext(w)
			c.Request = httptest.NewRequest(http.MethodGet, rawURL, nil)

			_, err := parseThreadMessagesQueryOptions(c)
			if err == nil {
				t.Fatalf("expected error for %s", rawURL)
			}
			var apiErr *apierror.AppError
			if !errors.As(err, &apiErr) || apiErr.Status != http.StatusBadRequest {
				t.Fatalf("expected 400 Bad Request AppError for %s, got %v", rawURL, err)
			}
		})
	}
}
