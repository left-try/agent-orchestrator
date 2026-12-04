package agentquota

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
)

type fakeSource struct {
	calls int
	err   error
}

func (*fakeSource) Agent() domain.AgentHarness { return domain.HarnessCopilot }
func (f *fakeSource) Quota(context.Context) (domain.AgentQuota, error) {
	f.calls++
	if f.err != nil {
		return domain.AgentQuota{}, f.err
	}
	return domain.AgentQuota{Agent: domain.HarnessCopilot, Plan: "pro"}, nil
}

func TestListCachesWithinTTLAndRefreshes(t *testing.T) {
	src := &fakeSource{}
	s := New(time.Minute, src)
	s.List(context.Background(), false)
	s.List(context.Background(), false)
	if src.calls != 1 {
		t.Fatalf("calls = %d, want cached", src.calls)
	}
	s.List(context.Background(), true)
	if src.calls != 2 {
		t.Fatalf("calls = %d, want refresh", src.calls)
	}
}

func TestListKeepsLastGoodQuotaOnFailure(t *testing.T) {
	src := &fakeSource{}
	s := New(time.Minute, src)
	s.List(context.Background(), false)
	src.err = errors.New("boom")
	got := s.List(context.Background(), true)[0]
	if got.Quota == nil || got.Quota.Plan != "pro" || got.Err != "boom" {
		t.Fatalf("reading = %+v", got)
	}
}
