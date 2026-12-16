// Package channels implements the notification destinations of the security
// component: one small type per kind behind security.Channel. A new kind adds
// a file here, its configuration keys in internal/config and its docs; the
// delivery queue, status and console only see the security.Channel interface.
package channels

import (
	"context"
	"errors"
	"net/http"

	"github.com/ACaccel/lcm/internal/clock"
	"github.com/ACaccel/lcm/internal/nodes/notify"
	"github.com/ACaccel/lcm/internal/secret"
	"github.com/ACaccel/lcm/internal/security"
)

// Config names the destinations. A kind is configured when its keys are set;
// the secrets hold the credentials, never this struct.
type Config struct {
	// KonataURL and KonataTokenSecret configure the Konata relay.
	KonataURL         string
	KonataTokenSecret string
	// WebhookURLSecret names the secret holding the destination URL;
	// WebhookTokenSecret optionally names the bearer token secret.
	WebhookURLSecret   string
	WebhookTokenSecret string
}

// Deps are the collaborators shared by the channels.
type Deps struct {
	// Client defaults to the notify node's client; channels never follow
	// redirects regardless.
	Client  *http.Client
	Secrets secret.Source
	Clock   clock.Clock
	// MachineName returns the name people know a machine by, or "" when the
	// id names no resource. Optional: messages then show the id.
	MachineName func(ctx context.Context, id string) string
}

func (d Deps) machine(ctx context.Context, id string) string {
	if d.MachineName != nil {
		if name := d.MachineName(ctx, id); name != "" {
			return name
		}
	}
	return id
}

func (d Deps) notify() notify.Deps { return notify.Deps{Client: d.Client, Secrets: d.Secrets} }

// Build returns the channels cfg configures, in a fixed order, and fails when
// a configured channel cannot work: a webhook secret that is missing or does
// not hold an acceptable URL stops startup instead of failing every send.
func Build(cfg Config, d Deps) ([]security.Channel, error) {
	var out []security.Channel
	if cfg.KonataURL != "" {
		out = append(out, newKonata(cfg.KonataURL, cfg.KonataTokenSecret, d))
	}
	if cfg.WebhookURLSecret != "" {
		w, err := newWebhook(cfg.WebhookURLSecret, cfg.WebhookTokenSecret, d)
		if err != nil {
			return nil, err
		}
		out = append(out, w)
	}
	return out, nil
}

var errNoSecrets = errors.New("secrets are not configured")
