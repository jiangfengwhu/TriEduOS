package agent

import (
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

// newRunAuditInput constructs a writeAuditInput pre-populated with run-level context fields.
// String parameters are copied by value before taking addresses to avoid aliasing caller variables.
func newRunAuditInput(
	user *auth.AuthUser,
	sessionID, runID, toolName string,
	riskLevel RiskLevel,
	decision, outcomeStatus string,
	paramsBefore map[string]any,
) writeAuditInput {
	sid := sessionID
	rid := runID
	in := writeAuditInput{
		SessionID:     &sid,
		RunID:         &rid,
		ToolName:      toolName,
		RiskLevel:     riskLevel,
		Decision:      decision,
		ParamsBefore:  paramsBefore,
		OutcomeStatus: outcomeStatus,
	}
	if user != nil {
		in.SchoolID = user.SchoolID
		in.ActorUserID = user.ID
		in.ActorRole = user.Role
	}
	return in
}

// newActionAuditInput constructs a writeAuditInput pre-populated from a pendingActionRow.
// When actor is non-nil, actor's SchoolID/ID/Role are used; otherwise it falls back to row fields
// (used by background expiry paths). When paramsBefore is nil, row.ParamsSnapshotJSON is decoded.
func newActionAuditInput(
	row pendingActionRow,
	actor *auth.AuthUser,
	paramsBefore map[string]any,
	decision, outcomeStatus string,
) writeAuditInput {
	schoolID := row.SchoolID
	actorUserID := row.ActorUserID
	actorRole := row.ActorRole
	if actor != nil {
		schoolID = actor.SchoolID
		actorUserID = actor.ID
		actorRole = actor.Role
	}
	if paramsBefore == nil {
		paramsBefore = safeJSONUnmarshal(row.ParamsSnapshotJSON, map[string]any{})
	}
	sid := row.SessionID
	rid := row.RunID
	aid := row.ID
	idem := row.IdempotencyKey
	return writeAuditInput{
		SchoolID:        schoolID,
		ActorUserID:     actorUserID,
		ActorRole:       actorRole,
		SessionID:       &sid,
		RunID:           &rid,
		PendingActionID: &aid,
		ToolName:        row.ToolName,
		RiskLevel:       RiskLevel(row.RiskLevel),
		Decision:        decision,
		ParamsBefore:    paramsBefore,
		OutcomeStatus:   outcomeStatus,
		IdempotencyKey:  &idem,
	}
}

func (in writeAuditInput) withParamsAfter(params map[string]any) writeAuditInput {
	in.ParamsAfter = params
	return in
}

func (in writeAuditInput) withPendingAction(actionID, idempotencyKey string) writeAuditInput {
	aid := actionID
	idem := idempotencyKey
	in.PendingActionID = &aid
	in.IdempotencyKey = &idem
	return in
}

func (in writeAuditInput) withError(code, msg string) writeAuditInput {
	c := code
	m := msg
	in.ErrorCode = &c
	in.ErrorMessage = &m
	return in
}

func (in writeAuditInput) withErrorPtrs(code, msg *string) writeAuditInput {
	in.ErrorCode = code
	in.ErrorMessage = msg
	return in
}

func (in writeAuditInput) withErrorMessage(msg string) writeAuditInput {
	m := msg
	in.ErrorMessage = &m
	return in
}
