// Actions for the Solana Meme Coin Launch Radar.
//
// Data source: official CoinGecko Pro API (Onchain),
// GET /api/v3/onchain/networks/solana/new_pools and
// GET /api/v3/onchain/networks/solana/pools/{pool_address} — fetched
// server-side on open when the cache is stale, cached as per-pool
// snapshots in ctx.db, and refreshed daily by the scheduled
// `refreshRadar` action. The API key is read ONLY by the privileged
// host function in server/src/privileged.ts, from the host environment
// variable COINGECKO_API_KEY (sent as header x-cg-pro-api-key); the key
// never reaches this action bundle, a file, the client, or any response.
// On upstream failure the last cached snapshot is served and labeled
// with its fetch time; when there is no cache the radar returns an
// honest error state.

import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { desc, eq, lt } from "drizzle-orm";
import * as schema from "./schema";
import { RadarContracts } from "@space/privileged";

const STALE_MS = 120_000; // refetch when the cache is older than 2 minutes
const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

// ---------- CoinGecko Onchain payload shapes (JSON:API) ----------

interface GtPoolAttributes {
  name?: string;
  address?: string;
  base_token_price_usd?: string | null;
  reserve_in_usd?: string | null;
  fdv_usd?: string | null;
  market_cap_usd?: string | null;
  pool_created_at?: string | null;
  volume_usd?: Record<string, string | null> | null;
  price_change_percentage?: Record<string, string | null> | null;
  transactions?: Record<
    string,
    { buys?: number; sells?: number; buyers?: number; sellers?: number } | null
  > | null;
  community_sus_report?: number | null;
}

interface GtResource {
  id: string;
  type: string;
  attributes?: Record<string, unknown>;
  relationships?: Record<
    string,
    { data?: { id: string; type: string } | null } | undefined
  >;
}

interface GtListResponse {
  data?: GtResource[];
  included?: GtResource[];
}

interface GtPoolResource {
  id: string;
  type: string;
  attributes?: GtPoolAttributes;
  relationships?: GtResource["relationships"];
}

// ---------- Normalization + risk scoring ----------

function num(v: string | number | null | undefined): number | null {
  if (v == null) return null;
  const n = typeof v === "number" ? v : Number.parseFloat(v);
  return Number.isFinite(n) ? n : null;
}

interface NormalizedPool {
  poolAddress: string;
  tokenAddress: string | null;
  name: string;
  symbol: string | null;
  imageUrl: string | null;
  dex: string | null;
  priceUsd: number | null;
  reserveUsd: number | null;
  fdvUsd: number | null;
  marketCapUsd: number | null;
  volumeM5: number | null;
  volumeH1: number | null;
  volumeH6: number | null;
  volumeH24: number | null;
  priceChangeM5: number | null;
  priceChangeH1: number | null;
  priceChangeH6: number | null;
  priceChangeH24: number | null;
  buysH1: number | null;
  sellsH1: number | null;
  buyersH1: number | null;
  sellersH1: number | null;
  susReports: number | null;
  poolCreatedAtMs: number;
}

type RiskLevel = "rendah" | "sedang" | "tinggi" | "sangat_tinggi";

