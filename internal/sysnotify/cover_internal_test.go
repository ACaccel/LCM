package sysnotify

import (
	"testing"

	"github.com/ACaccel/lcm/internal/trigger"
)

func TestCoversHealthDown(t *testing.T) {
	labels := map[string]string{"tier": "prod"}
	for _, tc := range []struct {
		name string
		p    trigger.SignalProps
		want bool
	}{
		{"named resource, health", trigger.SignalProps{Kinds: []string{"health.changed"}, Resources: []string{"api"}, Statuses: []string{"down"}}, true},
		{"every resource", trigger.SignalProps{Kinds: []string{"health.changed"}, Statuses: []string{"down"}}, true},
		{"by type", trigger.SignalProps{Types: []string{"service"}}, true},
		{"by label", trigger.SignalProps{Kinds: []string{"health.changed"}, Labels: map[string]string{"tier": "prod"}}, true},
		{"another resource", trigger.SignalProps{Kinds: []string{"health.changed"}, Resources: []string{"web"}}, false},
		{"another kind", trigger.SignalProps{Kinds: []string{"check.changed"}, Resources: []string{"api"}}, false},
		{"recovery only", trigger.SignalProps{Kinds: []string{"health.changed"}, Resources: []string{"api"}, Statuses: []string{"healthy"}}, false},
		{"another type", trigger.SignalProps{Types: []string{"machine"}}, false},
		{"another label", trigger.SignalProps{Kinds: []string{"health.changed"}, Labels: map[string]string{"tier": "dev"}}, false},
		{"warnings only", trigger.SignalProps{Kinds: []string{"health.changed"}, Severities: []string{"warning"}}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := coversHealthDown(tc.p, "api", "service", labels); got != tc.want {
				t.Errorf("covers = %v, want %v", got, tc.want)
			}
		})
	}
}
