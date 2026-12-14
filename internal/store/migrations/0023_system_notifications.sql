-- System notifications: the messages policies address to the server's channels
-- with the notify node's system target, sent through the security
-- notification channels. Times are Unix milliseconds (UTC).

-- The bounded, durable queue. key is the stable identity of the message (the
-- node's idempotency key), so the same message never makes two rows; the row
-- stays after delivery as the record of what was sent.
CREATE TABLE system_notices (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    key        TEXT    NOT NULL UNIQUE,
    severity   TEXT    NOT NULL CHECK (severity IN ('info', 'warning', 'critical')),
    -- resource is the policy that sent the message.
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
CREATE INDEX system_notices_age ON system_notices (created_at) WHERE state <> 'pending';

-- Counters of the queue and the time of the last write probe, by name.
CREATE TABLE system_notice_progress (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
) WITHOUT ROWID;
