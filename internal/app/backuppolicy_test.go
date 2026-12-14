package app_test

import (
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/ACaccel/lcm/internal/config"
	"github.com/ACaccel/lcm/internal/engine"
)

func withBackupPolicy(o *testOpts) { o.backupPolicy = true }

func (h *harness) backupPolicyPlans() int {
	h.t.Helper()
	n := 0
	for _, p := range h.app.Engine.Plans() {
		if p.Name() == "lcm-backup" {
			n++
		}
	}
	return n
}

// startBackup runs the policy from its cron trigger, as a schedule would.
func (h *harness) startBackup() engine.RunView {
	h.t.Helper()
	id, err := h.app.Engine.Start(h.ctx, "lcm-backup", "tick", map[string]any{}, engine.ModeLive)
	if err != nil {
		h.t.Fatal(err)
	}
	h.events.WaitFor(h.t, "finished run of lcm-backup", func(e engine.Event) bool {
		return e.Kind == engine.EventRunFinished && e.RunID == id
	})
	view, err := h.app.Engine.Run(h.ctx, id)
	if err != nil {
		h.t.Fatal(err)
	}
	return view
}

// A fresh start deploys the default backup policy once, as the system actor;
// running it makes a backup that is recorded and audited; an operator who
// deletes the policy keeps it deleted across restarts.
func TestDefaultBackupPolicyIsSeededOnceAndMakesBackups(t *testing.T) {
	h := newHarness(t, withBackupPolicy)
	if h.backupPolicyPlans() != 1 {
		t.Fatal("the default backup policy was not deployed")
	}
	if _, ok, err := h.app.DB.Marker(h.ctx, "default-backup-policy"); err != nil || !ok {
		t.Fatalf("marker = %v, %v", ok, err)
	}
	var seeded bool
	for _, e := range h.auditEntries() {
		if e.Action == "policy.deploy" && e.Target == "policy:lcm-backup" {
			seeded = e.Actor.Kind == "system" && e.Actor.ID == "lcm"
		}
	}
	if !seeded {
		t.Error("the deployment was not audited with the system actor")
	}

	// Nothing ran by itself: no scheduled backup exists outside the policy.
	if recs, err := h.app.Catalog.SelfBackups(h.ctx, 10); err != nil || len(recs) != 0 {
		t.Fatalf("records before the policy ran = %v, %v", recs, err)
	}
	if view := h.startBackup(); view.Status != engine.RunSucceeded {
		t.Fatalf("run = %s", view.Status)
	}
	recs, err := h.app.Catalog.SelfBackups(h.ctx, 10)
	if err != nil || len(recs) != 1 || recs[0].Outcome != "succeeded" || recs[0].BackupID == "" {
		t.Fatalf("records = %+v, %v", recs, err)
	}
	if _, err := os.Stat(filepath.Join(h.dir, "backups", recs[0].BackupID, "manifest.json")); err != nil {
		t.Fatal(err)
	}
	var audited bool
	for _, e := range h.auditEntries() {
		audited = audited || e.Action == "lcm.backup" && e.Target == "lcm"
	}
	if !audited {
		t.Error("the backup was not audited")
	}

	// A restart does not deploy it a second time.
	versions := func() int {
		list, err := h.app.Engine.PolicyVersions(h.ctx, "lcm-backup")
		if err != nil {
			t.Fatal(err)
		}
		return len(list)
	}
	if versions() != 1 {
		t.Fatalf("versions = %d", versions())
	}
	h.reopen(h.clk)
	if h.backupPolicyPlans() != 1 || versions() != 1 {
		t.Fatalf("restart changed the policy: plans %d, versions %d", h.backupPolicyPlans(), versions())
	}

	// The operator deletes it: it is not recreated at the next start.
	if err := h.app.Engine.Undeploy(h.ctx, "lcm-backup"); err != nil {
		t.Fatal(err)
	}
	h.reopen(h.clk)
	if h.backupPolicyPlans() != 0 {
		t.Fatal("a deleted backup policy came back at the next start")
	}
}

