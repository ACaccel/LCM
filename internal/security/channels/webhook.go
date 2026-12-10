package channels

import (
	"context"
	"fmt"
	"net"
	"net/url"
	"strings"
	"time"

	"github.com/ACaccel/lcm/internal/nodes/notify"
	"github.com/ACaccel/lcm/internal/security"
)

// KindWebhook is the kind of the generic JSON webhook channel.
const KindWebhook = "webhook"

// Webhook event identity, part of the body contract receivers rely on.
const (
	webhookSource = "lcm"
	webhookType   = "security.incident"
)

// webhook POSTs one JSON event per incident revision. The destination URL is
// itself a secret (such URLs usually embed a token), resolved by name on every
// send so rotating the secret needs no restart.
type webhook struct {
	urlSecret, tokenSecret string
	deps                   Deps
}

func newWebhook(urlSecret, tokenSecret string, d Deps) (*webhook, error) {
	if d.Secrets == nil {
		return nil, errNoSecrets
	}
	w := &webhook{urlSecret: urlSecret, tokenSecret: tokenSecret, deps: d}
	if _, err := w.target(); err != nil {
		return nil, fmt.Errorf("security webhook: %w", err)
	}
	if tokenSecret != "" {
		if _, err := d.Secrets.Get(tokenSecret); err != nil {
			return nil, fmt.Errorf("security webhook: token secret %q: %w", tokenSecret, err)
		}
	}
	return w, nil
}

func (*webhook) Kind() string { return KindWebhook }

// target resolves and validates the destination. Errors name the secret, not
// its value.
func (w *webhook) target() (string, error) {
	v, err := w.deps.Secrets.Get(w.urlSecret)
	if err != nil {
		return "", fmt.Errorf("url secret %q: %w", w.urlSecret, err)
	}
	u := strings.TrimSpace(v.Reveal())
	if !validWebhookURL(u) {
		return "", fmt.Errorf("secret %q must hold an absolute https URL (http only to a loopback address)", w.urlSecret)
	}
	return u, nil
}

// validWebhookURL accepts https, or http to loopback so a local forwarder
// needs no certificate. The value is never part of the error.
func validWebhookURL(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" || u.Hostname() == "" || u.Fragment != "" {
		return false
	}
	switch u.Scheme {
	case "https":
		return true
	case "http":
		host := u.Hostname()
		if host == "localhost" {
			return true
		}
		ip := net.ParseIP(host)
		return ip != nil && ip.IsLoopback()
	}
	return false
}

// webhookEvent is the stable request body. Field names are a contract;
// additions must stay optional for receivers.
type webhookEvent struct {
	Source   string          `json:"source"`
	Type     string          `json:"type"`
	EventID  string          `json:"eventId"`
	Test     bool            `json:"test,omitempty"`
	Incident webhookIncident `json:"incident"`
}

type webhookIncident struct {
	ID          string  `json:"id"`
	Revision    int     `json:"revision"`
	MachineID   string  `json:"machineId"`
	Service     string  `json:"service"`
	Source      string  `json:"source"`
	Fingerprint string  `json:"fingerprint"`
	State       string  `json:"state"`
	Severity    string  `json:"severity"`
	Tier        string  `json:"tier"`
	Title       string  `json:"title"`
	Summary     string  `json:"summary"`
	OpenedAt    string  `json:"openedAt"`
	ObservedAt  string  `json:"observedAt"`
	EndedAt     *string `json:"endedAt"`
	Occurrences int     `json:"occurrences"`
}

func eventFor(i security.Incident) webhookEvent {
	var ended *string
	if i.EndedAt != nil {
		s := i.EndedAt.UTC().Format(time.RFC3339)
		ended = &s
	}
	return webhookEvent{
		Source: webhookSource, Type: webhookType, EventID: eventID(i), Test: i.IsTest(),
		Incident: webhookIncident{
			ID: i.ID, Revision: i.Revision, MachineID: i.MachineID, Service: i.Service, Source: i.Source,
			Fingerprint: i.Fingerprint, State: i.State, Severity: i.Severity, Tier: string(i.Tier),
			Title:   security.Title(i.Source, i.Fingerprint, i.Service, i.Severity, i.Summary).Message,
			Summary: i.Summary, OpenedAt: i.OpenedAt.UTC().Format(time.RFC3339),
			ObservedAt: i.ObservedAt.UTC().Format(time.RFC3339), EndedAt: ended, Occurrences: i.Occurrences,
		},
	}
}

// eventID names one revision of one incident: the Idempotency-Key header and
// the body eventId, so a receiver can drop a repeated delivery.
func eventID(i security.Incident) string { return fmt.Sprintf("%s:%d", i.ID, i.Revision) }

func (w *webhook) Send(ctx context.Context, i security.Incident) error {
	target, err := w.target()
	if err != nil {
		return err
	}
	_, err = notify.SendWebhook(ctx, w.deps.notify(), w.deps.Clock, target, w.tokenSecret, eventID(i), eventFor(i))
	return err
}
