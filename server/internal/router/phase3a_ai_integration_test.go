package router

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
)

func TestPhase3A_CoreAIEndpoints_ProvidersTestChatAndSSE(t *testing.T) {
	t.Cleanup(ai.EnableLoopbackForTest())
	env := setupPhase2AEnv(t)

	// Upstream OpenAI-compatible mock server supporting both JSON and SSE streaming
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer sk-p3a-live-key" {
			http.Error(w, "invalid api key", http.StatusUnauthorized)
			return
		}
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		if stream, _ := body["stream"].(bool); stream {
			w.Header().Set("Content-Type", "text/event-stream")
			flusher, _ := w.(http.Flusher)
			chunks := []string{
				`{"model":"deepseek-chat","choices":[{"delta":{"content":"流式回复："}}]}`,
				`{"model":"deepseek-chat","choices":[{"delta":{"content":"勾股定理 a^2+b^2=c^2。"},"finish_reason":"stop"}]}`,
				`{"model":"deepseek-chat","choices":[],"usage":{"prompt_tokens":14,"completion_tokens":10,"total_tokens":24}}`,
			}
			for _, c := range chunks {
				fmt.Fprintf(w, "data: %s\n\n", c)
				if flusher != nil {
					flusher.Flush()
				}
			}
			fmt.Fprint(w, "data: [DONE]\n\n")
			if flusher != nil {
				flusher.Flush()
			}
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"model": "deepseek-chat",
			"choices": []map[string]any{
				{
					"message":       map[string]any{"role": "assistant", "content": "来自上游 OpenAI 兼容模型的回复。"},
					"finish_reason": "stop",
				},
			},
			"usage": map[string]any{"prompt_tokens": 10, "completion_tokens": 12, "total_tokens": 22},
		})
	}))
	defer upstream.Close()

	_, studentToken, _ := env.registerUser("p3a-stu1@school.edu", "Pass1234!", "王小明", "student")
	otherStudentID, _, _ := env.registerUser("p3a-stu2@school.edu", "Pass1234!", "赵小红", "student")
	_, parentToken, _ := env.registerUser("p3a-par1@school.edu", "Pass1234!", "王爸爸", "parent")

	// 1. GET /api/ai/providers
	provRec := env.doJSON(http.MethodGet, "/api/ai/providers", nil, studentToken)
	if provRec.Code != http.StatusOK {
		t.Fatalf("GET /api/ai/providers failed: %d %s", provRec.Code, provRec.Body.String())
	}
	provBody := decodeJSONMap(t, provRec)
	if provBody["activeProvider"] != "mock" {
		t.Fatalf("expected activeProvider=mock, got %v", provBody["activeProvider"])
	}
	provList, _ := provBody["providers"].([]any)
	if len(provList) != 5 {
		t.Fatalf("expected 5 providers (excluding workers-ai), got %d", len(provList))
	}
	for _, item := range provList {
		m := item.(map[string]any)
		if m["id"] == "workers-ai" {
			t.Fatalf("workers-ai must not be present in providers list")
		}
	}

	// 2. POST /api/ai/test (student cannot probe server/school keys without explicit apiKey,
	//    but can test mock or personal BYOK key; teacher mock, invalid provider, upstream custom)
	_, teacherToken, _ := env.registerUser("p3a-ai-teacher@school.edu", "Pass1234!", "AI测试教师", "teacher")
	testStudentNoKey := env.doJSON(http.MethodPost, "/api/ai/test", map[string]any{"provider": "openai"}, studentToken)
	if testStudentNoKey.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for student calling POST /api/ai/test without apiKey, got %d %s", testStudentNoKey.Code, testStudentNoKey.Body.String())
	}
	testStudentMock := env.doJSON(http.MethodPost, "/api/ai/test", map[string]any{"provider": "mock"}, studentToken)
	if testStudentMock.Code != http.StatusOK || decodeJSONMap(t, testStudentMock)["ok"] != true {
		t.Fatalf("expected 200 for student calling POST /api/ai/test with mock, got %d %s", testStudentMock.Code, testStudentMock.Body.String())
	}
	testMock := env.doJSON(http.MethodPost, "/api/ai/test", map[string]any{"provider": "mock"}, teacherToken)
	if testMock.Code != http.StatusOK || decodeJSONMap(t, testMock)["ok"] != true {
		t.Fatalf("POST /api/ai/test mock failed: %d %s", testMock.Code, testMock.Body.String())
	}
	testBad := env.doJSON(http.MethodPost, "/api/ai/test", map[string]any{"provider": "workers-ai"}, teacherToken)
	if testBad.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for unsupported provider workers-ai, got %d %s", testBad.Code, testBad.Body.String())
	}
	testUp := env.doJSON(http.MethodPost, "/api/ai/test", map[string]any{
		"provider": "openai_compatible",
		"apiKey":   "sk-p3a-live-key",
		"baseUrl":  upstream.URL,
		"model":    "deepseek-chat",
	}, teacherToken)
	if testUp.Code != http.StatusOK || decodeJSONMap(t, testUp)["ok"] != true {
		t.Fatalf("POST /api/ai/test upstream failed: %d %s", testUp.Code, testUp.Body.String())
	}

	// 3. POST /api/ai/chat (JSON mode with custom override + DB usage log check)
	chatRec := env.doJSON(http.MethodPost, "/api/ai/chat", map[string]any{
		"provider": "openai_compatible",
		"apiKey":   "sk-p3a-live-key",
		"baseUrl":  upstream.URL,
		"model":    "deepseek-chat",
		"locale":   "zh-CN",
		"messages": []map[string]any{{"role": "user", "content": "请解释勾股定理"}},
	}, studentToken)
	if chatRec.Code != http.StatusOK {
		t.Fatalf("POST /api/ai/chat JSON failed: %d %s", chatRec.Code, chatRec.Body.String())
	}
	chatBody := decodeJSONMap(t, chatRec)
	if chatBody["provider"] != "custom" || !strings.Contains(chatBody["reply"].(string), "上游 OpenAI 兼容模型") {
		t.Fatalf("unexpected chat JSON response: %+v", chatBody)
	}
	env.flushAIMetering(t)
	var logCount int
	if err := env.pool.QueryRow(context.Background(), `SELECT COUNT(*) FROM ai_usage_logs`).Scan(&logCount); err != nil {
		t.Fatalf("query ai_usage_logs failed: %v", err)
	}
	if logCount < 1 {
		t.Fatalf("expected at least 1 ai_usage_logs record, got %d", logCount)
	}

	// 4. POST /api/ai/chat (SSE Streaming mode)
	sseRec := env.doJSON(http.MethodPost, "/api/ai/chat", map[string]any{
		"provider": "custom",
		"apiKey":   "sk-p3a-live-key",
		"baseUrl":  upstream.URL,
		"model":    "deepseek-chat",
		"stream":   true,
		"locale":   "zh-CN",
		"messages": []map[string]any{{"role": "user", "content": "流式讲讲勾股定理"}},
	}, studentToken)
	if sseRec.Code != http.StatusOK {
		t.Fatalf("POST /api/ai/chat SSE failed: %d %s", sseRec.Code, sseRec.Body.String())
	}
	if ct := sseRec.Header().Get("Content-Type"); !strings.Contains(ct, "text/event-stream") {
		t.Fatalf("expected text/event-stream Content-Type, got %q", ct)
	}
	sseBody := sseRec.Body.String()
	if !strings.Contains(sseBody, "event: delta") || !strings.Contains(sseBody, "event: done") || !strings.Contains(sseBody, "勾股定理") {
		t.Fatalf("unexpected SSE payload: %q", sseBody)
	}

	// 5. Parent RBAC on /api/ai/chat with unbound studentId -> 403
	forbidRec := env.doJSON(http.MethodPost, "/api/ai/chat", map[string]any{
		"provider":  "mock",
		"studentId": otherStudentID,
		"messages":  []map[string]any{{"role": "user", "content": "帮我看孩子最近成绩"}},
	}, parentToken)
	if forbidRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for parent querying unbound studentId, got %d %s", forbidRec.Code, forbidRec.Body.String())
	}
}

