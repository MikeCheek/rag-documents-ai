-- The original uploaded file, so the Shelf can show and download it.
-- Its own table (not a documents column) so the many queries that read
-- documents rows never pull megabytes of file bytes along with them.
-- Documents uploaded before this migration have no row here: the reader
-- shows their text, rebuilt from their chunks.
create table if not exists document_files (
  document_id uuid primary key references documents(id) on delete cascade,
  file_name text not null,
  mime_type text not null,
  size_bytes integer not null,
  data bytea not null,
  created_at timestamp not null default now()
);

alter table document_files enable row level security;
