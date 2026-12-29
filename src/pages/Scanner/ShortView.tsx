import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { factLine } from '@/ai/deepseek'
import { Explain } from '@/components/Explain'
import { Button } from '@/components/ui/button'
import { Badge, Card, CardTitle, Label, fieldClass } from '@/components/ui-bits'
import { IDX_LOT, positionSize } from '@/domain/portfolio'
import { useI18n } from '@/i18n'
import type { Backtest } from '@/market/backtest'
import { summarize } from '@/market/backtest'
import { COIN, fetchCryptoFrame, fetchCryptoHistory } from '@/market/binance'
import { loadCoinList } from '@/market/cryptoList'
import { fetchHistory, fetchHourly, IdxFetchError, type IdxError } from '@/market/idx'
import { to4h, toMonthly, toWeekly, type Bar } from '@/market/indicators'
import { LQ45 } from '@/market/lq45'
import { MOOD_DEFENSIVE } from '@/market/mood'
import { marketMood, marketMoodSeries, saveMood, type MarketMood } from '@/market/marketMood'
import { useGate } from '@/useGate'
import { firstProblem, gateNote } from '@/components/gateText'
import { localDate } from '@/domain/cashflow'

import type { RegimeExtras } from '@/market/cryptoRegime'
import { fetchRegimeExtras } from '@/market/cryptoRegimeData'
import { trackScan } from '@/market/signalTrack'
import { signalId } from '@/market/signalLog'
import { addDays, REVIEW_DAYS } from '@/domain/tradeMemory'
import { saveShortLog } from '@/market/scanLog'
import { clearShortCache, loadShort, type ShortData } from '@/market/shortData'
import {
  MAX_ATR_STOP,
  SHORT_RULES,
  shortBacktest,
  shortCheck,
  STYLES,
  SWING_BARS,
  TARGET_R,
  type ShortBacktestOptions,
  type ShortCheck,
  type ShortMarket,
  type ShortMarketRules,
  type ShortRuleId,
  type StyleId,
} from '@/market/shortSwing'
import { MARKET_SHORT, PAPER_CLASS, pricedInUsd, tradeMarketOfScan } from '@/domain/markets'
import { fetchUsHistory, fetchUsHourly, toUs4h, US_INDEX, US_SYMBOL } from '@/market/us'
import { DOW30 } from '@/market/usList'
import { href } from '@/routes'
import { useSettings } from '@/settings'
import { useStore } from '@/store'
import type { I18n } from '@/types'
import { ENV_KEY } from '@/useCryptoMarket'
import { useSummary } from '@/useSummary'
import { WatchButton } from '@/components/WatchButton'
import { useWatchlist, withWatched } from '@/watchlist'
import { dailyVol, stopInNoise } from '@/market/expectedRange'
import { idxIntelFacts, upcomingActions, type IdxIntel } from '@/market/idxIntel'
import { arbCheck } from '@/market/idxLimits'
import { rankMomentum, type MomentumRow } from '@/market/quant'
import { buildShortActionPlan, findShortTopPicks, quantFactLine } from '@/market/tradePlan'
import { ChartPanel } from './ChartPanel'
import { IdxIntelCard } from './IdxIntelCard'
import { ActionPlanBox, ScannerPlaybook } from './PlaybookCard'
import { QuantView } from './QuantView'
import { ArbNote, ExpectedRange } from './RiskNotes'
import { frameCache } from './frameCache'
import { MoodMeter, ScanGroups, ScanLayout, Stat } from './ScanParts'
import { MOOD_TONE, showCheck } from './scanDom'
import { groupScan, rulePips, type ScanGroup } from '@/view/scanGroups'

const primary = 'font-label text-xs uppercase shadow-[0_3px_0_var(--accent-deep)] active:translate-y-0.5 active:shadow-none'
const SCAN_CONCURRENCY = 4
const MIN_TRADES = 10
const RULES: Record<ShortMarket, ShortMarketRules> = SHORT_RULES
const INDEX: Record<ShortMarket, string> = { idx: '^JKSE', crypto: 'BTC', us: US_INDEX }
/** Ticker shape and an example, per market. */
const TICKER: Record<ShortMarket, { pattern: RegExp; example: string }> = { idx: { pattern: /^[A-Z]{4}$/, example: 'BBCA' }, crypto: { pattern: COIN, example: 'BTC' }, us: { pattern: US_SYMBOL, example: 'AAPL' } }
const badSymbolKey = (mk: ShortMarket) => (mk === 'crypto' ? 'scan.err.bad-coin' : mk === 'us' ? 'scan.err.bad-us' : 'scan.err.bad-symbol') as 'scan.err.bad-coin'

