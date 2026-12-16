package security

import (
	"strings"
)

// watched names what each audited category covers, with the default paths
// of the security component's audit rules.
var watched = map[string]string{
	"accounts": "Account files (/etc/passwd, /etc/group, /etc/shadow, /etc/gshadow)",
	"ssh":      "The ssh configuration (/etc/ssh)",
	"sudoers":  "The sudo rules (/etc/sudoers, /etc/sudoers.d)",
	"cron":     "Scheduled jobs (/etc/crontab, /etc/cron.*, user crontabs)",
	"systemd":  "systemd units (/etc/systemd)",
	"deploy":   "LCM's program, host configuration or a service's deploy directory",
	"nginx":    "The Nginx configuration (/etc/nginx)",
	"probe":    "The audit test file",
}

// collectorGaps explain the collector's condition kinds; %s is the input.
var collectorGaps = map[string]string{
	"backlog":  "The security collector is behind reading %s, so incidents from it arrive late.",
	"stale":    "The %s report was not refreshed on time; the check that writes it may have stopped.",
	"missing":  "The %s report is missing or invalid; the check that writes it may have stopped.",
	"input":    "The security collector cannot find its input %s, so nothing from it is observed.",
	"read":     "The security collector could not read %s, so nothing from it is observed.",
	"truncate": "The input %s was truncated while being read; some records were skipped.",
	"rotation": "Some %s records were missed during a log rotation.",
	"oversize": "Oversized %s records were skipped.",
	"partial":  "Incomplete %s records were skipped.",
	"capacity": "More %s activity arrived than the collector summarizes in a minute; the excess was not counted.",
	"parse":    "Malformed %s records were discarded.",
	"traffic":  "Some traffic metrics could not be recorded (%s).",
}

// Explain is the plain-language text of an incident for notification
// channels: what was observed and, while it is open, how to judge it and
// what to check. It reads only the detector's sanitized summary, so it adds
// no detail the incident does not already carry.
func Explain(i Incident) string {
	what, action := explain(i)
	switch i.State {
	case "resolved":
		return "Recovered: this is no longer reported. " + what
	case "ended":
		return "Ended: no new report for 24 hours. " + what
	}
	return strings.TrimSpace(what + " " + action)
}

func explain(i Incident) (what, action string) {
	if i.IsTest() {
		return "This is a notification test requested from the console. Nothing happened on the machine.", ""
	}
	switch i.Source {
	case "auditd":
		return explainChange(i)
	case "aide":
		return explainAIDE(i)
	case "collector":
		return explainCollector(i)
	case "nginx":
		return explainNginx(i)
	case "machine":
		if i.Fingerprint == "resource-pressure" {
			if _, reasons, ok := strings.Cut(i.Summary, ": "); ok {
				return "The machine is under resource pressure: " + reasons + ".",
					"Find what is using the resource. LCM blocks nothing on its own."
			}
			return "The machine is under resource pressure.", "Find what is using the resource. LCM blocks nothing on its own."
		}
		return "LCM has no fresh observations of the machine, so its resource state is unknown.",
			"Check that the machine is up and, for a remote machine, that its agent reaches LCM."
	case "service":
		if i.Fingerprint == "observation-gap" {
			return "Health observations of " + i.Service + " are missing.", "Check the service's health checks."
		}
	}
	return i.Summary, ""
}

func explainChange(i Incident) (string, string) {
	m := changeFingerprint.FindStringSubmatch(i.Fingerprint)
	if m == nil {
		return i.Summary, ""
	}
	f := map[string]string{"loginUid": "unset", "effectiveUid": "unknown", "records": "1", "result": "unknown"}
	for _, s := range summaryField.FindAllStringSubmatch(i.Summary, -1) {
		f[s[1]] = s[2]
	}
	subject, ok := watched[m[1]]
	if !ok {
		subject = "Watched files (" + m[1] + ")"
	}
	records := f["records"] + " audit records"
	if f["records"] == "1" {
		records = "1 audit record"
	}
	if m[2] != "" {
		return subject + " changed while LCM's deploy helper was deploying (" + records + " in one minute). This is LCM's own work.", ""
	}
	verb := " changed"
	if f["result"] == "no" {
		verb = " had change attempts that failed"
	}
	who := "a background system process (no login session)"
	if f["loginUid"] != "unset" {
		who = "the login session of UID " + f["loginUid"]
	}
	switch f["effectiveUid"] {
	case "0":
		who += " running as root"
	case "unknown":
	default:
		who += " running as UID " + f["effectiveUid"]
	}
	if f["origin"] == "package" {
		return subject + verb + ": " + records + " in one minute, all made by the system package manager (dpkg), started by " + who + ".",
			"A package installation or update does this, such as the daily unattended upgrade; " +
				"/var/log/apt/history.log on the machine names the package. Act only if you expected no update."
	}
	what := subject + verb + ": " + records + " in one minute, made by " + who + ", not by LCM's deploy helper."
	if n := f["packageManager"]; n != "" {
		what += " The package manager (dpkg) made " + n + " of them."
	}
	action := "Expected after a system package update or your own administration. " +
		"If you cannot account for it, read the records on the machine: sudo ausearch -i -k wssec_" + m[1]
	return what, action
}

