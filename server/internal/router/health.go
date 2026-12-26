package router

import (
	"context"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/storage"
)

// HealthResponse is returned by GET /api/health.
type HealthResponse struct {
	Status         string `json:"status"`
	Service        string `json:"service"`
	Runtime        string `json:"runtime"`
	Domain         string `json:"domain"`
	Environment    string `json:"environment"`
	ReleaseVersion string `json:"releaseVersion"`
	DB             bool   `json:"db"`
	Storage        bool   `json:"storage"`
	Timestamp      string `json:"timestamp"`
}

func healthHandler(cfg config.Config, dbHealth db.HealthChecker, store storage.Store) gin.HandlerFunc {
	return func(c *gin.Context) {
		ctx, cancel := context.WithTimeout(c.Request.Context(), 3*time.Second)
		defer cancel()

		dbOK := dbHealth != nil && dbHealth.CheckHealth(ctx) == nil
		storageOK := store != nil && store.CheckWritable(ctx) == nil

		status := "ok"
		httpCode := http.StatusOK
		if !dbOK || !storageOK {
			status = "degraded"
			httpCode = http.StatusServiceUnavailable
		}

		c.JSON(httpCode, HealthResponse{
			Status:         status,
			Service:        "TriEduOS",
			Runtime:        "go-gin",
			Domain:         cfg.AppDomain,
			Environment:    cfg.AppEnv,
			ReleaseVersion: observability.CurrentReleaseVersion(),
			DB:             dbOK,
			Storage:        storageOK,
			Timestamp:      time.Now().UTC().Format("2006-01-02T15:04:05.000Z"),
		})
	}
}
