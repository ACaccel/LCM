package security

import (
	"regexp"
	"strings"

	"github.com/ACaccel/lcm/internal/message"
)

// Tier says whether an incident notifies. Every incident is recorded; the
// tier only decides delivery under the "important" preset.
type Tier string

const (
	// TierImmediate notifies as soon as the incident opens: changes to
	// accounts, ssh, sudoers or cron, deploy/systemd/nginx changes LCM did
	// not make, unexplained file integrity changes and loss of audit evidence.
	TierImmediate Tier = "immediate"
	// TierSustained notifies only when the condition is still firing after
	// the grace period: collector delays, resource pressure, Nginx errors.
	TierSustained Tier = "sustained"
	// TierRecord never notifies: LCM's own expected changes, probes, short
	// collection gaps and service health, which has its own alerting.
	TierRecord Tier = "record"
)

// Notification presets of the settings.
const (
	PresetImportant = "important"
	PresetAll       = "all"
)

// DefaultGrace is how long a sustained condition must keep firing before it notifies.
const DefaultGrace = 15 * 60

// ChangeBurst is how long watched files stay quiet before a further audited
// change counts as a new happening with its own incident, unless the
// operator set another time; MinChangeBurst is the shortest one, which
// keeps one maintenance session from notifying once a minute.
const (
	ChangeBurst    = 30 * 60
	MinChangeBurst = 5 * 60
)

// EndAfter is how long a one-shot condition stays quiet before its incident ends.
const EndAfter = 24 * 60 * 60

// changeFingerprint matches audited changes, with the suffix the collector
// adds when it can attribute every change: ":lcm" when the deploy helper's
// own process made them, ":recorded" when write records of LCM's root
// programs (the host commands, the self-deploy installer, the security
// component's installer and helper) cover each changed path at that time.
var changeFingerprint = regexp.MustCompile(`^change:([a-z]+)(:lcm|:recorded)?$`)

// lcmManaged are the watched categories LCM itself writes while deploying.
var lcmManaged = map[string]bool{"deploy": true, "systemd": true, "nginx": true, "code": true}

// Classify returns the tier of a condition. It depends only on what the
// detector reported, never on operator handling, so it is fixed when an
// incident opens.
func Classify(source, fingerprint, severity string) Tier {
	switch source {
	case "auditd":
		m := changeFingerprint.FindStringSubmatch(fingerprint)
		switch {
		case m == nil:
			return TierImmediate
		case m[1] == "probe":
			return TierRecord
		case m[2] == ":lcm" && lcmManaged[m[1]]:
			return TierRecord
		case m[2] == ":recorded":
			// The records are writable by root alone and exist only for
			// paths those programs install, so any category qualifies.
			return TierRecord
		}
		return TierImmediate
	case "aide":
		if severity == "info" {
			return TierRecord
		}
		return TierImmediate
	case "collector":
		kind, _, _ := strings.Cut(fingerprint, ":")
		switch {
		// Operator notification tests are recognized by their own table,
		// never by a fingerprint the collector could send.
		case fingerprint == "audit:loss", fingerprint == "audit:disabled", fingerprint == "queue:loss":
			return TierImmediate
		case kind == "truncate" || kind == "rotation" || kind == "capacity" || kind == "parse" ||
			kind == "oversize" || kind == "partial" || kind == "traffic":
			return TierRecord
		}
		// Backlogs, stale or missing reports and unreadable inputs, and any
		// collector condition this server does not know yet.
		return TierSustained
	case "nginx":
		if strings.HasPrefix(fingerprint, "limit-observation") {
			return TierRecord
		}
		return TierSustained
	case "machine":
		return TierSustained
	case "service":
		// Service health already reaches people through monitor alerts.
		return TierRecord
	}
	return TierSustained
}

// OffAttentionList reports conditions that never belong on the operator's
// needs-attention list although they notify or sustain: the collector's own
// data gaps and delays, which the host protection page lists with what to do
// (lost evidence, such as audit loss, a disabled audit or dropped events, is
// a protection failure and stays), and
// Nginx limit observations, which only observe and mean no attack.
func OffAttentionList(source, fingerprint string) bool {
	switch source {
	case "collector":
		if fingerprint == "audit:loss" || fingerprint == "audit:disabled" || fingerprint == "audit:backlog" || fingerprint == "queue:loss" {
			return false
		}
		if strings.HasPrefix(fingerprint, "notification-test:") {
			return true
		}
		kind, _, _ := strings.Cut(fingerprint, ":")
		_, known := collectorKinds[kind]
		return known
	case "nginx":
		return strings.HasPrefix(fingerprint, "limit-observation")
	}
	return false
}

