package service

import (
	"context"
	"net/http"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

func TestUpdateAnnotationValidation(t *testing.T) {
	svc := &TextbookService{}
	student := &auth.AuthUser{
		ID:       "stu_1",
		SchoolID: "sch_1",
		Role:     "student",
	}

	t.Run("rejects nil user", func(t *testing.T) {
		note := "updated"
		_, err := svc.UpdateAnnotation(context.Background(), nil, "doc_1", "ann_1", UpdateAnnotationInput{
			NoteContent: &note,
		})
		assertAPIErrorStatus(t, err, http.StatusUnauthorized, "nil user")
	})

	t.Run("rejects empty docID or annotationID", func(t *testing.T) {
		note := "updated"
		_, err := svc.UpdateAnnotation(context.Background(), student, "", "ann_1", UpdateAnnotationInput{
			NoteContent: &note,
		})
		assertAPIErrorStatus(t, err, http.StatusBadRequest, "empty docID")

		_, err = svc.UpdateAnnotation(context.Background(), student, "doc_1", "   ", UpdateAnnotationInput{
			NoteContent: &note,
		})
		assertAPIErrorStatus(t, err, http.StatusBadRequest, "empty annotationID")
	})

	t.Run("rejects empty update payload", func(t *testing.T) {
		_, err := svc.UpdateAnnotation(context.Background(), student, "doc_1", "ann_1", UpdateAnnotationInput{})
		assertAPIErrorStatus(t, err, http.StatusBadRequest, "empty update payload")
	})

	t.Run("rejects invalid annotation color", func(t *testing.T) {
		badColor := "purple"
		_, err := svc.UpdateAnnotation(context.Background(), student, "doc_1", "ann_1", UpdateAnnotationInput{
			Color: &badColor,
		})
		assertAPIErrorStatus(t, err, http.StatusBadRequest, "invalid annotation color")
	})
}
