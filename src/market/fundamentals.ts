// Long-term (fundamentals) check: three parts scored 0–5 by fixed thresholds. Pure; numbers come from idx (Yahoo), never from AI.
import { roundIdxTick } from './idxLimits'

/** Every input the score reads. null = the data source didn't report it. Percentages are in percent (15 = 15%). */
export interface FundamentalInput {
  price: number | null
  marketCap: number | null
  roePct: number | null
  netMarginPct: number | null
  debtToEquity: number | null
  /** Years in a row with a cash dividend (idx `stocks dividends`). */
  dividendYears: number | null
  earningsGrowthPct: number | null
  pe: number | null
  pb: number | null
  peg: number | null
  dividendYieldPct: number | null
  targetMean: number | null
  totalDebt: number | null
  totalCash: number | null
  beta: number | null
  high52: number | null
  low52: number | null
  currentRatio: number | null
}

// Thresholds (NOTES.md "Long-term check").
export const MIN_ROE_PCT = 15
export const MIN_NET_MARGIN_PCT = 10
export const MAX_DEBT_TO_EQUITY = 1
export const MIN_DIVIDEND_YEARS = 5
export const MIN_EARNINGS_GROWTH_PCT = 0
export const MAX_PE = 15
export const MAX_PB = 2
export const MAX_PEG = 1
export const MIN_DIVIDEND_YIELD_PCT = 3
export const MIN_TARGET_UPSIDE_PCT = 15
export const MAX_BETA = 1
/** 52-week high over 52-week low, minus 1, in percent. */
export const MAX_SWING_52W_PCT = 60
export const MIN_CURRENT_RATIO = 1.5
export const MIN_MARKET_CAP = 10e12
/** US (USD): $1 bn, about the same size class as Rp10 tn. */
export const MIN_MARKET_CAP_USD = 1e9

export type PartId = 'quality' | 'value' | 'risk'
export type MetricId =
  | 'roe'
  | 'netMargin'
  | 'debtToEquity'
  | 'dividendYears'
  | 'earningsGrowth'
  | 'pe'
  | 'pb'
  | 'peg'
  | 'dividendYield'
  | 'targetUpside'
  | 'netCash'
  | 'beta'
  | 'swing52w'
  | 'currentRatio'
  | 'marketCap'

export interface Metric {
  id: MetricId
  /** The number tested (null = unknown). */
  value: number | null
  /** The threshold it is tested against. */
  limit: number
  /** null = unknown: counts as not passed, never as a pass. */
  pass: boolean | null
}
export interface Part {
  id: PartId
  /** Metrics passed, 0–5. */
  score: number
  /** Metrics with data, 0–5. */
  known: number
  metrics: Metric[]
}
export interface FundamentalScore {
  parts: Part[]
  /** Sum of the three parts, 0–15. */
  total: number
  known: number
}

const ok = (n: number | null) => n !== null && Number.isFinite(n)
const pct = (a: number | null, b: number | null) => (ok(a) && ok(b) && b! > 0 ? (a! / b! - 1) * 100 : null)

type Test = (v: number) => boolean
const atLeast = (limit: number): [number, Test] => [limit, (v) => v >= limit]
const atMost = (limit: number): [number, Test] => [limit, (v) => v <= limit]
/** For ratios that mean nothing when negative (loss-making P/E, PEG). */
const positiveAtMost = (limit: number): [number, Test] => [limit, (v) => v > 0 && v <= limit]

function metric(id: MetricId, value: number | null, [limit, test]: [number, Test]): Metric {
  return { id, value: ok(value) ? value : null, limit, pass: ok(value) ? test(value!) : null }
}

function part(id: PartId, metrics: Metric[]): Part {
  return { id, metrics, score: metrics.filter((m) => m.pass).length, known: metrics.filter((m) => m.pass !== null).length }
}

/**
 * minMarketCap: in the input's currency (IDX rupiah by default; US passes MIN_MARKET_CAP_USD).
 * sector: when 'Financial Services', bank-inapplicable ratios (debtToEquity, currentRatio) are treated as unknown (N/A) instead of failed.
 */
export function scoreFundamentals(
  f: FundamentalInput,
  { minMarketCap = MIN_MARKET_CAP, sector }: { minMarketCap?: number; sector?: string } = {},
): FundamentalScore {
  const isBank = sector?.toLowerCase().includes('financial') ?? false
  const netCash = ok(f.totalCash) && ok(f.totalDebt) ? f.totalCash! - f.totalDebt! : null
  const parts = [
    part('quality', [
      metric('roe', f.roePct, atLeast(MIN_ROE_PCT)),
      metric('netMargin', f.netMarginPct, atLeast(MIN_NET_MARGIN_PCT)),
      metric('debtToEquity', isBank ? null : f.debtToEquity, atMost(MAX_DEBT_TO_EQUITY)),
      metric('dividendYears', f.dividendYears, atLeast(MIN_DIVIDEND_YEARS)),
      metric('earningsGrowth', f.earningsGrowthPct, [MIN_EARNINGS_GROWTH_PCT, (v) => v > MIN_EARNINGS_GROWTH_PCT]),
    ]),
    part('value', [
      metric('pe', f.pe, positiveAtMost(MAX_PE)),
      metric('pb', f.pb, positiveAtMost(MAX_PB)),
      metric('peg', f.peg, positiveAtMost(MAX_PEG)),
      metric('dividendYield', f.dividendYieldPct, atLeast(MIN_DIVIDEND_YIELD_PCT)),
      metric('targetUpside', pct(f.targetMean, f.price), atLeast(MIN_TARGET_UPSIDE_PCT)),
    ]),
    // Risk: 5 = low risk.
    part('risk', [
      metric('netCash', netCash, atLeast(0)),
      metric('beta', f.beta, atMost(MAX_BETA)),
      metric('swing52w', pct(f.high52, f.low52), atMost(MAX_SWING_52W_PCT)),
      metric('currentRatio', isBank ? null : f.currentRatio, atLeast(MIN_CURRENT_RATIO)),
      metric('marketCap', f.marketCap, atLeast(minMarketCap)),
    ]),
  ]
  return { parts, total: parts.reduce((s, p) => s + p.score, 0), known: parts.reduce((s, p) => s + p.known, 0) }
}

