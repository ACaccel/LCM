package audit_test

import (
	"context"
	"database/sql"
	"errors"
	"testing"
	"time"

	"github.com/ACaccel/lcm/internal/audit"
	"github.com/ACaccel/lcm/internal/auth"
	"github.com/ACaccel/lcm/internal/store/storetest"
)

func TestRecordAndList(t *testing.T) {
	now := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	l := audit.New(storetest.Open(t), audit.WithClock(func() time.Time { return now }))

	ctx := auth.WithActor(context.Background(), auth.Actor{Kind: auth.KindToken, ID: "7", Name: "ci"})
	if err := l.Record(ctx, "token.create", "token:9", audit.OutcomeOK, map[string]any{"name": "x"}); err != nil {
		t.Fatal(err)
	}
	if err := l.Record(auth.WithActor(context.Background(), auth.CLI), "token.revoke", "token:9", audit.OutcomeDenied, nil); err != nil {
		t.Fatal(err)
	}

	got, err := l.List(context.Background(), 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 {
		t.Fatalf("len = %d", len(got))
	}
	// Newest first.
	if got[0].Action != "token.revoke" || got[0].Actor != auth.CLI || got[0].Outcome != audit.OutcomeDenied {
		t.Errorf("newest = %+v", got[0])
	}
	if len(got[0].Details) != 0 {
		t.Errorf("nil details came back as %v", got[0].Details)
	}
	e := got[1]
	if e.Actor.Kind != auth.KindToken || e.Actor.ID != "7" || e.Actor.Name != "ci" ||
		e.Target != "token:9" || e.Details["name"] != "x" || !e.Time.Equal(now) {
		t.Errorf("entry = %+v", e)
	}
}

func TestRecordRequiresActor(t *testing.T) {
	l := audit.New(storetest.Open(t))
	err := l.Record(context.Background(), "a.b", "", audit.OutcomeOK, nil)
	if !errors.Is(err, audit.ErrNoActor) {
		t.Fatalf("err = %v", err)
	}
	ctx := auth.WithActor(context.Background(), auth.Actor{Kind: "root"})
	if err := l.Record(ctx, "a.b", "", audit.OutcomeOK, nil); err == nil {
		t.Fatal("invalid actor kind was accepted")
	}
}

func TestListPagination(t *testing.T) {
	l := audit.New(storetest.Open(t))
	ctx := auth.WithActor(context.Background(), auth.CLI)
	for range 5 {
		if err := l.Record(ctx, "x.y", "", audit.OutcomeOK, nil); err != nil {
			t.Fatal(err)
		}
	}
	page1, err := l.List(ctx, 2, 0)
	if err != nil || len(page1) != 2 {
		t.Fatalf("page1: %v %v", page1, err)
	}
	page2, err := l.List(ctx, 2, page1[1].ID)
	if err != nil || len(page2) != 2 {
		t.Fatalf("page2: %v %v", page2, err)
	}
	if page2[0].ID >= page1[1].ID {
		t.Errorf("cursor not respected: %d >= %d", page2[0].ID, page1[1].ID)
	}
	page3, err := l.List(ctx, 2, page2[1].ID)
	if err != nil || len(page3) != 1 {
		t.Fatalf("page3: %v %v", page3, err)
	}
	if all, _ := l.List(ctx, 100000, 0); len(all) != 5 {
		t.Errorf("oversized limit: len = %d", len(all))
	}
}

func TestContextDetails(t *testing.T) {
	l := audit.New(storetest.Open(t))
	ctx := auth.WithActor(context.Background(), auth.CLI)
	ctx = audit.WithDetail(ctx, "acknowledgedImpact", map[string]any{"dependents": []string{"web"}})
	ctx = audit.WithDetail(ctx, "note", "context")
	if err := l.Record(ctx, "service.stop", "db", audit.OutcomeOK, map[string]any{"note": "explicit"}); err != nil {
		t.Fatal(err)
	}
	got, err := l.List(ctx, 1, 0)
	if err != nil {
		t.Fatal(err)
	}
	d := got[0].Details
	if d["note"] != "explicit" {
		t.Errorf("explicit detail lost to the context: %v", d)
	}
	imp, ok := d["acknowledgedImpact"].(map[string]any)
	if !ok || len(imp["dependents"].([]any)) != 1 {
		t.Errorf("context detail missing: %v", d)
	}
}

func TestRecordTxCommitsWithTheChange(t *testing.T) {
	db := storetest.Open(t)
	l := audit.New(db)
	ctx := auth.WithActor(context.Background(), auth.CLI)
	change := errors.New("change failed")
	err := db.Write(ctx, func(tx *sql.Tx) error {
		if err := l.RecordTx(ctx, tx, "x.y", "a", audit.OutcomeOK, nil); err != nil {
			return err
		}
		return change
	})
	if !errors.Is(err, change) {
		t.Fatalf("err = %v", err)
	}
	if got, _ := l.List(ctx, 10, 0); len(got) != 0 {
		t.Fatalf("entry of a rolled back change survived: %+v", got)
	}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		return l.RecordTx(ctx, tx, "x.y", "b", audit.OutcomeOK, map[string]any{"n": 1})
	}); err != nil {
		t.Fatal(err)
	}
	if got, _ := l.List(ctx, 10, 0); len(got) != 1 || got[0].Target != "b" {
		t.Fatalf("entries = %+v", got)
	}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		return l.RecordTx(context.Background(), tx, "x.y", "c", audit.OutcomeOK, nil)
	}); !errors.Is(err, audit.ErrNoActor) {
		t.Fatalf("missing actor: err = %v", err)
	}
}

func TestSearchExcludesRoutine(t *testing.T) {
	l := audit.New(storetest.Open(t))
	ctx := auth.WithActor(context.Background(), auth.CLI)
	for _, a := range append([]string{"service.deploy", "security.ingest.other"}, audit.RoutineActions...) {
		if err := l.Record(ctx, a, "x", audit.OutcomeOK, nil); err != nil {
			t.Fatal(err)
		}
	}
	all, err := l.Search(context.Background(), audit.Query{})
	if err != nil || len(all) != 2+len(audit.RoutineActions) {
		t.Fatalf("all = %d, %v", len(all), err)
	}
	got, err := l.Search(context.Background(), audit.Query{ExcludeRoutine: true})
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 || got[0].Action != "security.ingest.other" || got[1].Action != "service.deploy" {
		t.Errorf("without routine = %+v", got)
	}
}

func TestSearchExcludesActions(t *testing.T) {
	l := audit.New(storetest.Open(t))
	ctx := auth.WithActor(context.Background(), auth.CLI)
	for _, a := range []string{"service.deploy", "auth.login", "security.notify", "security.notify.test"} {
		if err := l.Record(ctx, a, "x", audit.OutcomeOK, nil); err != nil {
			t.Fatal(err)
		}
	}
	if err := l.Record(ctx, "auth.login", "", audit.OutcomeDenied, nil); err != nil {
		t.Fatal(err)
	}
	got, err := l.Search(context.Background(), audit.Query{ExcludeActions: []string{"security.notify", "auth.login:ok"}})
	if err != nil {
		t.Fatal(err)
	}
	// The match is exact: a longer action with the same prefix stays, and so does a denied sign-in.
	if len(got) != 3 || got[0].Outcome != audit.OutcomeDenied || got[1].Action != "security.notify.test" || got[2].Action != "service.deploy" {
		t.Errorf("without excluded actions = %+v", got)
	}
}
