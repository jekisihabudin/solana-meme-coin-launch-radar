// Privileged host functions for the Solana Meme Coin Launch Radar.
//
// The CoinGecko Pro API key is a secret: it is read ONLY here, from the
// host process environment variable COINGECKO_API_KEY, and it never
// leaves this privileged process — actions receive only the API's HTTP
// status and response body. The key is never written to a file, the
// client bundle, a response, or a log.

import {
  definePrivilegedContracts,
  definePrivilegedHandlers,
  z,
} from "@hatch/space-sdk";

export const RadarContracts = definePrivilegedContracts({
  fetchCoinGecko: {
    request: z.object({ path: z.string().min(1).max(300) }),
    response: z.object({
      ok: z.boolean(),
      status: z.number(),
      body: z.string(),
      error: z.string().nullable(),
    }),
    timeoutMs: 25_000,
  },
});

const CG_BASE = "https://pro-api.coingecko.com/api/v3/onchain";

export const privilegedHandlers = definePrivilegedHandlers(RadarContracts, {
  fetchCoinGecko: async ({ path }) => {
    const apiKey = process.env.COINGECKO_API_KEY?.trim();
    if (!apiKey) {
      return { ok: false, status: 0, body: "", error: "missing_api_key" };
    }
    if (!path.startsWith("/networks/solana/")) {
      return { ok: false, status: 0, body: "", error: "invalid_path" };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20_000);
    try {
      const res = await fetch(`${CG_BASE}${path}`, {
        headers: {
          Accept: "application/json",
          "x-cg-pro-api-key": apiKey,
          "User-Agent":
            "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36",
        },
        signal: controller.signal,
      });
      const body = await res.text();
      return { ok: res.ok, status: res.status, body, error: null };
    } catch (e) {
      return {
        ok: false,
        status: 0,
        body: "",
        error: e instanceof Error ? e.message : "fetch_failed",
      };
    } finally {
      clearTimeout(timer);
    }
  },
});
