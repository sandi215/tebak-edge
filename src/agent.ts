// Tebak Edge agent loop — one tick every 60 s:
//   markets (allowlist) -> CoinGecko data -> fair price -> edge ->
//   policy check -> execute / queue / log.
// Default mode is dry-run: decisions are logged, no transaction is ever sent.
// The agent NEVER needs a wallet in dry-run mode.
//
// Env:
//   COINGECKO_API_KEY   (required) — Analyst key, from .env
//   RPC_URL             (default devnet) — Solana RPC, devnet only
//   AGENT_MODE          dry-run | approve | auto (default dry-run)
//   MARKET_ALLOWLIST    comma-separated market PDAs the agent may trade
//   AGENT_WALLET_PATH   keypair JSON (only needed for approve/auto)
//   MARKET_CONFIG       JSON file with [{coinId, strike, marketPda, question}]
//                       — maps each market to its underlying + strike
//   DECISION_LOG        JSONL decision log (default data/decisions.jsonl)
//   LOOP_SECONDS        (default 60)
//   MAX_TICKS           run N ticks then exit (default: run forever)
//
// Market config format (data/markets.json):
//   [{ "coinId": "solana", "strike": 200, "marketPda": "37qv...", "question": "Will SOL close above $200 on 5 Dec 2026?" }]

import fs from "node:fs";
import path from "node:path";
import { CoinGeckoClient, dailyCloses, realizedVol } from "./coingecko.js";
import { fairProbAbove, edgePoints, kellyFraction } from "./fairprice.js";
import { Policy, policyFromEnv, recordSpend, type TradeIntent } from "./policy.js";
import { PmAmmAdapter, loadSeededMarkets } from "./pmamm.js";
import { buildDashboardData, writeDashboardData } from "./dashboard-data.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface MarketConfig {
  coinId: string;
  strike: number;
  marketPda: string;
  question: string;
}

export interface Decision {
  at: string;
  marketPda: string;
  question: string;
  coinId: string;
  spot: number;
  strike: number;
  sigma30d: number;
  secondsToExpiry: number;
  fairProb: number;
  marketPrice: number | null;
  edgePoints: number;
  side: "yes" | "no" | null;
  amountMusdc: number;
  action: string;
  reason: string;
  txSignature: string | null;
  coingecko: { endpoint: string; fetchedAt: string }[];
}

function loadEnvFile(): void {
  // Minimal .env loader (no dependency): KEY=VALUE lines, no interpolation.
  // Only fills vars that are not already set. Never prints values.
  for (const candidate of [".env", "../.env"]) {
    try {
      const text = fs.readFileSync(candidate, "utf8");
      for (const line of text.split("\n")) {
        const m = line.match(/^\s*([A-Z0-9_]+)=(.*)\s*$/);
        if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].trim();
      }
      return;
    } catch {
      // try next candidate
    }
  }
}

