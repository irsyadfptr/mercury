// Loads what the short-term rules need for one ticker: daily bars for direction, and the entry-frame bars (4H or daily).
import { fetchCryptoClosed, fetchCryptoHistory } from './binance'
import { fetchHistory, fetchHourly } from './idx'
import { to4h, type Bar } from './indicators'
import type { ShortMarket, Style } from './shortSwing'
import { fetchUsHistory, fetchUsHourly, toUs4h } from './us'

const FOUR_H = 4 * 3600_000
const US_PM_MS = 2.5 * 3600_000
const nyHm = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hour12: false })

/** Drops the last bar while its 4-hour block hasn't ended yet (US afternoon 13:30–16:00 NY block is 2.5h, not 4h). */
export function closedOnly(bars: Bar[], now = Date.now(), market?: ShortMarket): Bar[] {
  const last = bars[bars.length - 1]
  if (!last) return bars
  const start = Date.parse(last.time)
  const duration = market === 'us' && nyHm.format(start) === '13:30' ? US_PM_MS : FOUR_H
  return start + duration > now ? bars.slice(0, -1) : bars
}

export interface ShortData {
  name?: string
  daily: Bar[]
  entry: Bar[]
}

// Kept for the visit, so switching styles or reopening a ticker doesn't refetch.
const cache = new Map<string, Promise<ShortData>>()

export function loadShort(market: ShortMarket, style: Style, symbol: string): Promise<ShortData> {
  const key = `${market}:${style.entryFrame}:${symbol}`
  let hit = cache.get(key)
  if (!hit) {
    hit = (async () => {
      const { name, bars: daily } = market === 'idx' ? await fetchHistory(symbol) : market === 'us' ? await fetchUsHistory(symbol) : await fetchCryptoHistory(symbol)
      if (style.entryFrame === '1d') return { name, daily, entry: daily }
      const entry =
        market === 'idx' ? closedOnly(to4h(await fetchHourly(symbol)), Date.now(), 'idx') : market === 'us' ? closedOnly(toUs4h(await fetchUsHourly(symbol)), Date.now(), 'us') : await fetchCryptoClosed(symbol, '4h')
      return { name, daily, entry }
    })()
    hit.catch(() => cache.delete(key))
    cache.set(key, hit)
  }
  return hit
}

/** Forget the visit's data (the Rescan button), so the next load fetches fresh bars. */
export const clearShortCache = () => cache.clear()
