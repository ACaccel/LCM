// Package lcm provides the policy nodes that act on LCM itself. lcm.backup
// takes one backup of LCM's own database and secret files, so that a policy
// (the default one runs it daily) decides when backups happen and what
// follows a failure.
package lcm

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"

	"github.com/ACaccel/lcm/internal/config"
	"github.com/ACaccel/lcm/internal/node"
	"github.com/ACaccel/lcm/internal/selfbackup"
)

// Category groups the nodes in the editor.
const Category = "lcm"

// Backups is what the node needs from the self backup; *selfbackup.Backuper
// implements it.
type Backups interface {
	Run(ctx context.Context) (selfbackup.Result, error)
}

var _ Backups = (*selfbackup.Backuper)(nil)

// Deps are the collaborators of the nodes.
type Deps struct {
	// Backups takes the backup; nil when LCM's own backups are off, in which
	// case the node refuses and names the setting.
	Backups Backups
	// Dir is the backup directory, reported in the node's output.
	Dir string
}

// BackupProps configures lcm.backup. It has no props: where backups go and
// how long they are kept is server configuration, not part of a document.
type BackupProps struct{}

// ErrOff is the reason the node gives while LCM's own backups are off.
var ErrOff = errors.New("LCM's own backups are off; set " + config.EnvSelfBackupKeep + " to the number of days to keep (1 to 366) and restart LCM")

// Register adds the LCM node types to r.
func Register(r *node.Registry, d Deps) {
	node.Register(r, node.Spec[BackupProps]{
		Type: "lcm.backup", Category: Category, Effect: node.EffectWrite,
		Description: "Backs up LCM's own database and secret files into the self backup directory and applies the retention (" + config.EnvSelfBackupKeep + "). Fails with the reason when the directory is missing, or while another backup is running.",
		Run: func(ctx context.Context, _ *node.RunContext, _ BackupProps) (node.Result, error) {
			return run(ctx, d)
		},
		DryRun: func(context.Context, *node.RunContext, BackupProps) (node.Result, error) {
			if d.Backups == nil {
				return node.Result{}, node.Permanent(ErrOff)
			}
			return node.Result{Output: map[string]any{"dryRun": true, "directory": d.Dir}}, nil
		},
	})
}

func run(ctx context.Context, d Deps) (node.Result, error) {
	if d.Backups == nil {
		return node.Result{}, node.Permanent(ErrOff)
	}
	res, err := d.Backups.Run(ctx)
	if err != nil {
		return node.Result{}, fmt.Errorf("backup of LCM's own database failed: %w", err)
	}
	return node.Result{Output: map[string]any{
		"backupId":  res.BackupID,
		"size":      res.Size,
		"directory": filepath.Join(d.Dir, res.BackupID),
		"pruned":    int64(len(res.Pruned)),
	}}, nil
}
