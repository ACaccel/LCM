package enroll_test

import (
	"crypto/sha256"
	"encoding/hex"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/ACaccel/lcm/internal/enroll"
)

const testCode = "lcm_join_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"

func TestParseServerURL(t *testing.T) {
	for raw, want := range map[string]string{
		"https://lcm.tail1234.ts.net:9443":  "https://lcm.tail1234.ts.net:9443",
		"https://lcm.tail1234.ts.net:9443/": "https://lcm.tail1234.ts.net:9443",
		"https://100.64.1.2":                "https://100.64.1.2",
		"http://127.0.0.1:7950":             "http://127.0.0.1:7950",
		"http://[::1]:7800":                 "http://[::1]:7800",
	} {
		u, err := enroll.ParseServerURL(raw)
		if err != nil || u.String() != want {
			t.Errorf("ParseServerURL(%q) = %v, %v; want %s", raw, u, err, want)
		}
	}
	for _, raw := range []string{
		"http://lcm.example.net", "ftp://lcm", "https://user@lcm", "https://lcm/api", "https://lcm?x=1", "https://lcm#x",
		"https://LCM.example", "https://lcm;rm", "https://lcm:0", "https://lcm:65536", "https://lcm:0080", "https://[fe80::1%25eth0]",
		"https://lcm$(id)", "https://'lcm'", "lcm:9443", "http://localhost:7800",
	} {
		if u, err := enroll.ParseServerURL(raw); err == nil {
			t.Errorf("ParseServerURL(%q) = %v, want an error", raw, u)
		}
	}
}

func TestJoinCommand(t *testing.T) {
	sha := strings.Repeat("ab", 32)
	u, _ := url.Parse("https://lcm.tail1234.ts.net:9443")
	line, err := enroll.JoinCommand(u, "linux-amd64", sha, testCode, enroll.JoinOptions{Security: true})
	if err != nil {
		t.Fatal(err)
	}
	want := `echo ` + testCode + ` | sudo sh -c 'set -eu; [ "$(uname -m)" = x86_64 ] || { echo "lcm: this machine is not linux-amd64" >&2; exit 1; }; d=$(mktemp -d); trap "rm -rf $d" EXIT; ` +
		`curl -q -fsS --proto =https -o "$d/lcm" https://lcm.tail1234.ts.net:9443/api/v1/agent/binary/linux-amd64 </dev/null; ` +
		`echo "` + sha + `  $d/lcm" | sha256sum -c --quiet -; chmod 0700 "$d/lcm"; ` +
		`"$d/lcm" host join --server https://lcm.tail1234.ts.net:9443 --security'`
	if line != want {
		t.Fatalf("command\n%s\nwant\n%s", line, want)
	}
	// The code is only in the builtin echo, never in what sudo or sh run.
	if i := strings.Index(line, " | sudo sh -c '"); i < 0 || strings.Contains(line[i:], testCode) {
		t.Fatalf("the code reaches an argument: %s", line)
	}
	// The whole line must parse as shell.
	if sh, err := exec.LookPath("sh"); err == nil {
		//nolint:gosec // sh -n only parses the rendered command, it runs nothing
		if out, err := exec.CommandContext(t.Context(), sh, "-n", "-c", line).CombinedOutput(); err != nil {
			t.Fatalf("sh -n: %v: %s", err, out)
		}
	}
	for name, call := range map[string]func() (string, error){
		"platform": func() (string, error) {
			return enroll.JoinCommand(u, "linux-mips", sha, testCode, enroll.JoinOptions{})
		},
		"hash": func() (string, error) {
			return enroll.JoinCommand(u, "linux-amd64", "ABC", testCode, enroll.JoinOptions{})
		},
		"code": func() (string, error) {
			return enroll.JoinCommand(u, "linux-amd64", sha, "lcm_join_'; rm -rf /", enroll.JoinOptions{})
		},
		"url": func() (string, error) {
			bad, _ := url.Parse("http://lcm.example.net")
			return enroll.JoinCommand(bad, "linux-amd64", sha, testCode, enroll.JoinOptions{})
		},
	} {
		if line, err := call(); err == nil {
			t.Errorf("%s: rendered %s", name, line)
		}
	}
	plain, _ := url.Parse("http://127.0.0.1:7950")
	line, err = enroll.JoinCommand(plain, "linux-arm64", sha, testCode, enroll.JoinOptions{})
	if err != nil || !strings.Contains(line, "--proto =http ") || !strings.Contains(line, "= aarch64 ]") || strings.Contains(line, "--security") {
		t.Fatalf("loopback command %q %v", line, err)
	}
}

