DROP TABLE entries;
--> statement-breakpoint
CREATE TABLE pool_snapshots (
  pool_address TEXT PRIMARY KEY,
  token_address TEXT,
  name TEXT NOT NULL,
  symbol TEXT,
  image_url TEXT,
  dex TEXT,
  price_usd REAL,
  reserve_usd REAL,
  fdv_usd REAL,
  market_cap_usd REAL,
  volume_m5 REAL,
  volume_h1 REAL,
  volume_h6 REAL,
  volume_h24 REAL,
  price_change_m5 REAL,
  price_change_h1 REAL,
  price_change_h6 REAL,
  price_change_h24 REAL,
  buys_h1 INTEGER,
  sells_h1 INTEGER,
  buyers_h1 INTEGER,
  sellers_h1 INTEGER,
  sus_reports INTEGER,
  risk_level TEXT NOT NULL,
  risk_score INTEGER NOT NULL,
  risk_reasons TEXT NOT NULL,
  pool_created_at INTEGER NOT NULL,
  fetched_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE watchlist (
  pool_address TEXT PRIMARY KEY,
  token_address TEXT,
  name TEXT NOT NULL,
  symbol TEXT,
  added_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE radar_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