export async function runAgent(opts: { maxTicks?: number } = {}): Promise<void> {
  loadEnvFile();
  const policy = new Policy(policyFromEnv());
  const cfg = policy.config;
  const loopSeconds = Number(process.env.LOOP_SECONDS ?? 60);
  const maxTicks = opts.maxTicks ?? Number(process.env.MAX_TICKS ?? 0); // 0 = forever
  const logFile = process.env.DECISION_LOG ?? "data/decisions.jsonl";
  const marketConfigFile = process.env.MARKET_CONFIG ?? "data/markets.json";

  let markets: MarketConfig[] = [];
  try {
    markets = JSON.parse(fs.readFileSync(marketConfigFile, "utf8")) as MarketConfig[];
  } catch {
    // Fall back to the Tebak seed file shape (name + marketPda only):
    // strike/coin are then parsed from the question ("SOL ... $200").
    try {
      const seeded = loadSeededMarkets(
        process.env.SEED_FILE ?? "../solana-perps/scripts/seed-markets-result.json",
      );
      markets = seeded
        .map((m) => {
          const mm = m.name.match(/(SOL|BTC|ETH).*\$([\d,]+)/);
          if (!mm) return null;
          const coinId = mm[1] === "SOL" ? "solana" : mm[1] === "BTC" ? "bitcoin" : "ethereum";
          return {
            coinId,
            strike: Number(mm[2].replace(/,/g, "")),
            marketPda: m.marketPda,
            question: m.name,
          };
        })
        .filter((m): m is MarketConfig => m !== null);
    } catch {
      markets = [];
    }
  }
  // Policy allowlist wins: only trade markets the user listed.
  if (cfg.allowlist.length > 0) {
    markets = markets.filter((m) => cfg.allowlist.includes(m.marketPda));
  }

  console.log(
    `[agent] mode=${cfg.mode} markets=${markets.length} loop=${loopSeconds}s ` +
      `max/trade=${cfg.maxPerTradeMusdc} mUSDC max/day=${cfg.maxPerDayMusdc} mUSDC ` +
      `minEdge=${(cfg.minEdgePoints * 100).toFixed(0)}pp killSwitch=${policy.killSwitchActive}`,
  );
  if (markets.length === 0) {
    console.log("[agent] no markets configured — create data/markets.json or set MARKET_ALLOWLIST + SEED_FILE. Exiting.");
    return;
  }

  const cg = new CoinGeckoClient();
  let adapter: PmAmmAdapter | null = null;
  if (cfg.mode !== "dry-run") {
    const walletPath = process.env.AGENT_WALLET_PATH;
    if (!walletPath) throw new Error("AGENT_WALLET_PATH is required in approve/auto mode");
    adapter = new PmAmmAdapter(PmAmmAdapter.keypairFromFile(walletPath));
    console.log(`[agent] wallet ${adapter.walletAddress} (devnet only)`);
  } else {
    // Dry-run still reads live market state (price, expiry) via a throwaway
    // keypair — fetchMarket is a read, no signing. The adapter refuses any
    // signing call, so dry-run cannot transact even by bug.
    const { Keypair } = await import("@solana/web3.js");
    adapter = new PmAmmAdapter(Keypair.generate(), process.env.RPC_URL, true);
    console.log("[agent] dry-run: read-only market adapter (no wallet, no signing)");
  }

  // Volatility cache: recompute at most once per hour per coin.
  const volCache = new Map<string, { at: number; sigma: number }>();
  async function sigma30d(coinId: string): Promise<number> {
    const hit = volCache.get(coinId);
    if (hit && Date.now() - hit.at < 3600_000) return hit.sigma;
    const chart = await cg.marketChart(coinId, 30);
    const sigma = realizedVol(dailyCloses(chart), 365);
    volCache.set(coinId, { at: Date.now(), sigma });
    return sigma;
  }

  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  const dashboardFile = process.env.DASHBOARD_JSON ?? "dashboard/decisions.json";
  async function refreshDashboard(): Promise<void> {
    // Best-effort: a failed dashboard refresh must never stop the loop.
    try {
      if (!adapter) return;
      const data = await buildDashboardData({ adapter, markets, policy, logFile });
      writeDashboardData(data, dashboardFile);
    } catch (e) {
      console.log(
        `[agent] dashboard refresh failed: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }
  await refreshDashboard();
  let tick = 0;
  for (;;) {
    tick++;
    if (policy.killSwitchActive) {
      console.log("[agent] kill switch active — stopping loop.");
      break;
    }
    for (const m of markets) {
      try {
        const decision = await evaluateMarket(cg, adapter, policy, m, sigma30d, logFile);
        console.log(
          `[tick ${tick}] ${m.coinId} $${decision.spot} strike $${m.strike} ` +
            `fair=${(decision.fairProb * 100).toFixed(1)}% mkt=${decision.marketPrice === null ? "n/a" : (decision.marketPrice * 100).toFixed(1) + "%"} ` +
            `edge=${(decision.edgePoints * 100).toFixed(1)}pp -> ${decision.action} (${decision.reason})`,
        );
      } catch (e) {
        console.log(`[tick ${tick}] ${m.marketPda} error: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    await refreshDashboard();
    if (maxTicks > 0 && tick >= maxTicks) break;
    await sleep(loopSeconds * 1000);
  }
  console.log(`[agent] stopped after ${tick} tick(s). Decisions in ${logFile}.`);
}

async function evaluateMarket(
  cg: CoinGeckoClient,
  adapter: PmAmmAdapter | null,
  policy: Policy,
  m: MarketConfig,
  sigma30d: (coinId: string) => Promise<number>,
  logFile: string,
): Promise<Decision> {
  const fetchedAt = new Date().toISOString();
  const [prices, sigma, view] = await Promise.all([
    cg.simplePrice([m.coinId]),
    sigma30d(m.coinId),
    adapter ? adapter.fetchMarketView(m.marketPda) : Promise.resolve(null),
  ]);
  const spot = prices[m.coinId]?.usd ?? 0;
  // Market price + expiry come from the on-chain market account, read via
  // the adapter (read-only in dry-run). If the RPC read fails, the decision
  // is logged as "no market data" rather than guessed.
  const marketPrice = view?.yesPrice ?? null;
  const secondsToExpiry = view ? Math.max(0, view.secondsLeft) : 0;
  const fairProb =
    spot > 0 && secondsToExpiry > 0
      ? fairProbAbove({ spot, strike: m.strike, secondsToExpiry, sigma })
      : 0.5;

  let side: "yes" | "no" | null = null;
  let edge = 0;
  let amount = 0;
  if (marketPrice !== null) {
    const edgeYes = edgePoints(fairProb, marketPrice);
    const edgeNo = edgePoints(1 - fairProb, 1 - marketPrice);
    if (edgeYes >= edgeNo && edgeYes > 0) {
      side = "yes";
      edge = edgeYes;
    } else if (edgeNo > 0) {
      side = "no";
      edge = edgeNo;
    }
    if (side) {
      const frac = kellyFraction(edge, marketPrice, side);
      amount = frac * policy.config.maxPerTradeMusdc;
    }
  }

  const intent: TradeIntent = {
    marketPda: m.marketPda,
    marketQuestion: m.question,
    side: side ?? "yes",
    amountMusdc: amount,
    marketPrice: marketPrice ?? 0.5,
    fairProb,
    edgePoints: edge,
    evidence: {
      coingeckoSpot: { endpoint: "/simple/price", coin: m.coinId, usd: spot, at: fetchedAt },
      coingeckoVol: { endpoint: "/coins/{id}/market_chart?days=30", sigma30d: sigma },
    },
  };
  const verdict = marketPrice === null
    ? { allowed: false, action: "skip" as const, reason: "no live market price (RPC market read failed)", amountMusdc: 0 }
    : policy.check(intent);

  let txSignature: string | null = null;
  let queueDuplicate = false;
  if (verdict.action === "execute" && adapter && side) {
    txSignature = await adapter.buy(m.marketPda, side, verdict.amountMusdc);
    recordSpend(policy.config.spendLedgerFile, verdict.amountMusdc);
  } else if (verdict.action === "queue") {
    const queueFile = policy.config.approvalQueueFile;
    fs.mkdirSync(path.dirname(queueFile), { recursive: true });
    let queue: unknown[] = [];
    try {
      queue = JSON.parse(fs.readFileSync(queueFile, "utf8")) as unknown[];
    } catch {
      queue = [];
    }
    // One open proposal per (market, side, amount): a later tick with the
    // same intent does not spam the queue. A changed amount queues anew.
    const amountKey = verdict.amountMusdc.toFixed(6);
    queueDuplicate = queue.some((q) => {
      const e = q as { marketPda?: unknown; side?: unknown; amountMusdc?: unknown };
      return (
        e.marketPda === intent.marketPda &&
        e.side === intent.side &&
        Number(e.amountMusdc).toFixed(6) === amountKey
      );
    });
    if (!queueDuplicate) {
      queue.push({ ...intent, verdict, at: fetchedAt });
      fs.writeFileSync(queueFile, JSON.stringify(queue, null, 2));
    }
  }

  const decision: Decision = {
    at: fetchedAt,
    marketPda: m.marketPda,
    question: m.question,
    coinId: m.coinId,
    spot,
    strike: m.strike,
    sigma30d: sigma,
    secondsToExpiry,
    fairProb,
    marketPrice,
    edgePoints: edge,
    side,
    amountMusdc: verdict.amountMusdc,
    action: verdict.action,
    reason:
      verdict.reason + (queueDuplicate ? " — already in approval queue, not duplicated" : ""),
    txSignature,
    coingecko: [
      { endpoint: "/simple/price", fetchedAt },
      { endpoint: "/coins/{id}/market_chart?days=30", fetchedAt },
    ],
  };
  fs.appendFileSync(logFile, JSON.stringify(decision) + "\n");
  return decision;
}

// Run when invoked directly: `node dist/agent.js`
const isMain = process.argv[1]?.endsWith("/agent.js") || process.argv[1]?.endsWith("\\agent.js");
if (isMain) {
  runAgent().catch((e) => {
    console.error("[agent] fatal:", e instanceof Error ? e.message : String(e));
    process.exit(1);
  });
}
