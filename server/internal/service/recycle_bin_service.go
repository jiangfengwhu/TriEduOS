package service

import (
	"context"
	"log/slog"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/storage"
)

type RecycleBinService struct {
	repo          *repository.RecycleBinRepository
	classRepo     *repository.ClassRepository
	auditSvc      *AuditService
	retentionDays int
	purgeFn       func(ctx context.Context) (repository.PurgeExpiredResult, error)

	mu       sync.Mutex
	cancelFn context.CancelFunc
	doneCh   chan struct{}
}

func NewRecycleBinService(
	repo *repository.RecycleBinRepository,
	classRepo *repository.ClassRepository,
) *RecycleBinService {
	return &RecycleBinService{
		repo:          repo,
		classRepo:     classRepo,
		retentionDays: repository.DefaultRecycleBinRetentionDays,
	}
}

func (s *RecycleBinService) SetAuditService(auditSvc *AuditService) {
	s.auditSvc = auditSvc
}

func (s *RecycleBinService) RetentionDays() int {
	if s.retentionDays <= 0 {
		return repository.DefaultRecycleBinRetentionDays
	}
	return s.retentionDays
}

func requireTeacherOrAdmin(user *auth.AuthUser) error {
	if user == nil || (user.Role != "teacher" && user.Role != "admin") {
		return apierror.Forbidden("FORBIDDEN", "Only teachers and administrators can access the recycle bin")
	}
	return nil
}

func (s *RecycleBinService) ListItems(ctx context.Context, user *auth.AuthUser, entityType string) (repository.RecycleBinListResult, error) {
	if err := requireTeacherOrAdmin(user); err != nil {
		return repository.RecycleBinListResult{}, err
	}
	filter := strings.TrimSpace(strings.ToLower(entityType))
	if filter != "" && filter != "all" && !repository.IsValidRecycleEntityType(filter) {
		return repository.RecycleBinListResult{}, apierror.BadRequest("VALIDATION_ERROR", "Invalid entityType filter")
	}
	return s.repo.ListItems(ctx, user, filter, s.RetentionDays())
}

func (s *RecycleBinService) ensureCanManageRecycledItem(
	ctx context.Context,
	user *auth.AuthUser,
	meta *repository.RecycleBinRecordMeta,
) error {
	if err := requireTeacherOrAdmin(user); err != nil {
		return err
	}
	if meta == nil {
		return apierror.NotFound("NOT_FOUND", "Recycled item not found")
	}
	if meta.SchoolID != user.SchoolID {
		return apierror.Forbidden("FORBIDDEN", "Not authorized to manage recycled items outside your school")
	}
	if meta.EntityType == repository.RecycleEntityTextbookDocument && storage.IsBuiltinTextbookKey(meta.R2Key) {
		return apierror.Forbidden("FORBIDDEN", "Built-in textbook documents cannot be modified in recycle bin")
	}
	if user.Role == "admin" {
		return nil
	}

	switch meta.EntityType {
	case repository.RecycleEntityAssignment:
		if meta.ClassID == nil || strings.TrimSpace(*meta.ClassID) == "" {
			if meta.OwnerUserID != user.ID {
				return apierror.Forbidden("FORBIDDEN", "You do not manage this assignment")
			}
			return nil
		}
		owns, err := s.classRepo.IsTeacherOfClass(ctx, user, *meta.ClassID)
		if err != nil || !owns {
			return apierror.Forbidden("FORBIDDEN", "You do not manage this assignment")
		}
		return nil
	case repository.RecycleEntityLessonPlan:
		if meta.OwnerUserID != user.ID {
			return apierror.Forbidden("FORBIDDEN", "Not authorized to manage this lesson plan")
		}
		return nil
	case repository.RecycleEntityAnnouncement:
		if meta.OwnerUserID == user.ID {
			return nil
		}
		if meta.ClassID != nil && strings.TrimSpace(*meta.ClassID) != "" {
			owns, err := s.classRepo.IsTeacherOfClass(ctx, user, *meta.ClassID)
			if err == nil && owns {
				return nil
			}
		}
		return apierror.Forbidden("FORBIDDEN", "Not authorized to manage this announcement")
	case repository.RecycleEntityTextbookDocument:
		if meta.OwnerUserID != user.ID {
			return apierror.Forbidden("FORBIDDEN", "Not authorized to manage this document")
		}
		return nil
	default:
		return apierror.BadRequest("VALIDATION_ERROR", "Unsupported entity type")
	}
}

