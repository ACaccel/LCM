package machine

import (
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/ACaccel/lcm/internal/model"
)

// Review finding 2: reports a millisecond apart were all stored.
func TestRemoteReportsCloserThanTheGapAreRefused(t *testing.T) {
	e := newEnv(t)
	r := e.remote(t)
	at := e.clk.Now()
	if _, err := e.m.Report(e.ctx, r.ID, report(at, 1)); err != nil {
		t.Fatal(err)
	}
	// The default interval is 30 s, so the gap is 15 s.
	e.clk.Advance(time.Millisecond)
	close := report(at.Add(time.Millisecond), 1)
	if _, err := e.m.Report(e.ctx, r.ID, close); !errors.Is(err, ErrTooClose) {
		t.Fatalf("a report 1 ms later: %v", err)
	}
	if _, err := e.m.Report(e.ctx, r.ID, report(at, 1)); !errors.Is(err, ErrStale) {
		t.Fatalf("a retry of the stored report: %v", err)
	}
	e.clk.Advance(16 * time.Second)
	if _, err := e.m.Report(e.ctx, r.ID, report(at.Add(16*time.Second), 1)); err != nil {
		t.Fatalf("a report one gap later: %v", err)
	}
}

// Review finding 2: there was no limit on how many reports a machine could
// push, each of which takes the single writer.
func TestRemoteReportsAreRateLimitedWithABurstForTheAgentsBuffer(t *testing.T) {
	e := newEnv(t)
	r := e.remote(t)
	start := e.clk.Now()
	for i := range reportBurst {
		// Observations a minute apart, all arriving at once: an agent
		// delivering its buffer after an outage.
		if _, err := e.m.Report(e.ctx, r.ID, report(start.Add(-time.Duration(reportBurst-i)*time.Minute), 1)); err != nil {
			t.Fatalf("buffered report %d: %v", i, err)
		}
	}
	_, err := e.m.Report(e.ctx, r.ID, report(start, 1))
	var limited *RateLimitError
	if !errors.As(err, &limited) || limited.RetryAfter <= 0 || limited.RetryAfter > 15*time.Second {
		t.Fatalf("report after the burst: %v", err)
	}
	e.clk.Advance(limited.RetryAfter + time.Second)
	if _, err := e.m.Report(e.ctx, r.ID, report(e.clk.Now(), 1)); err != nil {
		t.Fatalf("report after waiting: %v", err)
	}
}

// Review finding 2: each new boot ID added a minute point and events.
func TestRemoteBootIDChangesAreRateLimited(t *testing.T) {
	e := newEnv(t)
	r := e.remote(t)
	boot := func(id string) AgentReport {
		rep := report(e.clk.Now(), 1)
		rep.Snapshot.BootID = id
		return rep
	}
	if _, err := e.m.Report(e.ctx, r.ID, boot("aaaa")); err != nil {
		t.Fatal(err)
	}
	e.clk.Advance(20 * time.Second)
	if _, err := e.m.Report(e.ctx, r.ID, boot("bbbb")); err != nil {
		t.Fatalf("the first change: %v", err)
	}
	e.clk.Advance(20 * time.Second)
	_, err := e.m.Report(e.ctx, r.ID, boot("aaaa"))
	var limited *RateLimitError
	if !errors.As(err, &limited) {
		t.Fatalf("a second change within a minute: %v", err)
	}
	// The same boot ID is never limited.
	if _, err := e.m.Report(e.ctx, r.ID, boot("bbbb")); err != nil {
		t.Fatalf("same boot: %v", err)
	}
	e.clk.Advance(limited.RetryAfter + time.Second)
	if _, err := e.m.Report(e.ctx, r.ID, boot("aaaa")); err != nil {
		t.Fatalf("a change after the window: %v", err)
	}
}

// Review finding 2: any coverage key of 300 characters was stored.
func TestRemoteReportsAcceptOnlySelectedCoverageAndBoundedSnapshots(t *testing.T) {
	e := newEnv(t)
	r := e.remote(t)
	rep := report(e.clk.Now(), 1)
	rep.Snapshot.Coverage["unit:app.service"] = Coverage{State: "available"}
	rep.Snapshot.Coverage["psi:cpu"] = Coverage{State: "available"}
	rep.Snapshot.Coverage["filesystem:/"] = Coverage{State: "available"}
	if is := rep.validate(model.MachineConfig{Units: []string{"app.service"}, Filesystems: []string{"/"}, Journal: true}); len(is) != 0 {
		t.Fatalf("known sources refused: %v", is)
	}
	for _, key := range []string{"unit:other.service", "filesystem:/home", "interface:eth0", "psi:network", "zzz", "unit:" + strings.Repeat("a", 250)} {
		bad := report(e.clk.Now(), 1)
		bad.Snapshot.Coverage[key] = Coverage{State: "available"}
		if _, err := e.m.Report(e.ctx, r.ID, bad); err == nil {
			t.Fatalf("coverage key %.20q accepted", key)
		}
	}
}

func TestReportGapIsHalfTheIntervalAndAtLeastFiveSeconds(t *testing.T) {
	for interval, want := range map[time.Duration]time.Duration{5 * time.Second: 5 * time.Second, 30 * time.Second: 15 * time.Second, 2 * time.Minute: time.Minute} {
		if got := reportGap(interval); got != want {
			t.Fatalf("reportGap(%v) = %v, want %v", interval, got, want)
		}
	}
}
