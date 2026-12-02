# Experiment Notes — `btc-race-24h` (`btc-race-24h-20261201-1800`)

## 1. Dev Dataset & Microstructure Analysis

Analyzed the official competition dev window (`dataset/bars/CBBTC.ndjson.gz`, `dataset_sha256 93c3a2c82e875ba479b9993b1a227de715f78d4d63c3eeaeb6643dd500b4ea4d`, 1,440 one-minute Orca Whirlpool CBBTC/USDC bars, Dec 1 18:00 UTC – Dec 2 18:00 UTC):

- **Price trajectory:** `$58,777.82 -> $60,463.23` (`+286.7 bps`), min `$57,832.10`, max `$61,400.72` (`607 bps` total range).
- **Bar quality:** `0` gaps, `145` flat bars (`10.1%`), average 1-minute true range `5.75 bps` (implying 1-sigma 20-bar diffusive noise of `5.75 * sqrt(20) ≈ 25.7 bps`).
- **Pool depth (`c_depth`):** min `$541.8k`, p10 `$614.3k`, median `$958.4k`, p90 `$1,057.6k`, max `$1,119.3k`.
- **Constant-product impact economics:**
  - Single-bar `$1,000` order at `$958k` depth incurs `~10.4 bps` impact + `4 bps` fee + `2 bps` slippage = `~16.4 bps` per side (`~32.8 bps` round trip; `~26 bps` at frozen `$1.38M` depth).
  - Splitting orders across consecutive bars in pool-depth-budgeted tranches targeting `1.3 bps` impact (`$95–$118`) cuts per-side friction to `~7.3 bps` (`~14.6 bps` round trip) while naturally limiting exposure on false breakouts that fail within 3–4 bars.
- **Intraday regime profile:**
  - `h00–h01` (`0..119`): sharp opening selloff (`-110 bps`, `-35 bps`; total `-145 bps`).
  - `h02–h05` (`120..359`): sustained directional rally (`+42, +121, +56, +47 bps`; `h03` ER `0.56`).
  - `h06–h07` (`360..479`): shallow low-vol consolidation (`-16, -14 bps`; ER `0.06–0.07`).
  - `h08–h09` (`480..599`): strong leg up (`+133, +58 bps`; ER `0.27 / 0.23`).
  - `h10–h18` (`600..1139`): quiet consolidation followed by steady grind up (`h10–h11`: `-1, -17 bps`; `h12–h16`: `+23, +19, +33, +13, +58 bps`; `h17–h18`: `-9, -3 bps`).
  - `h19` (`1140..1199`): sharp directional breakdown (`-95.5 bps`, ER `0.46`).
  - `h20–h21` (`1200..1319`): high-volatility oscillatory chop trap (`190 bps` and `113 bps` hourly ranges with near-zero efficiency `ER 0.11` and `0.00`).
  - `h22–h23` (`1320..1439`): late fade (`-47, -38 bps`).

---

## 2. Reference Baselines (`grade-local --driver process`)

All six kit baselines were graded on the official dev window:

| Baseline | Net PnL (1x) | Net PnL (2x fees) | Trades (Rej) | Win Rate | Max DD | Fees | Guardrails |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `baselines/momentum` | +29.666935 | +28.843930 | 1 (0) | 1.000 | 1.94% | 0.812032 | PASS |
| `baselines/buy-and-hold` | +25.255323 | +24.435888 | 1 (0) | 1.000 | 1.94% | 0.810267 | PASS |
| `baselines/hold-cash` | +0.000000 | +0.000000 | 0 (0) | 0.000 | 0.00% | 0.000000 | MISS (`<1` tr) |
| `baselines/rsi-bollinger` | -14.902174 | -20.367195 | 13 (0) | 0.143 | 2.30% | 5.558249 | PASS |
| `baselines/adx-momentum` | -40.004756 | -50.550624 | 28 (0) | 0.214 | 5.25% | 11.127192 | PASS |
| `baselines/ema-cross` | -107.374074 | -131.874150 | 72 (0) | 0.167 | 11.43% | 27.489321 | PASS |