function assessRisk(p: NormalizedPool): {
  score: number;
  level: RiskLevel;
  reasons: string[];
} {
  let score = 0;
  const reasons: string[] = [];

  if (p.reserveUsd == null || p.reserveUsd < 1000) {
    score += 35;
    reasons.push(
      "Likuiditas sangat rendah (di bawah $1.000) — harga mudah digerakkan dan posisi sulit dijual.",
    );
  } else if (p.reserveUsd < 5000) {
    score += 22;
    reasons.push("Likuiditas rendah (di bawah $5.000) — rawan slippage besar.");
  } else if (p.reserveUsd < 20000) {
    score += 10;
    reasons.push("Likuiditas masih tipis (di bawah $20.000).");
  }

  if (p.fdvUsd != null && p.reserveUsd != null && p.reserveUsd > 0) {
    const ratio = p.fdvUsd / p.reserveUsd;
    if (ratio > 50) {
      score += 20;
      reasons.push(
        `FDV sekitar ${Math.round(ratio)}x likuiditas — valuasi jauh di atas uang riil yang ada di pool.`,
      );
    } else if (ratio > 20) {
      score += 10;
      reasons.push(
        `FDV sekitar ${Math.round(ratio)}x likuiditas — valuasi melebar dibanding isi pool.`,
      );
    }
  }

  const buys = p.buysH1 ?? 0;
  const sells = p.sellsH1 ?? 0;
  if (buys + sells >= 10 && sells > buys * 2) {
    score += 18;
    reasons.push(
      "Tekanan jual dominan — transaksi jual lebih dari 2x transaksi beli dalam 1 jam terakhir.",
    );
  }

  if (p.priceChangeM5 != null && Math.abs(p.priceChangeM5) > 80) {
    score += 15;
    reasons.push(
      "Harga bergerak ekstrem (lebih dari 80%) dalam 5 menit — pola pump atau dump.",
    );
  }

  if (p.susReports != null && p.susReports > 0) {
    score += 20;
    reasons.push(
      `Komunitas CoinGecko memberi ${p.susReports} laporan mencurigakan (sus report) pada pool ini.`,
    );
  }

  if ((p.volumeH1 ?? 0) <= 0) {
    score += 8;
    reasons.push("Belum ada volume perdagangan dalam 1 jam terakhir.");
  }

  const ageMinutes = (Date.now() - p.poolCreatedAtMs) / 60_000;
  if (ageMinutes >= 0 && ageMinutes < 10) {
    score += 8;
    reasons.push("Pool baru berumur di bawah 10 menit — belum ada riwayat apa pun.");
  }

  score = Math.min(100, score);
  const level: RiskLevel =
    score >= 65 ? "sangat_tinggi" : score >= 40 ? "tinggi" : score >= 20 ? "sedang" : "rendah";
  if (reasons.length === 0) {
    reasons.push("Tidak ada sinyal bahaya menonjol dari data pool saat ini.");
  }
  return { score, level, reasons };
}

function normalizePool(
  res: GtPoolResource,
  includedById: Map<string, GtResource>,
): NormalizedPool | null {
  const a = res.attributes;
  if (!a?.address) return null;
  const createdMs = a.pool_created_at ? Date.parse(a.pool_created_at) : NaN;
  if (!Number.isFinite(createdMs)) return null;

  const baseRef = res.relationships?.base_token?.data;
  const dexRef = res.relationships?.dex?.data;
  const base = baseRef ? includedById.get(baseRef.id) : undefined;
  const dexRes = dexRef ? includedById.get(dexRef.id) : undefined;
  const baseAttrs = (base?.attributes ?? {}) as {
    address?: string;
    name?: string;
    symbol?: string;
    image_url?: string;
  };
  const dexAttrs = (dexRes?.attributes ?? {}) as { name?: string };

  const txH1 = a.transactions?.h1 ?? null;
  return {
    poolAddress: a.address,
    tokenAddress: baseAttrs.address ?? null,
    name: baseAttrs.name ?? a.name ?? "Token tanpa nama",
    symbol: baseAttrs.symbol ?? null,
    imageUrl: baseAttrs.image_url ?? null,
    dex: dexAttrs.name ?? null,
    priceUsd: num(a.base_token_price_usd),
    reserveUsd: num(a.reserve_in_usd),
    fdvUsd: num(a.fdv_usd),
    marketCapUsd: num(a.market_cap_usd),
    volumeM5: num(a.volume_usd?.m5),
    volumeH1: num(a.volume_usd?.h1),
    volumeH6: num(a.volume_usd?.h6),
    volumeH24: num(a.volume_usd?.h24),
    priceChangeM5: num(a.price_change_percentage?.m5),
    priceChangeH1: num(a.price_change_percentage?.h1),
    priceChangeH6: num(a.price_change_percentage?.h6),
    priceChangeH24: num(a.price_change_percentage?.h24),
    buysH1: txH1?.buys ?? null,
    sellsH1: txH1?.sells ?? null,
    buyersH1: txH1?.buyers ?? null,
    sellersH1: txH1?.sellers ?? null,
    susReports: a.community_sus_report ?? null,
    poolCreatedAtMs: createdMs,
  };
}

