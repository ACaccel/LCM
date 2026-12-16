// Package notify provides the notify node: messages to a generic webhook,
// a Discord webhook, ntfy or a BotFleet konata notification relay,
// optionally editing an earlier message in place, or to LCM's own system
// notification channels (target system).
package notify

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/ACaccel/lcm/internal/clock"
	"github.com/ACaccel/lcm/internal/node"
	"github.com/ACaccel/lcm/internal/nodes/internal/httpcall"
	"github.com/ACaccel/lcm/internal/secret"
	"github.com/ACaccel/lcm/internal/state"
)

// Targets.
const (
	TargetWebhook = "webhook"
	TargetDiscord = "discord"
	TargetNtfy    = "ntfy"
	TargetKonata  = "konata"
	// TargetSystem sends through the notification channels of the LCM
	// server configuration. A policy chooses it explicitly; a step with no
	// destination never falls back to it.
	TargetSystem = "system"
)

// Konata body limits, from the relay's API.
const (
	konataTitleLimit       = 256
	konataDescriptionLimit = 3000
	konataURLLimit         = 500
	konataKeyLimit         = 100
	konataSourceLimit      = 64
	konataFieldsLimit      = 8
	konataLabelLimit       = 64
	konataValueLimit       = 500
	maxStages              = 10
	stageLabelLimit        = 100
)

var (
	statuses    = []string{"running", "succeeded", "failed", "cancelled"}
	stageStates = []string{"pending", "running", "done", "failed", "skipped"}
)

// Message limits. Discord rejects more than 2000 characters of content.
const (
	discordLimit = 2000
	genericLimit = 8000
)

// Deps are the collaborators of notify.
type Deps struct {
	// Client defaults to a client that follows redirects only within one host.
	Client *http.Client
	// Secrets resolves urlSecret and tokenSecret.
	Secrets secret.Source
	// State holds the message ids behind stateKey; without it stateKey is
	// rejected at run time.
	State *state.Store
	// System delivers target system; without it that target sends nothing.
	System SystemSender
}

// SystemNotice is one message for the system notification channels.
type SystemNotice struct {
	// Key identifies the notice: the same key is never queued twice, so a
	// retried or recovered node does not send again.
	Key     string
	Policy  string
	RunID   string
	Title   string
	Message string
	// Status is the optional run state the message reports: running,
	// succeeded, failed or cancelled.
	Status string
}

// SystemSender queues messages for the system notification channels.
type SystemSender interface {
	// Configured reports whether at least one channel can receive a notice.
	Configured() bool
	// Notify queues the notice durably. Delivery, with retries, happens
	// afterwards and is not part of the node's outcome.
	Notify(ctx context.Context, n SystemNotice) error
}

// Props configures notify.
type Props struct {
	Target      string   `json:"target" lcm:"required" enum:"webhook,discord,ntfy,konata,system" desc:"where to send; system uses the notification channels of the LCM server configuration, so url, urlSecret and tokenSecret do not apply and only title, message and status are used"`
	URL         string   `json:"url" desc:"destination URL (konata: the route, such as http://127.0.0.1:4100/notifications/deploys); Discord webhook URLs contain a token, so prefer urlSecret"`
	URLSecret   string   `json:"urlSecret" desc:"secret name holding the destination URL"`
	Message     string   `json:"message" lcm:"required" desc:"message text"`
	Title       string   `json:"title" desc:"short heading"`
	StateKey    string   `json:"stateKey" desc:"Discord: remember the message id under this policy state key and edit that message on later runs; konata: nodes of one run with the same key edit one message"`
	Payload     any      `json:"payload" desc:"webhook: JSON body to send instead of the default {title, message, policy, run}"`
	Priority    string   `json:"priority" enum:"min,low,default,high,urgent" desc:"ntfy priority"`
	Tags        []string `json:"tags" desc:"ntfy tags"`
	Username    string   `json:"username" desc:"Discord: name shown for the message"`
	TokenSecret string   `json:"tokenSecret" desc:"secret name sent as a bearer token (webhook, ntfy, and konata where it is required)"`
	Optional    bool     `json:"optional" desc:"send nothing, and succeed, when neither url nor urlSecret is set; for destinations that a template parameter may leave empty. Has no effect on target system, which always sends"`
	Status      string   `json:"status" enum:"running,succeeded,failed,cancelled" desc:"overall state; konata colours the message by it (default running), other targets add it to the text"`
	Stages      []Stage  `json:"stages" desc:"progress steps shown with the message, at most 10"`
	Link        string   `json:"link" desc:"http or https URL the notification refers to, such as a commit"`
}

