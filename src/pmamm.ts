// pm-AMM adapter — the ONLY Solana-specific module in the core.
// The decision layer (fairprice.ts, policy.ts, agent.ts) is chain-agnostic:
// it works on MarketView + TradeIntent and never touches Solana types, so
// the same core can drive a different execution adapter (ETHGlobal framing).
//
// Pricing/quote math is ported from the Tebak app
// (solana-perps/app/src/trade/quotes.ts, verified 1 Dec 2026 against a live
// trade: decayed quote 8.6250 YES vs 8.626529 actually landed). Key facts:
//   - stored reserves date from lastAccrualTs; every swap accrues first, so
//     quotes must use time-decayed effective liquidity
//     L_eff = L0 * sqrt(remaining seconds) and accrued reserves.
//   - 2% swap fee is applied by hand (estimateSwapOutput is fee-unaware).
//   - minOutput defaults to 50% of the quoted output, one retry at 30% on
//     SlippageExceeded (6007).
// Devnet only. No mainnet anywhere in this repo.
//
// Solana devnet wss is dead on this VM (ws lib ignores the egress proxy),
// so confirmTransaction is monkey-patched to poll getSignatureStatuses
// over HTTPS — same workaround as Tebak's scripts (AGENTS.md, 29 Nov 2026).

import fs from "node:fs";
import {
  Connection,
  Keypair,
  PublicKey,
} from "@solana/web3.js";
import { getAssociatedTokenAddress, getAccount } from "@solana/spl-token";
import * as anchor from "@anchor-lang/core";
import { PmAmmClient, mapAnchorError, type MarketAccount } from "@pm-amm/sdk";
import {
  capitalPhi,
  estimateSwapOutput,
  i80f48ToNumber,
  phi,
} from "@pm-amm/sdk/math";

export const PROGRAM_ID = new PublicKey(
  "GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y",
);
export const USDC_MINT = new PublicKey(
  "3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ",
);
export const DEVNET_RPC =
  process.env.RPC_URL ?? "https://api.devnet.solana.com";

export const SWAP_FEE = 0.02;
export const DEFAULT_GUARD = 0.5;
export const RETRY_GUARD = 0.3;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** HTTP-poll confirmation (devnet wss does not work from this VM). */
export function patchConfirmTransaction(conn: Connection): void {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (Connection.prototype as any).confirmTransaction = async function (
    strategy: string | { signature: string },
  ) {
    const signature = typeof strategy === "string" ? strategy : strategy.signature;
    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline) {
      const { value } = await this.getSignatureStatuses([signature], {
        searchTransactionHistory: true,
      });
      const st = value && value[0];
      if (st) {
        if (st.err) return { context: { slot: st.slot }, value: { err: st.err } };
        if (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized") {
          return { context: { slot: st.slot }, value: { err: null } };
        }
      }
      await sleep(1000);
    }
    throw new Error(`Transaction ${signature} was not confirmed in 90 seconds (HTTP poll)`);
  };
}

export interface MarketView {
  pda: string;
  question: string;
  authority: string;
  marketId: string;
  startTs: number;
  endTs: number;
  lastAccrualTs: number;
  resolved: boolean;
  winningSide: number;
  yesMint: string;
  noMint: string;
  yesPrice: number | null;
  lEff: number;
  reserveYes: number;
  reserveNo: number;
  secondsLeft: number;
  poolValueUsdc: number | null;
}

