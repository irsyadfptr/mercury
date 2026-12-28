import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, ExternalLink } from 'lucide-react'
import { Badge, Card, CardTitle, Label } from '@/components/ui-bits'
import { localDate } from '@/domain/cashflow'
import { useI18n } from '@/i18n'
import { fetchIdxIntel, upcomingActions, type IdxIntel, type UpcomingEvent } from '@/market/idxIntel'

const COPY = {
  en: {
    title: 'IDX Intel',
    subtitle: 'Flow, bandar, actions & news',
    loading: 'Loading IDX intel…',
    error: 'Could not load IDX intel right now.',
    warningsTitle: 'Pre-entry alert (next 30d)',
    today: 'Today',
    inDays: (d: number) => `in ${d}d`,
    cum: 'Cum',
    ex: 'Ex',
    rups: 'RUPS',
    foreignTitle: 'Foreign flow',
    foreignSessions: (n: number) => `${n}d`,
    netBuy: 'Net buy',
    netSell: 'Net sell',
    buySell: (b: number, s: number) => `${b} buy / ${s} sell`,
    streakBuy: (n: number) => `${n}d buy streak`,
    streakSell: (n: number) => `${n}d sell streak`,
    share: (p: string) => `${p}% share`,
    bandarTitle: 'Bandar detector',
    bandarAvg: 'Avg',
    unavailable: 'Temporarily unavailable',
    newsTitle: 'Recent news',
    noNews: 'No recent headlines.',
  },
  id: {
    title: 'IDX Intel',
    subtitle: 'Asing, bandar, aksi korporasi & berita',
    loading: 'Memuat intel IDX…',
    error: 'Intel IDX belum bisa dimuat saat ini.',
    warningsTitle: 'Peringatan sebelum masuk (30 hari)',
    today: 'Hari ini',
    inDays: (d: number) => `${d}h lagi`,
    cum: 'Cum',
    ex: 'Ex',
    rups: 'RUPS',
    foreignTitle: 'Arus asing',
    foreignSessions: (n: number) => `${n}h`,
    netBuy: 'Beli bersih',
    netSell: 'Jual bersih',
    buySell: (b: number, s: number) => `${b} beli / ${s} jual`,
    streakBuy: (n: number) => `beli ${n}h beruntun`,
    streakSell: (n: number) => `jual ${n}h beruntun`,
    share: (p: string) => `porsi ${p}%`,
    bandarTitle: 'Detektor bandar',
    bandarAvg: 'Rata-rata',
    unavailable: 'Sementara tidak tersedia',
    newsTitle: 'Berita terbaru',
    noNews: 'Belum ada berita terbaru.',
  },
} as const

type LoadState = {
  symbol: string
  status: 'done' | 'error'
  data: IdxIntel | null
  todayIso: string
}

function sentimentDot(sentiment: string | null): string {
  const s = sentiment?.toLowerCase() ?? ''
  if (s.includes('pos') || s.includes('bull')) return 'bg-up'
  if (s.includes('neg') || s.includes('bear')) return 'bg-down'
  return 'bg-text-muted/50'
}

function bandarTone(signal: string | null): string {
  const s = signal?.toLowerCase() ?? ''
  if (s.includes('accum') || s.includes('buy') || s.includes('bull')) return 'bg-up/15 text-up border-up/40'
  if (s.includes('dist') || s.includes('sell') || s.includes('bear')) return 'bg-down/15 text-down border-down/40'
  return 'bg-surface-2 text-text-muted border-border'
}

function eventTag(ev: UpcomingEvent, copy: (typeof COPY)['en'] | (typeof COPY)['id']): string {
  if (ev.dateType === 'meeting') return copy.rups
  return ev.dateType === 'cum' ? copy.cum : copy.ex
}

