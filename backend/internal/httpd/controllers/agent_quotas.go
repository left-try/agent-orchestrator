package controllers

import (
	"context"
	"net/http"

	"github.com/go-chi/chi/v5"

	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/apispec"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/envelope"
	agentquotasvc "github.com/aoagents/agent-orchestrator/backend/internal/service/agentquota"
)

// AgentQuotaService reads the quota of agents without AO accounts.
type AgentQuotaService interface {
	List(ctx context.Context, refresh bool) []agentquotasvc.Reading
}

// AgentQuotasController exposes the subscription usage of Antigravity, GitHub
// Copilot and Cursor.
type AgentQuotasController struct {
	Svc AgentQuotaService
}

// Register adds the quota route.
func (c *AgentQuotasController) Register(r chi.Router) {
	r.Get("/agents/quotas", c.list)
}

func (c *AgentQuotasController) list(w http.ResponseWriter, r *http.Request) {
	if c.Svc == nil {
		apispec.NotImplemented(w, r, "GET", "/api/v1/agents/quotas")
		return
	}
	refresh := r.URL.Query().Get("refresh") == "true" || r.URL.Query().Get("refresh") == "1"
	readings := c.Svc.List(r.Context(), refresh)
	out := AgentQuotasResponse{Quotas: make([]AgentQuotaResponse, 0, len(readings))}
	for _, reading := range readings {
		item := AgentQuotaResponse{Agent: string(reading.Agent), Error: reading.Err}
		if reading.Quota != nil {
			item.Plan = reading.Quota.Plan
			limits := reading.Quota.Limits
			item.Limits = &limits
		}
		out.Quotas = append(out.Quotas, item)
	}
	envelope.WriteJSON(w, http.StatusOK, out)
}
