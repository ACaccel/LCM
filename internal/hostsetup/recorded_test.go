package hostsetup

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"strings"
	"testing"
	"time"
)

// recordedFS is an in-memory host with the security component's settings
// watching /etc/app and /usr/local/bin/lcm, except /etc/app/releases.
func recordedFS(t *testing.T) (*memFS, *Recorded) {
	t.Helper()
	m := newMemFS()
	for _, dir := range []string{"/etc/app/releases", "/etc/other", "/etc/workstation-security", IntegrityExpected, "/usr/local/bin"} {
		m.mkdirAll(dir)
	}
	m.file(IntegritySettings, `{"version":1,"accept":true,"paths":["/etc/app","/usr/local/bin/lcm"],"ignore":["/etc/app/releases"]}`, 0o600, 0, 0)
	now := func() time.Time { return time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC) }
	return m, NewRecorded(m, "test-writer", now)
}

func readRecord(t *testing.T, m *memFS, name string) map[string]any {
	t.Helper()
	key := sha256.Sum256([]byte(name))
	p := IntegrityExpected + "/" + hex.EncodeToString(key[:]) + ".json"
	if m.get(p) == nil {
		return nil
	}
	var rec map[string]any
	if err := json.Unmarshal([]byte(m.content(p)), &rec); err != nil {
		t.Fatalf("record of %s: %v", name, err)
	}
	return rec
}

func TestRecordedDescribesWhatWasLeft(t *testing.T) {
	m, r := recordedFS(t)
	if err := r.WriteFile("/etc/app/env", strings.NewReader("A=1\n"), 0o640, 0, 7); err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256([]byte("A=1\n"))
	want := map[string]any{"version": 1.0, "path": "/etc/app/env", "kind": "file", "sha256": hex.EncodeToString(sum[:]),
		"mode": float64(0o640), "uid": 0.0, "gid": 7.0, "writer": "test-writer", "at": "2026-01-02T03:04:05Z"}
	got := readRecord(t, m, "/etc/app/env")
	if len(got) != len(want) {
		t.Fatalf("record = %v, want %v", got, want)
	}
	for k, v := range want {
		if got[k] != v {
			t.Errorf("record[%s] = %v, want %v", k, got[k], v)
		}
	}

	info, err := r.Lstat("/etc/app/env")
	if err != nil {
		t.Fatal(err)
	}
	if err := r.Chmod("/etc/app/env", info, 0o600); err != nil {
		t.Fatal(err)
	}
	if got := readRecord(t, m, "/etc/app/env")["mode"]; got != float64(0o600) {
		t.Errorf("mode after chmod = %v", got)
	}

	if err := r.Mkdir("/etc/app/conf.d", 0o750, 0, 0); err != nil {
		t.Fatal(err)
	}
	if got := readRecord(t, m, "/etc/app/conf.d"); got["kind"] != "dir" || got["mode"] != float64(0o750) || got["sha256"] != nil {
		t.Errorf("directory record = %v", got)
	}
	if err := r.Symlink("/etc/app/env", "/etc/app/current", 0, 0); err != nil {
		t.Fatal(err)
	}
	if got := readRecord(t, m, "/etc/app/current"); got["kind"] != "link" || got["link"] != "/etc/app/env" || got["mode"] != nil {
		t.Errorf("link record = %v", got)
	}
}

