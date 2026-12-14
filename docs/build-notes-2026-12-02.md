# Build notes — 2 Dec 2026 (Tebak Edge, Long Tail AI Agents track)

## Done today
- **Endpoint verification (live, Analyst key): 11/11.** See `docs/endpoint-verification.md`.
  Prices at verification: SOL $72.45, BTC $59,712, ETH $1,661.22.
  Corrections found: `top_gainers_losers` REQUIRES `?vs_currency=usd` (else 400);
  `top_holders` live at `data.attributes.holders[]`; GT score at
  `data.attributes.gt_score` (WSOL: 89.61); megafilter works with
  `networks=solana&reserve_in_usd_min=10000` (20 pools).
- **Code written + typechecked clean (`tsc` exit 0), built (`dist/`):**
  `src/coingecko.ts` (cache 30s, retry/backoff, 500ms min interval ≈ 120/min,
  far under the 500 RPM Analyst limit), `src/fairprice.ts` (lognormal,
  zero-drift), `src/policy.ts` (dry-run/approve/auto, caps 2/10 mUSDC,
  allowlist, kill-switch file, spend ledger), `src/pmamm.ts` (quote math
  ported from Tebak `quotes.ts`, HTTP-poll confirm workaround, read-only
  adapter refuses signing), `src/agent.ts` (60s loop), `src/backtest.ts`.
- **Backtest run on real 30-day CoinGecko history — verdict MIXED (honest):**
  456 cases, Brier model 0.1152 vs naive 0.50 baseline 0.2500 (−53.9%),
  but the sample is a steep downtrend (SOL ~$150s → $72), NO bets win 99.1%,
  model miscalibrated on up-strikes (fair 24.6% vs realised 1.8% for +5%).
  Simulated P&L +636.40 mUSDC is NOT achievable profit — it assumes the
  market sits frozen at the 0.50 seed price for far-OTM strikes. Full numbers
  + calibration table in `docs/backtest-result.json`.
- **Dry-run loop verified live (2 Dec 01:05 WIB)** against the 3 devnet seed
  markets: live market prices read on-chain (all still 50.0%, untouched),
  fair probs 0.1% (SOL $72.5 vs $200 strike, BTC $59,749 vs $90k, ETH $1,663
  vs $3k; ~3 days to expiry), edge 49.9pp → side NO, action log-only.
  Zero transactions sent. Decisions in `data/decisions.jsonl` (gitignored).
- **Kill switch verified:** with `KILL` present the loop stops immediately.
- **No key leak:** scanned all repo files for the key value — clean. No `.env`
  inside the repo; `.env.example` has an empty key field; `.gitignore` covers
  `.env`, `dist/`, decision/spend/queue logs. Nothing pushed (local only).

## Open / next (4–6 Dec build)
1. Live trading in approve/auto mode: adapter + queue code already written;
   needs a funded devnet agent wallet + explicit go (NOT done today).
2. Dashboard (decision feed, positions, P&L) — not started.
3. Reseed markets 7–8 Dec: current seed expires 5 Dec 12:00 UTC and its
   strikes are now far out-of-the-money (SOL $72 vs $200). Script ready:
   `scripts/seed-markets.cjs` (new end 12 Dec 12:00 UTC, strikes SOL $100 /
   BTC $65k / ETH $2k) — needs wallet + go, NOT run today.
4. Backtest caveat to carry into the README/video: never quote +636 mUSDC as
   expected profit; the real edge is only the live pm-AMM-vs-fair deviation,
   measurable once the agent trades live.
5. Repo `sandi215/tebak-edge` not created/pushed yet — local only, per task
   (push is a separate step via browser).
