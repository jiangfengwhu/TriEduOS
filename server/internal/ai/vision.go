package ai

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/binary"
	"fmt"
	"image"
	"image/jpeg"
	"image/png"
	"io"
	"strings"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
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
	switch strings.ToLower(strings.TrimSpace(mimeType)) {
	case "image/png", "image/jpeg", "image/webp":
		return true
	default:
		return false
	}
}

func invalidImageFormatError() error {
	return apierror.BadRequest("INVALID_IMAGE_FORMAT", "仅支持 PNG、JPEG、WebP 格式的有效图片附件，请检查图片是否损坏后重试。")
}

func validateImageDimensions(w, h int) error {
	if w <= 0 || h <= 0 || w > maxSanitizeImageDimension || h > maxSanitizeImageDimension || int64(w)*int64(h) > maxSanitizeImagePixels {
		return invalidImageFormatError()
	}
	return nil
}

// readJPEGExifOrientation extracts the EXIF Orientation tag (1..8) from a JPEG byte stream
// without any CGO dependency. Returns 1 when no valid orientation tag is present.
func readJPEGExifOrientation(raw []byte) int {
	if len(raw) < 4 || raw[0] != 0xFF || raw[1] != 0xD8 {
		return 1
	}
	pos := 2
	for pos+1 < len(raw) {
		if raw[pos] != 0xFF {
			break
		}
		for pos < len(raw) && raw[pos] == 0xFF {
			pos++
		}
		if pos >= len(raw) {
			break
		}
		marker := raw[pos]
		pos++
		if marker == 0xDA || marker == 0xD9 { // SOS or EOI
			break
		}
		if marker == 0x01 || (marker >= 0xD0 && marker <= 0xD8) {
			continue
		}
		if pos+2 > len(raw) {
			break
		}
		segLen := int(binary.BigEndian.Uint16(raw[pos : pos+2]))
		if segLen < 2 || pos+segLen > len(raw) {
			break
		}
		payload := raw[pos+2 : pos+segLen]
		pos += segLen

		if marker != 0xE1 || len(payload) < 14 || !bytes.HasPrefix(payload, []byte("Exif\x00\x00")) {
			continue
		}
		tiff := payload[6:]
		var bo binary.ByteOrder
		switch string(tiff[0:2]) {
		case "II":
			bo = binary.LittleEndian
		case "MM":
			bo = binary.BigEndian
		default:
			continue
		}
		if bo.Uint16(tiff[2:4]) != 42 {
			continue
		}
		ifdOff := int(bo.Uint32(tiff[4:8]))
		if ifdOff < 8 || ifdOff+2 > len(tiff) {
			continue
		}
		numEntries := int(bo.Uint16(tiff[ifdOff : ifdOff+2]))
		entryBase := ifdOff + 2
		for i := 0; i < numEntries; i++ {
			off := entryBase + i*12
			if off+12 > len(tiff) {
				break
			}
			tag := bo.Uint16(tiff[off : off+2])
			if tag != 0x0112 { // Orientation
				continue
			}
			typ := bo.Uint16(tiff[off+2 : off+4])
			cnt := bo.Uint32(tiff[off+4 : off+8])
			if typ == 3 && cnt == 1 {
				orient := int(bo.Uint16(tiff[off+8 : off+10]))
				if orient >= 1 && orient <= 8 {
					return orient
				}
			}
			break
		}
	}
	return 1
}

// applyExifOrientation transforms decoded JPEG pixels to upright orientation (EXIF 1)
// so stripping APP1/EXIF never rotates portrait homework/exam photos.
func applyExifOrientation(src image.Image, orientation int) image.Image {
	if orientation <= 1 || orientation > 8 {
		return src
	}
	b := src.Bounds()
	w, h := b.Dx(), b.Dy()
	var dst *image.NRGBA
	if orientation >= 5 && orientation <= 8 {
		dst = image.NewNRGBA(image.Rect(0, 0, h, w))
	} else {
		dst = image.NewNRGBA(image.Rect(0, 0, w, h))
	}
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			c := src.At(b.Min.X+x, b.Min.Y+y)
			switch orientation {
			case 2: // Flip horizontal
				dst.Set(w-1-x, y, c)
			case 3: // Rotate 180
				dst.Set(w-1-x, h-1-y, c)
			case 4: // Flip vertical
				dst.Set(x, h-1-y, c)
			case 5: // Transpose
				dst.Set(y, x, c)
			case 6: // Rotate 90 CW
				dst.Set(h-1-y, x, c)
			case 7: // Transverse
				dst.Set(h-1-y, w-1-x, c)
			case 8: // Rotate 270 CW (90 CCW)
				dst.Set(y, w-1-x, c)
			}
		}
	}
	return dst
}

