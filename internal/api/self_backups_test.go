package api_test

import (
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/ACaccel/lcm/internal/auth"
	"github.com/ACaccel/lcm/internal/catalog"
	"github.com/ACaccel/lcm/internal/engine"
	"github.com/ACaccel/lcm/internal/events"
)

var lcmActor = auth.Actor{Kind: auth.KindSystem, ID: "lcm", Name: "lcm"}

func (x *site) selfBackup(id, failure string, at time.Time) {
	x.t.Helper()
	rec := catalog.BackupRecord{
		Resource: "lcm", Kind: catalog.BackupKindSelf, BackupID: id, StartedAt: at, FinishedAt: at, Outcome: catalog.OutcomeSucceeded,
		Size: 8192, ManifestSHA256: strings.Repeat("b", 64), Actor: lcmActor,
	}
	if failure != "" {
		rec.BackupID, rec.Outcome, rec.Size, rec.ManifestSHA256, rec.Error = "", catalog.OutcomeFailed, 0, "", failure
	}
	if _, err := x.app.Catalog.AddBackup(x.ctx, rec); err != nil {
		x.t.Fatal(err)
	}
}

func TestSelfBackupsReportTheirDirectory(t *testing.T) {
	x := newSite(t)
	got := x.call("GET", v1+"/self-backups", nil).want(http.StatusOK).obj()
	dir, _ := got["dir"].(string)
	dataDir, _ := got["dataDir"].(string)
	if got["enabled"] != true || dir == "" || dataDir == "" || len(got["items"].([]any)) != 0 {
		t.Fatalf("empty self backups = %v", got)
	}
	x.call("GET", v1+"/self-backups", nil, bearer(x.ingest)).wantError(http.StatusForbidden, "forbidden")

	now := time.Now()
	x.selfBackup("20261101T030000Z-0a1b2c3d", "", now.Add(-48*time.Hour))
	x.selfBackup("20261102T030000Z-0a1b2c3d", "", now.Add(-24*time.Hour))
	x.selfBackup("", "backup directory: /mnt/backup does not exist; mount or create it", now)
	items := x.call("GET", v1+"/self-backups", nil).want(http.StatusOK).obj()["items"].([]any)
	if len(items) != 3 {
		t.Fatalf("items = %v", items)
	}
	newest := items[0].(map[string]any)
	if newest["outcome"] != "failed" || !strings.Contains(newest["error"].(string), "does not exist") {
		t.Errorf("newest = %v", newest)
	}
	// A failed backup is reported by the run of the backup policy, not by a
	// kind of its own.
	if kinds := attentionKinds(x.call("GET", v1+"/attention", nil).want(http.StatusOK).items()); len(kinds) != 0 {
		t.Fatalf("attention after a failed backup record = %v", kinds)
	}
}

// A backup policy that handles the failure and ends in flow.fail is listed
// like any other failed run, with the message as its detail.
func TestFailedBackupPolicyRunNeedsAttention(t *testing.T) {
	x := newSite(t)
	runs := x.collect(events.TypeRun)
	x.putPolicy("lcm-backup", `    - { id: tick, type: trigger.manual, next: { out: [backup] } }
    - { id: backup, type: data.set, props: { values: { n: "{{ int(trigger.name) }}" } }, next: { error: [stop] } }
    - { id: stop, type: flow.fail, props: { message: "The backup of LCM's own database failed: {{ nodes.backup.message }}" } }
`)
	id := x.call("POST", v1+"/policies/lcm-backup/runs", map[string]any{"event": map[string]string{"name": "web"}}).want(http.StatusAccepted).obj()["runId"].(string)
	if v := x.waitRun(runs, id); v["status"] != "failed" {
		t.Fatalf("run = %v", v)
	}
	att := x.call("GET", v1+"/attention", nil).want(http.StatusOK).items()
	if len(att) != 1 || att[0]["kind"] != "run" || att[0]["subject"] != "lcm-backup" || att[0]["ref"] != id {
		t.Fatalf("attention = %v", att)
	}
	if detail := att[0]["detail"].(map[string]any); !strings.Contains(detail["message"].(string), "The backup of LCM's own database failed") {
		t.Errorf("detail = %v", detail)
	}
	for _, it := range att {
		if it["kind"] == "backup" {
			t.Fatalf("attention has a backup item: %v", it)
		}
	}
}

