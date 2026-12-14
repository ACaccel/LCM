package api

import (
	"net/http"
	"strconv"

	"github.com/ACaccel/lcm/internal/heartbeat"
	"github.com/ACaccel/lcm/internal/sysnotify"
)

// systemNotificationsDTO is the state of the system notifications and of the
// outbound heartbeat. It carries no destination, address or credential.
type systemNotificationsDTO struct {
	sysnotify.Status
	Heartbeat heartbeat.Status `json:"heartbeat"`
}

func (s *Server) systemNotifications(w http.ResponseWriter, r *http.Request) (systemNotificationsDTO, bool) {
	if s.sysNotify == nil {
		writeError(w, http.StatusServiceUnavailable, codeUnavailable, "system notifications unavailable", nil)
		return systemNotificationsDTO{}, false
	}
	st, err := s.sysNotify.Status(r.Context())
	if err != nil {
		s.fail(w, r, err, nil)
		return systemNotificationsDTO{}, false
	}
	dto := systemNotificationsDTO{Status: st, Heartbeat: heartbeat.Disabled()}
	if s.heartbeat != nil {
		dto.Heartbeat = s.heartbeat.Status()
	}
	return dto, true
}

func (s *Server) handleSystemNotifications(w http.ResponseWriter, r *http.Request) {
	dto, ok := s.systemNotifications(w, r)
	if !ok {
		return
	}
	w.Header().Set("ETag", `"`+strconv.FormatInt(dto.Version, 10)+`"`)
	writeJSON(w, http.StatusOK, dto)
}

func (s *Server) handleSystemNotificationsPut(w http.ResponseWriter, r *http.Request) {
	if s.sysNotify == nil {
		writeError(w, http.StatusServiceUnavailable, codeUnavailable, "system notifications unavailable", nil)
		return
	}
	version, ok := securityVersion(w, r)
	if !ok {
		return
	}
	var u sysnotify.SettingsUpdate
	if !decodeJSON(w, r, &u) {
		return
	}
	if _, err := s.sysNotify.UpdateSettings(r.Context(), version, u); err != nil {
		s.fail(w, r, err, nil)
		return
	}
	dto, ok := s.systemNotifications(w, r)
	if !ok {
		return
	}
	w.Header().Set("ETag", `"`+strconv.FormatInt(dto.Version, 10)+`"`)
	writeJSON(w, http.StatusOK, dto)
}
