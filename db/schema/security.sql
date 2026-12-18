-- The server uses a direct database connection. RLS without public policies
-- keeps application tables out of Supabase's anonymous REST API.
DO $$
DECLARE
    relation record;
BEGIN
    FOR relation IN
        SELECT oid::regclass AS name
        FROM pg_class
        WHERE relnamespace = 'public'::regnamespace
          AND relname IN (
              'agent_memories', 'agent_tools', 'api_calls', 'api_connections', 'automation_endpoints',
              'chat_attachment_chunks', 'chat_attachments', 'chat_messages', 'chats', 'chunks', 'daily_extracts', 'document_files', 'energy_samples',
              'document_images', 'documents', 'guide_documents', 'jobs', 'login_failures',
              'mcp_servers', 'push_keys', 'push_subscriptions', 'review_cards',
              'schema_migrations', 'settings', 'stage_timings', 'tool_call_log'
          )
          AND relkind = 'r' AND NOT relrowsecurity
    LOOP
        EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', relation.name);
    END LOOP;
END $$;
