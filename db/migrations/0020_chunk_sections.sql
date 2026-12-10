-- The section heading each passage falls under ("3.2 Results"), found
-- while chunking (lib/rag/chunk.ts) and added to the passage's embedding
-- header (lib/rag/passage-context.ts). Null for documents indexed before
-- this: their text was stored without line breaks, so headings can't be
-- recovered from it.
alter table chunks
add column if not exists section text;