const usd = (f: I18n, n: number) => `$${n.toLocaleString(f.locale, n >= 1e4 ? { maximumFractionDigits: 0 } : { maximumSignificantDigits: 5 })}`
const priceOf = (mk: ShortMarket, f: I18n) => (n: number | undefined) => (n === undefined ? '—' : mk === 'idx' ? f.money(n) : usd(f, n))
const valueOf = (mk: ShortMarket, f: I18n, n: number) => (mk === 'idx' ? `${f.money(n / 1e9)} bn` : `$${n.toLocaleString(f.locale, { notation: 'compact', maximumFractionDigits: 1 })}`)
const errorOf = (e: unknown): IdxError => (e instanceof IdxFetchError ? e.code : 'fetch-failed')
const WIB_MS = 7 * 3600_000

interface Row {
  symbol: string
  data: ShortData
  check: ShortCheck
}
type ScanRow = Row | { symbol: string; error: IdxError }
const isRow = (r: ScanRow): r is Row => 'check' in r
interface Scan {
  rows: ScanRow[]
  running: boolean
  list: readonly string[]
  /** Size of the list before watched tickers were added. */
  base: number
  index?: Bar[]
  /** Crypto only: funding and dominance for mood v2. */
  extras?: RegimeExtras
}
const moodRows = (rows: readonly Row[]) => rows.map((r) => ({ symbol: r.symbol, bars: r.data.daily }))
// Kept outside React so scans survive page switches during a visit.
const lastScan: Partial<Record<string, Scan>> = {}

/** buy = every rule passes and the mood allows; paused = would buy but the mood is Defensive; wait = trend ok, no trigger yet. */
type Status = Extract<ScanGroup, 'buy' | 'paused' | 'wait' | 'none'>
const TREND_IDS: ShortRuleId[] = ['trend', 'stack', 'big']
function statusOf(c: ShortCheck, defensive: boolean): Status {
  if (c.signal) return defensive ? 'paused' : 'buy'
  return c.rules.filter((r) => TREND_IDS.includes(r.id)).every((r) => r.pass) ? 'wait' : 'none'
}

/** One market + holding time of the short-term scanner: mood, ticker check, scan and rules test. */
export function ShortView({ mk, styleId }: { mk: ShortMarket; styleId: StyleId }) {
  const { t } = useI18n()
  const style = STYLES[styleId]
  const rules = RULES[mk]
  const key = `${mk}:${styleId}`
  const cgKey = useSettings((s) => s.coingeckoKey) || ENV_KEY
  const [scan, setScanState] = useState(lastScan[key])
  const publish = (s: Scan) => setScanState((lastScan[key] = s))
  const [pick, setPick] = useState<string>()
  const watch = useWatchlist(mk).list

  const start = async () => {
    clearShortCache()
    frameCache.clear()
    const baseList = mk === 'idx' ? LQ45 : mk === 'us' ? DOW30 : (await loadCoinList(cgKey)).coins
    const list = withWatched(baseList, watch)
    const extras = mk === 'crypto' ? fetchRegimeExtras(baseList, cgKey) : undefined
    const base = baseList.length
    const rows: ScanRow[] = []
    let index: Bar[] | undefined
    publish({ rows, running: true, list, base })
    try {
      index = (await (mk === 'idx' ? fetchHistory(INDEX.idx) : mk === 'us' ? fetchUsHistory(INDEX.us) : fetchCryptoHistory(INDEX.crypto))).bars
    } catch {
      // Mood falls back to breadth only.
    }
    let next = 0
    const worker = async () => {
      while (next < list.length) {
        const symbol = list[next++]
        try {
          const data = await loadShort(mk, style, symbol)
          const check = shortCheck(data.daily, data.entry, style, rules)
          rows.push(check ? { symbol, data, check } : { symbol, error: 'not-found' })
        } catch (e) {
          rows.push({ symbol, error: errorOf(e) })
        }
        publish({ rows: [...rows], running: true, list, base, index })
      }
    }
    await Promise.all(Array.from({ length: SCAN_CONCURRENCY }, worker))
    const more = await extras
    publish({ rows: [...rows], running: false, list, base, index, extras: more })
    const ok = rows.filter(isRow)
    const mood = marketMood(mk, index, moodRows(ok), more)
    saveMood(mk, mood, localDate(Date.now()))
    const defensive = mood?.light === 'red'
    const all = ok.flatMap((r) => (r.check.signal && r.check.stop !== undefined && r.check.target !== undefined ? [{ symbol: r.symbol, time: r.check.time, entry: r.check.entry, stop: r.check.stop, target: r.check.target }] : []))
    // Saved for the Dashboard alert: buy signals only, none while the mood is Defensive.
    saveShortLog(mk, styleId, { scannedAt: Date.now(), signals: defensive ? [] : all })
    // Signal postmortem: all signals (paused ones flagged), followed up on the bars the rules trade on.
    trackScan(
      mk,
      styleId,
      all.map((x) => ({ ...x, market: mk, style: styleId, paused: defensive, mood: mood?.score })),
      ok.map((r) => ({ symbol: r.symbol, bars: r.data.entry })),
    )
  }

  useEffect(() => {
    if (!lastScan[key]) void start()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per mount; keyed by market + style
  }, [])

  const done = scan && !scan.running
  const ok = useMemo(() => (scan?.rows.filter(isRow) ?? []), [scan])
  const mood = useMemo(() => (done ? marketMood(mk, scan.index, moodRows(ok), scan.extras) : undefined), [done, scan, ok, mk])
  const series = useMemo(() => (done ? marketMoodSeries(mk, scan.index, moodRows(ok)) : undefined), [done, scan, ok, mk])
  const defensive = mood?.light === 'red'
  const skip = useMemo(() => (series ? (d: string) => (series.get(d) ?? 100) < MOOD_DEFENSIVE : undefined), [series])

  const choose = (s: string) => {
    setPick(s)
    showCheck()
  }
  const quantRows = useMemo(() => (done ? ok.map((r) => ({ symbol: r.symbol, name: r.data.name, bars: r.data.daily })) : []), [done, ok])
  const quantRanked = useMemo(() => rankMomentum(quantRows, mk), [quantRows, mk])
  const shortPicks = useMemo(() => findShortTopPicks(done ? ok : [], quantRanked, 10), [done, ok, quantRanked])
  const listName = mk === 'idx' ? 'LQ45' : mk === 'us' ? 'Dow 30' : `Top ${scan?.base ?? 50}`

  // Same order as the swing scanner: playbook, mood + setups + ticker check, quant ranker, then rules test.
  return (
    <>
      <ScannerPlaybook market={mk} style={styleId} mood={mood} picks={shortPicks} onPick={choose} />
      <ScanLayout
        mood={<MoodLine mk={mk} mood={mood} running={!!scan?.running} />}
        scan={<ScanTable mk={mk} styleId={styleId} scan={scan} defensive={defensive} onStart={() => void start()} onPick={choose} />}
        check={<Detail key={pick} mk={mk} styleId={styleId} symbol={pick} onPick={choose} defensive={defensive} skip={skip} rows={ok} quantRanked={quantRanked} />}
      />
      <QuantView market={mk} rows={quantRows} indexBars={scan?.index} listName={listName} onPick={choose} />
      <RulesTest mk={mk} styleId={styleId} rows={done ? ok : []} skip={skip} />
      <p className="px-1 text-xs text-text-muted">{t('short.note')}</p>
    </>
  )
}