// Stage is one progress step of a notification.
type Stage struct {
	Label string `json:"label" lcm:"required" desc:"step name, at most 100 characters"`
	State string `json:"state" lcm:"required" enum:"pending,running,done,failed,skipped" desc:"step state"`
}

func validate(p Props) error {
	if p.Target == TargetSystem {
		return validateSystem(p)
	}
	switch {
	case p.URL != "" && p.URLSecret != "":
		return errors.New("set exactly one of url and urlSecret, not both")
	case p.URL == "" && p.URLSecret == "" && !p.Optional:
		return errors.New("set exactly one of url and urlSecret")
	case p.URLSecret != "" && !secret.ValidName(p.URLSecret):
		return errors.New("urlSecret: invalid secret name")
	case p.TokenSecret != "" && !secret.ValidName(p.TokenSecret):
		return errors.New("tokenSecret: invalid secret name")
	case p.StateKey != "" && !state.ValidKey(p.StateKey):
		return fmt.Errorf("stateKey: invalid key %q", p.StateKey)
	case p.StateKey != "" && p.Target != TargetDiscord && p.Target != TargetKonata:
		return fmt.Errorf("stateKey: editing is only supported for discord and konata; %s always sends a new message", p.Target)
	case p.Target == TargetKonata && p.TokenSecret == "" && (!p.Optional || p.URL != "" || p.URLSecret != ""):
		return errors.New("tokenSecret: konata needs the relay's bearer key")
	case p.Status != "" && !slices.Contains(statuses, p.Status):
		return fmt.Errorf("status: must be one of %s", strings.Join(statuses, ", "))
	case len(p.Stages) > maxStages:
		return fmt.Errorf("stages: at most %d", maxStages)
	case p.Payload != nil && p.Target != TargetWebhook:
		return errors.New("payload: only used by the webhook target")
	case strings.TrimSpace(p.Message) == "":
		return errors.New("message: must not be empty")
	}
	for i, st := range p.Stages {
		if strings.TrimSpace(st.Label) == "" || utf8.RuneCountInString(st.Label) > stageLabelLimit {
			return fmt.Errorf("stages[%d].label: 1 to %d characters", i, stageLabelLimit)
		}
		if !slices.Contains(stageStates, st.State) {
			return fmt.Errorf("stages[%d].state: must be one of %s", i, strings.Join(stageStates, ", "))
		}
	}
	if p.URL != "" {
		if err := (httpcall.Spec{URL: p.URL}).Validate(); err != nil {
			return errors.New("url: want an absolute http or https URL")
		}
	}
	if p.Link != "" {
		if err := (httpcall.Spec{URL: p.Link}).Validate(); err != nil || len(p.Link) > konataURLLimit {
			return fmt.Errorf("link: want an absolute http or https URL of at most %d characters", konataURLLimit)
		}
	}
	return nil
}

// validateSystem checks the props of target system. The channels belong to
// the server configuration, so an address given here is a mistake, not an
// override.
func validateSystem(p Props) error {
	switch {
	case p.URL != "" || p.URLSecret != "":
		return errors.New("target system uses the notification channels of the LCM server configuration; url and urlSecret do not apply")
	case p.Payload != nil:
		return errors.New("payload: only used by the webhook target")
	case p.Status != "" && !slices.Contains(statuses, p.Status):
		return fmt.Errorf("status: must be one of %s", strings.Join(statuses, ", "))
	case strings.TrimSpace(p.Message) == "":
		return errors.New("message: must not be empty")
	}
	return nil
}