func explainAIDE(i Incident) (string, string) {
	result := ""
	if r := aideResult.FindStringSubmatch(i.Summary); r != nil {
		result = r[1]
	}
	const baseline = "see \"AIDE baseline\" in docs/host-components.md"
	switch {
	case result == "error":
		return "The file integrity check (AIDE) could not complete, so file changes are not being verified.",
			"Read the check's log on the machine and run it again."
	case result == "baseline-missing":
		return "The file integrity check (AIDE) has no accepted baseline, so it cannot detect file changes.",
			"Review the host and accept a baseline as root (" + baseline + ")."
	case i.Severity == "info":
		return "The file integrity check (AIDE) found no changes.", ""
	}
	var kinds []string
	for _, k := range [][2]string{{"additionsDetected", "added"}, {"removalsDetected", "removed"}, {"changesDetected", "modified"}} {
		if strings.Contains(i.Summary, k[0]+"=True") {
			kinds = append(kinds, k[1])
		}
	}
	found := "files that differ from"
	if len(kinds) > 0 {
		found = "files " + strings.Join(kinds, ", ") + " since"
	}
	return "The file integrity check (AIDE) found " + found + " the accepted baseline.",
		"This is expected after package updates or \"lcm host apply\". Review the report on the machine; " +
			"when every change is accounted for, accept a new baseline (" + baseline + ")."
}

func explainCollector(i Incident) (string, string) {
	const collector = "Check the security collector's service on the machine."
	switch i.Fingerprint {
	case "audit:loss":
		return "The kernel dropped audit records, so changes to watched files may be missing from the audit log.",
			"A burst of file activity, such as a large deployment, can cause this. If it repeats without one, investigate the machine."
	case "audit:disabled":
		return "Kernel auditing is off or LCM's audit rules are not loaded, so changes to watched files are not recorded.",
			"Run \"sudo lcm host apply\" to restore the rules. If nobody turned auditing off, treat it as suspicious."
	case "audit:backlog":
		return "The kernel audit queue is at least 80% full; audit records will be lost if it fills.",
			"Look for a process that writes watched files at a high rate."
	case "queue:loss":
		return "The security collector discarded summaries it could not deliver to LCM in time, so those events are missing from LCM.",
			"Check that the collector reaches LCM; the full records stay in the machine's audit log."
	}
	kind, input, _ := strings.Cut(i.Fingerprint, ":")
	text, ok := collectorGaps[kind]
	if !ok {
		return i.Summary, ""
	}
	what := strings.Replace(text, "%s", input, 1)
	if Classify(i.Source, i.Fingerprint, i.Severity) == TierRecord {
		// One-shot gaps are over when they are reported.
		return what, "Nothing to do unless it keeps recurring."
	}
	return what, collector
}

func explainNginx(i Incident) (string, string) {
	reason, rest, _ := strings.Cut(i.Fingerprint, ":")
	route, svc := rest, ""
	if a, b, ok := strings.Cut(rest, ":"); ok {
		svc, route = a, b
	}
	where := route + " requests"
	if svc != "" {
		where += " of " + svc
	}
	count := "Several"
	if m := nginxRecords.FindStringSubmatch(i.Summary); m != nil {
		count = m[1]
	}
	if reason == "server-error" {
		return count + " " + where + " got a server error (5xx) within one minute.", "Check the service's health and logs."
	}
	return count + " " + where + " went over the rate limit within one minute. This is an observation only: nothing was blocked, and it is not proof of an attack.", ""
}
