package api

import (
	"testing"

	"github.com/ACaccel/lcm/internal/buildinfo"
	"github.com/ACaccel/lcm/internal/enroll"
)

func TestVersionMatches(t *testing.T) {
	for _, c := range []struct {
		server buildinfo.Info
		agent  enroll.AgentInfo
		want   bool
	}{
		{buildinfo.Info{Version: "v1", Commit: "4b7d39b779e7"}, enroll.AgentInfo{Version: "v2", Commit: "4b7d39b779e7"}, true},
		// A release build's short commit against the toolchain's full one.
		{buildinfo.Info{Version: "v0.0.0-2026", Commit: "4b7d39b779e7c8bb7c4516cb2fb0de7fcad89282"}, enroll.AgentInfo{Version: "4b7d39b", Commit: "4b7d39b779e7"}, true},
		{buildinfo.Info{Version: "v1", Commit: "4b7d39b779e7"}, enroll.AgentInfo{Version: "v1", Commit: "1c2d3e4f5a6b"}, false},
		{buildinfo.Info{Version: "v1", Commit: "4b7d39b"}, enroll.AgentInfo{Version: "v1", Commit: "4b"}, false},
		{buildinfo.Info{Version: "v1", Commit: ""}, enroll.AgentInfo{Version: "v1", Commit: "def"}, true},
		{buildinfo.Info{Version: "v1", Commit: "4b7d39b779e7"}, enroll.AgentInfo{Version: "dev"}, false},
	} {
		if got := versionMatches(c.server, c.agent); got != c.want {
			t.Errorf("%+v vs %+v = %v", c.server, c.agent, got)
		}
	}
}