// Register adds the notify node type to r.
func Register(r *node.Registry, d Deps) {
	node.Register(r, node.Spec[Props]{
		Type: "notify", Category: "notify", Effect: node.EffectWrite,
		Description: "Sends a notification to a webhook, Discord, ntfy or a konata relay, or with target system to the notification channels of the LCM server configuration. With stateKey, Discord messages are edited in place on later runs and konata messages within a run. Output: sent, target, messageId, edited.",
		Validate:    validate,
		Run: func(ctx context.Context, rc *node.RunContext, p Props) (node.Result, error) {
			return send(ctx, rc, d, p)
		},
	})
}

func send(ctx context.Context, rc *node.RunContext, d Deps, p Props) (node.Result, error) {
	if p.Target == TargetSystem {
		return sendSystem(ctx, rc, d, p)
	}
	if p.Optional && p.URL == "" && p.URLSecret == "" {
		return node.Result{Output: map[string]any{"sent": false, "target": p.Target, "skipped": "no destination configured"}}, nil
	}
	target, err := resolveURL(d, p)
	if err != nil {
		return node.Result{}, node.Permanent(err)
	}
	var out map[string]any
	switch p.Target {
	case TargetDiscord:
		out, err = sendDiscord(ctx, rc, d, p, target)
	case TargetNtfy:
		out, err = sendNtfy(ctx, rc, d, p, target)
	case TargetKonata:
		out, err = sendKonata(ctx, rc, d, p, target)
	default:
		out, err = sendWebhook(ctx, rc, d, p, target)
	}
	if err != nil {
		return node.Result{}, classify(err)
	}
	out["sent"], out["target"] = true, p.Target
	return node.Result{Output: out}, nil
}

// sendSystem queues the message for the system channels. Without a channel
// nothing can be sent, and the output says so: sent is false.
func sendSystem(ctx context.Context, rc *node.RunContext, d Deps, p Props) (node.Result, error) {
	if d.System == nil || !d.System.Configured() {
		return node.Result{Output: map[string]any{"sent": false, "target": p.Target, "skipped": "no system notification channel configured"}}, nil
	}
	err := d.System.Notify(ctx, SystemNotice{
		Key: rc.IdempotencyKey, Policy: rc.Policy, RunID: rc.RunID, Title: p.Title, Message: p.Message, Status: p.Status,
	})
	if err != nil {
		return node.Result{}, err
	}
	return node.Result{Output: map[string]any{"sent": true, "target": p.Target, "edited": false}}, nil
}

func resolveURL(d Deps, p Props) (string, error) {
	if p.URL != "" {
		return p.URL, nil
	}
	if d.Secrets == nil {
		return "", errors.New("secrets are not configured")
	}
	v, err := d.Secrets.Get(p.URLSecret)
	if err != nil {
		return "", err
	}
	u := strings.TrimSpace(v.Reveal())
	if err := (httpcall.Spec{URL: u}).Validate(); err != nil {
		// The error would not contain the value, but say nothing about it.
		return "", fmt.Errorf("secret %q is not an absolute http or https URL", p.URLSecret)
	}
	return u, nil
}

// classify retries server errors and transport failures, not client errors
// or missing secrets.
func classify(err error) error {
	var se *httpcall.StatusError
	switch {
	case errors.As(err, &se) && !se.Retryable():
		return node.Permanent(err)
	case errors.Is(err, secret.ErrNotFound), errors.Is(err, secret.ErrInvalidName), errors.Is(err, errNoState):
		return node.Permanent(err)
	}
	return err
}

var errNoState = errors.New("stateKey needs the policy state store, which is not configured")

func (d Deps) do(ctx context.Context, rc *node.RunContext, s httpcall.Spec) (httpcall.Response, error) {
	c := d.Client
	if c == nil {
		c = httpcall.NewClient()
	}
	s.SecretURL = true
	return httpcall.Do(ctx, rc.Clock, c, d.Secrets, s)
}

func truncate(s string, limit int) string {
	if utf8.RuneCountInString(s) <= limit {
		return s
	}
	r := []rune(s)
	return string(r[:limit-1]) + "…"
}

// body is the message followed by the status, the stages and the link, for
// targets that only take text.
func body(p Props) string {
	var b strings.Builder
	b.WriteString(p.Message)
	if p.Status != "" {
		b.WriteString("\nStatus: " + p.Status)
	}
	for _, st := range p.Stages {
		b.WriteString("\n" + stageMarks[st.State] + " " + st.Label)
	}
	if p.Link != "" {
		b.WriteString("\n" + p.Link)
	}
	return b.String()
}

