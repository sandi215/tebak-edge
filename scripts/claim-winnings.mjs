// Claim Tebak Edge winnings after seed markets expire.
//
// Flow per market in data/markets.json where the agent wallet holds shares:
//   1. Read the market. If it is not expired yet -> skip, check later.
//   2. If expired but unresolved -> determine the winning side from the
//      live CoinGecko spot vs strike, then resolve with the MARKET AUTHORITY
//      keypair (the seeder wallet that created these markets). If resolve
//      fails (e.g. already resolved by someone else), log it and move on.
//   3. If resolved -> claim the winnings with the AGENT wallet (the one
//      holding the shares), measure the mUSDC balance delta, log a "claim"
//      decision line with the tx signature.
//   4. Regenerate the dashboard feed afterwards (separate step:
//      npm run dashboard:data).
//
// Usage:
//   AGENT_WALLET_PATH=<agent-wallet-keypair.json> \
//   BUILDER_WALLET_PATH=<builder-wallet-keypair.json> \
//     node scripts/claim-winnings.mjs
// Devnet only. No mainnet anywhere in this repo.

import fs from "node:fs";
import { PublicKey } from "@solana/web3.js";
import { PmAmmAdapter, USDC_MINT } from "../dist/pmamm.js";
import { CoinGeckoClient } from "../dist/coingecko.js";

const ROOT = new URL("..", import.meta.url).pathname;
const MARKETS_FILE = `${ROOT}data/markets.json`;
const LOG_FILE = `${ROOT}data/decisions.jsonl`;

const agentWalletPath = process.env.AGENT_WALLET_PATH;
const builderWalletPath =
  process.env.BUILDER_WALLET_PATH ?? "";
if (!agentWalletPath) {
  console.error("[claim] AGENT_WALLET_PATH is required");
  process.exit(1);
}

// Minimal .env loader (same as agent.ts): KEY=VALUE lines, no
// interpolation, only fills vars that are not already set. Never prints values.
for (const candidate of [".env", "../.env"]) {
  try {
    const text = fs.readFileSync(`${ROOT}${candidate}`, "utf8");
    for (const line of text.split("\n")) {
      const m = line.match(/^\s*([A-Z0-9_]+)=(.*)\s*$/);
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].trim();
    }
    break;
  } catch {
    // try next candidate
  }
}

const markets = JSON.parse(fs.readFileSync(MARKETS_FILE, "utf8"));
const agent = new PmAmmAdapter(PmAmmAdapter.keypairFromFile(agentWalletPath));
const agentOwner = new PublicKey(agent.walletAddress);
console.log(`[claim] agent wallet ${agent.walletAddress} (devnet only)`);

let builder = null;
try {
  builder = new PmAmmAdapter(PmAmmAdapter.keypairFromFile(builderWalletPath));
  console.log(`[claim] authority wallet ${builder.walletAddress} (for resolve, if needed)`);
} catch (e) {
  console.log(`[claim] no authority wallet available (${e.message}) — resolve step will be skipped`);
}

const cg = null; // constructed lazily, only if a resolve needs a live spot price
const beforeUsdc = await agent.tokenBalance(USDC_MINT.toBase58(), agentOwner);
console.log(`[claim] mUSDC before: ${beforeUsdc}`);

