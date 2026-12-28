package ai

import (
	"context"
	"encoding/base64"
	"fmt"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"strings"
	"unsafe"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/imageutil"
)

const (
	// MaxChatImageDataURLBytes caps a single base64 data URL image attachment at 6 MB
	// (~4.5 MB raw binary image), matching vision OCR limits and fitting comfortably within
	// apierror.LargePayloadMaxJSONBodyBytes (10 MB).
	MaxChatImageDataURLBytes = 6 * 1024 * 1024

	// MaxChatImageAttachments caps the number of image attachments allowed in a single chat/run request.
	MaxChatImageAttachments = 4

	// MaxChatTotalImageDataURLBytes caps the aggregate encoded size of all image attachments in a single request
	// so the complete JSON payload never exceeds apierror.LargePayloadMaxJSONBodyBytes (10 MB).
	MaxChatTotalImageDataURLBytes = 9 * 1024 * 1024

	// maxSanitizeImageDimension and maxSanitizeImagePixels guard against decompression bombs
	// before full pixel allocation during EXIF/metadata stripping.
	maxSanitizeImageDimension = 16384
	maxSanitizeImagePixels    = 40_000_000

	// Vision token estimate tiers by image resolution (longest edge in pixels).
	estimatedImageTokensMedium    = 768
	estimatedImageTokensHigh      = 1105
	estimatedImageTokensUltraHigh = 1536
)

// ImageAttachment represents an optional multimodal image attachment sent with a chat/run request.
type ImageAttachment struct {
	Name     string `json:"name,omitempty"`
	MimeType string `json:"mimeType,omitempty"`
	DataURL  string `json:"dataUrl"`
}

func isAllowedChatImageMIME(mimeType string) bool {
	return imageutil.IsAllowedImageMIME(mimeType)
}

func invalidImageFormatError() error {
	return apierror.BadRequest("INVALID_IMAGE_FORMAT", "仅支持 PNG、JPEG、WebP 格式的有效图片附件，请检查图片是否损坏后重试。")
}

func applyExifOrientation(src image.Image, orientation int) image.Image {
	return imageutil.ApplyExifOrientation(src, orientation)
}

func stripJPEGMetadata(raw []byte) ([]byte, error) {
	return imageutil.StripJPEGMetadata(raw)
}

func stripPNGMetadata(raw []byte) ([]byte, error) {
	return imageutil.StripPNGMetadata(raw)
}

// SanitizeImageBytes strips EXIF, GPS, XMP, IPTC, and text metadata from JPEG, PNG, and WebP
// images using pure Go (zero CGO). Corrupted or bomb images are rejected with INVALID_IMAGE_FORMAT
// and never passed through untouched.
func SanitizeImageBytes(raw []byte, mimeType string) ([]byte, string, error) {
	return imageutil.SanitizeImageBytes(raw, mimeType)
}

// SanitizeImageDataURL validates a base64 image data URL, strips EXIF/GPS/XMP/IPTC metadata,
// and returns a clean re-encoded data URL within MaxChatImageDataURLBytes.
func SanitizeImageDataURL(dataURL string) (string, error) {
	trimmed := strings.TrimSpace(dataURL)
	if trimmed == "" {
		return "", nil
	}
	if len(trimmed) > MaxChatImageDataURLBytes {
		return "", apierror.BadRequest("IMAGE_TOO_LARGE", "图片附件体积超过上限（最大支持 4MB 原图 / 6MB 编码数据），请压缩后重试。")
	}
	mimeType, b64Data, ok := ParseImageDataURL(trimmed)
	if !ok || !isAllowedChatImageMIME(mimeType) {
		return "", invalidImageFormatError()
	}
	raw, err := base64.StdEncoding.DecodeString(b64Data)
	if err != nil || len(raw) == 0 {
		return "", invalidImageFormatError()
	}
	cleaned, cleanMIME, err := SanitizeImageBytes(raw, mimeType)
	if err != nil {
		return "", err
	}
	prefixLen := len("data:") + len(cleanMIME) + len(";base64,")
	totalLen := prefixLen + base64.StdEncoding.EncodedLen(len(cleaned))
	if totalLen > MaxChatImageDataURLBytes {
		return "", apierror.BadRequest("IMAGE_TOO_LARGE", "图片附件体积超过上限（最大支持 4MB 原图 / 6MB 编码数据），请压缩后重试。")
	}
	buf := make([]byte, totalLen)
	n := copy(buf, "data:")
	n += copy(buf[n:], cleanMIME)
	n += copy(buf[n:], ";base64,")
	base64.StdEncoding.Encode(buf[n:], cleaned)
	return unsafe.String(unsafe.SliceData(buf), len(buf)), nil
}

