// Shared HTTP proxy for IDX (fzn0x/idx hosted API) and US stocks/ETFs (Yahoo Finance).
// Runs both as a Cloudflare Worker (for GitHub Pages / phone) and inside Vite's dev server (idxPlugin.ts, usPlugin.ts).

const DEFAULT_UPSTREAM = 'https://ihsg.midoriresearch.com'
// A 4-letter IDX ticker, or ^JKSE (IHSG on Yahoo).
const IDX_SYMBOL = /^(?:[A-Z]{4}|\^JKSE)$/

// Fixed screens: the client sends only the key, so no user text reaches the upstream query.
// The hosted ihsg.midoriresearch.com API caps max_fundamentals at 40.
const SCREENS: Record<string, string | undefined> = {
  large: undefined,
  quality: 'roe>15,de<1',
  value: 'pe>0,pe<15',
  dividend: 'div>4',
}
const SCREEN_FUNDAMENTALS = '40'

// US stocks/ETFs via Yahoo Finance: a US ticker (AAPL, BRK-B), an index (^GSPC, ^VIX) or a currency pair (IDR=X).
const US_SYMBOL = /^(?:\^?[A-Z]{1,5}(?:-[A-Z])?|[A-Z]{3}=X)$/
const US_CHARTS: Record<string, { range: string; interval: string; events?: string }> = {
  daily: { range: '5y', interval: '1d' },
  hourly: { range: '1y', interval: '1h' },
  dividends: { range: '10y', interval: '1mo', events: 'div' },
  quote: { range: '5d', interval: '1d' },
}
const US_MODULES = 'price,summaryDetail,defaultKeyStatistics,financialData,assetProfile'
const YAHOO_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36'
const US_CACHE_MS = 5 * 60_000

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400',
}

// Per-isolate in-memory caches; cleared on restart.
const idxCache = new Map<string, { stamp: string; body: string }>()
const usCache = new Map<string, { at: number; body: string }>()
let yahooSession: { cookie: string; crumb: string } | undefined

// Cache key: the WIB date plus before/after 16:30, so a fetch during market hours is redone once the day's final bar exists.
const wibStamp = () => {
  const [day, time] = new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Jakarta' }).split(' ')
  return `${day} ${time >= '16:30' ? 'closed' : 'open'}`
}

// Hourly bars change during the session: refetch every 15 minutes while the market is open, once after the close.
const wibQuarterStamp = () => {
  const [day, time] = new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Jakarta' }).split(' ')
  if (time >= '16:30' || time < '08:45') return `${day} ${time >= '16:30' ? 'closed' : 'pre'}`
  return `${day} ${time.slice(0, 3)}${String(Math.floor(Number(time.slice(3, 5)) / 15) * 15).padStart(2, '0')}`
}

type Reply = { status: number; body: string; noCache?: boolean }
const fail = (status: number, error: string, extra = {}): Reply => ({
  status,
  body: JSON.stringify({ error, ...extra }),
})

const jsonResponse = ({ status, body, noCache }: Reply, maxAge = 300) =>
  new Response(body, {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...CORS_HEADERS,
      ...(status === 200 && !noCache ? { 'Cache-Control': `public, max-age=${maxAge}` } : { 'Cache-Control': 'no-store' }),
    },
  })

const MAX_CACHE_ENTRIES = 500
function putBounded<V>(map: Map<string, V>, key: string, value: V) {
  if (map.size >= MAX_CACHE_ENTRIES && !map.has(key)) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) map.delete(oldest)
  }
  map.set(key, value)
}

function isValidJson(body: string): boolean {
  try {
    JSON.parse(body)
    return true
  } catch {
    return false
  }
}

async function fetchIdxUpstream(
  url: string,
  fetchImpl: typeof fetch,
  badParamError: 'bad-symbol' | 'bad-screen' = 'bad-symbol',
): Promise<Reply> {
  try {
    const res = await fetchImpl(url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(30_000),
    })
    const body = await res.text()
    if (res.status === 404) return fail(404, 'not-found')
    if (res.status === 400) return fail(400, badParamError)
    if (!res.ok || !isValidJson(body)) return fail(502, 'idx-failed', { code: res.status })
    return { status: 200, body }
  } catch {
    return fail(502, 'idx-failed')
  }
}

async function fetchYahoo(url: string, fetchImpl: typeof fetch, headers: Record<string, string> = {}): Promise<Reply> {
  try {
    const res = await fetchImpl(url, {
      headers: { 'User-Agent': YAHOO_UA, ...headers },
      signal: AbortSignal.timeout(30_000),
    })
    const body = await res.text()
    if (res.status === 404) return fail(404, 'not-found')
    if (res.status === 429) return fail(429, 'rate-limited')
    if (!res.ok || !isValidJson(body)) return fail(502, 'fetch-failed')
    return { status: 200, body }
  } catch {
    return fail(502, 'fetch-failed')
  }
}

