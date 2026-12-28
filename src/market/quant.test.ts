import { describe, expect, it } from 'vitest'
import type { Bar } from './indicators'
import { backtestMomentumPortfolio, monteCarloSetup, rankMomentum, type QuantTicker } from './quant'

function makeBars(closes: readonly number[], startDate = '2024-01-01'): Bar[] {
  const start = Date.parse(`${startDate}T00:00:00Z`)
  return closes.map((c, i) => {
    const time = new Date(start + i * 86_400_000).toISOString().slice(0, 10)
    return {
      time,
      open: c,
      high: c * 1.01,
      low: c * 0.99,
      close: c,
      volume: 1_000_000,
    }
  })
}

function geometricCloses(n: number, start: number, dailyGrowth: number, wobble = 0): number[] {
  const out: number[] = []
  let price = start
  for (let i = 0; i < n; i++) {
    const noise = wobble ? (i % 2 === 0 ? 1 + wobble : 1 - wobble) : 1
    out.push(price * noise)
    price *= 1 + dailyGrowth
  }
  return out
}

describe('rankMomentum', () => {
  it('ranks tickers descending by risk-adjusted score and computes 0-100 percentiles', () => {
    const fast = makeBars(geometricCloses(220, 100, 0.003, 0.002))
    const steady = makeBars(geometricCloses(220, 100, 0.0015, 0.001))
    const falling = makeBars(geometricCloses(220, 100, -0.002, 0.002))
    const shortHistory = makeBars(geometricCloses(60, 100, 0.005))

    const rows = rankMomentum(
      [
        { symbol: 'FALL', bars: falling },
        { symbol: 'FAST', name: 'Fast Co', bars: fast },
        { symbol: 'SHORT', bars: shortHistory },
        { symbol: 'MID', bars: steady },
      ],
      'idx',
    )

    expect(rows.map((r) => r.symbol)).toEqual(['FAST', 'MID', 'FALL'])
    expect(rows[0].percentile).toBe(100)
    expect(rows[1].percentile).toBe(50)
    expect(rows[2].percentile).toBe(0)
    expect(rows[0].trendOk).toBe(true)
    expect(rows[2].trendOk).toBe(false)
    expect(rows[0].score).toBeGreaterThan(rows[1].score)
    expect(rows[1].score).toBeGreaterThan(rows[2].score)
    expect(rows[0].ret6m).toBeGreaterThan(rows[0].ret3m)
    expect(rows[0].ret3m).toBeGreaterThan(rows[0].ret1m)
  })

  it('uses sqrt(365) volatility annualization for crypto vs sqrt(252) for idx/us', () => {
    const bars = makeBars(geometricCloses(150, 100, 0.001, 0.01))
    const idxRow = rankMomentum([{ symbol: 'A', bars }], 'idx')[0]
    const usRow = rankMomentum([{ symbol: 'A', bars }], 'us')[0]
    const cryptoRow = rankMomentum([{ symbol: 'A', bars }], 'crypto')[0]

    expect(idxRow.vol60).toBeCloseTo(usRow.vol60, 6)
    expect(cryptoRow.vol60 / idxRow.vol60).toBeCloseTo(Math.sqrt(365 / 252), 5)
    expect(idxRow.percentile).toBe(100)
  })
})