func (s *RecycleBinService) RestoreItem(ctx context.Context, user *auth.AuthUser, entityType, id string) (map[string]any, error) {
	if err := requireTeacherOrAdmin(user); err != nil {
		return nil, err
	}
	entityType = strings.TrimSpace(strings.ToLower(entityType))
	id = strings.TrimSpace(id)
	if !repository.IsValidRecycleEntityType(entityType) || id == "" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "Invalid entityType or id")
	}

	meta, err := s.repo.GetDeletedRecordMeta(ctx, entityType, id)
	if err != nil {
		return nil, err
	}
	if err := s.ensureCanManageRecycledItem(ctx, user, meta); err != nil {
		return nil, err
	}

	err = repository.WithTxInternal(
		ctx,
		s.repo.Pool(),
		"Failed to start transaction for recycle bin restore",
		"Failed to commit recycle bin restore",
		func(tx pgx.Tx) error {
			affected, err := s.repo.RestoreItemTx(ctx, tx, entityType, id)
			if err != nil {
				return err
			}
			if affected == 0 {
				return apierror.NotFound("NOT_FOUND", "Recycled item not found or already restored")
			}
			if s.auditSvc != nil {
				if err := s.auditSvc.RecordTx(ctx, tx, AuditRecordInput{
					SchoolID:     user.SchoolID,
					ActorID:      user.ID,
					ActorRole:    user.Role,
					Action:       "recycle_bin.restore",
					ResourceType: entityType,
					ResourceID:   id,
					BeforeSnapshot: map[string]any{
						"id":        meta.ID,
						"titleZh":   meta.TitleZh,
						"deletedAt": repository.FormatISO(meta.DeletedAt),
					},
					AfterSnapshot: map[string]any{
						"restored": true,
					},
				}); err != nil {
					return err
				}
			}
			return nil
		},
	)
	if err != nil {
		return nil, err
	}

	return map[string]any{
		"restored":   true,
		"entityType": entityType,
		"id":         id,
	}, nil
}

func (s *RecycleBinService) PermanentDeleteItem(ctx context.Context, user *auth.AuthUser, entityType, id string) (map[string]any, error) {
	if err := requireTeacherOrAdmin(user); err != nil {
		return nil, err
	}
	entityType = strings.TrimSpace(strings.ToLower(entityType))
	id = strings.TrimSpace(id)
	if !repository.IsValidRecycleEntityType(entityType) || id == "" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "Invalid entityType or id")
	}

	meta, err := s.repo.GetDeletedRecordMeta(ctx, entityType, id)
	if err != nil {
		return nil, err
	}
	if err := s.ensureCanManageRecycledItem(ctx, user, meta); err != nil {
		return nil, err
	}

	err = repository.WithTxInternal(
		ctx,
		s.repo.Pool(),
		"Failed to start transaction for permanent deletion",
		"Failed to commit permanent deletion",
		func(tx pgx.Tx) error {
			affected, err := s.repo.PermanentDeleteItemTx(ctx, tx, entityType, id)
			if err != nil {
				return err
			}
			if affected == 0 {
				return apierror.NotFound("NOT_FOUND", "Recycled item not found")
			}
			if s.auditSvc != nil {
				if err := s.auditSvc.RecordTx(ctx, tx, AuditRecordInput{
					SchoolID:     user.SchoolID,
					ActorID:      user.ID,
					ActorRole:    user.Role,
					Action:       "recycle_bin.permanent_delete",
					ResourceType: entityType,
					ResourceID:   id,
					BeforeSnapshot: map[string]any{
						"id":        meta.ID,
						"titleZh":   meta.TitleZh,
						"deletedAt": repository.FormatISO(meta.DeletedAt),
					},
					AfterSnapshot: map[string]any{
						"permanentlyDeleted": true,
					},
				}); err != nil {
					return err
				}
			}
			return nil
		},
	)
	if err != nil {
		return nil, err
	}

	return map[string]any{
		"deleted":    true,
		"permanent":  true,
		"entityType": entityType,
		"id":         id,
	}, nil
}

