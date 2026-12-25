package ai

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"time"
)

const (
	defaultMaxIdleConns          = 100
	defaultMaxIdleConnsPerHost   = 32
	defaultMaxConnsPerHost       = 64
	defaultIdleConnTimeout       = 90 * time.Second
	defaultTLSHandshakeTimeout   = 10 * time.Second
	defaultResponseHeaderTimeout = 60 * time.Second
	defaultExpectContinueTimeout = 1 * time.Second

	maxJSONResponseBytes = 4 << 20  // 4 MiB
	maxErrorBodyBytes    = 64 << 10 // 64 KiB
	maxErrorSnippetBytes = 200

	sseScannerInitBufBytes = 64 * 1024
	sseScannerMaxBufBytes  = 2 * 1024 * 1024
)

// defaultNonStreamTimeout bounds non-streaming AI HTTP requests when the caller context
// does not already carry a tighter deadline. Streaming requests intentionally omit this
// hard cap so long-running SSE responses are controlled by ctx and ResponseHeaderTimeout.
var defaultNonStreamTimeout = 90 * time.Second

// defaultHTTPTransport returns a tuned clone of http.DefaultTransport for external AI API calls,
// protected with an SSRF-safe DialContext that validates resolved IPs before dialing.
func defaultHTTPTransport() *http.Transport {
	var tr *http.Transport
	if base, ok := http.DefaultTransport.(*http.Transport); ok && base != nil {
		tr = base.Clone()
	} else {
		tr = &http.Transport{
			Proxy:             http.ProxyFromEnvironment,
			ForceAttemptHTTP2: true,
		}
	}
	tr.DialContext = newSafeDialContext(&net.Dialer{
		Timeout:   30 * time.Second,
		KeepAlive: 30 * time.Second,
	}, nil)
	tr.MaxIdleConns = defaultMaxIdleConns
	tr.MaxIdleConnsPerHost = defaultMaxIdleConnsPerHost
	tr.MaxConnsPerHost = defaultMaxConnsPerHost
	tr.IdleConnTimeout = defaultIdleConnTimeout
	tr.TLSHandshakeTimeout = defaultTLSHandshakeTimeout
	tr.ResponseHeaderTimeout = defaultResponseHeaderTimeout
	tr.ExpectContinueTimeout = defaultExpectContinueTimeout
	return tr
}

// defaultHTTPClient constructs an *http.Client with a tuned SSRF-safe connection pool,
// strict redirect blocking, and no global Client.Timeout so long SSE streams are not truncated.
func defaultHTTPClient() *http.Client {
	return &http.Client{
		Transport:     defaultHTTPTransport(),
		CheckRedirect: safeCheckRedirect,
	}
}

var sharedDefaultHTTPClient = defaultHTTPClient()

func resolveHTTPClient(client *http.Client) *http.Client {
	if client != nil {
		return client
	}
	return sharedDefaultHTTPClient
}

type aiHTTPRequest struct {
	Client       *http.Client
	Endpoint     string
	Body         any
	Headers      map[string]string
	Secret       string
	ExtraSecrets []string
	ErrorLabel   string
	AcceptSSE    bool
}

func collectRequestSecrets(secret string, extra []string) []string {
	if len(extra) == 0 {
		if strings.TrimSpace(secret) == "" {
			return nil
		}
		return []string{secret}
	}
	all := make([]string, 0, len(extra)+1)
	if strings.TrimSpace(secret) != "" {
		all = append(all, secret)
	}
	all = append(all, extra...)
	return all
}

func formatUpstreamHTTPError(errorLabel string, statusCode int, rawBody []byte, secrets ...string) error {
	errText := SanitizeSecrets(string(rawBody), secrets...)
	if len(errText) > maxErrorSnippetBytes {
		errText = errText[:maxErrorSnippetBytes]
	}
	return fmt.Errorf("%s (%d): %s", errorLabel, statusCode, errText)
}

