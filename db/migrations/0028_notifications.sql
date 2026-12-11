-- Phone notifications (lib/notify/push.ts): this server's Web Push keys,
-- the devices subscribed, what to notify about, and when the morning
-- notification for a day's extract went out.
CREATE TABLE IF NOT EXISTS push_keys (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  public_key text NOT NULL,
  private_key text NOT NULL,
  created_at timestamp NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint text PRIMARY KEY,
  p256dh text NOT NULL,
  auth text NOT NULL,
  device text,
  created_at timestamp NOT NULL DEFAULT now()
);
ALTER TABLE settings ADD COLUMN IF NOT EXISTS notify_documents boolean NOT NULL DEFAULT true;
ALTER TABLE settings ADD COLUMN IF NOT EXISTS notify_daily boolean NOT NULL DEFAULT true;
ALTER TABLE settings ADD COLUMN IF NOT EXISTS notify_hour integer NOT NULL DEFAULT 8;
ALTER TABLE daily_extracts ADD COLUMN IF NOT EXISTS notified_at timestamp;
