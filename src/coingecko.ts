// CoinGecko Pro client for Tebak Edge.
// Base: https://pro-api.coingecko.com/api/v3, header x-cg-pro-api-key (Analyst
// plan: 500k calls/mo, 500 RPM, valid to 31 Dec 2026). Key comes from env only
// (COINGECKO_API_KEY) — never logged, never committed.
// Rules: 30s in-memory cache per URL, retry with exponential backoff on
// 429/5xx (max 3 attempts), and a client-side rate limiter that keeps us far
// below 500 RPM (min 500 ms between calls = max ~120/min).
//
// Verified live 2 Dec 2026 — see docs/endpoint-verification.md (11/11).
// Corrections found during verification:
//   - /coins/top_gainers_losers REQUIRES ?vs_currency=usd (else 400).
//   - top_holders live at data.attributes.holders[] (not data[]).
//   - token info GT score lives at data.attributes.gt_score.

export const COINGECKO_BASE =
  process.env.COINGECKO_BASE_URL ?? "https://pro-api.coingecko.com/api/v3";

// Min interval between calls (ms). 500 ms => ~120 calls/min, 4x under the
// 500 RPM Analyst limit. The agent loop runs every 60 s and makes ~3 calls,
// so real usage is ~3/min.
const MIN_INTERVAL_MS = 500;
const CACHE_TTL_MS = 30_000;
const MAX_ATTEMPTS = 3;

export interface SimplePrice {
  [coinId: string]: { usd: number; usd_24h_vol?: number };
}

export interface TokenPriceData {
  [address: string]: string; // price in USD, as a decimal string
}

export interface TokenInfo {
  address: string;
  name: string;
  symbol: string;
  decimals: number;
  coingeckoCoinId: string | null;
  gtScore: number | null;
  gtVerified: boolean;
}

export interface TopHolder {
  rank: number;
  address: string;
  label: string | null;
  amount: string;
  percentage: string;
  value: string;
}

