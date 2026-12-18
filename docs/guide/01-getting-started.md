# Getting started

The Reading Room is a private web app for asking questions about your own
documents. You put files on the **Shelf** (PDF, Word, Excel, text, Markdown
or CSV), and then ask questions in the **Chat**. Every answer cites the exact
passages it used, with their document and page, so you can check it.

This guide is the starting point. The other guides go into each part in
detail:

| Guide | What it covers |
|---|---|
| [Chat](02-chat.md) | Asking questions, citations, RAG mode, the checks on answers, long chats, voice |
| [Agent mode and deep modes](03-agent-and-deep-modes.md) | Tools, Deep thinking, Deep research, web sources, memory |
| [The Shelf and the reader](04-shelf-and-reader.md) | Uploading, indexing, summaries, reading documents, adding from the web |
| [How search works](05-how-search-works.md) | Passages, embeddings, hybrid search, reranking, the retrieval check |
| [Integrations](06-integrations.md) | Your own APIs, OpenAPI import, custom tools, MCP servers |
| [Settings reference](07-settings.md) | Every option on the Method page, and every environment variable |
| [Local models](08-local-models.md) | Running the language model on your own computer, Local AI Lab |
| [Running and maintenance](09-running-and-maintenance.md) | Docker, backups, updates, phone access, troubleshooting |
| [Today's extract, the Constellation and the Ledger](10-other-pages.md) | The daily passage, the 3D map, usage and timing |
| [Benchmarks](11-benchmarks.md) | Measured retrieval quality and speed, and the hardware they were measured on |
| [Architecture, languages and libraries](12-architecture.md) | How the app is built: languages, libraries, services, and where the code is |

## The pages

The top bar (or the menu button on a phone) leads to five pages:

- **Chat**: the conversation, with your past chats on the left.
- **Shelf**: your documents. Upload here, see indexing progress, read
  documents in the reader.
- **Constellation**: a 3D map placing a word or phrase among the passages
  closest to it in meaning.
- **Ledger**: what's stored, how many API calls were made against each
  provider's limits, and how long each step takes.
- **Method**: the settings.

The **RAG / Agent** switch in the top bar chooses how the next question is
answered. Rings next to it show API usage at a glance, and an indicator
appears while background work (indexing, summaries) is running.

## Your first question

1. Open the **Shelf** and drop a file on the upload area, or click
   **Choose files**. The tile shows "queued", then a progress bar while the
   document is indexed in the background, then **ready**. You can close the
   tab meanwhile: indexing continues on the server.
2. Open **Chat** and type a question about the document. Press Enter to
   send (Shift+Enter for a new line).
3. The answer streams in with numbered citations like `[1]`. Click one to
   open the **Sources** panel beside the chat: the cited document, with
   that passage highlighted. Other citation numbers at the top of the panel
   move between passages.

If you have several documents, **Search in** above the prompt box limits
the question to some of them.

## RAG or Agent: which to use

- **RAG** (the default) finds the best passages first and then answers from
  them, usually in one model call. It's fast and cheap, and right for most
  questions about your documents.
- **Agent** lets the model call tools in a loop before answering: search
  your documents several times, search the web, read web pages, calculate,
  remember things across chats, or call your own APIs. Use it for questions
  that need several steps or information beyond your documents.

The mode is chosen per message, so one chat can mix both. The **Tools**
button in the prompt box attaches files and turns on **Deep thinking** or
**Deep research** for one message; both deep modes run in Agent mode. The
model chip next to the send button shows which model answers, and picks
another.

## Asking about the app itself

The guides you are reading are loaded onto the Shelf automatically, as
documents named "Reading Room guide: …". So you can ask the chat how any
part of the app works, for example "How does the retrieval check decide?"
or "How do I restore a backup?". They are kept up to date when the app is
updated, and they sit in their own **App guide** section at the bottom of
the Shelf, collapsed until you open it.

## Where things run

- **Embeddings, keyword search, OCR and reranking run locally**, inside the
  app. Your documents are not sent anywhere to be indexed.
- **The language model** writes the answers. It is either a model on
  [OpenRouter](https://openrouter.ai) (free models by default), or a model
  running on your own computer, such as one started in Local AI Lab. With a
  local model, your questions, documents and answers stay on your machine,
  with two exceptions you choose to use:
  - **Images** (added to the Shelf or attached to a question) are described
    by a vision model on OpenRouter, because the local models here can't
    read images. Text in Shelf images is also read offline with OCR.
  - **Phone notifications** go through Google's push service, encrypted so
    that only your phone can read them.
- **Optional services**: Cohere for reranking, SearXNG for web search, and
  any APIs or MCP servers you connect.
- **The agent's Python code** runs in a separate container on your computer,
  with no internet.
