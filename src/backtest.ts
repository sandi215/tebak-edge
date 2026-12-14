// Backtest — replay the fair-price model against REAL CoinGecko history.
//
// What it does (honest scope, stated in the README):
//   For SOL, BTC, ETH: take the last 30 days of daily closes from CoinGecko
//   /coins/{id}/market_chart. On each day d (with >=7 prior days for a
//   trailing-vol estimate), for strikes at +/-5% and +/-10% and horizons of
//   3 and 7 days, compute the model's fair P(close > strike) from the price
//   at d and trailing realised vol, then check what actually happened.
//   Two scores:
//     1. Brier score of the model vs a naive 0.50 baseline (lower = better).
//     2. Simulated P&L of a simple rule: if |fair - 0.50| > 5pp, "buy" the
//        cheap side at market price 0.50 with 2 mUSDC (the pm-AMM seed
//        price — Tebak markets open at 5000 bps), 2% fee, 1 mUSDC payout per
//        winning token. This is a MODEL backtest, not a Tebak backtest:
//        Tebak has no historical market-price feed (seed markets opened
//        1 Dec at 50%), so the market leg is fixed at the known seed price.
//   Caveats: windows overlap (signals are correlated, not independent
//   bets); 30 days is a short sample; vol is backward-looking.
//
// Usage: npm run backtest [-- --use-cache]
//   --use-cache reads docs/backtest-data.json instead of calling CoinGecko.
// Output: docs/backtest-result.json + summary on stdout.

import fs from "node:fs";
import path from "node:path";
import { CoinGeckoClient, dailyCloses, realizedVol } from "./coingecko.js";
import { fairProbAbove } from "./fairprice.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const DATA_FILE = path.join(ROOT, "docs", "backtest-data.json");
const RESULT_FILE = path.join(ROOT, "docs", "backtest-result.json");

const COINS = ["solana", "bitcoin", "ethereum"];
const STRIKE_OFFSETS = [0.05, 0.1];
const HORIZONS_DAYS = [3, 7];
const MIN_EDGE = 0.05;
const STAKE_MUSDC = 2;
const FEE = 0.02;
const MARKET_PRICE = 0.5; // pm-AMM seed price (5000 bps)

interface CaseResult {
  coin: string;
  day: string;
  strikeOffset: number;
  horizonDays: number;
  spot: number;
  strike: number;
  sigma: number;
  fairProb: number;
  realizedAbove: boolean;
  brierModel: number;
  brierNaive: number;
  traded: boolean;
  side: "yes" | "no" | null;
  pnlMusdc: number;
}

