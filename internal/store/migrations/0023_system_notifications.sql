-- System notifications: failures that no policy reported, sent through the
-- security notification channels. Times are Unix milliseconds (UTC).

-- One row of operator switches, one per kind of automatic notice. No row
-- means every kind is on at version 0.
CREATE TABLE system_notice_settings (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    version   INTEGER NOT NULL,
    run       INTEGER NOT NULL CHECK (run IN (0, 1)),
    health    INTEGER NOT NULL CHECK (health IN (0, 1)),
    backup    INTEGER NOT NULL CHECK (backup IN (0, 1)),
    deploy    INTEGER NOT NULL CHECK (deploy IN (0, 1))
);

-- The bounded, durable queue. key is the stable identity of the event (run
-- id, resource and transition, backup id), so the same event never makes
-- two rows; the row stays after delivery as the record of what was sent.
CREATE TABLE system_notices (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    key        TEXT    NOT NULL UNIQUE,
    kind       TEXT    NOT NULL CHECK (kind IN ('run', 'health', 'backup', 'deploy', 'policy')),
    severity   TEXT    NOT NULL CHECK (severity IN ('info', 'warning', 'critical')),
    -- code names the translatable title; resource is the policy, service or
    -- machine it concerns.
    code       TEXT    NOT NULL,
    resource   TEXT    NOT NULL DEFAULT '',
    summary    TEXT    NOT NULL,
    created_at INTEGER NOT NULL,
    state      TEXT    NOT NULL CHECK (state IN ('pending', 'sent', 'expired', 'dropped')),
    attempts   INTEGER NOT NULL DEFAULT 0,
    next_at    INTEGER NOT NULL,
    sent_at    INTEGER,
    last_error TEXT    NOT NULL DEFAULT ''
);
CREATE INDEX system_notices_due ON system_notices (next_at) WHERE state = 'pending';
CREATE INDEX system_notices_kind ON system_notices (kind, id);
CREATE INDEX system_notices_age ON system_notices (created_at) WHERE state <> 'pending';

-- Cursors and counters of the sweeps, by name.
CREATE TABLE system_notice_progress (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
) WITHOUT ROWID;

-- The down episodes the sweep has seen, so a recovery is announced only for
-- an episode that was announced, and once.
CREATE TABLE system_health_episodes (
    resource   TEXT    PRIMARY KEY,
    down_since INTEGER NOT NULL,
    notified   INTEGER NOT NULL CHECK (notified IN (0, 1)),
    recovered  INTEGER NOT NULL DEFAULT 0 CHECK (recovered IN (0, 1))
) WITHOUT ROWID;

-- The sweep for failed runs reads finished_at in order.
CREATE INDEX runs_failed_finished ON runs (finished_at) WHERE status IN ('failed', 'interrupted');
