// Pure trade-plan and playbook helpers: intersects Quant leaders with Scanner buy zones,
// and summarizes deterministic Support / Entry / Stop / Targets + Veto checks for a ticker.
import type { Check } from './indicators'
import type { MomentumRow } from './quant'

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

export type PlanVerdict = 'buy' | 'wait' | 'skip'
export type PlanVeto = 'defensive' | 'upcomingAction' | 'arbBeyond' | 'stopInNoise'

export interface ActionPlan {
  verdict: PlanVerdict
  support?: number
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
  vetoes: PlanVeto[]
}

export interface ActionPlanInput {
  check: Check
  defensive?: boolean
  quantRank?: number
  quantTotal?: number
  quantScore?: number
  upcomingActionsCount?: number
  arbBeyond?: boolean
  stopTooTight?: boolean
}

/**
 * Pure: deterministic action plan for a single ticker check.
 * - `skip`: Defensive market mood, or trend/location rules fail (`zone === 'none'`).
 * - `wait`: Trend is healthy, but price is Extended above buy zone, or missing MACD/liquidity trigger, or an upcoming corporate action veto exists.
 * - `buy`: Market not Defensive, all checklist rules pass, price is inside the Buy Zone, and no upcoming corporate action veto.
 */
export function buildActionPlan(input: ActionPlanInput): ActionPlan {
  const { check, defensive, quantRank, quantTotal, quantScore, upcomingActionsCount = 0, arbBeyond, stopTooTight } = input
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

  return {
    verdict,
    support: check.refZone?.low,
    buyZone: check.buyZone ?? check.refZone,
    entry: check.entry,
    stop: check.stop,
    target2: check.target2,
    target3: check.target3,
    riskPct: check.risk !== undefined && check.entry > 0 ? (check.risk / check.entry) * 100 : undefined,
    quantRank,
    quantTotal,
    quantScore,
    topQuant,
    vetoes,
  }
}

/** Concise English fact line about a ticker's Quant Momentum standing for DeepSeek AI Explain. */
export function quantFactLine(rank: number, total: number, row: MomentumRow): string {
  const fmt = (n: number) => `${n >= 0 ? '+' : ''}${n.toFixed(1)}%`
  return `Quant Momentum: #${rank}/${total} (score ${row.score.toFixed(2)}, 3M ${fmt(row.ret3m)}, 6M ${fmt(row.ret6m)}, 60d vol ${row.vol60.toFixed(1)}%, trend ${row.trendOk ? 'OK' : 'weak'})`
}
