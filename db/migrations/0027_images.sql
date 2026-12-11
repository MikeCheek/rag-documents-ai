-- Images: the vision model that describes them (lib/rag/vision.ts), and an
-- image attached to a chat question, kept as its name and description.
ALTER TABLE settings ADD COLUMN IF NOT EXISTS vision_model text NOT NULL DEFAULT 'meta/muse-ember-1.1:free';
ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS attachment jsonb;
