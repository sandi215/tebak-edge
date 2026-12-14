// Fair-price model for Tebak Edge — chain-agnostic decision layer.
// (Shared core with the ETHGlobal Jalur A agent; only the execution adapter
// in pmamm.ts is Solana-specific.)
//
// Model: lognormal (Black-Scholes-style, drift = 0 — the risk-neutral
// assumption for a prediction market on a traded underlying).
//   P(S_T > K) = N(d2),  d2 = [ln(S/K) - 0.5 * sigma^2 * T] / (sigma * sqrt(T))
//   P(S_T < K) = 1 - P(S_T > K)
// S = live price (CoinGecko), K = strike, T = years to market end,
// sigma = annualised realised vol over the last 30 days (CoinGecko
// market_chart). No drift term: a prediction market pays 1 if the event
// happens, so the fair price IS the probability under the market's measure;
// adding a drift would inject an opinion the data does not support.
//
// Limits (stated honestly in the README): lognormal vol is backward-looking,
// crypto has fat tails and jumps, and 30-day vol understates crash risk.
// The backtest (src/backtest.ts) measures the model against realised
// outcomes instead of assuming it is right.

/** Standard normal CDF (Abramowitz & Stegun 7.1.26, |err| < 1.5e-7). */
export function normCdf(x: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989423 * Math.exp(-(x * x) / 2);
  const p =
    d *
    t *
    (0.3193815 +
      t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return x > 0 ? 1 - p : p;
}

export interface FairPriceInput {
  /** Live spot price S (CoinGecko). */
  spot: number;
  /** Strike K from the market question. */
  strike: number;
  /** Seconds until the market resolves. */
  secondsToExpiry: number;
  /** Annualised realised volatility (e.g. 0.85 = 85%). */
  sigma: number;
}

/** Fair probability the underlying closes ABOVE the strike at expiry. */
export function fairProbAbove(input: FairPriceInput): number {
  const { spot: S, strike: K, secondsToExpiry, sigma } = input;
  if (!(S > 0 && K > 0 && sigma > 0 && secondsToExpiry > 0)) return 0.5;
  const T = secondsToExpiry / (365 * 24 * 3600);
  const volT = sigma * Math.sqrt(T);
  if (volT < 1e-9) return S > K ? 1 : 0;
  const d2 = (Math.log(S / K) - 0.5 * sigma * sigma * T) / volT;
  const p = normCdf(d2);
  return Math.min(0.999, Math.max(0.001, p));
}

/** Edge in probability points: fair prob minus market-implied prob. */
export function edgePoints(fairProb: number, marketPrice: number): number {
  return fairProb - marketPrice;
}

/**
 * Position size from edge, capped hard by policy.
 * Fractional Kelly for a binary payoff: f* = edge / (1 - price) for a YES
 * buy (and edge / price for a NO buy). We use quarter-Kelly and let
 * policy.ts enforce the absolute caps (max 2 mUSDC/trade, 10/day).
 * Returns a fraction of the per-trade cap (0..1); 0 means "don't trade".
 */
export function kellyFraction(edge: number, marketPrice: number, side: "yes" | "no"): number {
  if (edge <= 0) return 0;
  const price = side === "yes" ? marketPrice : 1 - marketPrice;
  if (price <= 0.02 || price >= 0.98) return 0; // no edge at the extremes
  const fullKelly = edge / (1 - price);
  return Math.min(1, 0.25 * fullKelly);
}