export function accrueReserves(
  m: MarketAccount,
  nowSec: number,
): { reserveYes: number; reserveNo: number; lEff: number; price: number | null } {
  const startTs = Number(m.startTs.toString());
  const endTs = Number(m.endTs.toString());
  const lastAccrualTs = Number(m.lastAccrualTs.toString());
  const lZero = i80f48ToNumber(m.lZero.toString());
  const x = i80f48ToNumber(m.reserveYes.toString());
  const y = i80f48ToNumber(m.reserveNo.toString());
  const remOld = Math.max(0, endTs - lastAccrualTs);
  const remNew = Math.max(0, endTs - nowSec);
  const lOld = lZero * Math.sqrt(remOld);
  const lNew = lZero * Math.sqrt(remNew);
  if (lOld <= 0 || lNew <= 0 || !Number.isFinite(x) || !Number.isFinite(y)) {
    return { reserveYes: x, reserveNo: y, lEff: lNew, price: null };
  }
  const u = (y - x) / lOld;
  const p = capitalPhi(u);
  if (!Number.isFinite(p) || p <= 0 || p >= 1) {
    return { reserveYes: x, reserveNo: y, lEff: lNew, price: null };
  }
  const pu = phi(u);
  return {
    reserveYes: lNew * (u * p + pu - u),
    reserveNo: lNew * (u * p + pu),
    lEff: lNew,
    price: p,
  };
}

export function decodeMarketName(m: MarketAccount): string {
  try {
    const bytes = new Uint8Array(m.name);
    let end = bytes.length;
    while (end > 0 && bytes[end - 1] === 0) end--;
    return new TextDecoder().decode(bytes.slice(0, end)) || "(unnamed market)";
  } catch {
    return "(unnamed market)";
  }
}

export function toMarketView(
  pda: PublicKey,
  m: MarketAccount,
  nowSec: number = Math.floor(Date.now() / 1000),
): MarketView {
  const startTs = Number(m.startTs.toString());
  const endTs = Number(m.endTs.toString());
  const lastAccrualTs = Number(m.lastAccrualTs.toString());
  const { reserveYes, reserveNo, lEff, price: yesPrice } = accrueReserves(m, nowSec);
  let poolValueUsdc: number | null = null;
  if (yesPrice !== null && lEff > 0) poolValueUsdc = (lEff * 0.4) / 1e6;
  return {
    pda: pda.toBase58(),
    question: decodeMarketName(m),
    authority: m.authority.toBase58(),
    marketId: m.marketId.toString(),
    startTs,
    endTs,
    lastAccrualTs,
    resolved: m.resolved,
    winningSide: m.winningSide,
    yesMint: m.yesMint.toBase58(),
    noMint: m.noMint.toBase58(),
    yesPrice,
    lEff,
    reserveYes,
    reserveNo,
    secondsLeft: endTs - nowSec,
    poolValueUsdc,
  };
}

export interface BuyQuote {
  expectedOut: number;
  minOutMicro: number;
  priceAfter: number;
  priceImpactPct: number;
}

/** Buy YES/NO with amountUsdc mUSDC. amountIn is gross; the curve sees 98%. */
export function quoteBuy(
  view: MarketView,
  side: "yes" | "no",
  amountUsdc: number,
  guard: number = DEFAULT_GUARD,
): BuyQuote | null {
  if (!view.yesPrice || view.lEff <= 0) return null;
  const amountInMicro = Math.floor(amountUsdc * 1e6);
  if (amountInMicro <= 0) return null;
  const curveIn = Math.floor(amountInMicro * (1 - SWAP_FEE));
  const est = estimateSwapOutput(view.reserveYes, view.reserveNo, view.lEff, curveIn, side);
  if (!Number.isFinite(est.output) || est.output <= 0) return null;
  return {
    expectedOut: est.output / 1e6,
    minOutMicro: Math.max(1, Math.floor(est.output * guard)),
    priceAfter: est.priceAfter,
    priceImpactPct: est.priceImpact * 100,
  };
}

export function isSlippageError(err: unknown): boolean {
  const mapped = mapAnchorError(err);
  if (mapped && mapped.code === 6007) return true;
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes("SlippageExceeded") || msg.includes("0x1777");
}

class NodeWallet {
  constructor(private readonly payer: Keypair) {}
  get publicKey(): PublicKey {
    return this.payer.publicKey;
  }
  async signTransaction<T extends { partialSign: (s: Keypair) => void }>(tx: T): Promise<T> {
    tx.partialSign(this.payer);
    return tx;
  }
  async signAllTransactions<T extends { partialSign: (s: Keypair) => void }>(txs: T[]): Promise<T[]> {
    txs.forEach((t) => t.partialSign(this.payer));
    return txs;
  }
}

