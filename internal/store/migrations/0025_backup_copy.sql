-- The second copy of a self backup (LCM_SELF_BACKUP_COPY_DIR): whether it was
-- made, and why not. Empty copy_state means no copy was configured when the
-- backup was made. Other kinds of backup leave both columns empty.
ALTER TABLE backups ADD COLUMN copy_state TEXT NOT NULL DEFAULT '' CHECK (copy_state IN ('', 'copied', 'failed'));
ALTER TABLE backups ADD COLUMN copy_error TEXT NOT NULL DEFAULT '';
