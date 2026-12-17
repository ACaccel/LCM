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
// message instead of posting another. Only a rise in level starts a new
// message, as a reply to the one before, because an edit notifies nobody.
type konata struct {
	url, tokenSecret string
	deps             Deps
}

func newKonata(url, tokenSecret string, d Deps) *konata {
	return &konata{url: url, tokenSecret: tokenSecret, deps: d}
}

func (*konata) Kind() string { return KindKonata }

// tones maps a notification level to the relay's card colour.
var tones = map[security.Level]string{
	security.LevelUrgent:    notify.ToneDanger,
	security.LevelAttention: notify.ToneWarning,
	security.LevelInfo:      notify.ToneInfo,
	security.LevelResolved:  notify.ToneSuccess,
}

func (k *konata) Send(ctx context.Context, i security.Incident) error {
	n := security.Describe(i)
	level := notify.KonataField{Label: "Level", Value: n.Level.Label()}
	// Which tool saw it and, for a change, what accounts for it.
	origin := []notify.KonataField{{Label: "Detected by", Value: security.Detector(i)}}
	if by := security.ExplainedBy(i); by != "" {
		origin = append(origin, notify.KonataField{Label: "Explained by", Value: by})
	}
	if i.IsSystem() {
		// A system notice has no machine or incident state to show.
		_, err := notify.SendKonata(ctx, k.deps.notify(), k.deps.Clock, k.url, k.tokenSecret, i.ID, notify.KonataMessage{
			Title:       "LCM: " + security.Title(i.Source, i.Fingerprint, i.Service, i.Severity, i.Summary).Message,
			Description: i.Summary, Tone: tones[n.Level], Fields: []notify.KonataField{level}, OccurredAt: i.ObservedAt,
		})
		return err
	}
	// The card reads top down: where and what happened under the title, then
	// the level and what to do.
	where := "Machine " + k.deps.machine(ctx, i.MachineID)
	if i.Service != "" {
		where += ", service " + i.Service
	}
	_, key, parent := i.Thread()
	_, err := notify.SendKonata(ctx, k.deps.notify(), k.deps.Clock, k.url, k.tokenSecret, key, notify.KonataMessage{
		Title:       "LCM security: " + security.Title(i.Source, i.Fingerprint, i.Service, i.Severity, i.Summary).Message,
		Description: where + ". " + n.What, Tone: tones[n.Level],
		Fields:     append(append([]notify.KonataField{level}, origin...), notify.KonataField{Label: "Action", Value: n.Action}),
		ReplyTo:    parent,
		OccurredAt: i.ObservedAt,
	})
	return err
}
