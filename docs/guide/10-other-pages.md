# Today's extract, the Constellation and the Ledger

## Today's extract

Once a day, the new-chat screen shows one passage from your Shelf with a
short explanation by the model: a title for the idea, what it says in plain
words, why it matters, and a question to think about. It's written in the
passage's own language.

- **Read in document** opens the reader at that passage.
- **Ask about this** puts the question in the prompt box and limits the chat
  to that document, so you can edit the question before sending.
- **Show the passage** reveals the quoted text.
- **✕** hides the card until tomorrow.

### How the passage is chosen

1. A **document** is drawn first, each one equally likely, so a long
   textbook doesn't crowd out short papers. Documents shown in the last two
   weeks wait while others remain.
2. From a random sample of that document's passages, it keeps those that
   read well on their own, skipping references and bibliographies, tables
   of contents, appendices, tables, formulas, glossaries, text with many
   citations or links, and text the PDF mangled.
3. It picks among the most readable few. A passage is never shown twice.

The app's own guides are never used.

### When it's made

The background worker prepares it from 06:00 in your time zone (your
browser's zone is saved the first time you open the app), so it's ready
when you arrive and never waits on the model. If you open the app earlier,
opening it starts the preparation and the card appears within a few
minutes. A failed attempt is retried every 30 minutes, up to 5 times a day.

It costs one model call a day.

### Review cards

The same call also writes a short recall question about the passage. From
the next day, it comes back under Today's extract as a review card:

1. Read the question and try to answer it.
2. **Show the answer** reveals the model's answer, with a link to read the
   passage.
3. Mark it **Remembered** or **Didn't remember**.

A remembered card comes back after 3, 7, 16, 35 and then every 90 days; one
you didn't remember starts again from tomorrow. This is spaced repetition:
each review comes about when you'd start to forget, so the passages stick
with little effort. Due cards show one at a time, oldest first, with a
count of how many are left.

## The Constellation

A 3D map of meaning. Type a word or phrase and it's placed among the
passages closest to it in meaning (its 40 nearest neighbors, plus a sample
of unrelated passages for contrast), projected from the 384-dimension
embedding space to 3D with UMAP.

- Each document has its own color.
- Click a point to read its passage.
- Drag to rotate; **Auto-rotate** turns it slowly on its own.

It's a way to see what the search "sees": passages close to your phrase
are the ones vector search would find first.

## The Ledger

The Ledger shows what's stored and what's being used:

- **Database**: documents ready, passages stored, characters of text,
  answers generated.
- **API usage** for OpenRouter, Cohere and the local model: calls in the
  last minute, today and this month, and tokens, against each provider's
  limits. The pencil edits the limits (defaults in the
  [Settings reference](07-settings.md#usage-limits-on-the-ledger)). The
  rings in the top bar show the same at a glance: green, then amber from
  65%, red from 90%.
- **Passage usage**: how often each passage has been cited, so you can see
  which parts of your documents get used.
- **Tool usage**: how often the agent calls each tool.
- **Energy and CO₂**: the electricity the app and its models use, and
  the CO₂ it stands for (details below).
- **Timing**: how long each step of answering takes (searching, reranking,
  writing, tool calls), with a 14-day trend.

### Energy and CO₂

A profile of the electricity Reading Room uses, over 7 days, 30 days,
90 days or a year, as energy or as CO₂ equivalent:

- **Tiles**: the total, its CO₂, the energy per agent answer (and per chat
  answer), and how much of it was used on this computer rather than by
  cloud models.
- **Electricity per day**, stacked by source: the local model, cloud
  models and the app itself. Hover (or use the arrow keys) for a day's
  figures; click a source in the legend to hide it; **Table** shows the
  same numbers as a table.
- **By activity**: agent answers, chat answers, document processing, image
  descriptions, the daily extract, follow-up questions. Hover for the
  split by source.
- **When**: a heatmap of the week by hour, in your time zone.
- **Under each answer**: the same estimate for that one answer, next to
  its mode and time (see [Following an answer](02-chat.md#following-an-answer)).

**How it's measured.** A container can't read the computer's power meters,
so the app measures what it can and turns it into energy with
**Assumptions** you can edit:

| Source | Measured | Turned into energy with |
|---|---|---|
| Local model | How long the model server is busy with each request (the request queue times it) | Its extra power draw, 65 W by default |
| App | The app's own CPU time, sampled every minute: embeddings, search, the server | The CPU's power at full load (65 W), shared over its cores |
| Cloud models | Tokens processed (prompt and reply); 1,000 when a call doesn't report them | 0.1 Wh per 1,000 tokens |

CO₂ is the energy times your grid's carbon intensity, 250 g CO₂e per kWh
by default (about Italy's average). Changing any assumption recalculates
the whole history. The figures are estimates: power drawn while idle isn't
counted, nor Local AI Lab's separate image model, and the cloud figure is
an average from published estimates for hosted models (Google reported
0.24 Wh for a median Gemini text prompt in 2025). For real numbers, measure
the computer with a wall power meter while the model answers and enter
that wattage. `ENERGY_PROFILE=0` in `.env.local` turns the measuring off.

**Clear usage history** in **Method → Danger zone** resets the counts and
timings.
