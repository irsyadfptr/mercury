import { describe, expect, it } from 'vitest'
import type { Check } from './indicators'
import type { MomentumRow } from './quant'
import type { ShortCheck } from './shortSwing'
import { buildActionPlan, buildShortActionPlan, findShortTopPicks, findTopPicks, holdingZones, quantFactLine } from './tradePlan'

const makeCheck = (overrides: Partial<Check> = {}): Check => ({
  score: 5,
  rules: [
    { id: 'weeklyTrend', pass: true },
    { id: 'ma50over200', pass: true },
    { id: 'closeOverMa50', pass: true },
    { id: 'macdCross', pass: true },
    { id: 'liquidity', pass: true },
  ],
  close: 1020,
  entry: 1020,
  avgValue: 1e10,
  buyZone: { low: 1000, high: 1060 },
  refZone: { low: 1000, high: 1060 },
  zone: 'in',
  stop: 960,
  risk: 60,
  target2: 1140,
  target3: 1200,
  ...overrides,
})

const makeQuant = (symbol: string, score: number, trendOk = true): MomentumRow => ({
  symbol,
  close: 1000,
  ret1m: 5,
  ret3m: 15,
  ret6m: 25,
  vol60: 20,
  trendOk,
  score,
  percentile: 90,
})

describe('findTopPicks', () => {
  it('separates top-N quant leaders into in-zone A+ picks and extended pullback watches', () => {
    const quant = [makeQuant('BBCA', 1.2, true), makeQuant('BMRI', 1.0, true), makeQuant('TLKM', 0.8, false), makeQuant('ASII', -0.2, true)]
    const scans = [
      { symbol: 'BBCA', check: makeCheck({ zone: 'in' }) },
      { symbol: 'BMRI', check: makeCheck({ zone: 'extended' }) },
      { symbol: 'TLKM', check: makeCheck({ zone: 'in' }) },
      { symbol: 'ASII', check: makeCheck({ zone: 'in' }) },
    ]
    const { aPlus, watchPullback } = findTopPicks(scans, quant, 10)
    expect(aPlus.map((p) => [p.symbol, p.rank])).toEqual([['BBCA', 1]])
    expect(watchPullback.map((p) => [p.symbol, p.rank])).toEqual([['BMRI', 2]])
  })
})

describe('buildActionPlan', () => {
  it('returns buy when all pass, in zone, not defensive, and no upcoming action veto', () => {
    const plan = buildActionPlan({ check: makeCheck(), quantRank: 2, quantTotal: 45, quantScore: 1.1 })
    expect(plan.verdict).toBe('buy')
    expect(plan.topQuant).toBe(true)
    expect(plan.support).toBe(1000)
    expect(plan.riskPct).toBeCloseTo((60 / 1020) * 100, 4)
    expect(plan.vetoes).toEqual([])
  })

  it('returns skip when market mood is defensive or trend fails', () => {
    expect(buildActionPlan({ check: makeCheck(), defensive: true }).verdict).toBe('skip')
    expect(buildActionPlan({ check: makeCheck({ zone: 'none', score: 2 }) }).verdict).toBe('skip')
  })

  it('returns wait when extended, missing a trigger, or upcoming corporate action exists', () => {
    expect(buildActionPlan({ check: makeCheck({ zone: 'extended' }) }).verdict).toBe('wait')
    expect(buildActionPlan({ check: makeCheck({ score: 4 }) }).verdict).toBe('wait')
    const withAction = buildActionPlan({ check: makeCheck(), upcomingActionsCount: 1, arbBeyond: true, stopTooTight: true })
    expect(withAction.verdict).toBe('wait')
    expect(withAction.vetoes).toEqual(['upcomingAction', 'arbBeyond', 'stopInNoise'])
  })
})

describe('quantFactLine', () => {
  it('formats a readable AI summary line', () => {
    const line = quantFactLine(3, 45, makeQuant('BBCA', 1.25, true))
    expect(line).toContain('#3/45')
    expect(line).toContain('score 1.25')
    expect(line).toContain('trend OK')
  })
})

const makeShort = (overrides: Partial<ShortCheck> = {}): ShortCheck => ({
  score: 6,
  rules: [
    { id: 'trend', pass: true },
    { id: 'stack', pass: true },
    { id: 'big', pass: true },
    { id: 'trigger', pass: true },
    { id: 'liquidity', pass: true },
    { id: 'reach', pass: true },
  ],
  signal: true,
  trigger: 'pullback',
  time: '2026-12-28',
  close: 1020,
  entry: 1020,
  stop: 980,
  risk: 40,
  target: 1100,
  trendMa: 1000,
  ...overrides,
})

describe('short-term trade plan helpers', () => {
  it('intersects top quant leaders with short-term signals and waiting-trigger setups', () => {
    const quant = [makeQuant('BBCA', 1.3, true), makeQuant('BMRI', 0.9, true)]
    const scans = [
      { symbol: 'BBCA', check: makeShort({ signal: true }) },
      { symbol: 'BMRI', check: makeShort({ signal: false, trigger: undefined, score: 5 }) },
    ]
    const { aPlus, watchPullback } = findShortTopPicks(scans, quant, 10)
    expect(aPlus.map((p) => p.symbol)).toEqual(['BBCA'])
    expect(watchPullback.map((p) => p.symbol)).toEqual(['BMRI'])
  })

  it('builds short-term action plan verdicts cleanly and anchors buy range to EMA/ATR (not current price)', () => {
    const buy = buildShortActionPlan({ check: makeShort({ close: 1120, entry: 1120, ema: 1000, atr: 25 }) })
    expect(buy.verdict).toBe('buy')
    expect(buy.buyRange).toEqual({ low: 1000, high: 1025 }) // independent of extended 1120 price
    expect(buildShortActionPlan({ check: makeShort(), defensive: true }).verdict).toBe('skip')
    expect(buildShortActionPlan({ check: makeShort({ signal: false, score: 5 }) }).verdict).toBe('wait')
    expect(buildShortActionPlan({ check: makeShort(), upcomingActionsCount: 1 }).verdict).toBe('wait')
  })

  it('rounds IDX buy/sell/stop ranges to fraksi harga ticks', () => {
    const plan = buildActionPlan({
      check: makeCheck({ ma50: 8514, atr: 112, buyZone: { low: 8514, high: 8738 }, entry: 8612, stop: 8113, risk: 499, target2: 9610, target3: 10109 }),
      isIdx: true,
    })
    expect(plan.idxTickRounded).toBe(true)
    expect(plan.buyRange).toEqual({ low: 8500, high: 8750 })
    expect(plan.stop).toBe(8100)
    expect(plan.sellRange).toEqual({ low: 9600, high: 10100 })
  })

  it('computes open holding 2R-3R sell range and live status', () => {
    const tp = holdingZones({ avgCost: 1000, price: 1125, stop: 940, isIdx: true })
    expect(tp.sellRange).toEqual({ low: 1120, high: 1180 })
    expect(tp.status).toBe('takeProfit')

    const near = holdingZones({ avgCost: 1000, price: 950, stop: 940, isIdx: true })
    expect(near.status).toBe('nearStop')

    const cut = holdingZones({ avgCost: 1000, price: 935, stop: 940, isIdx: true })
    expect(cut.status).toBe('cut')
  })
})
