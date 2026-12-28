import { describe, expect, it } from 'vitest'
import { idxIntelFacts, parseIdxIntel, upcomingActions } from './idxIntel'

const fullPayload = {
  actions: {
    schema: 'idx.actions.v1',
    data: {
      actions: [
        {
          kind: 'dividend',
          label: 'Cash Dividend',
          amount: 250,
          ratio_old: null,
          ratio_new: null,
          cum_date: '2026-04-10',
          ex_date: '2026-04-13',
          recording_date: '2026-04-14',
          distribution_date: '2026-04-25',
          status: 'scheduled',
          details: 'FY2025 final dividend',
        },
        {
          kind: 'split',
          label: 'Stock Split',
          amount: null,
          ratio_old: 1,
          ratio_new: 5,
          cum_date: '2025-10-01',
          ex_date: '2025-10-02',
          recording_date: null,
          distribution_date: null,
          status: 'completed',
          details: null,
        },
      ],
      meetings: [
        {
          date: '2026-04-20',
          agenda: 'Annual General Meeting',
          status: 'scheduled',
        },
      ],
    },
  },
  foreign: {
    schema: 'idx.foreign.value.v1',
    data: {
      totals: {
        sessions: 10,
        foreign_net_value: 1_250_000_000_000,
        foreign_share_pct: 34.5,
        net_buy_sessions: 7,
        net_sell_sessions: 3,
        streak: 4,
      },
      days: [
        {
          date: '2026-04-04',
          foreign_net_value: 150_000_000_000,
          foreign_share_pct: 36.1,
          close: 9500,
        },
      ],
    },
  },
  bandar: {
    schema: 'idx.bandar.v1',
    data: {
      signal: 'accumulation',
      phase: 'markup',
      net_value: 450_000_000_000,
      net_pct: 12.3,
      bandar_average: 9200,
      bandar_gain_pct: 3.3,
      foreign_net_value: 300_000_000_000,
      reasons: ['Top 3 brokers net buy', 'Foreign inflow aligned'],
    },
  },
  news: {
    schema: 'idx.news.v1',
    data: {
      items: [
        {
          title: 'BBCA posts strong Q1 net profit',
          url: 'https://example.com/bbca-q1',
          source: 'Kontan',
          published: '2026-04-04T08:00:00Z',
          scope: 'stock',
          sentiment: 'positive',
        },
      ],
    },
  },
}

describe('parseIdxIntel', () => {
  it('parses a complete intel payload cleanly', () => {
    const intel = parseIdxIntel(fullPayload)
    expect(intel.actions?.actions).toHaveLength(2)
    expect(intel.actions?.actions[0].cumDate).toBe('2026-04-10')
    expect(intel.actions?.meetings).toHaveLength(1)
    expect(intel.foreign?.totals.foreignNetValue).toBe(1_250_000_000_000)
    expect(intel.foreign?.totals.streak).toBe(4)
    expect(intel.bandar?.signal).toBe('accumulation')
    expect(intel.bandar?.bandarAverage).toBe(9200)
    expect(intel.news?.items[0].title).toBe('BBCA posts strong Q1 net profit')
  })

  it('handles foreign_net_value_at_close fallback and bandar array shape', () => {
    const intel = parseIdxIntel({
      actions: null,
      foreign: {
        data: {
          totals: {
            sessions: 5,
            foreign_net_value_at_close: -80_000_000_000,
            foreign_share_pct: 22.0,
            net_buy_sessions: 1,
            net_sell_sessions: 4,
            streak: -3,
          },
          days: [{ date: '2026-04-04', foreign_net_value_at_close: -20_000_000_000 }],
        },
      },
      bandar: {
        data: [
          {
            signal: 'distribution',
            phase: 'markdown',
            net_value: -120_000_000_000,
            net_pct: -8.5,
            bandar_average: 4800,
            bandar_gain_pct: -2.1,
            foreign_net_value: -80_000_000_000,
            reasons: ['Heavy broker selling'],
          },
        ],
      },
      news: null,
    })

    expect(intel.actions).toBeNull()
    expect(intel.foreign?.totals.foreignNetValue).toBe(-80_000_000_000)
    expect(intel.foreign?.days[0].foreignNetValue).toBe(-20_000_000_000)
    expect(intel.bandar?.signal).toBe('distribution')
    expect(intel.bandar?.reasons).toEqual(['Heavy broker selling'])
    expect(intel.news).toBeNull()
  })

  it('degrades malformed or empty sections to null without throwing', () => {
    const intel = parseIdxIntel({
      actions: { bad: true },
      foreign: 'not-an-object',
      bandar: { data: [] },
      news: fullPayload.news,
    })
    expect(intel.actions).toBeNull()
    expect(intel.foreign).toBeNull()
    expect(intel.bandar).toBeNull()
    expect(intel.news?.items).toHaveLength(1)

    expect(parseIdxIntel(null)).toEqual({ actions: null, foreign: null, bandar: null, news: null })
  })
})

describe('upcomingActions', () => {
  it('returns actions and meetings within horizonDays sorted by nearest date', () => {
    const intel = parseIdxIntel(fullPayload)
    const events = upcomingActions(intel, '2026-04-05', 30)
    expect(events).toHaveLength(2)
    expect(events[0]).toMatchObject({
      kind: 'dividend',
      dateType: 'cum',
      date: '2026-04-10',
      daysUntil: 5,
      amount: 250,
    })
    expect(events[1]).toMatchObject({
      kind: 'rups',
      dateType: 'meeting',
      date: '2026-04-20',
      daysUntil: 15,
    })
  })

  it('falls back to ex_date when cum_date is already past', () => {
    const intel = parseIdxIntel(fullPayload)
    const events = upcomingActions(intel, '2026-04-12', 30)
    expect(events[0]).toMatchObject({
      kind: 'dividend',
      dateType: 'ex',
      date: '2026-04-13',
      daysUntil: 1,
    })
  })

  it('excludes events outside the horizon window', () => {
    const intel = parseIdxIntel(fullPayload)
    expect(upcomingActions(intel, '2026-04-05', 3)).toHaveLength(0)
  })
})

describe('idxIntelFacts', () => {
  it('summarizes upcoming actions, foreign flow, and bandar into concise fact lines', () => {
    const intel = parseIdxIntel(fullPayload)
    const facts = idxIntelFacts(intel, '2026-04-05')
    expect(facts.some((f) => f.includes('Upcoming dividend') && f.includes('cum 2026-04-10'))).toBe(true)
    expect(facts.some((f) => f.includes('Upcoming rups') && f.includes('2026-04-20'))).toBe(true)
    expect(facts.some((f) => f.includes('Foreign flow (10d)') && f.includes('net buy Rp1.25T'))).toBe(true)
    expect(facts.some((f) => f.includes('Bandar: accumulation (markup)'))).toBe(true)
  })

  it('returns empty array when all sections are null', () => {
    expect(idxIntelFacts({ actions: null, foreign: null, bandar: null, news: null }, '2026-04-05')).toEqual([])
  })
})
