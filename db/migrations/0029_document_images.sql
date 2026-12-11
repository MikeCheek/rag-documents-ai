-- Figures, photos and charts inside documents (lib/rag/document-images.ts).
-- They're pulled from each document's original file and described by the
-- local vision model while the app is idle, so the agent can find them
-- (find_images) and show them in an answer.
CREATE TABLE IF NOT EXISTS document_images (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  page integer,
  idx integer NOT NULL,
  mime_type text NOT NULL,
  width integer NOT NULL,
  height integer NOT NULL,
  data bytea NOT NULL,
  sha256 text NOT NULL,
  -- pending | done | skipped (decorative) | failed
  status text NOT NULL DEFAULT 'pending',
  attempts integer NOT NULL DEFAULT 0,
  description text,
  embedding vector(384),
  model text,
  described_at timestamp,
  created_at timestamp NOT NULL DEFAULT now(),
  UNIQUE (document_id, sha256)
);
CREATE INDEX IF NOT EXISTS document_images_status_idx ON document_images (status);
CREATE INDEX IF NOT EXISTS document_images_document_idx ON document_images (document_id);
-- When the document's images were last pulled out (null = not yet).
ALTER TABLE documents ADD COLUMN IF NOT EXISTS images_checked_at timestamp;
