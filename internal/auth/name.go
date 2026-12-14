package auth

import (
	"context"
	"database/sql"
	"strings"
)

// ActorName shows who an operator was by name: a stored "user:1" becomes the
// username and "token:3" the token's name. Anything it cannot resolve (a
// deleted account, another kind, a malformed value) is returned unchanged so
// the record still says something.
func ActorName(ctx context.Context, db *sql.DB, actor string) string {
	kind, id, ok := strings.Cut(actor, ":")
	if !ok {
		return actor
	}
	var query string
	switch Kind(kind) {
	case KindUser:
		query = `SELECT username FROM users WHERE id = ?`
	case KindToken:
		query = `SELECT name FROM api_tokens WHERE id = ?`
	default:
		return actor
	}
	var name string
	if err := db.QueryRowContext(ctx, query, id).Scan(&name); err != nil {
		return actor
	}
	return name
}
