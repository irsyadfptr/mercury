import { useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Badge, Card, CardTitle, Label, PixelTabs, TonePanel } from '@/components/ui-bits'
import { useI18n } from '@/i18n'
import type { Bar } from '@/market/indicators'
import {
  backtestMomentumPortfolio,
  rankMomentum,
  type PortfolioBacktestResult,
  type SplitMetrics,
} from '@/market/quant'
import type { ScanMarket } from '@/market/scanLog'

export interface QuantViewProps {
  market: ScanMarket
  rows: readonly { symbol: string; name?: string; bars: Bar[] }[]
  indexBars?: readonly Bar[]
  listName: string
  onPick?: (symbol: string) => void
}

type TopNOption = '3' | '5' | '10'
type WeightOption = 'equal' | 'invVol'

const COPY = {
  en: {
    rankTitle: 'Momentum ranker',
    rankAside: 'Top 15 · risk-adjusted',
    rankEmpty: 'Run a scan with at least 6 months of daily history to rank momentum.',
    colRank: '#',
    colTicker: 'Ticker',
    colScore: 'Score',
    col3m: '3M',
    col6m: '6M',
    colVol: '60D Vol',
    colTrend: 'Trend',
    trendUp: 'UP',
    trendWeak: 'WEAK',
    btTitle: 'Portfolio rebalance backtest',
    btAside: 'Monthly · zero lookahead',
    topN: 'Top N',
    weighting: 'Weighting',
    equal: 'Equal',
    invVol: 'Inv-Vol',
    defensive: 'Hold 100% cash when market mood is Defensive',
    run: 'Run backtest',
    prompt: 'Pick your portfolio rules and press Run backtest to simulate monthly rebalancing.',
    noData: 'Not enough shared history to run the portfolio backtest.',
    strategy: 'Strategy',
    benchmark: 'Benchmark',
    cagr: 'CAGR',
    sharpe: 'Sharpe',
    sortino: 'Sortino',
    maxDd: 'Max DD',
    winMonths: 'Win months',
    rebalances: 'Rebalances',
    turnover: 'Avg turnover',
    inSample: 'In-sample (60%)',
    outOfSample: 'Out-of-sample (40%)',
    staleNote: 'Settings changed — click Run backtest to refresh.',
  },
  id: {
    rankTitle: 'Peringkat momentum',
    rankAside: '15 teratas · risiko disesuaikan',
    rankEmpty: 'Jalankan scan dengan minimal 6 bulan riwayat harian untuk menghitung peringkat momentum.',
    colRank: '#',
    colTicker: 'Emiten',
    colScore: 'Skor',
    col3m: '3B',
    col6m: '6B',
    colVol: 'Vol 60H',
    colTrend: 'Tren',
    trendUp: 'NAIK',
    trendWeak: 'LEMAH',
    btTitle: 'Backtest rebalancing portofolio',
    btAside: 'Bulanan · tanpa lookahead',
    topN: 'Top N',
    weighting: 'Pembobotan',
    equal: 'Sama rata',
    invVol: 'Inv-Vol',
    defensive: 'Tahan 100% kas saat mood pasar Defensif',
    run: 'Jalankan backtest',
    prompt: 'Pilih aturan portofolio lalu tekan Jalankan backtest untuk simulasi rebalancing bulanan.',
    noData: 'Riwayat gabungan belum cukup untuk menjalankan backtest portofolio.',
    strategy: 'Strategi',
    benchmark: 'Acuan',
    cagr: 'CAGR',
    sharpe: 'Sharpe',
    sortino: 'Sortino',
    maxDd: 'Max DD',
    winMonths: 'Bulan untung',
    rebalances: 'Rebalance',
    turnover: 'Turnover rata-rata',
    inSample: 'In-sample (60%)',
    outOfSample: 'Out-of-sample (40%)',
    staleNote: 'Pengaturan berubah — klik Jalankan backtest untuk memperbarui.',
  },
} as const

const primaryBtn =
  'font-label text-xs uppercase shadow-[0_3px_0_var(--accent-deep)] active:translate-y-0.5 active:shadow-none'

const TOP_N_OPTS: readonly { id: TopNOption; label: string }[] = [
  { id: '3', label: 'Top 3' },
  { id: '5', label: 'Top 5' },
  { id: '10', label: 'Top 10' },
]

