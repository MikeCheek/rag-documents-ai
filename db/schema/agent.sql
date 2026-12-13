-- Agent tools, external connections, and local memory.

CREATE TABLE IF NOT EXISTS api_connections (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    base_url text NOT NULL,
    auth_type text DEFAULT 'none' NOT NULL,
    auth_name text,
    auth_value text,
    headers jsonb,
    allow_private_network boolean DEFAULT false NOT NULL,
    created_at timestamp DEFAULT now() NOT NULL,
    updated_at timestamp DEFAULT now() NOT NULL,
    CONSTRAINT api_connections_name_key UNIQUE (name),
    CONSTRAINT api_connections_pkey PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS agent_tools (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    description text NOT NULL,
    method text DEFAULT 'GET' NOT NULL,
    url_template text NOT NULL,
    parameters jsonb NOT NULL,
    headers jsonb,
    enabled boolean DEFAULT true NOT NULL,
    created_at timestamp DEFAULT now() NOT NULL,
    updated_at timestamp DEFAULT now() NOT NULL,
    connection_id uuid,
    CONSTRAINT agent_tools_name_key UNIQUE (name),
    CONSTRAINT agent_tools_pkey PRIMARY KEY (id),
    CONSTRAINT agent_tools_connection_id_fkey FOREIGN KEY (connection_id) REFERENCES api_connections(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS mcp_servers (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    transport text DEFAULT 'http' NOT NULL,
    url text,
    headers jsonb,
    command text,
    args jsonb,
    env jsonb,
    enabled boolean DEFAULT true NOT NULL,
    disabled_tools jsonb DEFAULT '[]'::jsonb NOT NULL,
    created_at timestamp DEFAULT now() NOT NULL,
    updated_at timestamp DEFAULT now() NOT NULL,
    CONSTRAINT mcp_servers_name_key UNIQUE (name),
    CONSTRAINT mcp_servers_pkey PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS agent_memories (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    content text NOT NULL,
    created_at timestamp DEFAULT now() NOT NULL,
    updated_at timestamp DEFAULT now() NOT NULL,
    CONSTRAINT agent_memories_pkey PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS tool_call_log (
    id serial,
    chat_id uuid,
    tool_name text NOT NULL,
    success boolean DEFAULT true NOT NULL,
    duration_ms integer,
    created_at timestamp DEFAULT now() NOT NULL,
    CONSTRAINT tool_call_log_pkey PRIMARY KEY (id),
    CONSTRAINT tool_call_log_chat_id_fkey FOREIGN KEY (chat_id) REFERENCES chats(id) ON DELETE SET NULL
);
