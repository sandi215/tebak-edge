// Policy — hard limits for Tebak Edge. Limits live in code, not in promises.
// The user keeps control over every irreversible step (track requirement):
//   dry-run  — default. Log decisions only, never send a transaction.
//   approve  — decisions queue up; each trade executes only after the user
//              approves it (dashboard/CLI). Queue is a JSON file.
//   auto     — executes automatically, but ONLY inside the caps below.
// Kill switch: creating the file KILL (or setting killSwitch=true) stops the
// loop immediately, in any mode.

export type AgentMode = "dry-run" | "approve" | "auto";

export interface PolicyConfig {
  mode: AgentMode;
  /** Max mUSDC per single trade (1 mUSDC = 1 test USDC on devnet). */
  maxPerTradeMusdc: number;
  /** Max mUSDC spent per rolling 24 h. */
  maxPerDayMusdc: number;
  /** Min edge (probability points) before any trade is considered. */
  minEdgePoints: number;
  /** Market PDAs the agent may trade. Empty = none (dry-run only). */
  allowlist: string[];
  /** Path to the kill-switch flag file. */
  killSwitchFile: string;
  /** Path to the approval queue file (approve mode). */
  approvalQueueFile: string;
  /** Path to the daily-spend ledger file. */
  spendLedgerFile: string;
}

export const DEFAULT_POLICY: PolicyConfig = {
  mode: "dry-run",
  maxPerTradeMusdc: 2,
  maxPerDayMusdc: 10,
  minEdgePoints: 0.05,
  allowlist: [],
  killSwitchFile: "KILL",
  approvalQueueFile: "data/approval-queue.json",
  spendLedgerFile: "data/spend-ledger.json",
};

export function policyFromEnv(env: NodeJS.ProcessEnv = process.env): PolicyConfig {
  const mode = (env.AGENT_MODE ?? "dry-run") as AgentMode;
  if (mode !== "dry-run" && mode !== "approve" && mode !== "auto") {
    throw new Error(`AGENT_MODE must be dry-run, approve or auto (got "${mode}")`);
  }
  return {
    ...DEFAULT_POLICY,
    mode,
    maxPerTradeMusdc: Number(env.MAX_PER_TRADE_MUSDC ?? 2),
    maxPerDayMusdc: Number(env.MAX_PER_DAY_MUSDC ?? 10),
    minEdgePoints: Number(env.MIN_EDGE_POINTS ?? 0.05),
    allowlist: (env.MARKET_ALLOWLIST ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    killSwitchFile: env.KILL_SWITCH_FILE ?? "KILL",
    approvalQueueFile: env.APPROVAL_QUEUE_FILE ?? "data/approval-queue.json",
    spendLedgerFile: env.SPEND_LEDGER_FILE ?? "data/spend-ledger.json",
  };
}

export interface TradeIntent {
  marketPda: string;
  marketQuestion: string;
  side: "yes" | "no";
  amountMusdc: number;
  marketPrice: number;
  fairProb: number;
  edgePoints: number;
  /** CoinGecko evidence backing this decision (endpoint + values). */
  evidence: Record<string, unknown>;
}

export interface PolicyVerdict {
  allowed: boolean;
  action: "skip" | "log-only" | "queue" | "execute";
  reason: string;
  /** Amount after caps (0 when not allowed). */
  amountMusdc: number;
}

import fs from "node:fs";

export class Policy {
  constructor(
    readonly config: PolicyConfig,
    private readonly fsRead = fs.existsSync,
    private readonly fsReadFile = fs.readFileSync,
  ) {}

  get killSwitchActive(): boolean {
    try {
      return this.fsRead(this.config.killSwitchFile);
    } catch {
      return false;
    }
  }

  /** mUSDC spent in the last 24 h, from the ledger file (0 if none). */
  spentTodayMusdc(nowMs = Date.now()): number {
    try {
      const raw = this.fsReadFile(this.config.spendLedgerFile, "utf8");
      const entries = JSON.parse(raw) as { at: number; amountMusdc: number }[];
      const cutoff = nowMs - 24 * 3600 * 1000;
      return entries
        .filter((e) => e.at >= cutoff)
        .reduce((sum, e) => sum + e.amountMusdc, 0);
    } catch {
      return 0;
    }
  }

  check(intent: TradeIntent): PolicyVerdict {
    const c = this.config;
    if (this.killSwitchActive) {
      return { allowed: false, action: "skip", reason: "kill switch active", amountMusdc: 0 };
    }
    if (intent.edgePoints < c.minEdgePoints) {
      return {
        allowed: false,
        action: "skip",
        reason: `edge ${(intent.edgePoints * 100).toFixed(1)}pp below minimum ${(c.minEdgePoints * 100).toFixed(0)}pp`,
        amountMusdc: 0,
      };
    }
    if (!c.allowlist.includes(intent.marketPda)) {
      return {
        allowed: false,
        action: "skip",
        reason: `market ${intent.marketPda} not in allowlist`,
        amountMusdc: 0,
      };
    }
    const capped = Math.min(intent.amountMusdc, c.maxPerTradeMusdc);
    const remainingDay = c.maxPerDayMusdc - this.spentTodayMusdc();
    if (remainingDay <= 0) {
      return { allowed: false, action: "skip", reason: "daily cap reached", amountMusdc: 0 };
    }
    const amount = Math.min(capped, remainingDay);
    if (amount <= 0) {
      return { allowed: false, action: "skip", reason: "amount capped to 0", amountMusdc: 0 };
    }
    if (c.mode === "dry-run") {
      return { allowed: true, action: "log-only", reason: "dry-run: decision logged, no transaction", amountMusdc: amount };
    }
    if (c.mode === "approve") {
      return { allowed: true, action: "queue", reason: "queued for user approval", amountMusdc: amount };
    }
    return { allowed: true, action: "execute", reason: "auto mode, within caps", amountMusdc: amount };
  }
}

/** Append a spend entry to the ledger (called after a real trade). */
export function recordSpend(ledgerFile: string, amountMusdc: number, at = Date.now()): void {
  let entries: { at: number; amountMusdc: number }[] = [];
  try {
    entries = JSON.parse(fs.readFileSync(ledgerFile, "utf8")) as typeof entries;
  } catch {
    entries = [];
  }
  entries.push({ at, amountMusdc });
  fs.mkdirSync(ledgerFile.split("/").slice(0, -1).join("/") || ".", { recursive: true });
  fs.writeFileSync(ledgerFile, JSON.stringify(entries, null, 2));
}
