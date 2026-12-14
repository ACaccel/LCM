-- Git config sources and the ownership records of the documents they applied
-- are removed. The documents themselves are untouched: resources, policies
-- and modules keep their content and versions.
DROP INDEX IF EXISTS config_ownership_source;
DROP TABLE IF EXISTS config_ownership;
DROP TABLE IF EXISTS config_ownership_v1;
DROP TABLE IF EXISTS config_sources;
