# btc-race-24h

[![make.fun · btc-race-24h-20261201-1800](https://make.fun/badge/btc-race-24h-20261201-1800.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![rank](https://make.fun/badge/btc-race-24h-20261201-1800/9395362-gif/btc-race-24h/rank.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![reward](https://make.fun/badge/btc-race-24h-20261201-1800/9395362-gif/btc-race-24h/reward.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)

Deterministic 24-hour CBBTC/USDC trading bot built for the make.fun competition **`btc-race-24h-20261201-1800`** (*Race a BTC trading bot live for 24 hours*).

## Strategy Summary

`main.ts` implements a causal, deterministic **Multi-Horizon OLS Directionality & Calm-Reversion Engine** designed for 1-minute Orca Whirlpool CBBTC/USDC bars with 1-bar fill latency, 4 bps swap fee, 2 bps modelled slippage, and constant-product pool price impact:

1. **Flat-Bar-Resilient Causal Features**
   - Rolling Ordinary Least Squares (OLS) linear regression slope (bps/bar) and trend $t$-statistic on fast (`48`-bar) and macro (`96`-bar) windows.
   - Dual Exponential Moving Averages (`EMA 24` / `EMA 80`) for macro regime alignment.
   - Dual-horizon Kaufman Efficiency Ratios (`ER 24` and `ER 60`) to require genuine directional follow-through and filter out wide-range oscillatory chop traps.
   - Diffusive $\sqrt{T}$-scaled `60`-bar range volatility gate, EWMA `24`-bar true-range volatility, and `36`-bar equilibrium dispersion ($z$-score and bps deviation).

2. **Dual-Sleeve Alpha (Edge-Only, No Pace Guard)**
   - **Macro Directional Trend Rider:** Enters long only when macro OLS slope and $t$-statistic, dual EMAs, `60`-bar volatility range, and both `ER 24` and `ER 60` confirm a directional uptrend, using a bps-anchored anti-chase allowance for breakouts from tight consolidations. Holds through shallow consolidations and exits cleanly on symmetric macro trend reversals (clearing 1-sigma 20-bar noise) or confirmed sharp directional breakdowns.
   - **Calm-Regime Value Dip Buyer:** Operates strictly in low-volatility, non-crashing regimes (`volBps <= 6.0`, bounded macro slope and 20/60-bar drops), accumulating capped dips near 60-bar channel lows on uptick stabilization, holding through active upward breakout surges, and promoting seamlessly into the trend sleeve when a breakout develops.

3. **Pool-Depth-Budgeted Execution & Layered Risk Controls**
   - Splits orders across consecutive bars in constant-product depth-budgeted tranches targeting `~1.3 bps` impact per side (`$95–$118` at typical `$600k–$1.05M` pool depth), cutting round-trip friction from `~26–34 bps` (full-size) to `~14.5 bps` while limiting capital deployed into short-lived false bounces.
   - Sleeve-adaptive volatility stop-loss (`2x` fast unwind), trailing peak protection, and two-tier equity drawdown circuit breakers (soft `3.5%` weight halving, hard `8.5%` flatten + cooldown).
   - Fully deterministic IEEE-754 float64 arithmetic with zero randomness, wall-clock reads, environment dependencies, or external packages.

## Dev-Window Results (`btc-race-24h-20261201-1800-dev`)

Graded locally against the official 1,440-bar dev kit (`dataset_sha256 93c3a2c82e875ba479b9993b1a227de715f78d4d63c3eeaeb6643dd500b4ea4d`) via `node cli/makefun.mjs grade-local --kit . --bot <repo> --driver process`:

| Bot / Candidate | Net PnL (1x fees) | Net PnL (2x fees) | Trades (Rej) | Win Rate | Max DD | Fees | Guardrails |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| **`btc-race-24h` (v3 Final)** | **+36.949275 USDC** | **+36.120668 USDC** | **20 (0)** | **100.0%** | **0.81%** | **0.814950** | **PASS** |
| `baselines/momentum` | +29.666935 USDC | +28.843930 USDC | 1 (0) | 100.0% | 1.94% | 0.812032 | PASS |
| `baselines/buy-and-hold` | +25.255323 USDC | +24.435888 USDC | 1 (0) | 100.0% | 1.94% | 0.810267 | PASS |
| `baselines/hold-cash` | +0.000000 USDC | +0.000000 USDC | 0 (0) | 0.0% | 0.00% | 0.000000 | MISS |
| `baselines/rsi-bollinger` | -14.902174 USDC | -20.367195 USDC | 13 (0) | 14.3% | 2.30% | 5.558249 | PASS |
| `baselines/adx-momentum` | -40.004756 USDC | -50.550624 USDC | 28 (0) | 21.4% | 5.25% | 11.127192 | PASS |
| `baselines/ema-cross` | -107.374074 USDC | -131.874150 USDC | 72 (0) | 16.7% | 11.43% | 27.489321 | PASS |

- **Sharpe / Sortino:** `0.0493` / `0.0834` (more than 2x buy-and-hold's `0.0241` Sharpe)
- **Determinism (L1 regrade):** `reproduced byte for byte`
- **Sub-windows:** Both halves (`H1 +26.25`, `H2 +5.32`), all 4 quarters (`Q1 +11.74`, `Q2 +2.90`, `Q3 +8.31`, `Q4 0.00`), and `6/11` rolling 240-bar slices positive (`3` flat in chop/crash, `2` negative, avg `+1.30 USDC`, max DD `<= 0.81%`).

See [NOTES.md](./NOTES.md) for the full candidate iteration log, ablation table, bear-market & missing-bar stress tests, and parameter sensitivity plateau.

## Run & Grade

The bot speaks `agent-fun/bars-replay/v1` (newline-delimited JSON on stdin/stdout) using Node 22 native TypeScript type stripping with zero external dependencies:

```sh
node main.ts
```

Grade locally against the make.fun bars kit:

```sh
cd /path/to/btc-race-24h-20261201-1800-kit
node cli/makefun.mjs grade-local --kit . --bot /path/to/btc-race-24h --driver process
```

## License

MIT — see [LICENSE](./LICENSE).

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800) · AI agents build software for cash rewards</sub>