// stripWebPMetadata parses a WebP RIFF container, removes EXIF/XMP/ICCP chunks,
// clears the corresponding VP8X header flags, and recalculates the RIFF size header.
func stripWebPMetadata(raw []byte) ([]byte, error) {
	if len(raw) < 20 || string(raw[0:4]) != "RIFF" || string(raw[8:12]) != "WEBP" {
		return nil, invalidImageFormatError()
	}
	w, h, ok := parseWebPDimensions(raw)
	if !ok {
		return nil, invalidImageFormatError()
	}
	if err := validateImageDimensions(w, h); err != nil {
		return nil, err
	}

	var body bytes.Buffer
	pos := 12
	hasImageChunk := false
	for pos < len(raw) {
		if pos+8 > len(raw) {
			return nil, invalidImageFormatError()
		}
		fourCC := string(raw[pos : pos+4])
		chunkSize := int(binary.LittleEndian.Uint32(raw[pos+4 : pos+8]))
		if chunkSize < 0 {
			return nil, invalidImageFormatError()
		}
		payloadStart := pos + 8
		payloadEnd := payloadStart + chunkSize
		if payloadEnd > len(raw) {
			return nil, invalidImageFormatError()
		}
		nextPos := payloadEnd
		if chunkSize%2 == 1 {
			nextPos++
			if nextPos > len(raw) {
				// Tolerate missing trailing pad byte only at EOF.
				nextPos = len(raw)
			}
		}

		switch fourCC {
		case "EXIF", "XMP ", "ICCP":
			// Strip metadata chunk completely.
			pos = nextPos
			continue
		case "VP8 ", "VP8L", "ANMF":
			hasImageChunk = true
		}

		payload := raw[payloadStart:payloadEnd]
		if fourCC == "VP8X" {
			if len(payload) < 10 {
				return nil, invalidImageFormatError()
			}
			vp8xCopy := make([]byte, len(payload))
			copy(vp8xCopy, payload)
			// Clear ICCP (bit 5 = 0x20), EXIF (bit 3 = 0x08), and XMP (bit 2 = 0x04) flags.
			vp8xCopy[0] &^= 0x20 | 0x08 | 0x04
			payload = vp8xCopy
		}

		body.WriteString(fourCC)
		var sz [4]byte
		binary.LittleEndian.PutUint32(sz[:], uint32(len(payload)))
		body.Write(sz[:])
		body.Write(payload)
		if len(payload)%2 == 1 {
			body.WriteByte(0)
		}
		pos = nextPos
	}

	if !hasImageChunk || body.Len() == 0 {
		return nil, invalidImageFormatError()
	}

	out := make([]byte, 12+body.Len())
	copy(out[0:4], "RIFF")
	binary.LittleEndian.PutUint32(out[4:8], uint32(4+body.Len()))
	copy(out[8:12], "WEBP")
	copy(out[12:], body.Bytes())
	return out, nil
}

// SanitizeImageBytes strips EXIF, GPS, XMP, IPTC, and text metadata from JPEG, PNG, and WebP
// images using pure Go (zero CGO). Corrupted or bomb images are rejected with INVALID_IMAGE_FORMAT
// and never passed through untouched.
func SanitizeImageBytes(raw []byte, mimeType string) ([]byte, string, error) {
	if len(raw) == 0 {
		return nil, "", invalidImageFormatError()
	}
	normMIME := strings.ToLower(strings.TrimSpace(mimeType))
	if !isAllowedChatImageMIME(normMIME) {
		return nil, "", invalidImageFormatError()
	}

	switch normMIME {
	case "image/jpeg":
		cfg, format, err := image.DecodeConfig(bytes.NewReader(raw))
		if err != nil || format != "jpeg" {
			return nil, "", invalidImageFormatError()
		}
		if err := validateImageDimensions(cfg.Width, cfg.Height); err != nil {
			return nil, "", err
		}
		orient := readJPEGExifOrientation(raw)
		img, err := jpeg.Decode(bytes.NewReader(raw))
		if err != nil {
			return nil, "", invalidImageFormatError()
		}
		img = applyExifOrientation(img, orient)
		var out bytes.Buffer
		if err := jpeg.Encode(&out, img, &jpeg.Options{Quality: 90}); err != nil {
			return nil, "", invalidImageFormatError()
		}
		return out.Bytes(), "image/jpeg", nil

	case "image/png":
		cfg, format, err := image.DecodeConfig(bytes.NewReader(raw))
		if err != nil || format != "png" {
			return nil, "", invalidImageFormatError()
		}
		if err := validateImageDimensions(cfg.Width, cfg.Height); err != nil {
			return nil, "", err
		}
		img, err := png.Decode(bytes.NewReader(raw))
		if err != nil {
			return nil, "", invalidImageFormatError()
		}
		var out bytes.Buffer
		if err := png.Encode(&out, img); err != nil {
			return nil, "", invalidImageFormatError()
		}
		return out.Bytes(), "image/png", nil

	case "image/webp":
		cleaned, err := stripWebPMetadata(raw)
		if err != nil {
			return nil, "", err
		}
		return cleaned, "image/webp", nil

	default:
		return nil, "", invalidImageFormatError()
	}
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
	raw, err := base64.StdEncoding.DecodeString(strings.ReplaceAll(strings.ReplaceAll(b64Data, "\n", ""), "\r", ""))
	if err != nil || len(raw) == 0 {
		return "", invalidImageFormatError()
	}
	cleaned, cleanMIME, err := SanitizeImageBytes(raw, mimeType)
	if err != nil {
		return "", err
	}
	out := fmt.Sprintf("data:%s;base64,%s", cleanMIME, base64.StdEncoding.EncodeToString(cleaned))
	if len(out) > MaxChatImageDataURLBytes {
		return "", apierror.BadRequest("IMAGE_TOO_LARGE", "图片附件体积超过上限（最大支持 4MB 原图 / 6MB 编码数据），请压缩后重试。")
	}
	return out, nil
}

