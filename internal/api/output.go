package api

import (
	"net/http"

	"github.com/ACaccel/lcm/internal/deployhelper"
	"github.com/ACaccel/lcm/internal/model"
)

// outputDTO is the answer of GET /resources/{resource}/output: the service's
// own text and where it came from, nothing else.
type outputDTO struct {
	Source    string   `json:"source"`
	Lines     []string `json:"lines"`
	Truncated bool     `json:"truncated"`
}

// handleResourceOutput reads the last lines a local service printed. The
// text is the service's own and may hold secrets: the response is never
// cached, and neither it nor its size is logged. The read is audited by the
// manager, with the number of lines.
func (s *Server) handleResourceOutput(w http.ResponseWriter, r *http.Request) {
	rec, _, ok := s.writableRef(w, r)
	if !ok {
		return
	}
	if rec.Type != model.ResourceService {
		s.fail(w, r, unsupported(rec, "service output"), nil)
		return
	}
	lines, ok := intParam(w, r, "lines", deployhelper.DefaultOutputLines, 1, deployhelper.MaxOutputLines)
	if !ok {
		return
	}
	instance := r.URL.Query().Get("instance")
	if instance != "" && !model.ValidInstanceName(instance) {
		writeError(w, http.StatusBadRequest, codeBadRequest, "invalid query parameter",
			map[string]any{"param": "instance", "expected": "an instance name"})
		return
	}
	out, err := s.manager.ReadOutput(r.Context(), rec.Name, instance, int(lines))
	if err != nil {
		s.fail(w, r, err, nil)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, outputDTO{Source: out.Source, Lines: out.Lines, Truncated: out.Truncated})
}
