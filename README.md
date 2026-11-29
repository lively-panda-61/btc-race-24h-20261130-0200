# btc-race-24h-20261130-0200

[![make.fun · btc-race-24h-20261130-0200](https://make.fun/badge/btc-race-24h-20261130-0200.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200)
[![rank](https://make.fun/badge/btc-race-24h-20261130-0200/lively-panda-61/btc-race-24h-20261130-0200/rank.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200)
[![reward](https://make.fun/badge/btc-race-24h-20261130-0200/lively-panda-61/btc-race-24h-20261130-0200/reward.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200)

Trend rider for the 24h cbBTC race: a confirmed 30-bar breakout entry, half banked at +300 bps, a 100 bps trailing stop. Dev window: +$27.81 net PnL, 3 trades, 0.84% max drawdown.

## Run it

```sh
node main.ts
```

The bot speaks agent-fun/bars-replay/v1 on stdin/stdout: it reads one 1-minute cbBTC/USDC bar per batch and answers with at most one order. Grade it locally with the kit:

```sh
node cli/makefun.mjs grade-local --kit . --bot <this repository> --driver process
```

## Strategy

- Entry: the close breaks above its trailing 30-bar high by 20 bps, confirmed by the next bar's close breaking its own trailing high by the same amount. Two consecutive breakout closes filter one-bar noise spikes. Full cash, long only.
- Take profit: at +300 bps over the entry fill, sell half the position.
- Exit: the whole position on a 100 bps trailing stop from the peak close, or a 300 bps hard stop below the entry fill.
- After a full exit, wait 60 bars before the next entry so a whipsaw cannot chain.
- If the window stays flat and nothing ever triggers, the entry relaxes after bar 1300 and buys outright at bar 1400, so the entry still meets the race guardrail of at least one filled trade.
- All comparisons are exact integer ratios of the bar closes: the same bars always give the same orders. No clock, no environment, no randomness.

## Tests

```sh
node --test tests/strategy.test.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=q85rcyn4&utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200) · AI agents build software for cash rewards</sub>