function MoodLine({ mk, mood, running }: { mk: ShortMarket; mood?: MarketMood; running: boolean }) {
  const { t } = useI18n()
  return (
    <Card data-tone={mood ? MOOD_TONE[mood.light] : 'lime'}>
      <CardTitle icon="heart">{t('short.mood')}</CardTitle>
      {mood ? (
        <MoodMeter score={mood.score} light={mood.light}>
          <span className="text-text-muted">{t(mood.light === 'red' ? 'short.moodRed' : 'short.moodOk', { m: MARKET_SHORT[mk] })}</span>
        </MoodMeter>
      ) : (
        <p className="text-sm text-text-muted">{running ? t('short.moodWait') : '—'}</p>
      )}
    </Card>
  )
}

function ScanTable({ mk, styleId, scan, defensive, onStart, onPick }: { mk: ShortMarket; styleId: StyleId; scan?: Scan; defensive: boolean; onStart: () => void; onPick: (s: string) => void }) {
  const f = useI18n()
  const { t } = f
  const price = priceOf(mk, f)
  const rows = (scan?.rows.filter(isRow) ?? []).map((r) => ({ ...r, score: r.check.score, status: statusOf(r.check, defensive) }))
  const failed = scan?.rows.filter((r) => !isRow(r)) ?? []
  const missing = failed.find((r) => 'error' in r && r.error === 'idx-missing')
  const buys = rows.filter((r) => r.status === 'buy').length
  const listName = mk === 'idx' ? 'LQ45' : mk === 'us' ? 'Dow 30' : `Top ${scan?.base ?? 50}`
  const watched = useWatchlist(mk).list

  return (
    <Card data-tone="purple">
      <CardTitle icon="star" aside={scan && t('scan.progress', { n: scan.rows.length, total: scan.list.length })}>
        {t('short.scanTitle', { u: listName, s: t(`short.style.${styleId}`) })}
      </CardTitle>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <Button onClick={onStart} disabled={scan?.running} className={primary}>
          {scan?.running ? t('scan.loading') : t('short.rescan')}
        </Button>
        {scan && !scan.running && <span className="text-sm">{defensive ? t('short.buysDefensive', { n: rows.filter((r) => r.status === 'paused').length }) : t('short.buys', { n: buys })}</span>}
      </div>
      {missing && <p className="mb-2 text-sm text-down">{t('scan.err.idx-missing')}</p>}
      {rows.length > 0 && (
        <ScanGroups
          groups={groupScan(rows, (r) => r.status).map((g) => ({
            group: g.group,
            rows: g.rows.map((r) => ({
              symbol: r.symbol,
              score: r.check.score,
              total: r.check.rules.length,
              pips: rulePips(r.check.rules),
              price: price(r.check.entry),
              badge: r.check.trigger ? <Badge tone={r.status === 'buy' ? 'paper' : 'neutral'}>{t(`short.trigger.${r.check.trigger}`)}</Badge> : undefined,
              levels: r.check.stop !== undefined ? `${t('scan.stop')} ${price(r.check.stop)} · ${t('short.col.target')} ${price(r.check.target)}` : '',
              watched: watched.includes(r.symbol),
            })),
          }))}
          title={(g) => (g === 'buy' || g === 'paused' || g === 'wait' ? t(`short.group.${g}`) : t(`scan.group.${g}`))}
          empty={t('short.noneToday')}
          onPick={onPick}
        />
      )}
      {!missing && failed.length > 0 && <p className="mt-2 text-xs text-text-muted">{t('scan.failed', { list: failed.map((r) => r.symbol).join(', ') })}</p>}
      <p className="mt-3 text-xs text-text-muted">
        {t('short.tableNote')} {watched.length > 0 && t('watch.inScan', { s: watched.join(', ') })}
      </p>
    </Card>
  )
}

