package main

import (
	"flag"
	"io"
	"reflect"
	"strings"
	"testing"

	"github.com/ACaccel/lcm/internal/hostsetup"
)

// shellWords splits a command line the way a POSIX shell does for the
// constructs the generated commands use: single quotes and plain words.
func shellWords(t *testing.T, line string) []string {
	t.Helper()
	var words []string
	var cur strings.Builder
	in, started, escaped := false, false, false
	for _, r := range line {
		switch {
		case escaped && r == '\'':
			// The \' of the usual close-quote, escape, reopen idiom.
			cur.WriteRune(r)
			escaped, started = false, true
		case escaped:
			t.Fatalf("backslash before %q in %q", r, line)
		case in && r == '\'':
			in = false
		case in:
			cur.WriteRune(r)
		case r == '\'':
			in, started = true, true
		case r == ' ':
			if started || cur.Len() > 0 {
				words = append(words, cur.String())
				cur.Reset()
				started = false
			}
		case r == '\\':
			escaped = true
		case r == '"' || r == '$' || r == '`' || r == '&' || r == ';' || r == '|' || r == '<' || r == '>' || r == '(' || r == ')' || r == '*' || r == '?' || r == '\n':
			t.Fatalf("unquoted shell metacharacter %q in %q", r, line)
		default:
			cur.WriteRune(r)
		}
	}
	if in {
		t.Fatalf("unterminated quote in %q", line)
	}
	if started || cur.Len() > 0 {
		words = append(words, cur.String())
	}
	return words
}

// TestGeneratedAllowCommandsParseBackToTheGrant runs what the onboarding
// flow shows an administrator through the real flag set of "host allow".
func TestGeneratedAllowCommandsParseBackToTheGrant(t *testing.T) {
	cases := map[string]struct {
		name string
		g    hostsetup.ServiceGrant
	}{
		"port only":  {"web", hostsetup.ServiceGrant{Port: 3200}},
		"runtime":    {"web", hostsetup.ServiceGrant{Port: 3200, Runtimes: []string{"node24", "python3"}, Inputs: map[string]string{"b": "/srv/b", "a": "/srv/a"}}},
		"route":      {"web", hostsetup.ServiceGrant{Port: 3200, Route: &hostsetup.RouteGrant{Prefix: "/web/"}}},
		"publish":    {"docs", hostsetup.ServiceGrant{Route: &hostsetup.RouteGrant{Prefix: "/docs/", Static: hostsetup.ServicePublishDir("docs")}}},
		"external":   {"site", hostsetup.ServiceGrant{External: true, Port: 8080, Route: &hostsetup.RouteGrant{Prefix: "/"}}},
		"static":     {"site", hostsetup.ServiceGrant{External: true, Route: &hostsetup.RouteGrant{Prefix: "/", Static: "/var/www/site/current"}}},
		"everything": {"worker", hostsetup.ServiceGrant{Runtimes: []string{"node24"}, Groups: []string{"worker-db"}, After: []string{"db.service"}, Wants: []string{"db.service"}, Instances: map[string]hostsetup.InstanceGrant{"alpha": {Port: 4100}, "log-archive": {Groups: []string{"worker-db"}}, "beta": {}}}},
		"odd values": {"web", hostsetup.ServiceGrant{Port: 3200, Inputs: map[string]string{"assets": "/srv/it's here/$HOME;rm -rf"}}},
	}
	for name, c := range cases {
		t.Run(name, func(t *testing.T) {
			line := hostsetup.AllowCommand(c.name, c.g)
			words := shellWords(t, line)
			if !reflect.DeepEqual(words[:4], []string{"sudo", "bin/lcm", "host", "allow"}) {
				t.Fatalf("prefix: %q", line)
			}
			if !reflect.DeepEqual(words[4:], hostsetup.AllowArgs(c.name, c.g)) {
				t.Errorf("shell words differ from the arguments:\n%q\n%q", words[4:], hostsetup.AllowArgs(c.name, c.g))
			}
			fs := flag.NewFlagSet("host allow", flag.ContinueOnError)
			fs.SetOutput(io.Discard)
			got, err := parseAllow(fs, words[4:])
			if err != nil {
				t.Fatalf("%q: %v", line, err)
			}
			if got.name != c.name || !reflect.DeepEqual(got.grant, c.g) {
				t.Errorf("parsed %+v, want %+v", got.grant, c.g)
			}
		})
	}
}

func TestShellQuote(t *testing.T) {
	for in, want := range map[string]string{
		"web": "web", "a b": "'a b'", "": "''", "it's": `'it'\''s'`, "$HOME": "'$HOME'", "/srv/a=b": "/srv/a=b", "a;b": "'a;b'", "a\nb": "'a\nb'",
	} {
		if got := hostsetup.ShellQuote(in); got != want {
			t.Errorf("ShellQuote(%q) = %q, want %q", in, got, want)
		}
	}
}
