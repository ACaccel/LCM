// Package enroll admits remote machines: an administrator creates a
// one-time enrollment code for a machine resource of adapter "agent", and
// the join command on that machine exchanges the code for the machine's own
// credential. Codes expire after an hour and work once; only SHA-256 hashes
// of codes and credentials are stored, and neither ever reaches a log or
// an audit entry.
//
// A credential authenticates one machine and nothing else: the API resolves
// it only on the agent routes, and every report it sends belongs to the
// machine it was issued for. Revoking it rejects all later requests.
package enroll

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/ACaccel/lcm/internal/audit"
	"github.com/ACaccel/lcm/internal/auth"
	"github.com/ACaccel/lcm/internal/clock"
	"github.com/ACaccel/lcm/internal/model"
	"github.com/ACaccel/lcm/internal/resource"
	"github.com/ACaccel/lcm/internal/store"
)

const (
	// CodePrefix starts every enrollment code.
	CodePrefix = "lcm_join_"
	// CredentialPrefix starts every machine credential. It differs from
	// the API token prefix, so a credential never authenticates as a token.
	CredentialPrefix = "lcm_agent_"
	// CodeTTL is how long a code can be exchanged.
	CodeTTL = time.Hour
	// seenGranularity bounds how often a report rewrites the agent row
	// when nothing it reports changed.
	seenGranularity = time.Minute
)

// Items a remote machine's root-owned agent configuration can grant.
const (
	GrantMonitor  = "monitor"
	GrantSecurity = "security"
)

// knownGrants are the items an agent may report; anything else is refused.
var knownGrants = []string{GrantMonitor, GrantSecurity}

var (
	// ErrInvalidCode covers an unknown, used, cancelled and expired code
	// alike, so the answer reveals nothing about which.
	ErrInvalidCode = errors.New("enroll: the enrollment code is invalid, used or expired")
	// ErrUnauthenticated means a missing, unknown or revoked credential.
	ErrUnauthenticated = errors.New("enroll: invalid or revoked machine credential")
	// ErrActive refuses a new code while the machine has a credential.
	ErrActive = resource.TypeError("enroll: the machine already has an active credential; revoke it first", resource.ErrPrecondition)
	// ErrNotAgent refuses a code for anything but a managed agent machine.
	ErrNotAgent = resource.TypeError("enroll: only a managed machine with adapter agent can be enrolled", resource.ErrPrecondition)
	// ErrNothingToRevoke means the machine has neither a credential nor an
	// open code.
	ErrNothingToRevoke = resource.TypeError("enroll: the machine has no active credential or open enrollment code", resource.ErrPrecondition)
)

// Config supplies the collaborators.
type Config struct {
	DB    *store.DB
	Audit *audit.Log
	Clock clock.Clock
}

// Enroller creates codes, exchanges them for credentials and verifies,
// revokes and prunes credentials.
type Enroller struct {
	db    *store.DB
	audit *audit.Log
	clk   clock.Clock
}

// New returns an Enroller.
func New(c Config) (*Enroller, error) {
	if c.DB == nil || c.Audit == nil {
		return nil, errors.New("enroll: DB and Audit are required")
	}
	if c.Clock == nil {
		c.Clock = clock.Real()
	}
	return &Enroller{db: c.DB, audit: c.Audit, clk: c.Clock}, nil
}

// Enrollment describes a code without the code itself.
type Enrollment struct {
	ID         string    `json:"id"`
	ResourceID string    `json:"resourceId"`
	CreatedAt  time.Time `json:"createdAt"`
	ExpiresAt  time.Time `json:"expiresAt"`
}

// AgentInfo is what an agent says about itself. It is untrusted input from
// the machine and only ever displayed.
type AgentInfo struct {
	Version  string   `json:"version"`
	Commit   string   `json:"commit"`
	Platform string   `json:"platform"`
	Grants   []string `json:"grants"`
	// Dropped is the cumulative number of reports the agent's buffer lost.
	Dropped int64 `json:"dropped"`
}

var (
	commitRe   = regexp.MustCompile(`^[0-9a-f]{0,64}$`)
	platformRe = regexp.MustCompile(`^linux-[a-z0-9]{1,16}$`)
)

