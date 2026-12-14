package security

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
)

// Channel is one notification destination. Kinds are short lowercase names
// ("konata", "webhook") shown to operators and used in failure text.
//
// Delivery is at-least-once per channel: a retry sends every channel again,
// including those that already accepted the same incident revision, so Send
// must be safe to repeat. Use Incident.ID (with Revision) as the stable key
// the destination can deduplicate on, never a per-attempt value. Errors must
// not contain secrets, URLs or remote response text; they are only counted
// and the failing kinds are recorded.
type Channel interface {
	Kind() string
	Send(context.Context, Incident) error
}

// IsTest reports whether the incident is an operator-requested notification
// test, so channels can mark it for receivers.
func (i Incident) IsTest() bool { return strings.HasPrefix(i.Fingerprint, "notification-test:") }

// ChannelKinds lists the kinds of the configured channels in order.
func (m *Manager) ChannelKinds() []string {
	kinds := make([]string, 0, len(m.cfg.Channels))
	for _, c := range m.cfg.Channels {
		kinds = append(kinds, c.Kind())
	}
	return kinds
}

func validateChannels(channels []Channel) error {
	seen := map[string]bool{}
	for _, c := range channels {
		if c == nil || c.Kind() == "" {
			return errors.New("security: a channel needs a kind")
		}
		if seen[c.Kind()] {
			return fmt.Errorf("security: duplicate %s channel", c.Kind())
		}
		seen[c.Kind()] = true
	}
	return nil
}

// sendAll sends the incident to every configured channel.
func (m *Manager) sendAll(ctx context.Context, i Incident) error {
	return SendAll(ctx, m.cfg.Channels, i)
}

// SendAll sends the incident to every channel concurrently, so one slow
// destination does not delay the others. The error names the failing kinds
// and nothing else. System notifications use it too: they travel through the
// same channels as security incidents.
func SendAll(ctx context.Context, channels []Channel, i Incident) error {
	var mu sync.Mutex
	var failed []string
	var wg sync.WaitGroup
	for _, c := range channels {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if err := c.Send(ctx, i); err != nil {
				mu.Lock()
				failed = append(failed, c.Kind())
				mu.Unlock()
			}
		}()
	}
	wg.Wait()
	if len(failed) == 0 {
		return nil
	}
	slices.Sort(failed)
	return &DeliveryError{Failed: failed}
}

// DeliveryError reports the channels that did not accept an incident.
type DeliveryError struct{ Failed []string }

func (e *DeliveryError) Error() string {
	return "delivery failed on " + strings.Join(e.Failed, ", ")
}
