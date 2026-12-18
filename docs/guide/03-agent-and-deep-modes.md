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
| `run_python` | Runs Python code in a locked-down sandbox and returns its output and any plots. It can load Shelf documents and files attached to the chat (the original file, whole). See [Running code](#running-code). Only offered when the sandbox is running. |
| `search_attached_files` | Searches the files attached to the chat for passages, when one was too long to send whole. Only offered in a chat with attached files. |
| `current_datetime` | The current date and time in any time zone. |
| `add_to_shelf` | Adds a public web page or online file (PDF, DOCX, XLSX, TXT, MD, CSV) to the Shelf, when you ask it to save something. It always asks first: an approval card shows the address, and nothing is downloaded until you approve. It works like the **Add to shelf** button (see [Web sources](#web-sources-and-add-to-shelf)). |
| `remember`, `list_memories`, `forget` | Memory that lasts across chats (see below). |
| Your tools | HTTP APIs and MCP servers you add under **Method → Integrations**. See [Integrations](06-integrations.md). |
| `load_tools` | Only when your tools are too large to send whole: loads tools from the tool catalog by name (see [What the agent knows](#what-the-agent-knows-on-every-turn)). |

### Following the agent while it works

An agent answer reads in the order it happened:

- **What the agent says between steps** ("I'll look up the airport codes
  first") stays in the answer, in normal text, where it said it.
- **Each round of activity** between those words is a small panel:
  tool calls with their inputs and results, the model's reasoning, and the
  app's own notes (the Shelf check, loaded tools, failure diagnoses). Once
  the round ends, the panel collapses to one line, such as "Used search
  flights and resolve geography · 1 failed". Click it to see everything.
- **While the agent works**, the latest panel shows a status line instead
  of raw reasoning: a playful verb that changes every few seconds
  ("Pondering…", "Reading-Rooming…"), what's actually happening ("Asking
  lastminute-com: search flights", "Leafing through the Shelf") and how long
  that step has taken. The reasoning streams inside the panel, one click
  away. Waits (rate limits, compaction) are shown plainly, in red.

Everything is saved with the answer, so a reopened chat looks the same.
Chats from before this layout show all their steps in one panel.

### When a tool call fails

A failed call comes back to the agent with a short diagnosis of whose
fault it probably was, worked out by the app from the error and the tool's
own parameter list, with no extra model call. It's also shown in the
activity panel.

| Diagnosis | When | What the agent is told |
|---|---|---|
| **Wrong arguments** | The error names a parameter ("Invalid start_date"), or the arguments break the tool's schema: a missing required value, a value not in the allowed list, a wrong type | Fix those arguments and call once more, not the same call again |
| **The tool's side** | Timeouts, rate limits, server errors, no connection | Retry once at most, then answer from other sources and say the tool is unavailable |
| **Unclear** | Anything else, such as "returned nothing" | Check the code-like values first (an airport code like "TUR"), with the server's lookup tools if it has any, before telling you nothing exists |

Some MCP servers report a failure inside a normal reply
(`{"success": false, …}`); those count as failures too.

### Codes and IDs

In results, codes are shown as the tool gives them: the agent is told not
to expand a code into a name from memory (a small model called Ryanair's
`FR` "Air France").

Some tools take codes rather than names: lastminute.com's flight search
wants IATA airport codes (TRN for Turin, CTA for Catania). A small local
model tends to guess them from memory, and guesses wrong often enough
(TXL, CTN and CAT all appeared in tests). The app reads each tool's
description to find:

- **parameters described as codes or IDs**, such as "departure / arrival:
  IATA city or airport code";
- **the server's lookup tool for them**: the one the description names
  ("destination ID from resolve_destination_id"), or else the one whose own
  description fits best (`resolve_geography`, "place name or airport code",
  for airports). An ID taken from an earlier result, such as a cart ID,
  isn't looked up.

When a request loads such a tool, its lookup tool is loaded with it, and the
agent is told to look codes up from your own words instead of guessing,
unless you wrote the code yourself. If a call with a code-like value still
fails, the next round must call that lookup tool before anything else, once
per turn.

The agent is also told to set only the parameters a request needs, and to
leave optional filters (price limits, baggage, times, airlines) unset
unless you asked for them, since each one hides results. In one test, an
unrequested "cabin bag included" filter hid the 8 cheapest of 12 flights.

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
- **Attached files**: files attached to the chat (see
  [Files in a question](02-chat.md#files-in-a-question)) can be passed by
  name too, as the original file: a whole CSV or Excel workbook, even when
  only part of its text fit in the conversation. The agent is told which
  files the chat has.
- **Plots**: figures drawn with matplotlib come back as images under the
  answer (up to 4); click one to enlarge it.
- **Limits**: 30 seconds per run, 1.5 GB of memory, no internet, and no
  access to the app, its database or your computer. Files written during a
  run are deleted afterwards.

The sandbox is its own container (`sandbox` in `docker-compose.yml`) on a
network with no way out, with a read-only file system and no privileges.
If it isn't running, the tool isn't offered.

## What the agent knows on every turn

Before its first step, the agent's instructions include:

- **Today's date and time**, in your browser's time zone, so "tomorrow" or
  "next week" become real dates. Without it a model falls back on a date
  from its training data.
- **What's on the Shelf**: how many documents there are and their names,
  as many as fit. Names only, never their content: the agent still
  searches before quoting anything.
- **Your memory** (see [Memory](#memory)).
- **A tool catalog**, when your HTTP and MCP tools are too large to send
  whole on every round (above about 1,500 tokens together; one travel MCP
  server is 16,000). The catalog gives each tool's name and one-line
  summary, grouped by server. Only *loaded* tools are sent in full:
  - The tools your request clearly matches are loaded before the first
    step, by comparing it with each tool's name and description, locally,
    with no model call. "Add a checked bag to my booking" loads the bag
    tools; "what's 17% of 2340" loads none.
  - If your message isn't in English and the tools are, it's translated to
    English for this match only, with one short call to your model. The
    conversation keeps your words, and the answer comes in your language.
  - The agent can load any other catalog tool itself with `load_tools`,
    which costs one round.
  - Loaded tools get at most a quarter of the model's window. The best
    match stays whole; others are shortened (keeping the lines that
    explain their parameters) or left out. The activity panel says what
    was loaded, and what was shortened.

## The Shelf check

Before the agent's first step, the app checks the Shelf using local
embedding and keyword search. It combines the strongest passage match
with phrases that refer to your documents, name the web, or ask for current
information. For a follow-up such as “and for Python?” it includes the
previous question. The check costs no model call and the chosen route
appears in the activity panel.

- **Shelf** starts with a document search and gives the model the actual
  passages and citation numbers. Questions about the whole Shelf start
  with the document list. **Search in** limits the documents it can see.
- **Web** asks the model to search in its first round when web search is set
  up. If the question includes a URL, the first lookup reads that page.
- **Both** searches the Shelf first, then asks the model to look online if
  the turn still has a tool call available.
- **Direct task** starts with a direct answer or a tool that doesn't look
  up sources. **Unclear source** leaves the first choice to the model.
- **Matching tools**: when tools were loaded because the request matches
  them, the agent starts with those rather than a web search the request
  only seemed to need ("flight prices to Paris in May" sounds current, but
  a flight search tool answers it better), or a Shelf search that only a
  similar-looking passage suggested. Asking about your documents, or
  selecting some, still starts with the Shelf.
- With a tool catalog, a request that only *sounds* current isn't forced
  to the web when a catalog tool comes close to matching it: the agent
  chooses, since that tool may fit better. The same goes for a request in
  another language that couldn't be translated for matching. When no
  catalog tool comes close ("weather in Catania this weekend" against flight
  tools), the web search stays. "Search online…" and links always go to the
  web first.

The agent can use other tools on later rounds. **Deep thinking** uses the
same router. **Deep research** chooses sources as part of its own plan.

## The step budget

Each tool call counts as a step. The limit per message is set under
**Method → Agent** (default 6, from 1 to 20). A document search performed
by the router uses one of those steps. When the budget runs out, the agent must write its answer from
what it has found; it never stops without one. Several tool calls in the
same round run at the same time.

## Deep thinking

Turned on with **Tools → Deep modes**, for one message. It runs in Agent mode.

- **With a model that reasons** (Qwen3, DeepSeek R1, gpt-oss and others):
  the model's high-reasoning setting is turned on, and its reasoning
  streams live in the activity panel. The answer is marked "reasoned".
- **With a model that doesn't reason**: the agent writes a draft, then a
  second call reviews it against the sources and fixes what they don't
  support. The review appears in the activity panel, and the answer is
  marked "draft reviewed".

The + menu says which of the two your current model will do. In both cases
the instructions ask the model to restate the question, check facts with
tools rather than assume them, recheck calculations and citations, and lead
with the conclusion.

## Deep research

Also turned on with **Tools → Deep modes**, for one message. It gets at least 16 steps,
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
- You can also ask the agent to do it ("save that paper to my Shelf"). It
  calls `add_to_shelf`, which waits for your approval like an MCP action
  that changes something.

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
