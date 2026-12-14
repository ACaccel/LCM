package enroll_test

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/ACaccel/lcm/internal/audit"
	"github.com/ACaccel/lcm/internal/auth"
	"github.com/ACaccel/lcm/internal/clock"
	"github.com/ACaccel/lcm/internal/enroll"
	"github.com/ACaccel/lcm/internal/model"
	"github.com/ACaccel/lcm/internal/resource"
	"github.com/ACaccel/lcm/internal/store"
	"github.com/ACaccel/lcm/internal/store/storetest"
)

var admin = auth.Actor{Kind: auth.KindUser, ID: "1", Name: "admin"}

type env struct {
	db  *store.DB
	clk *clock.Fake
	e   *enroll.Enroller
	ctx context.Context
}

func newEnv(t *testing.T) *env {
	t.Helper()
	db := storetest.Open(t)
	clk := clock.NewFake(time.UnixMilli(1_800_000_000_000))
	e, err := enroll.New(enroll.Config{DB: db, Audit: audit.New(db, audit.WithClock(clk.Now)), Clock: clk})
	if err != nil {
		t.Fatal(err)
	}
	return &env{db: db, clk: clk, e: e, ctx: auth.WithActor(context.Background(), admin)}
}

// machine inserts a resource row directly; the enroller reads only the
// registry row and the status row.
func (v *env) machine(t *testing.T, id, name, adapter, phase string) {
	t.Helper()
	err := v.db.Write(v.ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(v.ctx, `INSERT INTO resources(id,name,type,adapter,phase,version,created_at,updated_at) VALUES(?,?,?,?,?,1,0,0)`, id, name, model.ResourceMachine, adapter, phase); err != nil {
			return err
		}
		_, err := tx.ExecContext(v.ctx, `INSERT INTO resource_status(resource_id,identity_hash,status,updated_at) VALUES(?,'bound-hash','{}',0)`, id)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
}

var info = enroll.AgentInfo{Version: "v1.2.3", Commit: "abc123", Platform: "linux-amd64", Grants: []string{"security", "monitor"}}

func TestCodeIsSingleUseAndBindsTheMachine(t *testing.T) {
	v := newEnv(t)
	v.machine(t, "m1", "edge", model.AdapterAgent, resource.PhaseManaged)
	en, code, err := v.e.Create(v.ctx, "m1")
	if err != nil {
		t.Fatal(err)
	}
	if !enroll.ValidCode(code) || !strings.HasPrefix(code, enroll.CodePrefix) {
		t.Fatalf("code %q has the wrong form", code)
	}
	if !en.ExpiresAt.Equal(v.clk.Now().Add(time.Hour).UTC().Truncate(time.Millisecond)) {
		t.Fatalf("expires %v, want an hour from now", en.ExpiresAt)
	}
	joined, err := v.e.Exchange(context.Background(), code, info)
	if err != nil {
		t.Fatal(err)
	}
	if joined.ResourceID != "m1" || joined.Name != "edge" || !enroll.ValidCredential(joined.Credential) {
		t.Fatalf("joined = %+v", joined)
	}
	if _, err := v.e.Exchange(context.Background(), code, info); !errors.Is(err, enroll.ErrInvalidCode) {
		t.Fatalf("second exchange: %v, want ErrInvalidCode", err)
	}
	p, err := v.e.Verify(context.Background(), joined.Credential)
	if err != nil || p.ResourceID != "m1" || p.CredentialID != joined.CredentialID {
		t.Fatalf("verify = %+v, %v", p, err)
	}
	var identity string
	if err := v.db.Reader().QueryRow(`SELECT identity_hash FROM resource_status WHERE resource_id='m1'`).Scan(&identity); err != nil || identity != "" {
		t.Fatalf("identity binding = %q, %v; the exchange must clear it", identity, err)
	}
	st, err := v.e.State(v.ctx, "m1")
	if err != nil || st.State != enroll.StateActive || st.Enrollment != nil || st.Credential.Agent.Version != "v1.2.3" ||
		strings.Join(st.Credential.Agent.Grants, ",") != "monitor,security" {
		t.Fatalf("state = %+v, %v", st, err)
	}
}

func TestOnlyHashesAreStored(t *testing.T) {
	v := newEnv(t)
	v.machine(t, "m1", "edge", model.AdapterAgent, resource.PhaseManaged)
	_, code, err := v.e.Create(v.ctx, "m1")
	if err != nil {
		t.Fatal(err)
	}
	joined, err := v.e.Exchange(context.Background(), code, info)
	if err != nil {
		t.Fatal(err)
	}
	for _, secret := range []string{code, joined.Credential, strings.TrimPrefix(code, enroll.CodePrefix), strings.TrimPrefix(joined.Credential, enroll.CredentialPrefix)} {
		for _, q := range []string{
			`SELECT COUNT(*) FROM machine_enrollments WHERE CAST(code_hash AS TEXT) LIKE '%'||?||'%' OR id LIKE '%'||?||'%'`,
			`SELECT COUNT(*) FROM machine_credentials WHERE CAST(secret_hash AS TEXT) LIKE '%'||?||'%' OR id LIKE '%'||?||'%'`,
			`SELECT COUNT(*) FROM audit_log WHERE details LIKE '%'||?||'%' OR target LIKE '%'||?||'%'`,
		} {
			var n int
			if err := v.db.Reader().QueryRow(q, secret, secret).Scan(&n); err != nil || n != 0 {
				t.Fatalf("%s: found the secret %d times (%v)", q, n, err)
			}
		}
	}
}

func TestCodeExpiresAfterAnHour(t *testing.T) {
	v := newEnv(t)
	v.machine(t, "m1", "edge", model.AdapterAgent, resource.PhaseManaged)
	_, code, err := v.e.Create(v.ctx, "m1")
	if err != nil {
		t.Fatal(err)
	}
	v.clk.Advance(time.Hour)
	if _, err := v.e.Exchange(context.Background(), code, info); !errors.Is(err, enroll.ErrInvalidCode) {
		t.Fatalf("exchange at expiry: %v, want ErrInvalidCode", err)
	}
	if st, _ := v.e.State(v.ctx, "m1"); st.State != enroll.StateNotEnrolled {
		t.Fatalf("state after expiry = %s", st.State)
	}
}

func TestNewCodeCancelsTheOpenOne(t *testing.T) {
	v := newEnv(t)
	v.machine(t, "m1", "edge", model.AdapterAgent, resource.PhaseManaged)
	_, first, err := v.e.Create(v.ctx, "m1")
	if err != nil {
		t.Fatal(err)
	}
	_, second, err := v.e.Create(v.ctx, "m1")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := v.e.Exchange(context.Background(), first, info); !errors.Is(err, enroll.ErrInvalidCode) {
		t.Fatalf("cancelled code: %v", err)
	}
	if _, err := v.e.Exchange(context.Background(), second, info); err != nil {
		t.Fatalf("newest code: %v", err)
	}
}

func TestCreateRefusals(t *testing.T) {
	v := newEnv(t)
	v.machine(t, "m1", "edge", model.AdapterAgent, resource.PhaseManaged)
	v.machine(t, "local", "ws", model.AdapterLocal, resource.PhaseManaged)
	v.machine(t, "old", "old", model.AdapterAgent, resource.PhaseRetired)
	_, code, err := v.e.Create(v.ctx, "m1")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := v.e.Exchange(context.Background(), code, info); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		id   string
		want error
	}{
		{"m1", enroll.ErrActive},
		{"local", enroll.ErrNotAgent},
		{"old", enroll.ErrNotAgent},
		{"missing", resource.ErrNotFound},
	} {
		if _, _, err := v.e.Create(v.ctx, tc.id); !errors.Is(err, tc.want) {
			t.Errorf("Create(%s) = %v, want %v", tc.id, err, tc.want)
		}
	}
	if _, _, err := v.e.Create(context.Background(), "m1"); !errors.Is(err, audit.ErrNoActor) {
		t.Errorf("Create without an actor = %v", err)
	}
}

