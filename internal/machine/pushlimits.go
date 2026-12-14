package machine

import (
	"fmt"
	"sync"
	"time"

	"github.com/ACaccel/lcm/internal/resource"
)

// Limits of pushed reports. A remote machine decides when and how often it
// reports, so a compromised one could keep the single writer busy and fill
// its history with snapshots a millisecond apart or with alternating boots.
var (
	// ErrTooClose refuses a report whose observation is closer to the stored
	// one than the reporting gap. Like ErrStale it is final: the agent drops
	// the report.
	ErrTooClose = resource.TypeError("machine: the report is closer to the latest observation than the reporting interval allows", resource.ErrConflict)
)

const (
	// minReportGap is the shortest gap between two reports, whatever the
	// interval of the configuration.
	minReportGap = 5 * time.Second
	// reportBurst is how many reports may arrive at once: the agent's
	// buffer, which it delivers back to back after an outage.
	reportBurst = 120
	// bootChangeEvery is the shortest time between two changes of the boot
	// ID. A boot of a machine takes longer; each new boot ID adds a minute
	// point and boot and health events.
	bootChangeEvery = time.Minute
)

// reportGap is the shortest gap between two accepted reports of a machine
// observed at interval: half the interval, and at least minReportGap.
func reportGap(interval time.Duration) time.Duration {
	return max(interval/2, minReportGap)
}

// RateLimitError refuses a report that came too soon. The agent keeps the
// report and tries again after RetryAfter.
type RateLimitError struct {
	RetryAfter time.Duration
	reason     string
}

func (e *RateLimitError) Error() string {
	return fmt.Sprintf("machine: %s; retry in %d s", e.reason, int(e.RetryAfter.Seconds())+1)
}

// pushedReport carries what commit enforces on a pushed report.
type pushedReport struct {
	minGap      time.Duration
	bootChanged bool
}

// pushLimits is the in-memory state of the limits, per machine. It starts
// empty with the process: a restart gives each machine a full burst once.
type pushLimits struct {
	mu      sync.Mutex
	buckets map[string]*bucket
	boots   map[string]time.Time
}

type bucket struct {
	tokens float64
	at     time.Time
}

// admit takes one report from the machine's bucket, which holds reportBurst
// reports and refills one per gap.
func (l *pushLimits) admit(id string, gap time.Duration, now time.Time) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.buckets == nil {
		l.buckets = map[string]*bucket{}
	}
	b, ok := l.buckets[id]
	if !ok {
		b = &bucket{tokens: reportBurst, at: now}
		l.buckets[id] = b
	}
	if elapsed := now.Sub(b.at); elapsed > 0 {
		b.tokens = min(reportBurst, b.tokens+float64(elapsed)/float64(gap))
		b.at = now
	}
	if b.tokens < 1 {
		wait := time.Duration((1 - b.tokens) * float64(gap))
		return &RateLimitError{RetryAfter: wait, reason: "reports arrive faster than the reporting interval allows"}
	}
	b.tokens--
	return nil
}

// bootChangeAllowed refuses a boot ID change that follows another too soon.
func (l *pushLimits) bootChangeAllowed(id string, now time.Time) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	if last, ok := l.boots[id]; ok && now.Sub(last) < bootChangeEvery {
		return &RateLimitError{RetryAfter: bootChangeEvery - now.Sub(last), reason: "the boot ID changed again too soon"}
	}
	return nil
}

func (l *pushLimits) bootChanged(id string, now time.Time) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.boots == nil {
		l.boots = map[string]time.Time{}
	}
	l.boots[id] = now
}
