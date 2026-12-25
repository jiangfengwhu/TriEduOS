package handler

import (
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

const (
	// MaxMultipartUploadBodyBytes caps raw HTTP multipart upload bodies (25 MiB max file + 1 MiB form framing).
	MaxMultipartUploadBodyBytes int64 = 26 << 20
	// MaxJSONUploadBodyBytes caps JSON text/markdown upload request bodies (2 MiB).
	MaxJSONUploadBodyBytes int64 = 2 << 20
)

// StorageHandler serves /api/storage/upload and /api/storage/download.
type StorageHandler struct {
	storageSvc    *service.StorageService
	authenticator *auth.Authenticator
	isProduction  bool
}

func NewStorageHandler(storageSvc *service.StorageService, authenticator *auth.Authenticator, isProduction bool) *StorageHandler {
	return &StorageHandler{
		storageSvc:    storageSvc,
		authenticator: authenticator,
		isProduction:  isProduction,
	}
}

func (h *StorageHandler) RegisterRoutes(api *gin.RouterGroup) {
	api.POST("/storage/upload", h.authenticator.RequireAuth(), h.Upload)
	api.GET("/storage/download", h.authenticator.RequireAuth(), h.Download)
}

func (h *StorageHandler) Upload(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	reqCT := strings.ToLower(c.GetHeader("Content-Type"))

	if strings.Contains(reqCT, "multipart/form-data") {
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, MaxMultipartUploadBodyBytes)
		if err := c.Request.ParseMultipartForm(2 << 20); err != nil {
			var maxBytesErr *http.MaxBytesError
			if errors.As(err, &maxBytesErr) || strings.Contains(err.Error(), "http: request body too large") {
				apierror.WriteError(
					c,
					apierror.PayloadTooLarge("PAYLOAD_TOO_LARGE", "Upload payload exceeds maximum allowed size"),
					h.isProduction,
				)
				return
			}
			apierror.WriteError(c, apierror.BadRequest("INVALID_FORM_DATA", "Invalid multipart form data"), h.isProduction)
			return
		}
		defer func() {
			if c.Request.MultipartForm != nil {
				_ = c.Request.MultipartForm.RemoveAll()
			}
		}()

		file, header, err := c.Request.FormFile("file")
		if err != nil {
			apierror.WriteError(c, apierror.BadRequest("VALIDATION_ERROR", "file field is required"), h.isProduction)
			return
		}
		defer func() { _ = file.Close() }()

		fileCT := header.Header.Get("Content-Type")
		if strings.TrimSpace(fileCT) == "" {
			fileCT = "application/octet-stream"
		}

		obj, err := h.storageSvc.UploadMultipartStream(
			c.Request.Context(),
			user,
			c.PostForm("category"),
			c.PostForm("scopeId"),
			header.Filename,
			fileCT,
			file,
		)
		if err != nil {
			var maxBytesErr *http.MaxBytesError
			if errors.As(err, &maxBytesErr) {
				apierror.WriteError(
					c,
					apierror.PayloadTooLarge("PAYLOAD_TOO_LARGE", "Upload payload exceeds maximum allowed size"),
					h.isProduction,
				)
				return
			}
			apierror.WriteError(c, err, h.isProduction)
			return
		}
		c.JSON(http.StatusCreated, gin.H{"object": obj})
		return
	}

	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, MaxJSONUploadBodyBytes)
	var body struct {
		Category    string `json:"category"`
		ScopeID     string `json:"scopeId"`
		Filename    string `json:"filename"`
		ContentType string `json:"contentType"`
		Content     string `json:"content"`
	}
	if err := apierror.BindJSONWithLimit(c, &body, false, MaxJSONUploadBodyBytes); err != nil {
		apierror.WriteError(c, err, h.isProduction)
		return
	}

	obj, err := h.storageSvc.UploadJSON(
		c.Request.Context(),
		user,
		body.Category,
		body.ScopeID,
		body.Filename,
		body.ContentType,
		body.Content,
	)
	if err != nil {
		apierror.WriteError(c, err, h.isProduction)
		return
	}
	c.JSON(http.StatusCreated, gin.H{"object": obj})
}

func (h *StorageHandler) Download(c *gin.Context) {
	user, _ := auth.CurrentUser(c)
	key := c.Query("key")
	disposition := c.Query("disposition")

	res, err := h.storageSvc.Download(c.Request.Context(), user, key, disposition)
	if err != nil {
		apierror.WriteError(c, err, h.isProduction)
		return
	}
	defer func() { _ = res.Body.Close() }()

	c.Header("Content-Disposition", fmt.Sprintf(`%s; filename="%s"`, res.Disposition, res.Filename))
	c.Header("X-Content-Type-Options", "nosniff")
	if res.ContentType != "" {
		c.Header("Content-Type", res.ContentType)
	}
	http.ServeContent(c.Writer, c.Request, res.Filename, res.ModTime, res.Body)
}
