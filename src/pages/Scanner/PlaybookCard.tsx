import { useMemo, useState } from 'react'
import { Card, CardTitle, Label } from '@/components/ui-bits'
import { useI18n } from '@/i18n'
import type { Check } from '@/market/indicators'
import type { MarketMood } from '@/market/marketMood'
import type { MomentumRow } from '@/market/quant'
import type { ScanMarket } from '@/market/scanLog'
import { buildActionPlan, findTopPicks, type ActionPlanInput, type PlanVerdict, type PlanVeto, type TopPick } from '@/market/tradePlan'

const COPY = {
  en: {
    playbookTitle: 'Trading Playbook',
    show: 'Show guide',
    hide: 'Hide guide',
    sub: '4-step routine · Mood → Leaders → Entry → Veto',
    step1Title: '1. Market Mood',
    step1Red: 'Defensive — no new longs. Stay in cash / RDPU / gold.',
    step1Yellow: 'Careful — A+ setups only, smaller position size.',
    step1Green: 'Healthy — normal position size allowed.',
    step1Wait: 'Run scan to check current market mood.',
    step2Title: '2. Leaders + Location (Top 10 Quant × Buy Zone)',
    aPlus: 'A+ Buy Zone',
    watchPullback: 'Watch pullback (Extended)',
    noneYet: 'No Top-10 quant leaders in this bucket right now.',
    step3Title: '3. Ticker Check (4 checks)',
    step3Body: 'Weekly uptrend + Close > MA50 > MA200 · Enter inside Buy Zone (never chase Extended) · Stop outside 1-day noise & ARB · Check 1D/1W chart room to 2R.',
    step4Title: '4. Veto & Execute',
    step4Idx: 'Check IDX Intel (skip before ex-div / rights or heavy distribution), pass Pre-Trade Gate, size from stop, log thesis in Journal.',
    step4Other: 'Pass Pre-Trade Gate, size from stop, log 1-line thesis in Journal, review weekly.',
    planTitle: 'Action Plan',
    verdict: { buy: 'BUY READY', wait: 'WAIT / PULLBACK', skip: 'SKIP' } as Record<PlanVerdict, string>,
    advice: {
      buy: 'All rules pass inside the Buy Zone. Size from the stop below and pass the Pre-Trade Gate before entering.',
      wait: 'Trend is intact, but wait for price to pull back toward MA50 support or for remaining triggers / vetoes to clear.',
      skip: 'Skip for now — either the market mood is Defensive or the trend/location rules fail.',
    } as Record<PlanVerdict, string>,
    support: 'Support (MA50)',
    entryZone: 'Entry / Buy Zone',
    stop: 'Stop Loss',
    targets: 'Targets (2R / 3R)',
    quantRank: (r: number, n: number) => `Quant #${r}/${n}`,
    veto: {
      defensive: 'Market mood is Defensive — new buys paused',
      upcomingAction: 'Upcoming corporate action within 30d (check IDX Intel)',
      arbBeyond: 'Stop is deeper than 1 IDX ARB (7%) limit-down day',
      stopInNoise: 'Stop sits inside 1 normal day of price noise',
    } as Record<PlanVeto, string>,
  },
  id: {
    playbookTitle: 'Panduan Trading',
    show: 'Buka panduan',
    hide: 'Tutup panduan',
    sub: 'Rutinitas 4 langkah · Mood → Leader → Entry → Veto',
    step1Title: '1. Mood Pasar',
    step1Red: 'Defensif — tahan beli baru. Tetap di kas / RDPU / emas.',
    step1Yellow: 'Hati-hati — hanya setup A+, ukuran posisi lebih kecil.',
    step1Green: 'Sehat — ukuran posisi normal diperbolehkan.',
    step1Wait: 'Jalankan scan untuk cek mood pasar saat ini.',
    step2Title: '2. Leader + Lokasi (Top 10 Quant × Area Beli)',
    aPlus: 'Area Beli A+',
    watchPullback: 'Pantau pullback (Extended)',
    noneYet: 'Belum ada leader Top-10 quant di kelompok ini sekarang.',
    step3Title: '3. Cek Ticker (4 hal inti)',
    step3Body: 'Tren mingguan naik + Close > MA50 > MA200 · Masuk di Area Beli (jangan kejar Extended) · Stop di luar noise 1 hari & ARB · Cek chart 1D/1W ada ruang ke 2R.',
    step4Title: '4. Veto & Eksekusi',
    step4Idx: 'Cek IDX Intel (hindari dekat ex-div / rights atau distribusi berat), lolos Gerbang Pra-Trade, hitung ukuran dari stop, catat tesis di Jurnal.',
    step4Other: 'Lolos Gerbang Pra-Trade, hitung ukuran dari stop, catat tesis 1 baris di Jurnal, evaluasi mingguan.',
    planTitle: 'Rencana Aksi',
    verdict: { buy: 'SIAP BELI', wait: 'TUNGGU / PULLBACK', skip: 'LEWATI' } as Record<PlanVerdict, string>,
    advice: {
      buy: 'Semua aturan lolos di dalam Area Beli. Hitung ukuran posisi dari stop di bawah dan lewati Gerbang Pra-Trade sebelum masuk.',
      wait: 'Tren masih bagus, tunggu harga pullback mendekati support MA50 atau tunggu pemicu / peringatan veto selesai.',
      skip: 'Lewati dulu — mood pasar sedang Defensif atau aturan tren/lokasi belum terpenuhi.',
    } as Record<PlanVerdict, string>,
    support: 'Support (MA50)',
    entryZone: 'Entry / Area Beli',
    stop: 'Stop Loss',
    targets: 'Target (2R / 3R)',
    quantRank: (r: number, n: number) => `Quant #${r}/${n}`,
    veto: {
      defensive: 'Mood pasar Defensif — beli baru dijeda',
      upcomingAction: 'Ada aksi korporasi dalam 30 hari (cek IDX Intel)',
      arbBeyond: 'Stop lebih dalam dari 1 hari ARB IDX (7%)',
      stopInNoise: 'Stop berada di dalam rentang gerak normal 1 hari',
    } as Record<PlanVeto, string>,
  },
}

