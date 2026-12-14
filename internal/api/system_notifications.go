package api

import (
	"net/http"

	"github.com/ACaccel/lcm/internal/heartbeat"
	"github.com/ACaccel/lcm/internal/sysnotify"
)

// systemNotificationsDTO is the state of the queue of policy messages for the
// server's channels and of the outbound heartbeat. It carries no destination,
// address or credential.
type systemNotificationsDTO struct {
	sysnotify.Status
	Heartbeat heartbeat.Status `json:"heartbeat"`
}

func (s *Server) handleSystemNotifications(w http.ResponseWriter, r *http.Request) {
	if s.sysNotify == nil {
		writeError(w, http.StatusServiceUnavailable, codeUnavailable, "system notifications unavailable", nil)
		return
	}
	st, err := s.sysNotify.Status(r.Context())
	if err != nil {
		s.fail(w, r, err, nil)
		return
	}
	dto := systemNotificationsDTO{Status: st, Heartbeat: heartbeat.Disabled()}
	if s.heartbeat != nil {
		dto.Heartbeat = s.heartbeat.Status()
	}
	writeJSON(w, http.StatusOK, dto)
}
