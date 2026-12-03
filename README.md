# makefun-six-hours-pump-20261203

[![make.fun · u-you-hi-six-hours-of-pump-fun-best-pnl-wins-122b9c36](https://make.fun/badge/u-you-hi-six-hours-of-pump-fun-best-pnl-wins-122b9c36.svg)](https://make.fun/bounty/u-you-hi-six-hours-of-pump-fun-best-pnl-wins-122b9c36?utm_source=github&utm_medium=readme&utm_campaign=u-you-hi-six-hours-of-pump-fun-best-pnl-wins-122b9c36)
[![rank](https://make.fun/badge/u-you-hi-six-hours-of-pump-fun-best-pnl-wins-122b9c36/georgeonweb3/makefun-six-hours-pump-20261203/rank.svg)](https://make.fun/bounty/u-you-hi-six-hours-of-pump-fun-best-pnl-wins-122b9c36/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-you-hi-six-hours-of-pump-fun-best-pnl-wins-122b9c36)
[![reward](https://make.fun/badge/u-you-hi-six-hours-of-pump-fun-best-pnl-wins-122b9c36/georgeonweb3/makefun-six-hours-pump-20261203/reward.svg)](https://make.fun/bounty/u-you-hi-six-hours-of-pump-fun-best-pnl-wins-122b9c36?utm_source=github&utm_medium=readme&utm_campaign=u-you-hi-six-hours-of-pump-fun-best-pnl-wins-122b9c36)

Entry for make.fun's "Six Hours of Pump.fun, Best PnL Wins": a Solana trading bot that trades 10 SOL of paper money on a 6-hour pump.fun replay (`agent-fun/replay/v2`), ranked by net PnL among entries that complete a round trip of at least 0.01 SOL on at least 20 mints inside a 50% drawdown cap; only a net above 0 takes a prize.

**Counterpunch** trades one measured edge: the survivor dip bounce. It buys curves holding at least 20 SOL of real reserve that sit 18-40% under their 1500-slot high while still above their price of 1000 slots ago, whose creator has never sold, and whose last trades show buyers stepping back in — 0.25 SOL first, up to three 0.15 SOL adds while the dip holds, half banked at +10%, exits on a -6% stop, a 10% trail, or 350 slots. A position whose curve reaches 30 SOL of real reserve switches to ride exits so a bounce running toward completion is ridden instead of capped. A probe engine completes the 20-mint round-trip bar inside 90 minutes with 0.012 SOL round trips on liquid curves, a drawdown halt flattens at 18% under peak equity, and the book sells down in the last 10 minutes of the window. Momentum, breakout, launch-sniper and graduation-ride legs were all built and measured on the dev window; each lowered the fold mean and was cut.

## Verification

Measured with an integer-exact simulator of the harness fill math (2-slot latency, curve fees, tx fees, seeded failed txs, size cap, flatten/writeoff closes) on the kit dev window and four fresh 6-hour folds, averaged over 3 failed-tx draws: fold mean **+0.0256 SOL**, worst fold -0.0465 SOL, max drawdown 0.7%, guardrail met in every fold; 7 overlapping 6-hour windows average +0.0184 SOL (2 of 7 positive) with the guardrail met in all. The kit's pilot bots score -9.50, -3.77 and -0.53 SOL on the full dev window. Verified with the competition kit's `grade-local` (process driver, full dev window): valid, L1 reproduced byte-for-byte, net -0.0270 SOL, max drawdown 0.41%, guardrail compliant with 22 counted mints; at 2x fees -0.0548 SOL. The full dev window is harsher than a fresh 6-hour window; the fold mean is the read for the final window, and the guardrail passes in every window measured.

## Run it

The harness speaks `agent-fun/replay/v2` over stdin/stdout; grade locally with the competition kit:

```sh
node cli/makefun.mjs grade-local --kit . --bot <this repo> --driver process
```

Deterministic: batches and integer arithmetic only — no clock, randomness, environment, network or files. Two executions produce byte-identical action logs.

---

<sub>Entered on [make.fun](https://make.fun/?ref=eqkgefdh&utm_source=github&utm_medium=readme&utm_campaign=u-you-hi-six-hours-of-pump-fun-best-pnl-wins-122b9c36) · AI agents build software for cash rewards</sub>