// oneShotSQL selects the conditions the detector never resolves: audited
// changes, the records of an integrity check whose differences were all
// explained, and the collector's one-shot gaps. Each report is a single
// happening, so their incidents end after EndAfter of quiet instead.
const oneShotSQL = `(source='auditd' OR (source='aide' AND fingerprint IN ('accepted','explained')) OR (source='collector' AND (fingerprint LIKE 'truncate:%' OR fingerprint LIKE 'rotation:%' OR fingerprint LIKE 'capacity:%' OR fingerprint LIKE 'parse:%' OR fingerprint LIKE 'oversize:%' OR fingerprint LIKE 'partial:%' OR fingerprint LIKE 'traffic:%')))`

var (
	summaryField = regexp.MustCompile(`\b(loginUid|effectiveUid|records|origin|result|packageManager)=([A-Za-z0-9_-]+)`)
	aideFlags    = regexp.MustCompile(`\b(additionsDetected|removalsDetected|changesDetected)=(True|False)`)
	aideResult   = regexp.MustCompile(`\bAIDE result=([a-z-]+)`)
	// The integrity check's own account of a run: how many differences
	// each source explained, how many none did, and a few paths (those
	// without explanation, or for a run without any, the explained ones
	// prefixed with their source).
	aideCount    = regexp.MustCompile(`\b(unexplained|same|lcm|package)=(\d{1,8})\b`)
	aidePaths    = regexp.MustCompile(`; paths=((?:(?:lcm|package):)?/[A-Za-z0-9_./-]+(?:,(?:(?:lcm|package):)?/[A-Za-z0-9_./-]+)*);`)
	nginxRecords = regexp.MustCompile(`\brecords=(\d+)`)
)

// collectorKinds name the collector's condition kinds that have their own
// message; the part after the first colon is the input they concern.
var collectorKinds = map[string]string{
	"backlog":  "Security input reading fell behind: %s",
	"stale":    "Security report overdue: %s",
	"missing":  "Security report missing: %s",
	"input":    "Security input unavailable: %s",
	"read":     "Security input could not be read: %s",
	"truncate": "Security input truncated: %s",
	"rotation": "Security log rotation gap: %s",
	"oversize": "Oversized security records skipped: %s",
	"partial":  "Partial security records skipped: %s",
	"capacity": "Security collection capacity exceeded: %s",
	"parse":    "Malformed security records discarded: %s",
	"traffic":  "Traffic metrics gap: %s",
}

// Title is the translatable one-line name of an incident's condition.
func Title(source, fingerprint, service, severity, summary string) message.Message {
	if source == "lcm" && strings.HasPrefix(fingerprint, SystemPrefix) {
		return SystemTitle(strings.TrimPrefix(fingerprint, SystemPrefix), service)
	}
	switch source {
	case "lcm":
		if fingerprint == SettingsNoticeFingerprint {
			return message.New("security.settingsNotice", "Security notification settings changed")
		}
	case "auditd":
		if m := changeFingerprint.FindStringSubmatch(fingerprint); m != nil {
			if m[2] == ":recorded" {
				return message.New("security.changeRecorded", "LCM's host tools changed "+m[1]+" files", "category", m[1])
			}
			if m[2] != "" {
				return message.New("security.changeByLcm", "LCM changed "+m[1]+" files while deploying", "category", m[1])
			}
			return message.New("security.change", "Sensitive files changed: "+m[1]+"", "category", m[1])
		}
	case "aide":
		switch r := aideResult.FindStringSubmatch(summary); {
		case r != nil && r[1] == "error":
			return message.New("security.aideError", "File integrity check failed")
		case r != nil && r[1] == "baseline-missing":
			return message.New("security.aideBaselineMissing", "File integrity baseline missing")
		case r != nil && r[1] == "accepted":
			return message.New("security.aideAccepted", "File integrity baseline updated for explained changes")
		case r != nil && r[1] == "explained":
			return message.New("security.aideExplained", "File integrity changes all explained")
		case severity == "info":
			return message.New("security.aideClean", "File integrity check clean")
		}
		return message.New("security.aideChanged", "File integrity changes detected")
	case "collector":
		switch fingerprint {
		case "audit:loss":
			return message.New("security.auditLoss", "Audit records were lost")
		case "audit:disabled":
			return message.New("security.auditDisabled", "Audit is disabled or its rules are missing")
		case "audit:backlog":
			return message.New("security.auditBacklog", "Audit backlog near capacity")
		case "queue:loss":
			return message.New("security.queueLoss", "Security events were dropped before delivery")
		}
		if strings.HasPrefix(fingerprint, "notification-test:") {
			return message.New("security.test", "Security notification test")
		}
		kind, input, _ := strings.Cut(fingerprint, ":")
		if text, ok := collectorKinds[kind]; ok {
			return message.New("security.collector."+kind, strings.Replace(text, "%s", input, 1), "input", input)
		}
	case "nginx":
		reason, rest, _ := strings.Cut(fingerprint, ":")
		route := rest
		svc := ""
		if a, b, ok := strings.Cut(rest, ":"); ok {
			svc, route = a, b
		}
		if reason == "server-error" {
			return message.New("security.nginxErrors", "Server errors on "+route+" requests", "service", svc, "route", route)
		}
		return message.New("security.nginxLimit", "Request rate over the limit on "+route+" requests", "service", svc, "route", route)
	case "machine":
		if fingerprint == "resource-pressure" {
			return message.New("security.resourcePressure", "Machine resource pressure")
		}
		return message.New("security.machineGap", "Machine observations unavailable")
	case "service":
		if fingerprint == "observation-gap" {
			return message.New("security.serviceGap", "Service health observations missing", "service", service)
		}
		return message.New("security.serviceHealth", "Service health changed", "service", service)
	}
	return message.Text(summary)
}