export function QuantView({ market, rows, indexBars, listName, onPick }: QuantViewProps) {
  const { lang, num } = useI18n()
  const copy = COPY[lang]

  const [topN, setTopN] = useState<TopNOption>('5')
  const [weighting, setWeighting] = useState<WeightOption>('equal')
  const [skipDefensive, setSkipDefensive] = useState(true)

  const contextKey = `${market}:${listName}:${rows.length}:${indexBars?.length ?? 0}`
  const paramsKey = `${contextKey}:${topN}:${weighting}:${skipDefensive}`

  const [btState, setBtState] = useState<{
    contextKey: string
    paramsKey: string
    result: PortfolioBacktestResult
  } | null>(null)

  const ranked = useMemo(() => rankMomentum(rows, market).slice(0, 15), [rows, market])

  const weightOpts = useMemo(
    () =>
      [
        { id: 'equal', label: copy.equal },
        { id: 'invVol', label: copy.invVol },
      ] as const,
    [copy.equal, copy.invVol],
  )

  const runBacktest = () => {
    const result = backtestMomentumPortfolio(rows, {
      market,
      topN: Number(topN),
      weighting,
      skipDefensive,
      indexBars,
    })
    setBtState({ contextKey, paramsKey, result })
  }

  const activeResult = btState?.contextKey === contextKey ? btState.result : undefined
  const isStale = btState?.contextKey === contextKey && btState.paramsKey !== paramsKey

  const fmtSignedPct = (v: number) => `${v >= 0 ? '+' : '−'}${num(Math.abs(v), 1)}%`
  const fmtDd = (v: number) => `−${num(Math.abs(v), 1)}%`

  return (
    <div className="flex flex-col gap-4">
      <Card data-tone="teal">
        <CardTitle icon="chartUp" aside={`${listName} · ${copy.rankAside}`}>
          {copy.rankTitle}
        </CardTitle>
        {ranked.length === 0 ? (
          <p className="rounded-lg border-2 border-dashed border-border px-3 py-3 text-sm text-text-muted">
            {copy.rankEmpty}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="border-b border-border text-left">
                  <th className="py-2 pr-2 font-label text-[11px] text-text-muted uppercase">{copy.colRank}</th>
                  <th className="py-2 pr-3 font-label text-[11px] text-text-muted uppercase">{copy.colTicker}</th>
                  <th className="py-2 pr-3 text-right font-label text-[11px] text-text-muted uppercase">
                    {copy.colScore}
                  </th>
                  <th className="py-2 pr-3 text-right font-label text-[11px] text-text-muted uppercase">
                    {copy.col3m}
                  </th>
                  <th className="py-2 pr-3 text-right font-label text-[11px] text-text-muted uppercase">
                    {copy.col6m}
                  </th>
                  <th className="py-2 pr-3 text-right font-label text-[11px] text-text-muted uppercase">
                    {copy.colVol}
                  </th>
                  <th className="py-2 text-right font-label text-[11px] text-text-muted uppercase">{copy.colTrend}</th>
                </tr>
              </thead>
              <tbody>
                {ranked.map((r, i) => (
                  <tr
                    key={r.symbol}
                    onClick={onPick ? () => onPick(r.symbol) : undefined}
                    className={
                      onPick
                        ? 'cursor-pointer border-b border-border/60 transition-colors hover:bg-surface-2'
                        : 'border-b border-border/60'
                    }
                  >
                    <td className="py-2 pr-2 font-mono text-xs text-text-muted">{i + 1}</td>
                    <td className="py-2 pr-3">
                      <div className="flex flex-col">
                        <span className="font-semibold">{r.symbol}</span>
                        {r.name && <span className="max-w-44 truncate text-xs text-text-muted">{r.name}</span>}
                      </div>
                    </td>
                    <td className="py-2 pr-3 text-right font-mono font-semibold">{num(r.score, 2)}</td>
                    <td className={`py-2 pr-3 text-right font-mono ${r.ret3m >= 0 ? 'text-up' : 'text-down'}`}>
                      {fmtSignedPct(r.ret3m)}
                    </td>
                    <td className={`py-2 pr-3 text-right font-mono ${r.ret6m >= 0 ? 'text-up' : 'text-down'}`}>
                      {fmtSignedPct(r.ret6m)}
                    </td>
                    <td className="py-2 pr-3 text-right font-mono text-text-muted">{num(r.vol60, 1)}%</td>
                    <td className="py-2 text-right">
                      <Badge tone={r.trendOk ? 'paper' : 'warn'}>{r.trendOk ? copy.trendUp : copy.trendWeak}</Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card data-tone="purple">
        <CardTitle icon="sword" aside={copy.btAside}>
          {copy.btTitle}
        </CardTitle>

        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-end gap-3">
            <div className="flex flex-col gap-1">
              <Label>{copy.topN}</Label>
              <PixelTabs options={TOP_N_OPTS} value={topN} onChange={setTopN} label={copy.topN} />
            </div>
            <div className="flex flex-col gap-1">
              <Label>{copy.weighting}</Label>
              <PixelTabs options={weightOpts} value={weighting} onChange={setWeighting} label={copy.weighting} />
            </div>
            <Button type="button" onClick={runBacktest} disabled={rows.length === 0} className={primaryBtn}>
              {copy.run}
            </Button>
          </div>

          <label className="flex cursor-pointer items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={skipDefensive}
              onChange={(e) => setSkipDefensive(e.target.checked)}
              className="size-4 accent-[var(--accent)]"
            />
            <span>{copy.defensive}</span>
          </label>

          {isStale && <p className="text-xs text-warn-text">{copy.staleNote}</p>}

          {!activeResult ? (
            <p className="rounded-lg border-2 border-dashed border-border px-3 py-3 text-sm text-text-muted">
              {copy.prompt}
            </p>
          ) : activeResult.rebalances === 0 ? (
            <p className="rounded-lg border-2 border-dashed border-border px-3 py-3 text-sm text-text-muted">
              {copy.noData}
            </p>
          ) : (
            <div className="flex flex-col gap-3">
              {activeResult.startDate && activeResult.endDate && (
                <Label>
                  {activeResult.startDate} → {activeResult.endDate} · {activeResult.rebalances} {copy.rebalances} ·{' '}
                  {copy.turnover} {num(activeResult.avgTurnoverPct, 1)}%
                </Label>
              )}

              <div className="grid gap-3 sm:grid-cols-2">
                <TonePanel tone="green">
                  <Label className="text-text">{copy.strategy}</Label>
                  <div className="grid grid-cols-2 gap-2">
                    <MetricTile
                      label={copy.cagr}
                      value={fmtSignedPct(activeResult.cagrPct)}
                      tone={activeResult.cagrPct >= 0 ? 'up' : 'down'}
                    />
                    <MetricTile label={copy.sharpe} value={num(activeResult.sharpe, 2)} />
                    <MetricTile label={copy.maxDd} value={fmtDd(activeResult.maxDrawdownPct)} tone="down" />
                    <MetricTile label={copy.winMonths} value={`${num(activeResult.winMonthsPct, 0)}%`} />
                    <MetricTile label={copy.sortino} value={num(activeResult.sortino, 2)} />
                    <MetricTile label={copy.rebalances} value={num(activeResult.rebalances, 0)} />
                  </div>
                </TonePanel>

                {activeResult.benchmark && (
                  <TonePanel tone="blue">
                    <Label className="text-text">{copy.benchmark}</Label>
                    <SplitGrid
                      metrics={activeResult.benchmark}
                      cagrLabel={copy.cagr}
                      sharpeLabel={copy.sharpe}
                      ddLabel={copy.maxDd}
                      fmtSignedPct={fmtSignedPct}
                      fmtDd={fmtDd}
                      fmtNum={(v) => num(v, 2)}
                    />
                  </TonePanel>
                )}
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <TonePanel tone="teal">
                  <Label className="text-text">{copy.inSample}</Label>
                  <SplitGrid
                    metrics={activeResult.inSample}
                    cagrLabel={copy.cagr}
                    sharpeLabel={copy.sharpe}
                    ddLabel={copy.maxDd}
                    fmtSignedPct={fmtSignedPct}
                    fmtDd={fmtDd}
                    fmtNum={(v) => num(v, 2)}
                  />
                </TonePanel>
                <TonePanel tone="orange">
                  <Label className="text-text">{copy.outOfSample}</Label>
                  <SplitGrid
                    metrics={activeResult.outOfSample}
                    cagrLabel={copy.cagr}
                    sharpeLabel={copy.sharpe}
                    ddLabel={copy.maxDd}
                    fmtSignedPct={fmtSignedPct}
                    fmtDd={fmtDd}
                    fmtNum={(v) => num(v, 2)}
                  />
                </TonePanel>
              </div>
            </div>
          )}
        </div>
      </Card>
    </div>
  )
}

function MetricTile({ label, value, tone }: { label: string; value: string; tone?: 'up' | 'down' }) {
  const color = tone === 'up' ? 'text-up' : tone === 'down' ? 'text-down' : 'text-text'
  return (
    <div className="rounded-lg bg-surface-2 px-3 py-2">
      <Label>{label}</Label>
      <div className={`font-mono text-base font-semibold ${color}`}>{value}</div>
    </div>
  )
}

function SplitGrid({
  metrics,
  cagrLabel,
  sharpeLabel,
  ddLabel,
  fmtSignedPct,
  fmtDd,
  fmtNum,
}: {
  metrics: SplitMetrics
  cagrLabel: string
  sharpeLabel: string
  ddLabel: string
  fmtSignedPct: (v: number) => string
  fmtDd: (v: number) => string
  fmtNum: (v: number) => string
}) {
  return (
    <div className="grid grid-cols-3 gap-2">
      <MetricTile label={cagrLabel} value={fmtSignedPct(metrics.cagrPct)} tone={metrics.cagrPct >= 0 ? 'up' : 'down'} />
      <MetricTile label={sharpeLabel} value={fmtNum(metrics.sharpe)} />
      <MetricTile label={ddLabel} value={fmtDd(metrics.maxDrawdownPct)} tone="down" />
    </div>
  )
}