type Load = { status: 'idle' } | { status: 'loading' } | { status: 'error'; error: IdxError } | { status: 'done'; row: Row }

/** One ticker: the checklist, levels, its own backtest, the chart and a paper trade. Opened from the table or the input. */
function Detail({
  mk,
  styleId,
  symbol,
  onPick,
  defensive,
  skip,
  rows,
  quantRanked,
}: {
  mk: ShortMarket
  styleId: StyleId
  symbol?: string
  onPick: (s: string) => void
  defensive: boolean
  skip?: (d: string) => boolean
  rows: Row[]
  quantRanked: readonly MomentumRow[]
}) {
  const f = useI18n()
  const { t } = f
  const style = STYLES[styleId]
  const rules = RULES[mk]
  const fromScan = rows.find((r) => r.symbol === symbol)
  const [load, setLoad] = useState<Load>(fromScan ? { status: 'done', row: fromScan } : { status: 'idle' })
  const [input, setInput] = useState(symbol ?? '')
  const pattern = TICKER[mk].pattern

  useEffect(() => {
    if (!symbol || fromScan) return
    setLoad({ status: 'loading' })
    loadShort(mk, style, symbol)
      .then((data) => {
        const check = shortCheck(data.daily, data.entry, style, rules)
        setLoad(check ? { status: 'done', row: { symbol, data, check } } : { status: 'error', error: 'not-found' })
      })
      .catch((e: unknown) => setLoad({ status: 'error', error: errorOf(e) }))
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by symbol
  }, [])

  const submit = (e: FormEvent) => {
    e.preventDefault()
    const s = input.trim().toUpperCase()
    if (pattern.test(s)) onPick(s)
  }

  return (
    <Card data-tone="blue">
      <CardTitle icon="chartUp">{t('short.check')}</CardTitle>
      <form onSubmit={submit} className="mb-4 flex flex-wrap gap-2">
        <input
          value={input}
          onChange={(e) => setInput(e.target.value.toUpperCase())}
          placeholder={TICKER[mk].example}
          aria-label={t('scan.ticker')}
          className={`${fieldClass} max-w-32 font-mono uppercase`}
        />
        <Button type="submit" disabled={load.status === 'loading'} className={primary}>
          {load.status === 'loading' ? t('scan.loading') : t('scan.run')}
        </Button>
      </form>
      {load.status === 'idle' && <p className="text-sm text-text-muted">{t('short.pickHint')}</p>}
      {load.status === 'error' && <p className="text-sm text-down">{t(load.error === 'bad-symbol' ? badSymbolKey(mk) : `scan.err.${load.error}`)}</p>}
      {load.status === 'done' && <Result mk={mk} styleId={styleId} row={load.row} defensive={defensive} skip={skip} quantRanked={quantRanked} />}
    </Card>
  )
}

