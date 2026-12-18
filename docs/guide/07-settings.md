# Settings reference

Settings live on the **Method** page, in seven tabs. Changes save right
away. A few things are set outside the app, in `.env.local` (listed at the
end).

## General

### Model

- **LLM provider**: **OpenRouter** (a hosted model; free models by default,
  `openrouter/free` picks one automatically) or **Local (OpenAI-compatible)**
  (a model running on your own computer).
- With OpenRouter, the **model picker** lists OpenRouter's models, marks
  which are free and which support tool calling (needed for Agent mode).
- With a local model: the **API base URL** (for example
  `http://host.docker.internal:3500/v1` when the app runs in Docker and the
  model on the same computer), the exact **model ID**, and **Test
  connection**, which checks the server can stream a reply. See
  [Local models](08-local-models.md).
- **Switching in the chat**: once a local model is set up, the model chip
  next to the send button changes between **OpenRouter** and **Local** in
  two clicks, and can pick another free OpenRouter model. It changes this same setting, for every
  answer, summary and agent step, and keeps the local model's address and
  ID while OpenRouter is in use.

### Query optimization

How the question is prepared before searching. Default **Local (NLP)**.

| Option | What it does | Cost |
|---|---|---|
| Off | Searches the question as typed | Free |
| Local (NLP) | Reduces the keyword search to lemmatized content words | Free, local |
| LLM | Rewrites the question into a standalone query, using the conversation | One model call per question |

### Reranking

How the 24 candidate passages are narrowed to the best 5. Default
**Cohere**, which falls back to BM25 when no Cohere key is set.

| Option | What it does | Cost |
|---|---|---|
| Cohere | Cohere's neural reranker, the most accurate | One Cohere call per question |
| Local model | A cross-encoder running in the app | Free, a few seconds on a CPU |
| Local (BM25) | Keyword-overlap scoring | Free, instant |
| Off | Keeps the search order | Free |

The details are in [How search works](05-how-search-works.md).

### Follow-up questions

**On** (default) or **Off**: three suggested next questions under the
latest answer, from one short extra model call per answer.

### Images

The OpenRouter model that describes images, for Shelf uploads and images
attached to a question (default `meta/muse-ember-1.1:free`). It's used even
when answers come from a local model, since local models here can't read
images. With a free model, the other free vision models are tried in turn
when it's busy. Needs `OPENROUTER_API_KEY`.

### Notifications

Turn on phone notifications for the current device, send a test, and
choose what to be notified about: documents you added being ready, and
Today's extract with the review cards due, from a chosen hour. See
[Using it from a phone](09-running-and-maintenance.md#notifications).

## Agent

- **Tool limit per message**: 1 to 20, default 6. Every tool round is a
  model call, so this bounds cost and time. Deep research always gets at
  least 16.
- **Web search**: the address of a SearXNG instance with JSON output
  enabled, and a check that it answers. Without it, `web_search` isn't
  offered to the agent.

## Integrations

API connections, OpenAPI import, custom tools, MCP servers, and automation
endpoints (bearer tokens for scripts, with a development-only full-access
option). See [Integrations](06-integrations.md).

## Memory

What the agent remembers across chats: each memory can be read, edited and
deleted here. The agent manages them with its `remember` and `forget`
tools.

## Voice

- **Whisper model** for dictation, running in your browser:

  | Model | Languages | Download |
  |---|---|---|
  | Tiny (default) | English only | about 40 MB |
  | Base | English only | about 75 MB |
  | Tiny | Multilingual | about 40 MB |
  | Base | Multilingual | about 75 MB |

  Base is more accurate, Tiny is faster. The model downloads once and is
  then cached by the browser.
- **Read-aloud voice**: one of the voices your browser and operating system
  provide. Nothing is sent to a server.

## Data

- **Export** saves everything you created as one JSON file: documents with
  their passages and embeddings (so a restore doesn't need to re-embed),
  optionally their original files, summaries and web links, chats with
  their messages, agent memory and custom tools. Settings are included for
  reference only.
- **Import** adds an export's contents as new data: every document and chat
  gets a new id, and nothing existing is overwritten or merged. Settings in
  the file are not applied. To replace everything, clear data in the Danger
  zone first.

For automatic daily backups of the whole database, see
[Running and maintenance](09-running-and-maintenance.md#backups).

## Danger zone

Each action asks you to type a confirmation:

- **Delete all chats.**
- **Delete all documents** (with their passages and files). The app's
  own guide stays.
- **Clear usage history** (the Ledger's counts and timings).
- **Reset limits** to their defaults.
- **Clear memory** (everything the agent remembers).

## Usage limits (on the Ledger)

The provider limits the app paces itself by are edited on the **Ledger**,
with the pencil on each provider:

| Limit | Default |
|---|---|
| OpenRouter calls per minute | 20 |
| OpenRouter calls per day | 50 |
| Cohere calls per minute | 10 |
| Cohere calls per month | 1,000 |

These match the providers' free tiers. When a limit is reached, requests
wait for a free slot (and say so) rather than fail.

## Environment variables

Set in `.env.local`, next to the app. Restart the app after changing them.

| Variable | Default | What it's for |
|---|---|---|
| `DATABASE_URL` | the bundled database in Docker | Postgres with pgvector |
| `OPENROUTER_API_KEY` | | Answers through OpenRouter |
| `OPENROUTER_MODEL` | | Starting model, before one is chosen in Settings |
| `LOCAL_LLM_API_KEY` | | Bearer token, if your local model server needs one |
| `COHERE_API_KEY` | | Cohere reranking; without it, BM25 is used |
| `RERANKER_MODEL` | `Xenova/bge-reranker-base` | The "Local model" reranker |
| `EMBEDDING_MODEL` | `Xenova/multilingual-e5-small` | Changing it re-embeds every document |
| `PASSAGE_CONTEXT` | `off` | `title` or `summary`: embed passages with their document's name or summary (measured worse with the default model) |
| `SEARXNG_BASE_URL` | | Web search, if not set in Settings |
| `APP_PASSWORD`, `APP_USERNAME` | username `admin` | Require signing in. Set them whenever anyone but you can reach the app |
| `APP_SESSION_SECRET` | | Keeps sessions valid when the password changes |
| `OCR_LANGUAGES` | `eng+ita` | Languages for scanned pages |
| `MAX_UPLOAD_MB` | `25` | Upload size limit per file |
| `DISABLE_BACKGROUND_WORKER` | | `1` to run the worker separately (`npm run worker`) |
| `ALLOW_MCP_STDIO` | | `1` to allow MCP servers that run local commands |
| `APP_GUIDE_ON_SHELF` | on | `0` to stop loading these guides onto the Shelf |
| `SANDBOX_URL` | `http://sandbox:8000` in Docker | The Python sandbox for the agent's `run_python` tool; unset, the tool isn't offered |
