package service

import (
	"bytes"
	"context"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/storage"
)

func TestStorageServiceAudioUploadMagicValidationAndInlineDisposition(t *testing.T) {
	store, err := storage.NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatalf("NewLocalStorage: %v", err)
	}
	svc := &StorageService{store: store}
	teacher := &auth.AuthUser{ID: "tch_1", Role: "teacher", SchoolID: "sch_a"}

	validCases := []struct {
		name         string
		category     string
		filename     string
		declaredCT   string
		payload      []byte
		expectedMIME string
	}{
		{
			name:         "webm_homework",
			category:     "homework",
			filename:     "feedback.webm",
			declaredCT:   "audio/webm",
			payload:      []byte{0x1A, 0x45, 0xDF, 0xA3, 0x9F, 0x42, 0x86, 0x81, 0x01, 0x00, 0x00, 0x00},
			expectedMIME: "audio/webm",
		},
		{
			name:         "ogg_messages",
			category:     "messages",
			filename:     "voice.ogg",
			declaredCT:   "audio/ogg",
			payload:      []byte("OggS\x00\x02\x00\x00\x00\x00\x00\x00\x00\x00"),
			expectedMIME: "audio/ogg",
		},
		{
			name:         "m4a_homework",
			category:     "homework",
			filename:     "safari_voice.m4a",
			declaredCT:   "audio/mp4",
			payload:      []byte{0x00, 0x00, 0x00, 0x18, 'f', 't', 'y', 'p', 'M', '4', 'A', ' ', 0x00, 0x00, 0x00, 0x00},
			expectedMIME: "audio/mp4",
		},
		{
			name:         "mp3_id3_messages",
			category:     "messages",
			filename:     "note.mp3",
			declaredCT:   "audio/mpeg",
			payload:      []byte("ID3\x03\x00\x00\x00\x00\x00\x21TIT2"),
			expectedMIME: "audio/mpeg",
		},
		{
			name:         "mp3_frame_sync_homework",
			category:     "homework",
			filename:     "raw_sync.mp3",
			declaredCT:   "audio/mpeg",
			payload:      []byte{0xFF, 0xFB, 0x90, 0x64, 0x00, 0x00, 0x00, 0x00},
			expectedMIME: "audio/mpeg",
		},
		{
			name:         "wav_messages",
			category:     "messages",
			filename:     "clip.wav",
			declaredCT:   "audio/wav",
			payload:      []byte("RIFF\x24\x00\x00\x00WAVEfmt \x10\x00\x00\x00"),
			expectedMIME: "audio/wav",
		},
	}

	for _, tc := range validCases {
		t.Run(tc.name, func(t *testing.T) {
			obj, err := svc.UploadMultipartStream(
				context.Background(),
				teacher,
				tc.category,
				teacher.ID,
				tc.filename,
				tc.declaredCT,
				bytes.NewReader(tc.payload),
			)
			if err != nil {
				t.Fatalf("expected valid audio upload to succeed, got %v", err)
			}
			if obj.ContentType != tc.expectedMIME {
				t.Fatalf("expected contentType=%q, got %q", tc.expectedMIME, obj.ContentType)
			}

			dl, err := svc.Download(context.Background(), teacher, obj.Key, "inline")
			if err != nil {
				t.Fatalf("expected inline download to succeed, got %v", err)
			}
			defer func() { _ = dl.Body.Close() }()
			if dl.Disposition != "inline" {
				t.Fatalf("expected inline disposition for %s, got %q", tc.expectedMIME, dl.Disposition)
			}
		})
	}

	invalidCases := []struct {
		name       string
		category   string
		filename   string
		declaredCT string
		payload    []byte
	}{
		{
			name:       "html_spoofed_as_mp3",
			category:   "homework",
			filename:   "evil.mp3",
			declaredCT: "audio/mpeg",
			payload:    []byte("<html><script>alert(1)</script></html>"),
		},
		{
			name:       "png_spoofed_as_m4a",
			category:   "messages",
			filename:   "fake.m4a",
			declaredCT: "audio/mp4",
			payload:    []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1A, '\n', 0x00, 0x00, 0x00, 0x0D},
		},
		{
			name:       "plain_text_spoofed_as_webm",
			category:   "homework",
			filename:   "notes.webm",
			declaredCT: "audio/webm",
			payload:    []byte("just plain text pretending to be webm"),
		},
		{
			name:       "video_mp4_rejected",
			category:   "messages",
			filename:   "clip.mp4",
			declaredCT: "video/mp4",
			payload:    []byte{0x00, 0x00, 0x00, 0x18, 'f', 't', 'y', 'p', 'i', 's', 'o', 'm', 0x00, 0x00, 0x00, 0x00},
		},
		{
			name:       "mp4_extension_even_with_audio_mime_rejected",
			category:   "homework",
			filename:   "clip.mp4",
			declaredCT: "audio/mp4",
			payload:    []byte{0x00, 0x00, 0x00, 0x18, 'f', 't', 'y', 'p', 'M', '4', 'A', ' ', 0x00, 0x00, 0x00, 0x00},
		},
		{
			name:       "video_webm_rejected",
			category:   "messages",
			filename:   "video.webm",
			declaredCT: "video/webm",
			payload:    []byte{0x1A, 0x45, 0xDF, 0xA3, 0x9F, 0x42, 0x86, 0x81, 0x01, 0x00, 0x00, 0x00},
		},
		{
			name:       "audio_disallowed_in_avatars",
			category:   "avatars",
			filename:   "voice.mp3",
			declaredCT: "audio/mpeg",
			payload:    []byte("ID3\x03\x00\x00\x00\x00\x00\x21TIT2"),
		},
		{
			name:       "audio_disallowed_in_announcements",
			category:   "announcements",
			filename:   "voice.wav",
			declaredCT: "audio/wav",
			payload:    []byte("RIFF\x24\x00\x00\x00WAVEfmt \x10\x00\x00\x00"),
		},
	}

	for _, tc := range invalidCases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := svc.UploadMultipartStream(
				context.Background(),
				teacher,
				tc.category,
				teacher.ID,
				tc.filename,
				tc.declaredCT,
				bytes.NewReader(tc.payload),
			)
			assertAPIStatus(t, err, 400, "UNSUPPORTED_MEDIA_TYPE")
		})
	}
}

