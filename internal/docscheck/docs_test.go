// Package docscheck checks the Markdown documentation of the repository:
// relative links and anchors resolve, also from code; every English page has
// a Traditional Chinese translation with the shared language switcher and
// the same headings; English pages hold no CJK text; paragraphs stay short.
package docscheck

import (
	"bufio"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
	"unicode"
)

// root is the repository root, relative to this package.
const root = "../.."

// translations is the directory of the Traditional Chinese translations of
// README.md and docs/*.md.
const translations = "docs/zh-TW"

// packageDocs are maintainer documents kept next to their code, in English
// only.
var packageDocs = []string{
	"deploy/security/README.md",
	"internal/machine/observe/README.md",
	"internal/machine/power/README.md",
}

func sources(t *testing.T) []string {
	t.Helper()
	pages, err := filepath.Glob(filepath.Join(root, "docs", "*.md"))
	if err != nil {
		t.Fatal(err)
	}
	out := []string{"README.md"}
	for _, p := range pages {
		rel, _ := filepath.Rel(root, p)
		out = append(out, filepath.ToSlash(rel))
	}
	return out
}

// translationOf returns the translation path of an English source.
func translationOf(src string) string {
	return translations + "/" + filepath.Base(src)
}

func markdownFiles(t *testing.T) []string {
	t.Helper()
	var out []string
	add := func(dir string) {
		entries, err := os.ReadDir(filepath.Join(root, dir))
		if err != nil {
			if os.IsNotExist(err) {
				return
			}
			t.Fatal(err)
		}
		for _, e := range entries {
			if !e.IsDir() && strings.HasSuffix(e.Name(), ".md") {
				out = append(out, filepath.ToSlash(filepath.Join(dir, e.Name())))
			}
		}
	}
	out = append(out, "README.md")
	add("docs")
	add(translations)
	return append(out, packageDocs...)
}

func read(t *testing.T, rel string) string {
	t.Helper()
	data, err := fs.ReadFile(os.DirFS(root), rel)
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

var (
	fence    = regexp.MustCompile("^\\s*(```|~~~)")
	heading  = regexp.MustCompile(`^(#{1,6})\s+(.+?)\s*#*\s*$`)
	link     = regexp.MustCompile(`\]\(([^)\s]+)\)`)
	inlineCd = regexp.MustCompile("`[^`]*`")
	htmlID   = regexp.MustCompile(`<a\s+(?:id|name)="([^"]+)"`)
)

// slug returns the anchor GitHub gives a heading: lowercase, punctuation
// other than '-' and '_' removed, spaces turned into '-'.
func slug(text string) string {
	text = strings.NewReplacer("`", "", "*", "").Replace(text)
	// A link in a heading keeps only its text.
	text = regexp.MustCompile(`\[([^\]]*)\]\([^)]*\)`).ReplaceAllString(text, "$1")
	var b strings.Builder
	for _, r := range strings.ToLower(text) {
		switch {
		case r == ' ':
			b.WriteRune('-')
		case r == '-' || r == '_' || unicode.IsLetter(r) || unicode.IsNumber(r) || unicode.Is(unicode.Mn, r):
			b.WriteRune(r)
		}
	}
	return b.String()
}

// page is a Markdown file's anchors and outgoing links, outside code.
type page struct {
	anchors map[string]bool
	links   []string
}

func parse(text string) page {
	p := page{anchors: map[string]bool{}}
	seen := map[string]int{}
	inFence := false
	sc := bufio.NewScanner(strings.NewReader(text))
	sc.Buffer(make([]byte, 1<<20), 1<<20)
	for sc.Scan() {
		line := sc.Text()
		if fence.MatchString(line) {
			inFence = !inFence
			continue
		}
		if inFence {
			continue
		}
		for _, m := range htmlID.FindAllStringSubmatch(line, -1) {
			p.anchors[m[1]] = true
		}
		if m := heading.FindStringSubmatch(line); m != nil {
			s := slug(m[2])
			if n := seen[s]; n > 0 {
				p.anchors[fmt.Sprintf("%s-%d", s, n)] = true
			} else {
				p.anchors[s] = true
			}
			seen[s]++
		}
		for _, m := range link.FindAllStringSubmatch(inlineCd.ReplaceAllString(line, ""), -1) {
			p.links = append(p.links, m[1])
		}
	}
	return p
}

func TestLinksResolve(t *testing.T) {
	files := markdownFiles(t)
	pages := map[string]page{}
	for _, f := range files {
		pages[f] = parse(read(t, f))
	}
	for _, f := range files {
		for _, target := range pages[f].links {
			if strings.Contains(target, "://") || strings.HasPrefix(target, "mailto:") {
				continue
			}
			file, anchor, _ := strings.Cut(target, "#")
			dest := f
			if file != "" {
				dest = filepath.ToSlash(filepath.Clean(filepath.Join(filepath.Dir(f), file)))
				if _, err := os.Stat(filepath.Join(root, dest)); err != nil {
					t.Errorf("%s: link %q: %s does not exist", f, target, dest)
					continue
				}
			}
			if anchor == "" || !strings.HasSuffix(dest, ".md") {
				continue
			}
			p, ok := pages[dest]
			if !ok {
				p = parse(read(t, dest))
				pages[dest] = p
			}
			if !p.anchors[anchor] {
				t.Errorf("%s: link %q: no heading with anchor #%s in %s", f, target, anchor, dest)
			}
		}
	}
}

func TestTranslationsAndSwitchers(t *testing.T) {
	for _, src := range sources(t) {
		tr := translationOf(src)
		if _, err := os.Stat(filepath.Join(root, tr)); err != nil {
			t.Errorf("%s has no translation %s", src, tr)
			continue
		}
		srcRel, _ := filepath.Rel(filepath.Dir(src), tr)
		trRel, _ := filepath.Rel(filepath.Dir(tr), src)
		want := map[string]string{
			src: fmt.Sprintf("English | [繁體中文](%s)", filepath.ToSlash(srcRel)),
			tr:  fmt.Sprintf("[English](%s) | 繁體中文", filepath.ToSlash(trRel)),
		}
		for file, line := range want {
			first, _, _ := strings.Cut(read(t, file), "\n")
			if first != line {
				t.Errorf("%s: first line is %q, want the switcher %q", file, first, line)
			}
		}
	}
	entries, err := os.ReadDir(filepath.Join(root, translations))
	if err != nil {
		if os.IsNotExist(err) {
			return
		}
		t.Fatal(err)
	}
	srcs := sources(t)
	for _, e := range entries {
		name := e.Name()
		if !slices.ContainsFunc(srcs, func(s string) bool { return filepath.Base(s) == name }) {
			t.Errorf("%s/%s translates no English source", translations, name)
		}
	}
}

func TestSlug(t *testing.T) {
	for in, want := range map[string]string{
		"`lcm host upgrade`":            "lcm-host-upgrade",
		"Notification tiers":            "notification-tiers",
		"Events, gaps and history":      "events-gaps-and-history",
		"升級":                            "升級",
		"通知分級（Notification tiers）":      "通知分級notification-tiers",
		"Resource list and detail page": "resource-list-and-detail-page",
	} {
		if got := slug(in); got != want {
			t.Errorf("slug(%q) = %q, want %q", in, got, want)
		}
	}
}
