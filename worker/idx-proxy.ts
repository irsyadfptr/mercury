// Shared HTTP proxy for IDX data via fzn0x/idx's hosted API (https://ihsg.midoriresearch.com/api/*).
// Runs both as a Cloudflare Worker (for GitHub Pages / phone) and inside Vite's dev server (idxPlugin.ts).

const DEFAULT_UPSTREAM = 'https://ihsg.midoriresearch.com'
// A 4-letter IDX ticker, or ^JKSE (IHSG on Yahoo).
const SYMBOL = /^(?:[A-Z]{4}|\^JKSE)$/

// Fixed screens: the client sends only the key, so no user text reaches the upstream query.
// The hosted ihsg.midoriresearch.com API caps max_fundamentals at 40.
const SCREENS: Record<string, string | undefined> = {
  large: undefined,
  quality: 'roe>15,de<1',
  value: 'pe>0,pe<15',
  dividend: 'div>4',
}
const SCREEN_FUNDAMENTALS = '40'

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400',
}

// Per-isolate in-memory cache; cleared on restart.
const cache = new Map<string, { stamp: string; body: string }>()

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

type Reply = { status: number; body: string }
const fail = (status: number, error: string, extra = {}): Reply => ({
  status,
  body: JSON.stringify({ error, ...extra }),
})

const jsonResponse = ({ status, body }: Reply, extra: Record<string, string> = {}) =>
  new Response(body, {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...CORS_HEADERS,
      ...(status === 200 ? { 'Cache-Control': 'public, max-age=300' } : { 'Cache-Control': 'no-store' }),
      ...extra,
    },
  })

async function fetchUpstream(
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
    if (!res.ok) return fail(502, 'idx-failed', { code: res.status })
    return { status: 200, body }
  } catch {
    return fail(502, 'idx-failed')
  }
}

export interface IdxProxyOptions {
  upstream?: string
  fetch?: typeof fetch
  useCache?: boolean
}

export function clearIdxCache() {
  cache.clear()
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

  const cached = async (key: string, stamp: string, produce: () => Promise<Reply>): Promise<Response> => {
    if (useCache) {
      const hit = cache.get(key)
      if (hit?.stamp === stamp) return jsonResponse({ status: 200, body: hit.body })
    }
    const reply = await produce()
    if (useCache && reply.status === 200) cache.set(key, { stamp, body: reply.body })
    return jsonResponse(reply)
  }

  if (path === '/api/idx/history') {
    const symbol = q.get('symbol') ?? ''
    if (!SYMBOL.test(symbol)) return jsonResponse(fail(400, 'bad-symbol'))
    return cached(`${path} ${symbol}`, wibStamp(), () =>
      fetchUpstream(`${upstream}/api/history?symbol=${encodeURIComponent(symbol)}&period=5y&interval=1d`, fetchImpl),
    )
  }

  if (path === '/api/idx/history1h') {
    const symbol = q.get('symbol') ?? ''
    if (!SYMBOL.test(symbol)) return jsonResponse(fail(400, 'bad-symbol'))
    return cached(`${path} ${symbol}`, wibQuarterStamp(), () =>
      fetchUpstream(`${upstream}/api/history?symbol=${encodeURIComponent(symbol)}&period=1y&interval=1h`, fetchImpl),
    )
  }

  if (path === '/api/idx/fundamentals') {
    const symbol = q.get('symbol') ?? ''
    if (!SYMBOL.test(symbol) || symbol === '^JKSE') return jsonResponse(fail(400, 'bad-symbol'))
    return cached(`${path} ${symbol}`, wibStamp(), async () => {
      const [f, d] = await Promise.all([
        fetchUpstream(`${upstream}/api/fundamental?symbol=${encodeURIComponent(symbol)}`, fetchImpl),
        fetchUpstream(`${upstream}/api/dividends?symbol=${encodeURIComponent(symbol)}`, fetchImpl),
      ])
      if (f.status !== 200) return f
      // A missing dividend history only makes the dividend record unknown.
      return { status: 200, body: `{"fundamentals":${f.body},"dividends":${d.status === 200 ? d.body : 'null'}}` }
    })
  }

  if (path === '/api/idx/screen') {
    const screen = q.get('screen') ?? ''
    if (!Object.hasOwn(SCREENS, screen)) return jsonResponse(fail(400, 'bad-screen'))
    const filter = SCREENS[screen]
    return cached(`${path} ${screen}`, wibStamp(), () => {
      const params = new URLSearchParams({ limit: '0', max_fundamentals: SCREEN_FUNDAMENTALS })
      if (filter) params.set('filter', filter)
      return fetchUpstream(`${upstream}/api/screen?${params.toString()}`, fetchImpl, 'bad-screen')
    })
  }

  return jsonResponse(fail(404, 'not-found'))
}

export default {
  fetch(request: Request, env?: { IDX_UPSTREAM?: string }): Promise<Response> {
    return handleIdxRequest(request, { upstream: env?.IDX_UPSTREAM })
  },
}