// PurgeExpiredForAdmin allows school administrators to manually trigger purging of expired (>30 days) recycled items in their school.
func (s *RecycleBinService) PurgeExpiredForAdmin(ctx context.Context, user *auth.AuthUser) (repository.PurgeExpiredResult, error) {
	if user == nil || user.Role != "admin" {
		return repository.PurgeExpiredResult{}, apierror.Forbidden("FORBIDDEN", "Only school administrators can manually purge expired recycle bin items")
	}
	res, err := s.repo.PurgeExpired(ctx, s.RetentionDays(), user.SchoolID)
	if err != nil {
		return repository.PurgeExpiredResult{}, err
	}
	if s.auditSvc != nil && res.Total > 0 {
		_ = s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:     user.SchoolID,
			ActorID:      user.ID,
			ActorRole:    user.Role,
			Action:       "recycle_bin.purge_expired",
			ResourceType: "recycle_bin",
			ResourceID:   user.SchoolID,
			AfterSnapshot: map[string]any{
				"retentionDays":     s.RetentionDays(),
				"assignments":       res.Assignments,
				"lessonPlans":       res.LessonPlans,
				"announcements":     res.Announcements,
				"textbookDocuments": res.TextbookDocuments,
				"total":             res.Total,
			},
		})
	}
	return res, nil
}

// RunPurgeOnce runs a global TTL cleanup pass for all soft-deleted items older than RetentionDays.
func (s *RecycleBinService) RunPurgeOnce(ctx context.Context) (repository.PurgeExpiredResult, error) {
	return s.repo.PurgeExpired(ctx, s.RetentionDays(), "")
}

// StartCleanupLoop starts a background ticker that purges expired recycle bin items.
func (s *RecycleBinService) StartCleanupLoop(parent context.Context, interval time.Duration) {
	if parent == nil {
		parent = context.Background()
	}
	if interval <= 0 {
		interval = 6 * time.Hour
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.cancelFn != nil {
		return
	}
	ctx, cancel := context.WithCancel(parent)
	done := make(chan struct{})
	s.cancelFn = cancel
	s.doneCh = done

	observability.SafeGo(ctx, "recycle_bin_cleanup", observability.ErrorRecorderFunc(func(recCtx context.Context, rec observability.ServerErrorRecord) {
		if r := observability.DefaultErrorRecorder(); r != nil {
			r.RecordBackendError(recCtx, rec)
		}
	}), func() {
		defer close(done)
		ticker := time.NewTicker(interval)
		defer ticker.Stop()

		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				s.runCleanupTick(ctx)
			}
		}
	})
}

func (s *RecycleBinService) runCleanupTick(parent context.Context) {
	runCtx, runCancel := context.WithTimeout(parent, 30*time.Second)
	defer runCancel()
	defer func() {
		if r := recover(); r != nil {
			observability.RecordRecoveredPanic(runCtx, "recycle_bin_cleanup", observability.DefaultErrorRecorder(), r)
		}
	}()

	purge := s.RunPurgeOnce
	if s.purgeFn != nil {
		purge = s.purgeFn
	}
	res, err := purge(runCtx)
	if err != nil {
		slog.WarnContext(runCtx, "recycle_bin_ttl_purge_failed", slog.String("error", err.Error()))
	} else if res.Total > 0 {
		slog.InfoContext(runCtx, "recycle_bin_ttl_purge_completed",
			slog.Int64("total", res.Total),
			slog.Int64("assignments", res.Assignments),
			slog.Int64("lesson_plans", res.LessonPlans),
			slog.Int64("announcements", res.Announcements),
			slog.Int64("textbook_documents", res.TextbookDocuments),
		)
	}
}

// Shutdown stops the background cleanup loop and waits for it to exit within ctx.
func (s *RecycleBinService) Shutdown(ctx context.Context) error {
	s.mu.Lock()
	cancel := s.cancelFn
	done := s.doneCh
	s.cancelFn = nil
	s.doneCh = nil
	s.mu.Unlock()

	if cancel != nil {
		cancel()
	}
	if done == nil {
		return nil
	}
	select {
	case <-done:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}
