import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import {
AlertTriangle,
ArrowDownRight,
ArrowUpRight,
ChevronLeft,
ExternalLink,
Radar,
RefreshCw,
Search,
ShieldAlert,
Star,
} from "lucide-react";
import { api, type ApiResponse } from "./api";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";

const FIELDS = actionFields<typeof Actions>();

type Pool = ApiResponse<typeof api, "getRadar">["pools"][number];
type SortKey = "terbaru" | "likuiditas" | "volume" | "perubahan";
type RiskFilter = "semua" | Pool["risk_level"];
type Tab = "radar" | "pantau";

// ---------- formatting helpers ----------

function fmtMoney(v: number | null): string {
  if (v == null) return "—";
  if (v >= 1_000_000_000) return `$${(v / 1_000_000_000).toFixed(2)} M`;
  if (v >= 1_000_000) return `$${(v / 1_000_000).toFixed(2)} jt`;
  if (v >= 1_000) return `$${(v / 1_000).toFixed(1)} rb`;
  if (v >= 1) return `$${v.toFixed(2)}`;
  return `$${v.toFixed(4)}`;
}

function fmtPrice(v: number | null): string {
  if (v == null) return "—";
  if (v >= 1) return `$${v.toFixed(4).replace(/0+$/, "").replace(/\.$/, ".0")}`;
  if (v >= 0.0001) return `$${v.toFixed(6).replace(/0+$/, "")}`;
  return `$${v.toFixed(10).replace(/0+$/, "")}`;
}

function fmtPct(v: number | null): string {
  if (v == null) return "—";
  const sign = v > 0 ? "+" : "";
  return `${sign}${v.toFixed(1)}%`;
}

