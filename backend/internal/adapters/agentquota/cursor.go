package agentquota

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
)

const cursorUsageURL = "https://api2.cursor.sh/aiserver.v1.DashboardService/GetCurrentPeriodUsage"

// Cursor reads the current billing period's usage from Cursor's dashboard API
// with the access token `cursor-agent login` stored.
type Cursor struct {
	URL    string
	Token  func(context.Context) (string, error)
	Client *http.Client
	Now    func() time.Time
}

// Agent names the harness.
func (*Cursor) Agent() domain.AgentHarness { return domain.HarnessCursor }

type cursorUsage struct {
	BillingCycleEnd string `json:"billingCycleEnd"` // Unix milliseconds
	PlanUsage       *struct {
		AutoPercentUsed  float64 `json:"autoPercentUsed"`
		APIPercentUsed   float64 `json:"apiPercentUsed"`
		TotalPercentUsed float64 `json:"totalPercentUsed"`
	} `json:"planUsage"`
}

// Quota reads the included usage of the current billing period.
func (c *Cursor) Quota(ctx context.Context) (domain.AgentQuota, error) {
	token, err := c.Token(ctx)
	if err != nil {
		return domain.AgentQuota{}, err
	}
	url := c.URL
	if url == "" {
		url = cursorUsageURL
	}
	req, err := newRequest(ctx, http.MethodPost, url, token, strings.NewReader("{}"))
	if err != nil {
		return domain.AgentQuota{}, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Connect-Protocol-Version", "1")
	var usage cursorUsage
	if err := doJSON(c.Client, req, &usage); err != nil {
		return domain.AgentQuota{}, err
	}
	if usage.PlanUsage == nil {
		return domain.AgentQuota{}, errors.New("cursor reported no plan usage")
	}
	var resets *time.Time
	if ms, err := strconv.ParseInt(usage.BillingCycleEnd, 10, 64); err == nil && ms > 0 {
		at := time.UnixMilli(ms).UTC()
		resets = &at
	}
	p := usage.PlanUsage
	window := func(id, label string, used float64) domain.AgentAccountLimitWindow {
		return domain.AgentAccountLimitWindow{ID: id, Label: label, UsedPercent: clampPercent(used), ResetsAt: resets, DurationMinutes: 30 * 24 * 60}
	}
	windows := []domain.AgentAccountLimitWindow{
		window("total", "Included usage", p.TotalPercentUsed),
		window("auto", "Auto + Composer", p.AutoPercentUsed),
		window("api", "API models", p.APIPercentUsed),
	}
	now := time.Now
	if c.Now != nil {
		now = c.Now
	}
	return domain.AgentQuota{Agent: domain.HarnessCursor, Limits: domain.AgentAccountLimits{Windows: windows, FetchedAt: now().UTC()}}, nil
}

// CursorToken reads the access token `cursor-agent login` stored.
func CursorToken(_ context.Context) (string, error) {
	dir := os.Getenv("XDG_CONFIG_HOME")
	if dir == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return "", err
		}
		dir = filepath.Join(home, ".config")
	}
	raw, err := os.ReadFile(filepath.Join(dir, "cursor", "auth.json"))
	if err != nil {
		return "", errors.New("no Cursor login found: run `cursor-agent login`")
	}
	var auth struct {
		AccessToken string `json:"accessToken"`
	}
	if json.Unmarshal(raw, &auth) != nil || strings.TrimSpace(auth.AccessToken) == "" {
		return "", errors.New("no Cursor login found: run `cursor-agent login`")
	}
	return strings.TrimSpace(auth.AccessToken), nil
}
