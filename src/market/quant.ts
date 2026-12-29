// Quantitative momentum ranker, monthly-rebalanced portfolio backtest, and seeded Monte Carlo bootstrap.
// Pure TypeScript — no React or DOM dependencies.
import type { Bar } from './indicators'
import { marketMoodSeries } from './marketMood'
import { MOOD_DEFENSIVE } from './mood'

export type QuantMarket = 'idx' | 'us' | 'crypto'

export interface QuantTicker {
  symbol: string
  name?: string
  bars: readonly Bar[]
}

export interface MomentumRow {
  symbol: string
  name?: string
  close: number
  /** 21-bar return (%) */
  ret1m: number
  /** 63-bar return (%) */
  ret3m: number
  /** 126-bar return (%) */
  ret6m: number
  /** Annualized 60-day log-return volatility (%) */
  vol60: number
  /** close > MA50, and if >= 200 bars MA50 > MA200 */
  trendOk: boolean
  /** (0.5 * ret3m + 0.5 * ret6m) / Math.max(vol60, 10) */
  score: number
  /** 0-100 percentile rank across valid tickers */
  percentile: number
}

export interface PortfolioBacktestOptions {
  market: QuantMarket
  topN?: number
  weighting?: 'equal' | 'invVol'
  skipDefensive?: boolean
  indexBars?: readonly Bar[]
  /** Buy fee as a decimal fraction (e.g. 0.0015 = 0.15%). */
  feeBuy?: number
  /** Sell fee as a decimal fraction (e.g. 0.0025 = 0.25%). */
  feeSell?: number
}

export interface SplitMetrics {
  cagrPct: number
  sharpe: number
  maxDrawdownPct: number
}

export interface PortfolioBacktestResult {
  totalReturnPct: number
  cagrPct: number
  maxDrawdownPct: number
  sharpe: number
  sortino: number
  winMonthsPct: number
  rebalances: number
  avgTurnoverPct: number
  inSample: SplitMetrics
  outOfSample: SplitMetrics
  benchmark?: SplitMetrics
  startDate?: string
  endDate?: string
  equityCurve: { time: string; equity: number }[]
}

export interface MonteCarloResult {
  hitTargetPct: number
  hitStopPct: number
  neitherPct: number
  medianReturnPct: number
  p5ReturnPct: number
}

const DEFAULT_FEES: Record<QuantMarket, { buy: number; sell: number }> = {
  idx: { buy: 0.0015, sell: 0.0025 },
  us: { buy: 0.0005, sell: 0.0005 },
  crypto: { buy: 0.001, sell: 0.001 },
}

const MIN_BARS = 127 // Need index >= 126 for 126-bar (6M) return

function annualizationDays(market: QuantMarket): number {
  return market === 'crypto' ? 365 : 252
}

function rebalanceInterval(market: QuantMarket): number {
  return market === 'crypto' ? 30 : 21
}

function meanRange(bars: readonly Bar[], endIdx: number, count: number): number {
  let sum = 0
  const start = endIdx - count + 1
  for (let i = start; i <= endIdx; i++) sum += bars[i].close
  return sum / count
}

function sampleStdev(values: readonly number[]): number {
  const n = values.length
  if (n < 2) return 0
  let sum = 0
  for (let i = 0; i < n; i++) sum += values[i]
  const m = sum / n
  let sq = 0
  for (let i = 0; i < n; i++) {
    const d = values[i] - m
    sq += d * d
  }
  return Math.sqrt(sq / (n - 1))
}

interface RawMomentum {
  close: number
  ret1m: number
  ret3m: number
  ret6m: number
  vol60: number
  trendOk: boolean
  score: number
}

/**
 * Causal momentum snapshot as of `lastIdx` (0-based, inclusive).
 * Uses skip-recent momentum (`skipBars` = 21 for equities, 7 for crypto when enough history exists)
 * to avoid buying parabolic short-term spikes right before mean-reversion.
 * Never inspects any bar after `lastIdx`.
 */
