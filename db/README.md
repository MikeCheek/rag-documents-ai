# PostgreSQL schema

Run `npm run db:setup` with `DATABASE_URL` pointing to PostgreSQL with
pgvector. Docker runs the same command before starting the app. Use a
database role that owns the application's tables. The setup runs in one
transaction and takes an advisory lock, so concurrent starts serialize and
an error leaves the previous schema intact.

| File in `schema/` | Responsibility |
|---|---|
| `extensions.sql` | Installs pgvector when it is absent |
| `documents.sql` | Shelf documents, passages, originals, extracted images and the app guide |
| `conversations.sql` | Chats, edited messages, citations, and saved route telemetry |
| `agent.sql` | Tools, external connections and memory |
| `operations.sql` | Settings, jobs, usage and timings, login limits |
| `daily.sql` | Daily extracts, reviews and notifications |
| `legacy-columns.sql` | Adds columns to existing installs and repairs the older generated search column |
| `indexes.sql` | Query indexes across the application |
| `security.sql` and `defaults.sql` | Row-level security and the initial settings row |

The numbered SQL files are superseded by these definitions. An existing
`schema_migrations` table remains in place and the app no longer uses it to
decide which SQL to execute. The only column rebuild in the compatibility
script is the English-only full-text vector, which PostgreSQL regenerates
from the preserved passage text. Large legacy libraries can take longer on
that first setup. Back up the database before upgrading an older install.

When changing a table, update its domain file and the matching Drizzle
mapping in `schema.ts`. Add the necessary compatibility SQL for databases
with the previous shape and test setup both from empty and with saved data.
Keep backfills and expensive data repair out of regular app startup.
`maintenance/backfill-centroids.sql` is an optional repair for ready
documents missing their centroid, run manually through `psql`.
