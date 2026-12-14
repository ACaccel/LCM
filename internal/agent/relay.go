package agent

import (
	"context"
	"crypto/subtle"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
)

// relayMaxBody is the security collector's own envelope limit.
const relayMaxBody = 16 << 10

// relayRoutes maps the collector's endpoint paths to LCM's agent routes.
var relayRoutes = map[string]string{
	"/api/v1/hooks/security":         "/api/v1/agent/security/events",
	"/api/v1/hooks/security/traffic": "/api/v1/agent/security/traffic",
}

// Relay accepts the local security collector's reports on a Unix socket
// and forwards them with the machine credential. The collector only knows
// the socket and a token, so the machine credential never leaves the
// agent.
type Relay struct {
	Token  string
	Client *Client
	Log    *slog.Logger
}

// ServeHTTP checks the token and size, forwards synchronously and passes
// LCM's answer back. LCM's permanent refusals keep their status, so the
// collector drops the item; every other failure is 503, so the collector
// keeps it in its durable queue.
func (rl Relay) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	target, ok := relayRoutes[r.URL.Path]
	if !ok {
		relayError(w, http.StatusNotFound, "not_found")
		return
	}
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		relayError(w, http.StatusMethodNotAllowed, "method_not_allowed")
		return
	}
	scheme, token, _ := strings.Cut(r.Header.Get("Authorization"), " ")
	if rl.Token == "" || !strings.EqualFold(scheme, "Bearer") || subtle.ConstantTimeCompare([]byte(strings.TrimSpace(token)), []byte(rl.Token)) != 1 {
		relayError(w, http.StatusUnauthorized, "unauthenticated")
		return
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, relayMaxBody))
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			relayError(w, http.StatusRequestEntityTooLarge, "too_large")
			return
		}
		relayError(w, http.StatusBadRequest, "bad_request")
		return
	}
	resp, err := rl.Client.Forward(r.Context(), target, body)
	if err != nil {
		rl.log().Warn("security relay: LCM unreachable", "error", err)
		relayError(w, http.StatusServiceUnavailable, "unavailable")
		return
	}
	switch resp.Status {
	case http.StatusAccepted, http.StatusBadRequest, http.StatusConflict, http.StatusRequestEntityTooLarge, http.StatusUnprocessableEntity:
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(resp.Status)
		_, _ = w.Write(resp.Body)
	default:
		rl.log().Warn("security relay: LCM refused", "status", resp.Status, "error", resp.Message)
		relayError(w, http.StatusServiceUnavailable, "unavailable")
	}
}

func (rl Relay) log() *slog.Logger {
	if rl.Log == nil {
		return slog.New(slog.DiscardHandler)
	}
	return rl.Log
}

func relayError(w http.ResponseWriter, status int, code string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_, _ = io.WriteString(w, `{"error":{"code":"`+code+`"}}`)
}

// listenFDsStart is the first descriptor systemd passes (SD_LISTEN_FDS_START).
var listenFDsStart = 3

// maxListenFDs bounds the descriptor count read from the environment.
const maxListenFDs = 64

// InheritedRelay returns the relay socket systemd passed to this process
// (socket activation: LISTEN_PID, LISTEN_FDS and LISTEN_FDNAMES), or nil
// when systemd passed none. The socket must be the Unix socket at path
// named RelaySocketName: systemd created it in a root-owned directory with
// the owner, group and mode of lcm-agent.socket, so no other account can
// take its place.
func InheritedRelay(path string, getenv func(string) string, pid int) (net.Listener, error) {
	if getenv("LISTEN_PID") == "" {
		return nil, nil
	}
	if getenv("LISTEN_PID") != strconv.Itoa(pid) {
		return nil, nil
	}
	n, err := strconv.Atoi(getenv("LISTEN_FDS"))
	if err != nil || n < 1 || n > maxListenFDs {
		return nil, fmt.Errorf("systemd passed an invalid LISTEN_FDS %q", printable(getenv("LISTEN_FDS"), 20))
	}
	names := strings.Split(getenv("LISTEN_FDNAMES"), ":")
	fd := -1
	for i := range n {
		syscall.CloseOnExec(listenFDsStart + i)
		if i < len(names) && names[i] == RelaySocketName && fd < 0 {
			fd = listenFDsStart + i
		}
	}
	if fd < 0 {
		return nil, fmt.Errorf("systemd passed no socket named %q", RelaySocketName)
	}
	f := os.NewFile(uintptr(fd), RelaySocketName)
	ln, err := net.FileListener(f)
	_ = f.Close()
	if err != nil {
		return nil, fmt.Errorf("the socket systemd passed: %w", err)
	}
	ul, ok := ln.(*net.UnixListener)
	if !ok || ul.Addr().String() != path {
		_ = ln.Close()
		return nil, fmt.Errorf("systemd passed %s, not the Unix socket %s", ln.Addr(), path)
	}
	return ul, nil
}

// BindRelay creates the relay socket at path itself, for an agent run
// without systemd (tests and previews). The directory must be a private
// directory of this account, so no other account can reach or replace the
// socket; a stale socket of this account there is replaced.
func BindRelay(path string) (net.Listener, error) {
	if err := validRelay(path); err != nil {
		return nil, err
	}
	dir := filepath.Dir(path)
	info, err := os.Lstat(dir)
	if err != nil {
		return nil, err
	}
	euid := os.Geteuid()
	if !info.IsDir() || ownerOf(info) != euid || info.Mode().Perm()&0o077 != 0 {
		return nil, fmt.Errorf("%s must be a directory of this account (uid %d) without access for group or others", dir, euid)
	}
	if prev, err := os.Lstat(path); err == nil {
		if prev.Mode().Type() != fs.ModeSocket || ownerOf(prev) != euid {
			return nil, fmt.Errorf("%s exists and is not a socket of this account; move it away", path)
		}
		if err := os.Remove(path); err != nil {
			return nil, err
		}
	} else if !errors.Is(err, fs.ErrNotExist) {
		return nil, err
	}
	ln, err := net.ListenUnix("unix", &net.UnixAddr{Name: path, Net: "unix"})
	if err != nil {
		return nil, err
	}
	ln.SetUnlinkOnClose(true)
	if err := os.Chmod(path, 0o600); err != nil {
		_ = ln.Close()
		return nil, err
	}
	return ln, nil
}

// ownerOf is the owning uid of a file, or -1 when unknown.
func ownerOf(info fs.FileInfo) int {
	if st, ok := info.Sys().(*syscall.Stat_t); ok {
		return int(st.Uid)
	}
	return -1
}

// ServeRelay serves rl on ln until ctx ends; it closes ln.
func ServeRelay(ctx context.Context, ln net.Listener, rl Relay) error {
	if rl.Token == "" || rl.Client == nil {
		_ = ln.Close()
		return errors.New("the relay needs a token and a client")
	}
	srv := &http.Server{
		Handler:           rl,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      requestTimeout + 10*time.Second,
		IdleTimeout:       30 * time.Second,
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		<-ctx.Done()
		shutdown, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		_ = srv.Shutdown(shutdown)
	}()
	err := srv.Serve(ln)
	if !errors.Is(err, http.ErrServerClosed) {
		// Serve failed on its own: stop the shutdown watcher too.
		_ = srv.Close()
		return err
	}
	<-done
	return nil
}