// stageMarks match the ones konata draws.
var stageMarks = map[string]string{"pending": "○", "running": "●", "done": "✓", "failed": "✗", "skipped": "–"}

func text(p Props, limit int) string {
	if p.Title == "" {
		return truncate(body(p), limit)
	}
	return truncate("**"+p.Title+"**\n"+body(p), limit)
}

func sendWebhook(ctx context.Context, rc *node.RunContext, d Deps, p Props, target string) (map[string]any, error) {
	body := p.Payload
	if body == nil {
		m := map[string]any{
			"title": p.Title, "message": truncate(p.Message, genericLimit), "policy": rc.Policy, "run": rc.RunID,
		}
		if p.Status != "" {
			m["status"] = p.Status
		}
		if len(p.Stages) > 0 {
			m["stages"] = p.Stages
		}
		if p.Link != "" {
			m["link"] = p.Link
		}
		body = m
	}
	resp, err := d.do(ctx, rc, httpcall.Spec{
		Method: http.MethodPost, URL: target, Body: body, BearerSecret: p.TokenSecret,
		Headers: map[string]string{"Idempotency-Key": rc.IdempotencyKey},
	})
	if err != nil {
		return nil, err
	}
	return map[string]any{"status": int64(resp.Status), "edited": false}, nil
}

func sendNtfy(ctx context.Context, rc *node.RunContext, d Deps, p Props, target string) (map[string]any, error) {
	h := map[string]string{}
	if p.Title != "" {
		h["Title"] = headerSafe(p.Title)
	}
	if p.Priority != "" {
		h["Priority"] = p.Priority
	}
	if len(p.Tags) > 0 {
		h["Tags"] = headerSafe(strings.Join(p.Tags, ","))
	}
	resp, err := d.do(ctx, rc, httpcall.Spec{
		Method: http.MethodPost, URL: target, Body: truncate(body(p), genericLimit), Headers: h, BearerSecret: p.TokenSecret,
	})
	if err != nil {
		return nil, err
	}
	out := map[string]any{"status": int64(resp.Status), "edited": false}
	if id := jsonString(resp.Body, "id"); id != "" {
		out["messageId"] = id
	}
	return out, nil
}

// sendKonata PUTs the structured message to a konata notification route.
// The thread key names the message: konata posts it on the first PUT and
// edits it on later ones, so nodes of one run that share a stateKey update
// one message, and every run starts a new one.
func sendKonata(ctx context.Context, rc *node.RunContext, d Deps, p Props, target string) (map[string]any, error) {
	thread := p.StateKey
	if thread == "" {
		thread = rc.NodeID
	}
	title := p.Title
	if strings.TrimSpace(title) == "" {
		title = rc.Policy
	}
	status := p.Status
	if status == "" {
		status = "running"
	}
	// The relay shows the caller's words: the message is the text of the
	// card, and the status becomes a labelled line and the card's tone.
	resp, err := SendKonata(ctx, d, rc.Clock, target, p.TokenSecret, konataKey(rc.RunID+"."+thread), KonataMessage{
		Source: konataSource, Title: title, Description: p.Message, Tone: statusTones[status],
		Fields: []KonataField{{Label: "Status", Value: statusLabels[status]}},
		Stages: p.Stages, URL: p.Link, OccurredAt: rc.Now(),
	})
	if err != nil {
		return nil, err
	}
	out := map[string]any{"status": int64(resp.Status), "edited": true}
	if m, ok := resp.Body.(map[string]any); ok {
		if created, ok := m["created"].(bool); ok {
			out["edited"] = !created
		}
	}
	if id := jsonString(resp.Body, "messageId"); id != "" {
		out["messageId"] = id
	}
	return out, nil
}

// konataSource names LCM on a relay card, whose route other services may
// share.
const konataSource = "LCM"

// Relay tones, the accent colour of a card.
const (
	ToneNeutral = "neutral"
	ToneInfo    = "info"
	ToneSuccess = "success"
	ToneWarning = "warning"
	ToneDanger  = "danger"
)

