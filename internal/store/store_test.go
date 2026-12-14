package store_test

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/ACaccel/lcm/internal/store"
	"github.com/ACaccel/lcm/internal/store/storetest"
)

func migrationVersions(t *testing.T, db *store.DB) []int {
	t.Helper()
	rows, err := db.Reader().QueryContext(context.Background(), `SELECT version FROM schema_migrations ORDER BY version`)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = rows.Close() }()
	var vs []int
	for rows.Next() {
		var v int
		if err := rows.Scan(&v); err != nil {
			t.Fatal(err)
		}
		vs = append(vs, v)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	return vs
}

func TestMigrationsApplyOnFreshDB(t *testing.T) {
	db := storetest.Open(t)
	if got := migrationVersions(t, db); len(got) == 0 || got[0] != 1 {
		t.Fatalf("versions = %v, want to start with 1", got)
	}
	for _, table := range []string{"users", "sessions", "api_tokens", "audit_log"} {
		var n int
		if err := db.Reader().QueryRow(`SELECT COUNT(*) FROM ` + table).Scan(&n); err != nil {
			t.Errorf("table %s: %v", table, err)
		}
	}
}

func TestMigrationsIdempotentOnReopen(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "lcm.db")

	db, err := store.Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	first := migrationVersions(t, db)
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.Exec(`INSERT INTO users (username, password_hash, created_at, updated_at) VALUES ('a', 'h', 1, 1)`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}

	db, err = store.Open(ctx, path)
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer func() { _ = db.Close() }()
	second := migrationVersions(t, db)
	if len(first) != len(second) {
		t.Fatalf("versions changed on reopen: %v -> %v", first, second)
	}
	var n int
	if err := db.Reader().QueryRow(`SELECT COUNT(*) FROM users`).Scan(&n); err != nil || n != 1 {
		t.Fatalf("data lost on reopen: n=%d err=%v", n, err)
	}
}

func TestFilePermissions(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "lcm.db")
	db, err := store.Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	// Force WAL/SHM files into existence.
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.Exec(`INSERT INTO users (username, password_hash, created_at, updated_at) VALUES ('a', 'h', 1, 1)`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	for _, suffix := range []string{"", "-wal", "-shm"} {
		st, err := os.Stat(path + suffix)
		if err != nil {
			t.Fatalf("stat %s: %v", suffix, err)
		}
		if got := st.Mode().Perm(); got&0o077 != 0 {
			t.Errorf("%s mode = %o, want no group/other access", path+suffix, got)
		}
	}
}

func TestWriteRollsBackOnError(t *testing.T) {
	ctx := context.Background()
	db := storetest.Open(t)
	boom := errors.New("boom")
	err := db.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.Exec(`INSERT INTO users (username, password_hash, created_at, updated_at) VALUES ('a', 'h', 1, 1)`); err != nil {
			return err
		}
		return boom
	})
	if !errors.Is(err, boom) {
		t.Fatalf("err = %v, want boom", err)
	}
	var n int
	if err := db.Reader().QueryRow(`SELECT COUNT(*) FROM users`).Scan(&n); err != nil || n != 0 {
		t.Fatalf("rollback failed: n=%d err=%v", n, err)
	}
}

func TestReaderRejectsWrites(t *testing.T) {
	db := storetest.Open(t)
	_, err := db.Reader().Exec(`INSERT INTO users (username, password_hash, created_at, updated_at) VALUES ('a', 'h', 1, 1)`)
	if err == nil {
		t.Fatal("reader pool accepted a write")
	}
}

func TestForeignKeysEnforced(t *testing.T) {
	ctx := context.Background()
	db := storetest.Open(t)
	err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.Exec(`INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (x'00', 99, 1, 2)`)
		return err
	})
	if err == nil {
		t.Fatal("foreign key violation was accepted")
	}
}

func TestPing(t *testing.T) {
	if err := storetest.Open(t).Ping(context.Background()); err != nil {
		t.Fatal(err)
	}
}

