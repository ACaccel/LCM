package hostsetup

import (
	"context"
	"strings"
	"testing"
)

func TestTailscaleOptionalInConfig(t *testing.T) {
	const base = `"operator":"alice","repository":"https://github.com/ACaccel/LCM.git","toolchains":{"go":"/g","node":"/n"}`
	for name, in := range map[string]string{
		"absent": `{` + base + `}`,
		"null":   `{` + base + `,"tailscale":null}`,
	} {
		c, err := ParseConfig([]byte(in))
		if err != nil || c.Tailscale != nil {
			t.Errorf("%s: %+v %v", name, c.Tailscale, err)
		}
		if strings.Contains(string(c.Encode()), "tailscale") {
			t.Errorf("%s: encoded with a tailscale key:\n%s", name, c.Encode())
		}
	}
	for in, want := range map[string]string{
		`{` + base + `,"tailscale":{"port":0}}`:          "tailscale.port must be between",
		`{` + base + `,"tailscale":{"port":9443,"x":1}}`: `unknown key "tailscale.x"`,
		`{` + base + `,"tailscale":7}`:                   "tailscale must be an object",
	} {
		if _, err := ParseConfig([]byte(in)); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%s: %v, want %q", in, err, want)
		}
	}
	// Without a tailnet proxy, its port is no longer reserved for LCM.
	c := Config{Tailscale: &Tailscale{Port: 9443}}
	if !c.ownsPort(9443) || !c.ownsPort(ServePort) {
		t.Error("configured ports are not LCM's own")
	}
	c.Tailscale = nil
	if c.ownsPort(9443) || !c.ownsPort(ServePort) {
		t.Error("ports of a host without Tailscale")
	}
}

func TestApplyWithoutTailscale(t *testing.T) {
	th := newTestHost(t)
	th.cfg.Tailscale = nil
	th.writeConfig(th.cfg)
	// Neither the command nor a tailnet name may be needed.
	th.r.missingTools["tailscale"] = true
	th.r.dns = ""

	_, out, err := th.apply(Options{Check: true})
	if err != nil {
		t.Fatalf("check: %v\n%s", err, out)
	}
	if strings.Contains(out, "tailscale") {
		t.Errorf("check mentions tailscale:\n%s", out)
	}
	res, out, err := th.apply(Options{})
	if err != nil || res.Changes == 0 {
		t.Fatalf("apply: %+v %v\n%s", res, err, out)
	}
	if c := th.r.called("tailscale"); len(c) != 0 {
		t.Errorf("tailscale ran: %v", c)
	}
	for _, want := range []string{"LCM is running at http://127.0.0.1:7800", "SSH tunnel"} {
		if !strings.Contains(out, want) {
			t.Errorf("final message lacks %q:\n%s", want, out)
		}
	}
	th.fs.file(DatabaseFile, "db", 0o600, th.r.accounts["lcm"].UID, th.r.accounts["lcm"].GID)
	th.expectConverged()
	if c := th.r.called("tailscale"); len(c) != 0 {
		t.Errorf("tailscale ran on a rerun: %v", c)
	}

	// A configuration that does enable it still needs the command.
	th.cfg.Tailscale = &Tailscale{Port: 9443}
	th.writeConfig(th.cfg)
	if _, _, err := th.apply(Options{Check: true}); err == nil || !strings.Contains(err.Error(), "missing required tools: tailscale") {
		t.Errorf("tailscale configured but not installed: %v", err)
	}
}

func TestInitWithoutTailscale(t *testing.T) {
	th := newTestHost(t)
	th.fs.remove(EtcDir)
	c, err := DefaultConfig(context.Background(), th.host, "alice")
	if err != nil {
		t.Fatal(err)
	}
	c.Tailscale = nil
	if err := Init(th.host, ConfigPath, c); err != nil {
		t.Fatal(err)
	}
	got, err := LoadConfig(th.fs, ConfigPath)
	if err != nil || got.Tailscale != nil {
		t.Fatalf("load: %+v %v", got, err)
	}
}