var (
	statusTones  = map[string]string{"running": ToneInfo, "succeeded": ToneSuccess, "failed": ToneDanger, "cancelled": ToneNeutral}
	statusLabels = map[string]string{"running": "Running", "succeeded": "Succeeded", "failed": "Failed", "cancelled": "Cancelled"}
)

// KonataField is one labelled line of a relay card.
type KonataField struct {
	Label string
	Value string
}

// KonataMessage is the relay's bounded notification envelope. The relay
// knows nothing about its callers, so every word of the card is given here.
type KonataMessage struct {
	// Source names the sender beside the card's time; empty means LCM.
	Source string
	Title  string
	// Description is the text under the title; empty sends none.
	Description string
	// Tone is the accent colour, one of the Tone constants; empty sends
	// none and the relay draws a neutral card.
	Tone string
	// Fields are the labelled lines under the text, at most 8; a field
	// without a value is left out.
	Fields []KonataField
	Stages []Stage
	URL    string
	// ReplyTo is the key of an earlier message on the route that this one
	// follows; the relay posts a new message as a reply to it.
	ReplyTo    string
	OccurredAt time.Time
}

// SendKonata reuses the notify adapter with an explicit durable message key.
// Callers outside policy runs must persist this key before the first attempt.
// Credentials are resolved by name; HTTP errors redact the destination URL.
func SendKonata(ctx context.Context, d Deps, clk clock.Clock, target, tokenSecret, key string, message KonataMessage) (httpcall.Response, error) {
	if key == "" || konataKey(key) != key {
		return httpcall.Response{}, errors.New("invalid Konata message key")
	}
	// The title is the one text the relay requires.
	p := Props{Target: TargetKonata, URL: target, TokenSecret: tokenSecret, Message: message.Title, Title: message.Title, Stages: message.Stages, Link: message.URL}
	if err := validate(p); err != nil {
		return httpcall.Response{}, err
	}
	if clk == nil {
		clk = clock.Real()
	}
	source := message.Source
	if source == "" {
		source = konataSource
	}
	b := map[string]any{"source": truncate(source, konataSourceLimit), "title": truncate(message.Title, konataTitleLimit), "occurredAt": message.OccurredAt.UTC().Format(time.RFC3339)}
	if message.Description != "" {
		b["description"] = truncate(message.Description, konataDescriptionLimit)
	}
	if message.Tone != "" {
		b["tone"] = message.Tone
	}
	fields := []map[string]string{}
	for _, f := range message.Fields {
		if f.Label == "" || f.Value == "" || len(fields) == konataFieldsLimit {
			continue
		}
		fields = append(fields, map[string]string{"label": truncate(f.Label, konataLabelLimit), "value": truncate(f.Value, konataValueLimit)})
	}
	if len(fields) > 0 {
		b["fields"] = fields
	}
	if len(message.Stages) > 0 {
		b["stages"] = message.Stages
	}
	if message.URL != "" {
		b["url"] = message.URL
	}
	if message.ReplyTo != "" {
		b["replyTo"] = message.ReplyTo
	}
	// A relay must not redirect a privileged shared bearer key, even to a
	// different loopback listener on the same machine.
	client := d.Client
	if client == nil {
		client = httpcall.NewClient()
	}
	copyClient := *client
	copyClient.CheckRedirect = func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }
	return httpcall.Do(ctx, clk, &copyClient, d.Secrets, httpcall.Spec{Method: http.MethodPut, URL: strings.TrimRight(target, "/") + "/" + key, Body: b, BearerSecret: tokenSecret, SecretURL: true, Timeout: 10 * time.Second})
}

// SendWebhook POSTs body as JSON to target for callers outside policy runs
// (the security channels). idempotencyKey is sent as the Idempotency-Key
// header so a receiver can drop repeats; tokenSecret, when set, names the
// secret sent as a bearer token. Redirects are never followed, because the
// request carries a credential, and errors name only the destination host.
func SendWebhook(ctx context.Context, d Deps, clk clock.Clock, target, tokenSecret, idempotencyKey string, body any) (httpcall.Response, error) {
	if idempotencyKey == "" || headerSafe(idempotencyKey) != idempotencyKey {
		return httpcall.Response{}, errors.New("invalid idempotency key")
	}
	if clk == nil {
		clk = clock.Real()
	}
	client := d.Client
	if client == nil {
		client = httpcall.NewClient()
	}
	copyClient := *client
	copyClient.CheckRedirect = func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }
	return httpcall.Do(ctx, clk, &copyClient, d.Secrets, httpcall.Spec{
		Method: http.MethodPost, URL: target, Body: body, BearerSecret: tokenSecret, SecretURL: true,
		Headers: map[string]string{"Idempotency-Key": idempotencyKey}, Timeout: 10 * time.Second, MaxBytes: 4 << 10,
	})
}