func TestStorageServiceVoiceFeedbackRBACAndGradeReleaseIsolation(t *testing.T) {
	store, err := storage.NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatalf("NewLocalStorage: %v", err)
	}

	payload := []byte{0x1A, 0x45, 0xDF, 0xA3, 0x9F, 0x42, 0x86, 0x81}
	putAudio := func(key string) {
		t.Helper()
		_, err := store.Put(context.Background(), key, payload, "audio/webm", "voice.webm")
		if err != nil {
			t.Fatalf("store.Put(%s): %v", key, err)
		}
	}

	releasedKey := "schools/sch_a/homework/tch_1/released_voice.webm"
	draftKey := "schools/sch_a/homework/tch_1/draft_voice.webm"
	recalledMsgKey := "schools/sch_a/messages/tch_1/recalled_voice.webm"
	putAudio(releasedKey)
	putAudio(draftKey)
	putAudio(recalledMsgKey)

	recalledAt := time.Now().UTC()
	authRepo := &fakeStorageAuthRepo{
		submissions: map[string]*repository.HomeworkSubmissionAuthRecord{
			releasedKey: {
				SchoolID:             "sch_a",
				ClassID:              "cls_1",
				AssignmentID:         "asg_1",
				StudentUserID:        "stu_1",
				TeacherUserID:        "tch_1",
				GradeReleaseStatus:   GradeReleaseStatusReleased,
				MatchedVoiceFeedback: true,
			},
			draftKey: {
				SchoolID:             "sch_a",
				ClassID:              "cls_1",
				AssignmentID:         "asg_2",
				StudentUserID:        "stu_1",
				TeacherUserID:        "tch_1",
				GradeReleaseStatus:   GradeReleaseStatusDraft,
				MatchedVoiceFeedback: true,
			},
		},
		messages: map[string]*repository.MessageAttachmentRecord{
			recalledMsgKey: {
				SchoolID:        "sch_a",
				SenderUserID:    "tch_1",
				RecipientUserID: "par_1",
				RecalledAt:      &recalledAt,
			},
		},
		parentLinks: map[string]bool{
			"par_1:stu_1": true,
		},
	}

	classRepo := &fakeClassAuthChecker{
		teacherClasses: map[string]bool{
			"tch_1:cls_1": true,
		},
	}

	svc := &StorageService{
		store:           store,
		storageAuthRepo: authRepo,
		classRepo:       classRepo,
	}

	mustDownloadVoiceInline := func(user *auth.AuthUser, key string) {
		t.Helper()
		res, err := svc.Download(context.Background(), user, key, "inline")
		if err != nil {
			t.Fatalf("expected inline Download(%q) for %s/%s to succeed, got %v", key, user.Role, user.ID, err)
		}
		_ = res.Body.Close()
		if res.Disposition != "inline" {
			t.Fatalf("expected inline disposition, got %q", res.Disposition)
		}
	}

	teacher := &auth.AuthUser{ID: "tch_1", Role: "teacher", SchoolID: "sch_a"}
	student := &auth.AuthUser{ID: "stu_1", Role: "student", SchoolID: "sch_a"}
	otherStudent := &auth.AuthUser{ID: "stu_other", Role: "student", SchoolID: "sch_a"}
	parent := &auth.AuthUser{ID: "par_1", Role: "parent", SchoolID: "sch_a"}
	otherParent := &auth.AuthUser{ID: "par_other", Role: "parent", SchoolID: "sch_a"}

	// Released voice feedback: teacher, submitting student, and linked parent can download; unrelated users get 403.
	mustDownloadVoiceInline(teacher, releasedKey)
	mustDownloadVoiceInline(student, releasedKey)
	mustDownloadVoiceInline(parent, releasedKey)

	_, err = svc.Download(context.Background(), otherStudent, releasedKey, "inline")
	assertAPIStatus(t, err, 403, "FORBIDDEN")
	_, err = svc.Download(context.Background(), otherParent, releasedKey, "inline")
	assertAPIStatus(t, err, 403, "FORBIDDEN")

	// Draft voice feedback: teacher can still play; student and linked parent MUST receive 403.
	mustDownloadVoiceInline(teacher, draftKey)
	_, err = svc.Download(context.Background(), student, draftKey, "inline")
	assertAPIStatus(t, err, 403, "FORBIDDEN")
	_, err = svc.Download(context.Background(), parent, draftKey, "inline")
	assertAPIStatus(t, err, 403, "FORBIDDEN")

	// Recalled voice message: both sender and recipient receive 410 Gone.
	_, err = svc.Download(context.Background(), teacher, recalledMsgKey, "inline")
	assertAPIStatus(t, err, 410, "MESSAGE_RECALLED")
	_, err = svc.Download(context.Background(), parent, recalledMsgKey, "inline")
	assertAPIStatus(t, err, 410, "MESSAGE_RECALLED")
}

