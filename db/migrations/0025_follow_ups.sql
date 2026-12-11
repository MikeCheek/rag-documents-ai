-- Suggested follow-up questions under an answer (lib/rag/follow-ups.ts),
-- and the setting that turns them on.
alter table chat_messages add column if not exists follow_ups jsonb;
alter table settings add column if not exists follow_ups boolean not null default true;
