package store

import (
	"context"
	"testing"
)

// A database that still holds config sources and ownership rows migrates
// cleanly: the tables and their index go, the documents stay.
func TestDropConfigSourcesKeepsDocuments(t *testing.T) {
	db := legacyDB(t, beforeSourceDrop)
	insertResource(t, db, "w", "web", "managed", plainService)
	execAll(t, db,
		`INSERT INTO config_sources(name, repo, branch, path, interval_ms, enabled, created_at, updated_at) VALUES('infra','https://example.invalid/infra.git','main','.',60000,1,1,1)`,
		`INSERT INTO config_ownership VALUES('Resource','web','infra','web.yaml','c1',1,`+quote(plainService)+`,'','','',0,0,1)`,
	)
	if err := migrate(context.Background(), db, testEnv(t)); err != nil {
		t.Fatal(err)
	}
	if v, want := schemaOf(t, db), latestSchema(t); v != want {
		t.Fatalf("schema = %d, want %d", v, want)
	}
	for _, name := range []string{"config_sources", "config_ownership", "config_ownership_v1", "config_ownership_source"} {
		var n int
		if err := db.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE name = ?`, name).Scan(&n); err != nil || n != 0 {
			t.Errorf("%s still exists: %d %v", name, n, err)
		}
	}
	var doc string
	if err := db.QueryRow(`SELECT document FROM resource_versions WHERE resource_id = 'w' AND version = 1`).Scan(&doc); err != nil || doc != plainService {
		t.Fatalf("document = %q %v", doc, err)
	}
}
