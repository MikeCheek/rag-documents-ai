-- One passage from the Shelf per day, with a short explanation written by
-- the model (lib/daily/extract.ts). The passage text is copied so the card
-- survives a document being re-split or deleted, and so past picks can be
-- excluded by content.
create table if not exists daily_extracts (
  day date primary key,
  document_id uuid references documents(id) on delete set null,
  document_name text not null,
  chunk_index integer,
  section text,
  passage text not null,
  title text,
  explanation text,
  question text,
  status text not null default 'pending', -- pending | ready | failed
  error text,
  attempts integer not null default 0,
  attempted_at timestamp,
  dismissed_at timestamp,
  created_at timestamp not null default now()
);

-- The browser's time zone, so "today" and the morning preparation follow
-- the user's clock rather than the server's (UTC in Docker).
alter table settings add column if not exists timezone text;
