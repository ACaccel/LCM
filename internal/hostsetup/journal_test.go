package hostsetup

import (
	"bytes"
	"context"
	"strings"
	"testing"
)

func (th *testHost) journal(o JournalOptions) (Result, string, error) {
	th.t.Helper()
	var out bytes.Buffer
	o.Out = &out
	res, err := Journal(context.Background(), th.host, o)
	return res, out.String(), err
}

func TestJournal(t *testing.T) {
	th := converged(t)
	orig := `{"tailscale":{"port":9443},"operator":"alice","repository":"https://github.com/ACaccel/LCM.git",
  "toolchains":{"node":"/home/alice/.local/node","go":"/home/alice/.local/go"},
  "components":{"machinePower":false,"deploy":true}}`
	th.fs.file(ConfigPath, orig, 0o644, 0, 0)

	th.fs.resetOps()
	res, out, err := th.journal(JournalOptions{Unit: "nginx.service", Check: true})
	if err != nil || res.Changes != 1 || !strings.Contains(out, "would change: add nginx.service to components.journal in /etc/lcm/host.json") {
		t.Fatalf("check: %+v %v\n%s", res, err, out)
	}
	if w := th.fs.writes(); len(w) > 0 {
		t.Fatalf("check wrote %v", w)
	}

	if _, out, err = th.journal(JournalOptions{Unit: "nginx.service"}); err != nil {
		t.Fatalf("add: %v\n%s", err, out)
	}
	want := `{
  "tailscale": {
    "port": 9443
  },
  "operator": "alice",
  "repository": "https://github.com/ACaccel/LCM.git",
  "toolchains": {
    "node": "/home/alice/.local/node",
    "go": "/home/alice/.local/go"
  },
  "components": {
    "machinePower": false,
    "deploy": true,
    "journal": [
      "nginx.service"
    ]
  }
}
`
	if got := th.fs.content(ConfigPath); got != want {
		t.Fatalf("host.json:\n%s", got)
	}
	// Adding it again changes nothing.
	if res, _, err = th.journal(JournalOptions{Unit: "nginx.service", Check: true}); err != nil || res.Changes != 0 {
		t.Fatalf("again: %+v %v", res, err)
	}
	if _, _, err = th.journal(JournalOptions{Unit: "db.service"}); err != nil {
		t.Fatal(err)
	}
	if cfg, err := ParseConfig([]byte(th.fs.content(ConfigPath))); err != nil || strings.Join(cfg.Components.Journal, " ") != "nginx.service db.service" {
		t.Fatalf("journal %v %v", cfg.Components.Journal, err)
	}
	for _, u := range []string{"nginx.service", "db.service"} {
		if _, out, err = th.journal(JournalOptions{Unit: u, Remove: true}); err != nil {
			t.Fatalf("remove: %v\n%s", err, out)
		}
	}
	if got := th.fs.content(ConfigPath); strings.Contains(got, "journal") {
		t.Fatalf("the key stays:\n%s", got)
	}

	t.Run("refusals", func(t *testing.T) {
		for name, tc := range map[string]struct {
			o    JournalOptions
			want string
		}{
			"not a unit":   {JournalOptions{Unit: "nginx"}, "not a systemd unit name"},
			"option":       {JournalOptions{Unit: "-f.service"}, "not a systemd unit name"},
			"lcm itself":   {JournalOptions{Unit: "lcm.service"}, "units of LCM itself"},
			"lcm prefixed": {JournalOptions{Unit: "lcm-agent.service"}, "units of LCM itself"},
		} {
			if _, _, err := th.journal(tc.o); err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Errorf("%s: %v, want %q", name, err, tc.want)
			}
		}
		th.fs.file(ConfigPath, strings.Replace(orig, `"deploy":true`, `"deploy":false`, 1), 0o644, 0, 0)
		if _, _, err := th.journal(JournalOptions{Unit: "nginx.service"}); err == nil || !strings.Contains(err.Error(), "needs components.deploy") {
			t.Errorf("without deploy: %v", err)
		}
	})
}

func TestJournalValidation(t *testing.T) {
	base := `{"operator":"alice","repository":"https://github.com/ACaccel/LCM.git","toolchains":{"go":"/g","node":"/n"},"tailscale":{"port":9443},"components":{"deploy":true,"journal":%s}}`
	for name, tc := range map[string]struct{ list, want string }{
		"ok":        {`["a.service","b@c.timer"]`, ""},
		"duplicate": {`["a.service","a.service"]`, "listed twice"},
		"bad":       {`["a b.service"]`, "not a unit name"},
		"lcm":       {`["lcm.service"]`, "not a unit name"},
	} {
		_, err := ParseConfig([]byte(strings.Replace(base, "%s", tc.list, 1)))
		if (tc.want == "") != (err == nil) || err != nil && !strings.Contains(err.Error(), tc.want) {
			t.Errorf("%s: %v, want %q", name, err, tc.want)
		}
	}
	many := make([]string, maxJournalUnits+1)
	for i := range many {
		many[i] = strings.Repeat("a", i+1) + ".service"
	}
	if _, err := ParseConfig([]byte(strings.Replace(base, "%s", `["`+strings.Join(many, `","`)+`"]`, 1))); err == nil || !strings.Contains(err.Error(), "at most 32 units") {
		t.Errorf("too many: %v", err)
	}
	if got := JournalCommand("a.service", false); got != "sudo bin/lcm host journal a.service" {
		t.Errorf("command %q", got)
	}
	if got := JournalCommand("a.service", true); got != "sudo bin/lcm host journal --remove a.service" {
		t.Errorf("command %q", got)
	}
}