func TestPhase3A_TeacherAIEndpoints_LessonAssignmentGradeAndOCR(t *testing.T) {
	env := setupPhase2AEnv(t)

	_, teacher1Token, _ := env.registerUser("p3a-t1@school.edu", "Pass1234!", "张老师", "teacher")
	_, teacher2Token, _ := env.registerUser("p3a-t2@school.edu", "Pass1234!", "李老师", "teacher")
	_, studentToken, _ := env.registerUser("p3a-s1@school.edu", "Pass1234!", "陈同学", "student")

	// Create class & enroll student
	clsRec := env.doJSON(http.MethodPost, "/api/classes", map[string]any{
		"stage":        "middle",
		"gradeLevel":   8,
		"className":    "八年级一班",
		"classNameEn":  "Grade 8 Class 1",
		"subject":      "math",
		"academicYear": "2026-2027",
	}, teacher1Token)
	if clsRec.Code != http.StatusCreated {
		t.Fatalf("create class failed: %d %s", clsRec.Code, clsRec.Body.String())
	}
	clsMap := decodeJSONMap(t, clsRec)["class"].(map[string]any)
	classID := clsMap["id"].(string)
	inviteCode := clsMap["inviteCode"].(string)

	joinRec := env.doJSON(http.MethodPost, "/api/classes/join", map[string]any{"code": inviteCode}, studentToken)
	if joinRec.Code != http.StatusOK {
		t.Fatalf("student join class failed: %d %s", joinRec.Code, joinRec.Body.String())
	}

	// 1. POST /api/teacher/lesson-plans/generate (teacher ok, student 403, other teacher class 403)
	lpForbidStu := env.doJSON(http.MethodPost, "/api/teacher/lesson-plans/generate", map[string]any{
		"subject": "math",
		"topic":   "勾股定理",
	}, studentToken)
	if lpForbidStu.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for student calling lesson-plans/generate, got %d", lpForbidStu.Code)
	}
	lpForbidT2 := env.doJSON(http.MethodPost, "/api/teacher/lesson-plans/generate", map[string]any{
		"classId": classID,
		"subject": "math",
		"topic":   "勾股定理",
	}, teacher2Token)
	if lpForbidT2.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for teacher2 on teacher1 class, got %d %s", lpForbidT2.Code, lpForbidT2.Body.String())
	}
	lpRec := env.doJSON(http.MethodPost, "/api/teacher/lesson-plans/generate", map[string]any{
		"classId":         classID,
		"subject":         "math",
		"gradeLevel":      8,
		"topic":           "勾股定理",
		"durationMinutes": 45,
		"provider":        "mock",
		"locale":          "zh-CN",
	}, teacher1Token)
	if lpRec.Code != http.StatusOK {
		t.Fatalf("lesson-plans/generate failed: %d %s", lpRec.Code, lpRec.Body.String())
	}
	lpDraft := decodeJSONMap(t, lpRec)["draft"].(map[string]any)
	if lpDraft["topic"] != "勾股定理" {
		t.Fatalf("unexpected lesson plan draft: %+v", lpDraft)
	}

	// 2. POST /api/teacher/assignments/generate
	asgnGenRec := env.doJSON(http.MethodPost, "/api/teacher/assignments/generate", map[string]any{
		"subject":       "math",
		"gradeLevel":    8,
		"topic":         "勾股定理",
		"questionCount": 3,
		"provider":      "mock",
		"locale":        "zh-CN",
	}, teacher1Token)
	if asgnGenRec.Code != http.StatusOK {
		t.Fatalf("assignments/generate failed: %d %s", asgnGenRec.Code, asgnGenRec.Body.String())
	}
	asgnGenBody := decodeJSONMap(t, asgnGenRec)
	if asgnGenBody["titleZh"] == "" || len(asgnGenBody["questions"].([]any)) != 3 {
		t.Fatalf("unexpected generated assignment: %+v", asgnGenBody)
	}

	// 3. POST /api/submissions/:submissionId/ai-grade (using seeded class cls_mid_8a with demo teacher & student)
	demoTeacherRec := env.doJSON(http.MethodPost, "/api/auth/demo", map[string]any{"role": "teacher"}, "")
	if demoTeacherRec.Code != http.StatusOK {
		t.Fatalf("demo teacher login failed: %d %s", demoTeacherRec.Code, demoTeacherRec.Body.String())
	}
	demoTeacherTok, _ := decodeJSONMap(t, demoTeacherRec)["token"].(string)
	demoStudentRec := env.doJSON(http.MethodPost, "/api/auth/demo", map[string]any{"role": "student"}, "")
	if demoStudentRec.Code != http.StatusOK {
		t.Fatalf("demo student login failed: %d %s", demoStudentRec.Code, demoStudentRec.Body.String())
	}
	demoStudentTok, _ := decodeJSONMap(t, demoStudentRec)["token"].(string)

	createAsgn := env.doJSON(http.MethodPost, "/api/classes/cls_mid_8a/assignments", map[string]any{
		"titleZh":       "勾股定理作业",
		"titleEn":       "Pythagorean Assignment",
		"descriptionZh": "求直角边为 3 和 4 的斜边长",
		"dueDate":       "2026-12-31T23:59:59Z",
		"maxScore":      100,
	}, demoTeacherTok)
	if createAsgn.Code != http.StatusCreated {
		t.Fatalf("create assignment failed: %d %s", createAsgn.Code, createAsgn.Body.String())
	}
	assignmentID := decodeJSONMap(t, createAsgn)["assignment"].(map[string]any)["id"].(string)

	submitRec := env.doJSON(http.MethodPost, "/api/assignments/"+assignmentID+"/submit", map[string]any{
		"content": "由勾股定理得 c = sqrt(3^2 + 4^2) = 5。",
	}, demoStudentTok)
	if submitRec.Code != http.StatusCreated && submitRec.Code != http.StatusOK {
		t.Fatalf("submit assignment failed: %d %s", submitRec.Code, submitRec.Body.String())
	}
	submissionID := decodeJSONMap(t, submitRec)["submission"].(map[string]any)["id"].(string)

	// Teacher2 cannot AI-grade demo teacher's class submission
	gradeForbid := env.doJSON(http.MethodPost, "/api/submissions/"+submissionID+"/ai-grade", map[string]any{"provider": "mock"}, teacher2Token)
	if gradeForbid.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for teacher2 ai-grade, got %d", gradeForbid.Code)
	}
	gradeRec := env.doJSON(http.MethodPost, "/api/submissions/"+submissionID+"/ai-grade", map[string]any{"provider": "mock", "locale": "zh-CN"}, demoTeacherTok)
	if gradeRec.Code != http.StatusOK {
		t.Fatalf("POST /api/submissions/:id/ai-grade failed: %d %s", gradeRec.Code, gradeRec.Body.String())
	}
	var dbScore *int
	if err := env.pool.QueryRow(context.Background(), `SELECT ai_suggested_score FROM submissions WHERE id = $1`, submissionID).Scan(&dbScore); err != nil || dbScore == nil {
		t.Fatalf("expected ai_suggested_score persisted in DB, got score=%v err=%v", dbScore, err)
	}

	// 4. POST /api/documents/:id/ocr-page
	var schoolID string
	_ = env.pool.QueryRow(context.Background(), `SELECT id FROM schools LIMIT 1`).Scan(&schoolID)
	docID := "doc_ocr_test_1"
	_, err := env.pool.Exec(context.Background(), `
		INSERT INTO textbook_documents (id, school_id, uploader_user_id, filename, mime_type, file_size, r2_key, parse_status, page_count, created_at, updated_at)
		VALUES ($1, $2, (SELECT id FROM users WHERE email = 'p3a-t1@school.edu'), 'pythagoras.pdf', 'application/pdf', 1024, 'uploads/pythagoras.pdf', 'needs_ocr', 1, NOW(), NOW())
	`, docID, schoolID)
	if err != nil {
		t.Fatalf("insert test textbook_document failed: %v", err)
	}

	ocrForbid := env.doJSON(http.MethodPost, "/api/documents/"+docID+"/ocr-page", map[string]any{
		"pageNumber":    1,
		"extractedText": "学生无权提交 OCR",
	}, studentToken)
	if ocrForbid.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for student calling ocr-page, got %d", ocrForbid.Code)
	}
	ocrRec := env.doJSON(http.MethodPost, "/api/documents/"+docID+"/ocr-page", map[string]any{
		"pageNumber":    1,
		"extractedText": "勾股定理：直角三角形两直角边的平方和等于斜边的平方。",
	}, teacher1Token)
	if ocrRec.Code != http.StatusOK {
		t.Fatalf("POST /api/documents/:id/ocr-page failed: %d %s", ocrRec.Code, ocrRec.Body.String())
	}
	var chunkCount int
	if err := env.pool.QueryRow(context.Background(), `SELECT COUNT(*) FROM textbook_document_chunks WHERE document_id = $1`, docID).Scan(&chunkCount); err != nil || chunkCount != 1 {
		t.Fatalf("expected 1 chunk in textbook_document_chunks, got %d err=%v", chunkCount, err)
	}
}