// A policy of that name that already exists is the operator's: it is left
// alone, and no second one is seeded later.
func TestDefaultBackupPolicyLeavesAnExistingPolicyAlone(t *testing.T) {
	h := newHarness(t)
	h.deploy(`
apiVersion: lcm/v2
kind: Policy
metadata: { name: lcm-backup }
spec:
  nodes:
    - { id: tick, type: trigger.manual }
`)
	h.backupPolicy = true
	h.reopen(h.clk)
	list, err := h.app.Engine.PolicyVersions(h.ctx, "lcm-backup")
	if err != nil || len(list) != 1 {
		t.Fatalf("versions = %v, %v", list, err)
	}
	if _, ok, err := h.app.DB.Marker(h.ctx, "default-backup-policy"); err != nil || !ok {
		t.Fatalf("marker = %v, %v", ok, err)
	}
}

// With backups off nothing is seeded, and the node refuses with the setting's
// name, so a policy that still uses it fails visibly instead of doing nothing.
func TestBackupsOffSeedNothingAndTheNodeNamesTheSetting(t *testing.T) {
	h := newHarness(t, withBackupPolicy, func(o *testOpts) { o.configure = func(c *config.Config) { c.SelfBackupKeep = 0 } })
	if h.backupPolicyPlans() != 0 {
		t.Fatal("a backup policy was deployed while backups are off")
	}
	if _, ok, err := h.app.DB.Marker(h.ctx, "default-backup-policy"); err != nil || ok {
		t.Fatalf("marker = %v, %v", ok, err)
	}
	h.deploy(`
apiVersion: lcm/v2
kind: Policy
metadata: { name: manual-backup }
spec:
  nodes:
    - { id: t, type: trigger.manual, next: { out: [backup] } }
    - { id: backup, type: lcm.backup }
`)
	view := h.startRun("manual-backup")
	if view.Status != engine.RunFailed {
		t.Fatalf("run = %s", view.Status)
	}
	n, ok := view.Node("backup")
	if !ok || !strings.Contains(n.Error, "LCM_SELF_BACKUP_KEEP") {
		t.Fatalf("node = %+v", n)
	}
}

// A failed backup is reported by the policy's notify step through the system
// channels, with the reason the node gives, and the run still ends failed, so
// that Home lists the policy like any other failed run.
func TestFailedBackupIsReportedByThePolicy(t *testing.T) {
	hook := newHookRecorder(t)
	missing := filepath.Join(t.TempDir(), "mount")
	h := newHarness(t, withBackupPolicy, func(o *testOpts) {
		o.configure = func(c *config.Config) {
			c.SecurityWebhookURLSecret = "sys-hook"
			c.SelfBackupDir = missing
		}
	})
	view := h.startBackup()
	if view.Status != engine.RunFailed || !strings.Contains(view.Error, "The backup of LCM's own database failed: ") || !strings.Contains(view.Error, "does not exist") {
		t.Fatalf("run = %s (%s)", view.Status, view.Error)
	}
	if n, ok := view.Node("backup_failed"); !ok || n.Status != engine.NodeCompleted {
		t.Fatalf("notify node = %+v", n)
	}
	srv := httptest.NewServer(h.app.Handler())
	defer srv.Close()
	_, att := apiRequest(t, h, srv, "GET", "/api/v1/attention", nil)
	items, _ := att["items"].([]any)
	if len(items) != 1 {
		t.Fatalf("attention = %v", att)
	}
	if it, _ := items[0].(map[string]any); it["kind"] != "run" || it["subject"] != "lcm-backup" || it["ref"] != view.ID {
		t.Fatalf("attention item = %v", it)
	}
	h.settleNotices()
	got := hook.text()
	if !strings.Contains(got, "does not exist") || !strings.Contains(got, "lcm-backup") {
		t.Fatalf("webhook = %s", got)
	}
	if _, err := os.Stat(missing); err == nil {
		t.Fatal("the backup directory was created")
	}
}
