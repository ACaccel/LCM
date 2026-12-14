package flow

import (
	"context"
	"errors"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/ACaccel/lcm/internal/node"
)

// maxFailMessage bounds the run error a flow.fail node records, so a message
// built from a node output cannot flood the run list and Home.
const maxFailMessage = 500

// FailProps configures flow.fail.
type FailProps struct {
	Message string `json:"message" lcm:"required" desc:"why the run failed, one line; recorded as the run error and shown on Home"`
}

func registerFail(r *node.Registry) {
	node.Register(r, node.Spec[FailProps]{
		Type: "flow.fail", Category: CategoryFlow, Ports: []string{},
		Description: "Ends the run as failed with the message as the run error; nodes still in flight are cancelled. Use it after the step that handles a failure (usually a notification) so that Home lists the policy. It has no output ports and is never retried.",
		Validate: func(p FailProps) error {
			if strings.TrimSpace(p.Message) == "" {
				return errors.New("message: must not be empty")
			}
			return nil
		},
		Run: func(_ context.Context, _ *node.RunContext, p FailProps) (node.Result, error) {
			msg := failMessage(p.Message)
			if msg == "" {
				msg = "the policy ended with flow.fail"
			}
			return node.Result{}, node.Permanent(errors.New(msg))
		},
	})
}

// failMessage reduces s to one line of printable text of at most
// maxFailMessage characters.
func failMessage(s string) string {
	s = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || unicode.IsSpace(r) {
			return ' '
		}
		return r
	}, s)
	s = strings.Join(strings.Fields(s), " ")
	if utf8.RuneCountInString(s) <= maxFailMessage {
		return s
	}
	rs := []rune(s)
	return string(rs[:maxFailMessage-3]) + "..."
}