export interface NewPool {
  address: string;
  name: string;
  baseTokenPriceUsd: string;
  quoteTokenPriceUsd: string;
  reserveInUsd: string;
  poolCreatedAt: string;
  dexId: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class CoinGeckoClient {
  private readonly key: string;
  private readonly cache = new Map<string, { at: number; data: unknown }>();
  private lastCallAt = 0;
  /** Calls made by this client instance (for the decision log). */
  callsMade = 0;

  constructor(apiKey?: string) {
    const key = apiKey ?? process.env.COINGECKO_API_KEY ?? "";
    if (!key) {
      throw new Error(
        "COINGECKO_API_KEY is not set. Copy .env.example to .env and add your key.",
      );
    }
    this.key = key;
  }

  private async get<T>(path: string): Promise<T> {
    const url = `${COINGECKO_BASE}${path}`;
    const cached = this.cache.get(url);
    if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
      return cached.data as T;
    }
    // Rate limiter: space calls out.
    const wait = MIN_INTERVAL_MS - (Date.now() - this.lastCallAt);
    if (wait > 0) await sleep(wait);

    let lastErr: Error | null = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      this.lastCallAt = Date.now();
      this.callsMade++;
      const res = await fetch(url, {
        headers: { "x-cg-pro-api-key": this.key, accept: "application/json" },
      });
      if (res.ok) {
        const data = (await res.json()) as T;
        this.cache.set(url, { at: Date.now(), data });
        return data;
      }
      const body = await res.text().catch(() => "");
      lastErr = new Error(
        `CoinGecko ${res.status} on ${path}: ${body.slice(0, 200)}`,
      );
      // Retry only on rate-limit / transient server errors.
      if (res.status !== 429 && res.status < 500) throw lastErr;
      if (attempt < MAX_ATTEMPTS) {
        const backoff = 1000 * 2 ** (attempt - 1);
        const retryAfter = Number(res.headers.get("retry-after")) * 1000;
        await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : backoff);
      }
    }
    throw lastErr ?? new Error(`CoinGecko request failed: ${path}`);
  }

  /** Live prices, e.g. ids=solana,bitcoin,ethereum. */
  async simplePrice(ids: string[]): Promise<SimplePrice> {
    return this.get<SimplePrice>(
      `/simple/price?ids=${ids.join(",")}&vs_currencies=usd&include_24hr_vol=true`,
    );
  }

  /** [timestampMs, price][] — days=30 returns hourly points (721). */
  async marketChart(coinId: string, days = 30): Promise<number[][]> {
    const data = await this.get<{ prices: number[][] }>(
      `/coins/${coinId}/market_chart?vs_currency=usd&days=${days}`,
    );
    return data.prices;
  }

  /** Requires vs_currency (verified: without it the API returns 400). */
  async topGainersLosers(): Promise<{
    top_gainers: { id: string; symbol: string; usd_24h_change: number }[];
    top_losers: { id: string; symbol: string; usd_24h_change: number }[];
  }> {
    return this.get("/coins/top_gainers_losers?vs_currency=usd");
  }

  async trending(): Promise<{ coins: { item: { id: string; name: string; symbol: string } }[] }> {
    return this.get("/search/trending");
  }

  /** Live USD price for Solana tokens by mint address. */
  async tokenPrice(addresses: string[]): Promise<TokenPriceData> {
    const data = await this.get<{
      data: { attributes: { token_prices: TokenPriceData } };
    }>(`/onchain/simple/networks/solana/token_price/${addresses.join(",")}`);
    return data.data.attributes.token_prices;
  }

  /** Token metadata incl. GT score (Analyst+). */
  async tokenInfo(address: string): Promise<TokenInfo> {
    const data = await this.get<{
      data: { attributes: Record<string, unknown> };
    }>(`/onchain/networks/solana/tokens/${address}/info`);
    const a = data.data.attributes;
    return {
      address: String(a.address),
      name: String(a.name),
      symbol: String(a.symbol),
      decimals: Number(a.decimals),
      coingeckoCoinId: (a.coingecko_coin_id as string | null) ?? null,
      gtScore: typeof a.gt_score === "number" ? a.gt_score : null,
      gtVerified: Boolean(a.gt_verified),
    };
  }

  /** Holder concentration (Analyst+). Top-1 share is the key risk signal. */
  async topHolders(address: string): Promise<TopHolder[]> {
    const data = await this.get<{
      data: { attributes: { holders: TopHolder[] } };
    }>(`/onchain/networks/solana/tokens/${address}/top_holders`);
    return data.data.attributes.holders ?? [];
  }

  /** Newest Solana pools (discovery fallback when megafilter is unavailable). */
  async newPools(page = 1): Promise<NewPool[]> {
    const data = await this.get<{ data: { attributes: Record<string, unknown> }[] }>(
      `/onchain/networks/solana/new_pools?page=${page}`,
    );
    return data.data.map((p) => {
      const a = p.attributes;
      return {
        address: String(a.address),
        name: String(a.name),
        baseTokenPriceUsd: String(a.base_token_price_usd),
        quoteTokenPriceUsd: String(a.quote_token_price_usd),
        reserveInUsd: String(a.reserve_in_usd),
        poolCreatedAt: String(a.pool_created_at),
        dexId: String(a.dex_id),
      };
    });
  }

  /** Analyst-exclusive pool screener. Verified live 2 Dec 2026. */
  async megafilter(opts: {
    networks?: string;
    reserveInUsdMin?: number;
    page?: number;
  } = {}): Promise<NewPool[]> {
    const q = new URLSearchParams();
    q.set("networks", opts.networks ?? "solana");
    if (opts.reserveInUsdMin !== undefined) q.set("reserve_in_usd_min", String(opts.reserveInUsdMin));
    q.set("page", String(opts.page ?? 1));
    const data = await this.get<{ data: { attributes: Record<string, unknown> }[] }>(
      `/onchain/pools/megafilter?${q.toString()}`,
    );
    return data.data.map((p) => {
      const a = p.attributes;
      return {
        address: String(a.address),
        name: String(a.name),
        baseTokenPriceUsd: String(a.base_token_price_usd),
        quoteTokenPriceUsd: String(a.quote_token_price_usd),
        reserveInUsd: String(a.reserve_in_usd),
        poolCreatedAt: String(a.pool_created_at),
        dexId: String(a.dex_id),
      };
    });
  }

  /** OHLCV for one pool (optional in v1; verified live, 1 row for a new pool). */
  async poolOhlcv(poolAddress: string, timeframe: "day" | "hour" | "minute" = "day", limit = 30): Promise<number[][]> {
    const data = await this.get<{
      data: { attributes: { ohlcv_list: number[][] } };
    }>(`/onchain/networks/solana/pools/${poolAddress}/ohlcv/${timeframe}?aggregate=1&limit=${limit}`);
    return data.data.attributes.ohlcv_list ?? [];
  }
}

/**
 * Annualised realised volatility from a price series.
 * prices: [[tsMs, price], ...] (hourly from market_chart, or daily closes).
 * Uses log returns, std * sqrt(periodsPerYear). For daily closes use 365.
 */
export function realizedVol(prices: number[][], periodsPerYear = 365): number {
  if (prices.length < 3) return 0;
  const rets: number[] = [];
  for (let i = 1; i < prices.length; i++) {
    const p0 = prices[i - 1][1];
    const p1 = prices[i][1];
    if (p0 > 0 && p1 > 0) rets.push(Math.log(p1 / p0));
  }
  if (rets.length < 2) return 0;
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const variance = rets.reduce((a, r) => a + (r - mean) ** 2, 0) / (rets.length - 1);
  return Math.sqrt(variance) * Math.sqrt(periodsPerYear);
}

/** Daily closes (last point per UTC day) from an hourly market_chart series. */
export function dailyCloses(prices: number[][]): number[][] {
  const byDay = new Map<string, number[]>();
  for (const [ts, p] of prices) {
    const day = new Date(ts).toISOString().slice(0, 10);
    byDay.set(day, [ts, p]); // last point of the day wins
  }
  return [...byDay.values()].sort((a, b) => a[0] - b[0]);
}
