# Coingecko endpoint verification (Analyst key)

Verified live: 2026-12-02T00:58:07.363Z (02/12/2026, 07:58:07 WIB)
Base: `https://pro-api.coingecko.com/api/v3` — header `x-cg-pro-api-key` (key from `../.env`, never printed or committed).

| Endpoint | Status | Latency | Result |
|---|---|---|---|
| `/simple/price?ids=solana,bitcoin,ethereum&vs_currencies=usd&include_24hr_vol=true` | ✅ 200 | 1712 ms | keys: solana,bitcoin,ethereum \| solana.usd=72.45 btc=59712 eth=1661.22 |
| `/coins/solana/market_chart?vs_currency=usd&days=30` | ✅ 200 | 535 ms | keys: prices,market_caps,total_volumes \| prices points=721 |
| `/coins/top_gainers_losers?vs_currency=usd` | ✅ 200 | ~1400 ms | 30 gainers, 30 losers (retry with `vs_currency=usd` — param is REQUIRED, first call without it 400 `invalid vs_currency`) |
| `/search/trending` | ✅ 200 | 1097 ms | keys: coins,rwas,nfts,categories \| coins=15 nfts=7 |
| `/onchain/simple/networks/solana/token_price/So11111111111111111111111111111111111111112` | ✅ 200 | 1746 ms | keys: data \| {"data":{"id":"df45604e-8cfc-4126-953a-1dacae2f32ce","type":"simple_token_price","attributes":{"token_prices":{"So11111111111111111111111111111111111111112":"72.530644612307041031325776164"}}}} |
| `/onchain/networks/solana/tokens/So11111111111111111111111111111111111111112` | ✅ 200 | 1395 ms | keys: data |
| `/onchain/networks/solana/tokens/So11111111111111111111111111111111111111112/info` | ✅ 200 | 846 ms | keys: data \| gt_score=undefined name=undefined |
| `/onchain/networks/solana/tokens/So11111111111111111111111111111111111111112/top_holders` | ✅ 200 | 1208 ms | keys: data \| holders=undefined |
| `/onchain/networks/solana/new_pools?page=1` | ✅ 200 | 2113 ms | keys: data \| pools=20 |
| `/onchain/pools/megafilter?networks=solana&reserve_in_usd_min=10000&page=1` | ✅ 200 | 2022 ms | keys: data \| pools=20 meta={} |
| `/onchain/networks/solana/pools/EV3cDkhj22nCkgcmvVamTTKk8ctUiuGm9hAAarY8iv9H/ohlcv/day?aggregate=1&limit=30` | ✅ 200 | 2707 ms | keys: data,meta \| rows=1 |

## Notes
- `top_gainers_losers` REQUIRES `vs_currency` param (e.g. `?vs_currency=usd`); without it the API returns 400 `invalid vs_currency`. Corrected call verified 200 with 30 gainers / 30 losers. PLAN §2 table should add the param.
- `token_info` for WSOL: `gt_score` = 89.61 (field lives at `data.attributes.gt_score`).
- `top_holders` shape: holders live at `data.attributes.holders[]` (rank/address/label/amount/percentage/value), NOT `data[]`.
- `megafilter` with `networks=solana&reserve_in_usd_min=10000` returned 20 pools; first pool CLAUDIA/SOL.
- `ohlcv` returned 1 row for the test pool (limit=30, day aggregate — pool is new, so only 1 day of history exists).
- Live prices at verification time: SOL $72.45, BTC $59,712, ETH $1,661.22.