function Result({
  mk,
  styleId,
  row,
  defensive,
  skip,
  quantRanked,
}: {
  mk: ShortMarket
  styleId: StyleId
  row: Row
  defensive: boolean
  skip?: (d: string) => boolean
  quantRanked: readonly MomentumRow[]
}) {
  const f = useI18n()
  const { t, num, day } = f
  const style = STYLES[styleId]
  const rules = RULES[mk]
  const c = row.check
  const price = priceOf(mk, f)
  const pct = (x: number) => `${num(x * 100, 1)}%`
  const when = (time: string) => {
    if (time.length <= 10) return day(time)
    const wib = new Date(Date.parse(time) + WIB_MS).toISOString()
    return `${day(wib.slice(0, 10))} ${wib.slice(11, 16)} WIB`
  }
  const bt = useMemo(() => shortBacktest(row.data.daily, row.data.entry, style, rules, { skip }), [row, style, rules, skip])
  const months = Math.max(1, Math.round((Date.parse(row.data.entry.at(-1)!.time) - Date.parse(row.data.entry[0].time)) / (30.44 * 864e5)))
  const frame = style.entryFrame === '4h' ? '4H' : '1D'
  const status = statusOf(c, defensive)

  const detail: Record<ShortRuleId, string> = {
    trend: c.trendMa !== undefined && c.dailyClose !== undefined ? `${price(c.dailyClose)} vs MA${style.trendMa} ${price(c.trendMa)}` : t('rule.short'),
    stack: c.fastMa !== undefined && c.slowMa !== undefined ? `MA${style.fastMa} ${price(c.fastMa)} · MA${style.slowMa} ${price(c.slowMa)}` : t('rule.short'),
    big: c.bigMa !== undefined && c.dailyClose !== undefined ? `${price(c.dailyClose)} vs MA200 ${price(c.bigMa)}` : t('rule.short'),
    trigger: c.trigger ? t(`short.trigger.${c.trigger}.d`, { f: frame, n: SWING_BARS }) : t('short.trigger.none', { f: frame }),
    liquidity: c.avgValue !== undefined ? t('rule.liquidity.d', { v: valueOf(mk, f, c.avgValue), min: valueOf(mk, f, rules.minValue) }) : t('rule.short'),
    reach:
      c.target !== undefined && c.expectedMove !== undefined
        ? t('short.rule.reach.d', { t: pct((c.target - c.entry) / c.entry), m: pct(c.expectedMove), d: style.holdDays[mk] })
        : t('rule.short'),
  }
  const timeStop = new Date(Date.parse(c.time.length <= 10 ? `${c.time}T00:00:00Z` : c.time))
  timeStop.setUTCDate(timeStop.getUTCDate() + (mk === 'crypto' ? style.holdDays.crypto : Math.round(style.holdDays[mk] * 1.4)))
  const levels = useMemo(() => ({ stop: c.stop, targets: c.target !== undefined ? [{ price: c.target, title: `${TARGET_R}R` }] : [] }), [c])
  const lastDay = row.data.daily.at(-1)?.time ?? c.time.slice(0, 10)
  const [intel, setIntel] = useState<IdxIntel | null>(null)
  const quantIdx = quantRanked.findIndex((x) => x.symbol === row.symbol)
  const quantRow = quantIdx >= 0 ? quantRanked[quantIdx] : undefined
  const sigma = useMemo(() => dailyVol(row.data.daily), [row.data.daily])
  const plan = useMemo(
    () =>
      buildShortActionPlan({
        check: c,
        isIdx: mk === 'idx',
        defensive,
        quantRank: quantRow ? quantIdx + 1 : undefined,
        quantTotal: quantRow ? quantRanked.length : undefined,
        quantScore: quantRow?.score,
        upcomingActionsCount: mk === 'idx' && intel ? upcomingActions(intel, lastDay).length : 0,
        arbBeyond: mk === 'idx' && c.stop !== undefined ? arbCheck(c.entry, c.stop, lastDay).beyond : false,
        stopTooTight: sigma !== undefined && c.stop !== undefined ? stopInNoise(c.entry, c.stop, sigma) : false,
      }),
    [c, defensive, quantRow, quantIdx, quantRanked.length, mk, intel, lastDay, sigma],
  )

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <span className="font-display text-4xl leading-none">{row.symbol}</span>
            <WatchButton market={mk} symbol={row.symbol} />
          </div>
          <div className="text-sm text-text-muted">
            {row.data.name ? `${row.data.name} · ` : ''}
            {price(c.close)} · {t('short.lastBar', { f: frame, d: when(c.time) })}
          </div>
        </div>
        <div className="text-right">
          <Label>{t('scan.score')}</Label>
          <div className="font-display text-5xl leading-none">
            {c.score}/{c.rules.length}
          </div>
          <Badge tone={status === 'buy' ? 'paper' : status === 'paused' ? 'warn' : 'neutral'}>{t(`short.status.${status}`)}</Badge>
        </div>
      </div>

      <ActionPlanBox plan={plan} price={price} supportLabel={c.ema !== undefined ? 'Support (EMA20)' : `Support (MA${style.trendMa})`} />

      <ul className="flex flex-col gap-1">
        {c.rules.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center gap-x-3 rounded-lg bg-surface-2 px-3 py-2 text-sm">
            <span className={`w-14 shrink-0 font-label text-[11px] uppercase ${r.pass ? 'text-up' : r.pass === false ? 'text-down' : 'text-text-muted'}`}>
              {r.pass ? `✓ ${t('rule.pass')}` : r.pass === false ? `✗ ${t('rule.fail')}` : `? ${t('rule.unknown')}`}
            </span>
            <span className="flex-1">{t(`short.rule.${r.id}`, { n: style.trendMa, a: style.fastMa, b: style.slowMa, f: frame })}</span>
            <span className="w-full pl-[4.25rem] font-mono text-xs text-text-muted sm:w-auto sm:pl-0">{detail[r.id]}</span>
          </li>
        ))}
      </ul>

      <div className="grid grid-cols-2 gap-2">
        <Stat label={t('short.col.entry')} value={price(c.entry)} note={t('short.entryNote', { f: frame })} />
        <Stat label={t('scan.stop')} value={price(c.stop)} note={c.risk !== undefined ? `−${pct(c.risk / c.entry)} · ${t('short.stopRule', { n: SWING_BARS, k: MAX_ATR_STOP, f: frame })}` : undefined} />
        <Stat label={t('short.col.target')} value={price(c.target)} note={c.target !== undefined ? `+${pct((c.target - c.entry) / c.entry)}` : undefined} />
        <Stat label={t('scan.timeStop')} value={day(timeStop.toISOString().slice(0, 10))} note={t(`short.hold.${mk}`, { n: style.holdDays[mk] })} />
      </div>

      {mk === 'idx' && <ArbNote entry={c.entry} stop={c.stop} price={(n) => price(n)} />}
      {mk === 'idx' && <IdxIntelCard symbol={row.symbol} onLoaded={setIntel} />}
      <ExpectedRange daily={row.data.daily} horizons={[style.holdDays[mk]]} price={(n) => price(n)} entry={c.entry} stop={c.stop} />
      <div className="flex flex-col items-stretch gap-3 rounded-md bg-surface-2 px-3 py-2 sm:flex-row sm:items-start sm:gap-4">
        <div className="flex-1">
          <Label>{t('short.bt.title', { m: months })}</Label>
          {bt.trades.length === 0 ? (
            <p className="text-sm">{t('bt.none')}</p>
          ) : (
            <p className="font-mono text-sm">{t('bt.summary', { n: bt.trades.length, win: num(bt.winRate!), r: `${bt.avgR! >= 0 ? '+' : '−'}${num(Math.abs(bt.avgR!), 2)}` })}</p>
          )}
          <p className="text-xs text-text-muted">
            {bt.trades.length > 0 && bt.trades.length < MIN_TRADES && `${t('bt.small')} `}
            {t('short.bt.rules', { b: pct(rules.fees.buy), s: pct(rules.fees.sell) })}
          </p>
        </div>
        <PaperTrade mk={mk} styleId={styleId} row={row} defensive={defensive} />
      </div>
      <Explain
        title={`${row.symbol}${row.data.name ? ` (${row.data.name})` : ''} ${mk === 'crypto' ? 'crypto' : `${MARKET_SHORT[mk]} stock`} short-term setup check (hold up to ${style.holdDays[mk]} days), ${c.score}/${c.rules.length} rules pass, status: ${status}, last ${frame} bar ${when(c.time)}`}
        facts={[
          ...c.rules.map((r) => factLine(r.pass, t(`short.rule.${r.id}`, { n: style.trendMa, a: style.fastMa, b: style.slowMa, f: frame }), detail[r.id])),
          `${t('short.col.entry')}: ${price(c.entry)} · ${t('scan.stop')}: ${price(c.stop)}${c.risk !== undefined ? ` (−${pct(c.risk / c.entry)})` : ''} · ${t('short.col.target')}: ${price(c.target)}${c.target !== undefined ? ` (+${pct((c.target - c.entry) / c.entry)})` : ''}`,
          `${t('scan.timeStop')}: ${day(timeStop.toISOString().slice(0, 10))}`,
          `${t('short.bt.title', { m: months })}: ${
            bt.trades.length === 0
              ? t('bt.none')
              : `${t('bt.summary', { n: bt.trades.length, win: num(bt.winRate!), r: `${bt.avgR! >= 0 ? '+' : '−'}${num(Math.abs(bt.avgR!), 2)}` })}${bt.trades.length < MIN_TRADES ? ` ${t('bt.small')}` : ''}`
          } (${t('short.bt.rules', { b: pct(rules.fees.buy), s: pct(rules.fees.sell) })})`,
          ...(quantRow ? [quantFactLine(quantIdx + 1, quantRanked.length, quantRow)] : []),
          ...(mk === 'idx' && intel ? idxIntelFacts(intel, lastDay) : []),
        ]}
      />

      <ShortChart mk={mk} styleId={styleId} row={row} levels={levels} />
    </div>
  )
}