func TestRecordedFollowsRenameAndRemoval(t *testing.T) {
	m, r := recordedFS(t)
	if err := r.WriteFile("/usr/local/bin/lcm.new", strings.NewReader("binary"), 0o755, 0, 0); err != nil {
		t.Fatal(err)
	}
	if readRecord(t, m, "/usr/local/bin/lcm.new") != nil {
		t.Error("a path outside the scope was recorded")
	}
	if err := r.Rename("/usr/local/bin/lcm.new", "/usr/local/bin/lcm"); err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256([]byte("binary"))
	if got := readRecord(t, m, "/usr/local/bin/lcm"); got["kind"] != "file" || got["sha256"] != hex.EncodeToString(sum[:]) {
		t.Errorf("record after rename = %v", got)
	}

	for _, name := range []string{"/etc/app/a", "/etc/app/sub/b"} {
		m.mkdirAll("/etc/app/sub")
		if err := r.WriteFile(name, strings.NewReader("x"), 0o644, 0, 0); err != nil {
			t.Fatal(err)
		}
	}
	if err := r.Remove("/etc/app/a"); err != nil {
		t.Fatal(err)
	}
	if got := readRecord(t, m, "/etc/app/a"); got["kind"] != "removed" || got["sha256"] != nil {
		t.Errorf("record after remove = %v", got)
	}
	if err := r.RemoveAll("/etc/app/sub"); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"/etc/app/sub", "/etc/app/sub/b"} {
		if got := readRecord(t, m, name); got["kind"] != "removed" {
			t.Errorf("record of %s after RemoveAll = %v", name, got)
		}
	}
}

func TestRecordedStaysInsideTheScope(t *testing.T) {
	m, r := recordedFS(t)
	for _, name := range []string{"/etc/other/file", "/etc/app/releases/1/bin", "/etc/application"} {
		m.mkdirAll("/etc/app/releases/1")
		if err := r.WriteFile(name, strings.NewReader("x"), 0o644, 0, 0); err != nil {
			t.Fatal(err)
		}
		if readRecord(t, m, name) != nil {
			t.Errorf("%s was recorded", name)
		}
	}
	// A failed change records nothing.
	if err := r.Remove("/etc/app/missing"); err == nil {
		t.Fatal("removing a missing file succeeded")
	}
	if readRecord(t, m, "/etc/app/missing") != nil {
		t.Error("a failed removal was recorded")
	}
}

func TestRecordedFollowsTheSettings(t *testing.T) {
	m, r := recordedFS(t)
	write := func(name string) {
		t.Helper()
		if err := r.WriteFile(name, strings.NewReader("x"), 0o644, 0, 0); err != nil {
			t.Fatal(err)
		}
	}
	// The scope is read again when the settings change in the same run.
	write("/etc/other/a")
	m.file(IntegritySettings, `{"version":1,"paths":["/etc/other"],"ignore":[]}`, 0o600, 0, 0)
	write("/etc/other/b")
	if readRecord(t, m, "/etc/other/a") != nil || readRecord(t, m, "/etc/other/b") == nil {
		t.Error("the changed scope was not followed")
	}
	// Unknown settings and a missing record directory record nothing, and
	// the change itself still succeeds.
	m.file(IntegritySettings, `{"version":2,"paths":["/etc/other"]}`, 0o600, 0, 0)
	write("/etc/other/c")
	m.remove(IntegritySettings)
	write("/etc/other/d")
	if readRecord(t, m, "/etc/other/c") != nil || readRecord(t, m, "/etc/other/d") != nil {
		t.Error("recorded without valid settings")
	}
	m2 := newMemFS()
	m2.mkdirAll("/etc/app")
	m2.mkdirAll("/etc/workstation-security")
	m2.file(IntegritySettings, `{"version":1,"paths":["/etc/app"]}`, 0o600, 0, 0)
	r2 := NewRecorded(m2, "test-writer", time.Now)
	if err := r2.WriteFile("/etc/app/env", strings.NewReader("x"), 0o644, 0, 0); err != nil {
		t.Fatal(err)
	}
	if m2.get(IntegrityExpected) != nil {
		t.Error("the record directory was created")
	}
}

func TestRealOSUnwrapsRecorded(t *testing.T) {
	if _, ok := realOS(NewRecorded(OS{Root: "/x"}, "w", time.Now)); !ok {
		t.Error("realOS did not unwrap Recorded")
	}
	if _, ok := realOS(newMemFS()); ok {
		t.Error("realOS accepted a fake")
	}
}
