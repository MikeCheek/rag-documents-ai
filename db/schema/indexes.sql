-- Search, queue, history, and reporting indexes.

CREATE INDEX IF NOT EXISTS api_calls_provider_created_index ON api_calls (provider, created_at);
CREATE INDEX IF NOT EXISTS chat_messages_chat_id_index ON chat_messages (chat_id);
CREATE INDEX IF NOT EXISTS chat_messages_edit_group_id_index ON chat_messages (edit_group_id);
CREATE INDEX IF NOT EXISTS chats_pinned_updated_index ON chats (pinned DESC, updated_at DESC);
CREATE INDEX IF NOT EXISTS chunks_content_tsv_index ON chunks USING gin (content_tsv);
CREATE INDEX IF NOT EXISTS chunks_document_id_index ON chunks (document_id);
CREATE INDEX IF NOT EXISTS chunks_embedding_index ON chunks USING hnsw (embedding vector_cosine_ops);
CREATE INDEX IF NOT EXISTS document_images_document_idx ON document_images (document_id);
CREATE INDEX IF NOT EXISTS document_images_status_idx ON document_images (status);
CREATE INDEX IF NOT EXISTS documents_source_url_idx ON documents (source_url);
CREATE INDEX IF NOT EXISTS jobs_document_id_index ON jobs (document_id);
CREATE INDEX IF NOT EXISTS jobs_status_id_index ON jobs (status, id);
CREATE INDEX IF NOT EXISTS login_failures_client_key_idx ON login_failures (client_key, failed_at);
CREATE INDEX IF NOT EXISTS review_cards_due_idx ON review_cards (due_day);
CREATE INDEX IF NOT EXISTS stage_timings_created_index ON stage_timings (created_at);
CREATE INDEX IF NOT EXISTS stage_timings_stage_index ON stage_timings (stage);
CREATE INDEX IF NOT EXISTS tool_call_log_tool_name_created_index ON tool_call_log (tool_name, created_at);
