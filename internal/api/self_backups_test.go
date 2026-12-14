package api_test

import (
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/ACaccel/lcm/internal/auth"
	"github.com/ACaccel/lcm/internal/catalog"
)

var lcmActor = auth.Actor{Kind: auth.KindSystem, ID: "lcm", Name: "lcm"}

func (x *site) selfBackup(id, copyState, copyErr string, at time.Time) {
	x.t.Helper()
	rec := catalog.BackupRecord{
		Resource: "lcm", Kind: catalog.BackupKindSelf, BackupID: id, StartedAt: at, FinishedAt: at, Outcome: catalog.OutcomeSucceeded,
		Size: 8192, ManifestSHA256: strings.Repeat("b", 64), Actor: lcmActor,
	}
	rowID, err := x.app.Catalog.AddBackup(x.ctx, rec)
	if err != nil {
		x.t.Fatal(err)
	}
	if copyState != "" {
		if err := x.app.Catalog.SetBackupCopy(x.ctx, rowID, copyState, copyErr); err != nil {
			x.t.Fatal(err)
		}
	}
}

func TestSelfBackupsAndTheirCopyFailureNeedAttention(t *testing.T) {
	x := newSite(t)
	got := x.call("GET", v1+"/self-backups", nil).want(http.StatusOK).obj()
	if got["enabled"] != true || got["copyDir"] != "" || len(got["items"].([]any)) != 0 {
		t.Fatalf("empty self backups = %v", got)
	}
	x.call("GET", v1+"/self-backups", nil, bearer(x.ingest)).wantError(http.StatusForbidden, "forbidden")

	now := time.Now()
	x.selfBackup("20261101T030000Z-0a1b2c3d", "", "", now.Add(-48*time.Hour))
	x.selfBackup("20261102T030000Z-0a1b2c3d", catalog.CopyCopied, "", now.Add(-24*time.Hour))
	if kinds := attentionKinds(x.call("GET", v1+"/attention", nil).want(http.StatusOK).items()); len(kinds) != 0 {
		t.Fatalf("attention with a good copy = %v", kinds)
	}

	x.selfBackup("20261103T030000Z-0a1b2c3d", catalog.CopyFailed, "the copy directory is not available: stat /mnt/backup: no such file or directory", now)
	items := x.call("GET", v1+"/self-backups", nil).want(http.StatusOK).obj()["items"].([]any)
	if len(items) != 3 {
		t.Fatalf("items = %v", items)
	}
	newest := items[0].(map[string]any)
	if newest["backupId"] != "20261103T030000Z-0a1b2c3d" || newest["copyState"] != "failed" || !strings.Contains(newest["copyError"].(string), "not available") {
		t.Errorf("newest = %v", newest)
	}
	if items[1].(map[string]any)["copyState"] != "copied" || items[2].(map[string]any)["copyState"] != "" {
		t.Errorf("older = %v %v", items[1], items[2])
	}

	att := x.call("GET", v1+"/attention", nil).want(http.StatusOK).items()
	if len(att) != 1 || att[0]["kind"] != "backup" || att[0]["subject"] != "lcm" || att[0]["ref"] != "20261103T030000Z-0a1b2c3d" || att[0]["severity"] != "warning" {
		t.Fatalf("attention = %v", att)
	}
	if title := att[0]["title"].(map[string]any); title["code"] != "attention.backupCopyFailed" {
		t.Errorf("title = %v", title)
	}
	if detail := att[0]["detail"].(map[string]any); !strings.Contains(detail["message"].(string), "not available") {
		t.Errorf("detail = %v", detail)
	}

	// The next backup that is copied clears it.
	x.selfBackup("20261104T030000Z-0a1b2c3d", catalog.CopyCopied, "", now.Add(24*time.Hour))
	if kinds := attentionKinds(x.call("GET", v1+"/attention", nil).want(http.StatusOK).items()); len(kinds) != 0 {
		t.Errorf("attention after a good copy = %v", kinds)
	}
}