// Calls the CoinGecko Pro API through the privileged host function,
// which holds the API key. `path` is relative to the Onchain base URL.
async function fetchCgJson(ctx: Ctx, path: string): Promise<unknown> {
  const res = await ctx.executePrivileged(RadarContracts.fetchCoinGecko, {
    path,
  });
  if (res.error === "missing_api_key") {
    throw new Error(
      "Kunci API CoinGecko belum terpasang di server (environment variable COINGECKO_API_KEY kosong), jadi data live belum bisa diambil.",
    );
  }
  if (res.error) {
    throw new Error(`CoinGecko API tidak terjangkau dari server (${res.error}).`);
  }
  if (res.status === 429) {
    throw new Error(
      "Batas permintaan CoinGecko API tercapai karena terlalu sering. Tunggu beberapa menit lalu coba lagi.",
    );
  }
  if (res.status === 401 || res.status === 403) {
    throw new Error(
      `CoinGecko API menolak permintaan dari server (HTTP ${res.status}) — kunci API mungkin tidak valid atau sudah kedaluwarsa.`,
    );
  }
  if (!res.ok) {
    throw new Error(`CoinGecko API sedang bermasalah (HTTP ${res.status}).`);
  }
  try {
    return JSON.parse(res.body) as unknown;
  } catch {
    throw new Error("CoinGecko API mengembalikan respons yang tidak valid.");
  }
}

async function fetchNewPools(ctx: Ctx): Promise<NormalizedPool[]> {
  const byAddress = new Map<string, NormalizedPool>();
  for (const page of [1, 2]) {
    const json = (await fetchCgJson(
      ctx,
      `/networks/solana/new_pools?include=base_token,quote_token,dex&page=${page}`,
    )) as GtListResponse;
    const includedById = new Map<string, GtResource>();
    for (const inc of json.included ?? []) includedById.set(inc.id, inc);
    for (const item of json.data ?? []) {
      const pool = normalizePool(item as GtPoolResource, includedById);
      if (pool) byAddress.set(pool.poolAddress, pool);
    }
  }
  return [...byAddress.values()];
}

// Fetches fresh pools and upserts snapshots. Returns the fetch outcome;
// never throws — callers decide how to present failures.
async function refreshSnapshots(
  ctx: Ctx,
): Promise<{ ok: boolean; count: number; fetchedAt: Date; error: string | null }> {
  const db = ctx.db<typeof schema>();
  const now = new Date();
  try {
    const pools = await fetchNewPools(ctx);
    if (pools.length === 0) {
      throw new Error("CoinGecko API tidak mengembalikan pool baru.");
    }
    for (const p of pools) {
      const risk = assessRisk(p);
      const values = {
        poolAddress: p.poolAddress,
        tokenAddress: p.tokenAddress,
        name: p.name,
        symbol: p.symbol,
        imageUrl: p.imageUrl,
        dex: p.dex,
        priceUsd: p.priceUsd,
        reserveUsd: p.reserveUsd,
        fdvUsd: p.fdvUsd,
        marketCapUsd: p.marketCapUsd,
        volumeM5: p.volumeM5,
        volumeH1: p.volumeH1,
        volumeH6: p.volumeH6,
        volumeH24: p.volumeH24,
        priceChangeM5: p.priceChangeM5,
        priceChangeH1: p.priceChangeH1,
        priceChangeH6: p.priceChangeH6,
        priceChangeH24: p.priceChangeH24,
        buysH1: p.buysH1,
        sellsH1: p.sellsH1,
        buyersH1: p.buyersH1,
        sellersH1: p.sellersH1,
        susReports: p.susReports,
        riskLevel: risk.level,
        riskScore: risk.score,
        riskReasons: JSON.stringify(risk.reasons),
        poolCreatedAt: new Date(p.poolCreatedAtMs),
        fetchedAt: now,
      };
      await db
        .insert(schema.poolSnapshots)
        .values(values)
        .onConflictDoUpdate({
          target: schema.poolSnapshots.poolAddress,
          set: values,
        });
    }
    // Prune pools launched more than 7 days ago so the table stays bounded.
    await db
      .delete(schema.poolSnapshots)
      .where(lt(schema.poolSnapshots.poolCreatedAt, new Date(now.getTime() - RETENTION_MS)));
    await db
      .insert(schema.radarMeta)
      .values({ key: "last_fetch_at", value: now.toISOString() })
      .onConflictDoUpdate({
        target: schema.radarMeta.key,
        set: { value: now.toISOString() },
      });
    await db
      .insert(schema.radarMeta)
      .values({ key: "last_error", value: "" })
      .onConflictDoUpdate({ target: schema.radarMeta.key, set: { value: "" } });
    return { ok: true, count: pools.length, fetchedAt: now, error: null };
  } catch (e) {
    const message = e instanceof Error ? e.message : "Gagal menghubungi CoinGecko API.";
    await db
      .insert(schema.radarMeta)
      .values({ key: "last_error", value: message })
      .onConflictDoUpdate({
        target: schema.radarMeta.key,
        set: { value: message },
      });
    return { ok: false, count: 0, fetchedAt: now, error: message };
  }
}

