alter table chat_messages
add column if not exists agent_options jsonb;