func TestPhase3A_StudentAIEndpoints_MistakePracticeAndSocraticTutor(t *testing.T) {
	env := setupPhase2AEnv(t)

	// Vision & chat upstream server for photo recognition & Socratic tutor streaming
	visionSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		if stream, _ := body["stream"].(bool); stream {
			w.Header().Set("Content-Type", "text/event-stream")
			flusher, _ := w.(http.Flusher)
			fmt.Fprint(w, "data: {\"model\":\"gpt-4o-mini\",\"choices\":[{\"delta\":{\"content\":\"先想想直角边是哪两条？\"}}]}\n\n")
			if flusher != nil {
				flusher.Flush()
			}
			fmt.Fprint(w, "data: [DONE]\n\n")
			if flusher != nil {
				flusher.Flush()
			}
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"model": "gpt-4o-mini",
			"choices": []map[string]any{
				{
					"message": map[string]any{
						"role":    "assistant",
						"content": `{"subject":"math","knowledgePoint":"一元二次方程","questionText":"解方程 x^2 - 5x + 6 = 0","studentAnswer":"x=1, x=6","correctAnswer":"x=2, x=3","errorReason":"因式分解符号出错"}`,
					},
					"finish_reason": "stop",
				},
			},
		})
	}))
	defer visionSrv.Close()
	t.Cleanup(ai.EnableLoopbackForTest())

	_, stu1Token, _ := env.registerUser("p3a-stuA@school.edu", "Pass1234!", "林同学", "student")
	_, stu2Token, _ := env.registerUser("p3a-stuB@school.edu", "Pass1234!", "周同学", "student")

	// 1. POST /api/student/mistakes/recognize-photo (unconfigured fallback + configured vision)
	const validTinyPNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
	ocrFallbackRec := env.doJSON(http.MethodPost, "/api/student/mistakes/recognize-photo", map[string]any{
		"imageDataUrl": validTinyPNG,
		"subject":      "math",
	}, stu1Token)
	if ocrFallbackRec.Code != http.StatusOK || decodeJSONMap(t, ocrFallbackRec)["recognized"] != false {
		t.Fatalf("expected unconfigured recognize-photo fallback, got %d %s", ocrFallbackRec.Code, ocrFallbackRec.Body.String())
	}

	ocrLiveRec := env.doJSON(http.MethodPost, "/api/student/mistakes/recognize-photo", map[string]any{
		"imageDataUrl": validTinyPNG,
		"subject":      "math",
		"provider":     "openai",
		"apiKey":       "sk-vision-key",
		"baseUrl":      visionSrv.URL,
	}, stu1Token)
	if ocrLiveRec.Code != http.StatusOK {
		t.Fatalf("recognize-photo live failed: %d %s", ocrLiveRec.Code, ocrLiveRec.Body.String())
	}
	ocrLiveBody := decodeJSONMap(t, ocrLiveRec)
	if ocrLiveBody["recognized"] != true || ocrLiveBody["draft"].(map[string]any)["knowledgePoint"] != "一元二次方程" {
		t.Fatalf("unexpected live OCR result: %+v", ocrLiveBody)
	}

	// 2. Create mistake -> generate practice -> submit practice (verifying updatedMistake)
	mkRec := env.doJSON(http.MethodPost, "/api/student/mistakes", map[string]any{
		"subject":        "math",
		"knowledgePoint": "一元二次方程",
		"questionText":   "解方程 x^2 - 5x + 6 = 0",
		"studentAnswer":  "x=1, x=6",
		"correctAnswer":  "x=2, x=3",
		"errorReason":    "因式分解符号出错",
	}, stu1Token)
	if mkRec.Code != http.StatusCreated {
		t.Fatalf("create mistake failed: %d %s", mkRec.Code, mkRec.Body.String())
	}
	mistakeID := decodeJSONMap(t, mkRec)["mistake"].(map[string]any)["id"].(string)

	pracRec := env.doJSON(http.MethodPost, "/api/student/mistakes/"+mistakeID+"/practice", map[string]any{
		"questionCount": 3,
		"provider":      "mock",
		"locale":        "zh-CN",
	}, stu1Token)
	if pracRec.Code != http.StatusCreated {
		t.Fatalf("POST /api/student/mistakes/:id/practice failed: %d %s", pracRec.Code, pracRec.Body.String())
	}
	pracSession := decodeJSONMap(t, pracRec)["session"].(map[string]any)
	sessionID := pracSession["id"].(string)
	questions := pracSession["questions"].([]any)
	answers := make([]map[string]any, 0, len(questions))
	for _, q := range questions {
		qm := q.(map[string]any)
		answers = append(answers, map[string]any{
			"questionId": qm["id"],
			"answer":     qm["correctAnswer"],
		})
	}
	submitPrac := env.doJSON(http.MethodPost, "/api/student/practice/"+sessionID+"/submit", map[string]any{
		"answers": answers,
	}, stu1Token)
	if submitPrac.Code != http.StatusOK {
		t.Fatalf("POST /api/student/practice/:sessionId/submit failed: %d %s", submitPrac.Code, submitPrac.Body.String())
	}
	submitPracBody := decodeJSONMap(t, submitPrac)
	if submitPracBody["updatedMistake"] == nil {
		t.Fatalf("expected updatedMistake in practice submit response, got %+v", submitPracBody)
	}

	// 3. POST /api/student/textbooks/:textbookId/chapters/:chapterId/practice
	var tbID, chID string
	err := env.pool.QueryRow(context.Background(), `SELECT textbook_id, id FROM textbook_chapters LIMIT 1`).Scan(&tbID, &chID)
	if err != nil {
		t.Fatalf("expected seeded textbook_chapters from migrations: %v", err)
	}
	chPracRec := env.doJSON(http.MethodPost, fmt.Sprintf("/api/student/textbooks/%s/chapters/%s/practice", tbID, chID), map[string]any{
		"questionCount": 2,
		"provider":      "mock",
		"locale":        "zh-CN",
	}, stu1Token)
	if chPracRec.Code != http.StatusCreated {
		t.Fatalf("chapter practice failed: %d %s", chPracRec.Code, chPracRec.Body.String())
	}

	// 4. Socratic Tutor Session CRUD + JSON & SSE Streaming + Ownership RBAC
	createTutor := env.doJSON(http.MethodPost, "/api/student/tutor/sessions", map[string]any{
		"subject": "math",
		"title":   "勾股定理苏格拉底辅导",
		"locale":  "zh-CN",
	}, stu1Token)
	if createTutor.Code != http.StatusCreated {
		t.Fatalf("create tutor session failed: %d %s", createTutor.Code, createTutor.Body.String())
	}
	tutorSessionID := decodeJSONMap(t, createTutor)["session"].(map[string]any)["id"].(string)

	// Another student cannot access stu1's tutor session
	otherGet := env.doJSON(http.MethodGet, "/api/student/tutor/sessions/"+tutorSessionID, nil, stu2Token)
	if otherGet.Code != http.StatusNotFound && otherGet.Code != http.StatusForbidden {
		t.Fatalf("expected 403/404 for stu2 accessing stu1 tutor session, got %d", otherGet.Code)
	}

	// List sessions
	listTutor := env.doJSON(http.MethodGet, "/api/student/tutor/sessions", nil, stu1Token)
	if listTutor.Code != http.StatusOK || len(decodeJSONMap(t, listTutor)["sessions"].([]any)) < 1 {
		t.Fatalf("list tutor sessions failed: %d %s", listTutor.Code, listTutor.Body.String())
	}

	// Send JSON message
	msgJSON := env.doJSON(http.MethodPost, "/api/student/tutor/sessions/"+tutorSessionID+"/messages", map[string]any{
		"content":  "斜边怎么算？",
		"provider": "mock",
		"locale":   "zh-CN",
	}, stu1Token)
	if msgJSON.Code != http.StatusCreated {
		t.Fatalf("tutor JSON message failed: %d %s", msgJSON.Code, msgJSON.Body.String())
	}
	if decodeJSONMap(t, msgJSON)["assistantMessage"] == nil {
		t.Fatalf("expected assistantMessage in tutor JSON response")
	}

	// Send SSE streaming message
	msgSSE := env.doJSON(http.MethodPost, "/api/student/tutor/sessions/"+tutorSessionID+"/messages", map[string]any{
		"content":  "给我一个提示",
		"stream":   true,
		"provider": "openai",
		"apiKey":   "sk-vision-key",
		"baseUrl":  visionSrv.URL,
		"locale":   "zh-CN",
	}, stu1Token)
	if msgSSE.Code != http.StatusOK || !strings.Contains(msgSSE.Header().Get("Content-Type"), "text/event-stream") {
		t.Fatalf("tutor SSE message failed: %d ct=%q body=%s", msgSSE.Code, msgSSE.Header().Get("Content-Type"), msgSSE.Body.String())
	}
	if !strings.Contains(msgSSE.Body.String(), "event: delta") || !strings.Contains(msgSSE.Body.String(), "event: done") {
		t.Fatalf("unexpected tutor SSE payload: %q", msgSSE.Body.String())
	}

	// Get session detail -> verify messages persisted
	detailTutor := env.doJSON(http.MethodGet, "/api/student/tutor/sessions/"+tutorSessionID, nil, stu1Token)
	if detailTutor.Code != http.StatusOK {
		t.Fatalf("get tutor detail failed: %d %s", detailTutor.Code, detailTutor.Body.String())
	}
	msgs := decodeJSONMap(t, detailTutor)["messages"].([]any)
	if len(msgs) < 4 { // 2 user + 2 assistant
		t.Fatalf("expected at least 4 persisted tutor messages, got %d", len(msgs))
	}

	// Delete session
	delTutor := env.doJSON(http.MethodDelete, "/api/student/tutor/sessions/"+tutorSessionID, nil, stu1Token)
	if delTutor.Code != http.StatusOK {
		t.Fatalf("delete tutor session failed: %d %s", delTutor.Code, delTutor.Body.String())
	}
}