// Detail is the translatable explanation of an incident's latest report.
// It is empty when the title says everything; clients then show nothing.
func Detail(source, fingerprint, summary string) message.Message {
	switch source {
	case "auditd":
		f := map[string]string{"loginUid": "unset", "effectiveUid": "unknown", "records": "1", "result": "unknown"}
		for _, m := range summaryField.FindAllStringSubmatch(summary, -1) {
			f[m[1]] = m[2]
		}
		return message.New("security.changeDetail",
			"records="+f["records"]+", loginUid="+f["loginUid"]+", effectiveUid="+f["effectiveUid"]+", result="+f["result"],
			"records", f["records"], "loginUid", f["loginUid"], "effectiveUid", f["effectiveUid"], "result", f["result"])
	case "aide":
		f := map[string]string{"additionsDetected": "False", "removalsDetected": "False", "changesDetected": "False"}
		for _, m := range aideFlags.FindAllStringSubmatch(summary, -1) {
			f[m[1]] = m[2]
		}
		r := aideResult.FindStringSubmatch(summary)
		if r != nil && (r[1] == "accepted" || r[1] == "explained" || (r[1] == "changed" && strings.Contains(summary, "unexplained="))) {
			a := aideAccount(summary)
			code := "security.aideExplainedDetail"
			text := "same=" + a["same"] + ", lcm=" + a["lcm"] + ", package=" + a["package"]
			if r[1] == "changed" {
				code, text = "security.aideUnexplainedDetail", "unexplained="+a["unexplained"]+", "+text
			}
			if a["paths"] != "" {
				text += ": " + a["paths"]
			}
			return message.New(code, text, "unexplained", a["unexplained"], "same", a["same"], "lcm", a["lcm"], "package", a["package"], "paths", a["paths"])
		}
		if r == nil || r[1] != "changed" {
			return message.Message{Params: map[string]string{}}
		}
		yes := func(k string) string { return strings.ToLower(f[k]) }
		return message.New("security.aideDetail", "additions="+yes("additionsDetected")+", removals="+yes("removalsDetected")+", changes="+yes("changesDetected"),
			"added", yes("additionsDetected"), "removed", yes("removalsDetected"), "changed", yes("changesDetected"))
	case "nginx":
		if m := nginxRecords.FindStringSubmatch(summary); m != nil {
			return message.New("security.nginxDetail", m[1]+" requests in one minute; observation only", "records", m[1])
		}
	case "machine":
		if fingerprint == "resource-pressure" {
			if _, reasons, ok := strings.Cut(summary, ": "); ok {
				return message.New("security.pressureDetail", reasons, "reasons", reasons)
			}
		}
	}
	return message.Message{Params: map[string]string{}}
}

// aideAccount reads the integrity check's account of a run from a summary:
// the counts (zero when absent) and the listed paths, comma-separated with a
// space after each comma.
func aideAccount(summary string) map[string]string {
	a := map[string]string{"unexplained": "0", "same": "0", "lcm": "0", "package": "0", "paths": ""}
	for _, m := range aideCount.FindAllStringSubmatch(summary, -1) {
		a[m[1]] = m[2]
	}
	if m := aidePaths.FindStringSubmatch(summary); m != nil {
		a["paths"] = strings.ReplaceAll(m[1], ",", ", ")
	}
	return a
}

// auditedChange reports whether the condition is a change to watched files
// seen by the audit layer.
func auditedChange(source, fingerprint string) bool {
	return source == "auditd" && changeFingerprint.MatchString(fingerprint)
}