function momentumAt(bars: readonly Bar[], lastIdx: number, annDays: number, skipBars = 0): RawMomentum | undefined {
  if (lastIdx < MIN_BARS - 1 || lastIdx >= bars.length) return undefined
  const close = bars[lastIdx].close
  const c1m = bars[lastIdx - 21].close
  const effSkip = skipBars > 0 && lastIdx >= 126 + skipBars ? skipBars : 0
  const anchor = lastIdx - effSkip
  const cAnchor = bars[anchor].close
  const c3m = bars[anchor - 63].close
  const c6m = bars[anchor - 126].close
  if (!(close > 0 && c1m > 0 && cAnchor > 0 && c3m > 0 && c6m > 0)) return undefined

  const ret1m = (close / c1m - 1) * 100
  const ret3m = (cAnchor / c3m - 1) * 100
  const ret6m = (cAnchor / c6m - 1) * 100

  const logRets: number[] = []
  for (let i = lastIdx - 59; i <= lastIdx; i++) {
    const prev = bars[i - 1].close
    const curr = bars[i].close
    if (!(prev > 0 && curr > 0)) return undefined
    logRets.push(Math.log(curr / prev))
  }
  const vol60 = sampleStdev(logRets) * Math.sqrt(annDays) * 100

  const ma50 = meanRange(bars, lastIdx, 50)
  const ma200 = lastIdx >= 199 ? meanRange(bars, lastIdx, 200) : undefined
  const trendOk = close > ma50 && (ma200 === undefined || ma50 > ma200)

  const score = (0.5 * ret3m + 0.5 * ret6m) / Math.max(vol60, 10)
  if (!Number.isFinite(score)) return undefined

  return { close, ret1m, ret3m, ret6m, vol60, trendOk, score }
}

/**
 * Ranks tickers by risk-adjusted momentum (descending by score) with 0-100 percentile.
 */
export function rankMomentum(tickers: readonly QuantTicker[], market: QuantMarket): MomentumRow[] {
  const annDays = annualizationDays(market)
  const skipBars = market === 'crypto' ? 7 : 21
  const scored: Omit<MomentumRow, 'percentile'>[] = []

  for (const t of tickers) {
    const m = momentumAt(t.bars, t.bars.length - 1, annDays, skipBars)
    if (!m) continue
    scored.push({
      symbol: t.symbol,
      name: t.name,
      close: m.close,
      ret1m: m.ret1m,
      ret3m: m.ret3m,
      ret6m: m.ret6m,
      vol60: m.vol60,
      trendOk: m.trendOk,
      score: m.score,
    })
  }

  scored.sort((a, b) => b.score - a.score || a.symbol.localeCompare(b.symbol))

  const n = scored.length
  return scored.map((row, idx) => ({
    ...row,
    percentile: n <= 1 ? 100 : Math.round(((n - 1 - idx) / (n - 1)) * 100),
  }))
}

function computeSplitMetrics(equities: readonly number[], annDays: number): SplitMetrics {
  if (equities.length < 2) {
    return { cagrPct: 0, sharpe: 0, maxDrawdownPct: 0 }
  }
  const first = equities[0]
  const last = equities[equities.length - 1]
  const steps = equities.length - 1
  const years = steps / annDays
  const cagrPct = first > 0 && last > 0 && years > 0 ? (Math.pow(last / first, 1 / years) - 1) * 100 : 0

  const dailyRets: number[] = []
  let peak = first
  let maxDd = 0
  for (let i = 1; i < equities.length; i++) {
    const prev = equities[i - 1]
    const curr = equities[i]
    dailyRets.push(prev > 0 ? curr / prev - 1 : 0)
    if (curr > peak) peak = curr
    if (peak > 0) {
      const dd = (peak - curr) / peak
      if (dd > maxDd) maxDd = dd
    }
  }

  const sd = sampleStdev(dailyRets)
  const avg = dailyRets.reduce((a, b) => a + b, 0) / dailyRets.length
  const sharpe = sd > 0 ? (avg / sd) * Math.sqrt(annDays) : 0

  return {
    cagrPct,
    sharpe,
    maxDrawdownPct: maxDd * 100,
  }
}