async function getYahooSession(fetchImpl: typeof fetch): Promise<typeof yahooSession> {
  if (yahooSession) return yahooSession
  const first = await fetchImpl('https://fc.yahoo.com', { headers: { 'User-Agent': YAHOO_UA }, redirect: 'manual' }).catch(() => undefined)
  const rawCookies = first?.headers.getSetCookie?.() ?? []
  const fallbackCookie = !rawCookies.length && first?.headers.get('set-cookie') ? [first.headers.get('set-cookie')!] : []
  const cookie = [...rawCookies, ...fallbackCookie]
    .map((c) => c.split(';')[0])
    .filter(Boolean)
    .join('; ')
  if (!cookie) return undefined
  const crumb = await fetchImpl('https://query1.finance.yahoo.com/v1/test/getcrumb', {
    headers: { 'User-Agent': YAHOO_UA, Cookie: cookie },
  })
    .then((r) => (r.ok ? r.text() : ''))
    .catch(() => '')
  if (!crumb || crumb.includes('<')) return undefined
  return (yahooSession = { cookie, crumb })
}

async function usChart(symbol: string, kind: string, fetchImpl: typeof fetch): Promise<Reply> {
  const c = US_CHARTS[kind]
  const q = new URLSearchParams({ range: c.range, interval: c.interval, includePrePost: 'false', ...(c.events ? { events: c.events } : {}) })
  return fetchYahoo(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?${q}`, fetchImpl)
}

async function usFundamentals(symbol: string, fetchImpl: typeof fetch): Promise<Reply> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const s = await getYahooSession(fetchImpl)
    if (!s) return fail(502, 'fetch-failed')
    const r = await fetchYahoo(
      `https://query2.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(symbol)}?modules=${US_MODULES}&crumb=${encodeURIComponent(s.crumb)}`,
      fetchImpl,
      { Cookie: s.cookie },
    )
    if (r.status === 502 && attempt === 0) {
      yahooSession = undefined
      continue
    }
    if (r.status !== 200) return r
    const d = await usChart(symbol, 'dividends', fetchImpl)
    return { status: 200, body: `{"summary":${r.body},"dividends":${d.status === 200 ? d.body : 'null'}}` }
  }
  return fail(502, 'fetch-failed')
}

export interface IdxProxyOptions {
  upstream?: string
  fetch?: typeof fetch
  useCache?: boolean
}

export function clearIdxCache() {
  idxCache.clear()
  usCache.clear()
  yahooSession = undefined
}

