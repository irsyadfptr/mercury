// Client & lenient Zod parser for IDX Corporate Actions, Foreign Flow, Bandar & News ("IDX Intel").
import { z } from 'zod'
import { IdxFetchError, type IdxError } from './idx'

const IDX_API_BASE = (import.meta.env.VITE_IDX_API_URL as string | undefined)?.trim().replace(/\/+$/, '') ?? ''
const idxUrl = (path: string) => `${IDX_API_BASE}${path}`

const optStr = z
  .string()
  .nullish()
  .transform((v) => (v && v.trim() ? v.trim() : null))
const optNum = z
  .number()
  .nullish()
  .transform((v) => (typeof v === 'number' && Number.isFinite(v) ? v : null))

// ---- Actions (idx.actions.v1) ----

const actionItemSchema = z.object({
  kind: optStr,
  label: optStr,
  amount: optNum,
  ratio_old: optNum,
  ratio_new: optNum,
  cum_date: optStr,
  ex_date: optStr,
  recording_date: optStr,
  distribution_date: optStr,
  status: optStr,
  details: optStr,
})

const meetingItemSchema = z.object({
  date: optStr,
  agenda: optStr,
  status: optStr,
})

const actionsEnvelopeSchema = z.object({
  data: z.object({
    actions: z.array(actionItemSchema).optional().default([]),
    meetings: z.array(meetingItemSchema).optional().default([]),
  }),
})

export interface IdxAction {
  kind: string | null
  label: string | null
  amount: number | null
  ratioOld: number | null
  ratioNew: number | null
  cumDate: string | null
  exDate: string | null
  recordingDate: string | null
  distributionDate: string | null
  status: string | null
  details: string | null
}

export interface IdxMeeting {
  date: string | null
  agenda: string | null
  status: string | null
}

export interface IdxActionsData {
  actions: IdxAction[]
  meetings: IdxMeeting[]
}

// ---- Foreign Flow (idx.foreign.value.v1 | idx.foreign.v1) ----

const foreignTotalsSchema = z.object({
  sessions: optNum,
  foreign_net_value: optNum,
  foreign_net_value_at_close: optNum,
  foreign_share_pct: optNum,
  net_buy_sessions: optNum,
  net_sell_sessions: optNum,
  streak: optNum,
})

const foreignDaySchema = z.object({
  date: optStr,
  foreign_net_value: optNum,
  foreign_net_value_at_close: optNum,
  net_value: optNum,
  foreign_share_pct: optNum,
  close: optNum,
})

const foreignEnvelopeSchema = z.object({
  data: z.object({
    totals: foreignTotalsSchema,
    days: z.array(foreignDaySchema).optional().default([]),
  }),
})

export interface IdxForeignTotals {
  sessions: number | null
  foreignNetValue: number | null
  foreignSharePct: number | null
  netBuySessions: number | null
  netSellSessions: number | null
  streak: number | null
}

export interface IdxForeignDay {
  date: string | null
  foreignNetValue: number | null
  foreignSharePct: number | null
  close: number | null
}

export interface IdxForeignData {
  totals: IdxForeignTotals
  days: IdxForeignDay[]
}

// ---- Bandar (idx.bandar.v1) ----

const bandarItemSchema = z.object({
  signal: optStr,
  phase: optStr,
  net_value: optNum,
  net_pct: optNum,
  bandar_average: optNum,
  bandar_gain_pct: optNum,
  foreign_net_value: optNum,
  reasons: z
    .array(z.string())
    .nullish()
    .transform((v) => (v ?? []).filter((r) => r.trim().length > 0)),
})

const bandarEnvelopeSchema = z.object({
  data: z.union([bandarItemSchema, z.array(bandarItemSchema)]),
})

export interface IdxBandarData {
  signal: string | null
  phase: string | null
  netValue: number | null
  netPct: number | null
  bandarAverage: number | null
  bandarGainPct: number | null
  foreignNetValue: number | null
  reasons: string[]
}

// ---- News (idx.news.v1) ----

const newsItemSchema = z.object({
  title: z.string().min(1),
  url: z.string().min(1),
  source: optStr,
  published: optStr,
  scope: optStr,
  sentiment: optStr,
})

const newsEnvelopeSchema = z.object({
  data: z.object({
    items: z.array(newsItemSchema),
  }),
})

export interface IdxNewsItem {
  title: string
  url: string
  source: string | null
  published: string | null
  scope: string | null
  sentiment: string | null
}

export interface IdxNewsData {
  items: IdxNewsItem[]
}

// ---- Combined ----

export interface IdxIntel {
  actions: IdxActionsData | null
  foreign: IdxForeignData | null
  bandar: IdxBandarData | null
  news: IdxNewsData | null
}

