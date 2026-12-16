// Package storetest provides a real SQLite store for tests.
package storetest

import (
	"context"
	"database/sql"
	"io/fs"
	"os"
	"path/filepath"
	"sync"
	"testing"

	"github.com/ACaccel/lcm/internal/store"
)

// migrated is the file of a freshly migrated database, built once per test
// binary. Running every migration for every test dominates the test time
// under the race detector, which instruments the SQLite engine itself.
var migrated = sync.OnceValues(func() ([]byte, error) {
	dir, err := os.MkdirTemp("", "lcm-storetest-")
	if err != nil {
		return nil, err
	}
	defer func() { _ = os.RemoveAll(dir) }()
	path := filepath.Join(dir, "lcm.db")
	db, err := store.Open(context.Background(), path)
	if err != nil {
		return nil, err
	}
	// Closing the last connection checkpoints the write-ahead log into the
	// database file, so the file alone is the whole database.
	if err := db.Close(); err != nil {
		return nil, err
	}
	return fs.ReadFile(os.DirFS(dir), "lcm.db")
})

// Open returns a migrated store backed by a file in a per-test temporary
// directory. It is closed automatically when the test ends. Each test gets
// its own copy of one migrated database; a test of the migrations themselves
// uses store.Open.
func Open(t testing.TB) *store.DB {
	t.Helper()
	image, err := migrated()
	if err != nil {
		t.Fatalf("storetest: migrate: %v", err)
	}
	path := filepath.Join(t.TempDir(), "lcm.db")
	if err := os.WriteFile(path, image, 0o600); err != nil {
		t.Fatalf("storetest: copy: %v", err)
	}
	db, err := store.Open(context.Background(), path)
	if err != nil {
		t.Fatalf("storetest: open: %v", err)
	}
	t.Cleanup(func() {
		if err := db.Close(); err != nil {
			t.Errorf("storetest: close: %v", err)
		}
	})
	return db
}

// Seed puts a migrated database at path unless a database is already there,
// for tests that start a component which opens its own store. The component
// then finds nothing left to migrate.
func Seed(t testing.TB, path string) {
	t.Helper()
	if _, err := os.Stat(path); err == nil {
		return
	}
	image, err := migrated()
	if err != nil {
		t.Fatalf("storetest: migrate: %v", err)
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatalf("storetest: seed: %v", err)
	}
	if err := os.WriteFile(path, image, 0o600); err != nil {
		t.Fatalf("storetest: seed: %v", err)
	}
}

// FailInserts makes every INSERT into table fail, to show that a change
// written in the same transaction rolls back with it. The returned function
// makes inserts succeed again.
func FailInserts(t testing.TB, db *store.DB, table string) (restore func()) {
	t.Helper()
	trigger := "storetest_fail_" + table
	exec := func(q string) error {
		ctx := context.Background()
		return db.Write(ctx, func(tx *sql.Tx) error { _, err := tx.ExecContext(ctx, q); return err })
	}
	if err := exec(`CREATE TRIGGER ` + trigger + ` BEFORE INSERT ON ` + table +
		` BEGIN SELECT RAISE(ABORT, 'storetest: inserts into ` + table + ` fail'); END`); err != nil {
		t.Fatalf("storetest: fail inserts into %s: %v", table, err)
	}
	return func() {
		t.Helper()
		if err := exec(`DROP TRIGGER ` + trigger); err != nil {
			t.Fatalf("storetest: restore inserts into %s: %v", table, err)
		}
	}
}

// QueryPlan returns the detail column of EXPLAIN QUERY PLAN for query, one
// entry per plan step, so that a test can show which index a statement
// uses.
func QueryPlan(t testing.TB, db *store.DB, query string, args ...any) []string {
	t.Helper()
	rows, err := db.Reader().Query(`EXPLAIN QUERY PLAN `+query, args...)
	if err != nil {
		t.Fatalf("storetest: explain: %v", err)
	}
	defer func() { _ = rows.Close() }()
	var plan []string
	for rows.Next() {
		var id, parent, unused int
		var detail string
		if err := rows.Scan(&id, &parent, &unused, &detail); err != nil {
			t.Fatalf("storetest: explain: %v", err)
		}
		plan = append(plan, detail)
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("storetest: explain: %v", err)
	}
	return plan
}
