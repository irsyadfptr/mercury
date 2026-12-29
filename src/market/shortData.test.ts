import { describe, expect, it } from 'vitest'
import { dropUnclosedDaily, to4h, type Bar } from './indicators'
import { closedOnly } from './shortData'

const bar = (time: string, close = 1000): Bar => ({ time, open: close, high: close, low: close, close, volume: 1e6 })

describe('session & bar boundary hygiene', () => {
  it('drops unclosed IDX daily bar before 16:15 WIB and keeps it after close', () => {
    const bars = [bar('2026-12-28'), bar('2026-12-29')]
    // 14:00 WIB = 07:00 UTC -> unclosed
    expect(dropUnclosedDaily(bars, 'idx', Date.parse('2026-12-29T07:00:00Z')).map((b) => b.time)).toEqual(['2026-12-28'])
    // 16:30 WIB = 09:30 UTC -> closed
    expect(dropUnclosedDaily(bars, 'idx', Date.parse('2026-12-29T09:30:00Z')).map((b) => b.time)).toEqual(['2026-12-28', '2026-12-29'])
  })

  it('drops unclosed US daily bar before 16:05 NY and keeps it after close', () => {
    const bars = [bar('2026-12-28'), bar('2026-12-29')]
    // 15:00 EST = 20:00 UTC -> unclosed
    expect(dropUnclosedDaily(bars, 'us', Date.parse('2026-12-29T20:00:00Z')).map((b) => b.time)).toEqual(['2026-12-28'])
    // 16:15 EST = 21:15 UTC -> closed
    expect(dropUnclosedDaily(bars, 'us', Date.parse('2026-12-29T21:15:00Z')).map((b) => b.time)).toEqual(['2026-12-28', '2026-12-29'])
  })

  it('folds IDX 16:00 WIB closing-auction tick into the 12:00 WIB 4H block (never emits a 3rd bar)', () => {
    const hourly = [
      bar('2026-12-29T09:00:00+07:00', 1000),
      bar('2026-12-29T13:00:00+07:00', 1010),
      bar('2026-12-29T16:00:00+07:00', 1020),
    ]
    const fourH = to4h(hourly)
    expect(fourH).toHaveLength(2)
    expect(fourH[1].close).toBe(1020)
  })

  it('treats US 13:30–16:00 NY afternoon 4H block as 2.5h (closed at 16:01 NY, not 17:30 NY)', () => {
    // 2026-12-29 13:30 EST = 18:30 UTC; closes at 16:00 EST = 21:00 UTC.
    const bars = [bar('2026-12-29T14:30:00.000Z'), bar('2026-12-29T18:30:00.000Z')]
    expect(closedOnly(bars, Date.parse('2026-12-29T20:30:00Z'), 'us')).toHaveLength(1) // 15:30 EST -> still open
    expect(closedOnly(bars, Date.parse('2026-12-29T21:05:00Z'), 'us')).toHaveLength(2) // 16:05 EST -> closed!
  })
})