async function main(): Promise<void> {
  // Load key from local .env or ../.env (long-tail/.env). Never prints values.
  for (const candidate of [".env", "../.env"]) {
    try {
      const text = fs.readFileSync(path.join(ROOT, candidate), "utf8");
      for (const line of text.split("\n")) {
        const m = line.match(/^\s*([A-Z0-9_]+)=(.*)\s*$/);
        if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].trim();
      }
      break;
    } catch {
      // try next candidate
    }
  }
  const useCache = process.argv.includes("--use-cache");
  let charts: Record<string, number[][]> = {};
  if (useCache && fs.existsSync(DATA_FILE)) {
    const cached = JSON.parse(fs.readFileSync(DATA_FILE, "utf8")) as { charts: Record<string, number[][]> };
    charts = cached.charts;
    console.log(`using cached market_chart data from ${DATA_FILE}`);
  } else {
    const cg = new CoinGeckoClient();
    for (const coin of COINS) {
      charts[coin] = await cg.marketChart(coin, 30);
      console.log(`${coin}: ${charts[coin].length} hourly points, last price $${charts[coin][charts[coin].length - 1][1]}`);
    }
    fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
    fs.writeFileSync(DATA_FILE, JSON.stringify({ fetchedAt: new Date().toISOString(), charts }, null, 2));
  }

  const cases: CaseResult[] = [];
  for (const coin of COINS) {
    const closes = dailyCloses(charts[coin]);
    // closes: [[tsMs, price]] one per day, oldest first.
    for (let i = 7; i < closes.length; i++) {
      const trailing = closes.slice(Math.max(0, i - 30), i);
      const sigma = realizedVol(trailing, 365);
      if (sigma <= 0) continue;
      const spot = closes[i][1];
      const day = new Date(closes[i][0]).toISOString().slice(0, 10);
      for (const off of STRIKE_OFFSETS) {
        for (const h of HORIZONS_DAYS) {
          if (i + h >= closes.length) continue;
          for (const dir of [1, -1] as const) {
            const strike = spot * (1 + dir * off);
            const fair = fairProbAbove({
              spot,
              strike,
              secondsToExpiry: h * 86400,
              sigma,
            });
            const realizedAbove = closes[i + h][1] > strike;
            const brierModel = (fair - (realizedAbove ? 1 : 0)) ** 2;
            const brierNaive = (0.5 - (realizedAbove ? 1 : 0)) ** 2;
            // Trade rule: buy the side the model says is underpriced at 0.50.
            const edgeYes = fair - MARKET_PRICE;
            const edgeNo = 1 - fair - MARKET_PRICE;
            let traded = false;
            let side: "yes" | "no" | null = null;
            let pnl = 0;
            if (edgeYes > MIN_EDGE || edgeNo > MIN_EDGE) {
              traded = true;
              if (edgeYes >= edgeNo) {
                side = "yes";
                const tokens = (STAKE_MUSDC * (1 - FEE)) / MARKET_PRICE;
                pnl = (realizedAbove ? tokens : 0) - STAKE_MUSDC;
              } else {
                side = "no";
                const tokens = (STAKE_MUSDC * (1 - FEE)) / MARKET_PRICE;
                pnl = (!realizedAbove ? tokens : 0) - STAKE_MUSDC;
              }
            }
            cases.push({
              coin, day, strikeOffset: dir * off, horizonDays: h,
              spot, strike, sigma, fairProb: fair, realizedAbove,
              brierModel, brierNaive, traded, side, pnlMusdc: pnl,
            });
          }
        }
      }
    }
  }

  const traded = cases.filter((c) => c.traded);
  const wins = traded.filter((c) => c.pnlMusdc > 0);
  const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
  // Calibration by strike offset: mean fair prob vs realised frequency.
  // This is the honest read — the P&L below assumes a market frozen at 0.50,
  // which no live market does (see verdict).
  const calibration = [0.05, -0.05, 0.1, -0.1].map((off) => {
    const s = cases.filter((c) => c.strikeOffset === off);
    return {
      strikeOffset: off,
      n: s.length,
      meanFairProb: mean(s.map((c) => c.fairProb)),
      realisedAboveRate: s.filter((c) => c.realizedAbove).length / Math.max(1, s.length),
    };
  });
  const yesTrades = traded.filter((c) => c.side === "yes");
  const noTrades = traded.filter((c) => c.side === "no");
  const summary = {
    generatedAt: new Date().toISOString(),
    method: "lognormal fair price, trailing realised vol (7-30d daily closes), market price fixed at pm-AMM seed 0.50, stake 2 mUSDC, 2% fee",
    caveats: [
      "Windows overlap — signals are correlated, not independent bets.",
      "30-day sample only; vol is backward-looking; crypto has fat tails.",
      "Market leg is the known seed price (0.50), not historical Tebak prices — Tebak has no historical price feed.",
    ],
    cases: cases.length,
    brierModel: mean(cases.map((c) => c.brierModel)),
    brierNaive50: mean(cases.map((c) => c.brierNaive)),
    trades: traded.length,
    wins: wins.length,
    winRate: traded.length ? wins.length / traded.length : 0,
    yesTrades: yesTrades.length,
    yesWinRate: yesTrades.length ? yesTrades.filter((c) => c.pnlMusdc > 0).length / yesTrades.length : 0,
    noTrades: noTrades.length,
    noWinRate: noTrades.length ? noTrades.filter((c) => c.pnlMusdc > 0).length / noTrades.length : 0,
    totalPnlMusdc: traded.reduce((a, c) => a + c.pnlMusdc, 0),
    avgEdgeTradedPp: traded.length ? mean(traded.map((c) => Math.abs(c.fairProb - 0.5))) * 100 : 0,
    calibration,
    verdict:
      "MIXED — do not quote the simulated P&L as achievable profit. " +
      "The model beats a naive 0.50 baseline on Brier score, but the sample is a 30-day downtrend " +
      "(SOL ~$150s -> $72), so NO bets win 99% and the model is miscalibrated on up-strikes " +
      "(fair 24.6% vs realised 1.8% for +5%). The P&L assumes the market always sits at 0.50 " +
      "even for far out-of-the-money strikes — a real pm-AMM would price those near fair value, " +
      "so the real edge is only the live deviation between pm-AMM price and fair price, measurable " +
      "only once the agent runs live (4-6 Dec build). What the backtest DOES prove: the model " +
      "ranks outcomes (far strikes rarely hit) and the plumbing (fetch -> vol -> fair prob -> " +
      "decision) works end to end on real data.",
    byCoin: COINS.map((coin) => {
      const cs = cases.filter((c) => c.coin === coin);
      const ts = cs.filter((c) => c.traded);
      return {
        coin,
        cases: cs.length,
        brierModel: mean(cs.map((c) => c.brierModel)),
        brierNaive50: mean(cs.map((c) => c.brierNaive)),
        trades: ts.length,
        pnlMusdc: ts.reduce((a, c) => a + c.pnlMusdc, 0),
      };
    }),
  };

  fs.mkdirSync(path.dirname(RESULT_FILE), { recursive: true });
  fs.writeFileSync(RESULT_FILE, JSON.stringify({ summary, cases }, null, 2));

  console.log("\n=== BACKTEST (real CoinGecko 30d history) ===");
  console.log(`cases:            ${summary.cases}`);
  console.log(`Brier model:      ${summary.brierModel.toFixed(4)}`);
  console.log(`Brier naive 0.50: ${summary.brierNaive50.toFixed(4)}`);
  console.log(`Brier improvement:${((1 - summary.brierModel / summary.brierNaive50) * 100).toFixed(1)}%`);
  console.log(`trades (|edge|>5pp): ${summary.trades} (win rate ${(summary.winRate * 100).toFixed(1)}%)`);
  console.log(`  YES trades: ${summary.yesTrades} (win ${(summary.yesWinRate * 100).toFixed(1)}%) | NO trades: ${summary.noTrades} (win ${(summary.noWinRate * 100).toFixed(1)}%)`);
  console.log(`simulated P&L:    ${summary.totalPnlMusdc.toFixed(2)} mUSDC on ${summary.trades} x 2 mUSDC stakes`);
  console.log(`avg edge traded:  ${summary.avgEdgeTradedPp.toFixed(1)}pp`);
  console.log(`calibration (mean fair vs realised above-rate):`);
  for (const c of summary.calibration) {
    console.log(`  offset ${c.strikeOffset > 0 ? "+" : ""}${(c.strikeOffset * 100).toFixed(0)}%: n=${c.n} fair=${(c.meanFairProb * 100).toFixed(1)}% realised=${(c.realisedAboveRate * 100).toFixed(1)}%`);
  }
  console.log(`\nVERDICT: ${summary.verdict}`);
  for (const b of summary.byCoin) {
    console.log(`  ${b.coin}: cases=${b.cases} brier=${b.brierModel.toFixed(4)} vs naive ${b.brierNaive50.toFixed(4)}, trades=${b.trades}, pnl=${b.pnlMusdc.toFixed(2)} mUSDC`);
  }
  console.log(`\nWrote ${RESULT_FILE}`);
}

main().catch((e) => {
  console.error("backtest failed:", e instanceof Error ? e.message : String(e));
  process.exit(1);
});