function computeSortino(equities: readonly number[], annDays: number): number {
  if (equities.length < 2) return 0
  const dailyRets: number[] = []
  for (let i = 1; i < equities.length; i++) {
    const prev = equities[i - 1]
    dailyRets.push(prev > 0 ? equities[i] / prev - 1 : 0)
  }
  const avg = dailyRets.reduce((a, b) => a + b, 0) / dailyRets.length
  let downSq = 0
  for (const r of dailyRets) {
    if (r < 0) downSq += r * r
  }
  const downDev = Math.sqrt(downSq / dailyRets.length)
  return downDev > 0 ? (avg / downDev) * Math.sqrt(annDays) : 0
}

/**
 * Monthly-rebalanced momentum portfolio backtest over the shared date timeline with zero lookahead.
 */
export function backtestMomentumPortfolio(
  tickers: readonly QuantTicker[],
  opts: PortfolioBacktestOptions,
): PortfolioBacktestResult {
  const {
    market,
    topN = 5,
    weighting = 'equal',
    skipDefensive = false,
    indexBars,
    feeBuy = DEFAULT_FEES[market].buy,
    feeSell = DEFAULT_FEES[market].sell,
  } = opts

  const emptySplit: SplitMetrics = { cagrPct: 0, sharpe: 0, maxDrawdownPct: 0 }
  const emptyResult: PortfolioBacktestResult = {
    totalReturnPct: 0,
    cagrPct: 0,
    maxDrawdownPct: 0,
    sharpe: 0,
    sortino: 0,
    winMonthsPct: 0,
    rebalances: 0,
    avgTurnoverPct: 0,
    inSample: emptySplit,
    outOfSample: emptySplit,
    equityCurve: [],
  }

  const validTickers = tickers.filter((t) => t.bars.length >= MIN_BARS)
  if (!validTickers.length || topN <= 0) return emptyResult

  // Build sorted unique date timeline across all valid tickers.
  const dateSet = new Set<string>()
  for (const t of validTickers) {
    for (const b of t.bars) dateSet.add(b.time)
  }
  const dates = Array.from(dateSet).sort()
  if (dates.length < MIN_BARS + 1) return emptyResult

  const annDays = annualizationDays(market)
  const skipBars = market === 'crypto' ? 7 : 21
  const holdBuffer = Math.max(topN, topN * 2)
  const step = rebalanceInterval(market)

  // Optional causal mood series when Defensive cash filter is active.
  let moodEntries: [string, number][] = []
  if (skipDefensive) {
    const moodMap = marketMoodSeries(market, indexBars, validTickers)
    moodEntries = Array.from(moodMap.entries()).sort((a, b) => a[0].localeCompare(b[0]))
  }

  // Monotonic pointers per ticker (index of latest bar with time <= current date, or -1).
  const ptrs = new Int32Array(validTickers.length).fill(-1)
  const advancePointers = (date: string) => {
    for (let k = 0; k < validTickers.length; k++) {
      const bars = validTickers[k].bars
      let p = ptrs[k]
      while (p + 1 < bars.length && bars[p + 1].time <= date) p++
      ptrs[k] = p
    }
  }

  let moodPtr = -1
  const moodAt = (date: string): number | undefined => {
    while (moodPtr + 1 < moodEntries.length && moodEntries[moodPtr + 1][0] <= date) moodPtr++
    return moodPtr >= 0 ? moodEntries[moodPtr][1] : undefined
  }

  // Find first date where at least one ticker has enough history (>= MIN_BARS).
  let startDateIdx = -1
  for (let d = 0; d < dates.length - 1; d++) {
    advancePointers(dates[d])
    for (let k = 0; k < validTickers.length; k++) {
      if (ptrs[k] >= MIN_BARS - 1) {
        startDateIdx = d
        break
      }
    }
    if (startDateIdx >= 0) break
  }
  if (startDateIdx < 0) return emptyResult

  // Reset pointers so main simulation advances cleanly from startDateIdx.
  ptrs.fill(-1)
  moodPtr = -1
  advancePointers(dates[startDateIdx])

  let equity = 1
  const equityCurve: { time: string; equity: number }[] = [{ time: dates[startDateIdx], equity }]

  // Current drifted weights by ticker index (remainder is cash).
  let prevWeights = new Map<number, number>()
  const periodReturns: number[] = []
  const periodTurnovers: number[] = []
  const periodEndCurveIdx: number[] = []

  for (let rebalIdx = startDateIdx; rebalIdx < dates.length - 1; rebalIdx += step) {
    const nextIdx = Math.min(rebalIdx + step, dates.length - 1)
    const rebalDate = dates[rebalIdx]
    advancePointers(rebalDate)

    const periodStartEquity = equity

    // Determine target weights strictly from bars <= rebalDate.
    const targetWeights = new Map<number, number>()
    const currentMood = skipDefensive ? moodAt(rebalDate) : undefined
    const isDefensive = skipDefensive && currentMood !== undefined && currentMood < MOOD_DEFENSIVE

    if (!isDefensive) {
      const candidates: { idx: number; symbol: string; score: number; vol60: number }[] = []
      for (let k = 0; k < validTickers.length; k++) {
        const p = ptrs[k]
        // Exclude tickers with insufficient history or stale timestamps (suspended / thinly traded).
        if (p < MIN_BARS - 1 || validTickers[k].bars[p].time !== rebalDate) continue
        const m = momentumAt(validTickers[k].bars, p, annDays, skipBars)
        if (!m || !m.trendOk || !(m.score > 0)) continue
        candidates.push({ idx: k, symbol: validTickers[k].symbol, score: m.score, vol60: m.vol60 })
      }
      candidates.sort((a, b) => b.score - a.score || a.symbol.localeCompare(b.symbol))

      // Rank hysteresis buffer: keep existing holdings still within top `holdBuffer` before adding new picks.
      const kept = candidates.filter((c, rank) => prevWeights.has(c.idx) && rank < holdBuffer).slice(0, topN)
      const keptSet = new Set(kept.map((c) => c.idx))
      const fresh = candidates.filter((c) => !keptSet.has(c.idx)).slice(0, Math.max(0, topN - kept.length))
      const picks = [...kept, ...fresh]

      if (picks.length > 0) {
        if (weighting === 'invVol') {
          const invs = picks.map((p) => 1 / Math.max(p.vol60, 10))
          const totalInv = invs.reduce((a, b) => a + b, 0)
          picks.forEach((p, i) => targetWeights.set(p.idx, invs[i] / totalInv))
        } else {
          const w = 1 / picks.length
          for (const p of picks) targetWeights.set(p.idx, w)
        }
      }
    }

    // Execute rebalance at the next trading bar's open (zero same-bar close execution bias).
    const execIdx = rebalIdx + 1
    if (execIdx > nextIdx) break

    // Mark carried/exiting positions over the overnight gap from rebalDate close -> execIdx open before rebalancing.
    const prevCloses = new Map<number, number>()
    for (const k of prevWeights.keys()) prevCloses.set(k, validTickers[k].bars[ptrs[k]].close)
    advancePointers(dates[execIdx])
    if (prevWeights.size > 0 && equity > 0) {
      let overnightVal = Math.max(0, 1 - Array.from(prevWeights.values()).reduce((a, b) => a + b, 0)) * equity
      for (const [k, w] of prevWeights) {
        const prevC = prevCloses.get(k) ?? 0
        const execBar = validTickers[k].bars[ptrs[k]]
        const execOpen = execBar.time === dates[execIdx] && execBar.open > 0 ? execBar.open : execBar.close
        overnightVal += equity * w * (prevC > 0 && execOpen > 0 ? execOpen / prevC : 1)
      }
      equity = overnightVal
    }

    // Turnover and transaction fees on weight changes.
    let buyTurn = 0
    let sellTurn = 0
    const touched = new Set<number>([...prevWeights.keys(), ...targetWeights.keys()])
    for (const k of touched) {
      const prevW = prevWeights.get(k) ?? 0
      const nextW = targetWeights.get(k) ?? 0
      if (nextW > prevW) buyTurn += nextW - prevW
      else if (prevW > nextW) sellTurn += prevW - nextW
    }
    const prevCash = Math.max(0, 1 - Array.from(prevWeights.values()).reduce((a, b) => a + b, 0))
    const nextCash = Math.max(0, 1 - Array.from(targetWeights.values()).reduce((a, b) => a + b, 0))
    const oneWayTurnover = 0.5 * (buyTurn + sellTurn + Math.abs(nextCash - prevCash))
    periodTurnovers.push(oneWayTurnover)

    const feeDrag = buyTurn * feeBuy + sellTurn * feeSell
    equity *= Math.max(0, 1 - feeDrag)

    const posValues = new Map<number, number>()
    const lastPrices = new Map<number, number>()
    let invested = 0
    for (const [k, w] of targetWeights) {
      const val = equity * w
      const execBar = validTickers[k].bars[ptrs[k]]
      // Fill at next bar's open when the ticker trades on execIdx; fall back to close if open <= 0.
      const fillPrice = execBar.time === dates[execIdx] && execBar.open > 0 ? execBar.open : execBar.close
      const closePrice = execBar.close
      const endOfExecVal = fillPrice > 0 && closePrice > 0 ? val * (closePrice / fillPrice) : val
      posValues.set(k, endOfExecVal)
      lastPrices.set(k, closePrice)
      invested += val
    }
    const cashVal = Math.max(0, equity - invested)

    // Record end-of-day equity on execution day, then mark daily through nextIdx.
    let execTotal = cashVal
    for (const val of posValues.values()) execTotal += val
    equity = execTotal
    equityCurve.push({ time: dates[execIdx], equity })

    for (let d = execIdx + 1; d <= nextIdx; d++) {
      advancePointers(dates[d])
      let totalVal = cashVal
      for (const [k, val] of posValues) {
        const prevPrice = lastPrices.get(k)!
        const currPrice = validTickers[k].bars[ptrs[k]].close
        const updated = prevPrice > 0 && currPrice > 0 ? val * (currPrice / prevPrice) : val
        posValues.set(k, updated)
        lastPrices.set(k, currPrice)
        totalVal += updated
      }
      equity = totalVal
      equityCurve.push({ time: dates[d], equity })
    }

    // Drifted weights at end of period.
    const drifted = new Map<number, number>()
    if (equity > 0) {
      for (const [k, val] of posValues) {
        if (val > 0) drifted.set(k, val / equity)
      }
    }
    prevWeights = drifted

    periodReturns.push(periodStartEquity > 0 ? equity / periodStartEquity - 1 : 0)
    periodEndCurveIdx.push(equityCurve.length - 1)
  }

  const allEquities = equityCurve.map((p) => p.equity)
  const full = computeSplitMetrics(allEquities, annDays)
  const sortino = computeSortino(allEquities, annDays)
  const totalReturnPct = (equity - 1) * 100
  const rebalances = periodReturns.length
  const winMonths = periodReturns.filter((r) => r > 0).length
  const winMonthsPct = rebalances > 0 ? (winMonths / rebalances) * 100 : 0
  const avgTurnoverPct =
    rebalances > 0 ? (periodTurnovers.reduce((a, b) => a + b, 0) / rebalances) * 100 : 0

  // In-sample (first 60% of rebalance periods) vs Out-of-sample (last 40%).
  let inSample = emptySplit
  let outOfSample = emptySplit
  if (rebalances >= 2) {
    const splitPeriod = Math.max(1, Math.min(rebalances - 1, Math.floor(rebalances * 0.6)))
    const splitCurveIdx = periodEndCurveIdx[splitPeriod - 1]
    inSample = computeSplitMetrics(allEquities.slice(0, splitCurveIdx + 1), annDays)
    outOfSample = computeSplitMetrics(allEquities.slice(splitCurveIdx), annDays)
  } else if (rebalances === 1) {
    inSample = full
  }

  // Benchmark buy-and-hold over the exact same date span if indexBars provided.
  let benchmark: SplitMetrics | undefined
  if (indexBars && indexBars.length >= 2) {
    const benchEquities: number[] = []
    let idxPtr = -1
    let baseClose: number | undefined
    for (const point of equityCurve) {
      while (idxPtr + 1 < indexBars.length && indexBars[idxPtr + 1].time <= point.time) idxPtr++
      if (idxPtr >= 0 && indexBars[idxPtr].close > 0) {
        if (baseClose === undefined) baseClose = indexBars[idxPtr].close
        benchEquities.push(indexBars[idxPtr].close / baseClose)
      }
    }
    if (benchEquities.length >= Math.max(2, Math.floor(equityCurve.length * 0.95))) {
      benchmark = computeSplitMetrics(benchEquities, annDays)
    }
  }

  return {
    totalReturnPct,
    cagrPct: full.cagrPct,
    maxDrawdownPct: full.maxDrawdownPct,
    sharpe: full.sharpe,
    sortino,
    winMonthsPct,
    rebalances,
    avgTurnoverPct,
    inSample,
    outOfSample,
    benchmark,
    startDate: equityCurve[0]?.time,
    endDate: equityCurve[equityCurve.length - 1]?.time,
    equityCurve,
  }
}

