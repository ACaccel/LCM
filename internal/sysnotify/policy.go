package sysnotify

import (
	"context"
	"database/sql"
	"fmt"

	"github.com/ACaccel/lcm/internal/nodes/notify"
)

var _ notify.SystemSender = (*Manager)(nil)

// Notify queues a message a policy sent with the notify node's system
// target. It is not one of the switchable kinds: the policy chose it. The
// node's idempotency key is the notice key, so a retried or recovered node
// queues the message once.
func (m *Manager) Notify(ctx context.Context, n notify.SystemNotice) error {
	text := oneLine(n.Message, maxSummary)
	if title := oneLine(n.Title, 100); title != "" {
		text = oneLine(title+": "+text, maxSummary)
	}
	severity := "info"
	if n.Status == "failed" {
		severity = "warning"
	}
	if n.Key == "" {
		return fmt.Errorf("sysnotify: a policy notice needs a key")
	}
	return m.cfg.DB.Write(ctx, func(tx *sql.Tx) error {
		_, err := m.enqueue(ctx, tx, notice{key: "policy:" + n.Key, kind: KindPolicy, severity: severity, code: "policy", resource: n.Policy, summary: text})
		return err
	})
}