func TestBuildStudentAssignmentItemVoiceFeedbackDraftIsolation(t *testing.T) {
	svc := &AssignmentService{}
	student := &auth.AuthUser{ID: "stu_1", Role: "student", SchoolID: "sch_a"}

	subID := "sub_1"
	status := "graded"
	score := 92.0
	fb := "思路清晰"
	voiceKey := "schools/sch_a/homework/tch_1/voice_1.webm"
	voiceMime := "audio/webm"
	voiceDur := 34
	draftStatus := GradeReleaseStatusDraft
	releasedStatus := GradeReleaseStatusReleased

	draftItem := svc.BuildStudentAssignmentItem(StudentAssignmentRowParams{
		Assignment: repository.AssignmentRecord{
			ID:     "asg_1",
			DueAt:  time.Now().UTC().Add(24 * time.Hour),
			Status: "published",
		},
		Student:                  student,
		SubmissionID:             &subID,
		SubmissionStatus:         &status,
		Score:                    &score,
		Feedback:                 &fb,
		VoiceFeedbackKey:         &voiceKey,
		VoiceFeedbackMime:        &voiceMime,
		VoiceFeedbackDurationSec: &voiceDur,
		GradeReleaseStatus:       &draftStatus,
	})
	if draftItem["voiceFeedbackKey"] != nil && draftItem["voiceFeedbackKey"].(*string) != nil {
		t.Fatalf("expected voiceFeedbackKey to be nil while grade_release_status=draft, got %v", draftItem["voiceFeedbackKey"])
	}
	if draftItem["voiceFeedbackMime"] != nil && draftItem["voiceFeedbackMime"].(*string) != nil {
		t.Fatalf("expected voiceFeedbackMime to be nil while grade_release_status=draft")
	}
	if draftItem["voiceFeedbackDurationSec"] != nil && draftItem["voiceFeedbackDurationSec"].(*int) != nil {
		t.Fatalf("expected voiceFeedbackDurationSec to be nil while grade_release_status=draft")
	}

	releasedItem := svc.BuildStudentAssignmentItem(StudentAssignmentRowParams{
		Assignment: repository.AssignmentRecord{
			ID:     "asg_1",
			DueAt:  time.Now().UTC().Add(24 * time.Hour),
			Status: "published",
		},
		Student:                  student,
		SubmissionID:             &subID,
		SubmissionStatus:         &status,
		Score:                    &score,
		Feedback:                 &fb,
		VoiceFeedbackKey:         &voiceKey,
		VoiceFeedbackMime:        &voiceMime,
		VoiceFeedbackDurationSec: &voiceDur,
		GradeReleaseStatus:       &releasedStatus,
	})
	gotKey, ok := releasedItem["voiceFeedbackKey"].(*string)
	if !ok || gotKey == nil || *gotKey != voiceKey {
		t.Fatalf("expected released voiceFeedbackKey=%q, got %v", voiceKey, releasedItem["voiceFeedbackKey"])
	}
	gotDur, ok := releasedItem["voiceFeedbackDurationSec"].(*int)
	if !ok || gotDur == nil || *gotDur != voiceDur {
		t.Fatalf("expected released voiceFeedbackDurationSec=%d, got %v", voiceDur, releasedItem["voiceFeedbackDurationSec"])
	}
}
