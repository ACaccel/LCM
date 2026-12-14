package monitor

import "testing"

func TestCheckMessage(t *testing.T) {
	cases := []struct {
		text   string
		code   string
		params map[string]string
	}{
		{"no heartbeat for 40m3s", "check.noHeartbeat", map[string]string{"seconds": "2403"}},
		{"unexpected status 503", "check.httpStatus", map[string]string{"status": "503"}},
		{"status 200", "check.httpOK", map[string]string{"status": "200"}},
		{"unit is inactive", "check.unitState", map[string]string{"state": "inactive"}},
		{"exit code 2, want 0: boom", "check.exitCode", map[string]string{"code": "2", "want": "0"}},
		{"timed out", "check.timedOut", nil},
		{"dial tcp 127.0.0.1:1: connect: connection refused", "check.connectionRefused", map[string]string{"address": "127.0.0.1"}},
		{"certificate expires in 5 days (notAfter x), below the required 14d", "check.certExpires", map[string]string{"days": "5"}},
		{"something else entirely", "", nil},
	}
	for _, c := range cases {
		m := CheckMessage(c.text)
		if m.Code != c.code {
			t.Errorf("%q: code = %q, want %q", c.text, m.Code, c.code)
		}
		if m.Message != c.text {
			t.Errorf("%q: English text changed to %q", c.text, m.Message)
		}
		for k, v := range c.params {
			if m.Params[k] != v {
				t.Errorf("%q: param %s = %q, want %q", c.text, k, m.Params[k], v)
			}
		}
	}
	if m := CheckMessage("no heartbeat for soon"); m.Code != "" {
		t.Errorf("an unparsable age keeps no code, got %q", m.Code)
	}
}