async function getMeta(ctx: Ctx, key: string): Promise<string | null> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.radarMeta)
    .where(eq(schema.radarMeta.key, key))
    .limit(1);
  return rows[0]?.value ?? null;
}

// ---------- Shared response shapes ----------

const riskLevelSchema = z.enum(["rendah", "sedang", "tinggi", "sangat_tinggi"]);

const poolSchema = z.object({
  pool_address: z.string(),
  token_address: z.string().nullable(),
  name: z.string(),
  symbol: z.string().nullable(),
  image_url: z.string().nullable(),
  dex: z.string().nullable(),
  price_usd: z.number().nullable(),
  reserve_usd: z.number().nullable(),
  fdv_usd: z.number().nullable(),
  market_cap_usd: z.number().nullable(),
  volume_m5: z.number().nullable(),
  volume_h1: z.number().nullable(),
  volume_h6: z.number().nullable(),
  volume_h24: z.number().nullable(),
  price_change_m5: z.number().nullable(),
  price_change_h1: z.number().nullable(),
  price_change_h6: z.number().nullable(),
  price_change_h24: z.number().nullable(),
  buys_h1: z.number().nullable(),
  sells_h1: z.number().nullable(),
  buyers_h1: z.number().nullable(),
  sellers_h1: z.number().nullable(),
  sus_reports: z.number().nullable(),
  risk_level: riskLevelSchema,
  risk_score: z.number(),
  risk_reasons: z.array(z.string()),
  pool_created_at: z.string(),
  watched: z.boolean(),
  geckoterminal_url: z.string(),
  dexscreener_url: z.string(),
});

type PoolOut = z.infer<typeof poolSchema>;

function toPoolOut(
  row: typeof schema.poolSnapshots.$inferSelect,
  watchedSet: Set<string>,
): PoolOut {
  let reasons: string[] = [];
  try {
    const parsed: unknown = JSON.parse(row.riskReasons);
    if (Array.isArray(parsed)) {
      reasons = parsed.filter((r): r is string => typeof r === "string");
    }
  } catch {
    reasons = [];
  }
  return {
    pool_address: row.poolAddress,
    token_address: row.tokenAddress,
    name: row.name,
    symbol: row.symbol,
    image_url: row.imageUrl,
    dex: row.dex,
    price_usd: row.priceUsd,
    reserve_usd: row.reserveUsd,
    fdv_usd: row.fdvUsd,
    market_cap_usd: row.marketCapUsd,
    volume_m5: row.volumeM5,
    volume_h1: row.volumeH1,
    volume_h6: row.volumeH6,
    volume_h24: row.volumeH24,
    price_change_m5: row.priceChangeM5,
    price_change_h1: row.priceChangeH1,
    price_change_h6: row.priceChangeH6,
    price_change_h24: row.priceChangeH24,
    buys_h1: row.buysH1,
    sells_h1: row.sellsH1,
    buyers_h1: row.buyersH1,
    sellers_h1: row.sellersH1,
    sus_reports: row.susReports,
    risk_level: row.riskLevel,
    risk_score: row.riskScore,
    risk_reasons: reasons,
    pool_created_at: row.poolCreatedAt.toISOString(),
    watched: watchedSet.has(row.poolAddress),
    geckoterminal_url: `https://www.geckoterminal.com/solana/pools/${row.poolAddress}`,
    dexscreener_url: `https://dexscreener.com/solana/${row.poolAddress}`,
  };
}

const radarResponse = z.object({
  pools: z.array(poolSchema),
  fetched_at: z.string().nullable(),
  stale: z.boolean(),
  error: z.string().nullable(),
  total_detected: z.number(),
});

type RadarOut = z.infer<typeof radarResponse>;

