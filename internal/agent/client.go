package agent

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/ACaccel/lcm/internal/enroll"
	"github.com/ACaccel/lcm/internal/machine"
)

const (
	// maxResponseBytes bounds what the agent reads from LCM.
	maxResponseBytes = 1 << 20
	requestTimeout   = 30 * time.Second
)

// NewHTTPClient returns the client the agent talks to LCM with: TLS
// verified against the system roots, no proxy from the environment and no
// redirects, so the credential only ever goes to the configured server.
func NewHTTPClient() *http.Client {
	return newHTTPClient(&tls.Config{MinVersion: tls.VersionTLS12})
}

// NewHTTPClientFor is NewHTTPClient for the server of conf: with a CAFile
// the client trusts exactly that CA, not the system's authorities, and still
// verifies the server's host name.
func NewHTTPClientFor(conf Config) (*http.Client, error) {
	if conf.CAFile == "" {
		return NewHTTPClient(), nil
	}
	pem, err := os.ReadFile(conf.CAFile)
	if err != nil {
		return nil, fmt.Errorf("CA certificate: %w", err)
	}
	pool := x509.NewCertPool()
	if !pool.AppendCertsFromPEM(pem) {
		return nil, fmt.Errorf("CA certificate: %s holds no PEM certificate", conf.CAFile)
	}
	return newHTTPClient(&tls.Config{MinVersion: tls.VersionTLS12, RootCAs: pool}), nil
}

// NewHTTPClientTLS is NewHTTPClient with the given TLS configuration, for a
// client that verifies the server itself, as `lcm host join` does with a
// pinned CA before it has stored the CA.
func NewHTTPClientTLS(cfg *tls.Config) *http.Client { return newHTTPClient(cfg) }

func newHTTPClient(cfg *tls.Config) *http.Client {
	tr := http.DefaultTransport.(*http.Transport).Clone()
	tr.Proxy = nil
	tr.TLSClientConfig = cfg
	return &http.Client{
		Transport: tr,
		Timeout:   requestTimeout,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
}

// Client calls LCM's agent routes.
type Client struct {
	base       *url.URL
	http       *http.Client
	credential string
	userAgent  string
}

// NewClient returns a client of the LCM at server. credential may be empty
// for Join.
func NewClient(server, credential string, hc *http.Client, version string) (*Client, error) {
	base, err := enroll.ParseServerURL(server)
	if err != nil {
		return nil, err
	}
	if hc == nil {
		hc = NewHTTPClient()
	}
	return &Client{base: base, http: hc, credential: credential, userAgent: "lcm-agent/" + version}, nil
}

// Response is LCM's answer: the status, the error code of an error
// envelope and the body.
type Response struct {
	Status int
	// Code is error.code of an error response.
	Code    string
	Message string
	Details json.RawMessage
	Body    []byte
}

// Error describes a refused request.
func (r Response) Error() string {
	if r.Message != "" {
		return fmt.Sprintf("LCM answered %d %s: %s", r.Status, r.Code, r.Message)
	}
	return fmt.Sprintf("LCM answered %d", r.Status)
}

func (c *Client) post(ctx context.Context, path string, body []byte, auth bool) (Response, error) {
	u := *c.base
	u.Path = path
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, u.String(), bytes.NewReader(body))
	if err != nil {
		return Response{}, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", c.userAgent)
	if auth {
		req.Header.Set("Authorization", "Bearer "+c.credential)
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return Response{}, err
	}
	defer func() { _ = resp.Body.Close() }()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxResponseBytes+1))
	if err != nil {
		return Response{}, err
	}
	if len(raw) > maxResponseBytes {
		return Response{}, errors.New("LCM's response exceeds the limit")
	}
	out := Response{Status: resp.StatusCode, Body: raw}
	if resp.StatusCode >= 300 {
		var env struct {
			Error struct {
				Code    string          `json:"code"`
				Message string          `json:"message"`
				Details json.RawMessage `json:"details"`
			} `json:"error"`
		}
		if json.Unmarshal(raw, &env) == nil {
			out.Code, out.Message, out.Details = env.Error.Code, printable(env.Error.Message, 300), env.Error.Details
		}
	}
	return out, nil
}

// printable keeps server text short and free of control characters before
// it reaches a log or a terminal.
func printable(s string, n int) string {
	s = strings.Map(func(r rune) rune {
		if r < ' ' || r == 0x7f {
			return ' '
		}
		return r
	}, s)
	if len(s) > n {
		s = s[:n]
	}
	return s
}

// Joined is the answer to a join.
type Joined struct {
	Credential string `json:"credential"`
	MachineID  string `json:"machineId"`
	Machine    string `json:"machine"`
	machine.AgentConfig
}

// Join exchanges a one-time code for the machine's credential.
func (c *Client) Join(ctx context.Context, code string, info enroll.AgentInfo) (Joined, error) {
	body, err := json.Marshal(map[string]any{"code": code, "agent": info})
	if err != nil {
		return Joined{}, err
	}
	resp, err := c.post(ctx, "/api/v1/agent/join", body, false)
	if err != nil {
		return Joined{}, err
	}
	if resp.Status != http.StatusCreated {
		return Joined{}, resp
	}
	var out Joined
	if err := json.Unmarshal(resp.Body, &out); err != nil {
		return Joined{}, fmt.Errorf("decode join answer: %w", err)
	}
	if !enroll.ValidCredential(out.Credential) || out.MachineID == "" {
		return Joined{}, errors.New("LCM's join answer has no valid credential")
	}
	return out, nil
}

// ReportRequest is the body of a report.
type ReportRequest struct {
	Agent  enroll.AgentInfo    `json:"agent"`
	Report machine.AgentReport `json:"report"`
}

// Report sends one report.
func (c *Client) Report(ctx context.Context, r ReportRequest) (Response, error) {
	body, err := json.Marshal(r)
	if err != nil {
		return Response{}, err
	}
	return c.post(ctx, "/api/v1/agent/report", body, true)
}

// Forward sends a collector body to one of the agent's security routes.
func (c *Client) Forward(ctx context.Context, path string, body []byte) (Response, error) {
	return c.post(ctx, path, body, true)
}
