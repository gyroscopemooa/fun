CREATE TABLE IF NOT EXISTS play_price_publish_locks (
  price_id TEXT PRIMARY KEY,
  token TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
