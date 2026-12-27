package ai

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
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
// hard cap so long-running SSE responses are controlled by ctx, ResponseHeaderTimeout,
// and defaultStreamIdleTimeout between frames.
var defaultNonStreamTimeout = 90 * time.Second

// defaultStreamIdleTimeout bounds the maximum silence between consecutive valid SSE data
// events during streaming responses, preventing indefinite hangs while allowing long streams
// that continue emitting valid payloads.
var defaultStreamIdleTimeout = 60 * time.Second

// defaultStreamTotalTimeout bounds the maximum total lifetime of a streaming AI request
// (from handshake through full SSE consumption), complementing defaultStreamIdleTimeout so
// slow-drip or hung-heartbeat streams cannot hold goroutines or concurrency slots forever.
// Overridable via AI_STREAM_TOTAL_TIMEOUT.
var defaultStreamTotalTimeout = 10 * time.Minute

func resolveStreamTotalTimeout() time.Duration {
	if raw := strings.TrimSpace(os.Getenv("AI_STREAM_TOTAL_TIMEOUT")); raw != "" {
		if d, err := time.ParseDuration(raw); err == nil && d > 0 {
			return d
		}
	}
	return defaultStreamTotalTimeout
}

type streamDeadlineReader interface {
	streamDeadline() (deadline time.Time, timeout time.Duration, timedOut func() bool)
}

type streamTimeoutReadCloser struct {
	io.ReadCloser
	cancelOnce sync.Once
	cancel     context.CancelFunc
	deadline   time.Time
	timeout    time.Duration
	streamCtx  context.Context
}

func (s *streamTimeoutReadCloser) Close() error {
	err := s.ReadCloser.Close()
	s.cancelOnce.Do(func() {
		if s.cancel != nil {
			s.cancel()
		}
	})
	return err
}

func (s *streamTimeoutReadCloser) streamDeadline() (time.Time, time.Duration, func() bool) {
	return s.deadline, s.timeout, func() bool {
		return s.streamCtx != nil && errors.Is(s.streamCtx.Err(), context.DeadlineExceeded)
	}
}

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
	Retry        *RetryPolicy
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

func buildUpstreamHTTPError(errorLabel string, statusCode int, rawBody []byte, header http.Header, secrets ...string) *UpstreamHTTPError {
	errText := SanitizeSecrets(string(rawBody), secrets...)
	if len(errText) > maxErrorSnippetBytes {
		errText = errText[:maxErrorSnippetBytes]
	}
	var retryAfter time.Duration
	var hasRetryAfter bool
	if header != nil {
		retryAfter, hasRetryAfter = ParseRetryAfter(header.Get("Retry-After"), time.Now())
	}
	return &UpstreamHTTPError{
		Label:         errorLabel,
		StatusCode:    statusCode,
		BodySnippet:   errText,
		RetryAfter:    retryAfter,
		HasRetryAfter: hasRetryAfter,
	}
}

func wrapTransportError(errorLabel string, err error, secrets []string) error {
	return wrapTransportErrorWithCaller(nil, errorLabel, err, secrets, TimeoutKindUpstreamRequest, 0)
}

func wrapTransportErrorWithCaller(
	callerCtx context.Context,
	errorLabel string,
	err error,
	secrets []string,
	timeoutKind UpstreamTimeoutKind,
	timeout time.Duration,
) error {
	if callerCtx != nil && callerCtx.Err() != nil {
		ctxErr := callerCtx.Err()
		return &aiRequestError{
			msg:       fmt.Sprintf("%s: %s", errorLabel, SanitizeSecrets(err.Error(), secrets...)),
			retryable: false,
			ctxErr:    ctxErr,
		}
	}
	if errors.Is(err, context.Canceled) {
		return &aiRequestError{
			msg:       fmt.Sprintf("%s: %s", errorLabel, SanitizeSecrets(err.Error(), secrets...)),
			retryable: false,
			ctxErr:    context.Canceled,
		}
	}
	if errors.Is(err, context.DeadlineExceeded) {
		if timeoutKind != "" && timeout > 0 {
			detail := fmt.Sprintf("upstream timeout after %v", timeout)
			if timeoutKind == TimeoutKindStreamTotal {
				detail = fmt.Sprintf("stream total timeout after %v", timeout)
			}
			return &UpstreamTimeoutError{
				Label:     errorLabel,
				Kind:      timeoutKind,
				Timeout:   timeout,
				Detail:    detail,
				Retryable: true,
			}
		}
		return &aiRequestError{
			msg:       fmt.Sprintf("%s: %s", errorLabel, SanitizeSecrets(err.Error(), secrets...)),
			retryable: false,
			ctxErr:    context.DeadlineExceeded,
		}
	}
	return &aiRequestError{
		msg:       fmt.Sprintf("%s: %s", errorLabel, SanitizeSecrets(err.Error(), secrets...)),
		retryable: isTransientTransportError(err),
	}
}

