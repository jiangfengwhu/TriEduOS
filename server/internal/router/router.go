package router

import (
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
	"github.com/jiangfengwhu/TriEduOS/server/internal/storage"
)

// Dependencies groups the core services injected into the Gin router.
type Dependencies struct {
	Config        config.Config
	DB            *pgxpool.Pool
	DBHealth      db.HealthChecker // Optional override for health check testing; defaults to DB pool.
	Storage       storage.Store
	Authenticator *auth.Authenticator
}

// New constructs and configures the Gin HTTP engine with core middleware,
// /api/health endpoint, and SPA static hosting with history fallback.
func New(deps Dependencies) *gin.Engine {
	if deps.Config.IsProduction() {
		gin.SetMode(gin.ReleaseMode)
	}

	engine := gin.New()
	engine.Use(gin.Logger(), gin.Recovery())
	engine.Use(corsMiddleware(deps.Config.CORSAllowOrigins))

	if deps.Authenticator == nil {
		sessionStore := auth.NewPostgresSessionStore(deps.DB)
		deps.Authenticator = auth.NewAuthenticator(
			deps.Config.JWTSecret,
			deps.Config.SessionCookieName,
			sessionStore,
		)
	}

	dbHealth := deps.DBHealth
	if dbHealth == nil && deps.DB != nil {
		dbHealth = db.PoolHealthChecker{Pool: deps.DB}
	}

	api := engine.Group("/api")
	{
		api.GET("/health", healthHandler(deps.Config, dbHealth, deps.Storage))
	}

	// Serve dist/client static files and fallback non-/api/* routes to index.html.
	engine.NoRoute(spaHandler(deps.Config.StaticDir))

	return engine
}

func corsMiddleware(allowedOrigins []string) gin.HandlerFunc {
	allowAll := false
	originSet := make(map[string]struct{}, len(allowedOrigins))
	for _, o := range allowedOrigins {
		trimmed := strings.TrimSpace(o)
		if trimmed == "*" {
			allowAll = true
			continue
		}
		if trimmed != "" {
			originSet[trimmed] = struct{}{}
		}
	}

	return func(c *gin.Context) {
		origin := strings.TrimSpace(c.GetHeader("Origin"))
		if origin != "" {
			_, allowed := originSet[origin]
			if allowAll || allowed {
				c.Header("Access-Control-Allow-Origin", origin)
				c.Header("Vary", "Origin")
				c.Header("Access-Control-Allow-Credentials", "true")
				c.Header("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
				c.Header("Access-Control-Allow-Headers", "Authorization, Content-Type, Accept, X-Requested-With")
			}
		}

		if c.Request.Method == http.MethodOptions {
			c.AbortWithStatus(http.StatusNoContent)
			return
		}
		c.Next()
	}
}
