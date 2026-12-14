package app

import (
	"context"
	"errors"

	"github.com/ACaccel/lcm/deploy"
	"github.com/ACaccel/lcm/internal/api"
	"github.com/ACaccel/lcm/internal/auth"
	"github.com/ACaccel/lcm/internal/engine"
	lcmnodes "github.com/ACaccel/lcm/internal/nodes/lcm"
)

const (
	// backupPolicyFile is the shipped document of the default backup policy,
	// and backupPolicyName its name.
	backupPolicyFile = "lcm-backup.yaml"
	// backupNode is the node type that takes LCM's own backup.
	backupNode = "lcm.backup"
	// backupPolicyMarker records that the default backup policy was deployed
	// once. While it exists an operator who paused or deleted the policy is
	// not overruled by the next start.
	backupPolicyMarker = "default-backup-policy"
)

// selfBackupDeps wires the lcm.backup node to the self backup, which is nil
// while LCM_SELF_BACKUP_KEEP is 0; the node then refuses with that reason.
func (a *App) selfBackupDeps() lcmnodes.Deps {
	if a.SelfBackup == nil {
		return lcmnodes.Deps{}
	}
	return lcmnodes.Deps{Backups: a.SelfBackup, Dir: a.Config.SelfBackupPath()}
}

// seedBackupPolicy deploys the default backup policy once per database, so a
// new installation and an upgraded one both keep backing up without a manual
// step. It does nothing while backups are off, and never again once the
// marker exists, so a policy the operator deleted or paused stays that way.
// A failure is logged and retried at the next start. The deployment is
// audited like any other policy deployment, with the system actor.
func (a *App) seedBackupPolicy(ctx context.Context) {
	if a.SelfBackup == nil {
		return
	}
	if _, done, err := a.DB.Marker(ctx, backupPolicyMarker); err != nil {
		a.log.Warn("read the backup policy marker failed", "error", err)
		return
	} else if done {
		return
	}
	doc, err := deploy.Policies.ReadFile(backupPolicyFile)
	if err != nil {
		a.log.Error("default backup policy is not embedded", "error", err)
		return
	}
	actorCtx := auth.WithActor(ctx, auth.Actor{Kind: auth.KindSystem, ID: "lcm", Name: "lcm"})
	switch _, err := a.Engine.Deploy(actorCtx, doc, 0); {
	case err == nil:
		a.log.Info("deployed the default backup policy")
	case errors.Is(err, engine.ErrPolicyExists):
		// An operator made a policy of that name first: leave it alone.
		a.log.Info("a policy of the default backup policy's name exists; left unchanged")
	default:
		a.log.Warn("deploying the default backup policy failed; retrying at the next start", "error", err)
		return
	}
	if err := a.DB.SetMarker(ctx, backupPolicyMarker, a.Clock.Now()); err != nil {
		a.log.Warn("set the backup policy marker failed", "error", err)
	}
}

// backupPolicies lists the deployed policies that contain an lcm.backup
// node, for the console's backup card.
func (a *App) backupPolicies() []api.BackupPolicy {
	active := map[string]bool{}
	for _, p := range a.Engine.ActivePlans() {
		active[p.Name()] = true
	}
	var out []api.BackupPolicy
	for _, p := range a.Engine.Plans() {
		if len(p.StaticNodes(backupNode)) > 0 {
			out = append(out, api.BackupPolicy{Name: p.Name(), Paused: !active[p.Name()]})
		}
	}
	return out
}
