package engine

import (
	"strings"
	"testing"
	"time"

	"github.com/ACaccel/lcm/internal/store/storetest"
)

// The daily outcome query must be answered from the runs_outcomes index and
// not by scanning every run.
func TestRunOutcomesQueryUsesIndex(t *testing.T) {
	db := storetest.Open(t)
	day := 24 * time.Hour
	end := time.Date(2026, 1, 8, 0, 0, 0, 0, time.UTC)
	var starts []time.Time
	for i := 7; i > 0; i-- {
		starts = append(starts, end.Add(-time.Duration(i)*day))
	}
	query, args := runOutcomesQuery(starts, end)
	rows, err := db.Reader().Query("EXPLAIN QUERY PLAN "+query, args...)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = rows.Close() }()
	var plan []string
	for rows.Next() {
		var id, parent, unused int
		var detail string
		if err := rows.Scan(&id, &parent, &unused, &detail); err != nil {
			t.Fatal(err)
		}
		plan = append(plan, detail)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	joined := strings.Join(plan, "\n")
	if !strings.Contains(joined, "INDEX runs_outcomes") {
		t.Fatalf("query plan does not use runs_outcomes:\n%s", joined)
	}
}
