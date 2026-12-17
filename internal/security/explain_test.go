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
	type row struct {
		source, fingerprint, severity, summary string
		level                                  Level
		want                                   []string
	}
	cases := []row{
		{"auditd", "change:cron", "warning", change("cron", "other", "unset", "0", "yes"), LevelUrgent,
			[]string{"Scheduled jobs", "1000 audit records", "background system process", "as root", "Check now", "ausearch -i -k wssec_cron"}},
		{"auditd", "change:accounts", "warning", change("accounts", "other", "4294967294", "4294967294", "no"), LevelUrgent,
			[]string{"change attempts that failed", "login session of UID 4294967294", "running as UID 4294967294"}},
		{"auditd", "change:sudoers", "warning", change("sudoers", "package", "unset", "0", "yes"), LevelInfo,
			[]string{"all made by the system package manager (dpkg)", "background system process", "/var/log/apt/history.log"}},
		{"auditd", "change:cron", "warning", strings.Replace(change("cron", "other", "unset", "0", "yes"), "minute;", "minute, packageManager=400;", 1), LevelAttention,
			[]string{"not by LCM's deploy helper", "package manager (dpkg) made 400 of them", "The other records: sudo ausearch"}},
		{"auditd", "change:deploy:lcm", "warning", change("deploy", "lcm", "unset", "0", "yes"), LevelInfo, []string{"LCM's own work"}},
		{"aide", "aide", "warning", "AIDE result=changed additionsDetected=True removalsDetected=False changesDetected=True", LevelAttention,
			[]string{"files added, modified since the accepted baseline", "accept a new baseline"}},
		{"aide", "aide", "critical", "AIDE result=error", LevelUrgent, []string{"could not complete"}},
		{"aide", "aide", "warning", "AIDE result=baseline-missing", LevelAttention, []string{"no accepted baseline"}},
		{"aide", "aide", "info", "AIDE result=clean", LevelInfo, []string{"found no changes"}},
		{"aide", "integrity", "warning", "AIDE result=changed; additionsDetected=True, removalsDetected=False, changesDetected=True; unexplained=3; explained: same=1, lcm=1, package=2; paths=/etc/app/env,/etc/app/env.bak; review protected local report; baseline not updated.", LevelAttention,
			[]string{"3 change(s) that no LCM deployment and no package update explains: /etc/app/env, /etc/app/env.bak.", "accept a new baseline"}},
		{"aide", "accepted", "info", "AIDE result=accepted; unexplained=0; explained: same=1, lcm=1, package=2; paths=lcm:/usr/local/bin/lcm; baseline advanced.", LevelInfo,
			[]string{"updated its baseline"}},
		{"aide", "explained", "info", "AIDE result=explained; unexplained=0; explained: same=1, lcm=0, package=0; baseline not updated.", LevelInfo,
			[]string{"The baseline was not updated"}},
		{"collector", "audit:loss", "warning", "x", LevelUrgent, []string{"dropped audit records"}},
		{"collector", "audit:disabled", "critical", "x", LevelUrgent, []string{"not recorded", "lcm host apply"}},
		{"collector", "audit:backlog", "warning", "x", LevelAttention, []string{"80% full"}},
		{"collector", "queue:loss", "warning", "x", LevelAttention, []string{"missing from LCM"}},
		{"collector", "notification-test:abc", "info", "[TEST] x", LevelInfo, []string{"notification test", "Nothing happened"}},
		{"nginx", "server-error:web:api", "info", "Nginx server-error: service=web, category=api, records=12 in one minute", LevelAttention, []string{"12 api requests of web got a server error"}},
		{"nginx", "limit-observation:auth", "info", "records=3 in one minute", LevelInfo, []string{"3 auth requests went over the rate limit", "nothing was blocked"}},
		{"machine", "resource-pressure", "warning", "Machine resource pressure: memory 97%", LevelAttention, []string{"memory 97%"}},
		{"machine", "observation-gap", "warning", "x", LevelAttention, []string{"no fresh observations"}},
		{"service", "observation-gap", "warning", "x", LevelAttention, []string{"Health observations of web are missing"}},
	}
	for kind := range collectorKinds {
		c := row{"collector", kind + ":audit-status", "warning", "raw collector text", LevelAttention, []string{"audit-status"}}
		if Classify(c.source, c.fingerprint, c.severity) == TierRecord {
			c.level = LevelInfo
		}
		cases = append(cases, c)
	}
	for _, c := range cases {
		i := Incident{Source: c.source, Fingerprint: c.fingerprint, Severity: c.severity, Summary: c.summary, Service: "web", State: "firing"}
		got := Explain(i)
		if n := Describe(i); n.Level != c.level || n.Action == "" {
			t.Errorf("%s %s: level %q, action %q", c.source, c.fingerprint, n.Level, n.Action)
		}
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

func TestDescribeLevelsFollowWhoMadeAChange(t *testing.T) {
	change := func(category, fields string) Incident {
		return Incident{Source: "auditd", Fingerprint: "change:" + category, Severity: "warning", State: "firing",
			Summary: "Sensitive change: category=" + category + ", " + fields + ", records=2 in one minute; details"}
	}
	for name, c := range map[string]struct {
		i    Incident
		want Level
	}{
		"a person changed sudo rules":            {change("sudoers", "origin=other, loginUid=1000, effectiveUid=0, result=yes"), LevelUrgent},
		"a background process changed accounts":  {change("accounts", "origin=other, loginUid=unset, effectiveUid=0, result=yes"), LevelUrgent},
		"an unattended package update":           {change("sudoers", "origin=package, loginUid=unset, effectiveUid=0, result=yes"), LevelInfo},
		"a package an administrator installed":   {change("sudoers", "origin=package, loginUid=1000, effectiveUid=0, result=yes"), LevelAttention},
		"a self-deploy outside the helper":       {change("deploy", "origin=other, loginUid=unset, effectiveUid=0, result=yes"), LevelAttention},
		"systemd links":                          {change("systemd", "origin=other, loginUid=1000, effectiveUid=0, result=yes"), LevelAttention},
		"a login rule changed":                   {change("auth", "origin=other, loginUid=1000, effectiveUid=0, result=yes"), LevelUrgent},
		"a firewall file changed":                {change("firewall", "origin=other, loginUid=1000, effectiveUid=0, result=yes"), LevelAttention},
		"a host command with write records":      {Incident{Source: "auditd", Fingerprint: "change:sudoers:recorded", Severity: "warning", State: "firing", Summary: "Sensitive change: category=sudoers, origin=recorded, loginUid=1000, effectiveUid=0, result=yes, records=2 in one minute; details"}, LevelInfo},
		"the audit probe":                        {Incident{Source: "auditd", Fingerprint: "change:probe", Severity: "info", State: "firing"}, LevelInfo},
		"an audit condition without a category":  {Incident{Source: "auditd", Fingerprint: "something-new", Severity: "warning", State: "firing", Summary: "x"}, LevelAttention},
		"a critical report of a known condition": {Incident{Source: "machine", Fingerprint: "resource-pressure", Severity: "critical", State: "firing"}, LevelUrgent},
		"a system notice about a failure":        {Incident{Source: "lcm", Fingerprint: SystemPrefix + "policy", Severity: "warning", State: "firing", Summary: "x"}, LevelAttention},
		"a system notice for information":        {Incident{Source: "lcm", Fingerprint: SystemPrefix + "policy", Severity: "info", State: "firing", Summary: "x"}, LevelInfo},
	} {
		if got := Describe(c.i).Level; got != c.want {
			t.Errorf("%s: %q, want %q", name, got, c.want)
		}
	}
}

func TestExplainStatesRecoveryAndKeepsUnknownSummaries(t *testing.T) {
	i := Incident{Source: "collector", Fingerprint: "stale:aide-status", State: "resolved", Summary: "x"}
	if got := Explain(i); !strings.HasPrefix(got, "Recovered: ") || strings.Contains(got, "Check the") || Describe(i).Level != LevelResolved {
		t.Errorf("resolved: %q", got)
	}
	i.State = "ended"
	if got := Explain(i); !strings.HasPrefix(got, "Ended: ") {
		t.Errorf("ended: %q", got)
	}
	if got := Explain(Incident{Source: "future", Fingerprint: "new", State: "firing", Summary: "Something new"}); got != "Something new Look at this incident in the LCM console when convenient." {
		t.Errorf("unknown source: %q", got)
	}
	if got := Explain(Incident{Source: "collector", Fingerprint: "novel:input", State: "firing", Summary: "A new collector condition"}); got != "A new collector condition Look at this incident in the LCM console when convenient." {
		t.Errorf("unknown collector kind: %q", got)
	}
}

func TestDetectorAndExplanationNameTheToolAndTheEvidence(t *testing.T) {
	audit := func(fingerprint, origin string) Incident {
		return Incident{Source: "auditd", Fingerprint: fingerprint, Severity: "warning", State: "firing",
			Summary: "Sensitive change: category=deploy, origin=" + origin + ", loginUid=unset, effectiveUid=0, result=yes, records=2 in one minute; details"}
	}
	aide := func(result string) Incident {
		return Incident{Source: "aide", Fingerprint: "integrity", Severity: "warning", State: "firing", Summary: "AIDE result=" + result + "; unexplained=1;"}
	}
	for name, c := range map[string]struct {
		i                   Incident
		detector, explained string
	}{
		"the helper's own process": {audit("change:deploy:lcm", "lcm"), "auditd", "deploy helper"},
		"write records":            {audit("change:deploy:recorded", "recorded"), "auditd", "Write records"},
		"the package manager":      {audit("change:deploy", "package"), "auditd", "package manager"},
		"nobody":                   {audit("change:deploy", "other"), "auditd", "Nothing"},
		"the probe":                {Incident{Source: "auditd", Fingerprint: "change:probe"}, "auditd", ""},
		"an accepted baseline":     {aide("accepted"), "AIDE", "package database"},
		"unexplained differences":  {aide("changed"), "AIDE", "Nothing"},
		"a failed check":           {aide("error"), "AIDE", ""},
		"traffic":                  {Incident{Source: "nginx", Fingerprint: "errors:web"}, "Nginx", ""},
	} {
		if got := Detector(c.i); !strings.Contains(got, c.detector) {
			t.Errorf("%s: detector %q", name, got)
		}
		if got := ExplainedBy(c.i); (c.explained == "") != (got == "") || !strings.Contains(got, c.explained) {
			t.Errorf("%s: explained by %q", name, got)
		}
	}
}
