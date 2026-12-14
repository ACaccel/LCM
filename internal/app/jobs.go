package app

import (
	"context"
	"errors"
	"log/slog"
	"time"

	"github.com/ACaccel/lcm/internal/auth"
	"github.com/ACaccel/lcm/internal/clock"
	"github.com/ACaccel/lcm/internal/engine"
	"github.com/ACaccel/lcm/internal/resource"
	"github.com/ACaccel/lcm/internal/selfbackup"
)

// reconcileInterval is how often lifecycle states are compared with what
// the runtimes report, so that a service stopped or started outside LCM
// does not keep a state that is no longer true.
const reconcileInterval = time.Minute

// systemNoticeInterval is how often the system notification sweeps look for
// new events and the queue is delivered. A notice is queued within one
// interval of its event, plus the settling time of the sweep.
const systemNoticeInterval = 30 * time.Second

// loopStaleAfter is how long the reconcile loop may go without running
// before the heartbeat stops vouching for the background loops.
const loopStaleAfter = 5 * reconcileInterval

// activePlans gives the system notifications the deployed policies, which
// exist only after the engine is built.
type activePlans struct{ a *App }

func (p activePlans) ActivePlans() []*engine.Plan {
	if p.a.Engine == nil {
		return nil
	}
	return p.a.Engine.ActivePlans()
}

// healthy is the heartbeat's condition: the database accepts a write and
// the background loops are running (the reconcile loop ran lately).
func (a *App) healthy(ctx context.Context) error {
	if err := a.SysNotify.Probe(ctx); err != nil {
		return errors.New("the database does not accept a write")
	}
	last := a.loopBeat.Load()
	if last == 0 || a.Clock.Now().Sub(time.UnixMilli(last)) > loopStaleAfter {
		return errors.New("the background loops have stopped")
	}
	return nil
}

// reconcileStates runs Manager.Reconcile; the manager audits and records
// each correction, so only failures are logged here.
func (a *App) reconcileStates(ctx context.Context) {
	a.loopBeat.Store(a.Clock.Now().UnixMilli())
	if a.recoveryDeferred.Load() {
		if err := a.Engine.Recover(ctx); !errors.Is(err, engine.ErrRecoveryDeferred) {
			if err != nil {
				a.log.Error("engine recovery completed with errors", "error", err)
			}
			a.recoveryDeferred.Store(false)
			a.automationOnce.Do(func() { close(a.automationReady) })
		}
	}
	if err := a.Machines.Reconcile(ctx); err != nil && ctx.Err() == nil {
		a.log.Error("machine reconciliation incomplete", "error", err)
	}
	if _, err := a.Manager.Reconcile(ctx); err != nil && ctx.Err() == nil {
		a.log.Error("service reconciliation incomplete", "error", err)
	}
}

// every runs fn immediately and then once per interval on clk until ctx
// ends. The next wait starts after fn returns, so a slow job never overlaps
// itself. kick, when non-nil, runs fn early.
func every(ctx context.Context, clk clock.Clock, interval time.Duration, kick <-chan struct{}, fn func(context.Context)) {
	for {
		if ctx.Err() != nil {
			return
		}
		fn(ctx)
		timer := make(chan struct{})
		t := clk.AfterFunc(interval, func() { close(timer) })
		select {
		case <-ctx.Done():
			t.Stop()
			return
		case <-kick:
			t.Stop()
		case <-timer:
		}
	}
}

// selfBackupInterval is the shortest time between two backups of LCM's own
// database: a backup about once a day, whenever the retention loop first
// finds the last one older.
const selfBackupInterval = 23 * time.Hour

// retentionJobs deletes expired data. Each job reports how many rows it
// removed; failures are logged and retried at the next interval.
func (a *App) retentionJobs(ctx context.Context) {
	actorCtx := auth.WithActor(ctx, auth.Actor{Kind: auth.KindSystem, ID: "security", Name: "security"})
	if err := a.Security.Prune(actorCtx); err != nil && ctx.Err() == nil {
		a.log.Warn("security retention failed", "error", err)
	}
	if err := a.SysNotify.Prune(ctx); err != nil && ctx.Err() == nil {
		a.log.Warn("system notification retention failed", "error", err)
	}
	if a.SelfBackup != nil {
		switch res, err := a.SelfBackup.Run(ctx); {
		case errors.Is(err, selfbackup.ErrTooSoon):
		case err != nil:
			if ctx.Err() == nil {
				a.log.Warn("self backup failed", "error", err)
			}
		default:
			a.log.Info("self backup made", "backup", res.BackupID, "bytes", res.Size, "removed", len(res.Pruned))
		}
	}
	jobs := []struct {
		name string
		run  func(context.Context) (int64, error)
	}{
		{"engine runs", func(ctx context.Context) (int64, error) {
			return a.Engine.Prune(ctx, a.Config.RunRetentionKeep, a.Config.RunRetentionAge)
		}},
		{"document versions", a.Retention.Versions},
		{"finished operations", a.Retention.Operations},
		{"failed logins", a.Retention.FailedLogins},
		{"observations", func(ctx context.Context) (int64, error) {
			return a.Resources.PruneObservations(ctx, resource.ObservationRetention{
				Snapshots: a.Config.MonitorRawRetention, Points: a.Config.MonitorRollupRetention, Events: a.Config.TimelineRetention,
			})
		}},
		{"timeline", func(ctx context.Context) (int64, error) {
			return a.Catalog.PruneTimeline(ctx, a.Config.TimelineRetention)
		}},
		{"deployments", func(ctx context.Context) (int64, error) {
			return a.Catalog.PruneDeployments(ctx, a.Config.DeploymentKeep)
		}},
		{"backup records", func(ctx context.Context) (int64, error) {
			return a.Catalog.PruneBackupRows(ctx, a.Config.TimelineRetention)
		}},
		{"action completions", func(ctx context.Context) (int64, error) {
			return a.Catalog.PruneCompletions(ctx, a.Config.RunRetentionAge)
		}},
		{"expired locks", func(ctx context.Context) (int64, error) {
			return a.Locks.PurgeExpired(ctx)
		}},
	}
	for _, j := range jobs {
		n, err := j.run(ctx)
		switch {
		case err != nil:
			if ctx.Err() == nil {
				a.log.Warn("retention job failed", "job", j.name, "error", err)
			}
		case n > 0:
			a.log.Info("retention job deleted rows", "job", j.name, "rows", n)
		default:
			a.log.Log(ctx, slog.LevelDebug, "retention job found nothing to delete", "job", j.name)
		}
	}
}