func TestJoinCommandWithCAPin(t *testing.T) {
	sha := strings.Repeat("ab", 32)
	pin := "sha256:" + strings.Repeat("cd", 32)
	u, _ := url.Parse("https://lcm.example.org:7950")
	line, err := enroll.JoinCommand(u, "linux-amd64", sha, testCode, enroll.JoinOptions{CAHash: pin})
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{
		`curl -q -fsS --proto =https --insecure -o "$d/lcm" https://lcm.example.org:7950/api/v1/agent/binary/linux-amd64 </dev/null; `,
		`"$d/lcm" host join --server https://lcm.example.org:7950 --ca-cert-hash ` + pin + `'`,
	} {
		if !strings.Contains(line, want) {
			t.Errorf("command lacks %q:\n%s", want, line)
		}
	}
	// --insecure belongs to the download only, whose request carries no code.
	if i := strings.Index(line, " | sudo sh -c '"); strings.Contains(line[i:], testCode) || strings.Count(line, "--insecure") != 1 {
		t.Errorf("the code or the flag is misplaced: %s", line)
	}
	if sh, err := exec.LookPath("sh"); err == nil {
		//nolint:gosec // sh -n only parses the rendered command, it runs nothing
		if out, err := exec.CommandContext(t.Context(), sh, "-n", "-c", line).CombinedOutput(); err != nil {
			t.Fatalf("sh -n: %v: %s", err, out)
		}
	}
	plain, _ := url.Parse("http://127.0.0.1:7950")
	for name, call := range map[string]func() (string, error){
		"malformed": func() (string, error) {
			return enroll.JoinCommand(u, "linux-amd64", sha, testCode, enroll.JoinOptions{CAHash: "sha256:abc'; id"})
		},
		"plain http": func() (string, error) {
			return enroll.JoinCommand(plain, "linux-amd64", sha, testCode, enroll.JoinOptions{CAHash: pin})
		},
	} {
		if line, err := call(); err == nil {
			t.Errorf("%s: rendered %s", name, line)
		}
	}
}

func TestPlatform(t *testing.T) {
	if enroll.Platform("linux", "amd64") != "linux-amd64" || enroll.Platform("darwin", "arm64") != "" {
		t.Fatal("platform names")
	}
}

// TestJoinCommandRuns runs the rendered line with stand-ins for sudo and
// curl that record their arguments, and a downloaded "lcm" that records its
// arguments and standard input: the code arrives on standard input only,
// and a binary whose hash differs never runs.
func TestJoinCommandRuns(t *testing.T) {
	platform := enroll.Platform(runtime.GOOS, runtime.GOARCH)
	sh, shErr := exec.LookPath("sh")
	_, sumErr := exec.LookPath("sha256sum")
	if platform == "" || shErr != nil || sumErr != nil {
		t.Skip("needs a supported platform, sh and sha256sum")
	}
	bin, rec := t.TempDir(), t.TempDir()
	fake := "#!/bin/sh\nprintf '%s\\n' \"$0\" \"$@\" >> " + rec + "/argv\ncat > " + rec + "/stdin\n"
	writeScript := func(name, body string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(bin, name), []byte(body), 0o700); err != nil { //nolint:gosec // a test stand-in that must be executable
			t.Fatal(err)
		}
	}
	writeScript("sudo", "#!/bin/sh\nprintf '%s\\n' sudo \"$@\" >> "+rec+"/argv\nexec \"$@\"\n")
	// curl writes the fake binary to the -o path and records its arguments.
	writeScript("curl", "#!/bin/sh\nprintf '%s\\n' curl \"$@\" >> "+rec+"/argv\nwhile [ \"$1\" != -o ]; do shift; done\ncat > \"$2\" <<'EOF'\n"+fake+"EOF\n")
	sum := sha256.Sum256([]byte(fake))
	u, _ := url.Parse("http://127.0.0.1:7950")
	run := func(hash string) (string, error) {
		_ = os.Remove(filepath.Join(rec, "argv"))
		_ = os.Remove(filepath.Join(rec, "stdin"))
		line, err := enroll.JoinCommand(u, platform, hash, testCode, enroll.JoinOptions{Security: true})
		if err != nil {
			t.Fatal(err)
		}
		cmd := exec.CommandContext(t.Context(), sh, "-c", line) //nolint:gosec // the rendered command with stand-ins on PATH
		cmd.Env = []string{"PATH=" + bin + ":" + os.Getenv("PATH")}
		out, err := cmd.CombinedOutput()
		argv, _ := os.ReadFile(filepath.Join(rec, "argv")) //nolint:gosec // the test's own record
		return string(argv) + string(out), err
	}

	argv, err := run(hex.EncodeToString(sum[:]))
	if err != nil {
		t.Fatalf("join command: %v\n%s", err, argv)
	}
	stdin, _ := os.ReadFile(filepath.Join(rec, "stdin")) //nolint:gosec // the test's own record
	if string(stdin) != testCode+"\n" {
		t.Fatalf("lcm got %q on standard input", stdin)
	}
	if strings.Contains(argv, testCode) || !strings.Contains(argv, "host\njoin\n--server\nhttp://127.0.0.1:7950\n--security\n") {
		t.Fatalf("arguments:\n%s", argv)
	}

	argv, err = run(strings.Repeat("0", 64))
	if err == nil || strings.Contains(argv, "host\njoin") {
		t.Fatalf("a binary with another hash ran: %v\n%s", err, argv)
	}
}
