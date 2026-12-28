// Binance public market data: daily crypto candles in USDT. No key, and callable from the browser, so it works on the deployed site too.
import { z } from 'zod'
import type { CryptoPrices } from './coingecko'
import { IdxFetchError } from './idx'
import type { Bar } from './indicators'

const BASE = 'https://data-api.binance.vision/api/v3'
/** Coin tickers as typed: BTC, ETH, 1INCH… */
export const COIN = /^[A-Z0-9]{2,10}$/

// [openTime, open, high, low, close, volume, closeTime, ...]
const kline = z.tuple([z.number(), z.string(), z.string(), z.string(), z.string(), z.string(), z.number()]).rest(z.unknown())

/**
 * Pure: Binance klines → bars, dropping the candle still forming (today's daily candle closes 00:00 UTC).
 * `intraday` keeps the full UTC timestamp as the time (hourly bars); otherwise it is the date.
 */
export function parseKlines(json: unknown, now = Date.now(), intraday = false): Bar[] {
  return z
    .array(kline)
    .parse(json)
    .filter((k) => k[6] < now)
    .map(([openTime, open, high, low, close, volume]) => ({
      time: intraday ? new Date(openTime).toISOString() : new Date(openTime).toISOString().slice(0, 10),
      open: Number(open),
      high: Number(high),
      low: Number(low),
      close: Number(close),
      volume: Number(volume),
    }))
}

/** ~2.7 years of daily candles for COIN/USDT. */
export async function fetchCryptoHistory(coin: string): Promise<{ name?: string; bars: Bar[] }> {
  if (!COIN.test(coin)) throw new IdxFetchError('bad-symbol')
  const res = await fetch(`${BASE}/klines?symbol=${coin}USDT&interval=1d&limit=1000`).catch(() => undefined)
  if (res?.status === 400) throw new IdxFetchError('not-found') // Binance answers 400 for an unknown symbol
  if (!res?.ok) throw new IdxFetchError('fetch-failed')
  return { name: `${coin}/USDT`, bars: parseKlines(await res.json()) }
}

/** Chart-only candles for COIN/USDT at another bar size (1h, 4h, 1w, 1M), the latest 1,000. The forming candle is kept: it's a view, not a signal. */
export async function fetchCryptoFrame(coin: string, interval: '1h' | '4h' | '1w' | '1M'): Promise<Bar[]> {
  if (!COIN.test(coin)) throw new IdxFetchError('bad-symbol')
  const res = await fetch(`${BASE}/klines?symbol=${coin}USDT&interval=${interval}&limit=1000`).catch(() => undefined)
  if (!res?.ok) throw new IdxFetchError('fetch-failed')
  return parseKlines(await res.json(), Infinity, interval === '1h' || interval === '4h')
}

/**
 * Finished candles only, for signals and backtests: `pages` requests of 1,000 going back in time (3 × 4H ≈ 16 months).
 * Binance weight is small (2 per request), well inside the public limit even for a 50-coin scan.
 */
export async function fetchCryptoClosed(coin: string, interval: '1h' | '4h', pages = 3): Promise<Bar[]> {
  if (!COIN.test(coin)) throw new IdxFetchError('bad-symbol')
  let out: Bar[] = []
  let end: number | undefined
  for (let p = 0; p < pages; p++) {
    const res = await fetch(`${BASE}/klines?symbol=${coin}USDT&interval=${interval}&limit=1000${end ? `&endTime=${end}` : ''}`).catch(() => undefined)
    if (res?.status === 400) throw new IdxFetchError('not-found')
    if (!res?.ok) throw new IdxFetchError('fetch-failed')
    const page = parseKlines(await res.json(), Date.now(), true)
    if (!page.length) break
    out = [...page, ...out]
    end = Date.parse(page[0].time) - 1
    if (page.length < 1000) break
  }
  return out
}

const ticker24 = z.object({
  symbol: z.string(),
  lastPrice: z.string(),
  priceChangePercent: z.string(),
})

const STABLES = new Set(['USDT', 'USDC'])

/** Pure: Binance 24hr ticker rows → CryptoPrices keyed by lowercase coin symbol. */
export function parseBinanceTickers(rows: readonly z.infer<typeof ticker24>[], usdIdr?: number): CryptoPrices {
  const out: CryptoPrices = {}
  for (const r of rows) {
    if (!r.symbol.endsWith('USDT')) continue
    const coin = r.symbol.slice(0, -4).toLowerCase()
    const usd = Number(r.lastPrice)
    const ch = Number(r.priceChangePercent)
    if (!Number.isFinite(usd) || usd < 0) continue
    out[coin] = {
      usd,
      ...(usdIdr != null && Number.isFinite(usdIdr) && usdIdr > 0 ? { idr: usd * usdIdr } : {}),
      ...(Number.isFinite(ch) ? { usd_24h_change: ch } : {}),
    }
  }
  return out
}

/**
 * Live crypto & PAXG spot prices from Binance public market data (no API key, CORS-open).
 * Tries one batch call first; if an unlisted symbol causes a 400, falls back to per-symbol requests so listed coins still succeed.
 */
export async function fetchBinancePrices(symbols: readonly string[], usdIdr?: number): Promise<CryptoPrices> {
  const out: CryptoPrices = {}
  const pairs: string[] = []
  for (const raw of symbols) {
    const upper = raw.trim().toUpperCase()
    if (!upper) continue
    if (STABLES.has(upper)) {
      out[upper.toLowerCase()] = {
        usd: 1,
        ...(usdIdr != null && Number.isFinite(usdIdr) && usdIdr > 0 ? { idr: usdIdr } : {}),
        usd_24h_change: 0,
      }
      continue
    }
    if (COIN.test(upper)) pairs.push(`${upper}USDT`)
  }
  const uniquePairs = [...new Set(pairs)]
  if (!uniquePairs.length) return out

  const batchRes = await fetch(`${BASE}/ticker/24hr?symbols=${encodeURIComponent(JSON.stringify(uniquePairs))}`).catch(() => undefined)
  if (batchRes?.ok) {
    const rows = z.array(ticker24).parse(await batchRes.json())
    return { ...out, ...parseBinanceTickers(rows, usdIdr) }
  }
  if (batchRes && batchRes.status !== 400) throw new Error(`Binance ${batchRes.status}`)

  // Batch rejected (likely one symbol isn't listed on Binance) or failed: query each pair independently.
  const settled = await Promise.allSettled(
    uniquePairs.map(async (pair) => {
      const res = await fetch(`${BASE}/ticker/24hr?symbol=${encodeURIComponent(pair)}`)
      if (!res.ok) return null
      return ticker24.parse(await res.json())
    }),
  )
  const rows = settled.flatMap((s) => (s.status === 'fulfilled' && s.value ? [s.value] : []))
  if (!rows.length && !Object.keys(out).length) throw new Error('Binance fetch failed')
  return { ...out, ...parseBinanceTickers(rows, usdIdr) }
}
