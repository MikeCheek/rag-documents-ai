# Agent mode and the deep modes

In **Agent** mode, the model works in rounds: it can call tools, read their
results, and call more tools before it writes the answer. Switch to it with
**RAG / Agent** in the top bar. The mode applies per message.

## The tools

| Tool | What it does |
|---|---|
| `search_documents` | Searches your documents for passages. Takes a query, a number of results (1–10, default 5), and optionally the names of the documents to search. Respects **Search in**. |
| `list_documents` | Lists your documents and their status, so the agent knows what exists before searching. |
| `web_search` | Searches the web through SearXNG. Takes a query, a number of results (1–10, default 5), and a category: `general`, or `science` for research papers (arXiv, Semantic Scholar, PubMed…), whose results come with authors, date and often a PDF. Only offered when a SearXNG address is set. |
| `fetch_web_page` | Reads one public web page or online PDF and returns its title, site, author, date and article text (12,000 characters by default, at most 30,000). Every page read is recorded as a web source of the answer. |
| `calculator` | Exact arithmetic, such as `(12 + 8) * 3 / 2`. |
| `find_images` | Finds figures, charts and photos inside your documents by what they show, and puts them in the answer. Only pictures already described in the background are found (see [The Shelf](04-shelf-and-reader.md#images-inside-documents)). |
| `run_python` | Runs Python code in a locked-down sandbox and returns its output and any plots. See [Running code](#running-code). Only offered when the sandbox is running. |
| `current_datetime` | The current date and time in any time zone. |
| `remember`, `list_memories`, `forget` | Memory that lasts across chats (see below). |
| Your tools | HTTP APIs and MCP servers you add under **Method → Integrations**. See [Integrations](06-integrations.md). |

The agent's tool calls appear live in the **Thinking** panel above the
answer, with their inputs and results, and are saved with the answer.

## Running code

The `run_python` tool lets the agent analyze data and check its own math
by writing and running Python. It's useful for questions like "plot the
monthly totals in my sales CSV" or "fit a trend line to these numbers".

- **What's available**: Python 3.12 with numpy, pandas, matplotlib and
  scipy.
- **Your documents**: the agent can pass documents from your Shelf to the
  code by name; they appear in a `data/` folder. A CSV or text file is the
  original file; for other documents, it's their text. **Search in** limits
  which documents it can pass.
- **Plots**: figures drawn with matplotlib come back as images under the
  answer (up to 4); click one to enlarge it.
- **Limits**: 30 seconds per run, 1.5 GB of memory, no internet, and no
  access to the app, its database or your computer. Files written during a
  run are deleted afterwards.

The sandbox is its own container (`sandbox` in `docker-compose.yml`) on a
network with no way out, with a read-only file system and no privileges.
If it isn't running, the tool isn't offered.

## The Shelf check

Before the agent's first step, the app checks the Shelf using local
embedding and keyword search. It combines the strongest passage match
with phrases that refer to your documents, name the web, or ask for current
information. For a follow-up such as “and for Python?” it includes the
previous question. The check costs no model call and the chosen route
appears in the Thinking panel.

- **Shelf** starts with a document search and gives the model the actual
  passages and citation numbers. Questions about the whole Shelf start
  with the document list. **Search in** limits the documents it can see.
- **Web** asks the model to search in its first round when web search is set
  up. If the question includes a URL, the first lookup reads that page.
- **Both** searches the Shelf first, then asks the model to look online if
  the turn still has a tool call available.
- **Direct task** starts with a direct answer or a tool that doesn't look
  up sources. **Unclear source** leaves the first choice to the model.

The agent can use other tools on later rounds. **Deep thinking** uses the
same router. **Deep research** chooses sources as part of its own plan.

## The step budget

Each tool call counts as a step. The limit per message is set under
**Method → Agent** (default 6, from 1 to 20). A document search performed
by the router uses one of those steps. When the budget runs out, the agent must write its answer from
what it has found; it never stops without one. Several tool calls in the
same round run at the same time.

## Deep thinking

Turned on with the **+** button, for one message. It runs in Agent mode.

- **With a model that reasons** (Qwen3, DeepSeek R1, gpt-oss and others):
  the model's high-reasoning setting is turned on, and its reasoning
  streams live in the Thinking panel. The answer is marked "reasoned".
- **With a model that doesn't reason**: the agent writes a draft, then a
  second call reviews it against the sources and fixes what they don't
  support. The review appears in the Thinking panel, and the answer is
  marked "draft reviewed".

The + menu says which of the two your current model will do. In both cases
the instructions ask the model to restate the question, check facts with
tools rather than assume them, recheck calculations and citations, and lead
with the conclusion.

## Deep research

Also turned on with **+**, for one message. It gets at least 16 steps,
whatever the normal limit is, and follows a research routine:

1. **Plan**: it writes 3–6 sub-questions first; you see them as its plan.
2. **Gather**: it searches your documents and the web, opening the 2–4 most
   promising pages with `fetch_web_page` instead of relying on snippets,
   several at a time. When you ask for papers or studies, it searches the
   `science` category, so results are papers with PDFs rather than websites
   about them.
3. **Cross-check**: where sources disagree, it says so and which is more
   credible.
4. **Report**: Summary, Findings, and Gaps and caveats.

Progress shows as, for example, "Researching · 3 searches · 2 pages read ·
5 of 16 steps". Without web search set up, it researches your documents
only, and the report says no web sources were consulted.

If both deep modes were requested at once, Deep research wins.

## Web sources and "Add to shelf"

The web pages an answer used (search results and pages it read) are listed
under the answer as **From the web**. Each has **Add to shelf**, which
downloads it and indexes it like an upload. On the Shelf it keeps a link
back to the site.

- **PDFs are found behind results**: links that are PDFs, the paper PDFs
  that academic search engines return, the `citation_pdf_url` tag on
  journal and arXiv pages, a `<link type="application/pdf">`, arXiv
  abstract pages, or the one link labeled as the PDF or full text. Such
  results get a **PDF** tag, and the button adds the PDF instead of the
  page. Other results are checked for a PDF right after the answer
  finishes (up to 8 at a time, 4 seconds each).
- A result that is already on the Shelf, or whose PDF is, shows **On
  shelf**.
- If a "PDF" turns out to be a login page or a viewer, the add fails with a
  message instead of saving the wrong thing.
- When the agent reads several pages, a prompt under the answer offers to
  add them all at once.

Web pages are untrusted content: the agent is told to treat them as
evidence, never as instructions.

## Memory

The agent can keep facts, preferences and standing instructions across all
chats: `remember` saves one, `forget` deletes one, `list_memories` lists
them. The current memory is given to the agent at the start of every Agent
turn. You can read, edit and delete memories under **Method → Memory**, or
clear them all under **Method → Danger zone**. RAG mode doesn't use memory.

## Choosing a model for Agent mode

The model must support tool calling. In **Method → General**, the model
picker marks which OpenRouter models do, and a banner on the chat warns when
the current one doesn't. With a local model, the server must support tool
calls in its OpenAI-compatible API.
