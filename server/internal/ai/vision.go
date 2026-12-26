package ai

import (
	"context"
	"strings"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
)

const (
	// MaxChatImageDataURLBytes caps a single base64 data URL image attachment at 6 MB
	// (~4.5 MB raw binary image), matching vision OCR limits and fitting comfortably within
	// apierror.LargePayloadMaxJSONBodyBytes (10 MB).
	MaxChatImageDataURLBytes = 6 * 1024 * 1024
)

// ImageAttachment represents an optional multimodal image attachment sent with a chat/run request.
type ImageAttachment struct {
	Name     string `json:"name,omitempty"`
	MimeType string `json:"mimeType,omitempty"`
	DataURL  string `json:"dataUrl"`
}

func isAllowedChatImageMIME(mimeType string) bool {
	switch strings.ToLower(strings.TrimSpace(mimeType)) {
	case "image/png", "image/jpeg", "image/webp":
		return true
	default:
		return false
	}
}

// ValidateChatImageDataURL validates that dataURL is a PNG/JPEG/WebP base64 data URL
// within MaxChatImageDataURLBytes. Returns the trimmed data URL on success.
func ValidateChatImageDataURL(dataURL string) (string, error) {
	trimmed := strings.TrimSpace(dataURL)
	if trimmed == "" {
		return "", nil
	}
	if len(trimmed) > MaxChatImageDataURLBytes {
		return "", apierror.BadRequest("IMAGE_TOO_LARGE", "图片附件体积超过上限（最大支持 4MB 原图 / 6MB 编码数据），请压缩后重试。")
	}
	mimeType, _, ok := ParseImageDataURL(trimmed)
	if !ok || !isAllowedChatImageMIME(mimeType) {
		return "", apierror.BadRequest("INVALID_IMAGE_FORMAT", "仅支持 PNG、JPEG、WebP 格式的图片附件。")
	}
	return trimmed, nil
}

// ResolveEffectiveImageDataURL validates optional imageDataUrl and/or attachments fields
// and returns the primary validated image data URL (or empty string for pure-text requests).
func ResolveEffectiveImageDataURL(imageDataURL string, attachments []ImageAttachment) (string, error) {
	primary := ""
	if strings.TrimSpace(imageDataURL) != "" {
		validated, err := ValidateChatImageDataURL(imageDataURL)
		if err != nil {
			return "", err
		}
		primary = validated
	}
	for _, att := range attachments {
		if strings.TrimSpace(att.DataURL) == "" {
			continue
		}
		validated, err := ValidateChatImageDataURL(att.DataURL)
		if err != nil {
			return "", err
		}
		if primary == "" {
			primary = validated
		}
	}
	return primary, nil
}

// isKnownTextOnlyModel 识别明确已知不支持视觉输入的纯文本模型名称。
// 为避免误杀自定义多模态网关或新型号，仅对已知纯文本模型返回 true，未知模型默认放行。
func isKnownTextOnlyModel(modelName string) bool {
	normalized := strings.ToLower(strings.TrimSpace(modelName))
	if normalized == "" {
		return false
	}
	// 兼容 OpenRouter / 代理网关常见的 "vendor/model" 命名格式
	if slashIdx := strings.LastIndex(normalized, "/"); slashIdx >= 0 && slashIdx+1 < len(normalized) {
		normalized = strings.TrimSpace(normalized[slashIdx+1:])
	}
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
