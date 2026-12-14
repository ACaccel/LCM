// Package heartbeat is the outbound dead-man switch: while LCM is healthy it
// sends a GET request to an address (healthchecks.io, an Uptime Kuma push
// monitor) at a fixed interval, and the receiving service alerts when the
// requests stop. LCM cannot announce its own death or that of its host; this
// is how someone else notices.
//
// The address is a secret (such addresses embed a token), resolved by name on
// every request so rotating the secret needs no restart. A request that fails
// is not retried: the next tick is the retry, and one missed request is
// within what the receiver tolerates.
package heartbeat

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/ACaccel/lcm/internal/clock"
	"github.com/ACaccel/lcm/internal/config"
	"github.com/ACaccel/lcm/internal/nodes/notify"
	"github.com/ACaccel/lcm/internal/secret"
)

// requestTimeout bounds one request; it is short because the next tick is the
// retry.
const requestTimeout = 10 * time.Second

// Config configures a Beat.
type Config struct {
	// URLSecret names the secret that holds the address: https, or http to a
	// loopback address.
	URLSecret string
	Secrets   secret.Source
	// Interval is the time between requests, config.DefaultHeartbeatInterval
	// when zero.
	Interval time.Duration
	// Client defaults to one that never follows a redirect.
	Client *http.Client
	Clock  clock.Clock
	// Healthy returns nil while LCM can vouch for itself: the database takes
	// a write and the background loops are running. A tick sends nothing
	// while it returns an error, which is how the receiver learns that LCM
	// is alive but not well.
	Healthy func(context.Context) error
}

// Status is what the console shows; it never carries the address.
type Status struct {
	Configured      bool       `json:"configured"`
	IntervalSeconds int        `json:"intervalSeconds"`
	LastSuccessAt   *time.Time `json:"lastSuccessAt"`
	LastFailureAt   *time.Time `json:"lastFailureAt"`
	// LastFailure says why the last request was not sent or did not
	// succeed, without the address.
	LastFailure string `json:"lastFailure"`
}

// Beat sends the requests.
type Beat struct {
	cfg Config

	mu     sync.Mutex
	status Status
}

// New validates cfg: the secret must exist and hold an acceptable address,
// so a mistake stops the server at start instead of silently never pinging.
func New(cfg Config) (*Beat, error) {
	if cfg.Secrets == nil || cfg.Healthy == nil {
		return nil, errors.New("heartbeat: Secrets and Healthy are required")
	}
	if cfg.Clock == nil {
		cfg.Clock = clock.Real()
	}
	if cfg.Interval == 0 {
		cfg.Interval = config.DefaultHeartbeatInterval
	}
	if cfg.Interval < config.MinHeartbeatInterval {
		return nil, fmt.Errorf("heartbeat: interval %s must be at least %s", cfg.Interval, config.MinHeartbeatInterval)
	}
	if !secret.ValidName(cfg.URLSecret) {
		return nil, fmt.Errorf("heartbeat: invalid secret name %q", cfg.URLSecret)
	}
	if cfg.Client == nil {
		cfg.Client = &http.Client{}
	}
	// Whatever the client, a redirect is never followed: it could send the
	// request, and the token in it, somewhere else.
	c := *cfg.Client
	c.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	cfg.Client = &c
	b := &Beat{cfg: cfg, status: Status{Configured: true, IntervalSeconds: int(cfg.Interval / time.Second)}}
	if _, err := b.target(); err != nil {
		return nil, err
	}
	return b, nil
}

// Interval returns the time between requests.
func (b *Beat) Interval() time.Duration { return b.cfg.Interval }

// target resolves and validates the address. Errors name the secret, never
// its value.
func (b *Beat) target() (string, error) {
	v, err := b.cfg.Secrets.Get(b.cfg.URLSecret)
	if err != nil {
		return "", fmt.Errorf("heartbeat: secret %q: %w", b.cfg.URLSecret, err)
	}
	u := strings.TrimSpace(v.Reveal())
	if !notify.ValidDestinationURL(u) {
		return "", fmt.Errorf("heartbeat: secret %q must hold an absolute https URL (http only to a loopback address)", b.cfg.URLSecret)
	}
	return u, nil
}

// Status returns the state of the last requests.
func (b *Beat) Status() Status {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.status
}

// Tick sends one request if LCM is healthy and records the outcome. The
// returned error is for the log; it holds no address.
func (b *Beat) Tick(ctx context.Context) error {
	err := b.send(ctx)
	now := b.cfg.Clock.Now().UTC()
	b.mu.Lock()
	defer b.mu.Unlock()
	if err != nil {
		b.status.LastFailureAt, b.status.LastFailure = &now, err.Error()
		return err
	}
	b.status.LastSuccessAt = &now
	return nil
}

func (b *Beat) send(ctx context.Context) error {
	if err := b.cfg.Healthy(ctx); err != nil {
		return fmt.Errorf("not sent: LCM is not healthy: %w", err)
	}
	target, err := b.target()
	if err != nil {
		return errors.New("not sent: " + strings.TrimPrefix(err.Error(), "heartbeat: "))
	}
	ctx, cancel := clock.WithTimeoutCause(ctx, b.cfg.Clock, requestTimeout, errors.New("request timed out"))
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		return errors.New("not sent: the address is not a valid request target")
	}
	req.Header.Set("User-Agent", "lcm-heartbeat")
	resp, err := b.cfg.Client.Do(req)
	if err != nil {
		// A transport error repeats the address; name only the host.
		return fmt.Errorf("request to %s failed", hostOf(target))
	}
	_ = resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode > 299 {
		return fmt.Errorf("%s answered status %d", hostOf(target), resp.StatusCode)
	}
	return nil
}

func hostOf(raw string) string {
	u, err := url.Parse(raw)
	if err != nil {
		return "the destination"
	}
	return u.Host
}

// Disabled is the status of an LCM without a heartbeat.
func Disabled() Status { return Status{} }