export const Actions = {
  getRadar: defineAction({
    description:
      "Mengembalikan daftar pool meme Solana terbaru dari cache radar, mengambil data live CoinGecko API (Onchain) dulu bila cache sudah basi.",
    request: z.object({
      sort: z
        .enum(["terbaru", "likuiditas", "volume", "perubahan"])
        .default("terbaru"),
      risk: z
        .enum(["semua", "rendah", "sedang", "tinggi", "sangat_tinggi"])
        .default("semua"),
      search: z.string().max(80).default(""),
      force_refresh: z.boolean().default(false),
    }),
    response: radarResponse,
    privileged: [RadarContracts.fetchCoinGecko],
    async handler(ctx, args): Promise<RadarOut> {
      const db = ctx.db<typeof schema>();
      const lastFetchRaw = await getMeta(ctx, "last_fetch_at");
      const lastFetchMs = lastFetchRaw ? Date.parse(lastFetchRaw) : NaN;
      const isStale =
        args.force_refresh ||
        !Number.isFinite(lastFetchMs) ||
        Date.now() - lastFetchMs > STALE_MS;

      let refreshError: string | null = null;
      if (isStale) {
        const result = await refreshSnapshots(ctx);
        if (!result.ok) refreshError = result.error;
      }

      const rows = await db
        .select()
        .from(schema.poolSnapshots)
        .orderBy(desc(schema.poolSnapshots.poolCreatedAt))
        .limit(300);
      const watchRows = await db.select().from(schema.watchlist);
      const watchedSet = new Set(watchRows.map((w) => w.poolAddress));

      let pools = rows.map((r) => toPoolOut(r, watchedSet));
      const totalDetected = pools.length;

      const q = args.search.trim().toLowerCase();
      if (q) {
        pools = pools.filter(
          (p) =>
            p.name.toLowerCase().includes(q) ||
            (p.symbol ?? "").toLowerCase().includes(q) ||
            p.pool_address.toLowerCase().includes(q),
        );
      }
      if (args.risk !== "semua") {
        pools = pools.filter((p) => p.risk_level === args.risk);
      }
      const byNum = (v: number | null) => (v == null ? -Infinity : v);
      if (args.sort === "likuiditas") {
        pools.sort((a, b) => byNum(b.reserve_usd) - byNum(a.reserve_usd));
      } else if (args.sort === "volume") {
        pools.sort((a, b) => byNum(b.volume_h1) - byNum(a.volume_h1));
      } else if (args.sort === "perubahan") {
        pools.sort((a, b) => byNum(b.price_change_h1) - byNum(a.price_change_h1));
      }
      pools = pools.slice(0, 60);

      const lastError = await getMeta(ctx, "last_error");
      const fetchedAt = await getMeta(ctx, "last_fetch_at");
      const staleNow =
        !fetchedAt || Date.now() - Date.parse(fetchedAt) > STALE_MS;
      return {
        pools,
        fetched_at: fetchedAt,
        stale: staleNow,
        error: refreshError ?? (lastError ? lastError : null),
        total_detected: totalDetected,
      };
    },
  }),

  refreshRadar: defineAction({
    description:
      "Memaksa pengambilan data pool baru Solana dari CoinGecko API (Onchain) sekarang dan menyimpan snapshot terbarunya.",
    request: z.object({}),
    response: z.object({
      ok: z.boolean(),
      count: z.number(),
      fetched_at: z.string(),
      error: z.string().nullable(),
    }),
    privileged: [RadarContracts.fetchCoinGecko],
    async handler(ctx) {
      const result = await refreshSnapshots(ctx);
      ctx.invalidateQueries();
      return {
        ok: result.ok,
        count: result.count,
        fetched_at: result.fetchedAt.toISOString(),
        error: result.error,
      };
    },
  }),

  getPoolDetail: defineAction({
    description:
      "Mengambil detail satu pool Solana langsung dari CoinGecko API (Onchain), dengan fallback ke snapshot cache radar bila sumber gagal.",
    request: z.object({ pool_address: z.string().min(1).max(120) }),
    response: z.object({
      pool: poolSchema.nullable(),
      from_cache: z.boolean(),
      error: z.string().nullable(),
    }),
    privileged: [RadarContracts.fetchCoinGecko],
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const watchRows = await db.select().from(schema.watchlist);
      const watchedSet = new Set(watchRows.map((w) => w.poolAddress));
      try {
        const json = (await fetchCgJson(
          ctx,
          `/networks/solana/pools/${encodeURIComponent(args.pool_address)}?include=base_token,quote_token,dex`,
        )) as { data?: GtPoolResource; included?: GtResource[] };
        if (!json.data) throw new Error("Pool tidak ditemukan di CoinGecko API.");
        const includedById = new Map<string, GtResource>();
        for (const inc of json.included ?? []) includedById.set(inc.id, inc);
        const normalized = normalizePool(json.data, includedById);
        if (!normalized) throw new Error("Data pool tidak lengkap.");
        const risk = assessRisk(normalized);
        const now = new Date();
        const values = {
          poolAddress: normalized.poolAddress,
          tokenAddress: normalized.tokenAddress,
          name: normalized.name,
          symbol: normalized.symbol,
          imageUrl: normalized.imageUrl,
          dex: normalized.dex,
          priceUsd: normalized.priceUsd,
          reserveUsd: normalized.reserveUsd,
          fdvUsd: normalized.fdvUsd,
          marketCapUsd: normalized.marketCapUsd,
          volumeM5: normalized.volumeM5,
          volumeH1: normalized.volumeH1,
          volumeH6: normalized.volumeH6,
          volumeH24: normalized.volumeH24,
          priceChangeM5: normalized.priceChangeM5,
          priceChangeH1: normalized.priceChangeH1,
          priceChangeH6: normalized.priceChangeH6,
          priceChangeH24: normalized.priceChangeH24,
          buysH1: normalized.buysH1,
          sellsH1: normalized.sellsH1,
          buyersH1: normalized.buyersH1,
          sellersH1: normalized.sellersH1,
          susReports: normalized.susReports,
          riskLevel: risk.level,
          riskScore: risk.score,
          riskReasons: JSON.stringify(risk.reasons),
          poolCreatedAt: new Date(normalized.poolCreatedAtMs),
          fetchedAt: now,
        };
        await db
          .insert(schema.poolSnapshots)
          .values(values)
          .onConflictDoUpdate({
            target: schema.poolSnapshots.poolAddress,
            set: values,
          });
        const saved = await db
          .select()
          .from(schema.poolSnapshots)
          .where(eq(schema.poolSnapshots.poolAddress, normalized.poolAddress))
          .limit(1);
        const row = saved[0];
        return {
          pool: row ? toPoolOut(row, watchedSet) : null,
          from_cache: false,
          error: null,
        };
      } catch (e) {
        const message =
          e instanceof Error ? e.message : "Gagal menghubungi CoinGecko API.";
        const cached = await db
          .select()
          .from(schema.poolSnapshots)
          .where(eq(schema.poolSnapshots.poolAddress, args.pool_address))
          .limit(1);
        const row = cached[0];
        return {
          pool: row ? toPoolOut(row, watchedSet) : null,
          from_cache: true,
          error: message,
        };
      }
    },
  }),

  toggleWatch: defineAction({
    description:
      "Menambah atau menghapus satu pool dari daftar pantau (watchlist) milik pengguna.",
    request: z.object({
      pool_address: z.string().min(1).max(120),
      token_address: z.string().max(120).nullable().default(null),
      name: z.string().min(1).max(200),
      symbol: z.string().max(40).nullable().default(null),
    }),
    response: z.object({ watched: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const existing = await db
        .select()
        .from(schema.watchlist)
        .where(eq(schema.watchlist.poolAddress, args.pool_address))
        .limit(1);
      if (existing[0]) {
        await db
          .delete(schema.watchlist)
          .where(eq(schema.watchlist.poolAddress, args.pool_address));
        ctx.invalidateQueries();
        return { watched: false };
      }
      await db.insert(schema.watchlist).values({
        poolAddress: args.pool_address,
        tokenAddress: args.token_address,
        name: args.name,
        symbol: args.symbol,
      });
      ctx.invalidateQueries();
      return { watched: true };
    },
  }),

  listWatchlist: defineAction({
    description:
      "Mengembalikan daftar pantau pengguna digabung dengan snapshot pool terbaru yang tersedia.",
    request: z.object({}),
    response: z.object({
      items: z.array(
        z.object({
          pool_address: z.string(),
          name: z.string(),
          symbol: z.string().nullable(),
          added_at: z.string(),
          pool: poolSchema.nullable(),
        }),
      ),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const watchRows = await db
        .select()
        .from(schema.watchlist)
        .orderBy(desc(schema.watchlist.addedAt));
      const watchedSet = new Set(watchRows.map((w) => w.poolAddress));
      const items = [];
      for (const w of watchRows) {
        const snap = await db
          .select()
          .from(schema.poolSnapshots)
          .where(eq(schema.poolSnapshots.poolAddress, w.poolAddress))
          .limit(1);
        const row = snap[0];
        items.push({
          pool_address: w.poolAddress,
          name: w.name,
          symbol: w.symbol,
          added_at: w.addedAt.toISOString(),
          pool: row ? toPoolOut(row, watchedSet) : null,
        });
      }
      return { items };
    },
  }),
} satisfies ActionsModule;
