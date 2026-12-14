package app

import (
	"github.com/ACaccel/lcm/internal/connection"
	"github.com/ACaccel/lcm/internal/hostsetup"
)

// hostConfigReader reads the host configuration; it only reads.
type hostConfigReader func() (hostsetup.Config, error)

// osHostConfig reads path with the trust checks the root helpers apply: the
// file and every directory above it belong to root and nobody else can
// write them. LCM runs unprivileged and the file is world-readable, so the
// read needs no privilege; a file that fails the checks is unknown, never
// trusted.
func osHostConfig(path string) hostConfigReader {
	return func() (hostsetup.Config, error) { return hostsetup.LoadConfig(hostsetup.OS{}, path) }
}

// onboardHost is what the onboarding planner knows about this host.
type onboardHost struct {
	config       hostConfigReader
	connections  *connection.Set
	machinePower bool
	secretsDir   string
}

func (h onboardHost) Config() (hostsetup.Config, error) { return h.config() }

func (h onboardHost) Connection(name string) (connection.Connection, bool) {
	return h.connections.Get(name)
}

func (h onboardHost) MachinePower() bool { return h.machinePower }

func (h onboardHost) SecretsDir() string { return h.secretsDir }
