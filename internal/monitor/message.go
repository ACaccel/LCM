package monitor

import (
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/ACaccel/lcm/internal/message"
)

var (
	heartbeatAgeRe   = regexp.MustCompile(`^no heartbeat for (\S+)$`)
	httpStatusRe     = regexp.MustCompile(`^unexpected status (\d+)$`)
	httpOKRe         = regexp.MustCompile(`^status (\d+)$`)
	unitStateRe      = regexp.MustCompile(`^unit is (.+)$`)
	containerStateRe = regexp.MustCompile(`^container is (.+)$`)
	containerHealth  = regexp.MustCompile(`^container health is (.+)$`)
	exitCodeRe       = regexp.MustCompile(`^exit code (\d+), want (\d+)`)
	exitOKRe         = regexp.MustCompile(`^exit code (\d+)$`)
	certExpiresRe    = regexp.MustCompile(`^certificate expires in (-?\d+) days`)
	certValidRe      = regexp.MustCompile(`^certificate valid for (-?\d+) days`)
	dialAddressRe    = regexp.MustCompile(`dial tcp (\S+?):`)
	promValueRe      = regexp.MustCompile(`^value (\S+) does not satisfy (\S+) (\S+)$`)
)

// CheckMessage returns the message of a check result's English text: the
// results are stored as text, so the code is derived from the shapes the
// probes produce. Text of another shape (a command's own output, a network
// error from the system) has no code and clients show it as it is.
func CheckMessage(text string) message.Message {
	if text == "" {
		return message.Text("")
	}
	if m := heartbeatAgeRe.FindStringSubmatch(text); m != nil {
		if d, err := time.ParseDuration(m[1]); err == nil {
			return message.New("check.noHeartbeat", text, "seconds", strconv.FormatInt(int64(d/time.Second), 10))
		}
	}
	if m := httpStatusRe.FindStringSubmatch(text); m != nil {
		return message.New("check.httpStatus", text, "status", m[1])
	}
	if m := httpOKRe.FindStringSubmatch(text); m != nil {
		return message.New("check.httpOK", text, "status", m[1])
	}
	if m := unitStateRe.FindStringSubmatch(text); m != nil {
		return message.New("check.unitState", text, "state", m[1])
	}
	if m := containerStateRe.FindStringSubmatch(text); m != nil {
		return message.New("check.containerState", text, "state", m[1])
	}
	if m := containerHealth.FindStringSubmatch(text); m != nil {
		return message.New("check.containerHealth", text, "state", m[1])
	}
	if m := exitCodeRe.FindStringSubmatch(text); m != nil {
		return message.New("check.exitCode", text, "code", m[1], "want", m[2])
	}
	if m := exitOKRe.FindStringSubmatch(text); m != nil {
		return message.New("check.exitOK", text, "code", m[1])
	}
	if m := certExpiresRe.FindStringSubmatch(text); m != nil {
		return message.New("check.certExpires", text, "days", m[1])
	}
	if m := certValidRe.FindStringSubmatch(text); m != nil {
		return message.New("check.certValid", text, "days", m[1])
	}
	if m := promValueRe.FindStringSubmatch(text); m != nil {
		return message.New("check.valueFails", text, "value", m[1], "op", m[2], "threshold", m[3])
	}
	if text == "active" || text == "running" {
		return message.New("check.active", text)
	}
	switch text {
	case "timed out":
		return message.New("check.timedOut", text)
	case "canceled":
		return message.New("check.canceled", text)
	case "probe panicked":
		return message.New("check.probePanicked", text)
	case "response body does not contain the expected text":
		return message.New("check.bodyMismatch", text)
	case "the server presented no certificate":
		return message.New("check.noCertificate", text)
	case "docker inspect returned no state":
		return message.New("check.noContainerState", text)
	}
	if strings.Contains(text, "connection refused") {
		var address string
		if m := dialAddressRe.FindStringSubmatch(text); m != nil {
			address = m[1]
		}
		return message.New("check.connectionRefused", text, "address", address)
	}
	if strings.Contains(text, "no such host") {
		return message.New("check.noSuchHost", text)
	}
	return message.Text(text)
}