// Validate bounds what an agent reports about itself.
func (i AgentInfo) Validate() error {
	var is model.Issues
	if i.Version == "" || utf8.RuneCountInString(i.Version) > 64 || strings.ContainsFunc(i.Version, func(r rune) bool { return !unicode.IsPrint(r) }) {
		is = append(is, model.Issue{Path: "agent.version", Message: "use 1 to 64 printable characters"})
	}
	if !commitRe.MatchString(i.Commit) {
		is = append(is, model.Issue{Path: "agent.commit", Message: "use up to 64 lowercase hexadecimal characters"})
	}
	if !platformRe.MatchString(i.Platform) {
		is = append(is, model.Issue{Path: "agent.platform", Message: "use linux-<arch>"})
	}
	if len(i.Grants) > len(knownGrants) {
		is = append(is, model.Issue{Path: "agent.grants", Message: "too many grants"})
	}
	seen := map[string]bool{}
	for n, g := range i.Grants {
		if !slices.Contains(knownGrants, g) || seen[g] {
			is = append(is, model.Issue{Path: fmt.Sprintf("agent.grants[%d]", n), Message: "unknown or repeated item"})
		}
		seen[g] = true
	}
	if i.Dropped < 0 || i.Dropped > 1e12 {
		is = append(is, model.Issue{Path: "agent.dropped", Message: "must be between 0 and 10^12"})
	}
	return is.Err()
}

// Principal is the machine a verified credential speaks for.
type Principal struct {
	CredentialID string
	ResourceID   string
	// Name is the machine's name when the credential was verified.
	Name string
}

// Actor is the audit actor of requests made with the credential.
func (p Principal) Actor() auth.Actor {
	return auth.Actor{Kind: auth.KindToken, ID: "agent:" + p.CredentialID, Name: "agent:" + p.Name}
}

// Joined is the result of a successful exchange.
type Joined struct {
	Principal
	// Credential is the secret, returned only here.
	Credential string
}

// Credential describes a machine credential without its secret.
type Credential struct {
	ID        string    `json:"id"`
	CreatedAt time.Time `json:"createdAt"`
	// LastSeenAt is the last request with the credential; nil until the
	// agent first reports.
	LastSeenAt *time.Time `json:"lastSeenAt"`
	RevokedAt  *time.Time `json:"revokedAt"`
	// RevokeReason is the administrator's reason, empty while active.
	RevokeReason string    `json:"revokeReason"`
	Agent        AgentInfo `json:"agent"`
}

// State is a machine's enrollment state: its newest credential, active or
// revoked, and the open code if there is one.
type State struct {
	// State is notEnrolled, pending (an open code, no active credential),
	// active or revoked.
	State      string      `json:"state"`
	Credential *Credential `json:"credential"`
	Enrollment *Enrollment `json:"enrollment"`
}

// Enrollment states.
const (
	StateNotEnrolled = "notEnrolled"
	StatePending     = "pending"
	StateActive      = "active"
	StateRevoked     = "revoked"
)

func secret(prefix string) string {
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		panic("enroll: random source unavailable")
	}
	return prefix + base64.RawURLEncoding.EncodeToString(raw)
}

func hash(s string) []byte {
	d := sha256.Sum256([]byte(s))
	return d[:]
}

// shape is the form of codes and credentials: the prefix and 43 base64url
// characters. Anything else is refused before a database lookup.
func shape(s, prefix string) bool {
	rest, ok := strings.CutPrefix(s, prefix)
	if !ok || len(rest) != 43 {
		return false
	}
	_, err := base64.RawURLEncoding.DecodeString(rest)
	return err == nil
}

// ValidCode reports whether s has the form of an enrollment code.
func ValidCode(s string) bool { return shape(s, CodePrefix) }

// ValidCredential reports whether s has the form of a machine credential.
func ValidCredential(s string) bool { return shape(s, CredentialPrefix) }

