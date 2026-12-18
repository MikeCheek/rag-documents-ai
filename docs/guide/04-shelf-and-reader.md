# The Shelf and the reader

The **Shelf** holds your documents. Everything the chat answers from comes
from here.

## Uploading

- Drop files on the upload area, or click **Choose files**. Several at once
  is fine.
- **Formats**: PDF, Word (DOCX), Excel (XLSX), plain text (TXT), Markdown
  (MD), CSV, code and data files (Python, JavaScript, JSON, YAML, SQL, shell
  scripts and others, read as text), and images (PNG, JPG, WebP). Each Excel sheet becomes a heading
  and a table, with formulas as their computed values; up to 5,000 rows per
  sheet. The older `.xls` format isn't read: save it as `.xlsx` first.
- **Size**: up to 25 MB per file by default (`MAX_UPLOAD_MB` changes it).
- During the upload only the text is read from the file, which takes
  seconds. Everything else happens in the background (below), so you can
  leave the page.
- A file with no text and no scanned pages fails right away with "No
  extractable text was found in this file."

## What happens in the background

A background worker processes documents through a job queue stored in the
database, so work survives restarts and a closed browser:

1. **OCR**, for scanned PDFs: only pages with almost no text layer (under 20
   characters) are recognized, with Tesseract, offline. Languages come from
   `OCR_LANGUAGES` (default English and Italian).
2. **Cleanup**: words the PDF hyphenated across line breaks ("sam- pling")
   are rejoined, using the document's own vocabulary, so search sees the
   whole word. Real hyphens ("first- and second-order", "pre-training") are
   kept.
3. **Language detection**, used for keyword search (word stemming) and for
   the summary.
4. **Splitting** into passages of about 180 words, cut at sentence
   boundaries, with about 30 words repeated between neighbors. Tables in
   PDFs are kept as rows of cells, and a passage records the section heading
   it falls under when the document has recognizable headings.
5. **Embedding** each passage locally with `multilingual-e5-small`, so it
   can be found by meaning, in any language.
6. **Summary**: one model call writes a 2–3 sentence summary and up to 8
   topics, from a sample of the document.

The tile shows the stage and a progress bar, then **ready**. A failed job
is retried automatically up to 3 times; after that the document shows
**failed** with the reason and a **Retry** button. A job that stopped
mid-way (for example during a restart) is picked up again after 15 minutes.

The details of passages, embeddings and search are in
[How search works](05-how-search-works.md).

### Summaries

Summaries appear on the tiles and at the top of the reader. They let the
agent's Shelf check and questions like "what do my documents cover?" see
every document, not only the passages that happened to match.

- If the language model is unavailable (stopped, restarting or overloaded),
  the summary waits and is retried 30 seconds later, without counting as a
  failure. Other errors are retried a day later.
- With a local model, a summary takes from a few seconds to a few minutes
  per document.

### Re-processing when the app changes

When the app changes how documents are prepared (the passage size, the
text cleanup or the embedding model), existing documents are processed
again in the background. They stay searchable throughout: each switches to
its new passages all at once. The top bar shows, for example, "Re-splitting
12 documents".

### Images

An image on the Shelf is indexed by its text, so it can be searched and
cited like any document:

1. A vision model on OpenRouter describes it: what it is, what it shows,
   chart values and labels, and any text in it word for word. The tile
   shows *Looking at the image* meanwhile.
2. OCR reads the text in it, offline (Tesseract, the same as for scanned
   PDFs). On photos, OCR that finds only a few stray characters is dropped.
3. The two are split into passages and embedded as usual.