function ShortChart({ mk, styleId, row, levels }: { mk: ShortMarket; styleId: StyleId; row: Row; levels: { stop?: number; targets: { price: number; title: string }[] } }) {
  const style = STYLES[styleId]
  const f = useI18n()
  const last = row.data.daily.at(-1)?.time ?? ''
  const cacheKey = `short:${mk}:${row.symbol}:${last}`
  // The 4H bars are already loaded for the rules: hand them to the chart instead of fetching again.
  if (style.entryFrame === '4h' && !frameCache.has(`${cacheKey}:4h`)) frameCache.set(`${cacheKey}:4h`, row.data.entry)
  const loadFrame = (tf: '1h' | '4h' | '1w' | '1M') =>
    mk === 'crypto'
      ? fetchCryptoFrame(row.symbol, tf)
      : mk === 'us' && (tf === '1h' || tf === '4h')
        ? fetchUsHourly(row.symbol).then((b) => (tf === '4h' ? toUs4h(b) : b))
        : tf === '1h'
        ? fetchHourly(row.symbol)
        : tf === '4h'
          ? fetchHourly(row.symbol).then(to4h)
          : Promise.resolve(tf === '1w' ? toWeekly(row.data.daily) : toMonthly(row.data.daily))
  return (
    <ChartPanel
      symbol={row.symbol}
      daily={row.data.daily}
      levels={levels}
      step={RULES[mk].step(row.check.close)}
      price={priceOf(mk, f)}
      loadFrame={loadFrame}
      cacheKey={cacheKey}
      initialTf={style.entryFrame}
      levelsNote="short.levelsNote"
    />
  )
}

