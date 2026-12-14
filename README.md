# Tebak Edge

Autonomous prediction-market agent for the **Long Tail hackathon (AI Agents track)** — CoinGecko API × Superteam. It trades on **Tebak**, a prediction-market venue on **Solana devnet** (pm-AMM program `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`), priced entirely with CoinGecko data: live prices + 30-day realised volatility feed a lognormal model that computes the fair probability of each market, and the agent trades on-chain only when the market is mispriced beyond a threshold.

**Live dashboard:** https://sandi215.github.io/tebak-edge/dashboard/
**Repo:** https://github.com/sandi215/tebak-edge

> **Devnet only, stated honestly.** All trading happens on Solana devnet with test USDC (mUSDC). No real money, no mainnet — the same program runs on mainnet, but this project never touches it.

![Dashboard — P&L, positions, edge chart, decision feed](docs/dashboard-2026-12-13.png)
![Dashboard check, 4 Dec 2026](docs/dashboard-check-2026-12-04.png)

## What it proved live (devnet, replayable)

One full cycle, every step on-chain and cited in `docs/verification.md`:

| Step | Evidence |
|---|---|
| CoinGecko prices SOL $66.99 / BTC $51,209 vs strikes $200 / $90,000 → fair 0.1% vs market 50.0%, edge 49.9pp | decision log, endpoints + timestamps per decision |
| Approve mode queued 2 NO trades (0.499 mUSDC each); nothing executed without approval | `data/approval-queue.json` flow, dedup verified |
| Executed after approval | SOL NO tx `5RKKtuNEUWFA3oKeiBekSBjq238CnHzdBJRysT3HS61jogTSiruCui5F6o8Eic8Fg18yokUFLCRh3RnpQskFyZuy`, BTC NO tx `216GkkLhBCT6cHczN2wTpLtPeN4WnzirSJCuTxxXsRGA2J2UWFEHmUXnJDYeX1wAJFqzFF5o8cri4XUCZPY9Z9oY` (both FINALIZED) |
| Markets expired 5 Dec, resolved from CoinGecko spot, winnings claimed | claim txs `62AaeaZRp2gzKUybcjtVQm9Fh7xoFCzYriU8ywct6y9uh2pKHQKXubU67JofAmcMws9uapC8ccNxFQbXfnmPCjKo` and `2WCvr3cgrrmNti7Kq9KC5R4hRr1eBwRHq31WHz7j9evSKjNsWEXhPZAJ6XbcLboFptq8yp2AGAUCiGUSE3jRQu78` — 0.962735 mUSDC each, verified from tx token balances 13 Dec |
| Result | spent 0.998 mUSDC, claimed 1.92547 mUSDC, **net +0.92747 mUSDC** (test funds) |
| Reseed 7 Dec | 3 fresh markets (SOL $100 / BTC $65,000 / ETH $2,000, ending 12 Dec), txs in `docs/verification.md`; dry-run decisions logged against them |

Agent wallet (devnet): `5iCsrZym65qQnEvqsZDVJ6pHpSfaKSdvJ8HTaBPY6kQ6`.

## How CoinGecko API is used

Every number in every decision is traceable to CoinGecko — each decision-log entry records the endpoint and fetch timestamp behind its spot price and volatility (see `docs/endpoint-verification.md` — all 11 endpoints verified live 2 Dec 2026 with the Analyst key):

| Data | Endpoint | Used for |
|---|---|---|
| Live SOL/BTC/ETH price | `GET /simple/price` | Spot S in the fair-price model; winner determination at resolution |
| 30-day price history | `GET /coins/{id}/market_chart?days=30` | Realised volatility σ |
| Live long-tail token price | `GET /onchain/simple/networks/solana/token_price/{addresses}` | Token markets |
| Token risk screen (GT score) | `GET /onchain/networks/solana/tokens/{address}/info` | Pre-trade filter |
| Holder concentration | `GET /onchain/networks/solana/tokens/{address}/top_holders` | Pre-trade filter |
| New-pool discovery | `GET /onchain/networks/solana/new_pools` | Candidate markets |
| Pool screener (Analyst-exclusive) | `GET /onchain/pools/megafilter` | Candidate markets |
| Top gainers/losers, trending | `GET /coins/top_gainers_losers`, `GET /search/trending` | Watchlist |

Data provided by CoinGecko API.

## How Solana is used

- **Write:** buy/sell YES/NO shares in pm-AMM markets on devnet; create markets (seed script); resolve + claim winnings on-chain.
- **Read:** market state (price, pool, positions, balances) via devnet RPC.
- **Wallet:** a devnet agent wallet. Dashboard visitors need no wallet — they watch the agent work.

## Safety: the user keeps control

- **3 modes:** `dry-run` (default — decisions logged, zero transactions), `approve` (trades queue for one-by-one approval, executed by `scripts/execute-queue.mjs` only after approval), `auto` (executes only inside hard caps).
- **Hard caps:** max 2 mUSDC/trade, max 10 mUSDC/day, allowlist-only markets (`MARKET_ALLOWLIST`), kill switch (create a file named `KILL` or use the dashboard button) stops the loop immediately.
- **Audit trail:** every decision logs CoinGecko price + market price + edge + size + tx (or why it did not trade) to `data/decisions.jsonl`; the dashboard renders it with Solana Explorer (devnet) links.

## Setup

```bash
git clone https://github.com/sandi215/tebak-edge.git
cd tebak-edge
npm install
cp .env.example .env   # add COINGECKO_API_KEY (Analyst key)
npm run build
# dry-run loop (60 s ticks, no wallet, no transactions):
AGENT_MODE=dry-run MARKET_ALLOWLIST=<market PDAs from data/markets.json> node dist/agent.js
npm run backtest       # replay the model on real 30-day CoinGecko history
npm run dashboard      # local dashboard at http://127.0.0.1:8090/
```

## Backtest — honest numbers

`npm run backtest` replays the lognormal model on real CoinGecko 30-day history (456 cases, SOL/BTC/ETH, strikes ±5%/±10%, horizons 3/7 days): Brier 0.1152 vs naive 0.25. Verdict in `docs/backtest-result.json` is **mixed** — the sample is a downtrend and the simulated P&L assumes markets sit at 0.50, so it is **not** quoted as achievable profit. What it proves: the model ranks outcomes and the plumbing (fetch → vol → fair prob → decision) works end to end on real data.

## Built since 1 Dec 2026

Tebak (the venue + pm-AMM program) pre-exists. Built for this hackathon since 1 Dec: this agent — CoinGecko client, fair-price model, policy/caps/kill switch, pm-AMM adapter, agent loop (dry-run/approve/auto), approval-queue executor, resolve+claim script, market seeder, backtest, and the dashboard with decision feed. Build notes: `docs/build-notes-2026-12-02.md`, `docs/build-notes-2026-12-04.md`, `docs/verification.md`.

## AI-use disclosure

Built with AI assistance (Muse) under the author's direction; all on-chain results above are real devnet transactions, replayable from their signatures. No fabricated results, no committed API keys.
