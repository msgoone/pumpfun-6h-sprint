# Pump.fun 6h Paper Sprint — Confirmed Momentum, Fast Exit

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/msgoone/pumpfun-6h-sprint/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/msgoone/pumpfun-6h-sprint/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)

A deterministic paper-trading bot for the make.fun Pump.fun 6h Paper Sprint
replay (10 SOL paper capital, 6-hour final window, ranked by net PnL among
entries that clear the guardrails: at least 20 coins round-tripped at
>= 0.01 SOL, max drawdown <= 50%, net PnL above zero after fees).

## Strategy

Never snipe a launch. A coin must prove real demand first, then the bot
takes a small liquidity-capped position and leaves quickly.

Entry evidence (strict tier; one entry per coin, ever):

- Price up at least +10% over the trailing 3 minutes, but not vertical
  (under +85%).
- Real SOL reserve between 4 and 45 SOL: liquid, not already huge.
- At least 25 trades from at least 20 distinct buyers.
- Buy/sell count flow at least 1.8x over the trailing 3 minutes, with at
  least 16 recent trades and activity in the last 90 seconds.
- Creator has not sold.

Sizing and pacing:

- Stake 0.4 SOL, always capped by the harness 1%-of-real-reserve order cap
  and by free cash; at most 4 concurrent positions (harness cap is 5).
- Pace targets ~5 entries/hour (cap 40) so the 20-coin bar is cleared inside
  6 hours. If pace falls behind, evidence thresholds and stake relax in two
  tiers; a strict qualifier is never blocked.
- Drawdown guard: stake halves at 5% drawdown, quarters at 10%, new entries
  kill-switched at 15%.

Exits (first trigger wins):

- Take-profit +25%, hard stop -10%.
- Trailing stop: armed at +25%, exits on 10% giveback from peak.
- Time stop at 40 minutes if under +10%; hard max hold 60 minutes.
- Stale exit after 6 minutes without a trade; immediate exit if the creator
  sells.

Deterministic: decisions come only from hello/batch/fills. No clock, no
environment, no randomness, no network.

## Validation (kit dev window, grade-local, process driver)

Dev window is the kit's published ~24-hour sample; the final is a fresh
6-hour window, so treat these as a sanity check, not a forecast.

- Net PnL **+0.231 SOL** (+2.31%), 90% interval -0.033 .. +0.492 SOL.
- 74 fills over **37 coins**, 37 round trips, win rate 45.9%.
- Max drawdown **1.27%**. Guardrails met (37 coins >= 0.01 SOL round trip).
- Fees 0.104 SOL curve + 0.008 SOL tx; at 2x fees net PnL is still +0.118.
- Top 3 coins made 34% of gains; without them net PnL is +0.06 SOL.
- Two executions matched byte for byte (L1 regrade reproduced).
- Kit baselines on the same dev window: equal-weight -0.019 SOL (fails the
  20-coin bar), hold-cash 0 SOL (fails the bar). This entry is positive and
  clears the bar.

Honest caveat: stress copies of the dev window (10 block surrogates) have
median -0.25 SOL, 8 of 10 lost money, and the dev score sits above 9 of 10
copies. The edge is thin and partly window-dependent; block copies also break
momentum ordering, so they are a spread indicator, not a forecast. Exit
parameters were chosen by a small sweep on the dev window (take-profit +25%
and hard stop -10% beat +40%/-14%, +20%, +30%, and +60% variants), which
carries the usual overfitting risk on one sample.

## Layout

- `main.ts` — the strategy (authored for this bounty).
- `vendor/makefun-bot.ts` — the kit SDK shim, copied verbatim per kit
  instructions.
- `package.json`, `LICENSE` (MIT).

Run: `node main.ts` (Node >= 22.18, zero dependencies).
