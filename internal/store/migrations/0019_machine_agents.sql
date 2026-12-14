-- Remote machines report through an agent (machine adapter 'agent'). An
-- administrator creates a one-time enrollment code for a machine resource;
-- the join command on that machine exchanges it for the machine's own
-- credential. Only SHA-256 hashes of codes and credentials are stored.
-- Observations reuse the resource observation tables, keyed by resource ID.
-- Times are Unix milliseconds (UTC).

CREATE TABLE machine_enrollments (
    id            TEXT    PRIMARY KEY,
    resource_id   TEXT    NOT NULL REFERENCES resources (id),
    code_hash     BLOB    NOT NULL UNIQUE,
    created_at    INTEGER NOT NULL,
    expires_at    INTEGER NOT NULL,
    used_at       INTEGER,
    cancelled_at  INTEGER,
    credential_id TEXT    NOT NULL DEFAULT '',
    actor_kind    TEXT    NOT NULL,
    actor_id      TEXT    NOT NULL,
    actor_name    TEXT    NOT NULL
) WITHOUT ROWID;
CREATE INDEX machine_enrollments_resource ON machine_enrollments (resource_id, created_at);
-- Retention deletes codes that expired (and so are finished) before its cutoff.
CREATE INDEX machine_enrollments_expires ON machine_enrollments (expires_at);

CREATE TABLE machine_credentials (
    id             TEXT    PRIMARY KEY,
    resource_id    TEXT    NOT NULL REFERENCES resources (id),
    secret_hash    BLOB    NOT NULL UNIQUE,
    enrollment_id  TEXT    NOT NULL,
    created_at     INTEGER NOT NULL,
    revoked_at     INTEGER,
    revoke_reason  TEXT    NOT NULL DEFAULT '',
    last_seen_at   INTEGER,
    agent_version  TEXT    NOT NULL DEFAULT '',
    agent_commit   TEXT    NOT NULL DEFAULT '',
    agent_platform TEXT    NOT NULL DEFAULT '',
    -- Management items the root-owned agent configuration grants, as the
    -- agent reports them (JSON array of item keys).
    grants         TEXT    NOT NULL DEFAULT '[]',
    -- Reports the agent dropped from its bounded buffer, cumulative.
    dropped        INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
-- A machine has at most one active credential.
CREATE UNIQUE INDEX machine_credentials_active ON machine_credentials (resource_id) WHERE revoked_at IS NULL;
CREATE INDEX machine_credentials_revoked ON machine_credentials (revoked_at) WHERE revoked_at IS NOT NULL;
