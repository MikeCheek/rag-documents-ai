# Reading Room

**Chat with your documents.** Upload PDFs, Word files, text, Markdown or CSV,
then ask questions in any language. Every answer comes with clickable
citations to the exact passage and page it came from.

Two ways to answer:

- **RAG**: retrieve the best passages, then answer. Usually one API call.
- **Agent**: the model calls tools in a loop before answering. Tools include
  document search, web search, a calculator, memory, your own HTTP APIs and
  MCP servers.

Embeddings, OCR, keyword search and reranking all run locally, so the only
paid call is the LLM: through [OpenRouter](https://openrouter.ai), with free
models by default, or a model on your own machine (any OpenAI-compatible
server, such as llama.cpp, LM Studio or Local AI Lab).

![An answer with a timeline diagram drawn from the documents, cited sources under it, and the Sources panel open](docs/screenshots/chat-rich.png)

## Contents

- [Features](#features)
- [Guides](#guides)
- [Benchmarks](#benchmarks)
- [Quick start with Docker](#quick-start-with-docker)
- [Running without Docker](#running-without-docker)
- [Configuration](#configuration)
- [How it works](#how-it-works)
- [Cost](#cost)
- [Security](#security)
- [Development](#development)

## Features

### Chat

- **Answers stream in with citations** like `[1]` `[2]`. Click one to open
  the Sources panel with the exact passage, its document, page and relevance.
- **Rich answers**: tables, charts (bar, line, headline numbers), Mermaid
  diagrams, callouts, highlighted code, and math/chemistry notation (KaTeX).
- **Search in**: limit a question to some of your documents.
- **Follow-up questions**: three suggested next questions under the latest
  answer, one click to ask.
- **Files in questions**: attach PDFs, Word and Excel files, text or code
  to a question (or drop or paste them); their text goes with it, cut to
  fit the model, and **Add to Shelf** keeps a file for later questions.
- **Images in questions**: attach or paste a picture. A vision model
  describes it with your question in mind (text word for word, chart
  values, labels), and the answer works from that, with any model,
  local ones included. The cloud model is tried first; past its daily
  limit, the slower local one in Local AI Lab takes over, and the prompt
  box says so with the reset time.
- **Pictures from your documents in answers**: figures and photos inside
  PDFs and Word files are described by the local vision model while the
  app is idle, and the agent's `find_images` tool shows them in answers.
- **Comparison questions** ("X vs Y", "difference between X and Y") are
  searched one side at a time, so both sides reach the answer.
- **Citation check**: claims and figures that don't appear in the cited
  passages are flagged under the answer, to double-check.
- **Every chat has its own URL** (`/chat/<id>`). Chats can be pinned,
  renamed and deleted.
- **Stop**, **copy**, and **edit your last message**. Earlier versions of an
  edited message stay browsable.
- **Voice**: dictate with offline Whisper running in the browser, and have
  answers read aloud.
- **Context gauge**: a ring under the prompt bar shows how much of the
  model's context window the conversation uses. Click it for the numbers,
  including the real prompt size of the last request, and to **compact now**.
- **Long chats are compacted automatically**: when the next question
  wouldn't fit, older messages are summarized first. The model gets the
  summary plus the recent messages, and the full history stays on screen.
- **Retrieval check** (RAG mode): before answering, the app checks that the
  passages it found actually answer the question. If they don't, it searches
  once more with the question reworded, and if they still fall short, the
  answer says what your documents don't cover instead of filling the gap.
- Each answer shows its mode, number of LLM calls and time taken.
- **Background work** (indexing, summaries, re-embedding) shows in the top
  bar while it runs, with details on click. So does a local model that
  stopped responding, with what to do about it.

![A question limited to 3 documents with "Search in", answered by Agent mode](docs/screenshots/search-in.png)

### Today's extract

![The new-chat screen with today's extract: a passage from the Shelf explained in plain words, with a question to think about](docs/screenshots/daily-extract.png)

Once a day, the new-chat screen shows one passage from your Shelf, with a
short explanation and a question to think about, written by the model in
the passage's language. **Read in document** opens it in the reader;
**Ask about this** puts the question in the prompt bar, limited to that
document. The ✕ hides it until tomorrow.

- It's prepared in the background from 06:00 in your time zone, so it's
  ready when you open the app and never waits on the model.
- Every document is equally likely, so a long textbook doesn't crowd out
  the papers. A passage is never shown twice, and a document shown in the
  last two weeks waits while others remain.
- It skips passages that don't read well on their own: references,
  tables, formulas, glossaries and text the PDF mangled.
- **Review cards**: each extract also gets a recall question that comes
  back the next day, then after 3, 7, 16, 35 and 90 days while you
  remember it (spaced repetition), so the passages stick.

### Deep thinking and Deep research

![The + menu under the prompt bar with Deep thinking and Deep research](docs/screenshots/composer-modes.png)

The **Tools** button in the prompt bar (**Deep modes ›**) turns on one of
two deep modes, for a single message. Both run in Agent mode, and a tag next to "Search in" shows
which one is on.

- **Deep thinking** reasons before answering and checks the answer against
  its sources. With a model that reasons (Qwen3, DeepSeek R1, gpt-oss…) the
  reasoning streams live in the agent's activity panels. With one that doesn't,
  it writes a draft, then reviews it in one extra call and fixes what the
  sources don't support. The answer is marked "reasoned" or "draft
  reviewed", and the menu says which one your model will do.
- **Deep research** plans sub-questions, searches your documents and the
  web, and opens the most promising pages, several at a time, instead of
  relying on search snippets. It gets at least 16 steps, shows its progress
  ("3 searches · 2 pages read · 5 of 16 steps") and ends with a report:
  Summary, Findings, and Gaps and caveats. Without web search set up, it
  researches your documents only and says so.
- **Papers, not pages about them.** When a question asks for papers or
  studies, the agent searches SearXNG's science engines (arXiv, Semantic
  Scholar, PubMed…). Results come with authors, date and usually a PDF, so
  **Add PDF to shelf** adds the paper itself.

When the step budget runs out, the agent always writes its answer from what
it has found, rather than stopping without one.

### Agent mode

Switch between **RAG** and **Agent** in the top bar. The mode is chosen per
message, so one chat can mix both.

| Tool | What it does |
|---|---|
| `search_documents` / `list_documents` | Searches or lists your documents, within the "Search in" choice |
| `web_search` | Web search through a [SearXNG](https://docs.searxng.org/) instance (optional) |
| `fetch_web_page` | Reads a page's article text, or a PDF, and records it as a web source |
| `calculator`, `current_datetime` | Exact arithmetic, and the date and time in any timezone |
| `run_python` | Runs Python (numpy, pandas, matplotlib, scipy) in a locked-down sandbox container with no internet: analyzes CSVs from your Shelf, checks math, and returns plots under the answer |
| `remember`, `list_memories`, `forget` | Memory that lasts across chats, also editable in Settings |
| Your tools | HTTP APIs and MCP servers, set up under [Integrations](#integrations) |

Before its first step, the agent gets a **Shelf check**: a quick local
search of your documents with their one-line summaries, so it knows
whether to look there, on the web, or both. It costs no extra call. Its
instructions also give today's date in your time zone and the names of
your documents.

When your HTTP and MCP tools are too large to send on every round (one
travel MCP server alone is 16,000 tokens), the agent gets a **tool
catalog** instead: every tool's name and one-line summary. The tools your
request matches are loaded before the first step, and the agent can load
others with `load_tools`. A request in another language is translated to
English for that match only; the answer stays in your language. See
[Agent mode](docs/guide/03-agent-and-deep-modes.md#what-the-agent-knows-on-every-turn).

The agent's answer shows its own words between rounds of tool calls,
each round a collapsible panel with a live status ("Pondering… · Searching
the web"), and all of it is saved with the answer. A per-turn limit on tool calls (default 6) keeps costs bounded.
Pick a model that supports tool calling: Settings marks them, and a banner
warns you when the current model doesn't.

![Agent mode: the tool calls it made, the answer with numbered citations, and the Sources panel](docs/screenshots/agent.png)

#### Web sources and "Add to shelf"

![A Deep research answer with its web sources listed underneath, each with an Add to shelf button](docs/screenshots/web-sources.png)

The web pages an answer used are listed under it, each with **Add to
shelf**, which downloads the page and indexes it like an upload. On the
Shelf it keeps a link back to the site.

- **PDFs behind results are found**: links that are PDFs, the paper PDFs
  that academic search engines return, the `citation_pdf_url` tag on
  journal and arXiv pages, or the one link labeled as the PDF or full text.
  Those results get a **PDF** tag, and the button becomes **Add PDF to
  shelf**, which adds the paper instead of its landing page.
- Pages already on the Shelf, or whose PDF is, show **On shelf**.
- If a "PDF" link turns out to be a login page or a viewer, the add fails
  with a message instead of saving the wrong page.

### Integrations

Under **Method → Integrations**:

- **API connections**: a base URL plus auth (Bearer token, header or query
  key), shared by many tools. Secrets stay on the server.
- **OpenAPI import**: paste or link a spec, pick the operations you want, and
  each one becomes a tool.
- **Custom tools**: an HTTP method, a URL template with `{param}`
  placeholders, and parameters. A **Test** button runs one exactly as the
  agent would.
- **MCP servers** over Streamable HTTP or SSE. You can switch individual
  tools off. Large servers are offered through a tool catalog, so they
  never fill the model's context window.
- **Automation endpoints**: a bearer token for scripts, limited to the app
  actions you choose, or full access for local development only.

![Method → Integrations with a custom weather tool and an MCP server](docs/screenshots/integrations.png)

### The Shelf: your documents

![The Shelf: documents as tiles, one still indexing in the background with its progress bar](docs/screenshots/shelf-processing.png)

- Drag and drop files. **Indexing happens in the background** with a progress
  bar on each document, and keeps going if you close the tab. Failed
  documents get a Retry button.
- **Scanned PDFs are OCR'd** offline, and only the pages without a text
  layer. Languages are set with `OCR_LANGUAGES` (default English and Italian).
- **Images** (PNG, JPG, WebP) are described by a vision model and OCR'd, so
  photos, diagrams, charts and screenshots are searchable and citable like
  any document.
- **Page numbers** are kept for PDFs and shown on citations.
- **Any language**: each document's language is detected, and a question in
  one language finds passages in another.
- **Tables in PDFs stay tables**: rows of cells are kept as rows, so each
  number stays under its column when the model reads it. **Section
  headings** are recorded with each passage.
- **A summary per document**: once indexed, each document gets a 2–3
  sentence summary and up to 8 topics, shown on its tile. They let the
  agent and "what do my documents cover?" questions see the whole Shelf,
  not just the passages that happened to match.
- Filter, sort and rename documents. **Group similar** clusters documents by
  content, with no categories to set up.

![The Shelf filtered to three papers, each tile with its summary](docs/screenshots/shelf-summaries.png)

#### The reader

![The reader: a paper's summary and topics, a find box, and its text](docs/screenshots/reader.png)

Click a document's icon to read it in the app, at `/shelf/<id>`:

- **Text view** for every document, rebuilt from its passages, with page
  markers for PDFs. **Find in document** highlights every match.
- **PDF view** and **Download** for files uploaded since originals were
  kept. Older documents open in the text view, with a note.
- The Sources panel beside the chat shows the cited document with the
  passage highlighted; **Reader** there opens the full reader at it.

### The Constellation: a map of meaning

![The Constellation: a query mapped in 3D among its nearest passages, colored by document](docs/screenshots/constellation.png)

Type a word or phrase and see it placed in 3D among its closest passages,
projected from the embedding space with UMAP. Each document has its own
color, and clicking a point shows its text.

### The Ledger: usage and timing

![The Ledger: database stats, API usage against each provider's limits, and how often each passage is used](docs/screenshots/ledger.png)

- Documents, passages and answers stored.
- API calls and tokens per provider, against limits you can edit. Rings in
  the top bar show the same thing at a glance.
- How often each passage and each tool gets used.
- Time per pipeline stage, with a 14-day trend.

### On your phone: sharing and notifications

- **Share to the Reading Room**: with the app installed on Android, it
  appears in the share menu. Share a PDF, a photo or a link from any app
  and it's added to the Shelf.
- **Notifications**, even with the app closed: when a document you added
  is ready, and each morning with Today's extract and the review cards due.
  Turned on per device under Method → General.

### The Method: settings

Seven tabs:

- **General**: model, query optimization, reranking, follow-up questions,
  the vision model for images, and phone notifications.
- **Agent**: tool limit and web search.
- **Integrations**: connections, tools and MCP servers.
- **Memory**: what the agent remembers.
- **Voice**: Whisper model and read-aloud voice.
- **Data**: export and import everything as one JSON file.
- **Danger zone**: delete chats, documents, memory or usage history. Each
  action asks you to type a confirmation.

Changes save immediately.

### On a phone

The whole app works on a phone screen, laid out like the ChatGPT and Claude
apps: a menu button opens the pages and your chats, the RAG/Agent switch
sits in the top bar, and sources open as a full-screen sheet. Add it to the
home screen ("Add to Home Screen" in Safari or Chrome) and it opens full
screen with its own icon. To reach it away from home without opening it to
the internet, use a private network such as [Tailscale](https://tailscale.com)
(`tailscale serve 3880` gives it an HTTPS address only your devices see).
Installed from that address, it also appears in Android's share menu and
can send notifications (below).

## Guides

The README is the overview. Each part of the app has its own guide in
[docs/guide](docs/guide), with the details this page leaves out:

| Guide | What it covers |
|---|---|
| [Getting started](docs/guide/01-getting-started.md) | A tour of the pages, your first question, RAG vs Agent |
| [Chat](docs/guide/02-chat.md) | Asking questions, citations, the checks on answers, long chats, voice |
| [Agent mode and deep modes](docs/guide/03-agent-and-deep-modes.md) | Tools, Deep thinking, Deep research, web sources, memory |
| [The Shelf and the reader](docs/guide/04-shelf-and-reader.md) | Uploading, indexing, summaries, reading documents, adding from the web |
| [How search works](docs/guide/05-how-search-works.md) | Passages, embeddings, hybrid search, reranking, the retrieval check |
| [Integrations](docs/guide/06-integrations.md) | Your own APIs, OpenAPI import, custom tools, MCP servers |
| [Settings reference](docs/guide/07-settings.md) | Every option on the Method page, and every environment variable |
| [Local models](docs/guide/08-local-models.md) | Running the language model on your own computer, Local AI Lab |
| [Running and maintenance](docs/guide/09-running-and-maintenance.md) | Docker, backups, updates, phone access, troubleshooting |
| [Today's extract, the Constellation and the Ledger](docs/guide/10-other-pages.md) | The daily passage, the 3D map, usage and timing |
| [Benchmarks](docs/guide/11-benchmarks.md) | Local model speed, retrieval quality, and the hardware and settings used |
| [Architecture, languages and libraries](docs/guide/12-architecture.md) | The languages, every library and what it's for, the services, and where each part's code lives |

**The guides are on your Shelf too.** When the app starts, it adds this
README and every guide as documents named "Reading Room guide: …", so you
can ask the chat how any part of the app works. They're indexed like an
upload, updated whenever the app is updated with changed guides, and kept
in a collapsible **App guide** section at the bottom of the Shelf. They
can't be deleted or renamed; set `APP_GUIDE_ON_SHELF=0` to stop adding
them. They're left out of Today's extract and of exports.

## Benchmarks

Measured on an ASUS Vivobook 16X laptop: **Intel Core i7-12650H** (10 cores,
16 threads), 16 GB RAM, **NVIDIA RTX 4050 Laptop GPU with 6 GB**, Windows 11
with Docker Desktop (WSL 2). The library was 32 documents, about 7,000
passages. The full results, method and caveats are in
[the benchmarks guide](docs/guide/11-benchmarks.md).

**Retrieval** (40 questions generated from the documents; "first" means the
right document ranked first, "top 5" means among the passages the model sees):

| Embedding model | Passage size | First | Top 5 | MRR |
|---|---|---|---|---|
| **e5-small (default)** | **180 words** | **78%** | 90% | 0.81 |
| e5-small | 350 words | 70% | 93% | 0.79 |
| e5-base | 180 words | 75% | 90% | 0.81 |
| e5-base | 300 words | 80% | 90% | 0.84 |

On the live library, with the app's full search (24 candidates), the right
document is first for 70% of questions and in the top 5 for 88%. The
retrieval check let through 37 of 40 answerable questions and flagged 3 of
4 unanswerable ones.

**Local language models** (Q4_K_M, 12K context, warm text-only requests):

![Prompt processing, text generation and elapsed request time by local model](docs/benchmarks/local-model-speed.png)

The [benchmarks guide](docs/guide/11-benchmarks.md#language-model-speed)
includes the raw measurements, GPU offload settings, and the earlier
Qwen3 layer sweep. Speed alone does not measure answer or tool-call quality.

## Quick start with Docker

You only need [Docker](https://www.docker.com/products/docker-desktop/). This
runs the app, a Postgres database (with pgvector), a daily backup job and
the agent's Python sandbox, with the app on **http://localhost:3880**.

```bash
cp .env.example .env.local    # add your OPENROUTER_API_KEY
docker compose up -d --build
```

The first build takes a few minutes, and includes downloading the embedding
model. On every start, the app updates the database schema automatically.

| Task | Command |
|---|---|
| Logs | `docker compose logs -f app` |
| Update after `git pull` | `docker compose up -d --build` |
| Stop (data is kept) | `docker compose down` |
| Stop and **delete all data** | `docker compose down -v` |
| Restore a backup (replaces the current data) | `docker compose exec -T db pg_restore -U rag -d rag --clean --if-exists < backups/rag-<date>.dump` |

- **Backups:** a `backup` service dumps the database once a day into
  `backups/` next to `docker-compose.yml`, keeping the newest 7. If the
  computer is off at the usual time, it backs up within an hour of the next
  start. The dumps are outside Docker, so they survive `docker compose down -v`.

- Settings come from `.env.local`, except the database, which is the bundled
  one. To use another database, such as Supabase, put
  `DOCKER_DATABASE_URL=...` in a `.env` file next to `docker-compose.yml`.
- Services running on your computer (e.g. SearXNG) are reachable at
  `http://host.docker.internal:<port>`.
- The port is only reachable from your own computer. To open it to your
  network, change it to `"3880:3880"` in `docker-compose.yml` and set
  `APP_PASSWORD`.
- To move data from another install, use **Method → Data → Export** there
  and **Import** here.

## Running without Docker

Use Node 22 LTS (22.13 or later) and a Postgres database with pgvector, such as a free
[Supabase](https://supabase.com) project. If you use Supabase, take the
"Transaction pooler" connection string, on port 6543.

```bash
npm install
cp .env.example .env.local    # set DATABASE_URL and OPENROUTER_API_KEY
npm run db:setup              # creates or updates the schema; run after every pull
npm run dev                   # http://localhost:3000
```

Upload a document on the Shelf, wait until it's **ready**, then ask away.

## Configuration

Set these in `.env.local` (see `.env.example`):

| Variable | Required | What it's for |
|---|---|---|
| `DATABASE_URL` | yes (not with Docker) | Postgres with pgvector |
| `OPENROUTER_API_KEY` | with OpenRouter | Generating answers ([get a key](https://openrouter.ai/keys), free models need no card) |
| `OPENROUTER_MODEL` | | Starting model. After the first run, the model is set in Settings |
| `AGENT_ROUTER` | | Agent source routing is on by default. Set to `observe` to record choices without enforcing them, or `off` to restore the previous first step. Deep research plans its own sources. |
| `LOCAL_LLM_API_KEY` | if your local server requires a key | Bearer token for the local OpenAI-compatible endpoint |
| `COHERE_API_KEY` | | Cohere reranking. Without it, free local BM25 reranking is used |
| `PASSAGE_CONTEXT` | `off` | `title` or `summary`: embed each passage with its document's name (and summary). Measured worse with the default embedding model, so off |
| `APP_GUIDE_ON_SHELF` | on | `0` to stop adding this README and the guides to the Shelf |
| `RERANKER_MODEL` | `Xenova/bge-reranker-base` | Model for "Local model" reranking (any ONNX cross-encoder, e.g. the smaller, English-only `Xenova/ms-marco-MiniLM-L-6-v2`) |
| `SEARXNG_BASE_URL` | | Enables the agent's web search |
| `APP_PASSWORD`, `APP_USERNAME` | **anywhere but your own computer** | Requires signing in (username defaults to `admin`) |
| `APP_SESSION_SECRET` | | Keeps sessions valid across password changes |
| `EMBEDDING_MODEL` | | Default `Xenova/multilingual-e5-small`. Changing it re-embeds every document |
| `LOCAL_VISION_URL` | | An OpenAI-compatible vision server for images when the cloud is limited, and for pictures inside documents. Not needed with Local AI Lab, whose `/vision/v1` is found by itself |
| `OCR_LANGUAGES` | | Default `eng+ita`. For more, install `@tesseract.js-data/<code>` |
| `MAX_UPLOAD_MB` | | Per-file limit, default 25 |
| `DISABLE_BACKGROUND_WORKER` | | Set to `1` and run `npm run worker` separately, e.g. on serverless hosting |
| `ALLOW_MCP_STDIO` | | Allows MCP servers that run as local commands |
| `SANDBOX_URL` | | The Python sandbox for `run_python`. Set automatically in Docker; unset, the tool isn't offered |

**Local models** can be configured under **Settings → General → Model**. Choose
**Local (OpenAI-compatible)**, enter the API base URL (such as
`http://localhost:3500/v1`), and enter the exact model ID. Use **Test connection**
to check that the app can stream a reply before saving. If the app runs
in Docker and the model server runs on your host, use
`http://host.docker.internal:3500/v1`. The endpoint must support chat
completions with streaming. Agent mode also requires tool calling.

The app sizes every request to the local model's real context window. It
asks the server (Local AI Lab's status, llama.cpp's `/props`, or
`/v1/models`), checks again every minute, and assumes 8,192 tokens if
nothing answers. Retrieved passages, tool results and old messages are cut
to fit, so a request is never refused for being too long. Reasoning from
local models comes through in both formats llama.cpp uses.

For **Local AI Lab** running in Docker Desktop, keep its port published on
`127.0.0.1:3500` and include `host.docker.internal` in the Lab container's
`ALLOWED_HOSTS` alongside `localhost,127.0.0.1`. Recreate the Lab container
after changing its environment, then start a language model in the Lab.
Reading Room connects to `http://host.docker.internal:3500/v1`.

**Web search** needs a SearXNG instance with JSON output enabled. Public
instances usually disable it, so self-host one:
`docker run -p 8080:8080 searxng/searxng`, then add `json` to
`search.formats` in its `settings.yml`.

## How it works

```mermaid
flowchart LR
    B["Browser"] <--> A["Next.js app<br/>pages, API, agent loop"]
    A <--> DB[("Postgres + pgvector<br/>documents, passages, chats, jobs")]
    W["Background worker"] <--> DB
    A --> OR["OpenRouter or a local model<br/>LLM answers"]
    A -.-> CO["Cohere rerank<br/>optional"]
    A -.-> EXT["SearXNG, your APIs,<br/>MCP servers<br/>Agent mode only"]
```

### Indexing a document

Uploading only reads the file. Everything else happens in a background
worker, through a job queue stored in Postgres. Failed jobs are retried, and
work survives restarts.

```mermaid
flowchart TB
    subgraph up["When you upload"]
        direction LR
        U["Upload"] --> X["Extract text<br/>PDF, DOCX, XLSX, TXT, MD, CSV"] --> Q[("Job queue")]
    end
    subgraph bg["Background worker"]
        direction LR
        O{"Scanned<br/>pages?"} -- yes --> OCR["OCR<br/>tesseract.js"] --> L["Detect language"]
        O -- no --> L
        L --> C["Rejoin words split by line-break hyphens<br/>then split into 180-word passages<br/>by sentence, tables kept whole"] --> E["Embed locally<br/>multilingual-e5-small"] --> V[("pgvector")]
        V --> S["Summary and topics<br/>one LLM call"]
    end
    up --> bg
```

Web pages and PDFs added from an answer take the same path, starting from
the download:

```mermaid
flowchart LR
    R["Web result"] --> P{"PDF behind it?<br/>link, citation_pdf_url,<br/>arXiv, labeled link"}
    P -- yes --> D["Download the PDF"]
    P -- no --> H["Download the page<br/>keep the article text"]
    D --> Q[("Job queue")]
    H --> Q
    Q --> I["Indexed like an upload"]
```

### Answering a question (RAG)

```mermaid
flowchart TB
    subgraph find["Find the best passages"]
        direction LR
        Q["Question"] --> QO["Query optimization<br/>off, local or LLM"]
        QO --> VS["Vector search<br/>finds meaning"] --> F["Merge both rankings<br/>Reciprocal Rank Fusion"]
        QO --> KS["Keyword search<br/>finds exact terms"] --> F
    end
    subgraph answer["Answer"]
        direction LR
        R["Rerank 24 candidates<br/>BM25, local model or Cohere"] --> RC{"Do they answer<br/>the question?"}
        RC -- no --> RW["Search again<br/>reworded"] --> N
        RC -- "yes / partly" --> N["Add neighboring text"]
        N --> G["LLM writes the answer<br/>with citations"] --> CC["Check citations<br/>against sources"]
    end
    find --> answer
```

- **Hybrid search** combines vector search, which finds paraphrases, with
  Postgres full-text search, which finds names, codes and rare words. Keyword
  search uses each document's own language for word stemming.
- **Neighboring text** around each passage is added, because the answer
  often sits just across a passage boundary.
- **The retrieval check** decides from the reranking scores when they're
  clear, for free, and asks the model once only when they're borderline.

### Agent mode

```mermaid
sequenceDiagram
    participant U as You
    participant A as App
    participant M as LLM
    participant T as Tools
    U->>A: Question
    A->>A: Shelf check: local search + document summaries
    A->>A: Tool catalog: load the tools the request matches
    loop Until the model answers or hits the tool limit
        A->>M: Conversation + available tools
        M->>A: Tool calls
        A->>T: search_documents, web_search, your APIs, MCP...
        T->>A: Results, shown live in "Thinking"
    end
    M->>A: Final answer with citations
    A->>U: Streamed answer + Sources panel + web sources
```

### Today's extract

```mermaid
flowchart LR
    T["Worker, from 06:00<br/>your time zone"] --> D["Draw a document<br/>not shown in 2 weeks"]
    D --> P["Most readable of a<br/>sample of its passages"]
    P --> M["LLM: title,<br/>explanation, question"]
    M --> C[("Saved for the day")]
    C --> U["Card on the<br/>new-chat screen"]
```

## Cost

With the default settings, a RAG answer costs **one OpenRouter call**:

| Step | Default | Alternatives |
|---|---|---|
| Embeddings | Local | — |
| Search | Your Postgres | — |
| Query optimization | Local NLP | Off, or LLM (+1 call) |
| Reranking | Local BM25 | Local model (a cross-encoder on this machine), Cohere (+1 Cohere call), or off |
| Answer | 1 OpenRouter call | — |

Agent mode makes one OpenRouter call per round of tool use, plus the final
answer. Other calls:

- **Compacting** a long chat: one call, only when its context is full.
- **Retrieval check**: one short call, only when the reranking scores are
  borderline.
- **Deep thinking** with a model that doesn't reason: one review call.
- **Summaries**: one call per document, once, after indexing.
- **Today's extract**: one call a day.
- **Follow-up questions**: one short call per answer (can be turned off).
- **Images**: one vision call per image, on OpenRouter even with a local
  model, until the daily limit; then the local vision model, if there is
  one. Pictures inside documents only ever use the local one.

With a local model, none of these cost anything. Calls are paced under each provider's per-minute limit, and the
Ledger shows exact counts.

## Security

![The sign-in page](docs/screenshots/login.png)

- **Set `APP_PASSWORD`** whenever the app is reachable by anyone but you.
  Every page then requires signing in, and API requests without a session
  are refused.
- **Sessions** use a signed cookie (HttpOnly, SameSite, Secure over HTTPS)
  that lasts 12 hours, or 30 days with "Keep me signed in". Changing the
  password signs everyone out, unless `APP_SESSION_SECRET` is set.
- **Brute-force protection**: 5 wrong passwords from one address lock it out
  for 15 minutes. Attempts are stored in the database.
- **Tool calls can't reach your private network** (localhost, LAN, cloud
  metadata addresses), including through DNS tricks and redirects. Allow it
  per connection only when you need to.
- **Treat tool results as untrusted**: a web page or API response can try to
  steer the model. Connect only services you trust.
- Serve over HTTPS anywhere other than localhost.

## Development

```bash
npm test             # unit tests
npm run typecheck
npm run lint         # ESLint (Next.js rules)
DATABASE_URL=postgresql://... npm run db:setup # initialize a dedicated test database
TEST_DATABASE_URL=postgresql://... npm test   # also run the database integration tests
# With the Docker database: a separate rag_test database, removed afterwards
#   docker compose exec -T db psql -U rag -d rag -c "CREATE DATABASE rag_test"
#   DATABASE_URL=postgresql://rag:rag@127.0.0.1:5433/rag_test npm run db:setup
#   TEST_DATABASE_URL=postgresql://rag:rag@127.0.0.1:5433/rag_test npm test
#   docker compose exec -T db psql -U rag -d rag -c "DROP DATABASE rag_test"
npm run eval:generate   # writes eval/questions.json from your own documents (LLM)
npm run eval            # retrieval quality: hit@1, hit@5, MRR for each settings combination
npm run eval -- --check # also: does the retrieval check pass answerable questions and flag the rest?
npm run eval:answers -- --no-judge      # answers every question with the current model, saved as it goes
npm run eval:answers -- --judge-only eval/results/answers-<label>.json   # grades them with a second model
npm run eval:index      # compares passage sizes and embedding models, in memory
```

Against the Docker app's data: its database is published on this computer
only, at `127.0.0.1:5433`, so prefix any of these (or `npm run dev`) with
`DATABASE_URL=postgresql://rag:rag@127.0.0.1:5433/rag`.

- **Database setup** uses the SQL files in `db/schema/` and applies changes
  in one transaction. See [the database guide](db/README.md) for the file
  layout and upgrades from older installs.
- **Retrieval eval**: `npm run eval:generate` writes about 40 questions
  from passages of your documents, plus a few none of them answer; read
  the file and fix or delete vague ones. Or copy
  `eval/questions.example.json` to `eval/questions.json` and write your own.
- **Answer eval**: answering and grading run separately, so a local model
  can answer without using any API quota, and a stopped run resumes where
  it left off.
- **CI** initializes PostgreSQL with pgvector, typechecks, runs the test
  suite, and builds the app on pushes to `main` and on pull requests.
  The local Docker deployment runs separately.
- **Next improvements** are in the [technical review](docs/design/next-improvements.md).

**Built with** TypeScript, Next.js 14, Postgres + pgvector (Drizzle),
transformers.js, tesseract.js, the Vercel AI SDK, OpenRouter, Mermaid,
KaTeX and three.js, plus a Python sandbox. Every library, what it's for,
and the code layout are in
[Architecture, languages and libraries](docs/guide/12-architecture.md).