func sendAIHTTPRequestWithPayload(
	callerCtx context.Context,
	reqCtx context.Context,
	req aiHTTPRequest,
	payload []byte,
	secrets []string,
	timeoutKind UpstreamTimeoutKind,
	timeout time.Duration,
) (*http.Response, error) {
	httpReq, err := http.NewRequestWithContext(reqCtx, http.MethodPost, req.Endpoint, bytes.NewReader(payload))
	if err != nil {
		return nil, &aiRequestError{
			msg:       fmt.Sprintf("%s: %s", req.ErrorLabel, SanitizeSecrets(err.Error(), secrets...)),
			retryable: false,
		}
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
		return nil, wrapTransportErrorWithCaller(callerCtx, req.ErrorLabel, err, secrets, timeoutKind, timeout)
	}
	return resp, nil
}

// doAIJSONRequest sends a non-streaming JSON POST request with bounded response reading,
// request-level timeout protection, unified transient-error retries (429/5xx/network with
// exponential backoff + full jitter and Retry-After support), and sanitized error formatting.
func doAIJSONRequest(ctx context.Context, req aiHTTPRequest, dest any) error {
	reqCtx := ctx
	nonStreamTimeout := defaultNonStreamTimeout
	if nonStreamTimeout > 0 {
		var cancel context.CancelFunc
		reqCtx, cancel = context.WithTimeout(ctx, nonStreamTimeout)
		defer cancel()
	}

	secrets := collectRequestSecrets(req.Secret, req.ExtraSecrets)
	payload, err := json.Marshal(req.Body)
	if err != nil {
		return err
	}
	policy := normalizeRetryPolicy(req.Retry)

	for attempt := 0; attempt <= policy.MaxRetries; attempt++ {
		if reqCtx != nil && reqCtx.Err() != nil {
			return wrapTransportErrorWithCaller(ctx, req.ErrorLabel, reqCtx.Err(), secrets, TimeoutKindUpstreamRequest, nonStreamTimeout)
		}

		resp, sendErr := sendAIHTTPRequestWithPayload(ctx, reqCtx, req, payload, secrets, TimeoutKindUpstreamRequest, nonStreamTimeout)
		if sendErr != nil {
			if attempt < policy.MaxRetries && (reqCtx == nil || reqCtx.Err() == nil) && IsRetryableError(sendErr) {
				delay := computeRetryDelay(attempt, policy, 0, false)
				if waitErr := sleepWithContext(reqCtx, delay); waitErr != nil {
					return wrapTransportErrorWithCaller(ctx, req.ErrorLabel, waitErr, secrets, TimeoutKindUpstreamRequest, nonStreamTimeout)
				}
				continue
			}
			return sendErr
		}

		rawBody, readErr := io.ReadAll(io.LimitReader(resp.Body, maxJSONResponseBytes))
		_ = resp.Body.Close()
		if readErr != nil {
			wrappedReadErr := wrapTransportErrorWithCaller(ctx, req.ErrorLabel, readErr, secrets, TimeoutKindUpstreamRequest, nonStreamTimeout)
			if attempt < policy.MaxRetries && (reqCtx == nil || reqCtx.Err() == nil) && IsRetryableError(wrappedReadErr) {
				delay := computeRetryDelay(attempt, policy, 0, false)
				if waitErr := sleepWithContext(reqCtx, delay); waitErr != nil {
					return wrapTransportErrorWithCaller(ctx, req.ErrorLabel, waitErr, secrets, TimeoutKindUpstreamRequest, nonStreamTimeout)
				}
				continue
			}
			return wrappedReadErr
		}

		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			httpErr := buildUpstreamHTTPError(req.ErrorLabel, resp.StatusCode, rawBody, resp.Header, secrets...)
			if attempt < policy.MaxRetries && (reqCtx == nil || reqCtx.Err() == nil) && httpErr.IsRetryable() {
				delay := computeRetryDelay(attempt, policy, httpErr.RetryAfter, httpErr.HasRetryAfter)
				if waitErr := sleepWithContext(reqCtx, delay); waitErr != nil {
					return wrapTransportErrorWithCaller(ctx, req.ErrorLabel, waitErr, secrets, TimeoutKindUpstreamRequest, nonStreamTimeout)
				}
				continue
			}
			return httpErr
		}

		if dest != nil {
			if err := json.Unmarshal(rawBody, dest); err != nil {
				return fmt.Errorf("%s: invalid JSON response", req.ErrorLabel)
			}
		}
		return nil
	}
	return fmt.Errorf("%s: request failed after retries", req.ErrorLabel)
}

