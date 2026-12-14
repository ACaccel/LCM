package secret_test

import (
	"encoding/json"
	"slices"
	"testing"

	"github.com/ACaccel/lcm/internal/secret"
)

func TestReferencedFindsNamesByKeyConvention(t *testing.T) {
	const doc = `{
	  "spec": {
	    "params": {"notifySecret": "discord-ops", "label": "not-a-secret"},
	    "nodes": [
	      {"type": "notify", "props": {"urlSecret": "{{ params.notifySecret }}", "tokenSecret": "konata-key", "url": "https://x"}},
	      {"type": "network.request", "props": {"bearerSecret": "api-token", "headerSecrets": {"X-Key": "header-key", "X-Other": "a b"}}},
	      {"type": "trigger.webhook", "props": {"hmacSecret": "hook-hmac"}},
	      {"props": {"tokenSecret": ""}}
	    ]
	  }
	}`
	var v any
	if err := json.Unmarshal([]byte(doc), &v); err != nil {
		t.Fatal(err)
	}
	got := secret.Referenced(v)
	want := []string{"api-token", "discord-ops", "header-key", "hook-hmac", "konata-key"}
	if !slices.Equal(got, want) {
		t.Fatalf("Referenced = %v, want %v", got, want)
	}
}
