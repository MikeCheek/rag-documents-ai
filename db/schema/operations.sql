-- Ingestion jobs, runtime settings, usage, and sign-in protection.

CREATE TABLE IF NOT EXISTS automation_endpoints (
    slug text PRIMARY KEY,
    token_digest text NOT NULL,
    operations text[] NOT NULL,
    created_at timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS settings (
    id integer NOT NULL,
    cohere_monthly_cap integer DEFAULT 1000 NOT NULL,
    cohere_per_minute_cap integer DEFAULT 10 NOT NULL,
    openrouter_per_minute_cap integer DEFAULT 20 NOT NULL,
    openrouter_daily_cap integer DEFAULT 50 NOT NULL,
    query_optimization text DEFAULT 'local' NOT NULL,
    rerank_method text DEFAULT 'cohere' NOT NULL,
    agent_max_steps integer DEFAULT 6 NOT NULL,
    openrouter_model text DEFAULT 'openrouter/free' NOT NULL,
    searxng_base_url text,
    whisper_model text DEFAULT 'Xenova/whisper-tiny.en' NOT NULL,
    updated_at timestamp DEFAULT now() NOT NULL,
    local_llm jsonb,
    local_llm_saved jsonb,
    energy jsonb,
    timezone text,
    follow_ups boolean DEFAULT true NOT NULL,
    vision_model text DEFAULT 'meta/muse-ember-1.1:free' NOT NULL,
    notify_documents boolean DEFAULT true NOT NULL,
    notify_daily boolean DEFAULT true NOT NULL,
    notify_hour integer DEFAULT 8 NOT NULL,
    CONSTRAINT settings_pkey PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS jobs (
    id serial,
    type text NOT NULL,
    document_id uuid,
    payload jsonb,
    file bytea,
    status text DEFAULT 'queued' NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    last_error text,
    locked_at timestamp,
    created_at timestamp DEFAULT now() NOT NULL,
    updated_at timestamp DEFAULT now() NOT NULL,
    CONSTRAINT jobs_pkey PRIMARY KEY (id),
    CONSTRAINT jobs_document_id_fkey FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE
);

-- Energy profiling (lib/energy): one row per measured piece of work. The
-- energy is worked out when it's recorded, from the power assumptions then
-- in force (settings.energy); CO2 is worked out when read.
CREATE TABLE IF NOT EXISTS energy_samples (
    id serial,
    source text NOT NULL,
    activity text NOT NULL,
    duration_ms integer,
    cpu_ms integer,
    tokens integer,
    energy_wh double precision NOT NULL,
    created_at timestamp DEFAULT now() NOT NULL,
    CONSTRAINT energy_samples_pkey PRIMARY KEY (id)
);
CREATE INDEX IF NOT EXISTS energy_samples_created_at_index ON energy_samples (created_at);

CREATE TABLE IF NOT EXISTS api_calls (
    id serial,
    provider text NOT NULL,
    purpose text NOT NULL,
    count integer DEFAULT 1 NOT NULL,
    tokens_used integer,
    created_at timestamp DEFAULT now() NOT NULL,
    CONSTRAINT api_calls_pkey PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS stage_timings (
    id serial,
    chat_id uuid,
    message_id integer,
    mode text NOT NULL,
    stage text NOT NULL,
    duration_ms integer NOT NULL,
    created_at timestamp DEFAULT now() NOT NULL,
    CONSTRAINT stage_timings_pkey PRIMARY KEY (id),
    CONSTRAINT stage_timings_chat_id_fkey FOREIGN KEY (chat_id) REFERENCES chats(id) ON DELETE CASCADE,
    CONSTRAINT stage_timings_message_id_fkey FOREIGN KEY (message_id) REFERENCES chat_messages(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS login_failures (
    id serial,
    client_key text NOT NULL,
    failed_at timestamp DEFAULT now() NOT NULL,
    CONSTRAINT login_failures_pkey PRIMARY KEY (id)
);
