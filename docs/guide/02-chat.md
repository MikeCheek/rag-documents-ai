# Chat

The Chat page is where you ask questions. Past chats are listed on the left
(in the menu on a phone); each chat has its own address, `/chat/<id>`, so
refreshing, the back button and links all work.

## Sending a question

- Type in the prompt box and press **Enter**. **Shift+Enter** adds a new
  line. The box grows as you type.
- **Search in** (above the box, when you have two or more documents)
  limits the question to the documents you pick. The choice stays for the
  next questions until you clear it, and reopening the chat restores the
  last one used. The question bubble shows
  which documents it was limited to.
- The **Tools** button (wrench and screwdriver, bottom left) opens a menu:
  - **Add files or photos**: attach pictures, documents, text or code to
    the question (see [Files in a question](#files-in-a-question) and
    [Images in a question](#images-in-a-question)). Dragging files onto the
    box, or pasting them, works too.
  - **Deep modes ›**: Deep thinking or Deep research (see
    [Agent mode and deep modes](03-agent-and-deep-modes.md)). When one is
    on, a dot marks the button and a tag next to "Search in" says so.
  - **Connectors ›**: turn your MCP servers on or off for Agent mode,
    without opening Settings.

  The menus work from the keyboard: ↑/↓ move between items, → opens a
  submenu, ← or Escape goes back, and Escape again closes the menu.
- The **model chip** (bottom right, next to the microphone) shows the
  model that answers, with a chip icon for the local model and a cloud for
  OpenRouter. Click it to switch between the two, or open **Other
  OpenRouter models ›** to pick any free OpenRouter model. Each model shows
  its context window (how much text it can take at once, such as *12.8K*
  for the local model), and a wrench marks the models that can call tools,
  which Agent mode needs. In Agent mode, a model that can't call tools gets
  a red warning on the chip and in the menu. The choice
  applies to the whole app, like **Method → General**.
- The **microphone** dictates with Whisper, a speech-recognition model
  that runs in your browser, offline. Pick its size and language under
  **Method → Voice**.
- While an answer is being written, the send button becomes **Stop**.

## Following an answer

While a RAG answer is prepared, a progress line shows its steps: *Reading
question*, *Searching the shelf*, *Ranking passages*, *Checking passages*,
*Writing answer*. If the app has to wait for a provider's rate limit, it
says how long.

The chat does not scroll along while an answer streams, so you can read
earlier messages. A **Jump to latest** button appears when you are scrolled
up; it reads **Answer in progress** while the answer is still being
written.

Each answer is labeled with its mode (RAG or Agent), the number of model
calls and the time taken. A leaf shows the electricity the answer used and
its CO₂, such as *0.42 Wh · 0.1 g CO₂*: the local model's busy time, the
cloud model's tokens and follow-up questions, measured as described in
[Energy and CO₂](10-other-pages.md#energy-and-co). Answers from before
this was added have no leaf.

## Follow-up questions

Under the latest answer, three suggested next questions appear as buttons;
clicking one sends it. They're written by one short model call after the
answer, so they show a moment later, and are saved with the answer. Turn
them off under **Method → General → Follow-up questions**.

## Files in a question

Attach files with **Tools → Add files or photos**, by dropping them on the
prompt box, or by pasting them. Up to five files per question:

- **What works**: PDF, Word (DOCX), Excel (XLSX), and text files: TXT,
  Markdown, CSV, JSON, YAML, logs, and code (Python, JavaScript,
  TypeScript, Java, C/C++, Go, Rust, SQL, shell scripts and more).
- **How**: each file is uploaded and read as soon as you attach it; its
  chip shows the size and characters, and the send button waits until
  every file is read. The text is sent after your question, so you can ask
  "what does this script do?" or "compare these two files".
- **Size**: the attached text gets about a third of the model's context
  window, about 15,000 characters with the local model. A small file is
  sent whole; larger ones share what's left. A file that doesn't fit is
  marked **cut** on the question, and the model gets its start plus the
  passages most related to your question, each marked with where it comes
  from ("from character 48,200"). So a question about the middle of a long
  report still finds the right part.
- **In Agent mode** the agent can also:
  - run Python on the **whole original file** (`run_python` loads it as
    `data/<name>`), so "plot this CSV" or "sum column B of this workbook"
    uses every row, not just the part that fit;
  - search the parts it hasn't seen with **search_attached_files**.
- **Later questions** in the chat still have the files. They're kept with
  the chat and deleted with it; a file you attach but never send is
  deleted after a day.
- **Add to Shelf**, on a file's chip, also uploads it to the Shelf, where
  it's split, embedded and summarized in the background and becomes
  searchable from any chat. The question then shows a **Shelf** link to it.
  Scanned PDFs have no text to attach; add them to the Shelf instead, which
  reads scans with OCR.

## Images in a question

Attach an image with **Tools → Add files or photos**, or paste or drop one
into the prompt box. Before the answer, a vision model on OpenRouter describes the
image with your question in mind: any text in it word for word, numbers,
chart values, labels. That description is what the answering model gets,
so any model can use it, local ones included.

- The question bubble shows the image; hovering over it after a reload
  shows what the vision model saw.
- In RAG mode the description also helps the search, so "what does my
  textbook say about this diagram?" finds the right passages.
- The description stays in the conversation, so follow-up questions about
  the image work without attaching it again.
- Photos are scaled to 2,048 pixels on the longest side before sending.
  The limit is 8 MB.
- One image per question, PNG, JPG or WebP.
- The answering model never sees the image, only the description. Details
  the vision model leaves out are lost, so a specific question ("what's
  the Q3 value?") works better than "what's this?".
- It works while documents are being indexed: describing your image is
  part of the question, not background work. Shelf images being described
  in the background share the same OpenRouter per-minute limit, so a
  question's image can wait a few seconds for a free slot.
- **Privacy**: the image is sent to OpenRouter and the vision model's
  provider, even when answers are local. Free models may keep what they're
  sent, so don't attach anything sensitive.
- It costs one extra OpenRouter call. Which model describes images is set
  under **Method → General → Images**; when the free ones are busy, the
  next free vision model is tried.

### When the cloud limit is reached

The cloud vision model is always tried first. It can't be used when:

- OpenRouter's daily allowance is used up (the **OpenRouter calls / day**
  cap in Method, 50 by default for free models). It resets at midnight
  UTC, 01:00 in Italy in winter;
- every free vision model is busy. The app then waits 10 minutes before
  trying the cloud again.

Until then, if Local AI Lab is set up as the local model, its vision model
(Qwen3-VL 4B, on the CPU) reads the image instead. Attaching an image says
so above the prompt box, with the reset time: "The cloud image limit for
today is reached until 01:00. Until then the slow local model reads
images: expect about 3 minutes." The progress line repeats it while the
local model works. The image then stays on your PC.

Without a Lab, the chat says the image can't be read until the reset.

## Citations and the Sources panel

Answers cite passages as `[1]`, `[2]`… Click a number to open the
**Sources** panel on the right, with the cited document beside the chat:

- **Document**: the document's text with the passage highlighted and
  scrolled into view, including the sentences it shares with the passage
  before it. The numbers at the top move between the answer's citations;
  those from the same document are outlined, so you can step through them
  without reloading. **Reader** opens the full reader in a new tab.
- **Passages**: every cited passage as a card, with its page (for PDFs),
  its text and a relevance bar. **Show in document** jumps back to the
  Document tab at that passage.
- **PDF**, for PDFs: the cited pages as they look in the file, with the
  passage's words highlighted on the page (from the passage's first word
  to its last, up to three pages). **Whole PDF** opens the file in a new
  tab. A scanned page has no text to match, so it shows unmarked.

On a wide screen, drag the panel's left edge (or focus it and use the
arrow keys) to make it wider or narrower; the width is remembered. On a
phone the panel covers the chat, and the close button brings the chat back.

Sources are listed in order of relevance, and the panel says how they were
ranked: by Cohere, by a local model, by keyword overlap (BM25), or by
similarity alone.

## Checks on every RAG answer

### The retrieval check (before answering)

Before writing, the app checks whether the passages it found actually
contain the answer. The verdict is **yes**, **partly** or **no**:

- It decides from the reranking scores when they are clear, at no cost.
  Only when the scores are borderline does it ask the model, in one short
  call, whether the passages answer the question and what's missing.
- On **no**, it searches once more with the question reworded.
- If the passages still fall short, the answer is told what's missing and
  says what your documents don't cover instead of filling the gap. A note
  under the answer says so, for example "Your documents only partly cover
  this question: missing the 2024 figures".

How the scores are judged is explained in
[How search works](05-how-search-works.md#the-retrieval-check).

### The citation check (after answering)

After the answer is written, each sentence with a citation is compared with
the passages it cites. It flags, under the answer:

- a citation number that points to no source;
- a figure in the sentence (two or more digits, decimals, percentages)
  that appears in none of its cited passages, the most common way an answer
  drifts from its sources;
- a sentence that shares almost no content words with its cited passages.
  This one is skipped when the answer and the passages are in different
  languages, since a translation shares few words.

The check is local and conservative: it points at things worth a second
look, it doesn't prove an answer wrong.

## Rich answers

Besides Markdown (headings, lists, tables, code), answers can contain:

- **Callouts** for a caveat or key point (note, tip, important, warning,
  caution).
- **Charts**: bar, horizontal bar and line charts, and "stats" cards for
  one to four headline numbers. Only numbers from the sources are charted.
- **Diagrams** drawn with Mermaid: flowcharts, sequence diagrams,
  timelines and mind maps.
- **Math and chemistry** notation, rendered with KaTeX.

The model is told to use these only when they help.

## Editing, copying, versions

- **Copy** copies a message's text.
- **Edit** your last message (pencil on hover, or tap on a phone) to send a
  corrected version. The earlier versions, with their answers, stay
  browsable with the arrows next to the message.
- **Read aloud** speaks an answer with one of your browser's voices.

## Long chats: the context gauge and compaction

A model can only read a limited amount of text at once (its context
window). The ring under the prompt box shows how much of it the
conversation uses. Click it to see the numbers, including the real prompt
size of the last request.

When the next question wouldn't fit, the app **compacts** the chat first:
older messages are folded into a running summary, and from then on the
model receives the summary plus the most recent messages (at least the last
exchange). The full history stays on screen and in the database; only what
the model is sent changes. **Compact now**, in the gauge's panel, does it
on demand.

## Managing chats

- **New chat**: the button at the top of the chat list, or the pencil icon
  in the phone's top bar.
- **Rename**: double-click a chat's title in the list.
- **Pin** keeps a chat at the top. **Delete** asks for confirmation. On a
  phone, these are behind the **⋯** button next to each chat.
- To delete all chats at once: **Method → Danger zone**.

## Today's extract

The new-chat screen shows one passage from your Shelf each day, explained.
See [Today's extract, the Constellation and the Ledger](10-other-pages.md).