export async function handleIdxRequest(request: Request, options: IdxProxyOptions = {}): Promise<Response> {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS })
  }
  if (request.method !== 'GET') {
    return jsonResponse(fail(405, 'method-not-allowed'))
  }

  const upstream = (options.upstream || DEFAULT_UPSTREAM).replace(/\/+$/, '')
  const fetchImpl = options.fetch ?? fetch
  const useCache = options.useCache ?? true

  const url = new URL(request.url)
  const path = url.pathname
  const q = url.searchParams

  const cachedIdx = async (key: string, stamp: string, produce: () => Promise<Reply>): Promise<Response> => {
    if (useCache) {
      const hit = idxCache.get(key)
      if (hit?.stamp === stamp) return jsonResponse({ status: 200, body: hit.body })
    }
    const reply = await produce()
    if (useCache && reply.status === 200 && !reply.noCache) putBounded(idxCache, key, { stamp, body: reply.body })
    return jsonResponse(reply)
  }

  const cachedUs = async (key: string, produce: () => Promise<Reply>, ttlMs = US_CACHE_MS): Promise<Response> => {
    if (useCache) {
      const hit = usCache.get(key)
      if (hit && Date.now() - hit.at < ttlMs) return jsonResponse({ status: 200, body: hit.body }, Math.round(ttlMs / 1000))
    }
    const reply = await produce()
    if (useCache && reply.status === 200) putBounded(usCache, key, { at: Date.now(), body: reply.body })
    return jsonResponse(reply, Math.round(ttlMs / 1000))
  }

  // ---- IDX routes ----

  if (path === '/api/idx/history') {
    const symbol = q.get('symbol') ?? ''
    if (!IDX_SYMBOL.test(symbol)) return jsonResponse(fail(400, 'bad-symbol'))
    return cachedIdx(`${path} ${symbol}`, wibStamp(), () =>
      fetchIdxUpstream(`${upstream}/api/history?symbol=${encodeURIComponent(symbol)}&period=5y&interval=1d`, fetchImpl),
    )
  }

  if (path === '/api/idx/history1h') {
    const symbol = q.get('symbol') ?? ''
    if (!IDX_SYMBOL.test(symbol)) return jsonResponse(fail(400, 'bad-symbol'))
    return cachedIdx(`${path} ${symbol}`, wibQuarterStamp(), () =>
      fetchIdxUpstream(`${upstream}/api/history?symbol=${encodeURIComponent(symbol)}&period=1y&interval=1h`, fetchImpl),
    )
  }

  if (path === '/api/idx/fundamentals') {
    const symbol = q.get('symbol') ?? ''
    if (!IDX_SYMBOL.test(symbol) || symbol === '^JKSE') return jsonResponse(fail(400, 'bad-symbol'))
    return cachedIdx(`${path} ${symbol}`, wibStamp(), async () => {
      const [f, d] = await Promise.all([
        fetchIdxUpstream(`${upstream}/api/fundamental?symbol=${encodeURIComponent(symbol)}`, fetchImpl),
        fetchIdxUpstream(`${upstream}/api/dividends?symbol=${encodeURIComponent(symbol)}`, fetchImpl),
      ])
      if (f.status !== 200) return f
      // A missing dividend history only makes the dividend record unknown.
      return { status: 200, body: `{"fundamentals":${f.body},"dividends":${d.status === 200 ? d.body : 'null'}}` }
    })
  }

  if (path === '/api/idx/intel') {
    const symbol = q.get('symbol') ?? ''
    if (!IDX_SYMBOL.test(symbol) || symbol === '^JKSE') return jsonResponse(fail(400, 'bad-symbol'))
    const sym = encodeURIComponent(symbol)
    const parseOrNull = (reply: Reply): unknown => {
      if (reply.status !== 200) return null
      try {
        return JSON.parse(reply.body)
      } catch {
        return null
      }
    }
    return cachedIdx(`${path} ${symbol}`, wibStamp(), async () => {
      const [a, f, b, n] = await Promise.all([
        fetchIdxUpstream(`${upstream}/api/actions?symbol=${sym}`, fetchImpl),
        fetchIdxUpstream(`${upstream}/api/foreign?symbol=${sym}&days=10`, fetchImpl),
        fetchIdxUpstream(`${upstream}/api/bandar?symbol=${sym}`, fetchImpl),
        fetchIdxUpstream(`${upstream}/api/news?symbol=${sym}&limit=5`, fetchImpl),
      ])
      const actions = parseOrNull(a)
      const foreign = parseOrNull(f)
      const bandar = parseOrNull(b)
      const news = parseOrNull(n)
      const anyOk = actions !== null || foreign !== null || bandar !== null || news !== null
      return {
        status: 200,
        body: JSON.stringify({ actions, foreign, bandar, news }),
        noCache: !anyOk,
      }
    })
  }

  if (path === '/api/idx/screen') {
    const screen = q.get('screen') ?? ''
    if (!Object.hasOwn(SCREENS, screen)) return jsonResponse(fail(400, 'bad-screen'))
    const filter = SCREENS[screen]
    return cachedIdx(`${path} ${screen}`, wibStamp(), () => {
      const params = new URLSearchParams({ limit: '0', max_fundamentals: SCREEN_FUNDAMENTALS })
      if (filter) params.set('filter', filter)
      return fetchIdxUpstream(`${upstream}/api/screen?${params.toString()}`, fetchImpl, 'bad-screen')
    })
  }

  // ---- US routes (Yahoo Finance) ----

  if (path === '/api/us/chart') {
    const symbol = q.get('symbol') ?? ''
    const kind = q.get('kind') ?? ''
    if (!US_SYMBOL.test(symbol) || !Object.hasOwn(US_CHARTS, kind)) return jsonResponse(fail(400, 'bad-symbol'))
    // Quotes cache for 60s so live price refreshes stay fresh; historical charts cache 5 min.
    const ttl = kind === 'quote' ? 60_000 : US_CACHE_MS
    return cachedUs(`${path} ${symbol} ${kind}`, () => usChart(symbol, kind, fetchImpl), ttl)
  }

  if (path === '/api/us/fundamentals') {
    const symbol = q.get('symbol') ?? ''
    if (!US_SYMBOL.test(symbol)) return jsonResponse(fail(400, 'bad-symbol'))
    return cachedUs(`${path} ${symbol}`, () => usFundamentals(symbol, fetchImpl), 15 * 60_000)
  }

  return jsonResponse(fail(404, 'not-found'))
}

export default {
  fetch(request: Request, env?: { IDX_UPSTREAM?: string }): Promise<Response> {
    return handleIdxRequest(request, { upstream: env?.IDX_UPSTREAM })
  },
}
