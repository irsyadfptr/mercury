// Pure trade-plan and playbook helpers: intersects Quant leaders with Scanner buy zones,
// and summarizes deterministic Support / Entry / Stop / Targets + Veto checks for a ticker.
import type { Check } from './indicators'
import { roundIdxTick } from './idxLimits'
import type { MomentumRow } from './quant'
import type { ShortCheck, ShortRuleId } from './shortSwing'

export interface TopPick {
  symbol: string
  rank: number
  score: number
  zone: Check['zone']
  allPass: boolean
}

/**
 * Pure: finds the intersection of Top-N Quant Momentum leaders (trendOk, positive score)
 * with the Scanner's current setup location.
 * - `aPlus`: top-N quant leader currently inside the Buy Zone (all rules pass or trend passes + in zone)
 * - `watchPullback`: top-N quant leader that is Extended (wait for pullback toward MA50 support)
 */
export function findTopPicks(
  scanRows: readonly { symbol: string; check: Check }[],
  quantRows: readonly MomentumRow[],
  topN = 10,
): { aPlus: TopPick[]; watchPullback: TopPick[] } {
  const bySymbol = new Map(scanRows.map((r) => [r.symbol, r.check]))
  const aPlus: TopPick[] = []
  const watchPullback: TopPick[] = []

  for (let i = 0; i < Math.min(topN, quantRows.length); i++) {
    const q = quantRows[i]
    if (!q.trendOk || q.score <= 0) continue
    const check = bySymbol.get(q.symbol)
    if (!check) continue
    const pick: TopPick = {
      symbol: q.symbol,
      rank: i + 1,
      score: q.score,
      zone: check.zone,
      allPass: check.score === check.rules.length,
    }
    if (check.zone === 'in') aPlus.push(pick)
    else if (check.zone === 'extended') watchPullback.push(pick)
  }
  return { aPlus, watchPullback }
}

const SHORT_TREND_IDS: readonly ShortRuleId[] = ['trend', 'stack', 'big']

/**
 * Pure: intersects Top-N Quant Momentum leaders with short-term (≤ 1 month / ≤ 1 week) scanner setups.
 * - `aPlus`: top-N quant leader with an active buy signal (`check.signal`).
 * - `watchPullback`: top-N quant leader whose daily trend rules pass, waiting for a pullback/breakout trigger.
 */
export function findShortTopPicks(
  scanRows: readonly { symbol: string; check: ShortCheck }[],
  quantRows: readonly MomentumRow[],
  topN = 10,
): { aPlus: TopPick[]; watchPullback: TopPick[] } {
  const bySymbol = new Map(scanRows.map((r) => [r.symbol, r.check]))
  const aPlus: TopPick[] = []
  const watchPullback: TopPick[] = []

  for (let i = 0; i < Math.min(topN, quantRows.length); i++) {
    const q = quantRows[i]
    if (!q.trendOk || q.score <= 0) continue
    const check = bySymbol.get(q.symbol)
    if (!check) continue
    const trendPass = check.rules.filter((r) => SHORT_TREND_IDS.includes(r.id)).every((r) => r.pass)
    const pick: TopPick = {
      symbol: q.symbol,
      rank: i + 1,
      score: q.score,
      zone: check.signal ? 'in' : trendPass ? 'extended' : 'none',
      allPass: check.signal,
    }
    if (check.signal) aPlus.push(pick)
    else if (trendPass) watchPullback.push(pick)
  }
  return { aPlus, watchPullback }
}

export type PlanVerdict = 'buy' | 'wait' | 'skip'
export type PlanVeto = 'defensive' | 'upcomingAction' | 'arbBeyond' | 'stopInNoise'

export interface ActionPlan {
  verdict: PlanVerdict
  support?: number
  buyRange?: { low: number; high: number }
  sellRange?: { low: number; high: number }
  buyZone?: { low: number; high: number }
  entry: number
  stop?: number
  target2?: number
  target3?: number
  riskPct?: number
  quantRank?: number
  quantTotal?: number
  quantScore?: number
  topQuant: boolean
  idxTickRounded: boolean
  vetoes: PlanVeto[]
}

export interface ActionPlanInput {
  check: Check
  isIdx?: boolean
  defensive?: boolean
  quantRank?: number
  quantTotal?: number
  quantScore?: number
  upcomingActionsCount?: number
  arbBeyond?: boolean
  stopTooTight?: boolean
}

