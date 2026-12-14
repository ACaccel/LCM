package security

import (
	"strings"

	"github.com/ACaccel/lcm/internal/message"
)

// SystemPrefix starts the fingerprint of a system notification. System
// notifications (internal/sysnotify) are not security incidents, but they are
// delivered to the same channels as Incident values, so a channel tells them
// apart by this marker and words them accordingly.
const SystemPrefix = "system:"

// IsSystem reports whether the incident carries a system notification.
func (i Incident) IsSystem() bool { return strings.HasPrefix(i.Fingerprint, SystemPrefix) }

// SystemCode is the code that follows SystemPrefix in a fingerprint, such as
// "run.failed".
func (i Incident) SystemCode() string { return strings.TrimPrefix(i.Fingerprint, SystemPrefix) }

// systemTitles are the English titles of the system notifications; %s is the
// policy, service or machine they concern.
var systemTitles = map[string]string{
	"run.failed":      "Policy run failed: %s",
	"run.interrupted": "Policy run interrupted: %s",
	"health.down":     "%s is down",
	"health.up":       "%s is no longer down",
	"backup.failed":   "Backup of %s failed",
	"deploy.failed":   "Deployment of %s failed",
	"deploy.reverted": "%s was rolled back to its previous version",
	"policy":          "Policy notification: %s",
	"settings":        "System notifications were turned off",
}

// SystemTitle is the translatable title of a system notification for the
// named policy, service or machine.
func SystemTitle(code, name string) message.Message {
	text, ok := systemTitles[code]
	if !ok {
		return message.Text(name)
	}
	return message.New("system."+code, strings.Replace(text, "%s", name, 1), "name", name)
}