function parseActions(raw: unknown): IdxActionsData | null {
  const res = actionsEnvelopeSchema.safeParse(raw)
  if (!res.success) return null
  return {
    actions: res.data.data.actions.map((a) => ({
      kind: a.kind,
      label: a.label,
      amount: a.amount,
      ratioOld: a.ratio_old,
      ratioNew: a.ratio_new,
      cumDate: a.cum_date,
      exDate: a.ex_date,
      recordingDate: a.recording_date,
      distributionDate: a.distribution_date,
      status: a.status,
      details: a.details,
    })),
    meetings: res.data.data.meetings.map((m) => ({
      date: m.date,
      agenda: m.agenda,
      status: m.status,
    })),
  }
}

function parseForeign(raw: unknown): IdxForeignData | null {
  const res = foreignEnvelopeSchema.safeParse(raw)
  if (!res.success) return null
  const t = res.data.data.totals
  return {
    totals: {
      sessions: t.sessions,
      foreignNetValue: t.foreign_net_value ?? t.foreign_net_value_at_close,
      foreignSharePct: t.foreign_share_pct,
      netBuySessions: t.net_buy_sessions,
      netSellSessions: t.net_sell_sessions,
      streak: t.streak,
    },
    days: res.data.data.days.map((d) => ({
      date: d.date,
      foreignNetValue: d.foreign_net_value ?? d.foreign_net_value_at_close ?? d.net_value,
      foreignSharePct: d.foreign_share_pct,
      close: d.close,
    })),
  }
}

function parseBandar(raw: unknown): IdxBandarData | null {
  const res = bandarEnvelopeSchema.safeParse(raw)
  if (!res.success) return null
  const d = Array.isArray(res.data.data) ? res.data.data[0] : res.data.data
  if (!d) return null
  return {
    signal: d.signal,
    phase: d.phase,
    netValue: d.net_value,
    netPct: d.net_pct,
    bandarAverage: d.bandar_average,
    bandarGainPct: d.bandar_gain_pct,
    foreignNetValue: d.foreign_net_value,
    reasons: d.reasons,
  }
}

function parseNews(raw: unknown): IdxNewsData | null {
  const res = newsEnvelopeSchema.safeParse(raw)
  if (!res.success) return null
  return {
    items: res.data.data.items.map((item) => ({
      title: item.title,
      url: item.url,
      source: item.source,
      published: item.published,
      scope: item.scope,
      sentiment: item.sentiment,
    })),
  }
}

/** Lenient parser: any single malformed or null section becomes null, never throws. */
export function parseIdxIntel(json: unknown): IdxIntel {
  if (!json || typeof json !== 'object') {
    return { actions: null, foreign: null, bandar: null, news: null }
  }
  const obj = json as Record<string, unknown>
  return {
    actions: parseActions(obj.actions),
    foreign: parseForeign(obj.foreign),
    bandar: parseBandar(obj.bandar),
    news: parseNews(obj.news),
  }
}

// ---- Upcoming corporate actions / meetings ----

export interface UpcomingEvent {
  kind: string
  label: string
  date: string
  dateType: 'cum' | 'ex' | 'meeting'
  daysUntil: number
  amount: number | null
  cumDate: string | null
  exDate: string | null
  status: string | null
  details: string | null
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})/
function parseIsoDay(iso: string | null | undefined): number | null {
  if (!iso) return null
  const m = ISO_DATE.exec(iso)
  if (!m) return null
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
}

const MS_PER_DAY = 86_400_000

/**
 * Returns corporate actions whose cum_date or ex_date (or meetings whose date) fall within
 * [todayIso, todayIso + horizonDays], sorted by nearest date first.
 */
export function upcomingActions(intel: IdxIntel, todayIso: string, horizonDays = 30): UpcomingEvent[] {
  const todayMs = parseIsoDay(todayIso)
  if (todayMs === null || !intel.actions) return []

  const events: UpcomingEvent[] = []

  for (const a of intel.actions.actions) {
    const cumMs = parseIsoDay(a.cumDate)
    const exMs = parseIsoDay(a.exDate)
    const cumDays = cumMs !== null ? Math.round((cumMs - todayMs) / MS_PER_DAY) : null
    const exDays = exMs !== null ? Math.round((exMs - todayMs) / MS_PER_DAY) : null

    const cumInWindow = cumDays !== null && cumDays >= 0 && cumDays <= horizonDays
    const exInWindow = exDays !== null && exDays >= 0 && exDays <= horizonDays

    if (!cumInWindow && !exInWindow) continue

    const useCum = cumInWindow && (!exInWindow || (cumDays ?? Infinity) <= (exDays ?? Infinity))
    const chosenDate = (useCum ? a.cumDate : a.exDate)!.slice(0, 10)
    const daysUntil = useCum ? cumDays! : exDays!

    events.push({
      kind: a.kind ?? 'action',
      label: a.label ?? a.kind ?? 'Corporate action',
      date: chosenDate,
      dateType: useCum ? 'cum' : 'ex',
      daysUntil,
      amount: a.amount,
      cumDate: a.cumDate ? a.cumDate.slice(0, 10) : null,
      exDate: a.exDate ? a.exDate.slice(0, 10) : null,
      status: a.status,
      details: a.details,
    })
  }

  for (const m of intel.actions.meetings) {
    const ms = parseIsoDay(m.date)
    if (ms === null) continue
    const daysUntil = Math.round((ms - todayMs) / MS_PER_DAY)
    if (daysUntil < 0 || daysUntil > horizonDays) continue

    events.push({
      kind: 'rups',
      label: m.agenda ?? 'RUPS / General Meeting',
      date: m.date!.slice(0, 10),
      dateType: 'meeting',
      daysUntil,
      amount: null,
      cumDate: null,
      exDate: null,
      status: m.status,
      details: m.agenda,
    })
  }

  return events.sort((a, b) => a.daysUntil - b.daysUntil || a.date.localeCompare(b.date))
}