describe('backtestMomentumPortfolio', () => {
  it('runs a monthly rebalance backtest with positive return, splits, and benchmark', () => {
    const n = 360
    const tickers: QuantTicker[] = [
      { symbol: 'AAA', bars: makeBars(geometricCloses(n, 100, 0.0025, 0.003)) },
      { symbol: 'BBB', bars: makeBars(geometricCloses(n, 100, 0.0015, 0.002)) },
      { symbol: 'CCC', bars: makeBars(geometricCloses(n, 100, -0.001, 0.004)) },
    ]
    const indexBars = makeBars(geometricCloses(n, 1000, 0.0008, 0.002))

    const res = backtestMomentumPortfolio(tickers, {
      market: 'idx',
      topN: 2,
      weighting: 'equal',
      indexBars,
      feeBuy: 0.0015,
      feeSell: 0.0025,
    })

    expect(res.rebalances).toBeGreaterThanOrEqual(10)
    expect(res.totalReturnPct).toBeGreaterThan(0)
    expect(res.cagrPct).toBeGreaterThan(0)
    expect(res.sharpe).toBeGreaterThan(0)
    expect(res.winMonthsPct).toBeGreaterThan(50)
    expect(res.inSample.cagrPct).toBeGreaterThan(0)
    expect(res.outOfSample.cagrPct).toBeGreaterThan(0)
    expect(res.benchmark).toBeDefined()
    expect(res.benchmark!.cagrPct).toBeGreaterThan(0)
    expect(res.cagrPct).toBeGreaterThan(res.benchmark!.cagrPct)
  })

  it('has zero lookahead: future crash after a date does not alter earlier equity curve', () => {
    const n = 300
    const baseA = geometricCloses(n, 100, 0.002, 0.002)
    const baseB = geometricCloses(n, 100, 0.001, 0.002)
    const crashedA = baseA.map((c, i) => (i >= 240 ? c * 0.4 : c))

    const resBase = backtestMomentumPortfolio(
      [
        { symbol: 'A', bars: makeBars(baseA) },
        { symbol: 'B', bars: makeBars(baseB) },
      ],
      { market: 'us', topN: 1, feeBuy: 0, feeSell: 0 },
    )
    const resCrashed = backtestMomentumPortfolio(
      [
        { symbol: 'A', bars: makeBars(crashedA) },
        { symbol: 'B', bars: makeBars(baseB) },
      ],
      { market: 'us', topN: 1, feeBuy: 0, feeSell: 0 },
    )

    const cutoffDate = makeBars(baseA)[239].time
    const beforeBase = resBase.equityCurve.filter((p) => p.time <= cutoffDate)
    const beforeCrashed = resCrashed.equityCurve.filter((p) => p.time <= cutoffDate)

    expect(beforeBase.length).toBeGreaterThan(50)
    expect(beforeCrashed).toEqual(beforeBase)
  })

  it('holds cash when skipDefensive is enabled during a bearish market mood', () => {
    const n = 320
    // Index and universe falling sharply -> mood < MOOD_DEFENSIVE (35)
    const indexBars = makeBars(geometricCloses(n, 1000, -0.003, 0.005))
    const tickers: QuantTicker[] = [
      { symbol: 'BULL', bars: makeBars(geometricCloses(n, 100, 0.002, 0.002)) },
      { symbol: 'BEAR1', bars: makeBars(geometricCloses(n, 100, -0.003, 0.002)) },
      { symbol: 'BEAR2', bars: makeBars(geometricCloses(n, 100, -0.003, 0.002)) },
      { symbol: 'BEAR3', bars: makeBars(geometricCloses(n, 100, -0.003, 0.002)) },
    ]

    const withoutFilter = backtestMomentumPortfolio(tickers, {
      market: 'idx',
      topN: 1,
      skipDefensive: false,
      indexBars,
      feeBuy: 0,
      feeSell: 0,
    })
    const withFilter = backtestMomentumPortfolio(tickers, {
      market: 'idx',
      topN: 1,
      skipDefensive: true,
      indexBars,
      feeBuy: 0,
      feeSell: 0,
    })

    // Without defensive filter it buys BULL and makes money; with filter it sits in cash (0% return).
    expect(withoutFilter.totalReturnPct).toBeGreaterThan(20)
    expect(withFilter.totalReturnPct).toBeCloseTo(0, 5)
  })

  it('supports inverse-volatility weighting', () => {
    const n = 260
    const lowVol = makeBars(geometricCloses(n, 100, 0.0015, 0.001))
    const highVol = makeBars(geometricCloses(n, 100, 0.0025, 0.03))
    const res = backtestMomentumPortfolio(
      [
        { symbol: 'LOWV', bars: lowVol },
        { symbol: 'HIGHV', bars: highVol },
      ],
      { market: 'crypto', topN: 2, weighting: 'invVol' },
    )
    expect(res.rebalances).toBeGreaterThan(0)
    expect(Number.isFinite(res.sharpe)).toBe(true)
    expect(Number.isFinite(res.sortino)).toBe(true)
  })
})

describe('monteCarloSetup', () => {
  it('is deterministic and probabilities sum to 100%', () => {
    const bars = makeBars(geometricCloses(180, 100, 0.001, 0.015))
    const a = monteCarloSetup(bars, 100, 92, 116, 30, 1000)
    const b = monteCarloSetup(bars, 100, 92, 116, 30, 1000)

    expect(a).toEqual(b)
    expect(a.hitTargetPct + a.hitStopPct + a.neitherPct).toBeCloseTo(100, 6)
    expect(a.p5ReturnPct).toBeLessThanOrEqual(a.medianReturnPct)
  })

  it('reflects strong uptrend vs downtrend return distributions', () => {
    const upBars = makeBars(geometricCloses(120, 100, 0.006, 0.002))
    const downBars = makeBars(geometricCloses(120, 100, -0.006, 0.002))

    const up = monteCarloSetup(upBars, 100, 90, 115, 40, 500)
    const down = monteCarloSetup(downBars, 100, 90, 115, 40, 500)

    expect(up.hitTargetPct).toBeGreaterThan(90)
    expect(down.hitStopPct).toBeGreaterThan(90)
    expect(up.medianReturnPct).toBeGreaterThan(down.medianReturnPct)
  })
})
