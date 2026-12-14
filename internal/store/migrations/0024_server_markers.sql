-- Durable one-time markers of what the server does once per database, such as
-- seeding the default backup policy: while the marker exists a deleted or
-- paused policy is not created again. Times are Unix milliseconds (UTC).
CREATE TABLE server_markers (
    name   TEXT    PRIMARY KEY,
    set_at INTEGER NOT NULL
) WITHOUT ROWID;