The reader shows the image above that text. Describing uses the cloud
vision model first and, past its daily limit or when every free model is
busy, Local AI Lab's slower vision model (see
[Chat](02-chat.md#when-the-cloud-limit-is-reached)). With neither, only
images with text in them can be added, from OCR. When neither is free
right now, the image waits and is tried again every 30 seconds instead of
failing.

### Images inside documents

Figures, charts, photos and diagrams inside PDFs and Word files are also
made findable, so the agent can show them in an answer:

1. **Pulled out:** each document's original file is scanned for pictures.
   Icons, rules and small decorations are skipped, the same picture
   repeated on every page is kept once, and at most 40 are kept per
   document. Pages are scaled to 1,600 pixels on the longest side.
2. **Described when the app is idle:** after 10 minutes without anyone
   using the app, and with no indexing or summaries waiting, Local AI
   Lab's vision model describes them one at a time, about 2 minutes each
   on the CPU. Using the app again stops the one in progress; it's redone
   later. Logos and decorations it recognizes are left out.
3. **Found by meaning:** each description is embedded, and the agent's
   `find_images` tool searches them (see
   [Agent](03-agent-and-deep-modes.md)).

The background-work panel in the top bar shows how many are waiting.

This uses only the local model, never the cloud one: it's unattended work,
and the cloud's daily allowance is kept for your questions. So nothing
leaves your PC, and it needs Local AI Lab.

Limits:

- **Only documents whose original file was kept:** those uploaded since
  the reader was added. Older ones would need uploading again.
- **Only pictures stored as images.** Charts and diagrams drawn as vector
  graphics, as many papers do, aren't pictures in the file, so they're not
  found. Their captions and the text around them are searched as usual.
- **Small text can be misread** by the local model, as in the measurement
  in [Local models](08-local-models.md#images-with-a-local-model).

## Finding and organizing documents

- **Filter by name**, and by status: All, Ready, Queued, Processing,
  Failed.
- **Sort**: newest first, and other orders.
- **Group similar** clusters documents by content, with no categories to
  set up. Documents are grouped when their average meaning is clearly
  closer than usual for your Shelf.
- **Rename** a document by double-clicking its name.
- **Delete** removes the document, its passages and its stored file.

## The reader

Click a document's icon (or the book icon on its tile) to read it in the
app, at `/shelf/<id>`.

- **Text view**, for every document: the text rebuilt from its stored
  passages, with the repeated overlaps removed, words split by line-break
  hyphens rejoined, and "Page N" markers for PDFs.
- **Find in document** highlights every match and counts them ("3/12");
  Enter or the arrows move between matches.
- **PDF view** and **Download**, for files uploaded since original files
  are kept. Word files can't be shown in a browser, so they open as text,
  with a note to download them for their formatting.
- **Older documents**, uploaded before original files were kept, have only
  their text: they open in the text view with a note saying so.
- **Web pages** added from a chat show a link back to their site.
- On a phone, the summary and topics fold behind **Show summary** so the
  text starts on the first screen.

From a chat answer, the Sources panel shows the cited passage highlighted
in its document beside the chat, and **Reader** there opens this reader
scrolled to the passage, highlighted. These links include a
few words of the passage, so they still find the right spot after a
document has been re-split.

## Adding from the web

Web pages and PDFs found by the agent can be added with **Add to shelf**
under an answer. They go through the same processing as an upload. See
[Agent mode and deep modes](03-agent-and-deep-modes.md#web-sources-and-add-to-shelf).

## The app's own guide

Documents named "Reading Room guide: …" are these guides, loaded
automatically so you can ask the chat about the app. They are refreshed
when the app is updated.

- **Where they are:** in the **App guide** section at the bottom of the
  Shelf, collapsed by default. Click its header to show the documents; the
  Shelf remembers whether you left it open. They don't count in the
  Shelf's totals, filters or grouping.
- **They always stay:** the guide's documents have no delete button and
  can't be renamed, and **Delete all documents** in Settings keeps them.
  If one goes missing anyway (after restoring a backup, say), it's added
  again on the next start.
- **Where else they're used:** the chat can search them like any
  document, and you can limit a chat to them with **Search in**. They are
  not used for Today's extract, and they're not in exports.

To stop adding them at all, set `APP_GUIDE_ON_SHELF=0`.
