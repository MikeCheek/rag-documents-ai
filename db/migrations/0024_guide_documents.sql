-- The app's own guide (README.md and docs/guide/*.md), loaded onto the
-- Shelf so the chat can answer questions about the app (lib/docs/guide.ts).
-- One row per guide file: the content it was last indexed with, and its
-- document. A document the user deleted leaves document_id null, and the
-- guide isn't added again.
create table if not exists guide_documents (
  key text primary key,
  content_hash text not null,
  document_id uuid references documents(id) on delete set null,
  updated_at timestamp not null default now()
);
