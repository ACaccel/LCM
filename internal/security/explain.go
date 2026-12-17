package security

import (
	"fmt"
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
	"deploy":   "LCM's program, host configuration or a service's configuration directory",
	"nginx":    "The Nginx configuration (/etc/nginx)",
	"auth":     "Login rules and the library loader (/etc/pam.d, /etc/security, /etc/ld.so.*)",
	"packages": "Package sources and package manager settings (/etc/apt)",
	"login":    "Login scripts (/etc/profile, /etc/environment, shell startup files)",
	"firewall": "The firewall's fixed rules (/etc/ufw)",
	"code":     "A deployed service's release directory (/opt/<service>)",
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

// Level says what a notification asks of its reader. It is derived from
// what the detector reported, like the tier, but answers another question:
// the tier decides whether an incident notifies, the level how urgently the
// reader should act on a notification that was sent.
type Level string

const (
	// LevelUrgent asks for action now: protection failed, or a change to
	// accounts, ssh, sudo rules or scheduled jobs that nothing explains.
	LevelUrgent Level = "urgent"
	// LevelAttention asks for a look when convenient: usually expected, but
	// only the reader can confirm it or do the routine follow-up.
	LevelAttention Level = "attention"
	// LevelInfo asks for nothing: the cause is known.
	LevelInfo Level = "info"
	// LevelResolved reports that an earlier condition is over.
	LevelResolved Level = "resolved"
)

// Label is the level in words, for a channel that shows text rather than
// the level's name.
func (l Level) Label() string {
	switch l {
	case LevelUrgent:
		return "Act now"
	case LevelAttention:
		return "Check when you can"
	case LevelResolved:
		return "Resolved"
	default:
		return "For your information"
	}
}

// levelRank orders the levels that ask something of the reader. A resolved
// notification has no rank: it never counts as a rise.
var levelRank = map[Level]int{LevelInfo: 1, LevelAttention: 2, LevelUrgent: 3}

// Thread names the message this notification belongs to, for a channel that
// keeps one message per incident and edits it. Edits notify nobody, so a
// notification whose level is higher than the last delivered one starts a
// new message: n counts those rises, key is the message's stable key and
// parent the key of the message it follows, empty for the first. Until the
// delivery is recorded the result does not change, so a retry reuses the key.
func (i Incident) Thread() (n int, key, parent string) {
	n = i.NotifiedThread
	if was := levelRank[i.NotifiedLevel]; was > 0 && levelRank[Describe(i).Level] > was {
		n++
	}
	if n == 0 {
		return 0, i.ID, ""
	}
	if n == 1 {
		return n, i.ID + ".e1", i.ID
	}
	return n, fmt.Sprintf("%s.e%d", i.ID, n), fmt.Sprintf("%s.e%d", i.ID, n-1)
}

// Notice is the plain-language reading of an incident for notification
// channels: how urgent it is, what was observed and what the reader should
// do. It reads only the detector's sanitized summary, so it adds no detail
// the incident does not already carry.
type Notice struct {
	Level  Level
	What   string
	Action string
}

const noAction = "No action needed."

// detectors names the monitoring layer behind each incident source, so that
// a reader can tell which tool saw something.
var detectors = map[string]string{
	"auditd":    "auditd (kernel audit log, at the time of the change)",
	"aide":      "AIDE (daily file integrity check)",
	"nginx":     "Nginx access log",
	"collector": "LCM security collector (its own health)",
	"machine":   "LCM machine observation",
	"service":   "LCM service health checks",
	"lcm":       "LCM server",
}

// Detector returns the monitoring layer that reported an incident.
func Detector(i Incident) string {
	if d, ok := detectors[i.Source]; ok {
		return d
	}
	return i.Source
}

// ExplainedBy returns what accounts for a change that auditd or AIDE
// reported, "Nothing" when nothing does, and "" for incidents that are not
// about a change.
func ExplainedBy(i Incident) string {
	switch i.Source {
	case "auditd":
		m := changeFingerprint.FindStringSubmatch(i.Fingerprint)
		switch {
		case m == nil || m[1] == "probe":
			return ""
		case m[2] == ":lcm":
			return "LCM's deploy helper made the change (process attribution)"
		case m[2] == ":recorded":
			return "Write records of LCM's root programs"
		case strings.Contains(i.Summary, "origin=package,"):
			return "The system package manager (dpkg) made the change"
		}
		return "Nothing"
	case "aide":
		r := aideResult.FindStringSubmatch(i.Summary)
		switch {
		case r == nil:
			return ""
		case r[1] == "accepted" || r[1] == "explained":
			return "Write records of LCM's root programs and the package database"
		case r[1] == "changed":
			return "Nothing"
		}
	}
	return ""
}

// Describe returns the notice of an incident in its current state.
func Describe(i Incident) Notice {
	n := describe(i)
	switch i.State {
	case "resolved":
		return Notice{LevelResolved, "Recovered: this is no longer reported. " + n.What, noAction}
	case "ended":
		return Notice{LevelResolved, "Ended: no new report for 24 hours. " + n.What, noAction}
	}
	if i.Severity == "critical" && !i.IsTest() {
		n.Level = LevelUrgent
	}
	if n.Action == "" {
		// A condition without its own advice still says what to do.
		switch n.Level {
		case LevelUrgent:
			n.Action = "Look at this incident in the LCM console now."
		case LevelAttention:
			n.Action = "Look at this incident in the LCM console when convenient."
		default:
			n.Action = noAction
		}
	}
	return n
}

// Explain is the notice as one text: what was observed, then what to do.
func Explain(i Incident) string {
	n := Describe(i)
	return strings.TrimSpace(n.What + " " + n.Action)
}

// bySeverity is the level of a condition this server has no text for.
func bySeverity(i Incident) Level {
	switch i.Severity {
	case "critical":
		return LevelUrgent
	case "info":
		return LevelInfo
	}
	return LevelAttention
}

func describe(i Incident) Notice {
	if i.IsTest() {
		return Notice{LevelInfo, "This is a notification test requested from the console. Nothing happened on the machine.", ""}
	}
	switch i.Source {
	case "auditd":
		return describeChange(i)
	case "aide":
		return describeAIDE(i)
	case "collector":
		return describeCollector(i)
	case "nginx":
		return describeNginx(i)
	case "machine":
		if i.Fingerprint == "resource-pressure" {
			what := "The machine is under resource pressure."
			if _, reasons, ok := strings.Cut(i.Summary, ": "); ok {
				what = "The machine is under resource pressure: " + reasons + "."
			}
			return Notice{LevelAttention, what, "Find what is using the resource. LCM blocks nothing on its own."}
		}
		return Notice{LevelAttention, "LCM has no fresh observations of the machine, so its resource state is unknown.",
			"Check that the machine is up and, for a remote machine, that its agent reaches LCM."}
	case "service":
		if i.Fingerprint == "observation-gap" {
			return Notice{LevelAttention, "Health observations of " + i.Service + " are missing.", "Check the service's health checks."}
		}
	}
	return Notice{bySeverity(i), i.Summary, ""}
}

// unexplained are the categories whose change asks for action now unless
// the package manager took part: nothing else changes them routinely.
var unexplained = map[string]bool{"accounts": true, "ssh": true, "sudoers": true, "cron": true, "auth": true}

func describeChange(i Incident) Notice {
	m := changeFingerprint.FindStringSubmatch(i.Fingerprint)
	if m == nil {
		return Notice{bySeverity(i), i.Summary, ""}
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
	if m[2] == ":recorded" {
		return Notice{LevelInfo, subject + " changed, and each changed path has a write record of one of LCM's root programs from that time (" + records + " in one minute).",
			noAction + " This is LCM's own work; the next integrity check compares the content with the records."}
	}
	if m[2] != "" {
		return Notice{LevelInfo, subject + " changed while LCM's deploy helper was deploying (" + records + " in one minute).",
			noAction + " This is LCM's own work."}
	}
	verb := " changed"
	if f["result"] == "no" {
		verb = " had change attempts that failed"
	}
	background := f["loginUid"] == "unset"
	who := "a background system process (no login session)"
	if !background {
		who = "the login session of UID " + f["loginUid"]
	}
	switch f["effectiveUid"] {
	case "0":
		who += " running as root"
	case "unknown":
	default:
		who += " running as UID " + f["effectiveUid"]
	}
	const aptLog = "/var/log/apt/history.log on the machine names the package"
	records += " in one minute"
	search := "sudo ausearch -i -k wssec_" + m[1]
	if f["origin"] == "package" {
		what := subject + verb + ": " + records + ", all made by the system package manager (dpkg), started by " + who + "."
		if background {
			return Notice{LevelInfo, what, noAction + " A package installation or update did this, such as the daily unattended upgrade; " + aptLog + "."}
		}
		return Notice{LevelAttention, what, "Confirm that you or another administrator installed or updated a package; " + aptLog + "."}
	}
	what := subject + verb + ": " + records + ", made by " + who + ", not by LCM's deploy helper."
	switch {
	case m[1] == "probe":
		return Notice{LevelInfo, what, ""}
	case f["packageManager"] != "":
		return Notice{LevelAttention, what + " The package manager (dpkg) made " + f["packageManager"] + " of them.",
			"Confirm that a package update explains it; " + aptLog + ". The other records: " + search}
	case unexplained[m[1]]:
		return Notice{LevelUrgent, what,
			"Check now whether you or another administrator made this change. If nobody did, treat the machine as compromised. The records: " + search}
	}
	return Notice{LevelAttention, what,
		"Confirm that a deployment, a package update or your own administration explains it. If not, read the records: " + search}
}

func describeAIDE(i Incident) Notice {
	result := ""
	if r := aideResult.FindStringSubmatch(i.Summary); r != nil {
		result = r[1]
	}
	const baseline = "see \"AIDE baseline\" in docs/host-components.md"
	switch {
	case result == "error":
		return Notice{LevelUrgent, "The file integrity check (AIDE) could not complete, so file changes are not being verified.",
			"Read the check's log on the machine and run it again."}
	case result == "baseline-missing":
		return Notice{LevelAttention, "The file integrity check (AIDE) has no accepted baseline, so it cannot detect file changes.",
			"Review the host and accept a baseline as root (" + baseline + ")."}
	case result == "accepted":
		return Notice{LevelInfo, "The file integrity check (AIDE) found only changes that LCM's own deployments and package updates explain, and updated its baseline.", ""}
	case result == "explained":
		return Notice{LevelInfo, "The file integrity check (AIDE) found only changes that LCM's own deployments and package updates explain. The baseline was not updated.", ""}
	case i.Severity == "info":
		return Notice{LevelInfo, "The file integrity check (AIDE) found no changes.", ""}
	}
	if strings.Contains(i.Summary, "unexplained=") {
		a := aideAccount(i.Summary)
		what := "The file integrity check (AIDE) found " + a["unexplained"] + " change(s) that no LCM deployment and no package update explains"
		if a["paths"] != "" {
			what += ": " + a["paths"]
		}
		return Notice{LevelAttention, what + ".",
			"Check whether you or a program you run made them. When every change is accounted for, accept a new baseline (" + baseline + ")."}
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
	return Notice{LevelAttention, "The file integrity check (AIDE) found " + found + " the accepted baseline.",
		"Review the report on the machine; package updates and \"lcm host apply\" cause this. " +
			"When every change is accounted for, accept a new baseline (" + baseline + ")."}
}

func describeCollector(i Incident) Notice {
	switch i.Fingerprint {
	case "audit:loss":
		return Notice{LevelUrgent, "The kernel dropped audit records, so changes to watched files may be missing from the audit log.",
			"Check what the machine was doing: a burst of file activity, such as a large deployment, causes this. Without one, investigate the machine."}
	case "audit:disabled":
		return Notice{LevelUrgent, "Kernel auditing is off or LCM's audit rules are not loaded, so changes to watched files are not recorded.",
			"Run \"sudo lcm host apply\" to restore the rules. If nobody turned auditing off, treat it as suspicious."}
	case "audit:backlog":
		return Notice{LevelAttention, "The kernel audit queue is at least 80% full; audit records will be lost if it fills.",
			"Look for a process that writes watched files at a high rate."}
	case "queue:loss":
		return Notice{LevelAttention, "The security collector discarded summaries it could not deliver to LCM in time, so those events are missing from LCM.",
			"Check that the collector reaches LCM; the full records stay in the machine's audit log."}
	}
	kind, input, _ := strings.Cut(i.Fingerprint, ":")
	text, ok := collectorGaps[kind]
	if !ok {
		return Notice{bySeverity(i), i.Summary, ""}
	}
	what := strings.Replace(text, "%s", input, 1)
	if Classify(i.Source, i.Fingerprint, i.Severity) == TierRecord {
		// One-shot gaps are over when they are reported.
		return Notice{LevelInfo, what, noAction + " Look into it only if it keeps recurring."}
	}
	return Notice{LevelAttention, what, "Check the security collector's service on the machine."}
}

func describeNginx(i Incident) Notice {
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
		return Notice{LevelAttention, count + " " + where + " got a server error (5xx) within one minute.", "Check the service's health and logs."}
	}
	return Notice{LevelInfo, count + " " + where + " went over the rate limit within one minute. This is an observation only: nothing was blocked, and it is not proof of an attack.", ""}
}