// doAIStreamRequest sends a streaming POST request bounded by a configurable stream total timeout
// (defaultStreamTotalTimeout / AI_STREAM_TOTAL_TIMEOUT) rather than the shorter non-stream timeout.
// Transient connection or 429/5xx handshake errors are retried with exponential backoff + full jitter
// and Retry-After support; once a 2xx response is returned, resp.Body is wrapped so closing it
// releases the stream timeout context cleanly.
func doAIStreamRequest(ctx context.Context, req aiHTTPRequest) (*http.Response, error) {
	req.AcceptSSE = true
	secrets := collectRequestSecrets(req.Secret, req.ExtraSecrets)
	payload, err := json.Marshal(req.Body)
	if err != nil {
		return nil, err
	}
	policy := normalizeRetryPolicy(req.Retry)

	totalTimeout := resolveStreamTotalTimeout()
	streamCtx := ctx
	var cancelStream context.CancelFunc
	var streamDeadline time.Time
	if totalTimeout > 0 {
		streamCtx, cancelStream = context.WithTimeout(ctx, totalTimeout)
		streamDeadline = time.Now().Add(totalTimeout)
	}
	cancelOnError := func() {
		if cancelStream != nil {
			cancelStream()
		}
	}

	for attempt := 0; attempt <= policy.MaxRetries; attempt++ {
		if streamCtx != nil && streamCtx.Err() != nil {
			cancelOnError()
			return nil, wrapTransportErrorWithCaller(ctx, req.ErrorLabel, streamCtx.Err(), secrets, TimeoutKindStreamTotal, totalTimeout)
		}

		resp, sendErr := sendAIHTTPRequestWithPayload(ctx, streamCtx, req, payload, secrets, TimeoutKindStreamTotal, totalTimeout)
		if sendErr != nil {
			if attempt < policy.MaxRetries && (streamCtx == nil || streamCtx.Err() == nil) && IsRetryableError(sendErr) {
				delay := computeRetryDelay(attempt, policy, 0, false)
				if waitErr := sleepWithContext(streamCtx, delay); waitErr != nil {
					cancelOnError()
					return nil, wrapTransportErrorWithCaller(ctx, req.ErrorLabel, waitErr, secrets, TimeoutKindStreamTotal, totalTimeout)
				}
				continue
			}
			cancelOnError()
			return nil, sendErr
		}

		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			rawErr, _ := io.ReadAll(io.LimitReader(resp.Body, maxErrorBodyBytes))
			_ = resp.Body.Close()
			httpErr := buildUpstreamHTTPError(req.ErrorLabel, resp.StatusCode, rawErr, resp.Header, secrets...)
			if attempt < policy.MaxRetries && (streamCtx == nil || streamCtx.Err() == nil) && httpErr.IsRetryable() {
				delay := computeRetryDelay(attempt, policy, httpErr.RetryAfter, httpErr.HasRetryAfter)
				if waitErr := sleepWithContext(streamCtx, delay); waitErr != nil {
					cancelOnError()
					return nil, wrapTransportErrorWithCaller(ctx, req.ErrorLabel, waitErr, secrets, TimeoutKindStreamTotal, totalTimeout)
				}
				continue
			}
			cancelOnError()
			return nil, httpErr
		}

		if cancelStream != nil {
			resp.Body = &streamTimeoutReadCloser{
				ReadCloser: resp.Body,
				cancel:     cancelStream,
				deadline:   streamDeadline,
				timeout:    totalTimeout,
				streamCtx:  streamCtx,
			}
		}
		return resp, nil
	}
	cancelOnError()
	return nil, fmt.Errorf("%s: stream connection failed after retries", req.ErrorLabel)
}

