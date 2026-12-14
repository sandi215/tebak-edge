# Verification — Tebak Edge (Long Tail, AI Agents track)

## GO + wallet (2 Des 2026 22:36 WIB)

- **GO Aa 2 Des 22:36 WIB:** pakai wallet agen di Solana devnet + dana test + reseed market 7–8 Des.
- **Wallet agen Solana devnet:** `5iCsrZym65qQnEvqsZDVJ6pHpSfaKSdvJ8HTaBPY6kQ6`
  (keypair di `<agent-wallet-keypair.json>`, mode 600 — JANGAN PERNAH
  mencetak / me-log private key. Catatan: `~/workspace/testnet/agent-wallet.json`
  hanya berisi wallet EVM; alamat Solana agen TIDAK bisa diturunkan dari key EVM
  itu — derivasi ed25519 dari key EVM menghasilkan alamat lain
  `2FtfGKZxvknYAymvCitH9fVJrdAWPejvuLutcfgWtx4b`, BUKAN wallet agen.)
- **Saldo devnet per 2 Des 22:40 WIB (terverifikasi on-chain):**
  - SOL: **0,5** — didapat via transfer 0,5 SOL dari wallet builder Tebak
    `3BsqqZqbaQ4PnHeDDgZtmte6vvYp6a7hFiGYepT587jB` (saldo builder sesudahnya
    4,216466855), tx
    `21Bi34urJuW3Uc8tnKH5VZySFihqrcnpAVP6DPeuy466yxmbWfW3oV8hcf7YrA8jZ1fkYX25xY6ugwcQnB3wd14S`.
    RPC airdrop GAGAL (410 Gone — "The RPC faucet is closed on this cluster.
    Request test SOL at https://faucet.solana.com"); faucet pm-AMM juga
    memberi sol 0 (`solSkipped: "reserve"`). Jadi pasokan SOL devnet agen
    bergantung pada transfer dari builder wallet / faucet web.
  - mUSDC (test USDC, mint `3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ`):
    **1000** — dari faucet pm-AMM `https://pm-amm-devnet.vercel.app/api/faucet`,
    tx
    `5Emq735AWCHQo9d6u61wDByrCWcXVmXasJmuw1oeqHkf4vsQmXDxqYGPtgGAeEYhbwMr6QVDkFyukpkzSubz8TzC`.
- **Pembacaan market pm-AMM terverifikasi 2 Des 22:40 WIB** (program
  `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`): 3 market seed lama terbaca
  (`resolved=false`): SOL $200 `37qvZfFW3N9gzs8da7LwLWNJ4b1gihXZZuMu1cdwB5z5`,
  BTC $90.000 `tZRfkBKAKb42nFCsaBgnA5JXyHq1LT59VWquSrJ8U9h`,
  ETH $3.000 `CNXgcxqQqNhnrfUAiDfxZm1G6qMLXsYJBcSTowUB6Jy4`
  (semua endTs 5 Des 2026 12:00 UTC).

## Reseed market baru (dijadwalkan 7 Des 2026 09:00 WIB)

- Script: `scripts/seed-markets.cjs` (adaptasi dari Tebak) — **dry-run OK 2 Des
  22:41 WIB, tanpa transaksi.** Parameter terverifikasi:
  - `END_TS = 1797076800` (12 Des 2026 12:00 UTC)
  - "Will SOL close above $100 on 12 Dec 2026?" — 5000 bps, deposit 20 mUSDC
  - "Will BTC close above $65,000 on 12 Dec 2026?" — 5000 bps, deposit 20 mUSDC
  - "Will ETH close above $2,000 on 12 Dec 2026?" — 5000 bps, deposit 10 mUSDC
  - Total deposit 50 mUSDC (saldo 1000 — cukup). Durasi saat dry-run: 850.768 dtk
    (~9,85 hari); saat eksekusi 7 Des ≈ 5,5 hari.
- Cron: `long-tail-reseed-7dec` — runonce **Senin 7 Des 2026 09:00 WIB**
  (owner goal:dapat-duit-sebelum-tahun-baru). Menjalankan seed + verifikasi
  market live + update `data/markets.json` + 1 dry-run tick agen. Kalau gagal:
  LAPOR, jangan silent retry transaksi. Idempotensi: cek
  `scripts/seed-markets-result.json` dulu — kalau 3 market 12 Des sudah ada,
  lewati pembuatan.
- Perintah reseed (cron): `cd ~/workspace/hackathons/long-tail/tebak-edge &&
  AGENT_WALLET_PATH=<agent-wallet-keypair.json> node
  scripts/seed-markets.cjs` (menulis `scripts/seed-markets-result.json`).

## Status build (2 Des 2026)

- Core agen: 6 modul (`coingecko.ts`, `fairprice.ts`, `policy.ts`, `pmamm.ts`,
  `agent.ts`, `backtest.ts`), `tsc` bersih. Endpoint Coingecko 11/11
  terverifikasi live (`docs/endpoint-verification.md`).
- Backtest 30 hari (456 kasus): Brier 0,1152 vs naive 0,25 — kalibrasi bagus,
  TAPI P&L simulasi BUKAN profit (lihat `docs/backtest-result.json`).
- Dry-run loop live 2 Des 01:05 WIB lawan 3 market seed lama (fair 0,1% vs
  market 50,0% — sinyal nyata; strike seed lama jauh out-of-the-money setelah
  SOL turun).
- ETHGlobal DI-SKIP Aa 2 Des 16:07 WIB → slot build 4–6 Des bebas buat Long Tail.
- Sisa sebelum submit (deadline 16 Des 06:59 WIB): dashboard + decision feed,
  klaim otomatis pasca-resolve, mode dry-run buat juri, video ≤3 mnt (12 Des),
  repo publik `sandi215/tebak-edge`, submit via Superteam Earn (track AI Agents).

## Reseed — hasil (cron 7 Des 2026 09:00 WIB, SELESAI ✅)

- **Seed OK 7 Des 09:00 WIB** (script `scripts/seed-markets.cjs`, hasil di
  `scripts/seed-markets-result.json`). Saldo sebelum: SOL 0,49998, mUSDC 1000,93.
  Saldo sesudah: **SOL 0,41658, mUSDC 950,93** (biaya ~0,0834 SOL + deposit 50 mUSDC).
- 3 market baru, terverifikasi on-chain via fetchMarket (`resolved=false`):
  - SOL "Will SOL close above $100 on 12 Dec 2026?" — PDA
    `CWVbk4JKFFG9y5QXeevomLZd3pL9xKMwJcAUPLnc7rbj`, endTs 1797076800,
    tx `2UB5DmEwBUDw3DTSXumwZ7vkYVMB2KHbwLTzLAZYzZxhTD7KAQCK4etizaH9zYBXWWvVtTT33BahX2sHB3SgEn61`
  - BTC "Will BTC close above $65,000 on 12 Dec 2026?" — PDA
    `4jVRj9Q93WKLPzu9cPMGzB5PrQzWhDgHawYQhRYwwWBt`, endTs 1797076805 (+5 dtk),
    tx `2r2cnkvNamKt7A7FFX6dq6P1Q7Sjrqke9UR5sx6Zh2rEjKNYJk22a1VUwsfF5mRRPpwRgaTdhLi8b2Q8NK3HfSZT`
  - ETH "Will ETH close above $2,000 on 12 Dec 2026?" — PDA
    `2um1W3Zz3Bnpae4jBp9VdNrm2t5pdhH3ALo2PP1E5EGB`, endTs 1797076808 (+8 dtk),
    tx `5XAc5shqKsB2CKCvL46ty8SHkm9CNLW5woBvab3tyhkdDdwU14HE9fnSq9fCYAWMLVgQPZEMw71KvTNDz1XDxnK7`
  - Catatan: endTs BTC/ETH meleset +5/+8 dtk dari target 1797076800 karena
    script menghitung `durationSecs` dari jam dinding tiap pemanggilan
    createMarket — tetap 12 Des 2026 ~12:00 UTC, bukan duplikat, tidak di-retry.
- `data/markets.json` sudah diganti ke 3 PDA baru (coinId/strike cocok pertanyaan).
- **Dry-run tick 7 Des 09:01–09:03 WIB** (`AGENT_MODE=dry-run`, 3 tick, 9 keputusan
  baru di `data/decisions.jsonl`): SEMUA "skip — not in allowlist" karena
  `MARKET_ALLOWLIST` kosong secara default. **Tindak lanjut dalam run yang sama:**
  tick ulang 1 tick dengan `MARKET_ALLOWLIST=<3 PDA baru>` → 3 keputusan
  "log-only" tercatat 09:04 WIB (SOL $61,47 / BTC $46.931 / ETH $1.452,28;
  fair 0,1% vs mkt 50,0%, edge 49,9pp, sisi NO, tanpa transaksi).
  **Pelajaran buat run berikutnya: jalankan agen dengan MARKET_ALLOWLIST berisi
  PDA market aktif, kalau tidak semua keputusan jadi skip.**
- Wallet masih terdanai pasca-reseed: SOL 0,41658 (≥0,1 ✓), mUSDC 950,93 (≥50 ✓).

## Final packaging — 13 Des 2026

- Claim amounts verified on-chain 13 Des via devnet RPC `getTransaction`:
  claim tx `62AaeaZRp2gzKUybcjtVQm9Fh7xoFCzYriU8ywct6y9uh2pKHQKXubU67JofAmcMws9uapC8ccNxFQbXfnmPCjKo`
  mUSDC 999.002 -> 999.964735 (+0.962735); claim tx
  `2WCvr3cgrrmNti7Kq9KC5R4hRr1eBwRHq31WHz7j9evSKjNsWEXhPZAJ6XbcLboFptq8yp2AGAUCiGUSE3jRQu78`
  999.964735 -> 1000.92747 (+0.962735). Total claimed 1.92547 mUSDC,
  spent 0.998 mUSDC, net +0.92747 mUSDC (test funds, devnet).
- Dashboard P&L fixed to include claims (`claimedTotalMusdc`); claim script
  now records the actual mUSDC balance delta per claim. Dashboard regenerated
  13 Des with the real agent wallet `5iCsrZym65qQnEvqsZDVJ6pHpSfaKSdvJ8HTaBPY6kQ6`
  (27 decisions, P&L +0.93 mUSDC); screenshot `docs/dashboard-2026-12-13.png`.
- 3 market reseed 7 Des berakhir 12 Des 2026 — posisi agen di market itu 0
  (dry-run saja, tanpa trade baru). Tidak ada trade/deposit baru 13 Des.
- `npm run build` (tsc) bersih 13 Des. Secret scan: tidak ada API key di repo.
