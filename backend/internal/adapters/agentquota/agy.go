package agentquota

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	aoprocess "github.com/aoagents/agent-orchestrator/backend/internal/process"
)

// Agy reads Antigravity's limits from its own `/usage` command, so no token is
// read.
type Agy struct {
	Binary func(context.Context) (string, error)
	// Run overrides the CLI call in tests.
	Run func(ctx context.Context, bin string) ([]byte, error)
	Now func() time.Time
}

// Agent names the harness.
func (*Agy) Agent() domain.AgentHarness { return domain.HarnessAgy }

// Quota runs `agy -p /usage` and parses its table.
func (a *Agy) Quota(ctx context.Context) (domain.AgentQuota, error) {
	bin, err := a.Binary(ctx)
	if err != nil {
		return domain.AgentQuota{}, err
	}
	run := a.Run
	if run == nil {
		run = runAgyUsage
	}
	out, err := run(ctx, bin)
	if err != nil {
		return domain.AgentQuota{}, fmt.Errorf("agy /usage: %w", err)
	}
	windows := parseAgyUsage(string(out))
	if len(windows) == 0 {
		return domain.AgentQuota{}, errors.New("agy /usage reported no limits")
	}
	now := time.Now
	if a.Now != nil {
		now = a.Now
	}
	return domain.AgentQuota{Agent: domain.HarnessAgy, Limits: domain.AgentAccountLimits{Windows: windows, FetchedAt: now().UTC()}}, nil
}

func runAgyUsage(ctx context.Context, bin string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, 40*time.Second)
	defer cancel()
	cmd := aoprocess.CommandContext(ctx, bin, "-p", "/usage")
	aoprocess.ConfigureTreeCancellation(cmd)
	cmd.Env = os.Environ()
	// A throwaway cwd keeps a project's own settings out of the probe.
	cmd.Dir = os.TempDir()
	return cmd.Output()
}

// parseAgyUsage reads rows of "<group>\t<meter>\t<remaining>\t<reset>", where
// remaining is "49%" or "disabled" and reset is an RFC 3339 time or empty.
func parseAgyUsage(out string) []domain.AgentAccountLimitWindow {
	var windows []domain.AgentAccountLimitWindow
	sc := bufio.NewScanner(strings.NewReader(out))
	for sc.Scan() {
		cols := strings.Split(strings.TrimRight(sc.Text(), "\r"), "\t")
		if len(cols) < 3 {
			continue
		}
		group, meter := strings.TrimSpace(cols[0]), strings.TrimSpace(cols[1])
		remaining, err := strconv.ParseFloat(strings.TrimSuffix(strings.TrimSpace(cols[2]), "%"), 64)
		if group == "" || err != nil {
			continue
		}
		label := strings.TrimSpace(strings.TrimSuffix(strings.TrimSuffix(meter, " Remaining"), " Limit"))
		w := domain.AgentAccountLimitWindow{
			ID:          strings.ToLower(strings.NewReplacer(" ", "-").Replace(group + "-" + label)),
			Label:       group + " · " + label,
			UsedPercent: clampPercent(100 - remaining),
			Scope:       group,
		}
		switch {
		case strings.HasPrefix(label, "Weekly"):
			w.DurationMinutes = 7 * 24 * 60
		case strings.HasPrefix(label, "Five Hour"):
			w.DurationMinutes = 5 * 60
		}
		if len(cols) > 3 {
			if at, err := time.Parse(time.RFC3339, strings.TrimSpace(cols[3])); err == nil {
				w.ResetsAt = &at
			}
		}
		windows = append(windows, w)
	}
	return windows
}