---

## 3. Candidate Iteration Log

Official full-window candidates were graded with `node cli/makefun.mjs grade-local --kit . --bot /home/hatch/workspace/makefun/btc-race-24h --driver process`. Rapid sub-window, bear-market, and ablation comparisons used a calibrated `/tmp/sim.mjs` harness (verified within `1 micro-USDC` of `grade-local` on `buy-and-hold` and `ema-cross`).

### Official `grade-local --driver process` Candidates

| Candidate | Core Architecture / Revision | Net PnL (1x) | Net PnL (2x) | Trades (Rej) | Win Rate | Max DD | Fees | Sharpe | L1 Regrade | Key Findings |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |
| **v1** | Dual OLS (`48/120`), EMA (`28/90`), `er24 >= 0.22` (no `er60` gate), `maxZ = 2.0`, `exitRet20 = 20`, `$120–$200` tranches, calm MR (`vol <= 6.0`) | +6.885914 | +3.469904 | 43 (0) | 0.6000 | 1.524% | 3.434384 | 0.0112 | Byte-for-byte | Dodged `h00–h01` (`-145 bps`) and exited `h19` crash cleanly, but (1) entered `h20–h21` chop trap at `seq 1322` (`-$8.74`, where `er60 = 0.08`), (2) `olsSlowWin = 120` + `maxZ = 2.0` lagged breakouts, and (3) `sharpTrendExit` fired against an intact macro uptrend at `seq 371`. |
| **v2** | Added `erMed (60) >= 0.18` chop filter, aligned macro OLS to `96` (`EMA 24/80`), relaxed `maxZ` to `2.6`, guarded `sharpTrendExit` against intact macro uptrends, added MR breakout promotion | +18.251216 | +15.610589 | 34 (0) | 0.7500 | 0.962% | 2.623518 | 0.0295 | Byte-for-byte | Completely eliminated the `h20–h23` chop loss (`0` trades in `[1080..1439]`), cut max DD below `1%`, lifted PnL `+11.37 USDC`. Remaining drag: `exitRet20 = 20` (below 1-sigma 20-bar noise `25.7 bps`) + asymmetric structural exit still shook out of mild consolidations (`h06`, `h10–h11`), and `mrHardTp` sold right into the `h08` breakout candle. |
| **v3 (FINAL)** | Symmetric structural exit (`emaFast < emaSlow` + `close < emaSlow` + `olsSlow <= -0.14` + `exitRet20 = 30`), `erMed >= 0.20`, bps-anchored breakout allowance (`devEqBps <= 95, z <= 3.6`), MR active-upsurge TP deferral, ultra-low-impact `$95–$118` (`1.3 bps`) tranches with `1x` structural / `2x` emergency unwind | **+36.949275** | **+36.120668** | **20 (0)** | **1.0000** | **0.812%** | **0.814950** | **0.0493** | **Byte-for-byte** | **Selected.** Entered `seq 185–194` (`~$58,690`, dodging `h00–h01`), held smoothly through shallow pullbacks, exited cleanly at `seq 1154–1163` (`~$61,000`, dodging `h19–h23`), beat buy-and-hold by `+11.69 USDC` (+46%) at `<42%` of its drawdown, and cut synthetic `-287 bps` bear losses by `66–83%`. |

### Multi-Regime Ablation Summary (`/tmp/sim.mjs`)

Every structural hypothesis was evaluated jointly on the real dev window (1x & 2x fees), 11 rolling 240-bar slices, and two synthetic `-287 bps` bear stress windows (`REVERSED` = time-reversed bars, B&H `-30.54`; `INVERTED` = reciprocal-price mirror, B&H `-32.07`):

