package docscheck

import (
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"unicode"
	"unicode/utf8"
)

// Paragraph limits in characters. Chinese needs fewer characters than
// English for the same content.
const (
	englishParagraphLimit = 700
	chineseParagraphLimit = 450
)

var (
	listItem = regexp.MustCompile(`^\s*(?:[-*+]|\d+\.)\s`)
	tableRow = regexp.MustCompile(`^\s*\|`)
	switcher = regexp.MustCompile(`^(English \| \[繁體中文\]\(|\[English\]\()`)
	// docRef matches a reference to a documentation page from code, such as
	// docs/operations.md#upgrade or a GitHub URL ending in that path.
	docRef = regexp.MustCompile(`docs/((?:zh-TW/)?[a-z-]+\.md)(?:#([a-z0-9-]+))?`)
)

func isCJK(r rune) bool {
	return unicode.In(r, unicode.Han, unicode.Hiragana, unicode.Katakana, unicode.Hangul) ||
		(r >= 0x3000 && r <= 0x303f) || (r >= 0xff00 && r <= 0xffef)
}

func isTranslation(file string) bool {
	return strings.HasPrefix(file, translations+"/")
}

func TestEnglishPagesHaveNoCJK(t *testing.T) {
	for _, file := range append(sources(t), packageDocs...) {
		for i, line := range strings.Split(read(t, file), "\n") {
			if i == 0 && switcher.MatchString(line) {
				continue
			}
			if strings.IndexFunc(line, isCJK) >= 0 {
				t.Errorf("%s:%d: CJK text on an English page: %.80s", file, i+1, line)
			}
		}
	}
}

// blocks returns the paragraphs and list items of a page outside code,
// tables and headings, with the line each starts on.
func blocks(text string) map[int]string {
	out := map[int]string{}
	start, inFence := 0, false
	var cur []string
	flush := func() {
		if len(cur) > 0 {
			out[start] = strings.Join(cur, " ")
		}
		cur = nil
	}
	for i, line := range strings.Split(text, "\n") {
		switch {
		case fence.MatchString(line):
			flush()
			inFence = !inFence
		case inFence:
		case strings.TrimSpace(line) == "", heading.MatchString(line), tableRow.MatchString(line):
			flush()
		case listItem.MatchString(line):
			flush()
			start, cur = i+1, []string{strings.TrimSpace(line)}
		default:
			if len(cur) == 0 {
				start = i + 1
			}
			cur = append(cur, strings.TrimSpace(line))
		}
	}
	flush()
	return out
}

func TestParagraphsStayShort(t *testing.T) {
	for _, file := range markdownFiles(t) {
		limit := englishParagraphLimit
		if isTranslation(file) {
			limit = chineseParagraphLimit
		}
		for line, block := range blocks(read(t, file)) {
			if n := utf8.RuneCountInString(block); n > limit {
				t.Errorf("%s:%d: paragraph of %d characters, limit %d: %.60s...", file, line, n, limit, block)
			}
		}
	}
}

func TestTranslationsKeepHeadings(t *testing.T) {
	count := func(file string) int {
		n, inFence := 0, false
		for _, line := range strings.Split(read(t, file), "\n") {
			if fence.MatchString(line) {
				inFence = !inFence
			} else if !inFence && heading.MatchString(line) {
				n++
			}
		}
		return n
	}
	for _, src := range sources(t) {
		tr := translationOf(src)
		if _, err := os.Stat(filepath.Join(root, tr)); err != nil {
			continue // reported by TestTranslationsAndSwitchers
		}
		if a, b := count(src), count(tr); a != b {
			t.Errorf("%s has %d headings, its translation %s has %d", src, a, tr, b)
		}
	}
}

// codeDirs are the trees whose files may point readers at the docs.
var codeDirs = []string{"cmd", "internal", "deploy", "examples", "web/src", "web/index.html"}

func TestCodeLinksToDocsResolve(t *testing.T) {
	pages := map[string]page{}
	repo := os.DirFS(root)
	for _, dir := range codeDirs {
		err := fs.WalkDir(repo, dir, func(path string, d fs.DirEntry, err error) error {
			if err != nil {
				if os.IsNotExist(err) {
					return nil
				}
				return err
			}
			if d.IsDir() && path == "internal/webui/dist" {
				return fs.SkipDir // build output
			}
			if d.IsDir() || strings.HasSuffix(path, ".md") || strings.HasSuffix(path, "_test.go") || strings.Contains(path, ".test.") {
				return nil
			}
			data, err := fs.ReadFile(repo, path)
			if err != nil {
				return err
			}
			for _, m := range docRef.FindAllStringSubmatch(string(data), -1) {
				target := "docs/" + m[1]
				p, ok := pages[target]
				if !ok {
					if _, err := fs.Stat(repo, target); err != nil {
						t.Errorf("%s: refers to %s, which does not exist", path, m[0])
						continue
					}
					p = parse(read(t, target))
					pages[target] = p
				}
				if m[2] != "" && !p.anchors[m[2]] {
					t.Errorf("%s: refers to %s, but %s has no heading with that anchor", path, m[0], target)
				}
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	}
}
