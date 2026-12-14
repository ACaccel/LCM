-- Security capacity is accounted per machine, so that one remote machine
-- cannot fill what the others (and the local collector) share, and a
-- collector's event identifiers only need to be unique per machine.

-- Events are unique per (machine, event id). Rows of earlier versions name
-- their machine in the stored body.
CREATE TABLE security_events_new (
    seq         INTEGER PRIMARY KEY AUTOINCREMENT,
    machine_id  TEXT    NOT NULL,
    event_id    TEXT    NOT NULL,
    digest      TEXT    NOT NULL,
    received_at INTEGER NOT NULL,
    observed_at INTEGER NOT NULL,
    historical  INTEGER NOT NULL,
    incident_id TEXT    NOT NULL DEFAULT '',
    body        TEXT    NOT NULL,
    UNIQUE (machine_id, event_id)
);
INSERT INTO security_events_new (seq, machine_id, event_id, digest, received_at, observed_at, historical, incident_id, body)
    SELECT seq, COALESCE(json_extract(body, '$.machineId'), ''), event_id, digest, received_at, observed_at, historical, incident_id, body
    FROM security_events;
DROP TABLE security_events;
ALTER TABLE security_events_new RENAME TO security_events;
CREATE INDEX security_events_time ON security_events (received_at);
CREATE INDEX security_events_machine ON security_events (machine_id, seq);

-- Conditions and incidents are counted per machine. A condition of an
-- earlier version takes the machine of its incident; one whose incident is
-- gone stays unassigned and is only ever pruned by age.
ALTER TABLE security_conditions ADD COLUMN machine_id TEXT NOT NULL DEFAULT '';
UPDATE security_conditions SET machine_id = COALESCE(
    (SELECT machine_id FROM security_incidents WHERE security_incidents.id = security_conditions.incident_id), '');
CREATE INDEX security_conditions_machine ON security_conditions (machine_id, updated_at);
CREATE INDEX security_incidents_machine ON security_incidents (machine_id, seq);
