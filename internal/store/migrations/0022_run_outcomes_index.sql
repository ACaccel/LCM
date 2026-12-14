-- The daily outcome counts of the console (engine.RunOutcomesByDay) filter
-- finished runs by status and creation time and group by policy. This index
-- covers the whole query.
CREATE INDEX runs_outcomes ON runs (status, created_at, policy);
