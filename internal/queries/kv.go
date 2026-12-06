package queries

import (
	"context"
	"database/sql"
	"fmt"
	"strings"
)

// kvRowPrefix is the `config` key prefix bd gives each `bd kv set` pair.
const kvRowPrefix = "kv."

var likeEscaper = strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)

// KVList reads bd's key/value pairs whose key starts with prefix from the
// project's `config` table, keyed as `bd kv list` keys them. It is the read a
// caller makes while it holds the project database, where a `bd kv list`
// would wait for the same store lock.
func KVList(ctx context.Context, db queryer, prefix string) (map[string]string, error) {
	rows, err := db.QueryContext(ctx,
		"SELECT `key`, `value` FROM config WHERE `key` LIKE ?",
		likeEscaper.Replace(kvRowPrefix+prefix)+"%")
	if err != nil {
		return nil, fmt.Errorf("kv list: %w", err)
	}
	defer rows.Close()

	values := map[string]string{}
	for rows.Next() {
		var key string
		var value sql.NullString
		if err := rows.Scan(&key, &value); err != nil {
			return nil, fmt.Errorf("kv list: scan config row: %w", err)
		}
		values[strings.TrimPrefix(key, kvRowPrefix)] = value.String
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("kv list: %w", err)
	}
	return values, nil
}
