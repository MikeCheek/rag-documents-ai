-- Daily reading, spaced review, and Web Push subscriptions.

CREATE TABLE IF NOT EXISTS daily_extracts (
    day date NOT NULL,
    document_id uuid,
    document_name text NOT NULL,
    chunk_index integer,
    section text,
    passage text NOT NULL,
    title text,
    explanation text,
    question text,
    status text DEFAULT 'pending' NOT NULL,
    error text,
    attempts integer DEFAULT 0 NOT NULL,
    attempted_at timestamp,
    dismissed_at timestamp,
    created_at timestamp DEFAULT now() NOT NULL,
    recall_question text,
    recall_answer text,
    notified_at timestamp,
    CONSTRAINT daily_extracts_pkey PRIMARY KEY (day),
    CONSTRAINT daily_extracts_document_id_fkey FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS review_cards (
    id serial,
    extract_day date NOT NULL,
    document_id uuid,
    document_name text NOT NULL,
    chunk_index integer,
    passage text NOT NULL,
    question text NOT NULL,
    answer text NOT NULL,
    step integer DEFAULT 0 NOT NULL,
    due_day date NOT NULL,
    reviews integer DEFAULT 0 NOT NULL,
    lapses integer DEFAULT 0 NOT NULL,
    last_result text,
    last_reviewed_at timestamp,
    created_at timestamp DEFAULT now() NOT NULL,
    CONSTRAINT review_cards_extract_day_key UNIQUE (extract_day),
    CONSTRAINT review_cards_pkey PRIMARY KEY (id),
    CONSTRAINT review_cards_document_id_fkey FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE SET NULL,
    CONSTRAINT review_cards_extract_day_fkey FOREIGN KEY (extract_day) REFERENCES daily_extracts(day) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS push_keys (
    id integer DEFAULT 1 NOT NULL,
    public_key text NOT NULL,
    private_key text NOT NULL,
    created_at timestamp DEFAULT now() NOT NULL,
    CONSTRAINT push_keys_id_check CHECK ((id = 1)),
    CONSTRAINT push_keys_pkey PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS push_subscriptions (
    endpoint text NOT NULL,
    p256dh text NOT NULL,
    auth text NOT NULL,
    device text,
    created_at timestamp DEFAULT now() NOT NULL,
    CONSTRAINT push_subscriptions_pkey PRIMARY KEY (endpoint)
);
