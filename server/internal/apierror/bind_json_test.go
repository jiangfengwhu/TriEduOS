package apierror

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

type samplePayload struct {
	Data string `json:"data"`
}

func TestBindJSONRejectsOversizedPayloadWith413(t *testing.T) {
	gin.SetMode(gin.TestMode)

	r := gin.New()
	r.POST("/default", func(c *gin.Context) {
		var p samplePayload
		if err := BindJSON(c, &p, false); err != nil {
			WriteError(c, err, false)
			return
		}
		c.JSON(http.StatusOK, gin.H{"len": len(p.Data)})
	})

	oversized, _ := json.Marshal(samplePayload{Data: strings.Repeat("a", int(DefaultMaxJSONBodyBytes+1024))})
	req := httptest.NewRequest(http.MethodPost, "/default", bytes.NewReader(oversized))
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("expected HTTP 413 for >1 MiB payload on default BindJSON, got %d body=%s", w.Code, w.Body.String())
	}
	if !strings.Contains(w.Body.String(), "PAYLOAD_TOO_LARGE") {
		t.Fatalf("expected PAYLOAD_TOO_LARGE error code, got %s", w.Body.String())
	}
}

func TestBindJSONWithLimitAllowsLargeVisionPayloadAndRejectsOver10MiB(t *testing.T) {
	gin.SetMode(gin.TestMode)

	r := gin.New()
	r.POST("/vision", func(c *gin.Context) {
		var p samplePayload
		if err := BindJSONWithLimit(c, &p, false, LargePayloadMaxJSONBodyBytes); err != nil {
			WriteError(c, err, false)
			return
		}
		c.JSON(http.StatusOK, gin.H{"len": len(p.Data)})
	})

	// 1.5 MiB should pass on 10 MiB vision route
	mediumPayload, _ := json.Marshal(samplePayload{Data: strings.Repeat("b", (1536 << 10))})
	req1 := httptest.NewRequest(http.MethodPost, "/vision", bytes.NewReader(mediumPayload))
	req1.Header.Set("Content-Type", "application/json")
	w1 := httptest.NewRecorder()
	r.ServeHTTP(w1, req1)
	if w1.Code != http.StatusOK {
		t.Fatalf("expected HTTP 200 for 1.5 MiB payload on 10 MiB limit route, got %d body=%s", w1.Code, w1.Body.String())
	}

	// 10.5 MiB should be rejected with 413
	hugePayload, _ := json.Marshal(samplePayload{Data: strings.Repeat("c", int(LargePayloadMaxJSONBodyBytes+(512<<10)))})
	req2 := httptest.NewRequest(http.MethodPost, "/vision", bytes.NewReader(hugePayload))
	req2.Header.Set("Content-Type", "application/json")
	w2 := httptest.NewRecorder()
	r.ServeHTTP(w2, req2)
	if w2.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("expected HTTP 413 for >10 MiB payload on vision route, got %d body=%s", w2.Code, w2.Body.String())
	}
}