// ValidateChatImageDataURL validates that dataURL is a valid PNG/JPEG/WebP base64 data URL
// within MaxChatImageDataURLBytes and strips EXIF/GPS/XMP/IPTC metadata.
func ValidateChatImageDataURL(dataURL string) (string, error) {
	return SanitizeImageDataURL(dataURL)
}

// ResolveEffectiveImageAttachments validates optional imageDataUrl and/or attachments fields,
// deduplicates identical images while preserving attachment names and display order, enforces
// MaxChatImageAttachments and MaxChatTotalImageDataURLBytes (returning 400 on overflow instead
// of silently dropping images), strips EXIF/GPS/XMP/IPTC metadata, and returns sanitized attachments.
func ResolveEffectiveImageAttachments(imageDataURL string, attachments []ImageAttachment) ([]ImageAttachment, error) {
	type rawCandidate struct {
		name    string
		dataURL string
	}
	rawCandidates := make([]rawCandidate, 0, len(attachments)+1)
	rawSeen := make(map[string]int, len(attachments)+1)
	rawTotalBytes := 0

	preflight := func(name, raw string) error {
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" {
			return nil
		}
		if len(trimmed) > MaxChatImageDataURLBytes {
			return apierror.BadRequest("IMAGE_TOO_LARGE", "图片附件体积超过上限（最大支持 4MB 原图 / 6MB 编码数据），请压缩后重试。")
		}
		mimeType, _, ok := ParseImageDataURL(trimmed)
		if !ok || !isAllowedChatImageMIME(mimeType) {
			return invalidImageFormatError()
		}
		cleanName := strings.TrimSpace(name)
		if idx, dup := rawSeen[trimmed]; dup {
			if rawCandidates[idx].name == "" && cleanName != "" {
				rawCandidates[idx].name = cleanName
			}
			return nil
		}
		if len(rawCandidates) >= MaxChatImageAttachments {
			return apierror.BadRequest(
				"TOO_MANY_IMAGES",
				fmt.Sprintf("单次最多支持上传 %d 张图片附件，请减少图片数量后重试。", MaxChatImageAttachments),
			)
		}
		rawTotalBytes += len(trimmed)
		if rawTotalBytes > MaxChatTotalImageDataURLBytes || int64(rawTotalBytes) > apierror.LargePayloadMaxJSONBodyBytes {
			return apierror.BadRequest(
				"IMAGE_PAYLOAD_TOO_LARGE",
				"多张图片附件总编码体积超过上限（最大支持 9MB 编码数据），请压缩或减少图片数量后重试。",
			)
		}
		rawSeen[trimmed] = len(rawCandidates)
		rawCandidates = append(rawCandidates, rawCandidate{name: cleanName, dataURL: trimmed})
		return nil
	}

	if err := preflight("", imageDataURL); err != nil {
		return nil, err
	}
	for _, att := range attachments {
		if err := preflight(att.Name, att.DataURL); err != nil {
			return nil, err
		}
	}
	if len(rawCandidates) == 0 {
		return nil, nil
	}

	out := make([]ImageAttachment, 0, len(rawCandidates))
	seen := make(map[string]int, len(rawCandidates))
	totalBytes := 0
	for _, cand := range rawCandidates {
		sanitized, err := ValidateChatImageDataURL(cand.dataURL)
		if err != nil {
			return nil, err
		}
		if idx, dup := seen[sanitized]; dup {
			if out[idx].Name == "" && cand.name != "" {
				out[idx].Name = cand.name
			}
			continue
		}
		totalBytes += len(sanitized)
		if totalBytes > MaxChatTotalImageDataURLBytes || int64(totalBytes) > apierror.LargePayloadMaxJSONBodyBytes {
			return nil, apierror.BadRequest(
				"IMAGE_PAYLOAD_TOO_LARGE",
				"多张图片附件总编码体积超过上限（最大支持 9MB 编码数据），请压缩或减少图片数量后重试。",
			)
		}
		cleanMIME, _, _ := ParseImageDataURL(sanitized)
		seen[sanitized] = len(out)
		out = append(out, ImageAttachment{
			Name:     cand.name,
			MimeType: cleanMIME,
			DataURL:  sanitized,
		})
	}
	if len(out) == 0 {
		return nil, nil
	}
	return out, nil
}

// ResolveEffectiveImageDataURLs validates optional imageDataUrl and/or attachments fields,
// deduplicates identical images while preserving order, enforces MaxChatImageAttachments and
// MaxChatTotalImageDataURLBytes (returning 400 on overflow instead of silently dropping images),
// strips EXIF/GPS/XMP/IPTC metadata, and returns all sanitized image data URLs.
func ResolveEffectiveImageDataURLs(imageDataURL string, attachments []ImageAttachment) ([]string, error) {
	resolved, err := ResolveEffectiveImageAttachments(imageDataURL, attachments)
	if err != nil || len(resolved) == 0 {
		return nil, err
	}
	urls := make([]string, len(resolved))
	for i, att := range resolved {
		urls[i] = att.DataURL
	}
	return urls, nil
}