// konataKey maps s to the relay's key alphabet [A-Za-z0-9._-], at most 100
// characters; run ids come first, so distinct runs never share a key.
func konataKey(s string) string {
	k := strings.Map(func(r rune) rune {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9', r == '.', r == '_', r == '-':
			return r
		}
		return '-'
	}, s)
	if len(k) > konataKeyLimit {
		k = k[:konataKeyLimit]
	}
	return k
}

// headerSafe removes characters that cannot appear in an HTTP header value.
func headerSafe(s string) string {
	return strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f {
			return ' '
		}
		return r
	}, s)
}

func sendDiscord(ctx context.Context, rc *node.RunContext, d Deps, p Props, target string) (map[string]any, error) {
	base, err := url.Parse(target)
	if err != nil {
		return nil, node.Permanent(errors.New("destination is not a valid URL"))
	}
	body := map[string]any{"content": text(p, discordLimit)}
	if p.Username != "" {
		body["username"] = truncate(p.Username, 80)
	}

	if p.StateKey != "" {
		if d.State == nil {
			return nil, errNoState
		}
		prev, err := d.State.Get(ctx, rc.Policy, p.StateKey)
		if err != nil {
			return nil, err
		}
		if id := messageID(prev.Value); id != "" {
			edit := *base
			edit.Path = strings.TrimRight(edit.Path, "/") + "/messages/" + url.PathEscape(id)
			resp, err := d.do(ctx, rc, httpcall.Spec{Method: http.MethodPatch, URL: edit.String(), Body: map[string]any{"content": body["content"]}})
			if err == nil {
				return map[string]any{"status": int64(resp.Status), "messageId": id, "edited": true}, nil
			}
			var se *httpcall.StatusError
			// The message was deleted by hand: post a fresh one instead.
			if !errors.As(err, &se) || se.Status != http.StatusNotFound {
				return nil, err
			}
		}
	}

	post := *base
	if p.StateKey != "" {
		// wait=true makes Discord return the created message, whose id we keep.
		q := post.Query()
		q.Set("wait", "true")
		post.RawQuery = q.Encode()
	}
	resp, err := d.do(ctx, rc, httpcall.Spec{Method: http.MethodPost, URL: post.String(), Body: body})
	if err != nil {
		return nil, err
	}
	out := map[string]any{"status": int64(resp.Status), "edited": false}
	if p.StateKey != "" {
		id := jsonString(resp.Body, "id")
		if id == "" {
			return nil, node.Permanent(errors.New("discord did not return a message id; cannot remember the message"))
		}
		if _, err := d.State.Set(ctx, rc.Policy, p.StateKey, map[string]any{"messageId": id}); err != nil {
			return nil, err
		}
		out["messageId"] = id
	}
	return out, nil
}

func messageID(v any) string {
	if m, ok := v.(map[string]any); ok {
		if s, ok := m["messageId"].(string); ok {
			return s
		}
	}
	return ""
}

func jsonString(body any, key string) string {
	if m, ok := body.(map[string]any); ok {
		if s, ok := m[key].(string); ok {
			return s
		}
	}
	return ""
}

// ValidDestinationURL accepts https, or http to loopback so a local forwarder
// needs no certificate. The security channels and the heartbeat use it for
// destinations that carry a credential in the address.
func ValidDestinationURL(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" || u.Hostname() == "" || u.Fragment != "" {
		return false
	}
	switch u.Scheme {
	case "https":
		return true
	case "http":
		host := u.Hostname()
		if host == "localhost" {
			return true
		}
		ip := net.ParseIP(host)
		return ip != nil && ip.IsLoopback()
	}
	return false
}
