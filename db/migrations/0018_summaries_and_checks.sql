-- A short catalogue entry per document, written once by the LLM after
-- indexing (lib/rag/document-summary.ts): what it is and what it covers.
-- Used by the agent's quick Shelf check, by questions about the whole
-- Shelf, and shown on the Shelf. summary_attempted_at stops a document
-- whose summary keeps failing (no API key, model down) from being retried
-- on every start.
alter table documents
add column if not exists summary text,
add column if not exists summary_topics text,
add column if not exists summary_attempted_at timestamp;

-- RAG mode's check of whether the retrieved passages answer the question
-- (lib/rag/sufficiency.ts), shown with the answer.
alter table chat_messages
add column if not exists retrieval_check jsonb;