const fmtPx = (n: number | undefined, isIdx: boolean, dir: 'down' | 'up' | 'nearest' = 'nearest') =>
  n === undefined ? undefined : isIdx ? roundIdxTick(n, dir) : n

/**
 * Pure: deterministic action plan for a single ticker check.
 * - Best Buy Range: pullback to support (aligned with indicators.ts buyZone / refZone: MA50 to MA50 + 2× ATR).
 * - Best Sell Range: 2R to 3R profit zone from entry.
 * - On IDX (`isIdx: true`), prices round to official IDX fraksi harga tick sizes.
 */
export function buildActionPlan(input: ActionPlanInput): ActionPlan {
  const { check, isIdx = false, defensive, quantRank, quantTotal, quantScore, upcomingActionsCount = 0, arbBeyond, stopTooTight } = input
  const vetoes: PlanVeto[] = []
  if (defensive) vetoes.push('defensive')
  if (upcomingActionsCount > 0) vetoes.push('upcomingAction')
  if (arbBeyond) vetoes.push('arbBeyond')
  if (stopTooTight) vetoes.push('stopInNoise')

  const allPass = check.score === check.rules.length
  const topQuant = quantRank !== undefined && quantRank <= 10 && (quantScore ?? 0) > 0

  let verdict: PlanVerdict
  if (defensive || check.zone === 'none') {
    verdict = 'skip'
  } else if (check.zone === 'in' && allPass && upcomingActionsCount === 0) {
    verdict = 'buy'
  } else {
    verdict = 'wait'
  }

  // Align swing buyRange with indicators.ts buyZone/refZone (MA50 to MA50 + 2x ATR) so verdict & buyRange never contradict.
  const rawBuy = check.buyZone ?? check.refZone
  const buyRange = rawBuy ? { low: fmtPx(rawBuy.low, isIdx, 'down')!, high: fmtPx(rawBuy.high, isIdx, 'nearest')! } : undefined

  const entry = fmtPx(check.entry, isIdx, 'nearest')!
  const stop = fmtPx(check.stop, isIdx, 'down')
  const rawSellLow = check.target2 ?? (check.risk !== undefined && check.risk > 0 ? check.entry + 2 * check.risk : undefined)
  const rawSellHigh = check.target3 ?? (check.risk !== undefined && check.risk > 0 ? check.entry + 3 * check.risk : rawSellLow)
  const target2 = fmtPx(rawSellLow, isIdx, 'nearest')
  const target3 = fmtPx(rawSellHigh, isIdx, 'nearest')
  const sellRange = target2 !== undefined ? { low: target2, high: target3 ?? target2 } : undefined

  return {
    verdict,
    support: fmtPx(check.ma50 ?? check.refZone?.low, isIdx, 'down'),
    buyRange,
    sellRange,
    buyZone: buyRange,
    entry,
    stop,
    target2,
    target3,
    riskPct: stop !== undefined && entry > 0 ? ((entry - stop) / entry) * 100 : undefined,
    quantRank,
    quantTotal,
    quantScore,
    topQuant,
    idxTickRounded: isIdx,
    vetoes,
  }
}

export interface ShortActionPlanInput {
  check: ShortCheck
  isIdx?: boolean
  defensive?: boolean
  quantRank?: number
  quantTotal?: number
  quantScore?: number
  upcomingActionsCount?: number
  arbBeyond?: boolean
  stopTooTight?: boolean
}