// agentMachine checks, inside tx, that id is a managed machine of adapter
// agent and returns its name.
func agentMachine(ctx context.Context, tx *sql.Tx, id string) (string, error) {
	var name, typ, adapter, phase string
	err := tx.QueryRowContext(ctx, `SELECT name,type,adapter,phase FROM resources WHERE id=?`, id).Scan(&name, &typ, &adapter, &phase)
	if errors.Is(err, sql.ErrNoRows) {
		return "", resource.ErrNotFound
	}
	if err != nil {
		return "", err
	}
	if typ != model.ResourceMachine || adapter != model.AdapterAgent || phase != resource.PhaseManaged {
		return "", ErrNotAgent
	}
	return name, nil
}

// Create issues a code for the machine with the immutable ID id. It is
// refused while the machine has an active credential; an open code of the
// machine is cancelled. The code is returned only here.
func (e *Enroller) Create(ctx context.Context, id string) (Enrollment, string, error) {
	actor, ok := auth.ActorFrom(ctx)
	if !ok {
		return Enrollment{}, "", audit.ErrNoActor
	}
	now := e.clk.Now()
	code := secret(CodePrefix)
	en := Enrollment{ID: store.NewID(), ResourceID: id, CreatedAt: now.UTC().Truncate(time.Millisecond), ExpiresAt: now.Add(CodeTTL).UTC().Truncate(time.Millisecond)}
	err := e.db.Write(ctx, func(tx *sql.Tx) error {
		name, err := agentMachine(ctx, tx, id)
		if err != nil {
			return err
		}
		var active int
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM machine_credentials WHERE resource_id=? AND revoked_at IS NULL`, id).Scan(&active); err != nil {
			return err
		}
		if active > 0 {
			return ErrActive
		}
		res, err := tx.ExecContext(ctx, `UPDATE machine_enrollments SET cancelled_at=? WHERE resource_id=? AND used_at IS NULL AND cancelled_at IS NULL AND expires_at>?`, now.UnixMilli(), id, now.UnixMilli())
		if err != nil {
			return err
		}
		cancelled, _ := res.RowsAffected()
		if _, err := tx.ExecContext(ctx, `INSERT INTO machine_enrollments(id,resource_id,code_hash,created_at,expires_at,actor_kind,actor_id,actor_name) VALUES(?,?,?,?,?,?,?,?)`,
			en.ID, id, hash(code), en.CreatedAt.UnixMilli(), en.ExpiresAt.UnixMilli(), string(actor.Kind), actor.ID, actor.Name); err != nil {
			return err
		}
		return e.audit.RecordTx(ctx, tx, "machine.enrollment.create", name, audit.OutcomeOK,
			map[string]any{"resourceId": id, "enrollmentId": en.ID, "expiresAt": en.ExpiresAt, "cancelled": cancelled})
	})
	if err != nil {
		return Enrollment{}, "", err
	}
	return en, code, nil
}

// Exchange uses a code once and returns the machine's new credential. The
// machine's device identity binding is cleared in the same transaction, so
// the first report of the new credential binds the machine that joined:
// issuing a code is the administrator's decision to accept it.
func (e *Enroller) Exchange(ctx context.Context, code string, info AgentInfo) (Joined, error) {
	if !ValidCode(code) {
		return Joined{}, ErrInvalidCode
	}
	if err := info.Validate(); err != nil {
		return Joined{}, err
	}
	grants, err := json.Marshal(normalGrants(info.Grants))
	if err != nil {
		return Joined{}, err
	}
	now := e.clk.Now()
	out := Joined{Credential: secret(CredentialPrefix)}
	out.CredentialID = store.NewID()
	var enrollmentID string
	err = e.db.Write(ctx, func(tx *sql.Tx) error {
		err := tx.QueryRowContext(ctx, `SELECT id,resource_id FROM machine_enrollments WHERE code_hash=? AND used_at IS NULL AND cancelled_at IS NULL AND expires_at>?`,
			hash(code), now.UnixMilli()).Scan(&enrollmentID, &out.ResourceID)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrInvalidCode
		}
		if err != nil {
			return err
		}
		if out.Name, err = agentMachine(ctx, tx, out.ResourceID); err != nil {
			if errors.Is(err, ErrNotAgent) || errors.Is(err, resource.ErrNotFound) {
				return ErrInvalidCode
			}
			return err
		}
		var active int
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM machine_credentials WHERE resource_id=? AND revoked_at IS NULL`, out.ResourceID).Scan(&active); err != nil {
			return err
		}
		if active > 0 {
			return ErrInvalidCode
		}
		if _, err := tx.ExecContext(ctx, `UPDATE machine_enrollments SET used_at=?,credential_id=? WHERE id=?`, now.UnixMilli(), out.CredentialID, enrollmentID); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO machine_credentials(id,resource_id,secret_hash,enrollment_id,created_at,last_seen_at,agent_version,agent_commit,agent_platform,grants,dropped) VALUES(?,?,?,?,?,NULL,?,?,?,?,?)`,
			out.CredentialID, out.ResourceID, hash(out.Credential), enrollmentID, now.UnixMilli(), info.Version, info.Commit, info.Platform, string(grants), info.Dropped); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `UPDATE resource_status SET identity_hash='',updated_at=? WHERE resource_id=?`, now.UnixMilli(), out.ResourceID); err != nil {
			return err
		}
		actx := auth.WithActor(ctx, out.Actor())
		return e.audit.RecordTx(actx, tx, "machine.enrollment.use", out.Name, audit.OutcomeOK,
			map[string]any{"resourceId": out.ResourceID, "enrollmentId": enrollmentID, "credentialId": out.CredentialID, "agentVersion": info.Version, "platform": info.Platform, "grants": normalGrants(info.Grants)})
	})
	if err != nil {
		return Joined{}, err
	}
	return out, nil
}

func normalGrants(g []string) []string {
	out := slices.Clone(g)
	slices.Sort(out)
	if out == nil {
		out = []string{}
	}
	return out
}

// Verify resolves a credential. A revoked credential, or one of a machine
// that is no longer active, is ErrUnauthenticated.
func (e *Enroller) Verify(ctx context.Context, credential string) (Principal, error) {
	if !ValidCredential(credential) {
		return Principal{}, ErrUnauthenticated
	}
	var p Principal
	var phase string
	err := e.db.Reader().QueryRowContext(ctx, `SELECT c.id,c.resource_id,r.name,r.phase FROM machine_credentials c JOIN resources r ON r.id=c.resource_id WHERE c.secret_hash=? AND c.revoked_at IS NULL`,
		hash(credential)).Scan(&p.CredentialID, &p.ResourceID, &p.Name, &phase)
	if errors.Is(err, sql.ErrNoRows) {
		return Principal{}, ErrUnauthenticated
	}
	if err != nil {
		return Principal{}, fmt.Errorf("enroll: verify credential: %w", err)
	}
	if phase == resource.PhaseUnmanaged {
		return Principal{}, ErrUnauthenticated
	}
	return p, nil
}

// Seen records what the agent reported about itself with an accepted
// request. Unchanged information is rewritten at most once a minute.
func (e *Enroller) Seen(ctx context.Context, p Principal, info AgentInfo) error {
	if err := info.Validate(); err != nil {
		return err
	}
	grants, err := json.Marshal(normalGrants(info.Grants))
	if err != nil {
		return err
	}
	now := e.clk.Now().UnixMilli()
	return e.db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `UPDATE machine_credentials SET last_seen_at=?,agent_version=?,agent_commit=?,agent_platform=?,grants=?,dropped=? WHERE id=? AND revoked_at IS NULL
			AND (last_seen_at IS NULL OR last_seen_at<=? OR agent_version!=? OR agent_commit!=? OR agent_platform!=? OR grants!=? OR dropped!=?)`,
			now, info.Version, info.Commit, info.Platform, string(grants), info.Dropped, p.CredentialID,
			now-seenGranularity.Milliseconds(), info.Version, info.Commit, info.Platform, string(grants), info.Dropped)
		return err
	})
}

// Revoked is what Revoke ended.
type Revoked struct {
	CredentialID string `json:"credentialId"`
	Cancelled    int64  `json:"cancelled"`
}

// Revoke revokes the machine's active credential and cancels its open code.
func (e *Enroller) Revoke(ctx context.Context, id, reason string) (Revoked, error) {
	var out Revoked
	err := e.db.Write(ctx, func(tx *sql.Tx) error {
		var err error
		out, err = e.RevokeTx(ctx, tx, id, reason)
		if err != nil {
			return err
		}
		if out.CredentialID == "" && out.Cancelled == 0 {
			return ErrNothingToRevoke
		}
		return nil
	})
	return out, err
}

// RevokeTx is Revoke inside the caller's transaction, used when a machine
// stops being managed. It records an audit entry only when it ended
// something.
func (e *Enroller) RevokeTx(ctx context.Context, tx *sql.Tx, id, reason string) (Revoked, error) {
	var out Revoked
	var name string
	if err := tx.QueryRowContext(ctx, `SELECT name FROM resources WHERE id=?`, id).Scan(&name); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return out, resource.ErrNotFound
		}
		return out, err
	}
	now := e.clk.Now().UnixMilli()
	err := tx.QueryRowContext(ctx, `SELECT id FROM machine_credentials WHERE resource_id=? AND revoked_at IS NULL`, id).Scan(&out.CredentialID)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return out, err
	}
	if out.CredentialID != "" {
		if _, err := tx.ExecContext(ctx, `UPDATE machine_credentials SET revoked_at=?,revoke_reason=? WHERE id=?`, now, reason, out.CredentialID); err != nil {
			return out, err
		}
	}
	res, err := tx.ExecContext(ctx, `UPDATE machine_enrollments SET cancelled_at=? WHERE resource_id=? AND used_at IS NULL AND cancelled_at IS NULL AND expires_at>?`, now, id, now)
	if err != nil {
		return out, err
	}
	out.Cancelled, _ = res.RowsAffected()
	if out.CredentialID == "" && out.Cancelled == 0 {
		return out, nil
	}
	return out, e.audit.RecordTx(ctx, tx, "machine.credential.revoke", name, audit.OutcomeOK,
		map[string]any{"resourceId": id, "credentialId": out.CredentialID, "cancelled": out.Cancelled, "reason": reason})
}

// State reads the machine's enrollment state.
func (e *Enroller) State(ctx context.Context, id string) (State, error) {
	db := e.db.Reader()
	now := e.clk.Now()
	out := State{State: StateNotEnrolled}
	var (
		c             Credential
		created       int64
		seen, revoked sql.NullInt64
		grants        string
	)
	err := db.QueryRowContext(ctx, `SELECT id,created_at,last_seen_at,revoked_at,revoke_reason,agent_version,agent_commit,agent_platform,grants,dropped FROM machine_credentials WHERE resource_id=? ORDER BY revoked_at IS NULL DESC, created_at DESC LIMIT 1`, id).
		Scan(&c.ID, &created, &seen, &revoked, &c.RevokeReason, &c.Agent.Version, &c.Agent.Commit, &c.Agent.Platform, &grants, &c.Agent.Dropped)
	switch {
	case err == nil:
		c.CreatedAt = time.UnixMilli(created).UTC()
		c.LastSeenAt = optTime(seen)
		c.RevokedAt = optTime(revoked)
		if err := json.Unmarshal([]byte(grants), &c.Agent.Grants); err != nil {
			return State{}, err
		}
		out.Credential = &c
		out.State = StateActive
		if c.RevokedAt != nil {
			out.State = StateRevoked
		}
	case !errors.Is(err, sql.ErrNoRows):
		return State{}, err
	}
	var en Enrollment
	var expires int64
	err = db.QueryRowContext(ctx, `SELECT id,created_at,expires_at FROM machine_enrollments WHERE resource_id=? AND used_at IS NULL AND cancelled_at IS NULL AND expires_at>? ORDER BY created_at DESC LIMIT 1`, id, now.UnixMilli()).
		Scan(&en.ID, &created, &expires)
	switch {
	case err == nil:
		en.ResourceID, en.CreatedAt, en.ExpiresAt = id, time.UnixMilli(created).UTC(), time.UnixMilli(expires).UTC()
		out.Enrollment = &en
		if out.State != StateActive {
			out.State = StatePending
		}
	case !errors.Is(err, sql.ErrNoRows):
		return State{}, err
	}
	return out, nil
}

func optTime(n sql.NullInt64) *time.Time {
	if !n.Valid {
		return nil
	}
	t := time.UnixMilli(n.Int64).UTC()
	return &t
}