const MOOD_BADGE = {
  green: 'border-up bg-up/15 text-up',
  yellow: 'border-warn-text bg-warn/20 text-warn-text',
  red: 'border-down bg-down/15 text-down',
} as const

function PickChip({ pick, onPick }: { pick: TopPick; onPick: (s: string) => void }) {
  return (
    <button
      type="button"
      onClick={() => onPick(pick.symbol)}
      className="inline-flex items-center gap-1.5 rounded-md border-2 border-text bg-surface px-2 py-0.5 font-mono text-xs font-bold shadow-[2px_2px_0_var(--text)] hover:-translate-y-0.5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      <span>{pick.symbol}</span>
      <span className="text-[10px] font-normal text-text-muted">#{pick.rank}</span>
      {pick.allPass && <span className="text-[10px] text-up">★</span>}
    </button>
  )
}

/** Collapsible 4-step trading playbook live-wired to the active market's mood and Top-10 Quant × Buy Zone picks. */
export function ScannerPlaybook({
  market,
  mood,
  scanRows,
  quantRows,
  onPick,
}: {
  market: ScanMarket
  mood?: MarketMood
  scanRows: readonly { symbol: string; check: Check }[]
  quantRows: readonly MomentumRow[]
  onPick: (symbol: string) => void
}) {
  const { lang } = useI18n()
  const c = COPY[lang]
  const [open, setOpen] = useState(false)
  const { aPlus, watchPullback } = useMemo(() => findTopPicks(scanRows, quantRows, 10), [scanRows, quantRows])

  const moodText = !mood ? c.step1Wait : mood.light === 'red' ? c.step1Red : mood.light === 'yellow' ? c.step1Yellow : c.step1Green

  return (
    <Card data-tone="gold" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-col gap-0.5">
          <CardTitle icon="bulb">{c.playbookTitle}</CardTitle>
          <span className="text-xs text-text-muted">{c.sub}</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {!open && aPlus.length > 0 && mood?.light !== 'red' && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-label text-[10px] font-bold uppercase text-up">{c.aPlus}:</span>
              {aPlus.slice(0, 4).map((p) => (
                <PickChip key={p.symbol} pick={p} onPick={onPick} />
              ))}
            </div>
          )}
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            className="rounded-md border-2 border-text bg-surface px-2.5 py-1 font-label text-[11px] font-bold uppercase shadow-[2px_2px_0_var(--text)] hover:-translate-y-0.5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            {open ? c.hide : c.show}
          </button>
        </div>
      </div>

      {open && (
        <div className="grid gap-2.5 border-t border-border pt-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1 rounded-lg bg-surface-2 p-2.5">
            <div className="flex items-center justify-between gap-2">
              <Label className="text-text">{c.step1Title}</Label>
              {mood && (
                <span className={`rounded border px-1.5 py-0.5 font-label text-[10px] font-bold uppercase ${MOOD_BADGE[mood.light]}`}>
                  {mood.score}
                </span>
              )}
            </div>
            <p className="text-xs text-text-muted">{moodText}</p>
          </div>

          <div className="flex flex-col gap-1.5 rounded-lg bg-surface-2 p-2.5">
            <Label className="text-text">{c.step2Title}</Label>
            <div className="flex flex-col gap-1.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-label text-[10px] font-bold uppercase text-up">{c.aPlus}:</span>
                {aPlus.length ? aPlus.map((p) => <PickChip key={p.symbol} pick={p} onPick={onPick} />) : <span className="text-xs text-text-muted">{c.noneYet}</span>}
              </div>
              {watchPullback.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-label text-[10px] font-bold uppercase text-warn-text">{c.watchPullback}:</span>
                  {watchPullback.slice(0, 6).map((p) => (
                    <PickChip key={p.symbol} pick={p} onPick={onPick} />
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="flex flex-col gap-1 rounded-lg bg-surface-2 p-2.5">
            <Label className="text-text">{c.step3Title}</Label>
            <p className="text-xs text-text-muted">{c.step3Body}</p>
          </div>

          <div className="flex flex-col gap-1 rounded-lg bg-surface-2 p-2.5">
            <Label className="text-text">{c.step4Title}</Label>
            <p className="text-xs text-text-muted">{market === 'idx' ? c.step4Idx : c.step4Other}</p>
          </div>
        </div>
      )}
    </Card>
  )
}

const VERDICT_STYLE: Record<PlanVerdict, string> = {
  buy: 'border-up bg-up/15 text-up',
  wait: 'border-warn-text bg-warn/20 text-warn-text',
  skip: 'border-down bg-down/15 text-down',
}

/** Deterministic Support / Entry / Stop / Target action summary at the top of Ticker Check. */
export function ActionPlanBox({ input, price }: { input: ActionPlanInput; price: (n: number | undefined) => string }) {
  const { lang, num } = useI18n()
  const c = COPY[lang]
  const plan = useMemo(() => buildActionPlan(input), [input])

  return (
    <div className="flex flex-col gap-2.5 rounded-lg border-2 border-text bg-surface-2 p-3 shadow-[3px_3px_0_var(--text)]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Label className="text-text">{c.planTitle}</Label>
          <span className={`rounded border px-2 py-0.5 font-label text-[11px] font-bold uppercase ${VERDICT_STYLE[plan.verdict]}`}>
            {c.verdict[plan.verdict]}
          </span>
          {plan.quantRank !== undefined && plan.quantTotal !== undefined && (
            <span
              className={`rounded border px-1.5 py-0.5 font-mono text-[11px] font-bold ${
                plan.topQuant ? 'border-up/60 bg-up/10 text-up' : 'border-border bg-surface text-text-muted'
              }`}
            >
              {c.quantRank(plan.quantRank, plan.quantTotal)}
            </span>
          )}
        </div>
      </div>

      <p className="text-xs text-text-muted">{c.advice[plan.verdict]}</p>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <div className="rounded-md bg-surface px-2.5 py-1.5">
          <Label>{c.support}</Label>
          <div className="font-mono text-sm font-bold">{price(plan.support)}</div>
        </div>
        <div className="rounded-md bg-surface px-2.5 py-1.5">
          <Label>{c.entryZone}</Label>
          <div className="font-mono text-sm font-bold">{price(plan.entry)}</div>
          {plan.buyZone && (
            <div className="font-mono text-[11px] text-text-muted">
              {price(plan.buyZone.low)}–{price(plan.buyZone.high)}
            </div>
          )}
        </div>
        <div className="rounded-md bg-surface px-2.5 py-1.5">
          <Label>{c.stop}</Label>
          <div className="font-mono text-sm font-bold text-down">{price(plan.stop)}</div>
          {plan.riskPct !== undefined && <div className="font-mono text-[11px] text-text-muted">−{num(plan.riskPct, 1)}%</div>}
        </div>
        <div className="rounded-md bg-surface px-2.5 py-1.5">
          <Label>{c.targets}</Label>
          <div className="font-mono text-sm font-bold text-up">{price(plan.target2)}</div>
          {plan.target3 !== undefined && <div className="font-mono text-[11px] text-text-muted">3R {price(plan.target3)}</div>}
        </div>
      </div>

      {plan.vetoes.length > 0 && (
        <ul className="flex flex-col gap-1 border-t border-border pt-2">
          {plan.vetoes.map((v) => (
            <li key={v} className="text-xs text-warn-text">
              ⚠ {c.veto[v]}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