func TestPhase3A_ParentReportAndMessageTranslation(t *testing.T) {
	env := setupPhase2AEnv(t)

	var translateCalls atomic.Int32
	transSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		translateCalls.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"model": "gpt-4o-mini",
			"choices": []map[string]any{
				{
					"message":       map[string]any{"role": "assistant", "content": "Hello parent, please sign the math quiz tonight."},
					"finish_reason": "stop",
				},
			},
		})
	}))
	defer transSrv.Close()
	t.Cleanup(ai.EnableLoopbackForTest())

	teacherID, teacherToken, _ := env.registerUser("p3a-tr-t@school.edu", "Pass1234!", "刘老师", "teacher")
	studentID, studentToken, _ := env.registerUser("p3a-tr-s@school.edu", "Pass1234!", "孙同学", "student")
	parentID, parentToken, _ := env.registerUser("p3a-tr-p@school.edu", "Pass1234!", "孙妈妈", "parent")
	_, otherParentToken, _ := env.registerUser("p3a-tr-p2@school.edu", "Pass1234!", "无关家长", "parent")

	// Bind parent <-> student
	genBind := env.doJSON(http.MethodPost, "/api/parent-links/codes", map[string]any{
		"relationship":   "guardian",
		"expiresInHours": 24,
	}, studentToken)
	if genBind.Code != http.StatusCreated {
		t.Fatalf("generate parent link code failed: %d %s", genBind.Code, genBind.Body.String())
	}
	bindCode := decodeJSONMap(t, genBind)["linkCode"].(map[string]any)["code"].(string)
	bindRec := env.doJSON(http.MethodPost, "/api/parent-links/redeem", map[string]any{
		"code":         bindCode,
		"relationship": "mother",
	}, parentToken)
	if bindRec.Code != http.StatusOK {
		t.Fatalf("parent redeem link code failed: %d %s", bindRec.Code, bindRec.Body.String())
	}

	// 1. POST /api/parent/children/:studentId/reports/generate
	forbidRep := env.doJSON(http.MethodPost, "/api/parent/children/"+studentID+"/reports/generate", map[string]any{
		"weekStart": "2026-04-01",
		"weekEnd":   "2026-04-07",
	}, otherParentToken)
	if forbidRep.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for unbound parent generating report, got %d", forbidRep.Code)
	}
	badDateRep := env.doJSON(http.MethodPost, "/api/parent/children/"+studentID+"/reports/generate", map[string]any{
		"weekStart": "2026-04-10",
		"weekEnd":   "2026-04-01",
	}, parentToken)
	if badDateRep.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for weekStart > weekEnd, got %d", badDateRep.Code)
	}
	repRec := env.doJSON(http.MethodPost, "/api/parent/children/"+studentID+"/reports/generate", map[string]any{
		"weekStart": "2026-04-01",
		"weekEnd":   "2026-04-07",
		"provider":  "mock",
		"locale":    "zh-CN",
	}, parentToken)
	if repRec.Code != http.StatusCreated {
		t.Fatalf("generate weekly report failed: %d %s", repRec.Code, repRec.Body.String())
	}
	var reportCount int
	if err := env.pool.QueryRow(context.Background(), `SELECT COUNT(*) FROM parent_weekly_reports WHERE student_user_id = $1 AND parent_user_id = $2`, studentID, parentID).Scan(&reportCount); err != nil || reportCount != 1 {
		t.Fatalf("expected 1 persisted parent_weekly_reports row, got %d err=%v", reportCount, err)
	}

	// 2. POST /api/messages/:messageId/translate (with cache hit + RBAC check)
	clsRec := env.doJSON(http.MethodPost, "/api/classes", map[string]any{
		"stage":        "middle",
		"gradeLevel":   8,
		"className":    "八年级二班",
		"classNameEn":  "Grade 8 Class 2",
		"subject":      "math",
		"academicYear": "2026-2027",
	}, teacherToken)
	inviteCode := decodeJSONMap(t, clsRec)["class"].(map[string]any)["inviteCode"].(string)
	_ = env.doJSON(http.MethodPost, "/api/classes/join", map[string]any{"code": inviteCode}, studentToken)

	msgRec := env.doJSON(http.MethodPost, fmt.Sprintf("/api/parent/children/%s/threads/%s/messages", studentID, teacherID), map[string]any{
		"body": "老师您好，请问今晚数学测验卷需要家长签字吗？",
	}, parentToken)
	if msgRec.Code != http.StatusCreated {
		t.Fatalf("send message failed: %d %s", msgRec.Code, msgRec.Body.String())
	}
	messageID := decodeJSONMap(t, msgRec)["message"].(map[string]any)["id"].(string)

	// Unrelated parent gets 403
	forbidTrans := env.doJSON(http.MethodPost, "/api/messages/"+messageID+"/translate", map[string]any{
		"targetLocale": "en",
	}, otherParentToken)
	if forbidTrans.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for unrelated user translating message, got %d", forbidTrans.Code)
	}

	// First translation -> hits upstream (cached=false)
	tr1 := env.doJSON(http.MethodPost, "/api/messages/"+messageID+"/translate", map[string]any{
		"targetLocale": "en",
		"provider":     "openai",
		"apiKey":       "sk-trans-key",
		"baseUrl":      transSrv.URL,
	}, parentToken)
	if tr1.Code != http.StatusOK {
		t.Fatalf("translate message #1 failed: %d %s", tr1.Code, tr1.Body.String())
	}
	tr1Body := decodeJSONMap(t, tr1)
	if tr1Body["cached"] != false || !strings.Contains(tr1Body["translatedText"].(string), "math quiz") {
		t.Fatalf("unexpected translate #1 response: %+v", tr1Body)
	}

	// Second translation -> hits PostgreSQL cache (cached=true, upstream call count stays 1)
	tr2 := env.doJSON(http.MethodPost, "/api/messages/"+messageID+"/translate", map[string]any{
		"targetLocale": "en",
		"provider":     "openai",
		"apiKey":       "sk-trans-key",
		"baseUrl":      transSrv.URL,
	}, parentToken)
	if tr2.Code != http.StatusOK {
		t.Fatalf("translate message #2 failed: %d %s", tr2.Code, tr2.Body.String())
	}
	if decodeJSONMap(t, tr2)["cached"] != true || translateCalls.Load() != 1 {
		t.Fatalf("expected cached=true and upstream calls=1, got cached=%v calls=%d", decodeJSONMap(t, tr2)["cached"], translateCalls.Load())
	}
}