func TestRevokeRejectsTheCredential(t *testing.T) {
	v := newEnv(t)
	v.machine(t, "m1", "edge", model.AdapterAgent, resource.PhaseManaged)
	if _, err := v.e.Revoke(v.ctx, "m1", "nothing"); !errors.Is(err, enroll.ErrNothingToRevoke) {
		t.Fatalf("revoke without credential: %v", err)
	}
	_, code, _ := v.e.Create(v.ctx, "m1")
	joined, err := v.e.Exchange(context.Background(), code, info)
	if err != nil {
		t.Fatal(err)
	}
	r, err := v.e.Revoke(v.ctx, "m1", "compromised")
	if err != nil || r.CredentialID != joined.CredentialID {
		t.Fatalf("revoke = %+v, %v", r, err)
	}
	if _, err := v.e.Verify(context.Background(), joined.Credential); !errors.Is(err, enroll.ErrUnauthenticated) {
		t.Fatalf("verify after revoke: %v", err)
	}
	st, _ := v.e.State(v.ctx, "m1")
	if st.State != enroll.StateRevoked || st.Credential.RevokeReason != "compromised" {
		t.Fatalf("state = %+v", st)
	}
	// A new code after revoke joins again with a new credential.
	_, code, err = v.e.Create(v.ctx, "m1")
	if err != nil {
		t.Fatal(err)
	}
	if st, _ := v.e.State(v.ctx, "m1"); st.State != enroll.StatePending {
		t.Fatalf("state with a new code = %s", st.State)
	}
	again, err := v.e.Exchange(context.Background(), code, info)
	if err != nil || again.CredentialID == joined.CredentialID {
		t.Fatalf("rejoin = %+v, %v", again, err)
	}
	// Revoking cancels an open code as well.
	if _, err := v.e.Revoke(v.ctx, "m1", "again"); err != nil {
		t.Fatal(err)
	}
	_, code, _ = v.e.Create(v.ctx, "m1")
	if r, err := v.e.Revoke(v.ctx, "m1", "cancel"); err != nil || r.Cancelled != 1 || r.CredentialID != "" {
		t.Fatalf("revoke of an open code = %+v, %v", r, err)
	}
	if _, err := v.e.Exchange(context.Background(), code, info); !errors.Is(err, enroll.ErrInvalidCode) {
		t.Fatalf("cancelled code: %v", err)
	}
}

