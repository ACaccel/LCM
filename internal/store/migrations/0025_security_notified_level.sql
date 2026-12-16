-- What the last delivered notification of an incident said, so the next one
-- can tell that the incident became more urgent. notified_level is that
-- notification's level ('' before the first delivery) and notified_thread
-- counts the times a rise in level started a new message.
ALTER TABLE security_incidents ADD COLUMN notified_level TEXT NOT NULL DEFAULT '';
ALTER TABLE security_incidents ADD COLUMN notified_thread INTEGER NOT NULL DEFAULT 0;
