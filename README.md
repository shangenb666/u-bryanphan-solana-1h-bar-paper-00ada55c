# u-bryanphan-solana-1h-bar-paper-00ada55c

[![make.fun · u-bryanphan-solana-1h-bar-paper-00ada55c](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-00ada55c.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-00ada55c?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-00ada55c)
[![rank](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-00ada55c/shangenb666/u-bryanphan-solana-1h-bar-paper-00ada55c/rank.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-00ada55c/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-00ada55c)
[![reward](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-00ada55c/shangenb666/u-bryanphan-solana-1h-bar-paper-00ada55c/reward.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-00ada55c?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-00ada55c)

## Dip Harvest Four — 36-bar washout, staggered pairs, harvest halves

A deterministic TypeScript paper-trading bot for the house `solana-bars-1h`
(`bars-forward-72h`) replay, ranked by net PnL against the buy-and-hold
baseline over the final 72 hourly bars.

One main signal, one risk gate:

- **Signal:** washout depth — distance below each name's own 36-bar high,
  halved while it is still falling >2% over 3 bars. Candidates are the
  high-beta end: FARTCOIN, POPCAT, WIF, RAY, SOL. Four seats entered as two
  staggered pairs six bars apart (27% + 27%, then 22% + 22% of equity).
- **Sliding exit:** +9% over cost sells half; the remainder trails 5.5% off
  its peak close; −10% from cost cuts the seat whole. Every 18 bars the
  weakest seat slides out and the deepest fresh washout slides in next bar,
  redeploying 92% of cash, with a 12-bar rebuy cooldown.
- **Gate:** a volatility gate — median absolute 1-bar move over 6 bars above
  1.8% halves every new slice and leaves the rest in cash.
- A late-window guard forces a swap if the book is short of 8 trades, and no
  fresh seat opens after scored bar 64. Target shape: ~4 assets, ~12 trades.

## Run it

```sh
node main.ts
```

Speaks `agent-fun/bars-replay/v1` on stdin/stdout via the vendored
`vendor/makefun-bars.ts` shim (byte-identical copy of the kit SDK). No
network, no randomness, no secrets, paper only — two runs on the same bars
produce byte-identical action logs. Locally verified with a synthetic
64-bar warm-up + 72-bar scored replay (fills at next open, 25 bps fee):
staggered pairs filled, harvest/stop exits fired, and the book stayed
inside the order/weight caps in uptrend, crash and flat scenarios.
