-- Notification tiers of security incidents. Every incident is still
-- recorded; the tier, fixed when an incident opens, decides whether the
-- "important" preset notifies. Rows from before this migration get their
-- tier when the security component starts (empty means not classified yet).
-- ended_at marks one-shot conditions closed after a quiet day: such an
-- incident keeps state 'resolved' for the detector's bookkeeping (a new
-- report opens a new incident) and is shown as ended, not recovered.
-- Times are Unix milliseconds (UTC).
ALTER TABLE security_incidents ADD COLUMN tier TEXT NOT NULL DEFAULT '';
ALTER TABLE security_incidents ADD COLUMN ended_at INTEGER;
CREATE INDEX security_incidents_tier ON security_incidents(tier, seq);

-- Existing installations move to the "important" preset, the new default;
-- the history keeps "all" for the versions that notified everything.
ALTER TABLE security_settings ADD COLUMN preset TEXT NOT NULL DEFAULT 'important';
ALTER TABLE security_settings ADD COLUMN grace_seconds INTEGER NOT NULL DEFAULT 900;
ALTER TABLE security_settings_history ADD COLUMN preset TEXT NOT NULL DEFAULT 'all';
ALTER TABLE security_settings_history ADD COLUMN grace_seconds INTEGER NOT NULL DEFAULT 900;
