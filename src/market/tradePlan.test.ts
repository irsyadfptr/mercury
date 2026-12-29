import { describe, expect, it } from 'vitest'
import type { Check } from './indicators'
import type { MomentumRow } from './quant'
import { buildActionPlan, findTopPicks, quantFactLine } from './tradePlan'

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