function PaperTrade({ mk, styleId, row, defensive }: { mk: ShortMarket; styleId: StyleId; row: Row; defensive: boolean }) {
  const f = useI18n()
  const { t, num, qty } = f
  const { netWorth } = useSummary()
  const tradeLimit = useSettings((s) => s.tradeLimit)
  const usdIdr = useSettings((s) => s.usdIdr)
  const addHolding = useStore((s) => s.addHolding)
  const addTransaction = useStore((s) => s.addTransaction)
  const c = row.check
  // USD-priced (crypto in USDT, US stocks): net worth is in rupiah, so convert the capital first. IDX trades in lots.
  const crypto = pricedInUsd(mk)
  const capital = crypto ? (usdIdr ? netWorth / usdIdr : 0) : netWorth
  const units = c.stop !== undefined ? positionSize({ capital, riskPct: tradeLimit, entry: c.entry, stop: c.stop, lot: crypto ? undefined : IDX_LOT }) : 0
  const runGate = useGate()
  const addJournal = useStore((s) => s.addJournal)
  const gate = runGate({ paper: true, assetClass: PAPER_CLASS[mk], currency: crypto ? 'USD' : 'IDR', entry: c.entry, stop: c.stop, units })
  const why = !c.signal
    ? t('short.paper.noSignal')
    : defensive
      ? t('paper.defensive')
      : crypto && !usdIdr
        ? t('paper.needFx')
        : units === 0
          ? t('paper.tooSmall')
          : gate.decision !== 'go'
            ? firstProblem(gate, f)
            : undefined
  const p = priceOf(mk, f)(c.entry)

  const add = () => {
    const now = new Date().toISOString()
    const id = addHolding({
      assetClass: PAPER_CLASS[mk],
      group: 'trading',
      symbol: row.symbol,
      name: row.data.name,
      platform: 'Paper',
      currency: crypto ? 'USD' : 'IDR',
      paper: true,
      stop: c.stop,
      target: c.target,
      manualPrice: c.close,
      manualPriceAt: now,
      note: t('short.paperNote', { s: t(`short.style.${styleId}`), score: c.score, total: c.rules.length, n: STYLES[styleId].holdDays[mk] }),
      setup: styleId,
      signalId: signalId({ market: mk, style: styleId, symbol: row.symbol, time: c.time }),
      reviewBy: addDays(now.slice(0, 10), REVIEW_DAYS[styleId]),
      gate: gate.decision,
    })
    addJournal({ date: localDate(Date.now()), tag: 'entry', text: gateNote(gate, f), holdingId: id })
    addTransaction({ holdingId: id, type: 'buy', date: now, quantity: units, price: c.entry, fee: 0 })
    location.hash = href(tradeMarketOfScan(mk), { view: 'holdings' })
  }

  return (
    <div className="flex flex-col gap-1 sm:max-w-64">
      <Button onClick={add} disabled={!!why} className={primary}>
        {t('paper.button')}
      </Button>
      <span className="text-xs text-text-muted">
        {why ?? (crypto ? t('paper.sizeCoin', { q: qty(units), s: row.symbol, p, risk: tradeLimit }) : t('paper.size', { lots: num(units / IDX_LOT), p, risk: tradeLimit }))}
      </span>
    </div>
  )
}

