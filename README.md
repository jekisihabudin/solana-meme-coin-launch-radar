# Solana Meme Coin Launch Radar

A live dashboard that surfaces newly launched Solana meme coins — launch time, price, liquidity, volume, and risk signals for every token — built for the **Long Tail CoinGecko API Hackathon on Solana** (Superteam Earn, **Analytics, Data & Media** track).

Built by Jeki Sihabudin (@jekisihabudin), solo.

> **Status:** the code is complete and switched to the official CoinGecko Pro API. The live deployment needs the `COINGECKO_API_KEY` environment variable set on its server host before it can fetch live data; until then it shows an honest "key not installed" state and never invents rows.

## Demo video

Watch a 90-second demo of the radar: [demo-video.mp4](demo/demo-video.mp4)

## What it does

- Lists the newest Solana pools as they launch, newest first, with launch time, price, liquidity (reserve in USD), FDV, market cap, 1h volume, and buy/sell activity.
- Computes transparent, rule-based risk signals from real API fields only (very low liquidity, extreme FDV/liquidity ratio, sell dominance, extreme 5-minute price moves, community suspicious reports, zero 1h volume). Each triggered rule is shown to the user in Indonesian.
- Token detail view with price history windows, transactions, and risk reasons.
- Search and filters, sorting by liquidity / 1h volume / 1h price change.
- Watchlist ("Pantau") to pin tokens.
- No wallet connection, no trading inside the app — monitoring only, with outbound links to GeckoTerminal and DexScreener per token.

## Live demo

The live app is deployed as a Muse full-stack TypeScript space. Demo link: _see the submission form on Superteam Earn_.

## How CoinGecko API is used

This project meaningfully uses the **official keyed CoinGecko Pro API (Onchain)**. The public keyless GeckoTerminal API is **not** used as a data source (it appears only as an outbound link target).

| Endpoint | Used by | Calls |
|---|---|---|
| `GET https://pro-api.coingecko.com/api/v3/onchain/networks/solana/new_pools?include=base_token,quote_token,dex&page={1,2}` | Pool list + cache refresh (`getRadar`, `refreshRadar`) | 2 calls per refresh cycle |
| `GET https://pro-api.coingecko.com/api/v3/onchain/networks/solana/pools/{pool_address}?include=base_token,quote_token,dex` | Pool detail (`getPoolDetail`) | 1 call per detail open |

**Call frequency:** a refresh cycle runs when the radar is opened with a cache older than 2 minutes, on the manual "Perbarui" button, and once daily via a silent scheduled refresh. The open client re-queries every 60 seconds, which only hits the API when the 2-minute staleness budget has lapsed. Steady-state load is about 2 list calls per 2 minutes while the radar is open, plus 1 detail call per minute per open detail view.

**Authentication:** header `x-cg-pro-api-key`. The key is read **only on the server**, from the environment variable `COINGECKO_API_KEY`, by a privileged host function (`server/src/privileged.ts`). The key never reaches the client bundle, any file, the repo, or any API response. The app was granted complimentary CoinGecko Analyst API access for this hackathon (free until 31 December 2026).

**Attribution:** the UI shows "Powered by CoinGecko".

**What's new for this hackathon:** the radar was first built on 9 December 2026 with the public GeckoTerminal API; for Long Tail it was rebuilt to use the official keyed CoinGecko Pro API Onchain endpoints above, with the same UI, risk scoring, filters, and watchlist.

## Setup

Requirements: [Bun](https://bun.sh) 1.3+.

```bash
bun install
cp .env.example .env   # then put your own CoinGecko Pro API key in .env
bun run build
```

Environment variables (see `.env.example`):

- `COINGECKO_API_KEY` — your CoinGecko Pro API key (Analyst plan or higher). **Required for live data. Never commit the real key.**

This project runs as a Muse full-stack TypeScript space: a React client (`client/`) plus server actions (`server/src/`) backed by SQLite via Drizzle (`drizzle/`). The `@hatch/space-sdk` dependency is provided by the Muse platform runtime. The server fetches CoinGecko data server-side, normalizes it, caches pool snapshots, and serves them to the client — the API key never leaves the server.

## Project structure

```
client/                 React frontend (radar list, token detail, watchlist)
server/src/actions.ts   Server actions: getRadar, refreshRadar, getPoolDetail, watchlist
server/src/privileged.ts  Privileged CoinGecko fetch (reads COINGECKO_API_KEY from env)
server/src/schema.ts    Drizzle schema (pool snapshots, watchlist)
drizzle/                SQLite migrations
```

## License

MIT