// ResolveEffectiveImageDataURL validates optional imageDataUrl and/or attachments fields
// and returns the primary validated image data URL (or empty string for pure-text requests).
// Kept for backward compatibility; callers that support multi-image should prefer ResolveEffectiveImageDataURLs.
func ResolveEffectiveImageDataURL(imageDataURL string, attachments []ImageAttachment) (string, error) {
	urls, err := ResolveEffectiveImageDataURLs(imageDataURL, attachments)
	if err != nil {
		return "", err
	}
	if len(urls) == 0 {
		return "", nil
	}
	return urls[0], nil
}

// parseWebPDimensions parses width and height from the first bytes of a WebP RIFF container.
func parseWebPDimensions(header []byte) (int, int, bool) {
	return imageutil.ParseWebPDimensions(header)
}

// decodeImageDataURLDimensions extracts pixel dimensions from a base64 image data URL without full decoding.
func decodeImageDataURLDimensions(dataURL string) (int, int, bool) {
	mimeType, b64Data, ok := ParseImageDataURL(dataURL)
	if !ok {
		return 0, 0, false
	}
	dec := base64.NewDecoder(base64.StdEncoding, strings.NewReader(b64Data))
	if strings.EqualFold(mimeType, "image/webp") {
		var hdr [32]byte
		n, _ := io.ReadFull(dec, hdr[:])
		return parseWebPDimensions(hdr[:n])
	}
	cfg, _, err := image.DecodeConfig(dec)
	if err != nil || cfg.Width <= 0 || cfg.Height <= 0 {
		return 0, 0, false
	}
	return cfg.Width, cfg.Height, true
}

// EstimateImageTokens estimates vision prompt tokens for a single attached image data URL
// based on its decoded resolution tier (falling back to encoded payload size if headers are unreadable).
func EstimateImageTokens(dataURL string) int {
	trimmed := strings.TrimSpace(dataURL)
	if trimmed == "" {
		return 0
	}
	if w, h, ok := decodeImageDataURLDimensions(trimmed); ok {
		maxEdge := max(w, h)
		switch {
		case maxEdge <= 512:
			return EstimatedImageTokens
		case maxEdge <= 1024:
			return estimatedImageTokensMedium
		case maxEdge <= 2048:
			return estimatedImageTokensHigh
		default:
			return estimatedImageTokensUltraHigh
		}
	}
	// Fallback tier by encoded size when image dimensions cannot be parsed.
	switch {
	case len(trimmed) < 256*1024:
		return EstimatedImageTokens
	case len(trimmed) < 1024*1024:
		return estimatedImageTokensMedium
	case len(trimmed) < 3*1024*1024:
		return estimatedImageTokensHigh
	default:
		return estimatedImageTokensUltraHigh
	}
}

// EstimateMessageImageTokens returns the total estimated vision tokens for all unique images in m.
func EstimateMessageImageTokens(m Message) int {
	urls := m.EffectiveImageDataURLs()
	if len(urls) == 0 {
		return 0
	}
	total := 0
	for _, u := range urls {
		total += EstimateImageTokens(u)
	}
	return total
}

// isKnownTextOnlyModel 识别明确已知不支持视觉输入的纯文本模型名称。
// 为避免误杀自定义多模态网关或新型号，仅对已知纯文本模型返回 true，未知模型默认放行。
func isKnownTextOnlyModel(modelName string) bool {
	normalized := NormalizeModelName(modelName)
	if normalized == "" {
		return false
	}

	// 明确多模态/视觉模型关键词优先放行，防止前缀误伤（如 deepseek-vl2、qwen-vl-max、glm-4v）
	visionIndicators := []string{
		"vision",
		"-vl",
		"_vl",
		"vl-",
		"omni",
		"4v",
		"4.5v",
		"pixtral",
		"llava",
		"minicpm-v",
		"internvl",
		"gpt-4o",
		"gpt-4.1",
		"gpt-4.5",
		"gpt-5",
		"gpt-4-turbo",
		"claude-3",
		"claude-4",
		"claude-sonnet-4",
		"claude-opus-4",
		"claude-haiku-4",
		"gemini-",
	}
	for _, kw := range visionIndicators {
		if strings.Contains(normalized, kw) {
			return false
		}
	}

	// 明确已知的纯文本模型前缀/名称
	textOnlyPrefixes := []string{
		"deepseek-chat",
		"deepseek-reasoner",
		"deepseek-coder",
		"deepseek-r1",
		"deepseek-v2",
		"deepseek-v3",
		"gpt-3.5",
		"o1-mini",
		"o3-mini",
		"text-embedding",
		"text-davinci",
		"davinci",
		"babbage",
		"qwen-turbo",
		"qwen-plus",
		"qwen-max",
		"qwen-long",
		"qwen2-",
		"qwen2.5-",
		"qwen3-",
		"qwq-",
		"glm-4-flash",
		"glm-4-air",
		"glm-4-plus",
		"glm-4-long",
		"glm-3",
		"yi-large",
		"yi-medium",
		"yi-spark",
		"moonshot-v1",
		"doubao-pro",
		"doubao-lite",
		"llama-3-",
		"llama-3.1-",
		"llama3-",
		"llama3.1-",
		"mistral-",
		"mixtral",
		"codestral",
		"claude-2",
		"claude-instant",
	}
	for _, prefix := range textOnlyPrefixes {
		if strings.HasPrefix(normalized, prefix) {
			return true
		}
	}
	return false
}

