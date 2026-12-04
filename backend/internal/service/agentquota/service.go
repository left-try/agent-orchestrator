// Package agentquota serves the subscription usage of agents that have no AO
// account provider, cached so the sidebar can poll it cheaply.
package agentquota

import (
	"context"
	"sync"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
)

// Source reads one agent's quota.
type Source interface {
	Agent() domain.AgentHarness
	Quota(ctx context.Context) (domain.AgentQuota, error)
}

// Reading is one agent's last quota read. Quota is nil when it never succeeded;
// Err describes the latest failure, and Quota then holds the last good read.
type Reading struct {
	Agent domain.AgentHarness
	Quota *domain.AgentQuota
	Err   string
}

type entry struct {
	reading Reading
	at      time.Time
}

// Service caches quota reads per agent.
type Service struct {
	sources []Source
	ttl     time.Duration
	now     func() time.Time

	mu      sync.Mutex
	entries map[domain.AgentHarness]entry
}

// New builds a service over sources; reads are reused for ttl.
func New(ttl time.Duration, sources ...Source) *Service {
	return &Service{sources: sources, ttl: ttl, now: time.Now, entries: map[domain.AgentHarness]entry{}}
}

// List returns each agent's reading, refreshing the stale ones in parallel.
func (s *Service) List(ctx context.Context, refresh bool) []Reading {
	out := make([]Reading, len(s.sources))
	var wg sync.WaitGroup
	for i, src := range s.sources {
		wg.Add(1)
		go func() {
			defer wg.Done()
			out[i] = s.read(ctx, src, refresh)
		}()
	}
	wg.Wait()
	return out
}

func (s *Service) read(ctx context.Context, src Source, refresh bool) Reading {
	agent := src.Agent()
	s.mu.Lock()
	prev, ok := s.entries[agent]
	s.mu.Unlock()
	if ok && !refresh && s.now().Sub(prev.at) < s.ttl {
		return prev.reading
	}
	quota, err := src.Quota(ctx)
	r := Reading{Agent: agent}
	switch {
	case err == nil:
		r.Quota = &quota
	default:
		r.Err = err.Error()
		if ok {
			r.Quota = prev.reading.Quota
		}
	}
	if ctx.Err() != nil {
		return r
	}
	s.mu.Lock()
	s.entries[agent] = entry{reading: r, at: s.now()}
	s.mu.Unlock()
	return r
}
