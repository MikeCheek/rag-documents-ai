-- Chats and messages, including edits, citations, and agent telemetry.

CREATE TABLE IF NOT EXISTS chats (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    title text DEFAULT 'New chat' NOT NULL,
    pinned boolean DEFAULT false NOT NULL,
    summary text,
    summarized_through_id integer,
    created_at timestamp DEFAULT now() NOT NULL,
    updated_at timestamp DEFAULT now() NOT NULL,
    CONSTRAINT chats_pkey PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS chat_messages (
    id serial,
    chat_id uuid NOT NULL,
    role text NOT NULL,
    content text NOT NULL,
    mode text DEFAULT 'rag' NOT NULL,
    sources jsonb,
    rerank_method text,
    agent_steps jsonb,
    api_call_count integer,
    duration_ms integer,
    edit_group_id uuid,
    is_active_version boolean DEFAULT true NOT NULL,
    created_at timestamp DEFAULT now() NOT NULL,
    citation_check jsonb,
    document_scope jsonb,
    prompt_tokens integer,
    agent_options jsonb,
    web_sources jsonb,
    retrieval_check jsonb,
    follow_ups jsonb,
    attachment jsonb,
    files jsonb,
    energy jsonb,
    CONSTRAINT chat_messages_pkey PRIMARY KEY (id),
    CONSTRAINT chat_messages_chat_id_fkey FOREIGN KEY (chat_id) REFERENCES chats(id) ON DELETE CASCADE
);

-- Files attached to chat questions: bytes for the Python sandbox, the whole
-- text, and passages of long files for searching (lib/rag/attachments.ts).
CREATE TABLE IF NOT EXISTS chat_attachments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    chat_id uuid,
    name text NOT NULL,
    mime_type text NOT NULL,
    size_bytes integer NOT NULL,
    data bytea NOT NULL,
    text text NOT NULL,
    chars integer NOT NULL,
    created_at timestamp DEFAULT now() NOT NULL,
    CONSTRAINT chat_attachments_pkey PRIMARY KEY (id),
    CONSTRAINT chat_attachments_chat_id_fkey FOREIGN KEY (chat_id) REFERENCES chats(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS chat_attachments_chat_id_idx ON chat_attachments (chat_id);

CREATE TABLE IF NOT EXISTS chat_attachment_chunks (
    attachment_id uuid NOT NULL,
    chunk_index integer NOT NULL,
    start integer NOT NULL,
    content text NOT NULL,
    embedding vector(384) NOT NULL,
    CONSTRAINT chat_attachment_chunks_pkey PRIMARY KEY (attachment_id, chunk_index),
    CONSTRAINT chat_attachment_chunks_attachment_id_fkey FOREIGN KEY (attachment_id) REFERENCES chat_attachments(id) ON DELETE CASCADE
);