// ValidateChatImageDataURL validates that dataURL is a valid PNG/JPEG/WebP base64 data URL
// within MaxChatImageDataURLBytes and strips EXIF/GPS/XMP/IPTC metadata.
func ValidateChatImageDataURL(dataURL string) (string, error) {
	return SanitizeImageDataURL(dataURL)
}

// ResolveEffectiveImageDataURLs validates optional imageDataUrl and/or attachments fields,
// deduplicates identical images while preserving order, enforces MaxChatImageAttachments and
// MaxChatTotalImageDataURLBytes (returning 400 on overflow instead of silently dropping images),
// strips EXIF/GPS/XMP/IPTC metadata, and returns all sanitized image data URLs.
func ResolveEffectiveImageDataURLs(imageDataURL string, attachments []ImageAttachment) ([]string, error) {
	rawCandidates := make([]string, 0, len(attachments)+1)
	rawSeen := make(map[string]struct{}, len(attachments)+1)
	rawTotalBytes := 0

	preflight := func(raw string) error {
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
		if _, dup := rawSeen[trimmed]; dup {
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
		rawSeen[trimmed] = struct{}{}
		rawCandidates = append(rawCandidates, trimmed)
		return nil
	}

	if err := preflight(imageDataURL); err != nil {
		return nil, err
	}
	for _, att := range attachments {
		if err := preflight(att.DataURL); err != nil {
			return nil, err
		}
	}
	if len(rawCandidates) == 0 {
		return nil, nil
	}

	urls := make([]string, 0, len(rawCandidates))
	seen := make(map[string]struct{}, len(rawCandidates))
	totalBytes := 0
	for _, raw := range rawCandidates {
		sanitized, err := ValidateChatImageDataURL(raw)
		if err != nil {
			return nil, err
		}
		if _, dup := seen[sanitized]; dup {
			continue
		}
		totalBytes += len(sanitized)
		if totalBytes > MaxChatTotalImageDataURLBytes || int64(totalBytes) > apierror.LargePayloadMaxJSONBodyBytes {
			return nil, apierror.BadRequest(
				"IMAGE_PAYLOAD_TOO_LARGE",
				"多张图片附件总编码体积超过上限（最大支持 9MB 编码数据），请压缩或减少图片数量后重试。",
			)
		}
		seen[sanitized] = struct{}{}
		urls = append(urls, sanitized)
	}
	if len(urls) == 0 {
		return nil, nil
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
	if len(header) < 30 || string(header[0:4]) != "RIFF" || string(header[8:12]) != "WEBP" {
		return 0, 0, false
	}
	chunk := string(header[12:16])
	switch chunk {
	case "VP8X":
		// Canvas width minus 1 at bytes 24..26 (24-bit LE), height minus 1 at bytes 27..29.
		w := (int(header[24]) | int(header[25])<<8 | int(header[26])<<16) + 1
		h := (int(header[27]) | int(header[28])<<8 | int(header[29])<<16) + 1
		if w > 0 && h > 0 {
			return w, h, true
		}
	case "VP8 ":
		// Keyframe header starts at offset 20; frame tag 3 bytes + start code 0x9d 0x01 0x2a at 23..25.
		if header[23] == 0x9d && header[24] == 0x01 && header[25] == 0x2a {
			w := int(binary.LittleEndian.Uint16(header[26:28]) & 0x3fff)
			h := int(binary.LittleEndian.Uint16(header[28:30]) & 0x3fff)
			if w > 0 && h > 0 {
				return w, h, true
			}
		}
	case "VP8L":
		// Lossless header: signature 0x2f at byte 20, followed by 28 bits of width-1 (14) and height-1 (14).
		if header[20] == 0x2f && len(header) >= 25 {
			bits := binary.LittleEndian.Uint32(header[21:25])
			w := int(bits&0x3fff) + 1
			h := int((bits>>14)&0x3fff) + 1
			if w > 0 && h > 0 {
				return w, h, true
			}
		}
	}
	return 0, 0, false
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
