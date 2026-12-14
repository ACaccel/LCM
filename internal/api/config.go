package api

import (
	"bytes"
	"errors"
	"io"
	"mime"
	"net/http"

	"github.com/ACaccel/lcm/internal/docapply"
)

// maxApplyBytes bounds the body of POST /apply, which carries many
// documents.
const maxApplyBytes = 16 << 20

// requireSync answers 503 when the server runs without the document applier.
func (s *Server) requireSync(w http.ResponseWriter) bool {
	if s.applier == nil {
		writeError(w, http.StatusServiceUnavailable, codeUnavailable, "applying documents is not available", nil)
		return false
	}
	return true
}

type resultDTO struct {
	Index    int         `json:"index"`
	Kind     string      `json:"kind"`
	Name     string      `json:"name"`
	Action   string      `json:"action"`
	Version  int         `json:"version"`
	Diff     string      `json:"diff"`
	Reason   string      `json:"reason"`
	Issues   []issueBody `json:"issues"`
	Warnings []issueBody `json:"warnings"`
	// Path is "-" for documents of a request body.
	Path string `json:"path"`
}

func toResultDTO(r docapply.Result) resultDTO {
	return resultDTO{
		Index: r.Index, Kind: string(r.Kind), Name: r.Name, Action: string(r.Action), Version: r.Version, Diff: r.Diff,
		Reason: r.Reason, Issues: issuesBody(r.Issues), Warnings: issuesBody(r.Warnings), Path: r.Path,
	}
}

func toResultDTOs(rs []docapply.Result) []resultDTO {
	out := make([]resultDTO, 0, len(rs))
	for _, r := range rs {
		out = append(out, toResultDTO(r))
	}
	return out
}

// readStream reads a multi-document request body. It has written the
// response on failure.
func readStream(w http.ResponseWriter, r *http.Request) ([]byte, bool) {
	if ct := r.Header.Get("Content-Type"); ct != "" {
		mt, _, err := mime.ParseMediaType(ct)
		switch {
		case err != nil:
			writeError(w, http.StatusBadRequest, codeBadRequest, "invalid Content-Type", nil)
			return nil, false
		case mt != "application/yaml" && mt != "application/x-yaml" && mt != "text/yaml":
			writeError(w, http.StatusBadRequest, codeBadRequest, "unsupported Content-Type",
				map[string]any{"contentType": mt, "supported": []string{"application/yaml"}})
			return nil, false
		}
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxApplyBytes))
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			writeError(w, http.StatusRequestEntityTooLarge, codeBadRequest, "request body too large",
				map[string]any{"limitBytes": maxApplyBytes})
			return nil, false
		}
		writeError(w, http.StatusBadRequest, codeBadRequest, "cannot read request body", nil)
		return nil, false
	}
	if len(bytes.TrimSpace(body)) == 0 {
		writeError(w, http.StatusBadRequest, codeBadRequest, "request body is empty", nil)
		return nil, false
	}
	return body, true
}

// handleApply applies a multi-document YAML body. Problems in single
// documents are results, not errors; only a body without any usable
// document is a 422.
func (s *Server) handleApply(w http.ResponseWriter, r *http.Request) {
	if !s.requireSync(w) {
		return
	}
	dryRun, ok := boolParam(w, r, "dryRun")
	if !ok {
		return
	}
	body, ok := readStream(w, r)
	if !ok {
		return
	}
	docs := docapply.SplitDocuments("-", body)
	if err := docapply.StreamError(docs); err != nil {
		s.fail(w, r, err, nil)
		return
	}
	results, err := s.applier.Apply(r.Context(), docs, docapply.Options{DryRun: dryRun})
	if err != nil {
		s.fail(w, r, err, nil)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"dryRun": dryRun, "items": toResultDTOs(results)})
}

func (s *Server) handleExport(w http.ResponseWriter, r *http.Request) {
	if !s.requireSync(w) {
		return
	}
	q := r.URL.Query()
	sel := docapply.Selector{Name: q.Get("name")}
	if raw := q.Get("kind"); raw != "" {
		kind, err := docapply.ParseKind(raw)
		if err != nil {
			writeError(w, http.StatusBadRequest, codeBadRequest, err.Error(), map[string]any{"param": "kind"})
			return
		}
		sel.Kind = kind
	}
	if sel.Name != "" && sel.Kind == "" {
		writeError(w, http.StatusBadRequest, codeBadRequest, "name needs kind", map[string]any{"param": "name"})
		return
	}
	out, err := s.applier.Export(r.Context(), sel)
	if err != nil {
		s.fail(w, r, err, nil)
		return
	}
	w.Header().Set("Content-Type", "application/yaml")
	_, _ = w.Write(out)
}
