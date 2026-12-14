package hostsetup

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"reflect"
	"regexp"
	"slices"
	"strings"
)

// maxJournalUnits bounds components.journal.
const maxJournalUnits = 32

// journalUnit is the unit-name form a document may use for a systemd
// service. It starts with a letter or digit, so that a name never looks like
// an option when it is passed to journalctl.
var journalUnit = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9:_.@-]*\.(service|socket|timer|target)$`)

// ValidJournalUnit reports whether unit can be listed in components.journal:
// a systemd unit name that is not one of LCM's own units.
func ValidJournalUnit(unit string) bool {
	return len(unit) <= 255 && journalUnit.MatchString(unit) && unit != "lcm.service" && !strings.HasPrefix(unit, "lcm-")
}

func (c Config) validateJournal() []error {
	if len(c.Components.Journal) == 0 {
		return nil
	}
	var errs []error
	if !c.Components.Deploy {
		errs = append(errs, errors.New("components.journal needs components.deploy: the deploy helper reads the journal"))
	}
	if len(c.Components.Journal) > maxJournalUnits {
		errs = append(errs, fmt.Errorf("components.journal: at most %d units", maxJournalUnits))
	}
	seen := map[string]bool{}
	for _, u := range c.Components.Journal {
		switch {
		case !ValidJournalUnit(u):
			errs = append(errs, fmt.Errorf("components.journal: %q is not a unit name such as app.service (units of LCM itself are not allowed)", Printable(u, 64)))
		case seen[u]:
			errs = append(errs, fmt.Errorf("components.journal: %s is listed twice", u))
		}
		seen[u] = true
	}
	return errs
}

// JournalCommandPrefix starts the command that lists a unit in
// components.journal.
const JournalCommandPrefix = "sudo bin/lcm host journal"

// JournalCommand is the shell line an administrator runs as root to add
// unit to components.journal, or to take it out again.
func JournalCommand(unit string, remove bool) string {
	words := []string{unit}
	if remove {
		words = []string{"--remove", unit}
	}
	return JournalCommandPrefix + " " + ShellJoin(words)
}

// JournalOptions control Journal.
type JournalOptions struct {
	// ConfigPath is the host configuration; empty selects ConfigPath.
	ConfigPath string
	// Unit is the system unit to add, or to take out with Remove.
	Unit   string
	Remove bool
	// Check reports what would change without changing anything.
	Check bool
	// Out receives one line per step result.
	Out io.Writer
}

// Journal adds a unit to components.journal of the host configuration, or
// removes it: the deploy helper then lets LCM read that unit's recent
// journal lines. The file is rewritten atomically, keeping the order and
// values of everything else, and refused when it changed after it was read.
func Journal(ctx context.Context, h Host, o JournalOptions) (Result, error) {
	if o.ConfigPath == "" {
		o.ConfigPath = ConfigPath
	}
	if o.Out == nil {
		o.Out = io.Discard
	}
	o.Out = safeWriter{w: o.Out}
	a := &applier{h: h, o: Options{ConfigPath: o.ConfigPath, Check: o.Check, Out: o.Out}, planned: map[string]bool{}}
	if err := a.journal(ctx, o); err != nil {
		return a.res, safeError{err}
	}
	return a.res, nil
}

func (a *applier) journal(_ context.Context, o JournalOptions) error {
	h, path := a.h, a.o.ConfigPath
	if !h.Privileged {
		return errors.New("must run as root, from a reviewed build: sudo bin/lcm host journal")
	}
	if err := CheckExecutable(h.Executable); err != nil {
		return err
	}
	if !ValidJournalUnit(o.Unit) {
		return fmt.Errorf("%q is not a systemd unit name such as app.service (units of LCM itself are not allowed)", Printable(o.Unit, 64))
	}
	if err := trusted(h.FS, path); err != nil {
		return err
	}
	raw, info, err := readConfigFile(h.FS, path)
	if err != nil {
		return err
	}
	cfg, err := ParseConfig(raw)
	if err != nil {
		return fmt.Errorf("%s: %w; fix it first", path, err)
	}
	list := slices.Clone(cfg.Components.Journal)
	switch has := slices.Contains(list, o.Unit); {
	case o.Remove && has:
		list = slices.DeleteFunc(list, func(u string) bool { return u == o.Unit })
	case !o.Remove && !has:
		list = append(list, o.Unit)
	}
	next := cfg
	next.Components.Journal = list
	if len(list) == 0 {
		next.Components.Journal = nil
	}
	if err := next.Validate(); err != nil {
		return err
	}
	if !o.Remove {
		// An older pinned helper parses host.json strictly and would refuse
		// every operation of every service once the key exists.
		outdated, err := a.pinnedHelperOutdated()
		if err != nil {
			return err
		}
		if outdated {
			return fmt.Errorf("the pinned deploy helper %s is not this build, and an older helper cannot read components.journal; "+
				"run sudo bin/lcm host apply first, then this command again", DeployHelper)
		}
	}
	data, err := setJournal(raw, next.Components.Journal)
	if err != nil {
		return err
	}
	if again, err := ParseConfig(data); err != nil || !reflect.DeepEqual(again, next) {
		return fmt.Errorf("the rewritten %s would not hold the intended configuration; nothing was changed", path)
	}
	s := &step{a: a, name: "host.json"}
	if !reflect.DeepEqual(cfg.Components.Journal, next.Components.Journal) {
		what := "add " + o.Unit + " to components.journal in " + path
		if o.Remove {
			what = "remove " + o.Unit + " from components.journal in " + path
		}
		if err := s.change(what, func() error {
			now, nowInfo, err := readConfigFile(h.FS, path)
			if err != nil {
				return err
			}
			if !bytes.Equal(now, raw) || !sameFile(nowInfo, info) {
				return fmt.Errorf("%s changed since it was read; nothing was changed, run the command again", path)
			}
			return h.FS.WriteFile(path, bytes.NewReader(data), info.Mode.Perm(), 0, 0)
		}); err != nil {
			return fmt.Errorf("host.json: %w", err)
		}
	}
	s.finish()
	if !o.Remove && !next.Components.Deploy {
		_, _ = fmt.Fprintf(a.o.Out, "\ncomponents.deploy is false, so the deploy helper is not installed; enable it and run: sudo bin/lcm host apply\n")
	}
	return nil
}

// setJournal returns the configuration file data with components.journal
// set to units, or without the key when units is empty: every other key
// keeps its order and value. The result is indented like Encode.
func setJournal(data []byte, units []string) ([]byte, error) {
	top, err := objectMembers(data)
	if err != nil {
		return nil, err
	}
	at := slices.IndexFunc(top, func(m member) bool { return m.key == "components" })
	if at < 0 {
		return nil, errors.New("the configuration has no components section")
	}
	comps, err := objectMembers(top[at].value)
	if err != nil {
		return nil, fmt.Errorf("components: %w", err)
	}
	comps = slices.DeleteFunc(comps, func(m member) bool { return m.key == "journal" })
	if len(units) > 0 {
		value, err := json.Marshal(units)
		if err != nil {
			return nil, err
		}
		comps = append(comps, member{key: "journal", value: value})
	}
	if top[at].value, err = encodeMembers(comps); err != nil {
		return nil, err
	}
	compact, err := encodeMembers(top)
	if err != nil {
		return nil, err
	}
	var out bytes.Buffer
	if err := json.Indent(&out, compact, "", "  "); err != nil {
		return nil, err
	}
	out.WriteByte('\n')
	return out.Bytes(), nil
}
