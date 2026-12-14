// Dashboard data builder — turns the agent's decision log + approval queue +
// spend ledger into the JSON the static dashboard renders
// (dashboard/decisions.json). Live chain reads (positions) are best-effort:
// if the devnet RPC is unreachable, positions are reported as unavailable
// and the feed still renders from the log. No key material is ever printed
// or written here.
//
// Standalone use: `node dist/dashboard-data.js` (or `npm run dashboard:data`)
// reads the same env as the agent and writes dashboard/decisions.json once.

import fs from "node:fs";
import path from "node:path";
import { Keypair, PublicKey } from "@solana/web3.js";
import { PmAmmAdapter } from "./pmamm.js";
import { Policy, policyFromEnv } from "./policy.js";
import type { Decision, MarketConfig } from "./agent.js";

export interface DashboardPosition {
  marketPda: string;
  question: string;
  coinId: string;
  yesBalance: number;
  noBalance: number;
  yesPrice: number | null;
  valueMusdc: number | null;
}

export interface DashboardData {
  generatedAt: string;
  mode: string;
  wallet: string;
  killSwitchActive: boolean;
  caps: { maxPerTradeMusdc: number; maxPerDayMusdc: number; minEdgePoints: number };
  spentTodayMusdc: number;
  spentTotalMusdc: number;
  claimedTotalMusdc: number;
  positions: DashboardPosition[];
  positionsUnavailable: string | null;
  positionValueMusdc: number | null;
  pnlMusdc: number | null;
  decisions: Decision[];
  edgeSeries: {
    at: string;
    coinId: string;
    fairProb: number;
    marketPrice: number | null;
    edgePoints: number;
  }[];
  queue: unknown[];
}

function readJsonl<T>(file: string): T[] {
  try {
    return fs
      .readFileSync(file, "utf8")
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => JSON.parse(l) as T);
  } catch {
    return [];
  }
}

function readJsonArray<T>(file: string): T[] {
  try {
    const v = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
    return Array.isArray(v) ? (v as T[]) : [];
  } catch {
    return [];
  }
}

function readLedgerTotal(file: string): number {
  const entries = readJsonArray<{ at: number; amountMusdc: number }>(file);
  return entries.reduce((s, e) => s + (Number(e.amountMusdc) || 0), 0);
}

export async function buildDashboardData(opts: {
  adapter: PmAmmAdapter;
  markets: MarketConfig[];
  policy: Policy;
  logFile: string;
  queueFile?: string;
  ledgerFile?: string;
}): Promise<DashboardData> {
  const queueFile = opts.queueFile ?? opts.policy.config.approvalQueueFile;
  const ledgerFile = opts.ledgerFile ?? opts.policy.config.spendLedgerFile;
  const decisions = readJsonl<Decision>(opts.logFile);
  const queue = readJsonArray<unknown>(queueFile);
  const spentTotal = readLedgerTotal(ledgerFile);
  const claimedTotal = decisions
    .filter((d) => d.action === "claim")
    .reduce((sum, d) => sum + (Number(d.amountMusdc) || 0), 0);

  // Positions: best-effort. A single failing market does not blank the rest;
  // if every market read fails, the dashboard says so explicitly.
  const positions: DashboardPosition[] = [];
  const errors: string[] = [];
  let owner: PublicKey | null = null;
  try {
    owner = new PublicKey(opts.adapter.walletAddress);
  } catch (e) {
    errors.push(`bad wallet address: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (owner) {
    for (const m of opts.markets) {
      try {
        const view = await opts.adapter.fetchMarketView(m.marketPda);
        const yesBal = await opts.adapter.tokenBalance(view.yesMint, owner);
        const noBal = await opts.adapter.tokenBalance(view.noMint, owner);
        positions.push({
          marketPda: m.marketPda,
          question: m.question,
          coinId: m.coinId,
          yesBalance: yesBal,
          noBalance: noBal,
          yesPrice: view.yesPrice,
          valueMusdc:
            view.yesPrice === null
              ? null
              : yesBal * view.yesPrice + noBal * (1 - view.yesPrice),
        });
      } catch (e) {
        errors.push(`${m.coinId}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }
  const positionsUnavailable =
    opts.markets.length > 0 && positions.length === 0
      ? `positions unavailable — ${errors[0] ?? "market read failed"}`
      : null;
  const positionValue =
    positions.length > 0 && positions.every((p) => p.valueMusdc !== null)
      ? positions.reduce((s, p) => s + (p.valueMusdc ?? 0), 0)
      : null;

  return {
    generatedAt: new Date().toISOString(),
    mode: opts.policy.config.mode,
    wallet: opts.adapter.walletAddress,
    killSwitchActive: opts.policy.killSwitchActive,
    caps: {
      maxPerTradeMusdc: opts.policy.config.maxPerTradeMusdc,
      maxPerDayMusdc: opts.policy.config.maxPerDayMusdc,
      minEdgePoints: opts.policy.config.minEdgePoints,
    },
    spentTodayMusdc: opts.policy.spentTodayMusdc(),
    spentTotalMusdc: spentTotal,
    claimedTotalMusdc: claimedTotal,
    positions,
    positionsUnavailable,
    positionValueMusdc: positionValue,
    pnlMusdc:
      positionValue === null && claimedTotal === 0
        ? null
        : (positionValue ?? 0) + claimedTotal - spentTotal,
    decisions: decisions.slice(-100).reverse(),
    edgeSeries: decisions.slice(-300).map((d) => ({
      at: d.at,
      coinId: d.coinId,
      fairProb: d.fairProb,
      marketPrice: d.marketPrice,
      edgePoints: d.edgePoints,
    })),
    queue: queue.slice(-50).reverse(),
  };
}

export function writeDashboardData(data: DashboardData, outFile: string): void {
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(data, null, 2));
}

function loadEnvFile(): void {
  // Same minimal loader as agent.ts (no interpolation, never prints values).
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

async function main(): Promise<void> {
  loadEnvFile();
  const policy = new Policy(policyFromEnv());
  const marketConfigFile = process.env.MARKET_CONFIG ?? "data/markets.json";
  const markets = JSON.parse(fs.readFileSync(marketConfigFile, "utf8")) as MarketConfig[];
  const filtered =
    policy.config.allowlist.length > 0
      ? markets.filter((m) => policy.config.allowlist.includes(m.marketPda))
      : markets;
  const walletPath = process.env.AGENT_WALLET_PATH;
  const adapter = walletPath
    ? new PmAmmAdapter(PmAmmAdapter.keypairFromFile(walletPath))
    : new PmAmmAdapter(Keypair.generate(), process.env.RPC_URL, true);
  const data = await buildDashboardData({
    adapter,
    markets: filtered,
    policy,
    logFile: process.env.DECISION_LOG ?? "data/decisions.jsonl",
  });
  const outFile = process.env.DASHBOARD_JSON ?? "dashboard/decisions.json";
  writeDashboardData(data, outFile);
  console.log(
    `[dashboard] wrote ${outFile}: ${data.decisions.length} decisions, ` +
      `${data.positions.length} positions, queue ${data.queue.length}` +
      (data.positionsUnavailable ? ` — ${data.positionsUnavailable}` : ""),
  );
}

// Run when invoked directly: `node dist/dashboard-data.js`
const isMain =
  process.argv[1]?.endsWith("/dashboard-data.js") ||
  process.argv[1]?.endsWith("/dashboard-data.ts");
if (isMain) {
  main().catch((e) => {
    console.error("[dashboard] fatal:", e instanceof Error ? e.message : String(e));
    process.exit(1);
  });
}
