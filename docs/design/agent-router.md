# Agent router: choosing where to look before answering

**Status:** implemented in the worktree. Live rollout gates are pending.
**Measured:** December 12–13, 2026.
**Audience:** whoever implements or reviews the change in this repository.

## Summary

In Agent mode, the model decides by itself whether to search the documents,
search the web or answer directly. With the local model (Qwen3 8B) it often
decides wrongly, and always in the same way: **it skips the lookup**. On 42
test questions that the Shelf can answer, it skipped the search on 20.

The proposal is a router that runs before the agent's first step:

- It picks a route (**documents**, **web**, **both** or **none**) from the
  similarity score the Shelf check already computes, plus a few word
  patterns. It makes no model call.
- For documents, the app runs the first search itself and hands the agent
  the passages. For the web, the agent's first step must be a web search.
- When the signals aren't clear, the agent decides, as it does today.
- All tools stay available after the first step, so a wrong route costs a
  step, not the answer.

| First step, 116 test questions | Today | With the router |
|---|---|---|
| Exactly the right source | 76 (66%) | **108 (93%)** |
| A right source, counting one of two as right | 92 (79%) | **110 (95%)** |
| Document questions that searched the documents | 22 of 42 | **39 of 42** |
| Questions needing both that were sent to both | 0 of 17 | **15 of 17** |
| Lookups on questions that need none | 0 of 30 | 1 of 30 |

