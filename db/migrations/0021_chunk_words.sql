-- The passage size (in words) a document was split with
-- (lib/rag/chunk.ts DEFAULT_CHUNK_WORDS). Null for documents indexed
-- before this: the background worker re-splits any document whose size
-- differs from the current one (lib/rag/rechunk.ts).
alter table documents
add column if not exists chunk_words integer;
