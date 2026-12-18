# Running and maintenance

## How it's deployed

With Docker Compose (`docker-compose.yml`), four containers run:

| Container | What it does |
|---|---|
| `app` | The web app, its API and the background worker, on http://localhost:3880 |
| `db` | Postgres 16 with pgvector: documents, passages, chats, jobs, settings. Also reachable from this computer at `127.0.0.1:5433` |
| `backup` | A daily dump of the database into `backups/` |
| `sandbox` | Runs the agent's Python code (`run_python`). It sits on an internal network that only the app can reach and that has no way out to the internet, with a read-only file system, no privileges, and limits of 2 CPUs, 2 GB of memory and 128 processes |

Both ports are bound to `127.0.0.1`, so only this computer can reach them.
Data lives in Docker volumes: `pgdata` for the database, `models` for the
downloaded embedding model.

Settings and keys come from `.env.local`. On every start, the app runs
`npm run db:setup` before serving. It applies the domain SQL files in
`db/schema/` and reconciles older databases in one transaction. Existing
documents, chats and settings are retained. See [database setup](../../db/README.md).

## Everyday commands

Run them in the project folder.

| Task | Command |
|---|---|
| Start, or update after changing the code or `git pull` | `docker compose up -d --build` |
| Follow the logs | `docker compose logs -f app` |
| Stop (data is kept) | `docker compose down` |
| Stop and **delete all data** | `docker compose down -v` |
| Container status | `docker compose ps` |

A rebuild takes a few minutes. The running app keeps serving until the new
one is ready. Docker never updates the app on its own: changes to the code
only arrive with `up -d --build`.

`docker system df` shows space used by images, volumes and build cache. To
remove unreferenced dangling images older than a day, run
`docker image prune --filter until=24h`. The database and model files are
in volumes. Stopped containers can still have tagged images or volumes
that you need for the next start.

GitHub Actions uses PostgreSQL 16 with pgvector and installs the font used
by the OCR test fixtures. It sets up the schema, checks types, runs tests,
and builds the app. A successful CI run verifies the build on GitHub.
Local Docker deployment is a separate command.

## Backups

The `backup` container dumps the whole database once a day into the
`backups/` folder next to `docker-compose.yml`, and keeps the newest 7.

- It checks every hour; if the newest dump is about a day old, or there is
  none, it makes one. So a computer that's off at night still gets a backup
  soon after it's turned on.
- Dumps are written under a temporary name first, so a dump cut off
  halfway never counts as a backup.
- File names are in UTC, like `rag-2026-12-11_0315.dump`.
- The folder is outside Docker, so backups survive `docker compose down
  -v`. It isn't committed to git.

**Restoring** one replaces the current data:

```bash
docker compose exec -T db pg_restore -U rag -d rag --clean --if-exists < backups/rag-<date>.dump
```

**Method → Data → Export** is the other way to save everything, as one JSON
file you can import into another installation.

## Background work

The worker inside the app processes a job queue stored in the database:

| Job | When |
|---|---|
| Ingest | After an upload or "Add to shelf": OCR, splitting, embedding |
| Summarize | After indexing: summary and topics |
| Re-embed | When the embedding model changes |
| Re-split | When the passage size or text cleanup changes |
| Contextualize | When `PASSAGE_CONTEXT` changes |

A failed job is retried up to 3 times. A job left half-done by a restart is
picked up again after 15 minutes. Work that needs the language model waits
while the model is unavailable. Today's extract is prepared separately, from
06:00 in your time zone.

The top bar shows what's running; click it for details.

While a large batch is re-embedded, the app can use all CPU cores, and
pages respond more slowly until it finishes.

## Tracing with Langfuse

Langfuse shows every agent turn as a trace: each model round with its
prompt, reply, tokens and time, and each tool call with its input and
result. Use it to see why an answer went wrong, or where the context
filled up. It runs in its own Docker Compose project, separate from the
app, and only this computer can reach it.

**First time:**

```bash
npm run langfuse:setup   # passwords in langfuse/.env, the app's keys in .env.local
npm run langfuse:up      # starts Langfuse (downloads about 1 GB the first time)
docker compose up -d --build app
```

Then open <http://localhost:3100> and sign in as `admin@example.com`, with
the password stored as `LANGFUSE_INIT_USER_PASSWORD` in `langfuse/.env`.
Traces are in the **Reading Room** project.

**What's traced:** Agent mode, through the AI SDK (`lib/tracing.ts`): one
trace per turn, linked from the answer (**Trace**, next to its time), named "agent", "agent: deep thinking" or "agent: deep
research", grouped by chat (the trace's session is the chat's id) and
tagged with the model. The translation and the Deep thinking review are
steps inside it. RAG answers, summaries and follow-up questions use a
different client and aren't traced.

**Privacy:** a trace holds the full prompt, so passages from your
documents and the conversation are stored in Langfuse's own database, on
this computer. Langfuse's usage statistics are turned off. To stop
tracing, remove `LANGFUSE_PUBLIC_KEY` from `.env.local` and rebuild the
app; to remove Langfuse and its data:
`docker compose -f langfuse/docker-compose.yml down -v`.

**Resources:** Langfuse is six containers (web, worker, PostgreSQL,
ClickHouse, Redis, MinIO). Each has a memory cap in
`langfuse/docker-compose.yml`, about 3.6 GB in all and usually 1.5 to 2 GB
in use, so it can't push the local model or the app's database out of
Docker's memory. On a Docker VM with 10 GB or less, run it only while you
read traces: `docker compose -f langfuse/docker-compose.yml stop`. The app
keeps working while it's stopped; traces are dropped.