/** Deterministic 32-bit PRNG (Mulberry32). */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function quantile(sorted: readonly number[], q: number): number {
  if (!sorted.length) return 0
  const pos = (sorted.length - 1) * q
  const lo = Math.floor(pos)
  const hi = Math.ceil(pos)
  if (lo === hi) return sorted[lo]
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo)
}

/**
 * Seeded deterministic bootstrap of daily log returns to estimate setup outcome probabilities.
 */
export function monteCarloSetup(
  bars: readonly Bar[],
  entry: number,
  stop: number,
  target: number,
  horizonDays: number,
  runs = 2000,
): MonteCarloResult {
  const logRets: number[] = []
  for (let i = 1; i < bars.length; i++) {
    const prev = bars[i - 1].close
    const curr = bars[i].close
    if (prev > 0 && curr > 0) logRets.push(Math.log(curr / prev))
  }

  if (!logRets.length || !(entry > 0) || horizonDays <= 0 || runs <= 0) {
    return {
      hitTargetPct: 0,
      hitStopPct: 0,
      neitherPct: 100,
      medianReturnPct: 0,
      p5ReturnPct: 0,
    }
  }

  const rand = mulberry32(0x5f3759df)
  const finalReturns: number[] = new Array(runs)
  let hitTarget = 0
  let hitStop = 0
  let neither = 0

  for (let r = 0; r < runs; r++) {
    let price = entry
    let outcome: 'target' | 'stop' | 'neither' = 'neither'
    for (let d = 0; d < horizonDays; d++) {
      const idx = Math.floor(rand() * logRets.length)
      price *= Math.exp(logRets[idx])
      if (price <= stop) {
        outcome = 'stop'
        // Keep simulated breach price to reflect gap-through-stop slippage instead of optimistic clamping.
        break
      }
      if (price >= target) {
        outcome = 'target'
        price = target
        break
      }
    }
    if (outcome === 'target') hitTarget++
    else if (outcome === 'stop') hitStop++
    else neither++
    finalReturns[r] = (price / entry - 1) * 100
  }

  finalReturns.sort((a, b) => a - b)

  return {
    hitTargetPct: (hitTarget / runs) * 100,
    hitStopPct: (hitStop / runs) * 100,
    neitherPct: (neither / runs) * 100,
    medianReturnPct: quantile(finalReturns, 0.5),
    p5ReturnPct: quantile(finalReturns, 0.05),
  }
}
