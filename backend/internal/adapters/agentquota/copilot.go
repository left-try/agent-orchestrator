package agentquota

import (
	"context"
	"errors"
	"net/http"
	"os"
	"os/exec"
	"strings"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
)

const copilotUserURL = "https://api.github.com/copilot_internal/user"

// Copilot reads GitHub Copilot's quota snapshots from GitHub's Copilot user
// endpoint with the GitHub token the Copilot CLI itself falls back to.
type Copilot struct {
	URL    string
	Token  func(context.Context) (string, error)
	Client *http.Client
	Now    func() time.Time
}

// Agent names the harness.
func (*Copilot) Agent() domain.AgentHarness { return domain.HarnessCopilot }

type copilotSnapshot struct {
	QuotaID          string  `json:"quota_id"`
	Entitlement      float64 `json:"entitlement"`
	PercentRemaining float64 `json:"percent_remaining"`
	Unlimited        bool    `json:"unlimited"`
	HasQuota         bool    `json:"has_quota"`
}

type copilotUser struct {
	Plan           string                     `json:"copilot_plan"`
	ResetDateUTC   string                     `json:"quota_reset_date_utc"`
	QuotaSnapshots map[string]copilotSnapshot `json:"quota_snapshots"`
}

// copilotMeters is the order and title of the meters shown.
var copilotMeters = []struct{ id, label string }{
	{"premium_interactions", "Premium requests"},
	{"chat", "Chat"},
	{"completions", "Completions"},
}

// Quota reads the account's monthly Copilot meters.
func (c *Copilot) Quota(ctx context.Context) (domain.AgentQuota, error) {
	token, err := c.Token(ctx)
	if err != nil {
		return domain.AgentQuota{}, err
	}
	url := c.URL
	if url == "" {
		url = copilotUserURL
	}
	req, err := newRequest(ctx, "GET", url, token, nil)
	if err != nil {
		return domain.AgentQuota{}, err
	}
	req.Header.Set("Editor-Version", "vscode/1.99.0")
	req.Header.Set("Editor-Plugin-Version", "copilot-chat/0.26.0")
	req.Header.Set("User-Agent", "GitHubCopilotChat/0.26.0")
	var user copilotUser
	if err := doJSON(c.Client, req, &user); err != nil {
		return domain.AgentQuota{}, err
	}
	var resets *time.Time
	if at, err := time.Parse(time.RFC3339, user.ResetDateUTC); err == nil {
		resets = &at
	}
	var windows []domain.AgentAccountLimitWindow
	for _, m := range copilotMeters {
		s, ok := user.QuotaSnapshots[m.id]
		if !ok || s.Unlimited || !s.HasQuota || s.Entitlement <= 0 {
			continue
		}
		windows = append(windows, domain.AgentAccountLimitWindow{
			ID: m.id, Label: m.label, UsedPercent: clampPercent(100 - s.PercentRemaining),
			ResetsAt: resets, DurationMinutes: 30 * 24 * 60,
		})
	}
	if len(windows) == 0 {
		return domain.AgentQuota{}, errors.New("copilot reported no metered quota")
	}
	now := time.Now
	if c.Now != nil {
		now = c.Now
	}
	return domain.AgentQuota{
		Agent: domain.HarnessCopilot, Plan: user.Plan,
		Limits: domain.AgentAccountLimits{Windows: windows, FetchedAt: now().UTC()},
	}, nil
}

// CopilotToken follows the Copilot CLI's own credential order for a GitHub
// token: its environment variables, then the GitHub CLI's login.
func CopilotToken(ctx context.Context) (string, error) {
	for _, name := range []string{"COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"} {
		if v := strings.TrimSpace(os.Getenv(name)); v != "" {
			return v, nil
		}
	}
	out, err := exec.CommandContext(ctx, "gh", "auth", "token").Output()
	if err != nil {
		return "", errors.New("no GitHub token: sign in with `gh auth login`")
	}
	if v := strings.TrimSpace(string(out)); v != "" {
		return v, nil
	}
	return "", errors.New("no GitHub token: sign in with `gh auth login`")
}