func visionTextOnlyModelError(modelName string) error {
	return apierror.BadRequest(
		"VISION_NOT_SUPPORTED",
		"当前选择的模型（"+strings.TrimSpace(modelName)+"）为纯文本模型，暂不支持图片识图，请在 AI 设置中切换至支持视觉能力的模型后重试。",
	)
}

// CheckVisionSupport verifies that the target AI provider for a multimodal request supports
// vision inputs, returning a clear Chinese error instead of silently dropping the image.
// 可选参数 model 用于在 BYOK 或指定模型场景下前置拦截明确已知的纯文本模型，保持对旧 4 参数调用向后兼容。
func (r *Registry) CheckVisionSupport(ctx context.Context, provider ProviderID, apiKey, baseURL string, model ...string) error {
	if r == nil {
		return apierror.BadRequest("VISION_NOT_SUPPORTED", "当前未配置支持图片识图的 AI 模型，请在 AI 设置中配置支持视觉能力的模型后重试。")
	}

	explicitModel := ""
	if len(model) > 0 {
		explicitModel = strings.TrimSpace(model[0])
	}

	if provider != "" {
		if norm, ok := NormalizeProviderID(string(provider)); ok {
			provider = norm
		}
		adapter := r.providers[provider]
		if adapter == nil || !adapter.Capabilities().Vision {
			return apierror.BadRequest("VISION_NOT_SUPPORTED", "当前选择的 AI 模型暂不支持图片识图，请在 AI 设置中切换至支持视觉能力的模型（如 OpenAI、Gemini、Anthropic 或兼容多模态接口）后重试。")
		}
		effectiveModel := explicitModel
		if effectiveModel == "" {
			effectiveModel = adapter.DefaultModel()
		}
		if isKnownTextOnlyModel(effectiveModel) {
			return visionTextOnlyModelError(effectiveModel)
		}
		return nil
	}

	// 内联 BYOK 凭据优先于学校/平台默认配置：对已知纯文本模型做前置拦截，对未知自定义多模态网关保持放行。
	if strings.TrimSpace(baseURL) != "" || strings.TrimSpace(apiKey) != "" {
		if explicitModel != "" {
			if isKnownTextOnlyModel(explicitModel) {
				return visionTextOnlyModelError(explicitModel)
			}
			return nil
		}
		if r.defaultProvider != ProviderMock {
			if adapter := r.providers[r.defaultProvider]; adapter != nil && isKnownTextOnlyModel(adapter.DefaultModel()) {
				return visionTextOnlyModelError(adapter.DefaultModel())
			}
		}
		return nil
	}

	// Auto-resolve: check school-level AI config first.
	if schoolCfg := r.resolveSchoolConfig(ctx); schoolCfg != nil && schoolCfg.Provider != "" {
		if adapter := r.providers[schoolCfg.Provider]; adapter != nil && adapter.Capabilities().Vision {
			effectiveModel := explicitModel
			if effectiveModel == "" {
				effectiveModel = strings.TrimSpace(schoolCfg.Model)
			}
			if effectiveModel == "" {
				effectiveModel = adapter.DefaultModel()
			}
			if isKnownTextOnlyModel(effectiveModel) {
				return visionTextOnlyModelError(effectiveModel)
			}
			return nil
		}
	}

	// Check server-configured active provider.
	active := r.GetActiveProviderID()
	if adapter := r.providers[active]; adapter != nil && adapter.Capabilities().Vision {
		effectiveModel := explicitModel
		if effectiveModel == "" {
			effectiveModel = adapter.DefaultModel()
		}
		if isKnownTextOnlyModel(effectiveModel) {
			return visionTextOnlyModelError(effectiveModel)
		}
		return nil
	}

	return apierror.BadRequest("VISION_NOT_SUPPORTED", "当前配置的 AI 模型暂不支持图片识图，请在 AI 设置中切换或配置支持视觉能力的模型（如 OpenAI、Gemini、Anthropic 或兼容多模态接口）后重试。")
}
