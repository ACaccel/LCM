package api

import (
	"context"
	"errors"
	"math"
	"net/http"
	"strconv"
	"time"

	"github.com/ACaccel/lcm/internal/audit"
	"github.com/ACaccel/lcm/internal/auth"
)

type actorDTO struct {
	Kind string `json:"kind"`
	ID   string `json:"id"`
	Name string `json:"name"`
}

func toActorDTO(a auth.Actor) actorDTO {
	return actorDTO{Kind: string(a.Kind), ID: a.ID, Name: a.Name}
}

// maxLoggedUsername bounds attacker-controlled text written to the audit log.
const maxLoggedUsername = 64

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
	defer cancel()
	if err := s.db.Ping(ctx); err != nil {
		s.log.Error("health check failed", "error", err, "request_id", requestID(r.Context()))
		writeError(w, http.StatusServiceUnavailable, codeUnavailable, "database unavailable", nil)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok", "version": s.version})
}

func (s *Server) handleLogin(w http.ResponseWriter, r *http.Request) {
	ip := s.clientIP(r)
	if retry, blocked := s.limiter.blocked(ip); blocked {
		s.log.Warn("login rate limited", "ip", ip, "request_id", requestID(r.Context()))
		secs := int(retry.Seconds()) + 1
		w.Header().Set("Retry-After", strconv.Itoa(secs))
		writeError(w, http.StatusTooManyRequests, codeRateLimited, "too many failed login attempts",
			map[string]any{"retryAfterSeconds": secs})
		return
	}

	var req struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	if req.Username == "" || req.Password == "" {
		writeError(w, http.StatusBadRequest, codeBadRequest, "username and password are required", nil)
		return
	}

	token, expires, user, err := s.auth.Login(r.Context(), req.Username, req.Password, map[string]any{"ip": ip})
	if errors.Is(err, auth.ErrInvalidCredentials) {
		s.limiter.fail(ip)
		name := req.Username
		if len(name) > maxLoggedUsername {
			name = name[:maxLoggedUsername]
		}
		attempt := auth.WithActor(r.Context(), auth.Actor{Kind: auth.KindUser, Name: name})
		s.record(attempt, "auth.login", "", audit.OutcomeDenied, map[string]any{"ip": ip})
		select {
		case <-time.After(s.loginFailDelay):
		case <-r.Context().Done():
			return
		}
		writeError(w, http.StatusUnauthorized, codeInvalidCredentials, "invalid username or password", nil)
		return
	}
	if err != nil {
		s.internalError(w, r, err)
		return
	}

	s.limiter.reset(ip)
	http.SetCookie(w, s.newSessionCookie(token, expires, int(expires.Sub(s.now()).Seconds())))
	writeJSON(w, http.StatusOK, map[string]any{
		"actor":     toActorDTO(user.Actor()),
		"expiresAt": expires.UTC(),
	})
}

// newSessionCookie builds the session cookie. Secure follows configuration
// because the default deployment is plain HTTP on loopback.
func (s *Server) newSessionCookie(value string, expires time.Time, maxAge int) *http.Cookie {
	return &http.Cookie{ //nolint:gosec // Secure is configurable via LCM_COOKIE_SECURE
		Name:     sessionCookie,
		Value:    value,
		Path:     "/",
		Expires:  expires,
		MaxAge:   maxAge,
		HttpOnly: true,
		Secure:   s.cookieSecure,
		SameSite: http.SameSiteStrictMode,
	}
}