function ageLabel(iso: string): string {
  const diffMs = Date.now() - Date.parse(iso);
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 1) return "baru saja";
  if (minutes < 60) return `${minutes} mnt lalu`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} jam lalu`;
  const days = Math.floor(hours / 24);
  return `${days} hari lalu`;
}

function wibTime(iso: string | null): string {
  if (!iso) return "—";
  return new Intl.DateTimeFormat("id-ID", {
    timeZone: "Asia/Jakarta",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(iso));
}

function wibClock(iso: string | null): string {
  if (!iso) return "—";
  return `${new Intl.DateTimeFormat("id-ID", {
    timeZone: "Asia/Jakarta",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(iso))} WIB`;
}

const RISK_META: Record<
  Pool["risk_level"],
  { label: string; color: string }
> = {
  rendah: { label: "Risiko Rendah", color: "#0d9d57" },
  sedang: { label: "Risiko Sedang", color: "#b97e08" },
  tinggi: { label: "Risiko Tinggi", color: "#e05d04" },
  sangat_tinggi: { label: "Risiko Sangat Tinggi", color: "#d92d20" },
};

function shortAddr(addr: string): string {
  if (addr.length <= 14) return addr;
  return `${addr.slice(0, 6)}…${addr.slice(-5)}`;
}

// ---------- small components ----------

function TokenLogo({ pool, size = 40 }: { pool: Pool; size?: number }) {
  const [failed, setFailed] = useState(false);
  const letter = (pool.symbol ?? pool.name ?? "?").slice(0, 1).toUpperCase();
  if (pool.image_url && !failed) {
    return (
      <img
        src={pool.image_url}
        alt=""
        width={size}
        height={size}
        loading="lazy"
        onError={() => setFailed(true)}
        className="shrink-0 rounded-full object-cover"
        style={{ width: size, height: size }}
      />
    );
  }
  return (
    <div
      aria-hidden
      className="flex shrink-0 items-center justify-center rounded-full font-semibold"
      style={{
        width: size,
        height: size,
        background: "var(--surface-alt)",
        color: "var(--accent)",
        border: "1px solid var(--border)",
      }}
    >
      {letter}
    </div>
  );
}

function RiskBadge({ level, score }: { level: Pool["risk_level"]; score?: number }) {
  const meta = RISK_META[level];
  return (
    <span
      className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold whitespace-nowrap"
      style={{ color: meta.color, border: `1px solid ${meta.color}` }}
    >
      <ShieldAlert size={12} aria-hidden />
      {meta.label}
      {score != null ? ` · ${score}` : ""}
    </span>
  );
}

function PctChip({ value }: { value: number | null }) {
  if (value == null) return <span className="font-mono text-sm text-[var(--dim)]">—</span>;
  const up = value >= 0;
  return (
    <span
      className="inline-flex items-center gap-0.5 font-mono text-sm font-medium"
      style={{ color: up ? "var(--accent)" : "var(--danger)" }}
    >
      {up ? <ArrowUpRight size={14} aria-hidden /> : <ArrowDownRight size={14} aria-hidden />}
      {fmtPct(value)}
    </span>
  );
}

function WatchButton({
  pool,
  onToggle,
  pending,
}: {
  pool: Pool;
  onToggle: (pool: Pool) => void;
  pending: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={
        pool.watched
          ? `Hapus ${pool.name} dari daftar pantau`
          : `Pantau token ${pool.name}`
      }
      aria-pressed={pool.watched}
      disabled={pending}
      onClick={(e) => {
        e.stopPropagation();
        onToggle(pool);
      }}
      className="flex items-center justify-center rounded-full p-2"
      style={{ color: pool.watched ? "var(--warn)" : "var(--dim)" }}
    >
      <Star size={20} fill={pool.watched ? "currentColor" : "none"} aria-hidden />
    </button>
  );
}

function PoolCard({
  pool,
  onOpen,
  onToggle,
  togglePending,
}: {
  pool: Pool;
  onOpen: (pool: Pool) => void;
  onToggle: (pool: Pool) => void;
  togglePending: boolean;
}) {
  return (
    <article
      className="rounded-[var(--radius)] border p-3"
      style={{ background: "var(--surface)", borderColor: "var(--border)" }}
    >
      <div className="flex items-start gap-3">
        <button
          type="button"
          onClick={() => onOpen(pool)}
          aria-label={`Lihat detail ${pool.name}`}
          className="flex min-w-0 flex-1 items-start gap-3 text-left"
        >
          <TokenLogo pool={pool} />
          <span className="min-w-0 flex-1">
            <span className="flex items-baseline gap-2">
              <span className="truncate text-base font-semibold text-[var(--text)]">
                {pool.name}
              </span>
              {pool.symbol ? (
                <span className="shrink-0 font-mono text-xs text-[var(--dim)]">
                  ${pool.symbol}
                </span>
              ) : null}
            </span>
            <span className="mt-0.5 block text-xs text-[var(--dim)]">
              Launch {ageLabel(pool.pool_created_at)} · {wibTime(pool.pool_created_at)}
              {pool.dex ? ` · ${pool.dex}` : ""}
            </span>
          </span>
        </button>
        <WatchButton pool={pool} onToggle={onToggle} pending={togglePending} />
      </div>

      <button
        type="button"
        onClick={() => onOpen(pool)}
        aria-label={`Lihat detail ${pool.name}`}
        className="mt-3 block w-full text-left"
      >
        <span className="flex items-end justify-between gap-2">
          <span>
            <span className="block font-mono text-lg leading-tight font-semibold text-[var(--text)]">
              {fmtPrice(pool.price_usd)}
            </span>
            <span className="text-xs text-[var(--dim)]">Harga</span>
          </span>
          <span className="text-right">
            <span className="block">
              <PctChip value={pool.price_change_h1} />
            </span>
            <span className="text-xs text-[var(--dim)]">1 jam</span>
          </span>
        </span>

        <span className="mt-3 grid grid-cols-3 gap-2">
          <span>
            <span className="block font-mono text-sm font-medium text-[var(--text)]">
              {fmtMoney(pool.reserve_usd)}
            </span>
            <span className="text-xs text-[var(--dim)]">Likuiditas</span>
          </span>
          <span>
            <span className="block font-mono text-sm font-medium text-[var(--text)]">
              {fmtMoney(pool.volume_h1)}
            </span>
            <span className="text-xs text-[var(--dim)]">Volume 1j</span>
          </span>
          <span>
            <span className="block font-mono text-sm font-medium text-[var(--text)]">
              {pool.buys_h1 ?? "—"}
              <span className="text-[var(--dim)]"> / </span>
              <span style={{ color: "var(--danger)" }}>{pool.sells_h1 ?? "—"}</span>
            </span>
            <span className="text-xs text-[var(--dim)]">Beli / Jual 1j</span>
          </span>
        </span>

        <span className="mt-3 flex items-center justify-between gap-2">
          <RiskBadge level={pool.risk_level} score={pool.risk_score} />
          <span className="font-mono text-xs text-[var(--dim)]">
            {shortAddr(pool.pool_address)}
          </span>
        </span>
      </button>
    </article>
  );
}

// ---------- detail view ----------

function StatCell({ label, value }: { label: string; value: string }) {
  return (
    <div
      className="rounded-[var(--radius)] border p-3"
      style={{ background: "var(--surface)", borderColor: "var(--border)" }}
    >
      <p className="font-mono text-base font-semibold break-all text-[var(--text)]">{value}</p>
      <p className="mt-0.5 text-xs text-[var(--dim)]">{label}</p>
    </div>
  );
}

function PoolDetail({
  address,
  onBack,
  onToggle,
  togglePending,
}: {
  address: string;
  onBack: () => void;
  onToggle: (pool: Pool) => void;
  togglePending: boolean;
}) {
  const detail = useQuery({
    queryKey: ["pool-detail", address],
    queryFn: () => api.getPoolDetail({ pool_address: address }),
    refetchInterval: 60_000,
  });
  const pool = detail.data?.pool ?? null;

  return (
    <div>
      <button
        type="button"
        onClick={onBack}
        className="mb-3 inline-flex items-center gap-1 text-sm font-medium"
        style={{ color: "var(--accent)" }}
      >
        <ChevronLeft size={18} aria-hidden /> Kembali ke radar
      </button>

      {detail.isPending ? (
        <p className="py-10 text-center text-sm text-[var(--dim)]">Memuat detail pool…</p>
      ) : !pool ? (
        <div className="py-10 text-center">
          <AlertTriangle size={28} className="mx-auto" style={{ color: "var(--warn)" }} aria-hidden />
          <p className="mt-2 text-sm text-[var(--text)]">Detail pool tidak tersedia.</p>
          {detail.data?.error ? (
            <p className="mt-1 text-xs text-[var(--dim)]">{detail.data.error}</p>
          ) : null}
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          <div className="flex items-start gap-3">
            <TokenLogo pool={pool} size={52} />
            <div className="min-w-0 flex-1">
              <h2 className="truncate text-xl font-bold text-[var(--text)]">{pool.name}</h2>
              <p className="font-mono text-sm text-[var(--dim)]">
                {pool.symbol ? `$${pool.symbol} · ` : ""}
                {pool.dex ?? "DEX Solana"}
              </p>
              <p className="mt-0.5 text-xs text-[var(--dim)]">
                Launch {ageLabel(pool.pool_created_at)} · {wibTime(pool.pool_created_at)} WIB
              </p>
            </div>
            <WatchButton pool={pool} onToggle={onToggle} pending={togglePending} />
          </div>

          {detail.data?.from_cache ? (
            <p className="rounded-[var(--radius)] border px-3 py-2 text-xs text-[var(--dim)]" style={{ borderColor: "var(--border)", background: "var(--surface)" }}>
              CoinGecko API sedang tidak terjangkau — menampilkan data terakhir yang tersimpan.
            </p>
          ) : null}

          <div
            className="rounded-[var(--radius)] border p-3"
            style={{ background: "var(--surface)", borderColor: "var(--border)" }}
          >
            <div className="flex items-end justify-between">
              <div>
                <p className="font-mono text-2xl font-bold text-[var(--text)]">
                  {fmtPrice(pool.price_usd)}
                </p>
                <p className="text-xs text-[var(--dim)]">Harga saat ini</p>
              </div>
              <RiskBadge level={pool.risk_level} score={pool.risk_score} />
            </div>
            <div className="mt-3 grid grid-cols-4 gap-2 text-center">
              {(
                [
                  ["5 mnt", pool.price_change_m5],
                  ["1 jam", pool.price_change_h1],
                  ["6 jam", pool.price_change_h6],
                  ["24 jam", pool.price_change_h24],
                ] as const
              ).map(([label, v]) => (
                <div key={label}>
                  <PctChip value={v} />
                  <p className="text-xs text-[var(--dim)]">{label}</p>
                </div>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <StatCell label="Likuiditas (reserve)" value={fmtMoney(pool.reserve_usd)} />
            <StatCell label="FDV" value={fmtMoney(pool.fdv_usd)} />
            <StatCell label="Market cap" value={fmtMoney(pool.market_cap_usd)} />
            <StatCell label="Volume 24 jam" value={fmtMoney(pool.volume_h24)} />
            <StatCell label="Volume 1 jam" value={fmtMoney(pool.volume_h1)} />
            <StatCell label="Volume 5 menit" value={fmtMoney(pool.volume_m5)} />
            <StatCell
              label="Transaksi beli / jual (1 jam)"
              value={`${pool.buys_h1 ?? "—"} / ${pool.sells_h1 ?? "—"}`}
            />
            <StatCell
              label="Pembeli / penjual unik (1 jam)"
              value={`${pool.buyers_h1 ?? "—"} / ${pool.sellers_h1 ?? "—"}`}
            />
          </div>

          {pool.buys_h1 != null && pool.sells_h1 != null && pool.buys_h1 + pool.sells_h1 > 0 ? (
            <div
              className="rounded-[var(--radius)] border p-3"
              style={{ background: "var(--surface)", borderColor: "var(--border)" }}
            >
              <div className="flex justify-between text-xs text-[var(--dim)]">
                <span>
                  Beli <span className="font-mono" style={{ color: "var(--accent)" }}>{pool.buys_h1}</span>
                </span>
                <span>
                  Jual <span className="font-mono" style={{ color: "var(--danger)" }}>{pool.sells_h1}</span>
                </span>
              </div>
              <div className="mt-2 flex h-2.5 w-full overflow-hidden rounded-full" role="img" aria-label={`Rasio beli ${pool.buys_h1} berbanding jual ${pool.sells_h1} dalam 1 jam`}>
                <div
                  style={{
                    width: `${(pool.buys_h1 / (pool.buys_h1 + pool.sells_h1)) * 100}%`,
                    background: "var(--accent)",
                  }}
                />
                <div className="flex-1" style={{ background: "var(--danger)" }} />
              </div>
            </div>
          ) : null}

          <div
            className="rounded-[var(--radius)] border p-3"
            style={{ background: "var(--surface)", borderColor: "var(--border)" }}
          >
            <h3 className="flex items-center gap-2 text-sm font-semibold text-[var(--text)]">
              <ShieldAlert size={16} aria-hidden style={{ color: RISK_META[pool.risk_level].color }} />
              Sinyal risiko — skor {pool.risk_score}/100
            </h3>
            <ul className="mt-2 flex list-disc flex-col gap-1.5 pl-5 text-sm text-[var(--text)]">
              {pool.risk_reasons.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
            <p className="mt-2 text-xs text-[var(--dim)]">
              Skor dihitung dari data pool CoinGecko: likuiditas, rasio FDV, tekanan
              jual, kecepatan perubahan harga, dan laporan komunitas. Ini heuristik
              pemantauan, bukan saran keuangan.
            </p>
          </div>

          <div
            className="rounded-[var(--radius)] border p-3 font-mono text-xs break-all"
            style={{ background: "var(--surface)", borderColor: "var(--border)", color: "var(--dim)" }}
          >
            <p>Pool: {pool.pool_address}</p>
            {pool.token_address ? <p className="mt-1">Token: {pool.token_address}</p> : null}
          </div>

          <div className="grid grid-cols-2 gap-2 pb-2">
            <a
              href={pool.dexscreener_url}
              target="_blank"
              rel="noreferrer"
              className="flex items-center justify-center gap-2 rounded-[var(--radius)] px-3 py-2.5 text-sm font-semibold"
              style={{ background: "var(--accent)", color: "var(--on-accent)" }}
            >
              DexScreener <ExternalLink size={15} aria-hidden />
            </a>
            <a
              href={pool.geckoterminal_url}
              target="_blank"
              rel="noreferrer"
              className="flex items-center justify-center gap-2 rounded-[var(--radius)] border px-3 py-2.5 text-sm font-semibold text-[var(--text)]"
              style={{ borderColor: "var(--border)", background: "var(--surface)" }}
            >
              GeckoTerminal <ExternalLink size={15} aria-hidden />
            </a>
          </div>
        </div>
      )}
    </div>
  );
}

// ---------- main app ----------

const RISK_CHIPS: { key: RiskFilter; label: string }[] = [
  { key: "semua", label: "Semua risiko" },
  { key: "rendah", label: "Rendah" },
  { key: "sedang", label: "Sedang" },
  { key: "tinggi", label: "Tinggi" },
  { key: "sangat_tinggi", label: "Sangat tinggi" },
];

export function App() {
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<Tab>("radar");
  const [sort, setSort] = useState<SortKey>("terbaru");
  const [risk, setRisk] = useState<RiskFilter>("semua");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const radar = useQuery({
    queryKey: ["radar", sort, risk, search],
    queryFn: () =>
      api.getRadar({ sort, risk, search, force_refresh: false }),
    refetchInterval: 60_000,
  });

  const watchlist = useQuery({
    queryKey: ["watchlist"],
    queryFn: () => api.listWatchlist({}),
    enabled: tab === "pantau",
  });

  const refresh = useMutation({
    mutationFn: async () => await api.refreshRadar({}),
    onSuccess: (res) => {
      if (!res.ok) {
        setNotice(
          res.error
            ? `Gagal memperbarui dari CoinGecko: ${res.error}`
            : "Gagal memperbarui data. Coba lagi sebentar.",
        );
      } else {
        setNotice(null);
      }
      void queryClient.invalidateQueries({ queryKey: ["radar"] });
      void queryClient.invalidateQueries({ queryKey: ["watchlist"] });
    },
    onError: () => setNotice("Gagal memperbarui data. Periksa koneksi lalu coba lagi."),
  });

  const toggle = useMutation({
    mutationFn: async (pool: Pool) =>
      await api.toggleWatch({
        pool_address: pool.pool_address,
        token_address: pool.token_address,
        name: pool.name,
        symbol: pool.symbol,
      }),
    onSuccess: () => {
      setNotice(null);
      void queryClient.invalidateQueries({ queryKey: ["radar"] });
      void queryClient.invalidateQueries({ queryKey: ["watchlist"] });
      void queryClient.invalidateQueries({ queryKey: ["pool-detail"] });
    },
    onError: () => setNotice("Gagal mengubah daftar pantau. Coba lagi."),
  });

  const pools = radar.data?.pools ?? [];
  const isFetching = radar.isFetching || refresh.isPending;

  const highRiskCount = useMemo(
    () =>
      pools.filter(
        (p) => p.risk_level === "tinggi" || p.risk_level === "sangat_tinggi",
      ).length,
    [pools],
  );

  const openPool = (pool: Pool) => setSelected(pool.pool_address);
  const togglePool = (pool: Pool) => toggle.mutate(pool);

  return (
    <div className="min-h-screen bg-[var(--bg)] font-display">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />

      <main className="mx-auto w-full max-w-3xl px-4 pt-4 pb-28">
        {selected ? (
          <PoolDetail
            address={selected}
            onBack={() => setSelected(null)}
            onToggle={togglePool}
            togglePending={toggle.isPending}
          />
        ) : (
          <>
            {/* Status strip */}
            <section
              aria-label="Status radar"
              className="rounded-[var(--radius)] border p-3"
              style={{ background: "var(--surface)", borderColor: "var(--border)" }}
            >
              <div className="flex items-center gap-3">
                <span
                  className={
                    radar.data && !radar.data.fetched_at && radar.data.error
                      ? "inline-block h-3 w-3 shrink-0 rounded-full"
                      : "radar-dot inline-block h-3 w-3 shrink-0 rounded-full"
                  }
                  style={{
                    background:
                      radar.data && !radar.data.fetched_at && radar.data.error
                        ? "var(--danger)"
                        : "var(--accent)",
                  }}
                  aria-hidden
                />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-bold tracking-wide text-[var(--text)]">
                    {radar.data && !radar.data.fetched_at && radar.data.error
                      ? "RADAR GAGAL MEMUAT — SOLANA"
                      : "RADAR AKTIF — SOLANA"}
                  </p>
                  <p className="text-xs text-[var(--dim)]">
                    {radar.data
                      ? `${radar.data.total_detected} launch terdeteksi · data per ${wibClock(radar.data.fetched_at)}`
                      : "Menghubungi CoinGecko…"}
                    {radar.data?.stale ? " · data terakhir tersimpan" : ""}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => refresh.mutate()}
                  disabled={isFetching}
                  aria-label="Perbarui data radar sekarang"
                  className="flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm font-semibold"
                  style={{ borderColor: "var(--border)", color: "var(--accent)" }}
                >
                  <RefreshCw
                    size={15}
                    aria-hidden
                    className={isFetching ? "animate-spin" : undefined}
                  />
                  Perbarui
                </button>
              </div>
              {highRiskCount > 0 && tab === "radar" ? (
                <p className="mt-2 flex items-center gap-1.5 text-xs" style={{ color: "var(--danger)" }}>
                  <AlertTriangle size={13} aria-hidden />
                  {highRiskCount} token di halaman ini berisiko tinggi — cek sinyal risikonya sebelum membuka tautan keluar.
                </p>
              ) : null}
            </section>

            {notice ? (
              <p
                role="alert"
                className="mt-3 rounded-[var(--radius)] border px-3 py-2 text-sm"
                style={{ borderColor: "var(--warn)", color: "var(--text)", background: "var(--surface)" }}
              >
                {notice}
              </p>
            ) : null}

            {tab === "radar" ? (
              <>
                {/* Controls */}
                <div className="mt-4 flex flex-col gap-3">
                  <label className="relative block">
                    <Search
                      size={16}
                      aria-hidden
                      className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2"
                      style={{ color: "var(--dim)" }}
                    />
                    <input
                      {...FIELDS.getRadar.search}
                      type="search"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="Cari nama token, simbol, atau alamat pool…"
                      aria-label="Cari token"
                      className="w-full rounded-[var(--radius)] border py-2 pr-3 pl-9 text-sm text-[var(--text)]"
                      style={{ background: "var(--surface)", borderColor: "var(--border)" }}
                    />
                  </label>

                  <div className="flex items-center gap-2">
                    <label htmlFor="sort-select" className="text-sm text-[var(--dim)]">
                      Urutkan
                    </label>
                    <select
                      id="sort-select"
                      value={sort}
                      onChange={(e) => setSort(e.target.value as SortKey)}
                      className="rounded-[var(--radius)] border px-2 py-1.5 text-sm text-[var(--text)]"
                      style={{ background: "var(--surface)", borderColor: "var(--border)" }}
                    >
                      <option value="terbaru">Paling baru launch</option>
                      <option value="likuiditas">Likuiditas tertinggi</option>
                      <option value="volume">Volume 1 jam tertinggi</option>
                      <option value="perubahan">Kenaikan harga 1 jam</option>
                    </select>
                  </div>

                  <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter tingkat risiko">
                    {RISK_CHIPS.map((chip) => {
                      const active = risk === chip.key;
                      return (
                        <button
                          key={chip.key}
                          type="button"
                          aria-pressed={active}
                          onClick={() => setRisk(chip.key)}
                          className="rounded-full border px-3 py-1.5 text-xs font-semibold"
                          style={
                            active
                              ? { background: "var(--accent)", color: "var(--on-accent)", borderColor: "var(--accent)" }
                              : { background: "var(--surface)", color: "var(--dim)", borderColor: "var(--border)" }
                          }
                        >
                          {chip.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* List */}
                <div className="mt-4 flex flex-col gap-3">
                  {radar.isPending ? (
                    <p className="py-12 text-center text-sm text-[var(--dim)]">
                      Memindai pool baru di Solana…
                    </p>
                  ) : radar.data && radar.data.pools.length === 0 && radar.data.error ? (
                    <div className="py-12 text-center">
                      <AlertTriangle size={30} className="mx-auto" style={{ color: "var(--warn)" }} aria-hidden />
                      <p className="mt-3 text-sm font-medium text-[var(--text)]">
                        Data live belum bisa diambil.
                      </p>
                      <p className="mx-auto mt-1 max-w-sm text-xs text-[var(--dim)]">
                        {radar.data.error} Radar akan mencoba lagi otomatis, atau tekan
                        tombol di bawah.
                      </p>
                      <button
                        type="button"
                        onClick={() => refresh.mutate()}
                        disabled={isFetching}
                        className="mt-4 rounded-full px-4 py-2 text-sm font-semibold"
                        style={{ background: "var(--accent)", color: "var(--on-accent)" }}
                      >
                        Coba lagi
                      </button>
                    </div>
                  ) : pools.length === 0 ? (
                    <p className="py-12 text-center text-sm text-[var(--dim)]">
                      Tidak ada token yang cocok dengan filter ini. Coba longgarkan filter
                      risiko atau kata pencarian.
                    </p>
                  ) : (
                    pools.map((pool) => (
                      <PoolCard
                        key={pool.pool_address}
                        pool={pool}
                        onOpen={openPool}
                        onToggle={togglePool}
                        togglePending={toggle.isPending}
                      />
                    ))
                  )}
                </div>
              </>
            ) : (
              /* Watchlist tab */
              <div className="mt-4 flex flex-col gap-3">
                {watchlist.isPending ? (
                  <p className="py-12 text-center text-sm text-[var(--dim)]">Memuat daftar pantau…</p>
                ) : (watchlist.data?.items.length ?? 0) === 0 ? (
                  <div className="py-12 text-center">
                    <Star size={30} className="mx-auto" style={{ color: "var(--dim)" }} aria-hidden />
                    <p className="mt-3 text-sm font-medium text-[var(--text)]">
                      Belum ada token yang dipantau.
                    </p>
                    <p className="mx-auto mt-1 max-w-sm text-xs text-[var(--dim)]">
                      Ketuk ikon bintang pada token di tab Radar untuk memantaunya di sini.
                    </p>
                  </div>
                ) : (
                  watchlist.data?.items.map((item) =>
                    item.pool ? (
                      <PoolCard
                        key={item.pool_address}
                        pool={item.pool}
                        onOpen={openPool}
                        onToggle={togglePool}
                        togglePending={toggle.isPending}
                      />
                    ) : (
                      <article
                        key={item.pool_address}
                        className="rounded-[var(--radius)] border p-3"
                        style={{ background: "var(--surface)", borderColor: "var(--border)" }}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <p className="truncate text-base font-semibold text-[var(--text)]">
                              {item.name}
                              {item.symbol ? (
                                <span className="ml-2 font-mono text-xs text-[var(--dim)]">
                                  ${item.symbol}
                                </span>
                              ) : null}
                            </p>
                            <p className="text-xs text-[var(--dim)]">
                              Snapshot pool sudah tidak tersimpan — ketuk untuk mengambil data terbaru.
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => setSelected(item.pool_address)}
                            className="shrink-0 rounded-full border px-3 py-1.5 text-sm font-semibold"
                            style={{ borderColor: "var(--border)", color: "var(--accent)" }}
                          >
                            Buka
                          </button>
                        </div>
                      </article>
                    ),
                  )
                )}
              </div>
            )}

            <footer className="mt-8 text-center text-xs leading-relaxed text-[var(--dim)]">
              <p>
                Sumber data: CoinGecko API (pool baru Solana). Radar ini hanya untuk
                memantau — tidak ada koneksi wallet dan tidak ada trading di dalam
                aplikasi. Pembelian dilakukan di luar lewat tautan DexScreener atau
                GeckoTerminal pada tiap token.
              </p>
              <p className="mt-2 font-semibold text-[var(--text)]">Powered by CoinGecko</p>
              <p className="mt-1">
                Token meme sangat berisiko. Sinyal risiko di sini adalah heuristik dari
                data pool, bukan jaminan keamanan.
              </p>
            </footer>
          </>
        )}
      </main>

      {/* Bottom tab bar */}
      {!selected ? (
        <nav
          aria-label="Navigasi utama"
          className="fixed inset-x-0 bottom-0 border-t pb-safe"
          style={{ background: "var(--surface)", borderColor: "var(--border)" }}
        >
          <div className="mx-auto grid max-w-3xl grid-cols-2">
            <button
              type="button"
              aria-pressed={tab === "radar"}
              onClick={() => setTab("radar")}
              className="flex flex-col items-center gap-0.5 py-2.5 text-xs font-semibold"
              style={{ color: tab === "radar" ? "var(--accent)" : "var(--dim)" }}
            >
              <Radar size={20} aria-hidden /> Radar
            </button>
            <button
              type="button"
              aria-pressed={tab === "pantau"}
              onClick={() => setTab("pantau")}
              className="flex flex-col items-center gap-0.5 py-2.5 text-xs font-semibold"
              style={{ color: tab === "pantau" ? "var(--accent)" : "var(--dim)" }}
            >
              <Star size={20} aria-hidden /> Pantau
            </button>
          </div>
        </nav>
      ) : null}
    </div>
  );
}