const results = [];
for (const m of markets) {
  const label = `${m.question}`;
  try {
    const view = await agent.fetchMarketView(m.marketPda);
    const yesBal = await agent.tokenBalance(view.yesMint, agentOwner);
    const noBal = await agent.tokenBalance(view.noMint, agentOwner);
    console.log(`[claim] ${label}: YES ${yesBal}, NO ${noBal}, resolved=${view.resolved}, secondsLeft=${view.secondsLeft}`);
    if (yesBal === 0 && noBal === 0) {
      results.push({ market: m.question, status: "no-position" });
      continue;
    }
    let v = view;
    if (!v.resolved) {
      if (v.secondsLeft > 0) {
        console.log(`[claim] SKIP ${label}: not expired yet (${v.secondsLeft}s left)`);
        results.push({ market: m.question, status: "not-expired", secondsLeft: v.secondsLeft });
        continue;
      }
      // Expired but unresolved: determine the winner from the live spot.
      const cg = new CoinGeckoClient();
      const prices = await cg.simplePrice([m.coinId]);
      const spot = prices[m.coinId]?.usd ?? 0;
      const winningSide = spot >= m.strike ? "yes" : "no";
      console.log(`[claim] ${label}: expired, spot $${spot} vs strike $${m.strike} -> ${winningSide.toUpperCase()} wins`);
      if (!builder) {
        console.log(`[claim] SKIP ${label}: no authority wallet to resolve`);
        results.push({ market: m.question, status: "unresolved-no-authority" });
        continue;
      }
      try {
        const resolveSig = await builder.resolve(m.marketPda, winningSide);
        console.log(`[claim] RESOLVED ${label} (${winningSide}) -> ${resolveSig}`);
        fs.appendFileSync(
          LOG_FILE,
          JSON.stringify({
            at: new Date().toISOString(),
            marketPda: m.marketPda,
            question: m.question,
            coinId: m.coinId,
            spot,
            strike: m.strike,
            sigma30d: 0,
            secondsToExpiry: 0,
            fairProb: 0,
            marketPrice: null,
            edgePoints: 0,
            side: winningSide,
            amountMusdc: 0,
            action: "resolve",
            reason: `market expired, ${winningSide} wins (spot $${spot} vs strike $${m.strike})`,
            txSignature: resolveSig,
            coingecko: [{ endpoint: "/simple/price", fetchedAt: new Date().toISOString() }],
          }) + "\n",
        );
      } catch (e) {
        console.log(`[claim] RESOLVE FAILED ${label}: ${e instanceof Error ? e.message : String(e)}`);
        results.push({ market: m.question, status: "resolve-failed", error: e.message });
        continue;
      }
      v = await agent.fetchMarketView(m.marketPda);
      if (!v.resolved) {
        console.log(`[claim] SKIP ${label}: still unresolved after resolve attempt`);
        results.push({ market: m.question, status: "still-unresolved" });
        continue;
      }
    }
    // Resolved: claim whatever winning shares we hold.
    const usdcBeforeClaim = await agent.tokenBalance(USDC_MINT.toBase58(), agentOwner);
    const claimSig = await agent.claim(m.marketPda);
    const usdcAfterClaim = await agent.tokenBalance(USDC_MINT.toBase58(), agentOwner);
    const claimedMusdc = Math.max(0, usdcAfterClaim - usdcBeforeClaim);
    console.log(`[claim] CLAIMED ${label} -> ${claimSig}`);
    fs.appendFileSync(
      LOG_FILE,
      JSON.stringify({
        at: new Date().toISOString(),
        marketPda: m.marketPda,
        question: m.question,
        coinId: m.coinId,
        spot: 0,
        strike: m.strike,
        sigma30d: 0,
        secondsToExpiry: 0,
        fairProb: 0,
        marketPrice: null,
        edgePoints: 0,
        side: null,
        amountMusdc: claimedMusdc,
        action: "claim",
        reason: "claimed winnings after resolution",
        txSignature: claimSig,
        coingecko: [],
      }) + "\n",
    );
    results.push({ market: m.question, status: "claimed", tx: claimSig });
  } catch (e) {
    console.log(`[claim] FAILED ${label}: ${e instanceof Error ? e.message : String(e)}`);
    results.push({ market: m.question, status: "failed", error: e instanceof Error ? e.message : String(e) });
  }
}

const afterUsdc = await agent.tokenBalance(USDC_MINT.toBase58(), agentOwner);
console.log(`[claim] mUSDC after: ${afterUsdc} (delta +${(afterUsdc - beforeUsdc).toFixed(6)})`);
console.log(`[claim] summary: ${JSON.stringify(results)}`);
const claimed = results.filter((r) => r.status === "claimed").length;
process.exit(claimed === results.filter((r) => r.status !== "no-position").length ? 0 : 2);