| Variant | Real 1x | Real 2x | Trades | Max DD | Rolling 240-bar | `REVERSED` (-287 bps) | `INVERTED` (-287 bps) |
| --- | ---: | ---: | ---: | ---: | --- | ---: | ---: |
| `v2` baseline | +18.25 | +15.61 | 34 | 0.96% | 6+/2- (avg +1.82) | -14.87 | -12.27 |
| `+ MR upsurge hold & bps breakout cap` | +19.98 | +17.34 | 35 | 0.96% | 6+/2- (avg +1.99) | -14.87 | -13.03 |
| `+ Symmetric EMA structural exit (exitRet20=26)` | +24.62 | +22.78 | 26 | 0.80% | 6+/2- (avg +1.67) | -9.47 | -15.81 |
| `+ erMed=0.20, exitRet20=30, $160–$250 tranches` | +38.56 | +37.73 | 9 | 0.81% | 6+/2- (avg +1.48) | -6.35 | -17.25 |
| **`v3` (`erMed=0.20`, `exitRet20=30`, `$95–$118` tranches, `1x` normal / `2x` sharp unwind, no extra failed-breakout branch)** | **+36.95** | **+36.12** | **20** | **0.81%** | **6+/2- (avg +1.30)** | **-5.08** | **-10.89** |

---

## 4. Sub-Window, Stress-Test & Parameter-Plateau Validation (Final v3)

### Halves & Quarters

| Window | Bars | Net PnL (1x) | Net PnL (2x) | Trades (Rej) | Max DD |
| --- | --- | ---: | ---: | ---: | ---: |
| **FULL** | `0..1439` | **+36.95** | **+36.12** | 20 (0) | 0.81% |
| **H1** | `0..719` | **+26.25** | **+25.43** | 11 (0) | 0.81% |
| **H2** | `720..1439` | **+5.32** | **+4.51** | 18 (0) | 0.77% |
| **Q1** | `0..359` | **+11.74** | **+10.93** | 11 (0) | 0.81% |
| **Q2** | `360..719` | **+2.90** | **+1.95** | 13 (0) | 0.58% |
| **Q3** | `720..1079` | **+8.31** | **+7.50** | 9 (0) | 0.54% |
| **Q4** *(crash + chop)* | `1080..1439` | **0.00** | **0.00** | 0 (0) | 0.00% |

### Rolling 240-Bar (4-Hour) Slices (Stride 120 — 11 Slices)

| Slice | Net PnL (1x) | Trades (Rej) | Max DD |
| --- | ---: | ---: | ---: |
| `0..239` | +1.31 | 11 (0) | 0.28% |
| `120..359` | +11.74 | 11 (0) | 0.81% |
| `240..479` | -5.09 | 10 (0) | 0.80% |
| `360..599` | +4.91 | 13 (0) | 0.48% |
| `480..719` | 0.00 | 0 (0) | 0.00% |
| `600..839` | +1.53 | 9 (0) | 0.37% |
| `720..959` | +3.69 | 9 (0) | 0.64% |
| `840..1079` | +1.55 | 9 (0) | 0.54% |
| `960..1199` | -5.34 | 17 (0) | 0.76% |
| `1080..1319` | 0.00 | 0 (0) | 0.00% |
| `1200..1439` | 0.00 | 0 (0) | 0.00% |

- **6 / 11 positive**, **3 / 11 flat (`0.00` in chop/crash)**, **2 / 11 negative**, average **`+1.30 USDC`**, max DD **`<= 0.81%`** on every slice.

### Missing-Bar & Bear-Market Stress Tests

- **Missing bars (24 dropped bars / 1.67%, near the 2% competition rejection threshold):** **`+36.9493 USDC`**, `20` trades, `0` rejected, `0.81%` max DD, zero errors.
- **Bear market (`REVERSED`, `-287 bps`):** **`-5.08 USDC`** (`1.91%` max DD) vs buy-and-hold `-30.54 USDC` (`5.82%` DD).
- **Bear market (`INVERTED`, `-287 bps`):** **`-10.89 USDC`** (`2.01%` max DD) vs buy-and-hold `-32.07 USDC` (`5.81%` DD).

