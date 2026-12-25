package handler

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
)

func TestSSEWriter_HeartbeatMonotonicIDsAndCleanClose(t *testing.T) {
	gin.SetMode(gin.TestMode)

	prevInterval := sseHeartbeatInterval
	sseHeartbeatInterval = 20 * time.Millisecond
	defer func() { sseHeartbeatInterval = prevInterval }()

	rec := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(rec)
	c.Request = httptest.NewRequest(http.MethodPost, "/api/ai/chat", nil)

	sse := beginSSE(c)

	// Concurrently emit events while heartbeats are ticking to verify race-safety
	var wg sync.WaitGroup
	for i := 0; i < 4; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			sse.send("delta", gin.H{"idx": idx})
		}(i)
	}
	time.Sleep(55 * time.Millisecond)
	wg.Wait()
	sse.Close()

	// Calling Close again must be idempotent and sending after Close must be a no-op
	sse.Close()
	sse.send("delta", gin.H{"afterClose": true})

	body := rec.Body.String()
	if !strings.Contains(body, ": keep-alive\n\n") {
		t.Fatalf("expected SSE keep-alive heartbeat comment, got:\n%s", body)
	}
	for _, idLine := range []string{"id: 1\n", "id: 2\n", "id: 3\n", "id: 4\n"} {
		if !strings.Contains(body, idLine) {
			t.Fatalf("expected monotonic event %q in SSE stream, got:\n%s", idLine, body)
		}
	}
	if strings.Contains(body, "afterClose") {
		t.Fatalf("expected writes after Close() to be ignored, got:\n%s", body)
	}
}
