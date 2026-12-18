-- Bring older installations up to the canonical table definitions. New
-- databases already have these columns in the domain files.
ALTER TABLE documents
    ADD COLUMN IF NOT EXISTS centroid_embedding vector(384),
    ADD COLUMN IF NOT EXISTS language text NOT NULL DEFAULT 'english',
    ADD COLUMN IF NOT EXISTS embedding_model text,
    ADD COLUMN IF NOT EXISTS stage text,
    ADD COLUMN IF NOT EXISTS progress_done integer NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS progress_total integer NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS source_url text,
    ADD COLUMN IF NOT EXISTS summary text,
    ADD COLUMN IF NOT EXISTS summary_topics text,
    ADD COLUMN IF NOT EXISTS summary_attempted_at timestamp,
    ADD COLUMN IF NOT EXISTS embedding_context text,
    ADD COLUMN IF NOT EXISTS chunk_words integer,
    ADD COLUMN IF NOT EXISTS text_version integer NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS images_checked_at timestamp;

ALTER TABLE chunks
    ADD COLUMN IF NOT EXISTS page_start integer,
    ADD COLUMN IF NOT EXISTS page_end integer,
    ADD COLUMN IF NOT EXISTS ts_config regconfig NOT NULL DEFAULT 'english',
    ADD COLUMN IF NOT EXISTS section text;

-- Replace only the derived English-only search column found on older
-- installations. Postgres rebuilds it from the stored passage text.
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_attribute AS column_info
        JOIN pg_attrdef AS definition
          ON definition.adrelid = column_info.attrelid AND definition.adnum = column_info.attnum
        WHERE column_info.attrelid = 'chunks'::regclass
          AND column_info.attname = 'content_tsv'
          AND pg_get_expr(definition.adbin, definition.adrelid) NOT LIKE '%ts_config%'
    ) THEN
        ALTER TABLE chunks DROP COLUMN content_tsv;
    END IF;
END $$;

ALTER TABLE chunks ADD COLUMN IF NOT EXISTS content_tsv tsvector
    GENERATED ALWAYS AS (to_tsvector(ts_config, content)) STORED;

ALTER TABLE chat_messages
    ADD COLUMN IF NOT EXISTS edit_group_id uuid,
    ADD COLUMN IF NOT EXISTS is_active_version boolean NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS citation_check jsonb,
    ADD COLUMN IF NOT EXISTS document_scope jsonb,
    ADD COLUMN IF NOT EXISTS prompt_tokens integer,
    ADD COLUMN IF NOT EXISTS agent_options jsonb,
    ADD COLUMN IF NOT EXISTS web_sources jsonb,
    ADD COLUMN IF NOT EXISTS retrieval_check jsonb,
    ADD COLUMN IF NOT EXISTS follow_ups jsonb,
    ADD COLUMN IF NOT EXISTS attachment jsonb,
    ADD COLUMN IF NOT EXISTS files jsonb,
    ADD COLUMN IF NOT EXISTS energy jsonb;

ALTER TABLE agent_tools ADD COLUMN IF NOT EXISTS connection_id uuid
    REFERENCES api_connections(id) ON DELETE CASCADE;

ALTER TABLE settings
    ADD COLUMN IF NOT EXISTS whisper_model text NOT NULL DEFAULT 'Xenova/whisper-tiny.en',
    ADD COLUMN IF NOT EXISTS local_llm jsonb,
    ADD COLUMN IF NOT EXISTS local_llm_saved jsonb,
    ADD COLUMN IF NOT EXISTS energy jsonb,
    ADD COLUMN IF NOT EXISTS timezone text,
    ADD COLUMN IF NOT EXISTS follow_ups boolean NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS vision_model text NOT NULL DEFAULT 'meta/muse-ember-1.1:free',
    ADD COLUMN IF NOT EXISTS notify_documents boolean NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS notify_daily boolean NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS notify_hour integer NOT NULL DEFAULT 8;

ALTER TABLE daily_extracts
    ADD COLUMN IF NOT EXISTS recall_question text,
    ADD COLUMN IF NOT EXISTS recall_answer text,
    ADD COLUMN IF NOT EXISTS notified_at timestamp;
