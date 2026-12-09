-- Web pages the agent found or read for an answer (WebSource[]), so the
-- answer's "From the web" list survives a reload.
alter table chat_messages
add column if not exists web_sources jsonb;

-- Where a document was imported from, when it came from the web ("Add to
-- shelf"). Lets the chat show which web sources are already on the Shelf,
-- and stops the same page being added twice.
alter table documents
add column if not exists source_url text;

create index if not exists documents_source_url_idx on documents (source_url);
