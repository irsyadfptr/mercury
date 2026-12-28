import { useCallback, useEffect, useState } from 'react'
import { fetchBinancePrices } from './market/binance'
import { fetchMood, fetchPrices, GOLD_TOKEN, pricesFor, WATCHLIST, type CryptoPrices, type Mood } from './market/coingecko'
import { useSettings } from './settings'
import { useStore } from './store'

// Binance public market data is free and keyless: refresh at most once a minute on tab switches.
const MIN_GAP_MS = 60_000
// Local fallback from .env.local. Anything VITE_* ends up in the built JS, so never set it on a public deploy.
export const ENV_KEY: string | undefined = import.meta.env.VITE_COINGECKO_KEY

interface MarketState {
  mood?: Mood
  prices?: CryptoPrices
  at?: number
  status: 'idle' | 'loading' | 'error'
}
// Kept outside React so it survives page switches during a visit.
let cache: MarketState = { status: 'idle' }

/** Keyless Crypto Fear & Greed fallback (alternative.me) when no CoinGecko key is configured. */
async function fetchPublicMood(): Promise<Mood | undefined> {
  const res = await fetch('https://api.alternative.me/fng/?limit=1').catch(() => undefined)
  if (!res?.ok) return undefined
  const json = (await res.json().catch(() => undefined)) as { data?: { value?: string; value_classification?: string }[] } | undefined
  const first = json?.data?.[0]
  const value = first ? Number(first.value) : NaN
  if (!Number.isFinite(value) || !first?.value_classification) return undefined
  return { value, sentiment: first.value_classification }
}

/** Live crypto and spot gold prices (Binance primary, CoinGecko fallback) and crypto fear & greed. */
export function useCryptoMarket() {
  const key = useSettings((s) => s.coingeckoKey) || ENV_KEY
  const watched = useSettings((s) => s.watchlist?.crypto)
  const [state, setState] = useState(cache)
  const update = (s: MarketState) => setState((cache = s))

  const refresh = useCallback(async () => {
    update({ ...cache, status: 'loading' })
    try {
      const { holdings, updateHolding } = useStore.getState()
      const usdIdr = useSettings.getState().usdIdr
      const symbols = [
        ...new Set([
          ...WATCHLIST,
          ...(watched ?? []).map((x) => x.toLowerCase()),
          ...holdings.filter((h) => h.assetClass === 'crypto').map((h) => h.symbol.toLowerCase()),
          ...(holdings.some((h) => h.assetClass === 'gold') ? [GOLD_TOKEN] : []),
        ]),
      ]
      const moodPromise = key ? fetchMood(key).catch(() => fetchPublicMood()) : fetchPublicMood()
      let prices: CryptoPrices = {}
      try {
        prices = await fetchBinancePrices(symbols, usdIdr)
      } catch {
        // Fall through to CoinGecko if a key is available.
      }
      // Fall back to CoinGecko for any coin not listed on Binance (or if Binance failed / IDR needed without usdIdr).
      if (key) {
        const needsIdr = holdings.some((h) => (h.assetClass === 'crypto' || (h.assetClass === 'gold' && !h.byAmount)) && h.currency === 'IDR')
        const missing = symbols.filter((s) => prices[s]?.usd == null || (needsIdr && prices[s]?.idr == null))
        if (missing.length) {
          const cg = await fetchPrices(missing, key).catch(() => ({}))
          for (const [sym, q] of Object.entries(cg)) prices[sym] = { ...prices[sym], ...q }
        }
      }
      if (!Object.keys(prices).length) throw new Error('No crypto prices returned')
      const mood = await moodPromise
      const at = new Date().toISOString()
      for (const [id, price] of Object.entries(pricesFor(holdings, prices))) updateHolding(id, { manualPrice: price, manualPriceAt: at })
      update({ mood: mood ?? cache.mood, prices, at: Date.now(), status: 'idle' })
    } catch {
      update({ ...cache, status: 'error' })
    }
  }, [key, watched])

  useEffect(() => {
    if (cache.at && Date.now() - cache.at < MIN_GAP_MS) return
    const id = setTimeout(() => void refresh(), 0)
    return () => clearTimeout(id)
  }, [refresh])

  return { ...state, hasKey: true, refresh }
}
