package api

import (
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/ACaccel/lcm/internal/audit"
	"github.com/ACaccel/lcm/internal/auth"
	"github.com/ACaccel/lcm/internal/secret"
	"github.com/ACaccel/lcm/internal/secretadmin"
)

// The console writes secrets but never reads a value back: no response here
// contains one, and requests that carry one are never logged.

// maxSecretReason bounds the reason given for a forced deletion.
const maxSecretReason = 1000

type secretRefDTO struct {
	Kind string `json:"kind"`
	Name string `json:"name"`
}

type secretDTO struct {
	Name string `json:"name"`
	// State is set, missing (documents name it, nothing provides it) or
	// unusable (a file LCM refuses to read; Problem says why).
	State string `json:"state"`
	// Source is file, environment (read-only here) or none.
	Source   string     `json:"source"`
	Problem  *string    `json:"problem"`
	Modified *time.Time `json:"modified"`
	// UsedBy lists the policies, modules, connections and resources that
	// name the secret.
	UsedBy []secretRefDTO `json:"usedBy"`
	// Protected secrets are named by server settings (ProtectedBy) and can
	// only be changed on the host.
	Protected   bool     `json:"protected"`
	ProtectedBy []string `json:"protectedBy"`
}

func toSecretDTO(e secretadmin.Entry) secretDTO {
	d := secretDTO{
		Name: e.Name, State: e.State, Source: e.Source, Modified: e.Modified,
		UsedBy: make([]secretRefDTO, 0, len(e.UsedBy)), Protected: e.Protected, ProtectedBy: e.ProtectedBy,
	}
	if e.Problem != "" {
		p := e.Problem
		d.Problem = &p
	}
	if d.ProtectedBy == nil {
		d.ProtectedBy = []string{}
	}
	for _, r := range e.UsedBy {
		d.UsedBy = append(d.UsedBy, secretRefDTO{Kind: r.Kind, Name: r.Name})
	}
	return d
}

func (s *Server) handleListSecrets(w http.ResponseWriter, r *http.Request) {
	p, ok := pageParams(w, r)
	if !ok {
		return
	}
	entries, err := s.secretAdmin.List(r.Context())
	if err != nil {
		s.fail(w, r, err, nil)
		return
	}
	items := make([]secretDTO, 0, len(entries))
	for _, e := range entries {
		items = append(items, toSecretDTO(e))
	}
	page, next, ok := pageSlice(w, p, items)
	if !ok {
		return
	}
	writeList(w, page, next)
}

// secretName returns the name in the path or has written a 422.
func secretName(w http.ResponseWriter, r *http.Request) (string, bool) {
	name := r.PathValue("name")
	if !secret.ValidName(name) {
		writeFieldError(w, "name", "a secret name is 1 to 64 letters, digits, '.', '_' or '-', and starts with a letter or digit")
		return "", false
	}
	return name, true
}

// reauthenticate asks for the account password again before a secret
// changes. Failures count against the user, like failed logins, so a stolen
// session cannot be used to guess the password. It has written the response
// when it returns false.
func (s *Server) reauthenticate(w http.ResponseWriter, r *http.Request, action, target, password string) bool {
	actor, _ := auth.ActorFrom(r.Context())
	id, err := strconv.ParseInt(actor.ID, 10, 64)
	if err != nil {
		s.internalError(w, r, err)
		return false
	}
	key := "user:" + actor.ID
	if retry, blocked := s.reauthLimiter.blocked(key); blocked {
		secs := int(retry.Seconds()) + 1
		w.Header().Set("Retry-After", strconv.Itoa(secs))
		writeError(w, http.StatusTooManyRequests, codeRateLimited, "too many failed password confirmations",
			map[string]any{"retryAfterSeconds": secs})
		return false
	}
	if password == "" {
		writeFieldError(w, "password", "your account password is required to change a secret")
		return false
	}
	ok, err := s.auth.CheckPassword(r.Context(), id, password)
	if err != nil {
		s.internalError(w, r, err)
		return false
	}
	if !ok {
		s.reauthLimiter.fail(key)
		s.record(r.Context(), action, target, audit.OutcomeDenied, map[string]any{"reason": "password confirmation failed"})
		select {
		case <-time.After(s.loginFailDelay):
		case <-r.Context().Done():
			return false
		}
		writeError(w, http.StatusForbidden, codeReauthFailed, "the password is not correct", nil)
		return false
	}
	s.reauthLimiter.reset(key)
	return true
}

func (s *Server) handlePutSecret(w http.ResponseWriter, r *http.Request) {
	name, ok := secretName(w, r)
	if !ok {
		return
	}
	var req struct {
		Value    string `json:"value"`
		Password string `json:"password"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	if strings.TrimSpace(req.Value) == "" {
		writeFieldError(w, "value", "a secret value cannot be empty")
		return
	}
	if !s.reauthenticate(w, r, "secret.put", "secret:"+name, req.Password) {
		return
	}
	created, err := s.secretAdmin.Put(r.Context(), name, req.Value)
	if err != nil {
		s.fail(w, r, err, nil)
		return
	}
	entry, err := s.secretAdmin.Get(r.Context(), name)
	if err != nil {
		s.fail(w, r, err, nil)
		return
	}
	status := http.StatusOK
	if created {
		status = http.StatusCreated
	}
	writeJSON(w, status, toSecretDTO(entry))
}

func (s *Server) handleDeleteSecret(w http.ResponseWriter, r *http.Request) {
	name, ok := secretName(w, r)
	if !ok {
		return
	}
	var req struct {
		Password string `json:"password"`
		Force    bool   `json:"force"`
		Reason   string `json:"reason"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	if len(req.Reason) > maxSecretReason {
		writeFieldError(w, "reason", "the reason is too long")
		return
	}
	if !s.reauthenticate(w, r, "secret.delete", "secret:"+name, req.Password) {
		return
	}
	if err := s.secretAdmin.Delete(r.Context(), name, req.Force, strings.TrimSpace(req.Reason)); err != nil {
		s.fail(w, r, err, nil)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