The router column is simulated: its rules were applied to recorded scores
and to the agent's recorded first steps. The implementation replay after
the known-pattern fixes is recorded in the [benchmark guide](../guide/11-benchmarks.md#agent-source-routing).

Two ideas were tested and **left out**: a separate model call that
classifies the question, and "intents" (example questions) stored for each
document. [Alternatives](#alternatives-considered) says why.

## The problem

### What happens today

`runAgentTurn` in `lib/agent/loop.ts` runs the Shelf check
(`lib/rag/shelf-lookup.ts`): a local search that finds the closest
documents. Their names, a one-line description and a 120–180 character
snippet go in the system prompt as a hint. The model then chooses its first
step.

### What goes wrong

**1. It answers without looking.** All 24 wrong first steps were the model
calling no tool when it should have. It never made a lookup it didn't need.
So the fix is to make it look more, not to restrain it.

**2. It treats the hint as the evidence.** The prompt says the snippet is
"not evidence", but the small model reads it, doesn't find the answer in
it, and tells the user the documents don't have it. Three examples, with
the same question asked again after giving the model the top five passages:

| Question | Today | With the passages handed over |
|---|---|---|
| How many policy deployments does BREMEN need? | "The provided documents do not specify" | 5–10 deployments |
| How many Atari games was the multi-game transformer trained on? | "do not explicitly state the number" | 41 games |
| How much does loop closure improve average ATE on KITTI? | "does not explicitly quantify the improvement" | from 143.45 to 75.01, a 48% drop |

The figures on the right were checked against the stored text. This is the
most damaging failure: the user is told, with a citation, that their own
documents don't contain something they do.

**3. It never plans for both sources.** "Are there newer methods than the
ones in my survey?" needs the survey and the web. The first step was never
both, on any of the 17 such questions.

## How it was measured

- **Model:** Qwen3 8B (Q4_K_M) in Local AI Lab, 12K context, on an RTX 4050
  Laptop GPU with 6 GB.
- **Library:** 46 documents, about 7,300 passages.
- **Questions:** 116, each labeled by hand with the right source: 42
  documents, 27 web, 17 both, 30 none. Some were real past questions; some
  are in Italian; 8 are follow-ups that depend on the previous exchange.
- **Two sets:** the rules and the threshold were tuned on the first 70 only.
  They were then frozen and run on 46 new ones.
- **The agent's first step** was recorded with its real prompt, tool
  definitions and Shelf check. No tool was run.

| | Tuning set (70) | Held-out set (46) |
|---|---|---|
| Today, exactly right | 48 | 28 |
| With the router, exactly right | 65 | 43 |
| Today, a right source | 58 | 34 |
| With the router, a right source | 66 | 44 |

### What limits these numbers

- The same author wrote the questions, the labels and the rules, so the
  word patterns probably fit these questions better than they will fit
  real ones. Expect less than 95% in use.
- One run per question. The model varies: of ten questions asked a second
  time, some it had skipped were searched.
- Two of the 20 skipped document questions hit the test's 1,500-token limit
  while still reasoning, so they may not have been real skips.
- The comparison of answers covered ten questions and used the top five
  passages without reranking.
- Only the local model was tested. A strong cloud model probably chooses
  better already and would gain less.

## The design

```mermaid
flowchart TD
  Q[Question] --> S[Shelf check<br/>local search, no model call]
  S --> R{Router}
  R -->|documents| D[App runs search_documents<br/>and hands over the passages]
  R -->|web| W[First step must be web_search]
  R -->|both| B[App searches the documents,<br/>then first step must be web_search]
  R -->|none or unsure| A[Agent chooses freely]
  D --> L[Agent loop, all tools available]
  W --> L
  B --> L
  A --> L
  L --> Ans[Answer]
```

### How the route is chosen

Four signals, all computed in the app:

| Signal | Meaning | Examples |
|---|---|---|
| `task` | The message opens with work on given text, or small talk | "translate", "fix the grammar", "thanks", "scrivi" |
| `docRef` | It mentions the user's documents or this app | "my survey", "this paper", "in this app" |
| `online` | It asks to look online, or needs current facts | "search the web", "latest", "price", "oggi" |
| `similar` | The best passage's similarity is at or above the threshold | 0.879 after the observation pilot |

Applied in this order, first match wins:

1. `task`, and the message mentions neither documents nor the web → **none**
2. `docRef` and `online` → **both**
3. An explicit request to look online → **web**
4. Needs current facts → **both** if similarity is at least threshold +
   0.03, otherwise **web**
5. `docRef` or `similar` → **documents**
6. Otherwise → **unsure**: the agent decides

In the test, 103 of 116 questions were decided by the router and 13 were
left to the agent. Three of the 103 were sent to a wrong source.

**Cases set before these rules:**

- The user limited the question with "Search in" → at least **documents**,
  unless it's a `task`.
- No searchable documents → never documents.
- Web search isn't configured → **web** becomes unsure, **both** becomes
  documents.
- Deep research → no router. It already plans its own sources.
- Deep thinking → the router runs as usual.

**Follow-ups.** "And for Python?" means nothing alone, so the similarity
search and the patterns use it together with the previous question. The
`task` test uses only the new message, so "translate that into Italian"
stays a task.

A message counts as a follow-up when there is a previous question and it:

- opens with "and", "what about", "e", "e per", or similar;
- refers back with "it", "that", "those", "them", "one", "quello" or
  similar;
- or has three words or fewer ("retry", "look for more").

Length alone isn't enough: "What is the capital of France?" is short but
stands alone, and joining it to a question about a paper would send it to
the documents. In the test, follow-ups were marked by hand, so **this
detection is new and needs its own test questions**.

### Why hand over passages, not just a stronger hint

A hint is what exists today, and the model ignores it or mistakes it for
the evidence. Running the search removes the choice for the cases where the
signal is clear. It also removes a model round: a first step took a median
of 18 seconds, and the search took about 0.1 seconds without reranking.
Questions where the agent would have searched anyway get faster. Questions
it would have skipped take about as long as now, with a better answer.

The cost is context: the prompt grew by 1,300 to 1,900 tokens in the test.
That's what the search would have added anyway, and matters only when the
router is wrong.

## What to change

### 1. `lib/agent/route.ts` (new)

A pure function, so it can be tested without a model or a database:

```ts
export type Route = "docs" | "web" | "both" | "none" | "unsure";

export type RouteInput = {
  query: string;
  previousQuestion: string | null;
  /** Best cosine similarity from the Shelf check, or null if it failed. */
  topSimilarity: number | null;
  hasDocuments: boolean;
  scoped: boolean;        // "Search in" is limiting the documents
  webAvailable: boolean;
};

export type RouteDecision = {
  route: Route;
  /** Shown in the Thinking panel. */
  reason: string;
  signals: { task: boolean; docRef: boolean; online: boolean; similar: boolean };
  topSimilarity: number | null;
};

export function chooseRoute(input: RouteInput): RouteDecision;

/** The text to search and match with: the previous question is added to a short follow-up. */
export function routingText(query: string, previousQuestion: string | null): string;
```

If `topSimilarity` is null, rules 4 and 5 use only the patterns. A failure
must never block the turn.

The patterns as tested are in the [appendix](#appendix-the-patterns-as-tested).
The threshold belongs in a table keyed by embedding model, not in a bare
constant, because it only holds for that model:

```ts
const SIMILARITY_THRESHOLD: Record<string, number> = {
  "Xenova/multilingual-e5-small": 0.879,
};
```

A model with no entry gets no `similar` signal: the router then works from
the patterns alone.

### 2. `lib/rag/shelf-lookup.ts`

- **Return `topSimilarity`:** the highest `similarity` among the chunks it
  already retrieves. No extra query.
- **Take the routing text**, so a follow-up is searched with its previous
  question. Today it searches "and the second one?" literally.
- **Remove the passage snippets from the prompt text.** Keep the document
  names and descriptions. The snippets are what the model mistakes for
  evidence, and when the route is documents the real passages follow. The
  Thinking panel doesn't show them, so nothing changes for the user.

### 3. `lib/agent/loop.ts`

**Choose the route** after the Shelf check, and add its `reason` as a
`message` step, so it shows in the Thinking panel with no interface change.

**Documents and both: run the search.** After `toolMap` is built, call the
existing `search_documents` executor and add the exchange to the messages:

```ts
const prefetched: any[] = [];
if (decision.route === "docs" || decision.route === "both") {
  const input = { query: searchText };
  const output = await toolMap.search_documents.execute(input);
  prefetched.push(
    { role: "assistant", content: [{ type: "tool-call", toolCallId: "router-1", toolName: "search_documents", input }] },
    { role: "tool", content: [{ type: "tool-result", toolCallId: "router-1", toolName: "search_documents", output: { type: "json", value: output } }] },
  );
}
// messages: [...history, user question, ...prefetched]
```

Going through the executor matters. It already numbers the sources for
citations, sends them to the page, records the step, counts it in the
budget, caps its size for the model's window, and reuses the result if the
agent repeats the search. A direct call to `retrieveChunks` would need all
of that again.

Check the message shape against the installed AI SDK (7.0.95) when
building. The test sent the equivalent messages straight to llama.cpp,
which accepted them.

**Overview questions.** "What do my documents cover?" is badly served by
passages. If `isOverviewQuestion` matches, run `list_documents` instead.

**Web and both: require a web search first.** In `prepareStep`, on the
first round only:

```ts
if (stepNumber === 0 && (decision.route === "web" || decision.route === "both")) {
  return { activeTools: ["web_search"], toolChoice: "required", ...(trimmed && { messages: trimmed }) };
}
```

The model still writes the search query, which it does well. With
llama.cpp this worked on 3 of 3 questions, in 8–10 seconds. Naming the tool
in `toolChoice` while offering all of them also worked, but took 14–16
seconds, so limiting `activeTools` is better.

Order matters: the budget check must come first, because with a budget of
one step, **both** has already used it.

If the message contains a web address, require `fetch_web_page` instead.

**If a provider rejects `toolChoice: "required"`,** which some free
OpenRouter models may do, run the turn once more without it. Only do so if
nothing has been streamed yet.

### 4. `lib/agent/tools.ts`

`search_documents` still gathers 12 candidates before ranking. RAG mode was
raised to 24 after the passages were made smaller, which brought its top-5
score from 80% to 88%. Use 24 here too, from one shared constant.

### 5. Recording the decision

Save the decision in the existing `agent_options` column of
`chat_messages` (it's JSON, so **no migration is needed**):

```json
{ "deepThinking": false, "deepResearch": false, "route": { "route": "docs", "topSimilarity": 0.894, "followed": true } }
```

`followed` says whether the agent used another source afterwards: `false`
means the route was probably wrong. This gives real examples to check the
rules against later, stored only in the user's database.

### 6. A switch

`AGENT_ROUTER=off` in the environment returns to today's behavior, for
comparison and as a way out. Document it in the README's environment table.

### 7. `scripts/eval-routing.ts` (new) and `npm run eval:routing`

It should read labeled questions from `eval/routing.json` and report the
three things below. Add that file to `.gitignore`, like the other evaluation
questions, since it describes the user's documents.

- the router alone: right, wrong and unsure per route. Takes seconds;
- with `--agent`: the model's actual first step, with and without the
  router. Takes about 20 seconds per question on the test laptop;
- with `--threshold`: the result at several thresholds, to choose one.

### 8. Tests

`tests/route.test.ts`, for the pure function:

- each rule, in English and Italian;
- every special case: no documents, no web search, "Search in", failed
  Shelf check;
- follow-ups: "and for Python?" inherits, "translate that" doesn't;
- the known mistakes [below](#known-mistakes).

`tests/agent-loop.test.ts`, with the mock model it already uses:

- documents: passages are in the first request, sources are numbered from
  1, and the search counts as one step;
- web: the first request offers only `web_search` and requires it, and the
  second offers everything;
- both, with a budget of one step: it ends with an answer;
- unsure, and `AGENT_ROUTER=off`: the first request is the same as today's;
- the search fails: the turn continues.

### 9. The guide

Update "The Shelf check" in `docs/guide/03-agent-and-deep-modes.md`, and
add the results to `docs/guide/11-benchmarks.md`. Those files are loaded on
the Shelf, so the agent can explain its own routing.

## Known mistakes

From the test, to fix or accept:

| Question | Route chosen | Why | What to do |
|---|---|---|---|
| "Rewrite this sentence more politely: send me the file now" | documents | "this … file" looks like a document reference | Let `task` win when the message carries its own text after a colon |
| "Find the official documentation page for PostgreSQL logical replication" | documents | Just over the threshold (0.861), probably because the app's own guide covers PostgreSQL | Add "official documentation" and "documentation page" to `online` |
| "Has anyone beaten the scores in my … paper?" | documents | Nothing says it needs current facts | Accept: the agent can still search the web |
| "retry", after a search for "the latest computer vision research papers" | both | "the … papers" looks like a document reference | Drop "the" from `docRef` when the same phrase has a current-facts word |

Real use will show others. Add each to the labeled questions before
changing a pattern, so that a fix doesn't break something else unnoticed.

## Extension tools: catalog, intent and load_tools (policies 7 and 8)

**Added:** December 16, 2026.

MCP servers made the agent's requests too large: lastminute.com's 23
tools are about 16,000 tokens of definitions, re-sent every round. With
the local model's 8–12K window, the request was full before the
conversation started, and no tool could be called.

- **Catalog.** When extension tools (MCP and custom) total more than about
  1,500 tokens, the system prompt lists every tool's name and first
  sentence instead (`lib/agent/tool-catalog.ts`), and only loaded tools
  are sent (`activeTools` per round). The prompt also names the Shelf's
  documents (`shelfCatalog`), names only, so the hint can't be mistaken
  for evidence.
- **Intent preload.** No model call, for the reason in
  [Alternatives](#a-model-call-that-classifies-the-question-first). Each
  tool's name and first sentence are embedded. A tool's score is how many
  standard deviations closer the request is than 20 unrelated background
  requests are (without that correction, the 6,000-character hotel
  search came first for "what's 17% of 2340"). A word from the tool's
  name adds 1, and the server's name adds 1.5. Preloaded: a score of 3,
  or 1.5 with a word match, and within 1.5 of the best (at most 4). Not
  preloaded when the router says the question is about the user's
  documents, unless the server is named.
- **Fitting.** Loaded tools are taken best match first: each whole if it
  fits, else shortened, else left out. Shortening keeps a description's
  opening and its lines that name a parameter (`compactDescription`). The
  first version cut every description to 400 characters, which lost
  search_flights' "end_date: … for a return trip, empty for one way", and
  the model searched a round trip when asked for flights "next week".
- **Today's date.** The prompt states the date and time in the browser's
  time zone (`lib/agent/today.ts`). Without it, the model used a date from
  its training data (2023-10-26) for "next week".
- **Failure diagnosis.** A failed call's result carries `diagnosis`:
  `arguments`, `tool` or `unclear`, the arguments to check, and the
  server's lookup tools (`lib/agent/tool-failure.ts`). Found live: asked
  for flights from "TUR" (Turin is TRN), lastminute.com answered "HTTP
  422: … returned nothing", and the model told the user there were no
  flights. With TRN the same search returns 21.
- **load_tools.** Loads any catalog tool by name for the next round.
  Earlier loads that weren't called may be unloaded to stay within a
  quarter of the window.
- **Route.** With tools preloaded, a "web" route that came only from
  current-sounding words (not "online" or a URL), or an "unsure" one,
  becomes "none": the first step may use the loaded tools but not a
  lookup. Hence policy version 7.
- **Policy 8: the agent chooses when there's a catalog.** Without a
  preloaded match, a "web" route that came only from current-sounding
  words becomes "unsure": the first step isn't forced to be a web search,
  since a catalog tool may fit better. Explicit web requests and URLs are
  still forced.
- **Policy 10: matching tools before a passage-only Shelf route.** With
  matching tools loaded, a "docs" or "both" route that came only from a
  close passage (not a mention of documents, selected documents, or a
  document discussion going on) also starts with the tools. Found when
  the benchmark guide on the Shelf, which describes the Turin to Catania
  flight tests, sent "Cerca voli da Torino a Catania…" to the Shelf, and
  the agent answered from the guide instead of searching flights.
- **Word matching** also counts two long words with the same first seven
  letters ("compliant" and the `compliance` in a tool's name), so "Is the
  PIC18F47Q10 RoHS compliant?" loads Microchip's compliance tool.
- **Codes and IDs** (`codeParameters`, `lookupToolForParams` in
  `lib/agent/tool-failure.ts`). In Langfuse traces of the agent task suite,
  Qwen3 8B guessed Turin and Catania's airport codes wrong on 5 of about
  15 flight searches (TXL, CTN, CAT, "Turin", a region ID), and after a
  failure sometimes picked `resolve_destination_id` (hotel IDs) over
  `resolve_geography` (airports), or gave up. A matched tool with required
  parameters described as codes now brings its lookup tool, with a prompt
  line to use it; after a failed call with a code-like value, the next
  round offers only that lookup tool, with `toolChoice: "required"`, once
  per lookup tool per turn. The lookup is the one the parameter's
  description names; with none named, it must share at least two words
  with the parameter's description, and more than the next candidate
  (three against two for `resolve_geography` over `resolve_destination_id`).
- **A tool's name passed as a value.** Qwen3 8B once called
  `search_documents` with `documents: ["microchip__search_product_compliance_info"]`.
  The failure diagnosis now says to call that tool instead, and loads it.
- **Policy 9: only when a catalog tool may fit.** Policy 8 left every such
  request to the model. In the agent task suite (December 17, 2026),
  Qwen3 8B then answered "What's the weather forecast for Catania this
  weekend?" with "I don't have access to real-time weather", with no
  search. Now the web search stays forced unless a catalog tool nearly
  matches (`hasNearMatch`: a word from its name, or a score of at least
  1.2, against 3 to preload it) or the request is in another language and
  couldn't be translated, so nothing could be matched. On the 29 real
  tools, the weather question's closest tool scored -0.23 and "latest
  stable version of Node.js" 0.96; flight and hotel requests match a word.
- **Translation.** Tool texts are usually English. When the catalog is in
  use and the request looks non-English (`looksNonEnglish`: a non-English
  function word and no English one, or accented letters), it's translated
  with one short call to the configured model, thinking off, with a
  limit of 20 seconds on OpenRouter and 45 seconds on a local model, and
  one retry (`lib/agent/translate.ts`). The local limit was 20 seconds,
  with no retry, until both Italian cases in the agent task suite timed
  out: a local server busy with other work took 50 seconds to answer a
  61-token translation. A reply that's empty or far too long counts as a
  failure, and the log says which. The translation is used only to match
  tools and as a hint in the prompt; the conversation keeps the user's
  words, and the prompt asks for the answer in their language. If the
  call fails, the original text is matched, and a web search the request
  only implies is left to the agent (policy 9).

Measured on the real lastminute.com and Microchip tools (29 tools), with
22 requests: no tool preloaded for any of the 11 requests that need none
(documents, arithmetic, translation, news, time). Clear requests ("add a
checked bag", "flight prices from Rome to Paris", "RoHS compliance of
dsPIC33") preload the right tools. Missed before translation, and left to load_tools: requests in Italian
("voli da Catania a Milano"), and part numbers the tool texts don't
mention ("is the PIC18F47Q10 in stock?"). These are 22
hand-written requests, not a benchmark.

## Alternatives considered

### A model call that classifies the question first

This is the most common design, and it was **worse than having no router**.
Qwen3 8B, asked for one word with reasoning off:

| On the 70 tuning questions | A right source | Time |
|---|---|---|
| Today's agent | 58 | – |
| Classifier that sees every document's name and topics | 43 | 0.1 s |
| Classifier that sees the closest documents and questions | 51 | 0.3 s |
| **The proposed router** | **66** | none added |

It answered "none" for questions like "Who won the last Formula 1 race?".
Without reasoning, a small model judges whether it *could* answer, not
whether its answer would be current. With reasoning on it would take about
as long as the step it's meant to save. A larger model would do better, but
the router must work with the local one.

### Intents: example questions stored for each document

The idea: when a document is added, the model writes questions it answers,
and new questions are compared with those. It was tested with 460 questions
for the 46 documents, about 6 seconds per document to write.

It works, but **no better than what the app already has**:

| Signal used by the router | Exactly right, of 116 | A right source |
|---|---|---|
| Passage similarity, already computed | 108 | 110 |
| Intent similarity | 109 | 111 |
| Neither, only the patterns | 96 | 98 |

One question of difference doesn't justify a new table, a new background
job, and a model call for every document. The two signals do make different
mistakes, so intents are the first thing to try if real use shows that too
many document questions end up "unsure".

### Training a classifier

There are about 117 past agent questions, with no labels. A trained
classifier would also need training again whenever documents are added or
removed, while similarity follows the library by itself.

### Always searching the documents first

Simple, and it fixes the main failure. But it adds about 1,500 tokens to
every question, including "thanks", and does nothing for web or both. The
router does it only when the signal is there.

### Only improving the instructions

The prompt already tells the model to check the documents "proactively" and
says that the hint is "not evidence". It skipped 20 of 42 anyway.

## Risks

| Risk | What limits it |
|---|---|
| The threshold stops fitting as the library grows, because more passages mean a higher best score by chance | Check it with `eval:routing -- --threshold` after large additions. The result barely changed between 0.855 and 0.865 |
| Another embedding model, or `PASSAGE_CONTEXT`, changes all the scores | Thresholds are kept per model. `PASSAGE_CONTEXT` is off by default; turning it on needs a new threshold |
| Patterns cover only English and Italian | Other languages still get the similarity signal, and otherwise behave as today |
| A wrong web route sends a private question to the search engine | The web is required only for an explicit request or a need for current facts. The agent can already search the web on its own, so this isn't new, but it becomes more likely |
| Irrelevant passages mislead the model | They carry their document names, and the prompt should say "if these don't answer the question, look elsewhere or say so" |

## Order of work

Each step is useful alone and can be released separately.

1. **Evaluation first** (change 7). Without it, nothing below can be
   judged.
2. **Quick fixes**: remove the snippets from the hint, and use 24
   candidates (changes 2 and 4). Measure them alone: they may recover part
   of the gain.
3. **The router, recording only** (changes 1 and 5). It decides and saves
   its choice, but changes nothing. A week of real questions shows whether
   it holds up outside the test.
4. **Documents route** (change 3). The largest gain.
5. **Web and both routes** (change 3).
6. **Guide and benchmarks** (change 9).

### Implementation review

- **Keep the deterministic router and use real passages.** Reusing the
  Shelf score avoids another model round. Prefetching through the existing
  tool executor protects scope, citation numbering, the step cap, and
  context trimming. The separate classifier performed worse in the
  recorded experiment, and generated intents improved one answer.
- **Raise the initial cutoff after the real pilot.** At 0.859, general
  questions often matched a technical passage even when the user hadn't
  asked to consult it. The revised 0.879 cutoff leaves those decisions to
  the model more often. Recent explicit document context can lower the
  bar by 0.02. A topically connected follow-up to a scoped question can
  also continue the document lookup without carrying over the scope.
  Similarity stays disabled for uncalibrated models and contextual
  embeddings.
- **Separate source intent from attached material and previous topics.**
  Choose the source from the user's text. An image description can help
  identify relevant passages, while an attached image cannot inherit a
  lookup from the previous question. Inherit web intent only on questions
  that continue the lookup. Treat prompt-writing requests and notices
  about available tools as tasks the agent can handle directly.
- **Use the model to write the web query.** Restrict its first tool,
  require that choice, and tell it to leave private names and passages out
  of the query. In the first live comparison, Qwen3 answered from the
  prefetched passages and skipped the required web call. The app now
  inserts those passages after the web lookup, when the model can
  synthesize both sources. A provider that rejects the constraint can
  retry once before model output is shown, reusing the prefetched documents.
  If the model accepts the constraint but answers without a tool, the app
  can run the lookup from an explicit URL or a short standalone question.
  The fallback excludes history, document passages, and questions detected
  as private or containing pasted material.
- **Measure decisions and outcomes.** `AGENT_ROUTER=observe` records the
  proposed route alongside the actual first source without enforcing it.
  Active routing records the same fields. Label those real answers by
  assistant `messageId` and run `npm run eval:routing -- --observed` to
  compare source accuracy and median finished-answer latency. The report
  uses the first round for source accuracy and all tool calls in a turn to
  count unnecessary and missed lookups. The replay cannot establish those
  live measures.

### When to call it done

On the labeled questions, plus at least 30 real ones recorded in step 3:

- at least 90% go to a right source first, against 79% today;
- at most 1 in 20 questions that need no lookup gets one;
- fewer than 1 in 10 document questions are skipped, against almost half
  today;
- the median time to a finished answer isn't longer than today's.

If the real questions come out below 85%, try intents next, then widen
"unsure" rather than adding more patterns.

The first 31 real turns yielded 23 correct first sources from the agent.
The original router projected 20 correct first sources and 9 unnecessary
lookups among 18 no-lookup turns. The archived document intents scored
21/31 at their original cutoff. Raising their cutoff recovered 23/31
and still projected 4 unnecessary lookups, so the router retains passage
similarity and abstains more often. The revised replay reached 29/31
with all 7 document questions reached. Its 2 unnecessary lookups came
from the recorded agent fallback. The revised policy still needs an
independent live sample and a finished-answer latency comparison against
the 46.32-second observation median.

The completed-answer replay of those same 31 turns reached a correct
first source on 27 turns with routing enabled and 25 with routing off.
Document questions improved from 3/7 to 7/7. Web questions fell from 5/6
to 4/6, unnecessary lookups increased from 1/18 to 2/18, and median
finished-answer time increased from 49.97 to 51.88 seconds. Web tools
used recorded evidence, so those timings exclude live web requests.

The next revision narrows the initial web prompt to the current question
and, when relevant, the preceding user question. Local AI Lab skips
thinking for this short lookup step. The synthesis step still uses the
normal model, history, and evidence. Clearly direct tasks start with
non-lookup tools available, and later rounds restore the full tool set.
Unclear questions retain the existing first-round behavior. Validate
these changes on the separately labeled historical cohort before
deploying the revision.

On the two missed web questions, both updated runs requested the web tool
and completed. Their median finished-answer time was 27.11 seconds,
compared with 40.12 seconds for the saved paired baseline on those same
questions. This retest used recorded evidence and targeted known misses.

A separate cohort of 31 historical questions was labeled before running
policy 3. Both arms completed all 31 answers using recorded web evidence.

| Measure | Routing off | Policy 3 |
|---|---:|---:|
| At least one right first source | 18/31 | 28/31 |
| Searched the Shelf for document questions | 5/17 | 16/17 |
| Searched the web for web questions | 3/4 | 4/4 |
| Looked up a question that needed no lookup | 0/10 | 2/10 |
| Median time to a finished answer | 56.44 s | 53.90 s |

Policy 3 missed the 5% ceiling for unnecessary lookups. Policy 4 requires
a topical link before borrowing an older Shelf reference. It also lets
the agent answer general teaching or learning requests and questions about
a named MCP tool directly when the user has given no source instructions.
The original 116-question replay still reaches a right source on 111 turns,
including 42 of the 46 held-out turns. Both known unnecessary lookups were
avoided on retest. Substituting those two reruns into the policy 3 results
yields 30/31 correct first sources, 0/10 unnecessary lookups, and a median of
53.90 seconds. That comparison measures the tweaks on the questions that
motivated them. Live rollout still requires reviewing new questions and
measuring elapsed time with live tools.

A smoke test used the Docker image, Local AI Lab, and a disposable
database with the app guide. Four synthetic chat requests verified that
the app saved policy 4 and its observed first source for direct answers,
Shelf overviews, web requests, and mixed-source requests. The web tool
made HTTP requests to a local search fixture, and the mixed request
searched documents first. These checks cover app integration and do not
contribute to the live rollout sample.

The [local versus hosted quality trial](../guide/11-benchmarks.md#local-versus-hosted-answer-quality)
also tested a reasoning rule triggered by policy and eligibility wording.
On new synthetic questions it left local quality unchanged and increased
tail latency. Choosing a source and choosing how much the model should
reason are separate decisions. The rollout still measures source choice
and real elapsed time in the running app.

The local and hosted models each reached the expected first source in all
four [Agent loop sandbox cases](../guide/11-benchmarks.md#agent-loop-comparison).
Median finished-answer time was 10.20 seconds locally and 3.41 seconds on
the hosted model. Both used the running router with a fictional Shelf and
replayed search evidence. The result supports tool and source selection
across providers and leaves the live rollout gates pending.

A later synthetic holdout exposed two mixed-source questions where the
router recognized the explicit web intent and missed an owned field
manual. Policy 5 recognizes named field, operations, reference, training,
and user manuals and handbooks in possessive references. In targeted
reruns, both mixed questions started with a document search and a web
search, and the answer that had missed the manual's threshold used both
figures. The archive replay remained at 111/116 correct first sources
under the design's scoring rule. Policy 5 still needs live results.

For scripted HTTP validation, create an automation endpoint with
`POST /chat` and `GET /chats/{id}`. Set `RR_ENDPOINT` and
`RR_ENDPOINT_TOKEN`, then run `node scripts/eval-agent-http.mjs <cases.json>`.
Each case has `id` and `query`, and can check the first `source`, the
tools called and their arguments, the answer's words, language and time
(the checks are listed in the [benchmark guide](../guide/11-benchmarks.md#agent-task-suite)).
A `thread` name groups follow-ups into one chat. The runner reads the
saved answer through the endpoint, deletes its test chats when the
endpoint grants `DELETE /chats/{id}`, and exits with an error on
mismatches. Run synthetic cases on a disposable instance to
keep the live rollout sample representative of ordinary use.

Grant `GET /agent-routing` to an endpoint for read-only rollout reports.
It returns counts by policy, or route and timing fields for selected
assistant message IDs, without returning prompts, answers, or tool
arguments. With `RR_ENDPOINT` and `RR_ENDPOINT_TOKEN` set, run
`npm run eval:routing -- <labels.json> --observed --http`. Labels stay
in the caller's file and the report uses the running server's policy.
Add `--require-gates` to make the evaluator exit unsuccessfully whenever a
gate fails or lacks data. The missed document lookup gate includes mixed
questions. Starting with the web can pass first-source accuracy, but the
turn must still search the Shelf to pass the document lookup check.

The December 15 local deployment verified that a temporary scoped token
returned the same baseline as the database report, with 23 of 31 correct
first sources and a median of 46.32 seconds. Revoking the token ended
access. The endpoint reported 22 policy 5 turns and zero policy 6 turns.

The December 15 HTTP smoke test created and revoked a scoped endpoint on
a disposable Docker instance. It uploaded and downloaded a fictional
guide and completed direct, Shelf, web, and mixed-source Agent turns.
All four saved policy 5 and the expected first source. The web requests
used a local search fixture, and the synthetic turns were kept outside
the live pilot database.

Later on December 15, the live pilot contained 22 routed turns. Eighteen
received labels before their tool histories were reviewed. Three had
ambiguous source intent and one was a repeated question. Policy 5 reached
a correct first source on 15/18 turns (83.3%), made zero unnecessary
lookups on four direct tasks, and missed one of eight document lookups.
Median finished-answer time was 47.76 seconds versus 46.32 seconds on
the 31 baseline turns. The accuracy, missed-document, and latency targets
remain open. The three misses were a document follow-up that went to the
web, a web-only clarification that also searched the Shelf, and a current
compatibility question that went unanswered by any lookup.

The live cohorts had different mixes of work. Direct requests accounted
for 18/31 baseline turns and 4/18 policy 5 turns. By expected source,
baseline and policy 5 medians were 61.21 and 45.83 seconds for documents,
53.07 and 57.92 seconds for web, and 37.15 and 23.26 seconds for direct
requests. These unpaired breakdowns give context for the overall median.
They leave the live latency acceptance criterion unchanged.

Policy 6 carries forward actual Shelf evidence for a dependent follow-up,
treats an explicit web-only clarification as a new source choice, and
recognizes current software version and support questions. It uses saved
evidence and the user's wording without an added classifier call. Five
fictional turns through the automation endpoint reproduced the three
failure patterns and set up their preceding turns. All five saved the
expected first source and returned the expected facts. The 116-question
archive stayed at 111 correct first sources. Policy 5 live measurements
remain the evidence for the earlier revision, and policy 6 needs its own
live measurements.

A paired local replay of the three known policy 5 misses reused their
real conversation history and the original evidence where available.
Policy 6 reached the expected first source on all three turns, compared
with one of three with routing off. Both arms finished all three answers.
Median finished-answer time was 30.40 seconds versus 36.87 seconds with
routing off. This is a targeted replay. The compatibility question had
no saved web evidence, so that case verifies tool selection, with live
answer quality and search time still unmeasured.

## Appendix: the patterns as tested

Written for Python's `re`, case-insensitive. In JavaScript, `\b` treats
accented letters as non-word characters, so patterns next to "è" or "ù"
need the `u` flag and `\p{L}` lookarounds.

**`task`**

```text
^\s*(hi|hello|hey|good (morning|evening|afternoon)|thanks|thank you|ciao|grazie|write|rewrite|draft|translate|fix|correct|convert|sort|suggest|give me .*names|remember|make it|generate|summari[sz]e this text|how do you say|raccontami|scrivi|traduci|correggi|what'?s? (is )?[\d(])
```

**`docRef`, documents**

```text
\b(my|these|this|our|the|mio|mia|miei|mie|questo|questi)\b[^.?!,]{0,45}\b(documents?|docs|papers?|files?|cv|resume|articles?|survey|shelf|library|books?|pdfs?|guide|notes|documenti|scaffale|articol[oi]|libr[oi]|curriculum)\b|\b(papers?|documents?|books?) i have\b
```

**`docRef`, this app**

```text
\byour (agent|deep|rag|search|research)\b|\b(this|questa) app\b|\breading room\b
```

**`online`, explicit request**

```text
\b(online|on the web|the web|internet|google|github|web ?site|tutorial site|in rete|sul web)\b|https?://
```

**`online`, current facts**

```text
\b(latest|newest|newer|current (version|lts|price)|currently|right now|at the moment|today|tomorrow|tonight|this (week|weekend|month|year)|recent|recently|news|the last (race|oscars|election|match)|next (race|match|eclipse|solar|election)|last (formula|oscars)|price|prices|cost|costs|hiring|weather|forecast|still (sold|available|accurate|valid)|outdated|out of date|since then|published since|restaurants?|opening hours|20(2[6-9]|[3-9]\d)|ultim[ieao] (notizie|novità|versione)|notizie|oggi|domani|adesso|attualmente|pi[uù] recent[ei]|recenti|quanto costa|prezz[oi]|aggiornament[oi]|meteo)\b
```