/** Pure: deterministic action plan for a short-term (≤ 1 month / ≤ 1 week) ticker check. */
export function buildShortActionPlan(input: ShortActionPlanInput): ActionPlan {
  const { check, isIdx = false, defensive, quantRank, quantTotal, quantScore, upcomingActionsCount = 0, arbBeyond, stopTooTight } = input
  const vetoes: PlanVeto[] = []
  if (defensive) vetoes.push('defensive')
  if (upcomingActionsCount > 0) vetoes.push('upcomingAction')
  if (arbBeyond) vetoes.push('arbBeyond')
  if (stopTooTight) vetoes.push('stopInNoise')

  const trendPass = check.rules.filter((r) => SHORT_TREND_IDS.includes(r.id)).every((r) => r.pass)
  const topQuant = quantRank !== undefined && quantRank <= 10 && (quantScore ?? 0) > 0

  let verdict: PlanVerdict
  if (defensive || (!check.signal && !trendPass)) {
    verdict = 'skip'
  } else if (check.signal && upcomingActionsCount === 0) {
    verdict = 'buy'
  } else {
    verdict = 'wait'
  }

  const entry = fmtPx(check.entry, isIdx, 'nearest')!
  const stop = fmtPx(check.stop, isIdx, 'down')
  const support = fmtPx(check.ema ?? check.trendMa, isIdx, 'down')
  // Anchor Best Buy Range strictly to support (EMA20 / trend MA) + 1x ATR, never chasing current price.
  const rawBase = check.ema ?? check.trendMa
  const buyRange =
    rawBase !== undefined
      ? {
          low: fmtPx(rawBase, isIdx, 'down')!,
          high: fmtPx(check.atr !== undefined ? rawBase + check.atr : rawBase * 1.02, isIdx, 'nearest')!,
        }
      : undefined
  const rawSellLow = check.target ?? (check.risk !== undefined && check.risk > 0 ? check.entry + 2 * check.risk : undefined)
  const rawSellHigh = check.risk !== undefined && check.risk > 0 ? check.entry + 3 * check.risk : rawSellLow
  const target2 = fmtPx(rawSellLow, isIdx, 'nearest')
  const target3 = fmtPx(rawSellHigh, isIdx, 'nearest')
  const sellRange = target2 !== undefined ? { low: target2, high: target3 ?? target2 } : undefined

  return {
    verdict,
    support,
    buyRange,
    sellRange,
    buyZone: buyRange,
    entry,
    stop,
    target2,
    target3,
    riskPct: stop !== undefined && entry > 0 ? ((entry - stop) / entry) * 100 : undefined,
    quantRank,
    quantTotal,
    quantScore,
    topQuant,
    idxTickRounded: isIdx,
    vetoes,
  }
}

export type HoldingZoneStatus = 'takeProfit' | 'nearStop' | 'cut' | 'hold'
export interface HoldingZones {
  sellRange?: { low: number; high: number }
  stop?: number
  status: HoldingZoneStatus
}

/**
 * Pure: computes Best Sell Range (2R–3R from avgCost & stop) and live action status for an open Portfolio trade.
 * On IDX (`isIdx: true`), levels round to official IDX fraksi harga tick sizes.
 */
export function holdingZones(p: { avgCost: number; price: number; stop?: number; target?: number; isIdx?: boolean }): HoldingZones {
  const { avgCost, price, stop, target, isIdx = false } = p
  const stopPx = fmtPx(stop, isIdx, 'down')
  if (stop !== undefined && stop > 0 && stop < avgCost) {
    const risk = avgCost - stop
    const low = fmtPx(avgCost + 2 * risk, isIdx, 'nearest')!
    const high = fmtPx(avgCost + 3 * risk, isIdx, 'nearest')!
    let status: HoldingZoneStatus = 'hold'
    if (price <= stopPx!) status = 'cut'
    else if (price <= stopPx! + 0.25 * risk) status = 'nearStop'
    else if (price >= low) status = 'takeProfit'
    return { sellRange: { low, high }, stop: stopPx, status }
  }
  if (target !== undefined && target > avgCost) {
    const t = fmtPx(target, isIdx, 'nearest')!
    return { sellRange: { low: t, high: t }, stop: stopPx, status: price >= t ? 'takeProfit' : 'hold' }
  }
  return { stop: stopPx, status: stopPx !== undefined && price <= stopPx ? 'cut' : 'hold' }
}

/** Concise English fact line about a ticker's Quant Momentum standing for DeepSeek AI Explain. */
export function quantFactLine(rank: number, total: number, row: MomentumRow): string {
  const fmt = (n: number) => `${n >= 0 ? '+' : ''}${n.toFixed(1)}%`
  return `Quant Momentum: #${rank}/${total} (score ${row.score.toFixed(2)}, 3M ${fmt(row.ret3m)}, 6M ${fmt(row.ret6m)}, 60d vol ${row.vol60.toFixed(1)}%, trend ${row.trendOk ? 'OK' : 'weak'})`
}
