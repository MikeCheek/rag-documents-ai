# How search works

This guide explains what happens between your question and the passages
the answer is written from. The same search serves RAG mode, the agent's
`search_documents` tool and its Shelf check.

## Passages

Every document is split into **passages** of about 180 words, cut at
sentence boundaries. Neighboring passages share about 30 words, so a
sentence near a boundary is whole in at least one of them. Table rows stay
together, one row per line, so each number stays under its column.

180 words was chosen by measurement (`npm run eval:index`): with the
default embedding model it put the right document first more often than
300- or 350-word passages, and each answer sends the model half as much
text, which matters with a small local model.

## Embeddings: search by meaning

Each passage is turned into a list of 384 numbers (an **embedding**) by the
`multilingual-e5-small` model, running locally in the app. Passages with
similar meaning get similar embeddings, even with different words or in
different languages, so an Italian question can find an English passage.
The model expects a "query: " prefix on questions and "passage: " on
passages, which the app adds.

Changing the embedding model (`EMBEDDING_MODEL`) re-embeds every document
in the background; only documents embedded with the current model are
searched meanwhile.

## Query optimization

Before searching, the question can be prepared (**Method → General →
Query optimization**):

- **Off**: searched exactly as typed.
- **Local (NLP)** (default): for the keyword half of the search, the
  question is reduced to its content words, lemmatized (stopwords removed,
  "running" → "run"), locally and for free. The meaning half still uses the
  question as written, because the embedding model works best on full
  sentences.
- **LLM**: one model call rewrites the question into a standalone search
  query, resolving references to earlier messages ("and what about the
  second one?"). Best quality, one extra call per question.

## Questions with several parts

A comparison like "How does GAN training differ from VAE training?" is
split into one search per side ("GAN training", "VAE training") before
ranking, so passages about each side make it into the answer instead of
whichever side ranks higher. It works on English and Italian phrasings
(*difference between X and Y*, *X vs Y*, *X compared to Y*, *differenza
tra X e Y*…), at no cost. With **LLM** query optimization, the model can
also split a question into up to three searches.

Each part gathers 12 candidates; they're merged (36 at most) and ranked
against the whole question.

On the 44 test questions this changed nothing: none of them is a
comparison, and on six extra comparison questions the right documents were
found 5 times out of 6 both with and without splitting. It's kept as a
safety net for comparisons whose two sides live in different documents.

## Hybrid search

Two searches run at the same time, over every ready document (or only the
ones chosen in **Search in**):

- **Vector search** (pgvector) finds the passages whose embeddings are
  closest to the question's: it finds paraphrases and other languages.
  Passages below a minimum similarity are dropped.
- **Keyword search** (Postgres full-text search) finds passages containing
  the question's words: it finds names, codes, numbers and rare terms that
  embeddings blur. It matches any of the words and ranks passages higher
  when they contain more, rarer and closer-together terms. Each document is
  stemmed in its own language.

The two rankings are merged with **Reciprocal Rank Fusion** (k = 60): a
passage scores by its position in each list, so one that ranks well in
both comes first. The top 24 candidates go on to reranking.

## Reranking

Reranking reads each candidate together with the question and picks the
best 5 (**Method → General → Reranking**):

- **Cohere**: Cohere's neural rerank API. The most accurate; one API call
  per question, against Cohere's free-tier limits. Falls back to BM25 if no
  key is set or the call fails.
- **Local model**: a cross-encoder (`bge-reranker-base` by default,
  `RERANKER_MODEL` to change) running in the app. Free and private, but a
  few seconds per question on a CPU.
- **Local (BM25)**: classic keyword-overlap scoring, instant and free.
- **Off**: keep the fused order.

The relevance bar in the Sources panel shows the reranker's score (or the
similarity when reranking is off).

## Neighboring text

The sentence that answers a question often sits just across a passage
boundary. So each source given to the model also carries the end of the
passage before it and the start of the one after it (about 120 words), from
the same document. The citation still points at the source itself.

## The retrieval check

In RAG mode, before answering, the app decides whether the top passages
answer the question: **yes**, **partly** or **no**.

1. **From the scores, for free**, when they are clear:
   - With Cohere, a top score of 0.5 or more means yes, under 0.05 means
     no.
   - With the local model, 0.6 or more means yes, under 0.02 means no.
   - With BM25 or no reranking, scores aren't comparable between
     questions, so it looks at how many of the question's key terms appear
     in the top 3 passages: none of at least 2 terms means no, 80% of at
     least 3 terms means yes.
2. **Otherwise, one short model call** judges whether the passages answer
   it, and what's missing.

On **no**, the search runs once more with the question reworded. The
answer is then told the verdict, so when coverage falls short it says what
your documents don't cover rather than filling the gap.

## Whole-Shelf questions

Passage search answers "what do my documents cover?" badly: it returns
whatever ranks highest, not the whole picture. For those, the app uses
each document's summary (written after indexing), so the answer covers
every document.

## Measuring it

`npm run eval` measures retrieval on questions about your own documents:
how often the right document is first (hit@1), in the top 5 (hit@5), and
the mean reciprocal rank, for each combination of settings. See the
[README's Development section](../../README.md#development).
