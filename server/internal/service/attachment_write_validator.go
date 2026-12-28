package service

import (
	"context"
	"slices"
	"strings"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/storage"
)

type attachmentBindingFinder interface {
	FindAttachmentBindingsByKey(ctx context.Context, key string) ([]repository.AttachmentBinding, error)
	IsClassInSchool(ctx context.Context, classID, schoolID string) (bool, error)
}

type attachmentWritePolicy struct {
	User                      *auth.AuthUser
	AllowedCategories         []storage.Category
	EntityType                repository.AttachmentEntityType
	EntityID                  string
	ExistingKeys              []string
	AllowSameOwnerReuse             bool
	AllowAdminSameEntityReuse       bool
	AllowCrossEntitySameOwner       []repository.AttachmentEntityType
	AllowAdminCrossEntitySameSchool bool
	AllowClassScopeMatch            bool
	Finder                    attachmentBindingFinder
	ClassAuth                 classAuthChecker
}

func nonEmptyStringSlice(ptr *string) []string {
	if ptr == nil {
		return nil
	}
	trimmed := strings.TrimSpace(*ptr)
	if trimmed == "" {
		return nil
	}
	return []string{trimmed}
}

// validateAttachmentKeyForWrite enforces canonical storage key structure, school & category
// matching, uploader prefix ownership, and cross-entity / cross-owner occupancy protection.
func validateAttachmentKeyForWrite(
	ctx context.Context,
	rawKey string,
	policy attachmentWritePolicy,
) (string, error) {
	if policy.User == nil {
		return "", apierror.Unauthorized("UNAUTHORIZED", "Authentication required")
	}
	trimmed := strings.TrimSpace(rawKey)
	if trimmed == "" {
		return "", apierror.BadRequest("VALIDATION_ERROR", "Attachment key is required")
	}

	// Preserve unchanged legacy/existing attachment keys on entity updates.
	if policy.EntityID != "" {
		for _, existing := range policy.ExistingKeys {
			if strings.TrimSpace(existing) == trimmed {
				return trimmed, nil
			}
		}
	}

	parsed, ok := parseCanonicalStorageKey(trimmed)
	if !ok {
		return "", apierror.BadRequest("VALIDATION_ERROR", "Invalid attachment key format")
	}
	if parsed.SchoolID != policy.User.SchoolID {
		return "", apierror.Forbidden("FORBIDDEN", "Attachment key does not belong to your school")
	}
	if len(policy.AllowedCategories) > 0 && !slices.Contains(policy.AllowedCategories, parsed.Category) {
		return "", apierror.BadRequest("VALIDATION_ERROR", "Attachment key category is not allowed for this resource")
	}

	if policy.User.Role != "admin" && parsed.ScopeID != policy.User.ID {
		classScopeAllowed := false
		if policy.AllowClassScopeMatch &&
			parsed.Category == storage.CategoryLessonMaterials &&
			policy.Finder != nil &&
			policy.ClassAuth != nil {
			inSchool, err := policy.Finder.IsClassInSchool(ctx, parsed.ScopeID, policy.User.SchoolID)
			if err != nil {
				return "", err
			}
			if inSchool {
				ownsClass, err := policy.ClassAuth.IsTeacherOfClass(ctx, policy.User, parsed.ScopeID)
				if err != nil {
					return "", err
				}
				classScopeAllowed = ownsClass
			}
		}
		if !classScopeAllowed {
			return "", apierror.Forbidden("FORBIDDEN", "Attachment key does not belong to the current user")
		}
	}

	if policy.Finder != nil {
		bindings, err := policy.Finder.FindAttachmentBindingsByKey(ctx, trimmed)
		if err != nil {
			return "", err
		}
		for _, b := range bindings {
			if b.SchoolID != "" && b.SchoolID != policy.User.SchoolID {
				return "", apierror.Forbidden("FORBIDDEN", "Attachment key is already bound to another school")
			}
			if b.EntityType == policy.EntityType {
				if policy.EntityID != "" && b.EntityID == policy.EntityID {
					continue
				}
				if policy.AllowSameOwnerReuse && b.OwnerUserID == policy.User.ID {
					continue
				}
				if policy.AllowAdminSameEntityReuse && policy.User.Role == "admin" && b.SchoolID == policy.User.SchoolID {
					continue
				}
				return "", apierror.Forbidden("FORBIDDEN", "Attachment key is already bound to another record")
			}
			if slices.Contains(policy.AllowCrossEntitySameOwner, b.EntityType) {
				if b.OwnerUserID == policy.User.ID {
					continue
				}
				if policy.AllowAdminCrossEntitySameSchool && policy.User.Role == "admin" && b.SchoolID == policy.User.SchoolID {
					continue
				}
			}
			return "", apierror.Forbidden("FORBIDDEN", "Attachment key is already bound to another resource")
		}
	}

	return trimmed, nil
}