func (s *Server) handleLogout(w http.ResponseWriter, r *http.Request) {
	// Logout audits the deleted session; without a cookie there is none.
	if c, err := r.Cookie(sessionCookie); err == nil {
		if err := s.auth.Logout(r.Context(), c.Value); err != nil {
			s.internalError(w, r, err)
			return
		}
	} else {
		s.record(r.Context(), "auth.logout", "", audit.OutcomeOK, nil)
	}
	http.SetCookie(w, s.newSessionCookie("", time.Time{}, -1))
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleMe(w http.ResponseWriter, r *http.Request) {
	actor, _ := auth.ActorFrom(r.Context())
	writeJSON(w, http.StatusOK, map[string]any{"actor": toActorDTO(actor)})
}

// sessionToken returns the token of the session cookie the request carries.
func sessionToken(r *http.Request) string {
	if c, err := r.Cookie(sessionCookie); err == nil {
		return c.Value
	}
	return ""
}

func (s *Server) handleChangePassword(w http.ResponseWriter, r *http.Request) {
	actor, _ := auth.ActorFrom(r.Context())
	ip, user := s.clientIP(r), "user:"+actor.ID
	for _, key := range []string{ip, user} {
		if retry, blocked := s.pwLimiter.blocked(key); blocked {
			s.log.Warn("password change rate limited", "ip", ip, "request_id", requestID(r.Context()))
			secs := int(retry.Seconds()) + 1
			w.Header().Set("Retry-After", strconv.Itoa(secs))
			writeError(w, http.StatusTooManyRequests, codeRateLimited, "too many wrong passwords",
				map[string]any{"retryAfterSeconds": secs})
			return
		}
	}
	var req struct {
		CurrentPassword string `json:"currentPassword"`
		NewPassword     string `json:"newPassword"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	if req.CurrentPassword == "" || req.NewPassword == "" {
		writeError(w, http.StatusBadRequest, codeBadRequest, "currentPassword and newPassword are required", nil)
		return
	}
	token, expires, err := s.auth.ChangePassword(r.Context(), sessionToken(r), req.CurrentPassword, req.NewPassword)
	switch {
	case errors.Is(err, auth.ErrInvalidCredentials):
		s.pwLimiter.fail(ip)
		s.pwLimiter.fail(user)
		s.record(r.Context(), "account.change_password", "user:"+actor.Name, audit.OutcomeDenied, map[string]any{"ip": ip, "reason": "wrong current password"})
		select {
		case <-time.After(s.loginFailDelay):
		case <-r.Context().Done():
			return
		}
		writeError(w, http.StatusUnprocessableEntity, codeValidation, "the current password is wrong", map[string]any{"field": "currentPassword"})
		return
	case errors.Is(err, auth.ErrWeakPassword):
		writeError(w, http.StatusUnprocessableEntity, codeValidation, err.Error(), map[string]any{"field": "newPassword"})
		return
	case errors.Is(err, auth.ErrUnauthenticated):
		writeError(w, http.StatusUnauthorized, codeUnauthenticated, "authentication required", nil)
		return
	case err != nil:
		s.internalError(w, r, err)
		return
	}
	s.pwLimiter.reset(ip)
	s.pwLimiter.reset(user)
	http.SetCookie(w, s.newSessionCookie(token, expires, int(expires.Sub(s.now()).Seconds())))
	w.WriteHeader(http.StatusNoContent)
}

type sessionDTO struct {
	ID        int64     `json:"id"`
	CreatedAt time.Time `json:"createdAt"`
	ExpiresAt time.Time `json:"expiresAt"`
	Current   bool      `json:"current"`
}

func (s *Server) handleListSessions(w http.ResponseWriter, r *http.Request) {
	sessions, err := s.auth.ListSessions(r.Context(), sessionToken(r))
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	items := make([]sessionDTO, 0, len(sessions))
	for _, se := range sessions {
		items = append(items, sessionDTO{ID: se.ID, CreatedAt: se.CreatedAt, ExpiresAt: se.ExpiresAt, Current: se.Current})
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (s *Server) handleRevokeSession(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		writeError(w, http.StatusNotFound, codeNotFound, "session not found", nil)
		return
	}
	switch err := s.auth.RevokeSession(r.Context(), id, sessionToken(r)); {
	case errors.Is(err, auth.ErrNotFound):
		writeError(w, http.StatusNotFound, codeNotFound, "session not found", nil)
	case errors.Is(err, auth.ErrCurrentSession):
		writeError(w, http.StatusConflict, codeConflict, "this is the session you are using; sign out instead", nil)
	case err != nil:
		s.internalError(w, r, err)
	default:
		w.WriteHeader(http.StatusNoContent)
	}
}

func (s *Server) handleRevokeOtherSessions(w http.ResponseWriter, r *http.Request) {
	n, err := s.auth.RevokeOtherSessions(r.Context(), sessionToken(r))
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"revoked": n})
}

type tokenDTO struct {
	ID         int64      `json:"id"`
	Name       string     `json:"name"`
	Scope      string     `json:"scope"`
	CreatedAt  time.Time  `json:"createdAt"`
	LastUsedAt *time.Time `json:"lastUsedAt"`
	RevokedAt  *time.Time `json:"revokedAt"`
}

func toTokenDTO(t auth.Token) tokenDTO {
	return tokenDTO{ID: t.ID, Name: t.Name, Scope: string(t.Scope), CreatedAt: t.CreatedAt, LastUsedAt: t.LastUsedAt, RevokedAt: t.RevokedAt}
}

func (s *Server) handleListTokens(w http.ResponseWriter, r *http.Request) {
	tokens, err := s.auth.ListTokens(r.Context())
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	items := make([]tokenDTO, 0, len(tokens))
	for _, t := range tokens {
		items = append(items, toTokenDTO(t))
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (s *Server) handleCreateToken(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name  string `json:"name"`
		Scope string `json:"scope"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	tok, secret, err := s.auth.CreateToken(r.Context(), req.Name, auth.Scope(req.Scope))
	if errors.Is(err, auth.ErrInvalidName) {
		writeError(w, http.StatusUnprocessableEntity, codeValidation, err.Error(), map[string]any{"field": "name"})
		return
	}
	if errors.Is(err, auth.ErrInvalidScope) {
		writeError(w, http.StatusUnprocessableEntity, codeValidation, err.Error(), map[string]any{"field": "scope"})
		return
	}
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	resp := struct {
		tokenDTO
		Token string `json:"token"`
	}{toTokenDTO(tok), secret}
	writeJSON(w, http.StatusCreated, resp)
}

func (s *Server) handleRevokeToken(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		writeError(w, http.StatusNotFound, codeNotFound, "token not found", nil)
		return
	}
	err = s.auth.RevokeToken(r.Context(), id)
	if errors.Is(err, auth.ErrNotFound) {
		writeError(w, http.StatusNotFound, codeNotFound, "token not found", nil)
		return
	}
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

type auditDTO struct {
	ID      int64          `json:"id"`
	Time    time.Time      `json:"time"`
	Actor   actorDTO       `json:"actor"`
	Action  string         `json:"action"`
	Target  string         `json:"target"`
	Details map[string]any `json:"details"`
	Outcome string         `json:"outcome"`
}

func (s *Server) handleListAudit(w http.ResponseWriter, r *http.Request) {
	limit64, ok := intParam(w, r, "limit", audit.DefaultLimit, 1, audit.MaxLimit)
	if !ok {
		return
	}
	before, ok := intParam(w, r, "before", 0, 1, math.MaxInt64)
	if !ok {
		return
	}
	from, ok := timeParam(w, r, "from")
	if !ok {
		return
	}
	to, ok := timeParam(w, r, "to")
	if !ok {
		return
	}
	if !from.IsZero() && !to.IsZero() && !from.Before(to) {
		writeError(w, http.StatusBadRequest, codeBadRequest, "from must be before to", map[string]any{"param": "from"})
		return
	}
	routine := true
	if r.URL.Query().Has("routine") {
		if routine, ok = boolParam(w, r, "routine"); !ok {
			return
		}
	}
	var kinds []auth.Kind
	for _, kind := range listParam(r, "actorKind") {
		switch k := auth.Kind(kind); k {
		case auth.KindUser, auth.KindAI, auth.KindToken, auth.KindSystem:
			kinds = append(kinds, k)
		default:
			writeError(w, http.StatusBadRequest, codeBadRequest, "actorKind must be user, ai, token or system", map[string]any{"param": "actorKind"})
			return
		}
	}
	limit := int(limit64)
	q := r.URL.Query()
	entries, err := s.audit.Search(r.Context(), audit.Query{
		Limit: limit, Before: before, From: from, To: to,
		Actor: q.Get("actor"), Action: q.Get("action"), Target: q.Get("target"),
		ActorKinds:     kinds,
		ExcludeRoutine: !routine,
		ExcludeActions: listParam(r, "excludeAction"),
	})
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	items := make([]auditDTO, 0, len(entries))
	for _, e := range entries {
		items = append(items, auditDTO{
			ID: e.ID, Time: e.Time, Actor: toActorDTO(e.Actor), Action: e.Action,
			Target: e.Target, Details: e.Details, Outcome: string(e.Outcome),
		})
	}
	var next *int64
	if len(entries) == limit {
		next = &entries[len(entries)-1].ID
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "nextBefore": next})
}

// intParam reads an optional integer query parameter within [lo, hi]. On a
// bad value it has already written a 400 response.
func intParam(w http.ResponseWriter, r *http.Request, name string, def, lo, hi int64) (int64, bool) {
	raw := r.URL.Query().Get(name)
	if raw == "" {
		return def, true
	}
	n, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || n < lo || n > hi {
		writeError(w, http.StatusBadRequest, codeBadRequest, "invalid query parameter",
			map[string]any{"param": name, "min": lo, "max": hi})
		return 0, false
	}
	return n, true
}
