-- Contextual retrieval: passages are embedded together with a short header
-- naming their document (and, once written, the gist of its summary), so
-- a passage that never names its subject ("the results show…") is still
-- found by a question about that subject. The stored text is unchanged;
-- only what is embedded differs. Records what the vectors were made with:
-- null = no header (before this change), 'title' = document name only,
-- 'summary' = name and summary. The worker upgrades the rest
-- (lib/jobs/worker.ts).
alter table documents
add column if not exists embedding_context text;
