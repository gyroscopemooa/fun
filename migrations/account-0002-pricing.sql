CREATE TABLE IF NOT EXISTS catalog_price_changes (
  revision INTEGER PRIMARY KEY AUTOINCREMENT,
  price_id TEXT NOT NULL,
  amount_krw INTEGER NOT NULL CHECK (amount_krw BETWEEN 1 AND 10000000),
  updated_by TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS catalog_price_latest ON catalog_price_changes(price_id, revision DESC);
