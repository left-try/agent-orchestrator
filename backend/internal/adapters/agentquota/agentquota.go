// Package agentquota reads the subscription usage of agents that AO does not
// manage accounts for: Antigravity (agy), GitHub Copilot and Cursor.
//
// Unlike the Claude Code and Codex account providers, which ask the CLI alone,
// Copilot and Cursor expose their quota only through the vendor's own web API,
// so those two read the credential the CLI already stored on this computer and
// send it to that vendor, and nowhere else. See docs/architecture.md.
package agentquota

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"time"
)

const maxBody = 1 << 20

// doJSON sends req and decodes a 2xx JSON body into out.
func doJSON(client *http.Client, req *http.Request, out any) error {
	if client == nil {
		client = &http.Client{Timeout: 15 * time.Second}
	}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxBody))
	if err != nil {
		return err
	}
	if resp.StatusCode < 200 || resp.StatusCode > 299 {
		return fmt.Errorf("%s answered %s", req.URL.Host, resp.Status)
	}
	return json.Unmarshal(body, out)
}

func newRequest(ctx context.Context, method, url, token string, body io.Reader) (*http.Request, error) {
	req, err := http.NewRequestWithContext(ctx, method, url, body)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Accept", "application/json")
	return req, nil
}

func clampPercent(v float64) float64 { return min(max(v, 0), 100) }
