-- Shelf documents, searchable passages, originals, and extracted images.

CREATE TABLE IF NOT EXISTS documents (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    file_type text NOT NULL,
    status text DEFAULT 'processing' NOT NULL,
    error text,
    chunk_count integer DEFAULT 0 NOT NULL,
    char_count integer DEFAULT 0 NOT NULL,
    centroid_embedding vector(384),
    created_at timestamp DEFAULT now() NOT NULL,
    language text DEFAULT 'english' NOT NULL,
    embedding_model text,
    stage text,
    progress_done integer DEFAULT 0 NOT NULL,
    progress_total integer DEFAULT 0 NOT NULL,
    source_url text,
    summary text,
    summary_topics text,
    summary_attempted_at timestamp,
    embedding_context text,
    chunk_words integer,
    text_version integer DEFAULT 0 NOT NULL,
    images_checked_at timestamp,
    CONSTRAINT documents_pkey PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS chunks (
    id serial,
    document_id uuid NOT NULL,
    chunk_index integer NOT NULL,
    content text NOT NULL,
    embedding vector(384),
    usage_count integer DEFAULT 0 NOT NULL,
    created_at timestamp DEFAULT now() NOT NULL,
    page_start integer,
    page_end integer,
    ts_config regconfig DEFAULT 'english'::regconfig NOT NULL,
    content_tsv tsvector GENERATED ALWAYS AS (to_tsvector(ts_config, content)) STORED,
    section text,
    CONSTRAINT chunks_pkey PRIMARY KEY (id),
    CONSTRAINT chunks_document_id_fkey FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS document_files (
    document_id uuid NOT NULL,
    file_name text NOT NULL,
    mime_type text NOT NULL,
    size_bytes integer NOT NULL,
    data bytea NOT NULL,
    created_at timestamp DEFAULT now() NOT NULL,
    CONSTRAINT document_files_pkey PRIMARY KEY (document_id),
    CONSTRAINT document_files_document_id_fkey FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS document_images (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    document_id uuid NOT NULL,
    page integer,
    idx integer NOT NULL,
    mime_type text NOT NULL,
    width integer NOT NULL,
    height integer NOT NULL,
    data bytea NOT NULL,
    sha256 text NOT NULL,
    status text DEFAULT 'pending' NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    description text,
    embedding vector(384),
    model text,
    described_at timestamp,
    created_at timestamp DEFAULT now() NOT NULL,
    CONSTRAINT document_images_document_id_sha256_key UNIQUE (document_id, sha256),
    CONSTRAINT document_images_pkey PRIMARY KEY (id),
    CONSTRAINT document_images_document_id_fkey FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS guide_documents (
    key text NOT NULL,
    content_hash text NOT NULL,
    document_id uuid,
    updated_at timestamp DEFAULT now() NOT NULL,
    CONSTRAINT guide_documents_pkey PRIMARY KEY (key),
    CONSTRAINT guide_documents_document_id_fkey FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE SET NULL
);