export function IdxIntelCard({ symbol, onLoaded }: { symbol: string; onLoaded?: (intel: IdxIntel | null) => void }) {
  const { lang, num, money, compact } = useI18n()
  const copy = COPY[lang]
  const [state, setState] = useState<LoadState | null>(null)
  const onLoadedRef = useRef(onLoaded)

  useEffect(() => {
    onLoadedRef.current = onLoaded
  }, [onLoaded])

  useEffect(() => {
    let cancelled = false
    fetchIdxIntel(symbol)
      .then((data) => {
        if (cancelled) return
        setState({ symbol, status: 'done', data, todayIso: localDate(Date.now()) })
        onLoadedRef.current?.(data)
      })
      .catch(() => {
        if (cancelled) return
        setState({ symbol, status: 'error', data: null, todayIso: localDate(Date.now()) })
        onLoadedRef.current?.(null)
      })
    return () => {
      cancelled = true
    }
  }, [symbol])

  const loading = !state || state.symbol !== symbol
  const intel = state?.symbol === symbol ? state.data : null
  const upcoming = intel && state ? upcomingActions(intel, state.todayIso, 30) : []

  return (
    <Card data-tone="teal">
      <CardTitle icon="bulb" aside={copy.subtitle}>
        {copy.title} · {symbol}
      </CardTitle>

      {loading ? (
        <p className="text-sm text-text-muted">{copy.loading}</p>
      ) : state.status === 'error' || !intel ? (
        <p className="text-sm text-text-muted">{copy.error}</p>
      ) : (
        <div className="flex flex-col gap-3">
          {/* Pre-entry corporate action / RUPS warnings */}
          {upcoming.length > 0 && (
            <div className="rounded-lg border border-warn-text/40 bg-warn-soft px-3 py-2.5 text-warn-text">
              <div className="mb-1.5 flex items-center gap-1.5 font-label text-[11px] uppercase">
                <AlertTriangle className="size-3.5 shrink-0" />
                <span>{copy.warningsTitle}</span>
              </div>
              <ul className="flex flex-col gap-1.5">
                {upcoming.slice(0, 4).map((ev, i) => (
                  <li key={`${ev.kind}-${ev.date}-${i}`} className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="flex flex-wrap items-center gap-1.5">
                      <Badge tone="warn">{eventTag(ev, copy)}</Badge>
                      <span className="font-medium text-text">{ev.label}</span>
                      {ev.amount !== null && <span className="font-mono text-text">{money(ev.amount)}</span>}
                    </span>
                    <span className="font-mono text-[11px] text-warn-text">
                      {ev.date} · {ev.daysUntil === 0 ? copy.today : copy.inDays(ev.daysUntil)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Foreign Flow & Bandar */}
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            {/* Foreign Flow */}
            <div className="flex flex-col gap-1.5 rounded-lg bg-surface-2 px-3 py-2.5">
              <div className="flex items-center justify-between gap-2">
                <Label>{copy.foreignTitle}</Label>
                {intel.foreign?.totals.sessions !== null && intel.foreign?.totals.sessions !== undefined && (
                  <span className="font-label text-[10px] text-text-muted uppercase">{copy.foreignSessions(intel.foreign.totals.sessions)}</span>
                )}
              </div>
              {intel.foreign ? (
                <>
                  {intel.foreign.totals.foreignNetValue !== null && (
                    <div className="flex items-baseline gap-2">
                      <span className={`font-mono text-base font-semibold ${intel.foreign.totals.foreignNetValue >= 0 ? 'text-up' : 'text-down'}`}>
                        {intel.foreign.totals.foreignNetValue >= 0 ? '+' : '−'}
                        {compact(Math.abs(intel.foreign.totals.foreignNetValue))}
                      </span>
                      <span className="text-xs text-text-muted">
                        {intel.foreign.totals.foreignNetValue >= 0 ? copy.netBuy : copy.netSell}
                      </span>
                    </div>
                  )}
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-text-muted">
                    {intel.foreign.totals.netBuySessions !== null && intel.foreign.totals.netSellSessions !== null && (
                      <span>{copy.buySell(intel.foreign.totals.netBuySessions, intel.foreign.totals.netSellSessions)}</span>
                    )}
                    {intel.foreign.totals.streak !== null && intel.foreign.totals.streak !== 0 && (
                      <Badge tone={intel.foreign.totals.streak > 0 ? 'paper' : 'warn'}>
                        {intel.foreign.totals.streak > 0
                          ? copy.streakBuy(intel.foreign.totals.streak)
                          : copy.streakSell(Math.abs(intel.foreign.totals.streak))}
                      </Badge>
                    )}
                    {intel.foreign.totals.foreignSharePct !== null && (
                      <span>{copy.share(num(intel.foreign.totals.foreignSharePct, 1))}</span>
                    )}
                  </div>
                </>
              ) : (
                <p className="text-xs text-text-muted">{copy.unavailable}</p>
              )}
            </div>

            {/* Bandar */}
            <div className="flex flex-col gap-1.5 rounded-lg bg-surface-2 px-3 py-2.5">
              <div className="flex items-center justify-between gap-2">
                <Label>{copy.bandarTitle}</Label>
                {intel.bandar?.signal && (
                  <span className={`rounded border px-1.5 py-px font-label text-[10px] uppercase ${bandarTone(intel.bandar.signal)}`}>
                    {intel.bandar.signal}
                  </span>
                )}
              </div>
              {intel.bandar ? (
                <>
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                    {intel.bandar.netValue !== null && (
                      <span className={`font-mono text-base font-semibold ${intel.bandar.netValue >= 0 ? 'text-up' : 'text-down'}`}>
                        {intel.bandar.netValue >= 0 ? '+' : '−'}
                        {compact(Math.abs(intel.bandar.netValue))}
                      </span>
                    )}
                    {intel.bandar.bandarAverage !== null && (
                      <span className="font-mono text-xs text-text-muted">
                        {copy.bandarAvg} {money(intel.bandar.bandarAverage)}
                        {intel.bandar.bandarGainPct !== null && (
                          <span className={intel.bandar.bandarGainPct >= 0 ? ' text-up' : ' text-down'}>
                            {' '}
                            ({intel.bandar.bandarGainPct >= 0 ? '+' : '−'}
                            {num(Math.abs(intel.bandar.bandarGainPct), 1)}%)
                          </span>
                        )}
                      </span>
                    )}
                  </div>
                  {intel.bandar.reasons.length > 0 && (
                    <p className="line-clamp-2 text-xs text-text-muted">{intel.bandar.reasons.slice(0, 2).join(' · ')}</p>
                  )}
                </>
              ) : (
                <p className="text-xs text-text-muted">{copy.unavailable}</p>
              )}
            </div>
          </div>

          {/* Recent News */}
          <div className="flex flex-col gap-1.5">
            <Label>{copy.newsTitle}</Label>
            {intel.news && intel.news.items.length > 0 ? (
              <ul className="flex flex-col gap-1">
                {intel.news.items.slice(0, 4).map((item, i) => (
                  <li key={`${item.url}-${i}`}>
                    <a
                      href={item.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="group flex items-start gap-2 rounded-md px-2 py-1.5 text-xs hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                    >
                      <span
                        className={`mt-1.5 size-2 shrink-0 rounded-full ${sentimentDot(item.sentiment)}`}
                        aria-hidden="true"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="line-clamp-1 font-medium text-text group-hover:underline">{item.title}</span>
                        {item.source && <span className="text-[11px] text-text-muted">{item.source}</span>}
                      </span>
                      <ExternalLink className="mt-0.5 size-3.5 shrink-0 text-text-muted group-hover:text-text" aria-hidden="true" />
                    </a>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-text-muted">{copy.noNews}</p>
            )}
          </div>
        </div>
      )}
    </Card>
  )
}
