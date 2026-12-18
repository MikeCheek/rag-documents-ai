# Architecture, languages and libraries

How Reading Room is built: the languages, the libraries and what each one
does, the services that run, and where the code for each part lives. For
what the features do, see the other guides; this one is about the code.

## Languages

| Language | Where |
|---|---|
| **TypeScript** | Almost everything: the pages, the API, the agent, retrieval, the background worker, tests and the evaluation scripts. Strict mode, checked with `npm run typecheck`. |
| **SQL** (PostgreSQL) | The database schema in `db/schema/*.sql`, applied by `npm run db:setup`. |
| **Python** | The agent's code sandbox (`sandbox/server.py`), and the benchmark and chart scripts in `scripts/` (`benchmark-local-models.py`, `plot-benchmarks.py`). |
| **JavaScript** | A few standalone scripts (`scripts/*.mjs`) and the service worker for notifications (`public/sw.js`). |
| **Shell** | The Docker entrypoint and the database backup script. |
| **CSS** | Tailwind CSS classes in the components, and `app/globals.css`. |

## Services

`docker compose up -d --build` starts four containers
(`docker-compose.yml`):

| Service | What it runs |
|---|---|
| `app` | The Next.js server: pages, API and agent. It also runs the **background worker** that indexes uploads (started from `instrumentation.ts`; set `DISABLE_BACKGROUND_WORKER=1` to run it separately with `npm run worker`). Reachable at `http://localhost:3880`. |
| `db` | PostgreSQL 16 with the **pgvector** extension: documents, passages and their embeddings, chats (with files attached to questions and their passages), settings, jobs and usage. |
| `sandbox` | Python 3.12 with numpy, pandas, scipy and matplotlib, for the `run_python` tool. It has no internet access, a read-only file system, and limits on memory, CPU and processes. |
| `backup` | A daily database dump into `./backups`, keeping the newest 7. |

Optional: Langfuse, for tracing agent turns, in its own Compose project
(`langfuse/docker-compose.yml`, six containers, at `http://localhost:3100`).

Outside the containers, the app can call: OpenRouter or a local
OpenAI-compatible model server for the language model, Cohere for
reranking (optional), SearXNG for web search (optional), and the HTTP APIs
and MCP servers you add.

## Libraries

### App framework and interface

| Library | Used for |
|---|---|
| **Next.js 14** (App Router) | Pages in `app/`, API routes in `app/api/`, middleware for sign-in. |
| **React 18** | All components in `components/`. |
| **Tailwind CSS** | Styling, with the app's own colours in `tailwind.config.ts`. |
| **lucide-react** | Icons. |
| **react-markdown**, **remark-gfm**, **remark-math**, **rehype-katex**, **rehype-highlight** | Rendering answers: tables, maths, code. |
| **KaTeX** | Maths notation in answers. |
| **highlight.js** | Code highlighting in answers. |
| **Mermaid** | Diagrams in answers (`components/rich/MermaidDiagram.tsx`). |
| **three.js**, **@react-three/fiber**, **@react-three/drei** | The 3D map on the Constellation page. |
| **umap-js** | Laying out document embeddings in 3D for the Constellation (`lib/rag/embedding-space.ts`). |

### Language models and agents

