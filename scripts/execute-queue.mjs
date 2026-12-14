// Execute approved trades from data/approval-queue.json on Solana devnet.
//
// The approve-mode agent only QUEUES trades; this script is the consumer
// that turns an approved queue entry into a real swap. It verifies each
// entry first (kill switch off, market live + unresolved, wallet funded),
// sends the buy via PmAmmAdapter (same buy() the auto-mode loop uses),
// records spend in the ledger, appends an "execute" decision line with the
// tx signature, and removes executed entries from the queue. Entries that
// fail stay queued and are reported, never silently dropped.
//
// Usage:
//   AGENT_WALLET_PATH=<agent-wallet-keypair.json> \
//     node scripts/execute-queue.mjs
// Devnet only. No mainnet anywhere in this repo.

import fs from "node:fs";
import { PublicKey } from "@solana/web3.js";
import { PmAmmAdapter, USDC_MINT } from "../dist/pmamm.js";
import { recordSpend } from "../dist/policy.js";

const ROOT = new URL("..", import.meta.url).pathname;
const QUEUE_FILE = `${ROOT}data/approval-queue.json`;
const LOG_FILE = `${ROOT}data/decisions.jsonl`;
const LEDGER_FILE = `${ROOT}data/spend-ledger.json`;

function coinIdFromQuestion(q) {
  if (/SOL/i.test(q)) return "solana";
  if (/BTC/i.test(q)) return "bitcoin";
  if (/ETH/i.test(q)) return "ethereum";
  return "unknown";
}

function strikeFromQuestion(q) {
  const m = q.match(/\$([\d,]+)/);
  return m ? Number(m[1].replace(/,/g, "")) : 0;
}

const walletPath = process.env.AGENT_WALLET_PATH;
if (!walletPath) {
  console.error("[execute-queue] AGENT_WALLET_PATH is required");
  process.exit(1);
}
if (fs.existsSync(`${ROOT}KILL`)) {
  console.error("[execute-queue] kill switch active — refusing to execute");
  process.exit(1);
}

let queue;
try {
  queue = JSON.parse(fs.readFileSync(QUEUE_FILE, "utf8"));
} catch {
  console.log("[execute-queue] queue file missing/unreadable — nothing to execute");
  process.exit(0);
}
if (!Array.isArray(queue) || queue.length === 0) {
  console.log("[execute-queue] queue empty — nothing to execute");
  process.exit(0);
}

const adapter = new PmAmmAdapter(PmAmmAdapter.keypairFromFile(walletPath));
const owner = new PublicKey(adapter.walletAddress);
console.log(`[execute-queue] wallet ${adapter.walletAddress} (devnet only)`);
const solBal = (await adapter.connection.getBalance(owner)) / 1e9;
const usdcBal = await adapter.tokenBalance(USDC_MINT.toBase58(), owner);
console.log(`[execute-queue] balances: SOL ${solBal}, mUSDC ${usdcBal}`);
console.log(`[execute-queue] ${queue.length} queued trade(s) to execute`);

const remaining = [];
let executed = 0;
for (const entry of queue) {
  const label = `${entry.marketQuestion} ${entry.side} ${entry.amountMusdc} mUSDC`;
  try {
    const view = await adapter.fetchMarketView(entry.marketPda);
    if (view.resolved) {
      console.log(`[execute-queue] SKIP ${label}: market already resolved`);
      remaining.push(entry);
      continue;
    }
    if (view.secondsLeft <= 0) {
      console.log(`[execute-queue] SKIP ${label}: market expired`);
      remaining.push(entry);
      continue;
    }
    const bal = await adapter.tokenBalance(USDC_MINT.toBase58(), owner);
    if (bal < entry.amountMusdc) {
      console.log(`[execute-queue] SKIP ${label}: insufficient mUSDC (${bal} < ${entry.amountMusdc})`);
      remaining.push(entry);
      continue;
    }
    const sig = await adapter.buy(entry.marketPda, entry.side, entry.amountMusdc);
    console.log(`[execute-queue] EXECUTED ${label} -> ${sig}`);
    recordSpend(LEDGER_FILE, entry.amountMusdc);
    const spot = entry.evidence?.coingeckoSpot?.usd ?? 0;
    const decision = {
      at: new Date().toISOString(),
      marketPda: entry.marketPda,
      question: entry.marketQuestion,
      coinId: coinIdFromQuestion(entry.marketQuestion),
      spot,
      strike: strikeFromQuestion(entry.marketQuestion),
      sigma30d: entry.evidence?.coingeckoVol?.sigma30d ?? 0,
      secondsToExpiry: view.secondsLeft,
      fairProb: entry.fairProb,
      marketPrice: entry.marketPrice,
      edgePoints: entry.edgePoints,
      side: entry.side,
      amountMusdc: entry.amountMusdc,
      action: "execute",
      reason: "approved by user, executed from queue",
      txSignature: sig,
      coingecko: [
        { endpoint: "/simple/price", fetchedAt: entry.at },
        { endpoint: "/coins/{id}/market_chart?days=30", fetchedAt: entry.at },
      ],
    };
    fs.appendFileSync(LOG_FILE, JSON.stringify(decision) + "\n");
    executed++;
  } catch (e) {
    console.log(`[execute-queue] FAILED ${label}: ${e instanceof Error ? e.message : String(e)}`);
    remaining.push(entry);
  }
}

fs.writeFileSync(QUEUE_FILE, JSON.stringify(remaining, null, 2));
console.log(`[execute-queue] done: executed ${executed}/${queue.length}, ${remaining.length} left in queue`);
process.exit(executed === queue.length ? 0 : 2);
