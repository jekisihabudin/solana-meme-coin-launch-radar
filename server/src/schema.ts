import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

// Latest known snapshot per Solana pool, refreshed from GeckoTerminal
// new_pools. One row per pool address, upserted on every fetch.
export const poolSnapshots = sqliteTable("pool_snapshots", {
  poolAddress: text("pool_address").primaryKey(),
  tokenAddress: text("token_address"),
  name: text("name").notNull(),
  symbol: text("symbol"),
  imageUrl: text("image_url"),
  dex: text("dex"),
  priceUsd: real("price_usd"),
  reserveUsd: real("reserve_usd"),
  fdvUsd: real("fdv_usd"),
  marketCapUsd: real("market_cap_usd"),
  volumeM5: real("volume_m5"),
  volumeH1: real("volume_h1"),
  volumeH6: real("volume_h6"),
  volumeH24: real("volume_h24"),
  priceChangeM5: real("price_change_m5"),
  priceChangeH1: real("price_change_h1"),
  priceChangeH6: real("price_change_h6"),
  priceChangeH24: real("price_change_h24"),
  buysH1: integer("buys_h1"),
  sellsH1: integer("sells_h1"),
  buyersH1: integer("buyers_h1"),
  sellersH1: integer("sellers_h1"),
  susReports: integer("sus_reports"),
  riskLevel: text("risk_level", {
    enum: ["rendah", "sedang", "tinggi", "sangat_tinggi"],
  }).notNull(),
  riskScore: integer("risk_score").notNull(),
  // JSON array of Indonesian reason strings.
  riskReasons: text("risk_reasons").notNull(),
  poolCreatedAt: integer("pool_created_at", { mode: "timestamp_ms" }).notNull(),
  fetchedAt: integer("fetched_at", { mode: "timestamp_ms" }).notNull(),
});

// Pools the user pinned to watch. User-owned rows.
export const watchlist = sqliteTable("watchlist", {
  poolAddress: text("pool_address").primaryKey(),
  tokenAddress: text("token_address"),
  name: text("name").notNull(),
  symbol: text("symbol"),
  addedAt: integer("added_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Small key/value store (last successful fetch time, last error).
export const radarMeta = sqliteTable("radar_meta", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});
