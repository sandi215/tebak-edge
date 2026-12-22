# I Built an AI Agent That Prices Prediction Markets with CoinGecko Data

For the Long Tail hackathon (CoinGecko API × Superteam, AI Agents track) I built **Tebak Edge**: an autonomous prediction-market agent on Solana devnet that is priced entirely with CoinGecko data.

- Live dashboard: https://sandi215.github.io/tebak-edge/dashboard/
- Repo: https://github.com/sandi215/tebak-edge
- Demo video: https://youtu.be/fL0F7-oqMF4

## The idea

Prediction markets are often priced by gut feeling. A market asking "will SOL be above $200?" can sit at 50% even when the spot price makes that outcome almost impossible. Tebak Edge checks that gap with real data instead of vibes.

Every 60 seconds the agent:

1. Reads live markets on Tebak, a prediction-market venue on Solana devnet (pm-AMM program).
2. Pulls live spot prices (`GET /simple/price`) and 30-day price history (`GET /coins/{id}/market_chart?days=30`) from the CoinGecko API.
3. Computes realised volatility from that history and feeds spot + volatility into a lognormal model to get a fair probability for each market.
4. Acts only when the market price is mispriced by more than 5 percentage points.

It also uses CoinGecko onchain endpoints — long-tail token prices, token info / GT score, holder concentration, new-pool discovery and the Analyst pool screener — to screen candidate token markets before trading. All 11 endpoints were verified live, and every decision log entry records the endpoint and fetch timestamp behind its numbers, so any decision can be replayed and audited.

## Safety first: the human keeps control

An agent that can sign transactions needs hard limits. Tebak Edge runs in three modes:

- **dry-run** (default): decisions are logged, zero transactions.
- **approve**: trades queue up and execute one by one only after approval.
- **auto**: executes only inside hard caps — max 2 mUSDC per trade, max 10 mUSDC per day, allowlist-only markets, and a kill switch that stops the loop immediately.

## What it proved live (devnet, test funds)

One full cycle, every step on-chain:

- CoinGecko priced SOL and BTC far below their market strikes: fair probability 0.1% vs a market price of 50.0% — a 49.9 percentage-point edge.
- In approve mode the agent queued two NO trades of 0.499 mUSDC each; nothing executed without approval.
- After approval, both trades executed and finalized on Solana devnet.
- At expiry the markets resolved from CoinGecko spot prices, and the agent claimed 1.92547 mUSDC against 0.998 mUSDC spent — net +0.92747 mUSDC in test funds.

Transaction signatures are in the repo (`docs/verification.md`) and replayable on Solana Explorer. This is devnet only with test USDC — no real money, stated plainly.

## Honest backtest

Replaying the model on real 30-day CoinGecko history (456 cases across SOL/BTC/ETH) gives a Brier score of 0.1152 vs 0.25 for a naive baseline. The verdict is mixed: the sample is a downtrend and simulated P&L assumes markets sit at 0.50, so I do not quote it as achievable profit. What it proves is that the model ranks outcomes sensibly and the plumbing — fetch, volatility, fair probability, decision — works end to end on real data.

## What I would tell the next builder

Start from the data contract: decide which endpoint feeds which number, log the endpoint and timestamp with every decision, and verify each endpoint live before building on it. Then design the safety modes before the trading logic — dry-run by default, approval for irreversible steps, hard caps, and a kill switch. The model can be simple; the audit trail is what makes an agent trustworthy.

Built with AI assistance under my direction. Data provided by CoinGecko API.
