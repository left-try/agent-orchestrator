package agentquota

import (
	"context"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(req *http.Request) (*http.Response, error) { return f(req) }

func response(status int, body string) *http.Response {
	return &http.Response{StatusCode: status, Status: http.StatusText(status), Header: make(http.Header), Body: io.NopCloser(strings.NewReader(body))}
}

func TestParseAgyUsage(t *testing.T) {
	out := "Gemini Models\tWeekly Limit Remaining\t0%\t2026-12-08T10:36:37Z\n" +
		"Gemini Models\tFive Hour Limit Remaining\tdisabled\t\n" +
		"Claude and GPT models\tFive Hour Limit Remaining\t49%\t2026-12-04T09:51:02Z\n"
	windows := parseAgyUsage(out)
	if len(windows) != 2 {
		t.Fatalf("windows = %+v, want 2 (disabled skipped)", windows)
	}
	if windows[0].UsedPercent != 100 || windows[0].DurationMinutes != 7*24*60 || windows[0].ResetsAt == nil {
		t.Fatalf("weekly = %+v", windows[0])
	}
	if windows[1].UsedPercent != 51 || windows[1].DurationMinutes != 300 || windows[1].Label != "Claude and GPT models · Five Hour" {
		t.Fatalf("five-hour = %+v", windows[1])
	}
}

func TestAgyQuotaUsesCLIOutput(t *testing.T) {
	a := &Agy{
		Binary: func(context.Context) (string, error) { return "agy", nil },
		Run: func(context.Context, string) ([]byte, error) {
			return []byte("Group\tWeekly Limit Remaining\t80%\t\n"), nil
		},
	}
	q, err := a.Quota(context.Background())
	if err != nil || len(q.Limits.Windows) != 1 || q.Limits.Windows[0].UsedPercent != 20 {
		t.Fatalf("quota = %+v, err = %v", q, err)
	}
}

func TestCopilotQuota(t *testing.T) {
	c := &Copilot{URL: "https://example.test/user", Token: func(context.Context) (string, error) { return "tok", nil }, Client: &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		if r.Header.Get("Authorization") != "Bearer tok" {
			t.Errorf("auth header = %q", r.Header.Get("Authorization"))
		}
		return response(http.StatusOK, `{"copilot_plan":"individual","quota_reset_date_utc":"2027-01-01T00:00:00.000Z","quota_snapshots":{
			"chat":{"percent_remaining":97.6,"entitlement":200,"has_quota":true},
			"completions":{"percent_remaining":100,"entitlement":0,"unlimited":true,"has_quota":true},
			"premium_interactions":{"percent_remaining":25,"entitlement":300,"has_quota":true}}}`), nil
	})}}
	q, err := c.Quota(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if q.Plan != "individual" || len(q.Limits.Windows) != 2 {
		t.Fatalf("quota = %+v", q)
	}
	if w := q.Limits.Windows[0]; w.ID != "premium_interactions" || w.UsedPercent != 75 || w.ResetsAt == nil {
		t.Fatalf("premium = %+v", w)
	}
}

func TestCopilotQuotaWithoutMeteredQuotaFails(t *testing.T) {
	c := &Copilot{URL: "https://example.test/user", Token: func(context.Context) (string, error) { return "tok", nil }, Client: &http.Client{Transport: roundTripFunc(func(*http.Request) (*http.Response, error) {
		return response(http.StatusOK, `{"quota_snapshots":{"chat":{"unlimited":true,"has_quota":true}}}`), nil
	})}}
	if _, err := c.Quota(context.Background()); err == nil {
		t.Fatal("want error")
	}
}

func TestCursorQuota(t *testing.T) {
	c := &Cursor{URL: "https://example.test/usage", Token: func(context.Context) (string, error) { return "tok", nil }, Client: &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		if r.Method != http.MethodPost || r.Header.Get("Connect-Protocol-Version") != "1" {
			t.Errorf("request = %s %v", r.Method, r.Header)
		}
		return response(http.StatusOK, `{"billingCycleEnd":"1798038588000","planUsage":{"autoPercentUsed":55.94,"apiPercentUsed":9.6,"totalPercentUsed":54.8}}`), nil
	})}}
	q, err := c.Quota(context.Background())
	if err != nil || len(q.Limits.Windows) != 3 {
		t.Fatalf("quota = %+v, err = %v", q, err)
	}
	if q.Limits.Windows[0].UsedPercent != 54.8 || q.Limits.Windows[0].ResetsAt == nil || q.Limits.Windows[0].ResetsAt.Before(time.Unix(1798038588, 0).Add(-time.Second)) {
		t.Fatalf("total = %+v", q.Limits.Windows[0])
	}
}

func TestQuotaRejectedByServerSurfacesStatus(t *testing.T) {
	c := &Cursor{URL: "https://example.test/usage", Token: func(context.Context) (string, error) { return "tok", nil }, Client: &http.Client{Transport: roundTripFunc(func(*http.Request) (*http.Response, error) {
		return response(http.StatusUnauthorized, ""), nil
	})}}
	if _, err := c.Quota(context.Background()); err == nil {
		t.Fatal("want error")
	}
}
