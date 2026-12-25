package migrations

import "embed"

// FS embeds all PostgreSQL 16 SQL migration files in server/migrations/.
//
//go:embed *.sql
var FS embed.FS