export interface SeededMarket {
  name: string;
  marketPda: string;
  initialPriceBps?: number;
  depositUsdc?: number;
}

/** Read a seed-markets result file (scripts/seed-markets-result.json format). */
export function loadSeededMarkets(file: string): SeededMarket[] {
  const raw = JSON.parse(fs.readFileSync(file, "utf8")) as SeededMarket[];
  return raw.filter((m) => m.marketPda);
}

/** Execution adapter: wraps PmAmmClient. Only constructed when a wallet is
 *  present (auto/approve modes); dry-run uses a throwaway keypair with
 *  readOnly=true, which permits market reads but refuses any signing call. */
export class PmAmmAdapter {
  readonly connection: Connection;
  private readonly client: PmAmmClient;
  readonly walletAddress: string;
  readonly readOnly: boolean;

  constructor(keypair: Keypair, rpcUrl: string = DEVNET_RPC, readOnly = false) {
    patchConfirmTransaction(new Connection(rpcUrl, "confirmed"));
    this.connection = new Connection(rpcUrl, "confirmed");
    this.readOnly = readOnly;
    const provider = new anchor.AnchorProvider(
      this.connection,
      new NodeWallet(keypair) as never,
      { commitment: "confirmed" },
    );
    this.client = PmAmmClient.fromProvider(provider, PROGRAM_ID, USDC_MINT);
    this.walletAddress = keypair.publicKey.toBase58();
  }

  static keypairFromFile(path: string): Keypair {
    const secret = Uint8Array.from(JSON.parse(fs.readFileSync(path, "utf8")) as number[]);
    return Keypair.fromSecretKey(secret);
  }

  async fetchMarketView(pda: string): Promise<MarketView> {
    const market = await this.client.fetchMarket(new PublicKey(pda));
    if (!market) throw new Error(`market not found on-chain: ${pda}`);
    return toMarketView(new PublicKey(pda), market);
  }

  async tokenBalance(mint: string, owner: PublicKey): Promise<number> {
    try {
      const ata = await getAssociatedTokenAddress(new PublicKey(mint), owner);
      return Number((await getAccount(this.connection, ata)).amount) / 1e6;
    } catch {
      return 0;
    }
  }

  /** Buy YES/NO for amountMusdc mUSDC. One retry at the looser guard on slippage. */
  async buy(pda: string, side: "yes" | "no", amountMusdc: number): Promise<string> {
    if (this.readOnly) throw new Error("refusing to sign: read-only adapter (dry-run)");
    const view = await this.fetchMarketView(pda);
    const q = quoteBuy(view, side, amountMusdc);
    if (!q) throw new Error("cannot quote buy (no price / no liquidity)");
    const direction = side === "yes" ? "usdcToYes" : "usdcToNo";
    try {
      return await this.client.send.swap(
        new PublicKey(pda),
        direction,
        Math.floor(amountMusdc * 1e6),
        q.minOutMicro,
      );
    } catch (e) {
      if (!isSlippageError(e)) throw e;
      const retryQ = quoteBuy(view, side, amountMusdc, RETRY_GUARD);
      if (!retryQ) throw e;
      return await this.client.send.swap(
        new PublicKey(pda),
        direction,
        Math.floor(amountMusdc * 1e6),
        retryQ.minOutMicro,
      );
    }
  }

  async resolve(pda: string, side: "yes" | "no"): Promise<string> {
    if (this.readOnly) throw new Error("refusing to sign: read-only adapter (dry-run)");
    return this.client.send.resolveMarket(new PublicKey(pda), side);
  }

  async claim(pda: string): Promise<string> {
    if (this.readOnly) throw new Error("refusing to sign: read-only adapter (dry-run)");
    return this.client.send.claimWinnings(new PublicKey(pda));
  }
}