export type LongTermStatus = 'buy' | 'hold' | 'sell'
export interface LongTermPlan {
  fairValue: number
  basis: 'conservative' | 'analyst' | 'fundamentals'
  analystValue?: number
  fundamentalValue?: number
  buyRange: { low: number; high: number }
  sellRange: { low: number; high: number }
  /** Positive = trading below fair value (discount); negative = trading above fair value (premium). */
  marginOfSafetyPct?: number
  status?: LongTermStatus
  idxTickRounded: boolean
}

const median = (nums: number[]) => {
  const s = [...nums].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n))

/**
 * Pure: estimates Fair Value using the Conservative Blend — the lower of Analyst Mean Target and
 * Fundamentals (IDX: median of 15× EPS, 2× Book Value, 3% dividend yield; US: growth-adjusted 12–25× EPS).
 * Derives Best Buy Range (70%–85% of Fair Value = 15–30% MoS) and Best Sell/Trim Range (100%–115%).
 */
export function longTermValuePlan(f: FundamentalInput, { isIdx = false }: { isIdx?: boolean } = {}): LongTermPlan | null {
  const rawAnalyst = ok(f.targetMean) && f.targetMean! > 0 ? f.targetMean! : null

  let rawFundamental: number | null = null
  if (ok(f.price) && f.price! > 0) {
    if (isIdx) {
      const anchors: number[] = []
      if (ok(f.pe) && f.pe! > 0) anchors.push((f.price! / f.pe!) * MAX_PE)
      if (ok(f.pb) && f.pb! > 0) anchors.push((f.price! / f.pb!) * MAX_PB)
      if (ok(f.dividendYieldPct) && f.dividendYieldPct! > 0) anchors.push((f.price! * (f.dividendYieldPct! / 100)) / (MIN_DIVIDEND_YIELD_PCT / 100))
      if (anchors.length) rawFundamental = median(anchors)
    } else if (ok(f.pe) && f.pe! > 0) {
      // Guard against single-quarter cyclical earnings spikes (>40% or negative) inflating US fairPe.
      const g = ok(f.earningsGrowthPct) ? f.earningsGrowthPct! : null
      const fairPe = g !== null && g > 0 && g <= 40 ? clamp(g, 12, 25) : 18
      rawFundamental = (f.price! / f.pe!) * fairPe
    } else {
      const anchors: number[] = []
      if (ok(f.pb) && f.pb! > 0) anchors.push((f.price! / f.pb!) * MAX_PB)
      if (ok(f.dividendYieldPct) && f.dividendYieldPct! > 0) anchors.push((f.price! * (f.dividendYieldPct! / 100)) / (MIN_DIVIDEND_YIELD_PCT / 100))
      if (anchors.length) rawFundamental = median(anchors)
    }
  }

  let fairValue: number | null = null
  let basis: LongTermPlan['basis'] = 'conservative'
  if (rawAnalyst !== null && rawFundamental !== null) {
    fairValue = Math.min(rawAnalyst, rawFundamental)
    basis = 'conservative'
  } else if (rawAnalyst !== null) {
    fairValue = rawAnalyst
    basis = 'analyst'
  } else if (rawFundamental !== null) {
    fairValue = rawFundamental
    basis = 'fundamentals'
  }

  if (fairValue === null || !Number.isFinite(fairValue) || fairValue <= 0) return null

  const fmt = (n: number, dir: 'down' | 'nearest' = 'nearest') => (isIdx ? roundIdxTick(n, dir) : Math.round(n * 100) / 100)
  const fv = fmt(fairValue, 'nearest')
  const buyRange = { low: fmt(fairValue * 0.7, 'down'), high: fmt(fairValue * 0.85, 'down') }
  const sellRange = { low: fv, high: fmt(fairValue * 1.15, 'nearest') }

  let marginOfSafetyPct: number | undefined
  let status: LongTermStatus | undefined
  if (ok(f.price) && f.price! > 0) {
    marginOfSafetyPct = ((fairValue - f.price!) / fairValue) * 100
    status = f.price! <= buyRange.high ? 'buy' : f.price! >= sellRange.low ? 'sell' : 'hold'
  }

  return {
    fairValue: fv,
    basis,
    analystValue: rawAnalyst !== null ? fmt(rawAnalyst, 'nearest') : undefined,
    fundamentalValue: rawFundamental !== null ? fmt(rawFundamental, 'nearest') : undefined,
    buyRange,
    sellRange,
    marginOfSafetyPct,
    status,
    idxTickRounded: isIdx,
  }
}