func sendAIHTTPRequest(ctx context.Context, req aiHTTPRequest) (*http.Response, error) {
	secrets := collectRequestSecrets(req.Secret, req.ExtraSecrets)
	payload, err := json.Marshal(req.Body)
	if err != nil {
		return nil, err
	}

	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, req.Endpoint, bytes.NewReader(payload))
	if err != nil {
		return nil, fmt.Errorf("%s: %s", req.ErrorLabel, SanitizeSecrets(err.Error(), secrets...))
	}
	httpReq.Header.Set("Content-Type", "application/json")
	if req.AcceptSSE {
		httpReq.Header.Set("Accept", "text/event-stream")
	}
	for k, v := range req.Headers {
		if v != "" {
			httpReq.Header.Set(k, v)
		}
	}

	resp, err := resolveHTTPClient(req.Client).Do(httpReq)
	if err != nil {
		return nil, fmt.Errorf("%s: %s", req.ErrorLabel, SanitizeSecrets(err.Error(), secrets...))
	}
	return resp, nil
}

// doAIJSONRequest sends a non-streaming JSON POST request with bounded response reading,
// request-level timeout protection, and sanitized upstream error formatting.
func doAIJSONRequest(ctx context.Context, req aiHTTPRequest, dest any) error {
	reqCtx := ctx
	if defaultNonStreamTimeout > 0 {
		var cancel context.CancelFunc
		reqCtx, cancel = context.WithTimeout(ctx, defaultNonStreamTimeout)
		defer cancel()
	}

	resp, err := sendAIHTTPRequest(reqCtx, req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()

	rawBody, err := io.ReadAll(io.LimitReader(resp.Body, maxJSONResponseBytes))
	if err != nil {
		return fmt.Errorf("%s: %w", req.ErrorLabel, err)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return formatUpstreamHTTPError(req.ErrorLabel, resp.StatusCode, rawBody, collectRequestSecrets(req.Secret, req.ExtraSecrets)...)
	}
	if dest != nil {
		if err := json.Unmarshal(rawBody, dest); err != nil {
			return fmt.Errorf("%s: invalid JSON response", req.ErrorLabel)
		}
	}
	return nil
}

// doAIStreamRequest sends a streaming POST request without imposing a hard non-stream timeout.
// On non-2xx status codes it reads a bounded error snippet, closes the body, and returns a sanitized error.
func doAIStreamRequest(ctx context.Context, req aiHTTPRequest) (*http.Response, error) {
	req.AcceptSSE = true
	resp, err := sendAIHTTPRequest(ctx, req)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		rawErr, _ := io.ReadAll(io.LimitReader(resp.Body, maxErrorBodyBytes))
		_ = resp.Body.Close()
		return nil, formatUpstreamHTTPError(req.ErrorLabel, resp.StatusCode, rawErr, collectRequestSecrets(req.Secret, req.ExtraSecrets)...)
	}
	return resp, nil
}

// consumeSSEStream scans SSE lines from r using an enlarged 2 MiB scanner buffer, skipping empty
// lines, comment/heartbeat lines, non-data frames, and "[DONE]" sentinels, and invokes onData for
// each non-empty data payload.
func consumeSSEStream(ctx context.Context, r io.Reader, streamErrLabel string, onData func(data string)) error {
	scanner := bufio.NewScanner(r)
	scanner.Buffer(make([]byte, 0, sseScannerInitBufBytes), sseScannerMaxBufBytes)

	for scanner.Scan() {
		if ctx != nil && ctx.Err() != nil {
			return ctx.Err()
		}
		line := strings.TrimSpace(scanner.Text())
		if line == "" || strings.HasPrefix(line, ":") || !strings.HasPrefix(line, "data:") {
			continue
		}
		data := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if data == "" || data == "[DONE]" {
			continue
		}
		if onData != nil {
			onData(data)
		}
	}
	if ctx != nil && ctx.Err() != nil {
		return ctx.Err()
	}
	if err := scanner.Err(); err != nil {
		return fmt.Errorf("%s: %w", streamErrLabel, err)
	}
	return nil
}
