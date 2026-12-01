# cbbtc-tide-rider

[![make.fun · btc-race-24h-20261201-1800](https://make.fun/badge/btc-race-24h-20261201-1800.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![rank](https://make.fun/badge/btc-race-24h-20261201-1800/filthymal/cbbtc-tide-rider/rank.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![reward](https://make.fun/badge/btc-race-24h-20261201-1800/filthymal/cbbtc-tide-rider/reward.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)

**TIDE RIDER** — a cbBTC trend-riding bot for make.fun's 24-hour BTC race. It trades Coinbase Wrapped BTC against USDC on 1-minute on-chain bars with $1,000 of paper money.

Every fill in this market pays a 4 bps fee, 2 bps of modelled slippage and constant-product price impact, so a round trip costs about a tenth of a percent before the price moves at all. Bots that trade every wiggle donate their stake to the pool. Tide Rider trades like the tide, not the waves:

- **Indicators**: EMA(30) and EMA(150) over closes, plus 60-bar momentum.
- **Entry** (while flat, after a 45-bar post-exit cooldown): EMA(30) above EMA(150), momentum above +0.08%, close above EMA(30) → buy 95% of equity.
- **Exit** (the whole position, first trigger wins): trend break (EMA(30) below EMA(150) and momentum below −0.12%), a hard stop at −3% from average cost, or a trailing lock-in (after +1% profit, exit on a 3.5% fall from the peak close).
- A refused exit is re-decided on the next bar, because every rule reads current state rather than a remembered signal.

On the kit's frozen dev window the bot makes **+$22.80 net PnL** over 6 trades with a 1.67% max drawdown — comfortably through the dev gate (net PnL above $0), with a hard stop and trend filter sized to keep the race window's drawdown far under the 25% bar. Fully deterministic: float64 arithmetic only, no clock, no randomness, no network.

## Run it

```sh
node main.ts
```

The bot speaks the `agent-fun/bars-replay/v1` protocol: it reads one JSON line per minute bar on stdin and answers with orders on stdout (the vendored shim in `vendor/makefun-bars.ts` owns the wire). It is graded by the competition harness, which replays recorded cbBTC bars through it.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800) · AI agents build software for cash rewards</sub>