// consumeSSEStream scans SSE frames from r using an enlarged 2 MiB scanner buffer, skipping
// empty lines, comment/heartbeat lines (while resetting the idle timeout on any received line),
// and "[DONE]" sentinels. It tracks `event:` headers and invokes onEvent(eventType, data) for
// each non-empty data payload. Returning a non-nil error from onEvent immediately aborts the
// stream and returns that error.
func consumeSSEStream(
	ctx context.Context,
	r io.Reader,
	streamErrLabel string,
	onEvent func(eventType, data string) error,
) error {
	idleTimeout := defaultStreamIdleTimeout

	type scanLine struct {
		text string
		ok   bool
		err  error
	}

	lineCh := make(chan scanLine, 1)
	stopScan := make(chan struct{})
	closeReader := func() {
		if c, ok := r.(io.Closer); ok {
			_ = c.Close()
		}
	}

	observability.SafeGo(ctx, "ai_sse_scanner", observability.ErrorRecorderFunc(func(errCtx context.Context, rec observability.ServerErrorRecord) {
		if r := observability.DefaultErrorRecorder(); r != nil {
			r.RecordBackendError(errCtx, rec)
		}
	}), func() {
		defer close(lineCh)
		scanner := bufio.NewScanner(r)
		scanner.Buffer(make([]byte, 0, sseScannerInitBufBytes), sseScannerMaxBufBytes)
		for scanner.Scan() {
			select {
			case lineCh <- scanLine{text: scanner.Text(), ok: true}:
			case <-stopScan:
				return
			}
		}
		select {
		case lineCh <- scanLine{ok: false, err: scanner.Err()}:
		case <-stopScan:
		}
	})

	defer func() {
		close(stopScan)
	}()

	var timer *time.Timer
	var timerCh <-chan time.Time
	resetIdle := func() {
		if idleTimeout <= 0 {
			return
		}
		if timer == nil {
			timer = time.NewTimer(idleTimeout)
			timerCh = timer.C
			return
		}
		if !timer.Stop() {
			select {
			case <-timer.C:
			default:
			}
		}
		timer.Reset(idleTimeout)
	}
	if idleTimeout > 0 {
		resetIdle()
		defer func() {
			if timer != nil {
				timer.Stop()
			}
		}()
	}

	var totalTimer *time.Timer
	var totalTimerCh <-chan time.Time
	var totalTimeout time.Duration
	var streamTimedOut func() bool
	if dr, ok := r.(streamDeadlineReader); ok {
		deadline, configuredTimeout, timedOutFn := dr.streamDeadline()
		totalTimeout = configuredTimeout
		streamTimedOut = timedOutFn
		if configuredTimeout > 0 {
			remaining := max(time.Until(deadline), 0)
			totalTimer = time.NewTimer(remaining)
			totalTimerCh = totalTimer.C
		}
	} else if configuredTimeout := resolveStreamTotalTimeout(); configuredTimeout > 0 {
		totalTimeout = configuredTimeout
		totalTimer = time.NewTimer(configuredTimeout)
		totalTimerCh = totalTimer.C
	}
	if totalTimer != nil {
		defer totalTimer.Stop()
	}

	var ctxDone <-chan struct{}
	if ctx != nil {
		ctxDone = ctx.Done()
	}

	currentEvent := ""
	for {
		select {
		case <-ctxDone:
			closeReader()
			return ctx.Err()
		case <-totalTimerCh:
			closeReader()
			return &UpstreamTimeoutError{
				Label:     streamErrLabel,
				Kind:      TimeoutKindStreamTotal,
				Timeout:   totalTimeout,
				Detail:    fmt.Sprintf("stream total timeout after %v", totalTimeout),
				Retryable: true,
			}
		case <-timerCh:
			closeReader()
			return &UpstreamTimeoutError{
				Label:     streamErrLabel,
				Kind:      TimeoutKindStreamIdle,
				Timeout:   idleTimeout,
				Detail:    fmt.Sprintf("stream idle timeout after %v", idleTimeout),
				Retryable: true,
			}
		case item, open := <-lineCh:
			if !open {
				if ctx != nil && ctx.Err() != nil {
					return ctx.Err()
				}
				return nil
			}
			if !item.ok {
				if ctx != nil && ctx.Err() != nil {
					return ctx.Err()
				}
				if item.err != nil {
					if streamTimedOut != nil && streamTimedOut() {
						return &UpstreamTimeoutError{
							Label:     streamErrLabel,
							Kind:      TimeoutKindStreamTotal,
							Timeout:   totalTimeout,
							Detail:    fmt.Sprintf("stream total timeout after %v", totalTimeout),
							Retryable: true,
						}
					}
					return fmt.Errorf("%s: %w", streamErrLabel, item.err)
				}
				return nil
			}

			line := strings.TrimSpace(item.text)
			if line == "" {
				currentEvent = ""
				continue
			}
			if strings.HasPrefix(line, ":") {
				continue
			}
			if after, ok := strings.CutPrefix(line, "event:"); ok {
				currentEvent = strings.TrimSpace(after)
				continue
			}
			if !strings.HasPrefix(line, "data:") {
				continue
			}
			data := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
			if data == "" || data == "[DONE]" {
				continue
			}
			// 仅在跳过空行、SSE 注释心跳行与非负载行并收到有效 data: 事件后才重置空闲计时。
			resetIdle()
			if onEvent != nil {
				if err := onEvent(currentEvent, data); err != nil {
					closeReader()
					return err
				}
			}
		}
	}
}
