-- How a document's text was prepared before splitting (TEXT_VERSION in
-- lib/rag/rechunk.ts): 0 = as extracted, 1 = words the PDF hyphenated
-- across lines rejoined. Documents below the current version are re-split
-- in the background.
alter table documents add column if not exists text_version integer not null default 0;
