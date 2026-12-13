-- Preserve the settings already saved by an existing installation.
INSERT INTO settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
