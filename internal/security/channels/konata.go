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
	n := security.Describe(i)
	if i.IsSystem() {
		// A system notice has no machine or incident state to show.
		_, err := notify.SendKonata(ctx, k.deps.notify(), k.deps.Clock, k.url, k.tokenSecret, i.ID, notify.KonataMessage{
			Title:   "LCM: " + security.Title(i.Source, i.Fingerprint, i.Service, i.Severity, i.Summary).Message,
			Summary: i.Summary, Status: status, Level: string(n.Level), OccurredAt: i.ObservedAt,
		})
		return err
	}
	// The card reads top down: where and what happened under the title, then
	// the level and, as the summary, what to do.
	where := "Machine " + k.deps.machine(ctx, i.MachineID)
	if i.Service != "" {
		where += ", service " + i.Service
	}
	_, err := notify.SendKonata(ctx, k.deps.notify(), k.deps.Clock, k.url, k.tokenSecret, i.ID, notify.KonataMessage{
		Title:       "LCM security: " + security.Title(i.Source, i.Fingerprint, i.Service, i.Severity, i.Summary).Message,
		Description: where + ". " + n.What, Summary: n.Action,
		Status: status, Level: string(n.Level), OccurredAt: i.ObservedAt,
	})
	return err
}
