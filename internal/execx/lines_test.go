package execx

import (
	"reflect"
	"strings"
	"testing"
)

func TestLines(t *testing.T) {
	lim := LineLimits{Lines: 3, LineBytes: 10, TotalBytes: 1000}
	tests := []struct {
		name      string
		out       string
		cut       bool
		lim       LineLimits
		want      []string
		truncated bool
	}{
		{"empty", "", false, lim, []string{}, false},
		{"empty cut", "", true, lim, []string{}, true},
		{"fits", "a\nb\n", false, lim, []string{"a", "b"}, false},
		{"crlf", "a\r\nb\r\n", false, lim, []string{"a", "b"}, false},
		{"keeps the last lines", "1\n2\n3\n4\n5\n", false, lim, []string{"3", "4", "5"}, true},
		{"cut drops the partial first line", "rtial\nb\nc\n", true, lim, []string{"b", "c"}, true},
		{"colors and controls", "\x1b[31mred\x1b[0m\x00x\ty\x07\n", false, lim, []string{"red?x\ty?"}, false},
		{"osc title", "\x1b]0;title\x07text", false, lim, []string{"text"}, false},
		{"invalid utf8", "a\xffb", false, lim, []string{"a?b"}, false},
		{"long line cut at a rune", "12345678éé", false, lim, []string{"1234567…"}, true},
		{"total bytes drop the oldest", "aaaa\nbbbb\ncccc\n", false, LineLimits{Lines: 3, LineBytes: 10, TotalBytes: 9}, []string{"cccc"}, true},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got, truncated := Lines(tc.out, tc.cut, tc.lim)
			if !reflect.DeepEqual(got, tc.want) || truncated != tc.truncated {
				t.Fatalf("Lines = %q, %v; want %q, %v", got, truncated, tc.want, tc.truncated)
			}
			for _, l := range got {
				if len(l) > tc.lim.LineBytes || strings.ContainsAny(l, "\x1b\x00\x07") {
					t.Fatalf("unsafe or long line %q", l)
				}
			}
		})
	}
}
