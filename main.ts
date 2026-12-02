import { runBars } from './vendor/makefun-bars.ts';
import type { Bar, BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

// Deterministic 24-Hour Regime-Adaptive BTC Trading Engine (btc-race-24h, v3)
//
// Design overview:
// 1. Causal, flat-bar-resilient feature layer:
//    - Dual-horizon rolling Ordinary Least Squares (OLS) regression slope (bps/bar)
//      and trend t-statistic on 48-bar (fast) and 96-bar (macro) windows.
//    - Dual Exponential Moving Averages (EMA 24 / EMA 80) for macro trend alignment.
//    - Multi-horizon Kaufman Efficiency Ratios (ER 24 / ER 60) to distinguish
//      directional follow-through from wide-range oscillatory chop.
//    - Diffusive sqrt(T)-scaled 60-bar range volatility gate, EWMA true-range
//      volatility, and 36-bar equilibrium dispersion (z-score and bps deviation).
// 2. Dual-sleeve alpha (no pace guard; trades only when expected edge clears fees):
//    - Macro Directional Trend Rider: enters on aligned macro OLS + EMA + active
//      dual-horizon efficiency (ER24 & ER60), holds through shallow noise pullbacks,
//      and exits on symmetric macro reversals (clearing 1-sigma 20-bar noise) or
//      confirmed sharp directional breakdowns.
//    - Calm-Regime Value Dip Buyer: accumulates capped tranches on oversold dips
//      in low-volatility, non-crashing regimes with uptick stabilization, holding
//      through upward breakout surges and promoting seamlessly into the trend sleeve.
// 3. Impact-budgeted execution & layered risk controls:
//    - Constant-product pool-depth-budgeted tranches (~1.3 bps impact per side,
//      $95-$118) reduce round-trip friction from ~26-34 bps to ~14.5 bps while
//      naturally limiting exposure on short-lived failed bounces.
//    - Sleeve-adaptive volatility stop-loss, trailing peak protection, and
//      two-tier equity drawdown circuit breakers (soft 3.5%, hard 8.5%).

type ActiveSleeve = 'flat' | 'trend' | 'mr';

interface Config {
  readonly olsFastWin: number;
  readonly olsSlowWin: number;
  readonly emaFastSpan: number;
  readonly emaSlowSpan: number;
  readonly erShortWin: number;
  readonly erMedWin: number;
  readonly eqWin: number;
  readonly rangeWin: number;
  readonly volSpan: number;
  readonly warmupBars: number;
  readonly trendWarmupBars: number;

  // Trend sleeve
  readonly minRangeBps: number;
  readonly slowSlopeInBps: number;
  readonly minSlowTStat: number;
  readonly fastSlopeInBps: number;
  readonly minTrendErShort: number;
  readonly minTrendErMed: number;
  readonly minTrendRet20Bps: number;
  readonly maxEntryZ: number;
  readonly maxScaleZ: number;
  readonly maxBreakoutDevBps: number;
  readonly maxBreakoutZ: number;
  readonly slowSlopeOutBps: number;
  readonly exitRet20Bps: number;
  readonly fastBreakSlopeBps: number;
  readonly sharpBreakRet20Bps: number;
  readonly sharpBreakErShort: number;
  readonly minTrendHoldBars: number;
  readonly minSharpExitBars: number;
  readonly trendTargetWeight: number;

  // Calm mean-reversion sleeve
  readonly mrMaxVolBps: number;
  readonly mrMaxNegSlowSlopeBps: number;
  readonly mrMaxDrop20Bps: number;
  readonly mrMaxDrop60Bps: number;
  readonly mrEntryZ: number;
  readonly mrEntryDevBps: number;
  readonly mrEntryChPos: number;
  readonly mrScaleZ: number;
  readonly mrScaleDevBps: number;
  readonly mrMaxWeight: number;
  readonly mrExitZ: number;
  readonly mrMinTpBps: number;
  readonly mrHardTpBps: number;
  readonly mrMaxHoldBars: number;

  // Risk management
  readonly mrStopMinBps: number;
  readonly mrStopVolMult: number;
  readonly trendStopMinBps: number;
  readonly trendStopVolMult: number;
  readonly trailActivateBps: number;
  readonly trailMinBps: number;
  readonly trailVolMult: number;
  readonly softDdPct: number;
  readonly hardDdPct: number;
  readonly stopCooldownBars: number;
  readonly exitCooldownBars: number;
  readonly hardDdCooldownBars: number;

  // Pool-depth-budgeted execution
  readonly targetImpactBps: number;
  readonly minTrancheUsdc: number;
  readonly maxTrancheUsdc: number;
}

const CFG: Config = {
  olsFastWin: 48,
  olsSlowWin: 96,
  emaFastSpan: 24,
  emaSlowSpan: 80,
  erShortWin: 24,
  erMedWin: 60,
  eqWin: 36,
  rangeWin: 60,
  volSpan: 24,
  warmupBars: 20,
  trendWarmupBars: 48,

  minRangeBps: 50,
  slowSlopeInBps: 0.14,
  minSlowTStat: 2.4,
  fastSlopeInBps: 0.35,
  minTrendErShort: 0.24,
  minTrendErMed: 0.20,
  minTrendRet20Bps: 15,
  maxEntryZ: 2.6,
  maxScaleZ: 2.6,
  maxBreakoutDevBps: 95,
  maxBreakoutZ: 3.6,
  slowSlopeOutBps: 0.14,
  exitRet20Bps: 30,
  fastBreakSlopeBps: 0.55,
  sharpBreakRet20Bps: 35,
  sharpBreakErShort: 0.25,
  minTrendHoldBars: 24,
  minSharpExitBars: 10,
  trendTargetWeight: 0.98,

  mrMaxVolBps: 6.0,
  mrMaxNegSlowSlopeBps: 0.25,
  mrMaxDrop20Bps: 25,
  mrMaxDrop60Bps: 45,
  mrEntryZ: 1.45,
  mrEntryDevBps: 14,
  mrEntryChPos: 0.25,
  mrScaleZ: 0.60,
  mrScaleDevBps: 6,
  mrMaxWeight: 0.70,
  mrExitZ: 0.65,
  mrMinTpBps: 18,
  mrHardTpBps: 32,
  mrMaxHoldBars: 80,

  mrStopMinBps: 50,
  mrStopVolMult: 5.0,
  trendStopMinBps: 95,
  trendStopVolMult: 6.5,
  trailActivateBps: 200,
  trailMinBps: 85,
  trailVolMult: 4.5,
  softDdPct: 0.035,
  hardDdPct: 0.085,
  stopCooldownBars: 14,
  exitCooldownBars: 10,
  hardDdCooldownBars: 45,

  targetImpactBps: 1.30,
  minTrancheUsdc: 95,
  maxTrancheUsdc: 118,
};

interface RegressionStats {
  readonly slopeBps: number;
  readonly tStat: number;
}

interface Features {
  readonly close: number;
  readonly prevClose: number;
  readonly high: number;
  readonly low: number;
  readonly depthUsdc: number;
  readonly emaFast: number;
  readonly emaSlow: number;
  readonly volBps: number;
  readonly olsFast: RegressionStats;
  readonly olsSlow: RegressionStats;
  readonly erShort: number;
  readonly erMed: number;
  readonly zScore: number;
  readonly devEqBps: number;
  readonly scaledRange60Bps: number;
  readonly chPos60: number;
  readonly ret5Bps: number;
  readonly ret20Bps: number;
  readonly ret60Bps: number;
}

interface BotState {
  symbol: string;
  priceDiv: number;
  qtyDiv: number;
  quoteDiv: number;
  minNotional: bigint;
  slippageBps: number;

  barsSeen: number;
  closes: number[];
  highs: number[];
  lows: number[];
  emaFast: number;
  emaSlow: number;
  volBps: number;

  peakEquity: number;
  sleeve: ActiveSleeve;
  entrySeq: number;
  posPeakPrice: number;
  cooldownUntil: number;
  hardPauseUntil: number;
  unwinding: boolean;
  unwindFast: boolean;
}

function initBotState(): BotState {
  return {
    symbol: 'CBBTC',
    priceDiv: 1e5,
    qtyDiv: 1e8,
    quoteDiv: 1e6,
    minNotional: 1_000_000n,
    slippageBps: 2,

    barsSeen: 0,
    closes: [],
    highs: [],
    lows: [],
    emaFast: 0,
    emaSlow: 0,
    volBps: 4.0,

    peakEquity: 1000,
    sleeve: 'flat',
    entrySeq: -1,
    posPeakPrice: 0,
    cooldownUntil: -1,
    hardPauseUntil: -1,
    unwinding: false,
    unwindFast: false,
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function calcEfficiencyRatio(series: readonly number[], window: number): number {
  const n = series.length;
  const w = Math.min(window, n - 1);
  if (w < 2) return 0;
  const last = series[n - 1]!;
  const netMove = Math.abs(last - series[n - 1 - w]!);
  let totalPath = 0;
  for (let i = n - w; i < n; i++) {
    totalPath += Math.abs(series[i]! - series[i - 1]!);
  }
  return totalPath > last * 1e-10 ? netMove / totalPath : 0;
}

function calcLinearRegression(series: readonly number[], window: number): RegressionStats {
  const n = series.length;
  const len = Math.min(window, n);
  if (len < 4) return { slopeBps: 0, tStat: 0 };

  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let sxy = 0;
  const offset = n - len;
  for (let k = 0; k < len; k++) {
    const y = series[offset + k]!;
    sx += k;
    sy += y;
    sxx += k * k;
    sxy += k * y;
  }

  const denom = len * sxx - sx * sx;
  if (denom <= 0) return { slopeBps: 0, tStat: 0 };

  const slope = (len * sxy - sx * sy) / denom;
  const meanY = sy / len;
  const intercept = (sy - slope * sx) / len;

  let ssRes = 0;
  for (let k = 0; k < len; k++) {
    const resid = series[offset + k]! - (intercept + slope * k);
    ssRes += resid * resid;
  }
  const resStd = Math.sqrt(ssRes / len);
  const slopeBps = meanY > 0 ? (slope / meanY) * 10000 : 0;
  const xVar = sxx - (sx * sx) / len;
  const tStat = resStd > meanY * 1e-9 && xVar > 0 ? (slope * Math.sqrt(xVar)) / resStd : 0;
  return { slopeBps, tStat };
}

function extractFeatures(bot: BotState, bar: Bar): Features {
  const close = Number(bar.c) / bot.priceDiv;
  const high = Number(bar.h) / bot.priceDiv;
  const low = Number(bar.l) / bot.priceDiv;
  const depthUsdc = bar.c_depth.length > 0 ? Number(bar.c_depth[0]) / 1e6 : 800_000;
  const prevClose = bot.barsSeen > 0 ? bot.closes[bot.closes.length - 1]! : close;

  bot.barsSeen += 1;
  bot.closes.push(close);
  bot.highs.push(high);
  bot.lows.push(low);
  const maxBuf = Math.max(CFG.olsSlowWin, CFG.rangeWin, CFG.erMedWin) + 10;
  if (bot.closes.length > maxBuf) {
    bot.closes.shift();
    bot.highs.shift();
    bot.lows.shift();
  }

  const trBps = prevClose > 0
    ? (Math.max(high - low, Math.abs(high - prevClose), Math.abs(low - prevClose)) / prevClose) * 10000
    : 0;

  if (bot.barsSeen === 1) {
    bot.volBps = Math.max(2.0, trBps);
    bot.emaFast = close;
    bot.emaSlow = close;
  } else {
    bot.volBps += (2 / (CFG.volSpan + 1)) * (trBps - bot.volBps);
    bot.emaFast += (2 / (CFG.emaFastSpan + 1)) * (close - bot.emaFast);
    bot.emaSlow += (2 / (CFG.emaSlowSpan + 1)) * (close - bot.emaSlow);
  }

  const n = bot.closes.length;
  const lagRet = (lag: number): number => {
    const k = Math.min(lag, n - 1);
    if (k <= 0) return 0;
    const base = bot.closes[n - 1 - k]!;
    return base > 0 ? ((close - base) / base) * 10000 : 0;
  };

  const olsFast = calcLinearRegression(bot.closes, CFG.olsFastWin);
  const olsSlow = calcLinearRegression(bot.closes, CFG.olsSlowWin);
  const erShort = calcEfficiencyRatio(bot.closes, CFG.erShortWin);
  const erMed = calcEfficiencyRatio(bot.closes, CFG.erMedWin);

  const eqLen = Math.min(CFG.eqWin, n);
  let eqSum = 0;
  for (let i = n - eqLen; i < n; i++) eqSum += bot.closes[i]!;
  const eqMean = eqSum / eqLen;
  let eqVar = 0;
  for (let i = n - eqLen; i < n; i++) {
    const diff = bot.closes[i]! - eqMean;
    eqVar += diff * diff;
  }
  const eqStd = Math.sqrt(eqVar / eqLen);
  const zScore = eqStd > close * 1e-7 ? (close - eqMean) / eqStd : 0;
  const devEqBps = eqMean > 0 ? ((close - eqMean) / eqMean) * 10000 : 0;

  const rLen = Math.min(CFG.rangeWin, n);
  let rHigh = -Infinity;
  let rLow = Infinity;
  for (let i = n - rLen; i < n; i++) {
    if (bot.highs[i]! > rHigh) rHigh = bot.highs[i]!;
    if (bot.lows[i]! < rLow) rLow = bot.lows[i]!;
  }
  const rawRangeBps = close > 0 ? ((rHigh - rLow) / close) * 10000 : 0;
  const scaledRange60Bps = rawRangeBps * Math.sqrt(CFG.rangeWin / Math.max(1, rLen));
  const chPos60 = rHigh - rLow > close * 1e-8 ? (close - rLow) / (rHigh - rLow) : 0.5;

  return {
    close,
    prevClose,
    high,
    low,
    depthUsdc,
    emaFast: bot.emaFast,
    emaSlow: bot.emaSlow,
    volBps: bot.volBps,
    olsFast,
    olsSlow,
    erShort,
    erMed,
    zScore,
    devEqBps,
    scaledRange60Bps,
    chPos60,
    ret5Bps: lagRet(5),
    ret20Bps: lagRet(20),
    ret60Bps: lagRet(60),
  };
}

function makeBuy(state: BarsState, bot: BotState, desiredUnits: bigint): OrderInput | null {
  const room = state.weightRoom(bot.symbol);
  let spend = desiredUnits;
  if (spend > state.cash) spend = state.cash;
  if (spend > room) spend = room;

  // Sweep small cash tail when nearing target full weight
  const tail = state.cash - spend;
  if (tail > 0n && tail < bot.minNotional + 5_000_000n && state.cash <= room) {
    spend = state.cash;
  }
  if (spend < bot.minNotional) return null;

  const estImpact = Number(state.impactBps(bot.symbol, spend) ?? 3n);
  const slipCap = clamp(Math.round(bot.slippageBps + estImpact + 180), 150, 320);
  return {
    side: 'buy',
    symbol: bot.symbol,
    notional_quote_units: spend,
    max_slippage_bps: slipCap,
  };
}

function makeSell(
  state: BarsState,
  bot: BotState,
  desiredUnits: bigint,
  sellAll: boolean,
): OrderInput | null {
  const pos = state.positions.get(bot.symbol);
  if (!pos || pos.qty <= 0n) return null;

  const posVal = state.value(bot.symbol, pos.qty);
  if (posVal <= 0n) return null;

  const safeMin = (bot.minNotional * 105n) / 100n;
  const full = sellAll || desiredUnits >= posVal || posVal - desiredUnits < safeMin;
  const sellVal = full ? posVal : desiredUnits < safeMin ? safeMin : desiredUnits;
  const rawQty = full ? pos.qty : (pos.qty * sellVal) / posVal;
  if (rawQty <= 0n) return null;

  const qty = rawQty >= pos.qty ? pos.qty : rawQty;
  const estImpact = Number(state.impactBps(bot.symbol, sellVal) ?? 4n);
  const slipCap = clamp(Math.round(bot.slippageBps + estImpact + 220), 180, 360);
  return {
    side: 'sell',
    symbol: bot.symbol,
    qty,
    max_slippage_bps: slipCap,
  };
}

const bot = initBotState();

await runBars({
  onHello(state: BarsState): void {
    const sym = state.hello.symbols[0];
    if (sym) {
      bot.symbol = sym.symbol;
      bot.priceDiv = 10 ** sym.price_scale;
      bot.qtyDiv = 10 ** sym.qty_scale;
    }
    bot.quoteDiv = 10 ** state.hello.capital.quote_scale;
    bot.minNotional = BigInt(state.hello.fees.min_notional_quote_units);
    bot.slippageBps = state.hello.fees.slippage_bps;
    bot.peakEquity = Number(state.equity) / bot.quoteDiv;
  },

  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    const bar = batch.bars.find((b) => b.symbol === bot.symbol);
    if (!bar) return [];

    const f = extractFeatures(bot, bar);

    const equityUsdc = Number(state.equity) / bot.quoteDiv;
    if (equityUsdc > bot.peakEquity) bot.peakEquity = equityUsdc;
    const ddPct = bot.peakEquity > 0 ? (bot.peakEquity - equityUsdc) / bot.peakEquity : 0;

    const pos = state.positions.get(bot.symbol);
    const hasPos = pos !== undefined && pos.qty > 0n;
    const posValBig = hasPos ? state.value(bot.symbol, pos.qty) : 0n;
    const posValUsdc = Number(posValBig) / bot.quoteDiv;
    const posWeight = equityUsdc > 0 ? posValUsdc / equityUsdc : 0;

    if (!hasPos) {
      bot.sleeve = 'flat';
      bot.entrySeq = -1;
      bot.posPeakPrice = 0;
      bot.unwinding = false;
      bot.unwindFast = false;
    } else {
      if (bot.entrySeq < 0) bot.entrySeq = batch.seq;
      if (f.high > bot.posPeakPrice) bot.posPeakPrice = f.high;
      if (f.close > bot.posPeakPrice) bot.posPeakPrice = f.close;
    }

    if (state.warmingUp || bot.barsSeen < CFG.warmupBars) {
      return [];
    }

    // 0. Hard Equity Drawdown Circuit Breaker
    if (ddPct >= CFG.hardDdPct) {
      bot.hardPauseUntil = batch.seq + CFG.hardDdCooldownBars;
      if (hasPos) {
        const sell = makeSell(state, bot, posValBig, true);
        return sell ? [sell] : [];
      }
      return [];
    }

    const riskScale = ddPct >= CFG.softDdPct ? 0.5 : 1.0;
    const minUsdc = Number(bot.minNotional) / bot.quoteDiv;
    const trancheUsdc = clamp(
      (CFG.targetImpactBps / 10000) * f.depthUsdc,
      Math.max(minUsdc + 5, CFG.minTrancheUsdc),
      CFG.maxTrancheUsdc,
    );
    const trancheUnits = BigInt(Math.round(trancheUsdc * bot.quoteDiv));

    let pnlBps = 0;
    let peakPnlBps = 0;
    let fromPeakBps = 0;
    if (hasPos && pos.cost > 0n) {
      const costUsdc = Number(pos.cost) / bot.quoteDiv;
      const qtyFloat = Number(pos.qty) / bot.qtyDiv;
      const avgEntry = qtyFloat > 0 ? costUsdc / qtyFloat : 0;
      if (avgEntry > 0) {
        pnlBps = ((f.close - avgEntry) / avgEntry) * 10000;
        peakPnlBps = ((bot.posPeakPrice - avgEntry) / avgEntry) * 10000;
      }
      if (bot.posPeakPrice > 0) {
        fromPeakBps = ((bot.posPeakPrice - f.close) / bot.posPeakPrice) * 10000;
      }
    }
    const heldBars = bot.entrySeq >= 0 ? batch.seq - bot.entrySeq : 0;

    // 1. Protective Sleeve-Adaptive Stop-Loss & Trailing Peak Protection
    if (hasPos) {
      const baseStop = bot.sleeve === 'mr' ? CFG.mrStopMinBps : CFG.trendStopMinBps;
      const stopMult = bot.sleeve === 'mr' ? CFG.mrStopVolMult : CFG.trendStopVolMult;
      const dynStopBps = Math.max(baseStop, f.volBps * stopMult);

      if (pnlBps <= -dynStopBps) {
        bot.cooldownUntil = batch.seq + CFG.stopCooldownBars;
        bot.unwinding = true;
        bot.unwindFast = true;
      }

      const dynTrailBps = Math.max(CFG.trailMinBps, f.volBps * CFG.trailVolMult);
      if (peakPnlBps >= CFG.trailActivateBps && fromPeakBps >= dynTrailBps) {
        bot.cooldownUntil = batch.seq + CFG.exitCooldownBars;
        bot.unwinding = true;
        bot.unwindFast = true;
      }

      if (bot.unwinding) {
        const chunkUnits = bot.unwindFast ? trancheUnits * 2n : trancheUnits;
        const chunkUsdc = bot.unwindFast ? trancheUsdc * 2 : trancheUsdc;
        const sell = makeSell(state, bot, chunkUnits, posValUsdc <= chunkUsdc * 1.45);
        return sell ? [sell] : [];
      }
    }

    // 2. Dual-Sleeve Signals
    const notChasingEntry =
      f.zScore <= CFG.maxEntryZ ||
      (f.devEqBps <= CFG.maxBreakoutDevBps && f.zScore <= CFG.maxBreakoutZ);

    const notChasingScale =
      f.zScore <= CFG.maxScaleZ ||
      (f.devEqBps <= CFG.maxBreakoutDevBps && f.zScore <= CFG.maxBreakoutZ);

    const trendEnter =
      bot.barsSeen >= CFG.trendWarmupBars &&
      f.scaledRange60Bps >= CFG.minRangeBps &&
      f.olsSlow.slopeBps >= CFG.slowSlopeInBps &&
      f.olsSlow.tStat >= CFG.minSlowTStat &&
      f.olsFast.slopeBps >= CFG.fastSlopeInBps &&
      f.erShort >= CFG.minTrendErShort &&
      f.erMed >= CFG.minTrendErMed &&
      f.ret20Bps >= CFG.minTrendRet20Bps &&
      f.emaFast > f.emaSlow &&
      f.close > f.emaSlow &&
      notChasingEntry;

    const structuralTrendExit =
      heldBars >= CFG.minTrendHoldBars &&
      f.olsSlow.slopeBps <= -CFG.slowSlopeOutBps &&
      f.emaFast < f.emaSlow &&
      f.close < f.emaSlow &&
      f.ret20Bps <= -CFG.exitRet20Bps;

    const sharpTrendExit =
      heldBars >= CFG.minSharpExitBars &&
      f.close < f.emaSlow &&
      (f.emaFast < f.emaSlow || f.olsSlow.slopeBps <= 0.10) &&
      f.olsFast.slopeBps <= -CFG.fastBreakSlopeBps &&
      f.ret20Bps <= -CFG.sharpBreakRet20Bps &&
      f.erShort >= CFG.sharpBreakErShort;

    const trendExit = structuralTrendExit || sharpTrendExit;

    const calmRegime =
      f.volBps <= CFG.mrMaxVolBps &&
      f.olsSlow.slopeBps >= -CFG.mrMaxNegSlowSlopeBps &&
      f.ret20Bps >= -CFG.mrMaxDrop20Bps &&
      f.ret60Bps >= -CFG.mrMaxDrop60Bps;

    const mrEnter =
      calmRegime &&
      f.zScore <= -CFG.mrEntryZ &&
      f.devEqBps <= -CFG.mrEntryDevBps &&
      f.chPos60 <= CFG.mrEntryChPos &&
      f.close >= f.prevClose;

    const mrAdd =
      calmRegime &&
      hasPos &&
      bot.sleeve === 'mr' &&
      posWeight < CFG.mrMaxWeight * riskScale &&
      f.zScore <= -CFG.mrScaleZ &&
      f.devEqBps <= -CFG.mrScaleDevBps &&
      pnlBps > -20;

    // Promote profitable MR holding into trend when macro uptrend or strong breakout ignites
    const breakoutIgnite =
      f.olsFast.slopeBps >= CFG.fastSlopeInBps &&
      f.emaFast > f.emaSlow &&
      f.close > f.emaSlow &&
      f.erShort >= 0.20 &&
      f.ret20Bps >= CFG.minTrendRet20Bps;

    if (hasPos && bot.sleeve === 'mr' && (trendEnter || breakoutIgnite) && pnlBps >= 5) {
      bot.sleeve = 'trend';
    }

    // MR Take-Profit & Stale Time-Stop (hold through active upward breakout surges)
    const activeUpsurge =
      f.ret5Bps >= 12 && f.close > f.emaFast && f.close > f.prevClose;

    if (
      hasPos &&
      bot.sleeve === 'mr' &&
      !activeUpsurge &&
      (pnlBps >= CFG.mrHardTpBps ||
        (f.zScore >= CFG.mrExitZ && pnlBps >= CFG.mrMinTpBps) ||
        (heldBars >= CFG.mrMaxHoldBars && pnlBps >= 8) ||
        (heldBars >= CFG.mrMaxHoldBars + 40 && pnlBps < 0))
    ) {
      bot.unwinding = true;
      bot.unwindFast = false;
      const sell = makeSell(state, bot, trancheUnits, posValUsdc <= trancheUsdc * 1.45);
      if (sell) return [sell];
    }

    // Macro Trend Exit (1x low-impact unwind for structural reversal, 2x for sharp breakdowns)
    if (hasPos && bot.sleeve === 'trend' && trendExit) {
      bot.unwinding = true;
      bot.unwindFast = sharpTrendExit;
      bot.cooldownUntil = batch.seq + CFG.exitCooldownBars;
      const chunkUnits = sharpTrendExit ? trancheUnits * 2n : trancheUnits;
      const chunkUsdc = sharpTrendExit ? trancheUsdc * 2 : trancheUsdc;
      const sell = makeSell(state, bot, chunkUnits, posValUsdc <= chunkUsdc * 1.45);
      if (sell) return [sell];
    }

    // Core Buy Execution
    const canBuy = batch.seq >= bot.cooldownUntil && batch.seq >= bot.hardPauseUntil;
    if (canBuy) {
      const trendAdd =
        hasPos &&
        bot.sleeve === 'trend' &&
        !trendExit &&
        f.olsSlow.slopeBps >= CFG.slowSlopeInBps * 0.4 &&
        f.emaFast > f.emaSlow &&
        f.close > f.emaSlow &&
        notChasingScale;

      if ((trendEnter || trendAdd) && posWeight < CFG.trendTargetWeight * riskScale) {
        const buy = makeBuy(state, bot, trancheUnits);
        if (buy) {
          if (!hasPos) {
            bot.sleeve = 'trend';
            bot.entrySeq = batch.seq;
            bot.posPeakPrice = f.close;
          }
          return [buy];
        }
      } else if ((mrEnter || mrAdd) && posWeight < CFG.mrMaxWeight * riskScale) {
        const buy = makeBuy(state, bot, trancheUnits);
        if (buy) {
          if (!hasPos) {
            bot.sleeve = 'mr';
            bot.entrySeq = batch.seq;
            bot.posPeakPrice = f.close;
          }
          return [buy];
        }
      }
    }

    return [];
  },
});