// ---- Concise facts for AI Explain ----

function fmtIdrShort(n: number): string {
  const abs = Math.abs(n)
  const sign = n < 0 ? '-' : ''
  if (abs >= 1e12) return `${sign}Rp${(abs / 1e12).toFixed(2)}T`
  if (abs >= 1e9) return `${sign}Rp${(abs / 1e9).toFixed(1)}B`
  if (abs >= 1e6) return `${sign}Rp${(abs / 1e6).toFixed(1)}M`
  return `${sign}Rp${Math.round(abs).toLocaleString('en-US')}`
}

/** Concise English fact lines summarizing upcoming actions, foreign flow, and bandar signal. */
export function idxIntelFacts(intel: IdxIntel, todayIso: string): string[] {
  const facts: string[] = []

  const upcoming = upcomingActions(intel, todayIso, 30)
  for (const ev of upcoming.slice(0, 3)) {
    const amt = ev.amount !== null ? ` Rp${Math.round(ev.amount).toLocaleString('en-US')}` : ''
    const when = ev.daysUntil === 0 ? 'today' : `in ${ev.daysUntil}d`
    const tag = ev.dateType === 'meeting' ? ev.date : `${ev.dateType} ${ev.date}`
    facts.push(`Upcoming ${ev.kind}: ${ev.label}${amt} (${tag}, ${when})`)
  }

  if (intel.foreign) {
    const t = intel.foreign.totals
    const parts: string[] = []
    if (t.foreignNetValue !== null) {
      const dir = t.foreignNetValue >= 0 ? 'net buy' : 'net sell'
      parts.push(`${dir} ${fmtIdrShort(Math.abs(t.foreignNetValue))}`)
    }
    if (t.netBuySessions !== null && t.netSellSessions !== null) {
      parts.push(`${t.netBuySessions} buy / ${t.netSellSessions} sell`)
    }
    if (t.streak !== null && t.streak !== 0) {
      parts.push(`${Math.abs(t.streak)}d ${t.streak > 0 ? 'buy' : 'sell'} streak`)
    }
    if (t.foreignSharePct !== null) {
      parts.push(`${t.foreignSharePct.toFixed(1)}% share`)
    }
    if (parts.length > 0) {
      const windowLabel = t.sessions ? ` (${t.sessions}d)` : ''
      facts.push(`Foreign flow${windowLabel}: ${parts.join(', ')}`)
    }
  }

  if (intel.bandar) {
    const b = intel.bandar
    const parts: string[] = []
    if (b.signal) parts.push(b.phase ? `${b.signal} (${b.phase})` : b.signal)
    if (b.netValue !== null) {
      const pct = b.netPct !== null ? ` (${b.netPct >= 0 ? '+' : ''}${b.netPct.toFixed(1)}%)` : ''
      parts.push(`net ${fmtIdrShort(b.netValue)}${pct}`)
    }
    if (b.bandarAverage !== null) {
      const gain = b.bandarGainPct !== null ? ` (${b.bandarGainPct >= 0 ? '+' : ''}${b.bandarGainPct.toFixed(1)}%)` : ''
      parts.push(`avg Rp${Math.round(b.bandarAverage).toLocaleString('en-US')}${gain}`)
    }
    if (b.reasons.length > 0) {
      parts.push(b.reasons.slice(0, 2).join('; '))
    }
    if (parts.length > 0) {
      facts.push(`Bandar: ${parts.join(', ')}`)
    }
  }

  return facts
}

// ---- Fetcher ----

export async function fetchIdxIntel(symbol: string): Promise<IdxIntel> {
  const res = await fetch(idxUrl(`/api/idx/intel?symbol=${encodeURIComponent(symbol)}`)).catch(() => null)
  if (!res) throw new IdxFetchError('fetch-failed')
  const body: unknown = await res.json().catch(() => ({}))
  if (!res.ok) throw new IdxFetchError((body as { error?: IdxError }).error ?? 'idx-failed')
  return parseIdxIntel(body)
}