| Library | Used for |
|---|---|
| **Vercel AI SDK** (`ai`) | The agent loop: streaming, tool calls, and choosing which tools each round sees (`lib/agent/loop.ts`). |
| **Langfuse** (`@langfuse/otel`, `@langfuse/vercel-ai-sdk`, `@langfuse/tracing`) with **OpenTelemetry** (`@opentelemetry/sdk-node`) | Optional tracing of agent turns to a local Langfuse (`lib/tracing.ts`, `langfuse/docker-compose.yml`). See [Running and maintenance](09-running-and-maintenance.md#tracing-with-langfuse). |
| **@openrouter/ai-sdk-provider** | OpenRouter and local models through the AI SDK. |
| **openai** | OpenAI-compatible calls outside the agent: RAG answers, query optimization, image descriptions, local server tests. |
| **@ai-sdk/mcp** | Connecting to MCP servers over Streamable HTTP, SSE or stdio (`lib/agent/mcp.ts`). |
| **cohere-ai** | Optional cloud reranking. |
| **expr-eval** | The `calculator` tool. |
| **yaml** | Reading OpenAPI specs in YAML (`lib/agent/openapi.ts`). |

### Local AI (no API calls)

| Library | Used for |
|---|---|
| **transformers.js** (`@xenova/transformers`) | Running models inside the app: **multilingual-e5-small** for embeddings (search, the Shelf check, matching requests to tools; the last 200 query embeddings are cached in memory, because one agent turn embeds the same question several times), **bge-reranker-base** for local reranking, and **Whisper** (tiny or base) for voice input. |
| **wink-nlp** with **wink-eng-lite-web-model** | Lemmas and keywords for local query optimization (`lib/rag/local-nlp.ts`). |
| **tesseract.js** with English and Italian data | OCR for scanned PDFs and images (`lib/rag/ocr.ts`). |

### Documents

| Library | Used for |
|---|---|
| **unpdf** | Text and images from PDFs (`lib/rag/extract-text.ts`, `lib/rag/document-images.ts`), and in the browser, the PDF pages drawn in the Sources panel with the cited passage highlighted (`components/PdfPassageView.tsx`, `lib/pdf-highlight.ts`). |
| **@napi-rs/canvas** | Rendering PDF pages to images for OCR and figures. |
| **mammoth** | Text from Word files (`.docx`). |
| **exceljs** | Sheets from Excel files (`.xlsx`), as Markdown tables (`lib/rag/spreadsheet.ts`). |

### Data and server

| Library | Used for |
|---|---|
| **postgres** (postgres.js) | The database driver. |
| **Drizzle ORM** | Typed queries; the tables are declared in `db/schema.ts`. |
| **web-push** | Phone and browser notifications (`lib/notify/push.ts`). |
| **dotenv** | Reading `.env.local` in the evaluation scripts. |

### Development

| Library | Used for |
|---|---|
| **TypeScript** | Type checking. |
| **Vitest** (with **jsdom**) | The test suite in `tests/`: `npm test`. |
| **tsx** | Running the TypeScript scripts in `scripts/`. |
| **drizzle-kit** | Drizzle Studio (`npm run db:studio`). |
| **@modelcontextprotocol/sdk** | A real MCP server in the tests (`tests/helpers/mcp-server.ts`). |
| **zod** | Schemas for that test server. |

## Folders

```text
app/                 Pages (Next.js App Router) and API routes
  (chat)/            The chat page
  shelf/ settings/ dashboard/ constellation/ share/ login/
  api/               One folder per endpoint: chat, documents, upload, settings,
                     mcp-servers, automation-endpoints, endpoints/[slug] …
components/          React components; settings/, shelf/, rich/, dashboard/,
                     constellation/ for each page's parts
lib/
  agent/             Agent mode: the loop, tools, MCP, custom tools, the router,
                     the tool catalog, translation, memory, the sandbox client
  rag/               Documents and retrieval: text extraction, OCR, chunking,
                     embeddings, hybrid search, reranking, RAG answers, chats,
                     context budget, compaction, settings, usage
  jobs/              The background worker and its job queue
  automation/        Automation endpoints: tokens and the operations they can call
  auth/              Sign-in sessions and the login limiter
  daily/             Today's extract and the review cards
  docs/              Putting this guide on the Shelf
  http/              Shared request helpers (reading JSON bodies)
  notify/            Push notifications
  rich/              Charts, callouts and Mermaid fixes in answers
  voice/             Voice input and read-aloud
  web/               Reading web pages, finding their PDFs, sharing
db/                  schema.ts (Drizzle tables) and schema/*.sql (the real schema)
docs/guide/          These guides, also put on the Shelf
docs/design/         Design notes: the agent router, next improvements
docs/benchmarks/     Benchmark data and charts
sandbox/             The Python sandbox server and its Dockerfile
scripts/             Database setup, worker, evaluations, benchmarks, backups
eval/                Evaluation questions and results
tests/               Vitest tests, unit and (with a database) integration
types/               Shared TypeScript types
middleware.ts        Sign-in check for pages and API routes
instrumentation.ts   Starts the background worker with the server
```

## How a question flows through the code

**RAG mode** (`app/api/chat/route.ts`):

1. The question may be rewritten into search queries (`lib/rag/optimize-query.ts`).
2. Passages are found by meaning and by keywords, then merged
   (`lib/rag/retrieve.ts`, `lib/rag/bm25.ts`, `lib/rag/fusion.ts`).
3. They're reranked, locally or by Cohere (`lib/rag/rerank.ts`).
4. The model answers from them with citations (`lib/rag/answer-prompt.ts`),
   and the citations are checked (`lib/rag/citation-check.ts`).

**Agent mode** (`lib/agent/loop.ts`):

1. The Shelf check searches your documents locally (`lib/rag/shelf-lookup.ts`),
   and the router picks a first step: documents, web, both, a direct
   answer, or the model's choice (`lib/agent/route.ts`).
2. If your MCP and custom tools are large, the agent gets a catalog of
   them instead of their full definitions, and the tools the request
   matches are loaded (`lib/agent/tool-catalog.ts`). A request in another
   language is translated first for this match (`lib/agent/translate.ts`).
3. The prompt includes today's date (`lib/agent/today.ts`), the names of
   your documents, your memory, and the tool catalog.
4. The model calls tools in rounds (`lib/agent/tools.ts`, `lib/agent/mcp.ts`,
   `lib/agent/custom-tools.ts`) until it answers or reaches its step limit.
   A failed call comes back with a diagnosis of whose fault it was
   (`lib/agent/tool-failure.ts`). A call to an MCP tool that changes
   something is held for the user's approval and the turn ends; the answer
   to its card arrives with the next message (`lib/agent/approvals.ts`).

**Uploads** go to the background worker (`lib/jobs/`): text extraction and
OCR, splitting into passages, embeddings, a summary, and image descriptions
(`lib/rag/pipeline.ts`).

**Local model requests** from all of these go through one queue, one at a
time (`lib/rag/local-queue.ts`), because llama.cpp's parallel slots share
one context cache. The worker runs in the same process as the app
(`instrumentation.ts`), so one queue covers both. The queue checks that
the server answers before each request, so a stopped server fails in
seconds.

**Energy** (`lib/energy/`): the local model queue reports how long each
request kept the server busy, the usage log reports cloud tokens, and a
sampler records the app's CPU time every minute, each tagged with what the
app was doing (an `AsyncLocalStorage` set by the chat route and the
background worker). The Ledger's report turns them into energy and CO₂
with the editable assumptions (`/api/energy`).

## Tests and checks

- `npm test` runs the unit tests. Set `TEST_DATABASE_URL` to also run the
  integration tests against PostgreSQL.
- `npm run typecheck` checks types, and `npm run lint` runs ESLint with
  Next.js's rules (including React's rules for hooks).
- `npm run eval`, `npm run eval:answers` and `npm run eval:routing`
  measure retrieval, answers and the agent router, and `npm run
  eval:agent` runs agent tasks against the running app (see
  [Benchmarks](11-benchmarks.md)).
- CI on GitHub runs the type check, the tests with a database, and a build.
