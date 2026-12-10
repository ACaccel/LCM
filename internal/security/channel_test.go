package security

import (
	"context"
	"errors"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"
)

type recordingChannel struct {
	kind string
	mu   sync.Mutex
	fail bool
	got  []Incident
}

func (c *recordingChannel) Kind() string { return c.kind }
func (c *recordingChannel) Send(_ context.Context, i Incident) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.got = append(c.got, i)
	if c.fail {
		return errors.New("private token https://hook.example/secret must not persist")
	}
	return nil
}
func (c *recordingChannel) count() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return len(c.got)
}
func (c *recordingChannel) setFail(v bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.fail = v
}

func TestFanOutRetriesEveryChannelUntilAllAccept(t *testing.T) {
	a, b := &recordingChannel{kind: "konata"}, &recordingChannel{kind: "webhook", fail: true}
	f := setup(t, func(c *Config) { c.Channels = []Channel{a, b} })
	f.ingest(t, f.event("initial"))
	if err := f.m.Deliver(f.ctx); err != nil {
		t.Fatal(err)
	}
	if a.count() != 1 || b.count() != 1 {
		t.Fatalf("both channels get the incident: %d %d", a.count(), b.count())
	}
	st, err := f.m.Status(f.ctx)
	if err != nil || st.Pending != 1 || st.Failed != 1 || st.LastError != "Delivery failed on webhook; retry scheduled" {
		t.Fatalf("a failing channel keeps the item due: %+v %v", st, err)
	}
	if strings.Contains(st.LastError, "secret") || strings.Contains(st.LastError, "hook.example") {
		t.Fatalf("channel error leaked: %q", st.LastError)
	}
	b.setFail(false)
	f.clk.Advance(2 * time.Minute)
	if err = f.m.Deliver(f.ctx); err != nil {
		t.Fatal(err)
	}
	if a.count() != 2 || b.count() != 2 {
		t.Fatalf("retry repeats every channel: %d %d", a.count(), b.count())
	}
	if a.got[0].ID != a.got[1].ID || a.got[0].Revision != a.got[1].Revision {
		t.Fatalf("retry changed the idempotency key: %+v", a.got)
	}
	st, err = f.m.Status(f.ctx)
	if err != nil || st.Pending != 0 || st.Failed != 0 {
		t.Fatalf("all channels accepted: %+v %v", st, err)
	}
	if err = f.m.Deliver(f.ctx); err != nil || a.count() != 2 || b.count() != 2 {
		t.Fatalf("a delivered item was sent again: %v %d %d", err, a.count(), b.count())
	}
}

func TestFanOutNamesEveryFailingChannel(t *testing.T) {
	a, b := &recordingChannel{kind: "webhook", fail: true}, &recordingChannel{kind: "konata", fail: true}
	f := setup(t, func(c *Config) { c.Channels = []Channel{a, b} })
	f.ingest(t, f.event("initial"))
	if err := f.m.Deliver(f.ctx); err != nil {
		t.Fatal(err)
	}
	st, _ := f.m.Status(f.ctx)
	if st.LastError != "Delivery failed on konata, webhook; retry scheduled" {
		t.Fatalf("last error: %q", st.LastError)
	}
}

func TestNotificationTestGoesToEveryChannel(t *testing.T) {
	a, b := &recordingChannel{kind: "konata"}, &recordingChannel{kind: "webhook"}
	f := setup(t, func(c *Config) { c.Channels = []Channel{a, b} })
	if _, err := f.m.StartNotificationTest(f.ctx, TestRequest{RequestID: "test-1", Reason: "Acceptance"}); err != nil {
		t.Fatal(err)
	}
	if err := f.m.Deliver(f.ctx); err != nil {
		t.Fatal(err)
	}
	for _, c := range []*recordingChannel{a, b} {
		if c.count() < 1 || !c.got[0].IsTest() {
			t.Fatalf("%s did not get a marked test incident: %+v", c.kind, c.got)
		}
	}
	if len(f.incidents(t)) != 1 || a.count() != b.count() {
		t.Fatalf("channels diverged: %d %d", a.count(), b.count())
	}
}

func TestSettingsListChannelKinds(t *testing.T) {
	f := setup(t)
	s, err := f.m.Settings(f.ctx)
	if err != nil || s.NotificationConfigured || s.NotificationChannels == nil || len(s.NotificationChannels) != 0 {
		t.Fatalf("no channels: %+v %v", s, err)
	}
	f = setup(t, func(c *Config) {
		c.Channels = []Channel{&recordingChannel{kind: "konata"}, &recordingChannel{kind: "webhook"}}
	})
	s, err = f.m.Settings(f.ctx)
	if err != nil || !s.NotificationConfigured || !reflect.DeepEqual(s.NotificationChannels, []string{"konata", "webhook"}) {
		t.Fatalf("channels: %+v %v", s, err)
	}
}

func TestNewRejectsInvalidChannels(t *testing.T) {
	f := setup(t)
	for name, channels := range map[string][]Channel{
		"nil":       {nil},
		"no kind":   {&recordingChannel{}},
		"duplicate": {&recordingChannel{kind: "webhook"}, &recordingChannel{kind: "webhook"}},
	} {
		cfg := f.cfg
		cfg.Channels = channels
		if _, err := New(cfg); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}
