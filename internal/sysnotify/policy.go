package sysnotify

import (
	"context"
	"database/sql"
	"fmt"

	"github.com/ACaccel/lcm/internal/nodes/notify"
)

var _ notify.SystemSender = (*Manager)(nil)

// policyCode is the code of every notice: they all come from a policy. It
// follows security.SystemPrefix in the fingerprint the channels see.
const policyCode = "policy"

// Notify queues a message a policy sent with the notify node's system
// target. The node's idempotency key is the notice key, so a retried or
// recovered node queues the message once.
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
		_, err := m.enqueue(ctx, tx, notice{key: "policy:" + n.Key, severity: severity, resource: n.Policy, summary: text})
		return err
	})
}
