package security

import (
	"strings"
	"testing"
)

// The Konata relay accepts 500 characters; the channel adds the machine and
// service in front.
const explainBudget = 420

func TestExplainSaysWhatHappenedForEveryKnownCondition(t *testing.T) {
	change := func(category, origin, login, euid, result string) string {
		return "Sensitive change: category=" + category + ", origin=" + origin + ", loginUid=" + login + ", effectiveUid=" + euid +
			", result=" + result + ", records=1000 in one minute; details remain in protected local audit log."
	}
	cases := []struct {
		source, fingerprint, severity, summary string
		want                                   []string
	}{
		{"auditd", "change:cron", "warning", change("cron", "other", "unset", "0", "yes"),
			[]string{"Scheduled jobs", "1000 audit records", "background system process", "as root", "package update", "ausearch -i -k wssec_cron"}},
		{"auditd", "change:accounts", "warning", change("accounts", "other", "4294967294", "4294967294", "no"),
			[]string{"change attempts that failed", "login session of UID 4294967294", "running as UID 4294967294"}},
		{"auditd", "change:sudoers", "warning", change("sudoers", "package", "unset", "0", "yes"),
			[]string{"all made by the system package manager (dpkg)", "background system process", "/var/log/apt/history.log"}},
		{"auditd", "change:cron", "warning", strings.Replace(change("cron", "other", "unset", "0", "yes"), "minute;", "minute, packageManager=400;", 1),
			[]string{"not by LCM's deploy helper", "package manager (dpkg) made 400 of them", "ausearch"}},
		{"auditd", "change:deploy:lcm", "warning", change("deploy", "lcm", "unset", "0", "yes"), []string{"LCM's own work"}},
		{"aide", "aide", "warning", "AIDE result=changed additionsDetected=True removalsDetected=False changesDetected=True",
			[]string{"files added, modified since the accepted baseline", "accept a new baseline"}},
		{"aide", "aide", "critical", "AIDE result=error", []string{"could not complete"}},
		{"aide", "aide", "warning", "AIDE result=baseline-missing", []string{"no accepted baseline"}},
		{"aide", "aide", "info", "AIDE result=clean", []string{"found no changes"}},
		{"collector", "audit:loss", "warning", "x", []string{"dropped audit records"}},
		{"collector", "audit:disabled", "critical", "x", []string{"not recorded", "lcm host apply"}},
		{"collector", "audit:backlog", "warning", "x", []string{"80% full"}},
		{"collector", "queue:loss", "warning", "x", []string{"missing from LCM"}},
		{"collector", "notification-test:abc", "info", "[TEST] x", []string{"notification test", "Nothing happened"}},
		{"nginx", "server-error:web:api", "info", "Nginx server-error: service=web, category=api, records=12 in one minute", []string{"12 api requests of web got a server error"}},
		{"nginx", "limit-observation:auth", "info", "records=3 in one minute", []string{"3 auth requests went over the rate limit", "nothing was blocked"}},
		{"machine", "resource-pressure", "warning", "Machine resource pressure: memory 97%", []string{"memory 97%"}},
		{"machine", "observation-gap", "warning", "x", []string{"no fresh observations"}},
		{"service", "observation-gap", "warning", "x", []string{"Health observations of web are missing"}},
	}
	for kind := range collectorKinds {
		cases = append(cases, struct {
			source, fingerprint, severity, summary string
			want                                   []string
		}{"collector", kind + ":audit-status", "warning", "raw collector text", []string{"audit-status"}})
	}
	for _, c := range cases {
		got := Explain(Incident{Source: c.source, Fingerprint: c.fingerprint, Severity: c.severity, Summary: c.summary, Service: "web", State: "firing"})
		for _, w := range c.want {
			if !strings.Contains(got, w) {
				t.Errorf("%s %s: %q lacks %q", c.source, c.fingerprint, got, w)
			}
		}
		if strings.Contains(got, "raw collector text") || strings.Contains(got, "loginUid=") {
			t.Errorf("%s %s: raw summary in %q", c.source, c.fingerprint, got)
		}
		if len(got) > explainBudget {
			t.Errorf("%s %s: %d characters", c.source, c.fingerprint, len(got))
		}
	}
}

func TestExplainStatesRecoveryAndKeepsUnknownSummaries(t *testing.T) {
	i := Incident{Source: "collector", Fingerprint: "stale:aide-status", State: "resolved", Summary: "x"}
	if got := Explain(i); !strings.HasPrefix(got, "Recovered: ") || strings.Contains(got, "Check the") {
		t.Errorf("resolved: %q", got)
	}
	i.State = "ended"
	if got := Explain(i); !strings.HasPrefix(got, "Ended: ") {
		t.Errorf("ended: %q", got)
	}
	if got := Explain(Incident{Source: "future", Fingerprint: "new", State: "firing", Summary: "Something new"}); got != "Something new" {
		t.Errorf("unknown source: %q", got)
	}
	if got := Explain(Incident{Source: "collector", Fingerprint: "novel:input", State: "firing", Summary: "A new collector condition"}); got != "A new collector condition" {
		t.Errorf("unknown collector kind: %q", got)
	}
}