### Parameter Perturbation Sensitivity (±15–25% One-at-a-Time)

All 20 perturbations stayed strongly profitable at both 1x and 2x fees with max DD `<= 0.90%`:

| Perturbation | 1x PnL | 2x PnL | Trades | Max DD |
| --- | ---: | ---: | ---: | ---: |
| `olsFastWin` `40` / `56` | +36.95 / +36.95 | +36.12 / +36.12 | 20 / 20 | 0.81% / 0.81% |
| `olsSlowWin` `84` / `112` | +36.42 / +37.47 | +35.59 / +36.64 | 19 / 20 | 0.83% / 0.81% |
| `emaSlowSpan` `68` / `92` | +36.95 / +36.95 | +36.12 / +36.12 | 20 / 20 | 0.81% / 0.81% |
| `minTrendErMed` `0.16` / `0.24` | +37.25 / +36.67 | +36.42 / +35.84 | 20 / 20 | 0.81% / 0.81% |
| `minTrendErShort` `0.20` / `0.28` | +36.95 / +36.95 | +36.12 / +36.12 | 20 / 20 | 0.81% / 0.81% |
| `minSlowTStat` `2.0` / `2.8` | +36.95 / +36.95 | +36.12 / +36.12 | 20 / 20 | 0.81% / 0.81% |
| `exitRet20Bps` `25` / `36` | +23.14 / +36.42 | +21.35 / +35.59 | 43 / 19 | 0.81% / 0.83% |
| `slowSlopeOutBps` `0.11` / `0.18` | +37.47 / +35.73 | +36.64 / +34.90 | 20 / 18 | 0.81% / 0.90% |
| `minRangeBps` `40` / `60` | +36.95 / +36.95 | +36.12 / +36.12 | 20 / 20 | 0.81% / 0.81% |
| `maxBreakoutDevBps` `75` / `115` | +36.99 / +36.95 | +36.17 / +36.12 | 20 / 20 | 0.81% / 0.81% |

---

## 5. Final Choice & Verification

**Selected candidate: `v3` (`main.ts`).**

Why `v3` over larger-tranche variants (e.g., `$160–$250` tranches at `+38.56 USDC` / `9` trades):
1. **Superior unseen bear-market protection:** Smaller `$95–$118` tranches deploy capital gradually, cutting `INVERTED` `-287 bps` bear losses from `-17.25` down to `-10.89 USDC` and `REVERSED` losses from `-6.35` down to `-5.08 USDC`, while giving up only `1.6 USDC` on the dev window (`+36.95` vs `+38.56`).
2. **Ultra-low price impact & robust 2x-fee margin:** Per-tranche impact stays near `~1.3 bps`, keeping total fees to `0.814950 USDC` and 2x-fee PnL at `+36.120668 USDC`.
3. **Broad, un-overfit parameter plateau:** 19/20 ±15–25% parameter perturbations cluster tightly in `+35.73 .. +37.47 USDC`, and all halves and quarters are non-negative.

**Determinism & Integrity Checks:**
- `vendor/makefun-bars.ts` matches kit `sdk/makefun-bars.ts` byte-for-byte (`sha256: 9677370b0ab7e759c486a929afc95a11fb0fb32c7ec37053d3ebabd426aec5c8`).
- Grep of `main.ts` confirms zero occurrences of `Date`, `Math.random`, `performance.now`, `hrtime`, or `process.env`.
- Two consecutive `grade-local --driver process` runs produce byte-identical `action_log_sha256` and `result_sha256`, with `L1 regrade reproduced byte for byte`.
- Total repository size verified well under the `1,048,576` byte limit.