const backupPolicyDoc = `
apiVersion: lcm/v2
kind: Policy
metadata: { name: nightly-backup }
spec:
  nodes:
    - { id: t, type: trigger.manual, next: { out: [backup] } }
    - { id: backup, type: lcm.backup }
`

// The backup card names the policies that take the backups, and says when
// none does or the one that does is paused.
func TestSelfBackupsNameThePoliciesThatTakeThem(t *testing.T) {
	x := newSite(t)
	policies := func() []any {
		t.Helper()
		return x.call("GET", v1+"/self-backups", nil).want(http.StatusOK).obj()["policies"].([]any)
	}
	if got := policies(); len(got) != 0 {
		t.Fatalf("policies without a backup node = %v", got)
	}
	if _, err := x.app.Engine.Deploy(x.ctx, []byte(backupPolicyDoc), engine.AnyVersion); err != nil {
		t.Fatal(err)
	}
	got := policies()
	if len(got) != 1 || got[0].(map[string]any)["name"] != "nightly-backup" || got[0].(map[string]any)["paused"] != false {
		t.Fatalf("policies = %v", got)
	}
	if err := x.app.Engine.SetPaused(x.ctx, "nightly-backup", true); err != nil {
		t.Fatal(err)
	}
	if got = policies(); len(got) != 1 || got[0].(map[string]any)["paused"] != true {
		t.Fatalf("paused policies = %v", got)
	}
	if err := x.app.Engine.Undeploy(x.ctx, "nightly-backup"); err != nil {
		t.Fatal(err)
	}
	if got = policies(); len(got) != 0 {
		t.Fatalf("policies after delete = %v", got)
	}
}

// With no successful backup for more than 48 hours (a deleted or paused
// policy, or one that fails every day) Home says so; the fake clock decides.
func TestMissingBackupsNeedAttentionAfterTwoDays(t *testing.T) {
	x := newSite(t)
	stale := func() []map[string]any {
		t.Helper()
		var out []map[string]any
		for _, it := range x.call("GET", v1+"/attention", nil).want(http.StatusOK).items() {
			if it["kind"] == "backupStale" {
				out = append(out, it)
			}
		}
		return out
	}

	// No backup yet and nothing says backups were expected: no item.
	x.clk.Advance(100 * time.Hour)
	if got := stale(); len(got) != 0 {
		t.Fatalf("item without a baseline = %v", got)
	}

	// Backups were expected since the default policy was seeded.
	seeded := x.clk.Now()
	if err := x.app.DB.SetMarker(x.ctx, "default-backup-policy", seeded); err != nil {
		t.Fatal(err)
	}
	x.clk.Advance(47 * time.Hour)
	if got := stale(); len(got) != 0 {
		t.Fatalf("item after 47 hours = %v", got)
	}
	x.clk.Advance(2 * time.Hour)
	got := stale()
	if len(got) != 1 || got[0]["severity"] != "warning" || got[0]["subject"] != "lcm" {
		t.Fatalf("item after 49 hours = %v", got)
	}
	if title := got[0]["title"].(map[string]any); title["code"] != "attention.backupStale" {
		t.Errorf("title = %v", title)
	}
	if since, _ := time.Parse(time.RFC3339Nano, got[0]["since"].(string)); !since.Equal(seeded) {
		t.Errorf("since = %v, want %v", got[0]["since"], seeded)
	}

	// A successful backup restarts the count from its own time.
	last := x.clk.Now().Add(-time.Hour)
	x.selfBackup("20261201T030000Z-0a1b2c3d", "", last)
	if got := stale(); len(got) != 0 {
		t.Fatalf("item after a backup = %v", got)
	}
	x.clk.Advance(46 * time.Hour) // 47 hours after the backup
	if got := stale(); len(got) != 0 {
		t.Fatalf("item 47 hours after a backup = %v", got)
	}
	x.clk.Advance(2 * time.Hour)
	if got := stale(); len(got) != 1 {
		t.Fatalf("item 49 hours after a backup = %v", got)
	}
}