// rawMigrations reads the applied versions without going through store, so
// that reading cannot migrate.
func rawMigrations(t *testing.T, path string) []int {
	t.Helper()
	raw, err := sql.Open("sqlite", "file:"+path+"?mode=ro")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = raw.Close() }()
	rows, err := raw.Query(`SELECT version FROM schema_migrations ORDER BY version`)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = rows.Close() }()
	var vs []int
	for rows.Next() {
		var v int
		if err := rows.Scan(&v); err != nil {
			t.Fatal(err)
		}
		vs = append(vs, v)
	}
	return vs
}

func TestOpenExistingRefusesAnotherSchema(t *testing.T) {
	ctx := context.Background()
	want, err := store.SchemaVersion()
	if err != nil {
		t.Fatal(err)
	}
	for name, change := range map[string]string{
		"older": `DELETE FROM schema_migrations WHERE version = (SELECT MAX(version) FROM schema_migrations)`,
		"newer": `INSERT INTO schema_migrations (version, name, applied_at) VALUES (100000, '100000_future', 1)`,
	} {
		t.Run(name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "lcm.db")
			db, err := store.Open(ctx, path)
			if err != nil {
				t.Fatal(err)
			}
			if err := db.Write(ctx, func(tx *sql.Tx) error { _, err := tx.Exec(change); return err }); err != nil {
				t.Fatal(err)
			}
			if err := db.Close(); err != nil {
				t.Fatal(err)
			}
			before := rawMigrations(t, path)

			if db, err := store.OpenExisting(ctx, path); !errors.Is(err, store.ErrSchemaMismatch) {
				if db != nil {
					_ = db.Close()
				}
				t.Fatalf("err = %v", err)
			}
			if after := rawMigrations(t, path); len(after) != len(before) || after[len(after)-1] != before[len(before)-1] {
				t.Fatalf("migrations changed: %v -> %v", before, after)
			}
		})
	}

	t.Run("current", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "lcm.db")
		db, err := store.Open(ctx, path)
		if err != nil {
			t.Fatal(err)
		}
		_ = db.Close()
		db, err = store.OpenExisting(ctx, path)
		if err != nil {
			t.Fatal(err)
		}
		_ = db.Close()
	})

	t.Run("fresh", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "lcm.db")
		db, err := store.OpenExisting(ctx, path)
		if err != nil {
			t.Fatal(err)
		}
		_ = db.Close()
		if got := rawMigrations(t, path); len(got) == 0 || got[len(got)-1] != want {
			t.Fatalf("fresh database migrations = %v, want up to %d", got, want)
		}
	})

	t.Run("foreign", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "other.db")
		raw, err := sql.Open("sqlite", path)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := raw.Exec(`CREATE TABLE notes (body TEXT)`); err != nil {
			t.Fatal(err)
		}
		_ = raw.Close()
		if db, err := store.OpenExisting(ctx, path); !errors.Is(err, store.ErrSchemaMismatch) {
			if db != nil {
				_ = db.Close()
			}
			t.Fatalf("database without an LCM schema: %v", err)
		}
	})
}

func TestMarkerKeepsItsFirstTime(t *testing.T) {
	db := storetest.Open(t)
	ctx := context.Background()
	if _, ok, err := db.Marker(ctx, "m"); err != nil || ok {
		t.Fatalf("unset marker = %v, %v", ok, err)
	}
	first := time.Date(2026, 12, 1, 3, 0, 0, 0, time.UTC)
	for _, at := range []time.Time{first, first.Add(time.Hour)} {
		if err := db.SetMarker(ctx, "m", at); err != nil {
			t.Fatal(err)
		}
	}
	if got, ok, err := db.Marker(ctx, "m"); err != nil || !ok || !got.Equal(first) {
		t.Fatalf("marker = %v, %v, %v; want %v", got, ok, err, first)
	}
}