Links on answers point to `http://localhost:3100`; set `LANGFUSE_PUBLIC_URL`
in `.env.local` if you open Langfuse at another address.

## Using it from a phone

The app has a phone layout and can be installed on the home screen. To
reach it away from home without exposing it to the internet, use
[Tailscale](https://tailscale.com), a private network between your own
devices:

1. Install Tailscale on the computer and on the phone, signed in to the
   same account.
2. On the computer: `tailscale serve --bg 3880`. The first time, Tailscale
   asks you to enable Serve and HTTPS certificates for your network, with a
   link.
3. Open the HTTPS address it prints (`https://<computer>.<tailnet>.ts.net`)
   on the phone, sign in, and choose **Install app** or **Add to Home
   screen**.

Only devices on your Tailscale account can open that address, and the
app's sign-in still applies. The setting survives restarts; `tailscale
serve --https=443 off` turns it off. The computer, Docker (and the local
model, if you use one) must be running.

To have it working right after the computer starts, run `tailscale set
--unattended=true` once, so Tailscale connects before anyone signs in to
Windows. Docker Desktop itself starts when you sign in, so the address
answers from then on.

### Sharing to the app

With the app installed on an Android phone, **Reading Room** appears in
the share menu of other apps:

- **A file** (PDF, Word, text, Markdown, CSV, or a photo or screenshot) is
  added to the Shelf like an upload.
- **A link** (from the browser, a news app, a message) is added like
  **Add to shelf** on a web source: the page's article text, or the PDF if
  the link is one.

The Shelf then opens and shows the new document being indexed, or why it
couldn't be added.

If **Reading Room** isn't in the share menu, the app on the phone was
installed before sharing existed, or as a plain shortcut. Chrome refreshes
an installed app's settings only now and then, so reinstall it: remove it
from the home screen, open the address in Chrome, and choose **Install
app**. It's installed properly when it's listed under **Settings → Apps**.
Shared items may be in the full list of apps, below the suggestions.

### Notifications

Under **Method → General → Notifications**, **Turn on for this device**
lets the app notify the phone even when it's closed:

- **A document you added is ready** (or couldn't be added), for example
  after sharing it from the phone. Tapping opens it in the reader.
- **Today's extract and the review cards due**, once a day from the hour
  you choose (08:00 by default), if the extract is ready and you haven't
  dismissed it.

Turn them on from each device that should get them; **Send a test**
checks. They need the app opened over HTTPS, as with the Tailscale
address. The messages go through Google's push service, encrypted so that
only your phone can read them. The app's own guides never trigger one.

## Security checklist

- Set `APP_PASSWORD` whenever anyone but you can reach the app. Sessions
  last 12 hours, or 30 days with "Keep me signed in". Five wrong passwords
  from one address lock it out for 15 minutes.
- Keep the ports bound to `127.0.0.1` unless you mean to open them to your
  network.
- Serve over HTTPS anywhere but localhost (Tailscale Serve does this).

## Troubleshooting

**"Start the language model first" or answers fail with a local model.**
The model server isn't running or isn't reachable. Start the model (or let
Local AI Lab start it on request), and check the base URL in **Method →
General** with **Test connection**. From Docker, the address must use
`host.docker.internal`, not `localhost`.

**"Request exceeds the available context size" or "Context size has been exceeded".**
The local model's window is smaller than the request. The app normally
prevents this; if it happens, send again and the chat is compacted to fit.
For a lasting fix, start the model with a larger context (12K or more).
The app sends one request at a time and retries this error once. If it
still appears, another program may be using the same model server at the
same time.

**"The local model server … didn't answer within 8 s".**
The server is running but stuck, often because Docker ran out of memory
and the model was pushed out (`docker stats` shows the model container
using far less memory than usual, at full CPU). Restart Local AI Lab. If
it keeps happening, stop Langfuse while you don't need it, or give Docker
more memory (Docker Desktop → Settings → Resources, or `memory=` in
`.wslconfig` on WSL 2). Running out of memory can also make PostgreSQL
restart its connections ("terminating connection because of crash of
another server process").

**Web search doesn't work, or the agent never searches the web.**
SearXNG isn't set or isn't running. Set its address under **Method →
Agent** and use the check there. It must have JSON output enabled. If it
runs in Docker, make sure its container is running (`docker ps`).

**SearXNG returns 403.**
JSON output is disabled on that instance; public instances usually disable
it. Self-host one and add `json` to `search.formats` in its
`settings.yml`.

**A document stays "queued" or "processing".**
Check the top bar's background work and `docker compose logs -f app`. Jobs
left by a restart resume after 15 minutes. A document that failed 3 times
shows **failed** with its reason and a Retry button.

**A document "failed" with no text.**
It has no text layer and OCR found nothing either, or the file type isn't
supported. Scanned PDFs need `OCR_LANGUAGES` to include their language.

**OpenRouter answers are slow or wait for a slot.**
Free models have rate limits; the app waits rather than fails. The Ledger
shows calls against the limits, which you can edit there.

**"Add to shelf" fails on a PDF.**
The link led to a login page or a viewer rather than the file. Open it in
the browser, download the PDF and upload it.

**The phone says the app can't be installed.**
The app's icons must be reachable. Reload the page; if it persists,
rebuild the app with `docker compose up -d --build`.

**Pages are slow for a while after an update.**
Documents are probably being re-processed in the background (the top bar
shows it). It uses the CPU heavily and ends on its own.
