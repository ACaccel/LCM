package channels

import (
	"context"

	"github.com/ACaccel/lcm/internal/nodes/notify"
	"github.com/ACaccel/lcm/internal/security"
)

// KindKonata is the kind of the Konata relay channel.
const KindKonata = "konata"

// konata PUTs one message per incident to a Konata notification route. The
// incident id is the message key, so later revisions and retries edit the
// message instead of posting another.
type konata struct {
	url, tokenSecret string
	deps             Deps
}

func newKonata(url, tokenSecret string, d Deps) *konata {
	return &konata{url: url, tokenSecret: tokenSecret, deps: d}
}

func (*konata) Kind() string { return KindKonata }

func (k *konata) Send(ctx context.Context, i security.Incident) error {
	status := "failed"
	if i.State == "resolved" || i.State == "ended" {
		status = "succeeded"
	}
	if i.IsSystem() {
		// A system notice has no machine or incident state to show.
		_, err := notify.SendKonata(ctx, k.deps.notify(), k.deps.Clock, k.url, k.tokenSecret, i.ID, notify.KonataMessage{
			Title:   "LCM: " + security.Title(i.Source, i.Fingerprint, i.Service, i.Severity, i.Summary).Message,
			Summary: i.Summary, Status: status, OccurredAt: i.ObservedAt,
		})
		return err
	}
	_, err := notify.SendKonata(ctx, k.deps.notify(), k.deps.Clock, k.url, k.tokenSecret, i.ID, notify.KonataMessage{
		Title:   "LCM security: " + security.Title(i.Source, i.Fingerprint, i.Service, i.Severity, i.Summary).Message,
		Summary: i.State + " | Machine " + i.MachineID + " | " + i.Service + " | " + i.Summary,
		Status:  status, OccurredAt: i.ObservedAt,
	})
	return err
}
