package security

import (
	"database/sql"
	"errors"
	"testing"
	"time"
)

// A credential reports for its own machine only: input naming another
// machine is refused and audited, input without a machine is the
// credential's, and the local collector reports for the configured machine.
func TestIngestIsBoundToTheCredentialsMachine(t *testing.T) {
	f := setup(t)
	if err := f.cfg.DB.Write(f.ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(f.ctx, `INSERT INTO resources(id,name,type,adapter,phase,version,created_at,updated_at) VALUES('machine-b','edge','machine','agent','managed',1,0,0)`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	e := f.event("from-b")
	e.MachineID = ""
	r, err := f.m.IngestFor(f.ctx, "machine-b", e)
	if err != nil || r.IncidentID == "" {
		t.Fatalf("own event: %+v %v", r, err)
	}
	items := f.incidents(t)
	if len(items) != 1 || items[0].MachineID != "machine-b" {
		t.Fatalf("incidents %+v", items)
	}
	e = f.event("b-as-a")
	if _, err := f.m.IngestFor(f.ctx, "machine-b", e); !errors.Is(err, ErrOtherMachine) {
		t.Fatalf("event for another machine: %v", err)
	}
	e = f.event("local-as-b")
	e.MachineID = "machine-b"
	if _, err := f.m.Ingest(f.ctx, e); !errors.Is(err, ErrOtherMachine) {
		t.Fatalf("local collector for a remote machine: %v", err)
	}
	traffic := Traffic{MachineID: "machine-a", Category: "api", WindowStart: f.clk.Now().Add(-time.Minute), WindowEnd: f.clk.Now(), Requests: 1}
	if _, err := f.m.IngestTrafficFor(f.ctx, "machine-b", traffic); !errors.Is(err, ErrOtherMachine) {
		t.Fatalf("traffic for another machine: %v", err)
	}
	traffic.MachineID = ""
	if _, err := f.m.IngestTrafficFor(f.ctx, "machine-b", traffic); err != nil {
		t.Fatalf("own traffic: %v", err)
	}
	var denied int
	if err := f.cfg.DB.Reader().QueryRow(`SELECT COUNT(*) FROM audit_log WHERE outcome='denied' AND action IN ('security.ingest','security.traffic')`).Scan(&denied); err != nil || denied != 3 {
		t.Fatalf("denied audit entries %d %v", denied, err)
	}
}
