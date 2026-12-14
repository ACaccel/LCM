package secret

import (
	"slices"
	"strings"
)

// secretKeySuffix marks a document key whose string value names a secret:
// urlSecret, tokenSecret, bearerSecret, hmacSecret, passwordSecret and the
// template parameters of the same shape.
const secretKeySuffix = "Secret"

// headerSecretsKey holds a map from header name to secret name.
const headerSecretsKey = "headerSecrets"

// Referenced returns the secret names a decoded JSON document (maps, slices
// and scalars as encoding/json produces them) mentions, sorted and without
// duplicates. A value counts when it sits under a key that ends in "Secret"
// or inside "headerSecrets" and is a valid secret name; expressions such as
// "{{ params.x }}" are not names and are skipped.
func Referenced(doc any) []string {
	found := map[string]bool{}
	collect(doc, found)
	out := make([]string, 0, len(found))
	for name := range found {
		out = append(out, name)
	}
	slices.Sort(out)
	return out
}

func collect(v any, found map[string]bool) {
	switch x := v.(type) {
	case map[string]any:
		for k, child := range x {
			switch {
			case k == headerSecretsKey:
				if m, ok := child.(map[string]any); ok {
					for _, name := range m {
						add(name, found)
					}
				}
			case strings.HasSuffix(k, secretKeySuffix):
				if _, isString := child.(string); isString {
					add(child, found)
					continue
				}
				collect(child, found)
			default:
				collect(child, found)
			}
		}
	case []any:
		for _, child := range x {
			collect(child, found)
		}
	}
}

func add(v any, found map[string]bool) {
	if s, ok := v.(string); ok && ValidName(s) {
		found[s] = true
	}
}