func TestVerifyRefusesMalformedAndUnmanaged(t *testing.T) {
	v := newEnv(t)
	v.machine(t, "m1", "edge", model.AdapterAgent, resource.PhaseManaged)
	_, code, _ := v.e.Create(v.ctx, "m1")
	joined, err := v.e.Exchange(context.Background(), code, info)
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range []string{"", "lcm_agent_", "lcm_" + strings.TrimPrefix(joined.Credential, "lcm_agent_"), joined.Credential + "x", code} {
		if _, err := v.e.Verify(context.Background(), c); !errors.Is(err, enroll.ErrUnauthenticated) {
			t.Errorf("Verify(%q) = %v", c, err)
		}
	}
	if err := v.db.Write(v.ctx, func(tx *sql.Tx) error {
		_, err := tx.Exec(`UPDATE resources SET phase='unmanaged' WHERE id='m1'`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := v.e.Verify(context.Background(), joined.Credential); !errors.Is(err, enroll.ErrUnauthenticated) {
		t.Fatalf("verify of an unmanaged machine: %v", err)
	}
}

func TestAgentInfoIsBounded(t *testing.T) {
	for _, bad := range []enroll.AgentInfo{
		{Version: "", Platform: "linux-amd64"},
		{Version: strings.Repeat("v", 65), Platform: "linux-amd64"},
		{Version: "v1\n", Platform: "linux-amd64"},
		{Version: "v1", Commit: "XYZ", Platform: "linux-amd64"},
		{Version: "v1", Platform: "windows-amd64"},
		{Version: "v1", Platform: "linux-amd64", Grants: []string{"power"}},
		{Version: "v1", Platform: "linux-amd64", Grants: []string{"monitor", "monitor"}},
		{Version: "v1", Platform: "linux-amd64", Dropped: -1},
	} {
		if err := bad.Validate(); err == nil {
			t.Errorf("%+v validated", bad)
		}
	}
}

func TestSeenUpdatesTheAgent(t *testing.T) {
	v := newEnv(t)
	v.machine(t, "m1", "edge", model.AdapterAgent, resource.PhaseManaged)
	_, code, _ := v.e.Create(v.ctx, "m1")
	joined, _ := v.e.Exchange(context.Background(), code, info)
	v.clk.Advance(2 * time.Minute)
	next := info
	next.Version, next.Dropped = "v1.2.4", 3
	if err := v.e.Seen(context.Background(), joined.Principal, next); err != nil {
		t.Fatal(err)
	}
	st, _ := v.e.State(v.ctx, "m1")
	if st.Credential.Agent.Version != "v1.2.4" || st.Credential.Agent.Dropped != 3 || !st.Credential.LastSeenAt.Equal(v.clk.Now().UTC().Truncate(time.Millisecond)) {
		t.Fatalf("credential = %+v", st.Credential)
	}
}
