-- How long watched files must stay quiet before a further audited change
-- opens a new incident, as an operator setting. The history keeps the value
-- of each version. Seconds; 1800 is the value that was fixed before.
ALTER TABLE security_settings ADD COLUMN change_burst_seconds INTEGER NOT NULL DEFAULT 1800;
ALTER TABLE security_settings_history ADD COLUMN change_burst_seconds INTEGER NOT NULL DEFAULT 1800;
