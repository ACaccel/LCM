package execx

import (
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

// ansiSequence matches the escape sequences programs print to color or move
// a terminal cursor: CSI sequences and OSC strings.
var ansiSequence = regexp.MustCompile(`\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]`)

const ellipsis = "…"

// LineLimits bound the text Lines returns.
type LineLimits struct {
	// Lines is the most lines kept; the last ones win.
	Lines int
	// LineBytes is the most bytes of one line, ellipsis included; a longer
	// line is cut and ends with it.
	LineBytes int
	// TotalBytes is the most bytes of all lines together; the oldest lines
	// are dropped to fit.
	TotalBytes int
}

// Lines turns the output of a command that prints text a program chose
// (a journal, container logs) into display lines under lim: the last
// lim.Lines lines, each cut to lim.LineBytes, together at most
// lim.TotalBytes. Escape sequences are removed and other control characters
// are replaced, so that the text is safe to show and to encode. cut says
// that the output itself lost its beginning (see Result.Truncated): its
// first line may be partial and is dropped. truncated reports that anything
// was left out.
func Lines(out string, cut bool, lim LineLimits) (lines []string, truncated bool) {
	out = strings.ToValidUTF8(out, "?")
	out = ansiSequence.ReplaceAllString(out, "")
	out = strings.ReplaceAll(out, "\r\n", "\n")
	out = strings.TrimRight(out, "\n")
	lines = []string{}
	if out == "" {
		return lines, cut
	}
	all := strings.Split(out, "\n")
	truncated = cut
	if cut && len(all) > 0 {
		all = all[1:]
	}
	if len(all) > lim.Lines {
		all, truncated = all[len(all)-lim.Lines:], true
	}
	for _, l := range all {
		l = strings.Map(func(r rune) rune {
			switch {
			case r == '\t':
				return r
			case unicode.IsControl(r), unicode.Is(unicode.Cf, r), r == ' ', r == ' ':
				return '?'
			}
			return r
		}, l)
		if len(l) > lim.LineBytes {
			cutAt := max(lim.LineBytes-len(ellipsis), 0)
			for cutAt > 0 && !utf8.RuneStart(l[cutAt]) {
				cutAt--
			}
			l, truncated = l[:cutAt]+ellipsis, true
		}
		lines = append(lines, l)
	}
	total := 0
	for _, l := range lines {
		total += len(l) + 1
	}
	drop := 0
	for total > lim.TotalBytes && drop < len(lines) {
		total -= len(lines[drop]) + 1
		drop++
		truncated = true
	}
	return lines[drop:], truncated
}