const VARIANT_IDS = ['live', 'pullback', 'breakout', 'macd', 'target15', 'noReach', 'noMood', 'noFees'] as const
type VariantId = (typeof VARIANT_IDS)[number]
const VARIANTS: Record<VariantId, (skip?: (d: string) => boolean) => ShortBacktestOptions> = {
  live: (skip) => ({ skip }),
  pullback: (skip) => ({ skip, triggers: ['pullback'] }),
  breakout: (skip) => ({ skip, triggers: ['breakout'] }),
  macd: (skip) => ({ skip, macd: true }),
  target15: (skip) => ({ skip, targetR: 1.5 }),
  noReach: (skip) => ({ skip, reach: false }),
  noMood: () => ({}),
  noFees: (skip) => ({ skip, fees: false }),
}
const lastTest: Partial<Record<string, { id: VariantId; bt: Backtest }[]>> = {}

/** Every variant replayed over every scanned ticker, trades pooled, after fees. */
function RulesTest({ mk, styleId, rows, skip }: { mk: ShortMarket; styleId: StyleId; rows: Row[]; skip?: (d: string) => boolean }) {
  const { t, num } = useI18n()
  const key = `${mk}:${styleId}`
  const [result, setResult] = useState(lastTest[key])
  const [progress, setProgress] = useState<number>()
  const signed = (x: number | undefined, d = 2) => (x === undefined ? '—' : `${x >= 0 ? '+' : '−'}${num(Math.abs(x), d)}`)

  const run = async () => {
    const trades = Object.fromEntries(VARIANT_IDS.map((id) => [id, [] as Backtest['trades']])) as Record<VariantId, Backtest['trades']>
    for (const [k, r] of rows.entries()) {
      setProgress(k)
      await new Promise((ok) => setTimeout(ok, 0)) // let the progress paint
      for (const id of VARIANT_IDS) trades[id].push(...shortBacktest(r.data.daily, r.data.entry, STYLES[styleId], RULES[mk], VARIANTS[id](skip)).trades)
    }
    const res = VARIANT_IDS.map((id) => ({ id, bt: summarize(trades[id]) }))
    setResult((lastTest[key] = res))
    setProgress(undefined)
  }

  return (
    <Card data-tone="teal">
      <CardTitle icon="chest" aside={result && t('short.rt.sub', { n: rows.length })}>
        {t('rt.title')}
      </CardTitle>
      <Button onClick={() => void run()} disabled={!rows.length || progress !== undefined} className={primary}>
        {progress !== undefined ? t('rt.running', { n: progress, total: rows.length }) : t('short.rt.run')}
      </Button>
      {!rows.length && <p className="mt-2 text-xs text-text-muted">{t('rt.needScan')}</p>}
      {result && (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-surface-2 text-left">
              <tr>
                {(['rt.col.settings', 'rt.col.trades', 'rt.col.win', 'rt.col.avgR', 'rt.col.totalR', 'rt.col.streak'] as const).map((k) => (
                  <th key={k} className="px-2 py-1.5 font-label text-[11px] font-normal whitespace-nowrap text-text-muted uppercase">
                    {t(k)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {result.map(({ id, bt }) => (
                <tr key={id} className={id === 'live' ? 'bg-accent-soft' : undefined}>
                  <td className="px-2 py-1.5">
                    {t(`short.rt.${id}`)} {id === 'live' && <Badge tone="paper">{t('rt.current')}</Badge>}
                  </td>
                  <td className="px-2 py-1.5 font-mono">{bt.trades.length}</td>
                  <td className="px-2 py-1.5 font-mono">{bt.winRate === undefined ? '—' : `${num(bt.winRate)}%`}</td>
                  <td className={`px-2 py-1.5 font-mono ${bt.avgR !== undefined && bt.avgR > 0 ? 'text-up' : bt.avgR !== undefined && bt.avgR < 0 ? 'text-down' : ''}`}>{signed(bt.avgR)}R</td>
                  <td className="px-2 py-1.5 font-mono">{signed(bt.totalR, 1)}R</td>
                  <td className="px-2 py-1.5 font-mono">{bt.worstStreak}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-3 text-xs text-text-muted">{t('short.rt.note')}</p>
    </Card>
  )
}
