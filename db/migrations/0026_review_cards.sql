-- Spaced review of the daily extracts (lib/daily/review.ts): each extract
-- gets a recall question and answer, and a card that comes back for
-- review after 1, 3, 7, 16, 35, then 90 days while it's remembered.
alter table daily_extracts add column if not exists recall_question text;
alter table daily_extracts add column if not exists recall_answer text;

create table if not exists review_cards (
  id serial primary key,
  extract_day date not null unique references daily_extracts(day) on delete cascade,
  document_id uuid references documents(id) on delete set null,
  document_name text not null,
  chunk_index integer,
  passage text not null,
  question text not null,
  answer text not null,
  step integer not null default 0,
  due_day date not null,
  reviews integer not null default 0,
  lapses integer not null default 0,
  last_result text,
  last_reviewed_at timestamp,
  created_at timestamp not null default now()
);
create index if not exists review_cards_due_idx on review_cards (due_day);
